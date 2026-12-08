// Roads, bridges and airfields from OpenStreetMap, plus the seaplane water lanes.
import * as THREE from 'three';
import { withAtmosphere } from '../environment/atmosphere.js';
import { Mesher, offsets, prism, walk, segmentDistance } from './Harbours.js';
import { pointInRing, nearestOnRing } from './PalmTrees.js';

const MAIN = 0, STREET = 1, TRACK = 2, PATH = 3;
const WOOD = 3;
const CHUNK = 2000;
const CLEAR = 40; // cell size for keeping trees off paved surfaces
const LAND_CELL = 500;
const ROAD_Y = [1.365, 1.355, 1.345, 1.335];

const rgb = (r, g, b) => new THREE.Color(r, g, b);
// indexed by surface: asphalt, paving, sand, wood, concrete
const SURFACE = [rgb(0.06, 0.06, 0.065), rgb(0.27, 0.22, 0.19), rgb(0.47, 0.39, 0.26), rgb(0.23, 0.13, 0.06), rgb(0.42, 0.4, 0.36)];
const ROCK = rgb(0.2, 0.19, 0.17);
const CONCRETE = rgb(0.52, 0.5, 0.46);
const CONCRETE_SHADE = rgb(0.3, 0.29, 0.27);
const WHITE = rgb(0.8, 0.8, 0.76);
const YELLOW = rgb(0.75, 0.52, 0.03);
const RUNWAY = rgb(0.07, 0.07, 0.075);
const TAXIWAY = rgb(0.13, 0.13, 0.135);
const APRON = rgb(0.36, 0.35, 0.32);
const SHOULDER = rgb(0.24, 0.23, 0.11);
const BUOY = rgb(0.9, 0.22, 0.01);
const STEEL = rgb(0.35, 0.37, 0.4);

// Seven-segment strokes for the painted runway numbers
const DIGITS = ['abcdef', 'bc', 'abged', 'abgcd', 'fgbc', 'afgcd', 'afgedc', 'abc', 'abcdefg', 'abfgcd'];

function unpack(xz) {
  const points = [];
  for (let i = 0; i < xz.length; i += 2) {
    const last = points[points.length - 1];
    if (!last || last[0] !== xz[i] || last[1] !== xz[i + 1]) points.push([xz[i], xz[i + 1]]);
  }
  return points;
}

// Add points so that no segment is longer than `step`
function densify(points, step) {
  const out = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1];
    const [bx, bz] = points[i];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step));
    for (let k = 1; k <= n; k++) out.push([ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n]);
  }
  return out;
}

function measure(points) {
  const at = [0];
  for (let i = 1; i < points.length; i++) {
    at.push(at[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  }
  return at;
}

// Sweep a cross-section [[sideways, height, colour of the face that follows], ...].
// With `lift`, heights are measured from a different level at every point.
function ribbon(mesher, points, profile, lift = null) {
  if (points.length < 2) return;
  const off = offsets(points);
  const at = (i, [s, y]) => [points[i][0] + off[i].x * s, y + (lift ? lift[i] : 0), points[i][1] + off[i].y * s];
  for (let i = 0; i < points.length - 1; i++) {
    for (let k = 0; k < profile.length - 1; k++) {
      mesher.quad(at(i, profile[k]), at(i + 1, profile[k]), at(i + 1, profile[k + 1]), at(i, profile[k + 1]), profile[k][2]);
    }
  }
}

const strip = (mesher, points, y, half, color, shift = 0, lift = null) =>
  ribbon(mesher, points, [[shift - half, y, color], [shift + half, y, color]], lift);

// A flat slab whose sides reach below sea level, so it reads as reclaimed land over water
const slab = (mesher, points, y, half, top, side) =>
  ribbon(mesher, points, [[-half - 3, -3, side], [-half, y - 0.4, side], [-half, y, top], [half, y, side], [half, y - 0.4, side], [half + 3, -3, side]]);

export class Transport {
  constructor(scene) {
    this.scene = scene;
    this.chunks = new Map();
    this.clear = new Map();
    this.land = new Map();
    this.ready = false;
    this.data = null;
    this.roadBridges = [];
    this.material = withAtmosphere(
      new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }),
      (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           vec2 gp = mod(vWorld.xz, 4000.0);
           float wear = texture2D(tNoise, gp / 53.0).r;
           float grit = texture2D(tNoise, gp / 4.0).g;
           diffuseColor.rgb *= 0.82 + wear * 0.22 + grit * 0.14;`
        );
      }
    );
  }

  async load() {
    try {
      const res = await fetch('./public/data/transport.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.data = await res.json();
    } catch (err) {
      console.warn('Road and airport data unavailable:', err);
      return;
    }
    const d = this.data;
    for (const [cls, width, surface, xz] of d.roads) {
      const road = { cls, width, surface, points: unpack(xz) };
      this.keepClear(road.points, width / 2 + 1.5);
      this.chunkOf(road.points).roads.push(road);
    }
    for (const [width, cls, surface, name, xz] of d.bridges) {
      const bridge = { width, cls, surface, name, points: unpack(xz) };
      this.keepClear(bridge.points, width / 2 + 2);
      if (cls === PATH) this.chunkOf(bridge.points).walks.push(bridge);
      else this.roadBridges.push(bridge);
    }
    for (const [width, , xz] of d.runways) this.keepClear(unpack(xz), width / 2 + 22);
    for (const [width, xz] of d.taxiways) this.keepClear(unpack(xz), width / 2 + 6);
    for (const xz of d.aprons) this.keepClearArea(unpack(xz));
  }

  chunkOf(points) {
    const [x, z] = points[Math.floor(points.length / 2)];
    const ix = Math.floor(x / CHUNK), iz = Math.floor(z / CHUNK);
    const key = `${ix},${iz}`;
    if (!this.chunks.has(key)) {
      this.chunks.set(key, { cx: (ix + 0.5) * CHUNK, cz: (iz + 0.5) * CHUNK, roads: [], walks: [], group: null, detail: false });
    }
    return this.chunks.get(key);
  }

  // ------------------------------------------------------------ where trees may not grow

  mark(minX, maxX, minZ, maxZ, item) {
    for (let ix = Math.floor(minX / CLEAR); ix <= Math.floor(maxX / CLEAR); ix++) {
      for (let iz = Math.floor(minZ / CLEAR); iz <= Math.floor(maxZ / CLEAR); iz++) {
        const key = `${ix},${iz}`;
        if (!this.clear.has(key)) this.clear.set(key, []);
        this.clear.get(key).push(item);
      }
    }
  }

  keepClear(points, radius) {
    // long straights are split so each piece only fills the cells beside it
    const path = densify(points, CLEAR * 2);
    for (let i = 1; i < path.length; i++) {
      const [ax, az] = path[i - 1];
      const [bx, bz] = path[i];
      this.mark(Math.min(ax, bx) - radius, Math.max(ax, bx) + radius, Math.min(az, bz) - radius, Math.max(az, bz) + radius,
        { ax, az, bx, bz, radius });
    }
  }

  keepClearArea(ring) {
    const xs = ring.map((p) => p[0]), zs = ring.map((p) => p[1]);
    this.mark(Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs), { ring });
  }

  blocks(x, z) {
    const list = this.clear.get(`${Math.floor(x / CLEAR)},${Math.floor(z / CLEAR)}`);
    return !!list && list.some((s) =>
      s.ring ? pointInRing(x, z, s.ring) : segmentDistance(x, z, s.ax, s.az, s.bx, s.bz) < s.radius);
  }

  // True under a road bridge: the building data has the bridge's own pier bases in it
  underBridge(x, z) {
    return this.roadBridges.some(({ points, width }) => points.some((p, i) =>
      i > 0 && segmentDistance(x, z, points[i - 1][0], points[i - 1][1], p[0], p[1]) < width / 2));
  }

  // ------------------------------------------------------------ land lookup

  // Island outlines in world coordinates; roads off these get an embankment or a boardwalk
  setLand(rings) {
    for (const ring of rings) {
      const xs = ring.map((p) => p[0]), zs = ring.map((p) => p[1]);
      for (let ix = Math.floor((Math.min(...xs) - 10) / LAND_CELL); ix <= Math.floor((Math.max(...xs) + 10) / LAND_CELL); ix++) {
        for (let iz = Math.floor((Math.min(...zs) - 10) / LAND_CELL); iz <= Math.floor((Math.max(...zs) + 10) / LAND_CELL); iz++) {
          const key = `${ix},${iz}`;
          if (!this.land.has(key)) this.land.set(key, []);
          this.land.get(key).push(ring);
        }
      }
    }
    if (!this.data) return;
    // one mesh per 4 km square keeps the number of draw calls small
    const meshers = new Map();
    const mesherAt = ([x, z]) => {
      const ix = Math.floor(x / 4000), iz = Math.floor(z / 4000);
      const key = `${ix},${iz}`;
      if (!meshers.has(key)) meshers.set(key, new Mesher((ix + 0.5) * 4000, (iz + 0.5) * 4000));
      return meshers.get(key);
    };
    this.buildAirfields(mesherAt);
    this.buildBridges(mesherAt);
    for (const mesher of meshers.values()) this.addMesh(mesher);
    this.ready = true;
  }

  isLand(x, z) {
    const rings = this.land.get(`${Math.floor(x / LAND_CELL)},${Math.floor(z / LAND_CELL)}`);
    return !!rings && rings.some((ring) => pointInRing(x, z, ring) || nearestOnRing(x, z, ring)[0] < 8);
  }

  addMesh(mesher) {
    if (!mesher.position.length) return null;
    const mesh = new THREE.Mesh(mesher.build(), this.material);
    mesh.position.set(mesher.ox, 0, mesher.oz);
    this.scene.add(mesh);
    return mesh;
  }

  // ------------------------------------------------------------ roads

  road(mesher, { cls, width, surface, points }, detail) {
    const y = ROAD_Y[cls];
    const half = width / 2;
    const color = SURFACE[surface];
    const path = densify(points, 14);

    // split into stretches on land and over water
    const wet = [];
    for (let i = 1; i < path.length; i++) {
      wet.push(!this.isLand((path[i - 1][0] + path[i][0]) / 2, (path[i - 1][1] + path[i][1]) / 2));
    }
    let start = 0;
    for (let i = 1; i <= wet.length; i++) {
      if (i < wet.length && wet[i] === wet[start]) continue;
      const part = path.slice(start, i + 1);
      if (!wet[start]) strip(mesher, part, y, half, color);
      else if (cls === PATH || surface === WOOD) this.boardwalk(mesher, part, half, surface === WOOD ? color : SURFACE[WOOD]);
      else {
        ribbon(mesher, part, [
          [-half - 5, -3, ROCK], [-half - 1.2, 1.05, ROCK], [-half, y, color], [half, y, ROCK], [half + 1.2, 1.05, ROCK], [half + 5, -3, ROCK],
        ]);
      }
      start = i;
    }

    if (detail && cls === MAIN && surface === 0) {
      walk(points, 8, (x, z, angle) => {
        mesher.box(x, z, y, y + 0.02, 1.6, 0.12, angle, WHITE);
      });
    }
  }

  boardwalk(mesher, points, half, color) {
    ribbon(mesher, points, [[-half, 1.1, color], [-half, 1.4, color], [half, 1.4, color], [half, 1.1, color]]);
    walk(points, 4, (x, z, angle) => {
      for (const side of [-1, 1]) {
        const d = side * (half - 0.2);
        mesher.box(x - Math.sin(angle) * d, z + Math.cos(angle) * d, -2.5, 1.15, 0.13, 0.13, angle, color);
      }
    });
  }

  // ------------------------------------------------------------ bridges

  buildBridges(mesherAt) {
    for (const [width, cls, surface, name, xz] of this.data.bridges) {
      if (cls === PATH) continue; // footbridges are part of the road chunks
      const points = densify(unpack(xz), 12);
      const along = measure(points);
      const length = along[along.length - 1];
      if (length < 5) continue;
      const mesher = mesherAt(points[0]);
      const landmark = name === 'Sinamale Bridge';
      // deck height above the sea at mid span
      const clearance = landmark ? 20 : Math.min(5, 1.4 + length / 90);
      const ramp = Math.min(length * 0.4, 450);
      const lift = along.map((s) => {
        const t = Math.min(1, Math.min(s, length - s) / ramp);
        return 1.37 + (clearance - 1.37) * t * t * (3 - 2 * t);
      });
      const half = width / 2;
      const depth = landmark ? 2.6 : 0.9;
      const deck = SURFACE[surface];
      ribbon(mesher, points, [
        [-half, -depth, CONCRETE], [-half, 1.0, CONCRETE], [-half + 0.5, 1.0, CONCRETE_SHADE], [-half + 0.5, 0, deck],
        [half - 0.5, 0, CONCRETE_SHADE], [half - 0.5, 1.0, CONCRETE], [half, 1.0, CONCRETE], [half, -depth, CONCRETE_SHADE],
        [-half, -depth, CONCRETE_SHADE],
      ], lift);
      if (width >= 8) strip(mesher, points, 0.04, 0.18, YELLOW, 0, lift);

      // piers (and lamp posts on the landmark span), placed by distance along the deck
      const place = (spacing, fn) => {
        let i = 1;
        for (let s = spacing / 2; s < length; s += spacing) {
          while (along[i] < s) i++;
          const t = (s - along[i - 1]) / (along[i] - along[i - 1] || 1);
          const [ax, az] = points[i - 1], [bx, bz] = points[i];
          fn(ax + (bx - ax) * t, az + (bz - az) * t, Math.atan2(bz - az, bx - ax), lift[i - 1] + (lift[i] - lift[i - 1]) * t);
        }
      };
      place(landmark ? 90 : 22, (x, z, angle, h) => {
        mesher.box(x, z, -6, h - depth, landmark ? 3 : 0.7, half * (landmark ? 0.55 : 0.7), angle, CONCRETE);
        if (landmark && h > 6) {
          mesher.box(x, z, h - depth - 1.6, h - depth, 4, half * 0.85, angle, CONCRETE_SHADE);
          mesher.box(x, z, -6, 1.8, 6, half * 0.9, angle, CONCRETE_SHADE);
        }
      });
      if (landmark) {
        place(38, (x, z, angle, h) => {
          for (const side of [-1, 1]) {
            const d = side * (half - 0.25);
            const px = x - Math.sin(angle) * d, pz = z + Math.cos(angle) * d;
            mesher.box(px, pz, h + 1, h + 9, 0.14, 0.14, angle, STEEL);
            mesher.box(px + Math.sin(angle) * side * 0.9, pz - Math.cos(angle) * side * 0.9, h + 8.7, h + 9.05, 0.2, 1.0, angle, WHITE);
          }
        });
      }
    }
  }

  // ------------------------------------------------------------ airfields

  buildAirfields(mesherAt) {
    const { runways, taxiways, aprons, lanes } = this.data;

    for (const xz of aprons) {
      const ring = unpack(xz.concat(xz.slice(0, 2))).slice(0, -1);
      if (ring.length < 3) continue;
      const mesher = mesherAt(ring[0]);
      prism(mesher, ring, -3, 1.38, APRON, ROCK);
    }
    for (const [width, xz] of taxiways) {
      const points = unpack(xz);
      if (points.length < 2) continue;
      const mesher = mesherAt(points[0]);
      slab(mesher, points, 1.385, width / 2, TAXIWAY, ROCK);
      strip(mesher, points, 1.405, 0.22, YELLOW);
    }
    for (const [width, ref, xz] of runways) {
      const points = unpack(xz);
      this.runway(mesherAt(points[0]), points, width, ref);
    }

    // seaplane water runways, marked with floating buoys
    for (const [width, , xz] of lanes) {
      const points = unpack(xz);
      if (points.length < 2) continue;
      const mesher = mesherAt(points[0]);
      const off = offsets(points);
      for (const side of [-1, 1]) {
        const edge = points.map((p, i) => [p[0] + (off[i].x * side * width) / 2, p[1] + (off[i].y * side * width) / 2]);
        const marks = [edge[0], edge[edge.length - 1]];
        walk(edge, 110, (x, z) => marks.push([x, z]));
        for (const [x, z] of marks) {
          mesher.box(x, z, -0.4, 0.75, 0.8, 0.8, 0, BUOY);
          mesher.box(x, z, 0.75, 1.6, 0.22, 0.22, 0, WHITE);
        }
      }
    }
  }

  runway(mesher, points, width, ref) {
    const half = width / 2;
    slab(mesher, points, 1.375, half + 14, SHOULDER, ROCK);
    strip(mesher, points, 1.4, half, RUNWAY);
    for (const side of [-1, 1]) strip(mesher, points, 1.43, 0.45, WHITE, side * (half - 1.2));

    const numbers = ref.split('/').map((n) => parseInt(n, 10)).filter(Number.isFinite);
    const length = measure(points)[points.length - 1];

    // paint each end as seen by a pilot landing there
    for (const path of [points, [...points].reverse()]) {
      const [ax, az] = path[0];
      const [bx, bz] = path[1];
      const l = Math.hypot(bx - ax, bz - az) || 1;
      const ux = (bx - ax) / l, uz = (bz - az) / l;
      // a = metres along from the threshold, b = metres to the pilot's right
      const at = (a, b) => [ax + ux * a - uz * b, 1.43, az + uz * a + ux * b];
      const paint = (a0, a1, b0, b1) => mesher.quad(at(a0, b0), at(a1, b0), at(a1, b1), at(a0, b1), WHITE);

      const bars = width >= 40 ? 6 : 4;
      const pitch = (half - 3) / bars;
      for (let i = 0; i < bars; i++) {
        for (const side of [-1, 1]) {
          const b = side * (1.5 + pitch * i);
          paint(6, 36, b, b + side * pitch * 0.55);
        }
      }

      const heading = (Math.atan2(ux, -uz) * 180) / Math.PI;
      const wrap = (deg) => Math.abs(((deg + 540) % 360) - 180);
      const number = numbers.length
        ? numbers.reduce((best, n) => (wrap(n * 10 - heading) < wrap(best * 10 - heading) ? n : best))
        : Math.round(((heading + 360) % 360) / 10) || 36;
      const text = String(number).padStart(2, '0');
      const w = 5, h = 14, t = 1.4, mid = h / 2;
      [...text].forEach((digit, i) => {
        const left = (i - 1) * (w + 2.4) + 1.2;
        const stroke = (a0, a1, b0, b1) => paint(46 + a0, 46 + a1, left + b0, left + b1);
        const segments = {
          a: [h - t, h, 0, w], b: [mid, h, w - t, w], c: [0, mid, w - t, w], d: [0, t, 0, w],
          e: [0, mid, 0, t], f: [mid, h, 0, t], g: [mid - t / 2, mid + t / 2, 0, w],
        };
        for (const s of DIGITS[+digit]) stroke(...segments[s]);
      });

      if (length > 900) {
        const aim = length > 1500 ? 300 : 200;
        for (const side of [-1, 1]) paint(aim, aim + 40, side * width * 0.16, side * width * 0.31);
      }
    }

    // dashed centreline between the two numbers
    let carry = 80;
    for (let i = 0, done = 0; i < points.length - 1; i++) {
      const [ax, az] = points[i];
      const [bx, bz] = points[i + 1];
      const len = Math.hypot(bx - ax, bz - az);
      while (carry < len && done + carry < length - 110) {
        const t0 = carry / len, t1 = Math.min(1, (carry + 30) / len);
        strip(mesher, [[ax + (bx - ax) * t0, az + (bz - az) * t0], [ax + (bx - ax) * t1, az + (bz - az) * t1]], 1.43, 0.45, WHITE);
        carry += 50;
      }
      carry = Math.max(0, carry - len);
      done += len;
    }
  }

  // ------------------------------------------------------------ streaming

  buildChunk(chunk, detail) {
    this.disposeChunk(chunk);
    const mesher = new Mesher(chunk.cx, chunk.cz);
    for (const road of chunk.roads) {
      if (detail || road.cls < PATH) this.road(mesher, road, detail);
    }
    for (const walkway of chunk.walks) this.boardwalk(mesher, densify(walkway.points, 14), walkway.width / 2, SURFACE[WOOD]);
    chunk.group = this.addMesh(mesher);
    chunk.detail = detail;
    chunk.built = true;
  }

  disposeChunk(chunk) {
    if (chunk.group) {
      chunk.group.geometry.dispose();
      this.scene.remove(chunk.group);
      chunk.group = null;
    }
    chunk.built = false;
  }

  update(cameraPos) {
    if (!this.ready) return;
    let best = null;
    let bestDist = Infinity;
    for (const chunk of this.chunks.values()) {
      const d = Math.hypot(chunk.cx - cameraPos.x, chunk.cz - cameraPos.z, cameraPos.y);
      if (d > 18000) {
        this.disposeChunk(chunk);
        continue;
      }
      if (d > 14000) continue;
      // footpaths and road markings only where they can be seen
      const detail = d < 3500 || (chunk.detail && d < 4500);
      if ((!chunk.built || chunk.detail !== detail) && d < bestDist) {
        best = { chunk, detail };
        bestDist = d;
      }
    }
    if (best) this.buildChunk(best.chunk, best.detail);
  }
}
