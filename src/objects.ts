import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  createBambooTextures,
  createContactShadowTexture,
  createMossAlphaTexture,
  createMossTextures,
  createSoftGlowTexture,
  createStoneTextures,
  createWaterNormalTexture,
  createWoodTextures,
  mulberry32,
} from './procedural';

/** Plain data for a placed object (saved verbatim in gardens). */
export interface PlacedObject {
  id: string;
  type: string;
  x: number;
  z: number;
  rotationY: number;
  scale: number;
}

export type ObjectCategory = 'rocks' | 'stone' | 'plants' | 'structures';

export interface ObjectDef {
  id: string;
  label: string;
  /** Factory returning a fresh procedural Group, origin at base y=0, scale 1.0 dimensions per art spec. */
  create: () => THREE.Group;
  defaultScale: number;
  minScale: number;
  maxScale: number;
  category: ObjectCategory;
  /** Human-readable size for the library card. */
  sizeLabel: string;
  /** Collision / tray-bounds radius in metres at scale 1.0. */
  footprint: number;
  /** Sand basin stamp strength (0 = none, 1 = full rock weight). */
  depression: number;
  /** Inline SVG swatch icon. */
  icon: string;
}

interface Materials {
  stoneA: THREE.MeshStandardMaterial;
  stoneB: THREE.MeshStandardMaterial;
  stoneDark: THREE.MeshStandardMaterial;
  stoneRoof: THREE.MeshStandardMaterial;
  stoneBasin: THREE.MeshStandardMaterial;
  moss: THREE.MeshStandardMaterial;
  /** Dense 3D moss clumps creeping over rock tops (separate from flat moss patches). */
  rockMoss: THREE.MeshStandardMaterial;
  /** Soft warm-dark contact-shadow plane under moss cushions. */
  mossContact: THREE.MeshBasicMaterial;
  foliage: THREE.MeshStandardMaterial;
  needle: THREE.MeshStandardMaterial;
  trunk: THREE.MeshStandardMaterial;
  wood: THREE.MeshStandardMaterial;
  woodDark: THREE.MeshStandardMaterial;
  woodPlank: THREE.MeshStandardMaterial;
  bamboo: THREE.MeshStandardMaterial;
  bambooCut: THREE.MeshStandardMaterial;
  cord: THREE.MeshStandardMaterial;
  water: THREE.MeshPhysicalMaterial;
  lantern: THREE.MeshStandardMaterial;
  /** Additive halo sprite around the lantern windows (faked highlight bloom). */
  lanternHalo: THREE.SpriteMaterial;
  /** Nine distinct rock materials (one per shape/size) sharing the stone texture sets. */
  rocks: Record<string, THREE.MeshStandardMaterial>;
}

let materialsCache: Materials | null = null;

function stoneMaterial(seed: number, mossy: number, side: THREE.Side = THREE.FrontSide): THREE.MeshStandardMaterial {
  const tex = createStoneTextures(seed, mossy);
  return new THREE.MeshStandardMaterial({
    map: tex.map,
    normalMap: tex.normalMap,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughnessMap: tex.roughnessMap,
    roughness: 1,
    metalness: 0,
    side,
  });
}

function getMaterials(): Materials {
  if (materialsCache) return materialsCache;

  const mossTex = createMossTextures(11);
  const mossAlpha = createMossAlphaTexture(11);
  const woodTex = createWoodTextures(23);
  const bambooTex = createBambooTextures(41);

  const rotateTex = <T extends THREE.Texture>(tex: T, rotation: number, repeatX = 1, repeatY = 1.2): T => {
    const c = tex.clone();
    c.center.set(0.5, 0.5);
    c.rotation = rotation;
    c.repeat.set(repeatX, repeatY);
    c.needsUpdate = true;
    return c;
  };

  const woodMap = woodTex.map.clone();
  woodMap.repeat.set(1.6, 1.3);
  woodMap.needsUpdate = true;
  const woodNormal = woodTex.normalMap.clone();
  woodNormal.repeat.set(1.6, 1.3);
  woodNormal.needsUpdate = true;
  const woodRough = woodTex.roughnessMap.clone();
  woodRough.repeat.set(1.6, 1.3);
  woodRough.needsUpdate = true;

  // T2 moss asset set: ambientCG Moss002 1K PBR (CC0, CREDITS.md) loaded locally from
  // public/textures/moss (copied into dist). Applied to the moss-patch cushion/satellite
  // material AND the rock-moss-mat / clump material ONLY; foliage keeps its procedural
  // mossTex maps (out of T2 scope). Repeat 2.4x, aniso 8 so the grain reads at ~0.3 m.
  const mossTexLoader = new THREE.TextureLoader();
  const mossAlbedo = mossTexLoader.load('./textures/moss/moss002_color.jpg');
  mossAlbedo.colorSpace = THREE.SRGBColorSpace;
  const mossNormal = mossTexLoader.load('./textures/moss/moss002_normal.jpg');
  const mossRoughness = mossTexLoader.load('./textures/moss/moss002_roughness.jpg');
  for (const tex of [mossAlbedo, mossNormal, mossRoughness]) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(2.4, 2.4);
    tex.anisotropy = 8;
    tex.needsUpdate = true;
  }

  const water = new THREE.MeshPhysicalMaterial({
    color: '#7fa8b8',
    roughness: 0.06,
    metalness: 0,
    transparent: true,
    opacity: 0.86,
    clearcoat: 1,
    clearcoatRoughness: 0.05,
    reflectivity: 0.4,
    normalMap: createWaterNormalTexture(),
    normalScale: new THREE.Vector2(0.5, 0.5),
  });

  const lantern = new THREE.MeshStandardMaterial({
    color: '#f4d79c',
    emissive: '#ffb257',
    emissiveIntensity: 0.35,
    roughness: 0.6,
    metalness: 0,
  });

  const mats: Materials = {
    stoneA: stoneMaterial(3, 0.2),
    stoneB: stoneMaterial(17, 0.34),
    stoneDark: stoneMaterial(29, 0.28),
    stoneRoof: stoneMaterial(3, 0.3, THREE.DoubleSide),
    stoneBasin: stoneMaterial(17, 0.32, THREE.DoubleSide),
    moss: new THREE.MeshStandardMaterial({
      map: mossAlbedo,
      normalMap: mossNormal,
      normalScale: new THREE.Vector2(1.9, 1.9),
      roughnessMap: mossRoughness,
      roughness: 1.0,
      metalness: 0,
      // Two-tone green comes from geometry vertex colours; alphaMap + alphaTest gives the
      // torn, irregular fringe (muted sage/olive palette per the Ethereal direction).
      // Moss002 CC0 albedo is a bright green; the warm-cream tint desaturates it into the
      // darker ART SPEC moss family (#5f7a45-#74905a).
      color: '#d6ceb4',
      vertexColors: true,
      alphaMap: mossAlpha,
      alphaTest: 0.38,
      side: THREE.DoubleSide,
    }),
    rockMoss: new THREE.MeshStandardMaterial({
      map: mossAlbedo,
      normalMap: mossNormal,
      normalScale: new THREE.Vector2(1.8, 1.8),
      roughnessMap: mossRoughness,
      roughness: 1.0,
      metalness: 0,
      color: '#c9c3aa',
    }),
    mossContact: new THREE.MeshBasicMaterial({
      map: createContactShadowTexture(),
      transparent: true,
      depthWrite: false,
      opacity: 1.0,
      toneMapped: true,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    }),
    foliage: new THREE.MeshStandardMaterial({
      map: mossTex.map,
      normalMap: mossTex.normalMap,
      normalScale: new THREE.Vector2(1.55, 1.55),
      roughnessMap: mossTex.roughnessMap,
      roughness: 1,
      metalness: 0,
      color: '#8ea28a',
    }),
    needle: new THREE.MeshStandardMaterial({ color: '#45633e', roughness: 0.92, metalness: 0 }),
    trunk: new THREE.MeshStandardMaterial({
      color: '#5a4230',
      roughness: 0.9,
      metalness: 0,
      normalMap: woodNormal,
      normalScale: new THREE.Vector2(0.7, 0.7),
    }),
    wood: new THREE.MeshStandardMaterial({
      map: woodMap,
      normalMap: woodNormal,
      normalScale: new THREE.Vector2(0.6, 0.6),
      roughnessMap: woodRough,
      roughness: 1,
      metalness: 0,
    }),
    woodDark: new THREE.MeshStandardMaterial({
      map: woodMap,
      normalMap: woodNormal,
      normalScale: new THREE.Vector2(0.6, 0.6),
      roughnessMap: woodRough,
      roughness: 1,
      metalness: 0,
      color: '#b39f8c',
    }),
    woodPlank: new THREE.MeshStandardMaterial({
      map: rotateTex(woodTex.map, Math.PI / 2, 1.2, 1.4),
      normalMap: rotateTex(woodTex.normalMap, Math.PI / 2, 1.2, 1.4),
      normalScale: new THREE.Vector2(0.6, 0.6),
      roughnessMap: rotateTex(woodTex.roughnessMap, Math.PI / 2, 1.2, 1.4),
      roughness: 1,
      metalness: 0,
      color: '#d8c4b0',
    }),
    bamboo: new THREE.MeshStandardMaterial({
      map: bambooTex.map,
      normalMap: bambooTex.normalMap,
      normalScale: new THREE.Vector2(0.9, 0.9),
      roughnessMap: bambooTex.roughnessMap,
      roughness: 1,
      metalness: 0,
    }),
    bambooCut: new THREE.MeshStandardMaterial({
      map: bambooTex.map,
      normalMap: bambooTex.normalMap,
      normalScale: new THREE.Vector2(0.9, 0.9),
      roughnessMap: bambooTex.roughnessMap,
      roughness: 1,
      metalness: 0,
      color: '#d9c7a2',
    }),
    cord: new THREE.MeshStandardMaterial({ color: '#352a20', roughness: 0.95, metalness: 0 }),
    water,
    lantern,
    // Soft additive halo ~0.44 m across (sprite plane scale) centred on the 0.108 m light chamber.
    lanternHalo: new THREE.SpriteMaterial({
      map: createSoftGlowTexture(),
      color: '#ffcf9a',
      transparent: true,
      opacity: 0.4,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    }),
    rocks: {},
  };

  // T1 rock asset set: ambientCG Rock058 1K PBR (CC0 1.0, CREDITS.md) loaded locally from
  // public/textures/rock (copied into dist). Applied to the 9 rock materials ONLY; basin,
  // lantern, stepping stones and all other objects keep their procedural materials.
  const rockTexLoader = new THREE.TextureLoader();
  // P2 restored T1/T4 balance: keep T4 grey albedo (derived CC0 Rock058 tone,
  // 50% desaturated toward #6f7276-#8a8d90), re-enable the CC0 Rock058 roughness
  // map blended with 0.84 scalar, and lift normalScale to 0.60 (~0.7 × T1's 0.85)
  // so rocks regain the T1-winning depth/shadow shading without wet specular patches.
  // Roughness is linear data — no SRGB colorSpace.
  const rockAlbedo = rockTexLoader.load('./textures/rock/rock058_grey.jpg');
  rockAlbedo.colorSpace = THREE.SRGBColorSpace;
  const rockNormal = rockTexLoader.load('./textures/rock/rock058_normal.jpg');
  const rockRoughness = rockTexLoader.load('./textures/rock/rock058_roughness.jpg');
  for (const tex of [rockAlbedo, rockNormal, rockRoughness]) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1.6, 1.6);
    tex.anisotropy = 8;
    tex.needsUpdate = true;
  }

  // Per-rock material variation: each of the 9 rocks clones a stone material with its own
  // hue multiplier, roughness scalar and normal strength, so no two rocks share a flat look.
  // (Rock058 asset maps are shared; geometry adds per-vertex tint + moss patches on top.)
  const rockSpecs: Array<[string, THREE.MeshStandardMaterial, string, number, number]> = [
    ['round-small', mats.stoneA, '#f2e8d8', 0.96, 1.36],
    ['round-medium', mats.stoneB, '#dde8df', 1.03, 1.46],
    ['round-large', mats.stoneDark, '#d9d5cb', 0.93, 1.5],
    ['flat-small', mats.stoneDark, '#f0e2d2', 1.0, 1.4],
    ['flat-medium', mats.stoneA, '#dadfd9', 0.95, 1.5],
    ['flat-large', mats.stoneB, '#d3ded6', 1.05, 1.42],
    ['jagged-small', mats.stoneB, '#f3e6d6', 0.97, 1.55],
    ['jagged-medium', mats.stoneA, '#d9dce0', 1.02, 1.46],
    ['jagged-large', mats.stoneDark, '#e4dcd0', 0.92, 1.52],
  ];
  const neutralTint = new THREE.Color('#efede6');
  for (const [key, base, color, , normalStrength] of rockSpecs) {
    const m = base.clone();
    m.color.set(color).lerp(neutralTint, 0.6);
    m.map = rockAlbedo;
    m.normalMap = rockNormal;
    m.roughnessMap = rockRoughness;
    m.roughness = 0.84;
    m.normalScale.set(normalStrength * 0.6, normalStrength * 0.6);
    m.vertexColors = true;
    mats.rocks[key] = m;
  }

  materialsCache = mats;
  return mats;
}

/** Updates every stone lantern window's warm glow (driven by the active lighting preset). */
export function setLanternGlow(level: number): void {
  const mats = getMaterials();
  mats.lantern.emissiveIntensity = 0.25 + level * 1.25;
  // Halo stays gentle by day and blooms warmly under Golden Hour / Moonlit.
  mats.lanternHalo.opacity = 0.16 + level * 0.44;
}

function mesh(geo: THREE.BufferGeometry, mat: THREE.Material, name: string, cast = true): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.name = name;
  m.castShadow = cast;
  m.receiveShadow = true;
  return m;
}

function finalizeGroup(group: THREE.Group): THREE.Group {
  group.updateMatrixWorld(true);
  return group;
}

export interface GroupBounds {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  w: number;
  h: number;
  d: number;
  /** Highest point above the group origin (y = 0). */
  top: number;
}

/**
 * Exact world-space vertex bounds for a procedural group, including instanced
 * needles/pebbles. Unlike Box3.setFromObject this transforms every vertex (not
 * local AABBs), so rotated planks and rocks report truthful dimensions.
 */
export function measureGroupBounds(root: THREE.Object3D): GroupBounds {
  root.updateMatrixWorld(true);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const inst = (o as THREE.InstancedMesh).isInstancedMesh ? (o as THREE.InstancedMesh) : null;
    const p = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (!p) return;
    const e = mesh.matrixWorld.elements;
    const instArr = inst ? (inst.instanceMatrix.array as ArrayLike<number>) : null;
    const count = inst ? inst.count : 1;
    const m = new Float32Array(16);
    for (let k = 0; k < count; k++) {
      let mm: ArrayLike<number> = e;
      if (instArr) {
        const oI = k * 16;
        for (let r = 0; r < 4; r++) {
          for (let c = 0; c < 4; c++) {
            m[c * 4 + r] =
              e[0 * 4 + r] * instArr[oI + c * 4 + 0] +
              e[1 * 4 + r] * instArr[oI + c * 4 + 1] +
              e[2 * 4 + r] * instArr[oI + c * 4 + 2] +
              e[3 * 4 + r] * instArr[oI + c * 4 + 3];
          }
        }
        mm = m;
      }
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i);
        const y = p.getY(i);
        const z = p.getZ(i);
        const wx = mm[0] * x + mm[4] * y + mm[8] * z + mm[12];
        const wy = mm[1] * x + mm[5] * y + mm[9] * z + mm[13];
        const wz = mm[2] * x + mm[6] * y + mm[10] * z + mm[14];
        if (wx < min[0]) min[0] = wx;
        if (wy < min[1]) min[1] = wy;
        if (wz < min[2]) min[2] = wz;
        if (wx > max[0]) max[0] = wx;
        if (wy > max[1]) max[1] = wy;
        if (wz > max[2]) max[2] = wz;
      }
    }
  });
  return {
    minX: min[0],
    minY: min[1],
    minZ: min[2],
    maxX: max[0],
    maxY: max[1],
    maxZ: max[2],
    w: max[0] - min[0],
    h: max[1] - min[1],
    d: max[2] - min[2],
    top: max[1],
  };
}

function icon(paths: string): string {
  return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

const TAU = Math.PI * 2;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// ───────────────────────────── Rocks ─────────────────────────────

type RockShape = 'round' | 'flat' | 'jagged';

/** Smooth deterministic 3D pseudo-noise used to deform rock meshes. */
function rockNoise(x: number, y: number, z: number, seed: number): number {
  return (
    Math.sin(x * 2.3 + seed * 0.7 + Math.sin(y * 1.9 + seed)) * 0.45 +
    Math.sin(y * 3.1 - z * 2.4 + seed * 1.3 + 1.7) * 0.3 +
    Math.sin(z * 4.7 + x * 1.7 + seed * 0.4 + 0.5) * 0.25
  );
}

/**
 * Multi-octave ridged noise for smooth boulder displacement (round/flat).
 * Uses rockNoise at five frequencies (broad/mid/fine/micro/ridged-crease) plus
 * a ridged central crease term. Amplitude envelope is ±0.322 unit radii
 * (0.322 = sum of absolute weights: 0.18 + 0.10 + 0.018 + 0.012 + 0.012).
 * On the 0.55 m boulder (nominal x-radius 0.275 m) the envelope is ±0.0886 m
 * before normalization. Flat boulders reuse the same function with the existing
 * gentler factor (* 0.85).
 */
function rockLayeredNoise(x: number, y: number, z: number, seed: number): number {
  const broad = rockNoise(x, y, z, seed); // freq 1.0
  const mid = rockNoise(x * 2.1, y * 2.1, z * 2.1, seed + 4); // freq 2.1
  const fine = rockNoise(x * 4.4, y * 4.4, z * 4.4, seed + 9); // freq 4.4
  const micro = rockNoise(x * 8.7, y * 8.7, z * 8.7, seed + 17); // freq 8.7
  const crease = 1 - 2 * Math.abs(rockNoise(x * 3.1, y * 3.1, z * 3.1, seed + 12)); // ridged central crease, freq 3.1
  // Amplitude envelope: 0.18 + 0.10 + 0.018 + 0.012 + 0.012 = 0.322 (±0.322 unit radii)
  return 0.18 * broad + 0.10 * mid + 0.018 * fine + 0.012 * micro + 0.012 * crease;
}

interface RockLook {
  seed: number;
  /** 0..1 how much integrated moss grows on the upper faces (patchy, procedural). */
  moss: number;
  warm: [number, number, number];
  cool: [number, number, number];
}

// Per-rock seeds, moss coverage and warm/cool tint pairs — every boulder is unique.
const ROCK_LOOKS: Record<string, RockLook> = {
  'round-small': { seed: 2.3, moss: 0.42, warm: [1.03, 0.97, 0.89], cool: [0.9, 0.93, 0.96] },
  'round-medium': { seed: 5.1, moss: 0.68, warm: [1.0, 0.97, 0.9], cool: [0.87, 0.93, 0.9] },
  'round-large': { seed: 8.4, moss: 0.92, warm: [0.98, 0.96, 0.9], cool: [0.85, 0.91, 0.84] },
  'flat-small': { seed: 11.2, moss: 0.36, warm: [1.03, 0.95, 0.86], cool: [0.9, 0.91, 0.94] },
  'flat-medium': { seed: 14.7, moss: 0.62, warm: [0.98, 0.96, 0.9], cool: [0.86, 0.92, 0.9] },
  'flat-large': { seed: 17.9, moss: 0.86, warm: [0.97, 0.95, 0.88], cool: [0.84, 0.9, 0.86] },
  'jagged-small': { seed: 21.3, moss: 0.26, warm: [1.0, 0.94, 0.86], cool: [0.9, 0.91, 0.94] },
  'jagged-medium': { seed: 24.8, moss: 0.52, warm: [0.97, 0.95, 0.89], cool: [0.86, 0.9, 0.92] },
  'jagged-large': { seed: 28.2, moss: 0.78, warm: [0.96, 0.94, 0.88], cool: [0.84, 0.89, 0.84] },
};

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Deformed icosphere normalized so its longest dimension is exactly `targetSize`
 * metres. Bottom is flattened and tucked `embed` metres below y=0 so the rock
 * sits in the sand rather than floating on it.
 *
 * Vertex colours add per-rock warm/cool hue variation, height AO, mineral flecks
 * and patchy procedural moss on upper faces (integrated into the rock material,
 * not a separate blob object).
 */
function buildRockGeometry(
  shape: RockShape,
  targetSize: number,
  seed: number,
  mossAmount: number,
  tintWarm: [number, number, number],
  tintCool: [number, number, number],
): THREE.BufferGeometry {
  // Smooth boulders (round/flat) use a finer icosphere (detail 7) and merge shared
  // vertices so computeVertexNormals gives soft rounded shading; the source's per-face
  // normal/uv are dropped before merging and regenerated after displacement so the
  // stone maps (map/normalMap/roughnessMap) map onto the new geometry. Jagged rocks
  // keep facets: detail 2, non-indexed, source normal/uv retained, flat per-face normals.
  // detail 7 per smooth rock body: 1,280 triangles, 3,840 non-indexed vertices,
  // 642 merged unique vertices (verified with three.js mergeVertices at 1e-4).
  // Displacement envelope ±0.322 unit radii = ±0.0886 m
  // on the 0.55 m boulder (nominal x-radius 0.275 m) before normalization.
  const detail = shape === 'jagged' ? 2 : 7;
  const src = new THREE.IcosahedronGeometry(1, detail);
  const geo = shape === 'jagged' ? src : (() => {
    src.deleteAttribute('normal');
    src.deleteAttribute('uv');
    return mergeVertices(src, 1e-4);
  })();
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const scales: [number, number, number] =
    shape === 'round' ? [1.0, 0.64, 0.86] : shape === 'flat' ? [1.22, 0.36, 0.94] : [1.0, 0.84, 0.9];

  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const ox = pos.getX(i);
    const oy = pos.getY(i);
    const oz = pos.getZ(i);
    const len = Math.hypot(ox, oy, oz) || 1;
    const dx = ox / len;
    const dy = oy / len;
    const dz = oz / len;
    let n: number;
    if (shape === 'round') {
      // Multi-octave ridged displacement: broad/mid/fine + ridged creases.
      n = rockLayeredNoise(dx * 1.55, dy * 1.55, dz * 1.55, seed);
    } else if (shape === 'flat') {
      // Gentler ridged displacement for flat boulders (lower amplitude).
      n = rockLayeredNoise(dx * 1.4, dy * 1.4, dz * 1.4, seed) * 0.85;
    } else {
      // Jagged keeps the existing two-term displacement unchanged.
      n = 0.34 * rockNoise(dx * 1.35, dy * 1.35, dz * 1.35, seed) + 0.12 * rockNoise(dx * 3.6, dy * 3.6, dz * 3.6, seed + 4);
    }
    const f = 1 + n;
    const px = dx * f * scales[0];
    const py = dy * f * scales[1];
    const pz = dz * f * scales[2];
    pos.setXYZ(i, px, py, pz);
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }

  // Regenerate spherical UVs for smooth boulders (round/flat) after displacement.
  // The source UVs were deleted before mergeVertices, so we regenerate using the
  // spherical formula on the displaced positions to keep the stone maps aligned.
  if (shape !== 'jagged') {
    const uvArr = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      const pz = pos.getZ(i);
      const len = Math.hypot(px, py, pz);
      const u = Math.atan2(pz, px) / TAU + 0.5;
      const v = Math.asin(clamp(py / len, -1, 1)) / Math.PI + 0.5;
      uvArr[i * 2] = u;
      uvArr[i * 2 + 1] = v;
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
    geo.getAttribute('uv').needsUpdate = true;
  }

  // Compress the underside into a flatter seated base (bottom ~12% of the height).
  const cut = minY + (maxY - minY) * 0.12;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (y < cut) pos.setY(i, cut + (y - cut) * 0.18);
  }
  geo.computeBoundingBox();
  const bb = geo.boundingBox!;
  const longest = Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z);
  const k = targetSize / longest;
  for (let i = 0; i < pos.count; i++) {
    pos.setXYZ(i, pos.getX(i) * k, pos.getY(i) * k, pos.getZ(i) * k);
  }
  geo.computeBoundingBox();
  const b2 = geo.boundingBox!;
  const embed = targetSize * 0.022;
  geo.translate(-(b2.min.x + b2.max.x) / 2, -b2.min.y - embed, -(b2.min.z + b2.max.z) / 2);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  pos.needsUpdate = true;

  // Smooth boulders keep smooth normals; jagged non-indexed geometry gets flat per-face normals.
  geo.computeVertexNormals();
  const normAttr = geo.getAttribute('normal') as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const inv = 1 / targetSize;
  for (let i = 0; i < pos.count; i++) {
    const u = pos.getX(i) * inv;
    const v = pos.getY(i) * inv;
    const w = pos.getZ(i) * inv;
    const ny = normAttr.getY(i);
    // Three octaves of shape-space noise: broad patches, medium mottling, fine flecks/moss tufts.
    const n1 = 0.5 + 0.5 * rockNoise(u * 6.5 + seed * 0.37, v * 7.5, w * 6.5, seed * 0.7);
    const n2 = 0.5 + 0.5 * rockNoise(u * 15.0, v * 13.0 + seed, w * 15.0, seed * 1.9);
    const n3 = 0.5 + 0.5 * rockNoise(u * 31.0, v * 29.0, w * 31.0, seed * 2.7);
    const hn = clamp((v + 0.06) / 0.62, 0, 1);

    const tintMix = smoothstep(0.3, 0.75, n2);
    let r = lerpNum(tintWarm[0], tintCool[0], tintMix);
    let g = lerpNum(tintWarm[1], tintCool[1], tintMix);
    let b = lerpNum(tintWarm[2], tintCool[2], tintMix);
    // Softened ground contact (draft/strata-polish b4a145a): underside reads as soft grounding
    // (not a dark stain), modulated by the noise field so darkening is irregular/feathered
    // instead of a uniform stain-halo. Real-world: underside lifts to ~0.76-0.94 (was 0.58),
    // sun-facing tops stay lifted.
    const ao = 0.76 + 0.30 * smoothstep(0, 0.55, hn) * (0.85 + 0.15 * n2) + 0.06 * smoothstep(0.2, 0.9, ny);
    r *= ao;
    g *= ao;
    b *= ao;
    // Sparse pale mineral flecks.
    const fleck = smoothstep(0.6, 0.86, n3) * 0.14;
    r += fleck * 1.05;
    g += fleck;
    b += fleck * 0.95;

    // Patchy moss tint lives only on distinct upward patches; the actual volume/moss
    // texture comes from the 3D clump InstancedMesh added in createRock().
    const topness = smoothstep(0.12, 0.68, ny * 0.78 + hn * 0.32);
    const patch = smoothstep(0.56 - mossAmount * 0.1, 0.74 - mossAmount * 0.05, n1 * 0.6 + n2 * 0.4);
    const fineTufts = smoothstep(0.76, 0.9, n3) * topness * mossAmount * 0.11;
    // T4: halve rock-integrated green moss wash so the boulder reads weathered grey granite.
    const moss = clamp((topness * patch * (0.32 + mossAmount * 0.82) + fineTufts) * 0.5, 0, 0.42);
    const mTone = smoothstep(0.3, 0.7, n2 * 0.45 + n3 * 0.55);
    const mr = lerpNum(0.48, 0.78, mTone);
    const mg = lerpNum(0.9, 1.16, mTone);
    const mb = lerpNum(0.38, 0.54, mTone);
    r = lerpNum(r, mr, moss);
    g = lerpNum(g, mg, moss);
    b = lerpNum(b, mb, moss);

    colors[i * 3] = clamp(r, 0.05, 1.35);
    colors[i * 3 + 1] = clamp(g, 0.05, 1.35);
    colors[i * 3 + 2] = clamp(b, 0.05, 1.35);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  if (shape !== 'jagged') {
    // Seam-safe spherical UVs: expand to non-indexed after smooth normals/colours are
    // computed so each triangle crossing the atan2 seam can unwrap its low U by +1
    // (tileable stone textures), avoiding the smeared strip across the seam.
    const expanded = geo.toNonIndexed();
    const uvAttr = expanded.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < uvAttr.count; i += 3) {
      const u0 = uvAttr.getX(i);
      const u1 = uvAttr.getX(i + 1);
      const u2 = uvAttr.getX(i + 2);
      if (Math.max(u0, u1, u2) - Math.min(u0, u1, u2) > 0.5) {
        if (u0 < 0.5) uvAttr.setX(i, u0 + 1);
        if (u1 < 0.5) uvAttr.setX(i + 1, u1 + 1);
        if (u2 < 0.5) uvAttr.setX(i + 2, u2 + 1);
      }
    }
    uvAttr.needsUpdate = true;
    expanded.computeBoundingBox();
    expanded.computeBoundingSphere();
    return expanded;
  }
  return geo;
}

const ROCK_SIZES: Record<'small' | 'medium' | 'large', { size: number; footprint: number; short: string; label: string }> = {
  small: { size: 0.18, footprint: 0.1, short: 'S', label: 'Small' },
  medium: { size: 0.32, footprint: 0.175, short: 'M', label: 'Medium' },
  large: { size: 0.55, footprint: 0.3, short: 'L', label: 'Large' },
};

const SHAPE_LABEL: Record<RockShape, string> = { round: 'Round Rock', flat: 'Flat Rock', jagged: 'Jagged Rock' };
const SHAPE_ICON: Record<RockShape, string> = {
  round: '<path d="M4 17c-.5-4 1.5-8 5-9.5 4 1 7 4.5 6.5 9.5z"/><path d="M9.5 11.5c1.2-1.4 2.6-2 4-2"/>',
  flat: '<path d="M3 16.5c2-4.2 6-6.2 10-5.8 3.6.4 6 2.7 8 5.8z"/><path d="M7.5 11.8l2-2.8 3 1.4"/>',
  jagged: '<path d="M3 18l2.5-8 4 2 3-6 3.5 5 2.5-2 2.5 9z"/><path d="M9.5 12l1.5 3 2.5-2.5"/>',
};

/**
 * Fuzzy 3D moss mats creeping over a rock's upper faces: 280-460 tiny overlapping clumps
 * per rock (`round(280 + moss * 180)`), grouped into 4-6 contiguous mats on upward faces
 * (normal.y > 0.55). One InstancedMesh per rock of deformed SphereGeometry(1, 6, 4)
 * (35 verts / 48 tris); clumps are 4-10 mm wide and 1.5-3.5 mm proud, merging into
 * ragged-edged olive mats (#5f7a45-#74905a, sunlit tip variation #8fa35f).
 */
function buildRockMossCreep(
  rockGeo: THREE.BufferGeometry,
  mat: THREE.Material,
  size: number,
  look: RockLook,
  key: string,
): THREE.InstancedMesh | null {
  const pos = rockGeo.getAttribute('position') as THREE.BufferAttribute | undefined;
  const nor = rockGeo.getAttribute('normal') as THREE.BufferAttribute | undefined;
  const col = rockGeo.getAttribute('color') as THREE.BufferAttribute | undefined;
  if (!pos || !nor || !col) return null;
  const rng = mulberry32(Math.round(look.seed * 137 + size * 911));
  const candidates: { x: number; y: number; z: number; nx: number; ny: number; nz: number; green: number }[] = [];
  for (let i = 0; i < pos.count; i++) {
    const ny = nor.getY(i);
    if (ny < 0.55) continue;
    const r = col.getX(i);
    const g = col.getY(i);
    const b = col.getZ(i);
    // Mask by upward-facing normals + soft noise thresholds (not the sparse tint mask), so
    // the tufts merge into contiguous fuzzy mats over the rock's upper faces.
    const green = g - (r + b) * 0.5 + 0.35;
    candidates.push({ x: pos.getX(i), y: pos.getY(i), z: pos.getZ(i), nx: nor.getX(i), ny, nz: nor.getZ(i), green });
  }
  if (candidates.length < 4) return null;
  candidates.sort((a, b) => b.green - a.green);
  const pool = candidates;
  const target = Math.round(300 + look.moss * 180); // 347 (moss .26) .. 466 (moss .92)
  const clusterCount = 4 + Math.floor(rng() * 3); // 4-6 contiguous mats
  const seeds: typeof candidates = [];
  for (let attempts = 0; attempts < 480 && seeds.length < clusterCount; attempts++) {
    const c = pool[Math.floor(rng() * pool.length)];
    const minDist = size * 0.14;
    if (seeds.length && seeds.every((s) => Math.hypot(s.x - c.x, s.y - c.y, s.z - c.z) < minDist)) {
      if (attempts < 420) continue;
    }
    seeds.push(c);
  }
  if (!seeds.length) seeds.push(pool[0]);
  // Each seed grows one compact mat; micro-tufts are scattered on the seed's tangent plane
  // and pulled back to the curved surface so they overlap into a continuous fuzzy patch.
  if (!seeds.length) return null;

  // Lumpy micro-tuft geometry: indexed UV sphere (6x4 -> 35 verts / 48 tris) with gentle noise.
  const geo = new THREE.SphereGeometry(1, 6, 4);
  const p = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const n = 1 + 0.11 * Math.sin(x * 4.1 + y * 3.3 + z * 2.7 + look.seed) + 0.06 * Math.sin(x * 8.3 - z * 7.1 + look.seed * 1.7);
    p.setXYZ(i, x * n, y * n, z * n);
  }
  p.needsUpdate = true;
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  const mesh = new THREE.InstancedMesh(geo, mat, target);
  mesh.name = `rock-moss-${key}`;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const dummy = new THREE.Object3D();
  const up = new THREE.Vector3(0, 1, 0);
  const qAlign = new THREE.Quaternion();
  const qSpin = new THREE.Quaternion();
  const normal = new THREE.Vector3();
  const tangentA = new THREE.Vector3();
  const tangentB = new THREE.Vector3();
  const tint = new THREE.Color();
  for (let i = 0; i < target; i++) {
    const seed = seeds[i % seeds.length];
    normal.set(seed.nx, seed.ny, seed.nz).normalize();
    tangentA.set(-normal.z, 0, normal.x);
    if (tangentA.lengthSq() < 1e-6) tangentA.set(1, 0, 0);
    tangentA.normalize();
    tangentB.crossVectors(normal, tangentA).normalize();
    // Micro-tufts: 4-10 mm wide on the 0.55 m boulder, 1.5-3.5 mm proud; dense overlap
    // on each seed's tangent patch merges them into continuous fuzzy mats.
    const rT = size * (0.004 + rng() * 0.005);
    const rN = size * (0.0022 + rng() * 0.0022);
    const matRadius = size * 0.05;
    const rr = Math.sqrt(rng()) * matRadius;
    const ang = rng() * TAU;
    const jx = Math.cos(ang) * rr;
    const jz = Math.sin(ang) * rr;
    const sag = (rr * rr) / (0.9 * size) + 0.0008;
    dummy.position.set(
      seed.x + tangentA.x * jx + tangentB.x * jz - normal.x * sag,
      seed.y + tangentA.y * jx + tangentB.y * jz - normal.y * sag,
      seed.z + tangentA.z * jx + tangentB.z * jz - normal.z * sag,
    );
    qAlign.setFromUnitVectors(up, normal);
    qSpin.setFromAxisAngle(up, rng() * TAU);
    dummy.quaternion.copy(qAlign).multiply(qSpin);
    dummy.scale.set(rT * (0.82 + rng() * 0.36), rN, rT * (0.82 + rng() * 0.36));
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    if (rng() < 0.18) {
      // Sunlit tip tuft (#8fa35f family).
      tint.setRGB(0.86 + 0.08 * rng(), 0.9 + 0.07 * rng(), 0.74 + 0.08 * rng());
    } else {
      tint.setRGB(0.74 + 0.12 * rng(), 0.78 + 0.1 * rng(), 0.7 + 0.1 * rng());
    }
    mesh.setColorAt(i, tint);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  return mesh;
}

function createRock(shape: RockShape, size: keyof typeof ROCK_SIZES): THREE.Group {
  const mats = getMaterials();
  const spec = ROCK_SIZES[size];
  const key = `${shape}-${size}`;
  const look = ROCK_LOOKS[key];
  const group = new THREE.Group();
  group.name = `rock-${key}`;
  const inner = new THREE.Group();
  group.add(inner);
  const mat = mats.rocks[key];
  const main = mesh(buildRockGeometry(shape, spec.size, look.seed, look.moss, look.warm, look.cool), mat, 'rock-body');
  inner.add(main);
  const mossCreep = buildRockMossCreep(main.geometry, mats.rockMoss, spec.size, look, key);
  if (mossCreep) inner.add(mossCreep);

  // A small companion pebble dresses medium/large rocks without exceeding the footprint.
  if (size !== 'small') {
    const pebbleSize = spec.size * (shape === 'flat' ? 0.2 : 0.17);
    const pebble = mesh(
      buildRockGeometry(shape === 'jagged' ? 'jagged' : 'round', pebbleSize, look.seed + 0.73, look.moss * 0.45, look.warm, look.cool),
      mat,
      'rock-pebble',
    );
    const angle = shape === 'round' ? 0.5 : shape === 'flat' ? 0.1 : 2.1;
    // Kept inside the declared footprint so collision and tray bounds remain truthful.
    const dist = Math.max(0.02, spec.footprint - pebbleSize * 0.52);
    pebble.position.set(Math.cos(angle) * dist, -0.004, Math.sin(angle) * dist);
    pebble.rotation.y = angle * 1.7;
    inner.add(pebble);
  }

  // Normalize the whole composition (boulder + pebble) so its longest dimension is
  // exactly the spec size (0.18 / 0.32 / 0.55 m) and its footprint is centred on the origin.
  const first = measureGroupBounds(inner);
  const k = spec.size / Math.max(first.w, first.h, first.d);
  inner.scale.setScalar(k);
  const second = measureGroupBounds(inner);
  inner.position.x -= (second.minX + second.maxX) / 2;
  inner.position.z -= (second.minZ + second.maxZ) / 2;
  return finalizeGroup(group);
}

// ───────────────────────────── Moss ─────────────────────────────

/**
 * Flat irregular moss cushion. Outer boundary reaches exactly `radius` metres at
 * its widest point; dome height stays below `thickness` (< 15 mm).
 */
function buildMossGeometry(seed: number, radius: number, thickness: number, phase = 0): THREE.BufferGeometry {
  const rng = mulberry32(seed * 131 + 7);
  const ph1 = phase + rng() * TAU;
  const ph2 = phase + rng() * TAU;
  const ph3 = phase + rng() * TAU;
  const segs = 96;
  const rings = 14;
  // Noise-eroded irregular outline (avoids the regular scalloped flower silhouette).
  const boundary = (theta: number): number =>
    1 +
    0.055 * Math.sin(2 * theta + ph1) +
    0.04 * Math.sin(4 * theta + ph2) +
    0.03 * Math.sin(7 * theta + ph3) +
    0.025 * Math.sin(11 * theta + ph1 * 1.7) +
    0.02 * Math.sin(16 * theta + ph2 * 0.6);
  let maxB = 0;
  for (let s = 0; s < 256; s++) maxB = Math.max(maxB, boundary((s / 256) * TAU));
  const R = (theta: number): number => (radius * boundary(theta)) / maxB;

  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const addVertex = (x: number, y: number, z: number): number => {
    positions.push(x, y, z);
    // Map the full cushion diameter onto the 0..1 alpha-mask / texture square so the torn
    // fringe lands on the geometry outline instead of clipping part of the patch away.
    uvs.push(clamp((x / radius + 1) * 0.5, 0, 1), clamp((z / radius + 1) * 0.5, 0, 1));
    // Two-tone green: darker olive around the damp fringe, lighter sage on the raised dome,
    // with a slow angular drift so the cushions never read as a single flat colour.
    const theta = Math.atan2(z, x);
    const t = clamp(y / Math.max(thickness, 1e-5), 0, 1);
    const drift = 0.5 + 0.5 * Math.sin(theta * 3 + ph1) * Math.cos(theta * 2 + ph2);
    const tone = clamp(t * 0.82 + drift * 0.18, 0, 1);
    colors.push(
      lerpNum(0.72, 0.95, tone) + 0.02 * drift,
      lerpNum(0.78, 0.97, tone) + 0.02 * drift,
      lerpNum(0.68, 0.86, tone),
    );
    return positions.length / 3 - 1;
  };

  // Centre vertex + lumpy cushion silhouette: 3 angular/radial lobes give real clump
  // volume while keeping the mesh height capped (<= 15 mm including tufts).
  const lumpAt = (theta: number, u: number): number =>
    clamp(0.82 + 0.07 * Math.sin(3 * theta + ph1 + u * 5.5) + 0.07 * Math.sin(7 * theta + ph2 - u * 7) + 0.05 * Math.sin(11 * theta + ph3 + u * 9) + 0.04 * Math.sin(16 * theta + ph1 * 0.7 + u * 12), 0.6, 1.05);
  const centre = addVertex(0, 0.0005 + thickness * lumpAt(0, 0), 0);
  const ringStart: number[] = [];
  for (let j = 1; j <= rings; j++) {
    ringStart[j] = positions.length / 3;
    const u = j / rings;
    for (let s = 0; s < segs; s++) {
      const theta = (s / segs) * TAU;
      const r = R(theta) * u;
      const dome = Math.pow(1 - u * u, 0.56);
      const y = 0.0005 + thickness * dome * lumpAt(theta, u);
      addVertex(Math.cos(theta) * r, y, Math.sin(theta) * r);
    }
  }
  // Centre fan (+Y winding: centre, next, current).
  for (let s = 0; s < segs; s++) {
    const a = ringStart[1] + s;
    const b = ringStart[1] + ((s + 1) % segs);
    indices.push(centre, b, a);
  }
  for (let j = 1; j < rings; j++) {
    for (let s = 0; s < segs; s++) {
      const s1 = (s + 1) % segs;
      const a = ringStart[j] + s;
      const b = ringStart[j] + s1;
      const c = ringStart[j + 1] + s;
      const d = ringStart[j + 1] + s1;
      indices.push(a, b, c, b, d, c);
    }
  }
  // Fit the X and Z extents to [-radius, +radius] independently so the patch measures
  // exactly 2×radius across both axes (0.40 m diameter at scale 1.0) while keeping its irregular outline.
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    minX = Math.min(minX, positions[i]);
    maxX = Math.max(maxX, positions[i]);
    minZ = Math.min(minZ, positions[i + 2]);
    maxZ = Math.max(maxZ, positions[i + 2]);
  }
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const sx = (2 * radius) / (maxX - minX || 1);
  const sz = (2 * radius) / (maxZ - minZ || 1);
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] = (positions[i] - cx) * sx;
    positions[i + 2] = (positions[i + 2] - cz) * sz;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

interface MossCushionSpec {
  cx: number;
  cz: number;
  radius: number;
  thickness: number;
  count: number;
  seed: number;
}

/**
 * Instanced 3D moss clumps forming the visible cushion: one InstancedMesh per patch,
 * deformed SphereGeometry(1, 6, 4) = 35 verts / 48 tris per clump. Target totals:
 * 520 clumps for moss-patch (432 main + 48 + 40 satellites) and 560 for moss-twin
 * (140 per lobe); clumps are 4-9 mm wide (about half prior), 3-6 mm tall (flatter
 * domes) and tops sit ~5-8 mm above sand (hard selftest cap <= 15 mm), blended dense.
 */
function addMossClumps(group: THREE.Group, mats: Materials, cushions: MossCushionSpec[]): void {
  const total = cushions.reduce((n, c) => n + c.count, 0);
  const geo = new THREE.SphereGeometry(1, 6, 4);
  const gp = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < gp.count; i++) {
    const x = gp.getX(i);
    const y = gp.getY(i);
    const z = gp.getZ(i);
    const n = 1 + 0.1 * Math.sin(x * 3.9 + y * 3.1 + z * 2.6 + 1.7) + 0.05 * Math.sin(x * 7.7 - z * 6.3);
    gp.setXYZ(i, x * n, y * n, z * n);
  }
  gp.needsUpdate = true;
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const inst = new THREE.InstancedMesh(geo, mats.rockMoss, total);
  inst.name = 'moss-clumps';
  inst.castShadow = true;
  inst.receiveShadow = true;
  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();
  let idx = 0;
  for (const c of cushions) {
    const rng = mulberry32(c.seed);
    for (let k = 0; k < c.count; k++) {
      const a = rng() * TAU;
      const rr = Math.sqrt(rng()) * c.radius * 0.72; // safely inside the ragged outline
      const u = rr / c.radius;
      const dome = Math.pow(Math.max(0, 1 - u * u), 0.56);
      const baseY = 0.0005 + c.thickness * dome * 0.82;
      const rT = 0.0022 + rng() * 0.0025; // 4.4-9.4 mm wide clump
      const h = 0.0022 + rng() * 0.0024; // 4.4-9.2 mm full height, lumpy mat
      // Center placed so bottom embeds in the pad and top lands ~8-13 mm above sand.
      const cy = baseY * 0.65 + h * 0.55;
      dummy.position.set(c.cx + Math.cos(a) * rr, cy, c.cz + Math.sin(a) * rr);
      dummy.rotation.set((rng() - 0.5) * 0.4, rng() * TAU, (rng() - 0.5) * 0.4);
      dummy.scale.set(rT * (0.82 + rng() * 0.36), h, rT * (0.82 + rng() * 0.36));
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
      tint.setRGB(0.76 + 0.12 * rng(), 0.8 + 0.1 * rng(), 0.72 + 0.1 * rng());
      inst.setColorAt(idx, tint);
      idx++;
    }
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  group.add(inst);
}

function createMoss(variant: 'single' | 'twin'): THREE.Group {
  const mats = getMaterials();
  const group = new THREE.Group();
  group.name = variant === 'single' ? 'moss-patch' : 'moss-twin';

  // Soft warm contact shadow plane (0.396 m, inside the 0.40 m spec span) grounds the thin cushion.
  const contact = new THREE.Mesh(new THREE.PlaneGeometry(0.396, 0.396), mats.mossContact);
  contact.name = 'moss-contact-shadow';
  contact.rotation.x = -Math.PI / 2;
  contact.position.y = 0.0004;
  contact.renderOrder = 1;
  contact.castShadow = false;
  contact.receiveShadow = false;
  group.add(contact);

  if (variant === 'single') {
    const patch = mesh(buildMossGeometry(11, 0.2, 0.0068), mats.moss, 'moss-cushion');
    group.add(patch);
    // Two tiny satellite cushions enrich the irregular silhouette (still inside the 0.4 m span).
    for (const [x, z, r] of [
      [-0.15, 0.11, 0.036],
      [0.14, -0.12, 0.03],
    ] as const) {
      const sat = mesh(buildMossGeometry(19 + r * 100, r, 0.0046, x * 5), mats.moss, 'moss-satellite');
      sat.position.set(x, 0, z);
      group.add(sat);
    }
    addMossClumps(group, mats, [
      { cx: 0, cz: 0, radius: 0.2, thickness: 0.0068, count: 432, seed: 111 },
      { cx: -0.15, cz: 0.11, radius: 0.036, thickness: 0.0046, count: 48, seed: 112 },
      { cx: 0.14, cz: -0.12, radius: 0.03, thickness: 0.0046, count: 40, seed: 113 },
    ]);
  } else {
    // Four overlapping cushions forming an irregular clover that spans exactly 0.40 m in X and Z.
    const lobes: [number, number, number, number, number][] = [
      [-0.066, 0, 0.134, 0.0056, 0.4],
      [0.066, 0, 0.134, 0.0062, 2.1],
      [0, 0.072, 0.128, 0.0052, 4.6],
      [0, -0.072, 0.128, 0.0056, 6.2],
    ];
    const cushionSpecs: MossCushionSpec[] = [];
    for (const [x, z, r, thickness, phase] of lobes) {
      const lobe = mesh(buildMossGeometry(23 + r * 100 + phase * 10, r, thickness, phase), mats.moss, 'moss-lobe');
      lobe.position.set(x, 0, z);
      group.add(lobe);
      cushionSpecs.push({ cx: x, cz: z, radius: r, thickness, count: 140, seed: 210 + Math.round(phase * 23) });
    }
    addMossClumps(group, mats, cushionSpecs);
  }
  return finalizeGroup(group);
}

// ───────────────────────────── Stone lantern ─────────────────────────────

/** Stone lantern, 0.55 m tall, base plinth 0.41 m across the roof eaves. */
function createStoneLantern(): THREE.Group {
  const mats = getMaterials();
  const group = new THREE.Group();
  group.name = 'stone-lantern';
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, rotY = 0): THREE.Mesh => {
    const m = mesh(geo, mat, 'lantern-part');
    m.position.set(x, y, z);
    m.rotation.y = rotY;
    group.add(m);
    return m;
  };

  // Base plinth: two stepped hexagonal stones (0..0.072 m).
  add(new THREE.CylinderGeometry(0.105, 0.118, 0.042, 6), mats.stoneDark, 0, 0.021, 0, Math.PI / 6);
  add(new THREE.CylinderGeometry(0.082, 0.098, 0.03, 6), mats.stoneA, 0, 0.057, 0, Math.PI / 6);
  // Pedestal shaft (0.072..0.227 m, 0.155 m tall).
  add(new THREE.CylinderGeometry(0.046, 0.056, 0.155, 14), mats.stoneB, 0, 0.1495, 0);
  // Collar (to 0.249 m) and hexagonal platform (to 0.279 m).
  add(new THREE.CylinderGeometry(0.068, 0.048, 0.022, 14), mats.stoneDark, 0, 0.238, 0);
  add(new THREE.CylinderGeometry(0.112, 0.122, 0.03, 6), mats.stoneA, 0, 0.264, 0, Math.PI / 6);
  // Light chamber: core box + corner posts + four warm windows (to 0.387 m).
  add(new THREE.BoxGeometry(0.105, 0.108, 0.105), mats.stoneDark, 0, 0.333, 0);
  const windowMat = mats.lantern;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      add(new THREE.BoxGeometry(0.024, 0.112, 0.024), mats.stoneA, sx * 0.052, 0.333, sz * 0.052);
    }
  }
  add(new THREE.BoxGeometry(0.062, 0.068, 0.007), windowMat, 0, 0.333, 0.0545);
  add(new THREE.BoxGeometry(0.062, 0.068, 0.007), windowMat, 0, 0.333, -0.0545);
  add(new THREE.BoxGeometry(0.007, 0.068, 0.062), windowMat, 0.0545, 0.333, 0);
  add(new THREE.BoxGeometry(0.007, 0.068, 0.062), windowMat, -0.0545, 0.333, 0);
  // Additive glow halo: 0.44 m across, centred on the light chamber at y = 0.333 m (fake bloom).
  const halo = new THREE.Sprite(mats.lanternHalo);
  halo.name = 'lantern-halo';
  halo.position.set(0, 0.333, 0);
  halo.scale.set(0.44, 0.44, 1);
  group.add(halo);
  // Eave plate + sweeping six-sided roof. Lathe profile runs underside centre -> eave -> outer
  // surface -> top (bottom-to-top order gives outward-facing normals, so the roof catches the sun).
  add(new THREE.CylinderGeometry(0.132, 0.128, 0.014, 6), mats.stoneDark, 0, 0.394, 0, Math.PI / 6);
  const roofProfile: [number, number][] = [
    [0.02, 0.022],
    [0.105, 0.004],
    [0.186, -0.008],
    [0.205, -0.002],
    [0.204, 0.007],
    [0.176, 0.017],
    [0.136, 0.038],
    [0.102, 0.064],
    [0.072, 0.088],
    [0.042, 0.106],
    [0.014, 0.114],
  ];
  const roofGeo = new THREE.LatheGeometry(
    roofProfile.map(([r, y]) => new THREE.Vector2(r, y)),
    6,
    Math.PI / 6,
  );
  const roof = mesh(roofGeo, mats.stoneRoof, 'lantern-roof');
  roof.position.y = 0.4;
  group.add(roof);
  // Lotus-bud finial, top exactly at 0.55 m.
  const bud = mesh(new THREE.SphereGeometry(0.023, 18, 12), mats.stoneA, 'lantern-finial');
  bud.position.y = 0.521;
  bud.scale.y = 0.9;
  group.add(bud);
  add(new THREE.ConeGeometry(0.011, 0.026, 10), mats.stoneB, 0, 0.537, 0);
  return finalizeGroup(group);
}

// ───────────────────────────── Pine bonsai ─────────────────────────────

/** Tapered tube along a Catmull-Rom curve. Radii are interpolated along the curve; origin at base. */
function createTaperedTube(points: [number, number, number][], radii: number[], tubular = 22, radial = 8): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
  const frames = curve.computeFrenetFrames(tubular, false);
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const radiusAt = (t: number): number => {
    const f = t * (radii.length - 1);
    const i = Math.min(radii.length - 2, Math.floor(f));
    return radii[i] + (radii[i + 1] - radii[i]) * (f - i);
  };
  const p = new THREE.Vector3();
  for (let i = 0; i <= tubular; i++) {
    const t = i / tubular;
    curve.getPointAt(t, p);
    const N = frames.normals[i];
    const B = frames.binormals[i];
    const r = radiusAt(t);
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * TAU;
      const cx = Math.cos(a);
      const sy = Math.sin(a);
      const nx = N.x * cx + B.x * sy;
      const ny = N.y * cx + B.y * sy;
      const nz = N.z * cx + B.z * sy;
      positions.push(p.x + nx * r, p.y + ny * r, p.z + nz * r);
      normals.push(nx, ny, nz);
      uvs.push(j / radial, t * 2.4);
    }
  }
  for (let i = 0; i < tubular; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * (radial + 1) + j;
      const b = a + radial + 1;
      const c = a + 1;
      const d = b + 1;
      indices.push(a, c, b, c, d, b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function buildFoliagePad(rx: number, ry: number, rz: number, seed: number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, 2);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const len = Math.hypot(x, y, z) || 1;
    const dx = x / len;
    const dy = y / len;
    const dz = z / len;
    const n = 0.18 * rockNoise(dx * 1.9, dy * 1.9, dz * 1.9, seed) + 0.08 * Math.sin(dx * 7 + seed) * Math.cos(dz * 6 - seed);
    const f = 1 + n;
    pos.setXYZ(i, dx * f * rx, dy * f * ry, dz * f * rz);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Pine / bonsai tree, normalized to exactly 0.70 m tall at scale 1.0.
 * Procedural tapered trunk + branches, six clustered needle pads, instanced needle tips.
 */
function createPineBonsai(): THREE.Group {
  const mats = getMaterials();
  const group = new THREE.Group();
  group.name = 'pine-bonsai';
  const inner = new THREE.Group();
  group.add(inner);

  // Trunk (base radius 0.062 m → 0.016 m at the crown), tucked 15 mm into the sand.
  const trunk = createTaperedTube(
    [
      [0, -0.015, 0],
      [0.015, 0.08, 0.01],
      [-0.028, 0.2, 0.02],
      [-0.006, 0.32, -0.005],
      [0.034, 0.44, 0.0],
      [0.05, 0.56, 0.01],
      [0.018, 0.628, 0.0],
    ],
    [0.062, 0.05, 0.041, 0.035, 0.03, 0.023, 0.014],
    30,
    9,
  );
  inner.add(mesh(trunk, mats.trunk, 'pine-trunk'));

  const branches: { pts: [number, number, number][]; radii: number[] }[] = [
    { pts: [[-0.02, 0.25, 0.015], [-0.1, 0.3, 0.0], [-0.17, 0.35, 0.01]], radii: [0.022, 0.013, 0.006] },
    { pts: [[0.02, 0.37, 0.0], [0.1, 0.42, 0.03], [0.16, 0.455, 0.05]], radii: [0.02, 0.012, 0.006] },
    { pts: [[0.03, 0.49, 0.0], [-0.05, 0.53, -0.02], [-0.1, 0.56, -0.03]], radii: [0.016, 0.01, 0.005] },
    { pts: [[0.018, 0.365, 0.012], [0.05, 0.41, 0.065], [0.038, 0.448, 0.098]], radii: [0.016, 0.01, 0.005] },
    { pts: [[-0.005, 0.38, -0.005], [-0.03, 0.43, -0.055], [-0.04, 0.462, -0.088]], radii: [0.015, 0.009, 0.005] },
  ];
  for (const b of branches) inner.add(mesh(createTaperedTube(b.pts, b.radii, 14, 7), mats.trunk, 'pine-branch'));

  // Cloud-like needle pads: [x, y, z, rx, ry, rz, seed]. Each pad gets a smaller offset
  // sub-lobe so silhouettes read as clustered pine foliage rather than single flat discs.
  const pads: [number, number, number, number, number, number, number][] = [
    [-0.172, 0.378, 0.008, 0.118, 0.046, 0.09, 1.2],
    [0.162, 0.482, 0.05, 0.12, 0.048, 0.098, 2.7],
    [-0.112, 0.585, -0.028, 0.09, 0.042, 0.078, 4.1],
    [0.02, 0.655, 0.0, 0.1, 0.05, 0.088, 5.6],
    [0.04, 0.47, 0.098, 0.085, 0.038, 0.074, 7.3],
    [-0.042, 0.485, -0.09, 0.08, 0.036, 0.07, 8.8],
    [-0.06, 0.42, 0.045, 0.062, 0.031, 0.055, 9.9],
  ];
  for (const [x, y, z, rx, ry, rz, seed] of pads) {
    const pad = mesh(buildFoliagePad(rx, ry, rz, seed), mats.foliage, 'pine-pad');
    pad.position.set(x, y, z);
    pad.rotation.y = seed * 0.7;
    inner.add(pad);
    const lobe = mesh(buildFoliagePad(rx * 0.64, ry * 0.92, rz * 0.68, seed + 3.4), mats.foliage, 'pine-pad-lobe');
    lobe.position.set(x + Math.cos(seed * 2.1) * rx * 0.42, y + ry * 0.3, z + Math.sin(seed * 2.1) * rz * 0.42);
    lobe.rotation.y = seed * 1.4;
    inner.add(lobe);
  }

  // Instanced needle tufts add a dense conifer fringe without extra draw calls.
  const needlesPerPad = 56;
  const needleGeo = new THREE.ConeGeometry(0.003, 0.036, 5);
  needleGeo.translate(0, 0.018, 0);
  const needles = new THREE.InstancedMesh(needleGeo, mats.needle, pads.length * needlesPerPad);
  needles.name = 'pine-needles';
  needles.castShadow = false;
  needles.receiveShadow = true;
  const dummy = new THREE.Object3D();
  const up = new THREE.Vector3(0, 1, 0);
  const dir = new THREE.Vector3();
  const rng = mulberry32(311);
  let ni = 0;
  for (const [x, y, z, rx, ry, rz] of pads) {
    for (let k = 0; k < needlesPerPad; k++) {
      const a = rng() * TAU;
      const rad = Math.sqrt(rng()) * 0.98;
      const px = x + Math.cos(a) * rx * rad;
      const pz = z + Math.sin(a) * rz * rad;
      const dome = Math.pow(Math.max(0, 1 - rad * rad), 0.55);
      const py = y + ry * (0.34 + 0.56 * dome) + 0.002;
      // Edge needles lean further outward for a fringed conifer silhouette.
      const lean = 0.32 + 0.85 * rad + rng() * 0.25;
      dir
        .set(Math.cos(a) * lean + (rng() - 0.5) * 0.28, 0.58 + rng() * 0.55, Math.sin(a) * lean + (rng() - 0.5) * 0.28)
        .normalize();
      dummy.position.set(px, py, pz);
      dummy.quaternion.setFromUnitVectors(up, dir);
      const s = 0.75 + rng() * 0.55;
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      needles.setMatrixAt(ni++, dummy.matrix);
    }
  }
  needles.instanceMatrix.needsUpdate = true;
  inner.add(needles);

  // Normalize height (including needle tips) to exactly 0.70 m and ground the base at y=0.
  const bounds = measureGroupBounds(inner);
  const k = 0.7 / (bounds.maxY - bounds.minY);
  inner.scale.setScalar(k);
  inner.position.y = -bounds.minY * k;
  return finalizeGroup(group);
}

// ───────────────────────────── Bamboo fence ─────────────────────────────

/** Bamboo fence segment: 1.0 m long, 0.35 m tall, two rails with dark cord lashings. */
function createBambooFence(): THREE.Group {
  const mats = getMaterials();
  const group = new THREE.Group();
  group.name = 'bamboo-fence';
  const rng = mulberry32(57);

  // End posts at ±0.465 m (outer face ±0.493 m) with caps whose top is exactly 0.35 m.
  for (const sx of [-1, 1]) {
    const post = mesh(new THREE.CylinderGeometry(0.026, 0.028, 0.334, 12), mats.bamboo, 'fence-post');
    post.position.set(sx * 0.465, 0.167, 0);
    group.add(post);
    const cap = mesh(new THREE.CylinderGeometry(0.021, 0.026, 0.012, 12), mats.bambooCut, 'fence-post-cap');
    cap.position.set(sx * 0.465, 0.344, 0);
    group.add(cap);
  }
  // Eleven slim vertical canes (tops stay below the 0.35 m end posts, bases tucked into the sand).
  for (let i = 0; i < 11; i++) {
    const x = -0.4 + i * 0.08;
    const h = 0.3 + rng() * 0.02;
    const r = 0.0145 + rng() * 0.0022;
    const cane = mesh(new THREE.CylinderGeometry(r * 0.92, r, h, 9), mats.bamboo, 'fence-cane');
    cane.position.set(x + (rng() - 0.5) * 0.004, h / 2 - 0.007, (rng() - 0.5) * 0.01);
    cane.rotation.z = (rng() - 0.5) * 0.04;
    group.add(cane);
  }
  // Two horizontal rails in front of the canes, 0.98 m long.
  for (const y of [0.105, 0.245]) {
    const rail = mesh(new THREE.CylinderGeometry(0.0135, 0.0135, 0.98, 10), mats.bambooCut, 'fence-rail');
    rail.rotation.z = Math.PI / 2;
    rail.position.set(0, y, 0.026);
    group.add(rail);
  }
  // Dark cord lashings around posts at both rail heights (outer edge stays inside the 1.0 m length).
  const lashGeo = new THREE.TorusGeometry(0.029, 0.0055, 6, 16);
  for (const sx of [-1, 1]) {
    for (const y of [0.105, 0.245]) {
      const lash = mesh(lashGeo, mats.cord, 'fence-lashing');
      lash.rotation.x = Math.PI / 2;
      lash.position.set(sx * 0.465, y, 0);
      group.add(lash);
    }
  }
  // Thin cord ties where canes meet the rails (subtle dark dots).
  const tieGeo = new THREE.TorusGeometry(0.019, 0.0042, 5, 12);
  for (const x of [-0.24, 0.0, 0.24]) {
    for (const y of [0.105, 0.245]) {
      const tie = mesh(tieGeo, mats.cord, 'fence-tie');
      tie.position.set(x, y, 0.012);
      tie.rotation.y = Math.PI / 2;
      group.add(tie);
    }
  }
  return finalizeGroup(group);
}

// ───────────────────────────── Water basin ─────────────────────────────

/** Stone water basin: 0.45 m diameter, 0.28 m tall, still water surface #7fa8b8. */
function createWaterBasin(): THREE.Group {
  const mats = getMaterials();
  const group = new THREE.Group();
  group.name = 'water-basin';

  const foot = mesh(new THREE.CylinderGeometry(0.132, 0.155, 0.034, 28), mats.stoneDark, 'basin-foot');
  foot.position.y = 0.017;
  group.add(foot);

  // Closed-ish lathe profile: bottom centre → outer wall → rim → inner bowl → inner floor centre.
  const profile: [number, number][] = [
    [0.0, 0.03],
    [0.118, 0.03],
    [0.142, 0.045],
    [0.152, 0.082],
    [0.188, 0.1],
    [0.216, 0.145],
    [0.225, 0.2],
    [0.219, 0.244],
    [0.222, 0.266],
    [0.206, 0.28],
    [0.18, 0.275],
    [0.171, 0.236],
    [0.156, 0.178],
    [0.112, 0.134],
    [0.0, 0.122],
  ];
  const body = mesh(
    new THREE.LatheGeometry(
      profile.map(([r, y]) => new THREE.Vector2(r, y)),
      44,
    ),
    mats.stoneBasin,
    'basin-body',
  );
  group.add(body);

  const water = new THREE.Mesh(new THREE.CircleGeometry(0.17, 48), mats.water);
  water.name = 'basin-water';
  water.rotation.x = -Math.PI / 2;
  water.position.y = 0.242;
  water.receiveShadow = true;
  group.add(water);

  // A dark still bottom disc just under the water adds depth without an env map.
  const depthDisc = new THREE.Mesh(
    new THREE.CircleGeometry(0.166, 40),
    new THREE.MeshStandardMaterial({ color: '#2f3f46', roughness: 0.9, metalness: 0 }),
  );
  depthDisc.name = 'basin-depth';
  depthDisc.rotation.x = -Math.PI / 2;
  depthDisc.position.y = 0.212;
  group.add(depthDisc);
  return finalizeGroup(group);
}

// ───────────────────────────── Arched bridge ─────────────────────────────

/** Small wooden arched bridge: 0.90 m long, arch peak 0.22 m, 0.30 m deck width. */
function createArchedBridge(): THREE.Group {
  const mats = getMaterials();
  const group = new THREE.Group();
  group.name = 'arched-bridge';
  const rng = mulberry32(71);
  const halfLen = 0.45;
  // Plank centreline: ends at 0.008 m, crown at 0.189 m; low curbs top out at 0.220 m.
  const yc = (x: number): number => 0.181 * (1 - (x / halfLen) * (x / halfLen)) + 0.008;
  const slope = (x: number): number => Math.atan((-2 * 0.181 * x) / (halfLen * halfLen));

  // 15 planks across the arch (0.87 m total plank span, end planks at ±0.435 m).
  const plankCount = 15;
  const pitch = 0.058;
  const plankGeo = new THREE.BoxGeometry(0.054, 0.022, 0.3);
  for (let i = 0; i < plankCount; i++) {
    const x = -0.435 + pitch * (i + 0.5);
    const plank = mesh(plankGeo, i % 3 === 1 ? mats.woodDark : mats.woodPlank, 'bridge-plank');
    plank.position.set(x, yc(x), (rng() - 0.5) * 0.008);
    plank.rotation.z = slope(x);
    plank.rotation.y = (rng() - 0.5) * 0.03;
    group.add(plank);
  }

  // Two curved stringers under the deck plus two low curbs/rails along the edges.
  // Span 0.88 m so rotated end segments finish inside the 0.90 m length.
  const segments = 10;
  const span = 0.88;
  for (const z of [-0.112, 0.112]) {
    for (let i = 0; i < segments; i++) {
      const x0 = -span / 2 + (i / segments) * span;
      const x1 = -span / 2 + ((i + 1) / segments) * span;
      const y0 = yc(x0) - 0.026;
      const y1 = yc(x1) - 0.026;
      const len = Math.hypot(x1 - x0, y1 - y0) + 0.004;
      const seg = mesh(new THREE.BoxGeometry(len, 0.03, 0.024), mats.woodDark, 'bridge-stringer');
      seg.position.set((x0 + x1) / 2, (y0 + y1) / 2, z);
      seg.rotation.z = Math.atan2(y1 - y0, x1 - x0);
      group.add(seg);
    }
  }
  for (const z of [-0.142, 0.142]) {
    for (let i = 0; i < segments; i++) {
      const x0 = -span / 2 + (i / segments) * span;
      const x1 = -span / 2 + ((i + 1) / segments) * span;
      const y0 = yc(x0) + 0.022;
      const y1 = yc(x1) + 0.022;
      const len = Math.hypot(x1 - x0, y1 - y0) + 0.004;
      const rail = mesh(new THREE.BoxGeometry(len, 0.018, 0.02), mats.wood, 'bridge-rail');
      rail.position.set((x0 + x1) / 2, (y0 + y1) / 2, z);
      rail.rotation.z = Math.atan2(y1 - y0, x1 - x0);
      group.add(rail);
    }
  }
  // Stone footings at the four ends (sunk into the sand).
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const footing = mesh(new THREE.BoxGeometry(0.08, 0.056, 0.082), mats.stoneB, 'bridge-footing');
      footing.position.set(sx * 0.392, 0.026, sz * 0.114);
      footing.rotation.y = sx * sz * 0.05;
      group.add(footing);
    }
  }
  return finalizeGroup(group);
}

// ───────────────────────────── Stepping stones ─────────────────────────────

/**
 * Organic flat stepping stone: irregular boundary, slightly domed top,
 * exact thickness and max horizontal radius.
 */
function buildSlabGeometry(radius: number, thickness: number, seed: number): THREE.BufferGeometry {
  const rng = mulberry32(seed * 97 + 3);
  const ph1 = rng() * TAU;
  const ph2 = rng() * TAU;
  const ph3 = rng() * TAU;
  const segs = 40;
  // Even harmonics (2θ, 4θ, 6θ) keep R(θ + π) = R(θ), so the stone is a centred,
  // irregular oval whose widest chord is exactly 2×radius (0.28 m) in any rotation.
  const boundary = (theta: number): number =>
    0.86 + 0.09 * Math.cos(2 * theta + ph1) + 0.045 * Math.cos(4 * theta + ph2) + 0.018 * Math.cos(6 * theta + ph3);
  let maxB = 0;
  for (let s = 0; s < 200; s++) maxB = Math.max(maxB, boundary((s / 200) * TAU));
  const R = (theta: number): number => (radius * boundary(theta)) / maxB;

  // Rings: u, height fraction.
  const rings: [number, number][] = [
    [0.42, 0.985],
    [0.78, 0.955],
    [0.97, 0.9],
    [1.0, 0.8],
    [1.012, 0.24],
    [0.96, 0.0],
  ];
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const add = (x: number, y: number, z: number): number => {
    positions.push(x, y, z);
    uvs.push((x / radius + 1) * 0.5, (z / radius + 1) * 0.5);
    return positions.length / 3 - 1;
  };
  const centre = add(0, thickness, 0);
  const starts: number[] = [];
  for (const [u, hf] of rings) {
    starts.push(positions.length / 3);
    for (let s = 0; s < segs; s++) {
      const theta = (s / segs) * TAU;
      const r = R(theta) * u;
      add(Math.cos(theta) * r, thickness * hf, Math.sin(theta) * r);
    }
  }
  for (let s = 0; s < segs; s++) indices.push(centre, starts[0] + ((s + 1) % segs), starts[0] + s);
  for (let j = 0; j < rings.length - 1; j++) {
    for (let s = 0; s < segs; s++) {
      const s1 = (s + 1) % segs;
      const a = starts[j] + s;
      const b = starts[j] + s1;
      const c = starts[j + 1] + s;
      const d = starts[j + 1] + s1;
      indices.push(a, b, c, b, d, c);
    }
  }
  // Bottom centre fan closes the slab so it is watertight from below (thickness = 0.04 m exact).
  const bottom = add(0, 0, 0);
  const last = starts[rings.length - 1];
  for (let s = 0; s < segs; s++) indices.push(bottom, last + s, last + ((s + 1) % segs));
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Stepping stones: three irregular slabs, each 0.28 m diameter and 0.04 m thick. */
function createSteppingStones(): THREE.Group {
  const mats = getMaterials();
  const group = new THREE.Group();
  group.name = 'stepping-stones';
  const slabs: [number, number, number, number, number, THREE.Material][] = [
    [-0.285, 0.045, 0.28, 0.25, 7, mats.stoneA],
    [0.0, -0.035, 0.275, -0.35, 19, mats.stoneB],
    [0.285, 0.045, 0.28, 0.5, 31, mats.stoneDark],
  ];
  for (const [x, z, diameter, rot, seed, mat] of slabs) {
    const stone = mesh(buildSlabGeometry(diameter / 2, 0.04, seed), mat, 'stepping-stone');
    stone.position.set(x, 0, z);
    stone.rotation.y = rot;
    group.add(stone);
  }
  return finalizeGroup(group);
}

// ───────────────────────────── Library ─────────────────────────────

export const OBJECT_CATEGORY_LABELS: Record<ObjectCategory, string> = {
  rocks: 'Rocks',
  stone: 'Stone & Water',
  plants: 'Trees & Moss',
  structures: 'Fence',
};

function rockDef(shape: RockShape, size: keyof typeof ROCK_SIZES): ObjectDef {
  const s = ROCK_SIZES[size];
  return {
    id: `rock-${shape}-${size}`,
    label: `${SHAPE_LABEL[shape]} ${s.short}`,
    create: () => createRock(shape, size),
    defaultScale: 1,
    minScale: 0.6,
    maxScale: 1.6,
    category: 'rocks',
    sizeLabel: `${s.label} · ${Math.round(s.size * 100)} cm`,
    footprint: s.footprint,
    depression: 1,
    icon: icon(SHAPE_ICON[shape]),
  };
}

export const OBJECT_LIBRARY: ObjectDef[] = [
  // 3 shapes × 3 sizes = 9 rocks.
  rockDef('round', 'small'),
  rockDef('round', 'medium'),
  rockDef('round', 'large'),
  rockDef('flat', 'small'),
  rockDef('flat', 'medium'),
  rockDef('flat', 'large'),
  rockDef('jagged', 'small'),
  rockDef('jagged', 'medium'),
  rockDef('jagged', 'large'),

  {
    id: 'stone-lantern',
    label: 'Stone Lantern',
    create: createStoneLantern,
    defaultScale: 1,
    minScale: 0.7,
    maxScale: 1.4,
    category: 'stone',
    sizeLabel: '0.55 m tall',
    footprint: 0.2,
    depression: 1,
    icon: icon('<path d="M4 9l8-6 8 6"/><path d="M6.5 9h11"/><rect x="9" y="9" width="6" height="6"/><path d="M7 15h10l-1.5 5h-7z"/><path d="M12 3v-1"/>'),
  },
  {
    id: 'water-basin',
    label: 'Water Basin',
    create: createWaterBasin,
    defaultScale: 1,
    minScale: 0.75,
    maxScale: 1.4,
    category: 'stone',
    sizeLabel: 'Ø 45 cm · 0.28 m',
    footprint: 0.24,
    depression: 1,
    icon: icon('<path d="M4 11h16c0 4.8-3.2 8-8 8s-8-3.2-8-8z"/><path d="M7.5 11c0-1.2 2-1.8 4.5-1.8s4.5.6 4.5 1.8"/><path d="M6 19.5h12"/>'),
  },
  {
    id: 'arched-bridge',
    label: 'Arched Bridge',
    create: createArchedBridge,
    defaultScale: 1,
    minScale: 0.7,
    maxScale: 1.4,
    category: 'stone',
    sizeLabel: '0.90 m · peak 0.22 m',
    footprint: 0.48,
    depression: 1,
    icon: icon('<path d="M2.5 17c2.5-5 5.5-7.5 9.5-7.5s7 2.5 9.5 7.5"/><path d="M2.5 17h19"/><path d="M6 13.5h12M8 11.2h8"/>'),
  },
  {
    id: 'stepping-stones',
    label: 'Stepping Stones',
    create: createSteppingStones,
    defaultScale: 1,
    minScale: 0.7,
    maxScale: 1.4,
    category: 'stone',
    sizeLabel: '3 × Ø 28 cm · 4 cm',
    footprint: 0.45,
    depression: 1,
    icon: icon('<ellipse cx="6.5" cy="14.5" rx="3.4" ry="2.2"/><ellipse cx="13" cy="9.5" rx="3.1" ry="2"/><ellipse cx="18.5" cy="15.5" rx="2.8" ry="1.9"/>'),
  },

  {
    id: 'pine-bonsai',
    label: 'Pine Bonsai',
    create: createPineBonsai,
    defaultScale: 1,
    minScale: 0.75,
    maxScale: 1.35,
    category: 'plants',
    sizeLabel: '0.70 m tall',
    footprint: 0.33,
    depression: 1,
    icon: icon('<path d="M12 21V9"/><path d="M12 13c-3.5 0-6-1.5-7-4"/><path d="M12 11c3.2 0 5.5-1.4 6.5-3.8"/><path d="M5 8.5c1-2.4 3.4-3.8 6.2-3.8 3 0 5.3 1.4 6.2 3.8-1.4 1.4-3.6 2.1-6.2 2.1s-4.8-.7-6.2-2.1z"/><path d="M8 4.5c.8-1.8 2.3-2.8 4-2.8s3.2 1 4 2.8"/>'),
  },
  {
    id: 'moss-patch',
    label: 'Moss Patch',
    create: () => createMoss('single'),
    defaultScale: 1,
    minScale: 0.5,
    maxScale: 2,
    category: 'plants',
    sizeLabel: 'Ø 40 cm · 12 mm',
    footprint: 0.21,
    depression: 1,
    icon: icon('<path d="M4 15c0-4 3-7.5 8-7.5s8 3.5 8 7.5c0 2.2-2 3.8-4.8 3.8-1.6 0-2.4-.6-3.2-.6s-1.6.6-3.2.6C6 18.8 4 17.2 4 15z"/><circle cx="9" cy="12" r=".7" fill="currentColor"/><circle cx="14" cy="10.5" r=".7" fill="currentColor"/><circle cx="15.5" cy="14" r=".7" fill="currentColor"/>'),
  },
  {
    id: 'moss-twin',
    label: 'Moss Twin',
    create: () => createMoss('twin'),
    defaultScale: 1,
    minScale: 0.5,
    maxScale: 2,
    category: 'plants',
    sizeLabel: 'Ø 40 cm · 12 mm',
    footprint: 0.21,
    depression: 1,
    icon: icon('<path d="M3 14c0-2.8 2-5 4.8-5 1.8 0 3 1 3.8 2.2C12.8 9.6 14.6 8.4 17 8.6c2.6.2 4.2 2.4 4 5-.2 2.2-2.2 3.8-5 3.8-1.6 0-2.5-.5-3.4-.5s-2 .6-3.6.6C5 17.5 3 16.2 3 14z"/>'),
  },

  {
    id: 'bamboo-fence',
    label: 'Bamboo Fence',
    create: createBambooFence,
    defaultScale: 1,
    minScale: 0.7,
    maxScale: 1.4,
    category: 'structures',
    sizeLabel: '1.0 m × 0.35 m',
    footprint: 0.52,
    depression: 1,
    icon: icon('<path d="M4 20V5M8.5 20V6M12 20V4.5M15.5 20V6M20 20V5"/><path d="M3 9h18M3 15h18"/>'),
  },
];

const DEF_BY_ID = new Map<string, ObjectDef>(OBJECT_LIBRARY.map((d) => [d.id, d]));

export function getObjectDef(type: string): ObjectDef | undefined {
  return DEF_BY_ID.get(type);
}

/** Footprint radius in world metres for a placed object. */
export function objectRadius(type: string, scale: number): number {
  const def = DEF_BY_ID.get(type);
  return (def ? def.footprint : 0.2) * scale;
}

export function isMossType(type: string): boolean {
  return type === 'moss-patch' || type === 'moss-twin';
}

export function isRockType(type: string): boolean {
  return type.startsWith('rock-');
}

/** True when overlap between two object types is allowed (only moss + rock pairs). */
export function overlapAllowed(typeA: string, typeB: string): boolean {
  return (isMossType(typeA) && isRockType(typeB)) || (isMossType(typeB) && isRockType(typeA));
}
