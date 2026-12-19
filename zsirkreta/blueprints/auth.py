"""Belépés: normál űrlap, e-mail cím, kilépés, fiók törlése, tartalék linkes belépés.

A munkamenet és a KRÉTA-tokenek a titkosított sütiben vannak (security.py); a lejáratot belépéskor a felhasználó választja.
"""
import base64
import hmac
import json
import os
import re
import secrets
import time
from urllib.parse import parse_qs, urlparse

import requests
from flask import Blueprint, g, jsonify, make_response, request

from .. import config as C
from .. import db, demo, kreta, security, site
from . import prefs
from ..config import ADMIN_EMAILS, DEV_CODE, DEV_CODE_OFF

bp = Blueprint("auth", __name__, url_prefix="/api/auth")

_pending = {}  # pid -> (verifier, ts)


TERMS_ERROR = "A belépéshez fogadd el az Általános Szerződési Feltételeket"
CLOSED_ERROR = "Új fiókot most nem lehet létrehozni, a regisztráció átmenetileg szünetel. Próbáld később!"
EMAIL_OFF_ERROR = "Az e-mailes belépés most ki van kapcsolva, lépj be a KRÉTA-fiókoddal."


def _terms(d):
    return d.get("terms") is True


def _start(uid, d, tokens=None, kreta=False, **extra):
    """Belépés: a süti a kérés végén megy ki (security.save_session), a választott lejárattal.
    KRÉTA-belépésnél, ha ezen az eszközön ugyanez a fiók e-mailes kulccsal (wk) volt belépve, a kulcs megmarad,
    és az új megújító token az adatbázisban is frissül, így az e-mailes belépés újra betölti a KRÉTA-adatokat."""
    prev = security.current() if security.load_session() else None
    sess = security.begin_session(uid, d.get("keep"), tokens, kreta=kreta)
    if tokens and prev and prev.get("u") == uid and prev.get("wk") and sess.get("rt"):
        row = db.one("SELECT wrap_salt FROM users WHERE id=? AND pw_hash IS NOT NULL", (uid,))
        if row and row["wrap_salt"]:
            sess["wk"] = prev["wk"]
            security.store_wrapped(uid, sess["rt"], prev["wk"], row["wrap_salt"])
    return jsonify(ok=True, **extra)


def blocked_error(uid):
    """Letiltott fióknál a válasz (az okkal, ha van), különben None."""
    r = db.one("SELECT blocked, blocked_reason FROM users WHERE id=?", (uid,))
    if not (r and r["blocked"]):
        return None
    why = (r["blocked_reason"] or "").strip()
    return jsonify(error="Ez a fiók le van tiltva." + (f" Oka: {why}" if why else ""), code="blocked"), 403


def _client_ip():
    return request.remote_addr or "?"


@bp.post("/login")
def login():
    d = request.get_json(silent=True) or {}
    user = (d.get("user") or "").strip()
    pw = d.get("pass") or ""
    inst = (d.get("inst") or "").strip()
    if not (user and pw and inst):
        return jsonify(error="Töltsd ki az összes mezőt"), 400
    if not _terms(d):
        return jsonify(error=TERMS_ERROR, code="terms"), 400
    keys = (f"ip:{_client_ip()}", f"u:{inst}:{user.lower()}")
    if security.too_many_attempts(*keys):
        return jsonify(error="Túl sok próbálkozás, várj pár percet", code="throttle"), 429
    security.record_attempt(*keys)
    try:
        j = kreta.login_with_password(user, pw, inst)
    except kreta.KretaError as e:
        return jsonify(error=e.msg, detail=e.detail, code=e.code), e.status
    security.clear_attempts(*keys)
    try:
        uid = kreta.save_user(inst, user, j)
    except kreta.ClosedError:
        return jsonify(error=CLOSED_ERROR, code="closed"), 403
    except kreta.KretaError as e:
        return jsonify(error=e.msg, code=e.code), e.status
    return blocked_error(uid) or _start(uid, d, j)


# ---- telefonos app: a KRÉTA-t maga éri el, a szerverrel csak az adatbázisos dolgokért (beállítások, közös felírás, …) beszél ----
@bp.post("/kreta/token")
def kreta_token_login():
    """Belépés a telefonos app saját KRÉTA hozzáférési tokenjével. A szerver ellenőrzi a KRÉTA-nál, de nem tárolja:
    a munkamenetben nincs KRÉTA-token (a /api/data/ végpontok csak a tárolt adatot adnák, az app nem is használja)."""
    d = request.get_json(silent=True) or {}
    if not _terms(d):
        return jsonify(error=TERMS_ERROR, code="terms"), 400
    key = f"ip:{_client_ip()}"
    if security.too_many_attempts(key):
        return jsonify(error="Túl sok próbálkozás, várj pár percet", code="throttle"), 429
    security.record_attempt(key)
    try:
        inst, bodies = kreta.verify_app_token(d.get("accessToken"))
        uid = kreta.save_user(inst, None, {"access_token": d["accessToken"]})
    except kreta.KretaError as e:
        return jsonify(error=e.msg, code=e.code, detail=e.detail), e.status
    except kreta.ClosedError:
        return jsonify(error=CLOSED_ERROR, code="closed"), 403
    security.clear_attempts(key)  # a sikeres belépés nem számít próbálkozásnak (mint a jelszavasnál)
    if (err := blocked_error(uid)):
        return err
    kreta.store_app_data(uid, bodies)
    return _start(uid, d, kreta=True)  # a KRÉTA most igazolta a diákot


@bp.post("/kreta/sync")
@security.login_required
def kreta_sync():
    """A telefonos app naponta (vagy ha az órarend változott) frissíti a nevet és az osztályt/csoportokat a szerveren.
    A token csak ugyanahhoz a fiókhoz tartozhat, amelyikkel be van lépve."""
    d = request.get_json(silent=True) or {}
    key = f"sync:{g.user['id']}"
    if security.too_many_attempts(key, limit=30, window=3600):
        return jsonify(error="Túl gyakori frissítés, próbáld később", code="throttle"), 429
    security.record_attempt(key)
    try:
        inst, bodies = kreta.verify_app_token(d.get("accessToken"))
    except kreta.KretaError as e:
        return jsonify(error=e.msg, code=e.code, detail=e.detail), e.status
    claims = kreta.jwt_claims(d["accessToken"])  # ugyanúgy, ahogy a kreta.save_user képzi a fiók kulcsát
    if f"{claims.get('kreta:institute_code') or inst}:{claims.get('sub')}" != g.user["ukey"]:
        return jsonify(error="Ez a KRÉTA-token egy másik fiókhoz tartozik", code="mismatch"), 403
    kreta.store_app_data(g.user["id"], bodies)
    sess = security.current()
    if sess is not None:  # friss KRÉTA-igazolás: a telefonos appban is módosítható a jelszó a régi nélkül (15 percig)
        sess["kv"] = int(time.time())
        security.session_changed()
    return jsonify(ok=True)


@bp.post("/demo")
def demo_login():
    """Teszt fiók: minden belépés új, különálló fiók véletlen adatokkal (jelszó és KRÉTA nélkül)."""
    if not (C.DEMO_ENABLED and site.get()["demoEnabled"]):
        return jsonify(error="A teszt fiók ki van kapcsolva"), 403
    d = request.get_json(silent=True) or {}
    if not _terms(d):
        return jsonify(error=TERMS_ERROR, code="terms"), 400
    key = f"demo:{_client_ip()}"
    if security.too_many_attempts(key):
        return jsonify(error="Túl sok teszt fiók, várj pár percet", code="throttle"), 429
    security.record_attempt(key)
    now = time.time()
    # a régi teszt fiókok törlődnek, kivéve amihez e-mail címet csatoltak (azt meg akarták tartani)
    db.run("DELETE FROM users WHERE inst=? AND created<? AND email IS NULL", (demo.DEMO_INST, now - 7 * 86400))
    uid = db.insert(
        "INSERT INTO users(ukey,inst,name,created,last_login) VALUES(?,?,?,?,?)",
        (f"demo:{secrets.token_hex(8)}", demo.DEMO_INST, "Teszt Elek", now, now),
    )
    return _start(uid, d)


API_VERSION = 1


@bp.get("/info")
def info():
    """A telefonos app induláskor: az API verziója, a választható munkamenet-hosszak és a belépési módok.
    A /api/auth/ alatt van, így karbantartás közben is elérhető."""
    s = site.get()
    return jsonify(
        api=API_VERSION, name="Fecnify", terms="/aszf",
        sessionChoices=list(C.SESSION_CHOICES), sessionDefault=C.SESSION_DEFAULT,
        login={"kreta": True, "link": True, "email": s["emailLoginEnabled"], "demo": C.DEMO_ENABLED and s["demoEnabled"],
               "newAccounts": s["newAccountsEnabled"]},
        site=site.public(),
    )


@bp.get("/me")
def me():
    row = security.load_session()
    if not row:
        return jsonify(loggedIn=False)
    s, kr = security.current(), security.has_kreta()
    return jsonify(
        loggedIn=True,
        user={"id": row["id"], "inst": row["inst"], "name": row["name"], "needsLogin": not kr and row["inst"] != demo.DEMO_INST,
              "kreta": kr, "email": row["email"], "admin": security.is_admin(row), "created": row["created"],
              "session": {"created": s["c"], "expires": s["e"] or None, "keep": s["k"]},
              "retention": {"cacheDays": C.CACHE_KEEP_DAYS, "accountDays": C.ACCOUNT_KEEP_DAYS}},
        prefs=prefs.load(row["id"]),  # induláskor ne kelljen külön kérés a beállításokért
    )


# ---- e-mailes belépés: a KRÉTA-fiókhoz csatolt e-mail címmel és saját jelszóval (visszaigazolás nincs) ----
EMAIL_RE = re.compile(r"[^@\s]{1,64}@[^@\s]{1,189}\.[^@\s]{2,63}")


def _email(v):
    e = v.strip().lower() if isinstance(v, str) else ""
    return e if EMAIL_RE.fullmatch(e) else ""


@bp.post("/email/login")
def email_login():
    d = request.get_json(silent=True) or {}
    email, pw = _email(d.get("email")), d.get("pass")
    if not email or not isinstance(pw, str) or not pw:
        return jsonify(error="Add meg az e-mail címed és a jelszavad"), 400
    if not _terms(d):
        return jsonify(error=TERMS_ERROR, code="terms"), 400
    keys = (f"ip:{_client_ip()}", f"em:{email}")
    if security.too_many_attempts(*keys):
        return jsonify(error="Túl sok próbálkozás, várj pár percet", code="throttle"), 429
    security.record_attempt(*keys)
    row = db.one("SELECT id, email, pw_hash, admin, rt_wrap, wrap_salt FROM users WHERE email=?", (email,))
    if not security.check_pw(pw, row["pw_hash"] if row else security.DUMMY_HASH) or not row:
        return jsonify(error="Hibás e-mail cím vagy jelszó"), 401
    if not site.get()["emailLoginEnabled"] and not security.is_admin(row):  # a fejlesztők ilyenkor is beléphetnek
        return jsonify(error=EMAIL_OFF_ERROR, code="emailoff"), 403
    if (err := blocked_error(row["id"])):
        return err
    security.clear_attempts(*keys)
    db.run("UPDATE users SET last_login=? WHERE id=?", (time.time(), row["id"]))
    sess = security.begin_session(row["id"], d.get("keep"))
    kreta_ok = False
    if row["wrap_salt"]:
        key = security.wrap_key(pw, base64.b64decode(row["wrap_salt"]))
    else:  # még nincs mentett token (pl. a funkció előtt csatolt e-mail): a kulcs már most elkészül
        salt = os.urandom(16)
        key = security.wrap_key(pw, salt)
        db.run("UPDATE users SET wrap_salt=?, rt_wrap=NULL WHERE id=?", (base64.b64encode(salt).decode(), row["id"]))
    sess["wk"] = key  # így egy KRÉTA-belépés ezen az eszközön (a sávból) elmenti a tokent, és utána e-maillel is működik
    rt = security.unwrap(row["rt_wrap"], key) if row["rt_wrap"] else None
    if rt:  # a hozzáférési tokent az első adatkérés kéri le ezzel a megújító tokennel
        sess["rt"] = rt
        kreta_ok = True
    return jsonify(ok=True, admin=security.is_admin(row), kreta=kreta_ok)


@bp.post("/email")
@security.login_required
def email_set():
    """E-mail cím és jelszó csatolása a belépett fiókhoz, vagy a jelszó cseréje."""
    d = request.get_json(silent=True) or {}
    email, pw, me = _email(d.get("email")), d.get("pass"), g.user
    if not email:
        return jsonify(error="Ez nem tűnik e-mail címnek"), 400
    if not site.get()["emailLoginEnabled"] and email not in ADMIN_EMAILS:
        return jsonify(error="Az e-mailes belépés most ki van kapcsolva, ezért e-mail cím sem csatolható.", code="emailoff"), 403
    if not isinstance(pw, str) or not 8 <= len(pw) <= 200:
        return jsonify(error="A jelszó legalább 8 karakter legyen"), 400
    if (err := security.reauth_error(me, d)):  # meglévő jelszónál a régi jelszó kell (vagy friss KRÉTA-belépés)
        return err
    if db.one("SELECT 1 FROM users WHERE email=? AND id<>?", (email, me["id"])):
        return jsonify(error="Ez az e-mail cím már egy másik fiókhoz tartozik"), 409
    admin = me["admin"] if email == me["email"] else 0  # a már csatolt saját címnél marad, ami volt
    if email in ADMIN_EMAILS and not admin and DEV_CODE_OFF:
        admin = 1  # helyi teszt: a kód ellenőrzése ki van kapcsolva (KP_DEV_CODE_OFF=1)
    elif email in ADMIN_EMAILS and not admin:
        # fejlesztői cím: visszaigazolás helyett a szerver fejlesztői kódja kell, különben bárki fejlesztő lehetne
        if not DEV_CODE:
            return jsonify(error="Fejlesztői címhez a szerveren be kell állítani a KP_DEV_CODE kódot", code="devcode"), 403
        key = f"dev:{_client_ip()}"
        if security.too_many_attempts(key):
            return jsonify(error="Túl sok próbálkozás, várj pár percet", code="throttle"), 429
        code = d.get("devCode").strip() if isinstance(d.get("devCode"), str) else ""
        if not hmac.compare_digest(code.upper().encode(), DEV_CODE.upper().encode()):  # kis- és nagybetű mindegy
            security.record_attempt(key)
            return jsonify(error="Hibás fejlesztői kód" if code else "Ez fejlesztői cím: add meg a fejlesztői kódot", code="devcode"), 403
        admin = 1
    try:
        # a régi jelszóval titkosított token az új jelszóval már nem bontható ki: törlődik, és ha van token, újra mentjük
        db.run("UPDATE users SET email=?, pw_hash=?, admin=?, rt_wrap=NULL, wrap_salt=NULL WHERE id=?", (email, security.hash_pw(pw), admin, me["id"]))
    except db.UniqueViolation:  # közben valaki más csatolta ugyanezt
        return jsonify(error="Ez az e-mail cím már egy másik fiókhoz tartozik"), 409
    if me["pw_hash"]:  # jelszócsere: a többi eszközön (ahol esetleg a régi jelszóval léptek be) kilépteti
        security.logout_others(me["id"])
    sess = security.current()
    kreta_ok = bool(sess and sess.get("rt"))
    if kreta_ok:
        sess["wk"] = security.new_wrap(me["id"], pw, sess["rt"])
        security.session_changed()
    return jsonify(ok=True, email=email, admin=security.is_admin({"email": email, "admin": admin}), kreta=kreta_ok)


@bp.post("/email/remove")
@security.login_required
def email_remove():
    if (err := security.reauth_error(g.user, request.get_json(silent=True) or {})):
        return err
    db.run("UPDATE users SET email=NULL, pw_hash=NULL, admin=0, rt_wrap=NULL, wrap_salt=NULL WHERE id=?", (g.user["id"],))
    security.logout_others(g.user["id"])  # az e-maillel belépett többi eszköz is kilép
    sess = security.current()
    if sess and sess.pop("wk", None):
        security.session_changed()
    return jsonify(ok=True)


@bp.post("/logout")
def logout():
    security.end_session()
    return jsonify(ok=True)


@bp.post("/logout-all")
@security.login_required
def logout_all():
    """Minden eszközön kiléptet: a számláló növelésével minden eddig kiadott süti érvénytelen lesz."""
    db.run("UPDATE users SET gen=gen+1 WHERE id=?", (g.user["id"],))
    security.end_session()
    return jsonify(ok=True)


@bp.post("/account/delete")
@security.login_required
def delete_account():
    if (err := security.reauth_error(g.user, request.get_json(silent=True) or {})):
        return err
    db.run("DELETE FROM users WHERE id=?", (g.user["id"],))
    security.end_session()
    return jsonify(ok=True)


@bp.get("/export")
@security.login_required
def export_data():
    """Adataim letöltése: minden, amit a fiókról tárolunk (a jelszó és a KRÉTA-token csak annyiban, hogy van-e)."""
    u = g.user
    key = f"export:{u['id']}"
    if security.too_many_attempts(key, limit=10, window=3600):
        return jsonify(error="Óránként legfeljebb 10-szer töltheted le, próbáld később", code="throttle"), 429
    security.record_attempt(key)

    def parsed(body):
        try:
            return json.loads(body)
        except (TypeError, ValueError):
            return body

    prefs_row = db.one("SELECT body, updated FROM prefs WHERE user_id=?", (u["id"],))
    cache = db.all_("SELECT ckey, body, fetched_at FROM cache WHERE user_id=? ORDER BY ckey", (u["id"],))
    shared_rows = db.all_("SELECT id, inst, scope, target, kind, subject, date, text, author_name, created FROM shared_items WHERE author_id=? ORDER BY created",
                          (u["id"],))
    account = {k: u.get(k) for k in ("id", "inst", "name", "email", "created", "last_login", "last_seen", "web_seen",
                                     "android_first", "android_seen", "android_ver", "client_ver", "blocked", "blocked_reason", "kreta_lost")}
    account.update(admin=security.is_admin(u), password_set=bool(u["pw_hash"]), kreta_token_saved_for_email_login=bool(u.get("rt_wrap")),
                   kreta_username_stored=False, kreta_username_fingerprint_stored=bool(u.get("uname_hash")))
    return jsonify(
        format="fecnify-adataim", version=1, exported=time.time(),
        notes=[
            "Ez minden, amit a Fecnify a fiókodról tárol. A jelszavadat csak visszafejthetetlen lenyomatként tároljuk,"
            " a KRÉTA-felhasználóneved csak titkos lenyomatként, a KRÉTA-tokent pedig a jelszavaddal titkosítva (ha e-mailes belépést használsz).",
            f"A tárolt KRÉTA-adatok {C.CACHE_KEEP_DAYS} nap, a fiók {C.ACCOUNT_KEEP_DAYS} nap használaton kívül után törlődik (0 = soha).",
            "A Beállítások → Fiók és adatok → Fiók törlése mindezt azonnal törli.",
        ],
        account=account,
        prefs={"updated": prefs_row["updated"], "data": parsed(prefs_row["body"])} if prefs_row else None,
        kreta_data=[{"key": c["ckey"], "fetched": c["fetched_at"], "data": parsed(c["body"])} for c in cache],
        shared_items=[dict(r) for r in shared_rows],
    )


# ---- tartalék: belépés a KRÉTA böngészős oldalán, a végső cím beillesztésével ----
@bp.get("/link/start")
def link_start():
    verifier, challenge, state = kreta.new_pkce()
    pid = secrets.token_hex(16)
    now = time.time()
    for k in [k for k, v in _pending.items() if now - v[1] > 900]:
        _pending.pop(k, None)
    _pending[pid] = (verifier, now)
    # a telefonos app süti nélkül dolgozik: a pid a válaszban is megjön, és a /link/finish törzsében visszaküldhető
    resp = make_response(jsonify(url=kreta.authorize_url(challenge, state), pid=pid, redirectUri=C.REDIRECT_URI))
    resp.set_cookie("kp_pid", pid, httponly=True, samesite="Lax", path="/", max_age=900)
    return resp


@bp.post("/link/finish")
def link_finish():
    d = request.get_json(silent=True) or {}
    pid = d.get("pid") if isinstance(d.get("pid"), str) and d.get("pid") else request.cookies.get("kp_pid", "")
    if pid not in _pending:
        return jsonify(error="Előbb kattints a „Belépés a KRÉTA-ban” gombra."), 400
    raw = (d.get("url") or "").strip()
    code = (parse_qs(urlparse(raw).query).get("code") or [""])[0]
    if not code and "?" not in raw and "/" not in raw and len(raw) >= 20:
        code = raw
    if not code:
        return jsonify(error="Nem találtam kódot a címben. A cím végén ?code=... kell legyen."), 400
    if not _terms(d):
        return jsonify(error=TERMS_ERROR, code="terms"), 400
    # a kód egyszer használható, innentől a függő belépés is elhasználódik
    p = _pending.pop(pid, None)
    if not p:
        return jsonify(error="Előbb kattints a „Belépés a KRÉTA-ban” gombra."), 400
    try:
        r, j = kreta.exchange_code(code, p[0])
    except requests.RequestException as e:
        return jsonify(error="A KRÉTA nem elérhető", detail=str(e)), 502
    if not r.ok or "access_token" not in j:
        return jsonify(error="A kód beváltása nem sikerült. Kattints újra a „Belépés a KRÉTA-ban” gombra.", detail=j.get("error_description") or j.get("error")), 401
    inst = (d.get("inst") or "").strip()
    try:
        uid = kreta.save_user(inst, None, j)
    except kreta.ClosedError:
        return jsonify(error=CLOSED_ERROR, code="closed"), 403
    except kreta.KretaError as e:
        return jsonify(error=e.msg, code=e.code), e.status
    return blocked_error(uid) or _start(uid, d, j)
