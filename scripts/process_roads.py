"""Turn OpenStreetMap roads, bridges and airfields into public/data/transport.json.

Source data (c) OpenStreetMap contributors, ODbL. The raw download is cached in
data_raw/osm_transport.json.gz; delete that file to fetch a fresh copy.
"""
import gzip
import json
import math
import os
import subprocess
import time

LON0 = 73.2207
LAT0 = 3.2028
M_PER_LON = 111320.0 * math.cos(math.radians(LAT0))
M_PER_LAT = 110574.0
OUT = "public/data/transport.json"
RAW = "data_raw/osm_transport.json.gz"
BBOX = "(-0.8,72.4,7.3,74.0)"
QUERY = f"""[out:json][timeout:300];
(
  way["highway"]{BBOX};
  way["aeroway"]{BBOX};
  way["man_made"="bridge"]{BBOX};
  node["aeroway"]{BBOX};
);
out geom;"""


def download(tries=6):
    # curl verifies certificates against the system store, which Python may lag behind
    part = RAW + ".part"
    for attempt in range(tries):
        host = ("overpass-api.de", "z.overpass-api.de", "lz4.overpass-api.de")[attempt % 3]
        result = subprocess.run([
            "curl", "-sS", "--fail", "--compressed", "-m", "330", "-A", "map-data-fetch/1.0",
            "--data-urlencode", "data=" + QUERY, "-o", part, f"https://{host}/api/interpreter",
        ])
        if result.returncode == 0:
            with open(part, "rb") as f:
                data = f.read()
            try:
                complete = "remark" not in json.loads(data)
            except ValueError:
                complete = False
            if complete:
                with gzip.open(RAW, "wb") as f:
                    f.write(data)
                os.remove(part)
                return
        print("retrying", attempt + 1)
        time.sleep(45)
    raise SystemExit("OpenStreetMap server did not answer; run this again later")


def load():
    if not os.path.exists(RAW):
        download()
    with gzip.open(RAW, "rt", encoding="utf-8") as f:
        return json.load(f)["elements"]


MAIN, STREET, TRACK, PATH = range(4)
ASPHALT, PAVING, SAND, WOOD, CONCRETE = range(5)
CLASSES = {
    "primary": MAIN, "primary_link": MAIN, "secondary": MAIN, "secondary_link": MAIN,
    "tertiary": STREET, "tertiary_link": STREET, "unclassified": STREET, "residential": STREET,
    "living_street": STREET, "service": STREET, "pedestrian": STREET, "services": STREET,
    "track": TRACK, "path": PATH, "footway": PATH, "cycleway": PATH,
}
ROAD_WIDTH = [10.0, 5.5, 3.5, 1.8]
SURFACES = {
    "asphalt": ASPHALT, "paved": ASPHALT, "paving_stones": PAVING, "tiles": PAVING,
    "wood": WOOD, "concrete": CONCRETE, "metal": CONCRETE,
}


def number(tags, key, default):
    try:
        return float(str(tags.get(key, "")).split()[0])
    except (ValueError, IndexError):
        return default


def flat(points):
    out = []
    for x, z in points:
        out += [round(x, 1), round(z, 1)]
    return out


def project(geometry):
    return [((p["lon"] - LON0) * M_PER_LON, -(p["lat"] - LAT0) * M_PER_LAT) for p in geometry]


def chain(items):
    """Join ways of the same group that meet end to end: [(group, points)]."""
    groups = {}
    for group, points in items:
        groups.setdefault(group, []).append(list(points))
    joined = []
    for group, lines in groups.items():
        merged = True
        while merged:
            merged = False
            for i, a in enumerate(lines):
                for j, b in enumerate(lines):
                    if i == j:
                        continue
                    ends = [(a[-1], b[0], a, b), (a[-1], b[-1], a, b[::-1]), (a[0], b[0], a[::-1], b)]
                    for p, q, head, tail in ends:
                        if math.dist(p, q) < 1.0:
                            lines[i] = head + tail[1:]
                            del lines[j]
                            merged = True
                            break
                    if merged:
                        break
                if merged:
                    break
        joined += [(group, line) for line in lines]
    return joined


def twin_carriageways(bridges):
    """Two one-way bridge lines side by side are one deck: replace them by their middle."""
    result = []
    for key, line in bridges:
        for index, (other_key, other) in enumerate(result):
            if key[1] > STREET or other_key[1] > STREET:
                continue
            back = line if math.dist(line[0], other[0]) < math.dist(line[-1], other[0]) else line[::-1]
            gap = max(math.dist(back[0], other[0]), math.dist(back[-1], other[-1]))
            if gap > 25:
                continue
            middle = []
            for point in other:
                near = min((closest(point, a, b) for a, b in zip(back, back[1:])), key=lambda q: math.dist(q, point))
                middle.append(((point[0] + near[0]) / 2, (point[1] + near[1]) / 2))
            width = max(other_key[2], gap + key[2] * 0.8)
            result[index] = ((other_key[0], other_key[1], round(min(width, 22.0), 1), other_key[3]), middle)
            break
        else:
            result.append((key, line))
    return result


def closest(p, a, b):
    dx, dz = b[0] - a[0], b[1] - a[1]
    t = max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (dx * dx + dz * dz or 1)))
    return (a[0] + dx * t, a[1] + dz * t)


def main():
    roads, bridges, runways, taxiways, aprons, lanes = [], [], [], [], [], []
    for element in load():
        if element["type"] != "way" or len(element.get("geometry") or []) < 2:
            continue
        tags = element.get("tags", {})
        points = project(element["geometry"])
        closed = len(points) > 3 and points[0] == points[-1]
        aeroway = tags.get("aeroway")
        surface = SURFACES.get(tags.get("surface"), SAND if tags.get("surface") else None)
        if aeroway == "runway":
            if tags.get("surface") == "water":
                lanes.append([number(tags, "width", 60), tags.get("ref", ""), flat(points)])
            elif closed:
                aprons.append(flat(points[:-1]))
            else:
                group = (tags.get("ref", ""), number(tags, "width", 0))
                runways.append((group, points))
        elif aeroway in ("taxiway", "taxilane"):
            taxiways.append([number(tags, "width", 15), flat(points)])
        elif aeroway in ("apron", "helipad") and closed:
            aprons.append(flat(points[:-1]))
        elif tags.get("highway") in CLASSES and tags.get("man_made") != "pier":
            # man_made=pier ways are already built by the harbour layer
            cls = CLASSES[tags["highway"]]
            if surface is None:
                surface = ASPHALT if cls == MAIN else SAND
            width = number(tags, "width", ROAD_WIDTH[cls])
            if tags.get("area") == "yes":
                continue
            if tags.get("bridge", "no") != "no":
                name = tags.get("name:en") or tags.get("name") or ""
                if name.startswith("Sinamal"):
                    width, name = 20.0, "Sinamale Bridge"
                bridges.append(((name, cls, width, surface), points))
            else:
                roads.append([cls, width, surface, flat(points)])

    strips = []
    for (ref, width), points in chain(runways):
        strips.append([width, ref, flat(points)])
    # runways without a width tag: use the usual size for their length
    for strip in strips:
        if not strip[0]:
            xz = strip[2]
            length = math.dist(xz[:2], xz[-2:])
            strip[0] = 45 if length > 2000 else 30

    data = {
        "roads": roads,
        "bridges": [[w, cls, surf, name, flat(p)] for (name, cls, w, surf), p in twin_carriageways(chain(bridges))],
        "runways": strips,
        "taxiways": taxiways,
        "aprons": aprons,
        "lanes": lanes,
    }
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, separators=(",", ":"))
    print({k: len(v) for k, v in data.items()})


if __name__ == "__main__":
    main()
