"use strict";

const fleetFields = {
  vehicle: [
    ["model","Марка й модель","text",true], ["plate","Держномер","text"],
    ["condition","Технічний стан",["Стан не уточнено","У роботі","Потребує огляду","У ремонті"]],
    ["remarks","Зауваження щодо роботи авто","textarea"],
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
  const oil = node("details");
  oil.append(node("summary", "Заміна оливи"));
  const oilKeys = ["oil_day", "oil_km", "next_oil"];
  for (const [key, caption, type, required] of fields) {
    const label = node("label", caption);
    const control = node(Array.isArray(type) ? "select" : type === "textarea" ? "textarea" : "input");
    if (Array.isArray(type)) {
      for (const value of type) control.add(new Option(value,value));
    } else if (type === "textarea") {
      control.rows = 3;
      control.maxLength = 2000;
      control.placeholder = "Наприклад, на нерівностях чути стук спереду праворуч";
      label.className = "fleet-remarks";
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
    if (oilKeys.includes(key)) {
      if (!oil.parentNode) editor.append(oil);
      oil.append(label);
      if (record?.[key] != null) oil.open = true;
    } else editor.append(label);
  }
  if (kind === "vehicle") {
    const {oil_km, next_oil, mileage, reading_day} = editor.elements;
    next_oil.placeholder = "Показання одометра, км";
    const validateOil = () => {
      next_oil.setCustomValidity(next_oil.value && oil_km.value &&
        next_oil.valueAsNumber <= oil_km.valueAsNumber
        ? "Вкажіть показання одометра більше за " + oil_km.value + " км." : "");
    };
    oil_km.oninput = next_oil.oninput = validateOil;
    mileage.oninput = () => {
      if (!mileage.value) reading_day.value = "";
      else if (!reading_day.value) reading_day.value = today();
    };
    validateOil();
  }
  const symptom = editor.elements.namedItem(kind === "vehicle" ? "remarks" : "description");
  if (symptom) {
    const plan = node("div");
    plan.className = "fleet-advice";
    symptom.closest("label").after(plan);
    const update = () => renderInspection(plan, symptom.value);
    symptom.addEventListener("input", update);
    update();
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
      if (kind === "vehicle") data.reading_day = data.mileage == null ? null : data.reading_day || today();
      if (kind === "vehicle" && data.next_oil != null && data.oil_km != null && data.next_oil <= data.oil_km)
        throw new Error("Пробіг наступної заміни має перевищувати пробіг останньої.");
      if (kind === "fleet_visit" && data.appointment.slice(0,10) < data.booked)
        throw new Error("Візит на СТО раніше дати оформлення запису.");
      await api(endpoint, JSON.stringify({revision:record?.revision ?? 0,data}));
      const records = await api(base()+"/field");
      renderFleet(records, true);
      host.replaceChildren(node("p","Збережено"));
    });
  };
  host.scrollIntoView({block:"start"});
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
  for (const extension of ["xlsx","pdf"]) {
    el("fleet-"+extension).onclick = () => run(async () => {
      const response = await fetch("/api/v1"+base()+"/fleet/export/"+extension,
        {headers:{Authorization:"Bearer "+token}});
      if (!response.ok) throw new Error("Помилка завантаження файлу. Код " + response.status);
      const url = URL.createObjectURL(await response.blob());
      const link = node("a");
      link.href = url;
      link.download = "Автопарк-"+today()+"."+extension;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(()=>URL.revokeObjectURL(url), 60000);
    });
  }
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
    if (car.remarks) {
      const original = node("p", car.remarks);
      original.className = "fleet-original";
      card.append(node("h4","Зауваження щодо роботи авто"), original);
      const plan = node("div");
      renderInspection(plan, car.remarks);
      card.append(plan);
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
        if (faults && item.status !== "Усунена") {
          const plan = node("div");
          renderInspection(plan, item.description);
          row.append(plan);
        }
        if (editable) row.append(fleetButton("Редагувати",()=>editFleet(kind,car,item)));
        details.append(row);
      }
      if (editable) details.append(fleetButton(faults ? "Додати несправність" : "Додати запис на СТО",()=>editFleet(kind,car)));
      card.append(details);
    }
    list.append(card);
  }
}

const inspectionRules = [
  {
    name:"Гальма", match:/гальм|тормоз|колодк|педаль.{0,20}(провал|м.як)/u,
    check:"Перевірити накладки, диски, супорти й герметичність гальмівного контуру. Заміряти товщину деталей та порівняти з допусками для цієї моделі.",
    repair:"Колодки або диски замінити за підтвердженого зносу чи пошкодження. При витоку визначити й усунути його джерело.",
    stop:/не гальмує|не тормозит|відмовили гальма|отказали тормоза|провал.{0,18}педал|педаль.{0,18}провал|скрег|скреж|метал.{0,12}(тертя|звук)/u
  },
  {
    name:"Тиск оливи", match:/(тиск|давлен|ламп|індикатор|индикатор).{0,30}(масл|олив)|(масл|олив).{0,24}(тиск|давлен)|маслянк|масленк/u,
    check:"На СТО перевірити рівень та витоки оливи, виміряти фактичний тиск манометром і порівняти з вимогами виробника. Перевірити датчик та проводку.",
    repair:"Датчик замінюють при підтвердженій несправності. При низькому фактичному тиску потрібна діагностика системи мащення.",
    alert:"Якщо під час роботи двигуна горить індикатор тиску оливи, безпечно зупиніться, заглушіть двигун і викличте техдопомогу."
  },
  {
    name:"Охолодження двигуна", match:/перегр|перегрев|закип|кипить|антифриз|охолоджу|охлажда|температур.{0,18}(рост|зрост|червон|красн)/u,
    check:"На охолодженому двигуні перевірити рівень рідини, герметичність системи, роботу вентилятора, термостата та насоса.",
    repair:"Замінити деталь із підтвердженим дефектом, наприклад негерметичний патрубок чи несправний термостат.",
    alert:"При перегріві або парі з-під капота безпечно зупиніться й заглушіть двигун. Кришку гарячої системи охолодження не відкривайте."
  },
  {
    name:"Підвіска та кермове керування", match:/підвіс[кц]|подвес[кц]|ходов[а-яі]|люфт.{0,12}(керм|рул)|(?:стук|грюк|грем|стуч|гуп|хруст).{0,65}(нерів|неров|ям|купин|кочк|сперед|ззад|поворот)|(?:ям|нерів|неров|кочк).{0,45}(стук|стуч|гуп|хруст)/u,
    check:"Уточнити бік і умови появи стуку. На підйомнику перевірити кріплення, люфти шарнірів, кермових тяг, втулок і стійок стабілізатора.",
    repair:"Замінити конкретний шарнір, втулку чи стійку після виявлення надмірного люфту або пошкодження."
  },
  {
    name:"Колеса й шини", match:/вібрац|вибрац|б[’']?є кермо|бь[её]т руль|тягне (вліво|вправо|ліворуч|праворуч)|тянет (влево|вправо)|боковин|грижа.{0,15}(шин|колес)/u,
    check:"Уточнити, чи залежить симптом від швидкості або гальмування. Перевірити шини, тиск, кріплення коліс, биття дисків та балансування.",
    repair:"Пошкоджену шину або диск замінити після огляду. Дисбаланс усувають балансуванням."
  },
  {
    name:"Запуск і заряджання", match:/стартер|генератор|акумулятор|аккумулятор|зарядк|зарядж|не завод|не зав[ео]л|не запуска|важко завод|довго крут/u,
    check:"З’ясувати, чи стартер прокручує двигун. Перевірити АКБ під навантаженням, клеми й падіння напруги при пуску. Якщо стартер крутить нормально, перевірити подачу пального і керування двигуном.",
    repair:"АКБ, стартер або генератор замінити лише після перевірки відповідного вузла та його електричних з’єднань."
  },
  {
    name:"Робота двигуна", match:/троїть|троит|смика|дерга|дьорга|глох|глухне|тяга (зникла|пропала)|не тягне|не тянет|втрат.{0,12}потуж|check engine|чек двиг/u,
    check:"Зчитати коди та параметри в момент збою. Перевірити подачу пального та повітря, для бензинового двигуна також систему запалювання.",
    repair:"Котушку, свічку, форсунку чи датчик замінити після перевірки саме цього компонента за процедурою виробника."
  },
  {
    name:"Витік оливи", match:/(витік|теч[её]|підтіка|кап[ає]|пятн|плям).{0,25}(масл|олив)|(масл|олив).{0,18}(тече|кап|підтіка)/u,
    check:"Уточнити, звідки йде витік. На СТО перевірити рівень оливи, оглянути фільтр, зливну пробку, ущільнення та місця стиків.",
    repair:"Замінити ущільнення чи пошкоджену деталь у підтвердженому місці витоку та повторно перевірити герметичність."
  },
  {
    name:"Зчеплення та коробка передач", match:/зчеплен|сцеплен|коробк.{0,12}передач|передач.{0,20}(вибива|виліта|вылета|не вмика)|буксу.{0,12}(зчеп|сцеп)/u,
    check:"Уточнити тип коробки й на яких передачах виникає симптом. Перевірити привід перемикання та витоки. Для механічної коробки також перевірити хід і роботу приводу зчеплення.",
    repair:"Спершу локалізувати дефект приводу, зчеплення чи коробки. Перелік деталей для заміни визначити після перевірки."
  },
  {
    name:"Витік пального", match:/(запах|пахне|пахнет|витік|теч[её]|підтіка).{0,20}(бензин|пальн|палив|топлив|соляр)/u,
    check:"Перевірити герметичність бака, паливних магістралей, з’єднань та ущільнень.",
    repair:"Усунути підтверджене джерело витоку, після ремонту перевірити герметичність.",
    alert:"При видимому витоку пального безпечно зупиніться, заглушіть двигун і викличте техдопомогу."
  }
];

function renderInspection(host, description) {
  host.replaceChildren();
  const clauses = description.toLowerCase().replaceAll("’","'").split(/[.;!?\n]+/u)
    .map(part=>part.trim()).filter(Boolean);
  if (!clauses.length) return;
  const noIssues = /^(?:(?:без|немає|нет) (?:зауважень|замечаний|скарг|жалоб|несправностей)|(?:зауважень|замечаний|скарг) (?:немає|нет)|все (?:добре|справно))$/u;
  if (clauses.every(part=>noIssues.test(part))) return;
  host.append(node("h4","Попередній план діагностики для СТО"));
  const unmatched = new Set(clauses.filter(part=>!noIssues.test(part)));
  for (const rule of inspectionRules) {
    const matches = clauses.filter(part=>rule.match.test(part));
    if (!matches.length) continue;
    matches.forEach(part=>unmatched.delete(part));
    const group = node("div");
    group.append(node("b",rule.name));
    if (rule.alert || (rule.stop && matches.some(part=>rule.stop.test(part)))) {
      group.append(node("p",rule.alert || "Якщо гальма втратили ефективність, педаль провалюється або чути металевий скрегіт при гальмуванні, безпечно зупиніться та викличте техдопомогу."));
    }
    group.append(node("p","Що перевірити. "+rule.check),node("p","Рішення про заміну. "+rule.repair));
    host.append(group);
  }
  if (unmatched.size) host.append(node("p","Потрібне уточнення щодо «"+[...unmatched].join("; ")+"». Де й коли з’являється симптом: на холодному двигуні, у русі, на повороті чи під навантаженням? Вкажіть індикатор або код помилки, якщо є. Даних для вибору деталі поки недостатньо."));
}
