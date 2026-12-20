import hashlib
import secrets
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from statistics import median
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.email_service import send_email
from app.events import add_audit, business_member_ids, publish_event
from app.models import (
    Approval,
    BankTransaction,
    Business,
    BusinessInvitation,
    BusinessMembership,
    ExpenseRequest,
    LiveEvent,
    Notification,
    Payment,
    Receipt,
    ReconciliationResult,
    RequestAuthorization,
    User,
)
from app.permissions import can_access_request, membership_for, require_business_role, require_owner, require_request_access
from app.schemas import (
    BankImportIn,
    BankMatchIn,
    BankTransactionIn,
    BusinessCreateIn,
    BusinessRequestIn,
    DecisionIn,
    InvitationAcceptIn,
    InvitationIn,
    OTPOut,
    QRReviewOut,
    ReconciliationResolveIn,
)
from app.security import get_current_user, keyed_secret_hash, random_token, secret_hash

router = APIRouter(tags=["business workflows"])
REASONS = {
    "missing_receipt", "unmatched_transaction", "duplicate_transaction", "duplicate_request",
    "unusual_expense", "amount_difference", "payment_pending", "payment_failed", "missing_payment",
}


def _as_utc(value: datetime) -> datetime:
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def _transaction_fingerprint(row: BankTransactionIn) -> str:
    normalized = "|".join((
        row.date.isoformat(),
        " ".join(row.description.strip().lower().split()),
        f"{row.amount:.2f}",
        (row.reference or "").strip().lower(),
    ))
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def _request_out(request: ExpenseRequest) -> dict:
    return {
        "id": request.id,
        "business_id": request.business_id,
        "requester_id": request.requester_id,
        "purpose": request.purpose,
        "merchant": request.merchant,
        "amount": request.amount,
        "currency": request.currency,
        "category": request.category,
        "transaction_date": request.transaction_date,
        "status": request.status,
        "decided_by": request.decided_by,
        "decided_at": request.decided_at,
        "created_at": request.created_at,
    }


def authorize_request_receipt(db: Session, user: User, request_id: UUID | None) -> ExpenseRequest:
    request = db.get(ExpenseRequest, request_id) if request_id else None
    if request is None:
        raise HTTPException(status_code=404, detail="Expense request not found.")
    require_request_access(db, user, request)
    return request


def _business_data(db: Session, business_id: UUID, user: User) -> dict:
    membership = membership_for(db, user, business_id)
    all_requests = db.scalars(select(ExpenseRequest).where(
        ExpenseRequest.business_id == business_id,
    ).order_by(ExpenseRequest.created_at.desc())).all()
    requests = all_requests if membership.role in {"owner", "manager"} else [
        item for item in all_requests if item.requester_id == user.id
    ]
    visible_ids = {item.id for item in requests}
    request_ids = [item.id for item in requests]
    members = db.scalars(select(BusinessMembership).where(
        BusinessMembership.business_id == business_id,
    ).order_by(BusinessMembership.created_at)).all()
    receipts = db.scalars(select(Receipt).where(Receipt.request_id.in_(request_ids))).all() if request_ids else []
    payments = db.scalars(select(Payment).where(Payment.request_id.in_(request_ids)).order_by(Payment.updated_at.desc())).all() if request_ids else []
    reconciliations_query = select(ReconciliationResult).where(ReconciliationResult.business_id == business_id)
    if membership.role == "employee":
        reconciliations_query = reconciliations_query.where(ReconciliationResult.request_id.in_(request_ids)) if request_ids else reconciliations_query.where(False)
    reconciliations = db.scalars(reconciliations_query.order_by(ReconciliationResult.created_at.desc())).all()
    transactions = []
    if membership.role in {"owner", "manager"}:
        transactions = db.scalars(select(BankTransaction).where(
            BankTransaction.business_id == business_id,
        ).order_by(BankTransaction.transaction_date.desc())).all()
    notifications = db.scalars(select(Notification).where(
        Notification.user_id == user.id,
        Notification.business_id == business_id,
    ).order_by(Notification.created_at.desc()).limit(50)).all()
    return {
        "requests": [_request_out(item) for item in requests],
        "members": members,
        "receipts": [item for item in receipts if item.request_id in visible_ids],
        "payments": payments,
        "transactions": transactions,
        "reconciliations": reconciliations,
        "notifications": notifications,
    }


@router.get("/businesses")
def list_businesses(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    memberships = db.scalars(select(BusinessMembership).where(BusinessMembership.user_id == user.id)).all()
    if not memberships:
        return []
    roles = {item.business_id: item.role for item in memberships}
    businesses = db.scalars(select(Business).where(Business.id.in_(roles))).all()
    return [{
        "id": item.id,
        "name": item.name,
        "owner_id": item.owner_id,
        "role": roles[item.id],
        "created_at": item.created_at,
    } for item in businesses]


@router.post("/businesses", status_code=status.HTTP_201_CREATED)
def create_business(payload: BusinessCreateIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    name = payload.name.strip()
    business = Business(name=name, owner_id=user.id)
    db.add(business)
    db.flush()
    db.add(BusinessMembership(business_id=business.id, user_id=user.id, role="owner"))
    add_audit(db, user.id, "business", business.id, "created", business.id, {"name": name})
    publish_event(db, {user.id}, "business", "created", business.id, business.id)
    db.commit()
    db.refresh(business)
    return {"id": business.id, "name": business.name, "owner_id": business.owner_id, "role": "owner", "created_at": business.created_at}


@router.get("/businesses/{business_id}/workspace")
def load_business_workspace(business_id: UUID, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    membership_for(db, user, business_id)
    return _business_data(db, business_id, user)


@router.post("/businesses/{business_id}/requests", status_code=status.HTTP_201_CREATED)
def submit_request(
    business_id: UUID,
    payload: BusinessRequestIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    membership_for(db, user, business_id)
    business = db.get(Business, business_id)
    request = ExpenseRequest(
        business_id=business_id,
        requester_id=user.id,
        purpose=payload.purpose.strip(),
        merchant=payload.merchant.strip() if payload.merchant else None,
        amount=payload.amount,
        currency=payload.currency,
        category=payload.category.strip(),
        transaction_date=payload.date,
    )
    db.add(request)
    db.flush()
    owner_id = business.owner_id
    db.add(Notification(user_id=owner_id, business_id=business_id, request_id=request.id, kind="request_submitted", message="A business expense request needs review."))
    add_audit(db, user.id, "expense_request", request.id, "submitted", business_id, {"amount": str(request.amount), "currency": request.currency})
    publish_event(db, {owner_id}, "request", "created", request.id, business_id)
    db.commit()
    db.refresh(request)
    return _request_out(request)


@router.post("/businesses/{business_id}/invitations", status_code=status.HTTP_201_CREATED)
def invite_member(
    business_id: UUID,
    payload: InvitationIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    business, _ = require_owner(db, user, business_id)
    email = str(payload.email).lower()
    existing_user = db.scalar(select(User).where(User.email == email))
    if existing_user and db.scalar(select(BusinessMembership).where(
        BusinessMembership.business_id == business_id, BusinessMembership.user_id == existing_user.id,
    )):
        raise HTTPException(status_code=409, detail="This user is already a business member.")
    settings = get_settings()
    if not settings.email_configured:
        raise HTTPException(status_code=503, detail="Business invitations are unavailable until server-side SMTP is configured.")
    token = random_token()
    invitation = BusinessInvitation(
        business_id=business_id,
        email=email,
        role=payload.role,
        token_hash=secret_hash(token),
        expires_at=datetime.now(timezone.utc) + timedelta(days=7),
    )
    db.add(invitation)
    try:
        db.commit()
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(status_code=409, detail="An invitation could not be saved. Check existing invitations and try again.") from error
    url = f"{settings.frontend_origin.rstrip('/')}/?invite={token}"
    try:
        send_email(email, f"Join {business.name} on Pennywise", f"You were invited as a {payload.role}.\n\nSign in to Pennywise and accept this invitation:\n{url}\n\nThis invitation expires in 7 days.")
    except (OSError, RuntimeError) as error:
        db.delete(invitation)
        db.commit()
        raise HTTPException(status_code=503, detail=f"The invitation could not be delivered and was not saved: {error}") from error
    return {"message": "Invitation sent."}


@router.post("/invitations/accept")
def accept_invitation(payload: InvitationAcceptIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    token = payload.token
    now = datetime.now(timezone.utc)
    invitation = db.scalar(select(BusinessInvitation).where(
        BusinessInvitation.token_hash == secret_hash(token),
        BusinessInvitation.accepted_at.is_(None),
        BusinessInvitation.expires_at > now,
    ))
    if invitation is None or invitation.email.lower() != user.email.lower():
        raise HTTPException(status_code=400, detail="This invitation is invalid, expired, or for another account.")
    membership = db.scalar(select(BusinessMembership).where(
        BusinessMembership.business_id == invitation.business_id,
        BusinessMembership.user_id == user.id,
    ))
    if not membership:
        db.add(BusinessMembership(business_id=invitation.business_id, user_id=user.id, role=invitation.role))
    invitation.accepted_at = now
    add_audit(db, user.id, "business_invitation", invitation.id, "accepted", invitation.business_id)
    publish_event(db, business_member_ids(db, invitation.business_id) | {user.id}, "membership", "created", invitation.id, invitation.business_id)
    db.commit()
    return {"businessId": invitation.business_id}


@router.post("/requests/{request_id}/authorization", response_model=OTPOut)
def request_approval_code(request_id: UUID, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    request = db.get(ExpenseRequest, request_id)
    if request is None:
        raise HTTPException(status_code=404, detail="Expense request not found.")
    require_owner(db, user, request.business_id)
    if request.status != "pending":
        raise HTTPException(status_code=409, detail="Only pending requests can be authorized.")
    if not get_settings().email_configured:
        raise HTTPException(status_code=503, detail="Approval OTP delivery is unavailable until server-side SMTP is configured.")
    now = datetime.now(timezone.utc)
    recent = db.scalar(select(RequestAuthorization.id).where(
        RequestAuthorization.owner_id == user.id,
        RequestAuthorization.request_id == request_id,
        RequestAuthorization.created_at > now - timedelta(seconds=60),
        RequestAuthorization.used_at.is_(None),
    ))
    if recent:
        raise HTTPException(status_code=429, detail="Wait one minute before requesting another approval code.")
    otp = f"{secrets.randbelow(1_000_000):06d}"
    reference = random_token()
    settings = get_settings()
    authorization = RequestAuthorization(
        request_id=request.id,
        owner_id=user.id,
        otp_hash=keyed_secret_hash(otp),
        qr_reference_hash=secret_hash(reference),
        attempts=0,
        expires_at=now + timedelta(minutes=settings.otp_expire_minutes),
        qr_expires_at=now + timedelta(minutes=settings.qr_expire_minutes),
    )
    db.add(authorization)
    db.commit()
    try:
        send_email(user.email, "Pennywise expense request approval code", f"Your one-time code for request {request.id} is {otp}.\n\nIt expires in {settings.otp_expire_minutes} minutes and can be used once. Never share bank-issued OTPs, UPI PINs, or banking passwords.")
    except (OSError, RuntimeError) as error:
        authorization.used_at = datetime.now(timezone.utc)
        db.commit()
        raise HTTPException(status_code=503, detail=f"Approval OTP could not be delivered: {error}") from error
    return {"qrReference": reference, "expiresAt": _as_utc(authorization.qr_expires_at), "deliveryConfigured": True}


@router.get("/authorizations/qr/{reference}", response_model=QRReviewOut)
def review_qr(reference: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    now = datetime.now(timezone.utc)
    authorization = db.scalar(select(RequestAuthorization).where(
        RequestAuthorization.qr_reference_hash == secret_hash(reference),
        RequestAuthorization.owner_id == user.id,
        RequestAuthorization.used_at.is_(None),
        RequestAuthorization.qr_expires_at > now,
    ))
    if authorization is None:
        raise HTTPException(status_code=404, detail="This QR review reference is invalid or expired.")
    request = db.get(ExpenseRequest, authorization.request_id)
    if request is None:
        raise HTTPException(status_code=404, detail="Expense request not found.")
    require_owner(db, user, request.business_id)
    return {"requestId": request.id, "expiresAt": _as_utc(authorization.qr_expires_at), "request": _request_out(request)}


@router.post("/requests/{request_id}/decision")
def decide_request(
    request_id: UUID,
    payload: DecisionIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    request = db.scalar(select(ExpenseRequest).where(ExpenseRequest.id == request_id).with_for_update())
    if request is None:
        raise HTTPException(status_code=404, detail="Expense request not found.")
    require_owner(db, user, request.business_id)
    now = datetime.now(timezone.utc)
    authorization = db.scalar(select(RequestAuthorization).where(
        RequestAuthorization.request_id == request_id,
        RequestAuthorization.owner_id == user.id,
        RequestAuthorization.qr_reference_hash == secret_hash(payload.qrReference),
        RequestAuthorization.used_at.is_(None),
    ).order_by(RequestAuthorization.created_at.desc()).with_for_update())
    if authorization is None or _as_utc(authorization.qr_expires_at) <= now or _as_utc(authorization.expires_at) <= now:
        raise HTTPException(status_code=410, detail="Approval authorization is invalid or expired. Request a new code.")
    if authorization.attempts >= 5:
        raise HTTPException(status_code=429, detail="Approval authorization has reached its attempt limit.")
    if keyed_secret_hash(payload.otp) != authorization.otp_hash:
        authorization.attempts += 1
        if authorization.attempts >= 5:
            authorization.used_at = now
        db.commit()
        raise HTTPException(status_code=400, detail="The approval code is incorrect.")
    if request.status != "pending":
        raise HTTPException(status_code=409, detail="This request has already been decided.")
    authorization.used_at = now
    request.status = payload.decision
    request.decided_by = user.id
    request.decided_at = now
    approval = Approval(request_id=request.id, actor_id=user.id, decision=payload.decision, decided_at=now, note=payload.note)
    db.add(approval)
    recipients = {request.requester_id} | {
        member.user_id for member in db.scalars(select(BusinessMembership).where(
            BusinessMembership.business_id == request.business_id,
            BusinessMembership.role.in_(["owner", "manager"]),
        )).all()
    }
    db.add(Notification(user_id=request.requester_id, business_id=request.business_id, request_id=request.id, kind="request_decided", message=f"Your business expense request was {payload.decision}."))
    add_audit(db, user.id, "expense_request", request.id, payload.decision, request.business_id, {"amount": str(request.amount), "currency": request.currency})
    publish_event(db, recipients, "request", "decided", request.id, request.business_id)
    db.commit()
    return _request_out(request)


@router.post("/bank-transactions/import")
def import_bank_transactions(
    payload: BankImportIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if payload.business_id:
        require_business_role(db, user, payload.business_id, "owner", "manager")
        business_id = payload.business_id
        user_id = None
        recipients = business_member_ids(db, business_id)
    else:
        business_id = None
        user_id = user.id
        recipients = {user.id}
    for row in payload.transactions:
        if row.fingerprint != _transaction_fingerprint(row):
            raise HTTPException(status_code=422, detail="A transaction fingerprint does not match its transaction fields.")
    existing = set(db.scalars(select(BankTransaction.transaction_fingerprint).where(
        BankTransaction.business_id == business_id if business_id else BankTransaction.user_id == user_id,
    )).all())
    seen: set[str] = set()
    added: list[BankTransaction] = []
    duplicates = 0
    for row in payload.transactions:
        if row.fingerprint in existing or row.fingerprint in seen:
            duplicates += 1
            continue
        seen.add(row.fingerprint)
        transaction = BankTransaction(
            user_id=user_id,
            business_id=business_id,
            imported_by=user.id,
            transaction_date=row.date,
            description=row.description.strip(),
            amount=row.amount,
            currency=row.currency,
            provider_reference=row.reference,
            transaction_fingerprint=row.fingerprint,
        )
        db.add(transaction)
        added.append(transaction)
    db.flush()
    if business_id:
        for item in added:
            add_audit(db, user.id, "bank_transaction", item.id, "imported", business_id, {"amount": str(item.amount)})
            publish_event(db, recipients, "bank_transaction", "imported", item.id, business_id)
    else:
        for item in added:
            publish_event(db, recipients, "bank_transaction", "imported", item.id)
    db.commit()
    return {"imported": len(added), "duplicates": duplicates, "skipped": len(payload.transactions) - len(added) - duplicates}


@router.post("/bank-transactions/preview")
def preview_bank_transactions(
    payload: BankImportIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if payload.business_id:
        require_business_role(db, user, payload.business_id, "owner", "manager")
        scope_filter = BankTransaction.business_id == payload.business_id
    else:
        scope_filter = BankTransaction.user_id == user.id
    for row in payload.transactions:
        if row.fingerprint != _transaction_fingerprint(row):
            raise HTTPException(status_code=422, detail="A transaction fingerprint does not match its transaction fields.")
    existing = set(db.scalars(select(BankTransaction.transaction_fingerprint).where(scope_filter)).all())
    counts: dict[str, int] = defaultdict(int)
    for row in payload.transactions:
        counts[row.fingerprint] += 1
    duplicates = existing | {fingerprint for fingerprint, count in counts.items() if count > 1}
    duplicate_count = sum(count for fingerprint, count in counts.items() if fingerprint in duplicates)
    return {
        "duplicateFingerprints": sorted(duplicates.intersection(counts)),
        "duplicateCount": duplicate_count,
        "validCount": len(payload.transactions) - duplicate_count,
    }


@router.patch("/bank-transactions/{transaction_id}/match")
def match_bank_transaction(
    transaction_id: UUID,
    payload: BankMatchIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    transaction = db.get(BankTransaction, transaction_id)
    if transaction is None:
        raise HTTPException(status_code=404, detail="Bank transaction not found.")
    if transaction.business_id:
        require_business_role(db, user, transaction.business_id, "owner", "manager")
    elif transaction.user_id != user.id:
        raise HTTPException(status_code=404, detail="Bank transaction not found.")
    request = None
    if payload.request_id:
        request = db.get(ExpenseRequest, payload.request_id)
        if not request or request.business_id != transaction.business_id:
            raise HTTPException(status_code=422, detail="Choose a request in the same business.")
        require_business_role(db, user, request.business_id, "owner", "manager")
    transaction.matched_request_id = payload.request_id
    recipients = business_member_ids(db, transaction.business_id) if transaction.business_id else {user.id}
    publish_event(db, recipients, "bank_transaction", "matched", transaction.id, transaction.business_id)
    add_audit(db, user.id, "bank_transaction", transaction.id, "matched" if request else "unmatched", transaction.business_id, {"request_id": str(payload.request_id) if payload.request_id else None})
    db.commit()
    return {"id": transaction.id, "matched_request_id": transaction.matched_request_id}


@router.post("/businesses/{business_id}/reconciliation/run")
def run_reconciliation(business_id: UUID, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    require_business_role(db, user, business_id, "owner", "manager")
    db.query(ReconciliationResult).filter_by(business_id=business_id, status="open").delete(synchronize_session=False)
    requests = db.scalars(select(ExpenseRequest).where(ExpenseRequest.business_id == business_id).order_by(ExpenseRequest.created_at, ExpenseRequest.id)).all()
    transactions = db.scalars(select(BankTransaction).where(BankTransaction.business_id == business_id).order_by(BankTransaction.transaction_date, BankTransaction.created_at, BankTransaction.id)).all()
    payments = db.scalars(select(Payment).where(Payment.request_id.in_([item.id for item in requests]))).all() if requests else []
    receipt_request_ids = set(db.scalars(select(Receipt.request_id).where(
        Receipt.request_id.in_([item.id for item in requests]),
    )).all()) if requests else set()
    payments_by_request: dict[UUID, list[Payment]] = defaultdict(list)
    for payment in payments:
        payments_by_request[payment.request_id].append(payment)
    flags: list[ReconciliationResult] = []
    matched_transaction_ids: set[UUID] = set()
    seen_requests: dict[tuple[date, Decimal, str], UUID] = {}
    for request in requests:
        if request.status != "rejected":
            request_subject = " ".join((request.merchant or request.purpose).strip().lower().split())
            request_key = (request.transaction_date, request.amount, request_subject)
            prior_request_id = seen_requests.get(request_key)
            if prior_request_id:
                flags.append(ReconciliationResult(
                    business_id=business_id,
                    request_id=request.id,
                    reason="duplicate_request",
                    details=f"Request {request.id} resembles earlier request {prior_request_id}: same date, amount, and merchant or purpose. Review before processing.",
                ))
            else:
                seen_requests[request_key] = request.id
        if request.status == "approved" and request.id not in receipt_request_ids:
            flags.append(ReconciliationResult(business_id=business_id, request_id=request.id, reason="missing_receipt", details=f"Approved request {request.id} has no attached receipt."))
        approved_prior = [
            item.amount for item in requests
            if item.id != request.id and item.status == "approved"
            and item.category == request.category and item.created_at < request.created_at
        ]
        if len(approved_prior) >= 3 and request.status == "approved" and request.amount > Decimal(str(median(approved_prior))) * 3:
            flags.append(ReconciliationResult(business_id=business_id, request_id=request.id, reason="unusual_expense", details=f"Amount {request.amount} exceeds three times the median of {len(approved_prior)} earlier approved requests in {request.category}."))
        if request.status == "approved" and not payments_by_request.get(request.id):
            flags.append(ReconciliationResult(business_id=business_id, request_id=request.id, reason="missing_payment", details=f"Approved request {request.id} has no payment record."))
        for payment in payments_by_request.get(request.id, []):
            if payment.status == "pending":
                flags.append(ReconciliationResult(business_id=business_id, request_id=request.id, reason="payment_pending", details=f"Payment {payment.id} is still pending."))
            elif payment.status == "failed":
                flags.append(ReconciliationResult(business_id=business_id, request_id=request.id, reason="payment_failed", details=f"Payment {payment.id} failed."))
        assigned = [item for item in transactions if item.matched_request_id == request.id]
        if assigned:
            matched_transaction_ids.update(item.id for item in assigned)
            if len(assigned) > 1:
                flags.append(ReconciliationResult(
                    business_id=business_id,
                    request_id=request.id,
                    reason="duplicate_transaction",
                    details=f"Multiple imported transactions are assigned to request {request.id}; review before reconciling.",
                ))
            for item in assigned:
                if item.amount.copy_abs() != request.amount:
                    flags.append(ReconciliationResult(
                        business_id=business_id,
                        request_id=request.id,
                        bank_transaction_id=item.id,
                        reason="amount_difference",
                        details=f"Request amount {request.amount} differs from imported transaction amount {item.amount}.",
                    ))
            continue
        exact = [
            item for item in transactions
            if item.matched_request_id is None and item.id not in matched_transaction_ids
                and item.amount.copy_abs() == request.amount
                and abs((item.transaction_date - request.transaction_date).days) <= 3
                and (not request.merchant or request.merchant.lower() in item.description.lower())
        ]
        if len(exact) == 1:
            exact[0].matched_request_id = request.id
            matched_transaction_ids.add(exact[0].id)
        elif len(exact) > 1:
            for item in exact:
                flags.append(ReconciliationResult(business_id=business_id, request_id=request.id, bank_transaction_id=item.id, reason="duplicate_transaction", details=f"Multiple imported transactions appear to match request {request.id}; review before reconciling."))
        elif request.status == "approved":
            similar = [
                item for item in transactions
                if item.id not in matched_transaction_ids and item.matched_request_id is None
                and abs((item.transaction_date - request.transaction_date).days) <= 7
                and request.merchant and request.merchant.lower() in item.description.lower()
            ]
            if similar:
                transaction = similar[0]
                flags.append(ReconciliationResult(business_id=business_id, request_id=request.id, bank_transaction_id=transaction.id, reason="amount_difference", details=f"Request amount {request.amount} differs from imported transaction amount {transaction.amount}."))
    seen_transactions: dict[tuple[date, Decimal, str], UUID] = {}
    for transaction in transactions:
        transaction_key = (
            transaction.transaction_date,
            transaction.amount.copy_abs(),
            " ".join(transaction.description.strip().lower().split()),
        )
        prior_transaction_id = seen_transactions.get(transaction_key)
        if prior_transaction_id:
            flags.append(ReconciliationResult(
                business_id=business_id,
                bank_transaction_id=transaction.id,
                reason="duplicate_transaction",
                details=f"Transaction {transaction.id} has the same date, amount, and description as transaction {prior_transaction_id}; review before reconciling.",
            ))
            continue
        seen_transactions[transaction_key] = transaction.id
        if not transaction.matched_request_id and transaction.id not in matched_transaction_ids:
            flags.append(ReconciliationResult(
                business_id=business_id,
                bank_transaction_id=transaction.id,
                reason="unmatched_transaction",
                details=f"Imported transaction {transaction.description} on {transaction.transaction_date} is not matched to an approved request.",
            ))
    db.add_all(flags)
    db.flush()
    recipients = business_member_ids(db, business_id)
    add_audit(db, user.id, "reconciliation_run", business_id, "run", business_id, {"flags": len(flags)})
    publish_event(db, recipients, "reconciliation", "updated", business_id, business_id)
    db.commit()
    return {"created": len(flags), "results": flags}


@router.patch("/reconciliation/{result_id}")
def resolve_reconciliation(
    result_id: UUID,
    payload: ReconciliationResolveIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    result = db.get(ReconciliationResult, result_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Reconciliation finding not found.")
    require_business_role(db, user, result.business_id, "owner", "manager")
    if result.status == "resolved":
        raise HTTPException(status_code=409, detail="This finding is already resolved.")
    if payload.request_id:
        request = db.get(ExpenseRequest, payload.request_id)
        if request is None or request.business_id != result.business_id:
            raise HTTPException(status_code=422, detail="Choose a request in the same business.")
    if payload.bank_transaction_id:
        transaction = db.get(BankTransaction, payload.bank_transaction_id)
        if transaction is None or transaction.business_id != result.business_id:
            raise HTTPException(status_code=422, detail="Choose a bank transaction in the same business.")
    result.request_id = payload.request_id
    result.bank_transaction_id = payload.bank_transaction_id
    result.status = "resolved"
    result.resolution = payload.resolution.strip()
    result.resolved_by = user.id
    result.resolved_at = datetime.now(timezone.utc)
    add_audit(db, user.id, "reconciliation", result.id, "resolved", result.business_id, {"reason": result.reason})
    publish_event(db, business_member_ids(db, result.business_id), "reconciliation", "resolved", result.id, result.business_id)
    db.commit()
    return result


@router.patch("/notifications/{notification_id}/read")
def mark_notification_read(notification_id: UUID, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    notification = db.scalar(select(Notification).where(Notification.id == notification_id, Notification.user_id == user.id))
    if notification is None:
        raise HTTPException(status_code=404, detail="Notification not found.")
    notification.read_at = datetime.now(timezone.utc)
    publish_event(db, {user.id}, "notification", "read", notification.id, notification.business_id)
    db.commit()
    return notification


@router.get("/businesses/{business_id}/reports")
def business_reports(
    business_id: UUID,
    from_date: date | None = None,
    to_date: date | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    require_business_role(db, user, business_id, "owner", "manager")
    requests = db.scalars(select(ExpenseRequest).where(ExpenseRequest.business_id == business_id)).all()
    if from_date:
        requests = [item for item in requests if item.transaction_date >= from_date]
    if to_date:
        requests = [item for item in requests if item.transaction_date <= to_date]
    category_totals: dict[str, Decimal] = defaultdict(Decimal)
    for request in requests:
        category_totals[request.category] += request.amount
    payment_rows = db.scalars(select(Payment).join(ExpenseRequest).where(ExpenseRequest.business_id == business_id)).all()
    open_flags = db.scalars(select(ReconciliationResult).where(
        ReconciliationResult.business_id == business_id,
        ReconciliationResult.status == "open",
    )).all()
    return {
        "pending": sum(item.status == "pending" for item in requests),
        "approved": sum(item.status == "approved" for item in requests),
        "rejected": sum(item.status == "rejected" for item in requests),
        "paymentStatuses": {state: sum(item.status == state for item in payment_rows) for state in ("pending", "successful", "failed")},
        "openReconciliationFlags": len(open_flags),
        "categoryTotals": [{"category": key, "amount": value} for key, value in sorted(category_totals.items())],
    }


@router.post("/payments/webhook")
def payment_webhook():
    raise HTTPException(status_code=503, detail="Payment callbacks are unavailable until an eligible provider and its verified signature adapter are configured.")
