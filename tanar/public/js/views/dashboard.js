import { get } from "../api.js";
import { S, groupName, group, klass, lessonsBetween, savePrefs } from "../state.js";
import { esc, f2, gcls, day, todayIso, addDays, fmtDate, relDay, ago, DAYS, subjColor } from "../util.js";

const greet = () => { const h = new Date().getHours(); return h < 9 ? "Jó reggelt" : h < 18 ? "Jó napot" : "Jó estét"; };
const started = (l) => new Date(`${l.date}T${l.start || "00:00"}`) <= new Date();

// A kezdőlap blokkjai. Sorrendjük és láthatóságuk a beállításokban (prefs.dashBlocks), az „Elrendezés” gombbal szerkeszthető.
// need: milyen adat kell hozzá, hogy a rejtett blokkokéit le se kérjük (a csoportösszesítő KRÉTA-ban csoportonként egy hívás).
const BLOCKS = {
  kpi: { title: "Számok egy sorban", need: ["week", "tests", "groups"], wide: true },
  today: { title: "Mai órák", need: ["week", "next"] },
  todo: { title: "Beírandó órák", need: ["week"] },
  tests: { title: "Közelgő számonkérések", need: ["tests"] },
  homework: { title: "Kiadott házik határideje", need: ["hw"] },
  risk: { title: "Figyelmet igényel", need: ["groups"] },
  log: { title: "Legutóbbi műveletek", need: ["log"] },
};
const DEFAULT_ORDER = Object.keys(BLOCKS);

// a mentett elrendezés + az azóta érkezett új blokkok (azok a végére, bekapcsolva)
function layout() {
  const saved = (S.prefs.dashBlocks || []).filter((b) => BLOCKS[b.id]);
  return [...saved, ...DEFAULT_ORDER.filter((id) => !saved.some((b) => b.id === id)).map((id) => ({ id, on: true }))];
}

let editing = false;
let cache = null; // szerkesztés közben ne töltsünk újra minden mozgatásnál; a menüből nyitva mindig friss

async function load(ids) {
  const today = new Date(), need = new Set(ids.flatMap((id) => BLOCKS[id].need));
  const when = (k, f) => (need.has(k) ? f() : null);
  const [week, next, tests, hw, log, groups] = await Promise.all([
    when("week", () => lessonsBetween(addDays(today, -7), today)),
    when("next", () => lessonsBetween(addDays(today, 1), addDays(today, 10))),
    when("tests", () => get("/api/t/tests")), when("hw", () => get("/api/t/homework")), when("log", () => get("/api/t/log")),
    when("groups", () => Promise.all(S.ov.groups.map((g) => get(`/api/t/group/${g.id}?summary=1`)))),
  ]);
  return { week: week || [], next: next || [], tests: tests || [], hw: hw || [], log: log || [], groups: groups || [], has: need };
}

// a menüből / újratöltéskor: friss adat, szerkesztés nélkül
export function render(root) {
  editing = false; cache = null;
  return show(root);
}

async function show(root) {
  const lay = layout();
  // szerkesztéskor minden blokk kell (a rejtettet is be lehet kapcsolni), egyébként csak a látható
  const ids = (editing ? lay : lay.filter((b) => b.on)).map((b) => b.id);
  if (!cache || ids.some((id) => BLOCKS[id].need.some((k) => !cache.has.has(k)))) cache = await load(ids);
  draw(root, cache);
}

function draw(root, d) {
  const today = new Date(), t = todayIso();
  const { week, next, tests, hw, log, groups } = d;
  let dayLs = week.filter((l) => l.date === t), dayLabel = "Mai órák";
  if (!dayLs.length && next.length) { dayLs = next.filter((l) => l.date === next[0].date); dayLabel = `Következő tanítási nap: ${DAYS[(day(next[0].date).getDay() + 6) % 7]}, ${fmtDate(day(next[0].date))}`; }
  const todo = week.filter((l) => !l.cancelled && (!l.recorded || !l.topic) && started(l));
  const soon = tests.filter((x) => x.date >= t && x.date <= addIso(14));
  const risk = groups.flatMap((g) => g.students.filter((s) => s.avg != null && s.avg < 2).map((s) => ({ ...s, group: g.group })))
    .sort((a, b) => a.avg - b.avg);
  const hwSoon = hw.filter((h) => h.due >= t).slice(0, 6);

  const html = {
    kpi: () => `<div class="grid g4 kp">
      <div class="card kpi"><div class="v">${week.filter((l) => l.date === t).length}</div><div class="l">óra ma</div><div class="d">${week.filter((l) => l.date === t && !started(l)).length} van még hátra</div></div>
      <div class="card kpi"><div class="v">${todo.length}</div><div class="l">beírandó óra</div><div class="d">${todo.length ? "hiányzik a mulasztás vagy a téma" : "minden óra rögzítve"}</div></div>
      <div class="card kpi"><div class="v">${soon.length}</div><div class="l">számonkérés 2 héten belül</div><div class="d">${soon[0] ? `legközelebb ${relDay(day(soon[0].date))}` : "nincs bejelentve"}</div></div>
      <div class="card kpi"><div class="v">${risk.length}</div><div class="l">diák 2,0 alatt</div><div class="d">a saját tantárgyaidban</div></div>
    </div>`,
    today: () => `<div class="card"><h3>${esc(dayLabel)}<small>${dayLs.length} óra</small></h3><div class="list">
        ${dayLs.map((l) => lessonRow(l)).join("") || `<div class="empty">Ma nincs órád 🎉</div>`}</div></div>`,
    todo: () => `<div class="card"><h3>Beírandó órák<small>elmúlt 7 nap</small></h3><div class="list">
        ${todo.map((l) => `<a class="item linkrow" href="#lesson/${encodeURIComponent(l.id)}"><span class="dot" style="background:${subjColor(l.subject)}"></span>
          <div class="grow"><b>${esc(groupName(l.groupId))}</b><div class="small muted">${relDay(day(l.date))}, ${l.nr}. óra · ${l.start}</div></div><span class="row" style="gap:4px">${l.recorded ? "" : `<span class="chip warn">mulasztás</span>`}${l.topic ? "" : `<span class="chip warn">téma</span>`}</span></a>`).join("")
          || `<div class="empty">Minden megtartott óra be van írva ✅</div>`}</div></div>`,
    tests: () => `<div class="card"><h3>Közelgő számonkérések<small><a href="#tests">összes</a></small></h3><div class="list">
        ${tests.filter((x) => x.date >= t).slice(0, 6).map((x) => `<div class="item"><div class="grow"><b>${esc(groupName(x.groupId))}</b> · ${esc(x.kind)}
          <div class="small muted">${esc(x.topic)}</div></div><span class="chip">${relDay(day(x.date))}, ${x.nr}. óra</span></div>`).join("") || `<div class="empty">Nincs bejelentett számonkérés</div>`}</div></div>`,
    homework: () => `<div class="card"><h3>Kiadott házik határideje<small><a href="#homework">összes</a></small></h3><div class="list">
        ${hwSoon.map((h) => `<div class="item"><div class="grow"><b>${esc(groupName(h.groupId))}</b><div class="small muted clamp">${esc(h.text)}</div></div><span class="chip">${relDay(day(h.due))}</span></div>`).join("") || `<div class="empty">Nincs nyitott házi feladat</div>`}</div></div>`,
    risk: () => `<div class="card"><h3>Figyelmet igényel<small>átlag 2,0 alatt</small></h3><div class="list">
        ${risk.slice(0, 8).map((s) => `<a class="item linkrow" href="#gradebook/${s.group.id}"><span class="gr ${gcls(s.avg)}">${f2(s.avg)}</span>
          <div class="grow"><b>${esc(s.name)}</b><div class="small muted">${esc(s.group.name)} · ${s.count} jegy</div></div></a>`).join("") || `<div class="empty">Senki nem áll bukásra 👏</div>`}</div></div>`,
    log: () => `<div class="card"><h3>Legutóbbi műveletek<small><a href="#log">napló</a></small></h3><div class="list">
        ${log.slice(0, 5).map((r) => `<div class="item"><div class="grow"><b>${esc(r.title)}</b><div class="small muted">${ago(r.ts)}${r.count ? ` · ${r.count} sor` : ""}</div></div>${statusChip(r.status)}</div>`).join("") || `<div class="empty">Még nem küldtél el műveletet</div>`}</div></div>`,
  };

  const lay = layout(), shown = editing ? lay : lay.filter((b) => b.on);
  const block = (b, i) => {
    const wide = BLOCKS[b.id].wide ? " dash-wide" : "";
    if (!editing) return `<div class="dash-b${wide}">${html[b.id]()}</div>`;
    return `<div class="dash-b editing${wide}${b.on ? "" : " off"}" data-b="${b.id}" draggable="true">
      <div class="dash-tools"><span class="dash-grip" aria-hidden="true" title="Húzd az áthelyezéshez">⠿</span><b class="grow">${esc(BLOCKS[b.id].title)}</b>
        <button class="btn sm" data-mv="-1" ${i ? "" : "disabled"} aria-label="Feljebb">↑</button><button class="btn sm" data-mv="1" ${i < lay.length - 1 ? "" : "disabled"} aria-label="Lejjebb">↓</button>
        <button class="btn sm ${b.on ? "" : "primary"}" data-tg aria-pressed="${b.on}">${b.on ? "Elrejtés" : "Megjelenítés"}</button></div>
      ${b.on ? html[b.id]() : `<div class="card empty dash-hidden">Rejtve: nem látszik a kezdőlapon</div>`}</div>`;
  };

  root.innerHTML = `<div class="topbar"><div><h1>${greet()}, ${esc(S.ov.teacher.name?.split(" ").slice(-1)[0] || "")}!</h1>
      <div class="sub">${DAYS[(today.getDay() + 6) % 7]}, ${fmtDate(today)} · ${S.ov.groups.length} csoport, ${S.ov.classes.reduce((a, c) => a + c.count, 0)} diák</div></div>
      <div class="row wrap">${S.ov.demo ? `<span class="chip">🧪 teszt fiók</span>` : ""}
        ${editing ? `<button class="btn" id="dash-reset">Alaphelyzet</button><button class="btn primary" id="dash-edit">Kész</button>` : `<button class="btn" id="dash-edit" title="Blokkok sorrendje és láthatósága">✎ Elrendezés</button>`}</div></div>
    ${editing ? `<div class="card dash-help small muted">Húzd a blokkokat a helyükre (vagy használd a ↑ ↓ gombokat), és rejtsd el, amire nincs szükséged. A változás azonnal mentődik.</div>` : ""}
    <div class="dash">${shown.map(block).join("") || `<div class="card empty dash-wide">Minden blokk el van rejtve. Az „✎ Elrendezés” gombbal kapcsolhatod vissza őket.</div>`}</div>`;

  root.querySelector("#dash-edit").onclick = () => { editing = !editing; show(root); };
  if (!editing) return;

  const save = (next) => { savePrefs({ dashBlocks: next }); show(root); };
  root.querySelector("#dash-reset").onclick = () => save(DEFAULT_ORDER.map((id) => ({ id, on: true })));
  root.querySelectorAll(".dash-b.editing").forEach((el) => {
    const id = el.dataset.b, i = lay.findIndex((b) => b.id === id);
    el.querySelectorAll("[data-mv]").forEach((btn) => (btn.onclick = () => {
      const next = [...lay], j = i + +btn.dataset.mv;
      [next[i], next[j]] = [next[j], next[i]];
      save(next);
    }));
    el.querySelector("[data-tg]").onclick = () => save(lay.map((b) => (b.id === id ? { ...b, on: !b.on } : b)));
    // húzás: a célblokk elé vagy mögé kerül, attól függően, hogy a felső vagy az alsó felére engedte
    el.ondragstart = (e) => { e.dataTransfer.setData("text/plain", id); e.dataTransfer.effectAllowed = "move"; el.classList.add("drag"); };
    el.ondragend = () => { el.classList.remove("drag"); root.querySelectorAll(".drop-before, .drop-after").forEach((x) => x.classList.remove("drop-before", "drop-after")); };
    el.ondragover = (e) => {
      e.preventDefault();
      const r = el.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
      el.classList.toggle("drop-after", after); el.classList.toggle("drop-before", !after);
    };
    el.ondragleave = () => el.classList.remove("drop-before", "drop-after");
    el.ondrop = (e) => {
      e.preventDefault();
      const from = e.dataTransfer.getData("text/plain"), after = el.classList.contains("drop-after");
      if (!BLOCKS[from] || from === id) return el.ondragend();
      const moved = lay.find((b) => b.id === from), next = lay.filter((b) => b.id !== from);
      next.splice(next.findIndex((b) => b.id === id) + (after ? 1 : 0), 0, moved);
      save(next);
    };
  });
}

const addIso = (n) => { const d = addDays(new Date(), n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

export const statusChip = (s) => s === "ok" ? `<span class="chip ok">kész</span>` : s === "unverified" ? `<span class="chip warn">ellenőrizd</span>` : `<span class="chip bad">hiba</span>`;

export function lessonRow(l) {
  const g = group(l.groupId), now = new Date(), st = new Date(`${l.date}T${l.start}`), en = new Date(`${l.date}T${l.end}`);
  const state = l.cancelled ? `<span class="chip">elmaradt</span>` : l.recorded ? `<span class="chip ok">naplózva${l.absent ? ` · ${l.absent} hiányzó` : ""}</span>` : st <= now ? `<span class="chip warn">beírandó</span>` : "";
  return `<div class="item les-row ${st <= now && now < en ? "now" : ""}"><span class="les-nr">${l.nr}.</span>
    <div class="grow"><b>${esc(g?.name || "?")}</b><div class="small muted">${l.start}–${l.end} · ${esc(l.room)} terem${klass(l.classId)?.head ? " · osztályfőnöki" : ""}</div>
      ${l.topic ? `<div class="small">📒 ${esc(l.topic)}</div>` : ""}
      <div class="row wrap" style="gap:4px;margin-top:4px">${state}${l.testId ? `<span class="chip warn">számonkérés</span>` : ""}${l.hwCount ? `<span class="chip">házi határidő</span>` : ""}</div></div>
    <div class="row les-act"><a class="btn sm" href="#lesson/${encodeURIComponent(l.id)}" title="Az óra megnyitása: naplózás, mulasztás, jegyek">Megnyitás ›</a></div></div>`;
}
