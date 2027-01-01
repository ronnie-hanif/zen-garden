import * as THREE from 'three';

/** Deterministic PRNG so every procedural texture/model is stable between sessions. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

const smooth = (t: number): number => t * t * (3 - 2 * t);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Tileable value noise. x/y are in lattice units; period is the lattice wrap size. */
export function tileNoise(x: number, y: number, period: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);
  const p = Math.max(1, Math.round(period));
  const x0 = ((ix % p) + p) % p;
  const y0 = ((iy % p) + p) % p;
  const x1 = (x0 + 1) % p;
  const y1 = (y0 + 1) % p;
  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);
  return lerp(lerp(a, b, fx), lerp(c, d, fx), fy);
}

/** Tileable fractal noise over u,v in [0,1). */
export function tileFbm(u: number, v: number, basePeriod: number, octaves: number, seed: number): number {
  let amp = 1;
  let sum = 0;
  let norm = 0;
  let period = basePeriod;
  for (let o = 0; o < octaves; o++) {
    sum += amp * tileNoise(u * period, v * period, period, seed + o * 101);
    norm += amp;
    amp *= 0.5;
    period *= 2;
  }
  return sum / norm;
}

export function hexToRgb(hex: string): [number, number, number] {
  const c = new THREE.Color(hex);
  const srgb = c.clone().convertLinearToSRGB();
  return [Math.round(srgb.r * 255), Math.round(srgb.g * 255), Math.round(srgb.b * 255)];
}

/** RGB hex to 0..1 linear-space triple (for vertex colours). */
export function hexToLinear(hex: string): [number, number, number] {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable');
  return [canvas, ctx];
}

function finishTexture(
  canvas: HTMLCanvasElement,
  opts: { srgb?: boolean; repeat?: [number, number]; wrap?: boolean } = {},
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = opts.wrap === false ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.wrapT = opts.wrap === false ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  if (opts.repeat) tex.repeat.set(opts.repeat[0], opts.repeat[1]);
  tex.colorSpace = opts.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = 12;
  tex.needsUpdate = true;
  return tex;
}

export interface SandTextures {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  /** Sparse warm glint specks for quartz grains catching raking light. */
  glintMap: THREE.CanvasTexture;
}

/**
 * Procedural sand grain set: 1024px albedo, tangent-space normal and roughness.
 * Tiled 6x4 on the 3.0m x 2.0m sand bed -> ~0.49 mm per texel. Grains are built from a
 * tileable Voronoi cell field (~1.1 mm cells) so each grain has its own rounded dome,
 * colour, roughness and sparkle instead of per-pixel salt-and-pepper noise; individual
 * grains resolve at the 0.3 m close-up and still read as fine sand from Top-Down.
 */
export function createSandTextures(): SandTextures {
  const W = 1024;
  const H = 1024;
  const [ca, ctxA] = makeCanvas(W, H);
  const [cn, ctxN] = makeCanvas(W, H);
  const [cr, ctxR] = makeCanvas(W, H);
  const imgA = ctxA.createImageData(W, H);
  const imgN = ctxN.createImageData(W, H);
  const imgR = ctxR.createImageData(W, H);
  const heights = new Float32Array(W * H);
  const rough = new Float32Array(W * H);
  const [br, bg, bb] = [221, 207, 171]; // warm cream leaning from spec sand #d9c9a3
  const CELLS = 448; // ≈1.1 mm grain cells across one 0.5 m tile

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const u = x / W;
      const v = y / H;
      const medium = tileFbm(u, v, 4, 4, 31);
      const coarse = tileFbm(u, v, 2, 3, 91);
      const cluster = tileNoise(u * 84, v * 84, 84, 73);
      const fine = hash2(x, y, 7);

      // Tileable jittered-grid Voronoi: nearest grain centre + its per-grain seed.
      const gx = u * CELLS;
      const gy = v * CELLS;
      const cx = Math.floor(gx);
      const cy = Math.floor(gy);
      let d1 = 9;
      let grainId = 0;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const ix = (((cx + ox) % CELLS) + CELLS) % CELLS;
          const iy = (((cy + oy) % CELLS) + CELLS) % CELLS;
          const px = cx + ox + 0.12 + 0.76 * hash2(ix, iy, 11);
          const py = cy + oy + 0.12 + 0.76 * hash2(ix, iy, 37);
          const dx = px - gx;
          const dy = py - gy;
          const d = dx * dx + dy * dy;
          if (d < d1) {
            d1 = d;
            grainId = ix * CELLS + iy;
          }
        }
      }
      const edge = Math.sqrt(d1) / 0.78;
      const dome = clamp01(1 - edge * edge); // 1 at grain crown, 0 at contact edge
      const gSeed = grainId % (CELLS * CELLS);
      const gv = hash2(gSeed, 7, 53); // per-grain brightness
      const gh = hash2(gSeed, 17, 61); // per-grain height
      const gp = hash2(gSeed, 23, 67); // per-grain roughness / mineral type

      let r = br;
      let g = bg;
      let b = bb;
      const shade =
        (gv - 0.5) * 30 * (0.55 + 0.45 * dome) +
        (dome - 0.5) * 16 +
        (cluster - 0.5) * 16 +
        (medium - 0.5) * 13 +
        (coarse - 0.5) * 4 +
        (fine - 0.5) * 8;
      r += shade;
      g += shade * 0.95;
      b += shade * 0.82;
      // Mineral flecks: pale quartz (slightly cool, smooth), dark feldspar, warm iron.
      if (gp < 0.045) {
        const k = 1.16 + gh * 0.12;
        r = Math.min(248, r * k * 0.98);
        g = Math.min(248, g * k);
        b = Math.min(248, b * k * 1.04);
      } else if (gp > 0.965) {
        const k = 0.7 + gh * 0.14;
        r *= k;
        g *= k * 0.96;
        b *= k * 0.88;
      } else if (gp > 0.93) {
        r *= 1.04;
        g *= 0.985;
        b *= 0.9;
      }
      const p = i * 4;
      imgA.data[p] = Math.max(0, Math.min(255, r));
      imgA.data[p + 1] = Math.max(0, Math.min(255, g));
      imgA.data[p + 2] = Math.max(0, Math.min(255, b));
      imgA.data[p + 3] = 255;

      // Height: rounded grain domes + ~8 mm grit clusters + soft undulation.
      heights[i] = dome * 0.62 * (0.62 + 0.38 * gh) + cluster * 0.17 + medium * 0.2 + coarse * 0.07 + fine * 0.1;
      // Roughness: quartz flecks are much smoother so the key light catches glints on them;
      // feldspar/other grains stay matte and crevices rougher.
      rough[i] =
        gp < 0.05
          ? 0.24 + gh * 0.18 + (1 - dome) * 0.06
          : 0.84 + (gp - 0.5) * 0.22 + (1 - dome) * 0.09 + (cluster - 0.5) * 0.07;
    }
  }

  const at = (x: number, y: number): number => heights[((y + H) % H) * W + ((x + W) % W)];
  const strength = 3.3;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      // Canvas Y grows downward; tangent-space normal +Y points up (towards smaller v).
      let nx = -dx;
      let ny = dy;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
      const p = i * 4;
      imgN.data[p] = Math.round((nx * 0.5 + 0.5) * 255);
      imgN.data[p + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      imgN.data[p + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      imgN.data[p + 3] = 255;
      const rv = Math.round(clamp01(rough[i]) * 255);
      imgR.data[p] = rv;
      imgR.data[p + 1] = rv;
      imgR.data[p + 2] = rv;
      imgR.data[p + 3] = 255;
    }
  }
  ctxA.putImageData(imgA, 0, 0);
  ctxN.putImageData(imgN, 0, 0);
  ctxR.putImageData(imgR, 0, 0);

  // Sparse procedural glint map (tileable 6x4): tiny warm specks on transparent/dark base
  // used as an emissive map so quartz grains read as sparkles in raking light. No pure white.
  const [cg, ctxG] = makeCanvas(1024, 1024);
  ctxG.clearRect(0, 0, 1024, 1024);
  const grng = mulberry32(31 * 733 + 19);
  for (let i = 0; i < 1000; i++) {
    const x = grng() * 1024;
    const y = grng() * 1024;
    // 1024 px per 0.5 m tile -> ~0.5 mm/px; tiny 1-2 px specks read as grain sparkle,
    // not large white dots. Warm cream quartz, never pure white.
    const rad = 0.35 + grng() * 0.65;
    const alpha = 0.28 + grng() * 0.42;
    const grd = ctxG.createRadialGradient(x, y, 0, x, y, rad * 1.8);
    grd.addColorStop(0, `rgba(255, 244, 218, ${alpha})`);
    grd.addColorStop(0.5, `rgba(255, 236, 200, ${alpha * 0.5})`);
    grd.addColorStop(1, 'rgba(255, 236, 200, 0)');
    ctxG.fillStyle = grd;
    ctxG.fillRect(x - rad * 1.8, y - rad * 1.8, rad * 3.6, rad * 3.6);
  }
  const glintMap = finishTexture(cg, { srgb: true, repeat: [6, 4] });

  // All maps share 6x4 tiling so grain albedo, normal, roughness and glints line up exactly.
  return {
    map: finishTexture(ca, { srgb: true, repeat: [6, 4] }),
    normalMap: finishTexture(cn, { repeat: [6, 4] }),
    roughnessMap: finishTexture(cr, { repeat: [6, 4] }),
    glintMap,
  };
}

/**
 * Irregular alpha mask for moss cushions (alphaMap + alphaTest). Opaque core with a
 * ragged, torn fringe that combines with the geometry outline for a soft organic edge.
 * UVs 0..1 across each cushion; grayscale in all channels.
 */
export function createMossAlphaTexture(seed = 11): THREE.CanvasTexture {
  const W = 256;
  const H = 256;
  const [canvas, ctx] = makeCanvas(W, H);
  const img = ctx.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / W - 0.5;
      const v = (y + 0.5) / H - 0.5;
      const r = Math.hypot(u, v) * 2;
      const theta = Math.atan2(v, u);
      const n = tileFbm(x / W, y / H, 4, 4, seed + 19);
      const n2 = tileFbm(x / W, y / H, 9, 3, seed + 53);
      // Ragged edge radius + a few torn notches; never reaches the UV border.
      const edge = 0.9 + 0.075 * (n - 0.5) * 2 + 0.035 * Math.sin(theta * 9 + seed) + 0.02 * (n2 - 0.5) * 2;
      let mask = smoothstep(edge + 0.035, edge - 0.045, r);
      // Fine lace holes near the fringe.
      if (r > edge - 0.2) mask *= 1 - smoothstep(0.62, 0.8, n2) * 0.75 * smoothstep(edge - 0.22, edge, r);
      const g = Math.round(clamp01(mask) * 255);
      const p = (y * W + x) * 4;
      img.data[p] = g;
      img.data[p + 1] = g;
      img.data[p + 2] = g;
      img.data[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return finishTexture(canvas, { wrap: false, repeat: [1, 1] });
}

/**
 * Soft radial contact-shadow plane for moss cushions: warm dark (never pure black)
 * opaque core fading to transparent fringe so thin moss reads grounded on the sand.
 */
export function createContactShadowTexture(): THREE.CanvasTexture {
  const S = 128;
  const [canvas, ctx] = makeCanvas(S, S);
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, 'rgba(30, 24, 18, 0.86)');
  g.addColorStop(0.46, 'rgba(30, 24, 18, 0.78)');
  g.addColorStop(0.72, 'rgba(34, 27, 21, 0.5)');
  g.addColorStop(0.88, 'rgba(38, 30, 23, 0.18)');
  g.addColorStop(1, 'rgba(38, 30, 23, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  return finishTexture(canvas, { srgb: true, wrap: false, repeat: [1, 1] });
}

/**
 * Large ground-clearing texture: a soft clearing around the tray that falls off
 * radially into the surrounding ground/backdrop colour (no hard plane edge in Low Angle).
 * Mapped once over the ground plane (clamp to edge).
 */
export function createGroundClearingTexture(inner: string, mid: string, outer: string, seed = 23): THREE.CanvasTexture {
  const W = 512;
  const H = 512;
  const [canvas, ctx] = makeCanvas(W, H);
  const img = ctx.createImageData(W, H);
  const ci = hexToRgb(inner);
  const cm = hexToRgb(mid);
  const co = hexToRgb(outer);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const v = y / H;
      const r = Math.hypot(u - 0.5, v - 0.5) * 2; // 0 centre, 1 mid-edge, >1 corners
      const t1 = smoothstep(0.1, 0.34, r);
      const t2 = smoothstep(0.36, 0.78, r);
      const n = tileFbm(u, v, 5, 4, seed);
      const fine = tileFbm(u, v, 22, 3, seed + 41);
      // Subtle mossy/earth mottling, stronger in the outer ground than under the tray.
      const micro = tileFbm(u, v, 64, 2, seed + 7);
      const mott = 1 + (n - 0.5) * (0.1 + 0.14 * t2) + (fine - 0.5) * 0.07 + (micro - 0.5) * 0.05;
      let k = 0;
      if (t2 <= 0) k = t1;
      else k = 1 + t2; // 0=inner, 1=mid, 2=outer
      let r0 = ci[0];
      let g0 = ci[1];
      let b0 = ci[2];
      if (k <= 1) {
        r0 = lerp(ci[0], cm[0], k);
        g0 = lerp(ci[1], cm[1], k);
        b0 = lerp(ci[2], cm[2], k);
      } else {
        const t = clamp01(k - 1);
        r0 = lerp(cm[0], co[0], t);
        g0 = lerp(cm[1], co[1], t);
        b0 = lerp(cm[2], co[2], t);
      }
      const p = (y * W + x) * 4;
      img.data[p] = Math.max(0, Math.min(255, r0 * mott));
      img.data[p + 1] = Math.max(0, Math.min(255, g0 * mott));
      img.data[p + 2] = Math.max(0, Math.min(255, b0 * mott));
      img.data[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return finishTexture(canvas, { srgb: true, wrap: false, repeat: [1, 1] });
}

/** Concentric ripple normal map for the water basin (still water with a hint of movement). */
export function createWaterNormalTexture(): THREE.CanvasTexture {
  const W = 128;
  const H = 128;
  const [canvas, ctx] = makeCanvas(W, H);
  const img = ctx.createImageData(W, H);
  const heights = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = x / (W - 1) - 0.5;
      const v = y / (H - 1) - 0.5;
      const r = Math.hypot(u, v) * 2;
      const rings = Math.sin((r * 5.5 - 0.13) * Math.PI * 2) * Math.exp(-r * 1.5) * 0.55;
      const noise = tileFbm(x / W, y / H, 5, 3, 77) * 0.35;
      heights[y * W + x] = rings + noise * (1 - r * 0.5);
    }
  }
  const at = (x: number, y: number): number => {
    const cx = Math.max(0, Math.min(W - 1, x));
    const cy = Math.max(0, Math.min(H - 1, y));
    return heights[cy * W + cx];
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * 2.0;
      const dy = (at(x, y + 1) - at(x, y - 1)) * 2.0;
      let nx = -dx;
      let ny = dy;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
      const p = (y * W + x) * 4;
      img.data[p] = Math.round((nx * 0.5 + 0.5) * 255);
      img.data[p + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      img.data[p + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      img.data[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = finishTexture(canvas, { wrap: false, repeat: [1, 1] });
  return tex;
}

export interface WoodTextures {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

/**
 * Procedural walnut for the tray frame. Grain runs along U.
 * Palette: #6b4a2f base with #54381f darker streaks.
 */
export function createWoodTextures(seed = 5): WoodTextures {
  const W = 512;
  const H = 128;
  const [ca, ctxA] = makeCanvas(W, H);
  const [cn, ctxN] = makeCanvas(W, H);
  const [cr, ctxR] = makeCanvas(W, H);
  const imgA = ctxA.createImageData(W, H);
  const imgN = ctxN.createImageData(W, H);
  const imgR = ctxR.createImageData(W, H);
  const heights = new Float32Array(W * H);
  const [br, bg, bb] = [107, 74, 47];
  const [dr, dg, db] = [68, 44, 24];

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const u = x / W;
      const v = y / H;
      const warp = tileFbm(u, v, 3, 4, seed);
      const fibre = tileFbm(u, v, 24, 3, seed + 41);
      const pores = hash2(x, y, seed + 7);
      const band = 0.5 + 0.5 * Math.sin((v * 7 + warp * 2.3 + Math.sin(u * Math.PI * 2) * 0.28) * Math.PI * 2);
      const fine = 0.5 + 0.5 * Math.sin((v * 29 + warp * 3.2) * Math.PI * 2);
      const dark = clamp01(band * 0.55 + (1 - fibre) * 0.4 + (fine - 0.5) * 0.22);
      const k = Math.pow(dark, 1.4) * 0.85;
      let r = lerp(br, dr, k);
      let g = lerp(bg, dg, k);
      let b = lerp(bb, db, k);
      const light = (fibre - 0.5) * 16;
      r += light;
      g += light * 0.85;
      b += light * 0.65;
      if (pores < 0.035) {
        r *= 0.74;
        g *= 0.72;
        b *= 0.68;
      }
      const p = i * 4;
      imgA.data[p] = Math.max(0, Math.min(255, r));
      imgA.data[p + 1] = Math.max(0, Math.min(255, g));
      imgA.data[p + 2] = Math.max(0, Math.min(255, b));
      imgA.data[p + 3] = 255;
      heights[i] = fibre * 0.65 + band * 0.25 + (pores < 0.035 ? -0.8 : 0);
    }
  }
  const at = (x: number, y: number): number => heights[((y + H) % H) * W + ((x + W) % W)];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const dx = (at(x + 1, y) - at(x - 1, y)) * 1.5;
      const dy = (at(x, y + 1) - at(x, y - 1)) * 2.4;
      let nx = -dx;
      let ny = dy;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
      const p = i * 4;
      imgN.data[p] = Math.round((nx * 0.5 + 0.5) * 255);
      imgN.data[p + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      imgN.data[p + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      imgN.data[p + 3] = 255;
      const roughV = Math.round(clamp01(0.62 + (hash2(x, y, seed + 3) - 0.5) * 0.22) * 255);
      imgR.data[p] = roughV;
      imgR.data[p + 1] = roughV;
      imgR.data[p + 2] = roughV;
      imgR.data[p + 3] = 255;
    }
  }
  ctxA.putImageData(imgA, 0, 0);
  ctxN.putImageData(imgN, 0, 0);
  ctxR.putImageData(imgR, 0, 0);
  return {
    map: finishTexture(ca, { srgb: true, repeat: [1, 1] }),
    normalMap: finishTexture(cn, { repeat: [1, 1] }),
    roughnessMap: finishTexture(cr, { repeat: [1, 1] }),
  };
}

/** Subtle mottled dark warm-grey ground beyond the tray (#2e2b27). */
export function createGroundTexture(): THREE.CanvasTexture {
  const W = 512;
  const H = 512;
  const [canvas, ctx] = makeCanvas(W, H);
  const img = ctx.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const v = y / H;
      const n = tileFbm(u, v, 4, 5, 13);
      const fine = hash2(x, y, 19);
      const k = 0.82 + n * 0.28 + (fine - 0.5) * 0.1;
      const p = (y * W + x) * 4;
      img.data[p] = Math.max(0, Math.min(255, 46 * k));
      img.data[p + 1] = Math.max(0, Math.min(255, 43 * k));
      img.data[p + 2] = Math.max(0, Math.min(255, 39 * k));
      img.data[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return finishTexture(canvas, { srgb: true, repeat: [1, 1] });
}

/** Rough mineral texture set reused by stone objects. */
export interface StoneTextures {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

/**
 * Procedural stone: base #8a8d90 with roughness variation to #6f7276 and
 * optional mossy tint #7d8b6a. Tileable, 512x512.
 */
export function createStoneTextures(seed = 3, mossy = 0.12): StoneTextures {
  const W = 512;
  const H = 512;
  const [ca, ctxA] = makeCanvas(W, H);
  const [cn, ctxN] = makeCanvas(W, H);
  const [cr, ctxR] = makeCanvas(W, H);
  const imgA = ctxA.createImageData(W, H);
  const imgN = ctxN.createImageData(W, H);
  const imgR = ctxR.createImageData(W, H);
  const heights = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const u = x / W;
      const v = y / H;
      const n1 = tileFbm(u, v, 4, 5, seed);
      const n2 = tileFbm(u, v, 10, 4, seed + 77);
      const n3 = tileFbm(u, v, 32, 3, seed + 131);
      const pore = hash2(x, y, seed + 3);
      const mineral = hash2(x, y, seed + 23);
      // Ridged contour network: two scales of narrow fracture/vein lines that darken the
      // albedo and cut shallow grooves into the height field (so the normal map catches them).
      const veinA = Math.pow(clamp01(1 - Math.abs(tileFbm(u, v, 5, 4, seed + 17) * 2 - 1) * 2.6), 6);
      const veinB = Math.pow(clamp01(1 - Math.abs(tileFbm(u, v, 11, 3, seed + 43) * 2 - 1) * 2.8), 8);
      const crack = clamp01(veinA * 0.9 + veinB * 0.55 + smoothstep(0.72, 0.9, n2) * 0.14);
      // Smooth weathered stone like Frame 1: gentle low-frequency tonal clouds within
      // #6f7276..#8a8d90, no dark worm-vein albedo; fracture network survives only as a
      // very shallow height cue for the normal map.
      const dark = clamp01((n2 - 0.42) * 1.15 + (n1 - 0.5) * 0.55);
      let r = lerp(138, 118, dark);
      let g = lerp(141, 121, dark);
      let b = lerp(144, 125, dark);
      // Fine grain/speckle cut ~65% (soft mineral flecks only, no high-contrast pits).
      let speck = (n3 - 0.5) * 5 + (pore - 0.5) * 2.5;
      if (mineral < 0.032) {
        speck += 6;
        r *= 0.998;
        g *= 1.005;
        b *= 1.012;
      } else if (mineral > 0.966) {
        speck -= 5;
        r *= 0.985;
        g *= 0.978;
        b *= 0.968;
      } else if (mineral > 0.928) {
        speck += 2;
        r *= 1.015;
        g *= 0.998;
        b *= 0.97;
      }
      r += speck;
      g += speck * 0.98;
      b += speck * 0.94;
      // Faint low-frequency sage lichen wash.
      const lichen = smoothstep(0.86, 0.95, hash2(x, y, seed + 61)) * smoothstep(0.38, 0.72, n1) * 0.16;
      r = lerp(r, 150, lichen);
      g = lerp(g, 157, lichen);
      b = lerp(b, 134, lichen);
      // Mossy mineral tint pooled in low-frequency patches.
      const moss = clamp01((n1 - 0.53) * 3.4) * mossy;
      r = lerp(r, 125, moss);
      g = lerp(g, 139, moss);
      b = lerp(b, 106, moss);
      if (pore < 0.03) {
        const k = 0.9;
        r *= k;
        g *= k;
        b *= k;
      }
      const p = i * 4;
      imgA.data[p] = Math.max(0, Math.min(255, r));
      imgA.data[p + 1] = Math.max(0, Math.min(255, g));
      imgA.data[p + 2] = Math.max(0, Math.min(255, b));
      imgA.data[p + 3] = 255;
      heights[i] = n1 * 0.32 + n2 * 0.52 + n3 * 0.12 + (pore - 0.5) * 0.06 - crack * 0.14 + lichen * 0.03;
    }
  }
  const at = (x: number, y: number): number => heights[((y + H) % H) * W + ((x + W) % W)];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const dx = (at(x + 1, y) - at(x - 1, y)) * 1.9;
      const dy = (at(x, y + 1) - at(x, y - 1)) * 1.9;
      let nx = -dx;
      let ny = dy;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
      const p = i * 4;
      imgN.data[p] = Math.round((nx * 0.5 + 0.5) * 255);
      imgN.data[p + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      imgN.data[p + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      imgN.data[p + 3] = 255;
      const u = x / W;
      const v = y / H;
      const rv = clamp01(0.9 + (tileFbm(u, v, 8, 3, seed + 211) - 0.5) * 0.12 + (hash2(x, y, seed + 9) - 0.5) * 0.04);
      imgR.data[p] = Math.round(rv * 255);
      imgR.data[p + 1] = Math.round(rv * 255);
      imgR.data[p + 2] = Math.round(rv * 255);
      imgR.data[p + 3] = 255;
    }
  }
  ctxA.putImageData(imgA, 0, 0);
  ctxN.putImageData(imgN, 0, 0);
  ctxR.putImageData(imgR, 0, 0);
  return {
    map: finishTexture(ca, { srgb: true, repeat: [1, 1] }),
    normalMap: finishTexture(cn, { repeat: [1, 1] }),
    roughnessMap: finishTexture(cr, { repeat: [1, 1] }),
  };
}

/**
 * Procedural bamboo: base #c2a878 with vertical fibres and three raised node
 * rings per wrap (CylinderGeometry V runs 0..1 along the pole).
 */
export function createBambooTextures(seed = 41): WoodTextures {
  const W = 128;
  const H = 256;
  const [ca, ctxA] = makeCanvas(W, H);
  const [cn, ctxN] = makeCanvas(W, H);
  const [cr, ctxR] = makeCanvas(W, H);
  const imgA = ctxA.createImageData(W, H);
  const imgN = ctxN.createImageData(W, H);
  const imgR = ctxR.createImageData(W, H);
  const heights = new Float32Array(W * H);
  const TAU = Math.PI * 2;
  const nodes = [0.22, 0.5, 0.79];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const u = x / W;
      const v = y / H;
      const fibre =
        0.5 +
        0.22 * Math.sin(u * TAU * 9 + 1.4 * Math.sin(v * TAU * 2 + seed)) +
        0.16 * Math.sin(u * TAU * 17 + 2.1 * Math.sin(v * TAU * 3 + 0.7)) +
        0.12 * Math.sin(u * TAU * 5 + v * TAU * 4 + 0.3);
      let node = 0;
      for (const ny of nodes) {
        const d = Math.min(Math.abs(v - ny), 1 - Math.abs(v - ny));
        node += Math.exp(-Math.pow(d / 0.013, 2));
      }
      const band = Math.exp(-Math.pow((v - 0.62) / 0.32, 2));
      let r = 194 * (0.86 + 0.2 * fibre);
      let g = 168 * (0.87 + 0.19 * fibre);
      let b = 120 * (0.84 + 0.2 * fibre);
      // Sun-bleached mid section, slightly deeper ends.
      const tone = 0.92 + 0.12 * band;
      r *= tone;
      g *= tone;
      b *= tone;
      // Node rings: dark groove with a pale collar just beside it.
      r *= 1 - 0.5 * node;
      g *= 1 - 0.52 * node;
      b *= 1 - 0.55 * node;
      r += 22 * Math.exp(-Math.pow((v - 0.235) / 0.012, 2));
      g += 18 * Math.exp(-Math.pow((v - 0.235) / 0.012, 2));
      b += 10 * Math.exp(-Math.pow((v - 0.235) / 0.012, 2));
      const p = i * 4;
      imgA.data[p] = clamp01(r / 255) * 255;
      imgA.data[p + 1] = clamp01(g / 255) * 255;
      imgA.data[p + 2] = clamp01(b / 255) * 255;
      imgA.data[p + 3] = 255;
      heights[i] = fibre * 0.45 + node * 1.1;
    }
  }
  const at = (x: number, y: number): number => heights[((y + H) % H) * W + ((x + W) % W)];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const dx = (at(x + 1, y) - at(x - 1, y)) * 1.8;
      const dy = (at(x, y + 1) - at(x, y - 1)) * 1.3;
      let nx = -dx;
      let ny = dy;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
      const p = i * 4;
      imgN.data[p] = Math.round((nx * 0.5 + 0.5) * 255);
      imgN.data[p + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      imgN.data[p + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      imgN.data[p + 3] = 255;
      const rv = Math.round(clamp01(0.52 + (hash2(x, y, seed + 3) - 0.5) * 0.16) * 255);
      imgR.data[p] = rv;
      imgR.data[p + 1] = rv;
      imgR.data[p + 2] = rv;
      imgR.data[p + 3] = 255;
    }
  }
  ctxA.putImageData(imgA, 0, 0);
  ctxN.putImageData(imgN, 0, 0);
  ctxR.putImageData(imgR, 0, 0);
  return {
    map: finishTexture(ca, { srgb: true, repeat: [1, 1] }),
    normalMap: finishTexture(cn, { repeat: [1, 1] }),
    roughnessMap: finishTexture(cr, { repeat: [1, 1] }),
  };
}

/** Soft irregular organic material (moss / foliage) with a strong normal map. */
export function createMossTextures(seed = 11): StoneTextures {
  const W = 256;
  const H = 256;
  const [ca, ctxA] = makeCanvas(W, H);
  const [cn, ctxN] = makeCanvas(W, H);
  const [cr, ctxR] = makeCanvas(W, H);
  const imgA = ctxA.createImageData(W, H);
  const imgN = ctxN.createImageData(W, H);
  const imgR = ctxR.createImageData(W, H);
  const heights = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const u = x / W;
      const v = y / H;
      const n1 = tileFbm(u, v, 5, 4, seed);
      const n2 = tileFbm(u, v, 18, 3, seed + 31);
      const tuft = hash2(x, y, seed + 5);
      // Structured cushion clumps instead of per-pixel salt-and-pepper: two scales of
      // smooth tuft noise make rounded moss bumps that catch the normal map / light.
      const clumpA = tileNoise(u * 22, v * 22, 22, seed + 5);
      const clumpB = tileNoise(u * 40, v * 40, 40, seed + 9);
      const clump = Math.pow(clamp01(clumpA * 0.64 + clumpB * 0.36), 1.45);
      const t = clamp01(n1 * 0.46 + n2 * 0.24 + clump * 0.34 + (tuft - 0.5) * 0.12);
      // ART SPEC moss palette: #5f7a45 (95,122,69) -> #74905a (116,144,90).
      let r = lerp(95, 116, t);
      let g = lerp(122, 144, t);
      let b = lerp(69, 90, t);
      // Darken damp crevices between clumps, lift the fuzzy tips slightly.
      const crev = clamp01(1 - clump * 1.55);
      r = lerp(r, 73, crev * 0.28);
      g = lerp(g, 94, crev * 0.28);
      b = lerp(b, 52, crev * 0.28);
      const tip = smoothstep(0.62, 0.95, clump);
      r += tip * 8;
      g += tip * 10;
      b += tip * 7;
      const p = i * 4;
      imgA.data[p] = clamp01(r / 255) * 255;
      imgA.data[p + 1] = clamp01(g / 255) * 255;
      imgA.data[p + 2] = clamp01(b / 255) * 255;
      imgA.data[p + 3] = 255;
      heights[i] = clump * 0.9 + n2 * 0.32 + n1 * 0.12 + tuft * 0.18;
    }
  }
  const at = (x: number, y: number): number => heights[((y + H) % H) * W + ((x + W) % W)];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const dx = (at(x + 1, y) - at(x - 1, y)) * 4.2;
      const dy = (at(x, y + 1) - at(x, y - 1)) * 4.2;
      let nx = -dx;
      let ny = dy;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
      const p = i * 4;
      imgN.data[p] = Math.round((nx * 0.5 + 0.5) * 255);
      imgN.data[p + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      imgN.data[p + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      imgN.data[p + 3] = 255;
      const rv = Math.round(clamp01(0.84 + (hash2(x, y, seed + 8) - 0.5) * 0.18 + (clamp01(heights[i] - 0.4) - 0.35) * 0.12) * 255);
      imgR.data[p] = rv;
      imgR.data[p + 1] = rv;
      imgR.data[p + 2] = rv;
      imgR.data[p + 3] = 255;
    }
  }
  ctxA.putImageData(imgA, 0, 0);
  ctxN.putImageData(imgN, 0, 0);
  ctxR.putImageData(imgR, 0, 0);
  return {
    map: finishTexture(ca, { srgb: true, repeat: [1, 1] }),
    normalMap: finishTexture(cn, { repeat: [1, 1] }),
    roughnessMap: finishTexture(cr, { repeat: [1, 1] }),
  };
}

/**
 * Soft radial glow sprite (procedural canvas): white core fading smoothly to transparent.
 * Used tinted + additive for fake highlight bloom (sun/moon halo, lantern halo, particles).
 */
export function createSoftGlowTexture(): THREE.CanvasTexture {
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.18, 'rgba(255,255,255,0.82)');
    g.addColorStop(0.42, 'rgba(255,255,255,0.34)');
    g.addColorStop(0.72, 'rgba(255,255,255,0.09)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Cherry-blossom cluster card texture (256x256 RGBA, transparent background): a ragged
 * organic silhouette of small 5-petal blossoms/rosettes + buds + a few sage leaves, in
 * pastel pinks (#e8b4c4/#f3d3dc/#f7e6e2/#dfa2b6 — no pure black/white) with sage
 * (#7f9a6c). Cluster content fills ~75-85% of the card, leaving irregular alpha
 * edges/notches; every shape is painted opaque (alpha 255) so alphaTest 0.35 cuts the
 * transparent gaps into a soft organic fringe. Deterministic via mulberry32(seed);
 * pure procedural canvas drawing — nothing downloaded, no new dependency.
 */
export function createBlossomClusterTexture(seed = 404): THREE.CanvasTexture {
  const W = 256;
  const H = 256;
  const [canvas, ctx] = makeCanvas(W, H);
  ctx.clearRect(0, 0, W, H); // transparent background, alpha kept
  const rnd = mulberry32(seed);
  const petals = ['#e8b4c4', '#f3d3dc', '#f7e6e2', '#dfa2b6'];
  const sage = '#7f9a6c';
  // Compact irregular cluster masses grouped inside the central 75% of the card so the
  // blended alpha silhouette reads as a full blossom cluster (not stray dots).
  const centres: [number, number][] = [
    [W * 0.32, H * 0.3],
    [W * 0.52, H * 0.24],
    [W * 0.7, H * 0.38],
    [W * 0.28, H * 0.56],
    [W * 0.5, H * 0.52],
    [W * 0.7, H * 0.68],
    [W * 0.4, H * 0.76],
  ];
  for (let c = 0; c < centres.length; c++) {
    const [cx, cy] = centres[c];
    // 6-9 overlapping rosettes per cluster mass.
    const rosettes = 6 + Math.floor(rnd() * 4);
    for (let r = 0; r < rosettes; r++) {
      const ra = rnd() * Math.PI * 2;
      const rr = r === 0 ? 0 : 8 + rnd() * 24;
      const rx = cx + Math.cos(ra) * rr;
      const ry = cy + Math.sin(ra) * rr;
      const baseR = 6 + rnd() * 5;
      const n = 5 + Math.floor(rnd() * 2);
      for (let i = 0; i < n; i++) {
        if (rnd() < 0.12) continue; // small notch for ragged natural edge
        const a = (i / n) * Math.PI * 2 + rnd() * 0.35;
        const px = rx + Math.cos(a) * baseR * (0.9 + rnd() * 0.35);
        const py = ry + Math.sin(a) * baseR * (0.9 + rnd() * 0.35);
        const pr = baseR * (0.62 + rnd() * 0.4);
        ctx.fillStyle = petals[Math.floor(rnd() * petals.length)];
        ctx.beginPath();
        ctx.ellipse(px, py, pr * (0.9 + rnd() * 0.3), pr * (0.82 + rnd() * 0.25), rnd() * Math.PI, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#dfa2b6';
      ctx.beginPath();
      ctx.arc(rx, ry, baseR * 0.38, 0, Math.PI * 2);
      ctx.fill();
    }
    // A couple of sage leaves tucked under each mass.
    for (let l = 0; l < 2; l++) {
      const la = rnd() * Math.PI * 2;
      const lx = cx + Math.cos(la) * (18 + rnd() * 16);
      const ly = cy + Math.sin(la) * (16 + rnd() * 14);
      ctx.fillStyle = sage;
      ctx.beginPath();
      ctx.ellipse(lx, ly, 11 + rnd() * 8, 4.5 + rnd() * 3, rnd() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return finishTexture(canvas, { srgb: true, wrap: false, repeat: [1, 1] });
}

/**
 * Pine cluster card texture (256x256 RGBA, transparent background): ragged organic
 * needle-fan sprays — many short needle strokes (1-2 px wide, 12-26 px long) fanning
 * from 18-26 cluster nodes across the canvas, in pine/sage greens (#3e5c3a/#4c6d45/
 * #55784e/#466340 — no pure black/white) with a few thin brown twig strokes (#5a4230).
 * Deterministic via mulberry32(seed); dense but irregular ragged alpha silhouette,
 * pure procedural canvas drawing — nothing downloaded, no new dependency.
 */
export function createPineClusterTexture(seed = 707): THREE.CanvasTexture {
  const W = 256;
  const H = 256;
  const [canvas, ctx] = makeCanvas(W, H);
  ctx.clearRect(0, 0, W, H); // transparent background, alpha kept
  const rnd = mulberry32(seed);
  const greens = ['#3e5c3a', '#4c6d45', '#55784e', '#466340'];
  const twig = '#5a4230';
  // Seven overlapping pine pad clusters filling the central 78% so the ragged alpha
  // silhouette reads as dense layered needle sprays rather than scattered confetti.
  const centres: [number, number][] = [
    [W * 0.3, H * 0.28],
    [W * 0.52, H * 0.22],
    [W * 0.72, H * 0.36],
    [W * 0.27, H * 0.55],
    [W * 0.5, H * 0.5],
    [W * 0.7, H * 0.68],
    [W * 0.42, H * 0.76],
  ];
  for (let c = 0; c < centres.length; c++) {
    const [cx, cy] = centres[c];
    // Twig skeleton under each pad.
    ctx.strokeStyle = twig;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(cx - 12, cy + 8);
    ctx.lineTo(cx + 8, cy - 4);
    ctx.stroke();
    // 2-3 dense sub-fans per pad, each radiating many needles around the pad edge.
    const fans = 2 + Math.floor(rnd() * 2);
    for (let f = 0; f < fans; f++) {
      const fa = (f / fans) * Math.PI * 2 + rnd() * 0.8;
      const fx = cx + Math.cos(fa) * (4 + rnd() * 10);
      const fy = cy + Math.sin(fa) * (4 + rnd() * 8);
      const baseAngle = rnd() * Math.PI * 2;
      const needles = 28 + Math.floor(rnd() * 14);
      ctx.strokeStyle = greens[Math.floor(rnd() * greens.length)];
      ctx.lineWidth = 1.2 + rnd() * 0.9;
      for (let j = 0; j < needles; j++) {
        if (rnd() < 0.1) continue; // ragged edge notch
        const spread = (rnd() - 0.5) * 2.3;
        const a = baseAngle + spread;
        const len = 14 + rnd() * 18;
        ctx.beginPath();
        ctx.moveTo(fx + Math.cos(a) * 2, fy + Math.sin(a) * 2);
        ctx.lineTo(fx + Math.cos(a) * len, fy + Math.sin(a) * len);
        ctx.stroke();
      }
      // Short dense core needles fill the pad center so there are no hollow gaps.
      ctx.strokeStyle = greens[(f + 1) % greens.length];
      ctx.lineWidth = 1.5;
      for (let k = 0; k < 18; k++) {
        const a = rnd() * Math.PI * 2;
        const len = 5 + rnd() * 9;
        ctx.beginPath();
        ctx.moveTo(fx, fy);
        ctx.lineTo(fx + Math.cos(a) * len, fy + Math.sin(a) * len);
        ctx.stroke();
      }
    }
  }
  return finishTexture(canvas, { srgb: true, wrap: false, repeat: [1, 1] });
}
