"""Rendszeres takarítás (adatmegőrzés): a kérések közben óránként egyszer fut le folyamatonként, külön ütemező nélkül.

- a régi belépési próbálkozások törlése (ezek csak lenyomatot tárolnak, de ne gyűljenek);
- inaktív fiókoknál a tárolt KRÉTA-adat törlése (CACHE_KEEP_DAYS): a következő belépéskor újra letöltődik;
- a nagyon régóta nem használt fiókok törlése (ACCOUNT_KEEP_DAYS), a fejlesztői és a letiltott fiókok kivételével
  (a letiltás így nem évül el; a letiltott fiók tárolt KRÉTA-adata viszont ugyanúgy törlődik).
Minden lépés ismételhető: ha több folyamat egyszerre futtatja, sem baj.
"""
import threading
import time

from . import db, security
from .config import ACCOUNT_KEEP_DAYS, ADMIN_EMAILS, CACHE_KEEP_DAYS

EVERY = 3600
_last = 0.0
_lock = threading.Lock()
LAST_USE = "COALESCE(last_seen, last_login, created)"


def run():
    """Egy takarítási kör. Visszaad: {"cache": törölt tárolt adatok, "accounts": törölt fiókok}."""
    now = time.time()
    security.purge_expired()
    out = {"cache": 0, "accounts": 0}
    if CACHE_KEEP_DAYS > 0:
        out["cache"] = db.run(f"DELETE FROM cache WHERE user_id IN (SELECT id FROM users WHERE {LAST_USE} < ?)",
                              (now - CACHE_KEEP_DAYS * 86400,)).rowcount
    if ACCOUNT_KEEP_DAYS > 0:
        out["accounts"] = db.run(
            f"DELETE FROM users WHERE {LAST_USE} < ? AND blocked IS NULL AND NOT (admin = 1 AND COALESCE(email, '') = ANY(?))",
            (now - ACCOUNT_KEEP_DAYS * 86400, list(ADMIN_EMAILS))).rowcount
    if out["cache"] or out["accounts"]:
        print(f"[adatmegőrzés] törölve: {out['cache']} tárolt KRÉTA-adat, {out['accounts']} régóta nem használt fiók")
    return out


def tick():
    """A kérések elején hívva: ha egy órája nem futott ebben a folyamatban, most lefut (a hibája a kérést nem zavarja)."""
    global _last
    if time.time() - _last < EVERY or not _lock.acquire(blocking=False):
        return
    try:
        _last = time.time()
        run()
    except Exception as e:  # noqa: BLE001 – a takarítás hibája ne akassza meg a kérést
        print(f"[adatmegőrzés] hiba: {type(e).__name__}: {e}")
    finally:
        _lock.release()
