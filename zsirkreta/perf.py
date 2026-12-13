"""Teljesítmény-beállítások menet közben (a fejlesztői oldalról): a KRÉTA-lekérdezés tempója és a gyorsítótár ideje.

Az adatbázisban vannak (site tábla, „perf” kulcs); minden szerverfolyamat legfeljebb 10 mp-en belül átveszi őket,
újraindítás nélkül. Az alapérték a config.py (és a környezeti változók) szerinti induló érték.
"""
import json
import time

from . import config as C
from . import db

DEFAULTS = {
    "parallel": C.PARALLEL, "stagger": C.STAGGER, "minGap": C.MIN_GAP, "cooldown": C.COOLDOWN_429,
    "forceMinAge": C.FORCE_MIN_AGE, "autoRefresh": 60, "cacheTtl": dict(C.CACHE_TTL),
}
# (legkisebb, legnagyobb, típus)
LIMITS = {
    "parallel": (1, 16, int), "stagger": (0, 1, float), "minGap": (0, 10, float), "cooldown": (30, 3600, int),
    "forceMinAge": (10, 600, int), "autoRefresh": (30, 900, int),
}
TTL_LIMITS = (30, 7 * 86400)
LABELS = {
    "parallel": "Párhuzamos KRÉTA-kérések", "stagger": "Indulási késleltetés (mp)", "minGap": "Szünet két köteg között (mp)",
    "cooldown": "Szünet 429 után (mp)", "forceMinAge": "Kézi frissítés legfeljebb (mp-enként)", "autoRefresh": "Automatikus frissítés (mp)",
}
_cache = {"at": 0.0, "val": None}


def _num(v, lo, hi, typ, default):
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return default
    v = typ(v)
    return min(hi, max(lo, v))


def sanitize(d):
    d = d if isinstance(d, dict) else {}
    out = {k: _num(d.get(k), *LIMITS[k], DEFAULTS[k]) for k in LIMITS}
    ttl = d.get("cacheTtl") if isinstance(d.get("cacheTtl"), dict) else {}
    out["cacheTtl"] = {k: _num(ttl.get(k), *TTL_LIMITS, int, v) for k, v in DEFAULTS["cacheTtl"].items()}
    return out


def get(fresh=False):
    if fresh or _cache["val"] is None or time.time() - _cache["at"] > 10:
        try:
            row = db.one("SELECT body FROM site WHERE key='perf'")
            _cache["val"] = sanitize(json.loads(row["body"])) if row else sanitize({})
        except Exception as e:  # adatbázis-hiba: a legutóbbi (vagy az alap) érték marad
            print(f"[teljesítmény] nem olvasható: {e}")
            _cache["val"] = _cache["val"] or sanitize({})
        _cache["at"] = time.time()
    return _cache["val"]


def sync():
    """A beállítások érvényesítése ebben a folyamatban (a kreta.py és a data.py a config értékeit olvassa)."""
    v = get()
    C.PARALLEL, C.STAGGER, C.MIN_GAP = v["parallel"], v["stagger"], v["minGap"]
    C.COOLDOWN_429, C.FORCE_MIN_AGE = v["cooldown"], v["forceMinAge"]
    C.CACHE_TTL = dict(v["cacheTtl"])
    return v


def save(d):
    clean = sanitize(d)
    db.run("INSERT INTO site(key,body,updated) VALUES('perf',?,?) "
           "ON CONFLICT(key) DO UPDATE SET body=excluded.body, updated=excluded.updated", (json.dumps(clean), time.time()))
    _cache["val"], _cache["at"] = clean, time.time()
    sync()
    return clean


def diff(old, new):
    """A változás olvashatóan a naplóba."""
    parts = [f"{LABELS[k]}: {old[k]} → {new[k]}" for k in LIMITS if old[k] != new[k]]
    parts += [f"Gyorsítótár ({k}): {old['cacheTtl'][k]} → {new['cacheTtl'][k]} mp" for k in new["cacheTtl"] if old["cacheTtl"].get(k) != new["cacheTtl"][k]]
    return "; ".join(parts) or None
