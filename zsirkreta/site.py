"""Az egész oldalra érvényes beállítások: a fejlesztői oldalon szerkeszthetők, az adatbázisban tárolva."""
import copy
import json
import re
import time

from . import db
from .config import DISCORD_INVITE

DEFAULTS = {
    "announcement": "",            # közlemény minden felhasználónak a felület tetején (üres: nincs)
    "announcementLevel": "info",   # info | warn | danger
    "announcementFrom": None,      # ettől látszik (Unix-idő, mp; None: azonnal)
    "announcementUntil": None,     # eddig látszik (None: amíg ki nem törlöd)
    "announcementAudience": "all", # all | phone (csak telefonon) | new (az elmúlt 7 napban regisztráltak) | schools
    "announcementSchools": [],     # audience=schools: ezeknek az iskoláknak (KRÉTA-intézménykód)
    "maintenance": False,          # karbantartás: közben csak a fejlesztők használhatják az oldalt
    "maintenanceText": "Karbantartás miatt az oldal most nem elérhető. Hamarosan visszajövünk!",
    "maintenanceFrom": None,       # ütemezett kezdet (Unix-idő, mp): ekkor magától indul, előtte a diákok előre látják
    "maintenanceUntil": None,      # vége: ekkor magától leáll (a kézzel bekapcsoltat is leállítja)
    "demoEnabled": True,           # „Kipróbálom teszt fiókkal” a belépőoldalon
    "feedbackEnabled": True,       # hibabejelentés, ötlet és üzenet küldése
    "aiPromptEnabled": True,       # „🤖 AI prompt másolása” gomb a házi feladatoknál
    "testGroupsEnabled": False,    # teszt fiók: osztály, csoport és iskola kézi váltása (a közös házi kipróbálásához)
    "sharedEnabled": True,         # közös házi/dolgozat felírás osztálynak, csoportnak
    "emailLoginEnabled": True,     # e-mailes belépés és e-mail csatolása (a fejlesztői fiókoknak mindig megy)
    "newAccountsEnabled": True,    # új diákok első KRÉTA-belépése (a meglévő fiókok ettől még beléphetnek)
    "discordInvite": DISCORD_INVITE,
}
LEVELS = ("info", "warn", "danger")
AUDIENCES = ("all", "phone", "new", "schools")
PUBLIC = ("announcement", "announcementLevel", "announcementAudience", "announcementSchools", "maintenanceText", "maintenanceFrom", "maintenanceUntil", "demoEnabled", "feedbackEnabled", "aiPromptEnabled", "testGroupsEnabled",
          "sharedEnabled", "emailLoginEnabled", "newAccountsEnabled")
_INVITE = re.compile(r"https://(discord\.gg|discord\.com/invite)/[\w-]{2,64}")


def valid_invite(url):
    return isinstance(url, str) and bool(_INVITE.fullmatch(url))


def _txt(v, n):
    return v.strip()[:n] if isinstance(v, str) else ""


def _ts(v):
    ok = isinstance(v, (int, float)) and not isinstance(v, bool) and 1.5e9 < v < 4.2e9
    return float(v) if ok else None


def sanitize(d):
    out = dict(DEFAULTS)
    if not isinstance(d, dict):
        return out
    out["announcement"] = _txt(d.get("announcement"), 300)
    out["announcementLevel"] = d.get("announcementLevel") if d.get("announcementLevel") in LEVELS else "info"
    out["announcementFrom"] = _ts(d.get("announcementFrom"))
    out["announcementUntil"] = _ts(d.get("announcementUntil"))
    out["announcementAudience"] = d.get("announcementAudience") if d.get("announcementAudience") in AUDIENCES else "all"
    out["announcementSchools"] = schools(d.get("announcementSchools"))
    out["maintenance"] = bool(d.get("maintenance", False))
    out["maintenanceText"] = _txt(d.get("maintenanceText"), 300) or DEFAULTS["maintenanceText"]
    out["maintenanceFrom"] = _ts(d.get("maintenanceFrom"))
    out["maintenanceUntil"] = _ts(d.get("maintenanceUntil"))
    out["demoEnabled"] = bool(d.get("demoEnabled", True))
    out["feedbackEnabled"] = bool(d.get("feedbackEnabled", True))
    out["aiPromptEnabled"] = bool(d.get("aiPromptEnabled", True))
    out["testGroupsEnabled"] = bool(d.get("testGroupsEnabled", False))
    for k in ("sharedEnabled", "emailLoginEnabled", "newAccountsEnabled"):
        out[k] = bool(d.get(k, True))
    inv = _txt(d.get("discordInvite"), 120)
    out["discordInvite"] = inv if valid_invite(inv) else DEFAULTS["discordInvite"]
    return out


def schools(v):
    """Iskolakódok listája (vesszővel, szóközzel vagy listában), kisbetűsen, legfeljebb 30."""
    items = v if isinstance(v, list) else re.split(r"[\s,;]+", v) if isinstance(v, str) else []
    out = []
    for x in items:
        x = x.strip().lower() if isinstance(x, str) else ""
        if re.fullmatch(r"[a-z0-9][a-z0-9_-]{1,39}", x) and x not in out:
            out.append(x)
    return out[:30]


def announcement_status(s=None, now=None):
    """A közlemény állapota: off (nincs) | scheduled (később jelenik meg) | active | ended (lejárt)."""
    s = s or get()
    now = time.time() if now is None else now
    if not s["announcement"]:
        return "off"
    if s["announcementUntil"] is not None and now >= s["announcementUntil"]:
        return "ended"
    if s["announcementFrom"] is not None and now < s["announcementFrom"]:
        return "scheduled"
    return "active"


# Szinte minden kérés olvassa (karbantartás, belépési módok), ezért pár mp-ig a memóriából adjuk: egy adatbázis-kérés
# kérésenként kevesebb. Több szerverfolyamatnál a fejlesztői oldalon mentett változás legfeljebb ennyi idő alatt ér át.
CACHE_SEC = 3
_cache = {"at": 0.0, "val": None}


def get():
    now = time.monotonic()
    if _cache["val"] is None or now - _cache["at"] > CACHE_SEC:
        row = db.one("SELECT body FROM site WHERE key='settings'")
        try:
            val = sanitize(json.loads(row["body"])) if row else dict(DEFAULTS)
        except ValueError:
            val = dict(DEFAULTS)
        _cache.update(at=now, val=val)
    return copy.deepcopy(_cache["val"])  # a hívó módosíthatja, a tárolt példány ne változzon


def save(d):
    clean = sanitize(d)
    db.run(
        "INSERT INTO site(key,body,updated) VALUES('settings',?,?) "
        "ON CONFLICT(key) DO UPDATE SET body=excluded.body, updated=excluded.updated",
        (json.dumps(clean, ensure_ascii=False), time.time()),
    )
    _cache.update(at=time.monotonic(), val=copy.deepcopy(clean))
    return clean


def maintenance_status(s=None, now=None):
    """A karbantartás tényleges állapota: off | scheduled (közelgő) | active | ended (a vége elmúlt)."""
    s = s or get()
    now = time.time() if now is None else now
    frm, until = s["maintenanceFrom"], s["maintenanceUntil"]
    if until is not None and now >= until:
        return "ended" if s["maintenance"] or frm is not None else "off"
    if s["maintenance"] or (frm is not None and now >= frm):
        return "active"
    return "scheduled" if frm is not None else "off"


def public():
    """Ami mindenkinek kell (belépőoldal, közlemény, karbantartás); a meghívó a saját végpontján jön."""
    from . import perf  # körkörös import elkerülése
    s = get()
    status = maintenance_status(s)
    out = {**{k: s[k] for k in PUBLIC}, "maintenance": status == "active", "maintenanceUpcoming": status == "scheduled",
           "autoRefreshSec": perf.get()["autoRefresh"], "forceMinAgeSec": perf.get()["forceMinAge"]}
    if announcement_status(s) != "active":  # az ütemezett vagy lejárt közlemény nem megy ki (a felület percenként újrakérdezi)
        out["announcement"] = ""
    return out
