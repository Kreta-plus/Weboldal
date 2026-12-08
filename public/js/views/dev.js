import { get, put, post, del } from "../api.js";
import { loadSite, loadShared } from "../state.js";
import { esc, toast, ago, iso, fmtTime, fmtWhen, fmtRange, fmtLeft, fmtFull } from "../util.js";

// Fejlesztői oldal: az egész oldalra érvényes beállítások és egy kis áttekintés (csak fejlesztői fióknak)
const LEVELS = [["info", "📢 Infó"], ["warn", "⚠️ Figyelem"], ["danger", "⛔ Fontos"]];

const row = (label, desc, control, wide = false) => `<div class="set-row ${wide ? "wide" : ""}"><div class="set-l"><b>${label}</b>${desc ? `<div class="small muted">${desc}</div>` : ""}</div><div class="set-c">${control}</div></div>`;
const toggle = (id, on, disabled = false) => `<label class="switch"><input type="checkbox" id="${id}" ${on ? "checked" : ""} ${disabled ? "disabled" : ""}><span class="sr">be/ki</span></label>`;
const state = (on, yes = "működik", no = "nincs beállítva") => `<span class="dev-st ${on ? "on" : ""}">${on ? "● " + yes : "○ " + no}</span>`;
// datetime-local mező ↔ Unix-idő (a böngésző helyi idejében)
const toInput = (ts) => (ts ? `${iso(new Date(ts * 1000))}T${fmtTime(new Date(ts * 1000))}` : "");
const fromInput = (v) => (v ? Math.round(new Date(v).getTime() / 1000) : null);
// a Vége melletti legördülő: a kezdettől (ha nincs megadva, mosttól) ennyi perc múlva lesz újra elérhető
const DURATIONS = [[15, "15 perc"], [30, "30 perc"], [60, "1 óra"], [90, "1,5 óra"], [120, "2 óra"], [180, "3 óra"], [360, "6 óra"], [720, "12 óra"], [1440, "1 nap"], [2880, "2 nap"]];

const size = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1).replace(".", ",")} MB` : `${Math.max(1, Math.round(b / 1024))} kB`);
const KIND = { hw: "📝 házi", test: "📣 dolgozat" };

// statisztika: a felső kártyák alatt a részletek és a legnagyobb iskolák
function statsCard(st) {
  const n = (v, l, sub = "") => `<div class="item"><div class="grow">${l}${sub ? `<div class="small muted">${sub}</div>` : ""}</div><b>${v}</b></div>`;
  return `<section class="card">
      <h3>📊 Statisztika</h3>
      <div class="list">
        ${n(st.active30d, "Aktív diák az elmúlt 30 napban")}
        ${n(st.newMonth, "Új diák az elmúlt 30 napban")}
        ${n(st.schools, "Iskolák száma")}
        ${n(st.shared, "Közös felírás", `${st.sharedHw} házi, ${st.shared - st.sharedHw} dolgozat · ${st.sharedWeek} az elmúlt 7 napban`)}
        ${n(size(st.dbSize), "Adatbázis mérete")}
      </div>
      ${st.topSchools.length ? `<h3 style="margin-top:18px">🏫 Legtöbb diák</h3><div class="list">${st.topSchools.map((x) => `<div class="item"><div class="grow"><b>${esc(x.inst)}</b></div>
        <span class="small muted">${x.active7d || 0} aktív / 7 nap</span><b>${x.users}</b></div>`).join("")}</div>` : ""}
    </section>`;
}

// felhasználók: keresés, kiléptetés minden eszközről, törlés (a mentés gombtól függetlenül, azonnal)
async function usersCard(box, q = "") {
  const list = box.querySelector(".dev-list"), onlyBlocked = box.querySelector("#ublk")?.checked;
  list.innerHTML = `<div class="small muted">Betöltés…</div>`;
  let r;
  try { r = await get(`/api/site/admin/users?q=${encodeURIComponent(q)}${onlyBlocked ? "&blocked=1" : ""}`); } catch (e) { list.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  box.querySelector(".dev-total").textContent = q || onlyBlocked ? `${r.total} találat` : `${r.total} fiók, a legutóbb aktívak`;
  list.innerHTML = r.users.map((u) => `<div class="item dev-u"><div class="grow"><b>${esc(u.name || (u.demo ? "Teszt fiók" : "Név még nincs betöltve"))}</b>
      ${u.admin ? `<span class="chip">🧑‍💻 fejlesztő</span>` : ""}${u.demo ? `<span class="chip">🧪 teszt</span>` : ""}${u.me ? `<span class="chip ok">te</span>` : ""}${u.blocked ? `<span class="chip bad">⛔ letiltva</span>` : ""}
      <div class="small muted">${esc(u.inst)}${u.email ? ` · ✉️ ${esc(u.email)}` : ""} · regisztrált: ${fmtFull(u.created * 1000)}${u.lastSeen ? ` · aktív: ${ago(u.lastSeen)}` : ""}${u.shared ? ` · ${u.shared} közös felírás` : ""}</div>
      ${u.blocked ? `<div class="small dev-blk">Letiltva ${ago(u.blocked)}${u.blockedReason ? ` · oka: ${esc(u.blockedReason)}` : " · ok nélkül"}</div>` : ""}</div>
      ${u.admin || u.me ? "" : `<div class="row" style="gap:6px">${u.blocked ? `<button class="btn sm" data-unblock="${u.id}">Feloldás</button>`
        : `<button class="btn sm" data-out="${u.id}" title="Minden eszközön kilépteti; újra be tud lépni">Kiléptetés</button>
        <button class="btn sm" data-block="${u.id}" data-name="${esc(u.name || u.inst)}" title="Kilépteti, és amíg fel nem oldod, nem tud belépni">Letiltás</button>`}
        <button class="btn sm danger" data-del="${u.id}" data-name="${esc(u.name || u.inst)}">Törlés</button></div>`}</div>`).join("") || `<div class="empty">Nincs találat.</div>`;
  list.querySelectorAll("[data-out]").forEach((b) => (b.onclick = async () => {
    try { await post(`/api/site/admin/users/${b.dataset.out}/logout`); toast("Kiléptetve minden eszközről"); b.disabled = true; refreshLog(); } catch (e) { toast(e.message); }
  }));
  list.querySelectorAll("[data-block]").forEach((b) => (b.onclick = async () => {
    const reason = prompt(`${b.dataset.name} letiltása: minden eszközön kilépteted, és amíg fel nem oldod, nem tud belépni, a közös felírásai sem látszanak.\n\nA letiltás oka (a diák látja belépéskor; üresen is hagyhatod):`, "");
    if (reason === null) return;
    try { await post(`/api/site/admin/users/${b.dataset.block}/block`, { reason: reason.trim() }); toast("Fiók letiltva"); usersCard(box, q); refreshLog(); } catch (e) { toast(e.message); }
  }));
  list.querySelectorAll("[data-unblock]").forEach((b) => (b.onclick = async () => {
    try { await post(`/api/site/admin/users/${b.dataset.unblock}/unblock`); toast("Letiltás feloldva"); usersCard(box, q); refreshLog(); } catch (e) { toast(e.message); }
  }));
  list.querySelectorAll("[data-del]").forEach((b) => (b.onclick = async () => {
    if (!confirm(`Törlöd ${b.dataset.name} fiókját? A beállításai és a közös felírásai is törlődnek, és ez nem vonható vissza. (Ha újra belép a KRÉTA-val, üres fiókkal kezd.)`)) return;
    try { await del(`/api/site/admin/users/${b.dataset.del}`); toast("Fiók törölve"); usersCard(box, q); refreshLog(); } catch (e) { toast(e.message); }
  }));
}

// közös felírások: minden iskolából, keresés és törlés
async function sharedCard(box, q = "") {
  const list = box.querySelector(".dev-list");
  list.innerHTML = `<div class="small muted">Betöltés…</div>`;
  let r;
  try { r = await get(`/api/site/admin/shared?q=${encodeURIComponent(q)}`); } catch (e) { list.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  box.querySelector(".dev-total").textContent = q ? `${r.total} találat` : `${r.total} bejegyzés, a legújabbak`;
  list.innerHTML = r.items.map((i) => `<div class="item"><div class="grow"><b>${KIND[i.kind] || esc(i.kind)} · ${esc(i.subject)}</b>${i.demo ? ` <span class="chip">🧪 teszt</span>` : ""}
      <div class="small" style="white-space:pre-wrap">${esc(i.text)}</div>
      <div class="small muted">${esc(i.inst)} · ${i.scope === "class" ? "osztály" : "csoport"}: ${esc(i.target)} · ${fmtFull(i.date + "T00:00")} · felírta: ${esc(i.author || "?")}${i.authorBlocked ? ` <span class="chip bad">⛔ letiltva</span>` : ""} (${ago(i.created)})</div></div>
      <button class="btn sm danger" data-del="${i.id}">Törlés</button></div>`).join("") || `<div class="empty">Nincs ilyen bejegyzés.</div>`;
  list.querySelectorAll("[data-del]").forEach((b) => (b.onclick = async () => {
    if (!confirm("Törlöd ezt a bejegyzést? Mindenkinél eltűnik, akinek felírták.")) return;
    try { await del(`/api/site/admin/shared/${b.dataset.del}`); toast("Bejegyzés törölve"); sharedCard(box, q); refreshLog(); } catch (e) { toast(e.message); }
  }));
}

const searchBox = (id, title, ph, extra = "") => `<section class="card dev-wide" id="${id}">
    <div class="row spread wrap"><h3 style="margin:0">${title}</h3><span class="small muted dev-total"></span></div>
    <form class="row dev-search"><input class="input grow" type="search" placeholder="${ph}" aria-label="Keresés"><button class="btn">Keresés</button></form>${extra}
    <div class="list dev-list"></div>
  </section>`;

// műveletnapló: ki mit kapcsolt át, kit léptetett ki / tiltott le, mit törölt (365 napig marad meg)
const ACTS = [["", "Minden művelet"], ["settings", "⚙️ Beállítások"], ["user", "👥 Felhasználók"], ["shared", "📝 Közös felírások"], ["backup", "💾 Mentés"]];
const ACT_ICON = { settings: "⚙️", "user.logout": "🚪", "user.block": "⛔", "user.unblock": "✅", "user.delete": "🗑️", "shared.delete": "🗑️", backup: "💾" };
const ACT_NAME = { settings: "Beállítás", "user.logout": "Kiléptetés", "user.block": "Letiltás", "user.unblock": "Feloldás", "user.delete": "Fióktörlés", "shared.delete": "Felírás törlése", backup: "Mentés letöltése" };
let refreshLog = () => {};
async function logCard(box) {
  const list = box.querySelector(".dev-list"), act = box.querySelector("#lact").value, actor = box.querySelector("#lwho").value;
  let r;
  try { r = await get(`/api/site/admin/log?action=${encodeURIComponent(act)}&actor=${encodeURIComponent(actor)}`); } catch (e) { list.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  const sel = box.querySelector("#lwho");
  sel.innerHTML = `<option value="">Mindenki</option>${r.actors.map((a) => `<option ${a === actor ? "selected" : ""}>${esc(a)}</option>`).join("")}`;
  list.innerHTML = r.items.map((i) => `<div class="item"><span aria-hidden="true">${ACT_ICON[i.action] || "•"}</span><div class="grow"><b>${ACT_NAME[i.action] || esc(i.action)}</b>${i.target ? ` · ${esc(i.target)}` : ""}
      ${i.summary ? `<div class="small" style="white-space:pre-wrap">${esc(i.summary)}</div>` : ""}
      <div class="small muted">${esc(i.actor)} · ${fmtFull(i.ts * 1000)} ${fmtTime(new Date(i.ts * 1000))} (${ago(i.ts)})</div></div></div>`).join("") || `<div class="empty">Még nincs bejegyzés.</div>`;
}

// fülek: a Mentés gomb csak a Beállítások fülhöz tartozik; a többi azonnal hat
const TABS = [["overview", "📊 Áttekintés"], ["settings", "⚙️ Beállítások"], ["users", "👥 Felhasználók"], ["shared", "📝 Közös felírások"], ["log", "🧾 Napló és mentés"]];
const FEATURES = [["newAccountsEnabled", "Új fiókok"], ["emailLoginEnabled", "E-mailes belépés"], ["demoEnabled", "Teszt fiók"], ["sharedEnabled", "Közös felírás"], ["aiPromptEnabled", "AI prompt"], ["feedbackEnabled", "Üzenetküldés"]];
let tab = sessionStorage.getItem("kp_dev_tab") || "overview";

function maintStatus(ms, s) {
  const now = Date.now() / 1000;
  if (ms === "active") return `🔧 <b>Folyamatban</b>${s.maintenanceUntil ? `, várható vége: ${esc(fmtWhen(s.maintenanceUntil))} (hátra van: ${fmtLeft(s.maintenanceUntil - now)})` : ", amíg ki nem kapcsolod"}. A diákok most nem érik el az oldalt.`;
  if (ms === "scheduled") return `🗓️ <b>Ütemezve:</b> ${esc(fmtRange(s.maintenanceFrom, s.maintenanceUntil))}. A diákok már látják az előzetes értesítést.`;
  if (ms === "ended") return `✓ <b>Befejeződött</b> (${esc(fmtWhen(s.maintenanceUntil))}).`;
  return "● Most nincs karbantartás.";
}

export async function render(root) {
  root.innerHTML = `<div class="topbar"><div><h1>Fejlesztői oldal</h1><div class="sub">Betöltés…</div></div></div><div class="grid g4">${"<div class='skeleton'></div>".repeat(4)}</div>`;
  let d;
  try { d = await get("/api/site/admin"); } catch (e) { root.innerHTML = `<div class="card empty">${esc(e.message)}</div>`; return; }
  const s = d.settings, st = d.stats, sys = d.system, ms = d.maintenanceStatus;
  const off = FEATURES.filter(([k]) => s[k] === false || (k === "demoEnabled" && !sys.demoAllowed)).map(([, l]) => l);
  const blk = (k) => `data-panel="${k}" ${tab === k ? "" : "hidden"}`;
  root.innerHTML = `<div class="topbar"><div><h1>Fejlesztői oldal</h1><div class="sub">Az egész oldalra érvényes beállítások és a felhasználók kezelése.</div></div></div>
  <div class="seg dev-tabs" role="tablist">${TABS.map(([k, l]) => `<button type="button" role="tab" data-tab="${k}" class="${tab === k ? "on" : ""}" aria-selected="${tab === k}">${l}</button>`).join("")}</div>

  <div ${blk("overview")}>
    <div class="grid g4 kp">
      <div class="card kpi"><div class="v">${st.users}</div><div class="l">Diák (KRÉTA-fiók)</div><div class="d">+${st.newWeek} az elmúlt 7 napban</div></div>
      <div class="card kpi"><div class="v">${st.active24h}</div><div class="l">Aktív az elmúlt napban</div><div class="d">${st.active7d} az elmúlt 7 napban</div></div>
      <div class="card kpi"><div class="v">${st.email}</div><div class="l">E-mailes belépés</div><div class="d">${d.devs.filter((x) => x.claimed).length} fejlesztői fiók</div></div>
      <div class="card kpi"><div class="v">${st.demo}</div><div class="l">Teszt fiók</div><div class="d">7 nap után törlődnek</div></div>
    </div>
    <div class="grid g2 dev">
      <section class="card">
        <h3>🚦 Most</h3>
        <div class="list">
          <div class="item"><div class="grow"><b>Karbantartás</b><div class="small muted">${maintStatus(ms, s)}</div></div></div>
          <div class="item"><div class="grow"><b>Közlemény</b><div class="small muted">${s.announcement ? esc(s.announcement) : "Nincs közlemény."}</div></div></div>
          <div class="item"><div class="grow"><b>Kikapcsolt funkciók</b><div class="small muted">${off.length ? esc(off.join(", ")) : "Minden funkció be van kapcsolva."}</div></div></div>
        </div>
        <div class="row wrap" style="margin-top:12px"><button type="button" class="btn sm" data-go="settings">⚙️ Beállítások módosítása</button></div>
      </section>
      ${statsCard(st)}
      <section class="card">
        <h3>🖥️ Rendszer</h3>
        <div class="list">
          <div class="item"><div class="grow">Környezet</div><b>${esc(sys.env)}</b></div>
          <div class="item"><div class="grow">GlitchTip hibakövetés</div>${state(sys.glitchtip)}</div>
          <div class="item"><div class="grow">Discord webhook</div>${state(sys.discordWebhook)}</div>
          <div class="item"><div class="grow">Fejlesztői kód (KP_DEV_CODE)</div>${sys.devCodeOff ? `<span class="chip bad">kikapcsolva (csak tesztre)</span>` : state(sys.devCode, "beállítva")}</div>
        </div>
      </section>
      <section class="card">
        <h3>🧑‍💻 Fejlesztői fiókok</h3>
        <div class="list">${d.devs.map((x) => `<div class="item"><div class="grow"><b>${esc(x.email)}</b><div class="small muted">${x.claimed ? `${esc(x.name || "Név még nincs betöltve")}${x.lastLogin ? ` · utoljára ${ago(x.lastLogin)}` : ""}` : "Még nincs fiókhoz csatolva"}</div></div>${state(x.claimed, "aktív", "szabad")}</div>`).join("")}</div>
        <div class="small muted" style="margin-top:10px">Csatolás: Beállítások › Fiók és adatok, a szerver fejlesztői kódjával (KP_DEV_CODE).</div>
      </section>
    </div>
  </div>

  <div ${blk("settings")}>
    <div class="grid g2 dev">
      <section class="card">
        <h3>📢 Közlemény</h3>
        <div class="small muted">Mindenkinél megjelenik a felület tetején és a belépőoldalon (bezárható). Üresen hagyva nincs közlemény.</div>
        <textarea class="input dev-ta" id="an" maxlength="300" placeholder="pl. Ma este 8 és 9 között karbantartás miatt nem érhető el az oldal.">${esc(s.announcement)}</textarea>
        <div class="seg" id="anlvl">${LEVELS.map(([k, l]) => `<button type="button" data-v="${k}" class="${s.announcementLevel === k ? "on" : ""}">${l}</button>`).join("")}</div>
      </section>
      <section class="card">
        <h3>🔧 Karbantartás</h3>
        <div class="maint-st ${ms}">${maintStatus(ms, s)}</div>
        ${row("Karbantartás most", "Azonnal indul; ha megadod a végét, magától le is áll. Közben csak a fejlesztők használhatják az oldalt.", toggle("mt", s.maintenance && ms !== "ended"))}
        ${row("Ütemezés", "A kezdetkor magától indul, a végén leáll. Előtte a diákok értesítést látnak, közben az időpontot és a hátralévő időt.",
          `<div class="mt-when">
            <label class="f">Kezdete<span class="mt-in"><input class="input" type="datetime-local" id="mtf" value="${toInput(s.maintenanceFrom)}"><button type="button" class="btn sm" data-clear="mtf" aria-label="Kezdet törlése">✕</button></span>
              <button type="button" class="btn sm mt-now" data-now="mtf">🕒 Most</button></label>
            <label class="f">Vége<span class="mt-in"><input class="input" type="datetime-local" id="mtu" value="${toInput(s.maintenanceUntil)}"><button type="button" class="btn sm" data-clear="mtu" aria-label="Vég törlése">✕</button></span>
              <select class="input mt-dur" id="mtdur" aria-label="Időtartam: ennyi idő múlva lesz újra elérhető">
                <option value="">⏱️ Időtartam…</option>${DURATIONS.map(([m, l]) => `<option value="${m}">${l} múlva</option>`).join("")}
              </select></label>
          </div>`, true)}
        ${row("Üzenet a diákoknak", "", `<textarea class="input dev-ta" id="mtt" maxlength="300" rows="3">${esc(s.maintenanceText)}</textarea>`, true)}
        ${ms === "active" || ms === "scheduled" ? `<div class="row wrap" style="margin-top:12px"><button class="btn danger" id="mtend">${ms === "active" ? "Karbantartás befejezése most" : "Ütemezés törlése"}</button></div>` : ""}
      </section>
      <section class="card">
        <h3>🔐 Belépés</h3>
        ${row("Új fiókok", "Új diákok első KRÉTA-belépése. Kikapcsolva csak a meglévő fiókok léphetnek be.", toggle("na", s.newAccountsEnabled))}
        ${row("E-mailes belépés", "Belépés és e-mail cím csatolása. A fejlesztők kikapcsolva is beléphetnek e-maillel.", toggle("em", s.emailLoginEnabled))}
        ${row("Teszt fiók", sys.demoAllowed ? "„Kipróbálom teszt fiókkal” a belépőoldalon." : "A szerveren ki van kapcsolva (KP_DEMO=0), innen nem kapcsolható be.", toggle("demo", s.demoEnabled && sys.demoAllowed, !sys.demoAllowed))}
        ${row("Teszt fiók: osztály, csoport, iskola", "A teszt fiók kézzel válthat osztályt, csoportot, iskolát a közös felírás kipróbálásához. ⚠️ Így bármelyik iskola közös bejegyzéseit láthatja, ezért élesben csak rövid tesztre kapcsold be.", toggle("tg", s.testGroupsEnabled))}
      </section>
      <section class="card">
        <h3>🧩 Funkciók</h3>
        ${row("Közös házi/dolgozat felírás", "Osztálynak, csoportnak felírt házi és dolgozat a Tervezőben. Kikapcsolva senki nem látja (a meglévők megmaradnak).", toggle("sh", s.sharedEnabled))}
        ${row("AI prompt másolása", "„🤖 AI prompt” gomb a házinál (megoldás lépésenként) és a dolgozatnál (felkészülés).", toggle("ai", s.aiPromptEnabled))}
        ${row("Üzenetküldés", "Hibabejelentés, ötlet és üzenet a csapatnak (GlitchTip és Discord).", toggle("fb", s.feedbackEnabled))}
        ${row("Discord-meghívó", "A Kapcsolatok oldalon ez a link látszik.", `<input class="input" id="dc" maxlength="120" value="${esc(s.discordInvite)}" placeholder="https://discord.gg/…">`, true)}
      </section>
    </div>
  </div>

  <div ${blk("users")}><div class="grid dev">
    ${searchBox("devusers", "👥 Felhasználók", "Név, iskola, e-mail vagy felhasználónév", `<label class="row small" style="gap:6px;margin:-4px 0 10px"><input type="checkbox" id="ublk"> csak a letiltottak</label>`)}
  </div></div>
  <div ${blk("shared")}><div class="grid dev">
    ${searchBox("devshared", "📝 Közös felírások", "Iskola, osztály, csoport, tantárgy, szöveg vagy felíró")}
  </div></div>
  <div ${blk("log")}><div class="grid dev">
    <section class="card dev-wide" id="devlog">
      <div class="row spread wrap"><h3 style="margin:0">🧾 Műveletnapló</h3><span class="small muted">az utolsó 100 bejegyzés, 1 évig őrizzük</span></div>
      <div class="row wrap dev-search"><select class="input" id="lact" aria-label="Művelet">${ACTS.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>
        <select class="input" id="lwho" aria-label="Ki csinálta"><option value="">Mindenki</option></select></div>
      <div class="list dev-list"></div>
    </section>
    <section class="card dev-wide">
      <h3>💾 Biztonsági mentés</h3>
      <div class="small muted">Az adatbázis teljes másolata (.db): fiókok, beállítások, közös felírások, napló. Személyes adatokat tartalmaz, ne oszd meg. A titkosító kulcs (<code>data/secret.key</code>) nincs benne: azt külön őrizd, nélküle a mentésben lévő KRÉTA-tokenek nem használhatók. Óránként legfeljebb 5 letöltés, mindegyik bekerül a naplóba.</div>
      <div class="row wrap" style="margin-top:12px"><a class="btn" id="bk" href="/api/site/admin/backup" download>💾 Mentés letöltése</a></div>
    </section>
  </div></div>
  <div class="dev-save" ${tab === "settings" ? "" : "hidden"}><span class="small muted" id="dirty">Nincs mentetlen változás.</span><button class="btn" id="undo">Elvetés</button><button class="btn primary" id="save">Mentés</button></div>`;

  let level = s.announcementLevel;
  const $ = (q) => root.querySelector(q);
  const collect = () => ({
    announcement: $("#an").value.trim(), announcementLevel: level,
    maintenance: $("#mt").checked, maintenanceFrom: fromInput($("#mtf").value), maintenanceUntil: fromInput($("#mtu").value), maintenanceText: $("#mtt").value.trim(),
    demoEnabled: sys.demoAllowed ? $("#demo").checked : s.demoEnabled, feedbackEnabled: $("#fb").checked, aiPromptEnabled: $("#ai").checked, testGroupsEnabled: $("#tg").checked,
    sharedEnabled: $("#sh").checked, emailLoginEnabled: $("#em").checked, newAccountsEnabled: $("#na").checked, discordInvite: $("#dc").value.trim(),
  });
  const initial = collect(); // ehhez képest van mentetlen változás (lejárt karbantartásnál a kapcsoló már kikapcsolva látszik)
  const changed = () => JSON.stringify(collect()) !== JSON.stringify(initial);
  const mark = () => {
    const dirty = changed();
    $("#dirty").textContent = dirty ? "Mentetlen változás van." : "Nincs mentetlen változás.";
    $(".dev-save").hidden = tab !== "settings" && !dirty; // más fülön csak akkor látszik, ha van mit menteni
    $(".dev-save").classList.toggle("dirty", dirty);
  };
  const saveSite = async (body, msg) => {
    await put("/api/site/admin", body);
    await Promise.all([loadSite(), loadShared()]); // a közös felírás kapcsolója a saját Tervezőben is rögtön érvényes
    window.dispatchEvent(new Event("kp:site")); // a saját felületen is rögtön látszik a közlemény és a karbantartás
    toast(msg);
    render(root);
  };
  root.querySelectorAll("#anlvl button").forEach((b) => (b.onclick = () => {
    level = b.dataset.v;
    root.querySelectorAll("#anlvl button").forEach((x) => x.classList.toggle("on", x === b));
    mark();
  }));
  root.querySelectorAll("[data-panel=settings] textarea, [data-panel=settings] input").forEach((el) => { el.addEventListener("input", mark); el.addEventListener("change", mark); });
  // a felhasználók és a közös felírások keresője (ezek azonnal hatnak, nem a Mentés gombbal)
  // a listák csak a fülük első megnyitásakor töltődnek be
  const loaded = new Set();
  const loaders = { users: () => usersCard($("#devusers")), shared: () => sharedCard($("#devshared")), log: () => refreshLog() };
  const show = (k) => {
    tab = k; sessionStorage.setItem("kp_dev_tab", k);
    root.querySelectorAll("[data-tab]").forEach((b) => { b.classList.toggle("on", b.dataset.tab === k); b.setAttribute("aria-selected", b.dataset.tab === k); });
    root.querySelectorAll("[data-panel]").forEach((p) => (p.hidden = p.dataset.panel !== k));
    if (loaders[k] && !loaded.has(k)) { loaded.add(k); loaders[k](); }
    mark();
  };
  root.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => show(b.dataset.tab)));
  root.querySelectorAll("[data-go]").forEach((b) => (b.onclick = () => { show(b.dataset.go); window.scrollTo(0, 0); }));
  for (const [id, load] of [["#devusers", usersCard], ["#devshared", sharedCard]]) {
    const box = $(id), inp = box.querySelector("input");
    box.querySelector("form").onsubmit = (e) => { e.preventDefault(); load(box, inp.value.trim()); };
  }
  $("#ublk").onchange = () => usersCard($("#devusers"), $("#devusers input[type=search]").value.trim());
  refreshLog = () => logCard($("#devlog"));
  $("#lact").onchange = $("#lwho").onchange = refreshLog;
  $("#bk").addEventListener("click", () => setTimeout(refreshLog, 1500));
  root.querySelectorAll("[data-clear]").forEach((b) => (b.onclick = () => { $(`#${b.dataset.clear}`).value = ""; mark(); }));
  $("#mtdur").onchange = (e) => {
    const min = +e.target.value;
    if (!min) return;
    const from = fromInput($("#mtf").value), base = from && from * 1000 > Date.now() ? from : Date.now() / 1000;
    $("#mtu").value = toInput(base + min * 60);
    e.target.value = ""; // a legördülő visszaáll, a Vége mezőben marad az eredmény
    mark();
  };
  // „Most”: a kezdet a mostani időpont (percre kerekítve, a böngésző helyi idejében)
  root.querySelectorAll("[data-now]").forEach((b) => (b.onclick = (e) => { e.preventDefault(); $(`#${b.dataset.now}`).value = toInput(Date.now() / 1000); mark(); }));
  $("#mtend")?.addEventListener("click", async () => {
    try { await saveSite({ maintenance: false, maintenanceFrom: null, maintenanceUntil: null }, ms === "active" ? "Karbantartás befejezve" : "Ütemezés törölve"); } catch (e) { toast(e.message); }
  });
  $("#undo").onclick = () => render(root);
  $("#save").onclick = async () => {
    const body = collect(), now = Date.now() / 1000;
    if (body.maintenanceFrom && body.maintenanceUntil && body.maintenanceUntil <= body.maintenanceFrom) return toast("A karbantartás vége legyen később, mint a kezdete");
    if (body.maintenanceUntil && body.maintenanceUntil !== initial.maintenanceUntil && body.maintenanceUntil <= now) return toast("A megadott vége már elmúlt");
    const starts = (body.maintenance && !initial.maintenance) || (body.maintenanceFrom && body.maintenanceFrom <= now && body.maintenanceFrom !== initial.maintenanceFrom);
    if (starts && !confirm("Most elindul a karbantartás: amíg tart, a diákok nem tudják használni az oldalt. Folytatod?")) return;
    const btn = $("#save");
    btn.disabled = true;
    try { await saveSite(body, "Mentve, mindenkinél érvényes"); } catch (e) { toast(e.message); btn.disabled = false; }
  };
  show(TABS.some(([k]) => k === tab) ? tab : "overview");
}

// nem a KRÉTA-adatokból épül: adatfrissítéskor nem rajzoljuk újra (a félig kitöltött mezők megmaradnak)
export function update() {}
