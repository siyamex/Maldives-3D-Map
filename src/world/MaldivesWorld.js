import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Vegetation } from './Vegetation.js';
import { Harbours } from './Harbours.js';
import { Transport } from './Transport.js';
import { SeaMap, SEA_MAP_GLSL, smoothRing } from '../environment/SeaMap.js';
import { withAtmosphere } from '../environment/atmosphere.js';

const LAND_Y = 1.3;
const FOOTPRINT_GRID = 24;

function habitatOf(isl, kind) {
  const cat = plain(isl.cat);
  if (kind === 2) return 'city';
  if (kind === 1) return 'village';
  return cat.includes('tourism') ? 'resort' : 'wild';
}

// Inhabited and industrial islands have public harbours
const hasPublicHarbour = (isl) => /residential|industrial|airport|institution/.test(plain(isl.cat));

// Beach cross-section: [metres outward from the coastline, height]
const BEACH_PROFILE = [
  [0, LAND_Y],
  [4, 0.75],
  [9, -0.15],
  [16, -2.2],
];

// Land cap + sloping beach for one coastline ring. aKind selects the ground cover.
function createIslandGeometry(ring, kind) {
  const n = ring.length;
  const pts = ring.map((p) => new THREE.Vector2(p[0], p[1]));
  const orient = THREE.ShapeUtils.isClockWise(pts) ? -1 : 1;

  const out = pts.map((p, i) => {
    const a = pts[(i - 1 + n) % n];
    const b = pts[(i + 1) % n];
    const e1 = new THREE.Vector2().subVectors(p, a).normalize();
    const e2 = new THREE.Vector2().subVectors(b, p).normalize();
    const n1 = new THREE.Vector2(e1.y, -e1.x).multiplyScalar(orient);
    const n2 = new THREE.Vector2(e2.y, -e2.x).multiplyScalar(orient);
    const m = n1.clone().add(n2);
    if (m.lengthSq() < 1e-6) return n2;
    m.normalize();
    return m.multiplyScalar(Math.min(1.6, 1 / Math.max(0.2, m.dot(n2))));
  });

  const positions = [];
  const index = [];
  for (const [offset, y] of BEACH_PROFILE) {
    for (let i = 0; i < n; i++) {
      positions.push(pts[i].x + out[i].x * offset, y, pts[i].y + out[i].y * offset);
    }
  }
  const up = (a, b, c) => {
    // wind every triangle so that its face normal points up
    const ux = positions[b * 3] - positions[a * 3], uz = positions[b * 3 + 2] - positions[a * 3 + 2];
    const vx = positions[c * 3] - positions[a * 3], vz = positions[c * 3 + 2] - positions[a * 3 + 2];
    if (uz * vx - ux * vz >= 0) index.push(a, b, c);
    else index.push(a, c, b);
  };
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(pts, [])) up(a, b, c);
  for (let r = 0; r < BEACH_PROFILE.length - 1; r++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      up(r * n + i, r * n + j, (r + 1) * n + i);
      up(r * n + j, (r + 1) * n + j, (r + 1) * n + i);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  geo.setAttribute('aKind', new THREE.Float32BufferAttribute(new Float32Array(positions.length / 3).fill(kind), 1));
  return geo;
}

const plain = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function islandKind(isl) {
  const cat = plain(isl.cat);
  const name = plain(isl.name);
  if (name === 'hulhule' || name === 'gan' && isl.areaHa > 200 || cat.includes('airport')) return 3;
  if (name === 'male' || name === 'hulhumale') return 2;
  if (cat.includes('residential') || cat.includes('industrial')) return 1;
  return 0;
}

function createLandMaterial(seaMap) {
  const material = new THREE.MeshLambertMaterial();
  return withAtmosphere(material, (shader) => {
    Object.assign(shader.uniforms, seaMap.uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aKind;\nvarying float vKind;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvKind = aKind;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying float vKind;\n${SEA_MAP_GLSL}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
         vec2 gp = mod(vWorld.xz, 40000.0);
         float n1 = texture2D(tNoise, gp / 170.0).r;
         float n2 = texture2D(tNoise, gp / 41.0).g;
         float n3 = texture2D(tNoise, gp / 9.0).r;
         float cells = texture2D(tNoise, gp / 130.0).b;

         // White coral sand, damp and darker at the waterline
         vec3 sand = mix(vec3(0.68, 0.56, 0.36), vec3(0.84, 0.74, 0.52), n2) * (0.92 + n3 * 0.16);
         float wet = 1.0 - smoothstep(0.05, 0.55, vWorld.y + (n2 - 0.5) * 0.2);
         sand = mix(sand, sand * vec3(0.55, 0.52, 0.45), wet);

         vec3 veg = mix(vec3(0.022, 0.065, 0.012), vec3(0.085, 0.17, 0.028), n1);
         veg = mix(veg, vec3(0.16, 0.20, 0.045), smoothstep(0.62, 0.9, n2) * 0.6);
         veg *= 0.62 + 0.75 * smoothstep(0.65, 0.1, cells) + (n3 - 0.5) * 0.4;

         vec3 ground = veg;
         if (vKind > 2.5) ground = mix(vec3(0.13, 0.20, 0.05), vec3(0.23, 0.25, 0.09), n1) * (0.9 + n3 * 0.2);
         else if (vKind > 1.5) ground = mix(vec3(0.22, 0.20, 0.17), vec3(0.34, 0.31, 0.25), n1) * (0.9 + n3 * 0.2);
         else if (vKind > 0.5) ground = mix(vec3(0.52, 0.43, 0.28), veg, smoothstep(0.55, 0.78, n1 * 0.6 + n2 * 0.4));

         // Distance from the coast comes from the blurred land mask
         float shore = seaSample(vWorld.xz - cameraPosition.xz, dFdx(vWorld.xz), dFdy(vWorld.xz)).b;
         float inland = smoothstep(0.66, 0.9, shore + (n2 - 0.5) * 0.28 + (n3 - 0.5) * 0.12);
         if (vKind > 1.5) inland = smoothstep(0.52, 0.62, shore);
         inland *= smoothstep(0.9, 1.25, vWorld.y);
         diffuseColor.rgb = mix(sand, ground, inland);`
      );
  });
}

function ringToShape(ring) {
  if (!ring || ring.length < 3) return null;
  const shape = new THREE.Shape();
  shape.moveTo(ring[0][0], -ring[0][1]);
  for (let i = 1; i < ring.length; i++) shape.lineTo(ring[i][0], -ring[i][1]);
  shape.closePath();
  return shape;
}

function colorizeGeometry(geo, color) {
  const count = geo.attributes.position.count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

export class MaldivesWorld {
  constructor(scene, ocean, renderer) {
    this.scene = scene;
    this.ocean = ocean;
    this.renderer = renderer;
    this.manifest = null;
    this.seaMap = null;
    this.cellStates = new Map();
    this.buildQueue = [];
    this.vegetation = new Vegetation(scene, LAND_Y);
    this.harbours = new Harbours(scene);
    this.transport = new Transport(scene);
    this.footprints = new Map(); // where buildings stand, so trees keep clear
    this.vegetation.isBlocked = (x, z) => this.isOccupied(x, z) || this.transport.blocks(x, z);

    const bldgMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    withAtmosphere(bldgMat, (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vBldgNorm;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBldgNorm = normal;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vBldgNorm;')
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           if (abs(vBldgNorm.y) < 0.5) {
             // pastel walls with a window grid; the vertex colour tints them
             vec3 wallBase = mix(vec3(0.78, 0.74, 0.66), diffuseColor.rgb, 0.28);
             float fy = fract((vWorld.y - ${LAND_Y.toFixed(2)}) * 0.31);
             float fx = fract(mod(vWorld.x + vWorld.z, 1000.0) * 0.28);
             float win = step(0.3, fy) * step(fy, 0.7) * step(0.28, fx) * step(fx, 0.68);
             float fade = 1.0 - smoothstep(900.0, 2600.0, distance(vWorld, cameraPosition));
             diffuseColor.rgb = mix(wallBase, vec3(0.04, 0.08, 0.13), win * 0.75 * fade);
           }`
        );
    });

    this.materials = {
      land: null,
      buildings: bldgMat,
    };

    this.googleApiKey = null;
    this.googleSession = null;
    this.googleTileGroup = new THREE.Group();
    this.scene.add(this.googleTileGroup);
  }

  async init() {
    const res = await fetch('./public/data/manifest.json');
    this.manifest = await res.json();

    this.seaMap = new SeaMap(this.renderer, this.manifest);
    this.materials.land = createLandMaterial(this.seaMap);
    this.ocean.attachSeaMap(this.seaMap);
    await Promise.all([this.harbours.load(), this.transport.load()]);
    this.seaMap.addBasins(this.harbours.basinPolygons());

    const items = this.manifest.cells || this.manifest.atolls;
    this.isCellMode = Boolean(this.manifest.cells);

    for (const c of items) {
      const key = this.isCellMode ? c.k : c.slug;
      const ox = this.isCellMode ? c.ox : c.cx;
      const oz = this.isCellMode ? c.oz : c.cz;
      const group = new THREE.Group();
      group.position.set(ox, 0, oz);
      this.scene.add(group);
      this.cellStates.set(key, {
        meta: { k: key, ox, oz, bc: this.isCellMode ? c.bc : c.buildingCount },
        group,
        terrainState: 'unloaded',
        buildingState: 'unloaded',
        terrainData: null,
        buildingData: null,
      });
    }

    // Every atoll's outline is needed up front so the sea shows reefs all the way to the horizon
    const coasts = [];
    this.polygonsReady = Promise.all(
      [...this.cellStates.keys()].map(async (k) => {
        const st = this.cellStates.get(k);
        const data = await this.loadTerrainData(k);
        if (!data) return;
        this.seaMap.addPolygons(data, st.meta.ox, st.meta.oz);
        for (const isl of data.islands) {
          for (const ring of isl.rings) if (ring.length >= 3) coasts.push(this.toWorld(ring, st));
        }
        const dredged = data.islands.flatMap((isl) =>
          isl.rings.flatMap((ring) =>
            this.harbours.dredgePolygons(this.toWorld(ring, st), hasPublicHarbour(isl))
          )
        );
        this.seaMap.addChannels(dredged);
      })
    ).then(() => this.transport.setLand(coasts));

    return this.manifest;
  }

  toWorld(ring, st) {
    return smoothRing(ring).map((p) => [p[0] + st.meta.ox, p[1] + st.meta.oz]);
  }

  // Footprint boxes and quay strips, hashed on a coarse grid
  occupy(x, z) {
    const key = `${Math.floor(x / FOOTPRINT_GRID)},${Math.floor(z / FOOTPRINT_GRID)}`;
    if (!this.footprints.has(key)) this.footprints.set(key, []);
    return this.footprints.get(key);
  }

  occupyBox(owner, minX, maxX, minZ, maxZ) {
    const box = { owner, minX, maxX, minZ, maxZ };
    for (let x = Math.floor(minX / FOOTPRINT_GRID); x <= Math.floor(maxX / FOOTPRINT_GRID); x++) {
      for (let z = Math.floor(minZ / FOOTPRINT_GRID); z <= Math.floor(maxZ / FOOTPRINT_GRID); z++) {
        this.occupy(x * FOOTPRINT_GRID, z * FOOTPRINT_GRID).push(box);
      }
    }
  }

  isOccupied(x, z) {
    const list = this.footprints.get(`${Math.floor(x / FOOTPRINT_GRID)},${Math.floor(z / FOOTPRINT_GRID)}`);
    return !!list && list.some((b) => x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ);
  }

  loadTerrainData(k) {
    const st = this.cellStates.get(k);
    if (!st.terrainPromise) {
      const url = this.isCellMode ? `./public/data/cells/${k}.json` : `./public/data/atolls/${k}.json`;
      st.terrainPromise = fetch(url)
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null)
        .then((data) => {
          if (!data) st.terrainPromise = null; // allow a retry
          return data;
        });
    }
    return st.terrainPromise;
  }

  async fetchCellTerrain(k) {
    const st = this.cellStates.get(k);
    if (!st || st.terrainState !== 'unloaded') return;
    st.terrainState = 'fetching';
    const data = await this.loadTerrainData(k);
    if (!data) {
      st.terrainState = 'unloaded';
      return;
    }
    st.terrainData = data;
    st.terrainState = 'queued';
    this.buildQueue.push({ type: 'terrain', k });
  }

  async fetchCellBuildings(k) {
    const st = this.cellStates.get(k);
    if (!st || st.buildingState !== 'unloaded' || st.meta.bc === 0) return;
    st.buildingState = 'fetching';
    try {
      const url = this.isCellMode ? `./public/data/bcells/${k}.json` : `./public/data/buildings/${k}.json`;
      const res = await fetch(url);
      if (!res.ok) {
        st.buildingState = 'unloaded';
        return;
      }
      st.buildingData = await res.json();
      st.buildingState = 'queued';
      this.buildQueue.push({ type: 'buildings', k });
    } catch {
      st.buildingState = 'unloaded';
    }
  }

  buildTerrainCell(k) {
    const st = this.cellStates.get(k);
    if (!st || !st.terrainData || st.terrainState !== 'queued') return;
    const data = st.terrainData;
    st.terrainData = null;

    // Reefs and lagoons are painted by the water shader; only islands need geometry
    const geos = [];
    for (const isl of data.islands) {
      const kind = islandKind(isl);
      for (const raw of isl.rings) {
        if (!raw || raw.length < 3) continue;
        const ring = smoothRing(raw);
        geos.push(createIslandGeometry(ring, kind));

        const runs = this.harbours.frontage(this.toWorld(raw, st), hasPublicHarbour(isl));
        if (runs.length) {
          const quay = this.harbours.buildQuay(runs, st.meta.ox, st.meta.oz);
          st.group.add(quay);
          for (const { points } of runs) {
            for (const [x, z] of points) this.occupyBox(st.group, x - 11, x + 11, z - 11, z + 11);
          }
        }
        if (kind < 3) this.vegetation.addIsland(st.group, ring, habitatOf(isl, kind));
      }
    }

    if (geos.length) {
      const merged = mergeGeometries(geos, false);
      st.group.add(new THREE.Mesh(merged, this.materials.land));
      geos.forEach((g) => g.dispose());
    }

    st.terrainState = 'loaded';
  }

  buildBuildingsCell(k) {
    const st = this.cellStates.get(k);
    if (!st || !st.buildingData || st.buildingState !== 'queued') return;
    const buildings = st.buildingData;
    st.buildingData = null;

    const geos = [];
    // Authentic Maldivian aerial roof palette (teal, coral-red, ocean-blue, terracotta, crisp white)
    const roofPalette = [
      new THREE.Color(0x1aa6a8), // Maldivian turquoise roof
      new THREE.Color(0xd94b43), // Coral-red roof
      new THREE.Color(0x2364aa), // Ocean-blue roof
      new THREE.Color(0xd66b38), // Terracotta roof
      new THREE.Color(0xf2f4f7), // Crisp white roof
      new THREE.Color(0x2e8b7a), // Sea-green roof
    ];
    const colTall = new THREE.Color(0xc8d7e6);
    const colMosque = new THREE.Color(0xf5d77f);
    const colInd = new THREE.Color(0x8c9aa6);
    const colHotel = new THREE.Color(0xdcb48e);

    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      const h = Array.isArray(b) ? b[0] : b.h;
      const t = Array.isArray(b) ? b[1] : b.t;
      const pts = Array.isArray(b) ? b[2] : b.p;
      if (!pts || pts.length < 3) continue;
      const shape = ringToShape(pts);
      if (!shape) continue;
      const xs = pts.map((p) => p[0] + st.meta.ox);
      const zs = pts.map((p) => p[1] + st.meta.oz);
      const midX = xs.reduce((a, b) => a + b, 0) / xs.length;
      const midZ = zs.reduce((a, b) => a + b, 0) / zs.length;
      if (this.transport.underBridge(midX, midZ) && !this.transport.isLand(midX, midZ)) continue;
      this.occupyBox(st.group, Math.min(...xs) - 2.5, Math.max(...xs) + 2.5, Math.min(...zs) - 2.5, Math.max(...zs) + 2.5);
      try {
        const g = new THREE.ExtrudeGeometry(shape, {
          depth: h || 5.0,
          bevelEnabled: false,
          curveSegments: 1,
        });
        g.rotateX(-Math.PI / 2);

        let c = roofPalette[i % roofPalette.length];
        if (h > 18 || t === 'apartments' || t === 'commercial') c = colTall;
        else if (t === 'mosque') c = colMosque;
        else if (t === 'industrial' || t === 'warehouse') c = colInd;
        else if (t === 'hotel' || t === 'resort') c = colHotel;

        colorizeGeometry(g, c);
        geos.push(g);
      } catch {
        // Skip invalid footprint
      }
    }

    if (geos.length) {
      const merged = mergeGeometries(geos, false);
      const mesh = new THREE.Mesh(merged, this.materials.buildings);
      mesh.position.y = LAND_Y - 0.05;
      st.group.add(mesh);
      geos.forEach((g) => g.dispose());
    }

    st.buildingState = 'loaded';
    this.vegetation.replant(st.group);
  }

  disposeCell(st) {
    this.vegetation.removeOwner(st.group);
    for (const [key, list] of this.footprints) {
      const kept = list.filter((box) => box.owner !== st.group);
      if (kept.length) this.footprints.set(key, kept);
      else this.footprints.delete(key);
    }
    while (st.group.children.length) {
      const child = st.group.children[st.group.children.length - 1];
      child.traverse((o) => {
        if (o.isInstancedMesh) o.dispose(); // boat geometry is shared
        else if (o.geometry) o.geometry.dispose();
      });
      st.group.remove(child);
    }
    st.terrainState = 'unloaded';
    st.buildingState = 'unloaded';
    st.terrainData = null;
    st.buildingData = null;
  }

  update(dt, camera, forwardDir) {
    const cameraPos = camera.position;
    if (!this.seaMap || !this.cellStates.size) return { loadedCells: 0, nearestAtoll: '—' };

    const alt = cameraPos.y;
    this.seaMap.update(cameraPos);
    this.vegetation.update(dt, camera);
    this.harbours.update(cameraPos);
    this.transport.update(cameraPos);

    // 1. Frame-sliced geometry builder (max 1 heavy cell build per frame for 0 stutter!)
    if (this.buildQueue.length > 0) {
      const job = this.buildQueue.shift();
      if (job.type === 'terrain') this.buildTerrainCell(job.k);
      else this.buildBuildingsCell(job.k);
    }

    // 2. Movement-based streaming: prioritize cells ahead of flight path
    const fx = forwardDir ? forwardDir.x : 0;
    const fz = forwardDir ? forwardDir.z : -1;

    let loadedCells = 0;
    const toLoadTerrain = [];
    const toLoadBuildings = [];

    for (const [k, st] of this.cellStates) {
      const dx = st.meta.ox - cameraPos.x;
      const dz = st.meta.oz - cameraPos.z;
      const dist = Math.hypot(dx, dz);

      const loadRadius = this.isCellMode ? 52000 : 115000;
      const unloadRadius = this.isCellMode ? 82000 : 190000;

      // Unload chunks far behind to keep memory & draw calls low
      if (dist > unloadRadius && (st.terrainState === 'loaded' || st.buildingState === 'loaded')) {
        this.disposeCell(st);
        continue;
      }

      if (st.terrainState === 'loaded') loadedCells++;

      // Forward-biased priority score (smaller = load sooner)
      const dot = dist > 1 ? (dx * fx + dz * fz) / dist : 1;
      const priority = dist - dot * 12000;

      if (dist < loadRadius && st.terrainState === 'unloaded') {
        toLoadTerrain.push({ k, priority });
      }
      if (dist < (this.isCellMode ? 28000 : 45000) && alt < 18000 && st.meta.bc > 0 && st.buildingState === 'unloaded') {
        toLoadBuildings.push({ k, priority });
      }
    }

    toLoadTerrain.sort((a, b) => a.priority - b.priority);
    toLoadBuildings.sort((a, b) => a.priority - b.priority);

    // Fetch up to 3 terrain cells & 2 building cells concurrently
    for (let i = 0; i < Math.min(3, toLoadTerrain.length); i++) {
      this.fetchCellTerrain(toLoadTerrain[i].k);
    }
    for (let i = 0; i < Math.min(2, toLoadBuildings.length); i++) {
      this.fetchCellBuildings(toLoadBuildings[i].k);
    }

    let nearestAtoll = '—';
    let bestD = Infinity;
    for (const a of this.manifest.atolls) {
      const d = Math.hypot(cameraPos.x - a.cx, cameraPos.z - a.cz);
      if (d < bestD) {
        bestD = d;
        nearestAtoll = a.name;
      }
    }

    return { loadedCells, nearestAtoll };
  }

  findNearestIsland(wx, wz, maxDist = 2500) {
    if (!this.manifest) return null;
    let best = null;
    let bestD = maxDist;
    for (const isl of this.manifest.islands) {
      const d = Math.hypot(wx - isl.wx, wz - isl.wz);
      const radius = Math.max(180, Math.sqrt((isl.areaHa || 5) * 10000 / Math.PI) * 1.4);
      if (d < Math.max(bestD, radius) && d < bestD) {
        bestD = d;
        best = isl;
      }
    }
    return best;
  }

  async enableGoogleSatellite(apiKey, centerWx, centerWz) {
    this.googleApiKey = apiKey.trim();
    if (!this.googleApiKey) return false;
    try {
      const res = await fetch(`https://tile.googleapis.com/v1/createSession?key=${encodeURIComponent(this.googleApiKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mapType: 'satellite', language: 'en-US', region: 'MV' }),
      });
      if (!res.ok) throw new Error('Google Maps Session failed: ' + res.status);
      const data = await res.json();
      this.googleSession = data.session;
      this.drapeGoogleTilesAround(centerWx, centerWz);
      return true;
    } catch (err) {
      console.error(err);
      return false;
    }
  }

  drapeGoogleTilesAround(wx, wz) {
    if (!this.googleSession || !this.googleApiKey) return;
    const lat0 = this.manifest.origin.lat;
    const lon0 = this.manifest.origin.lon;
    const lat = lat0 - wz / 110574;
    const lon = lon0 + wx / (111320 * Math.cos((lat0 * Math.PI) / 180));

    const z = 14;
    const n = Math.pow(2, z);
    const xtile = Math.floor(((lon + 180) / 360) * n);
    const latRad = (lat * Math.PI) / 180;
    const ytile = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);

    while (this.googleTileGroup.children.length) {
      const c = this.googleTileGroup.children.pop();
      c.geometry.dispose();
      c.material.dispose();
    }

    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin('anonymous');
    const tileSpanDeg = 360 / n;
    const tileMetersX = tileSpanDeg * 111320 * Math.cos((lat0 * Math.PI) / 180);

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const tx = xtile + dx;
        const ty = ytile + dy;
        const tileLon = (tx / n) * 360 - 180 + tileSpanDeg * 0.5;
        const nLat = Math.PI - (2 * Math.PI * (ty + 0.5)) / n;
        const tileLat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(nLat) - Math.exp(-nLat)));

        const mx = (tileLon - lon0) * 111320 * Math.cos((lat0 * Math.PI) / 180);
        const mz = -(tileLat - lat0) * 110574;
        const tileMetersZ = tileSpanDeg * Math.cos((tileLat * Math.PI) / 180) * 110574;

        const url = `https://tile.googleapis.com/v1/2dtiles/${z}/${tx}/${ty}?session=${this.googleSession}&key=${encodeURIComponent(this.googleApiKey)}`;
        const tex = loader.load(url);
        tex.colorSpace = THREE.SRGBColorSpace;
        const plane = new THREE.Mesh(
          new THREE.PlaneGeometry(tileMetersX, tileMetersZ),
          new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.88 })
        );
        plane.rotation.x = -Math.PI / 2;
        plane.position.set(mx, LAND_Y + 0.4, mz);
        this.googleTileGroup.add(plane);
      }
    }
  }
}
