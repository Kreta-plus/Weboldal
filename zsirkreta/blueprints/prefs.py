"""Személyes beállítások: nevek, becenevek, tanár- és tantárgynevek, téma, egyedi CSS."""
import json
import re
import time

from flask import Blueprint, g, jsonify, request

from .. import db, security

bp = Blueprint("prefs", __name__, url_prefix="/api/prefs")

DEFAULTS = {
    "displayName": "",
    "nickname": "",
    "emoji": "🎓",
    "theme": "dark",          # auto | dark | light | amoled
    "palette": "desk",        # desk | ocean | forest | grape | rose | slate | midnight | sunset | teal | sand | ice | neon
    "bgStyle": "flat",        # flat | glow | dots | grid
    "cardStyle": "fill",      # fill | outline | glass
    "accent": "#ffe14d",
    "density": "normal",      # compact | normal | cozy
    "fontScale": 1.0,
    "radius": 16,
    "transition": "fade",     # oldalváltás: none | fade | slide | rise | zoom | blur | wipe
    "transitionMs": 250,      # az egész oldalváltás hossza (ms)
    "startView": "dashboard",
    "targetAvg": 4.5,
    "weighted": True,         # súlyozott átlag (SulySzazalekErteke)
    "customCss": "",
    "subjectNames": {},
    "teacherNames": {},
    "subjectGoals": {},
    "hiddenSubjects": [],
    "myHomework": [],         # saját házik: {id, subject, date, text, done}
    "myTests": [],            # saját dolgozatok: {id, subject, date, topic}
    "packItems": {},          # tantárgy -> ["füzet", "tankönyv", ...]
    "packAll": [],            # minden órához vinni valók (pl. tolltartó)
    "packLayout": "list",     # list | grid | check | strip
    "funnyQuips": True,       # vicces szöveg a kezdőlapon a holnapi órák alapján
    "goodStudent": False,     # jótanuló mód: minden jegy 5-ösként látszik (csak a kijelzőn)
    "devMode": False,         # developer mód
    "devFillLessons": False,  # fejlesztői: ha holnap nincs óra, véletlen órákkal tölti fel
    "devFillTimetable": False,  # fejlesztői: az üres tanítási napokat teszt órákkal tölti fel az órarendben
    # a kezdőlap blokkjai: a lista sorrendje a megjelenés sorrendje, ami nincs benne, az rejtett
    "widgets": ["quip", "avg", "next", "grades", "homework", "tests", "trend", "subjects", "absences"],
    "widgetSizes": {},        # blokk -> szélesség: s (1/3) | m (1/2) | l (2/3) | f (teljes); ami hiányzik, az alapméretű
    "layoutV": 1,             # a kezdőlap-elrendezés változata (régi beállítások átalakításához)
    # miről jöjjön rendszerértesítés (hogy ezen az eszközön be van-e kapcsolva, azt a böngésző tárolja: notify.js)
    "notifyKinds": ["grades", "homework", "tests", "lessons", "absences", "notes"],
}

WIDGET_SIZES = {"s", "m", "l", "f"}

THEMES = {"auto", "dark", "light", "amoled"}
PALETTES = {"desk", "ocean", "forest", "grape", "rose", "slate", "midnight", "sunset", "teal", "sand", "ice", "neon"}
BG_STYLES = {"flat", "glow", "dots", "grid"}
CARD_STYLES = {"fill", "outline", "glass"}
DENSITY = {"compact", "normal", "cozy"}
TRANSITIONS = {"none", "fade", "slide", "rise", "zoom", "blur", "wipe"}
VIEWS = {"dashboard", "grades", "stats", "timetable", "homework", "absences", "notes", "names", "planner", "pack", "settings", "contact"}


def _str(v, n):
    return v.strip()[:n] if isinstance(v, str) else ""


def _map(v, n=300):
    if not isinstance(v, dict):
        return {}
    out = {}
    for k, val in list(v.items())[:n]:
        if isinstance(k, str) and isinstance(val, str) and val.strip():
            out[k[:120]] = val.strip()[:80]
    return out


def clean_css(css):
    css = _str(css, 20000) if css else ""
    css = re.sub(r"@import[^;]*;?", "", css, flags=re.I)
    css = re.sub(r"expression\s*\(|javascript:|</?style|behavior\s*:|-moz-binding", "", css, flags=re.I)
    # külső url()-k tiltása, csak data: engedett
    css = re.sub(r"url\(\s*['\"]?(?!data:)[^)]*\)", "none", css, flags=re.I)
    return css


def _plans(v, textkey):
    out = []
    if not isinstance(v, list):
        return out
    for x in v[:300]:
        if not isinstance(x, dict):
            continue
        date = _str(x.get("date"), 10)
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
            continue
        item = {
            "id": _str(x.get("id"), 40) or str(int(time.time() * 1000)),
            "subject": _str(x.get("subject"), 120),
            "date": date,
            textkey: _str(x.get(textkey), 500),
        }
        if textkey == "text":
            item["done"] = bool(x.get("done"))
        out.append(item)
    return out


def sanitize(d):
    out = dict(DEFAULTS)
    if not isinstance(d, dict):
        return out
    out["displayName"] = _str(d.get("displayName"), 60)
    out["nickname"] = _str(d.get("nickname"), 40)
    out["emoji"] = _str(d.get("emoji"), 8) or DEFAULTS["emoji"]
    out["theme"] = d.get("theme") if d.get("theme") in THEMES else "dark"
    out["palette"] = d.get("palette") if d.get("palette") in PALETTES else "desk"
    out["bgStyle"] = d.get("bgStyle") if d.get("bgStyle") in BG_STYLES else "flat"
    out["cardStyle"] = d.get("cardStyle") if d.get("cardStyle") in CARD_STYLES else "fill"
    acc = d.get("accent")
    out["accent"] = acc if isinstance(acc, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", acc) else DEFAULTS["accent"]
    out["density"] = d.get("density") if d.get("density") in DENSITY else "normal"
    out["transition"] = d.get("transition") if d.get("transition") in TRANSITIONS else "fade"
    try:
        out["fontScale"] = min(1.3, max(0.8, float(d.get("fontScale", 1.0))))
        out["radius"] = int(min(28, max(0, float(d.get("radius", 16)))))
        out["transitionMs"] = int(min(800, max(100, float(d.get("transitionMs", 250)))))
        out["targetAvg"] = min(5.0, max(1.0, float(d.get("targetAvg", 4.5))))
    except (TypeError, ValueError):
        pass
    out["startView"] = d.get("startView") if d.get("startView") in VIEWS else "dashboard"
    out["weighted"] = bool(d.get("weighted", True))
    out["customCss"] = clean_css(d.get("customCss"))
    out["subjectNames"] = _map(d.get("subjectNames"))
    out["teacherNames"] = _map(d.get("teacherNames"))
    goals = {}
    if isinstance(d.get("subjectGoals"), dict):
        for k, v in list(d["subjectGoals"].items())[:200]:
            try:
                goals[str(k)[:120]] = min(5.0, max(1.0, float(v)))
            except (TypeError, ValueError):
                pass
    out["subjectGoals"] = goals
    hs = d.get("hiddenSubjects")
    out["hiddenSubjects"] = [_str(x, 120) for x in hs[:200] if isinstance(x, str)] if isinstance(hs, list) else []
    out["myHomework"] = _plans(d.get("myHomework"), "text")
    out["myTests"] = _plans(d.get("myTests"), "topic")
    pack = {}
    if isinstance(d.get("packItems"), dict):
        for k, v in list(d["packItems"].items())[:200]:
            if isinstance(k, str) and isinstance(v, list):
                items = [_str(x, 60) for x in v[:40] if isinstance(x, str) and x.strip()]
                if items:
                    pack[k[:120]] = items
    out["packItems"] = pack
    pa = d.get("packAll")
    out["packAll"] = [_str(x, 60) for x in pa[:40] if isinstance(x, str) and x.strip()] if isinstance(pa, list) else []
    out["packLayout"] = d.get("packLayout") if d.get("packLayout") in {"list", "grid", "check", "strip"} else "list"
    out["goodStudent"] = bool(d.get("goodStudent", False))
    out["devMode"] = bool(d.get("devMode", False))
    out["devFillLessons"] = out["devMode"] and bool(d.get("devFillLessons", False))
    out["devFillTimetable"] = out["devMode"] and bool(d.get("devFillTimetable", False))
    w = d.get("widgets")
    allowed = set(DEFAULTS["widgets"])
    widgets = list(dict.fromkeys(x for x in w if x in allowed)) if isinstance(w, list) else list(DEFAULTS["widgets"])
    # régi beállítások: a vicces szöveg külön kapcsoló volt, most a kezdőlap egyik blokkja (alapból legfelül)
    if isinstance(w, list) and "layoutV" not in d and d.get("funnyQuips", True) and "quip" not in widgets:
        widgets.insert(0, "quip")
    out["widgets"] = widgets
    out["funnyQuips"] = "quip" in widgets
    ws = d.get("widgetSizes")
    out["widgetSizes"] = {k: v for k, v in ws.items() if k in allowed and v in WIDGET_SIZES} if isinstance(ws, dict) else {}
    nk = d.get("notifyKinds")
    kinds = set(DEFAULTS["notifyKinds"])
    out["notifyKinds"] = list(dict.fromkeys(x for x in nk if x in kinds)) if isinstance(nk, list) else list(DEFAULTS["notifyKinds"])
    return out


def load(uid):
    """A felhasználó beállításai, megtisztítva (a hiányzók alapértékkel)."""
    row = db.one("SELECT body FROM prefs WHERE user_id=?", (uid,))
    try:
        data = json.loads(row["body"]) if row else {}
    except ValueError:
        data = {}
    return sanitize(data)


@bp.get("")
@security.login_required
def get_prefs():
    return jsonify(load(g.user["id"]))


@bp.put("")
@security.login_required
def put_prefs():
    clean = sanitize(request.get_json(silent=True))
    db.run(
        "INSERT INTO prefs(user_id,body,updated) VALUES(?,?,?) "
        "ON CONFLICT(user_id) DO UPDATE SET body=excluded.body, updated=excluded.updated",
        (g.user["id"], json.dumps(clean, ensure_ascii=False), time.time()),
    )
    return jsonify(clean)
