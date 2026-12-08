// Plants trees on islands and draws them through a small pool of instanced meshes:
// full leaf detail close to the camera, light versions farther out.
import * as THREE from 'three';
import { atmo, withAtmosphere } from '../environment/atmosphere.js';
import { createTreeLibrary, createVegetationAtlas, pointInRing, nearestOnRing, SPECIES } from './PalmTrees.js';

const GROW_RANGE = 2600;
const NEAR_RANGE = 230;
const NEAR_CAPACITY = [260, 320, 220, 500, 260, 600];
const FAR_CAPACITY = [3500, 4500, 2500, 9000, 2000, 3000];
const FIELDS = 8; // x, z, yaw, scale, species, thinning roll, tint, unused

function seeded(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shadowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const rand = seeded(5);
  // Dappled blot rather than a perfect disc
  for (let i = 0; i < 90; i++) {
    const a = rand() * Math.PI * 2;
    const r = Math.sqrt(rand()) * 46;
    const x = 64 + Math.cos(a) * r;
    const y = 64 + Math.sin(a) * r;
    const g = ctx.createRadialGradient(x, y, 0, x, y, 17);
    g.addColorStop(0, 'rgba(0,0,0,0.3)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - 17, y - 17, 34, 34);
  }
  return new THREE.CanvasTexture(c);
}

export class Vegetation {
  constructor(scene, groundY) {
    this.groundY = groundY;
    this.patches = [];
    this.time = { value: 0 };
    this.dirty = true;
    this.lastPos = new THREE.Vector3(Infinity, 0, 0);
    this.lastDir = new THREE.Vector3();
    this.cooldown = 0;
    this.isBlocked = null; // (worldX, worldZ) => true where buildings or quays stand

    const material = new THREE.MeshLambertMaterial({
      map: createVegetationAtlas(),
      vertexColors: true,
      side: THREE.DoubleSide,
      alphaTest: 0.5,
      alphaToCoverage: true,
    });
    withAtmosphere(material, (shader) => {
      shader.uniforms.uTreeTime = this.time;
      shader.vertexShader =
        'uniform float uTreeTime;\nattribute float aSway;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           #ifdef USE_INSTANCING
             float phase = instanceMatrix[3].x * 0.07 + instanceMatrix[3].z * 0.05;
             float gust = sin(uTreeTime * 1.1 + phase) + 0.35 * sin(uTreeTime * 3.3 + phase * 3.0 + position.x + position.z);
             transformed.x += gust * aSway * 0.14;
             transformed.y += sin(uTreeTime * 2.4 + position.x * 1.3 + phase) * aSway * 0.05;
           #endif`
        );
      shader.fragmentShader = shader.fragmentShader
        // thin leaves would vanish in the smaller mip levels without this boost
        .replace(
          '#include <alphatest_fragment>',
          `vec2 texel = vMapUv * 1024.0;
           float mip = max(0.0, 0.5 * log2(max(dot(dFdx(texel), dFdx(texel)), dot(dFdy(texel), dFdy(texel)))));
           diffuseColor.a *= 1.0 + mip * 0.28;
           #include <alphatest_fragment>`
        )
        // leaves are lit the same from both sides
        .replace(
          '#include <normal_fragment_begin>',
          '#include <normal_fragment_begin>\n#ifdef DOUBLE_SIDED\n  normal *= faceDirection;\n#endif'
        );
    });

    this.group = new THREE.Group();
    scene.add(this.group);
    const library = createTreeLibrary();
    const pool = (geo, capacity) => {
      const mesh = new THREE.InstancedMesh(geo, material, capacity);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.setColorAt(0, new THREE.Color(1, 1, 1));
      mesh.count = 0;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      return mesh;
    };
    this.types = library.map(([near, far, radius, height], i) => ({
      near: pool(near, NEAR_CAPACITY[i]),
      far: pool(far, FAR_CAPACITY[i]),
      radius,
      height,
    }));

    const plane = new THREE.PlaneGeometry(2, 2);
    plane.rotateX(-Math.PI / 2);
    this.shadows = new THREE.InstancedMesh(
      plane,
      new THREE.MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false, opacity: 0.55 }),
      NEAR_CAPACITY.reduce((a, b) => a + b, 0)
    );
    this.shadows.count = 0;
    this.shadows.frustumCulled = false;
    this.group.add(this.shadows);
  }

  // ring: coastline in cell-local coordinates; owner: cell group (position = cell origin)
  addIsland(owner, ring, habitat) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of ring) {
      minX = Math.min(minX, p[0]);
      maxX = Math.max(maxX, p[0]);
      minZ = Math.min(minZ, p[1]);
      maxZ = Math.max(maxZ, p[1]);
    }
    this.patches.push({
      owner, ring, habitat, minX, maxX, minZ, maxZ,
      wx: owner.position.x + (minX + maxX) / 2,
      wz: owner.position.z + (minZ + maxZ) / 2,
      radius: Math.hypot(maxX - minX, maxZ - minZ) / 2,
      trees: null,
    });
  }

  removeOwner(owner) {
    this.patches = this.patches.filter((p) => p.owner !== owner);
    this.dirty = true;
  }

  // Buildings arrived after the trees: plant again around them
  replant(owner) {
    for (const p of this.patches) if (p.owner === owner) p.trees = null;
    this.dirty = true;
  }

  plant(patch) {
    const { ring, habitat, minX, maxX, minZ, maxZ, owner } = patch;
    const spacing = { wild: 55, resort: 70, village: 240, city: 700 }[habitat];
    const limit = { wild: 2400, resort: 2000, village: 600, city: 350 }[habitat];
    const area = (maxX - minX) * (maxZ - minZ);
    const target = Math.min(limit, Math.max(5, Math.floor(area / spacing)));
    const rand = seeded(Math.abs(Math.floor(minX * 31 + minZ * 17)) + 1);
    const trees = [];

    for (let i = 0; i < target * 2 && trees.length < target * FIELDS; i++) {
      const x = minX + rand() * (maxX - minX);
      const z = minZ + rand() * (maxZ - minZ);
      if (!pointInRing(x, z, ring)) continue;
      const [edge, ex, ez] = nearestOnRing(x, z, ring);
      if (edge < 3) continue;
      const wx = owner.position.x + x;
      const wz = owner.position.z + z;
      if (this.isBlocked?.(wx, wz)) continue;

      const roll = rand();
      let species;
      const palm = () => (rand() < 0.45 ? SPECIES.PALM_TALL : SPECIES.PALM);
      if (edge < 8) {
        // beach fringe: shrubs, screwpine and palms leaning over the sand
        if (habitat === 'wild' || habitat === 'resort') {
          species = roll < 0.55 ? SPECIES.SHRUB : roll < 0.74 ? SPECIES.SCREWPINE : SPECIES.PALM_LEAN;
        } else {
          if (roll > 0.35) continue;
          species = roll < 0.2 ? SPECIES.PALM_LEAN : SPECIES.SHRUB;
        }
      } else if (habitat === 'resort') {
        species = roll < 0.55 ? palm() : roll < 0.82 ? SPECIES.BROADLEAF : roll < 0.9 ? SPECIES.SCREWPINE : SPECIES.SHRUB;
      } else if (habitat === 'wild') {
        const palms = edge < 35 ? 0.5 : 0.34;
        species = roll < palms ? palm() : roll < 0.86 ? SPECIES.BROADLEAF : roll < 0.92 ? SPECIES.SCREWPINE : SPECIES.SHRUB;
      } else {
        species = roll < 0.42 ? palm() : SPECIES.BROADLEAF;
      }

      // palms by the water lean out toward the sea
      let yaw = rand() * Math.PI * 2;
      if (species <= SPECIES.PALM_LEAN && edge < 20) yaw = -Math.atan2(ez - z, ex - x) + (rand() - 0.5) * 0.6;

      let scale = 0.8 + rand() * 0.45;
      if (species === SPECIES.BROADLEAF) scale = (edge < 15 ? 0.6 : 0.85) + rand() * 0.55;
      trees.push(wx, wz, yaw, scale, species, rand(), 0.82 + rand() * 0.36, 0);
    }
    patch.trees = new Float64Array(trees);
  }

  update(dt, camera) {
    this.time.value = (this.time.value + dt) % 3600;
    const pos = camera.position;

    let planted = 0;
    for (const p of this.patches) {
      const d = Math.hypot(p.wx - pos.x, p.wz - pos.z, pos.y) - p.radius;
      if (d < GROW_RANGE) {
        if (!p.trees && planted < 2) {
          this.plant(p);
          planted++;
          this.dirty = true;
        }
      } else if (p.trees && d > GROW_RANGE * 1.3) {
        p.trees = null;
        this.dirty = true;
      }
    }

    this.cooldown -= dt;
    const dir = camera.getWorldDirection(new THREE.Vector3());
    const moved = this.lastPos.distanceToSquared(pos) > 35 * 35 || this.lastDir.dot(dir) < 0.94;
    if ((this.dirty || moved) && this.cooldown <= 0) {
      this.refill(pos, dir);
      this.cooldown = 0.2;
    }
  }

  refill(camPos, camDir) {
    this.lastPos.copy(camPos);
    this.lastDir.copy(camDir);
    this.dirty = false;

    const originX = Math.round(camPos.x);
    const originZ = Math.round(camPos.z);
    this.group.position.set(originX, 0, originZ);
    for (const t of this.types) t.near.count = t.far.count = 0;
    let shadowCount = 0;

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const sun = atmo.uSunDir.value;
    const slide = 0.7 / Math.max(sun.y, 0.35);
    const flat = Math.hypot(camDir.x, camDir.z);
    const fx = flat > 0.3 ? camDir.x / flat : 0;
    const fz = flat > 0.3 ? camDir.z / flat : 0;

    const patches = this.patches
      .filter((p) => p.trees)
      .map((p) => [Math.hypot(p.wx - camPos.x, p.wz - camPos.z) - p.radius, p])
      .sort((a, b) => a[0] - b[0]);

    for (const [, patch] of patches) {
      const t = patch.trees;
      for (let i = 0; i < t.length; i += FIELDS) {
        const dx = t[i] - camPos.x;
        const dz = t[i + 1] - camPos.z;
        const flatDist = Math.hypot(dx, dz);
        if (flatDist > 120 && dx * fx + dz * fz < -0.2 * flatDist) continue; // behind the camera
        const d = Math.hypot(flatDist, camPos.y);
        if (d > GROW_RANGE) continue;
        const species = t[i + 4];
        const type = this.types[species];
        const near = d < NEAR_RANGE && type.near.count < NEAR_CAPACITY[species];
        if (!near) {
          if (species === SPECIES.SHRUB && d > 900) continue;
          if (t[i + 5] > THREE.MathUtils.clamp(1.35 - d / 2000, 0.25, 1)) continue; // thin distant forest
        }
        const mesh = near ? type.near : type.far;
        if (mesh.count >= mesh.instanceMatrix.count) continue;

        const scale = t[i + 3];
        dummy.position.set(t[i] - originX, this.groundY - 0.1, t[i + 1] - originZ);
        dummy.rotation.set(0, t[i + 2], 0);
        dummy.scale.setScalar(scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(mesh.count, dummy.matrix);
        const k = t[i + 6];
        mesh.setColorAt(mesh.count, color.setRGB(k * (1.05 - (i % 3) * 0.04), k, k * 0.92));
        mesh.count++;

        if (near) {
          const reach = type.height * scale * slide;
          dummy.position.x -= sun.x * reach;
          dummy.position.z -= sun.z * reach;
          dummy.position.y = this.groundY + 0.04;
          dummy.scale.setScalar(type.radius * scale);
          dummy.updateMatrix();
          this.shadows.setMatrixAt(shadowCount++, dummy.matrix);
        }
      }
    }

    this.shadows.count = shadowCount;
    this.shadows.instanceMatrix.needsUpdate = true;
    for (const type of this.types) {
      for (const mesh of [type.near, type.far]) {
        mesh.instanceMatrix.needsUpdate = true;
        mesh.instanceColor.needsUpdate = true;
      }
    }
  }
}
