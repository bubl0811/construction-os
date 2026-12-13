from io import BytesIO
from typing import Any
from xml.sax.saxutils import escape

from reportlab.lib.styles import ParagraphStyle  # type: ignore[import-untyped]
from reportlab.lib.units import mm  # type: ignore[import-untyped]
from reportlab.pdfbase import pdfmetrics  # type: ignore[import-untyped]
from reportlab.pdfbase.ttfonts import TTFont  # type: ignore[import-untyped]
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer  # type: ignore[import-untyped]
from xlsxwriter import Workbook  # type: ignore[import-untyped]

COLUMNS = {
    "vehicle": (
        "Автомобілі",
        (
            ("model", "Марка й модель"),
            ("plate", "Держномер"),
            ("condition", "Стан"),
            ("mileage", "Поточний пробіг, км"),
            ("reading_day", "Дата показання"),
            ("oil_day", "Дата заміни оливи"),
            ("oil_km", "Остання заміна, км"),
            ("next_oil", "Наступна заміна, км"),
            ("remarks", "Зауваження"),
        ),
    ),
    "fleet_fault": (
        "Несправності",
        (
            ("day", "Дата"),
            ("description", "Опис"),
            ("urgency", "Терміновість"),
            ("status", "Стан"),
        ),
    ),
    "fleet_visit": (
        "Записи на СТО",
        (
            ("booked", "Дата запису"),
            ("appointment", "Візит"),
            ("station", "СТО"),
            ("work", "Роботи"),
            ("status", "Стан"),
            ("result", "Результат"),
        ),
    ),
}


def fleet_report(records: list[dict[str, Any]], extension: str) -> bytes:
    output = BytesIO()
    cars = {
        str(r["id"]): " · ".join(filter(None, (r["model"], r.get("plate"))))
        for r in records
        if r.get("kind") == "vehicle"
    }
    sections = []
    for kind, (title, columns) in COLUMNS.items():
        headers = [label for _, label in columns]
        if kind != "vehicle":
            headers.insert(0, "Авто")
        rows = []
        for record in records:
            if record.get("kind") != kind:
                continue
            row = [record.get(key) for key, _ in columns]
            if kind != "vehicle":
                row.insert(0, cars.get(str(record["vehicle"]), str(record["vehicle"])))
            rows.append(row)
        sections.append((title, headers, rows))

    if extension == "xlsx":
        with Workbook(output, {"strings_to_formulas": False, "strings_to_urls": False}) as book:
            header = book.add_format({"bold": True, "bg_color": "#DDEBF7"})
            for title, headers, rows in sections:
                sheet = book.add_worksheet(title)
                sheet.write_row(0, 0, headers, header)
                sheet.freeze_panes(1, 0)
                sheet.set_column(0, len(headers) - 1, 24)
                for index, row in enumerate(rows, 1):
                    sheet.write_row(index, 0, row)
    else:
        pdfmetrics.registerFont(
            TTFont("FleetSans", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
        )
        style = ParagraphStyle("Fleet", fontName="FleetSans", fontSize=10, leading=14)
        heading = ParagraphStyle("Section", parent=style, fontSize=15, spaceAfter=8)
        story = []
        for title, headers, rows in sections:
            story.append(Paragraph(title, heading))
            if not rows:
                story.append(Paragraph("Записів немає", style))
            for row in rows:
                for label, value in zip(headers, row, strict=True):
                    if value is not None and value != "":
                        story.append(Paragraph(escape(f"{label}: {value}"), style))
                story.append(Spacer(1, 4 * mm))
        SimpleDocTemplate(output, title="Автопарк").build(story)
    return output.getvalue()
