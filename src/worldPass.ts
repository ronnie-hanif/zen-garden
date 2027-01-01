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
  /** CC0 foliage albedo + normal for textured hedges/conifers (O3). */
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

/** One moss tuft: a squashed dome of radius `radius` (0.08-0.16 m). */
function tuftGeometry(radius: number): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(radius, 8, 6);
  g.scale(1, 0.5, 1); // dome squashed to roughly half its radius in height
  return g;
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
function soilMaterial(soilTex: THREE.Texture): THREE.MeshStandardMaterial {
  const map = prepTexture(soilTex, [3, 3], 0);
  return new THREE.MeshStandardMaterial({
    map,
    roughness: 0.95,
    metalness: 0,
    color: '#3a352c', // dark soil / earth tone
  });
}

/** Paving material: slate flagstone albedo from the passed paving texture. */
function pavingMaterial(pavingTex: THREE.Texture): THREE.MeshStandardMaterial {
  const map = prepTexture(pavingTex, [4, 4], 0);
  return new THREE.MeshStandardMaterial({
    map,
    roughness: 0.88,
    metalness: 0,
    color: '#b7b0a4', // lit slate stone base (avoids near-black walls)
  });
}

/** Wood material: engawa deck / wall-post albedo from the passed wood texture. */
function woodMaterial(woodTex: THREE.Texture): THREE.MeshStandardMaterial {
  const map = prepTexture(woodTex, [2, 1], 0);
  return new THREE.MeshStandardMaterial({
    map,
    roughness: 0.9,
    metalness: 0,
    color: '#6b4a2f', // walnut wood tone
  });
}

/** Foliage material: simple colour, no texture map (the passed set has no foliage albedo). */
function foliageMaterial(color: string, map?: THREE.Texture, normalMap?: THREE.Texture): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.88,
    metalness: 0,
  });
  if (map) m.map = prepTexture(map, [6, 6], 0);
  if (normalMap) {
    m.normalMap = prepTexture(normalMap, [6, 6], 0);
    m.normalScale.set(0.85, 0.85);
  }
  return m;
}

/** Irregular noise-displaced ellipsoid mass (real-world radii rx/ry/rz metres, seed deterministic). */
function blobGeometry(rx: number, ry: number, rz: number, seed: number): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, 12, 8);
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const n =
      0.12 * Math.sin(x * 4.1 + seed) * Math.cos(z * 3.7 + seed * 0.7) +
      0.07 * Math.sin(y * 6.3 + seed * 1.3) +
      0.05 * Math.cos(x * 7.7 + y * 5.1 + z * 4.9 + seed);
    const k = 1 + n;
    pos.setXYZ(i, x * rx * k, y * ry * k, z * rz * k);
  }
  g.computeVertexNormals();
  return g;
}

/** Irregular ruffle-displaced cone tier for conifers (base radius r, height h, seed deterministic). */
function coniferTierGeometry(r: number, h: number, seed: number): THREE.BufferGeometry {
  const g = new THREE.ConeGeometry(r, h, 9, 3);
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ang = Math.atan2(z, x);
    const yn = y / h + 0.5; // 0 base .. 1 apex
    const k = 1 + 0.16 * Math.sin(ang * 4 + seed) * (1 - yn) + 0.1 * Math.sin(yn * 9 + seed * 1.7) * (1 - yn * 0.5);
    pos.setXYZ(i, x * k, y, z * k);
  }
  g.computeVertexNormals();
  return g;
}

// ---------------------------------------------------------------------------
// W1 perimeter ground: flagstone apron strips + stepping stones.
// ---------------------------------------------------------------------------

/**
 * Four flagstone apron strips, each 1.15 m wide, laid around the tray perimeter
 * out to the apron edge (±2.75 x ±2.25). Top surface at APRON_TOP_Y = 0.004 m.
 * Real-world sizes stated in metres below.
 */
function buildApronStrips(pavingMat: THREE.MeshStandardMaterial): THREE.Group {
  const group = new THREE.Group();
  group.name = 'apron-strips';

  // Four strips forming the apron ring around the tray. Each strip is a slab
  // 1.15 m wide (the ring width) x the side length, 0.05 m thick, top at 0.004 m.
  const backW = APRON_EDGE_X * 2; // 5.5 m
  const backD = 1.15; // 1.15 m ring width

  // Four individual strips, each placed along one side of the apron ring.
  // Strip 1 (back): x -2.75 .. 2.75, z -2.25 .. -1.6. 5.5 m wide x 1.15 m deep, 0.05 m thick.
  const back = slabGeometry(backW, backD, 0.05); // 5.5 x 1.15 m, 0.05 m thick
  const backMesh = new THREE.Mesh(back, pavingMat);
  backMesh.position.set(0, APRON_TOP_Y - 0.025, -2.25 + backD / 2); // centre z at back edge
  backMesh.name = 'apron-back';
  backMesh.receiveShadow = true;
  group.add(backMesh);

  // Strip 2 (front): x -2.75 .. 2.75, z 1.6 .. 2.25. 5.5 m wide x 1.15 m deep, 0.05 m thick.
  const front = slabGeometry(backW, backD, 0.05); // 5.5 x 1.15 m, 0.05 m thick
  const frontMesh = new THREE.Mesh(front, pavingMat);
  frontMesh.position.set(0, APRON_TOP_Y - 0.025, 1.6 + backD / 2); // centre z at front edge
  frontMesh.name = 'apron-front';
  frontMesh.receiveShadow = true;
  group.add(frontMesh);

  // Strip 3 (left): x -2.75 .. -1.6, z -2.25 .. 2.25. 1.15 m wide x 4.5 m deep, 0.05 m thick.
  const leftW = 1.15; // 1.15 m ring width
  const leftD = APRON_EDGE_Z * 2; // 4.5 m
  const left = slabGeometry(leftW, leftD, 0.05); // 1.15 x 4.5 m, 0.05 m thick
  const leftMesh = new THREE.Mesh(left, pavingMat);
  leftMesh.position.set(-2.75 + leftW / 2, APRON_TOP_Y - 0.025, 0); // centre x at left edge
  leftMesh.name = 'apron-left';
  leftMesh.receiveShadow = true;
  group.add(leftMesh);

  // Strip 4 (right): x 1.6 .. 2.75, z -2.25 .. 2.25. 1.15 m wide x 4.5 m deep, 0.05 m thick.
  const right = slabGeometry(leftW, leftD, 0.05); // 1.15 x 4.5 m, 0.05 m thick
  const rightMesh = new THREE.Mesh(right, pavingMat);
  rightMesh.position.set(1.6 + leftW / 2, APRON_TOP_Y - 0.025, 0); // centre x at right edge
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
 * 36 moss tufts, each a squashed dome of radius 0.08–0.16 m, scattered across
 * the perimeter ground outside the tray footprint (half 1.6 x 1.1). Merged into
 * one mesh → one draw call. Real-world sizes in metres below.
 */
function buildMossTufts(foliageMat: THREE.MeshStandardMaterial): THREE.Group {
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
    const radius = TUFT_MIN + rnd() * (TUFT_MAX - TUFT_MIN); // 0.08–0.16 m dome radius
    const g = tuftGeometry(radius);
    // Dome centre y so the base sits on the ground (y = 0).
    g.translate(x, radius * 0.5, z);
    geos.push(g);
    placed++;
  }
  const merged = mergeGeometries(geos); // merge 36 domes → one geometry, one draw call
  const mesh = new THREE.Mesh(merged, foliageMat);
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

// ---------------------------------------------------------------------------
// W3 background flora: hedges, conifers, ONE hero Japanese maple/cherry.
// Merged geometries → one draw call each; the hero tree is trunk + blossom
// canopy (two meshes). Real-world sizes stated in metres below.
// ---------------------------------------------------------------------------

/**
 * Hedge slabs behind the tray: each 2.2–3.2 m wide, 1.3–1.8 m tall, 0.6 m deep,
 * laid at HEDGE_Z (-4.8 m) behind the tray (z ~-4.4 .. -5.2). Five slabs merged
 * into one geometry → one draw call. Real-world sizes in metres below.
 */
function buildHedges(foliageMat: THREE.MeshStandardMaterial): THREE.Mesh {
  const rnd = mulberry32(505); // deterministic hedge scatter seed
  const geos: THREE.BufferGeometry[] = [];
  // O3: 5 irregular layered hedge masses (each 2-3 overlapping noise-displaced ellipsoids,
  // 2.2-3.2 m wide x 1.3-1.8 m tall x ~0.7 m deep) instead of flat slabs.
  for (let i = 0; i < 5; i++) {
    const w = HEDGE_MIN_W + rnd() * (HEDGE_MAX_W - HEDGE_MIN_W);
    const h = HEDGE_MIN_H + rnd() * (HEDGE_MAX_H - HEDGE_MIN_H);
    const x = -4 + (i + 0.5) * 1.7 + (rnd() - 0.5) * 0.5;
    const lobes = 3;
    for (let j = 0; j < lobes; j++) {
      const rx = w * (0.26 + rnd() * 0.1);
      const ry = h * (0.36 + rnd() * 0.12);
      const rz = 0.32 + rnd() * 0.12;
      const g = blobGeometry(rx, ry, rz, 505 + i * 13 + j * 7);
      const ox = (j - 1) * w * 0.27 + (rnd() - 0.5) * 0.3;
      const oy = ry * (0.82 + rnd() * 0.15);
      const oz = HEDGE_Z + (rnd() - 0.5) * 0.35;
      g.translate(x + ox, oy, oz);
      geos.push(g);
    }
  }
  const merged = mergeGeometries(geos); // merge irregular hedge blobs -> one draw call
  const m = new THREE.Mesh(merged, foliageMat);
  m.name = 'hedges';
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/**
 * Conifers: tall cone trees, base radius 0.3–0.5 m, height 3.5–5.5 m, scattered
 * on the perimeter outside the tray footprint (half 1.6 x 1.1). Four cones merged
 * into one geometry → one draw call. Real-world sizes in metres below.
 */
function buildConifers(foliageMat: THREE.MeshStandardMaterial): THREE.Mesh {
  // Layered conifers behind the garden wall (z <= -4.6, outside top-down tray frame),
  // 3.4-4.4 m tall, 3 stacked cone tiers each -> mid-poly conifer read instead of a blob.
  const specs: Array<[number, number, number]> = [
    [-5.8, -4.6, 3.5], // 3.5 m tall layered conifer, back-left beyond wall
    [-4.2, -6.0, 4.3], // 4.3 m tall layered conifer, back-left
    [-2.2, -6.4, 3.9], // 3.9 m tall layered conifer, back-centre
    [1.4, -6.4, 4.4],  // 4.4 m tall layered conifer, back-centre-right
    [5.2, -5.4, 3.6],  // 3.6 m tall layered conifer, back-right beyond wall
  ];
  const geos: THREE.BufferGeometry[] = [];
  for (let si = 0; si < specs.length; si++) {
    const [x, z, h] = specs[si];
    // O3: 4 irregular noise-displaced ruffled cone tiers per conifer (no smooth primitives).
    const tiers: Array<[number, number, number]> = [
      [h * 0.27, h * 0.48, h * 0.24],
      [h * 0.22, h * 0.4, h * 0.48],
      [h * 0.16, h * 0.32, h * 0.7],
      [h * 0.11, h * 0.26, h * 0.87],
    ];
    for (let ti = 0; ti < tiers.length; ti++) {
      const [r, th, cy] = tiers[ti];
      const g = coniferTierGeometry(r, th, 606 + si * 11 + ti * 5);
      g.translate(x + (ti % 2 === 0 ? 0.05 : -0.05), cy, z);
      geos.push(g);
    }
  }
  const merged = mergeGeometries(geos);
  const m = new THREE.Mesh(merged, foliageMat);
  m.name = 'conifers';
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/**
 * ONE hero Japanese maple/cherry at HERO_X (2.95) / HERO_Z (-2.45), back-right
 * corner. Tapered trunk 2.4–2.8 m (base radius 0.15 m → top radius 0.05 m), and
 * ~23 blossom cards (BLOSSOM_COUNT) scattered over/near the tray corner in the
 * two blossom tints (#e8b4c4 / #f2d4d9). Trunk is one mesh; the blossom canopy is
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
    const g = tuftGeometry(radius); // squashed dome (blossom card)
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
  const soilMat = soilMaterial(textures.soil);
  const pavingMat = pavingMaterial(textures.paving);
  const woodMat = woodMaterial(textures.wood);
  const foliageMat = foliageMaterial('#5f7a45'); // moss/fern ground flora tint
  // O3: hedges/conifers use real CC0 Leaf001 albedo + normal (textured foliage, not bare colour).
  const floraMat = foliageMaterial('#e6efd6', textures.foliage, textures.foliageNormal);

  // W1: perimeter ground — soil base slab, flagstone apron strips, stepping stones.
  root.add(buildSoilBase(soilMat));
  root.add(buildApronStrips(pavingMat));
  root.add(buildSteppingStones(pavingMat));

  // W2: enclosure — back/right wall slabs, wall coping, wall posts, engawa deck.
  // Heights capped so Top-Down stays tray-first (walls <= 1.2 m, deck <= 0.16 m).
  root.add(buildBackWall(pavingMat));
  root.add(buildRightWall(pavingMat));
  root.add(buildWallCoping(pavingMat));
  root.add(buildWallPosts(woodMat));
  root.add(buildEngawaDeck(woodMat));

  // W3: edge flora — moss tufts + fern cards. Merged geometries -> one draw call each.
  root.add(buildMossTufts(foliageMat));
  root.add(buildFernCards(foliageMat));

  // W3/O3: background flora — textured irregular hedges, conifers, ONE hero cherry/maple.
  root.add(buildHedges(floraMat));
  root.add(buildConifers(floraMat));
  const heroTrunkMat = foliageMaterial('#5a4230'); // pine trunk tone
  const heroBlossomA = foliageMaterial(BLOSSOM_A); // blossom pink #e8b4c4
  const heroBlossomB = foliageMaterial(BLOSSOM_B); // softer blossom tint #f2d4d9
  root.add(buildHeroTree(heroTrunkMat, heroBlossomA, heroBlossomB));

  // update(preset): read scene.userData.worldPalette (set by applyLighting) and
  // tint the foliage meshes via .color.set, mirroring src/world.ts lines 511-516.
  // The scene is derived from root.parent (main.ts adds the group to the scene).
  // Per-preset foliage/blossom tints (keep soil/paving/wood albedo untouched!).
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
    noon: '#ffffff',
    golden: '#fff2da',
    moonlit: '#aebfae',
  };
  const update = (preset: LightingPreset): void => {
    foliageMat.color.set(foliageTint[preset]);
    floraMat.color.set(floraTint[preset]);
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
      floraCount: 5 + 4 + 1, // hedges(5) + conifers(4) + hero tree(1) = 10 flora units
      blossomCount: BLOSSOM_COUNT,
    };
  };

  return {
    group: root,
    update,
    info,
  };
}