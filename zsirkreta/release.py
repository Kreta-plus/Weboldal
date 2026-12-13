"""Kiadás-információ a fejlesztői oldalhoz: a futó kód git-verziója, a folyamat indulása, a felület verziója."""
import hashlib
import os
import platform
import subprocess
import time

from .config import BASE_DIR, PUBLIC_DIR

STARTED = time.time()
# a felület fájljai (ugyanazok, amiket a service worker is eltárol); a verzió ezek tartalmából számolt hash
ASSET_EXT = (".html", ".js", ".css", ".svg", ".png", ".otf", ".woff2", ".webmanifest")
_assets = {"sig": None, "files": [], "hash": "", "checked": 0.0}


def assets():
    """(fájllista, verzió): a fájlok módosítási ideje alapján legfeljebb 5 mp-enként ellenőrizve, csak változáskor olvasva."""
    now = time.time()
    if now - _assets["checked"] > 5 or _assets["sig"] is None:
        _assets["checked"] = now
        found = sorted(f for f in PUBLIC_DIR.rglob("*") if f.is_file() and f.suffix in ASSET_EXT and f.name != "aszf.html")
        sig = tuple((f.as_posix(), f.stat().st_mtime_ns, f.stat().st_size) for f in found)
        if sig != _assets["sig"]:
            h, files = hashlib.sha256(), []
            for f in found:
                rel = f.relative_to(PUBLIC_DIR).as_posix()
                h.update(rel.encode() + b"\0" + f.read_bytes())
                files.append("/" if rel == "index.html" else "/" + rel)
            _assets.update(sig=sig, files=files, hash=h.hexdigest()[:12])
    return _assets["files"], _assets["hash"]


def _git(*args):
    try:
        r = subprocess.run(["git", "-C", str(BASE_DIR), *args], capture_output=True, text=True, timeout=3)
        return r.stdout.strip() if r.returncode == 0 else ""
    except (OSError, subprocess.SubprocessError):
        return ""


def _head():
    """A futó kód commitja. Ha a git nem futtatható (pl. jogosultság), a .git fájljaiból olvassuk a hash-t."""
    out = _git("log", "-1", "--format=%H%x1f%ct%x1f%s")
    branch = _git("rev-parse", "--abbrev-ref", "HEAD")
    if out:
        sha, ts, subject = (out.split("\x1f") + ["", ""])[:3]
        return {"commit": sha, "committed": float(ts) if ts.isdigit() else None, "subject": subject, "branch": branch or None}
    try:
        head = (BASE_DIR / ".git" / "HEAD").read_text().strip()
        if head.startswith("ref: "):
            ref = head[5:]
            branch = ref.rsplit("/", 1)[-1]
            p = BASE_DIR / ".git" / ref
            if p.exists():
                head = p.read_text().strip()
            else:
                packed = (BASE_DIR / ".git" / "packed-refs").read_text().splitlines()
                head = next((l.split()[0] for l in packed if l.endswith(" " + ref)), "")
        return {"commit": head or None, "committed": None, "subject": None, "branch": branch or None}
    except OSError:
        return {"commit": None, "committed": None, "subject": None, "branch": None}


HEAD = _head()  # induláskor: ez a kód fut, akkor is, ha közben git pull volt


def info():
    disk = _head()
    return {**HEAD, "started": STARTED, "pid": os.getpid(), "python": platform.python_version(),
            "uiVersion": assets()[1], "pendingCommit": disk["commit"] if disk["commit"] and disk["commit"] != HEAD["commit"] else None}
