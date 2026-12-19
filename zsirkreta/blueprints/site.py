"""Az egész oldal beállításai: a nyilvános rész mindenkinek, a szerkesztés és a statisztika csak fejlesztőknek."""
import datetime as dt
import io
import json
import time

from flask import Blueprint, g, jsonify, request, send_file

from .. import adminlog, db, discord, kreta, metrics, monitoring, perf, release, security, site
from ..config import ADMIN_EMAILS, DEMO_ENABLED, DEV_CODE, DEV_CODE_OFF, GLITCHTIP_ENV, SW_ENABLED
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
        announcementStatus=site.announcement_status(s),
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
                "SELECT inst, COUNT(*) AS users, COUNT(*) FILTER (WHERE last_seen>?) AS active7d FROM users WHERE inst<>? GROUP BY inst ORDER BY users DESC, inst LIMIT 10",
                (now - 7 * 86400, DEMO_INST))],
        },
        android=_android(now),
        devs=devs,
        system={"env": GLITCHTIP_ENV, "glitchtip": monitoring.enabled, "discordWebhook": discord.enabled(),
                "devCode": bool(DEV_CODE), "devCodeOff": DEV_CODE_OFF, "demoAllowed": DEMO_ENABLED, "swEnabled": SW_ENABLED},
        release=_release(now),
    )


def _android(now):
    """Az androidos app használata: a diákok (teszt fiók nélkül) az app X-KP-App fejléce alapján."""
    d7, d30 = now - 7 * 86400, now - 30 * 86400
    r = db.one("""SELECT COUNT(*) FILTER (WHERE android_first IS NOT NULL) AS users,
                         COUNT(*) FILTER (WHERE android_first>?) AS new_month,
                         COUNT(*) FILTER (WHERE android_first>?) AS new_week,
                         COUNT(*) FILTER (WHERE android_seen>?) AS active24h,
                         COUNT(*) FILTER (WHERE android_seen>?) AS active7d,
                         COUNT(*) FILTER (WHERE android_seen>?) AS active30d,
                         COUNT(*) FILTER (WHERE android_seen>? AND web_seen>?) AS both7d,
                         COUNT(*) FILTER (WHERE web_seen>?) AS web7d,
                         COUNT(*) FILTER (WHERE last_seen>?) AS all7d
                  FROM users WHERE inst<>?""", (d30, d7, now - 86400, d7, d30, d7, d7, d7, d7, DEMO_INST))
    vers = db.all_("""SELECT android_ver AS v, COUNT(*) AS n, MAX(android_seen) AS seen FROM users
                      WHERE inst<>? AND android_seen>? AND android_ver IS NOT NULL GROUP BY android_ver""", (DEMO_INST, d30))
    def key(v):  # „2.10” > „2.9”, és az előzetes kiadás („2.7-pre1”) a „2.7” elé kerül
        base, _, pre = v.partition("-")
        return [int(p) if p.isdigit() else -1 for p in base.split(".")], 0 if pre else 1, pre
    vers = sorted(vers, key=lambda x: key(x["v"]), reverse=True)
    demo = _count("SELECT COUNT(*) FROM users WHERE inst=? AND android_first IS NOT NULL", DEMO_INST)
    return {"users": r["users"], "newMonth": r["new_month"], "newWeek": r["new_week"], "active24h": r["active24h"],
            "active7d": r["active7d"], "active30d": r["active30d"], "both7d": r["both7d"], "only7d": r["active7d"] - r["both7d"],
            "web7d": r["web7d"], "all7d": r["all7d"], "demo": demo,
            "versions": [{"ver": x["v"], "users": x["n"], "seen": x["seen"], "latest": i == 0} for i, x in enumerate(vers)]}


def _release(now):
    """A futó kiadás és hogy az elmúlt 7 napban aktív diákok melyik felület-verziót használták legutóbb."""
    info = release.info()
    rows = db.all_("SELECT client_ver AS v, COUNT(*) AS n, MAX(last_seen) AS seen FROM users WHERE last_seen>? AND client_ver IS NOT NULL "
                   "GROUP BY client_ver ORDER BY MAX(last_seen) DESC LIMIT 8", (now - 7 * 86400,))
    unknown = _count("SELECT COUNT(*) FROM users WHERE last_seen>? AND client_ver IS NULL", now - 7 * 86400)
    return {**info, "clients": [{"ver": r["v"], "users": r["n"], "seen": r["seen"], "current": r["v"] == info["uiVersion"]} for r in rows],
            "clientsUnknown": unknown}


# ---- KRÉTA állapotfigyelő és teljesítmény-beállítások ----
@bp.get("/admin/kreta")
@security.admin_required
def admin_kreta():
    now = time.time()
    return jsonify(
        **metrics.summary(now),
        lost=_count("SELECT COUNT(*) FROM users WHERE kreta_lost IS NOT NULL AND inst<>? AND last_seen>?", DEMO_INST, now - 7 * 86400),
        lostNew=_count("SELECT COUNT(*) FROM users WHERE kreta_lost>? AND inst<>?", now - 86400, DEMO_INST),
        cooldowns=sum(1 for v in kreta._cooldown.values() if v > now),  # csak ebben a szerverfolyamatban
        perf=perf.get(fresh=True), perfDefaults=perf.DEFAULTS,
        perfLimits={**{k: v[:2] for k, v in perf.LIMITS.items()}, "cacheTtl": perf.TTL_LIMITS},
    )


@bp.put("/admin/perf")
@security.admin_required
def admin_perf():
    d = request.get_json(silent=True)
    if not isinstance(d, dict):
        return jsonify(error="Érvénytelen kérés"), 400
    old = perf.get(fresh=True)
    saved = perf.save({**old, **d, "cacheTtl": {**old["cacheTtl"], **(d.get("cacheTtl") if isinstance(d.get("cacheTtl"), dict) else {})}})
    if (diff := perf.diff(old, saved)):
        adminlog.add("perf", diff)
    return jsonify(perf=saved)


def _db_size():
    """Az adatbázis (az alkalmazás táblái) mérete bájtban."""
    return db.size()


# ---- felhasználók: keresés, kiléptetés minden eszközről, törlés ----
def _like(q):
    return "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


# a szűrők: kulcs -> SQL-feltétel (a paraméterek a kérésből csak ezeken a fix értékeken át jutnak be)
_LAST = "COALESCE(u.last_seen, u.last_login, u.created)"
_ACTIVE = {"24h": (f"{_LAST} > ?", 86400), "7d": (f"{_LAST} > ?", 7 * 86400), "30d": (f"{_LAST} > ?", 30 * 86400),
           "idle30": (f"{_LAST} <= ?", 30 * 86400), "idle90": (f"{_LAST} <= ?", 90 * 86400)}
_JOINED = {"24h": 86400, "7d": 7 * 86400, "30d": 30 * 86400}
_KIND = {"real": ("u.inst <> ?", True), "demo": ("u.inst = ?", True), "email": ("u.email IS NOT NULL", False),
         "admin": ("u.admin = 1", False), "blocked": ("u.blocked IS NOT NULL", False), "lost": ("u.kreta_lost IS NOT NULL", False)}
_PLATFORM = {"android": "u.android_seen IS NOT NULL", "web": "u.web_seen IS NOT NULL",
             "both": "u.android_seen IS NOT NULL AND u.web_seen IS NOT NULL", "webonly": "u.android_seen IS NULL"}
_SORT = {"active": f"{_LAST} DESC", "new": "u.created DESC", "old": "u.created ASC", "name": "u.name ASC NULLS LAST, u.id",
         "shared": "shared DESC, u.id", "inactive": f"{_LAST} ASC"}


def _schools():
    """Az iskolák a szűrőhöz: kód, név (valamelyik diák tárolt adatlapjáról) és a fiókok száma, a legtöbb fiókkal kezdve."""
    counts = db.all_("SELECT inst, COUNT(*) AS n FROM users GROUP BY inst ORDER BY n DESC, inst")
    names = {}
    for r in db.all_("""SELECT DISTINCT ON (u.inst) u.inst, c.body FROM users u JOIN cache c ON c.user_id=u.id AND c.ckey='tanulo'
                        ORDER BY u.inst, c.fetched_at DESC"""):
        try:
            d = json.loads(r["body"])
            names[r["inst"]] = ((d.get("Intezmeny") or {}).get("RovidNev") or d.get("IntezmenyNev") or "")[:80]
        except (ValueError, AttributeError, TypeError):
            pass
    return [{"inst": r["inst"], "name": "Teszt fiókok" if r["inst"] == DEMO_INST else names.get(r["inst"], ""), "n": r["n"]} for r in counts]


@bp.get("/admin/users")
@security.admin_required
def admin_users():
    a, now = request.args, time.time()
    q = (a.get("q") or "").strip()[:80]
    conds, args = [], []
    if q:
        # a felhasználónevet nem tároljuk, csak a lenyomatát: arra a pontos névvel lehet keresni
        conds.append("(u.name ILIKE ? ESCAPE '\\' OR u.inst ILIKE ? ESCAPE '\\' OR u.email ILIKE ? ESCAPE '\\' OR u.uname_hash = ?)")
        args += [_like(q)] * 3 + [security.lookup_hash(q)]
    if a.get("blocked") == "1":  # régi felület
        conds.append("u.blocked IS NOT NULL")
    if a.get("inst"):
        conds.append("u.inst = ?")
        args.append(a["inst"][:60])
    if a.get("active") in _ACTIVE:
        cond, ago = _ACTIVE[a["active"]]
        conds.append(cond)
        args.append(now - ago)
    if a.get("joined") in _JOINED:
        conds.append("u.created > ?")
        args.append(now - _JOINED[a["joined"]])
    if a.get("kind") in _KIND:
        cond, demo_arg = _KIND[a["kind"]]
        conds.append(cond)
        if demo_arg:
            args.append(DEMO_INST)
    if a.get("platform") in _PLATFORM:
        conds.append(_PLATFORM[a["platform"]])
    where = "WHERE " + " AND ".join(conds) if conds else ""
    order = _SORT.get(a.get("sort"), _SORT["active"])
    limit = min(max(a.get("limit", 50, type=int), 1), 500)
    rows = db.all_(f"""SELECT u.id, u.name, u.inst, u.username, u.email, u.admin, u.created, u.last_login, u.last_seen, u.blocked, u.blocked_reason, u.android_seen, u.android_ver, u.web_seen,
                              u.kreta_lost, (SELECT COUNT(*) FROM shared_items s WHERE s.author_id=u.id) AS shared
                       FROM users u {where} ORDER BY {order} LIMIT {limit}""", args)
    total = _count(f"SELECT COUNT(*) FROM users u {where}", *args)
    me = g.user["id"]
    return jsonify(total=total, schools=_schools() if a.get("schools") == "1" else None, users=[{
        "id": r["id"], "name": r["name"] or "", "inst": r["inst"], "username": "", "email": r["email"] or "",
        "admin": security.is_admin(r), "demo": r["inst"] == DEMO_INST, "created": r["created"], "lastLogin": r["last_login"],
        "lastSeen": r["last_seen"], "shared": r["shared"], "me": r["id"] == me, "kretaLost": r["kreta_lost"],
        "androidSeen": r["android_seen"], "androidVer": r["android_ver"] or "", "webSeen": r["web_seen"],
        "blocked": r["blocked"], "blockedReason": r["blocked_reason"] or ""} for r in rows])


def _target(uid):
    r = db.one("SELECT id, name, email, admin, inst, blocked FROM users WHERE id=?", (uid,))
    if not r:
        return None, (jsonify(error="Nincs ilyen felhasználó"), 404)
    if r["id"] == g.user["id"]:
        return None, (jsonify(error="A saját fiókodat a Beállításokban kezeld"), 400)
    if security.is_admin(r):
        return None, (jsonify(error="Fejlesztői fiókot innen nem lehet kezelni"), 403)
    return r, None


@bp.get("/admin/users/<int:uid>")
@security.admin_required
def admin_user_detail(uid):
    """Egy diák adatlapja a hibakereséshez: állapotok és időpontok. A KRÉTA-adatainak tartalmát (jegyek stb.) nem mutatja."""
    r = db.one("SELECT * FROM users WHERE id=?", (uid,))
    if not r:
        return jsonify(error="Nincs ilyen felhasználó"), 404
    cache = db.all_("SELECT ckey, fetched_at, LENGTH(body) AS size FROM cache WHERE user_id=? ORDER BY fetched_at DESC", (uid,))
    prefs = db.one("SELECT updated, LENGTH(body) AS size FROM prefs WHERE user_id=?", (uid,))
    return jsonify(
        id=r["id"], name=r["name"] or "", inst=r["inst"], username="", usernameHidden=bool(r["uname_hash"]), email=r["email"] or "",
        created=r["created"], lastLogin=r["last_login"], lastSeen=r["last_seen"], blocked=r["blocked"], blockedReason=r["blocked_reason"] or "",
        admin=security.is_admin(r), demo=r["inst"] == DEMO_INST, me=r["id"] == g.user["id"],
        emailToken=bool(r["rt_wrap"]), kretaLost=r["kreta_lost"], clientVer=r["client_ver"], uiVersion=release.assets()[1],
        webSeen=r["web_seen"], androidFirst=r["android_first"], androidSeen=r["android_seen"], androidVer=r["android_ver"] or "",
        shared=_count("SELECT COUNT(*) FROM shared_items WHERE author_id=?", uid),
        prefs={"updated": prefs["updated"], "size": prefs["size"]} if prefs else None,
        cache=[{"key": c["ckey"], "fetchedAt": c["fetched_at"], "size": c["size"]} for c in cache],
    )


@bp.post("/admin/users/<int:uid>/cache-clear")
@security.admin_required
def admin_user_cache_clear(uid):
    """A diák tárolt KRÉTA-adatainak törlése: a következő frissítéskor minden frissen jön (pl. beragadt, hibás adatnál)."""
    r = db.one("SELECT id, name, email, inst FROM users WHERE id=?", (uid,))
    if not r:
        return jsonify(error="Nincs ilyen felhasználó"), 404
    n = db.run("DELETE FROM cache WHERE user_id=?", (uid,)).rowcount
    adminlog.add("user.cache", f"Tárolt KRÉTA-adat törlése ({n} tétel)", adminlog.who(r))
    return jsonify(ok=True, deleted=n)


@bp.post("/admin/users/<int:uid>/logout")
@security.admin_required
def admin_user_logout(uid):
    r, err = _target(uid)
    if err:
        return err
    db.run("UPDATE users SET gen=gen+1 WHERE id=?", (uid,))  # minden eddigi süti érvénytelen
    adminlog.add("user.logout", "Kiléptetés minden eszközről", adminlog.who(r))
    return jsonify(ok=True)


@bp.post("/admin/users/<int:uid>/block")
@security.admin_required
def admin_user_block(uid):
    """Letiltás: azonnal kilépteti, nem léphet be újra (a KRÉTA-fiókja szerint sem), a közös felírásai rejtve. Az adatai megmaradnak."""
    r, err = _target(uid)
    if err:
        return err
    d = request.get_json(silent=True) or {}
    reason = d.get("reason").strip()[:200] if isinstance(d.get("reason"), str) else ""
    db.run("UPDATE users SET blocked=?, blocked_reason=?, gen=gen+1 WHERE id=?", (time.time(), reason or None, uid))
    adminlog.add("user.block", "Letiltás" + (f", oka: „{reason}”" if reason else " (ok nélkül)"), adminlog.who(r))
    return jsonify(ok=True)


@bp.post("/admin/users/<int:uid>/unblock")
@security.admin_required
def admin_user_unblock(uid):
    r, err = _target(uid)
    if err:
        return err
    db.run("UPDATE users SET blocked=NULL, blocked_reason=NULL WHERE id=?", (uid,))
    adminlog.add("user.unblock", "Letiltás feloldása", adminlog.who(r))
    return jsonify(ok=True)


@bp.delete("/admin/users/<int:uid>")
@security.admin_required
def admin_user_delete(uid):
    r, err = _target(uid)
    if err:
        return err
    n = db.one("SELECT COUNT(*) AS n FROM shared_items WHERE author_id=?", (uid,))["n"]
    db.run("DELETE FROM users WHERE id=?", (uid,))  # a beállítások, a gyorsítótár és a közös felírásai is törlődnek
    adminlog.add("user.delete", "Fiók törlése" + (f" ({n} közös felírásával együtt)" if n else ""), adminlog.who(r))
    return jsonify(ok=True)


# ---- közös felírások moderálása (minden iskolából) ----
@bp.get("/admin/shared")
@security.admin_required
def admin_shared():
    q = (request.args.get("q") or "").strip()[:80]
    where, args = "", []
    if q:
        where = ("WHERE s.inst ILIKE ? ESCAPE '\\' OR s.target ILIKE ? ESCAPE '\\' OR s.text ILIKE ? ESCAPE '\\' "
                 "OR s.subject ILIKE ? ESCAPE '\\' OR s.author_name ILIKE ? ESCAPE '\\'")
        args = [_like(q)] * 5
    rows = db.all_(f"SELECT s.*, (SELECT blocked FROM users WHERE id=s.author_id) AS author_blocked FROM shared_items s {where} ORDER BY s.created DESC LIMIT 100", args)
    total = _count(f"SELECT COUNT(*) FROM shared_items s {where}", *args)
    return jsonify(total=total, items=[{
        "id": r["id"], "inst": r["inst"], "scope": r["scope"], "target": r["target"], "kind": r["kind"], "subject": r["subject"],
        "date": r["date"], "text": r["text"], "author": r["author_name"] or "", "authorId": r["author_id"], "created": r["created"],
        "demo": r["inst"] == DEMO_INST, "authorBlocked": bool(r["author_blocked"])} for r in rows])


@bp.delete("/admin/shared/<int:iid>")
@security.admin_required
def admin_shared_delete(iid):
    r = db.one("SELECT * FROM shared_items WHERE id=?", (iid,))
    if not r:
        return jsonify(error="Nincs ilyen bejegyzés"), 404
    db.run("DELETE FROM shared_items WHERE id=?", (iid,))
    text = r["text"].replace("\n", " ")
    adminlog.add("shared.delete", f"Közös felírás törlése: {'házi' if r['kind'] == 'hw' else 'dolgozat'}, {r['subject']}, „{text[:80]}{'…' if len(text) > 80 else ''}”",
                 f"{r['inst']} · {r['target']} · felírta: {r['author_name'] or '?'}")
    return jsonify(ok=True)


# ---- műveletnapló ----
# Nem „/log?action=…”: azt a reklámblokkolók (EasyPrivacy: uBlock Origin, AdGuard, Brave) követőként letiltják,
# és a böngésző el sem küldi a kérést. A régi cím a még régi felületet futtató böngészőknek marad.
@bp.get("/admin/naplo")
@bp.get("/admin/log")
@security.admin_required
def admin_log():
    return jsonify(items=adminlog.recent(100, request.args.get("action") or None, request.args.get("actor") or None), actors=adminlog.actors())


# ---- biztonsági mentés: az adatbázis konzisztens pillanatképe JSON-ban (a titkosító kulcs, secret.key, nincs benne) ----
@bp.get("/admin/backup")
@security.admin_required
def admin_backup():
    key = f"backup:{g.user['id']}"
    if security.too_many_attempts(key, limit=5, window=3600):
        return jsonify(error="Óránként legfeljebb 5 mentés tölthető le, próbáld később"), 429
    security.record_attempt(key)
    # egy tranzakcióban olvasva: a futó adatbázisról is ép pillanatkép (teljes mentéshez a szerveren: pg_dump)
    body = {"format": "fecnify-backup", "version": 1, "created": time.time(), "tables": db.dump()}
    data = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode()
    adminlog.add("backup", f"Biztonsági mentés letöltése ({len(data) // 1024} kB)")
    name = f"fecnify-{dt.datetime.now(adminlog.TZ).strftime('%Y-%m-%d-%H%M')}.json"
    resp = send_file(io.BytesIO(data), mimetype="application/json", as_attachment=True, download_name=name)
    resp.headers["Cache-Control"] = "no-store"
    return resp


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
    if clean["announcementFrom"] and clean["announcementUntil"] and clean["announcementUntil"] <= clean["announcementFrom"]:
        return jsonify(error="A közlemény vége legyen később, mint a kezdete"), 400
    if clean["announcementAudience"] == "schools" and not clean["announcementSchools"]:
        return jsonify(error="Add meg, melyik iskoláknak szól a közlemény (KRÉTA-intézménykód, pl. klik035046001)"), 400
    old = site.get()
    saved = site.save(clean)
    if (diff := adminlog.settings_diff(old, saved)):
        adminlog.add("settings", diff)
    return jsonify(settings=saved, maintenanceStatus=site.maintenance_status(saved), announcementStatus=site.announcement_status(saved))
