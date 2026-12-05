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
  try { await action(); el("status").textContent = ""; }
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
  return response.json();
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
}
function renderRequest(item) {
  const article = document.createElement("article");
  const heading = document.createElement("strong");
  heading.textContent = item.title;
  article.append(heading);
  const source = item.sources[0];
  const project = el("projects").selectedOptions[0].text;
  const info = [project, source.document_name, "стор. " + source.page, item.created_at.slice(0,10)];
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
  return article;
}
async function refresh() {
  el("workspace").hidden = true;
  el("history").replaceChildren();
  el("documents").replaceChildren();
  await renderSummary();
  if (!el("projects").value) return;
  const [docs, items] = await Promise.all([api(base()+"/documents"),api(base()+"/calculations")]);
  for (const doc of docs) {
    const option = new Option(doc.name,doc.id);
    option.dataset.pages = doc.page_count;
    el("documents").add(option);
  }
  el("documents").onchange();
  await loadField(docs);
  const requests = items.filter(item => item.calculation_type === "material_request");
  el("history").replaceChildren(...requests.map(renderRequest));
  if (!requests.length) el("history").textContent = "Заявок поки немає.";
  el("workspace").hidden = false;
}
async function projects(selected) {
  const items = await api("/projects");
  el("projects").replaceChildren(...items.map(p => new Option(p.code+" · "+p.name,p.id)));
  if (selected) el("projects").value = selected;
  await refresh();
}
async function enter(response) {
  token = response.access_token;
  identity = await api("/auth/me");
  await projects();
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
  el("request").reset();
  el("lines").replaceChildren();
  addLine();
}
form("request",async data => {
  const items = Array.from(el("lines").children,row => ({
    name:row.elements.material.value.trim(),unit:row.elements.unit.value,
    quantity:row.elements.quantity.value,reserve:row.elements.reserve.value,stock:row.elements.stock.value,inbound:row.elements.inbound.value,delivery:row.elements.delivery.value || null
  }));
  await api(base()+"/calculations",JSON.stringify({
    title:data.get("title"),calculation_type:"material_request",input_data:{items},
    sources:[{document_id:el("documents").value,page:Number(el("page").value)}]
  }));
  clearDraft();
  await refresh();
});
el("documents").onchange = () => { el("page").max = el("documents").selectedOptions[0]?.dataset.pages || 1; };
el("projects").onchange = () => run(async () => {for (const id of ["plan","shift","route","circuit","upload","join","employee"]) el(id).reset(); clearDraft(); await refresh();});
el("add").onclick = addLine;
el("logout").onclick = () => location.reload();
addLine();
