import hashlib
import secrets
from typing import Annotated

from anyio import to_thread
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select, update

from app.core.rate_limit import enforce_rate_limit
from app.core.security import hash_password, verify_password
from app.modules.auth.dependencies import CurrentUser, SessionDep
from app.modules.domain.models import AccountAuditEvent, CompanyRole, User

router = APIRouter(prefix="/auth", tags=["account recovery"])
Password = Annotated[str, Field(min_length=12, max_length=128)]


class Issue(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    email: EmailStr | None = None


class Redeem(BaseModel):
    email: EmailStr
    code: str = Field(min_length=30, max_length=128)
    new_password: Password


@router.post("/recovery-code")
async def issue_code(
    payload: Issue, session: SessionDep, current_user: CurrentUser
) -> dict[str, str]:
    await enforce_rate_limit("issue-recovery", str(current_user.id), 5, 300)
    if not await to_thread.run_sync(
        verify_password, payload.current_password, current_user.password_hash
    ):
        raise HTTPException(403, "Перевірте поточний пароль")
    target = current_user
    if payload.email and payload.email.lower() != current_user.email.lower():
        if current_user.company_role not in {CompanyRole.OWNER, CompanyRole.ADMIN}:
            raise HTTPException(403, "Потрібні права адміністратора компанії")
        member = await session.scalar(
            select(User).where(
                User.company_id == current_user.company_id,
                User.email == payload.email.lower(),
                User.company_role == CompanyRole.MEMBER,
                User.is_active.is_(True),
            )
        )
        if not member:
            raise HTTPException(404, "Працівника компанії не знайдено")
        target = member
    code = secrets.token_urlsafe(32)
    target.recovery_digest = hashlib.sha256(code.encode()).hexdigest()
    session.add(
        AccountAuditEvent(
            company_id=target.company_id,
            actor_id=current_user.id,
            action="recovery_code_issued",
            old_value={},
            new_value={"target": str(target.id)},
        )
    )
    await session.commit()
    return {"code": code}


@router.post("/recover")
async def recover(payload: Redeem, session: SessionDep) -> dict[str, bool]:
    email = payload.email.lower()
    await enforce_rate_limit("redeem-recovery", email, 8, 300)
    digest = hashlib.sha256(payload.code.strip().encode()).hexdigest()
    query = select(User).where(
        User.email == email, User.is_active.is_(True), User.recovery_digest == digest
    )
    user = await session.scalar(query)
    if not user:
        raise HTTPException(400, "Пошта або одноразовий код недійсні")
    hashed = await to_thread.run_sync(hash_password, payload.new_password)
    updated = await session.execute(
        update(User)
        .where(User.id == user.id, User.is_active.is_(True), User.recovery_digest == digest)
        .values(password_hash=hashed, recovery_digest=None, auth_version=User.auth_version + 1)
        .returning(User.id)
    )
    if updated.scalar_one_or_none() is None:
        raise HTTPException(400, "Одноразовий код уже використано")
    session.add(
        AccountAuditEvent(
            company_id=user.company_id,
            actor_id=user.id,
            action="password_recovered",
            new_value={},
            old_value={},
        )
    )
    await session.commit()
    return {"changed": True}
