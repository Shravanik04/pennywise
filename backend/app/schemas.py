from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator


class APIModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class UserOut(APIModel):
    id: UUID
    email: EmailStr
    display_name: str | None = None


class AuthOut(APIModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    user: UserOut


class RegisterIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    display_name: str | None = Field(default=None, max_length=160)


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)


class ResetRequestIn(BaseModel):
    email: EmailStr


class ResetConfirmIn(BaseModel):
    token: str = Field(min_length=32, max_length=256)
    password: str = Field(min_length=8, max_length=128)


class ReceiptItemIn(BaseModel):
    id: str = Field(min_length=1, max_length=80)
    name: str = Field(min_length=1, max_length=160)
    category: str = Field(min_length=1, max_length=80)
    price: Decimal = Field(ge=0, max_digits=12, decimal_places=2)
    quantity: Decimal | None = Field(default=None, gt=0, max_digits=8, decimal_places=3)


class ExpenseIn(BaseModel):
    id: UUID
    merchant: str = Field(min_length=1, max_length=160)
    date: date
    amount: Decimal = Field(gt=0, max_digits=12, decimal_places=2)
    category: str = Field(min_length=1, max_length=80)
    entryType: Literal["expense", "income"] = "expense"
    items: list[ReceiptItemIn] = Field(default_factory=list, max_length=200)
    tax: Decimal | None = Field(default=None, ge=0, max_digits=12, decimal_places=2)
    subtotal: Decimal | None = Field(default=None, ge=0, max_digits=12, decimal_places=2)
    receiptName: str | None = Field(default=None, max_length=255)
    receiptType: str | None = Field(default=None, max_length=100)
    icon: str = Field(default="receipt", min_length=1, max_length=40)
    tone: str = Field(default="mint", min_length=1, max_length=40)
    createdAt: int
    version: int | None = Field(default=None, ge=1)

    @field_validator("merchant", "category")
    @classmethod
    def trim_required_text(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("This field cannot be blank.")
        return value


class ExpenseOut(APIModel):
    id: UUID
    merchant: str
    date: date
    amount: Decimal
    category: str
    entryType: Literal["expense", "income"]
    items: list[dict]
    tax: Decimal | None
    subtotal: Decimal | None
    receiptName: str | None
    receiptType: str | None
    icon: str
    tone: str
    createdAt: int
    version: int
    updatedAt: datetime


class BudgetIn(BaseModel):
    id: UUID
    category: str = Field(min_length=1, max_length=80)
    limit: Decimal = Field(gt=0, max_digits=12, decimal_places=2)
    version: int | None = Field(default=None, ge=1)


class BudgetOut(APIModel):
    id: UUID
    category: str
    limit: Decimal
    version: int
    updatedAt: datetime


class BudgetReplaceIn(BaseModel):
    budgets: list[BudgetIn] = Field(max_length=100)
    expectedVersions: dict[UUID, int | None]


class BusinessCreateIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)


class BusinessOut(APIModel):
    id: UUID
    name: str
    owner_id: UUID
    role: Literal["owner", "manager", "employee"]
    created_at: datetime


class BusinessRequestIn(BaseModel):
    purpose: str = Field(min_length=2, max_length=500)
    merchant: str | None = Field(default=None, max_length=160)
    amount: Decimal = Field(gt=0, max_digits=12, decimal_places=2)
    currency: str = Field(default="INR", pattern=r"^[A-Z]{3}$")
    category: str = Field(default="Other", min_length=1, max_length=80)
    date: date


class DecisionIn(BaseModel):
    decision: Literal["approved", "rejected"]
    otp: str = Field(pattern=r"^\d{6}$")
    qrReference: str = Field(min_length=32, max_length=256)
    note: str | None = Field(default=None, max_length=1000)


class InvitationIn(BaseModel):
    email: EmailStr
    role: Literal["manager", "employee"]


class InvitationAcceptIn(BaseModel):
    token: str = Field(min_length=32, max_length=256)


class BankTransactionIn(BaseModel):
    date: date
    description: str = Field(min_length=1, max_length=500)
    amount: Decimal = Field(max_digits=12, decimal_places=2)
    currency: str = Field(default="INR", pattern=r"^[A-Z]{3}$")
    reference: str | None = Field(default=None, max_length=255)
    fingerprint: str = Field(pattern=r"^[a-f0-9]{64}$")

    @field_validator("amount")
    @classmethod
    def amount_must_be_nonzero(cls, value: Decimal) -> Decimal:
        if value == 0:
            raise ValueError("Transaction amount must not be zero.")
        return value


class BankImportIn(BaseModel):
    business_id: UUID | None = None
    transactions: list[BankTransactionIn] = Field(min_length=1, max_length=5000)


class BankMatchIn(BaseModel):
    request_id: UUID | None = None


class ReconciliationResolveIn(BaseModel):
    resolution: str = Field(min_length=2, max_length=1000)
    request_id: UUID | None = None
    bank_transaction_id: UUID | None = None


class NotificationOut(APIModel):
    id: UUID
    kind: str
    message: str
    read_at: datetime | None
    created_at: datetime


class ReceiptOut(APIModel):
    id: UUID
    request_id: UUID | None
    expense_id: UUID | None
    file_name: str
    content_type: str
    byte_size: int
    created_at: datetime


class PaymentOut(APIModel):
    id: UUID
    request_id: UUID
    amount: Decimal
    currency: str
    status: str
    provider: str | None
    provider_reference: str | None
    updated_at: datetime


class BankTransactionOut(APIModel):
    id: UUID
    transaction_date: date
    description: str
    amount: Decimal
    currency: str
    provider_reference: str | None
    transaction_fingerprint: str
    matched_request_id: UUID | None


class ReconciliationOut(APIModel):
    id: UUID
    request_id: UUID | None
    bank_transaction_id: UUID | None
    reason: str
    details: str
    status: str
    resolution: str | None
    created_at: datetime


class MemberOut(APIModel):
    id: UUID
    user_id: UUID
    role: str
    created_at: datetime


class RequestOut(APIModel):
    id: UUID
    business_id: UUID
    requester_id: UUID
    purpose: str
    merchant: str | None
    amount: Decimal
    currency: str
    category: str
    transaction_date: date
    status: str
    decided_by: UUID | None
    decided_at: datetime | None
    created_at: datetime


class BusinessWorkspaceOut(BaseModel):
    requests: list[RequestOut]
    members: list[MemberOut]
    receipts: list[ReceiptOut]
    payments: list[PaymentOut]
    transactions: list[BankTransactionOut]
    reconciliations: list[ReconciliationOut]
    notifications: list[NotificationOut]


class OTPOut(BaseModel):
    qrReference: str
    expiresAt: datetime
    deliveryConfigured: bool = True


class QRReviewOut(BaseModel):
    requestId: UUID
    expiresAt: datetime
    request: RequestOut
