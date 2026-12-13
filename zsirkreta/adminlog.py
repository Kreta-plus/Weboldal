"""Fejlesztői műveletnapló: a fejlesztői oldalon végzett minden változtatás (beállítás, felhasználó, közös felírás, mentés)."""
import datetime as dt
import time
from zoneinfo import ZoneInfo

from flask import g

from . import db

KEEP = 365 * 86400  # ennyi ideig marad meg egy bejegyzés
TZ = ZoneInfo("Europe/Budapest")
ACTIONS = ("settings", "perf", "user.logout", "user.block", "user.unblock", "user.delete", "user.cache", "shared.delete", "backup")

# a beállítások olvasható neve a naplóban
LABELS = {
    "announcement": "Közlemény", "announcementLevel": "Közlemény szintje", "announcementFrom": "Közlemény kezdete",
    "announcementUntil": "Közlemény vége", "announcementAudience": "Közlemény célközönsége", "announcementSchools": "Közlemény iskolái",
    "maintenance": "Karbantartás",
    "maintenanceText": "Karbantartás üzenete", "maintenanceFrom": "Karbantartás kezdete", "maintenanceUntil": "Karbantartás vége",
    "demoEnabled": "Teszt fiók", "feedbackEnabled": "Üzenetküldés", "aiPromptEnabled": "AI prompt másolása",
    "testGroupsEnabled": "Teszt fiók: osztály, csoport, iskola", "sharedEnabled": "Közös felírás",
    "emailLoginEnabled": "E-mailes belépés", "newAccountsEnabled": "Új fiókok", "discordInvite": "Discord-meghívó",
}
_TIMES = ("maintenanceFrom", "maintenanceUntil", "announcementFrom", "announcementUntil")
_AUD = {"all": "mindenki", "phone": "csak telefonon", "new": "új diákok", "schools": "megadott iskolák"}


def _val(key, v):
    if isinstance(v, bool):
        return "be" if v else "ki"
    if v is None or v == "" or v == []:
        return "nincs"
    if key == "announcementAudience":
        return _AUD.get(v, v)
    if isinstance(v, list):
        v = ", ".join(v)
    if key in _TIMES:
        return dt.datetime.fromtimestamp(v, TZ).strftime("%Y.%m.%d. %H:%M")
    v = str(v).replace("\n", " ")
    return f"„{v[:60]}{'…' if len(v) > 60 else ''}”"


def settings_diff(old, new):
    """A megváltozott beállítások egy mondatban, pl. „Közös felírás: be → ki; Közlemény: nincs → „…””; vagy None."""
    parts = [f"{LABELS.get(k, k)}: {_val(k, old.get(k))} → {_val(k, new.get(k))}" for k in LABELS if old.get(k) != new.get(k)]
    return "; ".join(parts) or None


def who(row):
    """Egy felhasználó olvashatóan: név (iskola), ha nincs neve, az e-mailje vagy az azonosítója."""
    return f"{row['name'] or row['email'] or '#' + str(row['id'])} ({row['inst']})"


def add(action, summary, target=None):
    u = g.get("user")
    db.run("INSERT INTO admin_log(ts,actor_id,actor,action,target,summary) VALUES(?,?,?,?,?,?)",
           (time.time(), u["id"] if u else None, (u["email"] or u["name"] or "?") if u else "?", action, target, summary[:1000]))


def recent(limit=100, action=None, actor=None):
    where, args = [], []
    if action in ACTIONS or action in ("user", "shared"):
        where.append("(action=? OR action LIKE ?)")
        args += [action, action + ".%"]
    if actor:
        where.append("actor=?")
        args.append(actor)
    sql = "SELECT * FROM admin_log" + (" WHERE " + " AND ".join(where) if where else "") + " ORDER BY ts DESC, id DESC LIMIT ?"
    return [dict(r) for r in db.all_(sql, (*args, limit))]


def actors():
    return [r["actor"] for r in db.all_("SELECT DISTINCT actor FROM admin_log ORDER BY actor")]


def purge():
    db.run("DELETE FROM admin_log WHERE ts < ?", (time.time() - KEEP,))
