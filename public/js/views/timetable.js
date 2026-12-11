import { S as ST, subjName, teacherName, loadWeek, fillTestLessons } from "../state.js";
import { esc, normLessons, mondayOf, addDays, iso, sameDay, fmtTime, fmtDate, DAYS, subjColor, toast, d0 } from "../util.js";
import { openLesson } from "../lesson.js";
import { icon } from "../icons.js";

// Telefonon (mint egy mobilalkalmazásban) napi nézet: heti lapozó, Nap/Hét váltó, nap-gombok, a nap változásai és az órák listája.
// Asztalon a megszokott heti rács. A napok között oldalra húzással is lehet lapozni.
const phone = matchMedia("(max-width: 800px)");
const SHORT = ["Hé", "Ke", "Sz", "Cs", "Pé", "Szo", "Va"];
const MONTHS_FULL = ["január", "február", "március", "április", "május", "június", "július", "augusztus", "szeptember", "október", "november", "december"];
const MODE_KEY = "kp_tt_mode";
const wd = (d) => (d.getDay() + 6) % 7; // 0 = hétfő
// telefonon hétvégén már a következő hét hétfője az érdekes
const startDay = () => { const t = d0(new Date()); return phone.matches && wd(t) >= 5 ? addDays(mondayOf(t), 7) : t; };

let mode = localStorage.getItem(MODE_KEY) === "week" ? "week" : "day";
let sel = startDay(), monday = mondayOf(sel);
let gen = 0, timer = null, last = "", lastRes = null;
let shown = []; // a kirajzolt órák, sorrendben: a kattintás data-i alapján ebből nyitja a részleteket
let dayList = []; // a napi nézet nap-gombjai (a húzásos lapozáshoz)

const range = () => `${fmtDate(monday)} – ${fmtDate(addDays(monday, 6))}`;
const dayMode = () => phone.matches && mode === "day";
const skeleton = () => dayMode()
  ? `<div class="tt-pills">${"<div class='skeleton tt-pill-sk'></div>".repeat(5)}</div>${"<div class='skeleton' style='min-height:96px;margin-top:10px'></div>".repeat(4)}`
  : `<div class="tt">${DAYS.slice(0, 5).map(() => `<div class="skeleton" style="min-height:240px"></div>`).join("")}</div>`;

export async function render(root, { refresh } = {}) {
  const my = ++gen;
  stop();
  root.innerHTML = `<div class="topbar"><div><h1>Órarend</h1><div class="sub tt-range">${range()}</div></div>
    <div class="row tt-dctl"><button class="btn" id="prev">←</button><button class="btn" id="now">Ma</button><button class="btn" id="next">→</button></div></div>
    <div class="tt-m">
      <div class="tt-week"><button class="ah-btn" id="mprev" aria-label="Előző hét">${icon("back")}</button><b>${range()}</b><button class="ah-btn" id="mnext" aria-label="Következő hét">${icon("chevron")}</button></div>
      <div class="tt-modes"><div class="seg" id="ttmode">${[["day", "Nap"], ["week", "Hét"]].map(([k, l]) => `<button type="button" data-m="${k}" class="${mode === k ? "on" : ""}">${l}</button>`).join("")}</div>
        <button class="btn" id="mnow">Ma</button></div>
    </div>
    <div class="tt-body" data-gen="${my}">${skeleton()}</div>`;
  bind(root);
  let res;
  try { res = await loadWeek(monday, refresh); } catch (e) { root.querySelector(".tt-body").innerHTML = `<div class="card empty">${esc(e.message)}</div>`; return; }
  if (my !== gen) return;
  lastRes = res;
  paint(root);
  if (res.meta?.stale) toast("Régebbi adatot mutatok, a KRÉTA most nem elérhető");
  schedule(root, my);
}

// a betöltött hétből rajzol (nap-váltás, Nap/Hét váltás és a percenkénti frissítés is ezt hívja, hálózat nélkül)
function paint(root, anim = 0) {
  const tb = root.querySelector(`.tt-body[data-gen="${gen}"]`);
  if (!tb || !lastRes) return;
  tb.innerHTML = last = body(lastRes);
  if (anim) tb.animate([{ opacity: 0.35, transform: `translateX(${anim * 28}px)` }, { opacity: 1, transform: "none" }], { duration: 200, easing: "cubic-bezier(.2,.8,.2,1)" });
}

function body(res) {
  const ls = fillTestLessons(normLessons(res.data), monday);
  shown = [];
  return dayMode() ? dayView(ls) : `<div class="tt">${weekView(ls)}</div>`;
}

function dayView(ls) {
  const now = new Date();
  dayList = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(monday, i)).filter((d, i) => i < 5 || ls.some((l) => sameDay(l.start, d)));
  if (!dayList.some((d) => sameDay(d, sel))) sel = dayList[0];
  const dl = ls.filter((l) => sameDay(l.start, sel)), ix = new Map(dl.map((l) => [l, shown.push(l) - 1]));
  const subs = dl.filter((l) => l.sub && !l.off), offs = dl.filter((l) => l.off);
  const pills = `<div class="tt-pills" role="tablist" aria-label="Napok">${dayList.map((d) => `<button type="button" role="tab" class="tt-pill ${sameDay(d, sel) ? "on" : ""} ${sameDay(d, now) ? "today" : ""}" data-day="${iso(d)}" aria-selected="${sameDay(d, sel)}" aria-label="${DAYS[wd(d)]}, ${fmtDate(d)}"><span>${SHORT[wd(d)]}</span><b>${d.getDate()}</b></button>`).join("")}</div>`;
  const line = `<div class="tt-dayline">${DAYS[wd(sel)].toLowerCase()}, ${MONTHS_FULL[sel.getMonth()]} ${sel.getDate()}.${dl.length ? ` · ${dl.length} óra` : ""}</div>`;
  const chg = subs.length || offs.length ? `<div class="tt-chg"><div class="tt-chg-h">🔁 Változás az órarendben: ${[subs.length && `${subs.length} helyettesítés`, offs.length && `${offs.length} elmaradó óra`].filter(Boolean).join(" · ")}</div>
    ${[...offs, ...subs].sort((a, b) => a.start - b.start).map((l) => `<button type="button" class="tt-chg-r" data-i="${ix.get(l)}"><span class="grow"><b>${l.nr ? l.nr + ". óra · " : ""}${esc(subjName(l.subject))}</b>
      <span class="small muted">${l.off ? `${esc(l.room || "—")} · ${fmtTime(l.start)}–${fmtTime(l.end)}` : `${esc(teacherName(l.sub))} helyettesíti: ${esc(teacherName(l.teacher))}`}</span></span>
      <span class="tag ${l.off ? "bad" : "warn"}">${l.off ? "elmarad" : "helyettesítés"}</span></button>`).join("")}</div>` : "";
  const rows = dl.map((l) => `<button type="button" class="lr ${l.off ? "off" : ""} ${l.start <= now && now < l.end ? "now" : ""}" style="--c:${subjColor(l.subject)}" data-i="${ix.get(l)}" aria-label="${esc(subjName(l.subject))}, ${fmtTime(l.start)}: részletek">
      <span class="lr-time">${l.nr ? `<span>${l.nr}.</span>` : ""}<b>${fmtTime(l.start)}</b><span>${fmtTime(l.end)}</span></span>
      <span class="lr-main"><b class="lr-subj">${esc(subjName(l.subject))}</b>
        <span class="lr-meta">${esc(l.room || "—")} · ${esc(teacherName(l.sub || l.teacher))}</span>
        ${l.topic ? `<span class="lr-topic">${esc(l.topic)}</span>` : ""}
        ${l.off || l.sub || l.test || l.hw || l.fake ? `<span class="lr-tags">${l.off ? `<span class="tag bad">elmarad</span>` : l.sub ? `<span class="tag warn">helyettesítés</span>` : ""}${l.test ? `<span class="chip warn">dolgozat</span>` : ""}${l.hw ? `<span class="chip">házi</span>` : ""}${l.fake ? `<span class="chip">teszt óra</span>` : ""}</span>` : ""}</span>
      <span class="lr-chev">${icon("chevron")}</span></button>`).join("");
  return pills + line + chg + (rows ? `<div class="lr-list">${rows}</div>` : `<div class="card empty">Nincs óra ezen a napon 🎉</div>`);
}

function weekView(ls) {
  const now = new Date();
  return [0, 1, 2, 3, 4].map((i) => addDays(monday, i)).map((d, i) => {
    const dl = ls.filter((l) => sameDay(l.start, d));
    return `<div class="day ${sameDay(d, now) ? "today" : ""}"><h4><span>${DAYS[i]}</span><span>${fmtDate(d)}</span></h4>
      ${dl.map((l) => `<button type="button" class="les les-btn ${l.off ? "off" : ""} ${l.sub ? "sub" : ""} ${l.start <= now && now < l.end ? "now" : ""}" style="--c:${subjColor(l.subject)}" data-i="${shown.push(l) - 1}" aria-label="${esc(subjName(l.subject))}, ${fmtTime(l.start)}: részletek">
        <b>${l.nr ? l.nr + ". " : ""}${esc(subjName(l.subject))}</b>
        <span class="t">${fmtTime(l.start)}–${fmtTime(l.end)} · ${esc(l.room || "—")}</span>
        <span class="t">${esc(teacherName(l.sub || l.teacher))}${l.sub ? ` · <b class="les-sub">helyettesítés</b>` : ""}${l.off ? " · elmarad" : ""}</span>
        ${l.topic ? `<span class="t les-topic">${esc(l.topic)}</span>` : ""}
        ${l.fake ? `<span class="chip">teszt óra</span>` : ""}${l.test || l.hw ? `<span class="row" style="gap:4px">${l.test ? `<span class="chip warn">dolgozat</span>` : ""}${l.hw ? `<span class="chip">házi</span>` : ""}</span>` : ""}
      </button>`).join("") || `<div class="muted small" style="padding:8px">Nincs óra</div>`}</div>`;
  }).join("");
}

// Csendes frissítés percenként: nincs töltőképernyő, csak a változás kerül ki.
// A szerver a saját gyorsítótárából válaszol, a KRÉTA-t továbbra is csak ritkán hívja.
function schedule(root, my) {
  stop();
  const ms = 60000 - (Date.now() % 60000) + 500 + Math.random() * 2000; // a perc elején, hogy a „most” óra időben váltson
  timer = setTimeout(() => tick(root, my), ms);
}

async function tick(root, my) {
  const tb = root.querySelector(`.tt-body[data-gen="${my}"]`);
  if (my !== gen || !tb || !root.isConnected) return stop(); // közben másik oldalra léptek
  if (document.hidden) return schedule(root, my); // háttérben nem kérdezünk, visszatéréskor igen
  try {
    const res = await loadWeek(monday, false, true);
    if (my !== gen) return;
    lastRes = res;
    const html = body(res);
    if (html !== last) tb.innerHTML = last = html;
  } catch {} // csendben: marad, ami kint van
  schedule(root, my);
}

function stop() { clearTimeout(timer); timer = null; }

// a főoldali frissítés új adatnál ezt hívja: ugyanaz a csendes frissítés, mint a percenkénti
export const update = (root) => tick(root, gen);

document.addEventListener("visibilitychange", () => {
  const root = document.getElementById("view");
  if (!document.hidden && timer && root) { const my = gen; stop(); tick(root, my); }
});
// telefon ↔ asztali méret váltásakor (pl. elforgatás) a megfelelő nézet rajzolódik
phone.addEventListener("change", () => { const root = document.getElementById("view"); if (root?.querySelector(`.tt-body[data-gen="${gen}"]`)) paint(root); });

function bind(root) {
  // hét váltása: a kiválasztott nap ugyanazon a hét-napon marad
  const go = (s) => { const nm = mondayOf(s); sel = s; if (+nm === +monday && lastRes) { paint(root); return; } monday = nm; render(root); };
  const week = (n) => go(addDays(sel, 7 * n));
  const today = () => go(startDay());
  root.querySelector("#prev").onclick = () => week(-1);
  root.querySelector("#next").onclick = () => week(1);
  root.querySelector("#now").onclick = today;
  root.querySelector("#mprev").onclick = () => week(-1);
  root.querySelector("#mnext").onclick = () => week(1);
  root.querySelector("#mnow").onclick = today;
  root.querySelectorAll("#ttmode button").forEach((b) => (b.onclick = () => {
    mode = b.dataset.m;
    localStorage.setItem(MODE_KEY, mode);
    root.querySelectorAll("#ttmode button").forEach((x) => x.classList.toggle("on", x === b));
    paint(root);
  }));
  const tb = root.querySelector(".tt-body");
  tb.onclick = (e) => {
    const d = e.target.closest("[data-day]");
    if (d) { const [y, m, dd] = d.dataset.day.split("-").map(Number), nd = new Date(y, m - 1, dd); const dir = Math.sign(nd - sel); sel = nd; paint(root, dir); return; }
    const b = e.target.closest("[data-i]");
    if (b) openLesson(shown[+b.dataset.i]);
  };
  // oldalra húzás a napi nézetben: előző / következő nap (a hét szélén átlép a szomszéd hétre)
  let x0 = null, y0 = 0;
  tb.addEventListener("touchstart", (e) => { if (dayMode() && e.touches.length === 1) { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; } }, { passive: true });
  tb.addEventListener("touchend", (e) => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    x0 = null;
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    const dir = dx < 0 ? 1 : -1, i = dayList.findIndex((d) => sameDay(d, sel)) + dir;
    if (i >= 0 && i < dayList.length) { sel = dayList[i]; paint(root, dir); }
    else go(dir > 0 ? addDays(mondayOf(sel), 7) : addDays(mondayOf(sel), -3)); // péntek → jövő hétfő, hétfő → előző péntek
  }, { passive: true });
}
