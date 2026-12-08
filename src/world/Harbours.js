// Harbours from OpenStreetMap: rock breakwaters, concrete quays and jetties, resort
// timber walkways, dredged basins and moored dhonis.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { withAtmosphere } from '../environment/atmosphere.js';
import { pointInRing } from './PalmTrees.js';

const BREAKWATER = 0, QUAY = 1, PIER = 2, GROYNE = 3, BASIN = 4;
const DECK_Y = 1.45;
const CHUNK = 2000;
const GRID = 200;

const CONCRETE = new THREE.Color(0.46, 0.44, 0.39);
const CONCRETE_WALL = new THREE.Color(0.3, 0.29, 0.26);
const KERB = new THREE.Color(0.72, 0.55, 0.08);
const ROCK = new THREE.Color(0.2, 0.19, 0.17);
const TIMBER = new THREE.Color(0.23, 0.13, 0.06);
const STEEL = new THREE.Color(0.03, 0.03, 0.035);

function seeded(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- geometry helpers

export class Mesher {
  constructor(ox, oz) {
    this.ox = ox;
    this.oz = oz;
    this.position = [];
    this.color = [];
  }

  tri(a, b, c, color) {
    for (const p of [a, b, c]) {
      this.position.push(p[0] - this.ox, p[1], p[2] - this.oz);
      this.color.push(color.r, color.g, color.b);
    }
  }

  quad(a, b, c, d, color) {
    this.tri(a, b, c, color);
    this.tri(a, c, d, color);
  }

  box(x, z, y0, y1, halfLength, halfWidth, angle, color) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const at = (u, v, y) => [x + c * u - s * v, y, z + s * u + c * v];
    const l = halfLength, w = halfWidth;
    const top = [at(-l, -w, y1), at(l, -w, y1), at(l, w, y1), at(-l, w, y1)];
    const bottom = [at(-l, -w, y0), at(l, -w, y0), at(l, w, y0), at(-l, w, y0)];
    this.quad(top[0], top[1], top[2], top[3], color);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      this.quad(top[j], top[i], bottom[i], bottom[j], color);
    }
  }

  build() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.color, 3));
    geo.computeVertexNormals(); // non-indexed: crisp flat faces
    return geo;
  }
}

// Left-hand offsets of a polyline with mitred corners
export function offsets(points) {
  return points.map((p, i) => {
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(points.length - 1, i + 1)];
    const d1 = new THREE.Vector2(p[0] - a[0], p[1] - a[1]).normalize();
    const d2 = new THREE.Vector2(b[0] - p[0], b[1] - p[1]).normalize();
    if (!d1.lengthSq()) d1.copy(d2);
    if (!d2.lengthSq()) d2.copy(d1);
    const n1 = new THREE.Vector2(-d1.y, d1.x);
    const m = n1.clone().add(new THREE.Vector2(-d2.y, d2.x)).normalize();
    return m.multiplyScalar(Math.min(1.8, 1 / Math.max(0.3, m.dot(n1))));
  });
}

// Sweep a cross-section [[sideways, height, colour of the face that follows], ...]
function sweep(mesher, points, profile) {
  const off = offsets(points);
  const at = (i, [s, y]) => [points[i][0] + off[i].x * s, y, points[i][1] + off[i].y * s];
  for (let i = 0; i < points.length - 1; i++) {
    for (let k = 0; k < profile.length - 1; k++) {
      mesher.quad(at(i, profile[k]), at(i + 1, profile[k]), at(i + 1, profile[k + 1]), at(i, profile[k + 1]), profile[k][2]);
    }
  }
  for (const i of [0, points.length - 1]) {
    for (let k = 1; k < profile.length - 1; k++) {
      mesher.tri(at(i, profile[0]), at(i, profile[k]), at(i, profile[k + 1]), CONCRETE_WALL);
    }
  }
}

// Flat-topped prism over a polygon
export function prism(mesher, points, y0, y1, topColor, wallColor) {
  const pts = points.map((p) => new THREE.Vector2(p[0], p[1]));
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(pts, [])) {
    mesher.tri([pts[a].x, y1, pts[a].y], [pts[b].x, y1, pts[b].y], [pts[c].x, y1, pts[c].y], topColor);
  }
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    mesher.quad([a.x, y1, a.y], [b.x, y1, b.y], [b.x, y0, b.y], [a.x, y0, a.y], wallColor);
  }
}

// Call fn(x, z, direction) every `spacing` metres along a polyline
export function walk(points, spacing, fn) {
  let carry = spacing / 2;
  for (let i = 0; i < points.length - 1; i++) {
    const [ax, az] = points[i];
    const [bx, bz] = points[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    const angle = Math.atan2(bz - az, bx - ax);
    while (carry < len) {
      fn(ax + ((bx - ax) * carry) / len, az + ((bz - az) * carry) / len, angle);
      carry += spacing;
    }
    carry -= len;
  }
}

export function segmentDistance(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(px - ax - dx * t, pz - az - dz * t);
}

function crosses(ax, az, bx, bz, cx, cz, dx, dz) {
  const side = (px, pz, qx, qz, rx, rz) => Math.sign((qx - px) * (rz - pz) - (qz - pz) * (rx - px));
  return side(ax, az, bx, bz, cx, cz) !== side(ax, az, bx, bz, dx, dz) &&
    side(cx, cz, dx, dz, ax, az) !== side(cx, cz, dx, dz, bx, bz);
}

// Traditional dhoni: long hull with a high raked prow and a flat-roofed cabin
function createDhoni(roofColor) {
  const white = new THREE.Color(0.75, 0.74, 0.7);
  const keel = new THREE.Color(0.02, 0.09, 0.22);
  const deck = new THREE.Color(0.3, 0.19, 0.09);
  const m = new Mesher(0, 0);
  const stations = [
    // [along, half beam, deck height]
    [-6.5, 0.9, 1.15], [-5, 1.6, 0.95], [-2, 1.85, 0.85], [1.5, 1.8, 0.85], [4.5, 1.2, 1.05], [6.2, 0.45, 1.5], [7.0, 0.06, 2.4],
  ];
  for (let i = 0; i < stations.length - 1; i++) {
    const [x0, w0, h0] = stations[i];
    const [x1, w1, h1] = stations[i + 1];
    for (const s of [-1, 1]) {
      m.quad([x0, h0, s * w0], [x1, h1, s * w1], [x1, 0.3, s * w1 * 0.9], [x0, 0.3, s * w0 * 0.9], white);
      m.quad([x0, 0.3, s * w0 * 0.9], [x1, 0.3, s * w1 * 0.9], [x1, -0.4, 0], [x0, -0.4, 0], keel);
    }
    m.quad([x0, h0 - 0.12, -w0], [x1, h1 - 0.12, -w1], [x1, h1 - 0.12, w1], [x0, h0 - 0.12, w0], deck);
  }
  m.quad([-6.5, 1.15, -0.9], [-6.5, 1.15, 0.9], [-6.5, 0.3, 0.8], [-6.5, 0.3, -0.8], white);
  m.box(-1.2, 0, 0.8, 1.9, 2.6, 1.3, 0, white);
  m.box(-1.4, 0, 2.25, 2.45, 3.4, 1.75, 0, roofColor);
  for (const x of [-4.4, 1.6]) {
    for (const z of [-1.55, 1.55]) m.box(x, z, 0.8, 2.3, 0.06, 0.06, 0, white);
  }
  return m.build();
}

// ---------------------------------------------------------------- harbour data

export class Harbours {
  constructor(scene) {
    this.scene = scene;
    this.features = [];
    this.grid = new Map(); // spatial hash of breakwater segments and basins
    this.chunks = new Map();
    this.frontCache = new Map();
    this.buildQueue = [];

    this.concrete = withAtmosphere(
      new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }),
      (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           vec2 gp = mod(vWorld.xz, 4000.0);
           float stain = texture2D(tNoise, gp / 37.0 + vWorld.y * 0.11).r;
           float grit = texture2D(tNoise, gp / 5.0 + vWorld.y * 0.6).g;
           diffuseColor.rgb *= 0.78 + stain * 0.28 + grit * 0.16;
           // wet, algae-stained band at the waterline
           float wet = 1.0 - smoothstep(0.15, 0.75, vWorld.y + (stain - 0.5) * 0.35);
           diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.3, 0.38, 0.25), wet);`
        );
      }
    );
    const rockGeo = new THREE.DodecahedronGeometry(1, 0);
    this.rockGeo = rockGeo;
    this.rockMaterial = withAtmosphere(new THREE.MeshLambertMaterial({ color: ROCK }));
    this.boatMaterial = withAtmosphere(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    this.boatGeos = [
      createDhoni(new THREE.Color(0.02, 0.2, 0.5)),
      createDhoni(new THREE.Color(0.5, 0.04, 0.03)),
      createDhoni(new THREE.Color(0.02, 0.32, 0.22)),
    ];
  }

  async load() {
    try {
      const res = await fetch('./public/data/harbours.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = await res.json();
      this.features = raw.map(([kind, area, width, xz]) => {
        const points = [];
        for (let i = 0; i < xz.length; i += 2) points.push([xz[i], xz[i + 1]]);
        return { kind, area: Boolean(area), width, points };
      });
    } catch (err) {
      console.warn('Harbour data unavailable:', err);
      return;
    }

    for (const f of this.features) {
      const [x, z] = f.points[0];
      const key = `${Math.floor(x / CHUNK)},${Math.floor(z / CHUNK)}`;
      if (!this.chunks.has(key)) {
        this.chunks.set(key, {
          cx: (Math.floor(x / CHUNK) + 0.5) * CHUNK,
          cz: (Math.floor(z / CHUNK) + 0.5) * CHUNK,
          features: [],
          group: null,
          rocks: false,
        });
      }
      this.chunks.get(key).features.push(f);

      if (f.kind === BREAKWATER || f.kind === BASIN) {
        const n = f.points.length;
        const last = f.area ? n : n - 1;
        for (let i = 0; i < last; i++) this.index(f, f.points[i], f.points[(i + 1) % n]);
      }
    }
  }

  index(feature, a, b) {
    const item = { feature, a, b };
    for (let ix = Math.floor(Math.min(a[0], b[0]) / GRID); ix <= Math.floor(Math.max(a[0], b[0]) / GRID); ix++) {
      for (let iz = Math.floor(Math.min(a[1], b[1]) / GRID); iz <= Math.floor(Math.max(a[1], b[1]) / GRID); iz++) {
        const key = `${ix},${iz}`;
        if (!this.grid.has(key)) this.grid.set(key, []);
        this.grid.get(key).push(item);
      }
    }
  }

  nearby(x, z, radius) {
    const found = new Set();
    for (let ix = Math.floor((x - radius) / GRID); ix <= Math.floor((x + radius) / GRID); ix++) {
      for (let iz = Math.floor((z - radius) / GRID); iz <= Math.floor((z + radius) / GRID); iz++) {
        for (const item of this.grid.get(`${ix},${iz}`) || []) found.add(item);
      }
    }
    return found;
  }

  // Stretches of an island's coast that form a harbour front.
  // ring is in world coordinates; `public_` marks inhabited / industrial islands.
  // Returns runs of { points: [[x,z]...], out: [[nx,nz]...] }.
  frontage(ring, public_) {
    const key = `${ring[0][0].toFixed(0)},${ring[0][1].toFixed(0)},${ring.length}`;
    if (this.frontCache.has(key)) return this.frontCache.get(key);

    let area = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      area += (a[0] - ring[0][0]) * (b[1] - ring[0][1]) - (b[0] - ring[0][0]) * (a[1] - ring[0][1]);
    }
    const orient = area < 0 ? -1 : 1;

    const samples = [];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(1, Math.round(len / 8));
      for (let k = 0; k < steps; k++) {
        const t = k / steps;
        samples.push({
          x: a[0] + (b[0] - a[0]) * t,
          z: a[1] + (b[1] - a[1]) * t,
          nx: (orient * (b[1] - a[1])) / (len || 1),
          nz: (-orient * (b[0] - a[0])) / (len || 1),
        });
      }
    }

    // Water mostly surrounded by an inhabited island's own arms is a harbour basin
    const outline = ring.filter((_, i) => i % 3 === 0);
    const hitCoast = (ax, az, bx, bz) => {
      let best = Infinity;
      for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
        const [cx, cz] = outline[j];
        const [dx, dz] = outline[i];
        const den = (bx - ax) * (dz - cz) - (bz - az) * (dx - cx);
        if (!den) continue;
        const t = ((cx - ax) * (dz - cz) - (cz - az) * (dx - cx)) / den;
        const u = ((cx - ax) * (bz - az) - (cz - az) * (bx - ax)) / den;
        if (t >= 0 && t <= 1 && u >= 0 && u <= 1) best = Math.min(best, t * Math.hypot(bx - ax, bz - az));
      }
      return best;
    };
    const enclosed = (s) => {
      const ax = s.x + s.nx * 7, az = s.z + s.nz * 7;
      const ray = (turn, reach) => {
        const c = Math.cos(turn), sn = Math.sin(turn);
        return hitCoast(ax, az, ax + (s.nx * c - s.nz * sn) * reach, az + (s.nx * sn + s.nz * c) * reach);
      };
      const ahead = ray(0, 300);
      if (ahead < 25 || ahead === Infinity) return false;
      let hits = 0;
      for (const turn of [-1.35, -0.7, 0.7, 1.35]) if (ray(turn, 260) < Infinity) hits++;
      return hits >= 3;
    };

    const n = samples.length;
    const flags = samples.map((s) => {
      if (public_ && enclosed(s)) {
        // a thin harbour arm gets boulders on its seaward side
        const width = hitCoast(s.x - s.nx * 3, s.z - s.nz * 3, s.x - s.nx * 40, s.z - s.nz * 40);
        if (width < Infinity) s.armWidth = width + 3;
        return true;
      }
      const near = this.nearby(s.x, s.z, 190);
      if (!near.size) return false;
      for (const { feature, a, b } of near) {
        if (feature.kind === BASIN) {
          if (segmentDistance(s.x, s.z, a[0], a[1], b[0], b[1]) < 28) return true;
        } else if (public_ && crosses(s.x + s.nx * 20, s.z + s.nz * 20, s.x + s.nx * 150, s.z + s.nz * 150, a[0], a[1], b[0], b[1])) {
          return true; // water sheltered by a breakwater
        }
      }
      return false;
    });

    const smooth = flags.map((f, i) => f || (flags[(i + n - 1) % n] && flags[(i + 1) % n]) ||
      (flags[(i + n - 2) % n] && flags[(i + 2) % n]));
    const runs = [];
    const start = smooth.indexOf(false);
    const offset = start < 0 ? 0 : start;
    let run = [];
    for (let i = 0; i <= n; i++) {
      const k = (offset + i) % n;
      if (i < n && smooth[k]) run.push(samples[k]);
      else {
        if (run.length >= 5) {
          runs.push({
            points: run.map((s) => [s.x, s.z]),
            out: run.map((s) => [s.nx, s.nz]),
            arm: run.map((s) => s.armWidth || 0),
          });
        }
        run = [];
      }
    }
    this.frontCache.set(key, runs);
    return runs;
  }

  // Dredged water: marina basins plus a channel along every quay
  dredgePolygons(ring, public_) {
    return this.frontage(ring, public_).map(({ points, out }) => {
      const inner = points.map((p, i) => [p[0] + out[i][0] * 9, p[1] + out[i][1] * 9]);
      const outer = points.map((p, i) => [p[0] + out[i][0] * 55, p[1] + out[i][1] * 55]);
      return { inner, outer };
    });
  }

  basinPolygons() {
    return this.features.filter((f) => f.kind === BASIN).map((f) => f.points);
  }

  // Concrete quay wall, bollards, fenders and moored boats along a harbour front.
  // Positions are returned relative to (ox, oz).
  buildQuay(runs, ox, oz) {
    const mesher = new Mesher(ox, oz);
    const boats = [];
    const armour = [];
    for (const { points, out, arm } of runs) {
      const at = (i, d, y) => [points[i][0] + out[i][0] * d, y, points[i][1] + out[i][1] * d];
      // [metres out from the coast, height, colour of the following face]
      const profile = [
        [-7, 1.2, CONCRETE_WALL], [-6.8, DECK_Y, CONCRETE], [10, DECK_Y, KERB], [10.2, DECK_Y + 0.22, KERB],
        [11, DECK_Y + 0.22, CONCRETE_WALL], [11, -3.5, CONCRETE_WALL],
      ];
      for (let i = 0; i < points.length - 1; i++) {
        for (let k = 0; k < profile.length - 1; k++) {
          const [d0, y0, color] = profile[k];
          const [d1, y1] = profile[k + 1];
          mesher.quad(at(i, d0, y0), at(i + 1, d0, y0), at(i + 1, d1, y1), at(i, d1, y1), color);
        }
      }
      for (const i of [0, points.length - 1]) mesher.quad(at(i, -7, DECK_Y), at(i, 11, DECK_Y), at(i, 11, -3.5), at(i, -7, -3.5), CONCRETE_WALL);

      const rand = seeded(Math.floor(Math.abs(points[0][0] * 13 + points[0][1] * 7)));
      for (let i = 0; i < points.length; i++) {
        if (!arm[i]) continue;
        for (let k = 0; k < 7; k++) {
          const [x, , z] = at(i, -arm[i] - rand() * 4, 0);
          armour.push([x - ox + (rand() - 0.5) * 6, 1.1 - rand() * 1.3, z - oz + (rand() - 0.5) * 6, 0.7 + rand() * 0.6, rand() * 6.28, rand() * 6.28]);
        }
      }
      for (let i = 0; i < points.length; i++) {
        const angle = Math.atan2(out[i][0], -out[i][1]);
        const [bx, , bz] = at(i, 9.2, 0);
        mesher.box(bx, bz, DECK_Y, DECK_Y + 0.55, 0.22, 0.22, angle, STEEL);
        const [fx, , fz] = at(i, 11.15, 0);
        mesher.box(fx, fz, 0.15, 1.25, 0.55, 0.16, angle, STEEL); // tyre fender
        if (i % 3 === 1 && i < points.length - 1 && rand() < 0.62) {
          const [x, , z] = at(i, 13.8 + rand() * 0.6, 0);
          const heading = angle + (rand() < 0.5 ? Math.PI : 0) + (rand() - 0.5) * 0.07;
          boats.push({ x: x - ox, z: z - oz, heading, type: Math.floor(rand() * 3), scale: 0.75 + rand() * 0.3 });
        }
      }
    }

    const group = new THREE.Group();
    const rand01 = seeded(99);
    if (runs.length) {
      group.add(new THREE.Mesh(mesher.build(), this.concrete));
      this.addBoats(group, boats);
      this.addRocks(group, armour, rand01);
    }
    return group;
  }

  // rocks: [x, y, z, size, rotation a, rotation b]
  addRocks(group, rocks, rand) {
    if (!rocks.length) return;
    const mesh = new THREE.InstancedMesh(this.rockGeo, this.rockMaterial, rocks.length);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    rocks.forEach(([x, y, z, size, a, b], i) => {
      dummy.position.set(x, y, z);
      dummy.rotation.set(a, b, a * 0.5);
      dummy.scale.set(size, size * 0.75, size);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, color.setScalar(0.65 + rand() * 0.8));
    });
    mesh.computeBoundingSphere();
    group.add(mesh);
  }

  addBoats(group, boats) {
    const dummy = new THREE.Object3D();
    for (let type = 0; type < this.boatGeos.length; type++) {
      const list = boats.filter((b) => b.type === type);
      if (!list.length) continue;
      const mesh = new THREE.InstancedMesh(this.boatGeos[type], this.boatMaterial, list.length);
      list.forEach((b, i) => {
        dummy.position.set(b.x, 0.05, b.z);
        dummy.rotation.set(0, -b.heading, 0);
        dummy.scale.setScalar(b.scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      });
      mesh.computeBoundingSphere();
      group.add(mesh);
    }
  }

  buildChunk(chunk, withRocks) {
    this.disposeChunk(chunk);
    const { cx, cz } = chunk;
    const mesher = new Mesher(cx, cz);
    const rocks = [];
    const boats = [];
    const rand = seeded(Math.floor(Math.abs(cx * 3 + cz)) + 7);

    const addRock = (x, y, z, size) => rocks.push([x - cx, y, z - cz, size, rand() * 6.28, rand() * 6.28]);

    for (const f of chunk.features) {
      const { kind, area, points } = f;
      if (kind === BASIN || points.length < 2) continue;

      if (kind === BREAKWATER || kind === GROYNE) {
        const path = area ? [...points, points[0]] : points;
        if (area) {
          prism(mesher, points, -3, 1.25, ROCK, ROCK);
        } else {
          const half = (f.width || (kind === GROYNE ? 3 : 4.5)) / 2;
          sweep(mesher, points, [
            [-half - 4.5, -3, ROCK], [-half, 1.1, CONCRETE_WALL], [-half * 0.7, 1.65, CONCRETE],
            [half * 0.7, 1.65, CONCRETE_WALL], [half, 1.1, ROCK], [half + 4.5, -3, ROCK],
          ]);
        }
        if (!withRocks) continue;
        const half = area ? 0 : (f.width || (kind === GROYNE ? 3 : 4.5)) / 2;
        walk(path, 1.7, (x, z, angle) => {
          const nx = -Math.sin(angle), nz = Math.cos(angle);
          for (const side of [-1, 1]) {
            for (const [out, y] of area ? [[0.7, 0.7]] : [[0.3, 1.0], [2.0, 0.0]]) {
              const d = side * (half + out + (rand() - 0.5) * 0.8);
              addRock(x + nx * d, y + (rand() - 0.5) * 0.4, z + nz * d, 0.65 + rand() * 0.6);
            }
            if (area) break;
          }
        });
        continue;
      }

      // Piers and quays: concrete in public harbours, timber walkways at resorts
      const [px, pz] = points[Math.floor(points.length / 2)];
      let concrete = kind === QUAY;
      if (!concrete) {
        for (const { a, b } of this.nearby(px, pz, 220)) {
          if (segmentDistance(px, pz, a[0], a[1], b[0], b[1]) < 220) {
            concrete = true;
            break;
          }
        }
      }
      const top = concrete ? CONCRETE : TIMBER;
      const wall = concrete ? CONCRETE_WALL : TIMBER;

      if (area) {
        prism(mesher, points, concrete ? -2.5 : 0.8, DECK_Y - 0.03, top, wall);
        if (!concrete) walk([...points, points[0]], 5, (x, z, a) => mesher.box(x, z, -2.5, 0.9, 0.15, 0.15, a, TIMBER));
        continue;
      }

      const half = (f.width || (kind === QUAY ? 6 : concrete ? 3.6 : 2.2)) / 2;
      const y0 = concrete ? 0.7 : 1.05;
      sweep(mesher, points, [
        [-half, y0, wall], [-half, DECK_Y - 0.06, top], [half, DECK_Y - 0.06, wall], [half, y0, wall], [-half, y0, wall],
      ]);
      walk(points, concrete ? 6 : 4, (x, z, angle) => {
        for (const side of [-1, 1]) {
          const d = side * (half - 0.3);
          const r = concrete ? 0.3 : 0.12;
          mesher.box(x - Math.sin(angle) * d, z + Math.cos(angle) * d, -2.5, y0 + 0.05, r, r, angle, wall);
        }
      });
      if (rand() < 0.3) {
        const [ex, ez] = points[points.length - 1];
        const [qx, qz] = points[points.length - 2];
        const angle = Math.atan2(ez - qz, ex - qx);
        boats.push({
          x: ex - cx - Math.sin(angle) * (half + 2), z: ez - cz + Math.cos(angle) * (half + 2),
          heading: angle, type: Math.floor(rand() * 3), scale: 0.7 + rand() * 0.25,
        });
      }
    }

    const group = new THREE.Group();
    group.position.set(cx, 0, cz);
    if (mesher.position.length) group.add(new THREE.Mesh(mesher.build(), this.concrete));
    this.addRocks(group, rocks, rand);
    this.addBoats(group, boats);
    this.scene.add(group);
    chunk.group = group;
    chunk.rocks = withRocks;
  }

  disposeChunk(chunk) {
    if (!chunk.group) return;
    for (const child of chunk.group.children) {
      if (child.isInstancedMesh) child.dispose(); // geometry is shared
      else child.geometry.dispose();
    }
    this.scene.remove(chunk.group);
    chunk.group = null;
  }

  update(cameraPos) {
    let best = null;
    let bestDist = Infinity;
    for (const chunk of this.chunks.values()) {
      const d = Math.hypot(chunk.cx - cameraPos.x, chunk.cz - cameraPos.z, cameraPos.y);
      if (d > 16000) {
        this.disposeChunk(chunk);
        continue;
      }
      if (d > 12000) continue;
      // boulders only where they can be seen
      const rocks = d < 3200 || (chunk.rocks && d < 4200);
      if ((!chunk.group || chunk.rocks !== rocks) && d < bestDist) {
        best = { chunk, rocks };
        bestDist = d;
      }
    }
    if (best) this.buildChunk(best.chunk, best.rocks);
  }
}
