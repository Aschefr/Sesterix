from pydantic import BaseModel, field_validator, ConfigDict, Field
from typing import Optional, List, Dict, Any
from datetime import date, datetime, timezone


def _as_utc(v: Optional[datetime]) -> Optional[datetime]:
    """Les dates enregistrées en UTC reviennent de SQLite sans fuseau : sans lui, le navigateur les lit en heure
    locale et les décale (« il y a 1 h » pour une décision de quelques minutes)."""
    if v is not None and v.tzinfo is None:
        return v.replace(tzinfo=timezone.utc)
    return v


def _validate_date_range(v: Optional[date]) -> Optional[date]:
    """Rejette les dates absurdes (avant 1900 ou après 2200)."""
    if v is None:
        return v
    if v.year < 1900 or v.year > 2200:
        raise ValueError(f"Date invalide : {v} — l'année doit être comprise entre 1900 et 2200.")
    return v

class TransactionBase(BaseModel):
    date_saisie: Optional[date] = None
    date_operation: date
    description: str
    raw_description: Optional[str] = None
    amount: float
    type: str
    category: Optional[str] = None
    reconciliation_date: Optional[date] = None
    is_monthly: bool = False
    is_yearly: bool = False
    is_bimonthly: bool = False
    recurrence_day_1: Optional[int] = None
    recurrence_day_2: Optional[int] = None
    attachments: Optional[str] = None
    check_slip_number: Optional[str] = None
    from_account_id: Optional[int] = None
    to_account_id: Optional[int] = None
    recurrence_id: Optional[int] = None
    budget_id: Optional[int] = None  # For project-type budget assignment
    created_by: Optional[str] = None
    modified_by: Optional[str] = None
    created_at: Optional[str] = None
    modified_at: Optional[str] = None
    is_salary: Optional[bool] = None
    is_skipped: Optional[bool] = False
    original_amount: Optional[float] = None
    original_currency: Optional[str] = None
    needs_review: Optional[bool] = False
    confidence_score: Optional[float] = None

    @field_validator('date_saisie', 'date_operation', 'reconciliation_date', mode='after')
    @classmethod
    def validate_dates(cls, v: Optional[date]) -> Optional[date]:
        return _validate_date_range(v)

class TransactionCreate(TransactionBase):
    pass

class TransactionUpdate(BaseModel):
    date_operation: Optional[date] = None
    description: Optional[str] = None
    raw_description: Optional[str] = None
    amount: Optional[float] = None
    type: Optional[str] = None
    category: Optional[str] = None
    reconciliation_date: Optional[date] = None
    is_bimonthly: Optional[bool] = None
    recurrence_day_1: Optional[int] = None
    recurrence_day_2: Optional[int] = None
    is_salary: Optional[bool] = None
    is_skipped: Optional[bool] = None
    original_amount: Optional[float] = None
    original_currency: Optional[str] = None
    needs_review: Optional[bool] = None
    confidence_score: Optional[float] = None
    attachments: Optional[str] = None
    check_slip_number: Optional[str] = None
    from_account_id: Optional[int] = None
    to_account_id: Optional[int] = None
    recurrence_id: Optional[int] = None
    budget_id: Optional[int] = None  # Assign/unassign to project budget
    modified_by: Optional[str] = None
    modified_at: Optional[str] = None

    @field_validator('date_operation', 'reconciliation_date', mode='after')
    @classmethod
    def validate_dates(cls, v: Optional[date]) -> Optional[date]:
        return _validate_date_range(v)

class BulkUpdateRequest(BaseModel):
    ids: List[int] = Field(min_length=1, max_length=20000)
    category: Optional[str] = None
    description: Optional[str] = Field(default=None, max_length=500)
    propagate: bool = False  # aussi les échéances suivantes des récurrences concernées
    modified_by: Optional[str] = None


class CrossProfileTransferRequest(BaseModel):
    target_profile_id: str
    target_account_id: int
    source_account_id: int
    amount: float
    date_operation: date
    description: str = "Virement inter-profil"
    category: Optional[str] = None
    created_by: Optional[str] = None

class CrossProfileValidationRequest(BaseModel):
    action: str  # "accept" or "reject"


class TransactionOut(TransactionBase):
    id: int
    # Virement entre profils : lus seulement, jamais fournis par le client
    cross_profile_link_id: Optional[str] = None
    cross_profile_id: Optional[str] = None
    cross_profile_label: Optional[str] = None
    cross_profile_status: Optional[str] = None
    csv_id: Optional[str] = None
    action_id: Optional[int] = None

    model_config = ConfigDict(from_attributes=True)

class CategoryBase(BaseModel):
    name: str
    type: str
    is_closed: bool = False

class CategoryOut(CategoryBase):
    id: int
    action_id: Optional[int] = None

    model_config = ConfigDict(from_attributes=True)

class RecurrenceTemplateBase(BaseModel):
    description: str
    amount: float
    type: str
    category: Optional[str] = None
    frequency: str
    day_of_month: Optional[int] = None
    month_of_year: Optional[int] = None
    max_occurrences: Optional[int] = None
    is_closed: bool = False
    from_account_id: Optional[int] = None
    to_account_id: Optional[int] = None
    # Mois sans prélèvement (1 à 12) : aucune prévision ces mois-là
    excluded_months: List[int] = []

    @field_validator("excluded_months", mode="before")
    @classmethod
    def _valid_months(cls, value):
        from app.services.recurrence_schedule import clean_months
        return clean_months(value)

    @field_validator("frequency", mode="before")
    @classmethod
    def _known_frequency(cls, value):
        from app.services.recurrence_schedule import normalize_frequency
        return normalize_frequency(value)

class WizardTemplateUpdate(BaseModel):
    id: int
    renew: bool
    amount: Optional[float] = None
    day_of_month: Optional[int] = None
    category: Optional[str] = None
    frequency: Optional[str] = None

class RecurrenceTemplateCreate(RecurrenceTemplateBase):
    pass

class WizardGenerateRequest(BaseModel):
    target_year: int
    updates: List[WizardTemplateUpdate]
    new_templates: List[RecurrenceTemplateCreate]
    generate_instances: bool = True

class PropagateRequest(BaseModel):
    transaction_id: int
    new_amount: float
    new_date: date

class RecurrenceCloseRequest(BaseModel):
    closure_date: Optional[date] = None

class RecurrenceFromTransactionRequest(BaseModel):
    frequency: str = "Monthly"
    max_occurrences: Optional[int] = None
    type: Optional[str] = None

class RecurrenceTemplateOut(RecurrenceTemplateBase):
    id: int
    action_id: Optional[int] = None

    model_config = ConfigDict(from_attributes=True)

class AccountBase(BaseModel):
    name: str
    type: str
    initial_balance: float
    is_closed: bool = False
    color: Optional[str] = None
    currency: Optional[str] = "EUR"
    interest_rate: Optional[float] = None
    borrowed_amount: Optional[float] = None
    monthly_payment: Optional[float] = None
    loan_end_date: Optional[date] = None
    loan_insurance: Optional[float] = None

class AccountOut(AccountBase):
    id: int
    current_balance: Optional[float] = None
    action_id: Optional[int] = None

    model_config = ConfigDict(from_attributes=True)

class ConfigItem(BaseModel):
    key: str
    value: str

class ChatSessionCreate(BaseModel):
    title: Optional[str] = None
    role: str = "advisor"

class ChatSessionUpdate(BaseModel):
    title: Optional[str] = None
    role: Optional[str] = None

class ChatSessionsBulkDelete(BaseModel):
    session_ids: List[int]

class ChatContextUpdate(BaseModel):
    compressed_context: str

class ChatRegenerateContext(BaseModel):
    instruction: Optional[str] = None  # Optional user instruction to orient the summary

class ChatSendMessage(BaseModel):
    content: str = Field(max_length=200_000)
    lang: str = "fr"
    role: Optional[str] = None
    update_last_assistant: Optional[bool] = False
    target_message_id: Optional[int] = None
    user_name: Optional[str] = None

class ChatMessageUpdate(BaseModel):
    content: str = Field(max_length=200_000)
    lang: str = "fr"

class ChatMessageVariantSwitch(BaseModel):
    variant_index: int


# Phase 9: Org Users
class OrgUserBase(BaseModel):
    name: str
    is_active: bool = True
    sort_order: int = 0

class OrgUserCreate(OrgUserBase):
    pass

class OrgUserUpdate(BaseModel):
    name: Optional[str] = None
    is_active: Optional[bool] = None
    sort_order: Optional[int] = None

class OrgUserOut(OrgUserBase):
    id: int
    action_id: Optional[int] = None

    model_config = ConfigDict(from_attributes=True)


# Phase 3: AI Facts memory editor schemas
class AIFactBase(BaseModel):
    fact_key: str
    fact_value: str
    session_id: Optional[int] = None
    user_id: Optional[int] = None

class AIFactCreate(AIFactBase):
    private_to_session: Optional[bool] = False
    user_name: Optional[str] = None
    valid_until: Optional[date] = None   # absent : la date de fin existante est gardée

class AIFactUpdate(BaseModel):
    fact_value: str

class AIFactOut(AIFactBase):
    id: int
    user_name: Optional[str] = None
    valid_until: Optional[date] = None
    noted_on: Optional[date] = None
    expired: bool = False

    model_config = ConfigDict(from_attributes=True)


class ExchangeRateBase(BaseModel):
    from_currency: str
    to_currency: str
    rate: float

class ExchangeRateCreate(ExchangeRateBase):
    pass

class ExchangeRateOut(ExchangeRateBase):
    id: int

    model_config = ConfigDict(from_attributes=True)


# ─── Simulateur & Scénarios What-If (Lot 1.C) ──────────────────────────────────
class ScenarioEventBase(BaseModel):
    label: str
    event_type: str  # "one_off_expense", "one_off_income", "recurring_expense", "recurring_income", "percentage_adjustment"
    amount: float = 0.0
    account_id: Optional[int] = None
    category: Optional[str] = None
    start_date: date
    end_date: Optional[date] = None
    duration_months: Optional[int] = None
    is_active: bool = True
    notes: Optional[str] = None

    @field_validator('start_date', 'end_date', mode='after')
    @classmethod
    def validate_dates(cls, v: Optional[date]) -> Optional[date]:
        return _validate_date_range(v)

class ScenarioEventCreate(ScenarioEventBase):
    pass

class ScenarioEventUpdate(BaseModel):
    label: Optional[str] = None
    event_type: Optional[str] = None
    amount: Optional[float] = None
    account_id: Optional[int] = None
    category: Optional[str] = None
    start_date: Optional[date] = None
    end_date: Optional[date] = None
    duration_months: Optional[int] = None
    is_active: Optional[bool] = None
    notes: Optional[str] = None

    @field_validator('start_date', 'end_date', mode='after')
    @classmethod
    def validate_dates(cls, v: Optional[date]) -> Optional[date]:
        return _validate_date_range(v)

class ScenarioEventOut(ScenarioEventBase):
    id: int
    scenario_id: int
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


class ScenarioBase(BaseModel):
    name: str
    description: Optional[str] = None
    color: Optional[str] = "#8b5cf6"
    is_active: bool = True

class ScenarioCreate(ScenarioBase):
    events: Optional[List[ScenarioEventCreate]] = []

class ScenarioUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    color: Optional[str] = None
    is_active: Optional[bool] = None

class ScenarioOut(ScenarioBase):
    id: int
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    events: List[ScenarioEventOut] = []

    model_config = ConfigDict(from_attributes=True)



class SimulationRunRequest(BaseModel):
    scenario_id: Optional[int] = None
    horizon_months: int = 36  # 6, 12, 18, 24, 36, 60, 120, 180, 240, 300
    account_id: Optional[int] = None  # None = main account / all liquid accounts
    custom_events: Optional[List[ScenarioEventBase]] = None  # For instant live simulation without saving
    income_mode: Optional[str] = "historical_n1"  # 'historical_n1', 'average', 'custom', 'none'
    custom_income_amount: Optional[float] = None  # in €/month when income_mode == 'custom'
    inflation_rate: Optional[float] = 0.0  # Annual inflation rate (e.g. 0.03 = 3%/year), 0 = disabled
    variable_expense_adjustment_pct: Optional[float] = 0.0  # Effort/adjustment on variable spending (-0.20 = -20%, +0.10 = +10%)
    projection_profile: Optional[str] = "blend"  # 'realistic', 'conservative', 'blend'
    conservative_weight: Optional[float] = 0.20  # Curseur continu de prudence : 0.0 (Recettes du modèle) à 1.0 (Recettes minimales), 0.20 par défaut
    scenario_level: Optional[float] = 0.0  # -1: année favorable, 0: conseillé, 1: coup dur (mode conseillé)
    outlier_sensitivity: Optional[int] = 4  # 1: filtre très fort … 4: gros achats seulement, 5: tout inclure
    seasonality_mode: Optional[str] = "disabled"  # 'disabled', 'historical', 'preset_standard'
    seasonality_intensity: Optional[float] = 1.0  # 0.0 (lissage 100%) à 1.0 (effet plein)
    usual_income_share: Optional[float] = None  # part des recettes habituelles comptée (0 à 1), 0.5 par défaut


class AutopilotDecisionLogOut(BaseModel):
    id: int
    batch_id: str
    decision_type: str
    action: str
    entity_type: str
    entity_id: Optional[int] = None
    conn_id: Optional[int] = None
    account_id: Optional[int] = None
    raw_snapshot: Optional[str] = None
    confidence_score: Optional[float] = None
    is_undone: bool = False
    undone_at: Optional[datetime] = None
    created_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)

    _utc_dates = field_validator("undone_at", "created_at")(_as_utc)


class FileAccountMappingRequest(BaseModel):
    section_title: str
    account_id: int


class AutopilotToggleRequest(BaseModel):
    enabled: bool
    preset: Optional[str] = None


class AutopilotPresetRequest(BaseModel):
    preset: str


class AutopilotSubtoggleRequest(BaseModel):
    key: str
    enabled: bool


class AutopilotThresholdIn(BaseModel):
    threshold: float
    apply_to_existing: bool = False


class AutopilotThresholdOut(BaseModel):
    threshold: float
    applied_count: Optional[int] = None


class AutopilotStatusOut(BaseModel):
    is_enabled: bool
    threshold: float
    preset: Optional[str] = "balanced"
    managed_subtoggles: Dict[str, Any] = {}
    last_run_at: Optional[str] = None
    last_visit_at: Optional[str] = None
    unseen_decisions_count: int = 0
    review_queue_count: int = 0
    unseen_review_count: int = 0
    is_syncing: bool = False
    last_bank_sync_at: Optional[str] = None
    labels_refined_at: Optional[str] = None
    background_changed_at: Optional[str] = None
    data_changed_at: Optional[str] = None
    last_execution_at: Optional[str] = None
    next_execution_at: Optional[str] = None
    next_execution_type: Optional[str] = None
    next_execution_countdown_seconds: Optional[int] = None
    bank_auto_sync_enabled: bool = False
    vault_unlocked: bool = False


class AutopilotKPIOut(BaseModel):
    total_decisions: int
    auto_reconciled: int
    auto_committed: int
    promoted_recurrences: int
    budget_mutations: int
    undone_decisions: int
    accuracy_rate: float
    hours_saved_estimate: float


class AutopilotDecisionItem(BaseModel):
    id: int
    batch_id: str
    decision_type: str
    action: str
    entity_type: str
    entity_id: Optional[int] = None
    conn_id: Optional[int] = None
    account_id: Optional[int] = None
    account_name: Optional[str] = None
    account_color: Optional[str] = None
    label: str
    raw_label: Optional[str] = None
    amount: float
    category: Optional[str] = None
    confidence_score: Optional[float] = None
    reason: Optional[str] = None
    is_undone: bool = False
    undone_at: Optional[datetime] = None
    created_at: Optional[datetime] = None
    details: Optional[Dict[str, Any]] = None
    user_override: Optional[Dict[str, Any]] = None
    # Décision annulée : l'annulation, puis ce qu'est devenue la ligne de la banque (autopilot_followup)
    history: List[Dict[str, Any]] = []

    _utc_dates = field_validator("undone_at", "created_at")(_as_utc)


class AutopilotDecisionFeedOut(BaseModel):
    items: List[AutopilotDecisionItem]
    total: int
    offset: int
    limit: int


class AutopilotOverrideRequest(BaseModel):
    new_category: Optional[str] = None
    new_description: Optional[str] = None
    new_amount: Optional[float] = None
    new_from_account_id: Optional[int] = None
    new_to_account_id: Optional[int] = None
    new_date_operation: Optional[date] = None
    new_reconciliation_date: Optional[date] = None


class AutopilotDecisionLinkRequest(BaseModel):
    target_forecast_id: int
    adjust_amount: bool = True
    description: Optional[str] = None
    category: Optional[str] = None
    amount: Optional[float] = None


class AutopilotRollbackCycleOut(BaseModel):
    success: bool
    batch_id: str
    undone_count: int
    reconstituted_in_sas: bool
    message: str


class AutopilotReviewItem(BaseModel):
    id: int
    date_operation: date
    raw_description: Optional[str] = None
    description: str
    amount: float
    bank_amount: Optional[float] = None
    forecast_amount: Optional[float] = None
    unlink_decision_id: Optional[int] = None  # décision de liaison à une prévision, à défaire par « Délier »
    unlink_manual: bool = False
    type: str
    category: Optional[str] = None
    account_id: Optional[int] = None
    account_name: Optional[str] = None
    account_color: Optional[str] = None
    confidence_score: Optional[float] = None
    created_at: Optional[str] = None
    candidate_forecasts: List[Dict[str, Any]] = []
    ai_pending: bool = False  # l'IA est en train de compléter cette opération
    similar_key: Optional[str] = None  # commune aux opérations semblables, regroupées à l'écran


class AutopilotReviewManyRequest(BaseModel):
    ids: List[int] = Field(..., max_length=5000)


class AutopilotReviewUpdateRequest(BaseModel):
    description: Optional[str] = None
    category: Optional[str] = None
    amount: Optional[float] = None
    target_forecast_id: Optional[int] = None


class AutopilotReviewLinkRequest(BaseModel):
    target_forecast_id: int
    adjust_amount: bool = True
    description: Optional[str] = None
    category: Optional[str] = None
    amount: Optional[float] = None



class AutopilotThresholdPreviewOut(BaseModel):
    current_threshold: float
    simulated_threshold: float
    becoming_reliable_count: int
    becoming_review_count: int
    becoming_reliable_samples: List[Dict[str, Any]] = []
    becoming_review_samples: List[Dict[str, Any]] = []

