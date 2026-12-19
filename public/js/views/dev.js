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

// androidos app: hányan használják, mennyire aktívak, weben is vagy csak az appban, és melyik verzióval
function androidCard(a) {
  const n = (v, l, sub = "") => `<div class="item"><div class="grow">${l}${sub ? `<div class="small muted">${sub}</div>` : ""}</div><b>${v}</b></div>`;
  const pct = (x, t) => (t ? ` (${Math.round((x / t) * 100)}%)` : "");
  return `<section class="card">
      <h3>🤖 Androidos app</h3>
      ${a.users ? `<div class="list">
        ${n(a.users, "Diák, aki használta az appot", `+${a.newWeek} az elmúlt 7 napban · +${a.newMonth} az elmúlt 30 napban`)}
        ${n(a.active24h, "Aktív az appban az elmúlt napban", `${a.active7d} az elmúlt 7 napban · ${a.active30d} az elmúlt 30 napban`)}
        ${n(`${a.active7d} / ${a.all7d}`, "Az appot használók aránya", `az elmúlt 7 napban aktív diákok közül${pct(a.active7d, a.all7d)}`)}
        ${n(a.only7d, "Csak az appot használja", `${a.both7d} a weboldalt is · ${a.web7d} diák használta a weboldalt (az elmúlt 7 napban)`)}
        ${a.demo ? n(a.demo, "Teszt fiók az appból") : ""}
      </div>
      ${a.versions.length ? `<div class="small muted" style="margin:12px 0 4px">Verziók (az elmúlt 30 napban aktívak)</div>
      <div class="dev-cache">${a.versions.map((v) => `<span class="chip ${v.latest ? "ok" : ""}"><code>${esc(v.ver)}</code> · ${v.users} diák${v.latest ? " · legújabb" : ` · utoljára ${ago(v.seen)}`}</span>`).join("")}</div>` : ""}`
      : `<div class="empty small">Még senki nem használta az androidos appot. Az app a 2.6-os verziótól jelzi magát (<code>X-KP-App</code> fejléc).</div>`}
    </section>`;
}

// kiadás: melyik commit fut, mióta, és a diákok melyik felület-verziót használják (az elmúlt 7 napban aktívak)
function releaseCard(r, sys) {
  const short = (h) => (h ? esc(h.slice(0, 8)) : "–");
  const total = r.clients.reduce((t, c) => t + c.users, 0) + r.clientsUnknown, cur = r.clients.find((c) => c.current)?.users || 0;
  return `<section class="card">
      <h3>🚀 Kiadás</h3>
      <div class="list">
        <div class="item"><div class="grow">Futó kód${r.subject ? `<div class="small muted">${esc(r.subject)}</div>` : ""}</div><b><code>${short(r.commit)}</code>${r.branch ? ` <span class="small muted">${esc(r.branch)}</span>` : ""}</b></div>
        ${r.committed ? `<div class="item"><div class="grow">Commit ideje</div><span class="small">${fmtFull(r.committed * 1000)} ${fmtTime(new Date(r.committed * 1000))}</span></div>` : ""}
        <div class="item"><div class="grow">Szerverfolyamat indult<div class="small muted">PID ${r.pid} · Python ${esc(r.python)}</div></div><span class="small">${ago(r.started)}</span></div>
        ${r.pendingCommit ? `<div class="item"><div class="grow"><b>⚠️ Újabb kód van a lemezen</b><div class="small muted"><code>${short(r.pendingCommit)}</code> letöltve, de a szerver még a régit futtatja: indítsd újra.</div></div></div>` : ""}
        <div class="item"><div class="grow">Felület verziója<div class="small muted">${sys.swEnabled ? "telepíthető app, a service worker tárolja" : "service worker kikapcsolva (KP_SW=0)"}</div></div><b><code>${esc(r.uiVersion)}</code></b></div>
        <div class="item"><div class="grow">A legújabb felületen<div class="small muted">az elmúlt 7 napban aktívak közül</div></div><b>${total ? `${cur} / ${total}` : "–"}</b></div>
      </div>
      ${r.clients.length || r.clientsUnknown ? `<div class="dev-cache" style="margin-top:10px">${r.clients.map((c) => `<span class="chip ${c.current ? "ok" : ""}"><code>${esc(c.ver)}</code> · ${c.users} diák${c.current ? " · legújabb" : ` · utoljára ${ago(c.seen)}`}</span>`).join("")}${r.clientsUnknown ? `<span class="chip">ismeretlen · ${r.clientsUnknown} diák</span>` : ""}</div>` : ""}
    </section>`;
}

// felhasználók: keresés, kiléptetés minden eszközről, törlés (a mentés gombtól függetlenül, azonnal)
const U_FILTERS = [
  ["inst", "Iskola", [["", "Minden iskola"]]],
  ["active", "Utoljára aktív", [["", "Bármikor"], ["24h", "24 órán belül"], ["7d", "7 napon belül"], ["30d", "30 napon belül"], ["idle30", "30+ napja nem"], ["idle90", "90+ napja nem"]]],
  ["joined", "Regisztrált", [["", "Bármikor"], ["24h", "24 órán belül"], ["7d", "7 napon belül"], ["30d", "30 napon belül"]]],
  ["kind", "Fiók", [["", "Mind"], ["real", "Valódi (KRÉTA)"], ["demo", "🧪 Teszt"], ["email", "✉️ E-mailes belépés"], ["admin", "🧑‍💻 Fejlesztő"], ["blocked", "⛔ Letiltott"], ["lost", "⚠️ Nincs KRÉTA-kapcsolat"]]],
  ["platform", "Eszköz", [["", "Mind"], ["android", "🤖 Androidos app"], ["web", "🌐 Weboldal"], ["both", "Mindkettő"], ["webonly", "Csak weboldal"]]],
  ["sort", "Rendezés", [["active", "Legutóbb aktív"], ["inactive", "Legrégebben aktív"], ["new", "Legújabb fiók"], ["old", "Legrégebbi fiók"], ["name", "Név"], ["shared", "Legtöbb közös felírás"]]],
];
const UF_OPEN = "kp-dev-filters-open"; // nyitva vagy összecsukva legyen a szűrősáv (a böngésző megjegyzi)
const userFilters = () => `<details class="dev-fbox" ${localStorage.getItem(UF_OPEN) === "1" ? "open" : ""}><summary>Szűrők és rendezés <span class="chip dev-fcount" hidden></span></summary>
    <div class="dev-filters">${U_FILTERS.map(([k, l, opts]) => `<label class="small muted">${l}<select class="input" data-uf="${k}">${opts.map(([v, t]) => `<option value="${v}">${t}</option>`).join("")}</select></label>`).join("")}
    <button type="button" class="btn sm" id="ufreset">Szűrők törlése</button></div></details>`;
let uSchools = null; // az iskolák listája (az első betöltéskor jön a szerverről)

async function usersCard(box, q = box.querySelector("input[type=search]")?.value.trim() || "", limit = 50) {
  const list = box.querySelector(".dev-list");
  const f = Object.fromEntries([...box.querySelectorAll("[data-uf]")].map((s) => [s.dataset.uf, s.value]).filter(([, v]) => v));
  const filtered = Object.keys(f).some((k) => k !== "sort");
  const nActive = Object.keys(f).filter((k) => k !== "sort").length, fc = box.querySelector(".dev-fcount");
  if (fc) { fc.hidden = !nActive; fc.textContent = `${nActive} aktív`; }
  if (limit === 50) list.innerHTML = `<div class="small muted">Betöltés…</div>`;
  let r;
  const qs = new URLSearchParams({ q, ...f, limit, ...(uSchools ? {} : { schools: 1 }) });
  try { r = await get(`/api/site/admin/users?${qs}`); } catch (e) { list.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  if (r.schools) {
    uSchools = r.schools;
    const sel = box.querySelector('[data-uf="inst"]'), cur = sel.value;
    sel.innerHTML = `<option value="">Minden iskola (${uSchools.length})</option>` + uSchools.map((x) => `<option value="${esc(x.inst)}">${esc(x.name ? `${x.name} · ${x.inst}` : x.inst)} (${x.n})</option>`).join("");
    sel.value = cur;
  }
  const schoolName = Object.fromEntries((uSchools || []).map((x) => [x.inst, x.name]));
  box.querySelector(".dev-total").textContent = q || filtered ? `${r.total} találat` : `${r.total} fiók`;
  list.innerHTML = r.users.map((u) => `<div class="item dev-u"><div class="grow"><b>${esc(u.name || (u.demo ? "Teszt fiók" : "Név még nincs betöltve"))}</b>
      ${u.admin ? `<span class="chip">🧑‍💻 fejlesztő</span>` : ""}${u.demo ? `<span class="chip">🧪 teszt</span>` : ""}${u.me ? `<span class="chip ok">te</span>` : ""}${u.blocked ? `<span class="chip bad">⛔ letiltva</span>` : ""}${u.androidSeen ? `<span class="chip" title="Androidos app, utoljára ${ago(u.androidSeen)}">🤖 ${esc(u.androidVer || "android")}</span>` : ""}
      <div class="small muted">${esc(schoolName[u.inst] ? `${schoolName[u.inst]} (${u.inst})` : u.inst)}${u.kretaLost && !u.demo ? ` · <span class="chip bad">nincs KRÉTA-kapcsolat</span>` : ""}${u.email ? ` · ✉️ ${esc(u.email)}` : ""} · regisztrált: ${fmtFull(u.created * 1000)}${u.lastSeen ? ` · aktív: ${ago(u.lastSeen)}` : ""}${u.shared ? ` · ${u.shared} közös felírás` : ""}</div>
      ${u.blocked ? `<div class="small dev-blk">Letiltva ${ago(u.blocked)}${u.blockedReason ? ` · oka: ${esc(u.blockedReason)}` : " · ok nélkül"}</div>` : ""}</div>
      <div class="row" style="gap:6px"><button class="btn sm" data-info="${u.id}" aria-expanded="false">Adatlap</button></div>
      ${u.admin || u.me ? "" : `<div class="row" style="gap:6px">${u.blocked ? `<button class="btn sm" data-unblock="${u.id}">Feloldás</button>`
        : `<button class="btn sm" data-out="${u.id}" title="Minden eszközön kilépteti; újra be tud lépni">Kiléptetés</button>
        <button class="btn sm" data-block="${u.id}" data-name="${esc(u.name || u.inst)}" title="Kilépteti, és amíg fel nem oldod, nem tud belépni">Letiltás</button>`}
        <button class="btn sm danger" data-del="${u.id}" data-name="${esc(u.name || u.inst)}">Törlés</button></div>`}</div>`).join("") || `<div class="empty">Nincs találat.</div>`;
  if (r.total > r.users.length) list.insertAdjacentHTML("beforeend", `<button class="btn sm" id="umore" style="margin:10px auto;display:block">Továbbiak (${r.users.length} / ${r.total})</button>`);
  list.querySelector("#umore")?.addEventListener("click", () => usersCard(box, q, limit + 100));
  list.querySelectorAll("[data-info]").forEach((b) => (b.onclick = () => userInfo(b)));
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

// egy diák adatlapja a lista sora alatt: állapotok, időpontok, a tárolt adatok frissessége (a tartalmuk nem)
async function userInfo(btn) {
  const item = btn.closest(".item"), open = item.nextElementSibling?.classList.contains("dev-info");
  if (open) { item.nextElementSibling.remove(); btn.setAttribute("aria-expanded", "false"); return; }
  const box = document.createElement("div");
  box.className = "dev-info";
  box.innerHTML = `<div class="small muted">Betöltés…</div>`;
  item.after(box);
  btn.setAttribute("aria-expanded", "true");
  let u;
  try { u = await get(`/api/site/admin/users/${btn.dataset.info}`); } catch (e) { box.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  const when = (ts) => (ts ? `${fmtFull(ts * 1000)} ${fmtTime(new Date(ts * 1000))} (${ago(ts)})` : "–");
  const kv = (k, v) => `<div class="dev-kv"><span class="muted">${k}</span><b>${v}</b></div>`;
  const kreta = u.demo ? "teszt fiók (nincs KRÉTA)" : u.kretaLost ? `<span class="chip bad">nincs, tárolt adatot lát</span> ${ago(u.kretaLost)} óta` : `<span class="chip ok">rendben</span>`;
  const ver = !u.clientVer ? "ismeretlen (régi felület vagy még nem járt itt)" : u.clientVer === u.uiVersion ? `${esc(u.clientVer)} <span class="chip ok">a legújabb</span>` : `${esc(u.clientVer)} <span class="chip warn">régebbi</span>`;
  box.innerHTML = `<div class="dev-kvs">
      ${kv("Felhasználónév", u.usernameHidden ? "nem tároljuk (a pontos névre kereshető)" : esc(u.username || "–"))}${kv("Iskola", esc(u.inst))}
      ${kv("Regisztrált", when(u.created))}${kv("Utolsó belépés", when(u.lastLogin))}${kv("Utoljára aktív", when(u.lastSeen))}
      ${kv("KRÉTA-kapcsolat", kreta)}
      ${kv("E-mailes belépés", u.email ? `${esc(u.email)}${u.emailToken ? " · KRÉTA-token mentve" : " · KRÉTA-token nélkül"}` : "nincs")}
      ${kv("Weboldal", u.webSeen ? `utoljára ${ago(u.webSeen)}` : "–")}
      ${kv("Felület verziója", ver)}
      ${kv("Androidos app", u.androidSeen ? `${esc(u.androidVer)} · utoljára ${ago(u.androidSeen)} · először ${fmtFull(u.androidFirst * 1000)}` : "nem használta")}
      ${kv("Beállítások", u.prefs ? `${size(u.prefs.size)}, módosítva ${ago(u.prefs.updated)}` : "alapértelmezett")}
      ${kv("Közös felírás", u.shared)}
    </div>
    <div class="small muted" style="margin:10px 0 4px">Tárolt KRÉTA-adatok (csak a frissességük, a tartalmukat nem mutatjuk)</div>
    <div class="dev-cache">${u.cache.map((c) => `<span class="chip">${esc(WHAT[c.key.split("?")[0]] || c.key.split("?")[0])}${c.key.includes("?") ? ` <span class="muted">${esc(c.key.split("datumTol=")[1]?.slice(0, 10) || "")}</span>` : ""} · ${ago(c.fetchedAt)} · ${size(c.size)}</span>`).join("") || `<span class="small muted">Nincs tárolt adat.</span>`}</div>
    <div class="row wrap" style="margin-top:10px"><button class="btn sm" data-cc ${u.cache.length ? "" : "disabled"} title="A következő frissítéskor minden adat frissen jön a KRÉTA-ból">🧹 Tárolt adat törlése</button></div>`;
  box.querySelector("[data-cc]").onclick = async (e) => {
    if (!confirm("Törlöd a diák tárolt KRÉTA-adatait? A következő frissítéskor mindent újra letölt a KRÉTA-ból (a beállításai és a fiókja megmarad). Ha most nincs KRÉTA-kapcsolata, addig üres oldalakat láthat.")) return;
    e.target.disabled = true;
    try { const r = await post(`/api/site/admin/users/${u.id}/cache-clear`); toast(`Törölve (${r.deleted} tétel)`); refreshLog(); box.remove(); userInfo(btn); } catch (err) { toast(err.message); e.target.disabled = false; }
  };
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

// KRÉTA állapotfigyelő: az elmúlt 24 óra kérései óránként és adatonként, a tárolt adatot látók száma, és a tempó beállítása
const WHAT = { tanulo: "Adatlap", jegyek: "Jegyek", orarend: "Órarend", mulasztasok: "Hiányzások", hazi: "Házi", szamonkeres: "Számonkérések", feljegyzesek: "Feljegyzések", token: "🔑 Token-megújítás" };
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "–");
const errs = (x) => x.e401 + x.e429 + x.eother + x.enet;
const PERF = [
  ["parallel", "Párhuzamos KRÉTA-kérések", "Egy frissítésen belül egyszerre ennyi kérés megy ki. 1 = egymás után (lassú, de a legkíméletesebb).", 1],
  ["stagger", "Indulási késleltetés (mp)", "A párhuzamos kérések ennyivel széthúzva indulnak, hogy ne egyszerre csapódjanak be.", 0.01],
  ["minGap", "Szünet két köteg között (mp)", "Egy diák két egymás utáni KRÉTA-lekérése között legalább ennyi idő telik el.", 0.05],
  ["cooldown", "Szünet 429 után (mp)", "Ha a KRÉTA lassít (429/403), ennyi ideig nem kérdezzük az adott diáknál.", 10],
  ["forceMinAge", "Kézi frissítés legfeljebb (mp-enként)", "A Frissítés gomb és az automatikus frissítés diákonként ennyi időnként kér friss adatot.", 5],
  ["autoRefresh", "Automatikus frissítés (mp)", "Ennyi időnként frissít magától a nyitott oldal (a következő frissítésétől érvényes).", 5],
];

async function kretaCard(box) {
  box.innerHTML = `<div class="small muted">Betöltés…</div>`;
  let r;
  try { r = await get("/api/site/admin/kreta"); } catch (e) { box.innerHTML = `<div class="card err">${esc(e.message)}</div>`; return; }
  const items = Object.entries(r.items).filter(([k]) => k !== "token").sort(([a], [b]) => (WHAT[a] || a).localeCompare(WHAT[b] || b, "hu"));
  const sum = (span) => items.reduce((t, [, v]) => { const x = v[span]; if (x) for (const k of ["ok", "e401", "e429", "eother", "enet", "total"]) t[k] += x[k]; return t; }, { ok: 0, e401: 0, e429: 0, eother: 0, enet: 0, total: 0 });
  const h = sum("h"), d = sum("d"), tok = r.items.token?.d, rate = h.total ? errs(h) / h.total : d.total ? errs(d) / d.total : 0;
  const verdict = !d.total ? ["", "Még nincs mért KRÉTA-kérés (az első frissítések után jelenik meg)."]
    : rate > 0.2 ? ["bad", `Sok a hiba: ${pct(h.total ? errs(h) : errs(d), h.total || d.total)} ${h.total ? "az elmúlt órában" : "az elmúlt napban"}.`]
    : rate > 0.05 ? ["warn", `Néhány hiba: ${pct(h.total ? errs(h) : errs(d), h.total || d.total)} ${h.total ? "az elmúlt órában" : "az elmúlt napban"}.`]
    : ["ok", "A KRÉTA rendben válaszol."];
  const max = Math.max(1, ...r.hours.map((x) => x.ok + x.err));
  const bars = r.hours.map((x) => {
    const t = x.ok + x.err, hh = new Date(x.ts * 1000).getHours();
    return `<div class="kh-bar" title="${hh}:00 – ${x.ok} sikeres, ${x.err} hibás"><div class="kh-col" style="height:${Math.round((t / max) * 100)}%"><div class="kh-err" style="height:${t ? Math.round((x.err / t) * 100) : 0}%"></div></div><span>${hh % 6 === 0 ? hh : ""}</span></div>`;
  }).join("");
  const line = (name, x, x1) => `<tr><th>${name}</th><td>${x?.total ?? 0}</td><td>${x ? pct(x.ok, x.total) : "–"}</td><td>${x?.e401 || ""}</td><td>${x?.e429 || ""}</td><td>${x?.eother || ""}</td><td>${x?.enet || ""}</td><td>${x?.avgMs != null ? `${x.avgMs} ms` : "–"}</td><td class="muted">${x1?.total ?? 0}</td></tr>`;
  const p = r.perf, def = r.perfDefaults, lim = r.perfLimits;
  const num = ([k, l, desc, step]) => row(l, `${desc} Alap: ${def[k]}.`, `<input class="input kh-num" type="number" data-perf="${k}" min="${lim[k][0]}" max="${lim[k][1]}" step="${step}" value="${p[k]}">`);
  box.innerHTML = `<div class="grid g4 kp">
      <div class="card kpi"><div class="v">${h.total}</div><div class="l">KRÉTA-kérés az elmúlt órában</div><div class="d">${d.total} az elmúlt 24 órában</div></div>
      <div class="card kpi"><div class="v">${pct(d.ok, d.total)}</div><div class="l">Sikeres (24 óra)</div><div class="d">${errs(d)} hibás</div></div>
      <div class="card kpi"><div class="v">${r.lost}</div><div class="l">Diák KRÉTA-kapcsolat nélkül</div><div class="d">tárolt adatot lát · ${r.lostNew} az elmúlt napban</div></div>
      <div class="card kpi"><div class="v">${tok ? pct(tok.ok, tok.total) : "–"}</div><div class="l">Token-megújítás sikeres</div><div class="d">${tok ? `${tok.total} megújítás, ${tok.e401} elutasítva` : "még nem volt"}</div></div>
    </div>
    <div class="grid dev">
      <section class="card dev-wide">
        <div class="row spread wrap"><h3 style="margin:0">🩺 KRÉTA állapot</h3><button class="btn sm" id="khre">↻ Frissítés</button></div>
        <div class="kh-verdict ${verdict[0]}">${verdict[1]}${r.cooldowns ? ` · ${r.cooldowns} diáknál épp szünetet tartunk (429)` : ""}</div>
        <div class="small muted" style="margin:10px 0 4px">Kérések óránként, az elmúlt 24 óra (piros: hibás)</div>
        <div class="kh-bars">${bars}</div>
        <div class="kh-tbl"><table>
          <thead><tr><th>Adat</th><th>Kérés</th><th>Sikeres</th><th title="lejárt vagy visszavont token">401</th><th title="a KRÉTA lassít">429</th><th>Egyéb</th><th title="hálózati hiba, időtúllépés">Hálózat</th><th>Átlag</th><th title="az elmúlt órában">1 óra</th></tr></thead>
          <tbody>${items.map(([k, v]) => line(WHAT[k] || esc(k), v.d, v.h)).join("") || `<tr><td colspan="9" class="muted">Még nincs adat.</td></tr>`}
          ${r.items.token ? line(WHAT.token, r.items.token.d, r.items.token.h) : ""}</tbody>
        </table></div>
        <div class="small muted" style="margin-top:8px">Csak a KRÉTA felé ténylegesen elküldött kérések számítanak (a tárolt adatból kiszolgáltak nem). 8 napig őrizzük, tartalom nélkül.</div>
      </section>
      <section class="card dev-wide" id="perfcard">
        <h3>⚡ Teljesítmény</h3>
        <div class="small muted">Szerver-újraindítás nélkül, legfeljebb 10 mp alatt minden szerverfolyamatban érvényes. Ha a KRÉTA lassít (sok 429), csökkentsd a párhuzamos kérések számát, és növeld a szüneteket.</div>
        ${PERF.map(num).join("")}
        ${row("Gyorsítótár (perc)", "Ennyi ideig adjuk a tárolt adatot, mielőtt újra a KRÉTA-hoz fordulunk. Kisebb érték: frissebb adat, több KRÉTA-kérés.",
          `<div class="kh-ttl">${Object.keys(def.cacheTtl).map((k) => `<label class="f"><span class="small">${WHAT[k] || esc(k)}</span><input class="input kh-num" type="number" data-ttl="${k}" min="${Math.ceil(lim.cacheTtl[0] / 60)}" max="${lim.cacheTtl[1] / 60}" step="1" value="${Math.round(p.cacheTtl[k] / 60)}" title="Alap: ${Math.round(def.cacheTtl[k] / 60)} perc"></label>`).join("")}</div>`, true)}
        <div class="row wrap" style="margin-top:12px"><button class="btn" id="perfdef">Alapértékek</button><button class="btn primary" id="perfsave">Mentés</button></div>
      </section>
    </div>`;
  box.querySelector("#khre").onclick = () => kretaCard(box);
  const pc = box.querySelector("#perfcard");
  pc.querySelector("#perfdef").onclick = () => {
    pc.querySelectorAll("[data-perf]").forEach((i) => (i.value = def[i.dataset.perf]));
    pc.querySelectorAll("[data-ttl]").forEach((i) => (i.value = Math.round(def.cacheTtl[i.dataset.ttl] / 60)));
    toast("Az alapértékek beírva, a Mentés gombbal lesznek érvényesek");
  };
  pc.querySelector("#perfsave").onclick = async () => {
    const body = { cacheTtl: {} };
    pc.querySelectorAll("[data-perf]").forEach((i) => (body[i.dataset.perf] = Number(i.value)));
    pc.querySelectorAll("[data-ttl]").forEach((i) => (body.cacheTtl[i.dataset.ttl] = Math.round(Number(i.value) * 60)));
    if ([...Object.values(body).filter((v) => typeof v === "number"), ...Object.values(body.cacheTtl)].some((v) => !Number.isFinite(v))) return toast("Minden mezőbe számot írj");
    try { await put("/api/site/admin/perf", body); await loadSite(); toast("Mentve, legfeljebb 10 mp múlva mindenhol érvényes"); kretaCard(box); refreshLog(); } catch (e) { toast(e.message); }
  };
}

const searchBox = (id, title, ph, extra = "") => `<section class="card dev-wide" id="${id}">
    <div class="row spread wrap"><h3 style="margin:0">${title}</h3><span class="small muted dev-total"></span></div>
    <form class="row dev-search"><input class="input grow" type="search" placeholder="${ph}" aria-label="Keresés"><button class="btn">Keresés</button></form>${extra}
    <div class="list dev-list"></div>
  </section>`;

// műveletnapló: ki mit kapcsolt át, kit léptetett ki / tiltott le, mit törölt (365 napig marad meg)
const ACTS = [["", "Minden művelet"], ["settings", "⚙️ Beállítások"], ["perf", "⚡ Teljesítmény"], ["user", "👥 Felhasználók"], ["shared", "📝 Közös felírások"], ["backup", "💾 Mentés"]];
const ACT_ICON = { settings: "⚙️", perf: "⚡", "user.cache": "🧹", "user.logout": "🚪", "user.block": "⛔", "user.unblock": "✅", "user.delete": "🗑️", "shared.delete": "🗑️", backup: "💾" };
const ACT_NAME = { settings: "Beállítás", perf: "Teljesítmény", "user.cache": "Tárolt adat törlése", "user.logout": "Kiléptetés", "user.block": "Letiltás", "user.unblock": "Feloldás", "user.delete": "Fióktörlés", "shared.delete": "Felírás törlése", backup: "Mentés letöltése" };
let refreshLog = () => {};
async function logCard(box) {
  const list = box.querySelector(".dev-list"), act = box.querySelector("#lact").value, actor = box.querySelector("#lwho").value;
  let r;
  try { r = await get(`/api/site/admin/naplo?action=${encodeURIComponent(act)}&actor=${encodeURIComponent(actor)}`); } catch (e) { list.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  const sel = box.querySelector("#lwho");
  sel.innerHTML = `<option value="">Mindenki</option>${r.actors.map((a) => `<option ${a === actor ? "selected" : ""}>${esc(a)}</option>`).join("")}`;
  list.innerHTML = r.items.map((i) => `<div class="item"><span aria-hidden="true">${ACT_ICON[i.action] || "•"}</span><div class="grow"><b>${ACT_NAME[i.action] || esc(i.action)}</b>${i.target ? ` · ${esc(i.target)}` : ""}
      ${i.summary ? `<div class="small" style="white-space:pre-wrap">${esc(i.summary)}</div>` : ""}
      <div class="small muted">${esc(i.actor)} · ${fmtFull(i.ts * 1000)} ${fmtTime(new Date(i.ts * 1000))} (${ago(i.ts)})</div></div></div>`).join("") || `<div class="empty">Még nincs bejegyzés.</div>`;
}

// fülek: a Mentés gomb csak a Beállítások fülhöz tartozik; a többi azonnal hat
const TABS = [["overview", "📊 Áttekintés"], ["kreta", "🩺 KRÉTA"], ["settings", "⚙️ Beállítások"], ["users", "👥 Felhasználók"], ["shared", "📝 Közös felírások"], ["log", "🧾 Napló és mentés"]];
const FEATURES = [["newAccountsEnabled", "Új fiókok"], ["emailLoginEnabled", "E-mailes belépés"], ["demoEnabled", "Teszt fiók"], ["sharedEnabled", "Közös felírás"], ["aiPromptEnabled", "AI prompt"], ["feedbackEnabled", "Üzenetküldés"]];
let tab = sessionStorage.getItem("kp_dev_tab") || "overview";

const AUDIENCES = [["all", "Mindenkinek"], ["phone", "Csak telefonon"], ["new", "Új diákoknak (az elmúlt 7 napban regisztráltak)"], ["schools", "Megadott iskoláknak"]];
function annStatus(as, s) {
  const aud = { all: "mindenkinek", phone: "csak telefonon", new: "az új diákoknak", schools: `${(s.announcementSchools || []).length} iskolának` }[s.announcementAudience] || "mindenkinek";
  if (as === "scheduled") return `🗓️ <b>Ütemezve:</b> ${esc(fmtWhen(s.announcementFrom))}-tól${s.announcementUntil ? ` ${esc(fmtWhen(s.announcementUntil))}-ig` : ""}, ${aud}.`;
  if (as === "ended") return `✓ <b>Lejárt</b> (${esc(fmtWhen(s.announcementUntil))}), már nem látszik.`;
  if (as === "active") return `● <b>Most látszik</b> ${aud}${s.announcementUntil ? `, ${esc(fmtWhen(s.announcementUntil))}-ig (hátra van: ${fmtLeft(s.announcementUntil - Date.now() / 1000)})` : ""}.`;
  return "Nincs közlemény.";
}

function maintStatus(ms, s) {
  const now = Date.now() / 1000;
  if (ms === "active") return `🔧 <b>Folyamatban</b>${s.maintenanceUntil ? `, várható vége: ${esc(fmtWhen(s.maintenanceUntil))} (hátra van: ${fmtLeft(s.maintenanceUntil - now)})` : ", amíg ki nem kapcsolod"}. A diákok most nem érik el az oldalt.`;
  if (ms === "scheduled") return `🗓️ <b>Ütemezve:</b> ${esc(fmtRange(s.maintenanceFrom, s.maintenanceUntil))}. A diákok már látják az előzetes értesítést.`;
  if (ms === "ended") return `✓ <b>Befejeződött</b> (${esc(fmtWhen(s.maintenanceUntil))}).`;
  return "● Most nincs karbantartás.";
}

export async function render(root) {
  root.innerHTML = `<div class="topbar"><div><h1>Fejlesztői oldal</h1><div class="sub">Betöltés…</div></div></div><div class="grid g4 kp5">${"<div class='skeleton'></div>".repeat(5)}</div>`;
  let d;
  try { d = await get("/api/site/admin"); } catch (e) { root.innerHTML = `<div class="card empty">${esc(e.message)}</div>`; return; }
  const s = d.settings, st = d.stats, sys = d.system, ms = d.maintenanceStatus, as = d.announcementStatus;
  const off = FEATURES.filter(([k]) => s[k] === false || (k === "demoEnabled" && !sys.demoAllowed)).map(([, l]) => l);
  const blk = (k) => `data-panel="${k}" ${tab === k ? "" : "hidden"}`;
  root.innerHTML = `<div class="topbar"><div><h1>Fejlesztői oldal</h1><div class="sub">Az egész oldalra érvényes beállítások és a felhasználók kezelése.</div></div></div>
  <div class="seg dev-tabs" role="tablist">${TABS.map(([k, l]) => `<button type="button" role="tab" data-tab="${k}" class="${tab === k ? "on" : ""}" aria-selected="${tab === k}">${l}</button>`).join("")}</div>

  <div ${blk("overview")}>
    <div class="grid g4 kp kp5">
      <div class="card kpi"><div class="v">${st.users}</div><div class="l">Diák (KRÉTA-fiók)</div><div class="d">+${st.newWeek} az elmúlt 7 napban</div></div>
      <div class="card kpi"><div class="v">${st.active24h}</div><div class="l">Aktív az elmúlt napban</div><div class="d">${st.active7d} az elmúlt 7 napban · 🤖 ${d.android.active24h} az appban</div></div>
      <div class="card kpi"><div class="v">${st.email}</div><div class="l">E-mailes belépés</div><div class="d">${d.devs.filter((x) => x.claimed).length} fejlesztői fiók</div></div>
      <div class="card kpi"><div class="v">${st.demo}</div><div class="l">Teszt fiók</div><div class="d">7 nap után törlődnek</div></div>
      <div class="card kpi"><div class="v">${d.android.users}</div><div class="l">🤖 Androidos app</div><div class="d">${d.android.active7d} aktív az elmúlt 7 napban · +${d.android.newWeek} új</div></div>
    </div>
    <div class="grid g2 dev">
      <section class="card">
        <h3>🚦 Most</h3>
        <div class="list">
          <div class="item"><div class="grow"><b>Karbantartás</b><div class="small muted">${maintStatus(ms, s)}</div></div></div>
          <div class="item"><div class="grow"><b>Közlemény</b><div class="small muted">${s.announcement ? `${esc(s.announcement)}<br>${annStatus(as, s)}` : "Nincs közlemény."}</div></div></div>
          <div class="item"><div class="grow"><b>Kikapcsolt funkciók</b><div class="small muted">${off.length ? esc(off.join(", ")) : "Minden funkció be van kapcsolva."}</div></div></div>
        </div>
        <div class="row wrap" style="margin-top:12px"><button type="button" class="btn sm" data-go="settings">⚙️ Beállítások módosítása</button></div>
      </section>
      ${statsCard(st)}
      ${androidCard(d.android)}
      <section class="card">
        <h3>🖥️ Rendszer</h3>
        <div class="list">
          <div class="item"><div class="grow">Környezet</div><b>${esc(sys.env)}</b></div>
          <div class="item"><div class="grow">GlitchTip hibakövetés</div>${state(sys.glitchtip)}</div>
          <div class="item"><div class="grow">Discord webhook</div>${state(sys.discordWebhook)}</div>
          <div class="item"><div class="grow">Fejlesztői kód (KP_DEV_CODE)</div>${sys.devCodeOff ? `<span class="chip bad">kikapcsolva (csak tesztre)</span>` : state(sys.devCode, "beállítva")}</div>
        </div>
      </section>
      ${releaseCard(d.release, sys)}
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
        <div class="maint-st ann-${as}" style="margin-top:12px">${annStatus(as, s)}</div>
        ${row("Időzítés", "Üresen hagyva azonnal megjelenik, és addig marad, amíg ki nem törlöd. A felület percenként újrakérdezi, így pontosan időben jelenik meg és tűnik el.",
          `<div class="mt-when">
            <label class="f">Kezdete<span class="mt-in"><input class="input" type="datetime-local" id="anf" value="${toInput(s.announcementFrom)}"><button type="button" class="btn sm" data-clear="anf" aria-label="Kezdet törlése">✕</button></span></label>
            <label class="f">Vége<span class="mt-in"><input class="input" type="datetime-local" id="anu" value="${toInput(s.announcementUntil)}"><button type="button" class="btn sm" data-clear="anu" aria-label="Vég törlése">✕</button></span>
              <select class="input mt-dur" id="andur" aria-label="Időtartam: ennyi ideig látszik">
                <option value="">⏱️ Időtartam…</option>${DURATIONS.map(([m, l]) => `<option value="${m}">${l}</option>`).join("")}
              </select></label>
          </div>`, true)}
        ${row("Kinek szól", "", `<select class="input" id="anaud" aria-label="Célközönség">${AUDIENCES.map(([k, l]) => `<option value="${k}" ${s.announcementAudience === k ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
        <div id="anschools" ${s.announcementAudience === "schools" ? "" : "hidden"}>${row("Iskolák", "KRÉTA-intézménykódok vesszővel elválasztva (a címben a .e-kreta.hu előtti rész, pl. klik035046001). A legnagyobb iskolák az Áttekintés fülön.",
          `<input class="input" id="ansch" maxlength="600" value="${esc((s.announcementSchools || []).join(", "))}" placeholder="klik035046001, klik…">`, true)}</div>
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

  <div ${blk("kreta")} id="devkreta"></div>
  <div ${blk("users")}><div class="grid dev">
    ${searchBox("devusers", "👥 Felhasználók", "Név, iskola, e-mail vagy pontos felhasználónév", userFilters())}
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
      <div class="small muted">Az adatbázis teljes másolata egy JSON-fájlban: fiókok, beállítások, közös felírások, napló. Személyes adatokat tartalmaz, ne oszd meg. A titkosító kulcs (<code>data/secret.key</code>) nincs benne: azt külön őrizd, nélküle a mentésben lévő KRÉTA-tokenek nem használhatók. Óránként legfeljebb 5 letöltés, mindegyik bekerül a naplóba.</div>
      <div class="row wrap" style="margin-top:12px"><a class="btn" id="bk" href="/api/site/admin/backup" download>💾 Mentés letöltése</a></div>
    </section>
  </div></div>
  <div class="dev-save" ${tab === "settings" ? "" : "hidden"}><span class="small muted" id="dirty">Nincs mentetlen változás.</span><button class="btn" id="undo">Elvetés</button><button class="btn primary" id="save">Mentés</button></div>`;

  let level = s.announcementLevel;
  const $ = (q) => root.querySelector(q);
  const collect = () => ({
    announcement: $("#an").value.trim(), announcementLevel: level,
    announcementFrom: fromInput($("#anf").value), announcementUntil: fromInput($("#anu").value), announcementAudience: $("#anaud").value,
    announcementSchools: $("#ansch").value.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean),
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
  const loaders = { kreta: () => kretaCard($("#devkreta")), users: () => usersCard($("#devusers")), shared: () => sharedCard($("#devshared")), log: () => refreshLog() };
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
  $("#devusers").querySelectorAll("[data-uf]").forEach((s) => (s.onchange = () => usersCard($("#devusers"))));
  $("#devusers .dev-fbox").ontoggle = (e) => localStorage.setItem(UF_OPEN, e.target.open ? "1" : "0");
  $("#ufreset").onclick = () => { $("#devusers").querySelectorAll("[data-uf]").forEach((s) => (s.selectedIndex = 0)); usersCard($("#devusers")); };
  refreshLog = () => logCard($("#devlog"));
  $("#lact").onchange = $("#lwho").onchange = refreshLog;
  $("#bk").addEventListener("click", () => setTimeout(refreshLog, 1500));
  root.querySelectorAll("[data-clear]").forEach((b) => (b.onclick = () => { $(`#${b.dataset.clear}`).value = ""; mark(); }));
  $("#anaud").addEventListener("change", (e) => { $("#anschools").hidden = e.target.value !== "schools"; });
  $("#andur").onchange = (e) => {
    const min = +e.target.value;
    if (!min) return;
    const from = fromInput($("#anf").value), base = from && from * 1000 > Date.now() ? from : Date.now() / 1000;
    $("#anu").value = toInput(base + min * 60);
    e.target.value = "";
    mark();
  };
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
    if (body.announcementFrom && body.announcementUntil && body.announcementUntil <= body.announcementFrom) return toast("A közlemény vége legyen később, mint a kezdete");
    if (body.announcement && body.announcementAudience === "schools" && !body.announcementSchools.length) return toast("Add meg, melyik iskoláknak szól a közlemény");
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
