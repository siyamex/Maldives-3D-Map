// Maldivian island vegetation: coconut palms (dhivehi ruh), broadleaf trees (sea almond,
// breadfruit), screwpine (kashikeyo) and beach shrubs (magoo). All species share one
// leaf/bark texture atlas and one material.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const ATLAS = 1024;
// [x, y, width, height] in canvas pixels
const TILE = {
  frond: [0, 0, 1024, 256],
  leaves: [0, 256, 512, 512],
  blade: [512, 256, 512, 128],
  bark: [528, 400, 224, 480],
  shrub: [768, 400, 256, 256],
  solid: [800, 700, 128, 128],
};

function seeded(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function leafShape(ctx, x, y, angle, length, width, color, rib) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(length * 0.4, -width, length, 0);
  ctx.quadraticCurveTo(length * 0.4, width, 0, 0);
  ctx.fill();
  if (rib) {
    ctx.strokeStyle = rib;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(length * 0.9, 0);
    ctx.stroke();
  }
  ctx.restore();
}

export function createVegetationAtlas() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = ATLAS;
  const ctx = canvas.getContext('2d');
  const rand = seeded(77);
  const green = (h, s, l) => `hsl(${h + (rand() - 0.5) * 12}, ${s}%, ${l + (rand() - 0.5) * 10}%)`;

  // Coconut frond: central rib with many narrow leaflets swept toward the tip
  for (let i = 0; i < 74; i++) {
    const t = i / 74;
    const x = 40 + t * 940;
    const len = 40 + 150 * Math.sin(Math.PI * Math.min(1, 0.14 + t * 0.86));
    for (const side of [-1, 1]) {
      const sweep = 0.72 - t * 0.3 + (rand() - 0.5) * 0.12;
      const length = Math.min(len, 118 / Math.sin(sweep));
      leafShape(ctx, x + rand() * 8, 128, side * sweep, length, 9, green(86, 58, 31), 'rgba(190,205,90,0.55)');
    }
  }
  ctx.strokeStyle = '#a9a447';
  ctx.lineCap = 'round';
  for (let i = 0; i < 20; i++) {
    ctx.lineWidth = 13 - i * 0.55;
    ctx.beginPath();
    ctx.moveTo(8 + i * 50, 128);
    ctx.lineTo(58 + i * 50, 128);
    ctx.stroke();
  }

  // Broadleaf cluster: overlapping oval leaves, darker underneath
  const cluster = ([ox, oy, w, h], count, size, hue, sat, light) => {
    for (let i = 0; i < count; i++) {
      const a = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * (w / 2 - size * 1.1);
      const x = ox + w / 2 + Math.cos(a) * r;
      const y = oy + h / 2 + Math.sin(a) * r;
      const depth = i / count;
      leafShape(ctx, x, y, a + (rand() - 0.5) * 2, size * (0.7 + rand() * 0.5), size * 0.42,
        green(hue, sat, light - 12 + depth * 18), 'rgba(200,220,130,0.35)');
    }
  };
  cluster(TILE.leaves, 520, 52, 96, 52, 30);
  cluster(TILE.shrub, 260, 30, 84, 50, 43);

  // Screwpine blade: long, stiff, spiny-edged strap
  const [bx, by, bw, bh] = TILE.blade;
  ctx.fillStyle = '#5f8a2c';
  ctx.beginPath();
  ctx.moveTo(bx + 4, by + bh * 0.2);
  ctx.quadraticCurveTo(bx + bw * 0.6, by + bh * 0.18, bx + bw - 4, by + bh * 0.5);
  ctx.quadraticCurveTo(bx + bw * 0.6, by + bh * 0.82, bx + 4, by + bh * 0.8);
  ctx.fill();
  ctx.strokeStyle = '#9db44a';
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.moveTo(bx + 4, by + bh / 2);
  ctx.lineTo(bx + bw * 0.85, by + bh / 2);
  ctx.stroke();

  // Palm bark with the ring scars left by old fronds
  const [kx, ky, kw, kh] = TILE.bark;
  ctx.fillStyle = '#8d7f6c';
  ctx.fillRect(kx - 16, ky - 16, kw + 32, kh + 32);
  for (let y = ky - 8; y < ky + kh; y += 15) {
    ctx.fillStyle = 'rgba(52,41,30,0.55)';
    ctx.fillRect(kx - 16, y + rand() * 3, kw + 32, 4);
    ctx.fillStyle = 'rgba(196,184,160,0.35)';
    ctx.fillRect(kx - 16, y + 5, kw + 32, 3);
  }
  for (let i = 0; i < 2600; i++) {
    ctx.fillStyle = rand() < 0.5 ? 'rgba(40,32,24,0.25)' : 'rgba(210,200,178,0.22)';
    ctx.fillRect(kx + rand() * kw, ky + rand() * kh, 2, 6 + rand() * 10);
  }

  const [sx, sy, sw, sh] = TILE.solid;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(sx - 24, sy - 24, sw + 48, sh + 48);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// u, v in 0..1 within a tile -> atlas coordinates
function atlasUv([x, y, w, h], u, v) {
  return [(x + u * w) / ATLAS, 1 - (y + v * h) / ATLAS];
}

class Builder {
  constructor() {
    this.position = [];
    this.normal = [];
    this.uv = [];
    this.color = [];
    this.sway = [];
  }

  vertex(p, n, uv, c, sway) {
    this.position.push(p.x, p.y, p.z);
    this.normal.push(n.x, n.y, n.z);
    this.uv.push(uv[0], uv[1]);
    this.color.push(c.r, c.g, c.b);
    this.sway.push(sway);
  }

  quad(a, b, c, d) {
    for (const v of [a, b, c, b, d, c]) this.vertex(...v);
  }

  build() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.color, 3));
    geo.setAttribute('aSway', new THREE.Float32BufferAttribute(this.sway, 1));
    return geo;
  }
}

const WHITE = new THREE.Color(1, 1, 1);

// Tapered tube along a curve(t) -> Vector3
function tube(b, curve, radiusAt, rings, sides, tile, color, repeat = 1) {
  const ring = (i) => {
    const t = i / rings;
    const c = curve(t);
    const r = radiusAt(t);
    const out = [];
    for (let s = 0; s <= sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      const n = new THREE.Vector3(Math.cos(a), 0.1, Math.sin(a)).normalize();
      const p = new THREE.Vector3(c.x + n.x * r, c.y, c.z + n.z * r);
      out.push([p, n, atlasUv(tile, s / sides, (t * repeat) % 1.0001), color, t * 0.25]);
    }
    return out;
  };
  let low = ring(0);
  for (let i = 1; i <= rings; i++) {
    const high = ring(i);
    for (let s = 0; s < sides; s++) b.quad(low[s], low[s + 1], high[s], high[s + 1]);
    low = high;
  }
}

// A frond or blade: starts at `elevation` radians and droops as it runs outward
function frond(b, origin, yaw, elevation, droop, length, halfWidth, fold, segments, tile, color) {
  const dir = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw));
  const side = new THREE.Vector3(-dir.z, 0, dir.x);
  const spine = origin.clone();
  const step = length / segments;
  let previous = null;

  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const angle = elevation - droop * Math.pow(t, 1.4);
    const up = new THREE.Vector3(-dir.x * Math.sin(angle), Math.cos(angle), -dir.z * Math.sin(angle));
    const station = [-1, 0, 1].map((k) => {
      const p = spine.clone().addScaledVector(side, k * halfWidth).addScaledVector(up, -Math.abs(k) * fold);
      const n = new THREE.Vector3(0, 1, 0).addScaledVector(up, 0.8).addScaledVector(side, k * 0.55).normalize();
      return [p, n, atlasUv(tile, 0.005 + t * 0.99, 0.5 + k * 0.49), color, 0.25 + t * (k ? 1.0 : 0.8)];
    });
    if (previous) {
      b.quad(previous[0], previous[1], station[0], station[1]);
      b.quad(previous[1], previous[2], station[1], station[2]);
    }
    previous = station;
    const mid = elevation - droop * Math.pow(t + 0.5 / segments, 1.4);
    spine.addScaledVector(dir, Math.cos(mid) * step);
    spine.y += Math.sin(mid) * step;
  }
}

function coconut(b, center, radius, color) {
  const ico = new THREE.IcosahedronGeometry(radius, 0);
  const p = ico.attributes.position;
  const uv = atlasUv(TILE.solid, 0.5, 0.5);
  for (let i = 0; i < p.count; i++) {
    const n = new THREE.Vector3().fromBufferAttribute(p, i);
    b.vertex(n.clone().add(center), n.clone().normalize(), uv, color, 0.2);
  }
  ico.dispose();
}

// Coconut palm leaning toward +x, `height` metres to the crown
function createCoconutPalm(height, lean, seed, detailed) {
  const rand = seeded(seed);
  const b = new Builder();
  const curve = (t) => new THREE.Vector3(lean * Math.pow(t, 1.7), height * t, Math.sin(t * 3.1) * lean * 0.06);
  tube(b, curve, (t) => 0.19 - 0.07 * t + 0.2 * Math.pow(1 - t, 9), detailed ? 9 : 3, detailed ? 7 : 3, TILE.bark, WHITE, 2);

  const crown = curve(1);
  const count = detailed ? 21 : 9;
  for (let i = 0; i < count; i++) {
    const age = i / (count - 1); // 0 = new spear leaf, 1 = old hanging frond
    const yaw = i * 2.39996 + rand() * 0.3;
    const elevation = 1.25 - age * 1.45 + (rand() - 0.5) * 0.2;
    const droop = 0.7 + age * 0.75 + rand() * 0.3;
    const tint = new THREE.Color(1, 1, 1);
    if (age > 0.88) tint.setRGB(1.55, 1.05, 0.5); // drying yellow-brown
    else if (age < 0.3) tint.setRGB(1.18, 1.2, 0.95);
    else tint.setScalar(0.85 + rand() * 0.25);
    const length = (4.3 + rand() * 1.3) * (age < 0.15 ? 0.7 : 1);
    frond(b, crown, yaw, elevation, droop, length, detailed ? 1.12 : 1.4, 0.42, detailed ? 8 : 3, TILE.frond, tint);
  }

  if (detailed) {
    const husk = new THREE.Color(0.2, 0.24, 0.03);
    const ripe = new THREE.Color(0.34, 0.2, 0.04);
    for (let i = 0; i < 7; i++) {
      const a = i * 2.1;
      const at = crown.clone().add(new THREE.Vector3(Math.cos(a) * 0.34, -0.3 - (i % 3) * 0.2, Math.sin(a) * 0.34));
      coconut(b, at, 0.21, i % 3 ? husk : ripe);
    }
  }
  return b.build();
}

// Cards of leaf clusters scattered over an irregular dome
function leafCards(b, rand, center, rx, ry, count, size, tile, tint) {
  for (let i = 0; i < count; i++) {
    const y = 1 - (i / count) * 1.5; // mostly the upper hemisphere
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = i * 2.39996;
    const n = new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r).normalize();
    const p = new THREE.Vector3(n.x * rx, n.y * ry, n.z * rx).multiplyScalar(0.72 + rand() * 0.35).add(center);
    const face = n.clone().add(new THREE.Vector3(rand() - 0.5, 0.5 + rand() * 0.5, rand() - 0.5)).normalize();
    const t1 = new THREE.Vector3().crossVectors(face, new THREE.Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5)).normalize();
    const t2 = new THREE.Vector3().crossVectors(face, t1);
    const s = size * (0.8 + rand() * 0.5);
    const shade = tint.clone().multiplyScalar(THREE.MathUtils.clamp(0.82 + n.y * 0.35 + (rand() - 0.5) * 0.25, 0.55, 1.2));
    const lit = n.clone().add(new THREE.Vector3(0, 0.45, 0)).normalize();
    const corner = (u, v) => [
      p.clone().addScaledVector(t1, (u - 0.5) * s).addScaledVector(t2, (v - 0.5) * s),
      lit, atlasUv(tile, u, v), shade, 0.3,
    ];
    b.quad(corner(0, 0), corner(1, 0), corner(0, 1), corner(1, 1));
  }
}

// Solid lumpy canopy used for distant trees
function blob(b, rand, center, rx, ry, color) {
  const ico = new THREE.IcosahedronGeometry(1, 0);
  const p = ico.attributes.position;
  const uv = atlasUv(TILE.solid, 0.5, 0.5);
  for (let i = 0; i < p.count; i++) {
    const n = new THREE.Vector3().fromBufferAttribute(p, i).normalize();
    const k = 1 + 0.28 * Math.sin(n.x * 7 + n.z * 5 + n.y * 3);
    const v = new THREE.Vector3(n.x * rx * k, n.y * ry * k, n.z * rx * k).add(center);
    const shade = color.clone().multiplyScalar(THREE.MathUtils.clamp(0.75 + n.y * 0.5, 0.45, 1.2));
    b.vertex(v, n, uv, shade, 0.2);
  }
  ico.dispose();
}

function createBroadleaf(detailed) {
  const rand = seeded(11);
  const b = new Builder();
  const wood = new THREE.Color(0.62, 0.58, 0.52);
  tube(b, (t) => new THREE.Vector3(0.3 * t * t, 3.4 * t, 0), (t) => 0.34 - 0.16 * t, 2, detailed ? 6 : 3, TILE.bark, wood);
  const clumps = [
    [0.2, 5.1, 0.1, 3.1, 2.1],
    [2.1, 3.9, 0.9, 2.2, 1.5],
    [-1.9, 4.1, -1.1, 2.4, 1.6],
    [-0.6, 3.7, 2.1, 1.9, 1.3],
  ];
  const dark = new THREE.Color(0.05, 0.12, 0.025);
  clumps.forEach(([x, y, z, rx, ry], i) => {
    const c = new THREE.Vector3(x, y, z);
    if (detailed) {
      leafCards(b, rand, c, rx, ry, Math.round(rx * 11), rx * 0.95, TILE.leaves, new THREE.Color(1, 1, 1));
    } else if (i < 3) {
      blob(b, rand, c, rx * 1.05, ry * 1.05, dark);
    }
  });
  return b.build();
}

function createShrub(detailed) {
  const rand = seeded(23);
  const b = new Builder();
  if (detailed) {
    leafCards(b, rand, new THREE.Vector3(0, 0.75, 0), 1.5, 1.0, 22, 1.25, TILE.shrub, new THREE.Color(1, 1, 1));
  } else {
    blob(b, rand, new THREE.Vector3(0, 0.6, 0), 1.6, 1.0, new THREE.Color(0.13, 0.23, 0.04));
  }
  return b.build();
}

// Screwpine: stilt roots, a forked trunk and spiralling rosettes of stiff blades
function createScrewpine(detailed) {
  const rand = seeded(31);
  const b = new Builder();
  const wood = new THREE.Color(0.9, 0.82, 0.62);
  tube(b, (t) => new THREE.Vector3(0, 0.9 + 1.9 * t, 0), () => 0.16, 1, 4, TILE.bark, wood);
  if (detailed) {
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      tube(b, (t) => new THREE.Vector3(Math.cos(a) * 0.85 * (1 - t), 1.3 * t, Math.sin(a) * 0.85 * (1 - t)),
        () => 0.055, 1, 3, TILE.bark, wood);
    }
  }
  const heads = [[0.9, 3.7, 0.2], [-0.8, 3.3, 0.5], [0.0, 3.1, -0.9]];
  for (const [x, y, z] of heads) {
    const head = new THREE.Vector3(x, y, z);
    tube(b, (t) => new THREE.Vector3(x * t, 2.6 + (y - 2.6) * t, z * t), () => 0.09, 1, 3, TILE.bark, wood);
    const count = detailed ? 18 : 7;
    for (let i = 0; i < count; i++) {
      const age = i / count;
      frond(b, head, i * 2.39996, 1.2 - age * 1.5, 0.5 + age * 0.8, 1.5 + rand() * 0.4, detailed ? 0.12 : 0.3, 0.05,
        detailed ? 3 : 2, TILE.blade, new THREE.Color().setScalar(0.85 + rand() * 0.3));
    }
  }
  return b.build();
}

export const SPECIES = { PALM_TALL: 0, PALM: 1, PALM_LEAN: 2, BROADLEAF: 3, SCREWPINE: 4, SHRUB: 5 };

// For every species: [near geometry, far geometry, crown radius (m), height (m)]
export function createTreeLibrary() {
  const palm = (h, lean, seed) => [createCoconutPalm(h, lean, seed, true), createCoconutPalm(h, lean, seed, false), 4.2, h];
  return [
    palm(13.5, 1.8, 5),
    palm(10.0, 1.4, 9),
    palm(7.5, 3.8, 13),
    [createBroadleaf(true), createBroadleaf(false), 3.8, 5],
    [createScrewpine(true), createScrewpine(false), 2.0, 3.4],
    [createShrub(true), createShrub(false), 1.7, 1],
  ];
}

export function pointInRing(px, pz, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], zi = ring[i][1];
    const xj = ring[j][0], zj = ring[j][1];
    const intersect = zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

// Distance to the coastline and the point on it that is closest
export function nearestOnRing(px, pz, ring) {
  let best = Infinity;
  let bx = 0;
  let bz = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const ax = ring[j][0], az = ring[j][1];
    const dx = ring[i][0] - ax, dz = ring[i][1] - az;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz || 1)));
    const d = (px - ax - dx * t) ** 2 + (pz - az - dz * t) ** 2;
    if (d < best) {
      best = d;
      bx = ax + dx * t;
      bz = az + dz * t;
    }
  }
  return [Math.sqrt(best), bx, bz];
}
