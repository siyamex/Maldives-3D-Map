import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SkyAndClouds } from './environment/SkyAndClouds.js';
import { OceanSystem } from './environment/OceanSystem.js';
import { MaldivesWorld } from './world/MaldivesWorld.js';
import { Seaplane } from './game/Seaplane.js';

const app = document.getElementById('app');

const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance',
  logarithmicDepthBuffer: true, // metres to hundreds of km without z-fighting
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.NeutralToneMapping; // keeps the turquoise saturated
renderer.toneMappingExposure = 1.0;
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 2.0, 1200000);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.maxPolarAngle = Math.PI * 0.492;
controls.minDistance = 40;
controls.maxDistance = 420000;

const sky = new SkyAndClouds(scene, renderer);
const ocean = new OceanSystem(scene);
const world = new MaldivesWorld(scene, ocean, renderer);
const seaplane = new Seaplane(scene);
// Layer 1 is drawn after the clouds so they never paint over the aircraft
seaplane.group.traverse((o) => o.layers.set(1));

// Default tropical atmosphere & ocean settings
sky.setSun(48, 55);
sky.setCloudCover(0.3);
ocean.setChop(0.75);

// Smooth camera fly-to animation
let flyAnim = null;
function flyTo(wx, wz, alt = 1600, dist = 2200) {
  if (flightMode) toggleSeaplaneMode(false);
  const startPos = camera.position.clone();
  const startTarget = controls.target.clone();
  const endTarget = new THREE.Vector3(wx, 2, wz);
  const endPos = new THREE.Vector3(wx + dist * 0.55, alt, wz + dist * 0.8);
  flyAnim = { startPos, startTarget, endPos, endTarget, t: 0, duration: 1.25 };
}

// WASD + Q/E controls
const keys = new Set();
window.addEventListener('keydown', (e) => {
  if (document.activeElement?.tagName === 'INPUT') return;
  keys.add(e.code);
});
window.addEventListener('keyup', (e) => keys.delete(e.code));

let flightMode = false;
const toggleFlightBtn = document.getElementById('toggle-flight');
function toggleSeaplaneMode(forceState) {
  flightMode = typeof forceState === 'boolean' ? forceState : !flightMode;
  toggleFlightBtn.textContent = flightMode ? 'Seaplane: FLYING' : 'Fly Seaplane';
  toggleFlightBtn.classList.toggle('active-btn', flightMode);
  controls.enabled = !flightMode;

  if (flightMode) {
    flyAnim = null;
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    const heading = Math.atan2(-dir.x, -dir.z);
    const spawnPos = camera.position.clone().addScaledVector(dir, 35);
    spawnPos.y = Math.max(45, Math.min(camera.position.y, 450));
    seaplane.setActive(true, spawnPos, heading);
  } else {
    seaplane.setActive(false);
    controls.target.copy(camera.position).add(new THREE.Vector3(0, -120, -350));
  }
}
toggleFlightBtn.addEventListener('click', () => toggleSeaplaneMode());

let labelsEnabled = true;
const toggleLabelsBtn = document.getElementById('toggle-labels');
const labelsLayer = document.getElementById('labels-layer');
toggleLabelsBtn.addEventListener('click', () => {
  labelsEnabled = !labelsEnabled;
  toggleLabelsBtn.textContent = labelsEnabled ? 'Labels: ON' : 'Labels: OFF';
  labelsLayer.classList.toggle('hidden', !labelsEnabled);
});

// Island Inspector & Raycast click
const inspector = document.getElementById('island-inspector');
const inspName = document.getElementById('insp-name');
const inspDv = document.getElementById('insp-dv');
const inspCat = document.getElementById('insp-cat');
const inspAtoll = document.getElementById('insp-atoll');
const inspArea = document.getElementById('insp-area');
const inspFly = document.getElementById('insp-fly');
let selectedIsland = null;

document.getElementById('close-inspector').addEventListener('click', () => {
  inspector.classList.add('hidden');
});
inspFly.addEventListener('click', () => {
  if (selectedIsland) flyTo(selectedIsland.wx, selectedIsland.wz, 420, 680);
});

function showInspector(isl) {
  selectedIsland = isl;
  inspName.textContent = isl.name;
  inspDv.textContent = isl.dv || '';
  inspCat.textContent = isl.cat || 'Island';
  inspAtoll.textContent = isl.atoll || '';
  inspArea.textContent = `${isl.areaHa || 0} ha`;
  inspector.classList.remove('hidden');
}

const raycaster = new THREE.Raycaster();
const oceanPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
let pointerDownPos = { x: 0, y: 0 };

renderer.domElement.addEventListener('pointerdown', (e) => {
  pointerDownPos = { x: e.clientX, y: e.clientY };
});
renderer.domElement.addEventListener('pointerup', (e) => {
  if (flightMode) return;
  const moved = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
  if (moved > 6) return;
  const ndc = new THREE.Vector2(
    (e.clientX / window.innerWidth) * 2 - 1,
    -(e.clientY / window.innerHeight) * 2 + 1
  );
  raycaster.setFromCamera(ndc, camera);
  const hit = new THREE.Vector3();
  if (raycaster.ray.intersectPlane(oceanPlane, hit)) {
    const isl = world.findNearestIsland(hit.x, hit.z, Math.max(2500, camera.position.y * 0.25));
    if (isl) showInspector(isl);
  }
});

// Quick Jumps
let manifestData = null;

function findIslandByKeyword(kw, atollFilter = null) {
  if (!manifestData) return null;
  const q = kw.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const list = atollFilter
    ? manifestData.islands.filter((i) => i.atoll.toLowerCase().includes(atollFilter.toLowerCase()))
    : manifestData.islands;
  const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['’]/g, '');
  return (
    list.find((i) => norm(i.name) === q) ||
    list.find((i) => norm(i.name).startsWith(q)) ||
    list.find((i) => norm(i.name).includes(q))
  );
}

document.querySelectorAll('[data-jump]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (!manifestData) return;
    const j = btn.dataset.jump;
    if (j === 'overview') {
      flyTo(0, 0, 220000, 260000);
      return;
    }
    const map = {
      male: () => findIslandByKeyword('male', 'mle') || findIslandByKeyword('male'),
      hulhumale: () => findIslandByKeyword('hulhumale', 'mle') || findIslandByKeyword('hulhumale'),
      maafushi: () => findIslandByKeyword('maafushi', 'kaafu') || findIslandByKeyword('maafushi'),
      addu: () => manifestData.atolls.find((a) => a.name.toLowerCase().includes('seenu') || a.name.toLowerCase().includes('addu')),
      baa: () => manifestData.atolls.find((a) => a.name.toLowerCase().includes('baa')),
    };
    const target = map[j]?.();
    if (!target) return;
    if ('wx' in target) {
      showInspector(target);
      flyTo(target.wx, target.wz, 950, 1500);
    } else {
      flyTo(target.cx, target.cz, 12000, 20000);
    }
  });
});

// Optional Google Maps API Key
document.getElementById('apply-gmaps').addEventListener('click', async () => {
  const key = document.getElementById('gmaps-key').value;
  if (!key) return;
  const ok = await world.enableGoogleSatellite(key, controls.target.x, controls.target.z);
  if (!ok) alert('Could not create Google Map Tiles session. Check API key & Map Tiles API billing.');
});

// Projected 2D Labels
const labelPool = [];
function updateLabels() {
  if (!labelsEnabled || !manifestData) return;
  const alt = camera.position.y;
  const showAtolls = alt > 22000;
  const items = showAtolls
    ? manifestData.atolls.map((a) => ({ text: a.name, wx: a.cx, wz: a.cz, isAtoll: true }))
    : manifestData.islands
        .map((i) => ({ i, d: Math.hypot(i.wx - camera.position.x, i.wz - camera.position.z) }))
        .filter(({ i, d }) => i.name && d < 16000)
        .sort((a, b) => a.d - b.d)
        .slice(0, 30)
        .map(({ i }) => ({ text: i.name, wx: i.wx, wz: i.wz, isAtoll: false }));
  const placed = [];

  while (labelPool.length < items.length) {
    const div = document.createElement('div');
    div.className = 'map-label';
    labelsLayer.appendChild(div);
    labelPool.push(div);
  }

  const proj = new THREE.Vector3();
  for (let i = 0; i < labelPool.length; i++) {
    const div = labelPool[i];
    if (i >= items.length) {
      div.style.display = 'none';
      continue;
    }
    const item = items[i];
    proj.set(item.wx, 12, item.wz).project(camera);
    if (proj.z > 1 || proj.x < -1.1 || proj.x > 1.1 || proj.y < -1.1 || proj.y > 1.1) {
      div.style.display = 'none';
      continue;
    }
    const x = (proj.x * 0.5 + 0.5) * window.innerWidth;
    const y = (-proj.y * 0.5 + 0.5) * window.innerHeight;
    if (placed.some(([px, py]) => Math.abs(px - x) < 90 && Math.abs(py - y) < 24)) {
      div.style.display = 'none';
      continue;
    }
    placed.push([x, y]);
    div.style.display = 'block';
    div.style.left = `${x}px`;
    div.style.top = `${y}px`;
    div.textContent = item.text;
    div.className = item.isAtoll ? 'map-label atoll' : 'map-label';
  }
}

// Initialize world & position camera over Malé (MLE)
world.init().then((manifest) => {
  manifestData = manifest;
  const male = findIslandByKeyword('male', 'mle') || findIslandByKeyword('male') || manifest.atolls[0];
  const wx = male.wx ?? male.cx ?? 31800;
  const wz = male.wz ?? male.cz ?? -108000;
  camera.position.set(wx + 2100, 920, wz + 2800);
  controls.target.set(wx, 2, wz);
  controls.update();
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  sky.setSize();
});

const telemetryEl = document.getElementById('telemetry');
let lastTime = performance.now();
let frames = 0;
let fps = 60;
let fpsTimer = 0;
const fwd = new THREE.Vector3();
const right = new THREE.Vector3();

// Trade resolution for frame rate on weaker GPUs
const maxPixelRatio = Math.min(window.devicePixelRatio, 1.5);
let pixelRatio = Math.min(maxPixelRatio, 1);
renderer.setPixelRatio(pixelRatio);
sky.setSize();
let slow = 0;
let quick = 0;
function adaptResolution(currentFps) {
  slow = currentFps < 28 ? slow + 1 : 0;
  quick = currentFps > 52 ? quick + 1 : 0;
  let next = pixelRatio;
  if (slow >= 3) next = Math.max(0.6, pixelRatio - 0.15);
  if (quick >= 8) next = Math.min(maxPixelRatio, pixelRatio + 0.1);
  if (next === pixelRatio) return;
  pixelRatio = next;
  slow = quick = 0;
  renderer.setPixelRatio(pixelRatio);
  sky.setSize();
}

function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min((now - lastTime) / 1000, 0.05);
  lastTime = now;

  frames++;
  fpsTimer += dt;
  if (fpsTimer >= 0.5) {
    fps = Math.round(frames / fpsTimer);
    frames = 0;
    fpsTimer = 0;
    adaptResolution(fps);
  }

  if (flightMode) {
    const planeFwd = seaplane.update(dt, keys);
    // Smooth third-person chase camera behind & slightly above seaplane
    const chaseOffset = new THREE.Vector3(
      Math.sin(seaplane.heading) * 28,
      9.5,
      Math.cos(seaplane.heading) * 28
    );
    const desiredCamPos = seaplane.position.clone().add(chaseOffset);
    camera.position.lerp(desiredCamPos, Math.min(1, dt * 6.5));
    if (camera.position.y < 5) camera.position.y = 5;
    camera.lookAt(seaplane.position.clone().addScaledVector(planeFwd, 24));
    fwd.copy(planeFwd);
  } else {
    seaplane.update(dt, keys);
    if (flyAnim) {
      flyAnim.t += dt / flyAnim.duration;
      const s = Math.min(1, flyAnim.t);
      const ease = s < 0.5 ? 4 * s * s * s : 1 - Math.pow(-2 * s + 2, 3) / 2;
      camera.position.lerpVectors(flyAnim.startPos, flyAnim.endPos, ease);
      controls.target.lerpVectors(flyAnim.startTarget, flyAnim.endTarget, ease);
      if (s >= 1) flyAnim = null;
    }

    if (keys.size > 0) {
      const speed = Math.max(180, camera.position.y * 1.15) * dt;
      camera.getWorldDirection(fwd);
      fwd.y = 0;
      fwd.normalize();
      right.crossVectors(fwd, camera.up).normalize();

      const delta = new THREE.Vector3();
      if (keys.has('KeyW') || keys.has('ArrowUp')) delta.addScaledVector(fwd, speed);
      if (keys.has('KeyS') || keys.has('ArrowDown')) delta.addScaledVector(fwd, -speed);
      if (keys.has('KeyD') || keys.has('ArrowRight')) delta.addScaledVector(right, speed);
      if (keys.has('KeyA') || keys.has('ArrowLeft')) delta.addScaledVector(right, -speed);
      if (keys.has('KeyE') || keys.has('Space')) delta.y += speed * 0.7;
      if (keys.has('KeyQ') || keys.has('ShiftLeft')) delta.y -= speed * 0.7;

      camera.position.add(delta);
      controls.target.add(delta);
      if (camera.position.y < 12) camera.position.y = 12;
    }
    controls.update();
    camera.getWorldDirection(fwd);
  }

  sky.update(dt, camera);
  ocean.update(dt, camera.position);
  const worldStats = world.update(dt, camera, fwd);
  updateLabels();

  const speedStr = flightMode ? ` · Speed: ${Math.round(seaplane.speed * 1.94)} kts` : '';
  telemetryEl.textContent = `Alt: ${Math.round(camera.position.y).toLocaleString()} m${speedStr} · Nearest: ${worldStats.nearestAtoll} · Cells: ${worldStats.loadedCells} · ${fps} FPS`;

  renderer.render(scene, camera);
  sky.renderClouds(camera);
  if (flightMode) {
    renderer.autoClear = false;
    camera.layers.set(1);
    sky.skyMesh.visible = false; // keep the finished frame behind the plane
    renderer.render(scene, camera);
    sky.skyMesh.visible = true;
    camera.layers.set(0);
    renderer.autoClear = true;
  }
}

requestAnimationFrame(animate);
