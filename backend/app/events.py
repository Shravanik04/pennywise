from uuid import UUID

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.models import AuditEvent, LiveEvent


def publish_event(
    db: Session,
    recipients: set[UUID],
    resource: str,
    action: str,
    object_id: UUID,
    business_id: UUID | None = None,
) -> None:
    for recipient_id in recipients:
        db.add(LiveEvent(
            recipient_user_id=recipient_id,
            business_id=business_id,
            resource=resource,
            action=action,
            object_id=object_id,
            payload={},
        ))
    if recipients and db.bind and db.bind.dialect.name == "postgresql":
        db.execute(text("select pg_notify('pennywise_events', 'changed')"))


def add_audit(
    db: Session,
    actor_id: UUID | None,
    entity_type: str,
    entity_id: UUID,
    action: str,
    business_id: UUID | None = None,
    details: dict | None = None,
) -> None:
    db.add(AuditEvent(
        business_id=business_id,
        actor_id=actor_id,
        entity_type=entity_type,
        entity_id=entity_id,
        action=action,
        details=details or {},
    ))


def business_member_ids(db: Session, business_id: UUID) -> set[UUID]:
    from app.models import BusinessMembership

    return set(db.scalars(select(BusinessMembership.user_id).where(
        BusinessMembership.business_id == business_id,
    )).all())
