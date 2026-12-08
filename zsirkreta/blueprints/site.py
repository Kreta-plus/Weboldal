"""Az egész oldal beállításai: a nyilvános rész mindenkinek, a szerkesztés és a statisztika csak fejlesztőknek."""
import os
import time

from flask import Blueprint, g, jsonify, request

from .. import db, discord, monitoring, security, site
from ..config import ADMIN_EMAILS, DB_PATH, DEMO_ENABLED, DEV_CODE, DEV_CODE_OFF, GLITCHTIP_ENV
from ..demo import DEMO_INST

bp = Blueprint("site", __name__, url_prefix="/api/site")


@bp.get("")
def public():
    return jsonify(site.public())


def _count(sql, *args):
    return db.one(sql, args)[0]


@bp.get("/admin")
@security.admin_required
def admin_get():
    now = time.time()
    devs = []
    for email in sorted(ADMIN_EMAILS):
        row = db.one("SELECT name, admin, last_login FROM users WHERE email=?", (email,))
        devs.append({"email": email, "claimed": bool(row and row["admin"]), "name": row["name"] if row else None,
                     "lastLogin": row["last_login"] if row else None})
    s = site.get()
    return jsonify(
        settings=s,
        maintenanceStatus=site.maintenance_status(s),
        stats={
            "users": _count("SELECT COUNT(*) FROM users WHERE inst<>?", DEMO_INST),
            "newWeek": _count("SELECT COUNT(*) FROM users WHERE inst<>? AND created>?", DEMO_INST, now - 7 * 86400),
            "active24h": _count("SELECT COUNT(*) FROM users WHERE last_seen>?", now - 86400),
            "active7d": _count("SELECT COUNT(*) FROM users WHERE last_seen>?", now - 7 * 86400),
            "email": _count("SELECT COUNT(*) FROM users WHERE email IS NOT NULL"),
            "demo": _count("SELECT COUNT(*) FROM users WHERE inst=?", DEMO_INST),
            "active30d": _count("SELECT COUNT(*) FROM users WHERE inst<>? AND last_seen>?", DEMO_INST, now - 30 * 86400),
            "newMonth": _count("SELECT COUNT(*) FROM users WHERE inst<>? AND created>?", DEMO_INST, now - 30 * 86400),
            "schools": _count("SELECT COUNT(DISTINCT inst) FROM users WHERE inst<>?", DEMO_INST),
            "shared": _count("SELECT COUNT(*) FROM shared_items WHERE inst<>?", DEMO_INST),
            "sharedHw": _count("SELECT COUNT(*) FROM shared_items WHERE inst<>? AND kind='hw'", DEMO_INST),
            "sharedWeek": _count("SELECT COUNT(*) FROM shared_items WHERE inst<>? AND created>?", DEMO_INST, now - 7 * 86400),
            "dbSize": _db_size(),
            "topSchools": [dict(r) for r in db.all_(
                "SELECT inst, COUNT(*) AS users, SUM(last_seen>?) AS active7d FROM users WHERE inst<>? GROUP BY inst ORDER BY users DESC, inst LIMIT 10",
                (now - 7 * 86400, DEMO_INST))],
        },
        devs=devs,
        system={"env": GLITCHTIP_ENV, "glitchtip": monitoring.enabled, "discordWebhook": discord.enabled(),
                "devCode": bool(DEV_CODE), "devCodeOff": DEV_CODE_OFF, "demoAllowed": DEMO_ENABLED},
    )


def _db_size():
    """Az adatbázis mérete bájtban (a WAL-lal együtt)."""
    return sum(os.path.getsize(f"{DB_PATH}{x}") for x in ("", "-wal", "-shm") if os.path.exists(f"{DB_PATH}{x}"))


# ---- felhasználók: keresés, kiléptetés minden eszközről, törlés ----
def _like(q):
    return "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


@bp.get("/admin/users")
@security.admin_required
def admin_users():
    q = (request.args.get("q") or "").strip()[:80]
    where, args = "", []
    if q:
        where = "WHERE name LIKE ? ESCAPE '\\' OR inst LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\' OR username LIKE ? ESCAPE '\\'"
        args = [_like(q)] * 4
    rows = db.all_(f"""SELECT u.id, u.name, u.inst, u.username, u.email, u.admin, u.created, u.last_login, u.last_seen,
                              (SELECT COUNT(*) FROM shared_items s WHERE s.author_id=u.id) AS shared
                       FROM users u {where} ORDER BY COALESCE(u.last_seen, u.last_login, u.created) DESC LIMIT 50""", args)
    total = _count(f"SELECT COUNT(*) FROM users {where}", *args)
    me = g.user["id"]
    return jsonify(total=total, users=[{
        "id": r["id"], "name": r["name"] or "", "inst": r["inst"], "username": r["username"] or "", "email": r["email"] or "",
        "admin": security.is_admin(r), "demo": r["inst"] == DEMO_INST, "created": r["created"], "lastLogin": r["last_login"],
        "lastSeen": r["last_seen"], "shared": r["shared"], "me": r["id"] == me} for r in rows])


def _target(uid):
    r = db.one("SELECT id, email, admin, inst FROM users WHERE id=?", (uid,))
    if not r:
        return None, (jsonify(error="Nincs ilyen felhasználó"), 404)
    if r["id"] == g.user["id"]:
        return None, (jsonify(error="A saját fiókodat a Beállításokban kezeld"), 400)
    if security.is_admin(r):
        return None, (jsonify(error="Fejlesztői fiókot innen nem lehet kezelni"), 403)
    return r, None


@bp.post("/admin/users/<int:uid>/logout")
@security.admin_required
def admin_user_logout(uid):
    r, err = _target(uid)
    if err:
        return err
    db.run("UPDATE users SET gen=gen+1 WHERE id=?", (uid,))  # minden eddigi süti érvénytelen
    return jsonify(ok=True)


@bp.delete("/admin/users/<int:uid>")
@security.admin_required
def admin_user_delete(uid):
    r, err = _target(uid)
    if err:
        return err
    db.run("DELETE FROM users WHERE id=?", (uid,))  # a beállítások, a gyorsítótár és a közös felírásai is törlődnek
    return jsonify(ok=True)


# ---- közös felírások moderálása (minden iskolából) ----
@bp.get("/admin/shared")
@security.admin_required
def admin_shared():
    q = (request.args.get("q") or "").strip()[:80]
    where, args = "", []
    if q:
        where = ("WHERE s.inst LIKE ? ESCAPE '\\' OR s.target LIKE ? ESCAPE '\\' OR s.text LIKE ? ESCAPE '\\' "
                 "OR s.subject LIKE ? ESCAPE '\\' OR s.author_name LIKE ? ESCAPE '\\'")
        args = [_like(q)] * 5
    rows = db.all_(f"SELECT s.* FROM shared_items s {where} ORDER BY s.created DESC LIMIT 100", args)
    total = _count(f"SELECT COUNT(*) FROM shared_items s {where}", *args)
    return jsonify(total=total, items=[{
        "id": r["id"], "inst": r["inst"], "scope": r["scope"], "target": r["target"], "kind": r["kind"], "subject": r["subject"],
        "date": r["date"], "text": r["text"], "author": r["author_name"] or "", "authorId": r["author_id"], "created": r["created"],
        "demo": r["inst"] == DEMO_INST} for r in rows])


@bp.delete("/admin/shared/<int:iid>")
@security.admin_required
def admin_shared_delete(iid):
    if not db.run("DELETE FROM shared_items WHERE id=?", (iid,)).rowcount:
        return jsonify(error="Nincs ilyen bejegyzés"), 404
    return jsonify(ok=True)


@bp.put("/admin")
@security.admin_required
def admin_put():
    d = request.get_json(silent=True)
    if not isinstance(d, dict):
        return jsonify(error="Érvénytelen kérés"), 400
    inv = d.get("discordInvite")
    if inv is not None and not site.valid_invite(inv.strip() if isinstance(inv, str) else inv):
        return jsonify(error="A Discord-meghívó így nézzen ki: https://discord.gg/…"), 400
    clean = site.sanitize({**site.get(), **d})
    if clean["maintenanceFrom"] and clean["maintenanceUntil"] and clean["maintenanceUntil"] <= clean["maintenanceFrom"]:
        return jsonify(error="A karbantartás vége legyen később, mint a kezdete"), 400
    saved = site.save(clean)
    return jsonify(settings=saved, maintenanceStatus=site.maintenance_status(saved))
