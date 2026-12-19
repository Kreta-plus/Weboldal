"""Alkalmazás-gyár: blueprintek, biztonsági fejlécek, hibakezelők."""
import gzip
import hashlib
import json
import mimetypes
from pathlib import Path

from flask import Flask, Response, jsonify, request, send_from_directory
from werkzeug.middleware.proxy_fix import ProxyFix

from . import adminlog, db, maintenance, monitoring, release, security, site
from .config import PUBLIC_DIR, SW_ENABLED, TRUST_PROXY

mimetypes.add_type("application/manifest+json", ".webmanifest")

_sw_cache = {"ver": None, "src": ""}


def _sw_current():
    """A service worker kódja, frissen tartva: ha a felület fájljai változnak (pl. git pull szerver-újraindítás nélkül),
    legfeljebb 5 mp-en belül új verzió jön (a verzió a fájlok tartalmából számolt hash, lásd release.assets)."""
    files, ver = release.assets()
    if ver != _sw_cache["ver"]:
        _sw_cache["ver"], _sw_cache["src"] = ver, _sw_source(files, ver)
    return _sw_cache["src"]


def _sw_source(files, ver):
    """A service worker kódja. Ha bármelyik felületfájl változik (új kiadás), a böngésző új service workert lát,
    letölti az új fájlokat, és a következő indulástól azokat használja."""
    if not SW_ENABLED:  # fejlesztéskor: a korábban telepített service worker törli magát és a tárolt fájlokat
        return ("self.addEventListener('install', () => self.skipWaiting());\n"
                "self.addEventListener('activate', (e) => e.waitUntil((async () => {\n"
                "  for (const k of await caches.keys()) await caches.delete(k);\n"
                "  await self.registration.unregister();\n"
                "  for (const c of await self.clients.matchAll()) c.navigate(c.url);\n"
                "})()));\n")
    template = Path(__file__).with_name("sw.template.js").read_text(encoding="utf-8")
    ver = hashlib.sha256((ver + template).encode()).hexdigest()[:12]  # a service worker saját kódjának változása is új verzió
    # a /js/version.js nem fájl (a szerver adja): a többivel együtt tárolódik, így mindig a tárolt felület verzióját mondja
    return template.replace("__VERSION__", ver).replace("__ASSETS__", json.dumps(files + ["/js/version.js"]))


def create_app():
    monitoring.init()  # a Flask app előtt, hogy a Flask-integráció rákapcsolódjon
    app = Flask(__name__, static_folder=str(PUBLIC_DIR), static_url_path="")
    app.config["MAX_CONTENT_LENGTH"] = 512 * 1024
    if TRUST_PROXY:  # a proxy mögötti valódi IP (belépési korlát), HTTPS (Secure süti) és host (CSRF-ellenőrzés)
        app.wsgi_app = ProxyFix(app.wsgi_app, x_for=TRUST_PROXY, x_proto=TRUST_PROXY, x_host=TRUST_PROXY)
    db.init()

    from .blueprints.auth import bp as auth_bp
    from .blueprints.contact import bp as contact_bp
    from .blueprints.data import bp as data_bp
    from .blueprints.feedback import bp as feedback_bp
    from .blueprints.prefs import bp as prefs_bp
    from .blueprints.shared import bp as shared_bp
    from .blueprints.site import bp as site_bp

    app.register_blueprint(auth_bp)
    app.register_blueprint(contact_bp)
    app.register_blueprint(data_bp)
    app.register_blueprint(feedback_bp)
    app.register_blueprint(prefs_bp)
    app.register_blueprint(shared_bp)
    app.register_blueprint(site_bp)

    # karbantartás közben is működik: belépés, a nyilvános oldalbeállítások és az állapotjelző
    open_paths = ("/api/auth/", "/api/site", "/api/health")

    @app.before_request
    def _guard():
        if request.path.startswith("/api/"):
            maintenance.tick()  # adatmegőrzés: óránként egyszer (a régi adatok, próbálkozások törlése)
            bad = security.csrf_check()
            if bad or request.path.startswith(open_paths):
                return bad
            s = site.get()
            if site.maintenance_status(s) == "active" and not security.is_admin(security.load_session()):
                return jsonify(error=s["maintenanceText"], code="maintenance"), 503

    @app.after_request
    def _headers(resp):
        resp.headers["X-Content-Type-Options"] = "nosniff"
        resp.headers["X-Frame-Options"] = "DENY"
        resp.headers["Referrer-Policy"] = "no-referrer"
        resp.headers["Content-Security-Policy"] = (
            "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
            "script-src 'self'; connect-src 'self'; frame-ancestors 'none'"
        )
        if request.path.startswith("/api/"):
            resp.headers["Cache-Control"] = "no-store"
            _gzip(resp)
        elif request.path.endswith((".html", ".js", ".css", "/", "/aszf", ".webmanifest")):
            resp.headers["Cache-Control"] = "no-cache"
        return security.save_session(resp)  # belépés, token-megújítás: a munkamenet sütije

    def _gzip(resp):
        """Az API JSON-válaszai tömörítve mennek (a KRÉTA-adatok jól tömöríthetők: telefonos neten ez sokat gyorsít)."""
        if (resp.status_code != 200 or resp.direct_passthrough or resp.mimetype != "application/json"
                or "Content-Encoding" in resp.headers or "gzip" not in request.headers.get("Accept-Encoding", "")):
            return
        data = resp.get_data()
        if len(data) < 1400:
            return
        resp.set_data(gzip.compress(data, 5))
        resp.headers["Content-Encoding"] = "gzip"
        resp.vary.add("Accept-Encoding")

    @app.get("/sw.js")
    def service_worker():
        resp = Response(_sw_current(), mimetype="text/javascript")
        resp.headers["Cache-Control"] = "no-cache"
        return resp

    @app.get("/js/version.js")
    def ui_version():
        # a felület verziója: az api.js minden kéréshez elküldi (X-KP-V), így a fejlesztői oldal látja, ki fut még régin
        resp = Response(f'export const VERSION = "{release.assets()[1]}";\n', mimetype="text/javascript")
        resp.headers["Cache-Control"] = "no-cache"
        return resp

    @app.get("/")
    def index():
        return send_from_directory(app.static_folder, "index.html")

    @app.get("/aszf")
    def terms():
        return send_from_directory(app.static_folder, "aszf.html")

    @app.get("/api/health")
    def health():
        return jsonify(ok=True)

    @app.errorhandler(404)
    def _nf(e):
        if request.path.startswith("/api/"):
            return jsonify(error="Nem található"), 404
        return send_from_directory(app.static_folder, "index.html")

    @app.errorhandler(413)
    def _big(e):
        return jsonify(error="Túl nagy kérés"), 413

    @app.errorhandler(500)
    def _err(e):
        return jsonify(error="Szerverhiba"), 500

    security.purge_expired()
    adminlog.purge()
    from . import kreta
    kreta.scrub_stored()  # a régebben eltárolt adatlapokból is kikerülnek a személyes adatok
    kreta.hide_usernames()  # a régebben eltárolt felhasználónevek helyére a lenyomatuk kerül
    return app
