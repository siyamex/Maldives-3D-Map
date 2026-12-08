// Bathymetry for the whole archipelago, baked on the GPU from the island, reef and
// lagoon polygons. Three camera-following levels plus one static country-wide level.
// Where the Allen Coral Atlas has mapped the seabed, its reef zones and bottom cover
// replace the estimates made from the polygons.
// Output texel: R = sqrt(depth / 60 m), G = coral amount, B = land (blurred), A = reef edge.
import * as THREE from 'three';

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const BLUR_FRAG = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uStep;
varying vec2 vUv;
void main() {
  vec4 c = texture2D(tSrc, vUv) * 0.227027;
  c += (texture2D(tSrc, vUv + uStep * 1.384615) + texture2D(tSrc, vUv - uStep * 1.384615)) * 0.316216;
  c += (texture2D(tSrc, vUv + uStep * 3.230769) + texture2D(tSrc, vUv - uStep * 3.230769)) * 0.070270;
  gl_FragColor = c;
}
`;

const COMPOSE_FRAG = /* glsl */ `
uniform sampler2D tSharp;
uniform sampler2D tNear;
uniform sampler2D tWide;
uniform sampler2D tHabitat;
varying vec2 vUv;
void main() {
  vec4 s = texture2D(tSharp, vUv); // r land, g reef, b lagoon, a dredged
  vec4 a = texture2D(tNear, vUv);
  vec3 b = texture2D(tWide, vUv).rgb;

  float depth = 60.0;
  depth = mix(depth, 22.0, smoothstep(0.02, 0.5, b.g));     // drop-off slope
  depth = mix(depth, 8.0, smoothstep(0.06, 0.45, a.g));
  float reef = smoothstep(0.28, 0.72, mix(a.g, s.g, 0.35));
  depth = mix(depth, 1.3, reef);                            // reef flat
  float lagoon = smoothstep(0.2, 0.85, a.b);
  depth = mix(depth, mix(3.5, 12.0, smoothstep(0.45, 1.0, b.b)), lagoon);
  float coral = reef * (1.0 - lagoon * 0.8) * 0.45;
  coral = max(coral, lagoon * 0.1);
  float edge = smoothstep(0.12, 0.42, a.g) * (1.0 - smoothstep(0.45, 0.8, a.g));
  edge *= 1.0 - smoothstep(0.02, 0.25, b.b);

  // Satellite-mapped seabed (premultiplied by coverage)
  vec4 h = texture2D(tHabitat, vUv);
  float known = smoothstep(0.05, 0.6, h.a);
  vec3 real = h.rgb / max(h.a, 0.001);
  depth = mix(depth, real.r * real.r * 60.0, known);
  coral = mix(coral, real.g, known);
  edge = mix(edge, real.b * 0.9, known);

  // Sandy apron around every island
  depth = mix(depth, min(depth, 2.4), smoothstep(0.01, 0.22, b.r) * (1.0 - known));
  depth = mix(depth, min(depth, 1.0), smoothstep(0.01, 0.2, a.r));
  depth = mix(depth, 0.12, smoothstep(0.15, 0.5, a.r));

  coral *= 1.0 - smoothstep(0.03, 0.3, a.r);
  edge *= 1.0 - smoothstep(0.0, 0.1, a.r);

  // Harbour basins and channels are dredged deep, with no coral, surf or beach foam
  float dredged = smoothstep(0.15, 0.7, max(a.a, min(s.a, 1.0)));
  depth = mix(depth, max(depth, 5.5), dredged * (1.0 - smoothstep(0.5, 0.9, s.r)));
  coral *= 1.0 - dredged;
  edge *= 1.0 - dredged;

  gl_FragColor = vec4(sqrt(depth / 60.0), coral, a.r * (1.0 - dredged * 0.8), edge);
}
`;

function makeTarget(w, h, extra = {}) {
  return new THREE.WebGLRenderTarget(w, h, {
    depthBuffer: false,
    stencilBuffer: false,
    ...extra,
  });
}

export class SeaMap {
  constructor(renderer, manifest) {
    this.renderer = renderer;
    this.maskScene = new THREE.Scene();
    this.maskCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);
    this.maskCamera.position.z = 5;

    // one mask channel each: r land, g reef, b lagoon, a dredged harbour water
    const channel = (r, g, b, a) =>
      new THREE.ShaderMaterial({
        vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `void main() { gl_FragColor = vec4(${r}.0, ${g}.0, ${b}.0, ${a}.0); }`,
        side: THREE.DoubleSide,
        blending: THREE.CustomBlending,
        blendEquation: THREE.AddEquation,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneFactor,
        depthTest: false,
        depthWrite: false,
        transparent: true,
      });
    this.maskMaterials = {
      islands: channel(1, 0, 0, 0),
      reefs: channel(0, 1, 0, 0),
      lagoons: channel(0, 0, 1, 0),
      dredged: channel(0, 0, 0, 1),
    };

    this.quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene();
    this.quadScene.add(this.quad);

    const pass = (fragmentShader, uniforms) =>
      new THREE.ShaderMaterial({
        vertexShader: FULLSCREEN_VERT,
        fragmentShader,
        uniforms,
        depthTest: false,
        depthWrite: false,
      });
    this.blurMat = pass(BLUR_FRAG, { tSrc: { value: null }, uStep: { value: new THREE.Vector2() } });
    this.composeMat = pass(COMPOSE_FRAG, {
      tSharp: { value: null },
      tNear: { value: null },
      tWide: { value: null },
      tHabitat: { value: null },
    });

    // Habitat tiles are drawn into the same map projection as the polygons
    this.habitatScene = new THREE.Scene();
    this.habitatTiles = new Map();
    this.habitatIndex = null;
    this.loader = new THREE.TextureLoader();

    // Country-wide extent from the atoll bounds
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const a of manifest.atolls) {
      minX = Math.min(minX, a.minX ?? a.cx - 40000);
      maxX = Math.max(maxX, a.maxX ?? a.cx + 40000);
      minZ = Math.min(minZ, a.minZ ?? a.cz - 40000);
      maxZ = Math.max(maxZ, a.maxZ ?? a.cz + 40000);
    }
    const pad = 12000;

    const level = (w, h, spanX, spanZ, cx = 0, cz = 0) => ({
      w,
      h,
      rect: new THREE.Vector4(cx, cz, spanX, spanZ),
      target: makeTarget(w, h, {
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        anisotropy: 4,
      }),
      dirty: true,
    });

    this.levels = [
      level(1024, 1024, 3200, 3200),
      level(2048, 2048, 16000, 16000),
      level(2048, 2048, 90000, 90000),
      level(1024, 4096, maxX - minX + pad * 2, maxZ - minZ + pad * 2, (minX + maxX) / 2, (minZ + maxZ) / 2),
    ];
    this.scratch = new Map();

    this.uniforms = {};
    this.levels.forEach((l, i) => {
      this.uniforms[`tSea${i}`] = { value: l.target.texture };
      this.uniforms[`uRect${i}`] = { value: new THREE.Vector4() };
    });
    this.uniforms.uSeaCam = { value: new THREE.Vector2() };

    const blank = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    blank.needsUpdate = true;
    this.uniforms.tAbyss = { value: blank };

    for (const l of this.levels) this.bake(l); // start as open deep sea
    this.loadHabitat();  }

  // Register one atoll/cell worth of polygons (coordinates relative to ox, oz)
  addPolygons(data, ox, oz) {
    for (const kind of ['islands', 'reefs', 'lagoons']) {
      const positions = [];
      for (const item of data[kind] || []) {
        for (const ring of item.rings || item) {
          if (!ring || ring.length < 3) continue;
          const pts = smoothRing(ring, 2, kind === 'islands' ? 9 : 30).map((p) => new THREE.Vector2(p[0], p[1]));
          for (const tri of THREE.ShapeUtils.triangulateShape(pts, [])) {
            for (const i of tri) positions.push(pts[i].x, pts[i].y, 0);
          }
        }
      }
      if (!positions.length) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      const mesh = new THREE.Mesh(geo, this.maskMaterials[kind]);
      mesh.position.set(ox, oz, 0); // map plane: x = world x, y = world z
      this.maskScene.add(mesh);
    }
    for (const l of this.levels) l.dirty = true;
  }

  loadTexture(url, done) {
    return this.loader.load(url, (tex) => {
      tex.flipY = false; // image row 0 = smallest world z
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.needsUpdate = true;
      done(tex);
    });
  }

  addHabitatQuad(tex, cx, cz, width, height, order) {
    const material = new THREE.ShaderMaterial({
      uniforms: { tMap: { value: tex } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'uniform sampler2D tMap; varying vec2 vUv; void main() { vec4 t = texture2D(tMap, vUv); gl_FragColor = vec4(t.rgb * t.a, t.a); }',
      blending: THREE.NoBlending, // a detail tile replaces the overview beneath it
      depthTest: false,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
    mesh.position.set(cx, cz, 0);
    mesh.renderOrder = order;
    this.habitatScene.add(mesh);
    return mesh;
  }

  async loadHabitat() {
    try {
      const res = await fetch('./public/data/habitat/index.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.habitatIndex = await res.json();
    } catch (err) {
      console.warn('Seabed data unavailable, using estimates:', err);
      return;
    }
    const [cx, cz, sx, sz] = this.habitatIndex.rect;
    this.loadTexture('./public/data/habitat/overview.png', (tex) => {
      this.addHabitatQuad(tex, cx, cz, sx, sz, 0);
      for (const l of this.levels) l.dirty = true;
    });
    this.loadTexture('./public/data/habitat/ocean_depth.png', (tex) => {
      this.uniforms.tAbyss.value = tex;
    });
  }

  // Load full-resolution seabed tiles around the camera, drop distant ones
  streamHabitat(cameraPos) {
    if (!this.habitatIndex) return;
    const size = this.habitatIndex.tileSize;
    let loading = 0;
    for (const tile of this.habitatTiles.values()) if (!tile.mesh) loading++;

    const wanted = [];
    for (const name of this.habitatIndex.tiles) {
      const [ix, iz] = name.split('_').map(Number);
      const x = (ix + 0.5) * size;
      const z = (iz + 0.5) * size;
      const d = Math.hypot(x - cameraPos.x, z - cameraPos.z);
      const tile = this.habitatTiles.get(name);
      if (!tile && d < 22000) wanted.push({ name, x, z, d });
      else if (tile?.mesh && d > 32000) {
        this.habitatScene.remove(tile.mesh);
        tile.mesh.material.uniforms.tMap.value.dispose();
        tile.mesh.material.dispose();
        tile.mesh.geometry.dispose();
        this.habitatTiles.delete(name);
        for (let i = 0; i < 3; i++) this.levels[i].dirty = true;
      }
    }
    wanted.sort((a, b) => a.d - b.d);
    for (const { name, x, z } of wanted.slice(0, Math.max(0, 3 - loading))) {
      const tile = { mesh: null };
      this.habitatTiles.set(name, tile);
      this.loadTexture(`./public/data/habitat/${name}.png`, (tex) => {
        tile.mesh = this.addHabitatQuad(tex, x, z, size, size, 1);
        for (let i = 0; i < 3; i++) this.levels[i].dirty = true;
      });
    }
  }

  addFlat(positions, ox, oz, material) {
    if (!positions.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const mesh = new THREE.Mesh(geo, material);
    mesh.position.set(ox, oz, 0); // map plane: x = world x, y = world z
    this.maskScene.add(mesh);
    for (const l of this.levels) l.dirty = true;
  }

  // Marina basins, world coordinates
  addBasins(polygons) {
    for (const polygon of polygons) {
      const [ox, oz] = polygon[0];
      const pts = polygon.map((p) => new THREE.Vector2(p[0] - ox, p[1] - oz));
      const positions = [];
      for (const tri of THREE.ShapeUtils.triangulateShape(pts, [])) {
        for (const i of tri) positions.push(pts[i].x, pts[i].y, 0);
      }
      this.addFlat(positions, ox, oz, this.maskMaterials.dredged);
    }
  }

  // Strips between two matching polylines, world coordinates
  addChannels(channels) {
    for (const { inner, outer } of channels) {
      const [ox, oz] = inner[0];
      const positions = [];
      const push = (p) => positions.push(p[0] - ox, p[1] - oz, 0);
      for (let i = 0; i < inner.length - 1; i++) {
        for (const p of [inner[i], outer[i], inner[i + 1], inner[i + 1], outer[i], outer[i + 1]]) push(p);
      }
      this.addFlat(positions, ox, oz, this.maskMaterials.dredged);
    }
  }

  scratchFor(w, h) {
    const key = `${w}x${h}`;
    if (!this.scratch.has(key)) {
      this.scratch.set(key, {
        mask: makeTarget(w, h, { samples: 4 }),
        habitat: makeTarget(w, h),
        soft: [makeTarget(w >> 1, h >> 1), makeTarget(w >> 1, h >> 1)],
        near: [makeTarget(w >> 1, h >> 1), makeTarget(w >> 1, h >> 1)],
        wide: [makeTarget(w >> 2, h >> 2), makeTarget(w >> 2, h >> 2)],
      });
    }
    return this.scratch.get(key);
  }

  draw(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.quadScene, this.quadCamera);
  }

  // Separable gaussian of `sigma` metres, widening the step each iteration
  blur(source, pair, level, sigma) {
    const texelX = level.rect.z / pair[0].width;
    const texelZ = level.rect.w / pair[0].height;
    const goal = Math.max(0.5, sigma / Math.max(texelX, texelZ) / 2);
    let src = source;
    let step = Math.min(1, goal);
    for (;;) {
      this.blurMat.uniforms.tSrc.value = src.texture;
      this.blurMat.uniforms.uStep.value.set(step / pair[0].width, 0);
      this.draw(this.blurMat, pair[0]);
      this.blurMat.uniforms.tSrc.value = pair[0].texture;
      this.blurMat.uniforms.uStep.value.set(0, step / pair[0].height);
      this.draw(this.blurMat, pair[1]);
      src = pair[1];
      if (step >= goal) return src;
      step = Math.min(goal, step * 2);
    }
  }

  bake(level) {
    const r = this.renderer;
    const s = this.scratchFor(level.w, level.h);
    const [cx, cz, sx, sz] = [level.rect.x, level.rect.y, level.rect.z, level.rect.w];

    const cam = this.maskCamera;
    cam.left = -sx / 2;
    cam.right = sx / 2;
    cam.top = sz / 2;
    cam.bottom = -sz / 2;
    cam.position.set(cx, cz, 5);
    cam.updateProjectionMatrix();

    const prevTarget = r.getRenderTarget();
    const prevColor = r.getClearColor(new THREE.Color());
    const prevAlpha = r.getClearAlpha();
    r.setClearColor(0x000000, 0);
    r.setRenderTarget(s.mask);
    r.clear();
    r.render(this.maskScene, cam);

    r.setRenderTarget(s.habitat);
    r.clear();
    r.render(this.habitatScene, cam);
    const habitat = this.blur(s.habitat, s.soft, level, 9);

    const near = this.blur(s.mask, s.near, level, 18);
    const wide = this.blur(near, s.wide, level, 120);

    this.composeMat.uniforms.tSharp.value = s.mask.texture;
    this.composeMat.uniforms.tNear.value = near.texture;
    this.composeMat.uniforms.tWide.value = wide.texture;
    this.composeMat.uniforms.tHabitat.value = habitat.texture;
    this.draw(this.composeMat, level.target);

    r.setRenderTarget(prevTarget);
    r.setClearColor(prevColor, prevAlpha);
    level.dirty = false;
  }

  update(cameraPos) {
    this.streamHabitat(cameraPos);
    let budget = 1; // at most one re-bake per frame
    for (let i = 0; i < this.levels.length; i++) {
      const l = this.levels[i];
      if (i < 3) {
        const span = l.rect.z;
        const moved =
          Math.abs(cameraPos.x - l.rect.x) > span * 0.12 || Math.abs(cameraPos.z - l.rect.y) > span * 0.12;
        if ((moved || l.dirty) && budget > 0) {
          const texel = span / l.w;
          l.rect.x = Math.round(cameraPos.x / texel) * texel;
          l.rect.y = Math.round(cameraPos.z / texel) * texel;
          this.bake(l);
          budget--;
        }
      } else if (l.dirty && budget > 0) {
        this.bake(l);
        budget--;
      }
      // Camera-relative rectangle keeps float precision hundreds of km from the origin
      this.uniforms[`uRect${i}`].value.set(l.rect.x - cameraPos.x, l.rect.y - cameraPos.z, l.rect.z, l.rect.w);
    }
    this.uniforms.uSeaCam.value.set(cameraPos.x, cameraPos.z);
  }
}

export const SEA_MAP_GLSL = /* glsl */ `
uniform sampler2D tSea0;
uniform sampler2D tSea1;
uniform sampler2D tSea2;
uniform sampler2D tSea3;
uniform vec4 uRect0;
uniform vec4 uRect1;
uniform vec4 uRect2;
uniform vec4 uRect3;

float seaWeight(vec2 uv) {
  vec2 e = abs(uv - 0.5);
  return 1.0 - smoothstep(0.36, 0.48, max(e.x, e.y));
}

// rel = world xz minus camera xz; dx, dy = its screen derivatives (zero in vertex shaders).
// Only the finest level covering the point is fetched, blending at the borders.
vec4 seaSample(vec2 rel, vec2 dx, vec2 dy) {
  vec4 c = vec4(0.0);
  float left = 1.0;
  vec2 uv = (rel - uRect0.xy) / uRect0.zw + 0.5;
  float w = seaWeight(uv);
  if (w > 0.0) { c += textureGrad(tSea0, uv, dx / uRect0.zw, dy / uRect0.zw) * w; left -= w; }
  if (left > 0.0) {
    uv = (rel - uRect1.xy) / uRect1.zw + 0.5;
    w = seaWeight(uv) * left;
    if (w > 0.0) { c += textureGrad(tSea1, uv, dx / uRect1.zw, dy / uRect1.zw) * w; left -= w; }
  }
  if (left > 0.001) {
    uv = (rel - uRect2.xy) / uRect2.zw + 0.5;
    w = seaWeight(uv) * left;
    if (w > 0.0) { c += textureGrad(tSea2, uv, dx / uRect2.zw, dy / uRect2.zw) * w; left -= w; }
  }
  if (left > 0.001) {
    uv = (rel - uRect3.xy) / uRect3.zw + 0.5;
    if (max(abs(uv.x - 0.5), abs(uv.y - 0.5)) < 0.5) c += textureGrad(tSea3, uv, dx / uRect3.zw, dy / uRect3.zw) * left;
    else c += vec4(1.0, 0.0, 0.0, 0.0) * left;
  }
  return c;
}
`;

// Rounds off the corners of surveyed coastlines (cut limited so shapes keep their size)
export function smoothRing(ring, iterations = 2, maxCut = 9) {
  let pts = ring;
  for (let k = 0; k < iterations; k++) {
    const next = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const t = Math.min(0.25, maxCut / (len || 1));
      next.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      next.push([b[0] + (a[0] - b[0]) * t, b[1] + (a[1] - b[1]) * t]);
    }
    pts = next;
  }
  return pts;
}
