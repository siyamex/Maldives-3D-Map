// Tileable textures baked once at startup. Everything the shaders need for waves,
// seabed detail, foam, caustics and clouds comes from these, so no per-pixel noise
// loops (fast) and everything is mip-mapped (no distant shimmer).
import * as THREE from 'three';

function rng(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function dataTexture(data, size) {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

// In-place radix-2 inverse FFT
function ifft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        [cr, ci] = [cr * wr - ci * wi, cr * wi + ci * wr];
      }
    }
  }
}

function fft2d(re, im, n) {
  const r = new Float64Array(n);
  const i = new Float64Array(n);
  for (let pass = 0; pass < 2; pass++) {
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < n; b++) {
        const idx = pass === 0 ? a * n + b : b * n + a;
        r[b] = re[idx];
        i[b] = im[idx];
      }
      ifft(r, i);
      for (let b = 0; b < n; b++) {
        const idx = pass === 0 ? a * n + b : b * n + a;
        re[idx] = r[b];
        im[idx] = i[b];
      }
    }
  }
}

// Wind-sea built from a directional Phillips-style spectrum (the FFT-ocean method),
// baked to a slope map: R = dH/dx, G = dH/dz, B = height.
export function createWaveTexture(n = 256) {
  const rand = rng(1337);
  const re = new Float64Array(n * n);
  const im = new Float64Array(n * n);
  const wind = [0.86, 0.5];

  for (let y = 0; y < n; y++) {
    const kz = y < n / 2 ? y : y - n;
    for (let x = 0; x < n; x++) {
      const kx = x < n / 2 ? x : x - n;
      const k = Math.hypot(kx, kz);
      if (k < 2 || k > n / 3) continue;
      const align = (kx * wind[0] + kz * wind[1]) / k;
      const spread = 0.25 + 0.75 * align * align * (align > 0 ? 1 : 0.4);
      const amp = Math.sqrt(spread * Math.exp(-36 / (k * k))) / (k * k);
      const u1 = Math.max(rand(), 1e-9);
      const u2 = rand();
      const g = Math.sqrt(-2 * Math.log(u1));
      re[y * n + x] = amp * g * Math.cos(2 * Math.PI * u2);
      im[y * n + x] = amp * g * Math.sin(2 * Math.PI * u2);
    }
  }
  fft2d(re, im, n);

  const h = re;
  const sx = new Float64Array(n * n);
  const sz = new Float64Array(n * n);
  let rms = 0;
  let hMax = 0;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      sx[i] = h[y * n + ((x + 1) % n)] - h[y * n + ((x - 1 + n) % n)];
      sz[i] = h[((y + 1) % n) * n + x] - h[((y - 1 + n) % n) * n + x];
      rms += sx[i] * sx[i] + sz[i] * sz[i];
      hMax = Math.max(hMax, Math.abs(h[i]));
    }
  }
  rms = Math.sqrt(rms / (n * n));

  const data = new Uint8Array(n * n * 4);
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  for (let i = 0; i < n * n; i++) {
    data[i * 4] = clamp(128 + (sx[i] / rms) * 48);
    data[i * 4 + 1] = clamp(128 + (sz[i] / rms) * 48);
    data[i * 4 + 2] = clamp(128 + (h[i] / hMax) * 127);
    data[i * 4 + 3] = 255;
  }
  return dataTexture(data, n);
}

function valueNoise2(size, cells, rand) {
  const grid = new Float32Array(cells * cells);
  for (let i = 0; i < grid.length; i++) grid[i] = rand();
  return (x, y) => {
    const fx = (x / size) * cells;
    const fy = (y / size) * cells;
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    let tx = fx - ix;
    let ty = fy - iy;
    tx = tx * tx * (3 - 2 * tx);
    ty = ty * ty * (3 - 2 * ty);
    const x0 = ix % cells;
    const x1 = (ix + 1) % cells;
    const y0 = (iy % cells) * cells;
    const y1 = ((iy + 1) % cells) * cells;
    const a = grid[y0 + x0] + (grid[y0 + x1] - grid[y0 + x0]) * tx;
    const b = grid[y1 + x0] + (grid[y1 + x1] - grid[y1 + x0]) * tx;
    return a + (b - a) * ty;
  };
}

// Spread values evenly over 0..1 so shader thresholds read directly as "fraction covered"
function equalize(values) {
  const order = Array.from(values.keys()).sort((a, b) => values[a] - values[b]);
  const out = new Uint8Array(values.length);
  for (let i = 0; i < order.length; i++) out[order[i]] = Math.floor((i / order.length) * 256);
  return out;
}

// R,G = fractal noise (equalized), B = cell distance (coral heads), A = cell edges (caustics)
export function createNoiseTexture(size = 512) {
  const rand = rng(90210);
  const fbm = () => {
    const octaves = [4, 8, 16, 32, 64, 128].map((c) => valueNoise2(size, c, rand));
    const v = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        let sum = 0;
        let amp = 0.5;
        for (const o of octaves) {
          sum += o(x, y) * amp;
          amp *= 0.55;
        }
        v[y * size + x] = sum;
      }
    }
    return equalize(v);
  };

  const r = fbm();
  const g = fbm();
  const cells = 24;
  const points = [];
  for (let i = 0; i < cells * cells; i++) points.push([rand(), rand()]);

  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells;
      const fy = (y / size) * cells;
      const ix = Math.floor(fx);
      const iy = Math.floor(fy);
      let d1 = 9;
      let d2 = 9;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const p = points[((iy + oy + cells) % cells) * cells + ((ix + ox + cells) % cells)];
          const d = Math.hypot(ix + ox + p[0] - fx, iy + oy + p[1] - fy);
          if (d < d1) {
            d2 = d1;
            d1 = d;
          } else if (d < d2) d2 = d;
        }
      }
      const i = (y * size + x) * 4;
      data[i] = r[y * size + x];
      data[i + 1] = g[y * size + x];
      data[i + 2] = Math.min(255, d1 * 255);
      data[i + 3] = Math.min(255, (d2 - d1) * 255);
    }
  }
  return dataTexture(data, size);
}

// Billowy 3D noise for volumetric cumulus
export function createCloudNoise(size = 64) {
  const rand = rng(4242);
  const worley = (cells) => {
    const pts = new Float32Array(cells * cells * cells * 3);
    for (let i = 0; i < pts.length; i++) pts[i] = rand();
    return (x, y, z) => {
      const fx = (x / size) * cells;
      const fy = (y / size) * cells;
      const fz = (z / size) * cells;
      const ix = Math.floor(fx);
      const iy = Math.floor(fy);
      const iz = Math.floor(fz);
      let best = 9;
      for (let c = -1; c <= 1; c++) {
        for (let b = -1; b <= 1; b++) {
          for (let a = -1; a <= 1; a++) {
            const p =
              ((((iz + c + cells) % cells) * cells + ((iy + b + cells) % cells)) * cells +
                ((ix + a + cells) % cells)) * 3;
            const dx = ix + a + pts[p] - fx;
            const dy = iy + b + pts[p + 1] - fy;
            const dz = iz + c + pts[p + 2] - fz;
            const d = dx * dx + dy * dy + dz * dz;
            if (d < best) best = d;
          }
        }
      }
      return 1 - Math.min(1, Math.sqrt(best));
    };
  };

  const layers = [worley(4), worley(8), worley(16)];
  const raw = new Float32Array(size * size * size);
  let min = 1;
  let max = 0;
  for (let z = 0; z < size; z++) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const v = layers[0](x, y, z) * 0.62 + layers[1](x, y, z) * 0.26 + layers[2](x, y, z) * 0.12;
        raw[(z * size + y) * size + x] = v;
        min = Math.min(min, v);
        max = Math.max(max, v);
      }
    }
  }
  const data = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) data[i] = Math.round(((raw[i] - min) / (max - min)) * 255);

  const tex = new THREE.Data3DTexture(data, size, size, size);
  tex.format = THREE.RedFormat;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}
