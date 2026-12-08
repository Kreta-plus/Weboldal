import { S as ST, subjName, teacherName, homework, tests, profile, sharedLabel } from "../state.js";
import { esc, linkify, hwText, d0, fmtFull, relDay, subjColor, toast } from "../util.js";

// AI-prompt a házihoz: a feladat szövege + kérés, hogy lépésenként, magyarázva oldja meg (hogy meg is lehessen érteni).
// Semmi nem megy ki sehova: csak a vágólapra kerül, a diák illeszti be a saját AI-eszközébe.
// Ki vagyok: „8. évfolyamos általános iskolás diák vagyok” – az iskola nevéből, ha abból nem derül ki, az évfolyamból.
function whoAmI() {
  const p = profile(), year = +(/^(\d{1,2})\./.exec(p.cls || "")?.[1] || 0), school = (p.school || "").toLowerCase();
  const elem = /általános\s+iskol/.test(school), sec = /gimnázium|technikum|szakképző|szakgimnázium|szakközépiskola|szakiskola/.test(school);
  // vegyes iskolánál (pl. „Általános Iskola és Gimnázium”) vagy ismeretlen névnél az évfolyam dönt
  const level = elem && !sec ? "általános iskolás" : sec && !elem ? "középiskolás"
    : year >= 1 && year <= 8 ? "általános iskolás" : year >= 9 ? "középiskolás" : elem ? "általános iskolás" : sec ? "középiskolás" : "";
  return `${year ? `${year}. évfolyamos ` : ""}${level ? level + " " : ""}diák vagyok`.replace(/^./, (c) => c.toUpperCase());
}

function aiPrompt(h) {
  return [
    `${whoAmI()}, és ${subjName(h.subject)} házi feladatot kaptam (határidő: ${fmtFull(h.due)}).`,
    "",
    "A feladat szövege:",
    '"""',
    hwText(h.text) || "(nincs szöveg)",
    '"""',
    "",
    "Kérlek, segíts megoldani:",
    "1. Oldd meg lépésről lépésre, és minden lépésnél magyarázd el röviden, miért úgy csinálod.",
    "2. Ha a feladat tankönyvre, munkafüzetre vagy oldalszámra hivatkozik, amit nem látsz, kérdezd meg tőlem a pontos feladatot, mielőtt megoldod.",
    "3. Ha kell, írd le a használt szabályt vagy képletet is.",
    "4. A végén foglald össze 2-3 mondatban a lényeget, hogy egy hasonló feladatot egyedül is meg tudjak oldani.",
    "Válaszolj magyarul.",
  ].join("\n");
}

// AI-prompt a dolgozatra: felkészülés a témakörre (összefoglaló + gyakorló feladatok megoldással).
function testPrompt(t) {
  return [
    `${whoAmI()}, és ${subjName(t.subject)} ${(t.kind || "számonkérés").toLowerCase()} lesz (időpont: ${fmtFull(t.date)}).`,
    t.topic ? `A témakör: ${t.topic}` : "A témakört még nem tudom pontosan, kérdezd meg tőlem, mielőtt elkezded.",
    "",
    "Kérlek, segíts felkészülni erre a témakörre:",
    "1. Foglald össze érthetően a legfontosabb tudnivalókat (fogalmak, szabályok, képletek, évszámok – ami a témához kell).",
    "2. Adj 5-8 gyakorló feladatot, könnyűtől a nehezebbig, olyat, ami egy dolgozatban előfordulhat.",
    "3. A megoldásokat magyarázattal a válasz legvégére írd, külön, hogy előbb magam próbálhassam meg.",
    "4. Ha a témakör nem egyértelmű, vagy tankönyvi fejezetre hivatkozik, kérdezz vissza, mielőtt elkezded.",
    "5. A végén adj egy rövid ellenőrző listát: mit kell biztosan tudnom a dolgozatra.",
    "Válaszolj magyarul.",
  ].join("\n");
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  // tartalék (pl. nem HTTPS-en): rejtett szövegmező + másolás parancs
  const ta = Object.assign(document.createElement("textarea"), { value: text });
  ta.style.cssText = "position:fixed;opacity:0;top:0;left:0";
  document.body.appendChild(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch {}
  ta.remove();
  return ok;
}

let tab = "open";
const key = () => `kp_hw_done_${ST.user?.id}`;
const doneSet = () => { try { return new Set(JSON.parse(localStorage.getItem(key()) || "[]")); } catch { return new Set(); } };

export function render(root) {
  const today = d0(new Date());
  const local = doneSet();
  const all = homework().map((h) => ({ ...h, done: h.done || local.has(h.id) }));
  const shown = tab === "open" ? all.filter((h) => !h.done && h.due >= today) : tab === "late" ? all.filter((h) => !h.done && h.due < today) : all.filter((h) => h.done);
  const ts = tests().filter((t) => t.date >= today);
  const aiOn = ST.site?.aiPromptEnabled !== false;
  root.innerHTML = `<div class="topbar"><div><h1>Házi és számonkérés</h1><div class="sub">${all.filter((h) => !h.done && h.due >= today).length} nyitott házi · ${ts.length} számonkérés</div></div>
    <div class="seg" id="tabs">${[["open", "Nyitott"], ["late", "Lejárt"], ["done", "Kész"]].map(([k, l]) => `<button data-t="${k}" class="${tab === k ? "on" : ""}">${l}</button>`).join("")}</div></div>
    <div class="grid g3"><div class="span2 list">${shown.map((h) => `
      <div class="card"><div class="row"><input type="checkbox" class="chk" data-id="${esc(h.id)}" ${h.done ? "checked" : ""} style="width:20px;height:20px;accent-color:var(--accent)">
        <span class="dot" style="background:${subjColor(h.subject)}"></span><b class="grow">${esc(subjName(h.subject))}</b>
        <span class="chip ${h.due < today ? "bad" : h.due - today < 864e5 * 1.5 ? "warn" : ""}">${relDay(h.due)}</span></div>
        <div style="margin:10px 0 6px;white-space:pre-wrap">${linkify(hwText(h.text))}</div>
        <div class="row wrap spread" style="gap:8px"><div class="small muted">${h.shared ? `👥 ${esc(sharedLabel(h.shared))} · ${h.shared.mine ? "te írtad fel" : `felírta: ${esc(h.shared.author || "egy osztálytársad")}`} · ` : h.own ? "saját · " : esc(teacherName(h.teacher)) + " · feladva: " + fmtFull(h.given) + " · "}határidő: ${fmtFull(h.due)}</div>
          ${!aiOn ? "" : `<button class="btn sm ai-btn" data-ai="${esc(h.id)}" title="Kimásol egy promptot, amit beilleszthetsz egy AI-ba (pl. ChatGPT, Claude, Gemini)">🤖 AI prompt másolása</button>`}</div></div>`).join("") || `<div class="card empty">Itt nincs semmi 🎉</div>`}</div>
      <div class="card"><h3>Közelgő számonkérések</h3>${ts.length ? `<div class="list">${ts.map((t, i) => `<div class="item"><span class="dot" style="background:${subjColor(t.subject)}"></span>
        <div class="grow"><b>${esc(subjName(t.subject))}</b><div class="small muted">${esc(t.kind || "számonkérés")}${t.topic ? " · " + esc(t.topic) : ""}${t.shared ? ` · 👥 ${esc(sharedLabel(t.shared))}${t.shared.author && !t.shared.mine ? `, felírta: ${esc(t.shared.author)}` : ""}` : ""}</div></div><span class="chip warn">${relDay(t.date)}</span>
        ${aiOn ? `<button class="btn sm ai-btn" data-ait="${i}" title="Kimásol egy felkészülést segítő promptot, amit beilleszthetsz egy AI-ba">🤖 Prompt</button>` : ""}</div>`).join("")}</div>` : `<div class="empty">Nincs bejelentett számonkérés</div>`}</div></div>`;
  root.querySelectorAll("#tabs button").forEach((b) => (b.onclick = () => { tab = b.dataset.t; render(root); }));
  root.querySelectorAll("[data-ai]").forEach((b) => (b.onclick = async () => {
    const h = all.find((x) => String(x.id) === b.dataset.ai);
    if (!h) return;
    toast((await copyText(aiPrompt(h))) ? "Prompt kimásolva, illeszd be az AI-ba 🤖" : "Nem sikerült másolni");
  }));
  root.querySelectorAll("[data-ait]").forEach((b) => (b.onclick = async () => {
    const t = ts[+b.dataset.ait];
    if (t) toast((await copyText(testPrompt(t))) ? "Prompt kimásolva, illeszd be az AI-ba 🤖" : "Nem sikerült másolni");
  }));
  root.querySelectorAll(".chk").forEach((c) => (c.onchange = () => {
    const s = doneSet(); c.checked ? s.add(c.dataset.id) : s.delete(c.dataset.id);
    localStorage.setItem(key(), JSON.stringify([...s])); render(root);
  }));
}
