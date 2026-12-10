"use strict";
const el = id => document.getElementById(id);
let token = "";
let busy = false;
let identity;
async function run(action) {
  if (busy) return;
  busy = true;
  document.querySelector("main").inert = true;
  el("status").textContent = "Обробка…";
  try {
    const result = await action();
    el("status").textContent = "";
    return result;
  }
  catch (error) { el("status").textContent = error.message; }
  finally { busy = false; document.querySelector("main").inert = false; }
}
async function api(path, body, method) {
  const headers = {};
  if (token) headers.Authorization = "Bearer " + token;
  if (typeof body === "string") headers["Content-Type"] = "application/json";
  const response = await fetch("/api/v1" + path, {method:method || (body ? "POST" : "GET"), headers, body});
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(typeof error.detail === "string" ? error.detail : "Перевірте введені дані. Код " + response.status);
  }
  return response.status === 204 ? null : response.json();
}
function form(id, action) {
  el(id).onsubmit = event => {
    event.preventDefault();
    run(() => action(new FormData(el(id))));
  };
}
const base = () => "/projects/" + el("projects").value;
function addLine() {
  const row = el("line").content.firstElementChild.cloneNode(true);
  row.querySelector("button").onclick = () => {
    row.remove();
    if (!el("lines").children.length) addLine();
  };
  el("lines").append(row);
  return row;
}
function renderRequest(item) {
  const article = document.createElement("article");
  article.id="request-"+item.id;
  const heading = document.createElement("strong");
  heading.textContent = item.title;
  article.append(heading);
  const references = item.sources.map(s => s.document_name + " · стор. " + s.page);
  const project = el("projects").selectedOptions[0].text;
  const info = [project, ...references, item.created_at.slice(0,10)];
  const details = document.createElement("p");
  details.textContent = info.join(" · ");
  article.append(details);
  const rows = [["Матеріал","Од.","За проєктом","Запас, %","На складі","У дорозі","Поставка","До закупівлі"]];
  for (const row of item.result.items) {
    rows.push([row.name,row.unit,row.quantity,row.reserve,row.stock || 0,row.inbound || 0,row.delivery || "",row.order]);
    const line = document.createElement("p");
    line.textContent = row.name + " — " + row.order + " " + row.unit;
    article.append(line);
  }
  const button = document.createElement("button");
  button.textContent = "Завантажити CSV";
  button.onclick = () => {
    const cells = [[item.title],info,...rows].map(row => row.map(value => {
      let s = String(value);
      if (/^[=+@-]/.test(s.trimStart())) s = "'" + s;
      return '"' + s.replaceAll('"','""') + '"';
    }).join(";")).join("\r\n");
    const url = URL.createObjectURL(new Blob(["\ufeff",cells],{type:"text/csv;charset=utf-8"}));
    const link = document.createElement("a");
    link.href = url;
    link.download = "Заявка-" + item.id + ".csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url),1000);
  };
  article.append(button);
  const stages = {draft:"Чернетка",checked:"Перевірено",approved:"Погоджено"};
  const stage = document.createElement("p");
  stage.textContent = "Стан заявки · " + stages[item.status];
  article.append(stage);
  if (item.status !== "approved" && canWriteField) {
    const advance = document.createElement("button");
    advance.textContent = item.status === "draft" ? "Перевірити заявку" : "Погодити заявку";
    advance.onclick = () => run(async () => {
      await api(base()+"/calculations/"+item.id+"/status",JSON.stringify({status:item.status === "draft" ? "checked" : "approved"}),"PATCH");
      await refresh();
    });
    article.append(advance);
  }
  for (const source of item.sources) {
  const evidence=node("button",source.document_name+" · стор. "+source.page);
  evidence.onclick=()=>run(async()=>{
    const image=await preview(source.document_id,source.page);
    let canvas=article.querySelector("canvas");
    if(!canvas){canvas=node("canvas");article.append(canvas);}
    try {canvas.width=image.width;canvas.height=image.height;canvas.getContext("2d").drawImage(image,0,0);}finally{image.close();}
  });
  article.append(evidence);
  }
  if(!el("teamActions").hidden) {
    const remove=node("button","Видалити заявку");
    remove.onclick=()=>run(async()=>{
      if(!confirm("Видалити заявку «"+item.title+"»?")) return;
      await api(base()+"/calculations/"+item.id+"/material-request",undefined,"DELETE");
      await refresh();
    });
    article.append(remove);
  }
  return article;
}
async function refresh() {
  el("workspace").hidden = true;
  el("history").replaceChildren();
  el("documents").replaceChildren();
  el("projectList").replaceChildren();
  el("candidates").replaceChildren();
  el("deleteProject").hidden = true;
  el("fleetAlerts").hidden = true;
  el("fleetEditor").replaceChildren();
  await renderSummary();
  if (!el("projects").value) {showPanel(activePage);return;}
  const [docs, items] = await Promise.all([api(base()+"/documents"),api(base()+"/calculations")]);
  for (const doc of docs) {
    const option = new Option(doc.name,doc.id);
    option.dataset.pages = doc.page_count;
    el("documents").add(option);
  }
  el("documents").onchange();
  await loadField(docs);
  renderDocuments(docs);
  const requests = items.filter(item => item.calculation_type === "material_request");
  el("history").replaceChildren(...requests.map(renderRequest));
  if (!requests.length) el("history").textContent = "Заявок поки немає.";
  showPanel(activePage);
}
async function projects(selected) {
  const items = await api("/projects");
  el("projects").replaceChildren(...items.map(p => Object.assign(new Option(p.code+" · "+p.name,p.id),{title:p.code})));
  if (selected) el("projects").value = selected;
  await refresh();
}
async function enter(response) {
  token = response.access_token;
  identity = await api("/auth/me");
  el("recoveryTarget").hidden=!["admin","owner"].includes(identity.company_role);
  await projects();
  el("person").textContent=identity.full_name;
  el("dateStamp").textContent=new Intl.DateTimeFormat("uk-UA",{day:"numeric",month:"long",timeZone:"Europe/Kyiv"}).format(new Date());
  el("office").hidden = false;
  el("access").hidden = true;
  el("logout").hidden = false;
}
form("login",async data => enter(await api("/auth/token",new URLSearchParams(data))));
form("register",async data => enter(await api("/auth/register",JSON.stringify(Object.fromEntries(data)))));
form("create",async data => {
  const p = await api("/projects",JSON.stringify(Object.fromEntries(data)));
  el("create").reset();
  clearDraft();
  creatingProject=false;
  await projects(p.id);
});
form("upload",async data => {
  const doc = await api(base()+"/documents",data);
  await refresh();
  el("documents").value = doc.id;
  el("documents").onchange();
  el("upload").reset();
});
function clearDraft() {
  el("candidates").replaceChildren();
  el("request").reset();
  el("lines").replaceChildren();
  addLine();
}
form("request",async data => {
  const origin=el("documents").value+"/"+el("page").value;
  const origins = new Set();
  for (const row of el("lines").children) {
    for (const ref of JSON.parse(row.dataset.origins || "null") || [row.dataset.origin || origin]) origins.add(ref);
  }
  const items = Array.from(el("lines").children,row => ({
    name:row.elements.material.value.trim(),unit:row.elements.unit.value,
    quantity:row.elements.quantity.value,reserve:row.elements.reserve.value,stock:row.elements.stock.value,inbound:row.elements.inbound.value,delivery:row.elements.delivery.value || null
  }));
  await api(base()+"/calculations",JSON.stringify({
    title:data.get("title"),calculation_type:"material_request",input_data:{items},
    sources:Array.from(origins, ref => {
      const [document_id, page] = ref.split("/");
      return {document_id, page:Number(page)};
    })
  }));
  clearDraft();
  await refresh();
});
el("page").oninput = () => el("candidates").replaceChildren();
el("documents").onchange = () => {el("candidates").replaceChildren(); el("page").max = el("documents").selectedOptions[0]?.dataset.pages || 1; };
async function changeProject() {
  for (const id of ["plan","shift","route","circuit","upload","join","employee"]) el(id).reset();
  clearDraft();
  await refresh();
}
el("projects").onchange = () => run(changeProject);
el("add").onclick = addLine;
el("logout").onclick = () => location.reload();
addLine();

form("passwordChange",async data=>{
  const result=await api("/auth/change-password",JSON.stringify(Object.fromEntries(data)));
  token=result.access_token;
  el("passwordChange").reset();
  el("accountNote").textContent="Пароль змінено.";
});
function renderDocuments(docs) {
  const list=el("documentList");
  list.replaceChildren();
  for (const doc of docs) {
    const row=node("article");
    row.append(node("p",doc.name+" · "+doc.page_count+" стор."));
    const download=node("button","Завантажити PDF");
    download.onclick=()=>run(async()=>{
      const response=await fetch("/api/v1"+base()+"/documents/"+doc.id+"/download",{headers:{Authorization:"Bearer "+token}});
      if(!response.ok) throw new Error("Не вдалося завантажити PDF");
      const address=URL.createObjectURL(await response.blob());
      const link=node("a");link.href=address;link.download=doc.name;link.click();
      setTimeout(()=>URL.revokeObjectURL(address),10000);
    });
    row.append(download);
    if(canWriteField) {
      const remove=node("button","Видалити PDF");
      remove.onclick=()=>run(async()=>{
        if(!confirm("Видалити документ «"+doc.name+"»?")) return;
        await api(base()+"/documents/"+doc.id,JSON.stringify({confirm:true}),"DELETE");
        await refresh();
      });
      row.append(remove);
    }
    list.append(row);
  }
}
el("deleteProject").onclick=()=>run(async()=>{
  const project=el("projects").selectedOptions[0];
  const code=prompt("Буде видалено об’єкт «"+project.text+"», його PDF, журнал і заявки. Для підтвердження введіть шифр "+project.title);
  if(code===null) return;
  if(code!==project.title) throw new Error("Шифр не збігається");
  await api(base(),JSON.stringify({confirmation_code:code}),"DELETE");
  clearDraft();
  await projects();
});
el("readSpec").onclick=()=>run(async()=>{
  const doc=el("documents").value,page=el("page").value;
  if(!doc || !el("page").reportValidity()) throw new Error("Виберіть документ та аркуш");
  const url=base()+"/documents/"+doc;
  const panel=el("candidates");
  panel.replaceChildren();
  const rows=await api(url+"/specification/"+page);
  const message=rows.length?"Виберіть перевірені рядки таблиці.":"На аркуші немає розпізнаних табличних позицій. Перегляньте аркуш і внесіть матеріали вручну.";
  panel.append(node("p",message));
  const picture=await preview(doc,page);
  const canvas=node("canvas");
  try {canvas.width=picture.width;canvas.height=picture.height;canvas.getContext("2d").drawImage(picture,0,0);}finally{picture.close();}
  const details=node("details");details.open=!rows.length;
  details.append(node("summary","Аркуш "+page+" · "+el("documents").selectedOptions[0].text),canvas);
  panel.append(details);
  if(!rows.length) return;
  const choices=rows.map(item=>{
    const label=node("label"),check=node("input");check.type="checkbox";
    label.append(check,document.createTextNode(item.source));panel.append(label);return check;
  });
  const apply=node("button","Додати вибрані позиції");apply.type="button";
  apply.onclick=()=>{
    const selected=rows.filter((_,i)=>choices[i].checked);
    if(!selected.length) return;
    for(const item of selected) {
      const blank=Array.from(el("lines").children).find(r=>!r.elements.material.value && !r.elements.quantity.value);
      const row=blank || addLine();
      row.dataset.origin=doc+"/"+page;
      row.elements.material.value=item.name;row.elements.quantity.value=item.quantity;row.elements.unit.value=item.unit;
    }
    panel.replaceChildren(node("p","Додано позицій: "+selected.length));
  };
  panel.append(apply);
});

form("recoveryCode",async data=>{
  const payload=Object.fromEntries(data);
  if(!payload.email) delete payload.email;
  const result=await api("/auth/recovery-code",JSON.stringify(payload));
  el("recoveryCode").reset();
  el("accountNote").textContent="Збережіть одноразовий код: "+result.code;
});
form("recover",async data=>{
  await api("/auth/recover",JSON.stringify(Object.fromEntries(data)));
  el("login").elements.username.value=data.get("email");
  el("recover").reset();
  el("recover").closest("details").open=false;
  el("login").elements.password.focus();
});

el("scanProject").onclick = () => run(async () => {
  const panel = el("projectList");
  const docs = Array.from(el("documents").options);
  panel.replaceChildren();
  if (!docs.length) {
    panel.textContent = "Додайте проєктні PDF у розділі документації.";
    return;
  }
  const groups = new Map();
  const review = node("details");
  let skipped = 0;
  let pages = 0;
  for (const doc of docs) {
    for (let page = 1; page <= Number(doc.dataset.pages); page++) {
      pages++;
      const label = doc.text + " · стор. " + page;
      el("status").textContent = "Аналіз документа: " + label;
      let rows;
      try {
        rows = await api(base() + "/documents/" + doc.value + "/specification/" + page);
      } catch (error) {
        review.append(node("p", label + " — " + error.message));
        skipped++;
        continue;
      }
      if (!rows.length) {
        review.append(node("p", label + " — табличні позиції не розпізнано"));
        skipped++;
      }
      for (const item of rows) {
        const key = JSON.stringify([item.name, item.unit]);
        if (!groups.has(key)) groups.set(key, {name:item.name, unit:item.unit, entries:[]});
        groups.get(key).entries.push({label, ref:doc.value + "/" + page, quantity:Number(item.quantity)});
      }
    }
  }
  panel.append(node("p", "Документів: " + docs.length + ". Аркушів опрацьовано: " + pages + ". Найменувань: " + groups.size + "."));
  if (skipped) {
    review.prepend(node("summary", "Аркуші для ручної перевірки (" + skipped + ")"));
    panel.append(review);
  }
  if (!groups.size) return;
  panel.append(node("p", "Звірте джерела. Зніміть позначки з повторних відомостей і застарілих ревізій."));
  for (const group of groups.values()) {
    const details = node("details");
    const summary = node("summary");
    details.append(summary);
    const update = () => {
      group.total = group.entries.reduce((n, e) => n + (e.check.checked ? Math.round(e.quantity * 1000) : 0), 0) / 1000;
      summary.textContent = group.name + " — " + group.total + " " + group.unit;
    };
    for (const entry of group.entries) {
      const label = node("label");
      const check = node("input");
      check.type = "checkbox";
      check.checked = true;
      check.onchange = update;
      entry.check = check;
      label.append(check, document.createTextNode(entry.label + " · " + entry.quantity + " " + group.unit));
      details.append(label);
    }
    update();
    panel.append(details);
  }
  if (el("request").hidden) return;
  const apply = node("button", "Перенести вибрані матеріали в заявку");
  apply.type = "button";
  apply.onclick = () => {
    const lines = el("lines");
    if (!Array.from(groups.values()).some(group => group.total)) return;
    if (Array.from(lines.children).some(row => row.elements.material.value || row.elements.quantity.value)
        && !confirm("Замінити поточні позиції чернетки вибраними матеріалами?")) return;
    lines.replaceChildren();
    for (const group of groups.values()) {
      if (!group.total) continue;
      const row = addLine();
      row.elements.material.value = group.name;
      row.elements.unit.value = group.unit;
      row.elements.quantity.value = group.total;
      row.dataset.origins = JSON.stringify([...new Set(group.entries.filter(e => e.check.checked).map(e => e.ref))]);
    }
    if (!el("request").elements.title.value) el("request").elements.title.value = "Зведена заявка за проєктом";
    lines.scrollIntoView();
  };
  panel.append(apply);
});
