// One water surface for open ocean, atoll interiors, lagoons and reef flats.
// Techniques used by modern water systems: spectrum-based wave cascades, depth-driven
// Beer-Lambert absorption + scattering, refracted seabed, caustics, Fresnel sky and
// cloud reflection, GGX sun glitter, crest scattering, shore and reef-edge foam.
import * as THREE from 'three';
import { atmo, SKY_GLSL, HAZE_GLSL, CLOUD_SHADOW_GLSL, WRAP } from './atmosphere.js';
import { SEA_MAP_GLSL } from './SeaMap.js';
import { createWaveTexture } from '../world/ProceduralTextures.js';

const OCEAN_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform float uTime;
uniform float uChop;
uniform vec2 uAnchor;
${SEA_MAP_GLSL}

varying vec2 vRel;   // world xz relative to camera
varying vec3 vPos;
varying vec2 vSlope;
varying float vCrest;
varying float vDepth;

void swell(vec2 p, vec2 dir, float len, float amp, inout float h, inout vec2 slope) {
  float k = 6.2831853 / len;
  float f = k * dot(dir, p) - sqrt(9.8 * k) * uTime;
  h += amp * sin(f);
  slope += dir * (amp * k * cos(f));
}

void main() {
  vec3 pos = position;
  vec4 wp = modelMatrix * vec4(pos, 1.0);
  vRel = pos.xz;

  float h = 0.0;
  vec2 slope = vec2(0.0);
  float r = length(pos.xz);
  vec4 sea = seaSample(pos.xz, vec2(0.0), vec2(0.0));
  float depth = sea.r * sea.r * 60.0;
  vDepth = depth;
  if (r < 1800.0) {
    float amp = uChop * smoothstep(1.0, 16.0, depth) * (1.0 - smoothstep(500.0, 1800.0, r));
    vec2 p = pos.xz + uAnchor;
    swell(p, vec2(0.866, 0.5), 61.0, 0.22 * amp, h, slope);
    swell(p, vec2(0.45, 0.893), 37.0, 0.12 * amp, h, slope);
    swell(p, vec2(0.98, -0.199), 23.0, 0.07 * amp, h, slope);
  }
  wp.y += h;
  vSlope = slope;
  vCrest = h;
  vPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

const OCEAN_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform float uTime;
uniform float uChop;
uniform vec2 uAnchor;
uniform sampler2D tWaves;
uniform sampler2D tAbyss;

varying vec2 vRel;
varying vec3 vPos;
varying vec2 vSlope;
varying float vCrest;
varying float vDepth;

${SKY_GLSL}
${HAZE_GLSL}
${CLOUD_SHADOW_GLSL}
${SEA_MAP_GLSL}

// One wave cascade: rotated, scrolling lookup into the baked spectrum
vec3 cascade(vec2 p, float size, float angle, float speed) {
  float c = cos(angle), s = sin(angle);
  mat2 m = mat2(c, s, -s, c);
  vec2 uv = (m * p) / size - vec2(speed * uTime / size, 0.0);
  vec3 t = texture2D(tWaves, uv).rgb * 2.0 - 1.0;
  return vec3(transpose(m) * (t.xy * 2.65), t.z);
}

float ggx(float NoH, float rough) {
  float a2 = rough * rough;
  float d = NoH * NoH * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d);
}

void main() {
  #include <logdepthbuf_fragment>
  vec3 toPoint = vPos - cameraPosition;
  float dist = length(toPoint);
  vec3 V = -toPoint / dist;
  vec2 p = vRel + uAnchor;
  vec2 wrapP = vRel + mod(cameraPosition.xz, ${WRAP.toFixed(1)});

  // ---- Surface normal -------------------------------------------------
  vec3 w0 = cascade(p, 410.0, 0.35, 7.0);
  vec3 w1 = cascade(p, 97.0, 0.95, 4.2);
  vec3 w2 = cascade(p, 23.0, 0.10, 2.2);
  vec3 w3 = cascade(p, 5.7, 1.60, 1.1);

  // Screen derivatives taken once, so lookups can sit inside branches
  vec2 dx = dFdx(vRel);
  vec2 dy = dFdy(vRel);
  #define NOISE(uv, size) textureGrad(tNoise, (uv) / size, dx / size, dy / size)

  // Sheltered shallows are calmer than the open sea
  float shelter = mix(0.42, 1.0, smoothstep(2.0, 40.0, vDepth));
  float wind = (0.55 + 0.7 * NOISE(p + uWind * 2.0, 2600.0).g) * shelter * (0.35 + uChop * 0.85);

  vec2 slope = vSlope
    + (w0.xy * 0.030 + w1.xy * 0.048 * (1.0 - smoothstep(6000.0, 20000.0, dist))
    +  w2.xy * 0.062 * (1.0 - smoothstep(1200.0, 6000.0, dist))
    +  w3.xy * 0.055 * (1.0 - smoothstep(150.0, 900.0, dist))) * wind;
  vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));

  // ---- Seabed, seen through the refracting surface ---------------------
  vec4 wob = NOISE(p, 310.0);
  vec2 wobble = (wob.rg - 0.5) * 26.0;
  if (dist < 5000.0) wobble += (NOISE(p, 73.0).gr - 0.5) * 8.0;
  vec2 refr = N.xz * min(vDepth, 7.0) * 0.9;
  vec4 sea = seaSample(vRel + wobble + refr, dx, dy);
  float depth = sea.r * sea.r * 60.0;
  float coral = sea.g;

  float shadow = cloudShadow(vec3(wrapP.x, 0.0, wrapP.y));
  float high = smoothstep(9000.0, 30000.0, cameraPosition.y); // hide repeats from orbit
  shadow = mix(shadow, 1.0, high);
  float sunUp = clamp(uSunDir.y, 0.0, 1.0);
  vec3 sunE = uSunColor * smoothstep(-0.02, 0.35, uSunDir.y) * shadow;
  vec3 skyE = mix(uHorizon, uZenith, 0.6);
  vec3 light = sunE * (0.35 + 0.75 * sunUp) + skyE * 0.55;

  vec2 bp = p + refr;
  float patchB = wob.b;
  vec3 bed = vec3(0.5, 0.45, 0.32);
  if (depth < 30.0) {
    vec4 big = NOISE(bp, 640.0);
    vec4 mid = NOISE(bp, 140.0);
    float farFade = smoothstep(900.0, 3500.0, dist);
    float px = sqrt(length(dx) * length(dy)); // metres of sea under one pixel
    float patchA = big.r;
    patchB = mid.g;
    if (farFade > 0.0) patchB = mix(patchB, NOISE(bp, 2900.0).g, farFade); // no visible tiling
    float grain = mix(NOISE(bp, 19.0).r, 0.5, smoothstep(0.35, 1.4, px)); // tiny tile: fade before it dots
    vec2 warped = bp + (mid.rg - 0.5) * 16.0;
    // rotated so the coral heads never line up in rows
    const mat2 TURN = mat2(0.80, 0.60, -0.60, 0.80);
    float heads = textureGrad(tNoise, TURN * warped / 230.0, TURN * dx / 230.0, TURN * dy / 230.0).b; // ~10 m coral heads
    float bommies = NOISE(warped, 1150.0).b;  // ~50 m patch reefs

    float inShallows = 1.0 - smoothstep(9.0, 24.0, depth);
    // 'coral' is the mapped bottom cover; noise only breaks it into texture
    float rubble = coral * (0.45 + 0.85 * smoothstep(0.25, 0.75, patchB * 0.55 + grain * 0.45));
    float head = (1.0 - smoothstep(0.18, 0.55, heads + (grain - 0.5) * 0.25))
               * smoothstep(0.45, 0.75, patchB) * smoothstep(0.12, 0.4, coral)
               * (1.0 - smoothstep(1.2, 3.2, px));
    float bommie = (1.0 - smoothstep(0.14, 0.5, bommies + (patchB - 0.5) * 0.4))
                 * smoothstep(0.5, 0.7, patchA) * smoothstep(2.5, 6.0, depth) * (1.0 - farFade) * 0.45;
    float dark = clamp(max(max(rubble, head), bommie), 0.0, 1.0);
    // Far away the patchwork averages out instead of visibly tiling
    dark = mix(dark, coral * (0.75 + 0.35 * patchB), farFade) * inShallows;
    depth = mix(depth, depth * 0.55, bommie * inShallows);

    vec3 sand = mix(vec3(0.62, 0.55, 0.38), vec3(0.86, 0.79, 0.60), patchB) * (0.9 + grain * 0.2);
    vec3 coralCol = mix(vec3(0.085, 0.070, 0.030), vec3(0.20, 0.155, 0.070), grain);
    coralCol = mix(coralCol, vec3(0.06, 0.10, 0.065), smoothstep(0.5, 0.8, patchA));
    bed = mix(sand, coralCol, dark);

    // Caustic network focused by the ripples
    float cFade = (1.0 - smoothstep(180.0, 1400.0, dist)) * (1.0 - smoothstep(1.0, 11.0, depth));
    if (cFade > 0.001) {
      vec2 warp = (w2.xy + w1.xy) * 0.55;
      float c1 = NOISE(bp + warp + uTime * vec2(0.7, 0.4), 71.0).a;
      float c2 = NOISE(bp * 1.13 - warp - uTime * vec2(0.5, 0.8), 59.0).a;
      float caustic = pow(1.0 - clamp(min(c1, c2) * 2.2, 0.0, 1.0), 4.0);
      bed *= 1.0 + (caustic * 1.5 - 0.22) * cFade * sunUp;
    }
  }

  // ---- Beer-Lambert absorption + in-scattering -------------------------
  float cosV = sqrt(1.0 - (1.0 - V.y * V.y) / 1.77);
  float path = depth * (1.0 / max(cosV, 0.5) + 1.0 / max(sunUp, 0.5)) * 0.62;
  vec3 transmit = exp(-path * vec3(0.37, 0.058, 0.066));
  vec3 scatter = mix(vec3(0.004, 0.33, 0.34), vec3(0.002, 0.112, 0.25), smoothstep(3.0, 18.0, depth));
  scatter = mix(scatter, vec3(0.002, 0.036, 0.130), smoothstep(18.0, 55.0, depth));
  // official depth contours: atoll basins read lighter than the abyss between them
  float abyss = texture2D(tAbyss, (vRel - uRect3.xy) / uRect3.zw + 0.5).r;
  vec3 openSea = mix(vec3(0.002, 0.050, 0.150), vec3(0.001, 0.020, 0.092), smoothstep(0.02, 0.8, abyss));
  scatter = mix(scatter, openSea, smoothstep(30.0, 55.0, depth));
  scatter *= 0.94 + 0.12 * wob.a;
  float veil = 1.0 - exp(-path * 0.13);
  vec3 body = bed * transmit * light * 0.82 + scatter * veil * light * 0.72;

  // Light glowing through wave crests
  float crest = clamp(vCrest * 1.6 + w1.z * 0.5 + 0.1, 0.0, 1.0);
  float through = pow(max(dot(V, -vec3(uSunDir.x, 0.0, uSunDir.z)), 0.0), 3.0);
  body += vec3(0.0, 0.16, 0.14) * crest * (0.06 + through * 0.5) * sunE * smoothstep(3.0, 20.0, depth);

  // ---- Reflection and sun glitter --------------------------------------
  float NoV = max(dot(N, V), 0.02);
  float fresnel = 0.02 + 0.98 * pow(1.0 - NoV, 5.0);
  fresnel = mix(fresnel, min(fresnel, 0.34), smoothstep(150.0, 3000.0, dist)); // rough sea seen far away
  vec3 R = reflect(-V, N);
  R.y = abs(R.y) + 0.015;
  vec3 refl = skyColor(normalize(R));
  vec2 cloudXZ = wrapP + R.xz / max(R.y, 0.06) * 1100.0;
  float cover = smoothstep(1.0 - uCloudCover, 1.22 - uCloudCover, cloudWeather(cloudXZ));
  refl = mix(refl, uHorizon * 0.8 + uSunColor * 0.25, cover * 0.7 * smoothstep(0.02, 0.25, R.y) * (1.0 - high));

  vec3 col = mix(body, refl, fresnel);

  vec3 H = normalize(uSunDir + V);
  float rough = mix(0.11, 0.30, smoothstep(60.0, 9000.0, dist));
  float spec = ggx(max(dot(N, H), 0.0), rough) * (0.02 + 0.98 * pow(1.0 - max(dot(V, H), 0.0), 5.0));
  col += sunE * min(spec / (4.0 * max(NoV, 0.15)), 5.0);

  // ---- Foam -------------------------------------------------------------
  float whitecaps = smoothstep(0.8, 1.2, uChop);
  if (sea.b > 0.15 || sea.a > 0.4 || whitecaps > 0.0) {
    float lace = NOISE(p + w2.xy * 1.2, 47.0).a;
    float froth = NOISE(p - uTime * vec2(1.1, 0.7), 31.0).g;
    float foamTex = smoothstep(0.25, 0.9, froth + (0.35 - lace));

    // Thin lapping line where the water meets the beach
    float shore = sea.b + (froth - 0.5) * 0.09;
    float wash = sin(shore * 34.0 - uTime * 1.5 + patchB * 6.0);
    float foam = smoothstep(0.24, 0.38, shore) * smoothstep(0.35, 0.95, wash * 0.5 + 0.5 + shore - 0.25)
               * (0.35 + 0.65 * foamTex);

    // Surf breaking along the windward reef edge
    float exposure = smoothstep(0.35, 0.75, NOISE(p, 5200.0).r);
    float breakerPhase = fract(sea.a * 1.7 - uTime * 0.11 + patchB * 1.4);
    float breaker = smoothstep(0.55, 0.9, sea.a) * (0.45 + 0.55 * smoothstep(0.55, 1.0, breakerPhase));
    foam = max(foam, breaker * exposure * foamTex * uChop * 1.25);

    // Scattered whitecaps when the wind picks up
    float cap = smoothstep(0.5, 0.85, w1.z) * smoothstep(0.72, 0.95, froth) * whitecaps;
    foam = max(foam, cap * smoothstep(12.0, 40.0, depth) * (1.0 - smoothstep(1500.0, 5000.0, dist)));

    col = mix(col, vec3(0.86, 0.9, 0.9) * (sunE * 0.7 + skyE * 0.5), clamp(foam, 0.0, 1.0));
  }

  // Land seen from so far away that no island mesh is loaded
  float farLand = smoothstep(28000.0, 40000.0, dist) * smoothstep(0.22, 0.5, sea.b);
  col = mix(col, vec3(0.045, 0.11, 0.032) * light, farLand);

  col = applyHaze(col, toPoint);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// Disc centred on the camera: metre-scale rings nearby, kilometre-scale at the horizon
function createRadialGrid(segments = 288, maxRadius = 900000) {
  const radii = [0];
  let r = 0;
  let step = 1.6;
  while (r < maxRadius) {
    r += step;
    step *= 1.043;
    radii.push(r);
  }
  const positions = new Float32Array(radii.length * segments * 3);
  for (let i = 0; i < radii.length; i++) {
    for (let j = 0; j < segments; j++) {
      const a = (j / segments) * Math.PI * 2;
      positions.set([Math.cos(a) * radii[i], 0, Math.sin(a) * radii[i]], (i * segments + j) * 3);
    }
  }
  const index = [];
  for (let i = 0; i < radii.length - 1; i++) {
    for (let j = 0; j < segments; j++) {
      const a = i * segments + j;
      const b = i * segments + ((j + 1) % segments);
      const c = a + segments;
      const d = b + segments;
      index.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(index);
  return geo;
}

export class OceanSystem {
  constructor(scene) {
    this.scene = scene;
    this.uniforms = {
      ...atmo,
      uTime: { value: 0 },
      uChop: { value: 0.75 },
      uAnchor: { value: new THREE.Vector2() },
      tWaves: { value: createWaveTexture() },
    };
    this.mesh = null;
  }

  attachSeaMap(seaMap) {
    const material = new THREE.ShaderMaterial({
      vertexShader: OCEAN_VERT,
      fragmentShader: OCEAN_FRAG,
      uniforms: { ...this.uniforms, ...seaMap.uniforms },
    });
    this.mesh = new THREE.Mesh(createRadialGrid(), material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  setChop(chop) {
    this.uniforms.uChop.value = chop;
  }

  update(dt, cameraPos) {
    this.uniforms.uTime.value = (this.uniforms.uTime.value + dt) % 3600;
    if (!this.mesh) return;
    this.mesh.position.set(cameraPos.x, 0, cameraPos.z);
    this.uniforms.uAnchor.value.set(cameraPos.x % 40000, cameraPos.z % 40000);
  }
}
