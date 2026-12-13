from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.modules.auth.dependencies import CurrentUser, SessionDep
from app.modules.domain.models import FieldRecord
from app.modules.projects.access import ProjectPermission, require_project_permission
from app.modules.projects.field import list_records
from app.modules.projects.fleet_export import fleet_report

router = APIRouter(tags=["fleet"])
Km = Annotated[int, Field(ge=0, le=9999999)]
Name = Annotated[str, Field(min_length=1, max_length=160)]


class FleetData(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Vehicle(FleetData):
    kind: Literal["vehicle"]
    model: Name
    plate: str = Field(max_length=20)
    remarks: str = Field(default="", max_length=2000)
    mileage: Km | None
    reading_day: date | None
    condition: Literal["Стан не уточнено", "У роботі", "Потребує огляду", "У ремонті"]
    oil_day: date | None
    oil_km: Km | None
    next_oil: Km | None

    @model_validator(mode="after")
    def check_readings(self) -> "Vehicle":
        if (self.mileage is None) != (self.reading_day is None):
            raise ValueError("Вкажіть пробіг разом із датою показання")
        if self.oil_km is not None:
            if self.next_oil is not None and self.next_oil <= self.oil_km:
                raise ValueError("Наступна заміна має бути після попередньої")
        return self


class Fault(FleetData):
    kind: Literal["fleet_fault"]
    vehicle: UUID
    day: date
    description: Name
    urgency: Literal["Планова", "Термінова"]
    status: Literal["Відкрита", "У ремонті", "Усунена"]


class Visit(FleetData):
    kind: Literal["fleet_visit"]
    vehicle: UUID
    booked: date
    appointment: datetime
    station: Name
    work: Name
    status: Literal["Заплановано", "Виконано", "Скасовано"]
    result: str = Field(max_length=500)

    @model_validator(mode="after")
    def check_dates(self) -> "Visit":
        if self.appointment.date() < self.booked:
            raise ValueError("Візит раніше дати запису")
        return self


class FleetSave(BaseModel):
    revision: int = Field(ge=0)
    data: Annotated[Vehicle | Fault | Visit, Field(discriminator="kind")]


@router.post("/projects/{project_id}/fleet/{record_id}")
async def save_fleet(
    project_id: UUID,
    record_id: UUID,
    body: FleetSave,
    session: SessionDep,
    current_user: CurrentUser,
) -> dict[str, int]:
    await require_project_permission(
        session, current_user, project_id, ProjectPermission.MANAGE_STRUCTURES
    )
    data = body.data
    if isinstance(data, (Fault, Visit)):
        parent = await session.scalar(
            select(FieldRecord.id).where(
                FieldRecord.id == data.vehicle,
                FieldRecord.project_id == project_id,
                FieldRecord.kind == "vehicle",
            )
        )
        if parent is None:
            raise HTTPException(422, "Авто не знайдено на цьому об’єкті")
    row = await session.scalar(
        select(FieldRecord)
        .where(FieldRecord.id == record_id, FieldRecord.project_id == project_id)
        .with_for_update()
    )
    revision = body.revision + 1
    payload = {**data.model_dump(mode="json"), "revision": revision}
    if row is None:
        if body.revision:
            raise HTTPException(409, "Запис змінився. Оновіть сторінку")
        session.add(
            FieldRecord(
                id=record_id,
                project_id=project_id,
                author_id=current_user.id,
                kind=data.kind,
                payload=payload,
            )
        )
    else:
        if row.kind != data.kind:
            raise HTTPException(409, "Конфлікт типу запису")
        if isinstance(data, Vehicle) and "remarks" not in data.model_fields_set:
            payload["remarks"] = row.payload.get("remarks", "")
        if row.payload == payload:
            return {"revision": revision}
        if row.payload.get("revision") != body.revision:
            raise HTTPException(409, "Запис оновлено. Відкрийте актуальну версію")
        if isinstance(data, (Fault, Visit)) and row.payload["vehicle"] != str(data.vehicle):
            raise HTTPException(422, "Запис належить іншому авто")
        row.payload = payload
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise HTTPException(409, "Конфлікт запису. Оновіть сторінку") from None
    return {"revision": revision}


@router.get("/projects/{project_id}/fleet/export/{extension}")
async def export_fleet(
    project_id: UUID,
    extension: Literal["xlsx", "pdf"],
    session: SessionDep,
    current_user: CurrentUser,
) -> Response:
    records = await list_records(project_id, session, current_user)
    media = (
        "application/pdf"
        if extension == "pdf"
        else ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    )
    return Response(
        fleet_report(records, extension),
        media_type=media,
        headers={"Content-Disposition": f'attachment; filename="fleet.{extension}"'},
    )
