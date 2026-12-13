from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from hashlib import sha256
from typing import Any, Literal
from uuid import UUID

from anyio import to_thread
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.modules.auth.dependencies import CurrentUser, SessionDep
from app.modules.domain.models import FieldRecord, Project, User
from app.modules.projects.access import require_project_permission
from app.modules.projects.erp_excel import export_book, read_book

router = APIRouter(prefix="/projects/{project_id}/erp", tags=["ERP"])
MANAGERS = {"owner", "admin", "project_manager"}
RIGHTS = {
    "estimate": MANAGERS | {"engineer"},
    "receipt": MANAGERS | {"accountant", "procurement"},
    "issue": MANAGERS | {"engineer", "procurement"},
    "expense": MANAGERS | {"accountant"},
    "payment": MANAGERS | {"accountant"},
    "cancel": MANAGERS,
}
Row = dict[str, Any]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)


class Line(Strict):
    code: str = Field(default="", max_length=80)
    name: str = Field(min_length=1, max_length=200)
    unit: str = Field(min_length=1, max_length=24)
    qty: Decimal = Field(gt=0, max_digits=14, decimal_places=6, le=100000000)
    price: Decimal = Field(ge=0, max_digits=14, decimal_places=6, le=100000000)
    service: bool = False

    @property
    def amount(self) -> Decimal:
        return (self.qty * self.price).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


class Document(Strict):
    id: UUID
    action: Literal["estimate", "receipt", "issue", "expense", "payment", "cancel"]
    day: date
    number: str = Field(min_length=1, max_length=80)
    party: str = Field(default="", max_length=180)
    lines: list[Line] = Field(max_length=1000)
    target: UUID | None = None

    @model_validator(mode="after")
    def validate_document(self) -> "Document":
        if self.action == "cancel":
            if not self.target or self.lines or not self.party:
                raise ValueError("Вкажіть причину скасування")
            return self
        if self.target or not self.lines or (self.action != "estimate" and not self.party):
            raise ValueError("Перевірте реквізити документа")
        for line in self.lines:
            if self.action in {"receipt", "issue"} and line.service:
                raise ValueError("Послуги враховуйте окремо")
            if self.action == "issue" and line.price:
                raise ValueError("Видача ведеться в кількісному обліку")
            if self.action in {"payment", "expense", "receipt"} and line.amount <= 0:
                raise ValueError("Вкажіть суму")
        return self


def key(value: str) -> str:
    return " ".join(value.casefold().split())


def balances(rows: list[Row]) -> Row:
    void = {r["target"] for r in rows if r["action"] == "cancel"}
    stock: dict[tuple[str, str], Row] = {}
    vendors: dict[str, Decimal] = {}
    totals = dict.fromkeys(RIGHTS, Decimal(0))
    seen = set()
    for row in sorted(rows, key=lambda x: (x["day"], x["action"] == "issue")):
        action = row["action"]
        row["void"] = row["id"] in void
        if row["void"] or action == "cancel":
            continue
        vendor = key(row["party"])
        signature = (action, key(row["number"]), vendor, row["day"][:4])
        if signature in seen:
            raise HTTPException(409, "Такий номер уже є за цей рік для цього контрагента й типу")
        seen.add(signature)
        total = Decimal(row["amount"])
        totals[action] += total
        if action in {"receipt", "expense", "payment"}:
            vendors[vendor] = vendors.get(vendor, Decimal(0)) + (
                -total if action == "payment" else total
            )
        if action not in {"estimate", "receipt", "issue"}:
            continue
        for line in row["lines"]:
            if line["service"]:
                continue
            item = (key(line["name"]), key(line["unit"]).rstrip("."))
            entry = stock.setdefault(
                item,
                dict(
                    name=line["name"],
                    unit=line["unit"],
                    estimate=Decimal(0),
                    receipt=Decimal(0),
                    issue=Decimal(0),
                ),
            )
            entry[action] += Decimal(line["qty"])
            entry["left"] = entry["receipt"] - entry["issue"]
            entry["need"] = max(Decimal(0), entry["estimate"] - entry["receipt"])
            if entry["left"] < 0:
                raise HTTPException(409, f"Недостатньо на складі на {row['day']} · {line['name']}")
    actual = totals["receipt"] + totals["expense"]
    version = sha256(
        "|".join(
            sorted(
                r["id"] for r in rows if not r["void"] and r["action"] in {"estimate", "receipt"}
            )
        ).encode()
    ).hexdigest()
    return dict(
        version=version,
        rows=rows,
        stock=list(stock.values()),
        vendors=vendors,
        plan=totals["estimate"],
        actual=actual,
        remaining=totals["estimate"] - actual,
        paid=totals["payment"],
        due=actual - totals["payment"],
    )


async def access(session: SessionDep, user: CurrentUser, pid: UUID) -> list[str]:
    member = (await require_project_permission(session, user, pid)).membership
    allowed = [act for act, roles in RIGHTS.items() if member.role in roles]
    if not allowed:
        raise HTTPException(403, "Немає доступу до фінансів об’єкта")
    return allowed


async def records(session: SessionDep, pid: UUID) -> list[Row]:
    result = await session.execute(
        select(FieldRecord, User.full_name)
        .join(User, User.id == FieldRecord.author_id)
        .where(FieldRecord.project_id == pid, FieldRecord.kind == "erp")
        .order_by(FieldRecord.created_at, FieldRecord.id)
    )
    return [dict(r.payload, author=name, created=r.created_at.isoformat()) for r, name in result]


@router.get("")
async def overview(project_id: UUID, session: SessionDep, current_user: CurrentUser) -> Row:
    allowed = await access(session, current_user, project_id)
    return dict(allowed=allowed, **balances(await records(session, project_id)))


@router.post("")
async def post(
    project_id: UUID, body: Document, session: SessionDep, current_user: CurrentUser
) -> Row:
    await session.execute(
        select(Project.id)
        .where(Project.id == project_id, Project.company_id == current_user.company_id)
        .with_for_update()
    )
    if body.action not in await access(session, current_user, project_id):
        raise HTTPException(403, "Недостатньо прав для цієї операції")
    rows = await records(session, project_id)
    data = body.model_dump(mode="json")
    data["amount"] = str(sum((line.amount for line in body.lines), Decimal(0)))
    for raw, line in zip(data["lines"], body.lines, strict=True):
        raw["amount"] = str(line.amount)
    for row in rows:
        if row["id"] == data["id"]:
            if all(row[k] == v for k, v in data.items()):
                return {"id": body.id}
            raise HTTPException(409, "Ідентифікатор вже використано")
    if body.action == "cancel":
        if not any(
            r["id"] == data["target"] and r["action"] != "cancel" and r["day"] <= data["day"]
            for r in rows
        ) or any(r["target"] == data["target"] for r in rows):
            raise HTTPException(409, "Перевірте дату і стан документа")
    balances([*rows, data])
    session.add(
        FieldRecord(
            id=body.id, project_id=project_id, author_id=current_user.id, kind="erp", payload=data
        )
    )
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise HTTPException(409, "Конфлікт документа") from None
    return {"id": body.id}


@router.post("/preview")
async def preview(
    project_id: UUID, request: Request, session: SessionDep, current_user: CurrentUser
) -> Row:
    await access(session, current_user, project_id)
    return await to_thread.run_sync(read_book, await request.body())


@router.get("/exchange.xlsx")
async def exchange(project_id: UUID, session: SessionDep, current_user: CurrentUser) -> Response:
    await access(session, current_user, project_id)
    report = balances(await records(session, project_id))
    project = await session.get(Project, project_id)
    assert project
    return Response(
        await to_thread.run_sync(export_book, report, project.code),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="erp.xlsx"'},
    )
