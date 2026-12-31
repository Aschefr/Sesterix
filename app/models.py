import json
from sqlalchemy import event, func, inspect, UniqueConstraint, Column, Integer, String, Float, Boolean, Date, ForeignKey, DateTime, Text, Index, CheckConstraint, and_, or_
from sqlalchemy.orm import Session, relationship
from datetime import datetime, timezone
from app.database import Base
from app.services.recurrence_schedule import MonthList

def _utcnow():
    return datetime.now(timezone.utc)


class Account(Base):
    __tablename__ = "accounts"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, unique=True, index=True)
    type = Column(String) # "Compte courant", "Livret", "Prêt / Emprunt", etc.
    initial_balance = Column(Float, default=0.0)
    is_closed = Column(Boolean, default=False)
    color = Column(String, nullable=True)  # Hex color for badge display (e.g. "#3366ff")
    currency = Column(String, default="EUR")  # Currency code (e.g. "EUR", "USD", "GBP", "CHF")
    interest_rate = Column(Float, nullable=True)  # Taux annuel (%) pour livrets ou emprunts
    borrowed_amount = Column(Float, nullable=True)  # Montant initial emprunté
    monthly_payment = Column(Float, nullable=True)  # Mensualité hors assurance
    loan_end_date = Column(Date, nullable=True)  # Date d'échéance du prêt
    loan_insurance = Column(Float, nullable=True)  # Assurance mensuelle du prêt

class Transaction(Base):
    __tablename__ = "transactions"

    @classmethod
    def counted_cross_profile(cls):
        """Filtre des virements entre profils : ni ceux qui attendent une réponse, ni ceux que ce profil a refusés
        (reçus, donc sans compte de départ). L'émetteur, lui, garde son opération."""
        status = cls.cross_profile_status
        return or_(status.is_(None), status == "accepted",
                   and_(status != "pending", cls.from_account_id.isnot(None)))

    @classmethod
    def carries_line(cls, *csv_ids):
        """Filtre : l'opération porte l'une de ces lignes de la banque, d'un côté ou de l'autre."""
        return or_(cls.csv_id.in_(csv_ids), cls.mirror_csv_id.in_(csv_ids))

    @staticmethod
    def carried_lines(db, *conditions) -> set:
        """Toutes les lignes de la banque portées par les opérations qui remplissent ces conditions."""
        rows = db.query(Transaction.csv_id, Transaction.mirror_csv_id).filter(*conditions).all()
        return {line for row in rows for line in row if line}

    @property
    def settled(self) -> bool:
        """Passée à la banque. Une échéance sautée porte aussi une date de pointage, mais rien n'est passé."""
        return self.reconciliation_date is not None and not self.is_skipped

    def hold_line(self, csv_id) -> None:
        """Retient cette ligne de la banque : la première, sinon la seconde d'un virement entre deux comptes. Une ligne
        annoncée laisse sa place à la ligne confirmée du même compte."""
        if not csv_id or csv_id in (self.csv_id, self.mirror_csv_id):
            return
        same_side = lambda held: (held or "").replace("woob_coming_", "woob_").rpartition("_")[0] == \
            csv_id.replace("woob_coming_", "woob_").rpartition("_")[0]
        if self.from_account_id is None or self.to_account_id is None or not (self.csv_id or "").startswith("woob_"):
            self.csv_id = csv_id
        elif same_side(self.csv_id):
            if self.csv_id.startswith("woob_coming_"):
                self.csv_id = csv_id
        elif self.mirror_csv_id is None or self.mirror_csv_id.startswith("woob_coming_"):
            self.mirror_csv_id = csv_id

    @classmethod
    def not_refused_cross_profile(cls):
        """Filtre du rapprochement : un virement reçu puis refusé ne prend jamais une ligne de la banque."""
        return or_(cls.cross_profile_status.is_(None), cls.cross_profile_status != "rejected",
                   cls.from_account_id.isnot(None))

    def keep_if_refused(self) -> bool:
        """La banque a bien apporté ce virement refusé : il redevient une opération ordinaire, comptée."""
        if self.cross_profile_status != "rejected" or self.from_account_id is not None:
            return False
        self.cross_profile_status = self.cross_profile_link_id = None
        self.cross_profile_id = self.cross_profile_label = None
        return True

    def seen_by_bank(self, confirmed: bool = True) -> None:
        """Une ligne de la banque est rattachée à cette opération : l'argent est là, elle doit compter. Un virement reçu
        encore sans réponse est accepté, sauf sur une simple annonce (`confirmed` faux)."""
        if not self.keep_if_refused() and confirmed and self.cross_profile_status == "pending" and self.from_account_id is None:
            self.cross_profile_status = "accepted"
        if confirmed:
            self.is_skipped = False  # échéance sautée, mais prélevée quand même

    __table_args__ = (
        Index('ix_transactions_category_date', 'category', 'date_operation'),
    )

    id = Column(Integer, primary_key=True, index=True)
    csv_id = Column(String, unique=True, index=True, nullable=True) # Used for deduplication on import
    # Un virement entre deux comptes porte deux lignes de la banque : la seconde, celle de l'autre compte
    mirror_csv_id = Column(String, index=True, nullable=True)

    date_saisie = Column(Date)
    date_operation = Column(Date)
    description = Column(String)
    raw_description = Column(String, nullable=True, index=True) # Libellé bancaire brut original
    
    amount = Column(Float) # Always positive/absolute value
    
    type = Column(String) # "expense_fixed", "expense_var", "income", "transfer", "neutral"
    category = Column(String, nullable=True)
    
    reconciliation_date = Column(Date, nullable=True) # null if not reconciled
    
    is_monthly = Column(Boolean, default=False)
    is_yearly = Column(Boolean, default=False)
    is_bimonthly = Column(Boolean, default=False)
    
    recurrence_day_1 = Column(Integer, nullable=True)
    recurrence_day_2 = Column(Integer, nullable=True)
    
    attachments = Column(String, nullable=True) # JSON or comma-separated paths
    check_slip_number = Column(String, nullable=True)
    
    from_account_id = Column(Integer, ForeignKey("accounts.id"), nullable=True)
    to_account_id = Column(Integer, ForeignKey("accounts.id"), nullable=True)
    
    recurrence_id = Column(Integer, ForeignKey("recurrence_templates.id"), nullable=True)
    
    # Budget project assignment (optional — for project-type envelopes)
    budget_id = Column(Integer, ForeignKey("budgets.id"), nullable=True, index=True)

    # Manual override for paycheck detection (True = is paycheck, False = not paycheck, None = default/heuristic)
    is_salary = Column(Boolean, nullable=True, default=None)

    # Skipped recurring occurrence flag (True = skipped/paused, False/None = regular)
    is_skipped = Column(Boolean, default=False, nullable=True)

    # Note / commentaire d'ajustement ou d'historique
    comment = Column(String, nullable=True)

    # Multi-currency support
    original_amount = Column(Float, nullable=True)
    original_currency = Column(String, nullable=True)

    # Phase 9: Multi-user audit (org mode)
    created_by = Column(String, nullable=True)     # Org user name who created
    modified_by = Column(String, nullable=True)     # Last org user who modified
    created_at = Column(String, nullable=True)      # ISO timestamp of creation
    modified_at = Column(String, nullable=True)      # ISO timestamp of last modification

    # Cross-profile transfer link (passerelle inter-profils)
    cross_profile_link_id = Column(String, nullable=True, index=True)
    cross_profile_id = Column(String, nullable=True)
    cross_profile_label = Column(String, nullable=True)
    cross_profile_status = Column(String, nullable=True)   # "pending" | "accepted" | "rejected"
    # Auto-Pilot / Full-Auto ingestion review flag
    needs_review = Column(Boolean, default=False, nullable=False, index=True)
    confidence_score = Column(Float, nullable=True)


class GlobalConfig(Base):
    __tablename__ = "global_config"
    
    key = Column(String, primary_key=True)
    value = Column(String)

class ExchangeRate(Base):
    __tablename__ = "exchange_rates"

    id = Column(Integer, primary_key=True, index=True)
    from_currency = Column(String, nullable=False, index=True) # e.g. "USD"
    to_currency = Column(String, nullable=False, index=True)   # e.g. "EUR"
    rate = Column(Float, nullable=False)                        # 1 USD = rate EUR
    updated_at = Column(DateTime, default=_utcnow, onupdate=_utcnow)

class Category(Base):
    __tablename__ = "categories"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, unique=True, index=True)
    type = Column(String) # For grouping: expense_fixed, expense_var, income, neutral
    is_closed = Column(Boolean, default=False)

class RecurrenceTemplate(Base):
    __tablename__ = "recurrence_templates"

    id = Column(Integer, primary_key=True, index=True)
    description = Column(String)
    amount = Column(Float)
    type = Column(String)
    category = Column(String, nullable=True)
    frequency = Column(String) # "Monthly", "Yearly", etc.
    day_of_month = Column(Integer, nullable=True)
    month_of_year = Column(Integer, nullable=True) # for yearly
    max_occurrences = Column(Integer, nullable=True)
    is_closed = Column(Boolean, default=False)
    # Mois sans prélèvement (« 11,12 ») : aucune prévision n'est générée ces mois-là
    excluded_months = Column(MonthList, nullable=True)
    
    from_account_id = Column(Integer, ForeignKey("accounts.id"), nullable=True)
    to_account_id = Column(Integer, ForeignKey("accounts.id"), nullable=True)

class ForecastSnapshot(Base):
    """Prévision figée d'une période, pour comparer le réel à ce qui était prévu sur le Cockpit."""
    __tablename__ = "forecast_snapshots"
    __table_args__ = (UniqueConstraint("scope", "period_start", name="uq_forecast_snapshot_scope_period"),)

    id = Column(Integer, primary_key=True, index=True)
    scope = Column(String, nullable=False)  # "all" ou "account:<id>"
    period_kind = Column(String, nullable=False)  # "cycle", "month" ou "exercise"
    period_start = Column(Date, nullable=False)
    period_end = Column(Date, nullable=False)
    created_on = Column(Date, nullable=False)
    points = Column(Text, nullable=False)  # JSON : [{date, balance, tolerance}]
    recent_history = Column(Boolean, default=False)


class Budget(Base):
    """Enveloppe budgétaire (spending), projet ou tirelire (savings)."""
    __tablename__ = "budgets"
    __table_args__ = (
        CheckConstraint(
            "envelope_type IN ('spending', 'savings')",
            name="ck_budget_envelope_type"
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False)                    # Free label (ex: "Vacances St Malo")
    monthly_amount = Column(
        Float,
        nullable=False,
        comment=(
            "Montant cible de l'enveloppe. Sémantique selon le type : "
            "monthly → budget mensuel ; yearly → budget annuel total ; "
            "savings (tirelire) → objectif d'épargne global."
        )
    )
    period = Column(String, default="monthly")               # monthly / yearly / indefinite / custom
    is_project = Column(Boolean, default=False)              # True = tracked via budget_id on transactions
    is_closed = Column(Boolean, default=False)               # Manual closure by user
    start_date = Column(Date, nullable=True)                 # For custom period envelopes
    end_date = Column(Date, nullable=True)                   # For custom period envelopes
    account_ids = Column(String, nullable=True)              # JSON list of account IDs (org mode), null = global
    envelope_type = Column(String, default="spending")        # "spending" (classic) or "savings" (piggy bank / tirelire)
    is_locked = Column(Boolean, default=False)                # Protection contre le recalibrage automatique Auto-Pilote
    base_annual_amount = Column(Float, nullable=True)         # Montant de référence annuel pour la borne de dérive cumulée (±25%/an)
    icon = Column(String, nullable=True)                      # Icône choisie à la main (nom du symbole) ; vide = déduite du nom

class BudgetCategory(Base):
    """Many-to-many: each row links a budget to one category name."""
    __tablename__ = "budget_categories"
    __table_args__ = (
        Index("ix_budget_category_unique", "budget_id", "category_name", unique=True),
    )

    id = Column(Integer, primary_key=True, index=True)
    budget_id = Column(Integer, ForeignKey("budgets.id"), nullable=False)
    category_name = Column(String, nullable=False)

class BudgetAllocation(Base):
    """Manual fund allocations for savings-type envelopes (piggy banks)."""
    __tablename__ = "budget_allocations"

    id = Column(Integer, primary_key=True, index=True)
    budget_id = Column(Integer, ForeignKey("budgets.id"), nullable=False)
    amount = Column(Float, nullable=False)         # Positive = deposit, Negative = withdrawal
    date = Column(Date, nullable=False)
    note = Column(String, nullable=True)            # Ex: "Mise de côté mars"
    account_id = Column(Integer, ForeignKey("accounts.id"), nullable=True) # Account/livret backing these savings funds
    created_at = Column(String, nullable=True)      # ISO timestamp

class OrgUser(Base):
    """Phase 9: Organisation mode users (passwordless)."""
    __tablename__ = "org_users"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, unique=True, nullable=False)
    is_active = Column(Boolean, default=True)
    sort_order = Column(Integer, default=0)

class ChatSession(Base):
    __tablename__ = "chat_sessions"
    id = Column(Integer, primary_key=True, index=True)
    title = Column(String, default="Nouvelle conversation")
    role = Column(String, default="advisor")
    compressed_context = Column(Text, nullable=True)
    # Compression v2: track compression state without deleting messages
    last_compressed_message_id = Column(Integer, nullable=True)  # ID of last message included in compression
    bubble_after_id = Column(Integer, nullable=True)              # ID of the last compressed message (bubble placed after this)
    compressing = Column(Boolean, default=False)                  # True while compression is running
    compression_stack = Column(Text, nullable=True)              # JSON array of prior {context, after_id} entries
    created_at = Column(DateTime, default=_utcnow)

    messages = relationship("ChatMessage", back_populates="session", cascade="all, delete-orphan")

class ChatMessage(Base):
    __tablename__ = "chat_messages"
    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("chat_sessions.id", ondelete="CASCADE"), nullable=False)
    role = Column(String)  # "user" or "assistant"
    content = Column(Text)
    timestamp = Column(DateTime, default=_utcnow)
    entity_snapshots = Column(Text, nullable=True)  # JSON: {type:name -> {type,id,name,snapshot_year,snapshot_month,...}}
    applied_actions = Column(Text, nullable=True)   # JSON: list of executed action IDs, e.g. ["act_12_0"]
    variants = Column(Text, nullable=True)          # JSON list: [{"content": "...", "timestamp": "...", "origin": "initial|regenerated|auto_correction"}]
    active_variant_index = Column(Integer, default=0, nullable=False)

    session = relationship("ChatSession", back_populates="messages")

    def get_variants_list(self) -> list:
        """Retourne la liste structurée des variantes du message (ou 1 variante initiale si non défini)."""
        if self.variants:
            try:
                import json
                data = json.loads(self.variants)
                if isinstance(data, list) and len(data) > 0:
                    return data
            except Exception:
                pass
        return [{
            "content": self.content or "",
            "timestamp": self.timestamp.isoformat() if self.timestamp else None,
            "origin": "initial"
        }]

    def set_active_variant(self, index: int) -> bool:
        """Bascule la variante active et met à jour content en miroir direct."""
        v_list = self.get_variants_list()
        if 0 <= index < len(v_list):
            self.active_variant_index = index
            self.content = v_list[index].get("content", self.content)
            return True
        return False



class Notification(Base):
    __tablename__ = "notifications"
    id = Column(Integer, primary_key=True, index=True)
    type = Column(String)  # 'system', 'ai_report', 'bank_sync', 'bank_sync_error', 'file_import', etc.
    title = Column(String)
    content = Column(Text)
    detailed_content = Column(Text, nullable=True)
    link_data = Column(Text, nullable=True)  # JSON field containing click action metadata (e.g. {"session_id": 123})
    is_read = Column(Boolean, default=False)
    is_archived = Column(Boolean, default=False, nullable=False, index=True)
    archived_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=_utcnow)


class ActionHistory(Base):
    __tablename__ = "action_history"
    id = Column(Integer, primary_key=True, index=True)
    timestamp = Column(DateTime, default=_utcnow)
    entity_type = Column(String, nullable=False)   # "transaction", "account", "category", "budget", "budget_allocation", "recurrence_template", "org_user"
    entity_id = Column(Integer, nullable=False)
    action_type = Column(String, nullable=False)    # "CREATE", "UPDATE", "DELETE"
    previous_state = Column(Text, nullable=True)    # JSON snapshot before action
    new_state = Column(Text, nullable=True)         # JSON snapshot after action
    is_undone = Column(Boolean, default=False)
    user_name = Column(String, nullable=True)       # Org user name if active

class AIFact(Base):
    __tablename__ = "ai_facts"
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("org_users.id"), nullable=True)
    session_id = Column(Integer, ForeignKey("chat_sessions.id", ondelete="CASCADE"), nullable=True)
    fact_key = Column(String, nullable=False, index=True)
    fact_value = Column(String, nullable=False)
    valid_until = Column(Date, nullable=True)  # dernier jour où le fait est vrai (fait temporaire) ; ensuite plus montré au modèle
    created_at = Column(DateTime, default=_utcnow)
    updated_at = Column(DateTime, default=_utcnow, onupdate=_utcnow)


class Scenario(Base):
    """Bac à sable prévisionnel : Scénario What-If contenant plusieurs événements financiers simulés."""
    __tablename__ = "scenarios"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False)
    description = Column(Text, nullable=True)
    color = Column(String, default="#8b5cf6")
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime, default=_utcnow)
    updated_at = Column(DateTime, default=_utcnow, onupdate=_utcnow)

    events = relationship("ScenarioEvent", back_populates="scenario", cascade="all, delete-orphan", order_by="ScenarioEvent.start_date")


class ScenarioEvent(Base):
    """Événement financier simulé (dépense/recette unique, récurrente ou variation en %) au sein d'un scénario."""
    __tablename__ = "scenario_events"

    id = Column(Integer, primary_key=True, index=True)
    scenario_id = Column(Integer, ForeignKey("scenarios.id", ondelete="CASCADE"), nullable=False, index=True)
    label = Column(String, nullable=False)
    event_type = Column(String, nullable=False)  # "one_off_expense", "one_off_income", "recurring_expense", "recurring_income", "percentage_adjustment"
    amount = Column(Float, nullable=False, default=0.0)
    account_id = Column(Integer, ForeignKey("accounts.id"), nullable=True)
    category = Column(String, nullable=True)
    start_date = Column(Date, nullable=False)
    end_date = Column(Date, nullable=True)
    duration_months = Column(Integer, nullable=True)
    is_active = Column(Boolean, default=True)
    notes = Column(Text, nullable=True)
    created_at = Column(DateTime, default=_utcnow)
    updated_at = Column(DateTime, default=_utcnow, onupdate=_utcnow)

    scenario = relationship("Scenario", back_populates="events")


class BankConnection(Base):
    """Connexion bancaire synchronisée via Woob (identifiants chiffrés dans global_config)."""
    __tablename__ = "bank_connections"

    id = Column(Integer, primary_key=True, index=True)
    backend = Column(String, nullable=False, index=True)   # "cragr", "boursorama", "bnp", etc.
    label = Column(String, nullable=False)                  # Nom libre ("Mon Crédit Agricole")
    website = Column(String, nullable=True)                 # Sous-domaine ou caisse si applicable
    is_active = Column(Boolean, default=True)
    last_sync_at = Column(DateTime, nullable=True)
    last_sync_status = Column(String, nullable=True)        # "success", "error", "2fa_required"
    last_sync_count = Column(Integer, default=0)            # Nombre d'opérations importées lors du dernier sync
    last_error = Column(Text, nullable=True)
    account_mapping = Column(Text, nullable=True)           # JSON {remote_account_id: omnibank_account_id}
    created_at = Column(DateTime, default=_utcnow)


class BankLabelMapping(Base):
    """Base de connaissances locale / Dictionnaire d'apprentissage pour la correspondance des libellés bancaires."""
    __tablename__ = "bank_label_mappings"

    id = Column(Integer, primary_key=True, index=True)
    raw_pattern = Column(String, unique=True, index=True, nullable=False) # Motif normalisé (ex: "FULLI", "SAS SPB", "CARREFOUR")
    clean_description = Column(String, nullable=True)                     # Nom propre choisi (ex: "Fulli - Péages", "Assurance Téléphone")
    category = Column(String, nullable=True)                              # Catégorie associée (ex: "Transports", "Assurances")
    is_ignored = Column(Boolean, default=False, nullable=False)          # Si True, ne jamais suggérer automatiquement pour ce motif
    is_manual = Column(Boolean, default=False, nullable=False)           # Si True, règle sanctuarisée créée/éditée manuellement par l'utilisateur
    is_multi_category = Column(Boolean, default=False, nullable=False)   # Si True, marchand caméléon (nom nettoyé sans catégorie imposée)
    category_counts = Column(Text, nullable=True)                        # Distribution JSON des catégories {cat: count} pour apprentissage progressif
    match_count = Column(Integer, default=1)                              # Compteur de renforcement / fréquence
    last_used_at = Column(DateTime, default=_utcnow, onupdate=_utcnow)
    created_at = Column(DateTime, default=_utcnow)


class AutopilotDecisionLog(Base):
    """Journal d'audit et de traçabilité des décisions du mode Auto-Pilote (réversibilité & rollback)."""
    __tablename__ = "autopilot_decision_log"
    __table_args__ = (
        Index("ix_autopilot_decision_log_entity", "entity_type", "entity_id"),
        Index("ix_autopilot_decision_log_created_at", "created_at"),
    )

    id = Column(Integer, primary_key=True, index=True)
    batch_id = Column(String, nullable=False, index=True)         # UUID v4 du cycle de synchronisation
    decision_type = Column(String, nullable=False)               # "reconciliation", "new_entry", "recurrence_promotion", "budget_recalibration"
    action = Column(String, nullable=False)                      # "AUTO_COMMIT", "SUGGESTED", "DISMISSED", "ROLLED_BACK"
    entity_type = Column(String, nullable=False)                 # "transaction", "recurrence_template", "budget"
    entity_id = Column(Integer, nullable=True)                   # ID de l'entité affectée
    conn_id = Column(Integer, nullable=True)                     # ID de connexion bancaire (-1 si import fichier)
    account_id = Column(Integer, nullable=True)                  # Compte concerné
    raw_snapshot = Column(Text, nullable=True)                   # JSON sérialisé de l'état avant décision pour rollback
    confidence_score = Column(Float, nullable=True)              # Score de certitude (0-100)
    is_undone = Column(Boolean, default=False, nullable=False)   # True si décision annulée/rollback
    undone_at = Column(DateTime, nullable=True)                  # Timestamp du rollback
    created_at = Column(DateTime, default=_utcnow)


class PushSubscription(Base):
    """Abonnement Web Push (VAPID) pour les navigateurs et PWA en HTTPS."""
    __tablename__ = "push_subscriptions"

    id = Column(Integer, primary_key=True, index=True)
    endpoint = Column(String, unique=True, nullable=False)
    p256dh = Column(String, nullable=False)
    auth = Column(String, nullable=False)
    categories_json = Column(Text, nullable=False)
    lang = Column(String, default="fr", nullable=False)
    user_agent = Column(String, nullable=True)
    created_at = Column(DateTime, default=_utcnow)
    last_success_at = Column(DateTime, nullable=True)
    failure_count = Column(Integer, default=0, nullable=False)


class NotificationPollToken(Base):
    """Jeton révocable strictement limité au comptage des nouvelles notifications sur mobile."""
    __tablename__ = "notification_poll_tokens"

    id = Column(Integer, primary_key=True, index=True)
    token_hash = Column(String, unique=True, index=True, nullable=False)
    device_label = Column(String, nullable=True)
    created_at = Column(DateTime, default=_utcnow)
    last_used_at = Column(DateTime, nullable=True)


# ── Règles tenues à l'écriture, d'où que vienne la modification ──────────────────────────────

def bank_line_accounts(db) -> dict:
    """{début d'une ligne de la banque: numéro du compte suivi}, d'après les connexions."""
    accounts = {}
    for backend, mapping in db.query(BankConnection.backend, BankConnection.account_mapping):
        try:
            accounts.update({f"woob_{backend}_{remote}": int(local) for remote, local in json.loads(mapping or "{}").items() if local})
        except (ValueError, TypeError, AttributeError):
            continue
    return accounts


def bank_line_account(db, line, accounts=None):
    """Compte suivi d'où vient cette ligne de la banque, None s'il est inconnu."""
    accounts = bank_line_accounts(db) if accounts is None else accounts
    return accounts.get((line or "").replace("woob_coming_", "woob_").rpartition("_")[0])


def _release_lines_of_left_accounts(db, tx, accounts: dict) -> None:
    """Virement relié à tort puis corrigé : la ligne du compte qui n'y est plus redevient libre, sinon elle ne
    compterait plus nulle part."""
    held = [line for line in (tx.csv_id, tx.mirror_csv_id) if line]
    kept = [line for line in held if
            bank_line_account(db, line, accounts) in (None, tx.from_account_id, tx.to_account_id)]
    if tx.from_account_id is None or tx.to_account_id is None:
        kept = kept[:1]
    if kept:  # les deux comptes changés : l'opération garde sa première ligne, comme une opération ordinaire
        tx.csv_id, tx.mirror_csv_id = (kept + [None])[:2]
        announced = [line for line in held if line.startswith("woob_coming_")]
        if len(announced) < len(held) and kept == announced:
            tx.reconciliation_date = None  # la ligne passée est partie : celle qui reste n'est encore qu'annoncée
    else:
        tx.mirror_csv_id = None


@event.listens_for(Session, "before_flush")
def _keep_bank_lines_and_ids_sound(db, _context, _instances):
    accounts = None
    for tx in db.dirty:
        if isinstance(tx, Transaction) and tx.mirror_csv_id:
            state = inspect(tx).attrs
            if state.from_account_id.history.has_changes() or state.to_account_id.history.has_changes():
                accounts = bank_line_accounts(db) if accounts is None else accounts
                _release_lines_of_left_accounts(db, tx, accounts)
    new = [tx for tx in db.new if isinstance(tx, Transaction) and tx.id is None]
    if new:
        # SQLite redonne le numéro de la dernière opération supprimée : la nouvelle hériterait de son journal
        last = db.query(func.max(Transaction.id)).scalar() or 0
        told = max(db.query(func.max(log.entity_id)).filter(log.entity_type == "transaction").scalar() or 0
                   for log in (AutopilotDecisionLog, ActionHistory))
        if told > last:
            for number, tx in enumerate(new, told + 1):
                tx.id = number
