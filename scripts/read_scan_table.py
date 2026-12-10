"""Read Ukrainian nine-column equipment schedules from rasterized PDF pages."""

import csv
import io
import json
import os
import re
import subprocess
import sys
from bisect import bisect_right
from collections import defaultdict

from PIL import Image, ImageDraw


def line_centres(counts, threshold):
    groups = []
    for index, count in enumerate(counts):
        if count < threshold:
            continue
        if groups and index == groups[-1][-1] + 1:
            groups[-1].append(index)
        else:
            groups.append([index])
    return [sum(group) // len(group) for group in groups]


def read_table(filename):
    image = Image.open(filename).convert("L")
    w, h = image.size
    mask = image.point(lambda p: 255 if p < 140 else 0)

    # Deskew shallow scanner rotation using the long horizontal table rules.
    def score(angle):
        rotated = mask.rotate(angle)
        projection = rotated.resize((1, h), Image.Resampling.BOX)
        return sum(v * v for v in projection.getdata())

    angle = max((n / 20 for n in range(-16, 17)), key=score)
    mask = mask.rotate(angle)
    image = image.rotate(angle, fillcolor=255)
    ys = line_centres(mask.resize((1, h), Image.Resampling.BOX).getdata(), 60)
    if len(ys) < 4:
        return []
    band = mask.crop((0, ys[0] + 3, w, ys[min(8, len(ys) - 1)] - 2))
    xs = line_centres(band.resize((w, 1), Image.Resampling.BOX).getdata(), 95)
    if len(xs) < 10:
        return []
    draw = ImageDraw.Draw(image)
    for x in xs:
        draw.line((x, 0, x, h), fill=255, width=5)
    for y in ys:
        draw.line((0, y, w, y), fill=255, width=5)
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    raw = subprocess.run(
        ["tesseract", "stdin", "stdout", "-l", "ukr+eng", "--psm", "6", "tsv"],
        env={**os.environ, "OMP_THREAD_LIMIT": "1"},
        input=buf.getvalue(),
        capture_output=True,
        check=True,
        timeout=25,
    ).stdout.decode()
    cells = defaultdict(list)
    for word in csv.DictReader(io.StringIO(raw), delimiter="\t", quoting=csv.QUOTE_NONE):
        value = word.get("text", "").strip()
        if value and word["level"] == "5":
            col = bisect_right(xs, int(word["left"]) + int(word["width"]) // 2) - 1
            row = bisect_right(ys, int(word["top"]) + int(word["height"]) // 2) - 1
            cells[row, col].append(value)
    for row in range(min(len(ys), 8)):
        for col in range(len(xs) - 9):
            numbers = [(cells[row, col + i] or [""])[-1] for i in range(9)]
            if sum(val == str(i) for i, val in enumerate(numbers, 1)) < 7:
                continue
            header = " ".join(cells[row - 1, col + 1] + cells[row, col + 1]).lower()
            if "характеристик" not in header and "найменуван" not in header:
                continue
            return material_rows(cells, row + 1, len(ys) - 1, col)
    return []


def material_rows(cells, first, last, col):
    units = {
        "шт": "шт",
        "м": "м",
        "кг": "кг",
        "м²": "м²",
        "м³": "м³",
        "к-т": "компл",
        "компл": "компл",
    }
    result = []
    for row in range(first, last):
        name, mark, unit, qty = (" ".join(cells[row, col + n]) for n in (1, 2, 5, 6))
        unit = units.get(unit.lower().strip(" ."))
        number = re.fullmatch(r"(\d{1,9}(?:[.,]\d{1,3})?)(?:\s+[✓√vV/]+)?", qty)
        if not unit or not number or not name:
            continue
        quantity = number[1].replace(",", ".")
        if float(quantity) <= 0 or (unit in {"шт", "компл"} and not float(quantity).is_integer()):
            continue
        label = (name + " " + mark).strip()
        if len(label) <= 200:
            result.append(dict(name=label, unit=unit, quantity=quantity, source=label, ocr="1"))
    return result


if __name__ == "__main__":
    print(json.dumps(read_table(sys.argv[1]), ensure_ascii=False))
