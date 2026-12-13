"""KRÉTA-kérések óránkénti összesítése a fejlesztői állapotfigyelőhöz.

Az adatbázisban van (nem a memóriában), így több szerverfolyamat és újraindítás után is egyben látszik.
Csak darabszám és válaszidő kerül bele, a KRÉTA-adatok tartalma nem. A mérés hibája soha nem akasztja meg a lekérdezést.
"""
import time

from . import db

KINDS = ("ok", "e401", "e429", "eother", "enet")
KEEP_HOURS = 8 * 24
_purged = [0.0]


def kind_of(r):
    """Egy KRÉTA-válasz (vagy requests-kivétel) besorolása és válaszideje (ms)."""
    if isinstance(r, Exception):
        return "enet", 0.0
    ms = r.elapsed.total_seconds() * 1000 if getattr(r, "elapsed", None) else 0.0
    c = r.status_code
    if 200 <= c < 400:
        return "ok", ms
    if c == 401:
        return "e401", ms
    if c in (429, 403):
        return "e429", ms
    return "eother", ms


def record(items):
    """items: [(what, kind, ms), ...] – egy kötegben, egyetlen adatbázis-írással."""
    if not items:
        return
    hour = int(time.time() // 3600)
    agg = {}
    for what, kind, ms in items:
        a = agg.setdefault(what, {**dict.fromkeys(KINDS, 0), "ms": 0.0})
        a[kind] += 1
        a["ms"] += ms or 0.0
    rows, args = [], []
    for what, a in agg.items():
        rows.append("(?,?,?,?,?,?,?,?)")
        args += [hour, what, a["ok"], a["e401"], a["e429"], a["eother"], a["enet"], a["ms"]]
    try:
        db.run("INSERT INTO kreta_stats(hour,what,ok,e401,e429,eother,enet,ms) VALUES " + ",".join(rows) +
               " ON CONFLICT(hour,what) DO UPDATE SET ok=kreta_stats.ok+excluded.ok, e401=kreta_stats.e401+excluded.e401, "
               "e429=kreta_stats.e429+excluded.e429, eother=kreta_stats.eother+excluded.eother, "
               "enet=kreta_stats.enet+excluded.enet, ms=kreta_stats.ms+excluded.ms", args)
        if time.time() - _purged[0] > 3600:
            _purged[0] = time.time()
            db.run("DELETE FROM kreta_stats WHERE hour<?", (hour - KEEP_HOURS,))
    except Exception as e:  # a statisztika nem fontosabb az adatnál
        print(f"[mérés] nem sikerült menteni: {e}")


def user_state(user, lost, fresh):
    """A felhasználó KRÉTA-kapcsolatának állapota (users.kreta_lost): csak változáskor ír."""
    try:
        if lost and not user["kreta_lost"]:
            db.run("UPDATE users SET kreta_lost=? WHERE id=? AND kreta_lost IS NULL", (time.time(), user["id"]))
        elif fresh and not lost and user["kreta_lost"]:
            db.run("UPDATE users SET kreta_lost=NULL WHERE id=?", (user["id"],))
    except Exception as e:
        print(f"[mérés] felhasználói állapot: {e}")


def summary(now=None):
    """Az állapotfigyelő adatai: óránként az elmúlt 24 óra, adatonként az elmúlt 24 és 1 óra."""
    now = now or time.time()
    hour = int(now // 3600)
    rows = db.all_("SELECT * FROM kreta_stats WHERE hour>?", (hour - 24,))
    per = {}
    hours = {h: {"hour": h, "ok": 0, "err": 0} for h in range(hour - 23, hour + 1)}
    for r in rows:
        for span, cond in (("d", True), ("h", r["hour"] == hour)):
            if not cond:
                continue
            a = per.setdefault(r["what"], {}).setdefault(span, {**dict.fromkeys(KINDS, 0), "ms": 0.0})
            for k in KINDS:
                a[k] += r[k]
            a["ms"] += r["ms"]
        if r["what"] != "token" and r["hour"] in hours:
            hours[r["hour"]]["ok"] += r["ok"]
            hours[r["hour"]]["err"] += r["e401"] + r["e429"] + r["eother"] + r["enet"]
    out = {}
    for what, spans in per.items():
        out[what] = {}
        for span, a in spans.items():
            answered = a["ok"] + a["e401"] + a["e429"] + a["eother"]
            total = answered + a["enet"]
            out[what][span] = {**{k: a[k] for k in KINDS}, "total": total, "avgMs": round(a["ms"] / answered) if answered else None}
    return {"items": out, "hours": [{**v, "ts": v["hour"] * 3600} for v in hours.values()]}
