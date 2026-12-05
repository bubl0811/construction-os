from decimal import ROUND_CEILING, Decimal
from typing import Any, Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field, ValidationError


class Material(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    unit: Literal["м", "шт", "кг", "компл"]
    quantity: Decimal = Field(gt=0, le=10**9, decimal_places=3)
    reserve: Decimal = Field(ge=0, le=100, decimal_places=2)


class Specification(BaseModel):
    items: list[Material] = Field(min_length=1, max_length=500)


def calculate_materials(raw: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    try:
        spec = Specification.model_validate(raw)
    except ValidationError as error:
        raise HTTPException(422, "Перевірте позиції, кількість та відсоток запасу") from error
    rows = []
    for item in spec.items:
        step = Decimal(1) if item.unit in {"шт", "компл"} else Decimal("0.001")
        if step == 1 and item.quantity != item.quantity.to_integral_value():
            raise HTTPException(422, "Для штук і комплектів вкажіть цілу кількість")
        required = item.quantity * (1 + item.reserve / 100)
        rows.append(
            {
                **item.model_dump(mode="json"),
                "order": str(required.quantize(step, rounding=ROUND_CEILING)),
            }
        )
    return spec.model_dump(mode="json"), {"items": rows}
