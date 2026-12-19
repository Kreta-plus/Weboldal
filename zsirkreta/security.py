"""Titkosítás, munkamenetek (titkosított sütiben vagy a telefonos app Bearer-tokenjében), e-mailes jelszó, fejlesztői jog,
belépési korlát, CSRF-védelem."""
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import time
import zlib
from functools import wraps

from cryptography.fernet import Fernet, InvalidToken
from flask import g, jsonify, request

from . import db
from .config import ADMIN_EMAILS, KEY_PATH, LOGIN_MAX_ATTEMPTS, LOGIN_WINDOW, SESSION_CHOICES, SESSION_DEFAULT

COOKIE = "kp_sid"
# Telefonos app: ugyanaz a titkosított munkamenet, de süti helyett az Authorization: Bearer <token> fejlécben jön, és ha a
# szerver megújítja (belépés, KRÉTA-token csere, lejárat csúsztatása), a válasz X-KP-Session fejlécében megy vissza az új.
# A belépő kérések a X-KP-Client: mobile fejléccel kérnek tokent süti helyett. Lásd docs/API.md.
TOKEN_HEADER = "X-KP-Session"
_fernet = None
_key_bytes = b""  # a titkos kulcs (secret.key), a lenyomatokhoz is ebből képzünk kulcsot


def _get_fernet():
    global _fernet, _key_bytes
    if _fernet is None:
        if KEY_PATH.exists():
            key = KEY_PATH.read_bytes().strip()
        else:
            key = Fernet.generate_key()
            KEY_PATH.write_bytes(key)
            try:
                os.chmod(KEY_PATH, 0o600)
            except OSError:
                pass
        _fernet, _key_bytes = Fernet(key), key
    return _fernet


def lookup_hash(value, label="uname"):
    """Titkos kulccsal képzett lenyomat (HMAC): ugyanabból a szövegből mindig ugyanaz, de vissza nem fejthető,
    és a szerver titkos kulcsa nélkül próbálgatással sem. Így pl. a felhasználónév kereshető marad, de nem tároljuk."""
    _get_fernet()
    key = hashlib.sha256(b"fecnify-lookup:" + label.encode() + b":" + _key_bytes).digest()
    return hmac.new(key, str(value).strip().lower().encode(), hashlib.sha256).hexdigest()[:32]

# ---------- az e-mailes belépés jelszava (scrypt, sóval) ----------
_SCRYPT = {"n": 2 ** 14, "r": 8, "p": 1, "dklen": 32}


def hash_pw(pw):
    salt = os.urandom(16)
    h = hashlib.scrypt(pw.encode(), salt=salt, **_SCRYPT)
    return f"scrypt${base64.b64encode(salt).decode()}${base64.b64encode(h).decode()}"


def check_pw(pw, stored):
    try:
        algo, salt, h = (stored or "").split("$")
        return algo == "scrypt" and hmac.compare_digest(hashlib.scrypt(pw.encode(), salt=base64.b64decode(salt), **_SCRYPT), base64.b64decode(h))
    except (ValueError, TypeError):
        return False


# ---------- e-mailes belépés: a KRÉTA megújító token a felhasználó jelszavával titkosítva ----------
# A kulcs a jelszóból származik (scrypt, külön sóval), a szerver nem tárolja: csak a belépett felhasználó sütijében
# van meg (wk), hogy token-megújításkor az adatbázisban lévő példányt is frissíteni lehessen.
def wrap_key(pw, salt):
    return base64.urlsafe_b64encode(hashlib.scrypt(pw.encode(), salt=salt, **_SCRYPT)).decode()


def wrap(rt, key):
    return Fernet(key.encode()).encrypt(rt.encode()).decode()


def unwrap(blob, key):
    try:
        return Fernet(key.encode()).decrypt(blob.encode()).decode()
    except (InvalidToken, ValueError):
        return None


def store_wrapped(uid, rt, key, salt_b64):
    db.run("UPDATE users SET rt_wrap=?, wrap_salt=? WHERE id=?", (wrap(rt, key), salt_b64, uid))


def new_wrap(uid, pw, rt):
    """Új kulcs a jelszóból (új sóval) és a token titkosított mentése. Visszaad: a kulcs (a sütibe kerül)."""
    salt = os.urandom(16)
    key = wrap_key(pw, salt)
    store_wrapped(uid, rt, key, base64.b64encode(salt).decode())
    return key


# nem létező címnél is lefut egy ellenőrzés, hogy a válaszidő ne árulja el, van-e ilyen fiók
DUMMY_HASH = hash_pw(secrets.token_hex(8))


# ---------- munkamenetek: minden a titkosított sütiben, a szerveren nincs tárolva ----------
# A süti tartalma Fernettel titkosított és aláírt JSON (a böngésző nem tudja se olvasni, se módosítani):
#   u: felhasználó, g: a „kilépés mindenhonnan” számláló a belépéskor, c: belépés ideje, k: választott időtartam,
#   e: lejárat (0 = soha), w: a süti utolsó kiírása; a KRÉTA-tokenek: rt (megújító), at (hozzáférési), ax (ennek lejárata).
# A tokenek megújításakor és a „soha” lejárat csúsztatásakor a kérés végén új süti megy ki (save_session).
COOKIE_MAX_AGE = 400 * 86400  # a böngészők ennél tovább nem tartanak meg sütit, a „soha” ezt csúsztatja
RENEW_AFTER = 7 * 86400       # a „soha” lejáratú süti ennyi idő után újra kiíródik
COOKIE_LIMIT = 3900           # a böngészők a kb. 4 KB-nál nagyobb sütit eldobják
_spill = {}                   # sha256(rt) -> (at, ax): ha a süti túl nagy lenne, a hozzáférési token csak a memóriában marad


def _pack(sess):
    return _get_fernet().encrypt(zlib.compress(json.dumps(sess, separators=(",", ":")).encode())).decode()


def _unpack(raw):
    try:
        sess = json.loads(zlib.decompress(_get_fernet().decrypt(raw.encode())))
    except (InvalidToken, ValueError, zlib.error):
        return None
    return sess if isinstance(sess, dict) and isinstance(sess.get("u"), int) else None


def account_tag(row):
    """A fiók ujjlenyomata a munkamenetben: a szám-azonosító mellett ez köti a munkamenetet a fiókhoz.
    Ha ugyanaz az id később egy másik fiókhoz kerül (pl. újra létrehozott vagy visszaállított adatbázis), a régi süti
    nem nyitja meg a másik diák fiókját."""
    return hashlib.sha256(f"{row['ukey']}\0{float(row['created']):.6f}".encode()).hexdigest()[:20]


def _same_account(sess, row):
    if "a" in sess:
        return hmac.compare_digest(str(sess["a"]), account_tag(row))
    # ujjlenyomat előtti munkamenet: csak akkor érvényes, ha nem régebbi a fióknál (különben egy korábbi, azonos id-jű fiókhoz
    # készült), és ilyenkor megkapja az ujjlenyomatot
    if not isinstance(sess.get("c"), (int, float)) or sess["c"] + 1 < row["created"]:
        return False
    sess["a"] = account_tag(row)
    session_changed()
    return True


def _rt_key(rt):
    return hashlib.sha256(rt.encode()).hexdigest()


def token_fields(j):
    """A KRÉTA token-válaszából a sütibe kerülő mezők. Ha nem jött új megújító token, a régi marad."""
    t = {"at": j["access_token"], "ax": int(time.time() + float(j.get("expires_in", 3000)) - 30)}
    if j.get("refresh_token"):
        t["rt"] = j["refresh_token"]
    return t


def begin_session(user_id, keep, tokens=None, kreta=False):
    """Új belépés: a válaszban kimegy a süti. keep: a SESSION_CHOICES egyik kulcsa.
    kreta=True: a diák most igazolta magát a KRÉTA-nál (kv: ennek ideje, a jelszókérés alóli kivételhez)."""
    keep = keep if keep in SESSION_CHOICES else SESSION_DEFAULT
    now = int(time.time())
    row = db.one("SELECT gen, ukey, created FROM users WHERE id=?", (user_id,))
    sess = {"u": user_id, "g": row["gen"] if row else 0, "c": now, "k": keep, "e": now + SESSION_CHOICES[keep] if SESSION_CHOICES[keep] else 0}
    if row:
        sess["a"] = account_tag(row)
    if tokens:
        sess.update(token_fields(tokens))
    if kreta or tokens:
        sess["kv"] = now
    g.sess, g.sess_dirty, g.sess_end = sess, True, False
    note_android(user_id)
    return sess


def session_changed():
    """A munkamenet (pl. a megújított KRÉTA-token) a kérés végén új sütiként megy ki."""
    g.sess_dirty = True


def end_session():
    """Kilépés: a kérés végén a süti törlődik."""
    g.sess, g.sess_end = None, True


def current():
    """A kérés munkamenete (a sütiből), a load_session után."""
    return g.get("sess")


def has_kreta(sess=None):
    sess = sess if sess is not None else current()
    return bool(sess and (sess.get("rt") or sess.get("at")))


def access_token(sess):
    """A még érvényes hozzáférési token, ha van."""
    at, ax = sess.get("at"), sess.get("ax", 0)
    if not at and sess.get("rt"):
        at, ax = _spill.get(_rt_key(sess["rt"]), (None, 0))
    return at if at and ax > time.time() else None


def drop_tokens(sess):
    for k in ("rt", "at", "ax"):
        sess.pop(k, None)
    session_changed()


def _bearer():
    """A telefonos app tokenje az Authorization fejlécből, ha van."""
    auth = request.headers.get("Authorization", "")
    return auth[7:].strip() if auth[:7].lower() == "bearer " else ""


_ANDROID_RE = re.compile(r"android/([0-9A-Za-z.\-]{1,16})")
SEEN_EVERY = 600  # az aktivitás-időpontokat legfeljebb ennyi mp-enként írjuk az adatbázisba


def android_version():
    """A telefonos app verziója, ha a kérés onnan jön (X-KP-App: android/2.6), egyébként None."""
    m = _ANDROID_RE.fullmatch(request.headers.get("X-KP-App", "").strip())
    return m.group(1) if m else None


def note_android(user_id):
    """Belépéskor: ha az androidos appból jön, feljegyzi (az első androidos használat idejét is)."""
    ver = android_version()
    if ver:
        now = time.time()
        db.run("UPDATE users SET android_first=COALESCE(android_first, ?), android_seen=?, android_ver=?, last_seen=? WHERE id=?",
               (now, now, ver, now, user_id))


def _touch(row, now):
    """Az aktivitás feljegyzése: last_seen mindenhonnan; android_seen az appból, web_seen a böngészőből
    (más, nem böngészős kliens, pl. régi vagy ismeretlen app, egyikbe sem számít)."""
    sets, args = [], []
    ver = request.headers.get("X-KP-V", "")[:16]  # a felület verziója (a fejlesztői kiadás-információhoz)
    ver = ver if ver.isalnum() else ""
    if now - (row["last_seen"] or 0) > SEEN_EVERY or (ver and ver != row.get("client_ver")):
        sets += ["last_seen=?", "client_ver=COALESCE(?, client_ver)"]
        args += [now, ver or None]
    aver = android_version()
    if aver:
        if now - (row.get("android_seen") or 0) > SEEN_EVERY or aver != row.get("android_ver") or not row.get("android_first"):
            sets += ["android_first=COALESCE(android_first, ?)", "android_seen=?", "android_ver=?"]
            args += [now, now, aver]
    elif not _bearer() and now - (row.get("web_seen") or 0) > SEEN_EVERY:
        sets.append("web_seen=?")
        args.append(now)
    if sets:
        db.run(f"UPDATE users SET {', '.join(sets)} WHERE id=?", (*args, row["id"]))


def is_mobile():
    """Telefonos app (vagy más nem böngészős kliens): a munkamenet tokenként jár, nem sütiként."""
    return bool(_bearer()) or request.headers.get("X-KP-Client", "").lower() == "mobile"


def save_session(resp):
    """A kérés végén: belépésnél, token-megújításnál vagy a lejárat csúsztatásánál kiírja, kilépésnél törli a sütit.
    Telefonos appnál süti helyett az X-KP-Session válaszfejlécben megy ki az új token (kilépéskor üresen)."""
    if is_mobile():
        return _save_token(resp)
    if g.get("sess_end"):
        resp.delete_cookie(COOKIE, path="/", httponly=True, samesite="Lax", secure=request.is_secure)
        return resp
    sess = g.get("sess")
    if not (sess and g.get("sess_dirty")):
        return resp
    now = int(time.time())
    sess["w"] = now
    raw = _pack(sess)
    if len(raw) > COOKIE_LIMIT and sess.get("rt") and sess.get("at"):
        for k in [k for k, v in _spill.items() if v[1] < now]:
            _spill.pop(k, None)
        _spill[_rt_key(sess["rt"])] = (sess["at"], sess.get("ax", 0))
        raw = _pack({k: v for k, v in sess.items() if k not in ("at", "ax")})
        print(f"[munkamenet] a süti túl nagy lenne ({len(raw)} B), a hozzáférési token csak a memóriában marad")
    resp.set_cookie(
        COOKIE, raw, max_age=max(0, sess["e"] - now) if sess["e"] else COOKIE_MAX_AGE,
        httponly=True, samesite="Lax", secure=request.is_secure, path="/",
    )
    return resp


def _save_token(resp):
    if g.get("sess_end"):
        resp.headers[TOKEN_HEADER] = ""  # kilépés: az app törölje a tárolt tokent
        return resp
    sess = g.get("sess")
    if sess and g.get("sess_dirty"):
        sess["w"] = int(time.time())
        resp.headers[TOKEN_HEADER] = _pack(sess)
        if sess.get("e"):
            resp.headers[TOKEN_HEADER + "-Expires"] = str(sess["e"])
    return resp


_NONE = object()


def load_session():
    """Beolvassa a sütiből a munkamenetet (g.sess); visszaad: user sor vagy None. Kérésenként egyszer olvas."""
    cached = g.get("_user", _NONE)
    if cached is not _NONE:
        return cached
    g._user = None
    raw = _bearer() or request.cookies.get(COOKIE)
    sess = _unpack(raw) if raw else None
    now = time.time()
    if not sess or (sess.get("e") and sess["e"] < now):
        return None
    row = db.one("SELECT * FROM users WHERE id=?", (sess["u"],))
    if not row or row["gen"] != sess.get("g", 0):  # törölt fiók, vagy „kilépés mindenhonnan” óta régi süti
        return None
    if not _same_account(sess, row):  # az id azóta egy másik fiókhoz tartozik
        g.sess_end = True  # a régi sütit / tokent töröljük
        return None
    if row["blocked"]:  # letiltott fiók (a letiltás a számlálót is lépteti, ez csak biztonsági háló)
        return None
    _touch(row, now)
    g.sess = sess
    if not sess.get("e") and now - sess.get("w", 0) > RENEW_AFTER:
        session_changed()
    g._user = row
    return row


ATTEMPTS_KEEP = 86400  # a próbálkozások (a leghosszabb korlát is legfeljebb 1 órás) ennyi idő után törlődnek
_AKEY_RE = r"^[a-z]+#[0-9a-f]{32}$"


def purge_expired():
    """A régi próbálkozások törlése, és a régi formátumú (IP-címet, felhasználónevet nyíltan tartalmazó) kulcsoké."""
    db.run("DELETE FROM attempts WHERE ts < ? OR akey !~ ?", (time.time() - ATTEMPTS_KEEP, _AKEY_RE))


def _ak(k):
    """A próbálkozás kulcsa tárolásra: a fajtája (pl. ip, em, u) olvasható marad, a többi (IP-cím, e-mail, felhasználónév)
    csak titkos lenyomatként kerül az adatbázisba."""
    kind, _, rest = str(k).partition(":")
    kind = kind.lower() if kind.isalpha() and len(kind) <= 12 else "x"
    return f"{kind}#{lookup_hash(rest, 'attempt')}"


def login_required(fn):
    @wraps(fn)
    def wrapper(*a, **kw):
        row = load_session()
        if not row:
            return jsonify(error="Nem vagy belépve", code="auth"), 401
        g.user = row
        return fn(*a, **kw)

    return wrapper


def is_admin(user):
    """Fejlesztő: fejlesztői e-mail cím, amit a fejlesztői kóddal csatoltak (mindkettő kell)."""
    return bool(user and user["admin"] and user["email"] in ADMIN_EMAILS)


def admin_required(fn):
    @wraps(fn)
    def wrapper(*a, **kw):
        row = load_session()
        if not row:
            return jsonify(error="Nem vagy belépve", code="auth"), 401
        if not is_admin(row):
            return jsonify(error="Ehhez fejlesztői fiók kell"), 403
        g.user = row
        return fn(*a, **kw)

    return wrapper


# ---------- belépési próbák korlátozása ----------
def too_many_attempts(*keys, limit=LOGIN_MAX_ATTEMPTS, window=LOGIN_WINDOW):
    since = time.time() - window
    for k in keys:
        n = db.one("SELECT COUNT(*) AS n FROM attempts WHERE akey=? AND ts>?", (_ak(k), since))["n"]
        if n >= limit:
            return True
    return False


def record_attempt(*keys):
    now = time.time()
    for k in keys:
        db.run("INSERT INTO attempts(akey,ts) VALUES(?,?)", (_ak(k), now))


def clear_attempts(*keys):
    for k in keys:
        db.run("DELETE FROM attempts WHERE akey=?", (_ak(k),))


# ---------- CSRF: csak saját oldalról jöhet módosító kérés ----------
def csrf_check():
    if request.method in ("GET", "HEAD", "OPTIONS"):
        return None
    if request.headers.get("X-KP") != "1":
        return jsonify(error="Érvénytelen kérés"), 400
    origin = request.headers.get("Origin")
    if origin and origin.split("://", 1)[-1] != request.host:
        return jsonify(error="Érvénytelen eredet"), 403
    return None


# ---------- érzékeny fiókváltoztatások: a jelenlegi jelszó kell (vagy egy friss KRÉTA-belépés) ----------
REAUTH_FRESH = 15 * 60  # ennyi ideig egy KRÉTA-belépés (vagy a telefonos app KRÉTA-ellenőrzése) kiváltja a jelszót


def reauth_error(row, d):
    """E-mail csere, jelszócsere, leválasztás, fióktörlés előtt. Visszaad: hibaválasz vagy None (mehet).
    Jelszó nélküli fióknál nincs mit kérni (a KRÉTA-belépés a bizonyíték); jelszavasnál a jelenlegi jelszó kell,
    kivéve ha a diák az elmúlt 15 percben a KRÉTA-val lépett be: így az elfelejtett jelszó is lecserélhető."""
    if not row["pw_hash"]:
        return None
    sess = current() or {}
    if time.time() - float(sess.get("kv") or 0) < REAUTH_FRESH:
        return None
    cur = d.get("current") if isinstance(d.get("current"), str) else ""
    key = f"reauth:{row['id']}"
    if too_many_attempts(key):
        return jsonify(error="Túl sok próbálkozás, várj pár percet", code="throttle"), 429
    if cur and check_pw(cur, row["pw_hash"]):
        clear_attempts(key)
        return None
    if cur:
        record_attempt(key)
    return jsonify(error="Hibás jelszó" if cur else "Ehhez add meg a jelenlegi jelszavad",
                   code="reauth", hint="Ha elfelejtetted, lépj be a KRÉTA-val, és utána 15 percig jelszó nélkül is módosíthatod."), 403


def logout_others(uid):
    """Minden más eszközön kiléptet (a számláló nő), ez a munkamenet viszont érvényes marad."""
    db.run("UPDATE users SET gen=gen+1 WHERE id=?", (uid,))
    row = db.one("SELECT gen FROM users WHERE id=?", (uid,))
    sess = current()
    if row and sess:
        sess["g"] = row["gen"]
        session_changed()
