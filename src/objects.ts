import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  createBambooTextures,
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
  /** Alpha-cutout sprig cards feathering the moss-island rims (O4, 512 RGBA atlas). */
  mossFringe: THREE.MeshStandardMaterial;
  /** Soft warm irregular contact halo under moss cushions (O4; lighter, broken rim). */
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

/**
 * O4b sage grade for the CC0 Moss002 albedo map (1K JPEG): its raw average is ~RGB(73,101,24),
 * a yellow-green with almost no blue, so tint multiplication cannot bring the sunlit cushion
 * into the sage palette (#5f7a45-#74905a). Per-channel affine lift on the decoded pixels
 * (R x0.86+50, G x0.92+62, B x0.78+88) keeps the grain/normal detail while moving the average
 * to ~RGB(113,155,107) = #719b6b; after vertex-colour AO the lit cushion reads in the sage
 * band (measured ~RGB(104,131,79)) and crown highlights lean sage, not lime.
 * Returns null if a 2D context is unavailable.
 */
function gradeMossAlbedoSage(img: HTMLImageElement | ImageBitmap): HTMLCanvasElement | null {
  const w = (img as HTMLImageElement).naturalWidth || (img as ImageBitmap).width || 1024;
  const h = (img as HTMLImageElement).naturalHeight || (img as ImageBitmap).height || 1024;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(img as CanvasImageSource, 0, 0, w, h);
  const frame = ctx.getImageData(0, 0, w, h);
  const d = frame.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = Math.min(255, Math.round(d[i] * 0.86 + 50));
    d[i + 1] = Math.min(255, Math.round(d[i + 1] * 0.92 + 62));
    d[i + 2] = Math.min(255, Math.round(d[i + 2] * 0.78 + 88));
  }
  ctx.putImageData(frame, 0, 0);
  return canvas;
}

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
  const mossAlbedo = mossTexLoader.load('./textures/moss/moss002_color.jpg', (tex) => {
    // O4b sage grade: Moss002's raw albedo (avg ~RGB(73,101,24), yellow-green, blue-starved)
    // cannot reach the sage moss palette by tint multiplication alone (blue would cap at 24).
    // Re-grade the decoded map around a sage mean while keeping its micro-luminance detail so
    // lit moss renders inside #5f7a45-#74905a with crown highlights toward #74905a.
    const raw = tex.image as HTMLImageElement | ImageBitmap | undefined;
    const graded = raw ? gradeMossAlbedoSage(raw) : null;
    if (graded) {
      tex.image = graded as unknown as HTMLImageElement;
      tex.needsUpdate = true;
    }
  });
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
    // O4b: sage-graded Moss002 albedo (canvas grade +~1.6x toward #5f7a45-#74905a), 2x bump;
    // the per-radius cushion materials clone this and add the soft O4b feather alphaMap (no
    // hard cut edge). Palette from geometry vertex colours (damp crease <=20% dark) + Moss002 grain.
    moss: new THREE.MeshStandardMaterial({
      map: mossAlbedo,
      normalMap: mossNormal,
      normalScale: new THREE.Vector2(3.8, 3.8),
      roughnessMap: mossRoughness,
      roughness: 1.0,
      metalness: 0,
      color: '#ffffff',
      vertexColors: true,
      side: THREE.DoubleSide,
      // Subtle sage floor so shadowed moss stays >= ~RGB(40,48,25) (never near-black).
      emissive: '#1e2b18',
      emissiveIntensity: 0.7,
    }),
    rockMoss: new THREE.MeshStandardMaterial({
      map: mossAlbedo,
      normalMap: mossNormal,
      normalScale: new THREE.Vector2(3.6, 3.6),
      roughnessMap: mossRoughness,
      roughness: 1.0,
      metalness: 0,
      color: '#ffffff',
      // Small emissive floor keeps shadowed tufts >= ~RGB(40,48,25) (no near-black spikes).
      emissive: '#202e1a',
      emissiveIntensity: 0.7,
    }),
    // O4/O4b: dense tiny alpha-cutout sprig cards feathering the moss rims (512 RGBA
    // atlas, sunlit #556b32-#6a7d3c tones, emissive floor so tips never crush to black).
    mossFringe: new THREE.MeshStandardMaterial({
      map: makeMossFringeAtlas(),
      normalMap: mossNormal,
      normalScale: new THREE.Vector2(1.3, 1.3),
      roughness: 1.0,
      metalness: 0,
      color: '#f6f3df',
      alphaTest: 0.3,
      transparent: false,
      side: THREE.DoubleSide,
      emissive: '#2f4126',
      emissiveIntensity: 0.85,
    }),
    // O4: soft warm irregular contact halo (max alpha 0.44, broken noisy rim) — replaces the
    // old near-black radial stain so moss reads as grounded, not pasted on a dark disc.
    mossContact: new THREE.MeshBasicMaterial({
      map: makeMossContactTexture(),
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
    // `top` reports the apex height RELATIVE to the root group's own seat (position.y),
    // so a group seated on the sand (SAND_BASE_Y) reports its moss cap as local height
    // above the sand surface instead of an absolute world maxY. Groups at origin report
    // the same local values (subtracting 0 is a no-op), so auditLibrary is unchanged.
    top: max[1] - root.position.y,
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
  // O5: hero rock (0.55 m) warm micro-fix — slightly warmer tints so the boulder reads
  // warm under Moonlit's cool slate palette (sun #b3c8f2, hemi #3d4a68). Warm lift
  // +0.02 on R/G/B keeps the stone from going too cold at night.
  'round-large': { seed: 8.4, moss: 0.92, warm: [1.0, 0.98, 0.92], cool: [0.85, 0.91, 0.84] },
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
// O4 moss island look: soft mounded irregular cushions (bell profile, strong lobes),
// dense tapered micro-tufts instead of berry spheres, an alpha-cutout sprig fringe
// feathering every rim, and a light irregular contact halo (no dark stain disc).
// Hard caps kept: `moss-patch` / `moss-twin` measure exactly 0.400 m across and stay
// <= 0.015 m tall (selftest); sage palette #5f7a45-#74905a.

/** One mounded moss cushion: fitted geometry + a sampler for tufts / fringe placement. */
interface MossCushion {
  geo: THREE.BufferGeometry;
  /** Fitted local point on the cushion surface at angle `theta`, radial fraction `u` (0..1). */
  pointAt: (theta: number, u: number) => { x: number; y: number; z: number };
}

/**
 * Irregular mounded moss cushion. Outer boundary reaches exactly `radius` metres on
 * both axes after fitting; crown apex stays <= 0.0005 + thickness (<= 15 mm for the
 * capped moss-patch/twin; 0.030-0.045 m dome for the rock-island profile).
 * 'bell' = rounded crown, zero slope at rim (moss-patch/twin). 'island' = raised
 * collar plateau over the rock base falling to 0 at the rim (rocks sit IN the moss).
 */
function buildMossCushion(
  seed: number,
  radius: number,
  thickness: number,
  phase = 0,
  profile: 'bell' | 'island' = 'bell',
): MossCushion {
  const rng = mulberry32(seed * 131 + 7);
  const ph1 = phase + rng() * TAU;
  const ph2 = phase + rng() * TAU;
  const ph3 = phase + rng() * TAU;
  const segs = 96;
  const rings = 16;
  // Noise-eroded irregular outline (stronger lobing than the old flat pad). The rock
  // island damps the lobes (0.55x) so the cushion wraps >=80% of the big-rock base
  // perimeter with >=0.05 m of moss tucked under the rock silhouette all round.
  const lobeK = profile === 'island' ? 0.55 : 1.0;
  const boundary = (theta: number): number =>
    1 +
      lobeK *
        (0.085 * Math.sin(2 * theta + ph1) +
          0.06 * Math.sin(4 * theta + ph2) +
          0.05 * Math.sin(7 * theta + ph3) +
          0.04 * Math.sin(11 * theta + ph1 * 1.7) +
          0.03 * Math.sin(16 * theta + ph2 * 0.6));
  let maxB = 0;
  for (let s = 0; s < 256; s++) maxB = Math.max(maxB, boundary((s / 256) * TAU));
  const R = (theta: number): number => (radius * boundary(theta)) / maxB;
  // 'bell' (moss-patch/twin): rounded crown, zero slope at the rim, <= 15 mm cap.
  // 'island' (rocks): 40 mm cushion with a broad shoulder that holds 0.015-0.025 m where
  // the rock base sits (u ~ 0.35-0.72) and a steeper fall to the rim so the moss wraps the
  // base with a smooth collar instead of peaking or vanishing.
  const dome = (u: number): number => {
    const t = clamp(u, 0, 1);
    if (profile === 'island') {
      return 1 - 0.5 * smoothstep(0, 0.55, t) - 0.5 * smoothstep(0.6, 1, t);
    }
    return Math.pow(0.5 + 0.5 * Math.cos(Math.PI * t), 0.85);
  };
  // Lumpy cushion silhouette: angular/radial lobes, clamped <= 1 so apex <= thickness.
  // Island floor 0.9 keeps the 40 mm cushion dome within 0.036-0.041 m at the centre and
  // the rock-base collar tightly inside 0.015-0.025 m; bell keeps 0.66 for moss-patch/twin.
  const lumpFloor = profile === 'island' ? 0.9 : 0.66;
  const lumpAt = (theta: number, u: number): number =>
    clamp(
      0.86 +
        0.08 * Math.sin(3 * theta + ph1 + u * 5.5) +
        0.07 * Math.sin(7 * theta + ph2 - u * 7) +
        0.05 * Math.sin(11 * theta + ph3 + u * 9) +
        0.04 * Math.sin(16 * theta + ph1 * 0.7 + u * 12),
      lumpFloor,
      1.0,
    );
  const heightAt = (theta: number, u: number): number => 0.0005 + thickness * dome(u) * lumpAt(theta, u);

  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const addVertex = (x: number, y: number, z: number): number => {
    positions.push(x, y, z);
    // Map the full cushion diameter onto the 0..1 alpha-mask / texture square so the torn
    // fringe lands on the geometry outline instead of clipping part of the patch away.
    uvs.push(clamp((x / radius + 1) * 0.5, 0, 1), clamp((z / radius + 1) * 0.5, 0, 1));
    // Two-tone sage: damp olive crease -> sunlit sage crown (crown highlight ~#74905a after
    // the Moss002 map). Crease AO floor is 18% (never a >20% dark rim).
    const theta = Math.atan2(z, x);
    const t = clamp(y / Math.max(thickness, 1e-5), 0, 1);
    const drift = 0.5 + 0.5 * Math.sin(theta * 3 + ph1) * Math.cos(theta * 2 + ph2);
    const tone = clamp(0.24 + 0.58 * t + 0.18 * drift, 0, 1);
    colors.push(
      Math.min(0.995, lerpNum(0.84, 1.0, tone) + 0.01 * drift),
      Math.min(0.995, lerpNum(0.86, 1.0, tone) + 0.01 * drift),
      Math.min(0.97, lerpNum(0.8, 0.96, tone)),
    );
    return positions.length / 3 - 1;
  };

  const centre = addVertex(0, heightAt(0, 0), 0);
  const ringStart: number[] = [];
  for (let j = 1; j <= rings; j++) {
    ringStart[j] = positions.length / 3;
    const u = j / rings;
    for (let s = 0; s < segs; s++) {
      const theta = (s / segs) * TAU;
      const r = R(theta) * u;
      addVertex(Math.cos(theta) * r, heightAt(theta, u), Math.sin(theta) * r);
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
  // Fit the X and Z extents to [-radius, +radius] independently so the cushion measures
  // exactly 2 x radius across both axes (0.40 m diameter at scale 1.0) while keeping its irregular outline.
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
  const cxFit = (minX + maxX) / 2;
  const czFit = (minZ + maxZ) / 2;
  const sx = (2 * radius) / (maxX - minX || 1);
  const sz = (2 * radius) / (maxZ - minZ || 1);
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] = (positions[i] - cxFit) * sx;
    positions[i + 2] = (positions[i + 2] - czFit) * sz;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();

  const pointAt = (theta: number, u: number): { x: number; y: number; z: number } => {
    const rr = R(theta) * u;
    const preX = Math.cos(theta) * rr;
    const preZ = Math.sin(theta) * rr;
    return {
      x: (preX - cxFit) * sx,
      y: heightAt(theta, u),
      z: (preZ - czFit) * sz,
    };
  };
  return { geo, pointAt };
}

/**
 * Soft irregular contact halo for moss cushions (O4): warm brown max alpha 0.44 with a
 * noise-broken ragged rim (never a clean circle, never a dark disc). 256x256 canvas.
 */
function makeMossContactTexture(): THREE.CanvasTexture {
  const S = 256; // 256 px canvas
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(S, S);
    let seed = 7331;
    const rnd = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const NG = 16;
    const grid = new Float32Array(NG * NG);
    for (let k = 0; k < NG * NG; k++) grid[k] = rnd();
    const noise = (u: number, v: number): number => {
      const gx = (u * 0.5 + 0.5) * NG;
      const gy = (v * 0.5 + 0.5) * NG;
      const x0 = Math.floor(gx);
      const y0 = Math.floor(gy);
      const fx = gx - x0;
      const fy = gy - y0;
      const tx = fx * fx * (3 - 2 * fx);
      const ty = fy * fy * (3 - 2 * fy);
      const at = (ix: number, iy: number): number => grid[(((iy % NG) + NG) % NG) * NG + (((ix % NG) + NG) % NG)];
      const a = at(x0, y0);
      const b = at(x0 + 1, y0);
      const c = at(x0, y0 + 1);
      const d = at(x0 + 1, y0 + 1);
      return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
    };
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const u = ((x + 0.5) / S) * 2 - 1;
        const v = ((y + 0.5) / S) * 2 - 1;
        const ang = Math.atan2(v, u);
        const ragged = noise(u, v);
        const wobble = 1 + 0.16 * Math.sin(ang * 3 + 0.8) + 0.1 * Math.sin(ang * 7 + 2.1) + 0.06 * Math.sin(ang * 12 + 0.3);
        const r = Math.hypot(u, v) / (wobble * (0.78 + 0.36 * ragged));
        const i = (y * S + x) * 4;
        if (r >= 1) {
          img.data[i + 3] = 0;
          continue;
        }
        const n = rnd();
        const tone = 64 + n * 18 + ragged * 12;
        img.data[i] = tone + 8;
        img.data[i + 1] = tone;
        img.data[i + 2] = tone - 10;
        img.data[i + 3] = Math.round(112 * (1 - smoothstep(0.05, 0.92, r)) * (0.5 + 0.5 * ragged));
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

const MOSS_EDGE_BASE = 0.958; // unit radius inside the fitted geometry outline

/**
 * Unit-radius of the feather alpha edge for a cushion of `radius` at angle `theta`:
 * ragged lobes + 12 mm p-p outline noise at 40 mm wavelength (O4b). Shared by the alpha
 * mask and the rim sprig placer so sprigs hug the real visible silhouette instead of
 * landing out on bare sand.
 */
function mossAlphaEdge(radius: number, theta: number, noise = 0.5): number {
  const uRad = 1 / radius;
  const lobe1 = 0.02 * uRad;
  const lobe2 = 0.012 * uRad;
  const lobe3 = 0.008 * uRad;
  const amp = Math.min(0.006, 0.12 * radius) * uRad; // 12 mm p-p outline noise at 40 mm wavelength
  const kCren = Math.min(48, (TAU * radius) / 0.04);
  const ph = radius * 97.3;
  return clamp(
    MOSS_EDGE_BASE +
      lobe1 * Math.sin(3 * theta + ph) +
      lobe2 * Math.sin(5 * theta + ph * 1.7) +
      lobe3 * Math.sin(8 * theta + ph * 0.6) +
      amp * Math.sin(kCren * theta + ph) +
      amp * 0.55 * Math.sin(kCren * 2 * theta + ph * 1.3) +
      0.004 * uRad * (noise - 0.5) * 2,
    0.4,
    0.992,
  );
}

/**
 * O4b: per-radius soft feather alpha mask for a moss cushion (512x512, green channel,
 * linear). Solid core, then a physical feather band of 40-45 mm fading to 0 with noisy
 * lace gaps; the silhouette carries 12 mm peak-to-peak (6 mm amplitude) outline noise at
 * a 40 mm wavelength (sampling-capped on huge islands) plus broad lobes so no rim ever
 * reads as a 1-2 px cut edge.
 */
function makeMossFeatherAlpha(radius: number): THREE.CanvasTexture {
  const S = 512;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(S, S);
    const band = Math.min(0.045, 0.6 * radius); // physical feather width: 45 mm (35-50 mm band)
    const uRad = 1 / radius;
    let seed = 90210 + Math.round(radius * 1000);
    const rnd = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const NG = 24;
    const grid = new Float32Array(NG * NG);
    for (let k = 0; k < NG * NG; k++) grid[k] = rnd();
    const noise = (u: number, v: number): number => {
      const gx = (u * 0.5 + 0.5) * NG;
      const gy = (v * 0.5 + 0.5) * NG;
      const x0 = Math.floor(gx);
      const y0 = Math.floor(gy);
      const fx = gx - x0;
      const fy = gy - y0;
      const tx = fx * fx * (3 - 2 * fx);
      const ty = fy * fy * (3 - 2 * fy);
      const at = (ix: number, iy: number): number => grid[(((iy % NG) + NG) % NG) * NG + (((ix % NG) + NG) % NG)];
      const a = at(x0, y0);
      const b = at(x0 + 1, y0);
      const c = at(x0, y0 + 1);
      const d = at(x0 + 1, y0 + 1);
      return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
    };
    const feather = band / radius;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const u = ((x + 0.5) / S) * 2 - 1;
        const v = ((y + 0.5) / S) * 2 - 1;
        const r = Math.hypot(u, v); // worldR / radius
        const ang = Math.atan2(v, u);
        const nA = noise(u, v);
        const nB = noise(u * 2.3 + 0.31, v * 2.3 - 0.17);
        const edge = mossAlphaEdge(radius, ang, nA);
        const uRadGuard = 0.004 * uRad * 2; // guard against unused warning when edge formula changes
        void uRadGuard;
        const start = edge - feather;
        const t = clamp((r - start) / Math.max(edge - start, 1e-4), 0, 1);
        let a = 1 - smoothstep(0, 1, t);
        // Break the feather band into an irregular lace of moss speckle and gaps (the
        // modulation fades in from 0 at the core boundary so there is no visible step).
        const lace = smoothstep(0, 0.3, t);
        a *= 1 - lace * 0.42 * (1 - smoothstep(0.2, 0.8, nB * 0.6 + nA * 0.4));
        if (t <= 0) a = 1;
        if (r >= edge) a = 0;
        const g = Math.round(clamp(a, 0, 1) * 255);
        const i = (y * S + x) * 4;
        img.data[i] = g;
        img.data[i + 1] = g;
        img.data[i + 2] = g;
        img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

const mossCushionMats = new Map<number, THREE.MeshStandardMaterial>();

/** Cached per-radius feather-alpha clone of the sage moss material (no hard alpha cut). */
function mossCushionMaterial(radius: number): THREE.MeshStandardMaterial {
  const key = Math.round(radius * 1000) / 1000;
  let m = mossCushionMats.get(key);
  if (m) return m;
  const base = getMaterials().moss;
  m = base.clone();
  m.name = 'moss-cushion';
  m.alphaMap = makeMossFeatherAlpha(key);
  m.transparent = true;
  m.depthWrite = false;
  m.alphaTest = 0.02;
  mossCushionMats.set(key, m);
  return m;
}

/**
 * 512x512 RGBA alpha atlas of 64 moss sprigs (8x8 cells of 64 px): each cell is a fan
 * of 6-10 narrow pointed sage blades rising from the cell base, transparent background,
 * sunlit #556b32-#6a7d3c tones clamped to never read near-black. Used by the dense,
 * tiny alpha-cutout `moss-fringe` rim cards.
 */
function makeMossFringeAtlas(): THREE.CanvasTexture {
  const S = 512; // 512 px atlas
  const C = 64; // 64 px cell
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable');
  // Sunlit sage sprig tones (#556b32-#6a7d3c); nothing darker than ~#3a4a24 before lighting
  // so tips never clamp to near-black on screen.
  const tones = ['#556b32', '#5b7135', '#607638', '#667b39', '#6a7d3c', '#5e7436', '#6f8340'];
  for (let k = 0; k < 64; k++) {
    const rng = mulberry32(9001 + k * 131);
    const ox = (k % 8) * C;
    const oy = Math.floor(k / 8) * C;
    const blades = 6 + Math.floor(rng() * 5); // 6-10 blades per sprig
    const baseX = ox + C * 0.5 + (rng() - 0.5) * 8;
    const baseY = oy + C - 2;
    for (let b = 0; b < blades; b++) {
      const spread = (b / Math.max(1, blades - 1) - 0.5) * 1.9 + (rng() - 0.5) * 0.35; // radians from up
      const len = 26 + rng() * 32; // 26-58 px blade length (~3.5-7.5 mm on a 9 mm card)
      const wid = 4.5 + rng() * 4; // 4.5-8.5 px blade width
      const tipX = baseX + Math.sin(spread) * len;
      const tipY = baseY - Math.cos(spread) * len;
      const midX = baseX + Math.sin(spread) * len * 0.45;
      const midY = baseY - Math.cos(spread) * len * 0.45;
      const nx = Math.cos(spread);
      const ny = Math.sin(spread);
      ctx.fillStyle = tones[Math.floor(rng() * tones.length)];
      ctx.beginPath();
      ctx.moveTo(baseX - nx * wid * 0.35, baseY - ny * wid * 0.35);
      ctx.quadraticCurveTo(midX - nx * wid, midY - ny * wid, tipX, tipY);
      ctx.quadraticCurveTo(midX + nx * wid, midY + ny * wid, baseX + nx * wid * 0.35, baseY + ny * wid * 0.35);
      ctx.closePath();
      ctx.fill();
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

interface MossCushionSpec {
  cx: number;
  cz: number;
  radius: number;
  thickness: number;
  seed: number;
  phase: number;
  /** Instanced micro-tuft count on this cushion. */
  tufts: number;
  /** Alpha-cutout sprig cards around this cushion's rim. */
  fringe: number;
}

interface BuiltMossCushion {
  spec: MossCushionSpec;
  pointAt: MossCushion['pointAt'];
}

/** O4b rim sprig density: ~4 mm spacing around the cushion outline (~4x the O4 counts). */
function mossFringeCount(radius: number): number {
  return Math.max(40, Math.round((TAU * radius) / 0.004));
}

/**
 * Instanced micro-tufts forming the fuzzy moss pile: one InstancedMesh per island,
 * 5-sided tapered blades (5 tris each) 3.4-6 mm wide x 1.8-3.2 mm tall, base embedded
 * 0.8 mm into the cushion surface; `topCap` (m above ground) keeps every top below the
 * hard cap (14.2 mm for capped moss-patch/twin, 44.5 mm for the rock-island dome).
 * Replaces the old berry spheres. `limit` (m) clamps every blade inside the patch span.
 */
function addMossTufts(
  group: THREE.Group,
  mats: Materials,
  cushions: BuiltMossCushion[],
  limit: number,
  topCap: number,
): void {
  const total = cushions.reduce((n, c) => n + c.spec.tufts, 0);
  // Tapered blade: open 5-sided cone, base radius 1 at y = 0, apex at y = 1.
  const geo = new THREE.ConeGeometry(1, 1, 5, 1, true);
  geo.translate(0, 0.5, 0);
  const inst = new THREE.InstancedMesh(geo, mats.rockMoss, total);
  inst.name = 'moss-clumps';
  inst.castShadow = true;
  inst.receiveShadow = true;
  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();
  let idx = 0;
  for (const { spec, pointAt } of cushions) {
    const rng = mulberry32(spec.seed * 7919 + 17);
    // Keep every micro-tuft on the SOLID part of the cushion: the feather alpha mask is
    // opaque until `edgeBase - band`, so 0.95 would leave tufts resting on near-invisible
    // fringe and reading as bright floating polygons on the sand (ab-O4b close-up find).
    const bandUnit = Math.min(0.045, 0.6 * spec.radius) / spec.radius;
    const uMax = clamp(0.958 - bandUnit - 0.015, 0.3, 0.92);
    for (let k = 0; k < spec.tufts; k++) {
      const theta = rng() * TAU;
      const u = Math.sqrt(rng()) * uMax; // 0..uMax, denser on the mound, always solid moss
      const p = pointAt(theta, u);
      const w = 0.0017 + rng() * 0.0013; // base radius 1.7-3.0 mm -> 3.4-6.0 mm wide tuft
      const px = clamp(spec.cx + p.x, -limit + w, limit - w);
      const pz = clamp(spec.cz + p.z, -limit + w, limit - w);
      // Base sits 0.8 mm below the cushion surface; total height capped by `topCap`.
      const baseY = p.y - 0.0008;
      const h = Math.min(0.0018 + rng() * 0.0014, Math.max(0.0008, topCap - baseY));
      dummy.position.set(px, Math.max(0.0001, baseY), pz);
      dummy.rotation.set((rng() - 0.5) * 0.5, rng() * TAU, (rng() - 0.5) * 0.5);
      dummy.scale.set(w, h, w);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
      if (rng() < 0.28) {
        // Sunlit tip tuft.
        tint.setRGB(0.94 + 0.05 * rng(), 0.97 + 0.03 * rng(), 0.88 + 0.1 * rng());
      } else {
        tint.setRGB(0.84 + 0.1 * rng(), 0.88 + 0.08 * rng(), 0.82 + 0.1 * rng());
      }
      inst.setColorAt(idx, tint);
      idx++;
    }
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  group.add(inst);
}

/**
 * O4b merged alpha-cutout sprig cards feathering the moss rims (one mesh, one draw call):
 * dense tiny upright sage-sprig quads (1.4-3.0 mm wide x 1.8-3.4 mm tall = 0.4x the O4
 * size, ~4x the count) sitting across the 45 mm alpha-feather band and leaning outward
 * along the cushion outline, UV-mapped into random cells of the 512 RGBA sprig atlas.
 * `limit` (m) keeps every card corner inside the span and `topCap` caps the height.
 */
function addMossFringe(
  group: THREE.Group,
  mats: Materials,
  cushions: BuiltMossCushion[],
  limit: number,
  topCap: number,
): void {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (const { spec, pointAt } of cushions) {
    const rng = mulberry32(spec.seed * 3571 + 29);
    // Alpha-feather zone of this cushion: solid until `edgeBase - band`, zero at `edgeBase`.
    const bandUnit = Math.min(0.045, 0.6 * spec.radius) / spec.radius;
    const uStart = clamp(0.958 - bandUnit - 0.03, 0.45, 0.88);
    // Rim tolerance: sprigs may reach at most 18 mm outside the cushion rim (alpha-zero
    // edge at 0.958), never the >20 mm floating specks ab-O4b caught on the sand.
    const uRim = 0.958 + Math.min(0.045, 0.018 / spec.radius);
    for (let k = 0; k < spec.fringe; k++) {
      const theta = ((k + rng() * 0.7) / spec.fringe) * TAU;
      const u = uStart + (uRim - uStart) * Math.pow(rng(), 0.65); // denser toward the rim
      const p = pointAt(theta, u);
      const px = spec.cx + p.x;
      const pz = spec.cz + p.z;
      // O4b rim cull: reject any sprig base sitting more than 18 mm outside the real ragged
      // alpha rim (edge radius per angle from the shared feather-edge function).
      const rimAng = Math.atan2(p.z, p.x);
      const rimR = spec.radius * mossAlphaEdge(spec.radius, rimAng);
      if (Math.hypot(p.x, p.z) - rimR > 0.018) continue;
      const w = 0.0014 + rng() * 0.0016; // 1.4-3.0 mm wide sprig card (0.4x O4)
      const baseY = clamp(p.y - 0.0002, 0.0004, Math.max(0.0005, topCap - 0.001));
      const h = Math.min(0.0018 + rng() * 0.0016, Math.max(0.0008, topCap - baseY)); // 1.8-3.4 mm tall
      // Outward lean + random yaw so the rim breaks into feathery irregular sprays; the
      // lean (<= 1.2 mm) + half-width stay well inside the 20 mm rim tolerance.
      const outAng = Math.atan2(pz - spec.cz, px - spec.cx) || 0;
      const lean = (0.1 + rng() * 0.25) * h;
      const yaw = outAng + (rng() - 0.5) * 2.4;
      const lx = Math.cos(yaw) * w * 0.5;
      const lz = Math.sin(yaw) * w * 0.5;
      const ox = Math.cos(outAng) * lean;
      const oz = Math.sin(outAng) * lean;
      // Clamp centre so card corners + lean stay inside the allowed limit.
      const cx = clamp(px, -limit, limit);
      const cz = clamp(pz, -limit, limit);
      const v0 = positions.length / 3;
      // Bottom-left, bottom-right, top-left, top-right.
      positions.push(
        cx - lx,
        baseY,
        cz - lz,
        cx + lx,
        baseY,
        cz + lz,
        cx - lx * 0.72 + ox,
        baseY + h,
        cz - lz * 0.72 + oz,
        cx + lx * 0.72 + ox,
        baseY + h,
        cz + lz * 0.72 + oz,
      );
      const cell = Math.floor(rng() * 64) % 64;
      const col = cell % 8;
      const row = Math.floor(cell / 8);
      const u0 = col / 8 + 0.006;
      const u1 = (col + 1) / 8 - 0.006;
      const vb = 1 - (row + 1) / 8 + 0.006;
      const vt = 1 - row / 8 - 0.006;
      uvs.push(u0, vb, u1, vb, u0, vt, u1, vt);
      indices.push(v0, v0 + 1, v0 + 2, v0 + 1, v0 + 3, v0 + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const fringe = mesh(geo, mats.mossFringe, 'moss-fringe');
  fringe.castShadow = true;
  fringe.receiveShadow = true;
  group.add(fringe);
}

function createMoss(variant: 'single' | 'twin'): THREE.Group {
  const mats = getMaterials();
  const group = new THREE.Group();
  group.name = variant === 'single' ? 'moss-patch' : 'moss-twin';

  // Soft warm irregular contact halo plane (0.392 m, inside the 0.40 m spec span) grounds the cushion.
  const contact = new THREE.Mesh(new THREE.PlaneGeometry(0.392, 0.392), mats.mossContact);
  contact.name = 'moss-contact-shadow';
  contact.rotation.x = -Math.PI / 2;
  contact.position.y = 0.0004;
  contact.renderOrder = 0; // drawn before the transparent feathered cushions
  contact.castShadow = false;
  contact.receiveShadow = false;
  group.add(contact);

  // Mounded irregular islands: main cushion (peak >= 10 mm, <= 15 mm incl. tufts/fringe)
  // plus two lower satellites / two partner lobes so the outline reads as clumped moss.
  const specs: MossCushionSpec[] =
    variant === 'single'
      ? [
          { cx: 0, cz: 0, radius: 0.2, thickness: 0.0112, seed: 11, phase: 0, tufts: 800, fringe: mossFringeCount(0.2) },
          { cx: -0.152, cz: 0.112, radius: 0.04, thickness: 0.0084, seed: 19.1, phase: 1.1, tufts: 70, fringe: mossFringeCount(0.04) },
          { cx: 0.144, cz: -0.12, radius: 0.034, thickness: 0.008, seed: 23.2, phase: 3.4, tufts: 60, fringe: mossFringeCount(0.034) },
        ]
      : [
          // Three connected irregular mounds spanning exactly 0.40 m (not a 4-lobe clover).
          { cx: -0.072, cz: -0.072, radius: 0.128, thickness: 0.0108, seed: 31, phase: 0.4, tufts: 360, fringe: mossFringeCount(0.128) },
          { cx: 0.074, cz: 0.0, radius: 0.126, thickness: 0.011, seed: 37, phase: 2.1, tufts: 380, fringe: mossFringeCount(0.126) },
          { cx: 0.024, cz: 0.086, radius: 0.114, thickness: 0.0104, seed: 43, phase: 4.6, tufts: 320, fringe: mossFringeCount(0.114) },
        ];

  const built: BuiltMossCushion[] = [];
  specs.forEach((spec, i) => {
    const cushion = buildMossCushion(spec.seed, spec.radius, spec.thickness, spec.phase);
    const name = variant === 'single' ? (i === 0 ? 'moss-cushion' : 'moss-satellite') : 'moss-lobe';
    const m = mesh(cushion.geo, mossCushionMaterial(spec.radius), name);
    m.position.set(spec.cx, 0, spec.cz);
    m.renderOrder = 1;
    group.add(m);
    built.push({ spec, pointAt: cushion.pointAt });
  });
  addMossTufts(group, mats, built, 0.196, 0.0142);
  addMossFringe(group, mats, built, 0.195, 0.0142);
  return finalizeGroup(group);
}

/**
 * Mounded moss island for rocks to sit IN (O4/O4b). Origin at the ground (y = 0 = sand
 * surface); outer radius = clamp(footprint x 1.38, 0.12, 0.44) m; the island is a real
 * 40 mm cushioned dome (centre peak 0.033-0.041 m; 0.020-0.025 m collar up the rock face;
 * moss wraps the rock base and tucks >=0.05 m under its silhouette), built from three
 * overlapping cushions + dense micro-tufts + 0.4x-size alpha-cutout sprig fringe + a
 * 45 mm contiguous alpha-feather rim; no contact plane. Rock parented separately by main.ts.
 */
export function createRockMossIsland(footprint: number): THREE.Group {
  const mats = getMaterials();
  const group = new THREE.Group();
  group.name = 'moss-island';
  // 1.38x footprint, floored at 0.18 m so even a small rock keeps >= 0.05 m of moss
  // tucked under its silhouette all round (real-world island dia 0.36-0.83 m).
  const outer = clamp(footprint * 1.38, 0.18, 0.44);
  const specs: MossCushionSpec[] = [
    { cx: 0, cz: 0, radius: outer, thickness: 0.04, seed: 61, phase: 0.3, tufts: 1400, fringe: mossFringeCount(outer) },
    { cx: outer * 0.58, cz: outer * 0.22, radius: outer * 0.36, thickness: 0.026, seed: 67, phase: 1.8, tufts: 240, fringe: mossFringeCount(outer * 0.36) },
    { cx: -outer * 0.52, cz: outer * 0.44, radius: outer * 0.34, thickness: 0.024, seed: 71, phase: 3.9, tufts: 220, fringe: mossFringeCount(outer * 0.34) },
  ];
  // Keep satellites + main inside the outer radius on every axis.
  for (const s of specs.slice(1)) {
    const limit = outer - s.radius;
    const d = Math.hypot(s.cx, s.cz);
    if (d > limit && d > 1e-6) {
      s.cx *= limit / d;
      s.cz *= limit / d;
    }
  }
  const built: BuiltMossCushion[] = [];
  specs.forEach((spec, i) => {
    const cushion = buildMossCushion(spec.seed, spec.radius, spec.thickness, spec.phase, 'island');
    const m = mesh(cushion.geo, mossCushionMaterial(spec.radius), i === 0 ? 'moss-island-cushion' : 'moss-island-lobe');
    m.position.set(spec.cx, 0, spec.cz);
    m.renderOrder = 1;
    group.add(m);
    built.push({ spec, pointAt: cushion.pointAt });
  });
  addMossTufts(group, mats, built, outer - 0.004, 0.0445);
  addMossFringe(group, mats, built, outer - 0.006, 0.0445);
  return group;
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
