"""Captures d'achats envoyées à l'assistant : lecture + propositions, puis application d'une proposition."""
import json
from typing import List, Optional
from urllib.parse import unquote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import OrgUser
from app.services.purchase_capture.reader import MAX_IMAGE_BYTES, CaptureError
from app.services.purchase_capture.service import MAX_CAPTURES, apply_card, apply_cards, note_created, process_captures

router = APIRouter(prefix="/api/chat/purchase-captures", tags=["chat"])


def _error(exc: CaptureError, status: int = 400) -> HTTPException:
    """Erreur traduite par l'interface : code de traduction + valeurs."""
    return HTTPException(status_code=status, detail={"key": exc.key, "values": exc.values})


def _user_name(request: Request, db: Session) -> Optional[str]:
    """Utilisateur qui applique ; en mode Organisation, il doit être un utilisateur actif (comme les actions du chat)."""
    name = unquote(request.headers.get("x-user-name") or "").strip() or None
    from app.services.budget_service import is_org_mode
    if not is_org_mode(db):
        return name
    active = db.query(OrgUser).filter(OrgUser.is_active == True).all()  # noqa: E712
    if not active:
        return name
    matched = next((u for u in active if name and u.name.strip().lower() == name.lower()), None)
    if not matched:
        raise HTTPException(status_code=403, detail={"key": "capture_err_org_user", "values": {}})
    return matched.name


@router.post("")
async def send_captures(session_id: int = Form(...), prompt: str = Form(""), lang: str = Form("fr"),
                        ocr: str = Form(""), files: List[UploadFile] = File(...), db: Session = Depends(get_db)):
    """Lit les captures et ajoute à la conversation le message de l'utilisateur et les propositions.
    `ocr` : liste JSON du texte lu sur l'appareil pour chaque image."""
    if len(files) > MAX_CAPTURES:
        raise _error(CaptureError("capture_err_count", max=MAX_CAPTURES))
    images = []
    for upload in files:
        data = await upload.read(MAX_IMAGE_BYTES + 1)
        images.append(data)
    try:
        texts = json.loads(ocr) if ocr else []
    except ValueError:
        texts = []
    texts = [t if isinstance(t, str) else "" for t in texts] if isinstance(texts, list) else []
    try:
        user, reply = await run_in_threadpool(process_captures, db, session_id, images, prompt, lang, None, texts)
    except CaptureError as exc:
        raise _error(exc, 404 if exc.key == "capture_err_session" else 400)
    return {"user_message_id": user.id, "reply_message_id": reply.id, "reply_content": reply.content}


class ApplyRequest(BaseModel):
    message_id: int
    index: int
    transaction_id: int
    category: Optional[str] = None
    keep_label: bool = False


@router.post("/apply")
def apply_capture_card(req: ApplyRequest, request: Request, db: Session = Depends(get_db)):
    """Applique une proposition : libellé des articles, catégorie, capture jointe."""
    user_name = _user_name(request, db)
    try:
        return apply_card(db, req.message_id, req.index, req.transaction_id, req.category, user_name=user_name,
                          keep_label=req.keep_label)
    except CaptureError as exc:
        raise _error(exc)


class CreatedRequest(BaseModel):
    message_id: int
    index: int
    transaction_id: int


@router.post("/created")
def purchase_operation_created(req: CreatedRequest, db: Session = Depends(get_db)):
    """Note qu'une opération a été créée depuis un achat sans débit trouvé."""
    try:
        note_created(db, req.message_id, req.index, req.transaction_id)
    except CaptureError as exc:
        raise _error(exc)
    return {"success": True}


class ApplyChoice(BaseModel):
    index: int
    transaction_id: int
    category: Optional[str] = None          # None : inchangée ; « » : sans catégorie
    keep_label: bool = False
    label: Optional[str] = None             # libellé écrit par l'utilisateur à la place de celui proposé


class ApplyAllRequest(BaseModel):
    message_id: int
    choices: List[ApplyChoice] = Field(min_length=1, max_length=200)


@router.post("/apply-all")
def apply_capture_cards(req: ApplyAllRequest, request: Request, db: Session = Depends(get_db)):
    """Applique ensemble les propositions retenues : toutes, ou aucune si l'une est refusée."""
    user_name = _user_name(request, db)
    try:
        results = apply_cards(db, req.message_id, [choice.model_dump() for choice in req.choices], user_name=user_name)
    except CaptureError as exc:
        raise _error(exc)
    return {"success": True, "results": results}
