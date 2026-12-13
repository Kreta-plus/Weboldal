"""Beállítások (tanári verzió). Minden felülírható környezeti változóval."""
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

BASE_DIR = Path(__file__).resolve().parent.parent
# Helyi titkok (adatbázis-jelszó, Discord webhook) a gitből kimaradó .env fájlból: előbb a tanar/.env, aztán a
# fő mappa .env fájlja (a diák verzióval közös); a valódi környezeti változó mindig erősebb.
for _env_file in (BASE_DIR / ".env", BASE_DIR.parent / ".env"):
    if _env_file.is_file():
        for _line in _env_file.read_text(encoding="utf-8").splitlines():
            _k, _sep, _v = _line.partition("=")
            if _sep and _k.strip() and not _k.strip().startswith("#"):
                os.environ.setdefault(_k.strip(), _v.strip().strip("'\""))
DATA_DIR = Path(os.environ.get("KT_DATA", BASE_DIR / "data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)
PUBLIC_DIR = BASE_DIR / "public"


# --- Adatbázis: PostgreSQL. A KT_DB_* változók, ha nincsenek megadva, a diák verzió KP_DB_* értékeit veszik át,
# így a két verzió ugyanabban az adatbázisban lehet: a tanári táblák külön sémában vannak (KT_DB_SCHEMA, alapból „tanar”).
def _db_config(prefix, fallback=None, schema="public"):
    """A PostgreSQL-kapcsolat adatai; ha valami hiányzik, érthető hibaüzenettel áll le."""
    def get(name, default=None):
        v = os.environ.get(f"{prefix}{name}")
        if (v is None or v == "") and fallback:
            v = os.environ.get(f"{fallback}{name}")
        return default if v is None or v == "" else v
    cfg = {"host": get("DB_HOST"), "port": get("DB_PORT", "5432"), "name": get("DB_NAME"), "user": get("DB_USER"),
           "password": get("DB_PASSWORD"), "schema": os.environ.get(f"{prefix}DB_SCHEMA") or schema,
           "sslmode": get("DB_SSLMODE", "prefer"), "pool": max(2, int(get("DB_POOL", "10")))}
    missing = [f"{prefix}DB_{k.upper()}" for k in ("host", "name", "user", "password") if not cfg[k]]
    if missing:
        raise SystemExit(f"[adatbázis] Hiányzik a .env fájlból: {', '.join(missing)}. Mintának lásd a .env.example fájlt.")
    if not re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", cfg["schema"]):
        raise SystemExit(f"[adatbázis] Érvénytelen séma ({prefix}DB_SCHEMA): kisbetűk, számok és _ lehetnek benne.")
    return cfg


DB = _db_config("KT_", fallback="KP_", schema="tanar")
KEY_PATH = DATA_DIR / "secret.key"

# --- KRÉTA, tanári hozzáférés („Napló” API, V3) ---
# Forrás: nem hivatalos, nyílt forráskódú kliensek (kreta.js NaploApiV3, Coware Napló+). ÉLŐBEN NINCS KIPRÓBÁLVA.
# Ha valami nem megy, a terminál [KRÉTA] sorai mutatják a hibát; minden érték felülírható környezeti változóval.
IDP = os.environ.get("KRETA_IDP", "https://idp.e-kreta.hu")
# A kliens, az átirányítási cím és a scope az idp.e-kreta.hu authorize végpontján ellenőrizve (2026.11.03.):
# ezekkel a KRÉTA a belépőoldalt adja, rossz értéknél hibaoldalt. A régi „kreta-naplo-mobile” kliens már nem létezik.
TEACHER_CLIENT_ID = os.environ.get("KT_CLIENT_ID", "kreta-naplo-mobile-ios")
TEACHER_UA = os.environ.get("KT_UA", "hu.ekreta.teacher/1.0.5/Android/0/0")
BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
# Böngészős (PKCE) belépés: a KRÉTA belépés után erre a címre irányít, a végén ?code=… van
TEACHER_REDIRECT_URI = os.environ.get("KT_REDIRECT_URI", "https://mobil.e-kreta.hu/naplo/prod/oauthredirect")
TEACHER_SCOPE = os.environ.get("KT_SCOPE", "openid email offline_access kreta-naplo-webapi.public")
NAPLO_PATH = os.environ.get("KT_NAPLO_PATH", "/naplo/V3/")
KRETA_READY = os.environ.get("KT_KRETA", "1") != "0"
MIN_GAP = float(os.environ.get("KT_MIN_GAP", 0.3))      # két KRÉTA-hívás közti minimum (mp)
COOLDOWN_429 = int(os.environ.get("KT_COOLDOWN", 300))  # 429/403 után ennyi ideig csak a tárolt adat

# Éles írás a KRÉTA-ba: alapból BE, minden támogatott műveletre (a megerősítő ablak mindig megjelenik).
#   KT_LIVE_WRITE=0 mindent kikapcsol: ilyenkor az ablak csak megmutatja a pontos kérést, de nem küldi el.
#   KT_LIVE_OPS=lesson.log,homework.add csak a felsorolt műveleteket engedi (üresen hagyva: mindet).
LIVE_WRITE = os.environ.get("KT_LIVE_WRITE", "1") != "0"
LIVE_OPS = {x.strip() for x in os.environ.get("KT_LIVE_OPS", "").split(",") if x.strip()} or None  # None: mind

# --- Visszajelzés és hibakövetés (GlitchTip, Sentry-kompatibilis), mint a diák verzióban ---
# KT_GLITCHTIP_DSN= üresen kikapcsolja; KT_ENV=development a fejlesztés közbeni próbákhoz
GLITCHTIP_DSN = os.environ.get("KT_GLITCHTIP_DSN", "https://95665fea7e0844329cbc8d9cc9563f8f@app.glitchtip.com/29663")
GLITCHTIP_ENV = os.environ.get("KT_ENV", "production")
GLITCHTIP_WEB = f"{urlsplit(GLITCHTIP_DSN).scheme}://{urlsplit(GLITCHTIP_DSN).netloc.rsplit('@', 1)[-1]}" if GLITCHTIP_DSN else ""
GLITCHTIP_ORG = os.environ.get("KT_GLITCHTIP_ORG", "zsirkreta")  # a Discord-értesítés GlitchTip-linkjéhez
# Discord-értesítés a bejelentésekről (nem kötelező); az „Üzenet” fajta csak ezzel érhető el
DISCORD_WEBHOOK = os.environ.get("KT_DISCORD_WEBHOOK", "")
FEEDBACK_ENABLED = os.environ.get("KT_FEEDBACK", "1") != "0"

# --- Munkamenet / belépés ---
# A belépés minden adata (a KRÉTA-tokenek is) titkosítva a böngésző sütijében van, a szerveren nincs tárolva.
# Belépéskor választható, mennyi idő után járjon le (másodperc; 0 = soha). Alapból rövidebb, mint a diáknál.
SESSION_CHOICES = {"1h": 3600, "1d": 86400, "7d": 7 * 86400, "30d": 30 * 86400, "365d": 365 * 86400, "never": 0}
SESSION_DEFAULT = "30d"
LOGIN_MAX_ATTEMPTS = 5
LOGIN_WINDOW = 10 * 60

# --- Műveletek ---
PENDING_TTL = 10 * 60        # ennyi ideig érvényes egy jóváhagyásra váró művelet
MAX_ENTRIES = 60             # egy műveletben legfeljebb ennyi diák (egy osztály)

# --- Teszt fiók (generált osztályokkal, KRÉTA nélkül); KT_DEMO=0-val kikapcsolható ---
DEMO_ENABLED = os.environ.get("KT_DEMO", "1") != "0"
DEMO_INST = "demo"
