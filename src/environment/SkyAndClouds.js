// Tropical sky dome plus ray-marched trade-wind cumulus (rendered at half resolution)
// that the seaplane can fly under, through and over.
import * as THREE from 'three';
import { atmo, SKY_GLSL, HAZE_GLSL, CLOUD_SHADOW_GLSL, WRAP, updateAtmosphere } from './atmosphere.js';
import { createCloudNoise } from '../world/ProceduralTextures.js';

const RAY_VERT = /* glsl */ `
uniform mat4 uProjInv;
uniform mat4 uViewInv;
varying vec3 vRay;
varying vec2 vUv;
void main() {
  vUv = uv;
  vec4 v = uProjInv * vec4(position.xy, 0.5, 1.0);
  vRay = mat3(uViewInv) * (v.xyz / v.w);
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const SKY_FRAG = /* glsl */ `
varying vec3 vRay;
${SKY_GLSL}
void main() {
  vec3 d = normalize(vRay);
  vec3 col = skyColor(d);
  col += uSunColor * smoothstep(0.99996, 0.99999, dot(d, uSunDir)) * 18.0;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const CLOUD_FRAG = /* glsl */ `
precision highp sampler3D;
uniform sampler3D tShape;
uniform float uFrame;
varying vec3 vRay;

${SKY_GLSL}
${HAZE_GLSL}
${CLOUD_SHADOW_GLSL}

const float BASE = 850.0;
const float TOP = 2300.0;

float density(vec3 p, bool detailed) {
  float h = (p.y - BASE) / (TOP - BASE);
  if (h <= 0.0 || h >= 1.0) return 0.0;
  float t = 1.0 - uCloudCover;
  float cover = smoothstep(t - 0.06, t + 0.3, cloudWeather(p.xz));
  if (cover <= 0.0) return 0.0;
  // Flat bases, rounded tops that rise higher where the weather is thicker
  float profile = smoothstep(0.0, 0.1, h) * (1.0 - smoothstep(cover * 0.55, cover * 0.55 + 0.42, h));
  if (profile <= 0.0) return 0.0;
  vec3 q = p + vec3(uWind.x, 0.0, uWind.y);
  float shape = texture(tShape, q / 2600.0).r;
  float d = shape * 1.25 + cover * 0.75 - 1.15 + (profile - 1.0) * 0.55;
  if (detailed && d > -0.25) {
    d -= (1.0 - texture(tShape, q / 520.0).r) * 0.22;
    d -= (1.0 - texture(tShape, q / 200.0).r) * 0.07;
  }
  return clamp(d * 2.6, 0.0, 1.0);
}

float hg(float c, float g) {
  return (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * c, 1.5);
}

void main() {
  vec3 rd = normalize(vRay);
  vec3 ro = vec3(mod(cameraPosition.x, ${WRAP.toFixed(1)}), cameraPosition.y, mod(cameraPosition.z, ${WRAP.toFixed(1)}));
  float ry = abs(rd.y) < 1e-4 ? 1e-4 : rd.y;
  float ta = (BASE - ro.y) / ry;
  float tb = (TOP - ro.y) / ry;
  float t0 = max(min(ta, tb), 0.0);
  float t1 = min(max(ta, tb), t0 + 26000.0);
  if (t1 <= t0 || t0 > 70000.0 || uCloudCover <= 0.01) { gl_FragColor = vec4(0.0); return; }

  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float cosT = dot(rd, uSunDir);
  float phase = mix(hg(cosT, 0.55), hg(cosT, -0.2), 0.4) * 0.55;
  vec3 sunCol = uSunColor * smoothstep(-0.05, 0.25, uSunDir.y);
  vec3 ambLow = mix(uHorizon, uZenith, 0.55) * 0.72;
  vec3 ambHigh = mix(uHorizon, uZenith, 0.2) * 1.05;

  float t = t0;
  float transmit = 1.0;
  vec3 light = vec3(0.0);
  float hitT = 0.0;
  float hitW = 0.0;
  float base = clamp((t1 - t0) / 52.0, 60.0, 210.0);

  for (int i = 0; i < 64; i++) {
    if (t >= t1 || transmit < 0.02) break;
    float stepLen = base * (1.0 + t / 9000.0);
    vec3 p = ro + rd * (t + stepLen * (0.2 + 0.6 * jitter));
    float d = density(p, t < 16000.0);
    if (d > 0.001) {
      float od = 0.0;
      float ls = 60.0;
      vec3 lp = p;
      for (int j = 0; j < 4; j++) {
        lp += uSunDir * ls;
        od += density(lp, false) * ls;
        ls *= 1.7;
      }
      float sunT = max(exp(-od * 0.011), exp(-od * 0.0025) * 0.55);
      float h = clamp((p.y - BASE) / (TOP - BASE), 0.0, 1.0);
      vec3 s = sunCol * sunT * (0.55 + phase) + mix(ambLow, ambHigh, h) * 0.75;
      float a = 1.0 - exp(-d * stepLen * 0.016);
      light += s * a * transmit;
      hitT += t * a * transmit;
      hitW += a * transmit;
      transmit *= 1.0 - a;
    }
    t += stepLen;
  }

  float alpha = 1.0 - transmit;
  if (alpha <= 0.002) { gl_FragColor = vec4(0.0); return; }
  vec3 col = light / alpha;
  col = applyHaze(col, rd * (hitT / max(hitW, 1e-4)));
  alpha *= 1.0 - smoothstep(38000.0, 70000.0, t0);
  gl_FragColor = vec4(col * alpha, alpha);
}
`;

const COMPOSITE_FRAG = /* glsl */ `
uniform sampler2D tClouds;
uniform vec2 uTexel;
uniform vec3 uForward;
uniform float uCamY;
uniform float uFar;
varying vec2 vUv;
varying vec3 vRay;

// Depth of the nearest point of the cloud layer along this pixel's ray, so that
// islands, trees and boats in front of the clouds are not painted over.
float layerDepth() {
  vec3 rd = normalize(vRay);
  float t = 0.0;
  if (uCamY < 850.0) t = rd.y > 0.0 ? (850.0 - uCamY) / rd.y : 1e9;
  else if (uCamY > 2300.0) t = rd.y < 0.0 ? (2300.0 - uCamY) / rd.y : 1e9;
  float viewZ = t * dot(rd, uForward);
  return clamp(log2(viewZ + 1.0) / log2(uFar + 1.0), 0.0, 0.999999);
}

void main() {
  gl_FragDepth = layerDepth();
  // Small tent blur hides the ray-march jitter
  vec4 c = texture2D(tClouds, vUv) * 0.25;
  c += (texture2D(tClouds, vUv + uTexel * vec2(1.2, 0.0)) + texture2D(tClouds, vUv - uTexel * vec2(1.2, 0.0))
      + texture2D(tClouds, vUv + uTexel * vec2(0.0, 1.2)) + texture2D(tClouds, vUv - uTexel * vec2(0.0, 1.2))) * 0.125;
  c += (texture2D(tClouds, vUv + uTexel * 1.1) + texture2D(tClouds, vUv - uTexel * 1.1)
      + texture2D(tClouds, vUv + uTexel * vec2(1.1, -1.1)) + texture2D(tClouds, vUv - uTexel * vec2(1.1, -1.1))) * 0.0625;
  if (c.a < 0.003) discard;
  gl_FragColor = vec4(c.rgb / c.a, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor = vec4(gl_FragColor.rgb * c.a, c.a);
}
`;

const DOME_VERT = /* glsl */ `
varying vec3 vRay;
void main() {
  vRay = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export class SkyAndClouds {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.sunDir = atmo.uSunDir.value;

    const fullscreen = new THREE.PlaneGeometry(2, 2);
    this.rayUniforms = {
      uProjInv: { value: new THREE.Matrix4() },
      uViewInv: { value: new THREE.Matrix4() },
    };

    this.skyMesh = new THREE.Mesh(
      fullscreen,
      new THREE.ShaderMaterial({
        vertexShader: RAY_VERT,
        fragmentShader: SKY_FRAG,
        uniforms: { ...atmo, ...this.rayUniforms },
        depthTest: false,
        depthWrite: false,
      })
    );
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = -10;
    this.skyMesh.onBeforeRender = (r, s, camera) => this.setRays(camera);
    scene.add(this.skyMesh);

    this.cloudTarget = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false });
    this.cloudMaterial = new THREE.ShaderMaterial({
      vertexShader: RAY_VERT,
      fragmentShader: CLOUD_FRAG,
      uniforms: { ...atmo, ...this.rayUniforms, tShape: { value: createCloudNoise() }, uFrame: { value: 0 } },
      depthTest: false,
      depthWrite: false,
    });
    this.compositeMaterial = new THREE.ShaderMaterial({
      vertexShader: RAY_VERT,
      fragmentShader: COMPOSITE_FRAG,
      uniforms: {
        ...this.rayUniforms,
        tClouds: { value: this.cloudTarget.texture },
        uTexel: { value: new THREE.Vector2() },
        uForward: { value: new THREE.Vector3() },
        uCamY: { value: 0 },
        uFar: { value: 1 },
      },
      transparent: true,
      premultipliedAlpha: true,
      depthTest: true,
      depthWrite: false,
    });
    this.quad = new THREE.Mesh(fullscreen, this.cloudMaterial);
    this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene();
    this.quadScene.add(this.quad);
    this.quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.sunLight = new THREE.DirectionalLight(0xfff5e4, 3.0);
    this.sunLight.layers.enable(1);
    scene.add(this.sunLight);
    this.hemiLight = new THREE.HemisphereLight(0xcfe8ff, 0xb8a888, 1.3);
    this.hemiLight.layers.enable(1);
    scene.add(this.hemiLight);

    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.envRT = null;
    this.setSize();
  }

  setSize() {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const scale = Math.min(0.5, 720 / size.x);
    const w = Math.max(4, Math.round(size.x * scale));
    const h = Math.max(4, Math.round(size.y * scale));
    this.cloudTarget.setSize(w, h);
    this.compositeMaterial.uniforms.uTexel.value.set(1 / w, 1 / h);
  }

  setRays(camera) {
    this.rayUniforms.uProjInv.value.copy(camera.projectionMatrixInverse);
    this.rayUniforms.uViewInv.value.copy(camera.matrixWorld);
  }

  setSun(elevationDeg, azimuthDeg) {
    const phi = THREE.MathUtils.degToRad(90 - elevationDeg);
    const theta = THREE.MathUtils.degToRad(azimuthDeg);
    this.sunDir.setFromSphericalCoords(1, phi, theta).normalize();

    const day = THREE.MathUtils.smoothstep(elevationDeg, -4, 22);
    const low = THREE.MathUtils.smoothstep(elevationDeg, -6, 4) * (1 - THREE.MathUtils.smoothstep(elevationDeg, 4, 24));

    atmo.uSunColor.value.setRGB(1.0, 0.95, 0.86).lerp(new THREE.Color().setRGB(1.0, 0.5, 0.2), low);
    atmo.uZenith.value.setRGB(0.004, 0.008, 0.025).lerp(new THREE.Color().setRGB(0.028, 0.16, 0.56), day);
    atmo.uHorizon.value.setRGB(0.012, 0.022, 0.05).lerp(new THREE.Color().setRGB(0.42, 0.65, 0.84), day);
    atmo.uHorizon.value.lerp(new THREE.Color().setRGB(0.85, 0.36, 0.16), low * 0.75);

    this.sunLight.position.copy(this.sunDir).multiplyScalar(50000);
    this.sunLight.color.copy(atmo.uSunColor.value);
    this.sunLight.intensity = 0.15 + day * 2.7;
    this.hemiLight.intensity = 0.2 + day * 1.1;
    this.updateEnvironment();
  }

  // Image-based lighting captured from the same sky
  updateEnvironment() {
    const envScene = new THREE.Scene();
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(100, 32, 16),
      new THREE.ShaderMaterial({
        vertexShader: DOME_VERT,
        fragmentShader: `varying vec3 vRay; ${SKY_GLSL}
          void main() {
            vec3 d = normalize(vRay);
            vec3 col = d.y > 0.0 ? skyColor(d) : mix(uHorizon, vec3(0.12, 0.2, 0.2), clamp(-d.y * 6.0, 0.0, 1.0));
            gl_FragColor = vec4(col, 1.0);
          }`,
        uniforms: { ...atmo },
        side: THREE.BackSide,
      })
    );
    envScene.add(dome);
    this.envRT?.dispose();
    this.envRT = this.pmrem.fromScene(envScene, 0.02);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = 0.55;
    dome.geometry.dispose();
    dome.material.dispose();
  }

  setCloudCover(cover01) {
    atmo.uCloudCover.value = cover01;
  }

  update(dt, camera) {
    updateAtmosphere(dt, camera);
  }

  // Call after the opaque scene has been rendered
  renderClouds(camera) {
    const r = this.renderer;
    camera.updateMatrixWorld();
    this.setRays(camera);

    this.quad.material = this.cloudMaterial;
    r.setRenderTarget(this.cloudTarget);
    r.render(this.quadScene, camera); // real camera so cameraPosition is set
    r.setRenderTarget(null);

    const autoClear = r.autoClear;
    r.autoClear = false;
    this.quad.material = this.compositeMaterial;
    const u = this.compositeMaterial.uniforms;
    camera.getWorldDirection(u.uForward.value);
    u.uCamY.value = camera.position.y;
    u.uFar.value = camera.far;
    r.render(this.quadScene, this.quadCamera);
    r.autoClear = autoClear;
  }
}
