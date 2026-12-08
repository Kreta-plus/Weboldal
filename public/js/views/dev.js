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
  const n = (v, l) => `<div class="item"><div class="grow">${l}</div><b>${v}</b></div>`;
  return `<section class="card">
      <h3>📊 Statisztika</h3>
      <div class="list">
        ${n(st.active30d, "Aktív diák az elmúlt 30 napban")}
        ${n(st.newMonth, "Új diák az elmúlt 30 napban")}
        ${n(st.schools, "Iskolák száma")}
        ${n(`${st.shared} <span class="small muted">(${st.sharedHw} házi, ${st.shared - st.sharedHw} dolgozat; ${st.sharedWeek} az elmúlt 7 napban)</span>`, "Közös felírás")}
        ${n(size(st.dbSize), "Adatbázis mérete")}
      </div>
      ${st.topSchools.length ? `<h3 style="margin-top:18px">🏫 Legtöbb diák</h3><div class="list">${st.topSchools.map((x) => `<div class="item"><div class="grow"><b>${esc(x.inst)}</b></div>
        <span class="small muted">${x.active7d || 0} aktív / 7 nap</span><b>${x.users}</b></div>`).join("")}</div>` : ""}
    </section>`;
}

// felhasználók: keresés, kiléptetés minden eszközről, törlés (a mentés gombtól függetlenül, azonnal)
async function usersCard(box, q = "") {
  const list = box.querySelector(".dev-list");
  list.innerHTML = `<div class="small muted">Betöltés…</div>`;
  let r;
  try { r = await get(`/api/site/admin/users?q=${encodeURIComponent(q)}`); } catch (e) { list.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  box.querySelector(".dev-total").textContent = q ? `${r.total} találat` : `${r.total} fiók, a legutóbb aktívak`;
  list.innerHTML = r.users.map((u) => `<div class="item dev-u"><div class="grow"><b>${esc(u.name || (u.demo ? "Teszt fiók" : "Név még nincs betöltve"))}</b>
      ${u.admin ? `<span class="chip">🧑‍💻 fejlesztő</span>` : ""}${u.demo ? `<span class="chip">🧪 teszt</span>` : ""}${u.me ? `<span class="chip ok">te</span>` : ""}
      <div class="small muted">${esc(u.inst)}${u.email ? ` · ✉️ ${esc(u.email)}` : ""} · regisztrált: ${fmtFull(u.created * 1000)}${u.lastSeen ? ` · aktív: ${ago(u.lastSeen)}` : ""}${u.shared ? ` · ${u.shared} közös felírás` : ""}</div></div>
      ${u.admin || u.me ? "" : `<div class="row" style="gap:6px"><button class="btn sm" data-out="${u.id}" title="Minden eszközön kilépteti; újra be tud lépni">Kiléptetés</button>
        <button class="btn sm danger" data-del="${u.id}" data-name="${esc(u.name || u.inst)}">Törlés</button></div>`}</div>`).join("") || `<div class="empty">Nincs találat.</div>`;
  list.querySelectorAll("[data-out]").forEach((b) => (b.onclick = async () => {
    try { await post(`/api/site/admin/users/${b.dataset.out}/logout`); toast("Kiléptetve minden eszközről"); b.disabled = true; } catch (e) { toast(e.message); }
  }));
  list.querySelectorAll("[data-del]").forEach((b) => (b.onclick = async () => {
    if (!confirm(`Törlöd ${b.dataset.name} fiókját? A beállításai és a közös felírásai is törlődnek, és ez nem vonható vissza. (Ha újra belép a KRÉTA-val, üres fiókkal kezd.)`)) return;
    try { await del(`/api/site/admin/users/${b.dataset.del}`); toast("Fiók törölve"); usersCard(box, q); } catch (e) { toast(e.message); }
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
      <div class="small muted">${esc(i.inst)} · ${i.scope === "class" ? "osztály" : "csoport"}: ${esc(i.target)} · ${fmtFull(i.date + "T00:00")} · felírta: ${esc(i.author || "?")} (${ago(i.created)})</div></div>
      <button class="btn sm danger" data-del="${i.id}">Törlés</button></div>`).join("") || `<div class="empty">Nincs ilyen bejegyzés.</div>`;
  list.querySelectorAll("[data-del]").forEach((b) => (b.onclick = async () => {
    if (!confirm("Törlöd ezt a bejegyzést? Mindenkinél eltűnik, akinek felírták.")) return;
    try { await del(`/api/site/admin/shared/${b.dataset.del}`); toast("Bejegyzés törölve"); sharedCard(box, q); } catch (e) { toast(e.message); }
  }));
}

const searchBox = (id, title, ph) => `<section class="card dev-wide" id="${id}">
    <div class="row spread wrap"><h3 style="margin:0">${title}</h3><span class="small muted dev-total"></span></div>
    <form class="row dev-search"><input class="input grow" type="search" placeholder="${ph}" aria-label="Keresés"><button class="btn">Keresés</button></form>
    <div class="list dev-list"></div>
  </section>`;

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
  root.innerHTML = `<div class="topbar"><div><h1>Fejlesztői oldal</h1><div class="sub">Az egész oldalra érvényes beállítások: mentés után mindenkinél azonnal érvényesek.</div></div></div>
  <div class="grid g4 kp">
    <div class="card kpi"><div class="v">${st.users}</div><div class="l">Diák (KRÉTA-fiók)</div><div class="d">+${st.newWeek} az elmúlt 7 napban</div></div>
    <div class="card kpi"><div class="v">${st.active24h}</div><div class="l">Aktív az elmúlt napban</div><div class="d">${st.active7d} az elmúlt 7 napban</div></div>
    <div class="card kpi"><div class="v">${st.email}</div><div class="l">E-mailes belépés</div><div class="d">${d.devs.filter((x) => x.claimed).length} fejlesztői fiók</div></div>
    <div class="card kpi"><div class="v">${st.demo}</div><div class="l">Teszt fiók</div><div class="d">7 nap után törlődnek</div></div>
  </div>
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
      ${row("Karbantartás most", "Azonnal elindul; ha megadod a végét, magától le is áll. Közben csak a fejlesztők használhatják az oldalt.", toggle("mt", s.maintenance && ms !== "ended"))}
      ${row("Mettől meddig", "A kezdetkor magától indul, a végén magától leáll. Előtte a diákok értesítést látnak az oldal tetején és a belépőoldalon, közben pedig kiírjuk nekik az időpontot és a hátralévő időt.",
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
      <h3>⚙️ Funkciók</h3>
      ${row("Teszt fiók", sys.demoAllowed ? "„Kipróbálom teszt fiókkal” a belépőoldalon." : "A szerveren ki van kapcsolva (KP_DEMO=0), innen nem kapcsolható be.", toggle("demo", s.demoEnabled && sys.demoAllowed, !sys.demoAllowed))}
      ${row("Üzenetküldés", "Hibabejelentés, ötlet és üzenet a csapatnak (GlitchTip és Discord).", toggle("fb", s.feedbackEnabled))}
      ${row("Teszt fiók: osztály, csoport, iskola", "A teszt fiók a Beállításokban kézzel válthat osztályt, csoportot és iskolát, így kipróbálható a közös házi/dolgozat felírás. ⚠️ Bekapcsolva bármelyik teszt fiók bármelyik iskola osztályának közös bejegyzéseit láthatja (a felírók nevével), ezért élesben csak rövid tesztre kapcsold be. Fejlesztői fióknak mindig elérhető.", toggle("tg", s.testGroupsEnabled))}
      ${row("Közös házi/dolgozat felírás", "A Tervezőben az osztálynak vagy a csoportnak is fel lehet írni házit, dolgozatot. Kikapcsolva senki nem látja és nem írhat közös bejegyzést (a meglévők megmaradnak).", toggle("sh", s.sharedEnabled))}
      ${row("E-mailes belépés", "Belépés és e-mail cím csatolása. Kikapcsolva csak KRÉTA-val lehet belépni; a fejlesztői fiókok e-maillel ilyenkor is beléphetnek.", toggle("em", s.emailLoginEnabled))}
      ${row("Új fiókok", "Új diákok első KRÉTA-belépése. Kikapcsolva csak a már meglévő fiókok léphetnek be (pl. ha túl sok a terhelés).", toggle("na", s.newAccountsEnabled))}
      ${row("AI prompt másolása", "„🤖 AI prompt másolása” gomb a házi feladatoknál: a feladatból kész promptot tesz a vágólapra.", toggle("ai", s.aiPromptEnabled))}
      ${row("Discord-meghívó", "A Kapcsolatok oldalon ez a link látszik.", `<input class="input" id="dc" maxlength="120" value="${esc(s.discordInvite)}" placeholder="https://discord.gg/…">`, true)}
    </section>
    <section class="card">
      <h3>🧑‍💻 Fejlesztői fiókok</h3>
      <div class="list">${d.devs.map((x) => `<div class="item"><div class="grow"><b>${esc(x.email)}</b><div class="small muted">${x.claimed ? `${esc(x.name || "Név még nincs betöltve")}${x.lastLogin ? ` · utoljára ${ago(x.lastLogin)}` : ""}` : "Még nincs fiókhoz csatolva"}</div></div>${state(x.claimed, "aktív", "szabad")}</div>`).join("")}</div>
      <div class="small muted" style="margin-top:10px">Fejlesztői címet a Beállítások › Fiók és adatok részben lehet csatolni; ehhez a szerver <code>.env</code> fájljában lévő fejlesztői kód (KP_DEV_CODE) kell.</div>
      <h3 style="margin-top:18px">🖥️ Rendszer</h3>
      <div class="list">
        <div class="item"><div class="grow">Környezet</div><b>${esc(sys.env)}</b></div>
        <div class="item"><div class="grow">GlitchTip hibakövetés</div>${state(sys.glitchtip)}</div>
        <div class="item"><div class="grow">Discord webhook</div>${state(sys.discordWebhook)}</div>
        <div class="item"><div class="grow">Fejlesztői kód (KP_DEV_CODE)</div>${sys.devCodeOff ? `<span class="chip bad">kikapcsolva (KP_DEV_CODE_OFF=1, csak tesztre)</span>` : state(sys.devCode, "beállítva")}</div>
      </div>
    </section>
    ${statsCard(st)}
    ${searchBox("devusers", "👥 Felhasználók", "Név, iskola, e-mail vagy felhasználónév")}
    ${searchBox("devshared", "📝 Közös felírások", "Iskola, osztály, csoport, tantárgy, szöveg vagy felíró")}
  </div>
  <div class="dev-save"><span class="small muted" id="dirty">Nincs mentetlen változás.</span><button class="btn" id="undo">Elvetés</button><button class="btn primary" id="save">Mentés</button></div>`;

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
  const mark = () => { $("#dirty").textContent = changed() ? "Mentetlen változás van." : "Nincs mentetlen változás."; };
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
  root.querySelectorAll("section:not(.dev-wide) textarea, section:not(.dev-wide) input").forEach((el) => { el.addEventListener("input", mark); el.addEventListener("change", mark); });
  // a felhasználók és a közös felírások keresője (ezek azonnal hatnak, nem a Mentés gombbal)
  for (const [id, load] of [["#devusers", usersCard], ["#devshared", sharedCard]]) {
    const box = $(id), inp = box.querySelector("input");
    box.querySelector("form").onsubmit = (e) => { e.preventDefault(); load(box, inp.value.trim()); };
    load(box);
  }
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
}

// nem a KRÉTA-adatokból épül: adatfrissítéskor nem rajzoljuk újra (a félig kitöltött mezők megmaradnak)
export function update() {}
