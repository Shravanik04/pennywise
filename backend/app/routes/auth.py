from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.email_service import send_email
from app.models import PasswordResetToken, User
from app.schemas import AuthOut, LoginIn, RegisterIn, ResetConfirmIn, ResetRequestIn, UserOut
from app.security import create_access_token, get_current_user, hash_password, random_token, secret_hash, verify_password

router = APIRouter(prefix="/auth", tags=["authentication"])


def _auth_out(user: User) -> AuthOut:
    return AuthOut(access_token=create_access_token(user.id), user=UserOut.model_validate(user))


@router.post("/register", response_model=AuthOut, status_code=status.HTTP_201_CREATED)
def register(payload: RegisterIn, db: Session = Depends(get_db)):
    email = str(payload.email).lower()
    if db.scalar(select(User).where(User.email == email)):
        raise HTTPException(status_code=409, detail="An account with this email already exists. Use password reset to reclaim an imported account.")
    user = User(email=email, display_name=payload.display_name.strip() if payload.display_name else None, password_hash=hash_password(payload.password))
    db.add(user)
    db.commit()
    db.refresh(user)
    return _auth_out(user)


@router.post("/token", response_model=AuthOut)
def login(payload: LoginIn, db: Session = Depends(get_db)):
    user = db.scalar(select(User).where(User.email == str(payload.email).lower()))
    if user is None or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Email or password is incorrect.")
    if user.password_reset_required:
        raise HTTPException(status_code=403, detail="This migrated account needs a password reset before sign-in.")
    return _auth_out(user)


@router.get("/me", response_model=UserOut)
def get_me(user: User = Depends(get_current_user)):
    return user


@router.post("/password-reset/request")
def request_password_reset(payload: ResetRequestIn, db: Session = Depends(get_db)):
    settings = get_settings()
    if not settings.email_configured:
        raise HTTPException(status_code=503, detail="Password reset email is unavailable until SMTP is configured.")
    user = db.scalar(select(User).where(User.email == str(payload.email).lower()))
    if user is not None:
        token = random_token()
        db.add(PasswordResetToken(
            user_id=user.id,
            token_hash=secret_hash(token),
            expires_at=datetime.now(timezone.utc) + timedelta(minutes=30),
        ))
        db.commit()
        reset_url = f"{settings.frontend_origin.rstrip('/')}/?password_reset={token}"
        try:
            send_email(user.email, "Reset your Pennywise password", f"Use this link within 30 minutes to set a new password:\n\n{reset_url}\n\nIf you did not request this, ignore this email.")
        except (OSError, RuntimeError) as error:
            raise HTTPException(status_code=503, detail=f"Password reset email could not be sent: {error}") from error
    return {"message": "If the account exists, password reset instructions have been sent."}


@router.post("/password-reset/confirm")
def confirm_password_reset(payload: ResetConfirmIn, db: Session = Depends(get_db)):
    now = datetime.now(timezone.utc)
    reset = db.scalar(select(PasswordResetToken).where(
        PasswordResetToken.token_hash == secret_hash(payload.token),
        PasswordResetToken.used_at.is_(None),
        PasswordResetToken.expires_at > now,
    ))
    if reset is None:
        raise HTTPException(status_code=400, detail="The password reset link is invalid or expired.")
    user = db.get(User, reset.user_id)
    if user is None:
        raise HTTPException(status_code=400, detail="The password reset link is invalid or expired.")
    reset.used_at = now
    user.password_hash = hash_password(payload.password)
    user.password_reset_required = False
    db.commit()
    return {"message": "Password updated. You can now sign in."}


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(_: User = Depends(get_current_user)):
    return None
