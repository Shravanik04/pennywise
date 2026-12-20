import logging
from datetime import date, datetime, timezone
from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.db import get_db
from app.events import publish_event
from app.models import BankTransaction, Budget, Expense, ExpenseRequest, Receipt, User
from app.permissions import can_access_request, require_request_access
from app.receipts import delete_receipt_file, receipt_file_path, store_receipt
from app.schemas import BudgetReplaceIn, ExpenseIn
from app.security import get_current_user

router = APIRouter(tags=["personal finance"])


@router.get("/bank-transactions")
def list_personal_bank_transactions(
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    rows = db.scalars(
        select(BankTransaction)
        .where(BankTransaction.user_id == user.id)
        .order_by(BankTransaction.transaction_date.desc(), BankTransaction.created_at.desc())
        .offset(offset)
        .limit(limit)
    ).all()
    return [{
        "id": item.id,
        "date": item.transaction_date,
        "description": item.description,
        "amount": item.amount,
        "currency": item.currency,
        "reference": item.provider_reference,
        "fingerprint": item.transaction_fingerprint,
    } for item in rows]


def _expense_output(expense: Expense) -> dict:
    return {
        "id": expense.id,
        "merchant": expense.merchant,
        "date": expense.transaction_date,
        "amount": expense.amount,
        "category": expense.category,
        "entryType": expense.entry_type,
        "items": expense.items or [],
        "tax": expense.tax,
        "subtotal": expense.subtotal,
        "receiptName": expense.receipt_name,
        "receiptType": expense.receipt_type,
        "icon": expense.icon,
        "tone": expense.tone,
        "createdAt": expense.created_at,
        "version": expense.version,
        "updatedAt": expense.updated_at,
    }


def _budget_output(budget: Budget) -> dict:
    return {
        "id": budget.id,
        "category": budget.category,
        "limit": budget.monthly_limit,
        "version": budget.version,
        "updatedAt": budget.updated_at,
    }


@router.get("/expenses")
def list_expenses(
    q: str | None = None,
    category: str | None = None,
    entry_type: str | None = Query(default=None, pattern="^(expense|income)$"),
    from_date: date | None = None,
    to_date: date | None = None,
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=200, ge=1, le=500),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    query = select(Expense).where(Expense.user_id == user.id)
    if q:
        query = query.where(Expense.merchant.ilike(f"%{q.strip()}%"))
    if category:
        query = query.where(Expense.category == category)
    if entry_type:
        query = query.where(Expense.entry_type == entry_type)
    if from_date:
        query = query.where(Expense.transaction_date >= from_date)
    if to_date:
        query = query.where(Expense.transaction_date <= to_date)
    records = db.scalars(query.order_by(Expense.transaction_date.desc(), Expense.created_at.desc()).offset(offset).limit(limit)).all()
    return [_expense_output(item) for item in records]


@router.put("/expenses/{expense_id}")
def save_expense(
    expense_id: UUID,
    payload: ExpenseIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if payload.id != expense_id:
        raise HTTPException(status_code=422, detail="The path and expense IDs must match.")
    expense = db.scalar(select(Expense).where(Expense.id == expense_id, Expense.user_id == user.id))
    if expense is not None:
        if payload.version is None or payload.version != expense.version:
            raise HTTPException(status_code=409, detail="This expense changed on the server. Refresh it before saving to avoid overwriting newer data.")
        expense.version += 1
    else:
        if db.get(Expense, expense_id) is not None:
            raise HTTPException(status_code=404, detail="Expense not found.")
        if payload.version is not None:
            raise HTTPException(status_code=409, detail="This expense no longer exists on the server. Review it before creating another copy.")
        expense = Expense(id=expense_id, user_id=user.id, version=1)
        db.add(expense)
    expense.merchant = payload.merchant
    expense.transaction_date = payload.date
    expense.amount = payload.amount
    expense.category = payload.category
    expense.entry_type = payload.entryType
    expense.items = [item.model_dump(mode="json") for item in payload.items]
    expense.tax = payload.tax
    expense.subtotal = payload.subtotal
    expense.receipt_name = payload.receiptName
    expense.receipt_type = payload.receiptType
    expense.icon = payload.icon
    expense.tone = payload.tone
    expense.created_at = payload.createdAt
    expense.updated_at = datetime.now(timezone.utc)
    publish_event(db, {user.id}, "expense", "saved", expense_id)
    db.commit()
    db.refresh(expense)
    return _expense_output(expense)


@router.delete("/expenses/{expense_id}", status_code=204)
def remove_expense(
    expense_id: UUID,
    version: int = Query(ge=1),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    expense = db.scalar(select(Expense).where(Expense.id == expense_id, Expense.user_id == user.id))
    if expense is None:
        raise HTTPException(status_code=404, detail="Expense not found.")
    if expense.version != version:
        raise HTTPException(status_code=409, detail="This expense changed on the server. Refresh before deleting it.")
    receipts = db.scalars(select(Receipt).where(Receipt.expense_id == expense_id)).all()
    file_paths = [receipt.storage_path for receipt in receipts]
    db.delete(expense)
    publish_event(db, {user.id}, "expense", "deleted", expense_id)
    db.commit()
    for path in file_paths:
        try:
            delete_receipt_file(path)
        except OSError as error:
            logging.getLogger(__name__).exception("Expense was deleted but its receipt file could not be removed.")
            raise HTTPException(status_code=500, detail=f"Expense was deleted, but an attached receipt file could not be removed: {error}") from error
    return Response(status_code=204)


@router.get("/budgets")
def list_budgets(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    budgets = db.scalars(select(Budget).where(Budget.user_id == user.id).order_by(Budget.category)).all()
    return [_budget_output(item) for item in budgets]


@router.put("/budgets")
def replace_budgets(
    payload: BudgetReplaceIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    ids = [item.id for item in payload.budgets]
    if len(set(ids)) != len(ids) or len({item.category.casefold() for item in payload.budgets}) != len(payload.budgets):
        raise HTTPException(status_code=422, detail="Budget IDs and categories must be unique.")
    current = db.scalars(select(Budget).where(Budget.user_id == user.id)).all()
    current_by_id = {item.id: item for item in current}
    if set(payload.expectedVersions) != set(current_by_id):
        raise HTTPException(status_code=409, detail="The saved budget list changed on the server. Refresh before saving.")
    for item in payload.budgets:
        saved = current_by_id.get(item.id)
        expected = payload.expectedVersions.get(item.id)
        if saved and expected != saved.version:
            raise HTTPException(status_code=409, detail=f"The {saved.category} budget changed on the server. Refresh before saving.")
        if not saved and item.version is not None:
            raise HTTPException(status_code=409, detail="A budget no longer exists on the server. Refresh before saving.")
    payload_ids = set(ids)
    for saved in current:
        if saved.id not in payload_ids:
            db.delete(saved)
    for item in payload.budgets:
        saved = current_by_id.get(item.id)
        if saved:
            saved.category = item.category.strip()
            saved.monthly_limit = item.limit
            saved.version += 1
            saved.updated_at = datetime.now(timezone.utc)
        else:
            db.add(Budget(id=item.id, user_id=user.id, category=item.category.strip(), monthly_limit=item.limit, version=1))
    publish_event(db, {user.id}, "budget", "saved", ids[0] if ids else user.id)
    db.commit()
    saved = db.scalars(select(Budget).where(Budget.user_id == user.id).order_by(Budget.category)).all()
    return [_budget_output(item) for item in saved]


@router.post("/receipts", status_code=201)
async def upload_receipt(
    file: UploadFile = File(...),
    expense_id: UUID | None = Form(default=None),
    request_id: UUID | None = Form(default=None),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if (expense_id is None) == (request_id is None):
        raise HTTPException(status_code=422, detail="Choose exactly one expense or business request.")
    if expense_id is not None:
        expense = db.scalar(select(Expense).where(Expense.id == expense_id, Expense.user_id == user.id))
        if expense is None:
            raise HTTPException(status_code=404, detail="Expense not found.")
        parent_type, parent_id = "expenses", str(expense_id)
    else:
        request = db.get(ExpenseRequest, request_id)
        if request is None:
            raise HTTPException(status_code=404, detail="Expense request not found.")
        require_request_access(db, user, request)
        parent_type, parent_id = "requests", str(request.id)
    storage_path, byte_size, content_type = await store_receipt(file, str(user.id), parent_type, parent_id)
    receipt = Receipt(
        owner_user_id=user.id,
        uploaded_by=user.id,
        expense_id=expense_id,
        request_id=request_id,
        storage_path=storage_path,
        file_name=Path(file.filename or "receipt").name[:255],
        content_type=content_type,
        byte_size=byte_size,
    )
    db.add(receipt)
    if expense_id:
        expense.receipt_name = receipt.file_name
        expense.receipt_type = receipt.content_type
        publish_event(db, {user.id}, "expense", "receipt_saved", expense.id)
    else:
        publish_event(db, {user.id}, "receipt", "saved", receipt.id, request.business_id)
    try:
        db.commit()
    except SQLAlchemyError as error:
        db.rollback()
        try:
            delete_receipt_file(storage_path)
        except OSError as cleanup_error:
            raise HTTPException(status_code=500, detail=f"Receipt metadata could not be saved and the uploaded private file could not be cleaned up: {cleanup_error}") from error
        raise
    db.refresh(receipt)
    return {
        "id": receipt.id,
        "request_id": receipt.request_id,
        "expense_id": receipt.expense_id,
        "file_name": receipt.file_name,
        "content_type": receipt.content_type,
        "byte_size": receipt.byte_size,
        "created_at": receipt.created_at,
    }


@router.get("/expenses/{expense_id}/receipt")
def latest_expense_receipt(
    expense_id: UUID,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    expense = db.scalar(select(Expense).where(Expense.id == expense_id, Expense.user_id == user.id))
    if expense is None:
        raise HTTPException(status_code=404, detail="Expense not found.")
    receipt = db.scalar(select(Receipt).where(Receipt.expense_id == expense_id).order_by(Receipt.created_at.desc()).limit(1))
    return {"id": receipt.id} if receipt else None


@router.get("/receipts/{receipt_id}/file")
def download_receipt(
    receipt_id: UUID,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    receipt = db.get(Receipt, receipt_id)
    if receipt is None:
        raise HTTPException(status_code=404, detail="Receipt not found.")
    allowed = receipt.owner_user_id == user.id
    if receipt.expense_id:
        allowed = allowed or bool(db.scalar(select(Expense.id).where(Expense.id == receipt.expense_id, Expense.user_id == user.id)))
    if receipt.request_id:
        request = db.get(ExpenseRequest, receipt.request_id)
        allowed = allowed or bool(request and can_access_request(db, user, request))
    path = receipt_file_path(receipt.storage_path)
    if not allowed or not path.is_file():
        raise HTTPException(status_code=404, detail="Receipt not found.")
    return FileResponse(path, media_type=receipt.content_type, filename=receipt.file_name, content_disposition_type="attachment")


@router.delete("/receipts/{receipt_id}", status_code=204)
def remove_receipt(
    receipt_id: UUID,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    receipt = db.get(Receipt, receipt_id)
    if receipt is None:
        raise HTTPException(status_code=404, detail="Receipt not found.")
    if receipt.expense_id:
        allowed = receipt.owner_user_id == user.id
    else:
        request = db.get(ExpenseRequest, receipt.request_id)
        allowed = bool(request and can_access_request(db, user, request))
    if not allowed:
        raise HTTPException(status_code=404, detail="Receipt not found.")
    path = receipt.storage_path
    db.delete(receipt)
    db.commit()
    try:
        delete_receipt_file(path)
    except OSError as error:
        raise HTTPException(status_code=500, detail=f"Receipt record was removed, but the private file could not be deleted: {error}") from error
    return Response(status_code=204)
