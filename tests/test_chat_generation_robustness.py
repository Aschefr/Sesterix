"""Robustesse de la boucle de génération : fusion des tours, outil en échec, raisonnement non rejoué."""
import asyncio
import re
import json

import httpx
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.models import Account, Base, ChatSession, ChatMessage
from app.services.chat import chat_orchestrator as orch
from app.services.chat.tools import dispatch
from app.services.chat.chat_orchestrator import merge_phase_texts
from app.services.chat.thinking import without_thinking


def test_merge_skips_paragraphs_already_written():
    first = "### Diagnostic\n\nVotre reste à vivre est de **120 €**.\n\nDeux enveloppes dépassent."
    second = "Votre reste à vivre est de 120 € !\n\nLa prochaine paie arrive le 29."
    merged = merge_phase_texts(first, second)
    assert merged.count("reste à vivre") == 1
    assert merged.endswith("La prochaine paie arrive le 29.")


def test_merge_full_restatement_keeps_single_copy():
    text = "Paragraphe A.\n\nParagraphe B."
    assert merge_phase_texts(text, text) == text
    assert merge_phase_texts("", "Réponse") == "Réponse"
    assert merge_phase_texts("Analyse", "") == "Analyse"


def _thinking_phase(n):
    """Un tour tel que le flux l'écrit : la réflexion finit par un saut de ligne, donc </think> est seul dans
    son paragraphe."""
    return f"<think>\nÉtape {n}.\n\nJe consulte l'outil {n}.\n\n</think>\n\n"


def _assert_only_visible(text, expected):
    assert text.count("<think>") == text.count("</think>")
    assert without_thinking(text).strip() == expected
    assert without_thinking(text, unclosed=True).strip() == expected


def test_merge_keeps_every_thinking_block_closed():
    merged = ""
    for n in range(1, 5):
        merged = merge_phase_texts(merged, _thinking_phase(n))
    merged = merge_phase_texts(merged, "Votre solde est de 1 200 €.")
    assert merged.count("<think>") == 4
    assert all(f"Je consulte l'outil {n}." in merged for n in range(1, 5))
    _assert_only_visible(merged, "Votre solde est de 1 200 €.")


def test_merge_compares_visible_paragraphs_only_with_visible_ones():
    first = "<think>\nLe solde est bon.\n\n</think>\n\nVotre reste à vivre est de **120 €**."
    second = ("<think>\nVotre reste à vivre est de 120 €.\n\n</think>\n\n"
              "Votre reste à vivre est de 120 € !\n\nLe solde est bon.")
    merged = merge_phase_texts(first, second)
    # Répété dans le texte visible : retiré ; déjà pensé mais jamais écrit : gardé
    _assert_only_visible(merged, "Votre reste à vivre est de **120 €**.\n\nLe solde est bon.")
    assert merge_phase_texts(merged, merged) == merged


def test_merge_closes_thinking_left_open():
    merged = merge_phase_texts("<think>\nJe cherche", "<think>\nJe cherche encore\n</think>\n\nRéponse.")
    _assert_only_visible(merged, "Réponse.")
    _assert_only_visible(merge_phase_texts("Réponse.", "<think>\nJe vérifie"), "Réponse.")


class _FakeOllama:
    """Ollama simulé au niveau HTTP : tour 1 = raisonnement + appel d'outil, tour 2 = réponse."""
    def __init__(self, turns, json_answers=()):
        self.turns = turns
        self.payloads = []
        # Réponses aux demandes en JSON structuré (paramètre format), dans l'ordre
        self.json_answers = list(json_answers)
        self.json_payloads = []

    async def post(self, url, json=None):
        self.json_payloads.append(json)
        answer = self.json_answers.pop(0) if self.json_answers else {}
        return httpx.Response(200, json={"message": {"content": _json.dumps(answer)}, "done": True},
                              request=httpx.Request("POST", url))

    def stream(self, method, url, json=None, timeout=None):
        self.payloads.append(json)
        lines = self.turns[min(len(self.payloads), len(self.turns)) - 1]
        outer = self

        class _Resp:
            status_code = 200

            async def __aenter__(self):
                return self

            async def __aexit__(self, *a):
                return False

            async def aiter_lines(self):
                for l in lines:
                    yield _json.dumps(l)
        return _Resp()

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False


_json = json

TURNS = [
    [{"message": {"thinking": "je réfléchis"}},
     {"message": {"content": "", "tool_calls": [{"function": {"name": "get_account_balances", "arguments": {}}}]}},
     {"message": {"content": ""}, "done": True}],
    [{"message": {"content": "Réponse finale."}, "done": True}],
]


@pytest.fixture
def gen_env(monkeypatch):
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    monkeypatch.setattr(orch, "get_engine", lambda pid: engine)
    monkeypatch.setattr(orch, "get_ollama_config", lambda db: {
        "enabled": True, "url": "http://x", "model": "m", "temperature": 0.2, "num_ctx": 32768})
    monkeypatch.setattr(orch, "load_system_prompt", lambda *a, **k: "SYSTEM")
    monkeypatch.setattr(orch, "build_entity_snapshots", lambda *a, **k: None)

    class _NoThread:
        def __init__(self, *a, **k):
            pass

        def start(self):
            pass
    monkeypatch.setattr(orch.threading, "Thread", _NoThread)
    db = sessionmaker(bind=engine)()
    s = ChatSession(role="advisor", title="Test")
    db.add(s)
    db.commit()
    u = ChatMessage(session_id=s.id, role="user", content="Mes soldes ?")
    db.add(u)
    db.commit()
    yield s.id, u.id, db
    db.close()


def _generate(monkeypatch, gen_env, tool_impl):
    sid, uid, db = gen_env
    fake = _FakeOllama(TURNS)
    monkeypatch.setattr(orch.httpx, "AsyncClient", lambda *a, **k: fake)
    monkeypatch.setattr(dispatch, "get_account_balances_tool", tool_impl)
    q = asyncio.Queue()
    req = orch.ChatSendMessage(content="Mes soldes ?", lang="fr")
    asyncio.run(orch._run_generation_task(sid, req, q, {}, "p", uid))
    events = []
    while not q.empty():
        c = q.get_nowait()
        if c:
            events.append(c)
    db.expire_all()
    answer = db.query(ChatMessage).filter(ChatMessage.session_id == sid, ChatMessage.role == "assistant").first()
    return fake, events, answer


def test_failing_tool_does_not_abort_the_answer(monkeypatch, gen_env):
    def boom(db):
        raise ValueError("NoneType has no attribute balance")
    fake, events, answer = _generate(monkeypatch, gen_env, boom)
    assert answer is not None and "Réponse finale." in answer.content
    assert not any('"error"' in e for e in events), events
    tool_msgs = [m for m in fake.payloads[1]["messages"] if m.get("role") == "tool"]
    assert json.loads(tool_msgs[0]["content"])["error"] == "tool_failed"
    assert "NoneType" not in tool_msgs[0]["content"]


def test_reasoning_is_not_sent_back_to_the_model(monkeypatch, gen_env):
    fake, events, answer = _generate(monkeypatch, gen_env, lambda db: {"accounts": []})
    assistant_turn = [m for m in fake.payloads[1]["messages"] if m.get("role") == "assistant"][0]
    assert "<think>" not in assistant_turn["content"]
    assert "je réfléchis" not in assistant_turn["content"]


@pytest.mark.parametrize("tool_turns", [3, 4], ids=["reponse_directe", "synthese_forcee"])
def test_thinking_before_each_tool_call_stays_out_of_the_answer(monkeypatch, gen_env, tool_turns):
    """Modèle qui réfléchit avant chaque appel : ni la réponse enregistrée ni l'écran ne montrent sa réflexion.
    Après quatre tours d'outils sans réponse, la synthèse forcée doit bien être demandée."""
    sid, uid, db = gen_env

    def think(n):
        return {"message": {"thinking": f"Étape {n} : je regarde ce que je sais déjà avant de continuer.\n\n"
                                        f"Il me manque encore des chiffres, je consulte donc l'outil {n} pour les lire.\n\n"}}
    turns = [[think(n),
              {"message": {"content": "", "tool_calls": [{"function": {"name": "get_account_balances", "arguments": {}}}]}},
              {"message": {"content": ""}, "done": True}] for n in range(1, tool_turns + 1)]
    # « (ID 3) » est retiré après coup : le texte fusionné est alors renvoyé à l'écran (_replace_on_screen)
    turns.append([think(tool_turns + 1), {"message": {"content": "Votre solde est de 1 200 € (ID 3)."}, "done": True}])
    fake = _FakeOllama(turns)
    monkeypatch.setattr(orch.httpx, "AsyncClient", lambda *a, **k: fake)
    monkeypatch.setattr(dispatch, "get_account_balances_tool", lambda db: {"accounts": []})
    q = asyncio.Queue()
    asyncio.run(orch._run_generation_task(sid, orch.ChatSendMessage(content="Mes soldes ?", lang="fr"), q, {}, "p", uid))
    screen, replaced = "", False
    while not q.empty():
        c = q.get_nowait()
        if c and c.startswith("data: {"):
            event = json.loads(c[6:])
            if event.get("clear_text"):
                screen, replaced = "", True
            screen += event.get("content") or ""
    db.expire_all()
    answer = db.query(ChatMessage).filter(ChatMessage.session_id == sid, ChatMessage.role == "assistant").first()
    saved = re.sub(r"<!--.*?-->", "", answer.content, flags=re.DOTALL)
    assert replaced
    assert len(fake.payloads) == tool_turns + 1
    assert saved.count("<think>") == tool_turns + 1
    _assert_only_visible(saved, "Votre solde est de 1 200 €.")
    _assert_only_visible(screen, "Votre solde est de 1 200 €.")


def test_no_guessed_action_when_model_already_called_one(monkeypatch, gen_env):
    """Live case: transfer prepared by the model, prose mentions the earlier bridge -> no extra reversed card."""
    sid, uid, db = gen_env
    turns = [
        [{"message": {"content": "", "tool_calls": [{"function": {"name": "create_planned_transfer", "arguments": {
            "from_account": "Compte Courant", "to_account": "Livret A", "amount": 250, "date_operation": "2026-11-30"}}}]}},
         {"message": {"content": ""}, "done": True}],
        [{"message": {"content": "J'ai préparé l'enregistrement du virement de précaution de 250 € depuis votre Livret A "
                                 "vers votre Compte Courant. Veuillez l'examiner et le valider ci-dessous."}, "done": True}],
    ]
    fake = _FakeOllama(turns)
    monkeypatch.setattr(orch.httpx, "AsyncClient", lambda *a, **k: fake)
    monkeypatch.setattr(dispatch, "create_planned_transfer_tool", lambda db, **k: {"status": "pending_validation"})
    q = asyncio.Queue()
    asyncio.run(orch._run_generation_task(sid, orch.ChatSendMessage(content="x", lang="fr"), q, {}, "p", uid))
    db.expire_all()
    answer = db.query(ChatMessage).filter(ChatMessage.session_id == sid, ChatMessage.role == "assistant").first()
    assert answer.content.count("```action") == 1


PROMISE = ("J'ai préparé un virement de 250 € de votre Compte Courant vers votre Livret A, prévu le 30 novembre. "
           "Vous pouvez l'examiner et la valider ci-dessous.")


def _run_turns(monkeypatch, gen_env, turns, json_answers=()):
    sid, uid, db = gen_env
    fake = _FakeOllama(turns, json_answers)
    monkeypatch.setattr(orch.httpx, "AsyncClient", lambda *a, **k: fake)
    monkeypatch.setattr(dispatch, "create_planned_transfer_tool", lambda db, **k: {"status": "pending_validation"})
    q = asyncio.Queue()
    asyncio.run(orch._run_generation_task(sid, orch.ChatSendMessage(content="Oui, enregistrez-le.", lang="fr"), q, {}, "p", uid))
    streamed = ""
    while not q.empty():
        c = q.get_nowait()
        if c and c.startswith("data: {"):
            streamed += json.loads(c[6:]).get("content", "")
    db.expire_all()
    answer = db.query(ChatMessage).filter(ChatMessage.session_id == sid, ChatMessage.role == "assistant").first()
    return fake, streamed, answer.content


def test_promised_action_without_call_is_requested_from_the_model(monkeypatch, gen_env):
    turns = [
        [{"message": {"content": PROMISE}, "done": True}],
        [{"message": {"content": "", "tool_calls": [{"function": {"name": "create_planned_transfer", "arguments": {
            "from_account": "Compte Courant", "to_account": "Livret A", "amount": 250, "date_operation": "2026-11-30"}}}]}},
         {"message": {"content": "Texte de relance à ne pas afficher"}, "done": True}],
    ]
    fake, streamed, content = _run_turns(monkeypatch, gen_env, turns)
    assert len(fake.payloads) == 2
    assert "[Message automatique]" in fake.payloads[1]["messages"][-1]["content"]
    actions = re.findall(r"```action\s*(.*?)\s*```", content, re.S)
    assert len(actions) == 1
    params = json.loads(actions[0])["params"]
    assert (params["from_account"], params["to_account"], params["date_operation"]) == ("Compte Courant", "Livret A", "2026-11-30")
    assert content.count("J'ai préparé") == 1
    assert "relance" not in content and "relance" not in streamed


NO_CALL_TURNS = [
    [{"message": {"content": PROMISE}, "done": True}],
    [{"message": {"content": "D'accord."}, "done": True}],
]


def test_promised_action_still_not_called_is_filled_as_json(monkeypatch, gen_env):
    """gemma4:e4b annonce le virement sans jamais appeler l'outil, même relancé, mais remplit bien un formulaire
    imposé : l'action annoncée est demandée en JSON structuré, avec les comptes existants pour seuls choix."""
    _, _, db = gen_env
    db.add_all([Account(name="Compte Courant", type="checking"), Account(name="Livret A", type="savings"),
                Account(name="Vieux compte", type="checking", is_closed=True)])
    db.commit()
    transfer = {"from_account": "Compte Courant", "to_account": "Livret A", "amount": 250, "date_operation": "2026-11-30"}
    fake, streamed, content = _run_turns(monkeypatch, gen_env, NO_CALL_TURNS,
                                         [{"actions": ["create_planned_transfer"]}, transfer])

    actions = re.findall(r"```action\s*(.*?)\s*```", content, re.S)
    assert len(actions) == 1
    card = json.loads(actions[0])
    assert card["action"] == "create_planned_transfer"
    assert {k: card["params"][k] for k in transfer} == transfer
    assert card["params"]["category"] == "Virement interne"
    assert "n'a pas pu être préparée" not in content
    pick, fill = fake.json_payloads
    assert "Oui, enregistrez-le." in pick["messages"][0]["content"] and "J'ai préparé un virement" in pick["messages"][0]["content"]
    assert fill["format"]["properties"]["from_account"]["enum"] == ["Compte Courant", "Livret A"]


def test_promised_action_not_filled_either_gets_a_notice_not_a_guess(monkeypatch, gen_env):
    fake, streamed, content = _run_turns(monkeypatch, gen_env, NO_CALL_TURNS, [{"actions": ["none"]}])
    assert len(fake.json_payloads) == 1
    assert "```action" not in content
    assert "n'a pas pu être préparée" in content
    assert "D'accord." not in content


def test_incomplete_json_action_gets_a_notice(monkeypatch, gen_env):
    _, _, db = gen_env
    db.add_all([Account(name="Compte Courant", type="checking"), Account(name="Livret A", type="savings")])
    db.commit()
    same_account = {"from_account": "Livret A", "to_account": "Livret A", "amount": 250}
    fake, streamed, content = _run_turns(monkeypatch, gen_env, NO_CALL_TURNS,
                                         [{"actions": ["create_planned_transfer"]}, same_account])
    assert "```action" not in content
    assert "n'a pas pu être préparée" in content


# --- Garde-fou mémoire : « c'est noté » sans appel de store_financial_fact (gemma4:e4b, 40 fois sur 40) ---

from app.services.chat.memory_guard import claims_memorised  # noqa: E402


@pytest.mark.parametrize("text", [
    "J'ai enregistré que votre loyer passera à **780 €** à partir du mois prochain.",
    "C'est noté. J'ai enregistré cette préférence : un solde minimum de 500 €.",
    "C'est noté : je garde en mémoire ce projet (voiture d'occasion, 9 000 €).",
    "C'est une information importante que je note.",
    "J'ai noté ce congé sabbatique dans votre dossier.",
    "<think>rien</think>Je viens d'enregistrer ce congé sabbatique.",
    "Got it. I've saved your new rent.",    "**Ce que j'ai retenu** : congé sabbatique de janvier à juin 2027, sans salaire.",
])
def test_memory_claims_are_recognised(text):
    assert claims_memorised(text)


@pytest.mark.parametrize("text", [
    "J'ai noté que vos dépenses de loisirs ont augmenté ce mois-ci.",
    "J'ai retenu que les trois derniers mois pour la moyenne.",
    "Je note que votre reste à vivre est faible.",
    "Votre loyer de 780 € est bien pris en compte dans les récurrences.",
    "As noted above, your rent is 780 €.",
    "<think>c'est noté</think>Votre solde est de 1 200 €.",
])
def test_ordinary_remarks_are_not_memory_claims(text):
    assert not claims_memorised(text)


NOTED = "C'est noté. J'ai enregistré que votre loyer passera à 780 € le mois prochain."


def _run_memory(monkeypatch, gen_env, turns):
    stored = []
    monkeypatch.setattr(dispatch, "store_financial_fact_tool",
                        lambda db, key, value, *a, **k: stored.append((key, value)) or {"status": "success"})
    fake, streamed, content = _run_turns(monkeypatch, gen_env, turns)
    return fake, stored, content


def _store_call(key="loyer_mensuel", value="780 € à partir de décembre"):
    return {"message": {"content": "", "tool_calls": [{"function": {"name": "store_financial_fact",
                                                                    "arguments": {"key": key, "value": value}}}]}}


def test_noted_without_saving_asks_the_model_to_save(monkeypatch, gen_env):
    turns = [
        [{"message": {"content": NOTED}, "done": True}],
        [_store_call(), {"message": {"content": ""}, "done": True}],
    ]
    fake, stored, content = _run_memory(monkeypatch, gen_env, turns)
    assert len(fake.payloads) == 2
    assert "store_financial_fact" in fake.payloads[1]["messages"][-1]["content"]
    # Rien n'est écrit avant le clic : l'appel devient une carte à confirmer
    assert stored == []
    assert '"action": "store_financial_fact"' in content and "780 € à partir de décembre" in content
    assert "Rien n'est encore retenu" in content
    assert content.count("C'est noté") == 1
    assert "n'a pas été enregistrée" not in content


def test_noted_still_not_saved_gets_a_notice(monkeypatch, gen_env):
    turns = [
        [{"message": {"content": NOTED}, "done": True}],
        [{"message": {"content": "C'est noté."}, "done": True}],
    ]
    fake, stored, content = _run_memory(monkeypatch, gen_env, turns)
    assert len(fake.payloads) == 2 and stored == []
    assert "n'a pas été enregistrée dans la mémoire" in content


def test_noted_after_a_real_save_is_left_alone(monkeypatch, gen_env):
    turns = [
        [_store_call(), {"message": {"content": ""}, "done": True}],
        [{"message": {"content": NOTED}, "done": True}],
    ]
    fake, stored, content = _run_memory(monkeypatch, gen_env, turns)
    assert len(fake.payloads) == 2 and stored == [] and content.count('"action": "store_financial_fact"') == 1
    assert "[Message automatique]" not in fake.payloads[1]["messages"][-1]["content"]
    assert "n'a pas été enregistrée" not in content


@pytest.mark.parametrize("text", [
    "Souhaitez-vous que je prépare l'ajustement ?",
    "Voulez-vous que je vous prépare une simulation de ce projet ?",
])
def test_offering_to_prepare_is_not_an_announced_action(text):
    assert not orch.announces_prepared_action(text)


def test_an_announced_action_is_still_recognised_next_to_an_offer():
    assert orch.announces_prepared_action("Je vous ai préparé le virement. Voulez-vous que je prépare aussi l'enveloppe ?")


# ── Garde des réponses : « j'ai vérifié » sans consultation, « je viens de le clôturer » sans carte ──
from app.services.chat import answer_guard  # noqa: E402

CHECKED = "J'ai vérifié votre enveloppe Loisirs : vous avez dépensé 0 €, il vous reste 220 €."


@pytest.mark.parametrize("text", [CHECKED, "J'ai regardé le statut de votre enveloppe.", "Après vérification, tout va bien.",
                                  "Je vais vérifier vos prochains prélèvements.", "I've checked your balances."])
def test_lookup_claims_are_recognised(text):
    assert answer_guard.claims_lookup(text)


@pytest.mark.parametrize("text", ["Votre solde est de 1 200 €.", "Souhaitez-vous que je vérifie vos abonnements ?",
                                  "Vous pouvez vérifier ce montant à l'écran Budgets."])
def test_ordinary_sentences_are_not_lookup_claims(text):
    assert not answer_guard.claims_lookup(text)


@pytest.mark.parametrize("text", ["Je viens de le clôturer pour qu'il ne génère plus de prélèvements.",
                                  "J'ai supprimé l'enveloppe Vacances.", "Cet abonnement est désormais arrêté.",
                                  "I have closed this subscription.",
                                  "J'ai ajouté votre abonnement Disney+ de 8,99 € prélevé le 5 de chaque mois.",
                                  "I've added your Disney+ subscription."])
def test_done_claims_are_recognised(text):
    assert answer_guard.claims_done_action(text)


@pytest.mark.parametrize("text", [PROMISE, "Je n'ai rien modifié.", "Souhaitez-vous que je le clôture ?"])
def test_proposals_are_not_done_claims(text):
    assert not answer_guard.claims_done_action(text)


def _balances_call():
    return {"message": {"content": "", "tool_calls": [{"function": {"name": "get_account_balances", "arguments": {}}}]}}


def test_checked_without_lookup_is_redone_with_a_lookup(monkeypatch, gen_env):
    monkeypatch.setattr(dispatch, "get_account_balances_tool", lambda db: {"accounts": []})
    turns = [
        [{"message": {"content": CHECKED}, "done": True}],
        [_balances_call(), {"message": {"content": ""}, "done": True}],
        [{"message": {"content": "Il vous reste 70 € dans l'enveloppe Loisirs."}, "done": True}],
    ]
    fake, streamed, content = _run_turns(monkeypatch, gen_env, turns)
    assert len(fake.payloads) == 3
    assert "aucune consultation" in fake.payloads[1]["messages"][-1]["content"]
    assert "220" not in content and "Il vous reste 70 €" in content
    assert "Aucune donnée n'a été consultée" not in content


def test_checked_still_without_lookup_gets_a_notice(monkeypatch, gen_env):
    turns = [[{"message": {"content": CHECKED}, "done": True}]]
    fake, streamed, content = _run_turns(monkeypatch, gen_env, turns)
    assert len(fake.payloads) == 2
    assert "Aucune donnée n'a été consultée pour cette réponse" in content


def test_said_done_gets_a_card_and_says_nothing_is_changed_yet(monkeypatch, gen_env):
    monkeypatch.setattr(dispatch, "close_recurrence_template_tool", lambda db, **k: {"status": "pending_validation"})
    turns = [
        [{"message": {"content": "Je viens de clôturer votre abonnement Apple."}, "done": True}],
        [{"message": {"content": "", "tool_calls": [{"function": {"name": "close_recurrence_template",
                                                                  "arguments": {"template_id": 15}}}]}},
         {"message": {"content": ""}, "done": True}],
    ]
    fake, streamed, content = _run_turns(monkeypatch, gen_env, turns)
    assert "[Message automatique]" in fake.payloads[1]["messages"][-1]["content"]
    assert '"close_recurrence_template"' in content
    assert "Rien n'est encore modifié" in content


def test_grouped_tool_call_makes_the_usual_card(monkeypatch, gen_env):
    monkeypatch.setattr(dispatch, "close_recurrence_template_tool", lambda db, **k: {"status": "pending_validation"})
    turns = [
        [{"message": {"content": "", "tool_calls": [{"function": {"name": "manage_recurrence", "arguments": {
            "operation": "close", "template_id": 15}}}]}}, {"message": {"content": ""}, "done": True}],
        [{"message": {"content": "J'ai préparé la clôture. Vous pouvez l'examiner et la valider ci-dessous."}, "done": True}],
    ]
    fake, streamed, content = _run_turns(monkeypatch, gen_env, turns)
    card = json.loads(re.findall(r"```action\s*(.*?)\s*```", content, re.S)[0])
    assert card == {"action": "close_recurrence_template", "params": {"template_id": 15}}
    assert "TOOLS_USED: close_recurrence_template" in content


def test_grouped_tool_call_missing_values_makes_no_card(monkeypatch, gen_env):
    turns = [
        [{"message": {"content": "", "tool_calls": [{"function": {"name": "manage_recurrence", "arguments": {
            "operation": "create", "description": "Netflix"}}}]}}, {"message": {"content": ""}, "done": True}],
        [{"message": {"content": "Quel montant et quel jour du mois ?"}, "done": True}],
    ]
    fake, streamed, content = _run_turns(monkeypatch, gen_env, turns)
    assert "```action" not in content
    tool_msg = [m for m in fake.payloads[1]["messages"] if m["role"] == "tool"][-1]
    assert "create needs" in tool_msg["content"]


# ─── Identifiants internes retirés de la réponse (banc de décembre 2026) ───

def test_internal_ids_are_removed_from_the_answer():
    text = ('J\'ai identifié votre abonnement "Fibre Internet & Mobile" (ID 3) qui est actif. '
            'La récurrence ID 15 aussi.')
    assert answer_guard.strip_internal_refs(text) == (
        'J\'ai identifié votre abonnement "Fibre Internet & Mobile" qui est actif. La récurrence aussi.')


def test_tool_json_copied_after_the_card_is_removed():
    text = ("J'ai préparé le virement. Vous pouvez l'examiner et le valider ci-dessous.\n\n"
            '```json\n{\n  "tool_name": "create_planned_transfer",\n  "params": {"amount": 200}\n}\n```')
    assert answer_guard.strip_internal_refs(text) == (
        "J'ai préparé le virement. Vous pouvez l'examiner et le valider ci-dessous.")


def test_action_blocks_thinking_and_plain_text_are_kept():
    action = '```action\n{"action": "close_recurrence", "params": {"id": 3}}\n```'
    assert answer_guard.strip_internal_refs(action) == action
    thinking = "<think>la récurrence ID 15</think>Votre abonnement (ID 15) est actif."
    assert answer_guard.strip_internal_refs(thinking) == "<think>la récurrence ID 15</think>Votre abonnement est actif."
    plain = "Votre identifiant client et vos 3 comptes sont à jour."
    assert answer_guard.strip_internal_refs(plain) == plain
