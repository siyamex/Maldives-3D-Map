// Sky colour, haze and cloud shadows shared by sky, clouds, water and land so that
// everything meets at the horizon and is lit by the same sun.
import * as THREE from 'three';
import { createNoiseTexture } from '../world/ProceduralTextures.js';

export const WRAP = 260000; // multiple of every cloud-texture period

export const atmo = {
  uSunDir: { value: new THREE.Vector3(0.5, 0.7, 0.5).normalize() },
  uSunColor: { value: new THREE.Color(1, 0.95, 0.86) },
  uZenith: { value: new THREE.Color() },
  uHorizon: { value: new THREE.Color() },
  uCloudCover: { value: 0.32 },
  uWind: { value: new THREE.Vector2() },
  tNoise: { value: createNoiseTexture() },
};

export const SKY_GLSL = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uZenith;
uniform vec3 uHorizon;

vec3 skyColor(vec3 d) {
  float h = max(d.y, 0.0);
  vec3 col = mix(uZenith, uHorizon, pow(1.0 - h, 5.0));
  col = mix(col, uZenith * 1.55 + uHorizon * 0.12, exp(-h * 5.5) * 0.35);
  float s = max(dot(d, uSunDir), 0.0);
  col += uSunColor * (pow(s, 8.0) * 0.07 + pow(s, 180.0) * 0.35);
  return col;
}
`;

export const HAZE_GLSL = /* glsl */ `
// Exponential atmosphere: thick looking along the sea, thin looking down from altitude
vec3 applyHaze(vec3 col, vec3 toPoint) {
  float dist = length(toPoint);
  float camY = max(cameraPosition.y, 1.0);
  float ptY = max(cameraPosition.y + toPoint.y, 0.0);
  const float H = 1800.0;
  float dy = camY - ptY;
  float density = abs(dy) < 1.0 ? exp(-camY / H) : H * (exp(-ptY / H) - exp(-camY / H)) / dy;
  float f = 1.0 - exp(-dist * density / 58000.0);
  vec3 dir = toPoint / max(dist, 0.001);
  vec3 haze = skyColor(normalize(vec3(dir.x, max(dir.y, 0.0) + 0.012, dir.z)));
  return mix(col, haze, f);
}
`;

export const CLOUD_SHADOW_GLSL = /* glsl */ `
uniform sampler2D tNoise;
uniform float uCloudCover;
uniform vec2 uWind;

float cloudWeather(vec2 xz) {
  float a = texture2D(tNoise, (xz + uWind) / 26000.0).r;
  float b = texture2D(tNoise, (xz + uWind) / 5200.0).g;
  return a * 0.72 + b * 0.28;
}

float cloudShadow(vec3 p) {
  vec2 xz = p.xz + uSunDir.xz / max(uSunDir.y, 0.15) * (1250.0 - p.y);
  float t = 1.0 - uCloudCover;
  return 1.0 - 0.5 * smoothstep(t - 0.02, t + 0.2, cloudWeather(xz));
}
`;

const cameraWrap = { value: new THREE.Vector2() };

// Adds the shared haze + moving cloud shadows to any built-in three.js material.
export function withAtmosphere(material, extend) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, atmo);
    shader.uniforms.uCamWrap = cameraWrap;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWorld;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
         vec4 atmoPos = vec4(transformed, 1.0);
         #ifdef USE_INSTANCING
           atmoPos = instanceMatrix * atmoPos;
         #endif
         vWorld = (modelMatrix * atmoPos).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vWorld;
         uniform vec2 uCamWrap;
         ${SKY_GLSL}${HAZE_GLSL}${CLOUD_SHADOW_GLSL}`
      )
      .replace(
        '#include <opaque_fragment>',
        `vec3 cloudP = vec3(vWorld.x - cameraPosition.x + uCamWrap.x, vWorld.y, vWorld.z - cameraPosition.z + uCamWrap.y);
         outgoingLight *= cloudShadow(cloudP);
         outgoingLight = applyHaze(outgoingLight, vWorld - cameraPosition);
         #include <opaque_fragment>`
      );
    extend?.(shader);
  };
  material.customProgramCacheKey = () => 'atmo-' + (extend ? extend.toString() : '');
  return material;
}

export function updateAtmosphere(dt, camera) {
  atmo.uWind.value.x = (atmo.uWind.value.x + dt * 9) % WRAP;
  atmo.uWind.value.y = (atmo.uWind.value.y + dt * 4) % WRAP;
  cameraWrap.value.set(camera.position.x % WRAP, camera.position.z % WRAP);
}
