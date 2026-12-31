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
  shadowRadius: number;
}

// Tuned against the Phase 5 realism screenshots: slightly lower key light and exposure
// keeps the sand palette (#d9c9a3 / #b8a67e / #efe3c2) from clipping under ACES,
// while hemisphere/ground fill preserves detail in shadows.
const CONFIG: Record<LightingPreset, PresetConfig> = {
  morning: {
    background: ['#25231f', '#3b3630'],
    exposure: 1.0,
    sun: { color: '#ffe1bc', intensity: 2.2, position: [-3.4, 4.1, 3.0] },
    fill: { color: '#c6d4e8', intensity: 0.38, position: [3.2, 2.4, -2.0] },
    hemi: { sky: '#d8e0ec', ground: '#6d5b46', intensity: 0.56 },
    ambient: { color: '#ffe9d2', intensity: 0.12 },
    shadowRadius: 8,
  },
  noon: {
    background: ['#23211e', '#38332d'],
    exposure: 0.98,
    sun: { color: '#fff0d8', intensity: 2.3, position: [2.6, 6.0, 2.4] },
    fill: { color: '#c9d5e5', intensity: 0.34, position: [-3.0, 2.4, -2.2] },
    hemi: { sky: '#dfe8f2', ground: '#8a7a62', intensity: 0.5 },
    ambient: { color: '#fff4e4', intensity: 0.08 },
    shadowRadius: 8,
  },
  golden: {
    background: ['#221e1a', '#3f3329'],
    exposure: 1.04,
    sun: { color: '#ffb066', intensity: 2.95, position: [-4.0, 2.3, 2.7] },
    fill: { color: '#9bb1d8', intensity: 0.32, position: [3.0, 2.0, -2.4] },
    hemi: { sky: '#e9b88f', ground: '#5b4535', intensity: 0.42 },
    ambient: { color: '#ffd1a1', intensity: 0.1 },
    shadowRadius: 9,
  },
  moonlit: {
    background: ['#0e1117', '#1c2029'],
    exposure: 1.18,
    sun: { color: '#a9c4f2', intensity: 1.35, position: [-2.8, 4.4, -2.2] },
    fill: { color: '#6f86b8', intensity: 0.38, position: [3.2, 2.0, 2.8] },
    hemi: { sky: '#33415e', ground: '#16171d', intensity: 0.58 },
    ambient: { color: '#9fb4e0', intensity: 0.16 },
    shadowRadius: 8,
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
  sun.shadow.camera.left = -2.6;
  sun.shadow.camera.right = 2.6;
  sun.shadow.camera.top = 2.3;
  sun.shadow.camera.bottom = -2.3;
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
  scene.fog = null;
  scene.userData.lighting = preset;
  scene.userData.exposure = cfg.exposure;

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
