"use strict";
const erpLabels = {
  estimate: "Кошторис",
  receipt: "Надходження",
  issue: "Видача",
  expense: "Інші витрати",
  payment: "Оплата",
  cancel: "Скасування",
};
const erpMoney = (n) =>
  Number(n).toLocaleString("uk-UA", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }) + " ₴";
let erpData,
  erpVersion = 0,
  erpAction,
  erpId;
const docForm = el("erpDoc");
function resetErp() {
  erpVersion++;
  erpData = null;
  docForm.reset();
  docForm.hidden = true;
  el("erpTab").hidden = true;
  el("erpExport").disabled = el("erpOrder").disabled = true;
  for (const id of [
    "Names",
    "Stats",
    "Actions",
    "Lines",
    "Stock",
    "Map",
    "History",
    "Vendors",
    "Msg",
    "partners",
  ])
    el(id === "partners" ? id : "erp" + id).replaceChildren();
  el("erpFind").value = "";
}
function erpButton(text, fn) {
  const b = node("button", text);
  b.type = "button";
  b.onclick = fn;
  return b;
}
async function loadErp() {
  const version = ++erpVersion;
  el("erpMsg").textContent = "Завантаження…";
  try {
    const data = await api(base() + "/erp");
    if (version !== erpVersion) return;
    erpData = data;
    el("erpMsg").textContent = "";
    el("erpExport").disabled = false;
    el("erpStats").replaceChildren(
      ...Object.entries({
        plan: "Кошторис",
        actual: "Закупівлі й витрати",
        remaining: "Залишок бюджету",
        paid: "Сплачено",
        due: "Борг (+) / аванс (−)",
      }).map(([k, v]) => {
        const a = node("article", v);
        a.append(node("strong", erpMoney(data[k])));
        if (k === "remaining" && data[k] < 0) a.className = "over";
        return a;
      }),
    );
    el("erpActions").replaceChildren(
      ...data.allowed
        .filter((k) => k !== "cancel")
        .map((k) => erpButton("+ " + erpLabels[k], () => openErp(k))),
      erpButton("Оновити", loadErp),
    );
    el("erpStock").replaceChildren(
      data.stock.length
        ? table(
            [
              "Матеріал",
              "Од.",
              "План",
              "Отримано",
              "Видано",
              "Залишок",
              "Потреба",
            ],
            data.stock.map((r) => [
              r.name,
              r.unit,
              r.estimate,
              r.receipt,
              r.issue,
              r.left,
              r.need,
            ]),
          )
        : node("p", "Додайте кошторис або надходження."),
    );
    el("erpNames").replaceChildren(
      ...data.stock.map(
        (r) => new Option(r.unit + " · залишок " + r.left, r.name),
      ),
    );
    el("erpOrder").hidden = !canWriteField;
    el("erpOrder").disabled = !data.stock.some((s) => s.need > 0);
    el("erpVendors").replaceChildren(
      table(
        ["Контрагент", "Борг (+) / аванс (−)"],
        Object.entries(data.vendors).map(([k, v]) => [k, erpMoney(v)]),
      ),
    );
    el("partners").replaceChildren(
      ...[
        ...new Set(
          data.rows
            .filter(
              (r) =>
                !r.void && ["receipt", "expense", "payment"].includes(r.action),
            )
            .map((r) => r.party),
        ),
      ].map((v) => new Option(v, v)),
    );
    erpHistory();
  } catch (e) {
    if (version === erpVersion) {
      erpData = null;
      el("erpExport").disabled = el("erpOrder").disabled = true;
      for (const id of [
        "Stats",
        "Actions",
        "Stock",
        "History",
        "Vendors",
        "Names",
      ])
        el("erp" + id).replaceChildren();
      el("erpMsg").replaceChildren(
        node("span", e.message + " "),
        erpButton("Повторити", loadErp),
      );
    }
  }
}
function erpHistory() {
  if (!erpData) return;
  const q = el("erpFind").value.trim().toLowerCase();
  const history = el("erpHistory");
  history.replaceChildren();
  for (const r of [...erpData.rows].reverse()) {
    if (
      ![r.number, r.party, ...r.lines.map((l) => l.name + " " + l.code)]
        .join(" ")
        .toLowerCase()
        .includes(q)
    )
      continue;
    const d = node("details");
    d.append(
      node(
        "summary",
        [
          r.day,
          erpLabels[r.action] + " №" + r.number,
          r.party,
          r.action === "issue" ? "" : erpMoney(r.amount),
          r.void ? "Скасовано" : "",
        ]
          .filter(Boolean)
          .join(" · "),
      ),
      node("p", r.author + " · " + new Date(r.created).toLocaleString("uk-UA")),
    );
    if (r.lines.length)
      d.append(
        table(
          ["Артикул", "Назва", "Од.", "Кількість", "Ціна", "Сума"],
          r.lines.map((l) => [
            l.code,
            l.name,
            l.unit,
            l.qty,
            l.price,
            erpMoney(l.amount),
          ]),
        ),
      );
    if (!r.void && r.action !== "cancel" && erpData.allowed.includes("cancel"))
      d.append(
        erpButton("Скасувати документ", () => {
          const party = prompt("Причина скасування документа №" + r.number);
          if (party?.trim())
            saveErp({
              id: crypto.randomUUID(),
              action: "cancel",
              target: r.id,
              number: r.number,
              day: today(),
              party,
              lines: [],
            });
        }),
      );
    history.append(d);
  }
  if (!history.children.length) history.textContent = "Документів не знайдено.";
}
el("erpFind").oninput = erpHistory;
function openErp(action) {
  if (!docForm.hidden && !confirm("Замінити відкриту чернетку?")) return;
  docForm.reset();
  docForm.hidden = false;
  erpAction = action;
  erpId = crypto.randomUUID();
  docForm.elements.day.value = today();
  docForm.elements.party.required = action !== "estimate";
  el("erpParty").textContent =
    action === "issue"
      ? "Одержувач / бригада"
      : action === "estimate"
        ? "Розділ (за потреби)"
        : "Контрагент";
  el("erpHeading").textContent = erpLabels[action];
  el("erpLines").replaceChildren();
  el("erpMap").replaceChildren();
  el("erpImport").open = false;
  el("erpImport").hidden = action === "payment";
  el("erpMore").hidden = action === "payment";
  erpLine(
    action === "payment"
      ? { name: "Оплата постачальнику", unit: "грн", qty: 1 }
      : {},
  );
  docForm.elements.number.focus();
}
el("erpClose").onclick = () => {
  docForm.hidden = true;
};
el("erpMore").onclick = () => erpLine();
const numeric = (v) =>
  String(v ?? "")
    .replace(/\s/g, "")
    .replace(",", ".");
function erpLine(item = {}) {
  const row = node("fieldset");
  const pay = erpAction === "payment",
    issue = erpAction === "issue";
  for (const [k, title] of Object.entries({
    code: "Артикул",
    name: "Назва",
    unit: "Од.",
    qty: "Кількість",
    price: pay ? "Сума, грн" : "Ціна, грн",
    service: "Послуга",
  })) {
    const label = node("label", title),
      input = node("input");
    input.name = k;
    input.required = !["code", "service"].includes(k);
    if (k === "service") {
      input.type = "checkbox";
      input.checked =
        erpAction === "expense" ||
        (erpAction === "estimate" &&
          (item.service || /^послуг/i.test(item.unit)));
      label.hidden = erpAction !== "estimate";
    } else if (k === "qty" || k === "price") {
      input.type = "number";
      input.step = "0.000001";
      input.min = k === "qty" ? "0.000001" : "0";
      input.max = "100000000";
      input.value = issue && k === "price" ? "0" : numeric(item[k]);
    } else {
      input.maxLength = { name: 200, unit: 24, code: 80 }[k];
      input.value = item[k] || "";
    }
    if ((pay && k !== "price") || (issue && k === "price")) label.hidden = true;
    if (k === "name" && ["receipt", "issue"].includes(erpAction)) {
      input.setAttribute("list", "erpNames");
      input.oninput = () => {
        const found = erpData.stock.filter((r) => r.name === input.value);
        if (found.length === 1) row.elements.unit.value = found[0].unit;
      };
    }
    label.append(input);
    row.append(label);
  }
  if (!pay)
    row.append(
      erpButton("Прибрати", () => {
        row.remove();
        erpTotal();
      }),
    );
  const warning = node("span");
  warning.className = "warning";
  row.append(warning);
  row.dataset.amount = numeric(item.amount);
  row.dataset.source = item.source || "";
  el("erpLines").append(row);
  if (!item.source) erpTotal();
}
function erpTotal() {
  let cents = 0n;
  for (const row of el("erpLines").children) {
    const { qty, price } = row.elements;
    if (!qty.validity.rangeOverflow && !price.validity.rangeOverflow) {
      const value =
        (BigInt(Math.round(Number(qty.value) * 1e6)) *
          BigInt(Math.round(Number(price.value) * 1e6)) +
          5000000000n) /
        10000000000n;
      cents += value;
      const sum = row.dataset.amount;
      const bad = sum !== "" && Math.round(Number(sum) * 100) !== Number(value);
      const msg = bad
        ? "Рядок " +
          row.dataset.source +
          " · у файлі " +
          sum +
          " грн, розраховано " +
          erpMoney(Number(value) / 100) +
          ". Звірте кількість і ціну."
        : "";
      row.querySelector(".warning").textContent = msg;
      price.setCustomValidity(msg);
    }
  }
  el("erpTotal").textContent =
    "Позицій " +
    el("erpLines").children.length +
    (erpAction === "issue" ? "" : " · Разом " + erpMoney(Number(cents) / 100));
}
el("erpLines").oninput = erpTotal;
function saveErp(payload) {
  run(async () => {
    await api(base() + "/erp", JSON.stringify(payload));
    if (payload.action !== "cancel") docForm.hidden = true;
    await loadErp();
  });
}
docForm.onsubmit = (e) => {
  e.preventDefault();
  const lines = Array.from(el("erpLines").children, (r) =>
    Object.fromEntries(
      [...r.querySelectorAll("input")].map((i) => [
        i.name,
        i.type === "checkbox" ? i.checked : i.value.trim(),
      ]),
    ),
  );
  if (!lines.length) {
    el("erpMsg").textContent = "Додайте позицію";
    return;
  }
  const { number, day, party } = docForm.elements;
  saveErp({
    action: erpAction,
    id: erpId,
    day: day.value,
    number: number.value,
    party: party.value,
    lines,
  });
};
el("erpFile").onchange = () =>
  run(async () => {
    const f = el("erpFile").files[0];
    if (!f) return;
    if (f.size > 1048576)
      throw Error("Файл понад 1 МБ. Вставте діапазон з Excel.");
    const data = await api(
      base() + "/erp/preview",
      new Blob([f], { type: "application/octet-stream" }),
    );
    mapErp(data.rows);
  });
el("erpPaste").oninput = (e) =>
  mapErp(
    e.target.value
      .trimEnd()
      .split(/\r?\n/)
      .map((r) => r.split("\t")),
  );
function mapErp(rows) {
  const panel = el("erpMap");
  panel.replaceChildren();
  if (!rows.length || rows.length > 1500 || rows.some((r) => r.length > 50)) {
    panel.textContent = "Ліміт 1500 рядків і 50 стовпців";
    return;
  }
  const width = Math.max(...rows.map((r) => r.length));
  const header = rows.findIndex((r) =>
    r.some((v) => /номенклатура|найменування|назва/i.test(v)),
  );
  const headers = rows[header] || [];
  const fields = {};
  for (const [k, title, re] of [
    ["code", "Артикул", /артикул|шифр|код/i],
    ["name", "Назва", /номенклатура|найменування|назва/i],
    ["unit", "Одиниця", /^од|одиниц/i],
    ["qty", "Кількість", /кільк|кіл-сть/i],
    ["price", "Ціна", /^ціна$|поточна ціна/i],
    ["amount", "Сума для звірки", /^сума$/i],
  ]) {
    if (erpAction === "issue" && ["price", "amount"].includes(k)) continue;
    const label = node("label", title),
      select = node("select");
    select.add(new Option("—", "-1"));
    for (let i = 0; i < width; i++)
      select.add(
        new Option(
          i + 1 + " " + (headers[i] || rows[0][i] || "").slice(0, 25),
          i,
        ),
      );
    let index = headers.findLastIndex((v) => re.test(v.trim()));
    if (header < 0) index = ["name", "unit", "qty", "price"].indexOf(k);
    select.value = String(index < width ? index : -1);
    label.append(select);
    panel.append(label);
    fields[k] = select;
  }
  const start = header + 1;
  const stop = rows.findIndex(
    (r, i) => i > start && r.some((v) => /^\s*(разом|всього|усього)/i.test(v)),
  );
  for (const [k, title, v] of [
    ["from", "З рядка", start + 1],
    ["to", "До рядка", stop === -1 ? rows.length : stop],
  ]) {
    const label = node("label", title),
      input = node("input");
    input.type = "number";
    input.value = v;
    label.append(input);
    panel.append(label);
    fields[k] = input;
  }
  const preview = node("div");
  preview.append(
    table(
      ["№", ...Array.from({ length: width }, (_, i) => i + 1)],
      rows.slice(start, start + 3).map((r, i) => [start + i + 1, ...r]),
    ),
  );
  const msg = node("p");
  panel.append(
    preview,
    erpButton("Перенести до чернетки", () => {
      const a = Number(fields.from.value),
        b = Number(fields.to.value);
      if (
        !Number.isInteger(a) ||
        !Number.isInteger(b) ||
        a < 1 ||
        b > rows.length ||
        a > b ||
        b - a >= 1000
      ) {
        msg.textContent = "Перевірте діапазон. До 1000 позицій.";
        return;
      }
      const items = [];
      for (let i = a - 1; i < b; i++) {
        const r = rows[i];
        if (r.every((v) => !v.trim())) continue;
        const item = { source: i + 1 };
        for (const [k, f] of Object.entries(fields))
          if (f.tagName === "SELECT") item[k] = (r[f.value] || "").trim();
        if (
          !item.name ||
          !item.unit ||
          !(Number(numeric(item.qty)) > 0) ||
          (erpAction !== "issue" &&
            (!item.price || !(Number(numeric(item.price)) >= 0)))
        ) {
          msg.textContent = "Перевірте стовпці та рядок " + (i + 1);
          return;
        }
        items.push(item);
      }
      if (!items.length) {
        msg.textContent = "Немає даних";
        return;
      }
      if (
        [...el("erpLines").children].some((r) => r.elements.name.value) &&
        !confirm("Замінити позиції чернетки?")
      )
        return;
      el("erpLines").replaceChildren();
      items.forEach(erpLine);
      erpTotal();
      const bad = [...el("erpLines").querySelectorAll(".warning")].filter(
        (v) => v.textContent,
      );
      msg.textContent =
        el("erpTotal").textContent +
        (bad.length
          ? " · Перевірте розбіжності (" +
            bad.length +
            "). " +
            bad[0].textContent
          : " · Звірте підсумок перед збереженням.");
    }),
    msg,
  );
}
el("erpExport").onclick = () =>
  run(async () => {
    const res = await fetch("/api/v1" + base() + "/erp/exchange.xlsx", {
      headers: { Authorization: "Bearer " + token },
    });
    if (!res.ok) throw Error("Звіт не сформовано. Оновіть дані.");
    const a = node("a");
    a.href = URL.createObjectURL(await res.blob());
    a.download =
      "Облік-" +
      el("projects").selectedOptions[0].title +
      "-" +
      today() +
      ".xlsx";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  });
el("erpOrder").onclick = () => {
  const lines = erpData.stock.filter((r) => r.need > 0);
  const units = [...el("line").content.querySelectorAll("option")].map(
    (o) => o.value,
  );
  if (
    lines.some((r) => !units.includes(r.unit.toLowerCase().replace(/\.$/, "")))
  ) {
    el("erpMsg").textContent =
      "Є одиниці, яких немає у формі заявки. Перевірте одиниці у звіті Excel.";
    return;
  }
  if (
    lines.length > 500 ||
    lines.some(
      (r) =>
        (Number(r.need) * 1000) % 1 > 0.000001 &&
        Math.abs(((Number(r.need) * 1000) % 1) - 1) > 0.000001,
    )
  ) {
    el("erpMsg").textContent =
      "Заявка підтримує до 500 позицій і 3 знаки після коми. Скористайтеся звітом Excel.";
    return;
  }
  if (
    !confirm(
      "Заповнити нову чернетку заявки замість поточної? Перевірте матеріали в дорозі.",
    )
  )
    return;
  clearDraft();
  el("request").dataset.erpVersion = erpData.version;
  el("lines").replaceChildren();
  el("request").elements.title.value = "Матеріали за кошторисом " + today();
  for (const r of lines) {
    const f = addLine().elements;
    f.material.value = r.name;
    f.unit.value = r.unit.toLowerCase().replace(/\.$/, "");
    f.quantity.value = r.need;
  }
  showPanel("supplies");
  el("request").scrollIntoView();
};
