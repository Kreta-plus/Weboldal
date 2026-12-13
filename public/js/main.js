import { get, post } from "./api.js";
import * as St from "./state.js";
import { S, loadPrefs, loadSite, loadBundle, applyPrefs, shownName, freshest, LABELS } from "./state.js";
import { esc, ago, toast, linkify, fmtWhen, fmtRange, fmtLeft } from "./util.js";
import { renderLogin } from "./views/login.js";
import { openBugReport } from "./bugreport.js";
import { pageIn, pageOut } from "./transition.js";
import { icon } from "./icons.js";
import * as N from "./notify.js";

const PRIMARY = ["dashboard", "grades", "timetable", "homework"]; // telefonon az alsó sávban; a többi a „Továbbiak” listában
const VIEWS = {
  dashboard: ["Kezdőlap", "🏠", () => import("./views/dashboard.js")],
  grades: ["Jegyek", "📘", () => import("./views/grades.js")],
  stats: ["Statisztika", "📊", () => import("./views/stats.js")],
  timetable: ["Órarend", "🗓️", () => import("./views/timetable.js")],
  homework: ["Házi", "📝", () => import("./views/homework.js")],
  absences: ["Hiányzás", "⏱️", () => import("./views/absences.js")],
  planner: ["Tervező", "➕", () => import("./views/planner.js")],
  pack: ["Táska", "🎒", () => import("./views/pack.js")],
  notes: ["Feljegyzések", "💬", () => import("./views/notes.js")],
  names: ["Nevek", "🏷️", () => import("./views/names.js")],
  settings: ["Beállítások", "⚙️", () => import("./views/settings.js")],
  contact: ["Kapcsolatok", "🤝", () => import("./views/contact.js")],
  dev: ["Fejlesztő", "🧑‍💻", () => import("./views/dev.js")], // csak fejlesztői fióknak látszik
};
const shown = (k) => k !== "dev" || !!S.user?.admin;

// asztali oldalsáv: csoportok, lenyitható menüként; a Kezdőlap felül, a FOOT oldalai (Nevek, Beállítások, Kapcsolatok) alul külön
const GROUPS = [
  ["study", "Tanulmányok", ["grades", "stats", "absences", "notes"]],
  ["daily", "Napi teendők", ["timetable", "homework", "planner", "pack"]],
];
const FOOT = ["names", "settings", "contact"];
const GROUP_KEY = "kp_nav_closed";
const closedGroups = () => { try { return new Set(JSON.parse(localStorage.getItem(GROUP_KEY) || "[]")); } catch { return new Set(); } };

const app = document.getElementById("app");
let current = null;

async function boot() {
  // Azonnali indulás: ha ezen az eszközön van mentett állapot (hosszú belépésnél), a felület hálózat nélkül, rögtön
  // kirajzolódik a legutóbbi adatokkal, és közben a háttérben ellenőrizzük a belépést és frissítünk.
  let snap = St.readSnap();
  if (snap && !document.getElementById("view")) {
    Object.assign(S, { user: snap.me, site: snap.site, prefs: snap.prefs, raw: snap.raw, shared: snap.shared });
    applyPrefs();
    loaded = true;
    shell();
  }
  let me;
  try { [me] = await Promise.all([get("/api/auth/me"), loadSite()]); } catch {
    if (snap) { note = "nincs kapcsolat a szerverrel, a legutóbbi adatok"; setStatus(); return; }
    return showMsg("Nem érem el a szervert.");
  }
  if (!me.loggedIn) { St.clearSnap(); return renderLogin(app, boot); }
  if (snap && snap.me?.id !== me.user.id) { St.clearSnap(); Object.assign(S, { raw: {}, shared: { items: [], membership: null }, weekCache: {} }); snap = null; }
  S.user = me.user;
  if (S.site.maintenance && !S.user.admin) return showMaintenance(S.site.maintenanceText);
  if (snap) {
    renderNotices();
    const before = JSON.stringify(S.prefs);
    loadPrefs(me.prefs).then(() => { if (JSON.stringify(S.prefs) !== before) { shell(); } }).catch(() => {});
    await refresh(true, { auto: true }); // a szerver úgyis a tárolt adatot adja, ha a friss kérés túl korai
    return;
  }
  await loadPrefs(me.prefs);
  loaded = false;
  shell();
  // előbb a tárolt adat (gyorsan kint van valami), utána rögtön friss a KRÉTA-ból, ha az elsőből nem az jött
  const r = await refresh(false);
  if (r && !r.refreshed) await refresh(true, { auto: true });
}

function showMsg(t) { app.innerHTML = `<div class="login-wrap"><div class="card empty">${esc(t)}</div></div>`; }

// karbantartás: a fejlesztőkön kívül mindenki ezt látja; kiírja, meddig tart, és ha vége, magától visszatölt
let maintTimer = null;
function showMaintenance(text) {
  stopAuto();
  const s = S.site, when = fmtRange(s.maintenanceFrom, s.maintenanceUntil);
  app.innerHTML = `<div class="login-wrap"><div class="card login maint"><img class="logo" src="/img/logo.svg" alt="">
    <h1>Karbantartás</h1><p>${esc(text)}</p>${when ? `<div class="maint-when">🕒 ${esc(when)}</div>` : ""}<div class="small muted" id="mleft"></div>
    <button class="btn primary" id="mretry">Újrapróbálom</button></div></div>`;
  document.getElementById("mretry").onclick = () => location.reload();
  const left = () => {
    const el = document.getElementById("mleft"), u = S.site.maintenanceUntil;
    if (el) el.textContent = u ? `Hátra van még: ${fmtLeft(u - Date.now() / 1000)}` : "";
  };
  left();
  clearInterval(maintTimer);
  maintTimer = setInterval(async () => { // félpercenként: ha közben befejeződött, visszajön az oldal
    await loadSite();
    if (!S.site.maintenance) { clearInterval(maintTimer); location.reload(); } else left();
  }, 30000);
}
window.addEventListener("kp:maintenance", async (e) => {
  if (S.user?.admin) return;
  await loadSite();
  showMaintenance(e.detail);
});

// értesítések a tartalom fölött: közelgő karbantartás, fejlesztőnek a futó karbantartás, közlemény.
// Bezárás után az adott szöveg nem jön elő újra (ha a szöveg változik, igen).
const CLOSED_KEY = "kp_notices_closed";
const closedNotices = () => { try { return JSON.parse(localStorage.getItem(CLOSED_KEY) || "[]"); } catch { return []; } };
// a közlemény célzása (az időzítést a szerver kezeli: lejárt vagy még nem kezdődött közleményt nem is küld)
function forMe(s, user = S.user) {
  const a = s.announcementAudience || "all";
  if (a === "phone") return matchMedia("(max-width: 800px)").matches;
  if (a === "new") return !!user?.created && Date.now() / 1000 - user.created < 7 * 86400;
  if (a === "schools") return !!user && (s.announcementSchools || []).includes(String(user.inst).toLowerCase());
  return true;
}
function notices() {
  const s = S.site, out = [];
  if (s.maintenanceUpcoming) out.push({ lvl: "warn", ic: "🔧", text: `Karbantartás lesz: ${fmtRange(s.maintenanceFrom, s.maintenanceUntil)}. Ez idő alatt az oldal nem érhető el.` });
  if (s.maintenance && S.user?.admin) out.push({ lvl: "danger", ic: "🔧", text: `Karbantartás folyamatban, a diákok most nem érik el az oldalt${s.maintenanceUntil ? ` (várható vége: ${fmtWhen(s.maintenanceUntil)})` : ""}.` });
  if (s.announcement && forMe(s)) out.push({ lvl: s.announcementLevel || "info", ic: { info: "📢", warn: "⚠️", danger: "⛔" }[s.announcementLevel] || "📢", text: s.announcement });
  // A KRÉTA-kapcsolat hiánya itt nem jelenik meg (csak csendben az állapotsorban és a Beállításokban).
  return out;
}
function renderNotices() {
  const el = document.getElementById("notices");
  if (!el) return;
  const closed = closedNotices(), list = notices().filter((n) => !closed.includes(n.text));
  el.innerHTML = list.map((n, i) => `<div class="announce ${n.lvl}"><span class="announce-ic" aria-hidden="true">${n.ic}</span><div class="grow">${linkify(n.text)}${n.action ? `<div class="announce-act"><button class="btn sm primary" data-act="${i}">${esc(n.action[0])}</button></div>` : ""}</div><button class="btn sm" data-i="${i}" aria-label="Értesítés bezárása">✕</button></div>`).join("");
  el.querySelectorAll("[data-act]").forEach((b) => (b.onclick = () => list[b.dataset.act].action[1]()));
  el.querySelectorAll("[data-i]").forEach((b) => (b.onclick = () => {
    try { localStorage.setItem(CLOSED_KEY, JSON.stringify([...closedNotices(), list[b.dataset.i].text].slice(-30))); } catch {}
    renderNotices();
  }));
}
window.addEventListener("kp:site", renderNotices);

function shell() {
  const hash = location.hash.slice(1);
  current = VIEWS[hash] && shown(hash) ? hash : S.prefs.startView || "dashboard";
  const bugBtn = S.site.feedbackEnabled === false ? "" : `<button class="bug-btn" data-bug><span class="ic">📣</span>Hiba / ötlet</button>`;
  const link = (k, cls = "") => { const [l, ic] = VIEWS[k]; return `<a data-v="${k}" href="#${k}" class="${cls}"><span class="ic">${ic}</span>${l}</a>`; };
  // telefonos alsó sáv és Továbbiak lap: vonalas ikonok
  const tab = (k, cls = "") => `<a data-v="${k}" href="#${k}" class="${cls}"><span class="ic">${icon(k)}</span><span class="lbl">${VIEWS[k][0]}</span></a>`;
  const bugTile = S.site.feedbackEnabled === false ? "" : `<button class="bug-btn" data-bug><span class="ic">${icon("bug")}</span><span class="lbl">Hiba / ötlet</span></button>`;
  app.innerHTML = `<div class="shell"><aside class="side"><div class="brand"><img src="/img/logo.svg" alt="">Fecnify</div>
    <nav class="side-nav" aria-label="Menü">${link("dashboard")}
      ${GROUPS.map(([id, title, keys]) => `<div class="grp ${closedGroups().has(id) ? "" : "open"}" data-g="${id}">
        <button class="grp-h" aria-expanded="${!closedGroups().has(id)}"><span>${title}</span><span class="chev" aria-hidden="true">›</span></button>
        <div class="grp-b">${keys.map((k) => link(k)).join("")}</div></div>`).join("")}
      <div class="side-foot">${[...FOOT, "dev"].filter(shown).map((k) => link(k)).join("")}${bugBtn}</div></nav>
    <nav class="nav" aria-label="Fő menü">${PRIMARY.map((k) => tab(k)).join("")}
      <button class="more-btn" id="more" aria-expanded="false"><span class="ic">${icon("more")}</span><span class="lbl">Továbbiak</span></button></nav>
    <div class="me"><div class="avatar">${esc(S.prefs.emoji || "🎓")}</div><div class="grow"><b>${esc(shownName())}</b><div class="small muted" id="fresh"></div></div>
      <button class="btn sm" id="sync" title="Frissítés"><span>⟳</span></button></div></aside>
    <div class="sync-pill" id="syncpill" hidden><span class="spin">⟳</span> Frissítés…</div>
    <div class="appbar" id="appbar" aria-hidden="true"><b id="abtitle"></b></div>
    <div class="ptr" id="ptr" aria-hidden="true">${icon("refresh")}</div>
    <div class="sheet-back" id="sheetback" hidden></div>
    <div class="more-sheet" id="sheet" hidden role="dialog" aria-label="Továbbiak"><div class="grabber" aria-hidden="true"></div>
      <div class="sheet-grid">${Object.keys(VIEWS).filter((k) => !PRIMARY.includes(k) && shown(k)).map((k) => tab(k)).join("")}${bugTile}</div></div>
    <main class="main"><header class="apphead"><div class="grow"><h1 id="ahtitle">${esc(VIEWS[current][0])}</h1><div class="ah-s" id="freshm"></div></div>
        <button class="ah-btn" id="syncm" aria-label="Frissítés">${icon("refresh")}</button>
        <a class="ah-av" href="#settings" aria-label="Beállítások">${esc(S.prefs.emoji || "🎓")}</a></header>
      <div class="notices" id="notices"></div><div id="view"></div></main></div>`;
  renderNotices();
  document.getElementById("sync").onclick = () => refresh(true);
  document.getElementById("syncm").onclick = () => refresh(true);
  document.querySelectorAll("[data-bug]").forEach((b) => (b.onclick = () => openBugReport()));
  document.querySelectorAll(".grp-h").forEach((b) => (b.onclick = () => {
    const g = b.parentElement, open = !g.classList.contains("open"), closed = closedGroups();
    g.classList.toggle("open", open); b.setAttribute("aria-expanded", open);
    open ? closed.delete(g.dataset.g) : closed.add(g.dataset.g);
    try { localStorage.setItem(GROUP_KEY, JSON.stringify([...closed])); } catch {}
  }));
  const sheet = document.getElementById("sheet"), more = document.getElementById("more"), back = document.getElementById("sheetback");
  const setSheet = (open) => { sheet.hidden = back.hidden = !open; sheet.style.transform = ""; more.setAttribute("aria-expanded", open); };
  more.onclick = (e) => { e.stopPropagation(); setSheet(sheet.hidden); };
  sheet.onclick = (e) => { if (e.target.closest("a, button")) setSheet(false); };
  back.onclick = () => setSheet(false);
  // a lap lefelé húzva bezárul, mint egy natív alsó lap
  let sy = null;
  sheet.addEventListener("touchstart", (e) => { sy = e.touches[0].clientY; }, { passive: true });
  sheet.addEventListener("touchmove", (e) => { if (sy != null) sheet.style.transform = `translateY(${Math.max(0, e.touches[0].clientY - sy)}px)`; }, { passive: true });
  sheet.addEventListener("touchend", (e) => { if (sy == null) return; const dy = e.changedTouches[0].clientY - sy; sy = null; dy > 70 ? setSheet(false) : (sheet.style.transform = ""); });
  watchTitle();
  show("enter");
}

// Telefonon a fejléc címe az aktuális oldal címe (az oldal saját nagy címe helyett); görgetéskor egy kis,
// elmosott sáv jelenik meg felül ugyanezzel a címmel.
let titleObs = null, barObs = null;
function watchTitle() {
  const view = document.getElementById("view"), t = document.getElementById("ahtitle"), b = document.getElementById("abtitle"), bar = document.getElementById("appbar");
  const sync = () => {
    const h = view.querySelector(".topbar h1"), text = (h?.textContent || VIEWS[current]?.[0] || "").trim();
    if (t.textContent !== text) t.textContent = text;
    if (b.textContent !== text) b.textContent = text;
    document.body.dataset.view = current;
  };
  titleObs?.disconnect(); barObs?.disconnect();
  titleObs = new MutationObserver(sync);
  titleObs.observe(view, { childList: true, subtree: true });
  barObs = new IntersectionObserver(([e]) => bar.classList.toggle("show", !e.isIntersecting && e.boundingClientRect.top < 0));
  barObs.observe(t);
  sync();
}

// Oldalváltás iránya a látható menü sorrendje szerint (telefonon alsó sáv + Továbbiak, asztalon az oldalsáv).
const ORDER_SIDE = ["dashboard", ...GROUPS.flatMap(([, , keys]) => keys), ...FOOT, "dev"];
const ORDER_PHONE = [...PRIMARY, ...Object.keys(VIEWS).filter((k) => !PRIMARY.includes(k))];
function navDir(from, to) {
  const nav = document.querySelector(".nav");
  const order = nav && getComputedStyle(nav).display !== "none" ? ORDER_PHONE : ORDER_SIDE;
  return order.indexOf(to) >= order.indexOf(from) ? 1 : -1;
}
let navSeq = 0, shownView = null;
const entered = new WeakSet(); // nézetek, amelyek már beúsztak egyszer (az adatbetöltés utáni újrarajzolás nem animál újra)

// mode: "nav" oldalváltás (ki- és beúszás), "enter" első megjelenés (csak beúszás), üres: csendes újrarajzolás
async function show(mode) {
  const seq = ++navSeq, [, , loader] = VIEWS[current];
  document.querySelectorAll(".nav a, .more-sheet a, .side-nav a").forEach((a) => a.classList.toggle("on", a.dataset.v === current));
  // az aktuális oldalt tartalmazó csoport mindig nyitva van
  document.querySelector(`.side-nav .grp-b a[data-v="${current}"]`)?.closest(".grp")?.classList.add("open");
  document.querySelectorAll(".side-nav .grp").forEach((g) => g.querySelector(".grp-h").setAttribute("aria-expanded", g.classList.contains("open")));
  document.getElementById("more")?.classList.toggle("on", !PRIMARY.includes(current));
  const view = document.getElementById("view");
  if (!view) return;
  const d = navDir(shownView, current), animate = mode === "nav" || (mode === "enter" && !entered.has(view));
  shownView = current;
  const mod = loader(); // a kilépő animáció alatt már töltődik
  mod.catch(() => {}); // a hibát lent kezeljük, ne jelenjen meg kezeletlenként
  if (mode === "nav") await pageOut(view, d);
  if (seq !== navSeq) return; // közben újabb oldalváltás jött, az viszi tovább
  view.innerHTML = `<div class="grid g3">${"<div class='skeleton'></div>".repeat(3)}</div>`;
  let shown = false;
  const reveal = () => { if (!shown) { shown = true; entered.add(view); pageIn(view, d, animate); } };
  try {
    const m = await mod;
    if (seq !== navSeq) return;
    const done = m.render(view); // a szinkron rész (fejléc, váz) már kint van, így rögtön beúszhat; a lassabb adat a helyére kerül
    reveal();
    await done;
  } catch (e) {
    if (seq !== navSeq) return; // egy régebbi oldal hibája ne írja felül az újat
    if (staleModules(e)) return;
    view.innerHTML = `<div class="card empty">Hiba a megjelenítésben: ${esc(e.message)}<div style="margin-top:12px"><button class="btn sm" id="viewbug">🐞 Hiba bejelentése</button></div></div>`;
    console.error(e);
    document.getElementById("viewbug").onclick = () => openBugReport(`A(z) ${VIEWS[current][0]} oldal nem jelenik meg: ${e.message}`);
    reveal();
  }
  setStatus();
}

// Új kiadás után egy régóta nyitott oldalon a később betöltött oldal-modul már az új, a korábban betöltött közös modulok
// (state.js, util.js…) még a régiek: ilyenkor „does not provide an export named …” jellegű hiba jön. Ezt egy újratöltés
// megoldja (az összes modul az új lesz); a végtelen újratöltés ellen 30 mp-en belül csak egyszer próbáljuk.
const STALE_RE = /does not provide an export named|doesn't provide an export named|Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|import not found/i;
function staleModules(e) {
  if (!STALE_RE.test(e?.message || "")) return false;
  const KEY = "kp_stale_reload", last = +sessionStorage.getItem(KEY) || 0;
  if (Date.now() - last < 30000) return false; // most töltöttük újra, mégis hiba: inkább megmutatjuk
  sessionStorage.setItem(KEY, Date.now());
  const go = () => location.reload();
  navigator.serviceWorker?.getRegistration().then((r) => r?.update()).then(go, go) ?? go();
  return true;
}

// ---------- frissítés ----------
// Percenként automatikusan (csak ha látszik az oldal), a gombbal kézzel is, de a kettő együtt is legfeljebb percenként:
// a szerver megmondja, hány mp múlva lehet újra (wait), és 429 után mennyi a szünet (cooldown).
// Ha az értesítések be vannak kapcsolva, a háttérben is frissít, csak ritkábban (HIDDEN_MS), és az újakról értesít.
const AUTO_MS = 60000 /* alap; a fejlesztői oldalon állítható: S.site.autoRefreshSec */, HIDDEN_MS = 3 * 60000;
let loaded = false, syncing = false, nextAt = 0, autoAt = 0, autoTimer = null, lastRun = 0, note = "", lastErrs = "", pendingRender = false;
const names = (keys) => keys.map((k) => LABELS[k] || k).join(", ");
const secs = (t) => Math.max(1, Math.ceil((t - Date.now()) / 1000));

async function refresh(force, { auto = false } = {}) {
  if (syncing) return null;
  if (force && Date.now() < nextAt) {
    if (!auto) toast(`Túl gyakran frissítenél, ${secs(nextAt)} mp múlva lehet újra`);
    return null;
  }
  syncing = true; setStatus(); lastRun = Date.now();
  let r = null;
  try {
    const prev = Object.keys(S.raw).length ? N.collect() : null; // az első betöltés csak kiindulás, arról nincs értesítés
    r = await loadBundle(force);
    N.announce(prev);
    St.saveSnap(); // a következő indulás ebből rajzol azonnal
    loadSite().then(renderNotices); // a közlemény és a karbantartás változása is megjelenik a következő frissítéskor
    S.user.needsLogin = !r.kreta;
    note = !r.kreta ? "tárolt adat" : r.cooldown ? "a KRÉTA lassít, kicsit várunk" : r.stale ? "a KRÉTA nem elérhető, régebbi adat" : "";
    nextAt = Date.now() + (r.wait || 0) * 1000;
    const errs = Object.keys(S.errors), errKey = errs.join();
    if (errs.length && r.kreta && (!auto || errKey !== lastErrs)) toast(`Nem minden adat töltődött be (${names(errs)})`);
    lastErrs = errKey;
    if (r.changed.length) toast(`Frissítve, új adat: ${names(r.changed)}`);
    else if (!auto && r.throttled) toast(`Túl gyakran frissítenél, ${secs(nextAt)} mp múlva lehet újra`);
    else if (!auto && force && !errs.length) toast("Frissítve, nincs új adat");
    if (force || r.changed.includes("orarend")) S.weekCache = {};
  } catch (e) {
    note = e.code === "net" ? "nincs kapcsolat a szerverrel" : "a frissítés nem sikerült";
    if (e.code === "auth") { syncing = false; stopAuto(); return null; }
    if (!auto) toast(e.message);
  }
  syncing = false;
  if (!document.getElementById("view")) return r;
  scheduleAuto(r);
  if (!loaded) { loaded = true; show("enter"); }
  else if (r?.changed.length) rerender();
  setStatus();
  return r;
}

function scheduleAuto(r) {
  clearTimeout(autoTimer);
  const ms = Math.max((S.site?.autoRefreshSec || AUTO_MS / 1000) * 1000, (r?.wait || 0) * 1000, (r?.cooldown || 0) * 1000) + 500 + Math.random() * 1500;
  autoAt = Date.now() + ms;
  autoTimer = setTimeout(autoTick, ms);
}
function stopAuto() { clearTimeout(autoTimer); autoTimer = null; autoAt = 0; }
function autoTick() {
  autoTimer = null;
  if (!document.getElementById("view")) return stopAuto();
  if (!navigator.onLine) return; // visszatéréskor pótoljuk
  if (document.hidden) {
    if (!N.active()) return; // háttérben csak az értesítésekért kérdezünk, ritkábban
    const left = lastRun + HIDDEN_MS - Date.now();
    if (left > 0) { autoTimer = setTimeout(autoTick, left); return; }
  }
  refresh(true, { auto: true });
}
// visszatéréskor: ha közben lejárt a percenkénti frissítés ideje, most jön
const catchUp = () => {
  if (document.hidden || !autoAt || syncing || Date.now() < autoAt) return;
  clearTimeout(autoTimer); autoTimer = null;
  refresh(true, { auto: true });
};
document.addEventListener("visibilitychange", catchUp);
window.addEventListener("online", catchUp);

// Új adatnál az aktuális oldal csendben újrarajzolódik (töltőképernyő nélkül, a görgetés marad).
// Ha épp írsz valamit az oldalon, megvárja, amíg kilépsz a mezőből.
async function rerender() {
  const view = document.getElementById("view");
  if (!view) return;
  const a = document.activeElement;
  if (a && view.contains(a) && a.matches("input, textarea, select, [contenteditable]")) { pendingRender = true; return; }
  pendingRender = false;
  const y = scrollY;
  try {
    const m = await VIEWS[current][2]();
    await (m.update ? m.update(view) : m.render(view));
  } catch (e) { console.error(e); }
  scrollTo(0, y);
}
document.addEventListener("focusout", () => setTimeout(() => pendingRender && rerender(), 0));

function setStatus() {
  const el = document.getElementById("fresh"), pill = document.getElementById("syncpill");
  if (!el) return;
  const f = freshest(), wait = Date.now() < nextAt;
  const text = syncing ? "Frissítés…" : [note || (f ? `frissítve ${ago(f)}` : ""), autoAt > Date.now() ? `újra ${secs(autoAt)} mp múlva` : ""].filter(Boolean).join(" · ");
  el.textContent = text;
  const m = document.getElementById("freshm");
  if (m && m.textContent !== text) m.textContent = text;
  for (const btn of [document.getElementById("sync"), document.getElementById("syncm")]) {
    if (!btn) continue;
    btn.disabled = syncing || wait;
    btn.classList.toggle("spin", syncing);
    btn.title = syncing ? "Frissítés…" : wait ? `Frissítés ${secs(nextAt)} mp múlva lehet újra` : "Frissítés";
  }
  pill.hidden = !syncing;
}
setInterval(() => !document.hidden && setStatus(), 1000);

window.addEventListener("hashchange", () => {
  const h = location.hash.slice(1);
  if (VIEWS[h] && shown(h) && document.getElementById("view")) { current = h; show("nav"); }
});
window.addEventListener("kp:kretalogin", () => { stopAuto(); renderLogin(app, boot, { back: boot }); });
window.addEventListener("kp:auth", () => {
  stopAuto();
  St.clearSnap();
  if (!document.querySelector(".login-wrap")) {
    toast("Lejárt a belépés, jelentkezz be újra");
    setTimeout(() => renderLogin(app, boot), 600);
  }
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => S.prefs.theme === "auto" && applyPrefs());

// ---------- húzásos frissítés (telefonon) ----------
// A lap tetején lefelé húzva megjelenik a frissítés jel; elég messzire húzva és elengedve frissít.
// A böngésző saját lehúzós újratöltését a CSS kikapcsolja (overscroll-behavior), így ez az egyetlen.
{
  const phone = matchMedia("(max-width: 800px)"), P = { on: false, y0: 0, x0: 0, d: 0, armed: false, moved: false }, LIMIT = 64;
  const el = () => document.getElementById("ptr");
  const blocked = (t) => {
    if (document.querySelector(".modal-bg, .more-sheet:not([hidden]), .pk-full, .story")) return true;
    for (let n = t; n && n !== document.body; n = n.parentElement) if (n.scrollTop > 0) return true; // belső görgethető lista
    return false;
  };
  addEventListener("touchstart", (e) => {
    P.on = phone.matches && scrollY <= 0 && e.touches.length === 1 && !syncing && !!document.getElementById("view") && !blocked(e.target);
    if (!P.on) return;
    P.y0 = e.touches[0].clientY; P.x0 = e.touches[0].clientX; P.d = 0; P.armed = false; P.moved = false;
  }, { passive: true });
  addEventListener("touchmove", (e) => {
    if (!P.on) return;
    const dy = e.touches[0].clientY - P.y0, dx = e.touches[0].clientX - P.x0;
    if (!P.moved) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      if (dy <= 0 || Math.abs(dx) > Math.abs(dy)) { P.on = false; return; } // felfelé vagy oldalra: nem frissítés
      P.moved = true;
    }
    const p = el(); if (!p) return;
    P.d = Math.min(Math.max(0, dy) * 0.5, 96);
    p.style.transition = "none";
    p.style.opacity = Math.min(1, P.d / 40);
    p.style.transform = `translate(-50%, ${P.d}px) rotate(${P.d * 4}deg)`;
    const ready = P.d >= LIMIT;
    p.classList.toggle("ready", ready);
    if (ready && !P.armed) navigator.vibrate?.(8);
    P.armed = ready;
  }, { passive: true });
  addEventListener("touchend", async () => {
    if (!P.on) return;
    P.on = false;
    const p = el(); if (!p || !P.moved) return;
    p.style.transition = "";
    if (P.armed) {
      p.classList.add("busy");
      p.style.transform = `translate(-50%, ${LIMIT}px)`;
      await refresh(true);
    }
    p.classList.remove("busy", "ready");
    p.style.transform = ""; p.style.opacity = "";
  });
}

// ---------- service worker: a felület fájljai az eszközön, így az app azonnal indul ----------
// Az adatok (/api/) sosem kerülnek bele, azok mindig a szerverről jönnek. Új verziónál a háttérben letölti az újat,
// és amikor az app a háttérbe kerül (és nincs félig kitöltött mező), átvált rá.
if ("serviceWorker" in navigator && (!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) || localStorage.getItem("kp_sw") === "1")) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloadOnHide = false, checked = Date.now();
  const typing = () => [...document.querySelectorAll("textarea, input:not([type]), input[type=text], input[type=email], input[type=search]")].some((i) => i.value && i.value !== i.defaultValue);
  const reload = () => { if (!typing()) location.reload(); };
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloadOnHide) return; // az első telepítés nem frissítés
    reloadOnHide = true;
    if (document.hidden) reload();
  });
  navigator.serviceWorker.register("/sw.js").then((reg) => {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        if (reloadOnHide) reload();
        else if (reg.waiting && navigator.serviceWorker.controller && !typing()) reg.waiting.postMessage("skip");
      } else if (Date.now() - checked > 30 * 60e3) { checked = Date.now(); reg.update().catch(() => {}); }
    });
  }).catch(() => {});
}

boot();
