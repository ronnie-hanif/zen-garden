import * as THREE from 'three';

export type LightingPreset = 'morning' | 'noon' | 'golden' | 'moonlit';

export interface LightingMeta {
  id: LightingPreset;
  label: string;
  blurb: string;
  swatch: [string, string];
}

export const LIGHTING_PRESETS: LightingMeta[] = [
  { id: 'morning', label: 'Morning', blurb: 'Soft east light', swatch: ['#d9d3c2', '#f2c991'] },
  { id: 'noon', label: 'Noon', blurb: 'Clear high sun', swatch: ['#e8dfc8', '#fff3da'] },
  { id: 'golden', label: 'Golden Hour', blurb: 'Low amber glow', swatch: ['#c8864c', '#ffb46b'] },
  { id: 'moonlit', label: 'Moonlit', blurb: 'Cool still night', swatch: ['#243044', '#a9c4ff'] },
];

interface Rig {
  sun: THREE.DirectionalLight;
  fill: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  ambient: THREE.AmbientLight;
}

interface PresetConfig {
  /** Vertical backdrop gradient: [top colour, bottom colour]. */
  background: [string, string];
  exposure: number;
  sun: { color: string; intensity: number; position: [number, number, number] };
  fill: { color: string; intensity: number; position: [number, number, number] };
  hemi: { sky: string; ground: string; intensity: number };
  ambient: { color: string; intensity: number };
  /** Ground clearing palette: near-tray colour -> mid distance; outer = backdrop horizon. */
  ground: { inner: string; mid: string };
  shadowRadius: number;
  /** Depth haze matched to the backdrop horizon: light fog fades far silhouettes instead of cutting off. */
  fog: { near: number; far: number };
  /** Distant garden silhouette colours (near / mid / far layers). */
  world: { near: string; mid: string; far: string };
  /** Faked highlight bloom: additive sun-glow sprite colour + opacity. */
  glow: { color: string; opacity: number };
}

// Tuned against the Phase 5 realism screenshots: slightly lower key light and exposure
// keeps the sand palette (#d9c9a3 / #b8a67e / #efe3c2) from clipping under ACES,
// while hemisphere/ground fill preserves detail in shadows.
const CONFIG: Record<LightingPreset, PresetConfig> = {
  morning: {
    // Ethereal dawn: soft lavender-blue sky melting into peach-cream horizon haze.
    background: ['#7e8aa0', '#f3ddc6'],
    exposure: 1.0,
    sun: { color: '#ffe3c4', intensity: 2.0, position: [2.9, 4.3, -1.6] },
    fill: { color: '#cdd7ec', intensity: 0.42, position: [-3.2, 2.4, 2.0] },
    hemi: { sky: '#e3e6ee', ground: '#7b6a55', intensity: 0.62 },
    ambient: { color: '#ffead6', intensity: 0.14 },
    ground: { inner: '#625d53', mid: '#a79c8b' },
    shadowRadius: 9,
    fog: { near: 9, far: 56 },
    world: { near: '#7b8072', mid: '#a3a292', far: '#d4c5b6' },
    glow: { color: '#ffd9b0', opacity: 0.3 },
  },
  noon: {
    // Clear high sun, soft pastel blue sky and warm cream haze (neutral scoring preset).
    background: ['#97a5b4', '#ece3d3'],
    exposure: 1.0,
    sun: { color: '#fff1dc', intensity: 2.25, position: [2.6, 6.0, 2.4] },
    fill: { color: '#cbd8e8', intensity: 0.36, position: [-3.0, 2.4, -2.2] },
    hemi: { sky: '#e6edf4', ground: '#948672', intensity: 0.55 },
    ambient: { color: '#fff5e8', intensity: 0.1 },
    ground: { inner: '#77716a', mid: '#b3aa9c' },
    shadowRadius: 9,
    fog: { near: 9, far: 56 },
    world: { near: '#7d8677', mid: '#a2a594', far: '#d6cec0' },
    glow: { color: '#fff2da', opacity: 0.22 },
  },
  golden: {
    // Dusk rose-amber: mauve sky, glowing apricot horizon, long soft shadows.
    background: ['#7f6b8c', '#f2bd94'],
    exposure: 1.08,
    sun: { color: '#ffc193', intensity: 2.6, position: [3.4, 2.6, -2.2] },
    fill: { color: '#a4b6dc', intensity: 0.4, position: [-3.0, 2.0, 2.2] },
    hemi: { sky: '#f0c9ab', ground: '#70594a', intensity: 0.58 },
    ambient: { color: '#ffd8ad', intensity: 0.13 },
    ground: { inner: '#78685e', mid: '#b89b88' },
    shadowRadius: 10,
    fog: { near: 9, far: 56 },
    world: { near: '#84716a', mid: '#ad9384', far: '#e6bfa6' },
    glow: { color: '#ffc18a', opacity: 0.42 },
  },
  moonlit: {
    // Cool slate night, never pure black; moon-blue haze and lantern warmth.
    background: ['#1c2438', '#3d4459'],
    exposure: 1.16,
    sun: { color: '#b3c8f2', intensity: 1.45, position: [2.6, 4.4, -1.8] },
    fill: { color: '#7d93c2', intensity: 0.42, position: [-3.2, 2.0, 2.8] },
    hemi: { sky: '#3d4a68', ground: '#22242c', intensity: 0.62 },
    ambient: { color: '#a9bce4', intensity: 0.18 },
    ground: { inner: '#242832', mid: '#3b4254' },
    shadowRadius: 9,
    fog: { near: 8, far: 52 },
    world: { near: '#2e3546', mid: '#3d465b', far: '#555e76' },
    glow: { color: '#bcd2ff', opacity: 0.26 },
  },
};

function ensureRig(scene: THREE.Scene): Rig {
  const existing = scene.getObjectByName('light-rig');
  if (existing && existing.userData.rig) return existing.userData.rig as Rig;

  const rigGroup = new THREE.Group();
  rigGroup.name = 'light-rig';

  const sun = new THREE.DirectionalLight('#fff2dc', 3);
  sun.name = 'sun';
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 0.5;
  sun.shadow.camera.far = 16;
  // Slightly wider than the tray so the overhanging branch casts dappled shade onto the sand.
  sun.shadow.camera.left = -3.1;
  sun.shadow.camera.right = 3.1;
  sun.shadow.camera.top = 2.8;
  sun.shadow.camera.bottom = -2.8;
  sun.shadow.bias = -0.00035;
  sun.shadow.normalBias = 0.022;
  sun.target.position.set(0, 0.08, 0);
  rigGroup.add(sun);
  rigGroup.add(sun.target);

  const fill = new THREE.DirectionalLight('#c6d4e8', 0.4);
  fill.name = 'fill';
  fill.target.position.set(0, 0.08, 0);
  rigGroup.add(fill);
  rigGroup.add(fill.target);

  const hemi = new THREE.HemisphereLight('#dfe8f2', '#8a7a62', 0.6);
  hemi.name = 'hemi';
  rigGroup.add(hemi);

  const ambient = new THREE.AmbientLight('#fff4e4', 0.12);
  ambient.name = 'ambient';
  rigGroup.add(ambient);

  scene.add(rigGroup);
  rigGroup.userData.rig = { sun, fill, hemi, ambient } satisfies Rig;
  return rigGroup.userData.rig as Rig;
}

const backdropCache = new Map<string, THREE.CanvasTexture>();

/**
 * Smooth vertical studio-backdrop gradient (procedural canvas). Replaces the flat
 * clear colour so the low-angle view has a soft horizon instead of a hard band,
 * while keeping fog off.
 */
function getBackdrop(top: string, bottom: string): THREE.CanvasTexture {
  const key = `${top}|${bottom}`;
  const cached = backdropCache.get(key);
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, top);
    g.addColorStop(0.48, bottom);
    g.addColorStop(1, bottom);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 16, 256);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  backdropCache.set(key, tex);
  return tex;
}

/**
 * Applies one of four lighting moods to the scene. Creates the light rig on
 * first use. Soft shadows use PCF filtering (three r188 replaced the old
 * PCFSoftShadowMap with PCFShadowMap + shadow.radius).
 */
export function applyLighting(scene: THREE.Scene, preset: LightingPreset): void {
  const cfg = CONFIG[preset] ?? CONFIG.noon;
  const rig = ensureRig(scene);

  scene.background = getBackdrop(cfg.background[0], cfg.background[1]);
  // Depth haze matched to the backdrop horizon colour: far silhouettes and the ground
  // dissolve softly instead of ending at a hard line. Near limit keeps the tray crisp.
  scene.fog = new THREE.Fog(cfg.background[1], cfg.fog.near, cfg.fog.far);
  scene.userData.lighting = preset;
  scene.userData.exposure = cfg.exposure;
  // Main.ts builds the ground-clearing radial falloff from this palette so the near
  // ground dissolves into the backdrop horizon colour instead of ending at a hard edge.
  scene.userData.groundPalette = { inner: cfg.ground.inner, mid: cfg.ground.mid, outer: cfg.background[1] };
  scene.userData.worldPalette = cfg.world;
  scene.userData.glow = cfg.glow;
  scene.userData.sunPosition = cfg.sun.position;

  rig.sun.color.set(cfg.sun.color);
  rig.sun.intensity = cfg.sun.intensity;
  rig.sun.position.set(...cfg.sun.position);

  rig.fill.color.set(cfg.fill.color);
  rig.fill.intensity = cfg.fill.intensity;
  rig.fill.position.set(...cfg.fill.position);

  rig.hemi.color.set(cfg.hemi.sky);
  rig.hemi.groundColor.set(cfg.hemi.ground);
  rig.hemi.intensity = cfg.hemi.intensity;

  rig.ambient.color.set(cfg.ambient.color);
  rig.ambient.intensity = cfg.ambient.intensity;

  rig.sun.shadow.radius = cfg.shadowRadius;
}

/** Warm glow for stone lantern windows, dimmer by day and brighter under moonlight. */
export function lanternGlow(preset: LightingPreset): number {
  return preset === 'moonlit' ? 1.0 : preset === 'golden' ? 0.85 : preset === 'morning' ? 0.55 : 0.35;
}
