"""KRÉTA kliens: belépés (OAuth2 + PKCE), tokenkezelés, udvarias lekérdezés gyorsítótárral.

Alapelvek, hogy a KRÉTA szervere felé minél kevesebb és egyenletes forgalom menjen:
  * minden válasz gyorsítótárba kerül (TTL adatfajtánként),
  * a "Frissítés" gomb és az oldal percenkénti automatikus frissítése együtt is csak percenként hív,
  * felhasználónként soros hívások, köztük minimális szünettel (+ kis véletlen eltérés),
  * 429/403 után cooldown: addig csak a tárolt adatot szolgáljuk ki,
  * a token megújítása csak lejáratkor történik, a jelszót soha nem tároljuk,
  * a tokenek a munkamenet titkosított sütijében vannak, nem az adatbázisban.
"""
import base64
import hashlib
import http.cookiejar
import json
import random
import re
import secrets
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
from urllib.parse import parse_qs, quote, urlencode, urljoin, urlparse

import requests
import requests.adapters
from flask import g

from . import config as C
from . import db, demo, metrics, perf, security, site


class KretaError(Exception):
    def __init__(self, msg, status=502, code="kreta", detail=None):
        super().__init__(msg)
        self.msg, self.status, self.code, self.detail = msg, status, code, detail


# ---------- PKCE ----------
def b64url(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def new_pkce():
    verifier = b64url(secrets.token_bytes(48))
    challenge = b64url(hashlib.sha256(verifier.encode()).digest())
    return verifier, challenge, b64url(secrets.token_bytes(12))


def authorize_url(challenge, state):
    return (
        f"{C.AUTHORIZE}?response_type=code&client_id={C.CLIENT_ID}"
        f"&redirect_uri={quote(C.REDIRECT_URI, safe='')}&scope={quote(C.SCOPE)}"
        f"&code_challenge={challenge}&code_challenge_method=S256&state={state}&prompt=login"
    )


def jwt_claims(token):
    try:
        p = token.split(".")[1]
        return json.loads(base64.urlsafe_b64decode(p + "=" * (-len(p) % 4)))
    except Exception:
        return {}


# ---------- a KRÉTA belépő oldalának kitöltése ----------
class FormParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.forms, self.cur = [], None

    def handle_starttag(self, tag, attrs):
        d = dict(attrs)
        if tag == "form":
            self.cur = {"action": d.get("action", ""), "fields": {}}
            self.forms.append(self.cur)
        elif tag in ("input", "select") and self.cur is not None and d.get("name"):
            self.cur["fields"][d["name"]] = d.get("value") or ""

    def handle_endtag(self, tag):
        if tag == "form":
            self.cur = None


def _follow(s, url, trace, method="GET", data=None):
    for _ in range(12):
        r = s.request(method, url, data=data, allow_redirects=False, timeout=20)
        trace.append(f"{method} {urlparse(url).netloc}{urlparse(url).path} -> {r.status_code}")
        loc = r.headers.get("Location")
        if loc:
            loc = urljoin(url, loc)
            code = (parse_qs(urlparse(loc).query).get("code") or [None])[0]
            if code:
                return r, code
            url, method, data = loc, "GET", None
            continue
        return r, None
    return None, None


def scripted_login(user, pw, inst):
    """Visszaad: (code, verifier, nyom, hiba)."""
    verifier, challenge, state = new_pkce()
    s = requests.Session()
    s.headers["User-Agent"] = C.BROWSER_UA
    trace = []
    try:
        r, code = _follow(s, authorize_url(challenge, state), trace)
        if code:
            return code, verifier, trace, None
        if r is None:
            return None, verifier, trace, "Túl sok átirányítás"
        forms = FormParser()
        forms.feed(r.text)
        form = next((f for f in forms.forms if any(re.search("pass", k, re.I) for k in f["fields"])), None)
        if not form:
            return None, verifier, trace, "Nem találtam belépő űrlapot a KRÉTA oldalán"
        fields = dict(form["fields"])
        for k in list(fields):
            if re.fullmatch(r"user.?name|login.?name", k, re.I):
                fields[k] = user
            elif re.search("pass", k, re.I):
                fields[k] = pw
            elif re.search("institute", k, re.I):
                fields[k] = inst
        fields.setdefault("UserName", user)
        fields.setdefault("Password", pw)
        fields.setdefault("InstituteCode", inst)
        trace.append("űrlap mezői: " + ", ".join(sorted(fields)))
        post_url = urljoin(r.url, form["action"] or r.url)
        _, code = _follow(s, post_url, trace, "POST", fields)
        if code:
            return code, verifier, trace, None
        return None, verifier, trace, "Hibás név, jelszó vagy iskolakód, vagy a KRÉTA captchát kér"
    except requests.RequestException as e:
        return None, verifier, trace, f"Hálózati hiba: {e}"


def exchange_code(code, verifier):
    r = requests.post(
        f"{C.IDP}/connect/token",
        headers={"User-Agent": C.UA},
        data={
            "grant_type": "authorization_code",
            "code": code,
            "code_verifier": verifier,
            "redirect_uri": C.REDIRECT_URI,
            "client_id": C.CLIENT_ID,
        },
        timeout=20,
    )
    try:
        j = r.json()
    except ValueError:
        j = {}
    return r, j


def login_with_password(user, pw, inst):
    """Teljes belépés. Visszaad: token-JSON. Hibánál KretaError."""
    code, verifier, trace, err = scripted_login(user, pw, inst)
    if code:
        try:
            r, j = exchange_code(code, verifier)
            if r.ok and "access_token" in j:
                return j
            print(f"[KRÉTA] kódbeváltás: {r.status_code} {str(j)[:300]}")
            err = f"A kód beváltása nem sikerült ({r.status_code})"
        except requests.RequestException as e:
            err = f"Hálózati hiba: {e}"
    print("[KRÉTA] belépés nyoma:\n  " + "\n  ".join(trace) + f"\n  hiba: {err}")

    # tartalék: a régi közvetlen jelszavas módszer
    t0 = time.time()
    try:
        r = requests.post(
            f"{C.IDP}/connect/token",
            headers={"User-Agent": C.UA},
            data={"userName": user, "password": pw, "institute_code": inst, "grant_type": "password", "client_id": C.CLIENT_ID},
            timeout=15,
        )
        j = r.json() if r.content else {}
        if r.ok and "access_token" in j:
            return j
    except (requests.RequestException, ValueError):
        pass
    raise KretaError("Sikertelen belépés. Ellenőrizd a nevet, jelszót és az iskolakódot.", 401, "login", err)


# ---------- felhasználók és tokenek ----------
class ClosedError(Exception):
    """Új fiók most nem hozható létre (a fejlesztői oldalon kikapcsolva)."""


def _uname(username):
    """A KRÉTA-felhasználónév (diákoknál általában az oktatási azonosító) nem kerül az adatbázisba, csak a titkos lenyomata:
    a fejlesztői oldalon így is rá lehet keresni a pontos névre."""
    return security.lookup_hash(username) if isinstance(username, str) and username.strip() else None


def hide_usernames():
    """Indításkor: a korábban nyíltan eltárolt felhasználónevek helyére a lenyomatuk kerül."""
    rows = db.all_("SELECT id, username FROM users WHERE username IS NOT NULL")
    for r in rows:
        db.run("UPDATE users SET uname_hash=?, username=NULL WHERE id=? AND username=?", (_uname(r["username"]), r["id"], r["username"]))
    if rows:
        print(f"[adatvédelem] {len(rows)} felhasználónév helyére a lenyomata került")


def save_user(inst, username, j):
    """A fiók felvétele vagy frissítése. A tokenek nem ide kerülnek, hanem a munkamenet sütijébe.
    Ha az új fiókok fogadása ki van kapcsolva, új fióknál ClosedError."""
    claims = jwt_claims(j["access_token"])
    inst = claims.get("kreta:institute_code") or inst  # a kulcs képzése ugyanaz, mint eddig (a meglévő fiókok kulcsa ne változzon)
    sub = claims.get("sub") or (username or "").lower()
    # A fiók kulcsa egyértelműen egy diákot jelöljön: üres azonosítóval („iskola:”) vagy ismeretlen iskolával („?:…”)
    # több diák ugyanabba a fiókba kerülne (egymás adataival, beállításaival, jogaival).
    if not str(sub).strip() or not str(inst or "").strip() or inst == "?":
        print(f"[KRÉTA] a tokenből nem derül ki, ki lépett be: claims={sorted(claims)}")
        raise KretaError("A KRÉTA nem adta meg, ki lépett be, ezért a belépés biztonsági okból nem folytatható. "
                         "Próbáld újra, vagy lépj be másik módon.", 502, "identity")
    ukey = f"{inst}:{sub}"
    now = time.time()
    row = db.one("SELECT id FROM users WHERE ukey=?", (ukey,))
    if row:
        uid = row["id"]
        db.run("UPDATE users SET inst=?, username=NULL, uname_hash=COALESCE(?, uname_hash), last_login=? WHERE id=?", (inst, _uname(username), now, uid))
    elif not site.get()["newAccountsEnabled"]:
        raise ClosedError()
    else:
        uid = db.insert(
            "INSERT INTO users(ukey,inst,uname_hash,created,last_login) VALUES(?,?,?,?,?)",
            (ukey, inst, _uname(username), now, now),
        )
    return uid


_locks = {}
_locks_guard = threading.Lock()
_last_call = {}
_cooldown = {}
# Megújításkor a KRÉTA új megújító tokent adhat, és a régi érvénytelen lesz. Ha egy másik kérés még a régi sütivel jön
# (párhuzamos kérés, vagy elveszett a válasz az új sütivel), itt találja meg az újat. Csak a memóriában, egy napig.
_renewed = {}  # sha256(régi megújító token) -> az új token-mezők (security.token_fields)
RENEWED_TTL = 24 * 3600


def _lock(uid):
    with _locks_guard:
        return _locks.setdefault(uid, threading.RLock())


def _adopt(sess):
    """Ha ezt a megújító tokent közben egy másik kérés már lecserélte, átvesszük az újabbat."""
    while sess.get("rt"):
        newer = _renewed.get(_rt_hash(sess["rt"]))
        if not newer or newer["ax"] <= sess.get("ax", 0):
            return
        sess.update(newer)
        security.session_changed()


# A KRÉTA által elutasított (lejárt / lecserélt) megújító tokenek (sha256 -> mikor): ezekkel nem kérdezzük újra a KRÉTA-t
_dead = {}
DEAD_TTL = 6 * 3600
NO_KRETA = "Most nincs kapcsolat a KRÉTA-val, ez az adat még nincs letöltve"


def _rt_hash(rt):
    return hashlib.sha256(rt.encode()).hexdigest()


def _lost():
    """A KRÉTA-token nem használható: a kérés a tárolt adattal folytatódik (nem léptetünk ki, a sütit sem írjuk át,
    hogy egy közben megújított token a böngészőben ne vesszen el)."""
    g.kreta_lost = True
    return KretaError(NO_KRETA, 409, "nokreta")


def _token_call(rt):
    """Egy megújítás a KRÉTA-nál. Visszaad: a token-válasz (dict), vagy None, ha a KRÉTA véglegesen elutasította
    a megújító tokent (invalid_grant). Átmeneti hibánál KretaError (net) – ilyenkor a token megmarad."""
    t0 = time.time()
    try:
        r = requests.post(
            f"{C.IDP}/connect/token",
            headers={"User-Agent": C.UA},
            data={"grant_type": "refresh_token", "refresh_token": rt, "client_id": C.CLIENT_ID},
            timeout=15,
        )
    except requests.RequestException as e:
        metrics.record([("token", "enet", 0)])
        raise KretaError("A KRÉTA nem elérhető", 502, "net", str(e))
    try:
        j = r.json() if r.content else {}
    except ValueError:
        j = {}
    ms = (time.time() - t0) * 1000
    good = r.ok and isinstance(j, dict) and "access_token" in j
    metrics.record([("token", "ok" if good else "e401" if r.status_code in (400, 401) else metrics.kind_of(r)[0], ms)])
    if good:
        return j
    print(f"[KRÉTA] token megújítás: {r.status_code} {str(j)[:200]}")
    if r.status_code in (400, 401):  # a KRÉTA nem fogadja el ezt a tokent (bármi is a hiba szövege): ne kérdezzük újra
        _dead[_rt_hash(rt)] = time.time()
        return None
    raise KretaError("A KRÉTA ideiglenesen nem elérhető", 502, "net")  # 5xx, 429, hibás válasz: a token megmarad


def _stored_rt(sess):
    """E-mailes kulccsal (wk) a fiókhoz mentett megújító token. Egy másik eszköz megújíthatta, akkor ez az újabb."""
    if not sess.get("wk"):
        return None
    row = db.one("SELECT rt_wrap FROM users WHERE id=?", (sess["u"],))
    return security.unwrap(row["rt_wrap"], sess["wk"]) if row and row["rt_wrap"] else None


def _refresh(sess):
    rt = sess.get("rt")
    if not rt:
        raise _lost()
    tried, asked, j = set(), set(), None
    # sorban: a süti tokenje; ha azt a KRÉTA már nem fogadja el, a fiókhoz mentett (egy másik eszközön megújított) példány.
    # Ha a KRÉTA épp most utasította el, és a mentett is ugyanaz, lehet, hogy egy másik eszköz épp most újítja meg:
    # egy pillanat múlva még egyszer megnézzük (csak ilyenkor várunk, a már ismert lejárt tokennél nem).
    for attempt in range(3):
        cand = rt if attempt == 0 else _stored_rt(sess)
        if attempt == 2 and cand in asked:
            time.sleep(1.0)
            cand = _stored_rt(sess)
        if not cand or cand in tried:
            continue
        tried.add(cand)
        if _dead.get(_rt_hash(cand), 0) > time.time() - DEAD_TTL:
            continue
        asked.add(cand)
        j = _token_call(cand)
        if j:
            rt = cand
            break
    if not j:
        for k in [k for k, v in _dead.items() if v < time.time() - DEAD_TTL]:
            _dead.pop(k, None)
        raise _lost()
    t = security.token_fields(j)
    t.setdefault("rt", rt)
    now = time.time()
    for k in [k for k, v in _renewed.items() if v["ax"] < now - RENEWED_TTL]:
        _renewed.pop(k, None)
    for old in tried | {sess["rt"]}:
        if old != t["rt"]:
            _renewed[_rt_hash(old)] = t
    sess.update(t)
    security.session_changed()
    if sess.get("wk"):  # e-mailes belépéshez: a titkosított példány is az új token legyen
        row = db.one("SELECT wrap_salt FROM users WHERE id=?", (sess["u"],))
        if row and row["wrap_salt"] and _stored_rt(sess) != t["rt"]:
            security.store_wrapped(sess["u"], t["rt"], sess["wk"], row["wrap_salt"])
    return t["at"]


def _access(force_refresh=False):
    """Hozzáférési token a kérés munkamenetéből (sütiből); lejárt vagy kérésre megújítja."""
    sess = security.current()
    _adopt(sess)
    t = None if force_refresh else security.access_token(sess)
    return t or _refresh(sess)


# ---------- udvarias lekérdezés ----------
def cooldown_left(uid):
    """Hány mp van még hátra a 429/403 utáni szünetből (0, ha nincs szünet)."""
    return max(0.0, _cooldown.get(uid, 0) - time.time())


# A tárat egyszerre, egyetlen adatbázis-kéréssel olvassuk és írjuk: a PostgreSQL gyakran másik gépen van,
# ott minden kérés egy hálózati oda-vissza út, és egy frissítés hét adatot érint.
def _cache_get(uid, ckeys, body=True):
    """{ckey: sor} a tárban lévőkre; body=False: csak a letöltés ideje (a nagy tartalom nélkül)."""
    if not ckeys:
        return {}
    cols = "ckey, body, fetched_at" if body else "ckey, fetched_at"
    return {r["ckey"]: r for r in db.all_(f"SELECT {cols} FROM cache WHERE user_id=? AND ckey = ANY(?)", (uid, list(ckeys)))}


# Az adatlapból (Sajat/TanuloAdatlap) csak a név és az iskola kell; a többi személyes adatot el sem tároljuk:
# születési adatok, anyja neve, szülők, lakcím, telefon, e-mail, bankszámla, belső azonosítók és jogosultságok,
# az iskola rendszermoduljai és testreszabási beállításai.
PRIVATE_KEYS = ("SzuletesiNev", "SzuletesiDatum", "SzuletesiEv", "SzuletesiHonap", "SzuletesiNap", "SzuletesiHely", "AnyjaNeve",
                "Gondviselok", "Cimek", "Telefonszam", "EmailCim", "Bankszamla", "IdpUniqueId", "HozzaferesiProfil", "TanevUid")
PRIVATE_INST_KEYS = ("Rendszermodulok", "TestreszabasBeallitasok")


def scrub_tanulo(body):
    """Az adatlap szövege a fenti személyes adatok nélkül (ha nem értelmezhető JSON, változatlan)."""
    try:
        d = json.loads(body)
    except (TypeError, ValueError):
        return body
    if not isinstance(d, dict):
        return body
    for k in PRIVATE_KEYS:
        d.pop(k, None)
    if isinstance(d.get("Intezmeny"), dict):
        for k in PRIVATE_INST_KEYS:
            d["Intezmeny"].pop(k, None)
    return json.dumps(d, ensure_ascii=False, separators=(",", ":"))


def scrub_stored():
    """Indításkor: a korábban eltárolt adatlapokból is kitörli a személyes adatokat (ami már tiszta, azt nem írja újra)."""
    marks = [f'%"{k}"%' for k in PRIVATE_KEYS + PRIVATE_INST_KEYS]
    rows = db.all_("SELECT user_id, body FROM cache WHERE ckey='tanulo' AND (" + " OR ".join(["body LIKE ?"] * len(marks)) + ")", marks)
    for r in rows:
        clean = scrub_tanulo(r["body"])
        if clean != r["body"]:
            db.run("UPDATE cache SET body=? WHERE user_id=? AND ckey='tanulo' AND body=?", (clean, r["user_id"], r["body"]))
    if rows:
        print(f"[adatvédelem] {len(rows)} tárolt adatlapból törölve a személyes adatok")


def _cache_put(uid, items):
    """items: {ckey: body}. Visszaad: {ckey: sor}, ahogy eltároltuk. Az adatlap a személyes adatok nélkül kerül be."""
    if not items:
        return {}
    items = {k: scrub_tanulo(v) if k == "tanulo" else v for k, v in items.items()}
    now = time.time()
    args = [x for ckey, body in items.items() for x in (uid, ckey, body, now)]
    db.run("INSERT INTO cache(user_id,ckey,body,fetched_at) VALUES " + ",".join(["(?,?,?,?)"] * len(items)) +
           " ON CONFLICT(user_id,ckey) DO UPDATE SET body=excluded.body, fetched_at=excluded.fetched_at", args)
    return {ckey: {"body": body, "fetched_at": now} for ckey, body in items.items()}


def _wrap(row, stale=False, cached=True):
    return {"data": json.loads(row["body"]), "meta": {"fetchedAt": row["fetched_at"], "stale": stale, "cached": cached}}


# Egy közös HTTP-kapcsolatkészlet a KRÉTA-lekérdezésekhez: a kapcsolatok (TCP + TLS) újrahasznosulnak,
# így nem kell minden kérésnél új kézfogás. Sütiket NEM tárol (különben a felhasználók között átszivároghatnának).
_http = requests.Session()
_http.cookies.set_policy(http.cookiejar.DefaultCookiePolicy(allowed_domains=[]))
_http.mount("https://", requests.adapters.HTTPAdapter(pool_connections=64, pool_maxsize=32))


def _get_all(jobs, token):
    """A kéréseket párhuzamosan küldi (legfeljebb C.PARALLEL egyszerre, kicsit széthúzva az indulást).
    Visszaad: válasz vagy requests-kivétel, a jobs sorrendjében. Itt nincs Flask-kontextus és adatbázis."""
    def one(i, job):
        if i:
            time.sleep(min(i, C.PARALLEL - 1) * C.STAGGER)
        try:
            return _http.get(job["url"], params=job["params"], timeout=15,
                             headers={"Authorization": f"Bearer {token}", "User-Agent": C.UA})
        except requests.RequestException as e:
            return e
    if len(jobs) == 1 or C.PARALLEL <= 1:
        return [one(0, j) for j in jobs]
    with ThreadPoolExecutor(max_workers=min(C.PARALLEL, len(jobs))) as ex:
        return list(ex.map(one, range(len(jobs)), jobs))


def fetch_many(uid, reqs):
    """Több adat egyszerre. reqs: [(kulcs, what, params, force), ...].
    Visszaad: {kulcs: {"data":..., "meta":{...}} vagy KretaError}. Kivételt nem dob: ha a KRÉTA-token nem használható,
    a tárolt adat jön (g.kreta_lost jelzi), a felhasználó belépve marad.
    A tárolt (még friss) adat azonnal jön; amit a KRÉTA-tól kell kérni, az egyetlen tokennel, párhuzamosan megy ki."""
    perf.sync()  # a fejlesztői oldalon állított tempó és gyorsítótár-idők
    out, jobs, todo = {}, [], []
    gu = g.get("_user")  # a belépett felhasználó sora (security.load_session), ha ő az: nem kell újra lekérdezni
    u = gu if gu and gu["id"] == uid else db.one("SELECT inst FROM users WHERE id=?", (uid,))
    now = time.time()
    for key, what, params, force in reqs:
        ep = C.ENDPOINTS.get(what)
        if not ep:
            out[key] = KretaError("Ismeretlen végpont", 404, "nf")
            continue
        params = {k: v for k, v in (params or {}).items() if k in ("datumTol", "datumIg")}
        if u and u["inst"] == demo.DEMO_INST:  # teszt fiók: generált adat, nincs hálózat
            out[key] = {"data": demo.data(uid, what, params), "meta": {"fetchedAt": now, "stale": False, "cached": False}}
            continue
        todo.append((key, what, params, force, ep, what + ("?" + urlencode(sorted(params.items())) if params else "")))
    cached = _cache_get(uid, [t[5] for t in todo])
    for key, what, params, force, ep, ckey in todo:
        row = cached.get(ckey)
        if row:
            age = now - row["fetched_at"]
            if age < C.CACHE_TTL.get(what, 600) and not (force and age >= C.FORCE_MIN_AGE):
                out[key] = _wrap(row)
                continue
        jobs.append({"key": key, "what": what, "params": params, "ckey": ckey, "row": row,
                     "url": f"https://{u['inst']}.e-kreta.hu/ellenorzo/V3/{ep}"})
    if not jobs:
        return out

    def stale_or(job, err):
        # KRÉTA-kapcsolat nélkül bármilyen régi tárolt adat jobb a semminél; egyéb hibánál csak a nem túl régi
        row = job["row"]
        ok = row and (err.code == "nokreta" or now - row["fetched_at"] < C.STALE_MAX)
        return _wrap(row, stale=True) if ok else err

    def fail_all(js, err):
        for j in js:
            out[j["key"]] = stale_or(j, err)
        return out

    if not security.has_kreta():  # e-mailes belépés: ezen az eszközön nincs KRÉTA-token, csak a tárolt adat látszik
        return fail_all(jobs, _lost())
    if _cooldown.get(uid, 0) > now:
        return fail_all(jobs, KretaError("A KRÉTA lassít minket, próbáld később", 429, "cooldown"))

    with _lock(uid):
        # amíg vártunk a zárra, más szál már frissíthette
        pending, newer = [], []
        times = _cache_get(uid, [j["ckey"] for j in jobs], body=False)
        for j in jobs:
            t2 = times.get(j["ckey"])
            if t2 and t2["fetched_at"] > (j["row"]["fetched_at"] if j["row"] else 0):
                newer.append(j)
            else:
                pending.append(j)
        if newer:  # ritka: a tartalmat csak ezekhez olvassuk be
            rows = _cache_get(uid, [j["ckey"] for j in newer])
            for j in newer:
                out[j["key"]] = _wrap(rows[j["ckey"]])
        if not pending:
            return out
        # két egymás utáni KÖTEG között továbbra is van szünet (a kötegen belül a kérések párhuzamosak)
        wait = _last_call.get(uid, 0) + C.MIN_GAP + random.uniform(0, 0.15) - time.time()
        if wait > 0:
            time.sleep(wait)
        seen = []  # minden KRÉTA-válasz (az újrapróbáltak is) az állapotfigyelőhöz
        try:
            resps = _get_all(pending, _access())
            seen += zip(pending, resps)
            codes = [getattr(r, "status_code", 0) for r in resps]
            # Csak akkor a token a hibás, ha MINDEN válaszolt kérés 401: ilyenkor egyszer megújítjuk és újrapróbáljuk.
            # Ha más kérések sikerültek, a token jó, az a 401 csak az adott adat hibája (nem újítunk feleslegesen).
            if 401 in codes and all(c in (0, 401) for c in codes):
                again = [i for i, c in enumerate(codes) if c == 401]
                for i, r in zip(again, _get_all([pending[i] for i in again], _access(force_refresh=True))):
                    resps[i] = r
                    seen.append((pending[i], r))
                if all(getattr(resps[i], "status_code", 0) == 401 for i in again):
                    g.kreta_lost = True  # friss tokennel is elutasít: a tárolt adat marad, nem léptetünk ki
        except KretaError as e:
            return fail_all(pending, e)
        finally:
            _last_call[uid] = time.time()
            metrics.record([(j["what"], *metrics.kind_of(r)) for j, r in seen])

    fresh = {}
    for j, r in zip(pending, resps):
        res = _result(uid, j, r, stale_or)
        if isinstance(res, str):
            fresh[j["ckey"]] = res
        else:
            out[j["key"]] = res
    saved = _cache_put(uid, fresh)
    for j in pending:
        if j["ckey"] in saved:
            out[j["key"]] = _wrap(saved[j["ckey"]], cached=False)
    return out


def _result(uid, job, r, stale_or):
    """Egy KRÉTA-válasz feldolgozása: a tárba mentendő tartalom (str), vagy hiba (ha van, a régebbi tárolt adattal)."""
    what = job["what"]
    if isinstance(r, Exception):
        print(f"[KRÉTA] {what}: hálózati hiba: {r}")
        return stale_or(job, KretaError("A KRÉTA nem elérhető", 502, "net", str(r)))
    if r.status_code in (429, 403):
        _cooldown[uid] = time.time() + C.COOLDOWN_429
        print(f"[KRÉTA] {what}: {r.status_code}, {C.COOLDOWN_429}s szünet")
        return stale_or(job, KretaError("A KRÉTA lassít minket, próbáld később", 429, "cooldown"))
    if r.status_code == 401:
        print(f"[KRÉTA] {what}: 401 {job['url']}")
        # ha a friss tokent sem fogadja el (g.kreta_lost), a régebbi tárolt adat is jó; különben csak ez az egy adat hibás
        return stale_or(job, _lost() if g.get("kreta_lost") else KretaError(f"A KRÉTA nem adta ki ezt az adatot ({what})", 502, "kreta"))
    if not r.ok:
        print(f"[KRÉTA] {what}: {r.status_code} {job['url']} -> {r.text[:300]}")
        return stale_or(job, KretaError(f"A KRÉTA {r.status_code} hibát adott ({what})", 502, "kreta", r.text[:200]))
    try:
        body = r.text or "[]"
        json.loads(body)
    except ValueError:
        return stale_or(job, KretaError("A KRÉTA érvénytelen választ adott", 502, "kreta"))
    return body


# ---------- telefonos app: saját KRÉTA-kapcsolat, a szerver csak az adatbázis ----------
_INST_RE = re.compile(r"[a-z0-9-]{2,40}")


def verify_app_token(at):
    """A telefonos app a KRÉTA-t közvetlenül éri el; a szerverhez a saját hozzáférési tokenjével azonosítja magát.
    Két KRÉTA-hívással ellenőrizzük (ha a KRÉTA elfogadja a tokent, az aláírása és így a benne lévő azonosító is valódi):
    az adatlap (a névhez) és a heti órarend (az osztályhoz és a csoportokhoz, a közös felíráshoz).
    A tokent nem tároljuk el. Visszaad: (inst, {ckey: válasz-szöveg}). Hibánál KretaError."""
    claims = jwt_claims(at) if isinstance(at, str) and at.count(".") == 2 else {}
    inst = str(claims.get("kreta:institute_code") or "").lower()
    if not (_INST_RE.fullmatch(inst) and claims.get("sub")):
        raise KretaError("Érvénytelen KRÉTA-token", 400, "token")
    if claims.get("exp") and float(claims["exp"]) < time.time():
        raise KretaError("Lejárt a KRÉTA-token, újítsd meg, és küldd újra", 401, "token")
    import datetime as dt
    mon = dt.date.today() - dt.timedelta(days=dt.date.today().weekday())
    week = {"datumTol": mon.isoformat(), "datumIg": (mon + dt.timedelta(days=6)).isoformat()}
    out = {}
    for what, params in (("tanulo", {}), ("orarend", week)):
        try:
            r = _http.get(f"https://{inst}.e-kreta.hu/ellenorzo/V3/{C.ENDPOINTS[what]}", params=params, timeout=15,
                          headers={"Authorization": f"Bearer {at}", "User-Agent": C.UA})
        except requests.RequestException as e:
            raise KretaError("A KRÉTA nem elérhető", 502, "net", str(e)) from e
        if r.status_code in (401, 403):
            raise KretaError("A KRÉTA nem fogadta el a tokent", 401, "token")
        if not r.ok:
            raise KretaError(f"A KRÉTA {r.status_code} hibát adott", 502, "kreta")
        try:
            json.loads(r.text or "null")
        except ValueError:
            raise KretaError("A KRÉTA érvénytelen választ adott", 502, "kreta") from None
        out[what + ("?" + urlencode(sorted(params.items())) if params else "")] = r.text
    return inst, out


def store_app_data(uid, bodies):
    """Az app által ellenőrzött adatlap és órarend a szerver tárába (a név és a közös felírás tagsága ebből jön)."""
    _cache_put(uid, bodies)
    try:
        nev = json.loads(bodies.get("tanulo") or "{}").get("Nev")
    except (ValueError, AttributeError):
        nev = None
    if nev:
        db.run("UPDATE users SET name=? WHERE id=?", (nev, uid))


def fetch(uid, what, params=None, force=False):
    """Egy adat. Visszaad: {"data":..., "meta":{...}}. Hibánál KretaError."""
    res = fetch_many(uid, [(what, what, params, force)])[what]
    if isinstance(res, KretaError):
        raise res
    return res
