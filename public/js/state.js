// Közös állapot: beállítások, adatok, névfeloldás.
import { get, put } from "./api.js";
import * as U from "./util.js";

export const S = {
  user: null,
  prefs: {},
  raw: {},        // nyers válaszok: { jegyek: {data, meta}, ... }
  errors: {},
  weekCache: {},  // órarend hetek
  site: {},       // az egész oldal beállításai (közlemény, karbantartás, …), a fejlesztői oldalon szerkeszthetők
  shared: { items: [], membership: null }, // osztálynak / csoportnak közösen felírt házik és dolgozatok, és a tagság
};

// Színtémák: [név, sötét előnézet háttér + kártya, világos előnézet háttér + kártya, hozzá illő kiemelő szín].
// A valódi színek a CSS-ben vannak (html[data-palette]); a kiemelő szín független a témától, szabadon párosítható.
export const PALETTES = {
  desk: ["Íróasztal", "#221a15", "#3a2e26", "#e5e9f6", "#d3d9ee", "#ffe14d"],
  ocean: ["Óceán", "#0f1a24", "#1f3140", "#dfedf5", "#cadfea", "#5cc8ff"],
  forest: ["Erdő", "#141c16", "#26342b", "#e3ecdf", "#d0dfcc", "#45e3a0"],
  grape: ["Szőlő", "#1b1626", "#302841", "#e9e4f4", "#ddd4ee", "#b79cff"],
  rose: ["Rózsa", "#241519", "#3d262d", "#f5e4e8", "#efd3da", "#ff5fa2"],
  slate: ["Grafit", "#1a1b1e", "#2e3035", "#e9ebee", "#d8dbe0", "#ff9f43"],
  midnight: ["Éjfél", "#10122a", "#22264d", "#e3e6fa", "#d5d9f4", "#8a7dff"],
  sunset: ["Naplemente", "#26160f", "#42291e", "#f8e5d9", "#f1d5c4", "#ff7a59"],
  teal: ["Menta", "#0f1f1e", "#1f3836", "#dff0ed", "#c9e3df", "#00d1c1"],
  sand: ["Homok", "#1f1c14", "#353025", "#f1ebdb", "#e6dcc4", "#e8c468"],
  ice: ["Jég", "#1c2230", "#2e384c", "#e3e9f1", "#d3dce8", "#88c0d0"],
  neon: ["Neon", "#140d1f", "#2a1c42", "#f0e2f9", "#e5d0f2", "#ff3df0"],
};

export const subjName = (n) => S.prefs.subjectNames?.[n] || n;
export const teacherName = (n) => (n ? S.prefs.teacherNames?.[n] || n : "");
export const shownName = () => S.prefs.nickname || S.prefs.displayName || S.raw.tanulo?.data?.Nev?.split(" ").slice(-1)[0] || "Diák";

// Jótanuló mód: minden számértékű jegy ötösként jelenik meg (csak a kijelzőn, a KRÉTA-ban nem változik).
export const grades = () => {
  const gs = U.normGrades(S.raw.jegyek?.data);
  return S.prefs.goodStudent ? gs.map((g) => (g.value != null ? { ...g, value: 5 } : g)) : gs;
};
export const numericGrades = () => grades().filter((g) => g.value != null && !g.isTerm && !S.prefs.hiddenSubjects?.includes(g.subject));
export const termGrades = () => grades().filter((g) => g.isTerm);
export const lessons = () => fillTestLessons(U.normLessons(S.raw.orarend?.data), U.mondayOf(new Date()));
export const absences = () => U.normAbs(S.raw.mulasztasok?.data);
// Iskola, név, osztály, csoportok a kezdőlap fejlécéhez. Az adatlapon nincs osztály: az órarend OsztalyCsoport
// neveiből jön (a leggyakoribb „11.I”-szerű név az osztály, a többi a csoport; az eseti, egyszeri csoport kimarad).
const CLASS_RE = /^\d{1,2}\.\s?[A-Za-zÁ-Űá-ű]{1,3}$/;
export function profile() {
  const t = S.raw.tanulo?.data || {};
  const cnt = new Map();
  (S.raw.orarend?.data || []).forEach((l) => { const n = l.OsztalyCsoport?.Nev?.trim(); if (n) cnt.set(n, (cnt.get(n) || 0) + 1); });
  const names = [...cnt].sort((a, b) => b[1] - a[1]);
  const cls = names.find(([n]) => CLASS_RE.test(n))?.[0] || "";
  let groups = names.filter(([n]) => n !== cls);
  if (groups.some(([, c]) => c > 1)) groups = groups.filter(([, c]) => c > 1);
  const m = S.shared.membership; // a szerver ugyanígy számolja (teszt fióknál kézzel is megadható): ha megvan, az számít
  if (m) return { school: t.Intezmeny?.TeljesNev || t.IntezmenyNev || "", name: t.Nev || "", cls: m.cls || "", groups: m.groups || [] };
  return { school: t.Intezmeny?.TeljesNev || t.IntezmenyNev || "", name: t.Nev || "", cls, groups: groups.map(([n]) => n) };
}
// A KRÉTA-s adatokhoz hozzávesszük a Tervezőben felvett saját házikat és dolgozatokat (own: true).
const day = (s) => new Date(s + "T00:00");
// a közösen felírtak: shared = {scope, target, author, mine, canDelete, sid}
const sharedMeta = (i) => ({ scope: i.scope, target: i.target, author: i.author, mine: i.mine, canDelete: i.canDelete, sid: i.id });
export const sharedLabel = (sh) => (sh.scope === "class" ? `osztály: ${sh.target}` : `csoport: ${sh.target}`);
export const homework = () => [
  ...U.normHw(S.raw.hazi?.data),
  ...(S.prefs.myHomework || []).map((h) => ({ id: "own_" + h.id, subject: h.subject, teacher: "", text: h.text, given: day(h.date), due: day(h.date), done: !!h.done, own: true })),
  ...S.shared.items.filter((i) => i.kind === "hw").map((i) => ({ id: "sh_" + i.id, subject: i.subject, teacher: "", text: i.text, given: new Date(i.created * 1000), due: day(i.date), done: false, shared: sharedMeta(i) })),
].sort((a, b) => a.due - b.due);
export const tests = () => [
  ...U.normTests(S.raw.szamonkeres?.data),
  ...(S.prefs.myTests || []).map((t) => ({ id: "own_" + t.id, subject: t.subject, teacher: "", topic: t.topic, kind: "saját dolgozat", date: day(t.date), own: true })),
  ...S.shared.items.filter((i) => i.kind === "test").map((i) => ({ id: "sh_" + i.id, subject: i.subject, teacher: "", topic: i.text, kind: "felírt dolgozat", date: day(i.date), shared: sharedMeta(i) })),
].sort((a, b) => a.date - b.date);
export const notes = () => U.normNotes(S.raw.feljegyzesek?.data);

// Developer mód: a tanítási napokat (h–p), ahol nincs óra, véletlen (stabil, napra szóló) tesztórákkal tölti fel.
function testPool(ls) {
  const s = new Set(ls.map((l) => l.subject));
  U.normGrades(S.raw.jegyek?.data).forEach((g) => s.add(g.subject));
  U.normHw(S.raw.hazi?.data).forEach((h) => s.add(h.subject));
  U.normTests(S.raw.szamonkeres?.data).forEach((t) => s.add(t.subject));
  const pool = [...s].filter((x) => x && x !== "Egyéb");
  return pool.length >= 3 ? pool : ["Matematika", "Magyar nyelv és irodalom", "Történelem", "Angol nyelv", "Fizika", "Testnevelés"];
}
function seeded(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) { h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  return () => { h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return ((h ^= h >>> 16) >>> 0) / 4294967296; };
}
export function fillTestLessons(ls, monday) {
  if (!S.prefs.devMode || !S.prefs.devFillTimetable) return ls;
  const pool = testPool(ls), out = [...ls];
  for (let i = 0; i < 5; i++) {
    const d = U.addDays(monday, i);
    if (ls.some((l) => U.sameDay(l.start, d))) continue;
    const rnd = seeded(U.iso(d)), left = [...pool], n = Math.min(left.length, 5 + Math.floor(rnd() * 3));
    for (let k = 0; k < n; k++) {
      const subject = left.splice(Math.floor(rnd() * left.length), 1)[0];
      const start = new Date(d); start.setHours(8, 55 * k, 0, 0);
      out.push({ id: "test_" + U.iso(d) + k, start, end: new Date(start.getTime() + 45 * 60000), subject, name: subject, teacher: "", sub: "", room: "T" + (10 + k), nr: k + 1, off: false, topic: "", test: false, hw: false, fake: true });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

export const avgOf = (arr) => U.avg(arr, S.prefs.weighted !== false);

export function bySubject() {
  const m = new Map();
  for (const g of numericGrades()) {
    if (!m.has(g.subject)) m.set(g.subject, []);
    m.get(g.subject).push(g);
  }
  return [...m.entries()].map(([subject, list]) => ({ subject, list, avg: avgOf(list) })).sort((a, b) => subjName(a.subject).localeCompare(subjName(b.subject), "hu"));
}

export function allSubjects() {
  const s = new Set();
  grades().forEach((g) => s.add(g.subject));
  lessons().forEach((l) => s.add(l.subject));
  absences().forEach((a) => s.add(a.subject));
  homework().forEach((h) => s.add(h.subject));
  tests().forEach((t) => s.add(t.subject));
  return [...s].filter(Boolean).sort((a, b) => a.localeCompare(b, "hu"));
}
export function allTeachers() {
  const s = new Set();
  grades().forEach((g) => g.teacher && s.add(g.teacher));
  lessons().forEach((l) => { l.teacher && s.add(l.teacher); l.sub && s.add(l.sub); });
  absences().forEach((a) => a.teacher && s.add(a.teacher));
  homework().forEach((h) => h.teacher && s.add(h.teacher));
  tests().forEach((t) => t.teacher && s.add(t.teacher));
  notes().forEach((n) => n.teacher && s.add(n.teacher));
  return [...s].sort((a, b) => a.localeCompare(b, "hu"));
}

// ---------- azonnali indulás: mentett állapot ezen az eszközön ----------
// A legutóbbi adatok, beállítások és oldalbeállítások, hogy a következő megnyitáskor hálózat nélkül, rögtön
// kirajzolódjon a felület. Csak hosszú belépésnél (legalább 3 napig érvényes), hogy közös gépen ne maradjon itt adat;
// kilépéskor, lejárt belépésnél és fiókváltáskor törlődik.
const SNAP_KEY = "kp_snap_v1";
export function readSnap() {
  try {
    const s = JSON.parse(localStorage.getItem(SNAP_KEY) || "null");
    if (!s || !s.me || (s.exp && s.exp * 1000 < Date.now())) return null;
    return s;
  } catch { return null; }
}
export function saveSnap() {
  const u = S.user, exp = u?.session?.expires || null;
  if (!u || !Object.keys(S.raw).length || (exp && exp * 1000 - Date.now() < 3 * 864e5)) return clearSnap();
  try {
    const raw = Object.fromEntries(Object.entries(S.raw).filter(([, v]) => v && !v.error));
    localStorage.setItem(SNAP_KEY, JSON.stringify({ me: u, exp, site: S.site, prefs: S.prefs, raw, shared: S.shared, at: Date.now() }));
  } catch { clearSnap(); } // betelt a tárhely: inkább nincs mentett állapot
}
export function clearSnap() { try { localStorage.removeItem(SNAP_KEY); } catch {} }

// ---------- beállítások ----------
let timer, rev = 0;
export function savePrefs(patch, { silent = true } = {}) {
  Object.assign(S.prefs, patch);
  applyPrefs();
  const my = ++rev;
  clearTimeout(timer);
  timer = setTimeout(async () => {
    try {
      const saved = await put("/api/prefs", S.prefs);
      if (my === rev) S.prefs = saved; // ha közben újabb változás jött, a régi válasz nem írhatja felül (az újat a saját mentése küldi)
      saveSnap();
      if (!silent) U.toast("Mentve");
    } catch (e) { U.toast("Mentés sikertelen: " + e.message); }
  }, 450);
}

export function applyPrefs() {
  const p = S.prefs, root = document.documentElement;
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  root.dataset.theme = p.theme === "auto" ? (dark ? "dark" : "light") : p.theme || "dark";
  root.dataset.palette = PALETTES[p.palette] ? p.palette : "desk";
  root.dataset.bg = p.bgStyle || "flat";
  root.dataset.cards = p.cardStyle || "fill";
  root.dataset.density = p.density || "normal";
  root.style.setProperty("--accent", p.accent || "#ffe14d");
  root.style.setProperty("--on-accent", U.isLight(p.accent || "#ffe14d") ? "#1d1510" : "#ffffff"); // olvasható szöveg a kiemelő színen
  root.style.setProperty("--fs", p.fontScale || 1);
  root.style.setProperty("--radius", (p.radius ?? 16) + "px");
  document.getElementById("user-css").textContent = p.customCss || "";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", getComputedStyle(root).getPropertyValue("--bg").trim()); // böngészősáv színe
}

export async function loadSite() {
  try { S.site = await get("/api/site"); } catch {}
}

// p: ha már megvan (az /api/auth/me válaszában jön), nem kell külön kérés
export async function loadPrefs(p) {
  S.prefs = p || await get("/api/prefs");
  applyPrefs();
}

// ---------- adatok ----------
export const LABELS = { shared: "közös házi/dolgozat", tanulo: "adatlap", jegyek: "jegyek", orarend: "órarend", mulasztasok: "hiányzások", hazi: "házi", szamonkeres: "számonkérések", feljegyzesek: "feljegyzések" };

// r.changed: azok az adatfajták, amelyek tartalma tényleg megváltozott az előző betöltéshez képest (első betöltéskor üres)
export async function loadShared() {
  try { S.shared = await get("/api/shared"); } catch {}
  return S.shared;
}

export async function loadBundle(force = false) {
  const before = JSON.stringify(S.shared.items);
  const [r] = await Promise.all([get("/api/data/bundle" + (force ? "?force=1" : "")), loadShared()]);
  const first = !Object.keys(S.raw).length;
  S.errors = {}; r.changed = [];
  for (const [k, v] of Object.entries(r.items)) {
    if (v.error) { S.errors[k] = v.error; continue; }
    if (!first && JSON.stringify(S.raw[k]?.data) !== JSON.stringify(v.data)) r.changed.push(k);
    S.raw[k] = v;
  }
  if (!first && JSON.stringify(S.shared.items) !== before) r.changed.push("shared");
  return r;
}

// skipLocal: a böngésző saját tárát kihagyjuk, de a szerver gyorsítótára (és a KRÉTA-kímélés) marad
export async function loadWeek(monday, force = false, skipLocal = false) {
  const key = U.iso(monday);
  if (!force && !skipLocal && S.weekCache[key]) return S.weekCache[key];
  const r = await get(`/api/data/orarend?datumTol=${key}&datumIg=${U.iso(U.addDays(monday, 6))}${force ? "&force=1" : ""}`);
  S.weekCache[key] = r;
  return r;
}

export function freshest() {
  // az adatlapot a frissítés nem kéri le újra (ritkán változik), ezért az nem számít bele
  const ts = Object.entries(S.raw).filter(([k]) => k !== "tanulo").map(([, r]) => r.meta?.fetchedAt).filter(Boolean);
  return ts.length ? Math.min(...ts) : null;
}
