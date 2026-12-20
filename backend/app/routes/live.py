import asyncio
import json
import logging
from collections.abc import AsyncIterator
from datetime import datetime, timezone

import asyncpg
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import exists, or_, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.models import BusinessMembership, LiveEvent, User
from app.security import access_token_expiration, bearer, get_current_user

router = APIRouter(tags=["live updates"])
logger = logging.getLogger(__name__)


def _async_database_url() -> str:
    url = get_settings().sqlalchemy_database_url
    if url.startswith("postgresql+psycopg://"):
        return url.replace("postgresql+psycopg://", "postgresql://", 1)
    if url.startswith("postgresql://") or url.startswith("postgres://"):
        return url
    raise HTTPException(status_code=503, detail="Live updates require the configured PostgreSQL backend.")


async def _event_stream(
    request: Request,
    user: User,
    db: Session,
    last_event_id: int,
    connection: asyncpg.Connection,
    token_expiry: datetime,
) -> AsyncIterator[str]:
    queue: asyncio.Queue[None] = asyncio.Queue()
    loop = asyncio.get_running_loop()
    listener = lambda *_: loop.call_soon_threadsafe(queue.put_nowait, None)
    await connection.add_listener("pennywise_events", listener)
    cursor = max(last_event_id, 0)
    try:
        while not await request.is_disconnected():
            remaining = (token_expiry - datetime.now(timezone.utc)).total_seconds()
            if remaining <= 0:
                yield "event: auth-expired\ndata: {}\n\n"
                return
            events = db.scalars(
                select(LiveEvent)
                .where(
                    LiveEvent.recipient_user_id == user.id,
                    LiveEvent.id > cursor,
                    or_(
                        LiveEvent.business_id.is_(None),
                        exists(select(BusinessMembership.id).where(
                            BusinessMembership.business_id == LiveEvent.business_id,
                            BusinessMembership.user_id == user.id,
                        )),
                    ),
                )
                .order_by(LiveEvent.id)
                .limit(100)
            ).all()
            if events:
                for event in events:
                    cursor = event.id
                    body = json.dumps({
                        "resource": event.resource,
                        "action": event.action,
                        "objectId": str(event.object_id),
                        "businessId": str(event.business_id) if event.business_id else None,
                    }, separators=(",", ":"))
                    yield f"id: {event.id}\nevent: change\ndata: {body}\n\n"
                continue
            try:
                await asyncio.wait_for(queue.get(), timeout=min(20, remaining))
            except TimeoutError:
                if datetime.now(timezone.utc) < token_expiry:
                    yield ": keep-alive\n\n"
    finally:
        try:
            await connection.remove_listener("pennywise_events", listener)
            await connection.close()
        except (asyncpg.PostgresError, OSError):
            logger.warning("Could not cleanly close an SSE PostgreSQL listener.")


@router.get("/events/stream")
async def stream_events(
    request: Request,
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if credentials is None:
        raise HTTPException(status_code=401, detail="A valid sign-in is required.")
    try:
        cursor = int(last_event_id or "0")
    except ValueError:
        raise HTTPException(status_code=400, detail="Last-Event-ID must be an integer.") from None
    try:
        connection = await asyncpg.connect(_async_database_url())
    except (asyncpg.PostgresError, OSError) as error:
        logger.exception("Could not connect to PostgreSQL for SSE.")
        raise HTTPException(status_code=503, detail="Live updates are temporarily unavailable.") from error
    return StreamingResponse(
        _event_stream(request, user, db, cursor, connection, access_token_expiration(credentials.credentials)),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no", "Connection": "keep-alive"},
    )
