import { S as ST, savePrefs, profile, subjName, teacherName, shownName, grades, numericGrades, lessons, homework, tests, absences, avgOf, bySubject, loadWeek, fillTestLessons } from "../state.js";
import { esc, linkify, hwText, f2, gcls, fmtDate, fmtTime, relDay, d0, sameDay, subjColor, MONTHS, normLessons, mondayOf, addDays, iso } from "../util.js";
import { tomorrowQuip } from "../funny.js";
import { openStory } from "../story.js";
import { openLesson } from "../lesson.js";

const quipCache = {}; // naponta/óraszerkezetenként egy szöveg, hogy újrarajzoláskor ne változzon
import { line, bars } from "../charts.js";

export const gradeChip = (g) => `<span class="gr ${gcls(g.value)} ${g.weight !== 1 ? "w" : ""}" title="${esc(subjName(g.subject))} · ${esc(g.topic || g.mode)} · ${fmtDate(g.date)}${g.weight !== 1 ? ` · súly ${Math.round(g.weight * 100)}%` : ""}">${g.value ?? "·"}${g.weight !== 1 ? `<sup>${Math.round(g.weight * 100)}</sup>` : ""}</span>`;

export function monthlyTrend(list) {
  // kumulált átlag hónapról hónapra
  const sorted = [...list].sort((a, b) => a.date - b.date);
  const pts = [];
  let acc = [];
  let cur = null;
  for (const g of sorted) {
    const key = g.date.getFullYear() * 12 + g.date.getMonth();
    if (cur !== null && key !== cur) pts.push({ label: MONTHS[Math.floor(cur % 12)], value: avgOf(acc) });
    cur = key; acc.push(g);
  }
  if (acc.length) pts.push({ label: MONTHS[cur % 12], value: avgOf(acc) });
  return pts;
}

// A kezdőlap blokkjai: név a szerkesztőhöz és a beállításokhoz, alapszélesség (s 1/3, m 1/2, l 2/3, f teljes).
export const BLOCKS = {
  quip: ["Vicces szöveg (holnapi órák)", "f"],
  avg: ["Összesítő számok", "f"],
  next: ["Mai órák", "s"],
  grades: ["Friss jegyek", "s"],
  homework: ["Házik", "s"],
  tests: ["Számonkérések", "s"],
  trend: ["Átlag-diagram", "l"],
  subjects: ["Tantárgyi átlagok", "s"],
  absences: ["Hiányzások", "s"],
};
const SIZES = [["s", "⅓", "Keskeny (harmad)"], ["m", "½", "Fél szélesség"], ["l", "⅔", "Széles (kétharmad)"], ["f", "▭", "Teljes szélesség"]];
const DEFAULT_ORDER = ["quip", "avg", "next", "grades", "homework", "tests", "trend", "subjects", "absences"];
const sizeOf = (id) => ST.prefs.widgetSizes?.[id] || BLOCKS[id][1];
let editing = false; // az elrendezés-szerkesztő nyitva van-e (újrarajzolás után is megmarad)

export function render(root) {
  if (!root.querySelector("#dash")) editing = false; // másik oldalról jövet nem szerkesztő módban nyílik
  const gs = numericGrades(), ls = lessons(), hw = homework(), ts = tests(), ab = absences();
  const now = new Date(), today = d0(now);
  const order = (ST.prefs.widgets || []).filter((k) => BLOCKS[k]);
  const avg = avgOf(gs), target = ST.prefs.targetAvg || 4.5;
  const recent = gs.slice(0, 8);
  const last30 = gs.filter((g) => now - g.date < 30 * 864e5);
  const prev = gs.filter((g) => g.date < now - 30 * 864e5);
  const avgPrev = avgOf(prev);
  const delta = avg != null && avgPrev != null && last30.length ? avg - avgPrev : null;
  const todayL = ls.filter((l) => sameDay(l.start, now));
  const nextL = ls.find((l) => l.end > now && !l.off);
  const hwOpen = hw.filter((h) => !h.done && h.due >= today);
  const testsNext = ts.filter((t) => t.date >= today).slice(0, 5);
  const unexc = ab.filter((a) => !a.ok && !a.na).length;
  const hours = new Date().getHours();
  const hello = hours < 5 ? "Még ébren?" : hours < 11 ? "Jó reggelt" : hours < 18 ? "Szia" : "Jó estét";

  // csak a látható blokkokat számoljuk ki (a diagramok drágák)
  const build = {
    quip: () => `<div id="quip"><div class="card quip"><span class="quip-ic">💬</span><div><div class="small muted">Holnapi órák alapján</div><div class="quip-t muted">…</div></div></div></div>`,
    avg: () => `
    <div class="grid kp">
      <div class="card kpi"><div class="v">${f2(avg)}</div><div class="l">Összátlag</div>
        <div class="d ${delta == null ? "muted" : delta >= 0 ? "up" : "down"}">${delta == null ? `cél: ${f2(target)}` : `${delta >= 0 ? "▲" : "▼"} ${f2(Math.abs(delta))} az elmúlt 30 napban`}</div></div>
      <div class="card kpi"><div class="v">${gs.length}</div><div class="l">Érdemjegy</div><div class="d muted">${last30.length} az elmúlt 30 napban</div></div>
      <div class="card kpi"><div class="v">${ab.length}</div><div class="l">Mulasztás</div><div class="d ${unexc ? "down" : "up"}">${unexc ? `${unexc} igazolatlan` : "minden igazolt"}</div></div>
      <div class="card kpi"><div class="v">${hwOpen.length}</div><div class="l">Nyitott házi</div><div class="d muted">${testsNext.length} közelgő számonkérés</div></div>
    </div>`,
    next: () => `<div class="card"><h3>Mai órák <small>${todayL.length ? todayL.length + " óra" : ""}</small></h3>
    ${todayL.length ? `<div class="list">${todayL.map((l) => `
      <div class="item les-item" data-les="${esc(String(l.id))}" role="button" tabindex="0" title="Részletek" style="${l.end < now ? "opacity:.5" : ""}${nextL && nextL.id === l.id ? ";border-color:var(--accent)" : ""}">
        <span class="dot" style="background:${subjColor(l.subject)}"></span>
        <div class="grow"><b class="${l.off ? "muted" : ""}" style="${l.off ? "text-decoration:line-through" : ""}">${esc(subjName(l.subject))}</b>
          <div class="small muted">${fmtTime(l.start)}–${fmtTime(l.end)} · ${esc(l.room || "—")} · ${esc(teacherName(l.sub || l.teacher))}${l.sub ? " (helyettes)" : ""}</div></div>
        ${l.test ? `<span class="chip warn">dolgozat</span>` : ""}
      </div>`).join("")}</div>` : `<div class="empty">Ma nincs óra az órarendben 🎉</div>`}</div>`,
    grades: () => `<div class="card"><h3>Friss jegyek <small><a href="#grades">Mind</a></small></h3>
    ${recent.length ? `<div class="list">${recent.map((g) => `
      <div class="item">${gradeChip(g)}<div class="grow"><b>${esc(subjName(g.subject))}</b>
      <div class="small muted">${esc(g.topic || g.mode || "—")} · ${esc(teacherName(g.teacher))}</div></div><span class="small muted">${fmtDate(g.date)}</span></div>`).join("")}</div>` : `<div class="empty">Még nincs jegy</div>`}</div>`,
    homework: () => `<div class="card"><h3>Házi feladatok <small><a href="#homework">Mind</a></small></h3>
    ${hwOpen.length ? `<div class="list">${hwOpen.slice(0, 6).map((h) => `
      <div class="item"><span class="dot" style="background:${subjColor(h.subject)}"></span><div class="grow"><b>${esc(subjName(h.subject))}</b>
      <div class="small muted" style="overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical">${linkify(hwText(h.text))}</div></div>
      <span class="chip ${h.due - today < 864e5 * 1.5 ? "warn" : ""}">${relDay(h.due)}</span></div>`).join("")}</div>` : `<div class="empty">Nincs függő házi 🙌</div>`}</div>`,
    tests: () => `<div class="card"><h3>Számonkérések</h3>
    ${testsNext.length ? `<div class="list">${testsNext.map((t) => `
      <div class="item"><span class="dot" style="background:${subjColor(t.subject)}"></span><div class="grow"><b>${esc(subjName(t.subject))}</b>
      <div class="small muted">${esc(t.kind || "számonkérés")}${t.topic ? " · " + esc(t.topic) : ""}</div></div><span class="chip warn">${relDay(t.date)}</span></div>`).join("")}</div>` : `<div class="empty">Nincs bejelentett számonkérés</div>`}</div>`,
    trend: () => `<div class="card"><h3>Átlag alakulása <small>cél: ${f2(target)}</small></h3>${line({ points: monthlyTrend(gs), goal: target })}</div>`,
    subjects: () => {
      const subs = bySubject().filter((s) => s.avg != null).sort((a, b) => b.avg - a.avg);
      return `<div class="card"><h3>Tantárgyi átlagok</h3>${subs.length ? bars({ horizontal: true, items: subs.map((s) => ({ label: subjName(s.subject), value: s.avg, color: `var(--g${Math.min(5, Math.max(1, Math.round(s.avg)))})` })), max: 5, fmt: f2 }) : `<div class="empty">Még nincs jegy</div>`}</div>`;
    },
    absences: () => {
      const bySub = {};
      ab.forEach((a) => (bySub[a.subject] = (bySub[a.subject] || 0) + 1));
      const top = Object.entries(bySub).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([k, v]) => ({ label: subjName(k), value: v }));
      return `<div class="card"><h3>Hiányzások tantárgyanként</h3>${top.length ? bars({ horizontal: true, items: top }) : `<div class="empty">Nincs hiányzás 👏</div>`}</div>`;
    },
  };
  const block = (id) => `<section class="dblk" data-w="${id}" data-size="${sizeOf(id)}" aria-label="${esc(BLOCKS[id][0])}">
      <div class="dblk-bar" role="toolbar" aria-label="${esc(BLOCKS[id][0])} – elrendezés">
        <button class="dblk-grip" type="button" title="Húzd máshová (vagy nyilakkal)" aria-label="Áthelyezés">⠿</button>
        <span class="dblk-name">${esc(BLOCKS[id][0])}</span>
        <span class="dblk-sizes">${SIZES.map(([k, l, t]) => `<button type="button" data-sz="${k}" title="${t}" aria-pressed="${sizeOf(id) === k}">${l}</button>`).join("")}</span>
        <button type="button" class="dblk-hide" title="Elrejtés" aria-label="Elrejtés">✕</button>
      </div>
      <div class="dblk-body">${build[id]()}</div></section>`;

  const pr = profile();
  const who = [pr.school && `🏫 ${esc(pr.school)}`, pr.name && `👤 ${esc(pr.name)}`, pr.cls && `🏷️ ${esc(pr.cls)}`,
    pr.groups.length && `csoport: ${pr.groups.slice(0, 3).map(esc).join(", ")}${pr.groups.length > 3 ? ` +${pr.groups.length - 3}` : ""}`].filter(Boolean);
  root.innerHTML = `
    <div class="topbar"><div><h1>${hello}, ${esc(shownName())}! ${esc(ST.prefs.emoji || "")}</h1>
      <div class="sub">${new Intl.DateTimeFormat("hu-HU", { weekday: "long", month: "long", day: "numeric" }).format(now)}${nextL ? ` · következő óra: <b>${esc(subjName(nextL.subject))}</b> ${fmtTime(nextL.start)}` : ""}</div>
      ${who.length ? `<div class="who">${who.map((w) => `<span>${w}</span>`).join("")}</div>` : ""}</div>
      <div class="row-btns"><button class="btn" id="dedit" aria-pressed="false">✏️ Elrendezés</button><button class="btn" id="story">📸 Story kép</button></div></div>
    <div class="dash-tools" id="dtools" hidden>
      <div class="grow"><b>Elrendezés szerkesztése</b><div class="small muted">Fogd meg a ⠿ jelet és húzd a blokkot máshová, a ⅓ ½ ⅔ ▭ gombokkal állítsd a szélességét (telefonon minden blokk teljes széles), a ✕-szel rejtsd el.</div>
        <div class="dash-tray" id="dtray"></div></div>
      <div class="row-btns"><button class="btn sm" id="dreset">Alaphelyzet</button><button class="btn sm primary" id="ddone">Kész</button></div>
    </div>
    <div class="dash" id="dash">${order.map(block).join("")}</div>
    ${order.length ? "" : `<div class="card empty" id="dempty">Minden blokk el van rejtve. Az ✏️ Elrendezés gombbal visszateheted őket.</div>`}`;

  root.querySelector("#story").onclick = openStory;
  // a mai órákra kattintva (vagy Enterrel) a részletek ablakban nyílnak
  const pick = (e) => { if (editing) return; const it = e.target.closest("[data-les]"); if (it) openLesson(todayL.find((l) => String(l.id) === it.dataset.les)); };
  root.querySelectorAll("[data-les]").forEach((it) => { it.onclick = pick; it.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(e); } }; });
  if (order.includes("quip")) showQuip(root.querySelector("#quip"), today);
  setupEditor(root);
}

// ---------- elrendezés-szerkesztő ----------
function setupEditor(root) {
  const dash = root.querySelector("#dash"), tools = root.querySelector("#dtools"), btn = root.querySelector("#dedit");
  const current = () => [...dash.querySelectorAll(".dblk")].map((b) => b.dataset.w);
  const save = (patch) => savePrefs({ widgets: current(), ...patch });
  const rerender = () => render(root);

  const setEditing = (on) => {
    editing = on;
    dash.classList.toggle("editing", on);
    tools.hidden = !on;
    btn.setAttribute("aria-pressed", on);
    btn.textContent = on ? "✓ Kész" : "✏️ Elrendezés";
    // szerkesztés közben a blokkok tartalma nem kattintható / fókuszálható
    dash.querySelectorAll(".dblk-body").forEach((b) => (b.inert = on));
    fillTray();
  };
  const fillTray = () => {
    const shown = new Set(current());
    const hidden = DEFAULT_ORDER.filter((k) => !shown.has(k));
    root.querySelector("#dtray").innerHTML = hidden.length
      ? `<span class="small muted">Rejtett:</span>${hidden.map((k) => `<button class="chip dash-add" type="button" data-add="${k}" title="Visszateszem a végére">＋ ${esc(BLOCKS[k][0])}</button>`).join("")}`
      : "";
  };
  btn.onclick = () => setEditing(!editing);
  root.querySelector("#ddone").onclick = () => setEditing(false);
  root.querySelector("#dreset").onclick = () => { savePrefs({ widgets: [...DEFAULT_ORDER], widgetSizes: {} }); rerender(); };
  root.querySelector("#dtray").onclick = (e) => {
    const k = e.target.closest("[data-add]")?.dataset.add;
    if (k) { savePrefs({ widgets: [...current(), k] }); rerender(); }
  };

  dash.onclick = (e) => {
    const blk = e.target.closest(".dblk");
    if (!blk || !editing) return;
    const sz = e.target.closest("[data-sz]");
    if (sz) {
      blk.dataset.size = sz.dataset.sz;
      blk.querySelectorAll("[data-sz]").forEach((b) => b.setAttribute("aria-pressed", b === sz));
      save({ widgetSizes: { ...ST.prefs.widgetSizes, [blk.dataset.w]: sz.dataset.sz } });
    } else if (e.target.closest(".dblk-hide")) {
      blk.remove();
      save();
      if (!current().length) rerender(); else fillTray();
    }
  };

  // billentyűzet: a fogón nyilakkal előre / hátra
  dash.onkeydown = (e) => {
    const grip = e.target.closest(".dblk-grip");
    if (!grip || !editing) return;
    const blk = grip.closest(".dblk");
    const back = e.key === "ArrowLeft" || e.key === "ArrowUp", fwd = e.key === "ArrowRight" || e.key === "ArrowDown";
    if (!back && !fwd) return;
    e.preventDefault();
    const sib = back ? blk.previousElementSibling : blk.nextElementSibling;
    if (!sib) return;
    flip(dash, () => (back ? sib.before(blk) : sib.after(blk)));
    grip.focus();
    save();
  };

  // húzás egérrel és érintéssel: a blokk a helyén marad (helyőrzőként), a többi tolódik körülötte
  dash.onpointerdown = (e) => {
    const grip = e.target.closest(".dblk-grip");
    if (!grip || !editing || e.button > 0) return;
    e.preventDefault();
    const blk = grip.closest(".dblk");
    const ghost = blk.cloneNode(true);
    const r = blk.getBoundingClientRect(), offX = e.clientX - r.left, offY = e.clientY - r.top;
    ghost.classList.add("dblk-ghost");
    ghost.removeAttribute("data-w");
    Object.assign(ghost.style, { width: r.width + "px", height: r.height + "px" });
    document.body.append(ghost);
    blk.classList.add("dblk-drag");
    const start = current().join();
    let x = e.clientX, y = e.clientY, raf = 0;
    const place = () => (ghost.style.transform = `translate(${x - offX}px, ${y - offY}px) rotate(1.5deg)`);
    place();
    const move = (ev) => {
      x = ev.clientX; y = ev.clientY; place();
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        // görgetés a képernyő szélén
        const edge = 70;
        if (y < edge) scrollBy(0, -12); else if (y > innerHeight - edge) scrollBy(0, 12);
        const over = [...dash.querySelectorAll(".dblk:not(.dblk-drag)")].find((b) => { const q = b.getBoundingClientRect(); return x >= q.left && x <= q.right && y >= q.top && y <= q.bottom; });
        if (!over) {
          // a rács alatt: a végére
          const last = dash.lastElementChild;
          if (last && last !== blk && y > last.getBoundingClientRect().bottom) flip(dash, () => dash.append(blk));
          return;
        }
        const q = over.getBoundingClientRect();
        const wide = q.width > dash.clientWidth * 0.8; // teljes széles blokknál függőlegesen döntünk
        const before = wide ? y < q.top + q.height / 2 : x < q.left + q.width / 2;
        if ((before && over.previousElementSibling === blk) || (!before && over.nextElementSibling === blk)) return;
        flip(dash, () => (before ? over.before(blk) : over.after(blk)));
      });
    };
    const up = () => {
      cancelAnimationFrame(raf);
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", up);
      ghost.remove();
      blk.classList.remove("dblk-drag");
      if (current().join() !== start) save();
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
  };

  setEditing(editing);
}

// FLIP: a blokkok átrendezés után simán csúsznak az új helyükre
function flip(container, mutate) {
  const els = [...container.children];
  const before = new Map(els.map((el) => [el, el.getBoundingClientRect()]));
  mutate();
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  for (const el of els) {
    const a = before.get(el), b = el.getBoundingClientRect();
    const dx = a.left - b.left, dy = a.top - b.top;
    if (!dx && !dy) continue;
    el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 180, easing: "ease-out" });
  }
}

async function showQuip(el, today) {
  if (!el) return;
  const day = addDays(today, 1);
  let ls;
  try { ls = fillTestLessons(normLessons((await loadWeek(mondayOf(day))).data), mondayOf(day)).filter((l) => sameDay(l.start, day)); } catch {
    const t = el.querySelector(".quip-t");
    if (t) t.textContent = "A holnapi órarend most nem tölthető be.";
    return;
  }
  const key = iso(day) + ls.map((l) => l.id).join();
  quipCache[key] ||= tomorrowQuip({
    day, lessons: ls, subjName,
    tests: tests().filter((t) => sameDay(t.date, day)),
    homework: homework().filter((h) => !h.done && sameDay(h.due, day)),
  });
  el.innerHTML = `<div class="card quip"><span class="quip-ic">💬</span><div><div class="small muted">Holnapi órák alapján</div><div class="quip-t">${esc(quipCache[key])}</div></div></div>`;
}
