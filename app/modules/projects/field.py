from datetime import date
from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.modules.auth.dependencies import CurrentUser, SessionDep
from app.modules.domain.models import Calculation, FieldRecord, ProjectMember, ProjectRole, User
from app.modules.projects.access import ProjectPermission, require_project_permission
from app.modules.projects.service import accessible_projects_query

router = APIRouter(tags=["field operations"])
Label = Annotated[str, Field(min_length=1, max_length=160)]
Quantity = Annotated[Decimal, Field(gt=0, le=10**9, decimal_places=3)]
Unit = Literal["м", "км", "шт", "компл", "м³", "кг"]


class Payload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)


class Plan(Payload):
    kind: Literal["plan"]
    section: Label
    work: Label
    foreman: UUID
    unit: Unit
    quantity: Quantity
    start: date
    end: date

    @model_validator(mode="after")
    def dates(self) -> "Plan":
        if self.end < self.start:
            raise ValueError("Закінчення раніше початку")
        return self


class Shift(Payload):
    kind: Literal["shift"]
    plan: UUID
    day: date
    quantity: Annotated[Decimal, Field(ge=0, le=10**9, decimal_places=3)]
    crew: Label
    blocker: str = Field(max_length=500)
    photo: str = Field(
        default="", max_length=300000, pattern=r"^(|data:image/jpeg;base64,[A-Za-z0-9+/]+=*)$"
    )


class Route(Payload):
    kind: Literal["route"]
    name: Label
    points: list[
        tuple[Annotated[float, Field(ge=-180, le=180)], Annotated[float, Field(ge=-90, le=90)]]
    ] = Field(min_length=2, max_length=2000)


class Circuit(Payload):
    kind: Literal["circuit"]
    name: Label
    source: Label
    destination: Label
    equipment: Literal["Вимикач", "Трансформатор", "Роз’єднувач", "Кабельна лінія"]


class RecordCreate(BaseModel):
    id: UUID
    data: Annotated[Plan | Shift | Route | Circuit, Field(discriminator="kind")]


@router.post("/projects/{project_id}/field")
async def save_record(
    project_id: UUID, body: RecordCreate, session: SessionDep, current_user: CurrentUser
) -> dict[str, UUID]:
    data = body.data
    permission = (
        ProjectPermission.MANAGE_CALCULATIONS
        if isinstance(data, Shift)
        else ProjectPermission.MANAGE_STRUCTURES
    )
    access = await require_project_permission(session, current_user, project_id, permission)
    if isinstance(data, Plan):
        member = await session.scalar(
            select(ProjectMember.id).where(
                ProjectMember.project_id == project_id, ProjectMember.user_id == data.foreman
            )
        )
        if not member:
            raise HTTPException(422, "Відповідального не призначено на об’єкт")
    if isinstance(data, Shift):
        plan = await session.scalar(
            select(FieldRecord).where(
                FieldRecord.id == data.plan,
                FieldRecord.project_id == project_id,
                FieldRecord.kind == "plan",
            )
        )
        if not plan:
            raise HTTPException(422, "Невідома робота")
        if access.membership.role == ProjectRole.FOREMAN and plan.payload["foreman"] != str(
            current_user.id
        ):
            raise HTTPException(403, "Роботу призначено іншому виконробу")
    author_id = current_user.id
    record = FieldRecord(
        id=body.id,
        project_id=project_id,
        author_id=current_user.id,
        kind=data.kind,
        payload=data.model_dump(mode="json"),
    )
    session.add(record)
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        existing = await session.get(FieldRecord, body.id)
        if (
            not existing
            or existing.project_id != project_id
            or existing.author_id != author_id
            or existing.payload != data.model_dump(mode="json")
        ):
            raise HTTPException(409, "Конфлікт запису") from None
    return {"id": body.id}


@router.get("/projects/{project_id}/field")
async def list_records(
    project_id: UUID, session: SessionDep, current_user: CurrentUser
) -> list[dict[str, Any]]:
    await require_project_permission(session, current_user, project_id)
    rows = await session.execute(
        select(FieldRecord, User.full_name)
        .join(User, User.id == FieldRecord.author_id)
        .where(FieldRecord.project_id == project_id, FieldRecord.kind != "erp")
        .order_by(FieldRecord.created_at, FieldRecord.id)
    )
    return [{"id": record.id, "author": author, **record.payload} for record, author in rows]


@router.get("/field/summary")
async def summary(session: SessionDep, current_user: CurrentUser) -> list[dict[str, Any]]:
    projects = list(await session.scalars(accessible_projects_query(current_user)))
    ids = [p.id for p in projects]
    rows = await session.scalars(
        select(FieldRecord)
        .where(FieldRecord.project_id.in_(ids), FieldRecord.kind.in_(["plan", "shift"]))
        .order_by(FieldRecord.created_at, FieldRecord.id)
    )
    work: dict[str, dict[str, Any]] = {}
    shifts = []
    for record in rows:
        if record.kind == "plan":
            work[str(record.id)] = {
                **record.payload,
                "id": record.id,
                "project_id": record.project_id,
                "actual": Decimal(0),
                "blocker": "",
                "last_day": "",
            }
        else:
            shifts.append(record.payload)
    for shift in shifts:
        plan = work.get(shift["plan"])
        if plan:
            plan["actual"] += Decimal(shift["quantity"])
            if shift["day"] >= plan["last_day"]:
                plan.update(blocker=shift["blocker"], last_day=shift["day"])
    orders = await session.scalars(
        select(Calculation).where(
            Calculation.project_id.in_(ids), Calculation.calculation_type == "material_request"
        )
    )
    supplies: dict[UUID, list[dict[str, Any]]] = {}
    for order in orders:
        supplies.setdefault(order.project_id, []).append(
            {
                "id": order.id,
                "title": order.title,
                "status": order.status,
                "items": order.result.get("items", []),
            }
        )
    people = {
        str(uid): name
        for uid, name in await session.execute(
            select(User.id, User.full_name).where(User.company_id == current_user.company_id)
        )
    }
    for row in work.values():
        row["responsible"] = people.get(row["foreman"], "")
    return [
        {
            "id": p.id,
            "name": p.name,
            "supplies": supplies.get(p.id, []),
            "works": [v for v in work.values() if v["project_id"] == p.id],
        }
        for p in projects
    ]
