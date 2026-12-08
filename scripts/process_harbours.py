"""Turn OpenStreetMap harbour features into public/data/harbours.json.

Source data (c) OpenStreetMap contributors, ODbL. The raw download is cached in
data_raw/osm_harbours.json; delete that file to fetch a fresh copy.
"""
import json
import math
import os
import urllib.parse
import urllib.request

LON0 = 73.2207
LAT0 = 3.2028
M_PER_LON = 111320.0 * math.cos(math.radians(LAT0))
M_PER_LAT = 110574.0
RAW = "data_raw/osm_harbours.json"
BBOX = "(-0.8,72.4,7.3,74.0)"
QUERY = f"""[out:json][timeout:180];
(
  way["man_made"~"^(breakwater|pier|quay|groyne)$"]{BBOX};
  way["harbour"]{BBOX};
  way["landuse"="harbour"]{BBOX};
  way["leisure"="marina"]{BBOX};
);
out geom;"""

BREAKWATER, QUAY, PIER, GROYNE, BASIN = range(5)
KINDS = {"breakwater": BREAKWATER, "quay": QUAY, "pier": PIER, "groyne": GROYNE}


def download():
    request = urllib.request.Request(
        "https://overpass-api.de/api/interpreter",
        data=urllib.parse.urlencode({"data": QUERY}).encode(),
        headers={"User-Agent": "map-data-fetch/1.0"},
    )
    with urllib.request.urlopen(request, timeout=200) as response:
        with open(RAW, "wb") as f:
            f.write(response.read())


def main():
    if not os.path.exists(RAW):
        download()
    with open(RAW, encoding="utf-8") as f:
        elements = json.load(f)["elements"]

    features = []
    for element in elements:
        points = element.get("geometry")
        if element["type"] != "way" or not points or len(points) < 2:
            continue
        tags = element.get("tags", {})
        kind = KINDS.get(tags.get("man_made"), BASIN)
        closed = len(points) > 3 and points[0] == points[-1]
        if kind == BASIN and not closed:
            continue
        # A closed pier or breakwater without area=yes can be a loop-shaped line
        area = closed and (kind == BASIN or tags.get("area") != "no")
        if area:
            points = points[:-1]
        try:
            width = float(str(tags.get("width", "0")).split()[0])
        except ValueError:
            width = 0.0
        xz = []
        for p in points:
            xz.append(round((p["lon"] - LON0) * M_PER_LON, 1))
            xz.append(round(-(p["lat"] - LAT0) * M_PER_LAT, 1))
        features.append([kind, int(area), width, xz])

    with open("public/data/harbours.json", "w", encoding="utf-8") as f:
        json.dump(features, f, separators=(",", ":"))
    print(f"{len(features)} harbour features written")


if __name__ == "__main__":
    main()
