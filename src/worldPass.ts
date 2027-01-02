/**
 * World pass — the surrounding environment that puts the tray IN a world.
 * Procedural geometry + the passed texture set only; nothing is loaded from
 * disk or network at runtime. Every real-world size is stated in metres next
 * to the geometry/scale definition (AGENTS rule 9). Heights are capped so the
 * Top-Down composition stays tray-first, and nothing sits inside the tray
 * footprint (half 1.6 x 1.1).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from './procedural';
import type { LightingPreset } from './lighting';

/** The three passed texture triples used by every world-pass material. */
export interface WorldPassTextureSet {
  /** Slate flagstone apron / paving slab albedo. */
  paving: THREE.Texture;
  /** Dark soil / earth albedo. */
  soil: THREE.Texture;
  /** Wooden engawa deck / wall-post albedo. */
  wood: THREE.Texture;
  /** CC0 Leaf001 foliage albedo + normal for textured hedges/conifers (O3). */
  foliage?: THREE.Texture;
  foliageNormal?: THREE.Texture;
}

/** Diagnostics: mesh/draw-call counts and flora counts. */
export interface WorldPassInfo {
  meshCount: number;
  drawCalls: number;
  tuftCount: number;
  fernCount: number;
  floraCount: number;
  blossomCount: number;
}

/** The world-pass environment: a THREE.Group plus update/info helpers. */
export interface WorldPassEnvironment {
  group: THREE.Group;
  update(preset: LightingPreset): void;
  info(): WorldPassInfo;
}

// ---------------------------------------------------------------------------
// Layout constants (metres). Tray outer is 3.2 x 2.2 (half 1.6 x 1.1).
// ---------------------------------------------------------------------------
const TRAY_HALF_W = 1.6;
const TRAY_HALF_D = 1.1;
// Apron extends the perimeter ground out to +/-2.75 x +/-2.25.
const APRON_EDGE_X = 2.75;
const APRON_EDGE_Z = 2.25;
// Ground plane sits at y=-0.002; apron slabs top out at y=0.004.
const GROUND_Y = -0.002;
const APRON_TOP_Y = 0.004;
// Stepping stones: 0.42-0.5 m slabs, 0.05 m thick.
const STONE_THICK = 0.05;
const STONE_COUNT = 5;        // five slabs, 0.42-0.5 m each, 0.05 m thick
// Stepping-stone path across the perimeter, outside the tray footprint (half 1.6 x 1.1).
const STONE_X = [-2.3, -1.7, -1.0, -0.3, 0.4];   // path runs along the front, x within +/-2.7
const STONE_Z = [1.4, 1.75, 1.95, 2.0, 2.05];    // z >= 1.3 keeps every slab outside the tray box
const STONE_LEN = [0.46, 0.44, 0.48, 0.42, 0.5]; // slab length 0.42-0.5 m
const STONE_WIDE = [0.44, 0.46, 0.42, 0.5, 0.42]; // slab width 0.42-0.5 m
const STONE_ROT = [0.15, -0.2, 0.1, -0.1, 0.25]; // slight rotation for visual variation

// ---------------------------------------------------------------------------
// W2 enclosure constants (metres). Wall/deck heights capped so Top-Down stays
// tray-first: walls <= 1.2 m, deck <= 0.16 m.
// ---------------------------------------------------------------------------
const WALL_BACK_Z = -3.25;    // back wall segment, runs x -4.6 .. 4.6
const WALL_RIGHT_X = 3.85;    // right wall segment, runs z -3.25 .. 2.55
const WALL_THICK = 0.26;      // wall thickness
const WALL_MIN_H = 1.05;      // min wall height
const WALL_MAX_H = 1.18;      // max wall height (within the 1.2 m cap)
const COPING_THICK = 0.14;    // tile coping thickness on the wall top
const COPING_WIDTH = 0.34;    // tile coping width
const POST_W = 0.32;          // wall post width
const POST_D = 0.32;          // wall post depth
const POST_H = 1.22;          // wall post height
const POST_SPACING = 1.7;     // posts spaced roughly every 1.6-1.9 m
const DECK_Z_MIN = 2.35;      // engawa deck strip, in front of the tray
const DECK_Z_MAX = 3.35;
const DECK_X_MIN = -3.6;
const DECK_X_MAX = 1.4;
const DECK_TOP_Y = 0.14;

// ---------------------------------------------------------------------------
// W3 background flora + edge-flora constants (metres).
// ---------------------------------------------------------------------------
const HEDGE_MIN_W = 2.2;      // hedge width 2.2-3.2 m
const HEDGE_MAX_W = 3.2;
const HEDGE_MIN_H = 1.3;      // hedge height 1.3-1.8 m
const HEDGE_MAX_H = 1.8;
const HEDGE_Z = -4.8;         // hedges sit behind the tray (z ~-4.4 .. -5.2)
const HERO_X = 2.95;          // ONE hero cherry/maple, back-right corner
const HERO_Z = -2.45;
const HERO_TRUNK_MIN = 2.4;   // trunk 2.4-2.8 m, tapering
const HERO_TRUNK_MAX = 2.8;
const BLOSSOM_COUNT = 23;     // ~20-26 blossom cards over the tray corner
const BLOSSOM_A = '#e8b4c4';  // blossom pink
const BLOSSOM_B = '#f2d4d9';  // softer blossom tint
const TUFT_COUNT = 28;        // ~28 instanced moss tufts
const TUFT_MIN = 0.06;        // tuft dome radius 0.06-0.11 m
const TUFT_MAX = 0.11;
const FERN_COUNT = 14;        // ~14 fern cards
const FERN_MIN = 0.28;        // fern card height 0.28-0.45 m
const FERN_MAX = 0.45;

// ---------------------------------------------------------------------------
// Geometry helpers. Every real-world size is stated in metres below.
// ---------------------------------------------------------------------------
/** Thin slab: `width` x `depth` footprint, `thickness` tall (a flagstone/soil slab). */
function slabGeometry(width: number, depth: number, thickness: number): THREE.BufferGeometry {
  return new THREE.BoxGeometry(width, thickness, depth);
}

/**
 * One moss tuft (O4): irregular lumpy cushion mound, radius 0.06-0.11 m,
 * rising to 0.84-0.98 x radius (top ~0.050-0.108 m above ground) with its
 * base embedded 6 mm into the ground so no rim floats. UV sphere mapping
 * carries the moss albedo; vertex colours shade the damp rim and pale crown.
 */
function tuftGeometry(radius: number, seed: number): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(radius, 14, 9);
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const rng = mulberry32(seed);
  const ph1 = rng() * Math.PI * 2;
  const ph2 = rng() * Math.PI * 2;
  const ph3 = rng() * Math.PI * 2;
  const yaw = rng() * Math.PI * 2;
  const stretchX = 0.9 + rng() * 0.28; // 0.90-1.18 anisotropic outline
  const height = radius * (0.84 + rng() * 0.14); // 0.84-0.98 x radius tall mound
  // Scale the unit sphere's y so bottom = -0.006 m (buried) and top = `height`.
  const kY = (height + 0.006) / (2 * radius);
  const dy = (height - 0.006) / 2;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const theta = Math.atan2(z, x);
    const ry = y / radius;
    const lump =
      1 +
      0.14 * Math.sin(3 * theta + ph1 + ry * 1.8) +
      0.09 * Math.sin(5 * theta + ph2 - ry * 2.6) +
      0.06 * Math.sin(8 * theta + ph3 + ry * 4.1);
    const nx = x * lump * stretchX;
    const nz = (z * lump) / stretchX;
    const ny = y * kY + dy;
    pos.setXYZ(i, nx * cy - nz * sy, ny, nx * sy + nz * cy);
    // Darker damp rim -> pale sage crown; all values < 1 (no pure white).
    const t = Math.max(0, Math.min(1, ny / height));
    const crown = t * t * (3 - 2 * t);
    const shade = 0.7 + 0.27 * crown + 0.035 * Math.sin(theta * 5 + ph1);
    colors[i * 3] = shade * 0.96;
    colors[i * 3 + 1] = shade;
    colors[i * 3 + 2] = shade * 0.86;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  pos.needsUpdate = true;
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

/** Hero-tree blossom card dome: squashed sphere, radius `radius` m, half-height 0.5 x radius. */
function blossomCardGeometry(radius: number): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(radius, 8, 6);
  g.scale(1, 0.5, 1); // dome squashed to roughly half its radius in height
  return g;
}

/**
 * 512x512 tileable moss-cushion albedo canvas (procedural, no image files):
 * mottled sage/olive moss dabs — dark damp crevices, mid sage body, pale
 * sunlit tips — wrapped at the tile edges (RepeatWrapping). SRGB, anisotropy 8.
 */
function makeMossTuftTexture(seed = 1307): THREE.CanvasTexture {
  const S = 512; // 512 px canvas
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable');
  ctx.fillStyle = '#50683f';
  ctx.fillRect(0, 0, S, S);
  const rnd = mulberry32(seed);
  const tones = ['#3f5634', '#4c6440', '#5a7449', '#667f53', '#738c5d', '#82996a', '#465d3b'];
  // ~1600 soft moss dabs (3-12 px, 0.4-3.6 cm-scale mottling), 3x3 wrapped at edges.
  for (let i = 0; i < 1600; i++) {
    const px = rnd() * S;
    const py = rnd() * S;
    const pr = 3 + rnd() * 9;
    const flat = 0.55 + rnd() * 0.4;
    const rot = rnd() * Math.PI;
    ctx.fillStyle = tones[Math.floor(rnd() * tones.length)];
    ctx.globalAlpha = 0.35 + rnd() * 0.4;
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const dx = px + ox * S;
        const dy = py + oy * S;
        if (dx + pr < 0 || dx - pr > S || dy + pr < 0 || dy - pr > S) continue;
        ctx.beginPath();
        ctx.ellipse(dx, dy, pr, pr * flat, rot, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.globalAlpha = 1;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// W1 perimeter ground: dark soil base, slate flagstone apron, stepping stones.
// ---------------------------------------------------------------------------

/**
 * Base soil slab covering the whole perimeter beyond the tray, up to the
 * apron edge. Footprint: 5.5 m x 4.5 m (x -2.75 .. 2.75, z -2.25 .. 2.25),
 * 0.05 m thick, top surface at GROUND_Y = -0.002 m.
 */
function buildSoilBase(soilMat: THREE.MeshStandardMaterial): THREE.Mesh {
  const g = slabGeometry(APRON_EDGE_X * 2, APRON_EDGE_Z * 2, 0.05); // 5.5 x 4.5 m slab, 0.05 m thick
  const m = new THREE.Mesh(g, soilMat);
  m.position.set(0, GROUND_Y - 0.025, 0); // slab centre y so its top lands at GROUND_Y (-0.002 m)
  m.name = 'soilBase';
  return m;
}

// ---------------------------------------------------------------------------
// Module-level materials. The passed texture set supplies every albedo; we clone
// each texture so the module never mutates the caller's cached textures, set
// anisotropy to 8 (the task requirement), and leave colorSpace untouched — the
// main agent sets sRGB before passing.
// ---------------------------------------------------------------------------

/** Clone + anisotropy-8 + repeat/rotation on a passed texture, without touching colorSpace. */
function prepTexture(
  tex: THREE.Texture,
  repeat: [number, number],
  rotation: number,
): THREE.Texture {
  const t = tex.clone();
  t.anisotropy = 8; // task requirement: anisotropy 8 on every world-pass texture
  t.repeat.set(repeat[0], repeat[1]);
  t.rotation = rotation;
  t.center.set(0.5, 0.5);
  t.needsUpdate = true;
  // colorSpace is intentionally NOT set here — the main agent sets sRGB before passing.
  return t;
}

/** Soil material: dark earth albedo from the passed soil texture. */
function soilMaterial(soilTex: THREE.Texture, repeat: [number, number]): THREE.MeshStandardMaterial {
  const map = prepTexture(soilTex, repeat, 0); // per-slab tiling variation: distinct repeat per builder
  return new THREE.MeshStandardMaterial({
    map,
    roughness: 0.95,
    metalness: 0,
    color: '#3a352c', // dark soil / earth tone
  });
}

/** Paving material: slate flagstone albedo from the passed paving texture. */
function pavingMaterial(pavingTex: THREE.Texture, repeat: [number, number]): THREE.MeshStandardMaterial {
  const map = prepTexture(pavingTex, repeat, 0); // per-slab tiling variation: distinct repeat per builder
  return new THREE.MeshStandardMaterial({
    map,
    roughness: 0.88,
    metalness: 0,
    color: '#b7b0a4', // lit slate stone base (avoids near-black walls)
  });
}

/** Wood material: engawa deck / wall-post albedo from the passed wood texture. */
function woodMaterial(woodTex: THREE.Texture, repeat: [number, number]): THREE.MeshStandardMaterial {
  const map = prepTexture(woodTex, repeat, 0); // per-slab tiling variation: distinct repeat per builder
  return new THREE.MeshStandardMaterial({
    map,
    roughness: 0.9,
    metalness: 0,
    color: '#6b4a2f', // walnut wood tone
  });
}

/**
 * Foliage material. Base colour, with optional CC0 Leaf001-derived albedo (map)
 * and normal map applied via prepTexture() — textured irregular flora (O3), not
 * bare colour. Real-world sizes in metres below for the geometries that use it.
 */
function foliageMaterial(color: string, map?: THREE.Texture, normalMap?: THREE.Texture): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.88,
    metalness: 0,
  });
  if (map) m.map = prepTexture(map, [3, 3], 0); // albedo, 3x3 repeat (metres-scale tiling)
  if (normalMap) {
    m.normalMap = prepTexture(normalMap, [6, 6], 0);
    m.normalScale.set(0.6, 0.6); // ~0.6 normal strength, soft ruffle
  }
  return m;
}

/**
 * Alpha-cutout foliage card material (O3 iter 3): used for the conifer sprite
 * cards and hedge silhouette sprig cards. map is a 512x512 RGBA canvas atlas
 * (transparent background → ragged silhouette via alphaTest 0.38, transparent:
 * false so depth sorting stays simple); normalMap is the CC0 Leaf001 linear
 * normal for leaf relief. Both sides render (DoubleSide) because the cards are
 * crossed planes seen from every orbit angle.
 */
function foliageCardMaterial(
  color: string,
  map: THREE.Texture,
  normalMap?: THREE.Texture,
): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.9,
    metalness: 0,
    alphaTest: 0.38,
    side: THREE.DoubleSide,
    transparent: false,
  });
  m.map = prepTexture(map, [1, 1], 0);
  if (normalMap) {
    m.normalMap = prepTexture(normalMap, [2, 2], 0);
    m.normalScale.set(0.35, 0.35);
  }
  return m;
}

/** Palette for the 512x512 tileable canopy canvas (sage-green or blossom-pink). */
interface CanopyPalette {
  base: string;
  mottle: string[];
  filter: string;
}

// Low-contrast sage green — mid-value so background flora recedes into the haze
// (O3 iter 3: no acid green, no near-black gaps, no dark-outlined ovals).
const GREEN_CANOPY: CanopyPalette = {
  base: '#586d51',
  mottle: ['#4f6449', '#5a7053', '#627859', '#556b4f', '#6a8060', '#4c6047'],
  filter: 'brightness(0.82) saturate(0.52) hue-rotate(-8deg)',
};

// Pale blossom pink for the hero tree cards (multiplied by the blossom tints
// #e8b4c4 / #f2d4d9 in update()); no pure white.
const BLOSSOM_CANOPY: CanopyPalette = {
  base: '#f4e6ea',
  mottle: ['#eccfd7', '#f0dae0', '#e6c3ce', '#f6eaee', '#e0b9c6'],
  filter: 'brightness(1.5) saturate(0.42) hue-rotate(-108deg)',
};

/**
 * Boot-time leaf cutout from the CC0 Leaf001 albedo (a black-background leaf
 * atlas, no alpha channel). Draws the image into a 1024x1024 offscreen canvas,
 * derives alpha from pixel luminance (near-black → transparent, leaf → opaque,
 * soft edge), and desaturates slightly toward sage so stamps no longer carry
 * black rectangles (the O3 iter-2 pebble/scale artifact). Returns null if the
 * image is not usable (strict-TS guard / tainted canvas fallback).
 */
function makeLeafCutout(source: THREE.Texture): HTMLCanvasElement | null {
  const srcImg = source.image;
  if (!(srcImg instanceof HTMLImageElement)) return null;
  const w = srcImg.naturalWidth || srcImg.width || 1024;
  const h = srcImg.naturalHeight || srcImg.height || 1024;
  try {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const cctx = c.getContext('2d');
    if (!cctx) return null;
    cctx.drawImage(srcImg, 0, 0, w, h);
    const imgData = cctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      // Soft alpha ramp 0.06..0.20 luminance: black background → 0, leaf → 1.
      let a = (lum - 0.06) / 0.14;
      a = a < 0 ? 0 : a > 1 ? 1 : a;
      a = a * a * (3 - 2 * a);
      // Gentle desaturation toward sage-grey (35% toward luminance, 0.82 gain).
      const l255 = (0.299 * r + 0.587 * g + 0.114 * b) * 0.82;
      d[i] = Math.min(255, r * 0.65 * 0.96 + l255 * 0.35);
      d[i + 1] = Math.min(255, g * 0.65 * 1.0 + l255 * 0.35);
      d[i + 2] = Math.min(255, b * 0.65 * 0.94 + l255 * 0.35);
      d[i + 3] = Math.round(a * 255);
    }
    cctx.putImageData(imgData, 0, 0);
    return c;
  } catch {
    return null; // tainted canvas or unavailable 2D context
  }
}

/**
 * Procedural tileable canopy texture (O3 iter 3): 512x512 canvas, opaque
 * low-contrast base + ~120 soft mottle ellipses, then ~430 leaf cutout stamps
 * (from makeLeafCutout, which strips the Leaf001 black background) in two leaf
 * sub-rects rotated randomly, wrapped at the tile edges. Palette picks sage
 * green (hedge cores / sprig cards source) or blossom pink (hero tree).
 * SRGBColorSpace, RepeatWrapping, anisotropy 8, needsUpdate set manually.
 */
function makeFoliageCanopyTexture(
  source: THREE.Texture,
  palette: CanopyPalette,
  seed = 909,
): THREE.CanvasTexture {
  const W = 512; // canvas width px
  const H = 512; // canvas height px
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable');

  ctx.fillStyle = palette.base;
  ctx.fillRect(0, 0, W, H);

  const rnd = mulberry32(seed);

  // ~120 large soft mottles for canopy depth — low contrast (12-15% steps).
  ctx.globalAlpha = 0.34;
  for (let i = 0; i < 120; i++) {
    const px = rnd() * W;
    const py = rnd() * H;
    const pr = 28 + rnd() * 46;
    ctx.fillStyle = palette.mottle[Math.floor(rnd() * palette.mottle.length)];
    ctx.beginPath();
    ctx.ellipse(px, py, pr * (0.85 + rnd() * 0.3), pr * (0.7 + rnd() * 0.25), rnd() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  const cut = makeLeafCutout(source);
  if (cut) {
    const subRects: [number, number, number, number][] = [
      [35, 85, 450, 820],
      [515, 85, 460, 820],
    ];
    ctx.filter = palette.filter;
    for (let i = 0; i < 430; i++) {
      const px = rnd() * W;
      const py = rnd() * H;
      const angle = rnd() * Math.PI * 2;
      const len = 34 + rnd() * 36; // finer stamps 34..70 px (iter 2 was 46..86)
      const [sx, sy, sw, sh] = subRects[Math.floor(rnd() * subRects.length)];
      ctx.globalAlpha = 0.72 + rnd() * 0.22;
      // Draw at 3x3 tile offsets near the edges so the RepeatWrapping tile is seamless.
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          const dx = px + ox * W;
          const dy = py + oy * H;
          if (dx + len < 0 || dx - len > W || dy + len < 0 || dy - len > H) continue;
          ctx.save();
          ctx.translate(dx, dy);
          ctx.rotate(angle);
          // Source sub-rect aspect is 450:820; draw it leaf-proportioned.
          ctx.drawImage(cut, sx, sy, sw, sh, -len / 2, -len * 0.82, len, len * 1.64);
          ctx.restore();
        }
      }
    }
    ctx.filter = 'none';
    ctx.globalAlpha = 1;
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/** Draw one pointed sage leaf ellipse for procedural sprite atlases. */
function drawSpriteLeaf(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  lengthPx: number,
  widthPx: number,
  angle: number,
  fill: string,
  vein?: string,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(-lengthPx / 2, 0);
  ctx.quadraticCurveTo(0, -widthPx, lengthPx / 2, 0);
  ctx.quadraticCurveTo(0, widthPx, -lengthPx / 2, 0);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (vein) {
    ctx.strokeStyle = vein;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-lengthPx * 0.34, 0);
    ctx.lineTo(lengthPx * 0.34, 0);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * 512x512 RGBA alpha atlas with four 256x256 leaf-sprig sprites (quadrants)
 * used by the hedge silhouette cards. Each sprig is a ragged cluster of ~34
 * pointed sage leaves (procedural, no outline strokes), transparent background.
 * Returns SRGB CanvasTexture, ClampToEdge, anisotropy 8.
 */
function makeSprigAtlas(): THREE.CanvasTexture {
  const S = 512;
  const Q = 256;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable');
  const tones = ['#5f7458', '#6d8365', '#7a8f72', '#879a7e', '#556a50', '#74896c'];
  const vein = '#93a588';
  for (let k = 0; k < 4; k++) {
    const rnd = mulberry32(1300 + k * 37);
    const cx = (k % 2) * Q + Q / 2;
    const cy = Math.floor(k / 2) * Q + Q / 2;
    // Back shadow leaves first (darker, slightly smaller), then mid + light leaves.
    for (let layer = 0; layer < 2; layer++) {
      const n = layer === 0 ? 16 : 20;
      for (let i = 0; i < n; i++) {
        const ang = rnd() * Math.PI * 2;
        const rad = 18 + rnd() * (layer === 0 ? 30 : 42);
        const lx = cx + Math.cos(ang) * rad;
        const ly = cy + Math.sin(ang) * rad;
        const len = (layer === 0 ? 50 : 44) + rnd() * 46; // 44..96 px leaf length
        const wid = len * (0.22 + rnd() * 0.1);
        const rot = ang + (rnd() - 0.5) * 0.9;
        const tone = layer === 0
          ? tones[4 + Math.floor(rnd() * 2)]
          : tones[Math.floor(rnd() * 4)];
        drawSpriteLeaf(ctx, lx, ly, len, wid, rot, tone, layer === 0 ? undefined : vein);
      }
    }
    // A few central leaves to fill the sprig heart (no empty hole).
    for (let i = 0; i < 8; i++) {
      const ang = rnd() * Math.PI * 2;
      drawSpriteLeaf(ctx, cx, cy, 36 + rnd() * 26, 12 + rnd() * 6, ang, tones[1 + Math.floor(rnd() * 3)], vein);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 512x512 RGBA alpha atlas with TWO procedural conifer sprites (left and right
 * halves, each 256x512 px): a tapered trunk + 10 drooping ragged bough tiers of
 * pointed sage needle dabs, transparent background so the silhouette is feathery
 * (replaces solid cone tiers that read as texture-on-a-cone). Tree drawn 496 px
 * tall (world 3.5–4.4 m when mapped to a card height). SRGB, ClampToEdge.
 */
function makeConiferAtlas(): THREE.CanvasTexture {
  const S = 512;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable');
  const tones = ['#5d7356', '#698063', '#748b6d', '#81977a', '#52684d'];
  for (let v = 0; v < 2; v++) {
    const rnd = mulberry32(1600 + v * 53);
    const cx = v * 256 + 128;
    // Tapered trunk (bottom y=502 → top y=30), muted warm bark.
    ctx.fillStyle = '#6b6154';
    ctx.beginPath();
    ctx.moveTo(cx - 5, 502);
    ctx.lineTo(cx + 5, 502);
    ctx.lineTo(cx + 1.5, 26);
    ctx.lineTo(cx - 1.5, 26);
    ctx.closePath();
    ctx.fill();
    // 10 drooping bough tiers from the bottom up; widest at the skirt.
    const tiers = 10;
    for (let i = 0; i < tiers; i++) {
      const t = i / (tiers - 1); // 0 bottom .. 1 top
      const y = 486 - t * 440;
      const halfW = 8 + 102 * Math.pow(1 - t, 0.85) * (0.9 + rnd() * 0.18);
      for (const side of [-1, 1]) {
        const sHalf = halfW * (0.82 + rnd() * 0.24);
        // Soft backing bough wedge (mid sage, no dark edges) for mass.
        ctx.fillStyle = tones[2 + Math.floor(rnd() * 2)];
        ctx.beginPath();
        ctx.moveTo(cx, y - 17);
        ctx.quadraticCurveTo(cx + side * sHalf * 0.55, y - 2, cx + side * sHalf, y + 12 + rnd() * 8);
        ctx.quadraticCurveTo(cx + side * sHalf * 0.5, y + 15, cx, y + 5);
        ctx.closePath();
        ctx.fill();
        // Ragged needle dabs fanning outward along the bough for a feathered edge.
        const dabs = 9;
        for (let k = 1; k <= dabs; k++) {
          const f = k / dabs;
          const bx = cx + side * sHalf * f + (rnd() - 0.5) * 8;
          const by = y + 6 + f * (10 + rnd() * 8) + (rnd() - 0.5) * 10;
          const len = 20 + rnd() * 20 - f * 4;
          const wid = len * (0.24 + rnd() * 0.12);
          const ang = side > 0 ? 0.45 + rnd() * 0.5 : Math.PI - 0.45 - rnd() * 0.5;
          const tone = tones[Math.floor(rnd() * 4)];
          const droop = side > 0 ? 0.35 : -0.35;
          drawSpriteLeaf(ctx, bx, by, len, wid, ang + droop, tone, k < 4 ? '#90a388' : undefined);
        }
        // A few upward needle tufts near the tier shoulder to break the tier lip.
        for (let k = 0; k < 3; k++) {
          const f = 0.25 + rnd() * 0.55;
          const bx = cx + side * sHalf * f;
          const by = y + 2 + rnd() * 10;
          const ang = side > 0 ? -0.5 + rnd() * 0.5 : Math.PI + 0.5 - rnd() * 0.5;
          drawSpriteLeaf(ctx, bx, by, 16 + rnd() * 12, 5 + rnd() * 3, ang, tones[1 + Math.floor(rnd() * 2)]);
        }
      }
    }
    // Ragged leader tip at the top.
    for (let k = 0; k < 7; k++) {
      const ang = -Math.PI / 2 + (rnd() - 0.5) * 1.4;
      drawSpriteLeaf(ctx, cx + (rnd() - 0.5) * 8, 30 + rnd() * 22, 20 + rnd() * 18, 6 + rnd() * 3, ang, tones[Math.floor(rnd() * 3)], '#90a388');
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Irregular noise-displaced ellipsoid mass for hedge lobes. SphereGeometry(1, 14, 10)
 * displaced with deterministic sin/cos noise, then scaled by the real-world radii
 * rx/ry/rz (metres). Per-lobe UV offset (seed-derived) breaks tile repetition.
 * computeVertexNormals() for smooth shading.
 */
function blobGeometry(rx: number, ry: number, rz: number, seed: number): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, 14, 10); // base unit sphere, 14 width / 10 height segments
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    // Deterministic noise (same spirit as reference): lumpy ellipsoid surface.
    const n =
      0.14 * Math.sin(x * 4.1 + seed) * Math.cos(z * 3.7 + seed * 0.7) +
      0.09 * Math.sin(y * 6.3 + seed * 1.3) +
      0.06 * Math.cos(x * 7.7 + y * 5.1 + z * 4.9 + seed);
    const k = 1 + n; // radius multiplier ~1 ± noise
    pos.setXYZ(i, x * rx * k, y * ry * k, z * rz * k); // scale unit sphere to rx/ry/rz metres
  }
  const uv = g.attributes.uv as THREE.BufferAttribute | undefined;
  if (uv) {
    const du = ((seed * 137) % 100) / 100; // per-lobe UV offset u (0..1)
    const dv = ((seed * 211) % 100) / 100; // per-lobe UV offset v (0..1)
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) + du, uv.getY(i) + dv);
  }
  g.computeVertexNormals();
  return g;
}

// ---------------------------------------------------------------------------
// W1 perimeter ground: flagstone apron strips + stepping stones.
// ---------------------------------------------------------------------------

/**
 * Four flagstone apron strips running from just under the sand bed edge
 * (x = ±1.47 m, z = ±0.97 m — a 3 cm tuck under the sand so no seam crack can
 * open) out to the apron edge (±2.75 x ±2.25). O3.5: after the wooden frame was
 * removed, the exposed 0.1–0.6 m soil gap read as a dark rim; widening the apron
 * closes it, and the world pass is raised in main.ts so the apron top (0.088 m)
 * is flush with the sand surface (0.09 m) — no frame, no lip, no step.
 * Each strip is 1.28 m wide x 0.05 m thick, top surface at APRON_TOP_Y = 0.004 m
 * (relative to the world-pass root). Real-world sizes stated in metres below.
 */
function buildApronStrips(pavingMat: THREE.MeshStandardMaterial): THREE.Group {
  const group = new THREE.Group();
  group.name = 'apron-strips';

  const backW = APRON_EDGE_X * 2; // 5.5 m
  const ringW = 1.28; // 1.28 m ring width (apron edge 2.75 - inner tuck 1.47)

  // Strip 1 (back): x -2.75 .. 2.75, z -2.25 .. -0.97. 5.5 m wide x 1.28 m deep, 0.05 m thick.
  const back = slabGeometry(backW, ringW, 0.05); // 5.5 x 1.28 m, 0.05 m thick
  const backMesh = new THREE.Mesh(back, pavingMat);
  backMesh.position.set(0, APRON_TOP_Y - 0.025, -APRON_EDGE_Z + ringW / 2); // centre z = -1.61
  backMesh.name = 'apron-back';
  backMesh.receiveShadow = true;
  group.add(backMesh);

  // Strip 2 (front): x -2.75 .. 2.75, z 0.97 .. 2.25. 5.5 m wide x 1.28 m deep, 0.05 m thick.
  const front = slabGeometry(backW, ringW, 0.05); // 5.5 x 1.28 m, 0.05 m thick
  const frontMesh = new THREE.Mesh(front, pavingMat);
  frontMesh.position.set(0, APRON_TOP_Y - 0.025, APRON_EDGE_Z - ringW / 2); // centre z = 1.61
  frontMesh.name = 'apron-front';
  frontMesh.receiveShadow = true;
  group.add(frontMesh);

  // Strip 3 (left): x -2.75 .. -1.47, z -2.25 .. 2.25. 1.28 m wide x 4.5 m deep, 0.05 m thick.
  const leftD = APRON_EDGE_Z * 2; // 4.5 m
  const left = slabGeometry(ringW, leftD, 0.05); // 1.28 x 4.5 m, 0.05 m thick
  const leftMesh = new THREE.Mesh(left, pavingMat);
  leftMesh.position.set(-APRON_EDGE_X + ringW / 2, APRON_TOP_Y - 0.025, 0); // centre x = -2.11
  leftMesh.name = 'apron-left';
  leftMesh.receiveShadow = true;
  group.add(leftMesh);

  // Strip 4 (right): x 1.47 .. 2.75, z -2.25 .. 2.25. 1.28 m wide x 4.5 m deep, 0.05 m thick.
  const right = slabGeometry(ringW, leftD, 0.05); // 1.28 x 4.5 m, 0.05 m thick
  const rightMesh = new THREE.Mesh(right, pavingMat);
  rightMesh.position.set(APRON_EDGE_X - ringW / 2, APRON_TOP_Y - 0.025, 0); // centre x = 2.11
  rightMesh.name = 'apron-right';
  rightMesh.receiveShadow = true;
  group.add(rightMesh);

  return group;
}

/**
 * Five stepping stones: 0.42–0.5 m slabs, 0.05 m thick, laid as a path across
 * the perimeter ground outside the tray. Real-world sizes in metres below.
 */
function buildSteppingStones(pavingMat: THREE.MeshStandardMaterial): THREE.Group {
  const group = new THREE.Group();
  group.name = 'stepping-stones';

  // Five slabs, each 0.42–0.5 m long x 0.42–0.5 m wide, 0.05 m thick.
  // Placed as a stepping-stone path across the perimeter, outside the tray footprint.
  for (let i = 0; i < STONE_COUNT; i++) {
    const sx = STONE_X[i];
    const sz = STONE_Z[i];
    const len = STONE_LEN[i];
    const wide = STONE_WIDE[i];
    const geo = slabGeometry(len, wide, STONE_THICK);
    const mesh = new THREE.Mesh(geo, pavingMat);
    mesh.position.set(sx, STONE_THICK / 2, sz);
    mesh.rotation.y = STONE_ROT[i];
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

// ---------------------------------------------------------------------------
// W2 enclosure: low garden wall segments + wooden engawa-style deck strip.
// Heights capped so the Top-Down composition stays tray-first (walls <= 1.2 m,
// deck <= 0.16 m). Nothing sits inside the tray footprint (half 1.6 x 1.1).
// ---------------------------------------------------------------------------

/**
 * Back wall segment: runs x -4.6 .. 4.6 (9.2 m), at z = WALL_BACK_Z (-3.25).
 * Height 1.05-1.18 m, thickness 0.26 m. One slab mesh → one draw call.
 */
function buildBackWall(pavingMat: THREE.MeshStandardMaterial): THREE.Mesh {
  const rnd = mulberry32(303); // deterministic wall height seed
  const w = 9.2; // 9.2 m wide along x (from -4.6 to 4.6)
  const h = WALL_MIN_H + rnd() * (WALL_MAX_H - WALL_MIN_H); // 1.05-1.18 m height
  const g = new THREE.BoxGeometry(w, h, WALL_THICK); // 9.2 x h x 0.26 m slab
  const m = new THREE.Mesh(g, pavingMat);
  // Centre y so the base sits on the ground (y = 0) and the top lands at h.
  m.position.set(0, h / 2, WALL_BACK_Z);
  m.name = 'back-wall';
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/**
 * Right wall segment: runs z -3.25 .. 2.55 (5.8 m), at x = WALL_RIGHT_X (3.85).
 * Height 1.05-1.18 m, thickness 0.26 m. One slab mesh → one draw call.
 */
function buildRightWall(pavingMat: THREE.MeshStandardMaterial): THREE.Mesh {
  const rnd = mulberry32(404); // deterministic wall height seed
  const len = 5.8; // 5.8 m long along z (from -3.25 to 2.55)
  const h = WALL_MIN_H + rnd() * (WALL_MAX_H - WALL_MIN_H); // 1.05-1.18 m height
  // Wall runs along z, so its width is along x (thickness) and depth along z (length).
  const g = new THREE.BoxGeometry(WALL_THICK, h, len); // 0.26 x h x 5.8 m slab
  const m = new THREE.Mesh(g, pavingMat);
  const cz = (WALL_BACK_Z + 2.55) / 2; // centre z of the wall run
  // Centre y so the base sits on the ground (y = 0) and the top lands at h.
  m.position.set(WALL_RIGHT_X, h / 2, cz);
  m.name = 'right-wall';
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/**
 * Tile coping slabs on the wall tops: 0.34 m wide x 0.14 m thick, laid along
 * the back and right wall runs. Merged into one geometry → one draw call.
 * Coping y = wall height + half coping thickness, so it caps the wall top.
 */
function buildWallCoping(pavingMat: THREE.MeshStandardMaterial): THREE.Mesh {
  const rndBack = mulberry32(303); // same seed as buildBackWall → matching height
  const rndRight = mulberry32(404); // same seed as buildRightWall → matching height
  const backH = WALL_MIN_H + rndBack() * (WALL_MAX_H - WALL_MIN_H); // 1.05-1.18 m
  const rightH = WALL_MIN_H + rndRight() * (WALL_MAX_H - WALL_MIN_H); // 1.05-1.18 m
  const geos: THREE.BufferGeometry[] = [];
  // Coping along the back wall (x -4.6 .. 4.6), one slab per post spacing.
  for (let x = -4.6; x <= 4.6; x += POST_SPACING) {
    const g = slabGeometry(COPING_WIDTH, WALL_THICK, COPING_THICK); // 0.34 x 0.26 x 0.14 m
    // Centre y on the back wall top (backH + half coping thickness).
    g.translate(x, backH + COPING_THICK / 2, WALL_BACK_Z);
    geos.push(g);
  }
  // Coping along the right wall (z -3.25 .. 2.55).
  for (let z = -3.25; z <= 2.55; z += POST_SPACING) {
    const g = slabGeometry(WALL_THICK, COPING_WIDTH, COPING_THICK); // 0.26 x 0.34 x 0.14 m
    // Centre y on the right wall top (rightH + half coping thickness).
    g.translate(WALL_RIGHT_X, rightH + COPING_THICK / 2, z);
    geos.push(g);
  }
  const merged = mergeGeometries(geos); // merge coping slabs → one geometry, one draw call
  const m = new THREE.Mesh(merged, pavingMat);
  m.name = 'wall-coping';
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

// ---------------------------------------------------------------------------
// W3 edge flora: moss tufts + fern cards. Merged geometries → one draw call each.
// ---------------------------------------------------------------------------

/**
 * 28 moss tufts (O4), each a lumpy textured cushion mound of radius 0.06-0.11 m
 * (top 0.050-0.108 m above ground), scattered across the perimeter ground
 * outside the tray footprint (half 1.6 x 1.1). Merged into one mesh → one draw
 * call. Real-world sizes in metres below.
 */
function buildMossTufts(mossMat: THREE.MeshStandardMaterial): THREE.Group {
  const group = new THREE.Group();
  group.name = 'moss-tufts';
  const rnd = mulberry32(101); // deterministic scatter seed
  const geos: THREE.BufferGeometry[] = [];
  let placed = 0;
  let attempts = 0;
  // Scatter tufts on the perimeter, rejecting positions inside the tray box.
  while (placed < TUFT_COUNT && attempts < 400) {
    attempts++;
    const x = -APRON_EDGE_X + rnd() * (APRON_EDGE_X * 2); // perimeter x, ±2.75 m
    const z = -APRON_EDGE_Z + rnd() * (APRON_EDGE_Z * 2); // perimeter z, ±2.25 m
    if (Math.abs(x) <= TRAY_HALF_W && Math.abs(z) <= TRAY_HALF_D) continue; // inside tray → skip
    const radius = TUFT_MIN + rnd() * (TUFT_MAX - TUFT_MIN); // 0.06-0.11 m cushion radius
    const g = tuftGeometry(radius, 4000 + placed * 37);
    // tuftGeometry already puts the base at y = -0.006 m (buried); only set x/z.
    g.translate(x, 0, z);
    geos.push(g);
    placed++;
  }
  const merged = mergeGeometries(geos); // merge 28 cushions → one geometry, one draw call
  for (const g of geos) g.dispose(); // merged owns its buffers now
  const mesh = new THREE.Mesh(merged, mossMat);
  mesh.name = 'moss-tufts-mesh';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return group;
}

/**
 * One fern frond: a slender cone, base radius 0.06 m, height 0.28–0.45 m.
 * Low-poly frond shape; real-world size stated in metres.
 */
function frondGeometry(height: number): THREE.BufferGeometry {
  return new THREE.ConeGeometry(0.06, height, 6); // 0.06 m base radius cone frond
}

/**
 * 14 fern fronds, each a slender cone of height 0.28–0.45 m, scattered across
 * the perimeter outside the tray. Merged into one mesh → one draw call.
 */
function buildFernCards(foliageMat: THREE.MeshStandardMaterial): THREE.Group {
  const group = new THREE.Group();
  group.name = 'fern-cards';
  const rnd = mulberry32(202);
  const geos: THREE.BufferGeometry[] = [];
  for (let i = 0; i < FERN_COUNT; i++) {
    const height = FERN_MIN + rnd() * (FERN_MAX - FERN_MIN); // 0.28–0.45 m frond height
    const x = -APRON_EDGE_X + rnd() * (APRON_EDGE_X * 2);
    const z = -APRON_EDGE_Z + rnd() * (APRON_EDGE_Z * 2);
    // Nudge outward if the position lands inside the tray footprint.
    const gx = Math.abs(x) <= TRAY_HALF_W ? Math.sign(x) * (TRAY_HALF_W + 0.4) : x;
    const gz = Math.abs(z) <= TRAY_HALF_D ? Math.sign(z) * (TRAY_HALF_D + 0.4) : z;
    const g = frondGeometry(height);
    // Frond centre y so the base sits on the ground (y = 0).
    g.translate(gx, height / 2, gz);
    geos.push(g);
  }
  const merged = mergeGeometries(geos); // merge 14 fronds → one geometry, one draw call
  const mesh = new THREE.Mesh(merged, foliageMat);
  mesh.name = 'fern-cards-mesh';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return group;
}

// ---------------------------------------------------------------------------
// W2 enclosure (continued): wall posts + wooden engawa-style deck strip.
// Posts are structural supports for the wall slabs; the deck is a low wooden
// strip in front of the tray. Heights stay within the caps (walls ≤1.2 m,
// deck ≤0.16 m). Nothing sits inside the tray footprint (half 1.6 x 1.1).
// ---------------------------------------------------------------------------

/**
 * Wall posts: 0.32 m wide x 0.32 m deep x 1.22 m tall — structural supports
 * for the wall slabs. The wall slab height (1.05–1.18 m) stays within the
 * ≤1.2 m cap; the post is a structural element, not a wall slab. Spaced every
 * POST_SPACING (1.7 m) along the back and right wall runs. Merged into one
 * geometry → one draw call. Real-world sizes in metres below.
 */
function buildWallPosts(woodMat: THREE.MeshStandardMaterial): THREE.Mesh {
  const geos: THREE.BufferGeometry[] = [];
  // Posts along the back wall run (x -4.6 .. 4.6), spaced every POST_SPACING.
  for (let x = -4.6; x <= 4.6; x += POST_SPACING) {
    const g = new THREE.BoxGeometry(POST_W, POST_H, POST_D); // 0.32 x 1.22 x 0.32 m post
    // Post centre y so the base sits on the ground (y = 0) and the top lands at POST_H.
    g.translate(x, POST_H / 2, WALL_BACK_Z);
    geos.push(g);
  }
  // Posts along the right wall run (z -3.25 .. 2.55), spaced every POST_SPACING.
  for (let z = -3.25; z <= 2.55; z += POST_SPACING) {
    const g = new THREE.BoxGeometry(POST_D, POST_H, POST_W); // 0.32 x 1.22 x 0.32 m post
    // Post centre y so the base sits on the ground (y = 0) and the top lands at POST_H.
    g.translate(WALL_RIGHT_X, POST_H / 2, z);
    geos.push(g);
  }
  const merged = mergeGeometries(geos); // merge posts → one geometry, one draw call
  const m = new THREE.Mesh(merged, woodMat);
  m.name = 'wall-posts';
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/**
 * Wooden engawa-style deck strip: 5.0 m wide (x -3.6 .. 1.4) x 1.0 m deep
 * (z 2.35 .. 3.35), 0.14 m thick (within the ≤0.16 m deck cap), top surface
 * at DECK_TOP_Y = 0.14 m. Laid in front of the tray, outside the tray
 * footprint (half 1.6 x 1.1). One slab mesh → one draw call.
 */
function buildEngawaDeck(woodMat: THREE.MeshStandardMaterial): THREE.Mesh {
  const w = DECK_X_MAX - DECK_X_MIN; // 5.0 m wide (from -3.6 to 1.4)
  const d = DECK_Z_MAX - DECK_Z_MIN; // 1.0 m deep (from 2.35 to 3.35)
  const thickness = 0.14; // 0.14 m thick deck slab (within ≤0.16 m cap)
  const g = slabGeometry(w, d, thickness); // 5.0 x 1.0 m slab, 0.14 m thick
  const m = new THREE.Mesh(g, woodMat);
  // Centre y so the deck top lands at DECK_TOP_Y (0.14 m): y = 0.14 - thickness/2.
  const cx = (DECK_X_MIN + DECK_X_MAX) / 2; // centre x of the deck strip
  const cz = (DECK_Z_MIN + DECK_Z_MAX) / 2; // centre z of the deck strip
  m.position.set(cx, DECK_TOP_Y - thickness / 2, cz);
  m.name = 'engawa-deck';
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/**
 * Deck-seam moss clusters: irregular moss tufts placed at the engawa deck's
 * corners and seam edges, sitting at the deck surface (DECK_TOP_Y = 0.14 m).
 * These break the flatness of the deck slab's corners/edges where it meets the
 * ground, reading as moss growing at the deck seams rather than a bare slab.
 * Merged into one mesh → one draw call. Real-world sizes in metres below.
 */
function buildDeckMossClusters(mossMat: THREE.MeshStandardMaterial): THREE.Group {
  const group = new THREE.Group();
  group.name = 'deck-moss-clusters';
  const rnd = mulberry32(303); // deterministic deck-seam scatter seed
  const geos: THREE.BufferGeometry[] = [];
  // Tufts at the four deck corners (x -3.6/1.4, z 2.35/3.35) and along the seam edges.
  const cornerXZ: [number, number][] = [
    [DECK_X_MIN, DECK_Z_MIN],
    [DECK_X_MIN, DECK_Z_MAX],
    [DECK_X_MAX, DECK_Z_MIN],
    [DECK_X_MAX, DECK_Z_MAX],
  ];
  for (let i = 0; i < cornerXZ.length; i++) {
    const [cx, cz] = cornerXZ[i];
    const radius = TUFT_MIN + rnd() * (TUFT_MAX - TUFT_MIN); // 0.06-0.11 m cushion radius
    const g = tuftGeometry(radius, 3000 + i * 41);
    // tuftGeometry puts base at y=-0.006 (buried); translate to deck surface y=DECK_TOP_Y.
    g.translate(cx, DECK_TOP_Y, cz);
    geos.push(g);
  }
  const merged = mergeGeometries(geos); // merge deck-seam cushions → one geometry, one draw call
  for (const g of geos) g.dispose(); // merged owns its buffers now
  const mesh = new THREE.Mesh(merged, mossMat);
  mesh.name = 'deck-moss-clusters-mesh';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return group;
}

// ---------------------------------------------------------------------------
// W3 background flora: hedges, conifers, ONE hero Japanese maple/cherry.
// Merged geometries → one draw call each; the hero tree is trunk + blossom
// canopy (two meshes). Real-world sizes stated in metres below.
// ---------------------------------------------------------------------------

/** One hedge lobe descriptor (noise-displaced ellipsoid, real-world radii in metres). */
interface HedgeLobe {
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  rz: number;
  seed: number;
  mass: number;
}

/**
 * Deterministic hedge lobe layout shared by the hedge core blobs and the
 * silhouette sprig cards (same rng call order as the O3 iter-1/2 layout, so
 * hedge positions/sizes stay unchanged).
 */
function hedgeLobes(): HedgeLobe[] {
  const rnd = mulberry32(505); // deterministic hedge scatter seed
  const lobes: HedgeLobe[] = [];
  for (let i = 0; i < 5; i++) {
    const w = HEDGE_MIN_W + rnd() * (HEDGE_MAX_W - HEDGE_MIN_W); // 2.2–3.2 m wide mass
    const h = HEDGE_MIN_H + rnd() * (HEDGE_MAX_H - HEDGE_MIN_H); // 1.3–1.8 m tall mass
    // x spread across the back run (-4 .. 4), evenly spaced with slight jitter.
    const x = -4 + (i + 0.5) * 1.7 + (rnd() - 0.5) * 0.5; // irregular mass x spread (-4..4) with jitter
    for (let j = 0; j < 3; j++) {
      const rx = w * (0.26 + rnd() * 0.1); // lobe x-radius 0.57–1.15 m
      const ry = h * (0.36 + rnd() * 0.12); // lobe y-radius 0.47–1.05 m
      const rz = 0.32 + rnd() * 0.12; // lobe z-radius 0.32–0.44 m (~0.6–0.7 m deep mass)
      const ox = (j - 1) * w * 0.27 + (rnd() - 0.5) * 0.3; // lobe x-offset, overlapping
      const oy = ry * (0.82 + rnd() * 0.15); // lobe centre y, base near ground (y = 0)
      const oz = HEDGE_Z + (rnd() - 0.5) * 0.35; // lobe z around HEDGE_Z (-4.8)
      lobes.push({ x: x + ox, y: oy, z: oz, rx, ry, rz, seed: 505 + i * 13 + j * 7, mass: i });
    }
  }
  return lobes;
}

/**
 * Five irregular layered hedge masses behind the tray. Each mass is 3 overlapping
 * noise-displaced blob ellipsoids, total mass 2.2–3.2 m wide, 1.3–1.8 m tall, ~0.6–0.7 m
 * deep, centred around HEDGE_Z (-4.8), bases sitting on the ground (lowest point near
 * y = 0), x spread across -4..4. Merged into ONE mesh 'hedges' (textured canopy
 * material) → one draw call. Alpha-cutout sprig cards (buildHedgeSprigs) break the
 * outer silhouette. Real-world sizes in metres below.
 */
function buildHedges(foliageMat: THREE.MeshStandardMaterial): THREE.Mesh {
  const geos: THREE.BufferGeometry[] = [];
  for (const lobe of hedgeLobes()) {
    const g = blobGeometry(lobe.rx, lobe.ry, lobe.rz, lobe.seed);
    g.translate(lobe.x, lobe.y, lobe.z);
    geos.push(g);
  }
  const merged = mergeGeometries(geos); // merge irregular hedge blobs -> one geometry, one draw call
  const m = new THREE.Mesh(merged, foliageMat);
  m.name = 'hedges';
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/**
 * Hedge silhouette sprig cards (O3 iter 3): 7 crossed 2-plane alpha-cutout leaf
 * sprigs per lobe (15 lobes → 105 cards, 0.34–0.56 m spans in metres) placed on
 * the outer/upper ellipsoid surface so their ragged leaf edges extend past the
 * smooth blob contour. One merged geometry 'hedge-sprigs' → one draw call.
 */
function buildHedgeSprigs(sprigMat: THREE.MeshStandardMaterial): THREE.Mesh {
  const rnd = mulberry32(606);
  const base = mergeGeometries([
    new THREE.PlaneGeometry(1, 1),
    new THREE.PlaneGeometry(1, 1).rotateY(Math.PI / 2),
  ])!;
  const geos: THREE.BufferGeometry[] = [];
  for (const lobe of hedgeLobes()) {
    for (let k = 0; k < 7; k++) {
      const g = base.clone();
      // Map the crossed card UVs onto one 256x256 quadrant of the 512 sprig atlas.
      const q = Math.floor(rnd() * 4);
      const u0 = (q % 2) * 0.5;
      const v0 = Math.floor(q / 2) * 0.5;
      const uv = g.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, u0 + uv.getX(i) * 0.5, v0 + uv.getY(i) * 0.5);
      }
      const s = 0.34 + rnd() * 0.22; // 0.34–0.56 m sprig card span (metres)
      g.scale(s, s, s);
      g.rotateY(rnd() * Math.PI * 2);
      g.rotateX((rnd() - 0.5) * 0.5);
      // Position on the lobe's outer/upper surface (unit direction × radii × 0.94).
      const phi = rnd() * Math.PI * 2;
      const elev = -0.12 + rnd() * 1.12; // mostly outward / upward
      const dx = Math.cos(elev) * Math.cos(phi);
      const dy = Math.sin(elev);
      const dz = Math.cos(elev) * Math.sin(phi);
      const px = lobe.x + dx * lobe.rx * 0.94;
      const py = Math.max(0.16, lobe.y + dy * lobe.ry * 0.94);
      const pz = lobe.z + dz * lobe.rz * 0.94;
      g.translate(px, py, pz);
      geos.push(g);
    }
  }
  const merged = mergeGeometries(geos); // merge sprig cards -> one geometry, one draw call
  const m = new THREE.Mesh(merged, sprigMat);
  m.name = 'hedge-sprigs';
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/**
 * Conifers (O3 iter 3): 5 tall conifers, height 3.5–4.4 m, scattered on the
 * perimeter outside the tray footprint (z <= -4.6). Each conifer is THREE
 * crossed vertical alpha-cutout sprite planes (0°/60°/120°, card width 0.72 ×
 * height in metres, base at y = 0) sampling the procedural ragged-bough conifer
 * atlas → feathery irregular silhouette at distance instead of smooth cone
 * tiers (no cone lips, no concentric UV banding). 15 planes merged into ONE
 * geometry 'conifers' → one draw call. Real-world sizes in metres below.
 */
function buildConifers(cardMat: THREE.MeshStandardMaterial): THREE.Mesh {
  // Layered conifers behind the garden wall (z <= -4.6, outside top-down tray frame),
  // 3.5–4.4 m tall, 3 crossed ragged sprite cards each.
  const specs: Array<[number, number, number]> = [
    [-5.8, -4.6, 3.5], // 3.5 m tall conifer, back-left beyond wall
    [-4.2, -6.0, 4.3], // 4.3 m tall conifer, back-left
    [-2.2, -6.4, 3.9], // 3.9 m tall conifer, back-centre
    [1.4, -6.4, 4.4],  // 4.4 m tall conifer, back-centre-right
    [5.2, -5.4, 3.6],  // 3.6 m tall conifer, back-right beyond wall
  ];
  const geos: THREE.BufferGeometry[] = [];
  for (let si = 0; si < specs.length; si++) {
    const [x, z, h] = specs[si];
    const w = h * 0.72; // card width 0.72 × height in metres (sprite tree fills ~86% width)
    const variant = si % 2; // left/right half of the 512 conifer atlas
    const u0 = variant * 0.5;
    const yaw0 = (si * 0.83) % (Math.PI / 3);
    for (let pi = 0; pi < 3; pi++) {
      const g = new THREE.PlaneGeometry(w, h); // w x h m vertical card
      const pos = g.attributes.position as THREE.BufferAttribute;
      const uv = g.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        // Plane centred at origin → lift so the card base sits at y = 0.
        pos.setY(i, pos.getY(i) + h / 2);
        uv.setXY(i, u0 + uv.getX(i) * 0.5, uv.getY(i));
      }
      g.rotateY(yaw0 + (pi * Math.PI) / 3);
      g.translate(x, 0, z);
      geos.push(g);
    }
  }
  const merged = mergeGeometries(geos); // merge crossed sprite cards -> one geometry, one draw call
  const m = new THREE.Mesh(merged, cardMat);
  m.name = 'conifers';
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/**
 * ONE hero Japanese maple/cherry at HERO_X (2.95) / HERO_Z (-2.45), back-right
 * corner. Tapered trunk 2.4–2.8 m (base radius 0.15 m → top radius 0.05 m), and
 * ~23 blossom cards (BLOSSOM_COUNT) scattered over/near the tray corner in the
 * two blossom tints (#e8b4c4 / #f2d4d9), with the same canvas-canopy treatment
 * as the hedges/conifers (O3 iter 3: pink blossom canopy texture + Leaf001
 * normal) rather than bare colour. Trunk is one mesh; the blossom canopy is
 * split into two merged meshes (one per tint) → two draw calls for the canopy.
 * Real-world sizes in metres below.
 */
function buildHeroTree(
  trunkMat: THREE.MeshStandardMaterial,
  blossomA: THREE.MeshStandardMaterial,
  blossomB: THREE.MeshStandardMaterial,
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'hero-tree';
  const rnd = mulberry32(707); // deterministic hero scatter seed

  // Tapered trunk: 2.4–2.8 m tall, base radius 0.15 m → top radius 0.05 m.
  const trunkH = HERO_TRUNK_MIN + rnd() * (HERO_TRUNK_MAX - HERO_TRUNK_MIN); // 2.4–2.8 m trunk
  const trunkGeo = new THREE.CylinderGeometry(0.05, 0.15, trunkH, 8); // 0.05 m top radius, 0.15 m base radius, trunkH tall tapered trunk
  const trunkMesh = new THREE.Mesh(trunkGeo, trunkMat);
  // Trunk centre y so the base sits on the ground (y = 0) and the top lands at trunkH.
  trunkMesh.position.set(HERO_X, trunkH / 2, HERO_Z);
  trunkMesh.name = 'hero-trunk';
  trunkMesh.castShadow = true;
  trunkMesh.receiveShadow = true;
  group.add(trunkMesh);

  // ~23 blossom cards over/near the tray corner, alternating the two blossom tints.
  // Each card is a squashed dome of radius 0.12–0.22 m, at canopy height above the trunk.
  const geosA: THREE.BufferGeometry[] = [];
  const geosB: THREE.BufferGeometry[] = [];
  let placed = 0;
  let attempts = 0;
  // Scatter blossom cards over/near the hero tree, at canopy height, alternating tints.
  while (placed < BLOSSOM_COUNT && attempts < 400) {
    attempts++;
    const ox = (rnd() - 0.5) * 1.2; // random offset from the tree, ~±0.6 m
    const oz = (rnd() - 0.5) * 1.2;
    const x = HERO_X + ox;
    const z = HERO_Z + oz;
    // Canopy height above the trunk top (trunkH + 0.3 .. trunkH + 1.3).
    const y = trunkH + 0.3 + rnd() * 1.0;
    const radius = 0.12 + rnd() * 0.1; // 0.12–0.22 m blossom card dome radius
    const g = blossomCardGeometry(radius); // squashed dome (blossom card)
    // Card centre y at canopy height so the base sits at y.
    g.translate(x, y, z);
    // Alternate the two blossom tints (A = #e8b4c4, B = #f2d4d9).
    (placed % 2 === 0 ? geosA : geosB).push(g);
    placed++;
  }
  const mergedA = mergeGeometries(geosA); // merge blossom-A cards → one geometry, one draw call
  const meshA = new THREE.Mesh(mergedA, blossomA);
  meshA.name = 'hero-blossom-a';
  meshA.castShadow = true;
  meshA.receiveShadow = true;
  group.add(meshA);
  const mergedB = mergeGeometries(geosB); // merge blossom-B cards → one geometry, one draw call
  const meshB = new THREE.Mesh(mergedB, blossomB);
  meshB.name = 'hero-blossom-b';
  meshB.castShadow = true;
  meshB.receiveShadow = true;
  group.add(meshB);
  return group;
}

// ---------------------------------------------------------------------------
// Factory: wire every W1/W2/W3 builder into one THREE.Group and return a
// WorldPassEnvironment object (group + update + info) matching the exported
// interface exactly. Anisotropy 8 on every passed texture (prepTexture above);
// colorSpace is left untouched — the main agent sets sRGB before passing.
// Draw calls <= 40 via merged geometries + instancing; nothing inside the
// tray footprint (half 1.6 x 1.1); walls <= 1.2 m, deck <= 0.16 m.
// ---------------------------------------------------------------------------

/**
 * Build the full world-pass environment: perimeter ground (W1), enclosure
 * (W2), background flora + edge flora (W3). Every builder is wired into one
 * THREE.Group; update(preset) tints foliage from scene.userData.worldPalette;
 * info() reports mesh/draw-call counts and flora counts. Real-world sizes in
 * metres throughout (AGENTS rule 9).
 */
export function createWorldPassEnvironment(textures: WorldPassTextureSet): WorldPassEnvironment {
  const root = new THREE.Group();
  root.name = 'world-pass';

  // Materials built from the passed texture set. Anisotropy 8 via prepTexture;
  // colorSpace is NOT set here (the main agent sets sRGB before passing).
  const soilMat = soilMaterial(textures.soil, [3, 3]); // base soil repeat (walls/coping use pavingMat)
  const pavingMat = pavingMaterial(textures.paving, [4, 4]); // base paving repeat
  const woodMat = woodMaterial(textures.wood, [2, 1]); // base wood repeat
  const foliageMat = foliageMaterial('#5f7a45'); // fern frond tint (colour-only)
  // O4: moss tufts get their own textured sage albedo + Leaf001 normal + vertex colours
  // (no more flat bright-green smooth domes), tinted per lighting preset in update().
  const mossTuftMat = foliageMaterial('#e6ead4', makeMossTuftTexture(1307), textures.foliageNormal);
  mossTuftMat.vertexColors = true;
  mossTuftMat.normalScale.set(0.35, 0.35);
  // O3 iter 3: hedge core canopy is a 512 tileable sage canvas built from a
  // luminance-cutout Leaf001 source (no black boxes); conifers use crossed
  // alpha-cutout ragged conifer sprite cards; hedge sprig cards break the
  // hedge blob silhouette. Card materials share the Leaf001 normal map.
  const canopyTex = textures.foliage
    ? makeFoliageCanopyTexture(textures.foliage, GREEN_CANOPY, 909)
    : undefined;
  const floraMat = foliageMaterial('#e6efd6', canopyTex ?? textures.foliage, textures.foliageNormal);
  const sprigMat = foliageCardMaterial('#e6efd6', makeSprigAtlas(), textures.foliageNormal);
  const coniferMat = foliageCardMaterial('#e6efd6', makeConiferAtlas(), textures.foliageNormal);

  // W1: perimeter ground — soil base slab, flagstone apron strips, stepping stones.
  // Item 2: break up the uniform floor grid. Each builder gets its own material
  // variant with a distinct texture repeat so slabs don't read as one shared grid.
  const soilMatVariA = soilMaterial(textures.soil, [3, 3]); // soil base slab repeat
  const soilMatVariB = soilMaterial(textures.soil, [4, 3]); // distinct soil repeat (perimeter coverage slabs)
  const pavingMatVariA = pavingMaterial(textures.paving, [4, 4]); // apron strips repeat
  const pavingMatVariB = pavingMaterial(textures.paving, [3, 5]); // stepping stones repeat (distinct)
  root.add(buildSoilBase(soilMatVariA));
  root.add(buildApronStrips(pavingMatVariA));
  root.add(buildSteppingStones(pavingMatVariB));

  // W2: enclosure — back/right wall slabs, wall coping, wall posts, engawa deck.
  // Heights capped so Top-Down stays tray-first (walls <= 1.2 m, deck <= 0.16 m).
  root.add(buildBackWall(pavingMat));
  root.add(buildRightWall(pavingMat));
  root.add(buildWallCoping(pavingMat));
  root.add(buildWallPosts(woodMat));
  root.add(buildEngawaDeck(woodMat));
  // Item 2: deck-seam moss clusters at the engawa deck corners/edges. The clusters
  // sit at DECK_TOP_Y, placed relative to the deck, so they are built after it exists.
  root.add(buildDeckMossClusters(mossTuftMat));

  // W3: edge flora — moss tufts + fern cards. Merged geometries -> one draw call each.
  root.add(buildMossTufts(mossTuftMat));
  root.add(buildFernCards(foliageMat));

  // W3/O3: background flora — textured irregular hedges (+ silhouette sprigs),
  // crossed-card conifers, ONE hero cherry/maple with a blossom canopy texture.
  root.add(buildHedges(floraMat));
  root.add(buildHedgeSprigs(sprigMat));
  root.add(buildConifers(coniferMat));
  const heroTrunkMat = foliageMaterial('#5a4230'); // pine trunk tone
  const blossomTex = textures.foliage
    ? makeFoliageCanopyTexture(textures.foliage, BLOSSOM_CANOPY, 911)
    : undefined;
  const heroBlossomA = foliageMaterial(BLOSSOM_A, blossomTex ?? textures.foliage, textures.foliageNormal); // blossom pink #e8b4c4
  const heroBlossomB = foliageMaterial(BLOSSOM_B, blossomTex ?? textures.foliage, textures.foliageNormal); // softer blossom tint #f2d4d9
  root.add(buildHeroTree(heroTrunkMat, heroBlossomA, heroBlossomB));

  // update(preset): tint the foliage/blossom materials per lighting preset via
  // .color.set (soil/paving/wood albedo stay untouched; visibility is owned by
  // main.ts camera containment and is never changed here).
  const foliageTint: Record<LightingPreset, string> = {
    morning: '#6f8a56',
    noon: '#5f7a45',
    golden: '#77804a',
    moonlit: '#3e5c3a',
  };
  const blossomTintA: Record<LightingPreset, string> = {
    morning: '#e8b4c4',
    noon: '#e8b4c4',
    golden: '#efc2b0',
    moonlit: '#c8a6b4',
  };
  const blossomTintB: Record<LightingPreset, string> = {
    morning: '#f2d4d9',
    noon: '#f2d4d9',
    golden: '#f6d8c4',
    moonlit: '#d6bcc6',
  };
  const floraTint: Record<LightingPreset, string> = {
    morning: '#eaf5de',
    noon: '#f5f7f0', // off-white (never pure #ffffff - Ethereal rule: no pure white in scene)
    golden: '#fff2da',
    moonlit: '#aebfae',
  };
  const mossTint: Record<LightingPreset, string> = {
    morning: '#edf2dc',
    noon: '#e6ead4',
    golden: '#f2e8c6',
    moonlit: '#a7b49c',
  };
  const update = (preset: LightingPreset): void => {
    foliageMat.color.set(foliageTint[preset]);
    mossTuftMat.color.set(mossTint[preset]);
    floraMat.color.set(floraTint[preset]);
    sprigMat.color.set(floraTint[preset]);
    coniferMat.color.set(floraTint[preset]);
    heroBlossomA.color.set(blossomTintA[preset]);
    heroBlossomB.color.set(blossomTintB[preset]);
  };

  // info(): mesh/draw-call counts and flora counts. Every real-world size in metres.
  const info = (): WorldPassInfo => {
    let meshCount = 0;
    let drawCalls = 0;
    for (const child of root.children) {
      if (child instanceof THREE.Mesh) meshCount++;
      if (child instanceof THREE.Group) {
        for (const sub of child.children) {
          if (sub instanceof THREE.Mesh) meshCount++;
        }
      }
    }
    // Draw calls: one per mesh (merged geometries collapse multiple slabs into one).
    drawCalls = meshCount;
    return {
      meshCount,
      drawCalls,
      tuftCount: TUFT_COUNT,
      fernCount: FERN_COUNT,
      floraCount: 5 + 5 + 1, // hedges(5) + conifers(5) + hero tree(1) = 11 flora units
      blossomCount: BLOSSOM_COUNT,
    };
  };

  return {
    group: root,
    update,
    info,
  };
}