"use strict";
let canWriteField = false;
const roles = {owner:"Власник",admin:"Адміністратор",project_manager:"Керівник проєкту",engineer:"Інженер",foreman:"Виконроб",procurement:"Постачання",accountant:"Бухгалтер",viewer:"Перегляд"};
function node(tag,text) {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  return n;
}
function table(columns,rows) {
  const result = node("table");
  const head = result.createTHead().insertRow();
  columns.forEach(v => head.append(node("th",v)));
  const body = result.createTBody();
  rows.forEach(values => {
    const row = body.insertRow();
    values.forEach(value => row.insertCell().textContent = value);
  });
  return result;
}
function today() {
  return new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Kyiv"}).format(new Date());
}
async function renderSummary() {
  const projects = await api("/field/summary");
  renderDailyBrief(projects, today());
  const works = projects.flatMap(p=>p.works);
  el("projectCount").textContent=projects.length;
  el("planCount").textContent=works.length;
  el("lateCount").textContent=works.filter(w=>w.end<today() && Number(w.actual)<Number(w.quantity)).length;
  el("orderCount").textContent=projects.flatMap(p=>p.supplies).filter(s=>s.status==="checked").length;
  el("portfolio").hidden=!projects.length;
  const rows = [];
  for (const p of projects) {
    if (!p.works.length) rows.push([p.name,"Роботи ще не заплановано","—","—","—","—"]);
    for (const w of p.works) rows.push([p.name,w.section+" · "+w.work+" · "+w.responsible,w.quantity+" "+w.unit,w.actual+" "+w.unit,
      Number(w.actual)>=Number(w.quantity) ? "Виконано" : w.end<today() ? "Прострочено до "+w.end : "До "+w.end,w.blocker || "—"]);
  }
  el("summary").replaceChildren(rows.length ? table(["Об’єкт","Дільниця та робота","План","Факт","Строк","Перешкода"],rows) : node("p","Додайте перший об’єкт."));
  const orders = projects.flatMap(p=>p.supplies.flatMap(s=>s.items.map(i=>[p.name,s.title,({draft:"На перевірку",checked:"На погодження",approved:"Погоджено"})[s.status],i.name,i.order+" "+i.unit,i.delivery || "—"])));
  if (orders.length) el("summary").append(table(["Об’єкт","Заявка","Стан","Матеріал","До закупівлі","Поставка"],orders));
}
const briefLabels = {
  all: "Усі", late: "Прострочено", blocked: "Перешкоди",
  today: "За графіком сьогодні", approve: "До погодження"
};
let briefFilter = "all";

function dailyEntries(projects, day) {
  const entries = [];
  for (const project of projects) {
    for (const work of project.works) {
      if (Number(work.actual) >= Number(work.quantity)) continue;
      const tags = [];
      if (work.end < day) tags.push("late");
      if (work.blocker) tags.push("blocked");
      if (work.start <= day && day <= work.end) tags.push("today");
      if (!tags.length) continue;
      entries.push({
        project, tags, due: work.end, plan: work.id, title: work.work,
        detail: [work.section, work.responsible, work.actual+" / "+work.quantity+" "+work.unit,
          "до "+work.end].filter(Boolean).join(" · "), blocker: work.blocker
      });
    }
    for (const order of project.supplies) {
      if (order.status === "checked") entries.push({
        project, tags: ["approve"], order: order.id, title: order.title, due: "",
        detail: "Позицій у заявці: "+order.items.length
      });
    }
  }
  const priority = ["late","blocked","approve","today"];
  return entries.sort((a,b) => priority.indexOf(a.tags[0])-priority.indexOf(b.tags[0])
    || a.due.localeCompare(b.due) || a.title.localeCompare(b.title,"uk"));
}

async function openBriefEntry(entry) {
  const picker = el("projects");
  if (picker.value !== entry.project.id) {
    picker.value = entry.project.id;
    if (!picker.value) { await projects(); throw new Error("Перелік доступних об’єктів змінився"); }
    await changeProject();
  }
  creatingProject = false;
  showPanel(entry.order ? "supplies" : "planning");
  if (entry.order) {
    const article = document.getElementById("request-"+entry.order);
    if (article) article.tabIndex=-1;
    return article;
  }
  const plannedWork = el("shift").elements.plan;
  if (!el("shift").hidden && Array.from(plannedWork.options).some(o=>o.value===entry.plan)) {
    plannedWork.value = entry.plan;
    return plannedWork;
  } else {
    el("timeline").scrollIntoView({block:"start"});
  }
}

function renderDailyBrief(projects, day) {
  el("dailyBrief").hidden = projects.length === 0;
  const entries = dailyEntries(projects, day);
  function display() {
    const filters = el("briefFilters");
    const list = el("briefRows");
    filters.replaceChildren();
    list.replaceChildren();
    for (const [key,label] of Object.entries(briefLabels)) {
      const count = key === "all" ? entries.length : entries.filter(e=>e.tags.includes(key)).length;
      const button = node("button",label+" ("+count+")");
      button.type="button";
      button.setAttribute("aria-pressed",String(briefFilter===key));
      button.onclick=()=>{briefFilter=key;display();filters.querySelector('[aria-pressed="true"]').focus();};
      filters.append(button);
    }
    const visible = entries.filter(e=>briefFilter==="all" || e.tags.includes(briefFilter));
    if (!visible.length) list.append(node("p",briefFilter==="all" ? "На сьогодні робіт, відкритих перешкод і заявок до погодження немає." : "Записів за цим фільтром немає."));
    for (const entry of visible) {
      const row=node("article");
      const content=node("div");
      const label=node("small",entry.tags.map(t=>briefLabels[t]).join(" · "));
      content.append(label,node("strong",entry.project.name+" · "+entry.title),node("p",entry.detail));
      if (entry.blocker) content.append(node("p","Перешкода: "+entry.blocker));
      const open=node("button",entry.order ? "До заявки" : "До роботи");
      open.onclick=async()=>{
        const target=await run(()=>openBriefEntry(entry));
        target?.focus();
      };
      row.append(content,open);
      list.append(row);
    }
  }
  display();
}

function svgNode(parent,tag,attrs,text) {
  const n = document.createElementNS("http://www.w3.org/2000/svg",tag);
  Object.entries(attrs).forEach(([k,v]) => n.setAttribute(k,String(v)));
  if (text !== undefined) n.textContent = text;
  parent.append(n);
  return n;
}
function drawing(container,height,title) {
  container.replaceChildren();
  const svg = svgNode(container,"svg",{viewBox:"0 0 800 "+height,role:"img","aria-label":title});
  svgNode(svg,"title",{},title);
  return svg;
}
function timeline(plans,shifts,members) {
  const container = el("timeline");
  if (!plans.length) {container.replaceChildren(node("p","Графік порожній."));return;}
  const dates = plans.flatMap(p=>[Date.parse(p.start),Date.parse(p.end)]);
  const begin = Math.min(...dates), end = Math.max(...dates)+86400000;
  const x = t=>250+520*(t-begin)/(end-begin);
  const svg = drawing(container,55+plans.length*34,"Графік виконання робіт");
  svgNode(svg,"text",{x:250,y:19},new Date(begin).toISOString().slice(0,10));
  svgNode(svg,"text",{x:770,y:19,"text-anchor":"end"},new Date(end-86400000).toISOString().slice(0,10));
  const rows = [];
  plans.forEach((p,i)=>{
    const y=35+i*34, left=x(Date.parse(p.start)),width=x(Date.parse(p.end)+86400000)-left;
    const total=shifts.filter(s=>s.plan===p.id).reduce((a,s)=>a+Number(s.quantity),0);
    svgNode(svg,"text",{x:8,y:y+13},p.work.slice(0,30));
    svgNode(svg,"rect",{x:left,y,width,height:16,fill:"#ccdde7"});
    svgNode(svg,"rect",{x:left,y,width:width*Math.min(1,total/p.quantity),height:16,fill:"#247359"});
    rows.push([p.section,p.work,members.find(m=>m.user_id===p.foreman)?.full_name || "—",p.start+" — "+p.end,Number(total.toFixed(3))+" / "+p.quantity+" "+p.unit]);
  });
  container.append(table(["Дільниця","Робота","Відповідальний","Період","Факт / план"],rows));
}
function drawMap(routes) {
  const target=el("atlas");
  if (!routes.length) {target.replaceChildren(node("p","Збережені траси з’являться на карті."));return;}
  const points=routes.flatMap(r=>r.points);
  let west=180,east=-180,south=90,north=-90;
  for (const [lon,lat] of points) {west=Math.min(west,lon);east=Math.max(east,lon);south=Math.min(south,lat);north=Math.max(north,lat);}
  const cos=Math.max(.01,Math.cos((south+north)*Math.PI/360));
  const scale=Math.min(680/Math.max(.00001,(east-west)*cos),290/Math.max(.00001,north-south));
  const xy=([lon,lat])=>[410+(lon-(east+west)/2)*cos*scale,180-(lat-(north+south)/2)*scale];
  const svg=drawing(target,370,"Карта трас у координатах WGS84");
  for(let i=0;i<=4;i++){
    const x=70+i*170,y=35+i*72.5;
    svgNode(svg,"line",{x1:x,y1:35,x2:x,y2:325,stroke:"#cddce3"});
    svgNode(svg,"line",{x1:70,y1:y,x2:750,y2:y,stroke:"#cddce3"});
    svgNode(svg,"text",{x:x-20,y:350},((x-410)/(cos*scale)+(east+west)/2).toFixed(4)+"°");
    svgNode(svg,"text",{x:4,y:y+4},((180-y)/scale+(north+south)/2).toFixed(4)+"°");
  }
  routes.forEach((r,i)=>{
    const coords=r.points.map(xy),color=["#166090","#a35c14","#197563","#83468c"][i%4];
    svgNode(svg,"polyline",{points:coords.map(p=>p.join(",")).join(" "),fill:"none",stroke:color,"stroke-width":3});
    coords.forEach(([x,y])=>svgNode(svg,"circle",{cx:x,cy:y,r:3,fill:color}));
    const [x,y]=coords[0];
    svgNode(svg,"text",{x,y:y-8},r.name);
  });
  target.append(table(["Траса","Вершин","Початок (довгота, широта)","Кінець"],routes.map(r=>[r.name,r.points.length,r.points[0].join(", "),r.points.at(-1).join(", ")])));
}
function drawCircuit(edges) {
  const target=el("schematic");
  if (!edges.length) {target.replaceChildren(node("p","Додайте перше приєднання."));return;}
  const svg=drawing(target,edges.length*80+25,"Однолінійна схема приєднань");
  edges.forEach((e,i)=>{
    const y=42+i*80;
    svgNode(svg,"text",{x:12,y:y+4},e.source);
    svgNode(svg,"text",{x:635,y:y+4},e.destination);
    for(const [a,b] of [[180,378],[425,615]]) svgNode(svg,"line",{x1:a,x2:b,y1:y,y2:y,stroke:"#244656","stroke-width":3});
    if(e.equipment==="Трансформатор") {
      [394,408].forEach(cx=>svgNode(svg,"circle",{cx,cy:y,r:17,fill:"none",stroke:"#244656","stroke-width":2}));
    } else if(e.equipment==="Вимикач") {
      svgNode(svg,"rect",{x:378,y:y-10,width:47,height:20,fill:"white",stroke:"#244656","stroke-width":2});
    } else {
      svgNode(svg,"line",{x1:378,x2:425,y1:y,y2:e.equipment==="Роз’єднувач"?y-15:y,stroke:"#244656","stroke-width":3});
    }
    svgNode(svg,"text",{x:400,y:y-20,"text-anchor":"middle"},e.name+" · "+e.equipment);
  });
}
let activePage="overview";
let creatingProject=false;
function showPanel(id) {
  if (id==="erp" && el("erpTab").hidden) id="overview";
  activePage=id;
  if (id==="erp") loadErp();
  if (id === "supplies" && el("projects").value && !el("projectList").hasChildNodes()) {
    scanProject().catch(error => { el("projectList").textContent = error.message; });
  }
  const button=el("tabs").querySelector('[data-tab="'+id+'"]');
  const hasProject=Boolean(el("projects").value);
  const module=id!=="overview" && id!=="account";
  el("pageTitle").textContent=id==="overview"?"Огляд робіт":button.textContent;
  el("overview").hidden=id!=="overview";
  el("account").hidden=id!=="account";
  el("metrics").hidden=id!=="overview";
  el("projectPicker").hidden=!hasProject;
  el("newProject").hidden=!hasProject;
  el("createBox").hidden=id==="account" || (hasProject && !creatingProject);
  el("createTitle").textContent=hasProject?"Новий об’єкт":"Перший об’єкт";
  const help={planning:"Створіть об’єкт, щоб призначати роботи й реєструвати зміни.",geo:"Створіть об’єкт для нанесення трас і точок GPS.",diagram:"Створіть об’єкт для побудови його однолінійної схеми.",drawings:"Створіть об’єкт, до якого належатимуть креслення і ревізії PDF.",supplies:"Створіть об’єкт для розрахунку матеріалів і заявок.",team:"Створіть об’єкт, щоб призначити виконроба і команду."};
  el("createHint").textContent=help[id] || "Введіть назву й шифр будівельного або електромонтажного об’єкта.";
  el("workspace").hidden=!hasProject || !module;
  document.querySelectorAll(".panel").forEach(n=>n.hidden=n.id!==id);
  for(const n of el("tabs").querySelectorAll("button")) n.setAttribute("aria-current",String(n===button));
  el("deleteProject").hidden=id!=="team" || !hasProject || el("deleteProject").dataset.owner!=="true";
}
el("office").addEventListener("click",event=>{
  const target=event.target.closest("button[data-tab],button[data-open]");
  if(!target) return;
  creatingProject=false;
  showPanel(target.dataset.tab || target.dataset.open);
});
el("newProject").onclick=()=>{
  creatingProject=true;
  if(activePage==="account") activePage="overview";
  showPanel(activePage);
  el("create").elements.name.focus();
};
async function loadField(docs) {
  const [records,members]=await Promise.all([api(base()+"/field"),api(base()+"/members")]);
  const role=members.find(m=>m.user_id===identity.id)?.role;
  el("deleteProject").dataset.owner=String(role==="owner");
  const designer=["owner","admin","engineer","project_manager"].includes(role);
  el("erpTab").hidden=!(designer || ["accountant","procurement"].includes(role));
  canWriteField=designer || role==="foreman";
  renderFleet(records,designer);
  el("teamActions").hidden=!["owner","admin"].includes(role);
  el("newemployee").hidden=!["owner","admin"].includes(identity.company_role);
  el("members").replaceChildren(table(["Працівник","Роль"],members.map(m=>[m.full_name,roles[m.role]])));
  el("planDetails").hidden=!designer;
  el("route").hidden=el("circuit").hidden=!designer;
  el("importRoute").closest("details").hidden=!designer;
  el("shift").hidden=el("request").hidden=el("upload").hidden=!canWriteField;
  const plans=records.filter(r=>r.kind==="plan"),shifts=records.filter(r=>r.kind==="shift");
  el("plan").elements.foreman.replaceChildren(...members.filter(m=>["owner","admin","engineer","project_manager","foreman"].includes(m.role)).map(m=>new Option(m.full_name,m.user_id)));
  el("shift").elements.plan.replaceChildren(...plans.filter(p=>role!=="foreman" || p.foreman===identity.id).map(p=>new Option(p.section+" · "+p.work+" ("+p.unit+")",p.id)));
  el("shift").elements.day.value ||= today();
  timeline(plans,shifts,members);
  drawMap(records.filter(r=>r.kind==="route"));
  drawCircuit(records.filter(r=>r.kind==="circuit"));
  const journal=el("journal");
  journal.replaceChildren();
  shifts.slice().reverse().forEach(s=>{
    const p=plans.find(p=>p.id===s.plan);
    const a=node("article");
    a.append(node("strong",s.day+" · "+s.crew),node("p",(p?.work || "")+" · "+s.quantity+" "+(p?.unit || "")+" · "+s.author));
    if(s.blocker) a.append(node("p","Перешкода: "+s.blocker));
    if(s.photo) {const img=node("img");img.src=s.photo;img.alt="Фото зміни";img.loading="lazy";img.className="fieldphoto";a.append(img);}
    journal.append(a);
  });
  [el("before"),el("after")].forEach(s=>s.replaceChildren(...docs.map(d=>new Option(d.name,d.id))));
  if(docs.length>1) el("after").selectedIndex=1;
  el("diff").hidden=true;
  el("diffNote").textContent="";
}
async function jpeg(file) {
  if (!file?.size) return "";
  if(file.size>20*1024*1024) throw new Error("Фото має бути до 20 МБ");
  const picture=await createImageBitmap(file);
  try {
    const canvas=node("canvas"),scale=Math.min(1,800/Math.max(picture.width,picture.height));
    canvas.width=Math.max(1,Math.round(picture.width*scale));canvas.height=Math.max(1,Math.round(picture.height*scale));
    canvas.getContext("2d").drawImage(picture,0,0,canvas.width,canvas.height);
    const data=canvas.toDataURL("image/jpeg",.66);
    if(data.length>300000) throw new Error("Зменште розмір фото");
    return data;
  } finally {picture.close();}
}
for(const kind of ["plan","shift","route","circuit"]) {
  let pending=null;
  form(kind,async formData=>{
    const data={...Object.fromEntries(formData),kind};
    if(kind==="route") {
      data.points=data.points.trim().split(/\r?\n/).map(row=>{
        const parts=row.trim().split(/\s*,\s*/);
        if(parts.length!==2 || parts.some(x=>!x || !Number.isFinite(Number(x)))) throw new Error("Вкажіть довготу та широту через кому");
        return parts.map(Number);
      });
    }
    if(kind==="shift") {data.photo=await jpeg(data.image);delete data.image;}
    const payload=JSON.stringify({project:base(),data});
    if(pending?.payload!==payload) pending={payload,id:crypto.randomUUID()};
    await api(base()+"/field",JSON.stringify({id:pending.id,data}));
    pending=null;
    el(kind).reset();
    await refresh();
  });
}
form("join",async d=>{await api(base()+"/members",JSON.stringify(Object.fromEntries(d)));el("join").reset();await refresh();});
form("employee",async d=>{await api("/company/users",JSON.stringify(Object.fromEntries(d)));el("join").elements.email.value=d.get("email");el("employee").reset();el("newemployee").open=false;});
el("locate").onclick=()=>run(async()=>{
  const p=await new Promise((ok,fail)=>navigator.geolocation.getCurrentPosition(ok,fail,{timeout:12000}));
  const input=el("route").elements.points;
  input.value=[input.value.trim(),p.coords.longitude.toFixed(6)+", "+p.coords.latitude.toFixed(6)].filter(Boolean).join("\n");
});
async function preview(doc,page) {
  const res=await fetch("/api/v1"+base()+"/documents/"+doc+"/preview/"+page,{headers:{Authorization:"Bearer "+token}});
  if(!res.ok) throw new Error("Не вдалося відкрити аркуш. Перевірте номер сторінки.");
  return createImageBitmap(await res.blob());
}
form("compare",async data=>{
  el("diff").hidden=true;
  el("diffNote").textContent="";
  const [oldImg,newImg]=await Promise.all([preview(el("before").value,data.get("oldPage")),preview(el("after").value,data.get("newPage"))]);
  try{
    const canvas=el("diff");canvas.width=Math.max(oldImg.width,newImg.width);canvas.height=Math.max(oldImg.height,newImg.height);
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    const pixels=img=>{ctx.fillStyle="white";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0);return ctx.getImageData(0,0,canvas.width,canvas.height);};
    const a=pixels(oldImg),b=pixels(newImg);
    let changes=0;
    for(let i=0;i<a.data.length;i+=4){
      const x=a.data,y=b.data;
      const delta=Math.max(Math.abs(x[i]-y[i]),Math.abs(x[i+1]-y[i+1]),Math.abs(x[i+2]-y[i+2]));
      if(delta>24){changes++;const added=y[i]+y[i+1]+y[i+2]<x[i]+x[i+1]+x[i+2];[x[i],x[i+1],x[i+2]]=added?[0,112,75]:[208,49,43];}
      else{const gray=170+.33*(x[i]+x[i+1]+x[i+2])/3;x[i]=x[i+1]=x[i+2]=gray;}
    }
    ctx.putImageData(a,0,0);canvas.hidden=false;
    el("diffNote").textContent=changes?"Зеленим — додано або затемнено, червоним — прибрано або освітлено. Накладання від верхнього лівого кута.":"На зображеннях аркушів видимих відмінностей не виявлено.";
  } finally {oldImg.close();newImg.close();}
});
el("importRoute").onchange=()=>run(async()=>{
  const f=el("importRoute").files[0];
  if(!f || f.size>2000000) throw new Error("Виберіть GeoJSON до 2 МБ");
  const doc=JSON.parse(await f.text());
  if(doc.type==="FeatureCollection" && doc.features?.length!==1) throw new Error("Для імпорту потрібна одна траса");
  const feature=doc.type==="FeatureCollection"?doc.features[0]:doc;
  const line=feature.type==="Feature"?feature.geometry:feature;
  if(line?.type!=="LineString" || line.coordinates.length<2 || line.coordinates.length>2000) throw new Error("Потрібна лінія з 2–2000 вершинами");
  for(const p of line.coordinates) if(!Array.isArray(p)||p.length<2||!Number.isFinite(p[0])||!Number.isFinite(p[1])||Math.abs(p[0])>180||Math.abs(p[1])>90) throw new Error("Некоректні координати WGS84");
  el("route").elements.name.value=feature.properties?.name || f.name;
  el("route").elements.points.value=line.coordinates.map(p=>p.slice(0,2).join(", ")).join("\n");
  el("importRoute").value="";
  el("route").scrollIntoView();
});
showPanel("overview");
