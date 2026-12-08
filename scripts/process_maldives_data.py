import json
import math
import os
import re
import sqlite3
import struct

LON0 = 73.2207
LAT0 = 3.2028
COS_LAT0 = math.cos(math.radians(LAT0))
M_PER_LON = 111320.0 * COS_LAT0
M_PER_LAT = 110574.0
CELL_SIZE = 16000.0  # 16 km x 16 km spatial cells for fast movement-based streaming


def project(lon, lat):
    x = (lon - LON0) * M_PER_LON
    z = -(lat - LAT0) * M_PER_LAT
    return x, z


def cell_key(x, z):
    cx = int(math.floor(x / CELL_SIZE))
    cz = int(math.floor(z / CELL_SIZE))
    return f"{cx}_{cz}", cx, cz


def rdp_simplify(pts, eps):
    if len(pts) <= 4:
        return pts
    keep = [False] * len(pts)
    keep[0] = True
    keep[-1] = True
    stack = [(0, len(pts) - 1)]
    eps2 = eps * eps
    while stack:
        start, end = stack.pop()
        if end - start <= 1:
            continue
        ax, az = pts[start]
        bx, bz = pts[end]
        dx = bx - ax
        dz = bz - az
        len2 = dx * dx + dz * dz
        max_d2 = -1.0
        idx = -1
        for i in range(start + 1, end):
            px, pz = pts[i]
            if len2 == 0.0:
                d2 = (px - ax) ** 2 + (pz - az) ** 2
            else:
                t = ((px - ax) * dx + (pz - az) * dz) / len2
                t = max(0.0, min(1.0, t))
                projx = ax + t * dx
                projz = az + t * dz
                d2 = (px - projx) ** 2 + (pz - projz) ** 2
            if d2 > max_d2:
                max_d2 = d2
                idx = i
        if max_d2 > eps2 and idx != -1:
            keep[idx] = True
            stack.append((start, idx))
            stack.append((idx, end))
    return [pts[i] for i in range(len(pts)) if keep[i]]


def extract_rings(geom, eps=2.5):
    if not geom:
        return []
    gtype = geom.get("type")
    coords = geom.get("coordinates", [])
    polys = [coords] if gtype == "Polygon" else (coords if gtype == "MultiPolygon" else [])
    result = []
    for poly in polys:
        if not poly:
            continue
        pts = [project(c[0], c[1]) for c in poly[0]]
        if len(pts) > 3:
            pts = rdp_simplify(pts, eps)
        if len(pts) >= 3:
            if abs(pts[0][0] - pts[-1][0]) < 0.05 and abs(pts[0][1] - pts[-1][1]) < 0.05:
                pts = pts[:-1]
            if len(pts) >= 3:
                result.append(pts)
    return result


def ring_centroid(pts):
    if not pts:
        return 0.0, 0.0
    n = len(pts)
    return sum(p[0] for p in pts) / n, sum(p[1] for p in pts) / n


def parse_gpkg_wkb_polygon(blob):
    if not blob or len(blob) < 8 or blob[:2] != b"GP":
        return []
    flags = blob[3]
    env_ind = (flags >> 1) & 0x07
    env_sizes = {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}
    offset = 8 + env_sizes.get(env_ind, 0)
    if offset >= len(blob):
        return []
    wkb = blob[offset:]
    if len(wkb) < 5:
        return []
    endian = "<" if wkb[0] == 1 else ">"
    wtype = struct.unpack_from(endian + "I", wkb, 1)[0]
    pos = 5

    def read_poly(p):
        num_rings = struct.unpack_from(endian + "I", wkb, p)[0]
        p += 4
        rings = []
        for _ in range(num_rings):
            num_pts = struct.unpack_from(endian + "I", wkb, p)[0]
            p += 4
            pts = []
            for _ in range(num_pts):
                lon, lat = struct.unpack_from(endian + "dd", wkb, p)
                p += 16
                pts.append(project(lon, lat))
            rings.append(pts)
        return rings, p

    base_type = wtype & 0xFF
    polys = []
    if base_type == 3:
        rings, _ = read_poly(pos)
        if rings and len(rings[0]) >= 3:
            polys.append(rings[0])
    elif base_type == 6:
        num_polys = struct.unpack_from(endian + "I", wkb, pos)[0]
        pos += 4
        for _ in range(num_polys):
            pos += 5
            rings, pos = read_poly(pos)
            if rings and len(rings[0]) >= 3:
                polys.append(rings[0])
    return polys


def main():
    os.makedirs("public/data/cells", exist_ok=True)
    os.makedirs("public/data/bcells", exist_ok=True)

    with open("data_raw/onemap_island_20240509.geojson", encoding="utf-8") as f:
        islands_raw = json.load(f)["features"]
    with open("data_raw/onemap_lagoon.geojson", encoding="utf-8") as f:
        lagoons_raw = json.load(f)["features"]
    with open("data_raw/onemap_reef.geojson", encoding="utf-8") as f:
        reefs_raw = json.load(f)["features"]

    cells = {}

    def get_cell(x, z):
        k, ix, iz = cell_key(x, z)
        if k not in cells:
            cells[k] = {
                "k": k,
                "ix": ix,
                "iz": iz,
                "ox": round((ix + 0.5) * CELL_SIZE, 1),
                "oz": round((iz + 0.5) * CELL_SIZE, 1),
                "islands": [],
                "lagoons": [],
                "reefs": [],
                "buildings": [],
            }
        return cells[k]

    manifest_islands = []
    atoll_centers = {}

    for feat in islands_raw:
        p = feat.get("properties", {})
        rings = extract_rings(feat.get("geometry"), eps=3.0)
        if not rings:
            continue
        cx, cz = ring_centroid(rings[0])
        c = get_cell(cx, cz)
        ox, oz = c["ox"], c["oz"]
        name = (p.get("islandName") or "Unnamed").strip()
        dv = (p.get("islandNa_1") or "").strip()
        atoll = (p.get("atoll") or "Other").strip()
        cat = (p.get("category") or "Island").strip()
        cap = (p.get("capital") or "N").strip() == "Y"
        area_ha = round(float(p.get("Area_ha") or 0), 2)

        rel_rings = [[[round(pt[0] - ox, 1), round(pt[1] - oz, 1)] for pt in r] for r in rings]
        c["islands"].append({
            "name": name,
            "dv": dv,
            "atoll": atoll,
            "cat": cat,
            "cap": cap,
            "areaHa": area_ha,
            "cx": round(cx - ox, 1),
            "cz": round(cz - oz, 1),
            "rings": rel_rings,
        })
        manifest_islands.append({
            "name": name,
            "dv": dv,
            "atoll": atoll,
            "cat": cat,
            "cap": cap,
            "areaHa": area_ha,
            "wx": round(cx, 1),
            "wz": round(cz, 1),
        })
        atoll_centers.setdefault(atoll, []).append((cx, cz))

    for feat in lagoons_raw:
        rings = extract_rings(feat.get("geometry"), eps=22.0)
        if not rings:
            continue
        cx, cz = ring_centroid(rings[0])
        c = get_cell(cx, cz)
        ox, oz = c["ox"], c["oz"]
        rel_rings = [[[round(pt[0] - ox, 1), round(pt[1] - oz, 1)] for pt in r] for r in rings]
        c["lagoons"].append(rel_rings)

    for feat in reefs_raw:
        rings = extract_rings(feat.get("geometry"), eps=22.0)
        if not rings:
            continue
        cx, cz = ring_centroid(rings[0])
        c = get_cell(cx, cz)
        ox, oz = c["ox"], c["oz"]
        rel_rings = [[[round(pt[0] - ox, 1), round(pt[1] - oz, 1)] for pt in r] for r in rings]
        c["reefs"].append(rel_rings)

    print("Assigning 38k+ buildings to 16km spatial cells...")
    conn = sqlite3.connect("data_raw/hotosm_buildings/buildings.gpkg")
    rows = conn.cursor().execute(
        "SELECT geom, building, building_levels, name FROM buildings"
    ).fetchall()

    b_count = 0
    for geom_blob, btype, blevels, name_raw in rows:
        polys = parse_gpkg_wkb_polygon(geom_blob)
        if not polys:
            continue
        outer = polys[0]
        if len(outer) > 3 and abs(outer[0][0] - outer[-1][0]) < 0.05 and abs(outer[0][1] - outer[-1][1]) < 0.05:
            outer = outer[:-1]
        if len(outer) < 3:
            continue
        bx, bz = ring_centroid(outer)
        c = get_cell(bx, bz)
        ox, oz = c["ox"], c["oz"]

        levels = None
        if blevels:
            try:
                levels = float(str(blevels).split(";")[0].strip())
            except Exception:
                levels = None
        bt = (btype or "yes").lower()
        if levels and levels > 0:
            height = min(levels * 3.3, 85.0)
        elif bt in ("apartments", "hotel", "commercial", "office"):
            height = 14.0 + (abs(hash(name_raw or str(b_count))) % 12)
        elif bt in ("mosque", "religious"):
            height = 11.0
        elif bt in ("hospital", "school", "university", "public", "civic"):
            height = 10.0
        elif bt in ("industrial", "warehouse", "hangar"):
            height = 8.5
        else:
            dist_male = math.hypot(bx - 31800, bz + 108000)
            height = (7.0 + (b_count % 5) * 3.2) if dist_male < 10000 else (4.2 + (b_count % 3) * 1.4)

        rel_pts = [[round(pt[0] - ox, 1), round(pt[1] - oz, 1)] for pt in outer]
        c["buildings"].append([round(height, 1), bt if bt != "yes" else "b", rel_pts])
        b_count += 1

    manifest_cells = []
    for k, c in cells.items():
        if not (c["islands"] or c["lagoons"] or c["reefs"] or c["buildings"]):
            continue
        with open(f"public/data/cells/{k}.json", "w", encoding="utf-8") as f:
            json.dump({
                "ox": c["ox"],
                "oz": c["oz"],
                "islands": c["islands"],
                "lagoons": c["lagoons"],
                "reefs": c["reefs"],
            }, f, separators=(",", ":"))
        has_b = len(c["buildings"]) > 0
        if has_b:
            with open(f"public/data/bcells/{k}.json", "w", encoding="utf-8") as f:
                json.dump(c["buildings"], f, separators=(",", ":"))
        manifest_cells.append({
            "k": k,
            "ox": c["ox"],
            "oz": c["oz"],
            "ic": len(c["islands"]),
            "bc": len(c["buildings"]),
        })

    manifest_atolls = []
    for name, pts in atoll_centers.items():
        manifest_atolls.append({
            "name": name,
            "cx": round(sum(p[0] for p in pts) / len(pts), 1),
            "cz": round(sum(p[1] for p in pts) / len(pts), 1),
        })

    with open("public/data/manifest.json", "w", encoding="utf-8") as f:
        json.dump({
            "origin": {"lon": LON0, "lat": LAT0},
            "cellSize": CELL_SIZE,
            "cells": manifest_cells,
            "atolls": manifest_atolls,
            "islands": manifest_islands,
        }, f, separators=(",", ":"))

    print(f"Done! {len(manifest_cells)} spatial cells, {len(manifest_islands)} islands, {b_count} buildings.")


if __name__ == "__main__":
    main()
