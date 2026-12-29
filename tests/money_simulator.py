"""Simulateur d'argent : une banque inventée connaît la vérité, des actions sont tirées au hasard, et chaque ligne de
la banque doit finir comptée une fois, ni zéro ni deux.

Un scénario se rejoue avec son numéro :  python -m tests.money_simulator 1234
Une plage, plus longue que celle de la suite :  python -m tests.money_simulator 0 2000
À partir de 20000, les scénarios sont élargis : deux banques séparées ou des fichiers, opérations dépointées ou modifiées,
lot de l'Auto-Pilote annulé en entier, et des montants qui se répètent moins.
"""
import asyncio
import contextlib
import hashlib
import json
import logging
import os
import random
import sys
from datetime import date, timedelta
from types import SimpleNamespace
from unittest import mock

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.models import Account, ActionHistory, AutopilotDecisionLog, Base, BankConnection, GlobalConfig, RecurrenceTemplate, Transaction
from app.routers import transactions
from app.schemas.api_schemas import TransactionUpdate
from app.services import autopilot_service, history_service, stats_cache
from app.services.bank_sync import opening_balance, sync_service, transfer_pairing
from app.services.bank_sync.import_engine import re_evaluate_preview_data
from app.services.bank_sync.pending_store import clear_all_pending_sync, get_all_pending_sync, remove_committed_from_pending
from app.services.credential_vault import CredentialVault
from app.services.finance_engine import calculate_balances
from tests.autopilot_helpers import autopilot_on

REMOTE = {1: "0001", 2: "0002"}
START = {1: 1000.0, 2: 500.0}
SHOPS = ["CB EPICERIE DU LAC", "CB BOULANGERIE SOLEIL", "PRLV ASSURANCE EXEMPLE", "PRLV OPERATEUR MOBILE", "CB STATION NORD"]
AMOUNTS = [12.5, 12.5, 25.99, 40.0, 40.0, 41.0, 63.2, 250.0]
# SIM_FATE=<fin d'empreinte> : suivre ce que devient une ligne à chaque relevé
# Ce que la fenêtre du relevé envoie pour chaque ligne à « Enregistrer » (frontend/banking/review.ts), et rien d'autre
SENT_BY_THE_REVIEW = ("date_operation", "description", "raw_description", "raw_amount", "category", "csv_id", "is_reconciled",
                      "already_reconciled", "matched_db_id", "is_coming")
FATE = ("matched_db_id", "is_dismissed", "is_auto_dismissed", "already_reconciled", "is_reconciled", "match_rule", "match_score",
        "is_orphan_transfer_link", "is_mirror_transfer", "collision_detected", "audit_action", "audit_status", "decision_reason")


WIDE = 20000
NEWCOMER = 30000  # en plus : le compte 2 n'a jamais été relevé, et des virements sont saisis après leur annonce


class MoneyLost(AssertionError):
    pass


class World:
    def __init__(self, seed: int = 0, actions: int = 14, autopilot=None, source: str = "une banque"):
        self.seed, self.rng, self.steps = seed, random.Random(seed), actions
        self.source = source  # « une banque », « deux banques » ou « fichiers »
        self.wide = seed >= WIDE
        self.amounts = AMOUNTS
        if self.wide:
            self.source = ["une banque", "deux banques", "deux banques", "fichiers"][seed % 4]
            self.amounts = [round(11 + i * 7.37, 2) for i in range(60)]
        self.trace = []
        self.lines = []      # (jour, compte, montant signé, libellé), ce que la banque a montré
        self.coming = []     # annoncées, pas encore passées
        self.day = date.today() - timedelta(days=40)
        engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        Base.metadata.create_all(bind=engine)
        self.db = sessionmaker(autocommit=False, autoflush=False, bind=engine)()
        self.db.add_all([
            Account(id=1, name="Courant", type="Compte courant", initial_balance=START[1]),
            Account(id=2, name="Livret", type="Livret", initial_balance=START[2]),
            BankConnection(id=1, backend="fake", label="Banque", account_mapping=json.dumps({v: k for k, v in REMOTE.items()})),
        ])
        self.newcomer = seed >= NEWCOMER and self.source != "fichiers"  # un fichier ne donne pas le solde de la banque
        for account in [1] if self.newcomer else REMOTE:  # un compte déjà suivi : son solde de départ n'est plus recalculé
            old = self.day - timedelta(days=60)
            self.db.add(Transaction(description="Ancienne", amount=1.0, type="income", to_account_id=account,
                                    date_operation=old, reconciliation_date=old))
        self.db.commit()
        self.autopilot = self.rng.random() < 0.75
        if autopilot is not None:
            self.autopilot = autopilot
        if self.autopilot:
            self.db.add(GlobalConfig(key="auto_pilot_enabled", value="true"))
            self.db.commit()
            autopilot_on(self.db)
        clear_all_pending_sync(self.db)

    # ── La banque ────────────────────────────────────────────────────
    def expected(self, account: int) -> float:
        return round(START[account] + 1.0 + sum(l[2] for l in self.lines if l[1] == account), 2)

    @staticmethod
    def fingerprint(day, account, amount, label):
        text = f"fake_{REMOTE[account]}_{day}_{float(amount)}_{label}"
        return f"fake_{REMOTE[account]}_" + hashlib.sha256(text.encode()).hexdigest()[:12]

    def _new_line(self, account=None, amount=None, label=None):
        account = account or self.rng.choice([1, 1, 1, 2])
        if amount is None:
            amount = self.rng.choice(self.amounts) * self.rng.choice([-1, -1, -1, 1])
        line = (self.day, account, amount, label or (self.rng.choice(SHOPS) if amount < 0 else "VIREMENT RECU"))
        (self.coming if self.rng.random() < 0.25 else self.lines).append(line)

    def _bank(self):
        def rows(source, account):
            return [SimpleNamespace(date=d, amount=a, label=l) for d, acc, a, l in sorted(source, reverse=True)
                    if REMOTE[acc] == account.id]
        return SimpleNamespace(
            config={}, iter_accounts=lambda: [SimpleNamespace(id=REMOTE[a], label=str(a), balance=self.expected(a)) for a in REMOTE],
            iter_history=lambda account: rows(self.lines, account), iter_coming=lambda account: rows(self.coming, account))

    # ── Les actions ──────────────────────────────────────────────────
    def statement(self, everything=False):
        """Du temps passe, la banque montre de nouvelles lignes, l'utilisateur lance un relevé."""
        if not everything:
            self.day = min(self.day + timedelta(days=self.rng.randint(1, 5)), date.today())
            for _ in range(self.rng.randint(0, 3)):
                self._new_line()
        for line in list(self.coming):
            if everything or self.rng.random() < 0.6:
                self.coming.remove(line)
                # La banque la passe au jour annoncé ou un peu après, jamais dans le futur
                posted = (min(self.day, line[0] + timedelta(days=self.rng.randint(0, 3))), *line[1:])
                self.lines.append(posted)
        accounts = list(REMOTE)
        if self.source != "une banque" and not everything:
            accounts = self.rng.choice([[1], [2], [1, 2], [2, 1]])
        if self.source == "fichiers":
            for account in accounts:
                self._import_file(account)
        elif self.source == "deux banques":
            for account in accounts:
                self._sync(self._connection_of(account))
        else:
            self._sync(self.db.query(BankConnection).first())
        if everything or self.rng.random() < 0.7:
            self.save_statement()

    def _connection_of(self, account):
        connection = self.db.get(BankConnection, account)
        if not connection:
            self.db.get(BankConnection, 1).account_mapping = json.dumps({REMOTE[1]: 1})
            connection = BankConnection(id=2, backend="fake", label="Autre banque", account_mapping=json.dumps({REMOTE[2]: 2}))
            self.db.add(connection)
            self.db.commit()
        return connection

    def _import_file(self, account):
        from app.routers.csv_manager import import_to_pending
        rows = [line for line in sorted(self.lines) if line[1] == account]
        text = "Date;Libelle;Montant\n" + "".join(f"{d:%d/%m/%Y};{label};{str(m).replace('.', ',')}\n" for d, _, m, label in rows)

        async def read(size=-1):
            return text.encode()
        if rows:
            asyncio.run(import_to_pending(file=SimpleNamespace(filename="releve.csv", read=read), account_id=account,
                                          section_title=None, db=self.db))

    def _clock(self):
        """Le recalage du solde de départ et la réunion des virements regardent les derniers jours : ceux du scénario."""
        clock = SimpleNamespace(today=lambda: self.day, fromisoformat=date.fromisoformat)
        both = contextlib.ExitStack()
        for module in (opening_balance, transfer_pairing):
            both.enter_context(mock.patch.object(module, "date", clock))
        return both

    def _sync(self, connection):
        if self.newcomer and 2 in json.loads(connection.account_mapping).values():
            self.newcomer = False  # le compte vient d'être créé depuis la banque, avec son solde du jour
            self.db.get(Account, 2).initial_balance = self.expected(2)
            self.db.commit()
        fakes = {"_get_woob": lambda: SimpleNamespace(load_backend=lambda *a, **k: self._bank()), "_get_woob_storage": lambda: None,
                 "_apply_hotfixes": lambda *a, **k: None, "_safe_unload_backend": lambda *a, **k: None}
        with mock.patch.multiple(sync_service, **fakes), self._clock(), \
                mock.patch.object(CredentialVault, "has_credentials", staticmethod(lambda *a: True)), \
                mock.patch.object(CredentialVault, "retrieve_credentials", staticmethod(lambda *a: {"login": "x"})):
            preview = sync_service.BankSyncService.fetch_preview_transactions(
                db=self.db, connection=connection, master_password="x", defer_ai=True, since_days=90)
        if os.environ.get("SIM_FATE"):
            print("relevé", [{k: v for k, v in tx.items() if v and k in FATE} for acc in preview["accounts"]
                             for tx in acc["transactions"] if os.environ["SIM_FATE"] in tx["csv_id"]])
        with self._clock():
            autopilot_service.process_incoming_batch(self.db, connection.id, preview, profile_id="default", restore_point=False)

    def save_statement(self):
        """« Enregistrer » dans la fenêtre du relevé : tout ce qui attend, comme le fait l'interface."""
        if os.environ.get("SIM_FATE"):  # que devient cette ligne dans la fenêtre du relevé ?
            print([{k: v for k, v in tx.items() if v and k in FATE} for acc in get_all_pending_sync(self.db).get("accounts", [])
                   for tx in acc.get("transactions", []) if os.environ["SIM_FATE"] in tx["csv_id"]])
        pending = get_all_pending_sync(self.db)
        if os.environ.get("SIM_REVIEW", "1") == "1":
            # La fenêtre recalcule les lignes à son ouverture, puis n'envoie que ces champs-là des lignes restées cochées
            pending = re_evaluate_preview_data(self.db, pending)
            items = [{**{k: tx.get(k) for k in SENT_BY_THE_REVIEW}, "account_id": tx.get("account_id") or acc.get("account_id"),
                      "amount": tx.get("raw_amount") if tx.get("raw_amount") is not None else tx.get("amount")}
                     for acc in pending.get("accounts", []) for tx in acc.get("transactions", [])
                     if not tx.get("_excluded")]
        else:
            items = [{**tx, "account_id": tx.get("account_id") or acc.get("account_id")}
                     for acc in pending.get("accounts", []) for tx in acc.get("transactions", [])
                     if not (tx.get("is_dismissed") or tx.get("is_auto_dismissed") or tx.get("already_reconciled"))]
        if items:
            with self._clock():
                sync_service.BankSyncService.commit_reviewed_transactions(self.db, 1, items)
            remove_committed_from_pending(self.db, [t["csv_id"] for t in items if t.get("csv_id")])

    def forecast(self):
        """Une opération prévue, que la banque confirmera peut-être, à un montant ou un jour voisin."""
        shop, amount = self.rng.choice(SHOPS), self.rng.choice(self.amounts)
        day, recurrence = self.day + timedelta(days=self.rng.randint(-2, 6)), None
        if self.rng.random() < 0.4:
            template = RecurrenceTemplate(description=shop.title(), amount=amount, type="expense_fixed", category="Divers",
                                          frequency="Monthly", day_of_month=day.day, from_account_id=1)
            self.db.add(template)
            self.db.flush()
            recurrence = template.id
        tx = Transaction(description=shop.title(), amount=amount, type="expense_fixed", category="Divers",
                         date_operation=day, from_account_id=1, recurrence_id=recurrence)
        self._save(tx)
        if self.rng.random() < 0.7:
            self._new_line(1, -round(amount + self.rng.choice([0, 0, 0, 0.6]), 2), shop)

    def typed_after_announce(self):
        """La banque annonce un débit, l'utilisateur saisit ensuite le virement à la main."""
        amount = self.rng.choice(self.amounts)
        self.coming.append((self.day, 1, -amount, "VIREMENT VERS LIVRET"))
        self._sync(self._connection_of(1) if self.source == "deux banques" else self.db.get(BankConnection, 1))
        self.save_statement()
        self._save(Transaction(description="Vers livret", amount=amount, type="transfer", category="Épargne",
                               date_operation=self.day, from_account_id=1, to_account_id=2))
        self.lines.append((self.day, 2, amount, "VIREMENT DE COURANT"))

    def internal_transfer(self):
        """Virement du compte 1 au compte 2, parfois prévu ; la banque montre ses deux côtés, pas toujours ensemble."""
        amount = self.rng.choice(self.amounts)
        source, target = self.rng.choice([(1, 2), (1, 2), (2, 1)])
        if self.rng.random() < 0.5:
            self._save(Transaction(description="Vers livret", amount=amount, type="transfer", category="Épargne",
                                   date_operation=self.day, from_account_id=source, to_account_id=target))
        self._new_line(source, -amount, "VIREMENT VERS LIVRET")
        self._new_line(target, amount, "VIREMENT DE COURANT")

    def transfer_from_other_profile(self):
        amount = self.rng.choice(self.amounts)
        account = self.rng.choice([1, 2])
        self._save(Transaction(description="Virement reçu", amount=amount, type="transfer", date_operation=self.day,
                               to_account_id=account, cross_profile_status="pending",
                               cross_profile_link_id=f"cp_{self.rng.getrandbits(40):x}", cross_profile_id="autre"))
        if self.rng.random() < 0.7:
            self._new_line(account, amount, "VIREMENT RECU")
        else:
            # Jamais arrivé, donc refusé. Laissé en attente, il prendrait une rentrée du même montant sur le même compte,
            # et rien ne permettrait de savoir laquelle des deux la banque a passée
            self.answer_transfer("reject", self.db.query(Transaction).order_by(Transaction.id.desc()).first())

    def answer_transfer(self, answer=None, tx=None):
        from app.routers.cross_profile import CrossProfileValidationRequest, validate_cross_profile_transfer
        tx = tx or self._pick(Transaction.cross_profile_status == "pending")
        if tx:
            answer = answer or self.rng.choice(["accept", "reject", "reject"])
            validate_cross_profile_transfer(tx.cross_profile_link_id, CrossProfileValidationRequest(action=answer), self.db)
            return answer

    def undo(self):
        action = history_service.last_undoable(self.db)
        if action and action.entity_type != "account":  # annuler le recalage du solde de départ, c'est vouloir un autre solde
            history_service.undo_entry(self.db, action)
            return f"{action.entity_type} {action.action_type} {action.user_name}"

    def redo(self):
        action = history_service.next_redoable(self.db)
        if action:
            history_service.redo_entry(self.db, action)

    def review(self):
        """File « à vérifier » : garder, ou relier à la première opération proposée."""
        tx = self._pick(Transaction.needs_review == True)  # noqa: E712
        if not tx:
            return None
        candidates = autopilot_service.list_link_candidates(self.db, tx.id)
        if not (tx.raw_description or "").startswith("VIREMENT"):  # personne ne relie un achat à un virement
            targets = {c["id"]: self.db.get(Transaction, c["id"]) for c in candidates}
            candidates = [c for c in candidates if targets[c["id"]].type != "transfer" and "VERS LIVRET" not in (targets[c["id"]].raw_description or "")]
        if "RECU" in (tx.raw_description or ""):  # ni l'argent d'un autre profil à un virement entre ses deux comptes
            candidates = [c for c in candidates if self.db.get(Transaction, c["id"]).from_account_id is None]
        if candidates and self.rng.random() < 0.6:
            target = self.rng.choice(candidates[:3])
            autopilot_service.link_review_transaction(self.db, tx.id, target["id"], profile_id="default")
            return f"relie {tx.id} à {target['id']}"
        autopilot_service.validate_review_transaction(self.db, tx.id, profile_id="default")
        return f"garde {tx.id}"

    def correct_transfer(self):
        """L'utilisateur corrige un virement relié à tort : il n'en garde qu'un des deux comptes."""
        from app.routers.transactions import update_transaction
        from app.schemas.api_schemas import TransactionUpdate
        tx = self._pick(Transaction.mirror_csv_id.isnot(None))
        if tx:
            change = self.rng.choice([{"to_account_id": None, "type": "expense_var"}, {"from_account_id": None, "type": "income"}])
            update_transaction(tx.id, TransactionUpdate(**change), db=self.db)
            return f"{tx.id} sans {next(iter(change))}"

    def delete(self):
        from app.routers.transactions import delete_transaction
        tx = self._pick(Transaction.csv_id.like("woob_%"), Transaction.reconciliation_date.isnot(None))
        if tx:
            delete_transaction(tx.id, db=self.db)
            return str(tx.id)

    def skip(self):
        """Une échéance sautée, que la banque prélève parfois quand même."""
        from app.routers.transactions import toggle_skip
        tx = self._pick(Transaction.csv_id.is_(None), Transaction.reconciliation_date.is_(None))
        if tx:
            toggle_skip(tx.id, db=self.db)
            return str(tx.id)

    def take_back_decision(self):
        decision = self._pick(AutopilotDecisionLog.id > 0, model=AutopilotDecisionLog)
        if decision:
            what = self.rng.choice(["rollback_autopilot_decision", "unlink_forecast_decision", "unpoint_autopilot_decision"])
            getattr(autopilot_service, what)(self.db, decision.id, profile_id="default")
            return f"{what} {decision.id} ({decision.action})"

    def unpoint(self):
        tx = self._pick(Transaction.csv_id.isnot(None), Transaction.reconciliation_date.isnot(None), Transaction.description != "Ancienne")
        if tx:
            transactions.toggle_reconciliation(tx.id, db=self.db)
            return str(tx.id)

    def edit(self):
        tx = self._pick(Transaction.description != "Ancienne")
        if tx:
            changes = [{"description": "Renommé"}, {"category": "Divers"}, {"date_operation": tx.date_operation + timedelta(days=self.rng.choice([-2, -1, 1]))}]
            if not tx.csv_id and not tx.reconciliation_date:
                changes.append({"amount": self.rng.choice(self.amounts)})
            change = self.rng.choice(changes)
            transactions.update_transaction(tx.id, TransactionUpdate(**change), db=self.db)
            return f"{tx.id} {change}"

    def rollback_batch(self):
        decision = self._pick(AutopilotDecisionLog.id > 0, model=AutopilotDecisionLog)
        if decision:
            autopilot_service.rollback_autopilot_cycle(self.db, decision.batch_id, profile_id="default")
            return decision.batch_id

    # ── Le déroulé ───────────────────────────────────────────────────
    def _save(self, tx):
        self.db.add(tx)
        self.db.flush()
        history_service.record_action(self.db, "transaction", tx.id, "CREATE", None, history_service.snapshot_entity(tx))
        self.db.commit()

    def _pick(self, *conditions, model=Transaction):
        found = self.db.query(model).filter(*conditions).order_by(model.id).all()
        return self.rng.choice(found) if found else None

    def run(self):
        actions = [self.statement] * 5 + [self.forecast] * 3 + [self.internal_transfer, self.transfer_from_other_profile] * 2 \
            + [self.answer_transfer] * 2 + [self.review] * 3 + [self.undo] * 2 + [self.redo, self.take_back_decision, self.correct_transfer, self.delete, self.skip]
        if self.wide:
            actions += [self.unpoint, self.edit] * 3 + [self.rollback_batch]
        if self.seed >= NEWCOMER:
            actions += [self.typed_after_announce] * (0 if self.source == "fichiers" else 2)  # un fichier n'annonce rien
        only = os.environ.get("SIM_ONLY")  # trier les échecs : n'activer que certaines actions
        if only:
            actions = [a for a in actions if a.__name__ in only.split(",")]
        for _ in range(self.steps):
            action = self.rng.choice(actions)
            try:
                note = action()
            except ValueError as refusal:  # refus expliqué à l'utilisateur
                self.db.rollback()
                note = f"refusé : {refusal}"
            self.trace.append(f"{action.__name__} {note or ''}".strip())
            stats_cache.invalidate()
        for turn in range(3):  # le premier peut laisser une ligne au suivant ; ensuite, plus rien ne doit changer
            self.statement(everything=True)
            for tx in self.db.query(Transaction).filter(Transaction.needs_review == True).all():  # noqa: E712
                autopilot_service.validate_review_transaction(self.db, tx.id, profile_id="default")
            if turn:
                self.check()

    def check(self):
        self.db.expire_all()
        found = calculate_balances(self.db, only_reconciled=True)
        wrong = [f"compte {a} : {found[a]} au lieu de {self.expected(a)}" for a in REMOTE if abs(found[a] - self.expected(a)) > 0.004]
        if wrong:
            raise MoneyLost(f"scénario {self.seed} (Auto-Pilote {'actif' if self.autopilot else 'coupé'}) : {' ; '.join(wrong)}\n{self.story()}")

    def story(self) -> str:
        rows = [f"#{t.id} {t.date_operation} {t.description} {t.amount} {t.from_account_id}->{t.to_account_id} pointée={bool(t.reconciliation_date)} "
                f"profil={t.cross_profile_status} revue={t.needs_review} lignes={(t.csv_id or '')[5:]} {(t.mirror_csv_id or '')[5:]} « {t.raw_description} » par {t.created_by}"
                for t in self.db.query(Transaction).order_by(Transaction.id)]
        bank = [f"{d} compte {a} {m} {l} {self.fingerprint(d, a, m, l)}" for d, a, m, l in sorted(self.lines)]
        # Montants de chaque compte, côté banque et côté Sesterix : ceux qui ne se répondent pas
        gaps = []
        for account in REMOTE:
            ours = [round((1 if t.to_account_id == account else -1) * t.amount, 2) for t in self.db.query(Transaction)
                    if account in (t.from_account_id, t.to_account_id) and t.reconciliation_date and t.description != "Ancienne"
                    and not t.is_skipped and t.cross_profile_status in (None, "accepted")]
            theirs = [l[2] for l in self.lines if l[1] == account]
            for value in sorted(set(ours) | set(theirs)):
                if ours.count(value) != theirs.count(value):
                    gaps.append(f"compte {account}, {value} : {theirs.count(value)} à la banque, {ours.count(value)} ici")
        # Vie de chaque opération : ce qui a changé son compte, son montant, sa ligne ou son pointage
        watched = ("amount", "from_account_id", "to_account_id", "csv_id", "mirror_csv_id", "reconciliation_date", "cross_profile_status")
        for action in self.db.query(ActionHistory).filter(ActionHistory.entity_type == "transaction").order_by(ActionHistory.id):
            before, after = (json.loads(s) if s else {} for s in (action.previous_state, action.new_state))
            changes = {k: f"{before.get(k)} → {after.get(k)}" for k in watched if before.get(k) != after.get(k)}
            rows.append(f"  vie #{action.entity_id} {action.action_type}{' (annulé)' if action.is_undone else ''} {action.user_name} "
                        f"{(after or before).get('amount')} : {changes}")
        return "\n".join(["Écarts :", *gaps, "Actions :", *self.trace, "Banque :", *bank, "Sesterix :", *rows])

    def close(self):
        clear_all_pending_sync(self.db)
        self.db.close()


def play(seed: int, actions: int = 14) -> None:
    world = World(seed, actions)
    try:
        world.run()
    finally:
        world.close()


if __name__ == "__main__":
    logging.disable(logging.CRITICAL)
    first, last = int(sys.argv[1]), int(sys.argv[2]) if len(sys.argv) > 2 else None
    failures = 0
    for number in range(first, last or first + 1):
        try:
            play(number)
        except MoneyLost as lost:
            failures += 1
            print(str(lost) if last is None else str(lost).split("\n")[0], flush=True)
        except Exception as error:
            failures += 1
            print(f"scénario {number} : {type(error).__name__} {error}"[:300], flush=True)
    print(f"{failures} scénario(s) en échec")
