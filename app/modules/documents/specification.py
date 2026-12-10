import json
import re
import subprocess
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi import HTTPException

# Match complete headings and cells so dimensions, marks and costs cannot become quantities.
COLUMNS = re.compile(r"\s{2,}|\t+")
NAME = {
    "найменування",
    "назва",
    "матеріал",
    "найменування матеріалу",
    "найменування та технічна характеристика",
    "description",
}
UNITS = {
    "од. вим.",
    "од.вим.",
    "одиниця виміру",
    "од.",
    "од. виміру",
    "одиниця вимірювання",
    "unit",
}
QUANTITY = {"кількість", "кільк.", "кіл.", "к-ть", "кільк. за проєктом", "qty"}
UNIT_VALUES = {"m": "м", "м": "м", "шт": "шт", "кг": "кг", "компл": "компл", "комплект": "компл"}
MARK = {"марка", "тип, марка", "тип і марка", "позначення матеріалу"}


def parse_specification(text: str) -> list[dict[str, str]]:
    rows = []
    headers: list[str] = []
    for line in text.splitlines():
        cells = COLUMNS.split(line.strip())
        normalized = [s.casefold() for s in cells]
        if any(s in NAME for s in normalized) and any(s in QUANTITY for s in normalized):
            headers = normalized if any(s in UNITS for s in normalized) else []
            continue
        if not headers or len(cells) != len(headers):
            continue
        values = dict(zip(headers, cells, strict=True))
        name = next(values[h] for h in headers if h in NAME)
        mark = next((values[h] for h in headers if h in MARK), "")
        unit = next(values[h] for h in headers if h in UNITS).casefold().rstrip(".")
        quantity = next(values[h] for h in headers if h in QUANTITY).replace(",", ".")
        if name.casefold().startswith(("разом", "усього", "всього", "підсумок")):
            continue
        if unit not in UNIT_VALUES or not re.fullmatch(r"\d{1,10}(?:\.\d{1,3})?", quantity):
            continue
        number = Decimal(quantity)
        if not 0 < number <= 10**9 or (
            unit in {"шт", "компл", "комплект"} and number != number.to_integral_value()
        ):
            continue
        label = f"{name} {mark}".strip()
        if len(label) <= 200:
            rows.append(
                {
                    "name": label,
                    "unit": UNIT_VALUES[unit],
                    "quantity": quantity,
                    "source": line.strip(),
                }
            )
        if len(rows) > 500:
            raise HTTPException(422, "Аркуш містить понад 500 позицій")
    return rows


def extract(path: Path, page: int) -> list[dict[str, str]]:
    with TemporaryDirectory() as directory:
        output = Path(directory) / "page.txt"
        try:
            subprocess.run(
                [
                    "prlimit",
                    "--as=536870912",
                    "--cpu=10",
                    "--fsize=2097152",
                    "--",
                    "pdftotext",
                    "-layout",
                    "-f",
                    str(page),
                    "-l",
                    str(page),
                    str(path),
                    str(output),
                ],
                check=True,
                timeout=15,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        except (OSError, subprocess.SubprocessError) as error:
            raise HTTPException(422, "Не вдалося прочитати текст аркуша") from error
        text = output.read_text(encoding="utf-8")
        parsed = parse_specification(text)
        if parsed or len(text.strip()) > 100:
            return parsed
        prefix = Path(directory) / "scan"
        limits = ["prlimit", "--as=805306368", "--cpu=40", "--"]
        try:
            subprocess.run(
                [
                    *limits,
                    "pdftoppm",
                    "-gray",
                    "-scale-to",
                    "2200",
                    "-singlefile",
                    "-f",
                    str(page),
                    "-l",
                    str(page),
                    str(path),
                    str(prefix),
                ],
                check=True,
                timeout=20,
                stderr=subprocess.DEVNULL,
            )
            scan = subprocess.run(
                [
                    *limits,
                    "/usr/bin/python3",
                    str(Path(__file__).resolve().parents[3] / "scripts/read_scan_table.py"),
                    str(prefix.with_suffix(".pgm")),
                ],
                check=True,
                timeout=35,
                capture_output=True,
            )
            rows: list[dict[str, str]] = json.loads(scan.stdout)
            return rows
        except (OSError, subprocess.SubprocessError, ValueError) as error:
            raise HTTPException(422, "Не вдалося розпізнати скан аркуша") from error
