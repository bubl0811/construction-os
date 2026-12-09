"use strict";

const fleetFields = {
  vehicle: [
    ["model","Марка й модель","text",true], ["plate","Держномер","text"],
    ["condition","Технічний стан",["Стан не уточнено","У роботі","Потребує огляду","У ремонті"]],
    ["mileage","Поточний пробіг, км","number"], ["reading_day","Дата показання","date"],
    ["oil_day","Дата останньої заміни оливи","date"], ["oil_km","Пробіг останньої заміни, км","number"],
    ["next_oil","Наступна заміна оливи, км","number"]
  ],
  fleet_fault: [
    ["day","Дата виявлення","date",true], ["description","Опис несправності","text",true],
    ["urgency","Терміновість",["Планова","Термінова"]], ["status","Стан",["Відкрита","У ремонті","Усунена"]]
  ],
  fleet_visit: [
    ["booked","Дата оформлення запису","date",true], ["appointment","Візит на СТО (місцевий час)","datetime-local",true],
    ["station","Назва СТО","text",true], ["work","Заплановані роботи","text",true],
    ["status","Стан запису",["Заплановано","Виконано","Скасовано"]], ["result","Виконані роботи та результат","text"]
  ]
};

function oilNotice(car) {
  if (car.next_oil == null || car.mileage == null) return "";
  const left = car.next_oil - car.mileage;
  if (left < 0) return "Прострочено заміну оливи на " + (-left) + " км";
  if (left === 0) return "Час замінити оливу";
  return left <= 500 ? "До заміни оливи " + left + " км" : "";
}

function fleetButton(label, action) {
  const button = node("button", label);
  button.type = "button";
  button.onclick = action;
  return button;
}

function editFleet(kind, car, record) {
  const host = el("fleetEditor"), editor = node("form");
  const title = {vehicle:"Картка авто", fleet_fault:"Несправність", fleet_visit:"Запис на СТО"}[kind];
  host.replaceChildren(node("h3", title + (car ? " · " + car.model : "")), editor);
  const fields = fleetFields[kind];
  for (const [key, caption, type, required] of fields) {
    const label = node("label", caption);
    const control = node(Array.isArray(type) ? "select" : "input");
    if (Array.isArray(type)) {
      for (const value of type) control.add(new Option(value,value));
    } else {
      control.type = type;
      if (type === "number") { control.min = 0; control.max = 9999999; control.step = 1; }
      if (type === "text") control.maxLength = key === "plate" ? 20 : key === "result" ? 500 : 160;
    }
    control.name = key;
    control.required = Boolean(required);
    if (record?.[key] != null) control.value = record[key];
    else if (["booked","day"].includes(key)) control.value = today();
    label.append(control);
    editor.append(label);
  }
  const save = node("button","Зберегти");
  save.type = "submit";
  editor.append(save, fleetButton("Скасувати",()=>host.replaceChildren()));
  const id = record?.id ?? crypto.randomUUID(), endpoint = base()+"/fleet/"+id;
  editor.onsubmit = event => {
    event.preventDefault();
    run(async () => {
      const data = {kind};
      if (kind !== "vehicle") data.vehicle = car.id;
      for (const [key,,type] of fields) {
        const value = editor.elements[key].value.trim();
        data[key] = type === "number" ? (value === "" ? null : Number(value)) :
          (type === "date" && !value ? null : value);
      }
      if (kind === "vehicle" && (data.mileage == null) !== (data.reading_day == null))
        throw new Error("Заповніть пробіг і дату показання разом.");
      if (kind === "vehicle" && data.next_oil != null && data.oil_km != null && data.next_oil <= data.oil_km)
        throw new Error("Пробіг наступної заміни має перевищувати пробіг останньої.");
      if (kind === "fleet_visit" && data.appointment.slice(0,10) < data.booked)
        throw new Error("Візит на СТО раніше дати оформлення запису.");
      await api(endpoint, JSON.stringify({revision:record?.revision ?? 0,data}));
      await refresh();
    });
  };
  editor.elements[0].focus();
}

function renderFleet(records, editable) {
  const cars = records.filter(r => r.kind === "vehicle");
  const list = el("fleetList"), alerts = el("fleetAlerts");
  list.replaceChildren();
  alerts.replaceChildren();
  alerts.hidden = true;
  el("fleetAdd").hidden = !editable;
  el("fleetAdd").onclick = () => editFleet("vehicle");
  if (!cars.length) list.append(node("p","На цьому об’єкті ще немає автомобілів."));
  for (const car of cars) {
    const name = [car.model,car.plate].filter(Boolean).join(" · ");
    const card = node("article"), notice = oilNotice(car);
    card.append(node("h3",name),node("p",car.condition));
    if (car.mileage != null) card.append(node("p","Пробіг "+car.mileage+" км на "+car.reading_day));
    if (car.oil_km != null || car.oil_day) {
      card.append(node("p","Остання заміна оливи · "+[car.oil_day,car.oil_km == null ? "" : car.oil_km+" км"].filter(Boolean).join(" · ")));
    }
    card.append(node("p",car.next_oil == null ? "Пробіг наступної заміни оливи не вказано" : "Наступна заміна оливи на "+car.next_oil+" км"));
    if (notice) {
      card.append(node("strong",notice));
      if (alerts.hidden) { alerts.hidden = false; alerts.append(node("h2","Заміна оливи")); }
      alerts.append(fleetButton(name+" · "+notice,()=>{showPanel("fleet");card.scrollIntoView({block:"center"});}));
    }
    if (editable) card.append(fleetButton("Оновити дані авто",()=>editFleet("vehicle",car,car)));
    for (const kind of ["fleet_fault","fleet_visit"]) {
      const faults = kind === "fleet_fault";
      const history = records.filter(r => r.vehicle === car.id && r.kind === kind)
        .sort((a,b)=>(b.day || b.appointment).localeCompare(a.day || a.appointment));
      const details = node("details");
      details.append(node("summary",(faults ? "Несправності" : "Записи на СТО")+" ("+history.length+")"));
      for (const item of history) {
        const row = node("article");
        const parts = faults ? [item.day,item.description,item.urgency,item.status] :
          [item.appointment.replace("T"," ").slice(0,16),item.station,item.work,item.status,"Запис оформлено "+item.booked,item.result];
        row.append(node("p",parts.filter(Boolean).join(" · ")));
        if (editable) row.append(fleetButton("Редагувати",()=>editFleet(kind,car,item)));
        details.append(row);
      }
      if (editable) details.append(fleetButton(faults ? "Додати несправність" : "Додати запис на СТО",()=>editFleet(kind,car)));
      card.append(details);
    }
    list.append(card);
  }
}
