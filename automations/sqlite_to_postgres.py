"""Egyszeri átköltöztetés: a régi SQLite-adatbázis tartalma a PostgreSQL-be.

A PostgreSQL-kapcsolat adatait ugyanúgy a .env fájlból (vagy környezeti változóból) veszi, mint a szerver.
A táblákat a szerver kódja hozza létre; a már meglévő sorokat (azonos kulcs) nem írja felül, így újra is futtatható.
Csak üres (vagy egy korábbi átköltöztetéssel feltöltött) adatbázisba költöztet: ha a PostgreSQL-ben már olyan fiók van,
ami a régi adatbázisban nincs (pl. az új szerver már futott, és valaki belépett), leáll, mert az azonosítók összekeverednének.

    # diák verzió (alapból data/zsirkreta.db)
    .venv/bin/python automations/sqlite_to_postgres.py
    .venv/bin/python automations/sqlite_to_postgres.py --sqlite /utvonal/zsirkreta.db

    # tanári verzió (alapból tanar/data/kreta_tanar.db, a KT_DB_* / KP_DB_* beállításokkal)
    .venv/bin/python automations/sqlite_to_postgres.py --app tanar

Dockerben (a régi adatbázis a köteten van):
    docker compose run --rm zsirkreta python automations/sqlite_to_postgres.py --sqlite /data/zsirkreta.db
    docker compose --profile tanar run --rm tanar python automations/sqlite_to_postgres.py --app tanar --sqlite /data/kreta_tanar.db
"""
import argparse
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# táblánként: melyik oszlop melyik szülőtáblára mutat (a SQLite csak kapcsolatonként ellenőrizte az idegen kulcsokat,
# ezért lehetnek árva sorok: ezeket kihagyjuk, különben a PostgreSQL elutasítaná)
PARENTS = {"cache": "user_id", "prefs": "user_id", "shared_items": "author_id", "demo_state": "user_id",
           "pending_ops": "user_id", "audit": "user_id"}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--app", choices=("diak", "tanar"), default="diak")
    ap.add_argument("--sqlite", help="a régi SQLite-fájl útvonala")
    a = ap.parse_args()

    if a.app == "tanar":
        sys.path[:0] = [str(ROOT / "tanar"), str(ROOT)]  # a gitből: tanar/kreta_tanar, a Docker-képben: /app/kreta_tanar
        from kreta_tanar import db
        default = ROOT / "tanar" / "data" / "kreta_tanar.db"
    else:
        sys.path.insert(0, str(ROOT))
        from zsirkreta import db
        default = ROOT / "data" / "zsirkreta.db"
    src_path = Path(a.sqlite) if a.sqlite else default
    if not src_path.exists():
        raise SystemExit(f"Nincs ilyen SQLite-fájl: {src_path}")

    src = sqlite3.connect(f"file:{src_path}?mode=ro", uri=True)
    src.row_factory = sqlite3.Row
    have = {r[0] for r in src.execute("SELECT name FROM sqlite_master WHERE type='table'")}

    db.init()  # a PostgreSQL-táblák létrehozása (ha még nincsenek)
    print(f"{src_path} → PostgreSQL ({db.DB['host']}:{db.DB['port']}/{db.DB['name']}, séma: {db.DB['schema']})")
    with db.pool().connection() as pg:
        with pg.transaction():
            # az azonosítók ütközése ellen: a PostgreSQL-ben lévő minden fióknak a régi adatbázisban is ugyanígy kell lennie
            old_users = {(r["id"], r["ukey"]) for r in src.execute("SELECT id, ukey FROM users")} if "users" in have else set()
            foreign = [r for r in pg.execute("SELECT id, ukey FROM users") if (r["id"], r["ukey"]) not in old_users]
            if foreign:
                raise SystemExit(
                    f"Leállítva: a PostgreSQL-adatbázisban már van {len(foreign)} fiók, ami a régi adatbázisban nincs "
                    "(valószínűleg az új szerver már futott, és valaki belépett). Átköltöztetni csak üres adatbázisba lehet, "
                    "különben a régi adatok más diákhoz kerülnének. Állítsd le a szervert, ürítsd ki az adatbázist "
                    "(pl. DROP SCHEMA ... CASCADE vagy új adatbázis), és futtasd újra.")
            users = set()
            for table in db.TABLES:
                if table == "attempts":  # a belépési próbák egy óra után amúgy is törlődnek; újrafuttatáskor duplázódnának
                    continue
                if table not in have:
                    print(f"  {table}: nincs a régi adatbázisban, kihagyva")
                    continue
                pg_cols = [r["column_name"] for r in pg.execute(
                    "SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=%s "
                    "ORDER BY ordinal_position", (table,))]
                cols = [c for c in pg_cols if c in {r[1] for r in src.execute(f"PRAGMA table_info({table})")}]
                sql = (f"INSERT INTO {table} ({','.join(cols)}) VALUES ({','.join(['%s'] * len(cols))}) "
                       "ON CONFLICT DO NOTHING")
                copied = skipped = skipped_dup = 0
                parent = PARENTS.get(table)
                rows = []
                for r in src.execute(f"SELECT {','.join(cols)} FROM {table}"):
                    if parent and r[parent] not in users:
                        skipped += 1
                        continue
                    rows.append(tuple(r[c] for c in cols))
                if rows:
                    with pg.cursor() as cur:
                        cur.executemany(sql, rows)
                        copied = max(cur.rowcount, 0)  # a már meglévők (újrafuttatásnál) nem számítanak
                    skipped_dup = len(rows) - copied
                if table == "users":
                    users = {r["id"] for r in pg.execute("SELECT id FROM users")}
                print(f"  {table}: {copied} új sor" + (f", {skipped_dup} már megvolt" if skipped_dup else "")
                      + (f", {skipped} árva sor kihagyva" if skipped else ""))
            # az azonosító-számlálók a legnagyobb meglévő id után folytatódjanak
            for table in db.TABLES:
                if pg.execute("SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() "
                              "AND table_name=%s AND column_name='id' AND is_identity='YES'", (table,)).fetchone():
                    pg.execute(f"SELECT setval(pg_get_serial_sequence('{table}', 'id'), "
                               f"COALESCE((SELECT MAX(id) FROM {table}), 1), (SELECT MAX(id) FROM {table}) IS NOT NULL)")
    src.close()
    print("Kész. A régi SQLite-fájlt tartsd meg biztonsági mentésnek, amíg minden rendben működik.")


if __name__ == "__main__":
    main()
