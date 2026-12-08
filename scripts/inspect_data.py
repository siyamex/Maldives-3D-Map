import sqlite3, json, os

conn = sqlite3.connect("data_raw/hotosm_buildings/buildings.gpkg")
cur = conn.cursor()
tables = [r[0] for r in cur.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()]
print("GPKG tables:", tables)
for t in ["buildings", "buildings_polygons", "gpkg_contents"]:
    if t in tables:
        cols = [d[1] for d in cur.execute(f"PRAGMA table_info({t})").fetchall()]
        cnt = cur.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
        print(f"Table {t}: {cnt} rows, cols={cols}")
        if t != "gpkg_contents":
            print("  sample:", cur.execute(f"SELECT * FROM {t} LIMIT 2").fetchall())

with open("data_raw/hdx_boundaries/mdv_admin2.geojson", encoding="utf-8") as f:
    g = json.load(f)
print("HDX admin2 count:", len(g["features"]))
print("HDX admin2 sample props:", g["features"][0]["properties"])
