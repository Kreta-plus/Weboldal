// Rendszerértesítések az új adatokról (új jegy, házi, számonkérés, elmaradó óra, hiányzás, feljegyzés).
// A szerver nem tud a diák nevében a KRÉTA-ból lekérdezni (a belépés csak a böngészőben van), ezért az értesítést
// maga az oldal küldi a percenkénti frissítés után: amíg a Fecnify meg van nyitva, akár a háttérben is.
// Ezen az eszközön be van-e kapcsolva: localStorage (az engedély is eszközönként van); hogy miről: a beállításokban.
import { S, grades, homework, tests, notes, absences, lessons, subjName } from "./state.js";
import { fmtDate, fmtTime } from "./util.js";

// [kulcs, név, leírás, oldal]
export const KINDS = [
  ["grades", "Új jegy", "a jegy és a tantárgy", "grades"],
  ["homework", "Új házi", "a KRÉTA-ban kiadott és az osztálynak közösen felírt házik", "homework"],
  ["tests", "Bejelentett számonkérés", "dolgozat, témazáró, felelés", "homework"],
  ["lessons", "Elmaradó óra, helyettesítés", "a mai és a következő napok órái", "timetable"],
  ["absences", "Hiányzás, késés", "amikor a tanár rögzíti", "absences"],
  ["notes", "Feljegyzés", "dicséret, figyelmeztetés, üzenet", "notes"],
];
const VIEW = Object.fromEntries(KINDS.map(([k, , , v]) => [k, v]));
const DEV_KEY = "kp_notify";
const MAX_SINGLE = 3; // ennél több új elemnél egy összefoglaló értesítés megy

export const supported = () => "Notification" in window;
export const permission = () => (supported() ? Notification.permission : "unsupported");
// iPhone / iPad: csak a Főképernyőhöz adott (telepített) appban van értesítés
export const iosNeedsInstall = () => /iPhone|iPad|iPod/.test(navigator.userAgent) && !navigator.standalone && !matchMedia("(display-mode: standalone)").matches;
export const deviceOn = () => { try { return localStorage.getItem(DEV_KEY) === "1"; } catch { return false; } };
export function setDeviceOn(on) { try { on ? localStorage.setItem(DEV_KEY, "1") : localStorage.removeItem(DEV_KEY); } catch {} }
export const active = () => deviceOn() && permission() === "granted";
const wants = (k) => (S.prefs.notifyKinds || []).includes(k);

// Az értesíthető elemek most: kulcs -> {kind, title, body}. A kulcs az elem KRÉTA-azonosítója, így a jótanuló mód
// vagy egy átnevezés nem számít újnak. A saját és a magad felírta közös elemekről nem jön értesítés.
export function collect() {
  const out = new Map(), now = Date.now();
  const add = (kind, key, title, body) => key != null && out.set(kind + ":" + key, { kind, title, body });
  grades().forEach((g) => add("grades", g.id, `Új jegy: ${g.value ?? g.text ?? ""} ${subjName(g.subject)}`.replace(/\s+/g, " ").trim(),
    [g.topic, g.mode, g.weight !== 1 ? Math.round(g.weight * 100) + "%" : ""].filter(Boolean).join(" · ")));
  homework().filter((h) => !h.own && !h.shared?.mine).forEach((h) => add("homework", h.id, `Új házi: ${subjName(h.subject)}`,
    `${h.shared ? "(közös) " : ""}Határidő: ${fmtDate(h.due)}${h.text ? " · " + h.text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() : ""}`.slice(0, 180)));
  tests().filter((t) => !t.own && !t.shared?.mine && t.date >= new Date(new Date().toDateString())).forEach((t) => add("tests", t.id,
    `Számonkérés: ${subjName(t.subject)}`, [fmtDate(t.date), t.kind, t.topic].filter(Boolean).join(" · ")));
  lessons().filter((l) => !l.fake && l.end > now && (l.off || l.sub)).forEach((l) => add("lessons", `${l.id}:${l.off ? "off" : "sub:" + l.sub}`,
    l.off ? `Elmarad: ${subjName(l.subject)}` : `Helyettesítés: ${subjName(l.subject)}`, `${fmtDate(l.start)} ${fmtTime(l.start)}${l.nr ? ` (${l.nr}. óra)` : ""}${l.sub && !l.off ? " · " + l.sub : ""}`));
  absences().forEach((a) => add("absences", a.id, a.late ? `Késés: ${subjName(a.subject)}` : `Hiányzás: ${subjName(a.subject)}`,
    `${fmtDate(a.date)}${a.nr ? ` (${a.nr}. óra)` : ""}${a.late ? ` · ${a.late} perc` : ""}`));
  notes().forEach((n) => add("notes", n.id, [...new Set([n.type, n.title].filter(Boolean))].join(": ") || "Új feljegyzés", (n.text || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 180)));
  return out;
}

// prev: a frissítés előtti collect(). Az újakról értesít, ha be van kapcsolva és nem nézed éppen az oldalt
// (amikor látszik, a szokásos „Frissítve, új adat” sáv jelenik meg).
export function announce(prev) {
  if (!prev || !active() || (document.visibilityState === "visible" && document.hasFocus())) return 0;
  const fresh = [...collect()].filter(([k, it]) => !prev.has(k) && wants(it.kind));
  if (!fresh.length) return 0;
  if (fresh.length <= MAX_SINGLE) fresh.forEach(([k, it]) => show(it.title, { body: it.body, tag: k, view: VIEW[it.kind] }));
  else {
    const kinds = [...new Set(fresh.map(([, it]) => it.kind))];
    show(`${fresh.length} új értesítés`, { body: fresh.slice(0, 4).map(([, it]) => it.title).join("\n") + (fresh.length > 4 ? "\n…" : ""), tag: "summary", view: kinds.length === 1 ? VIEW[kinds[0]] : "dashboard" });
  }
  return fresh.length;
}

// Telefonon (Android Chrome) csak a service workeren át lehet értesítést küldeni; ha nincs (pl. fejlesztéskor), a sima Notification.
export async function show(title, { body = "", tag, view = "dashboard" } = {}) {
  const opts = { body, tag, data: { view }, icon: "/img/icon-192.png", badge: "/img/icon-192.png", lang: "hu" };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg?.active) return await reg.showNotification(title, opts);
  } catch {}
  const n = new Notification(title, opts);
  n.onclick = () => { window.focus(); location.hash = view; n.close(); };
}

// az értesítésre koppintva a service worker ide küldi, melyik oldalt nyissuk meg
navigator.serviceWorker?.addEventListener("message", (e) => { if (e.data?.kp === "open" && e.data.view) location.hash = e.data.view; });
