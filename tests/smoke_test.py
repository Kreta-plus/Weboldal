"""Füstteszt a CI-hoz: a diák és a tanári app alapműködése és biztonsági védelmei, teszt fiókkal (KRÉTA nélkül).

Futtatás (egy üres PostgreSQL-adatbázissal, a KP_DB_* változókkal megadva):
    python tests/smoke_test.py

A .env fájl értékeit a config csak akkor veszi át, ha a változó nincs megadva; ezért itt minden fontosat
kifejezetten beállítunk (GlitchTip, Discord ki, fejlesztői kód kötelező), hogy a teszt ne érjen külső szolgáltatást.
"""
import os
import sys
import tempfile
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "tanar")]

_tmp = tempfile.mkdtemp(prefix="fecnify-ci-")
for k, v in {
    "KP_DATA": f"{_tmp}/kp", "KT_DATA": f"{_tmp}/kt",
    "KP_GLITCHTIP_DSN": "", "KT_GLITCHTIP_DSN": "", "KP_DISCORD_WEBHOOK": "", "KT_DISCORD_WEBHOOK": "",
    "KP_ENV": "ci", "KT_ENV": "ci", "KP_DEMO": "1", "KT_DEMO": "1", "KP_SW": "1",
    "KP_DEV_CODE_OFF": "0", "KP_DEV_CODE": "ci-dev-code", "KP_ADMIN_EMAILS": "dev@ci.test", "KP_TRUST_PROXY": "0",
}.items():
    os.environ[k] = v
os.makedirs(os.environ["KP_DATA"], exist_ok=True)
os.makedirs(os.environ["KT_DATA"], exist_ok=True)

H = {"X-KP": "1", "Content-Type": "application/json"}  # a CSRF-védelem ezt a fejlécet várja
results = []


def check(name):
    def deco(fn):
        try:
            fn()
            results.append((name, None))
            print(f"  ok    {name}")
        except Exception as e:  # noqa: BLE001 – minden hibát jelentünk, a futás megy tovább
            results.append((name, e))
            print(f"  HIBA  {name}: {e!r}")
            traceback.print_exc(limit=3)
        return fn
    return deco


def eq(a, b, what=""):
    assert a == b, f"{what}: várt {b!r}, kapott {a!r}"


def security_headers(r):
    for h in ("Content-Security-Policy", "X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy"):
        assert r.headers.get(h), f"hiányzó biztonsági fejléc: {h}"
    assert "'unsafe-inline'" not in r.headers["Content-Security-Policy"].split("script-src", 1)[1].split(";")[0], "inline szkript engedélyezve"


# ---------------------------------------------------------------- diák app
print("Diák app (zsirkreta)")
from zsirkreta import create_app as student_app  # noqa: E402

app = student_app()
app.testing = True
c = app.test_client()


@check("főoldal, statikus fájlok, service worker")
def _():
    r = c.get("/")
    eq(r.status_code, 200, "/")
    assert b"<html" in r.data.lower()
    security_headers(r)
    eq(c.get("/js/main.js").status_code, 200, "/js/main.js")
    eq(c.get("/js/version.js").status_code, 200, "/js/version.js")


@check("nem belépve: /me és védett végpontok")
def _():
    eq(c.get("/api/auth/me").get_json().get("loggedIn"), False, "loggedIn")
    for path in ("/api/data/bundle", "/api/prefs", "/api/shared"):
        eq(c.get(path).status_code, 401, path)
    eq(c.get("/api/site/admin").status_code, 401, "admin")
    eq(c.get("/api/nincs-ilyen").status_code, 404, "404")


@check("CSRF: X-KP fejléc nélkül és idegen Origin-nel elutasít")
def _():
    eq(c.post("/api/auth/demo", json={"terms": True}).status_code, 400, "X-KP nélkül")
    eq(c.post("/api/auth/demo", json={"terms": True}, headers={**H, "Origin": "https://evil.example"}).status_code, 403, "idegen Origin")


@check("hamis / sérült munkamenet-süti nem léptet be")
def _():
    c2 = app.test_client()
    c2.set_cookie("kp_sid", "gAAAAAhamis.token")
    eq(c2.get("/api/auth/me").get_json().get("loggedIn"), False, "hamis süti")
    eq(c2.get("/api/data/bundle", headers={"Authorization": "Bearer hamis"}).status_code, 401, "hamis Bearer")


@check("ÁSZF elfogadása nélkül nincs belépés")
def _():
    eq(c.post("/api/auth/demo", json={}, headers=H).status_code, 400, "terms")


@check("teszt fiók: belépés, adatok, beállítások")
def _():
    r = c.post("/api/auth/demo", json={"terms": True}, headers=H)
    eq(r.status_code, 200, "demo belépés")
    sc = r.headers.get("Set-Cookie", "")
    assert "HttpOnly" in sc and "SameSite=Lax" in sc, f"süti jelzők: {sc}"
    me = c.get("/api/auth/me").get_json()
    eq(me.get("loggedIn"), True, "loggedIn")
    b = c.get("/api/data/bundle")
    eq(b.status_code, 200, "bundle")
    assert isinstance(b.get_json(), dict) and b.get_json(), "üres bundle"
    eq(c.get("/api/prefs").status_code, 200, "prefs")


@check("egyedi CSS: külső url() és @import kiszűrve")
def _():
    bad = "@import url(https://evil.example/x.css); body{background:url(https://evil.example/a.png)} </style><script>"
    eq(c.put("/api/prefs", json={"customCss": bad}, headers=H).status_code, 200, "prefs mentés")
    css = c.get("/api/prefs").get_json()
    css = (css.get("prefs") or css).get("customCss", "")
    assert "evil.example" not in css and "@import" not in css.lower() and "</style" not in css.lower(), css


@check("közös felírás: saját osztálynak megy, idegennek nem")
def _():
    m = c.get("/api/shared").get_json().get("membership") or {}
    if not m.get("cls"):
        print("        (a teszt fióknak nincs osztálya, kihagyva)")
        return
    import datetime as dt
    day = (dt.date.today() + dt.timedelta(days=1)).isoformat()
    body = {"kind": "hw", "scope": "class", "target": m["cls"], "subject": "Matek", "date": day, "text": "<img src=x onerror=alert(1)>"}
    r = c.post("/api/shared", json=body, headers=H)
    eq(r.status_code, 200, "saját osztály")
    r = c.post("/api/shared", json={**body, "target": "IDEGEN-OSZTALY"}, headers=H)
    eq(r.status_code, 403, "idegen osztály")


@check("nem fejlesztő nem éri el az admin végpontokat")
def _():
    for m, path in (("get", "/api/site/admin"), ("get", "/api/site/admin/users"), ("get", "/api/site/admin/backup"),
                    ("put", "/api/site/admin"), ("post", "/api/site/admin/users/1/logout")):
        r = getattr(c, m)(path, json={}, headers=H)
        eq(r.status_code, 403, f"{m.upper()} {path}")


@check("fejlesztői cím csak a fejlesztői kóddal csatolható")
def _():
    r = c.post("/api/auth/email", json={"email": "dev@ci.test", "pass": "jelszo12345"}, headers=H)
    eq(r.status_code, 403, "kód nélkül")
    r = c.post("/api/auth/email", json={"email": "dev@ci.test", "pass": "jelszo12345", "code": "rossz"}, headers=H)
    eq(r.status_code, 403, "rossz kóddal")


@check("e-mailes belépés: hibás jelszó elutasítva, korlát működik")
def _():
    c3 = app.test_client()
    codes = [c3.post("/api/auth/email/login", json={"email": "nincs@ci.test", "pass": "rossz-jelszo", "terms": True}, headers=H).status_code
             for _ in range(7)]
    assert codes[0] in (401, 403), codes
    assert 429 in codes, f"nincs próbálkozás-korlát: {codes}"


@check("kilépés mindenhonnan: a régi süti érvénytelen")
def _():
    old = c.get_cookie("kp_sid").value
    eq(c.post("/api/auth/logout-all", headers=H).status_code, 200, "logout-all")
    c4 = app.test_client()
    c4.set_cookie("kp_sid", old)
    eq(c4.get("/api/auth/me").get_json().get("loggedIn"), False, "régi süti")


# ---------------------------------------------------------------- tanári app
print("Tanári app (kreta_tanar)")
from kreta_tanar import create_app as teacher_app  # noqa: E402

tapp = teacher_app()
tapp.testing = True
t = tapp.test_client()


@check("tanári főoldal és biztonsági fejlécek")
def _():
    r = t.get("/")
    eq(r.status_code, 200, "/")
    security_headers(r)
    eq(t.get("/api/health").get_json().get("ok"), True, "health")


@check("tanári: nem belépve és CSRF")
def _():
    eq(t.get("/api/t/overview").status_code, 401, "overview")
    eq(t.post("/api/ops/preview", json={}).status_code, 400, "X-KP nélkül")
    eq(t.post("/api/auth/demo", json={"terms": True}, headers={**H, "Origin": "https://evil.example"}).status_code, 403, "idegen Origin")


@check("tanári teszt fiók: áttekintés, házi kiadása (szimulált), napló")
def _():
    eq(t.post("/api/auth/demo", json={"terms": True}, headers=H).status_code, 200, "demo belépés")
    ov = t.get("/api/t/overview").get_json()
    assert ov.get("demo") is True and ov.get("groups"), "nincs csoport a teszt fiókban"
    import datetime as dt
    due = (dt.date.today() + dt.timedelta(days=3)).isoformat()
    pv = t.post("/api/ops/preview", json={"op": "homework.add", "payload": {"groupId": ov["groups"][0]["id"], "due": due, "text": "CI teszt"}}, headers=H)
    eq(pv.status_code, 200, "preview")
    tok = pv.get_json()["token"]
    eq(pv.get_json().get("simulated"), True, "szimulált")
    eq(t.post("/api/ops/commit", json={"token": tok}, headers=H).status_code, 200, "commit")
    eq(t.post("/api/ops/commit", json={"token": tok}, headers=H).status_code, 409, "a token másodszor nem használható")
    eq(t.post("/api/ops/preview", json={"op": "nincs.ilyen", "payload": {}}, headers=H).status_code, 400, "ismeretlen művelet")


@check("tanári: más felhasználó jóváhagyó tokenje nem használható")
def _():
    t2 = tapp.test_client()
    t2.post("/api/auth/demo", json={"terms": True}, headers=H)
    ov = t.get("/api/t/overview").get_json()
    import datetime as dt
    due = (dt.date.today() + dt.timedelta(days=3)).isoformat()
    tok = t.post("/api/ops/preview", json={"op": "homework.add", "payload": {"groupId": ov["groups"][0]["id"], "due": due, "text": "x y z"}},
                 headers=H).get_json()["token"]
    eq(t2.post("/api/ops/commit", json={"token": tok}, headers=H).status_code, 409, "idegen token")


# ---------------------------------------------------------------- összegzés
failed = [n for n, e in results if e]
print(f"\n{len(results) - len(failed)}/{len(results)} ellenőrzés sikeres")
if failed:
    print("Sikertelen: " + "; ".join(failed))
sys.exit(1 if failed else 0)
