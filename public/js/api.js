import { VERSION } from "./version.js"; // a szerver adja; a fejlesztői oldal ebből látja, ki fut még régi felületen

export async function api(method, path, body) {
  const opt = { method, headers: { "X-KP": "1", "X-KP-V": VERSION }, credentials: "same-origin" };
  if (body !== undefined) {
    opt.headers["Content-Type"] = "application/json";
    opt.body = JSON.stringify(body);
  }
  let r;
  try {
    r = await fetch(path, opt);
  } catch {
    throw Object.assign(new Error("Nincs kapcsolat a szerverrel"), { code: "net" });
  }
  let j = {};
  try { j = await r.json(); } catch {}
  if (!r.ok) {
    const err = Object.assign(new Error(j.error || `Hiba (${r.status})`), { status: r.status, code: j.code, detail: j.detail, hint: j.hint });
    // csak a saját belépés (süti) érvénytelensége léptet ki; a KRÉTA-kapcsolat hibája soha
    if (r.status === 401 && j.code === "auth") window.dispatchEvent(new CustomEvent("kp:auth", { detail: j.code }));
    if (r.status === 503 && j.code === "maintenance") window.dispatchEvent(new CustomEvent("kp:maintenance", { detail: j.error }));
    throw err;
  }
  return j;
}
export const get = (p) => api("GET", p);
export const post = (p, b = {}) => api("POST", p, b);
export const put = (p, b) => api("PUT", p, b);
export const del = (p) => api("DELETE", p);
