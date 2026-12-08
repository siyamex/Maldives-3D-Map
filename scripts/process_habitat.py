"""Real seabed data for the water shader.

* Allen Coral Atlas (CC BY 4.0, allencoralatlas.org): reef zones and seabed cover,
  mapped from satellite imagery.
* OneMap Maldives bathymetry (Maldives Land and Survey Authority, public ArcGIS service).

Downloads are cached (gzipped) in data_raw/, so delete those files to refresh.
Output: public/data/habitat/*.png + index.json

Tile pixels: R = sqrt(depth / 60 m), G = how dark the bottom is, B = reef crest,
A = mapped. Requires numpy and Pillow.
"""
import gzip
import json
import math
import os
import time
import urllib.parse
import urllib.request

import numpy as np
from PIL import Image, ImageDraw

LON0 = 73.2207
LAT0 = 3.2028
M_PER_LON = 111320.0 * math.cos(math.radians(LAT0))
M_PER_LAT = 110574.0

TILE_M = 10240.0
TILE_PX = 1024
OUT = "public/data/habitat"
ACA_DIR = "data_raw/allen_coral_atlas"
BATHY = "data_raw/onemap_bathymetry.geojson.gz"
PAGE = 2000  # shapes per request; larger ones make their server time out
AGENT = {"User-Agent": "map-data-fetch/1.0", "Accept-Encoding": "gzip"}

ZONES = {  # reef zone -> typical depth in metres
    "Terrestrial Reef Flat": 0.15,
    "Reef Crest": 0.7,
    "Outer Reef Flat": 1.2,
    "Inner Reef Flat": 1.6,
    "Shallow Lagoon": 3.5,
    "Back Reef Slope": 4.5,
    "Patch Reefs": 4.0,
    "Sheltered Reef Slope": 9.0,
    "Deep Lagoon": 10.0,
    "Reef Slope": 11.0,
    "Plateau": 12.0,
}
COVER = {  # seabed cover -> darkness seen from above
    "Sand": 0.04,
    "Microalgal Mats": 0.35,
    "Rubble": 0.42,
    "Rock": 0.65,
    "Seagrass": 0.9,
    "Coral/Algae": 0.95,
}


def get(url, tries=8):
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=AGENT), timeout=400) as r:
                data = r.read()
                if r.headers.get("Content-Encoding") == "gzip":
                    data = gzip.decompress(data)
                return json.loads(data)
        except Exception as error:  # noqa: BLE001 - retry any transient failure
            if attempt == tries - 1:
                raise
            print("  retrying after", error)
            time.sleep(min(30 * (attempt + 1), 120))


def aca_pages(layer):
    """Yield feature lists for one Atlas layer, downloading pages once."""
    os.makedirs(ACA_DIR, exist_ok=True)
    done = os.path.join(ACA_DIR, f"{layer}.complete")
    page = 0
    offset = 0  # shapes fetched so far; saved pages may differ in size
    while True:
        path = os.path.join(ACA_DIR, f"{layer}_{page:03d}.json.gz")
        if os.path.exists(path):
            with gzip.open(path, "rt", encoding="utf-8") as f:
                features = json.load(f)
        elif os.path.exists(done):
            return
        else:
            query = urllib.parse.urlencode({
                "service": "WFS", "version": "2.0.0", "request": "GetFeature",
                "typeNames": f"coral-atlas:{layer}_data_verbose",
                "count": PAGE, "startIndex": offset, "sortBy": "area_sqkm",
                "outputFormat": "application/json", "srsName": "EPSG:4326",
                "bbox": "-0.8,72.4,7.3,74.0,urn:ogc:def:crs:EPSG::4326",
            })
            result = get("https://allencoralatlas.org/geoserver/ows?" + query)
            features = [
                [f["properties"]["class_name"], f["geometry"]["coordinates"]]
                for f in result["features"]
            ]
            if not features:
                open(done, "w").close()
                return
            with gzip.open(path, "wt", encoding="utf-8") as f:
                json.dump(features, f, separators=(",", ":"))
            print(f"  {layer}: page {page + 1} ({len(features)} shapes)")
            time.sleep(1)  # be gentle with their server
        yield features
        offset += len(features)
        page += 1


def to_world(ring):
    a = np.asarray(ring, dtype=np.float64)
    return np.column_stack(((a[:, 0] - LON0) * M_PER_LON, -(a[:, 1] - LAT0) * M_PER_LAT))


def paint(image, rings, value):
    """Fill a polygon with holes (rings in pixel coordinates)."""
    outer = [tuple(p) for p in rings[0]]
    if len(rings) == 1:
        ImageDraw.Draw(image).polygon(outer, fill=value, outline=value)
        return
    x0, y0 = np.floor(rings[0].min(axis=0)).astype(int) - 1
    x1, y1 = np.ceil(rings[0].max(axis=0)).astype(int) + 2
    x0, y0 = max(x0, 0), max(y0, 0)
    x1, y1 = min(x1, image.width), min(y1, image.height)
    if x1 <= x0 or y1 <= y0:
        return
    mask = Image.new("1", (x1 - x0, y1 - y0), 0)
    draw = ImageDraw.Draw(mask)
    draw.polygon([(x - x0, y - y0) for x, y in outer], fill=1, outline=1)
    for hole in rings[1:]:
        draw.polygon([(x - x0, y - y0) for x, y in hole], fill=0)
    image.paste(value, (x0, y0, x1, y1), mask)


def rasterize_layer(layer, classes, tiles):
    names = list(classes)
    count = 0
    for features in aca_pages(layer):
        for name, multipolygon in features:
            if name not in classes:
                continue
            value = names.index(name) + 1
            for polygon in multipolygon:
                rings = [to_world(r) for r in polygon]
                low = rings[0].min(axis=0)
                high = rings[0].max(axis=0)
                for ix in range(int(low[0] // TILE_M), int(high[0] // TILE_M) + 1):
                    for iz in range(int(low[1] // TILE_M), int(high[1] // TILE_M) + 1):
                        key = (ix, iz)
                        if key not in tiles:
                            tiles[key] = {}
                        if layer not in tiles[key]:
                            tiles[key][layer] = Image.new("L", (TILE_PX, TILE_PX), 0)
                        origin = np.array([ix * TILE_M, iz * TILE_M])
                        paint(tiles[key][layer], [(r - origin) * (TILE_PX / TILE_M) for r in rings], value)
            count += 1
    return count


def encode(tile):
    empty = np.zeros((TILE_PX, TILE_PX), np.uint8)
    zone = np.asarray(tile.get("geomorphic", empty))
    cover = np.asarray(tile.get("benthic", empty))
    depth_of = np.array([3.0] + list(ZONES.values()))  # 0 = zone unknown
    dark_of = np.array([0.2] + list(COVER.values()))
    mapped = (zone > 0) | (cover > 0)
    rgba = np.zeros((TILE_PX, TILE_PX, 4), np.uint8)
    rgba[..., 0] = np.round(np.sqrt(depth_of[zone] / 60.0) * 255)
    rgba[..., 1] = np.round(dark_of[cover] * 255)
    rgba[..., 2] = np.where(zone == list(ZONES).index("Reef Crest") + 1, 255, 0)
    rgba[..., 3] = 255
    rgba[~mapped] = 0
    return rgba


def country_rect():
    """Same extent as the country-wide level in src/environment/SeaMap.js."""
    with open("public/data/manifest.json", encoding="utf-8") as f:
        atolls = json.load(f)["atolls"]
    min_x = min(a["minX"] for a in atolls)
    max_x = max(a["maxX"] for a in atolls)
    min_z = min(a["minZ"] for a in atolls)
    max_z = max(a["maxZ"] for a in atolls)
    return (min_x + max_x) / 2, (min_z + max_z) / 2, max_x - min_x + 24000, max_z - min_z + 24000


def overview(tiles_rgba, rect, width=1024, height=4096):
    cx, cz, sx, sz = rect
    total = np.zeros((height, width, 4), np.float64)
    px = sx / width
    pz = sz / height
    for (ix, iz), rgba in tiles_rgba.items():
        x0 = int((ix * TILE_M - (cx - sx / 2)) // px)
        z0 = int((iz * TILE_M - (cz - sz / 2)) // pz)
        w = max(1, round(TILE_M / px))
        h = max(1, round(TILE_M / pz))
        # premultiplied box filter
        data = rgba.astype(np.float64)
        data[..., :3] *= data[..., 3:] / 255.0
        small = np.stack(
            [np.asarray(Image.fromarray(data[..., c].astype(np.float32), mode="F").resize((w, h), Image.BOX))
             for c in range(4)], axis=-1)
        xa, za = max(x0, 0), max(z0, 0)
        xb, zb = min(x0 + w, width), min(z0 + h, height)
        if xb > xa and zb > za:
            total[za:zb, xa:xb] += small[za - z0:zb - z0, xa - x0:xb - x0]
    alpha = np.clip(total[..., 3], 0, 255)
    out = np.zeros((height, width, 4), np.uint8)
    solid = alpha > 8
    for c in range(3):
        out[..., c][solid] = np.clip(total[..., c][solid] * 255.0 / alpha[solid], 0, 255)
    out[..., 3] = np.where(solid, alpha, 0)
    return out


def bathymetry(rect, width=512, height=2048):
    """Greyscale map of how deep the open sea is: 0 = under 50 m, 255 = 2500 m+."""
    if not os.path.exists(BATHY):
        base = ("https://services7.arcgis.com/yvCbn3q8PPtPLZIM/arcgis/rest/services/"
                "bathymetry/FeatureServer/0/query?")
        features = []
        while True:
            result = get(base + urllib.parse.urlencode({
                "where": "1=1", "outFields": "CONTOUR", "outSR": 4326, "f": "geojson",
                "maxAllowableOffset": 0.002, "resultOffset": len(features), "resultRecordCount": 100,
            }))
            features += result["features"]
            print(f"  bathymetry: {len(features)} areas")
            if len(result["features"]) < 100:
                break
        with gzip.open(BATHY, "wt", encoding="utf-8") as f:
            json.dump(features, f)
    with gzip.open(BATHY, "rt", encoding="utf-8") as f:
        features = json.load(f)

    cx, cz, sx, sz = rect
    image = Image.new("L", (width, height), 255)
    shade = {50: 0, 100: 40, 200: 90, 500: 140, 750: 165, 1000: 190, 1500: 215, 2000: 235, 2500: 255}
    # deepest first, shallower areas painted on top
    for feature in sorted(features, key=lambda f: f["properties"]["CONTOUR"]):
        value = shade.get(int(abs(feature["properties"]["CONTOUR"])), 255)
        geometry = feature["geometry"]
        polygons = [geometry["coordinates"]] if geometry["type"] == "Polygon" else geometry["coordinates"]
        for polygon in polygons:
            rings = [
                (to_world(r) - [cx - sx / 2, cz - sz / 2]) * [width / sx, height / sz]
                for r in polygon if len(r) >= 3
            ]
            if rings:
                paint(image, rings, value)
    return image


def main():
    os.makedirs(OUT, exist_ok=True)
    tiles = {}
    for layer, classes in (("geomorphic", ZONES), ("benthic", COVER)):
        print(f"Allen Coral Atlas {layer}...")
        print(f"  {rasterize_layer(layer, classes, tiles)} shapes drawn")

    rect = country_rect()
    encoded = {}
    for key, tile in tiles.items():
        rgba = encode(tile)
        if rgba[..., 3].any():
            encoded[key] = rgba
            Image.fromarray(rgba, "RGBA").save(f"{OUT}/{key[0]}_{key[1]}.png", optimize=True)

    Image.fromarray(overview(encoded, rect), "RGBA").save(f"{OUT}/overview.png", optimize=True)
    bathymetry(rect).save(f"{OUT}/ocean_depth.png", optimize=True)

    with open(f"{OUT}/index.json", "w", encoding="utf-8") as f:
        json.dump({
            "tileSize": TILE_M,
            "tiles": [f"{x}_{z}" for x, z in sorted(encoded)],
            "rect": rect,
        }, f, separators=(",", ":"))
    print(f"{len(encoded)} tiles written to {OUT}")


if __name__ == "__main__":
    main()
