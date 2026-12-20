from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Business, BusinessMembership, ExpenseRequest, User


def membership_for(db: Session, user: User, business_id: UUID) -> BusinessMembership:
    membership = db.scalar(select(BusinessMembership).where(
        BusinessMembership.business_id == business_id,
        BusinessMembership.user_id == user.id,
    ))
    if membership is None:
        raise HTTPException(status_code=404, detail="Business not found.")
    return membership


def require_business_role(db: Session, user: User, business_id: UUID, *roles: str) -> BusinessMembership:
    membership = membership_for(db, user, business_id)
    if membership.role not in roles:
        raise HTTPException(status_code=403, detail="Your business role does not permit this action.")
    return membership


def can_access_request(db: Session, user: User, request: ExpenseRequest) -> bool:
    if request.requester_id == user.id:
        return True
    membership = db.scalar(select(BusinessMembership).where(
        BusinessMembership.business_id == request.business_id,
        BusinessMembership.user_id == user.id,
    ))
    return bool(membership and membership.role in {"owner", "manager"})


def require_request_access(db: Session, user: User, request: ExpenseRequest) -> BusinessMembership:
    membership = membership_for(db, user, request.business_id)
    if request.requester_id != user.id and membership.role not in {"owner", "manager"}:
        raise HTTPException(status_code=404, detail="Expense request not found.")
    return membership


def require_owner(db: Session, user: User, business_id: UUID) -> tuple[Business, BusinessMembership]:
    membership = require_business_role(db, user, business_id, "owner")
    business = db.get(Business, business_id)
    if business is None or business.owner_id != user.id:
        raise HTTPException(status_code=403, detail="Only the business owner can perform this action.")
    return business, membership
