from io import BytesIO
from typing import Any
from zipfile import ZipFile

import xlrd  # type: ignore[import-untyped]
from fastapi import HTTPException
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

LABELS = {
    "receipt": "Надходження",
    "issue": "Видача",
    "expense": "Витрати",
    "payment": "Оплата",
    "estimate": "Кошторис",
    "cancel": "Скасування",
}


def read_book(data: bytes) -> dict[str, Any]:
    try:
        if data.startswith(b"PK"):
            with ZipFile(BytesIO(data)) as archive:
                if sum(i.file_size for i in archive.infolist()) > 12_000_000:
                    raise HTTPException(413, "Завелика книга. Скопіюйте потрібні рядки")
            book = load_workbook(BytesIO(data), read_only=True, data_only=True, keep_links=False)
            sheet = book.worksheets[0]
            if (sheet.max_row or 0) > 1500 or (sheet.max_column or 0) > 50:
                raise HTTPException(422, "Перший аркуш має перевищення ліміту 1500 × 50")
            rows = [list(r) for r in sheet.iter_rows(values_only=True, max_row=1501, max_col=51)]
            book.close()
            while rows and not any(v is not None for v in rows[-1]):
                rows.pop()
            width = max((j + 1 for r in rows for j, v in enumerate(r) if v is not None), default=0)
            rows = [r[:width] for r in rows]
        else:
            old = xlrd.open_workbook(file_contents=data, on_demand=True)
            first = old.sheet_by_index(0)
            if first.nrows > 1500 or first.ncols > 50:
                raise HTTPException(422, "Ліміт аркуша 1500 × 50")
            rows = [first.row_values(i) for i in range(first.nrows)]
            old.release_resources()
        if (
            not rows
            or len(rows) > 1500
            or len(rows[0]) > 50
            or sum(len(str(v)) for r in rows for v in r) > 1500000
        ):
            raise HTTPException(422, "Скоротіть аркуш або вставте рядки вручну")
        return {"rows": [["" if v is None else str(v).strip() for v in r] for r in rows]}
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(422, "Не вдалося прочитати Excel. Вставте таблицю вручну") from None


def export_book(report: dict[str, Any], code: str) -> bytes:
    book = Workbook()
    book.remove(book.worksheets[0])

    def add(title: str, headers: list[str], rows: list[list[Any]]) -> None:
        sheet = book.create_sheet(title)
        for i, row in enumerate([headers, *rows], 1):
            for j, value in enumerate(row, 1):
                cell = sheet.cell(i, j, value)
                if isinstance(value, str):
                    cell.data_type = "s"
                if i == 1:
                    cell.fill = PatternFill("solid", fgColor="153F45")
                    cell.font = Font(bold=True, color="FFFFFF")
                    sheet.column_dimensions[get_column_letter(j)].width = (
                        42 if value in {"Номенклатура", "Контрагент", "ID", "Підстава"} else 19
                    )
        sheet.freeze_panes = "A2"
        sheet.auto_filter.ref = sheet.dimensions

    for group, title in [
        ({"receipt", "expense", "payment", "issue"}, "Операції"),
        ({"estimate"}, "Кошторис"),
    ]:
        add(
            title,
            [
                "Артикул",
                "Номенклатура",
                "Од.вим.",
                "Кількість",
                "Ціна",
                "Сума",
                "Операція",
                "Дата",
                "Документ",
                "Контрагент",
                "Об’єкт",
                "ID",
                "Послуга",
            ],
            [
                [
                    line["code"],
                    line["name"],
                    line["unit"],
                    float(line["qty"]),
                    float(line["price"]),
                    float(line["amount"]),
                    LABELS[r["action"]],
                    r["day"],
                    r["number"],
                    r["party"],
                    code,
                    r["id"],
                    "Так" if line["service"] else "Ні",
                ]
                for r in report["rows"]
                if not r["void"] and r["action"] in group
                for line in r["lines"]
            ],
        )
    add(
        "Залишки",
        ["Номенклатура", "Од.", "План", "Отримано", "Видано", "Залишок", "Докупити"],
        [
            [r[k] for k in ("name", "unit", "estimate", "receipt", "issue", "left", "need")]
            for r in report["stock"]
        ],
    )
    add(
        "Взаєморозрахунки",
        ["Контрагент", "Борг (+) / аванс (−)"],
        [[k, v] for k, v in report["vendors"].items()],
    )
    add(
        "Журнал",
        [
            "Дата",
            "Операція",
            "Документ",
            "Контрагент",
            "Сума",
            "Автор",
            "Скасовано",
            "ID",
            "Підстава",
            "Час запису",
        ],
        [
            [
                r["day"],
                LABELS[r["action"]],
                r["number"],
                r["party"],
                float(r["amount"]),
                r["author"],
                "Так" if r["void"] else "Ні",
                r["id"],
                r["target"],
                r["created"],
            ]
            for r in report["rows"]
        ],
    )
    stream = BytesIO()
    book.save(stream)
    return stream.getvalue()
