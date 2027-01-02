import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { PMREMGenerator, RenderPipeline, type WebGPURenderer } from 'three/webgpu';
import { pass, mrt, output, emissive } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import './style.css';
import { AmbientAudio } from './audio';
import { LIGHTING_PRESETS, applyLighting, lanternGlow, type LightingPreset } from './lighting';
import { autosave, isValidGarden, normalizeGardenName, saves, uniqueGardenName, type GardenSave } from './save';
import {
  OBJECT_CATEGORY_LABELS,
  OBJECT_LIBRARY,
  createRockMossIsland,
  getObjectDef,
  isRockType,
  measureGroupBounds,
  objectRadius,
  overlapAllowed,
  setLanternGlow,
  type ObjectCategory,
  type PlacedObject,
} from './objects';
import { AtmosphereParticles, createSettledPetals } from './particles';
import { createSandTextures } from './procedural';
import { createWorldDressing } from './world';
import { createWorldPassEnvironment } from './worldPass';
import {
  SAND_BASE_Y,
  SAND_HALF_D,
  SAND_HALF_W,
  SAND_NX,
  SAND_NZ,
  SandField,
  type BrushStamp,
  type DirtyRect,
} from './sand';
import {
  DEFAULT_BRUSH_SETTINGS,
  TOOLS,
  createBrushStamp,
  createObjectDepression,
  stampSpacingFor,
  type BrushSettings,
  type ToolDef,
  type ToolId,
} from './tools';
import { buildTray } from './tray';

type Renderer = THREE.WebGLRenderer | WebGPURenderer;

interface RendererInfo {
  renderer: Renderer;
  label: string;
  kind: 'webgpu' | 'webgl';
}

interface ZenDebug {
  [key: string]: any;
  ready: boolean;
  renderer: string;
  rendererKind: string;
  fps: number;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  setView: (view: string) => void;
  getDefaultCamera: () => { position: [number, number, number]; target: [number, number, number] };
  sand: SandField;
  getTool: () => ToolId;
  setTool: (id: ToolId) => void;
  heightChecksum: () => number;
  worldToScreen: (x: number, y: number, z: number) => { x: number; y: number };
  pressSand: (x: number, z: number, footprint: number, strength?: number) => void;
  getBrushInfo: () => Record<string, number | string | undefined>;
  getMode: () => 'rake' | 'build';
  setMode: (next: 'rake' | 'build') => void;
  getObjects: () => PlacedObject[];
  getSelectedId: () => string | null;
  getArmedType: () => string | null;
  placeObject: (type: string, x: number, z: number, rotationY?: number, scale?: number) => PlacedObject | null;
  removeObject: (id: string) => boolean;
  selectObject: (id: string | null) => void;
  armObject: (type: string | null) => void;
  canPlaceAt: (type: string, x: number, z: number, scale?: number, ignoreId?: string | null) => boolean;
  auditLibrary: () => Array<{ id: string; label: string; w: number; h: number; d: number; top: number; minY: number; longest: number; footprint: number }>;
  auditGrounding: (type: string) => Record<string, any> | null;
  getCurrentName: () => string;
  getLighting: () => LightingPreset;
  setLighting: (preset: LightingPreset) => void;
  captureSave: (name?: string, withThumbnail?: boolean) => GardenSave;
  applySave: (save: GardenSave) => void;
  autosaveNow: (announce?: boolean) => void;
  getRendererSettings: () => { shadowType: number; shadowsEnabled: boolean; toneMapping: number; exposure: number; backgroundIsTexture: boolean; sunIntensity: number; moonGlow: number };
  getAudio: () => { enabled: boolean; state: string; strokes: number };
  getAtmosphere: () => Record<string, any>;
  isZenIdle: () => boolean;
  particleSample: () => [number, number, number];
  playSandSound: () => void;
}

declare global {
  interface Window {
    __zen?: ZenDebug;
  }
}

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing HUD element #${id}`);
  return el as T;
};

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Replace the renderer canvas so a failed WebGPU context attempt can never poison the WebGL fallback. */
function freshCanvas(): HTMLCanvasElement {
  const old = document.getElementById('scene-canvas');
  const canvas = document.createElement('canvas');
  canvas.id = 'scene-canvas';
  canvas.setAttribute('aria-label', 'Zen sand garden tray view');
  if (old) old.replaceWith(canvas);
  else $('stage').appendChild(canvas);
  return canvas;
}

/**
 * Renderer selection, decided once at startup:
 *  1. ?renderer=webgl forces the classic WebGLRenderer (used by the selftest and as an escape hatch).
 *  2. Otherwise, if navigator.gpu yields an adapter, initialise Three's WebGPURenderer and verify its backend.
 *  3. Anything else falls back automatically to WebGLRenderer.
 */
async function createRenderer(): Promise<RendererInfo> {
  const params = new URLSearchParams(window.location.search);
  const forcedWebGL = params.get('renderer') === 'webgl';

  if (!forcedWebGL) {
    const nav = navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown | null> } };
    if (nav.gpu) {
      let hasAdapter = false;
      try {
        const adapter = await Promise.race([nav.gpu.requestAdapter(), delay(1800).then(() => null)]);
        hasAdapter = adapter !== null && adapter !== undefined;
      } catch (err) {
        console.warn('[zen] WebGPU adapter probe failed:', err);
      }

      if (hasAdapter) {
        try {
          const { WebGPURenderer: WgpuRenderer } = await import('three/webgpu');
          const canvas = freshCanvas();
          const renderer = new WgpuRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
          await Promise.race([
            renderer.init(),
            delay(9000).then(() => {
              throw new Error('WebGPU init timed out');
            }),
          ]);
          const backend = (renderer as unknown as { backend?: { isWebGPUBackend?: boolean } }).backend;
          if (backend?.isWebGPUBackend) {
            return { renderer, label: 'WebGPU', kind: 'webgpu' };
          }
          renderer.dispose();
          console.warn('[zen] WebGPURenderer silently fell back; using WebGLRenderer explicitly.');
        } catch (err) {
          console.warn('[zen] WebGPU unavailable after probe; falling back to WebGLRenderer.', err);
        }
      }
    }
  }

  const canvas = freshCanvas();
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
  });
  return {
    renderer,
    label: forcedWebGL ? 'WebGL 2 · forced' : 'WebGL 2 · fallback',
    kind: 'webgl',
  };
}

/** Three's public WebGPU typings omit the shadow autoUpdate/needsUpdate flags that both renderers support at runtime. */
interface ShadowMapControls {
  enabled: boolean;
  type: THREE.ShadowMapType;
  autoUpdate: boolean;
  needsUpdate: boolean;
}

function shadowControls(renderer: Renderer): ShadowMapControls {
  return renderer.shadowMap as unknown as ShadowMapControls;
}

function configureRenderer(renderer: Renderer): void {
  const shadows = shadowControls(renderer);
  shadows.enabled = true;
  // Three r188 removed PCFSoftShadowMap; PCFShadowMap is the current soft PCF filter (tuned via shadow.radius).
  shadows.type = THREE.PCFShadowMap;
  // Static shadow casters (tray + placed objects): only refresh the shadow map when something moves.
  shadows.autoUpdate = false;
  shadows.needsUpdate = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
}

interface ViewPreset {
  position: THREE.Vector3;
  target: THREE.Vector3;
}

/**
 * Documented default camera — the single source of truth for Reset View and first-run boot.
 * World metres: position (x, y, z) and look-at target (tx, ty, tz).
 */
export const DEFAULT_CAMERA = {
  position: { x: 0, y: 3.54, z: 4.24 },
  target: { x: 0, y: 0.08, z: 0.02 },
} as const;

// Default three-quarter view, high top-down (raking) view, and a low grazing angle.
// Reset uses DEFAULT_CAMERA so Reset View and first-run boot share one documented default.
const VIEWS: Record<string, ViewPreset> = {
  // Default three-quarter view, backed off just enough that the whole tray fits between the side panels at 1280–1440 px.
  // Values derive from DEFAULT_CAMERA, so reset lands exactly on the documented default.
  reset: {
    position: new THREE.Vector3(DEFAULT_CAMERA.position.x, DEFAULT_CAMERA.position.y, DEFAULT_CAMERA.position.z),
    target: new THREE.Vector3(DEFAULT_CAMERA.target.x, DEFAULT_CAMERA.target.y, DEFAULT_CAMERA.target.z),
  },
  top: { position: new THREE.Vector3(0, 4.98, 0.24), target: new THREE.Vector3(0, 0.09, 0.02) },
  // Low grazing view (~13° elevation): close enough to feel the objects, high enough to read the rake grooves.
  low: { position: new THREE.Vector3(2.55, 1.02, 2.95), target: new THREE.Vector3(0, 0.12, 0) },
};

// Camera-relative shading ratios for the heightfield: push grooves towards the shadowed-groove
// palette (#b8a67e) and ridges towards the highlight (#efe3c2) on top of the base sand (#d9c9a3).
// Ratios are slightly stronger than the raw palette because ACES tone mapping compresses relief.
const GROOVE_RATIO: [number, number, number] = [0.58, 0.53, 0.45];
const RIDGE_RATIO: [number, number, number] = [1.3, 1.34, 1.42];

/** Heightfield ambient occlusion strength derived from grooved/basin relief (troughs darker, ridges neutral). Tunable single constant. */
const SAND_HEIGHTFIELD_AO_STRENGTH = 0.85;
/** W4 sand micro-detail: tiled high-frequency roughness/glint sparkle strength (0 = off). */
const SAND_MICRO_SPARKLE_STRENGTH = 0.85;
/** Subtle ridge highlight lift added after the AO multiply (ridges only). */
const SAND_RIDGE_HIGHLIGHT = 0.05;

async function boot(): Promise<void> {
  const info = await createRenderer();
  const renderer = info.renderer;
  const canvas = renderer.domElement as HTMLCanvasElement;

  configureRenderer(renderer);
  const shadowState = shadowControls(renderer);
  const requestShadowUpdate = (): void => {
    shadowState.needsUpdate = true;
  };
  const rendererBadge = $('renderer-indicator');
  rendererBadge.textContent = info.label;
  rendererBadge.classList.add(info.kind === 'webgpu' ? 'webgpu' : 'webgl');
  rendererBadge.title =
    info.kind === 'webgpu'
      ? 'Rendering with the WebGPU backend of Three.js WebGPURenderer'
      : 'Rendering with Three.js WebGLRenderer (WebGPU unavailable or forced off)';

  const scene = new THREE.Scene();
  let currentLighting: LightingPreset = 'noon';
  let lightingUIHook: ((preset: LightingPreset) => void) | null = null;

  // O5: procedural scene.environment — PMREM from RoomEnvironment. Gives PBR materials
  // (rocks/stone/water) real environment reflections instead of a flat unlit look. Works on
  // both renderer paths (WebGPU and WebGL2 fallback). RoomEnvironment is procedural (no downloads).
  // O5-fix: the WebGPU-path PMREMGenerator (three/webgpu) calls renderer.hasInitialized(), which
  // WebGLRenderer lacks — so on the forced-WebGL path we use the core THREE.PMREMGenerator (from
  // 'three'), which works with WebGLRenderer directly and never throws. scene.environment stays
  // set on BOTH paths, preserving the O5 intent.
  if (info.kind === 'webgpu') {
    // O5: PMREMGenerator from three/webgpu accepts generic Renderer at runtime;
    // @types/three's strict Renderer interface blocks the union type, so cast.
    const pmrem = new PMREMGenerator(renderer as any);
    const roomEnv = new RoomEnvironment();
    scene.environment = pmrem.fromScene(roomEnv, 0.04).texture;
    pmrem.dispose();
  } else {
    // Forced WebGL path: core THREE.PMREMGenerator works with WebGLRenderer, no hasInitialized() throw.
    const pmrem = new THREE.PMREMGenerator(renderer as THREE.WebGLRenderer);
    const roomEnv = new RoomEnvironment();
    scene.environment = pmrem.fromScene(roomEnv, 0.04).texture;
    pmrem.dispose();
  }

  // Ethereal world + atmosphere: silhouettes, overhanging branch, sun halo, drifting particles.
  const world = createWorldDressing(scene);
  const particles = new AtmosphereParticles(scene);
  const settledPetals = createSettledPetals(SAND_BASE_Y);
  scene.add(settledPetals);

  // Ground beyond the tray: a huge plane textured with the CC0 Ground048 dark soil
  // (color + normal + roughness), tiled and fading into the preset haze. Lighting presets
  // warm/cool it through the scene lights and fog, so Low Angle shows real ground parallax
  // and texture instead of a flat colour wash.
  let groundMaterial: THREE.MeshStandardMaterial | null = null;
  let worldPassEnv: ReturnType<typeof createWorldPassEnvironment> | null = null;
  const updateGroundTexture = (): void => {
    if (!groundMaterial) return;
    // Preset palette still drives the far backdrop; ground relies on lit textured soil + fog.
    const palette = scene.userData.groundPalette as { inner: string; mid: string; outer: string } | undefined;
    if (palette) {
      groundMaterial.color.set('#cfc8bc').lerp(new THREE.Color(palette.mid), 0.18);
    }
    groundMaterial.needsUpdate = true;
  };

  const applyLightingPreset = (preset: LightingPreset): void => {
    currentLighting = preset;
    applyLighting(scene, preset);
    setLanternGlow(lanternGlow(preset));
    renderer.toneMappingExposure = Number(scene.userData.exposure ?? 1);
    updateGroundTexture();
    world.update(preset);
    worldPassEnv?.update(preset);
    particles.setPreset(preset);
    settledPetals.visible = preset === 'morning' || preset === 'golden';
    requestShadowUpdate();
    lightingUIHook?.(preset);
  };
  applyLightingPreset('noon');

  const camera = new THREE.PerspectiveCamera(38, window.innerWidth / window.innerHeight, 0.03, 80);
  camera.position.copy(VIEWS.reset.position);

  // O5: emissive-only bloom via RenderPipeline + MRT — WebGPU path only.
  // MRT pattern from BloomNode.js doc comment: scenePass.setMRT(mrt({ output, emissive }))
  // → scenePassColor = scenePass.getTextureNode('output'), emissivePass = scenePass.getTextureNode('emissive'),
  // bloomPass = bloom(emissivePass), renderPipeline.outputNode = scenePassColor.add(bloomPass).
  // Forced-WebGL path keeps the existing fake additive sprite (sunGlow in src/world.ts).
  let renderPipeline: RenderPipeline | null = null;
  if (info.kind === 'webgpu') {
    // RenderPipeline constructor takes generic Renderer; @types/three's strict Renderer interface
    // blocks the union type, so cast to any.
    renderPipeline = new RenderPipeline(renderer as any);
    const scenePass = pass(scene, camera);
    scenePass.setMRT(mrt({ output, emissive }));
    const scenePassColor = scenePass.getTextureNode('output');
    const emissivePass = scenePass.getTextureNode('emissive');
    const bloomPass = bloom(emissivePass);
    renderPipeline.outputNode = scenePassColor.add(bloomPass);
  }

  const controls = new OrbitControls(camera, canvas);
  controls.target.copy(VIEWS.reset.target);
  // Ethereal camera feel: heavier damping + slower orbit/zoom/pan so nothing ever snaps.
  controls.enableDamping = true;
  controls.dampingFactor = 0.055;
  controls.rotateSpeed = 0.5;
  controls.zoomSpeed = 0.66;
  controls.panSpeed = 0.56;
  // Guest camera containment: default distance ~5.52 m, max zoom-out 5.8 m (camera stays inside/
  // around the garden, never past the enclosure); low-angle polar cap 1.43 rad (~8° above the
  // horizon) keeps the tray unoccluded at every allowed angle.
  controls.minDistance = 0.32;
  controls.maxDistance = 5.8;
  controls.minPolarAngle = 0.015;
  controls.maxPolarAngle = 1.43;
  controls.screenSpacePanning = false;
  // Rake mode: left button belongs to raking; right-drag orbits, middle-drag pans, wheel zooms.
  controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
  // Touch gestures: rake mode disables one-finger orbit (ONE = null); two fingers twist-orbit + pinch-zoom.
  // (OrbitControls falls through to _STATE.NONE when ONE is null, so a single finger never orbits.)
  controls.touches.ONE = null;
  controls.touches.TWO = THREE.TOUCH.DOLLY_ROTATE;
  controls.update();

  // Pan target stays a guest inside the garden: clamp the look-at point to the
  // tray bounds so the camera never pans off the tray. Tray sand area is
  // 3.0 m wide x 2.0 m deep, sand surface at y = 0.09, so x ±1.7 m, z ±1.2 m,
  // y from 0.04 m (just below the surface) to 0.35 m (above the tray rim).
  const clampPanTarget = (): void => {
    controls.target.x = clamp(controls.target.x, -1.7, 1.7);
    controls.target.y = clamp(controls.target.y, 0.04, 0.35);
    controls.target.z = clamp(controls.target.z, -1.2, 1.2);
  };

  // World Pass assets (ambientCG CC0, CREDITS.md): slate flagstone paving, dark soil and
  // engawa deck wood. Awaited before the first render so WebGPURenderer never uploads an
  // incomplete HTMLImageElement. Local files under ./textures/world/ copied into dist/.
  const worldTexLoader = new THREE.TextureLoader();
  // O5-fix: parallelize the 7 world texture loads with Promise.all so boot() reaches the
  // render loop inside the selftest's 20s window. Sequential awaits were stacking ~14s of
  // decode time onto the critical path and starving the ready signal.
  const [worldPaving, worldSoilColor, worldSoilNormal, worldSoilRoughness, worldWood, worldFoliage, worldFoliageNormal] = await Promise.all([
    worldTexLoader.loadAsync('./textures/world/paving138_color.jpg'),
    worldTexLoader.loadAsync('./textures/world/ground048_color.jpg'),
    worldTexLoader.loadAsync('./textures/world/ground048_normal.jpg'),
    worldTexLoader.loadAsync('./textures/world/ground048_roughness.jpg'),
    worldTexLoader.loadAsync('./textures/world/wood064_color.jpg'),
    // O3: CC0 Leaf001 foliage albedo + normal for textured hedges/conifers (CREDITS.md).
    worldTexLoader.loadAsync('./textures/world/leaf001_color.jpg'),
    worldTexLoader.loadAsync('./textures/world/leaf001_normal.jpg'),
  ]);
  for (const tex of [worldPaving, worldSoilColor, worldWood, worldFoliage]) tex.colorSpace = THREE.SRGBColorSpace;
  for (const tex of [worldPaving, worldSoilColor, worldSoilNormal, worldSoilRoughness, worldWood, worldFoliage, worldFoliageNormal]) {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
  }
  worldSoilColor.repeat.set(30, 30);
  worldSoilNormal.repeat.set(30, 30);
  worldSoilRoughness.repeat.set(30, 30);

  // Ground beyond the tray: 120 m of textured CC0 dark soil (Ground048 PBR), fading into the
  // preset fog/haze; the perimeter apron/walls/deck/flora sit on top from worldPass.
  groundMaterial = new THREE.MeshStandardMaterial({
    map: worldSoilColor,
    normalMap: worldSoilNormal,
    roughnessMap: worldSoilRoughness,
    roughness: 0.95,
    metalness: 0,
  });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(120, 120), groundMaterial);
  ground.name = 'ground';
  ground.rotation.x = -Math.PI / 2;
  // O3.5: with the wooden sandbox frame gone, the perimeter ground + world pass are
  // lifted 0.084 m so the flagstone apron top lands at y = 0.088 m, flush with the
  // sand surface (y = 0.09 m) — the sand field now meets the stone directly with no
  // edge, rim or step. All world-pass relative heights are unchanged; sand bounds,
  // heightfield and mechanics are untouched.
  ground.position.y = 0.082; // soil plane top (was -0.002, +0.084)
  ground.receiveShadow = true;
  scene.add(ground);
  worldPassEnv = createWorldPassEnvironment({ paving: worldPaving, soil: worldSoilColor, wood: worldWood, foliage: worldFoliage, foliageNormal: worldFoliageNormal });
  worldPassEnv.group.position.y = 0.084; // apron top 0.004 + 0.084 = 0.088 m, 2 mm below sand
  scene.add(worldPassEnv.group);
  worldPassEnv.update(currentLighting);
  updateGroundTexture();

  const tray = buildTray();
  scene.add(tray);

  // ── Sand heightfield mesh ─────────────────────────────────────────────
  const sandField = new SandField();
  const sandTex = createSandTextures();
  // W4 sand micro-detail (shading layer only; heightfield/brush mechanics frozen): overlay
  // tileable high-frequency micro-noise onto the procedural roughness map so individual
  // grains catch the key light at grazing angles, and add a dense fine glint speckle layer
  // on top of the sparse quartz glints. All deterministic; textures tile cleanly because
  // the overlay is a per-pixel hash with uniform density across the tile edges.
  {
    const roughCanvas = sandTex.roughnessMap.image as unknown as HTMLCanvasElement;
    const rctx = roughCanvas.getContext('2d');
    if (rctx) {
      const W = roughCanvas.width;
      const H = roughCanvas.height;
      const img = rctx.getImageData(0, 0, W, H);
      let seed = 1234567;
      const rnd = (): number => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      for (let i = 0; i < img.data.length; i += 4) {
        const r = rnd();
        const v = img.data[i];
        if (r < 0.06) img.data[i] = Math.max(20, v * (1 - 0.45 * SAND_MICRO_SPARKLE_STRENGTH));
        else if (r > 0.94) img.data[i] = Math.min(250, v * (1 + 0.22 * SAND_MICRO_SPARKLE_STRENGTH));
      }
      rctx.putImageData(img, 0, 0);
      sandTex.roughnessMap.needsUpdate = true;
    }
    const glintCanvas = sandTex.glintMap.image as unknown as HTMLCanvasElement;
    const gctx = glintCanvas.getContext('2d');
    if (gctx) {
      const W = glintCanvas.width;
      const H = glintCanvas.height;
      gctx.save();
      gctx.globalCompositeOperation = 'lighter';
      gctx.fillStyle = '#fff3da';
      let seed = 9876543;
      const rnd = (): number => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      for (let i = 0; i < 7000; i++) {
        const x = Math.floor(rnd() * W);
        const y = Math.floor(rnd() * H);
        gctx.globalAlpha = (0.1 + rnd() * 0.5) * SAND_MICRO_SPARKLE_STRENGTH;
        gctx.fillRect(x, y, 1, 1);
      }
      gctx.restore();
      sandTex.glintMap.needsUpdate = true;
    }
  }
  const vertCount = SAND_NX * SAND_NZ;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const colors = new Float32Array(vertCount * 3);
  const indices = new Uint32Array((SAND_NX - 1) * (SAND_NZ - 1) * 6);
  const dxStep = sandField.width / (SAND_NX - 1);
  const dzStep = sandField.depth / (SAND_NZ - 1);
  for (let iz = 0; iz < SAND_NZ; iz++) {
    const z = -SAND_HALF_D + iz * dzStep;
    for (let ix = 0; ix < SAND_NX; ix++) {
      const i = iz * SAND_NX + ix;
      positions[i * 3] = -SAND_HALF_W + ix * dxStep;
      positions[i * 3 + 1] = SAND_BASE_Y;
      positions[i * 3 + 2] = z;
      uvs[i * 2] = ix / (SAND_NX - 1);
      uvs[i * 2 + 1] = iz / (SAND_NZ - 1);
      colors[i * 3] = 1;
      colors[i * 3 + 1] = 1;
      colors[i * 3 + 2] = 1;
    }
  }
  let tri = 0;
  for (let iz = 0; iz < SAND_NZ - 1; iz++) {
    for (let ix = 0; ix < SAND_NX - 1; ix++) {
      const a = iz * SAND_NX + ix;
      const b = a + 1;
      const c = a + SAND_NX;
      const d = c + 1;
      // CCW when viewed from above (+Y up).
      indices[tri++] = a;
      indices[tri++] = c;
      indices[tri++] = b;
      indices[tri++] = b;
      indices[tri++] = c;
      indices[tri++] = d;
    }
  }
  const sandGeo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  const colAttr = new THREE.BufferAttribute(colors, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  colAttr.setUsage(THREE.DynamicDrawUsage);
  const normals = new Float32Array(vertCount * 3);
  const normalAttr = new THREE.BufferAttribute(normals, 3);
  normalAttr.setUsage(THREE.DynamicDrawUsage);
  sandGeo.setAttribute('position', posAttr);
  sandGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  sandGeo.setAttribute('color', colAttr);
  sandGeo.setAttribute('normal', normalAttr);
  sandGeo.setIndex(new THREE.BufferAttribute(indices, 1));

  // CC0 ambientCG Ground054 1K sand albedo + normal, loaded locally as a detail
  // layer on top of the procedural maps. RepeatWrapping keeps the tiling aligned
  // with the 8x5 sand grid; normal is kept raw, albedo is processed below.
  // Await local image decode before first render: the WebGPU backend uploads the sand
  // material's base map on frame 1 and crashes if an HTMLImageElement is still incomplete.
  // The processed albedo canvas is drawn synchronously right after decode, so the
  // CanvasTexture is complete before the material is created — safe on WebGPU and the
  // WebGLRenderer fallback (both consume the vertexColors + texture path, no GLSL hooks).
  const sandAssetLoader = new THREE.TextureLoader();
  // O5-fix: decode the two sand textures concurrently so the albedo + normal finish
  // together instead of serially, keeping boot inside the selftest ready-signal window.
  const [sandAlbedoRaw, sandNormal] = await Promise.all([
    sandAssetLoader.loadAsync('./textures/sand/ground054_color.jpg'),
    sandAssetLoader.loadAsync('./textures/sand/ground054_normal.jpg'),
  ]);
  sandNormal.wrapS = sandNormal.wrapT = THREE.RepeatWrapping;
  // Finer repeat keeps Ground054 grain-scale detail at the 0.3 m close-up instead of
  // reading as coarse dune craters.
  sandNormal.repeat.set(22, 14);
  sandNormal.anisotropy = 8;
  sandNormal.needsUpdate = true;

  // Cooler albedo: shift Ground054 sand toward off-white silica so Golden Hour light
  // does the warming. Desaturate toward luma (retain ~25% chroma), lift brightness,
  // then balance R/G/B as a near-neutral off-white with a tiny warm bias so Noon reads
  // off-white silica rather than tan or blue-grey.
  const sandAlbedoCanvas = document.createElement('canvas');
  const img = sandAlbedoRaw.image as HTMLImageElement;
  const cw = img.naturalWidth || img.width || 1024;
  const ch = img.naturalHeight || img.height || 1024;
  sandAlbedoCanvas.width = cw;
  sandAlbedoCanvas.height = ch;
  const ctx = sandAlbedoCanvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable for sand albedo processing');
  ctx.drawImage(img, 0, 0, cw, ch);
  const pixels = ctx.getImageData(0, 0, cw, ch);
  for (let p = 0; p < pixels.data.length; p += 4) {
    const r = pixels.data[p];
    const g = pixels.data[p + 1];
    const b = pixels.data[p + 2];
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    // Desaturate toward luma with factor ~0.75: keep ~25% chroma.
    const dr = luma + (r - luma) * 0.25;
    const dg = luma + (g - luma) * 0.25;
    const db = luma + (b - luma) * 0.25;
    // Lift toward off-white (~1.38x) with a soft ceiling so nothing blows out.
    const lr = Math.min(238, dr * 1.38);
    const lg = Math.min(238, dg * 1.38);
    const lb = Math.min(238, db * 1.38);
    // Near-neutral off-white silica balance: a hair of warmth remains (R slightly above B)
    // so Noon reads pale cream/off-white rather than blue-grey; Golden Hour lights it warm.
    pixels.data[p] = clamp(lr * 1.02, 0, 255);
    pixels.data[p + 1] = clamp(lg, 0, 255);
    pixels.data[p + 2] = clamp(lb * 0.96, 0, 255);
  }
  const sandAlbedo = new THREE.CanvasTexture(sandAlbedoCanvas);
  sandAlbedo.colorSpace = THREE.SRGBColorSpace;
  sandAlbedo.wrapS = sandAlbedo.wrapT = THREE.RepeatWrapping;
  sandAlbedo.repeat.set(22, 14);
  sandAlbedo.anisotropy = 8;
  sandAlbedo.needsUpdate = true;
  // Raw scan is no longer used as the base map; free its decoded resource.
  sandAlbedoRaw.dispose();

  const sandMat = new THREE.MeshStandardMaterial({
    // Near-neutral off-white lifted multiplier (no strong warm multiplier): total sand reads
    // off-white silica under Noon; Golden Hour's warm light tints it.
    color: new THREE.Color(1.36, 1.36, 1.35),
    map: sandAlbedo,
    normalMap: sandNormal,
    normalScale: new THREE.Vector2(1.3, 1.3),
    roughnessMap: sandTex.roughnessMap,
    roughness: 1,
    metalness: 0,
    vertexColors: true,
    // Sparse warm quartz glints in raking light (procedural, 6x4 aligned with sand maps).
    emissive: '#fff0d2',
    emissiveMap: sandTex.glintMap,
    emissiveIntensity: 0.65,
  });
  const sandMesh = new THREE.Mesh(sandGeo, sandMat);
  sandMesh.name = 'sand';
  sandMesh.receiveShadow = true;
  sandMesh.castShadow = false;
  sandMesh.frustumCulled = false;
  scene.add(sandMesh);

  /**
   * Pushes the heightfield into the sand mesh for one dirty rectangle: real vertical
   * displacement, height-shaded vertex colours and analytic heightfield normals.
   * A local brush stamp touches roughly 1–3k vertices instead of all 65k, keeping
   * continuous raking comfortably above 60 FPS. Full-grid updates happen only on
   * undo/redo/reset/load (all of which mark the whole field dirty).
   */
  const updateSandSurface = (dirty: DirtyRect): void => {
    const off = sandField.offsets;
    const x0 = clamp(dirty.x0, 0, SAND_NX - 1);
    const x1 = clamp(dirty.x1, 0, SAND_NX - 1);
    const z0 = clamp(dirty.z0, 0, SAND_NZ - 1);
    const z1 = clamp(dirty.z1, 0, SAND_NZ - 1);
    for (let iz = z0; iz <= z1; iz++) {
      const row = iz * SAND_NX;
      const rowPrev = (iz > 0 ? iz - 1 : 0) * SAND_NX;
      const rowNext = (iz < SAND_NZ - 1 ? iz + 1 : SAND_NZ - 1) * SAND_NX;
      const rowPrev2 = (iz > 1 ? iz - 2 : 0) * SAND_NX;
      const rowNext2 = (iz < SAND_NZ - 2 ? iz + 2 : SAND_NZ - 1) * SAND_NX;
      for (let ix = x0; ix <= x1; ix++) {
        const i = row + ix;
        const rel = off[i];
        const p = i * 3;
        positions[p + 1] = SAND_BASE_Y + rel;

        const ixL = ix > 0 ? ix - 1 : 0;
        const ixR = ix < SAND_NX - 1 ? ix + 1 : SAND_NX - 1;
        const ixL2 = ix > 1 ? ix - 2 : 0;
        const ixR2 = ix < SAND_NX - 2 ? ix + 2 : SAND_NX - 1;
        const hl = off[row + ixL];
        const hr = off[row + ixR];
        const hu = off[rowPrev + ix];
        const hd = off[rowNext + ix];

        // Analytic normal from the heightfield gradient (equivalent to smooth vertex normals
        // for this regular grid, without allocating or re-walking 130k triangles).
        let nx = -(hr - hl) * dzStep;
        let nz = -(hd - hu) * dxStep;
        let ny = 2 * dxStep * dzStep;
        const invLen = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
        nx *= invLen;
        ny *= invLen;
        nz *= invLen;
        normals[p] = nx;
        normals[p + 1] = ny;
        normals[p + 2] = nz;

        const curvature = rel - (hl + hr + hu + hd) * 0.25;
        // Broader cavity term (two grid cells out) reads as baked ambient occlusion in grooves,
        // basin bowls under objects and along the tray edge; it also grounds objects visually.
        const wide = (hl + hr + hu + hd + off[row + ixL2] + off[row + ixR2] + off[rowPrev2 + ix] + off[rowNext2 + ix]) * 0.125;
        const cavity = wide - rel;
        // Grooves darken towards #b8a67e; ridges lift towards #efe3c2. Curvature + cavity add occlusion.
        const grooveMix = clamp(
          smoothstep(0.00008, 0.006, -rel) * 0.52 + smoothstep(0.0001, 0.0022, -curvature) * 0.22 + smoothstep(0.0004, 0.0034, cavity) * 0.3,
          0,
          1,
        );
        const ridgeMix = clamp(smoothstep(0.00008, 0.0028, rel) * 0.5 + smoothstep(0.00012, 0.0018, curvature) * 0.5, 0, 1);
        // Heightfield ambient occlusion from existing relief only: troughs darken via negative
        // rel and the broader cavity; ridges (positive rel / negative cavity) get NO extra AO —
        // smoothstep over a negative value returns 0, so ridges stay neutral/lifted by ridgeMix.
        // Smoothstep edges keep the transition soft, so no harsh banding at Top-Down.
        const heightAO = clamp(
          smoothstep(0.00015, 0.0042, -rel) * 0.6 + smoothstep(0.0004, 0.0038, cavity) * 0.4,
          0,
          1,
        ) * SAND_HEIGHTFIELD_AO_STRENGTH;
        const aoMul = 1 - heightAO * 0.42;
        let cr = 1 + (GROOVE_RATIO[0] - 1) * grooveMix;
        let cg = 1 + (GROOVE_RATIO[1] - 1) * grooveMix;
        let cb = 1 + (GROOVE_RATIO[2] - 1) * grooveMix;
        cr += (RIDGE_RATIO[0] - cr) * ridgeMix;
        cg += (RIDGE_RATIO[1] - cg) * ridgeMix;
        cb += (RIDGE_RATIO[2] - cb) * ridgeMix;
        // Subtle ridge highlight lift (ridges only; zero on flat sand and troughs).
        cr += ridgeMix * SAND_RIDGE_HIGHLIGHT;
        cg += ridgeMix * SAND_RIDGE_HIGHLIGHT;
        cb += ridgeMix * SAND_RIDGE_HIGHLIGHT;
        // Troughs darken with the AO factor; ridges stay neutral (aoMul = 1 there). Clamp >= 0.
        cr *= aoMul;
        cg *= aoMul;
        cb *= aoMul;
        colors[p] = Math.max(0, cr);
        colors[p + 1] = Math.max(0, cg);
        colors[p + 2] = Math.max(0, cb);
      }
    }
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    normalAttr.needsUpdate = true;
  };

  let lastSandVersion = -1;
  const syncSandSurface = (): void => {
    if (sandField.version === lastSandVersion) return;
    lastSandVersion = sandField.version;
    const rect = sandField.takeDirtyRect();
    updateSandSurface(rect ?? { x0: 0, x1: SAND_NX - 1, z0: 0, z1: SAND_NZ - 1 });
  };
  syncSandSurface();

  // ── Pointer → sand raycasting ──────────────────────────────────────────
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();

  interface SandHit {
    x: number;
    z: number;
    inside: boolean;
  }

  const pointerToSand = (ev: { clientX: number; clientY: number }): SandHit | null => {
    const rect = canvas.getBoundingClientRect();
    ndc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, camera);
    const ray = raycaster.ray;
    if (Math.abs(ray.direction.y) < 1e-5) return null;
    const tPlane = (SAND_BASE_Y + 0.002 - ray.origin.y) / ray.direction.y;
    if (tPlane <= 0) return null;
    const x = ray.origin.x + ray.direction.x * tPlane;
    const z = ray.origin.z + ray.direction.z * tPlane;
    let inside = Math.abs(x) <= SAND_HALF_W - 0.006 && Math.abs(z) <= SAND_HALF_D - 0.006;
    if (inside) {
      // A frame rail or lip in front of the sand plane occludes the click.
      const trayHits = raycaster.intersectObject(tray, true);
      if (trayHits.length > 0 && trayHits[0].distance < tPlane - 0.015) inside = false;
    }
    return { x, z, inside };
  };

  // ── HUD helpers ────────────────────────────────────────────────────────
  const toastEl = $('toast');
  let toastTimer = 0;
  const showToast = (message: string, isError = false): void => {
    toastEl.textContent = message;
    toastEl.classList.toggle('error', isError);
    toastEl.classList.add('show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 2300);
  };

  const hintBar = $('hint-bar');
  const setHint = (html: string): void => {
    hintBar.innerHTML = html;
  };

  // ── Tools UI + state ───────────────────────────────────────────────────
  const toolButtonsEl = $('tool-buttons');
  const availableTools: ToolDef[] = TOOLS;
  const brushSettings: BrushSettings = { ...DEFAULT_BRUSH_SETTINGS };
  let activeTool: ToolId = 'rake';
  let mode: 'rake' | 'build' = 'rake';

  const tineSpacingInput = $<HTMLInputElement>('tine-spacing');
  const tineSpacingValue = $('tine-spacing-value');
  const tineSpacingRow = $('tine-spacing-row');
  const brushSizeInput = $<HTMLInputElement>('brush-size');
  const brushSizeValue = $('brush-size-value');
  const patternOption = $('pattern-option');

  const paintRange = (input: HTMLInputElement): void => {
    const min = Number(input.min);
    const max = Number(input.max);
    const pct = ((Number(input.value) - min) / (max - min)) * 100;
    input.style.setProperty('--fill', `${pct}%`);
  };

  const hintFor = (tool: ToolId): string => {
    switch (tool) {
      case 'rake':
        return 'Drag on the sand to rake · Two fingers orbit & pinch · Right-drag orbits · Wheel zooms';
      case 'smooth':
        return 'Drag across grooves to smooth them · Two fingers orbit & pinch';
      case 'round-rake':
        return 'Tap the sand to press concentric rings · Two fingers orbit & pinch';
      case 'stick':
        return 'Drag to draw freehand lines · Two fingers orbit & pinch';
      case 'mound':
        return 'Drag gently to raise a smooth hill · Two fingers orbit & pinch';
      case 'pattern':
        return 'Tap the sand to stamp the chosen pattern · Two fingers orbit & pinch';
    }
  };

  const syncToolUI = (): void => {
    toolButtonsEl.querySelectorAll<HTMLButtonElement>('.tool-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tool === activeTool);
      btn.setAttribute('aria-pressed', String(btn.dataset.tool === activeTool));
    });
    tineSpacingRow.hidden = !(activeTool === 'rake' || activeTool === 'round-rake' || activeTool === 'pattern');
    patternOption.hidden = activeTool !== 'pattern';
    setHint(hintFor(activeTool));
    refreshBrushRing();
  };

  const selectTool = (id: ToolId): void => {
    if (!availableTools.some((t) => t.id === id)) return;
    activeTool = id;
    updateBrushRingRadius();
    syncToolUI();
  };

  for (const tool of availableTools) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tool-btn';
    btn.dataset.tool = tool.id;
    btn.title = `${tool.label} (${tool.hotkey}) — ${tool.description}`;
    btn.innerHTML = `<span class="tool-icon">${tool.icon}</span><span class="tool-text"><span class="tool-label">${tool.label}</span><span class="tool-desc">${tool.description}</span></span><span class="tool-hotkey">${tool.hotkey}</span>`;
    btn.addEventListener('click', () => selectTool(tool.id));
    toolButtonsEl.appendChild(btn);
  }

  tineSpacingInput.addEventListener('input', () => {
    brushSettings.tineSpacingMm = Number(tineSpacingInput.value);
    tineSpacingValue.textContent = `${tineSpacingInput.value} mm`;
    paintRange(tineSpacingInput);
    updateBrushRingRadius();
  });
  brushSizeInput.addEventListener('input', () => {
    brushSettings.widthPercent = Number(brushSizeInput.value);
    brushSizeValue.textContent = `${brushSizeInput.value}%`;
    paintRange(brushSizeInput);
    updateBrushRingRadius();
  });
  document.querySelectorAll<HTMLButtonElement>('#pattern-presets button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = btn.dataset.pattern as BrushSettings['pattern'];
      brushSettings.pattern = preset;
      document.querySelectorAll<HTMLButtonElement>('#pattern-presets button').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      updateBrushRingRadius();
    });
  });
  paintRange(tineSpacingInput);
  paintRange(brushSizeInput);

  // ── Brush cursor ring ──────────────────────────────────────────────────
  // Thin outline at exactly the stamp radius (outer edge = 1.0 × radius), so the preview circle
  // matches the actual stamped disc for every tool, including capped Pattern Stamps.
  const brushRing = new THREE.Mesh(
    new THREE.RingGeometry(0.965, 1.0, 72),
    new THREE.MeshBasicMaterial({
      color: '#f8ecdf',
      transparent: true,
      opacity: 0.68,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    }),
  );
  brushRing.name = 'brush-ring';
  brushRing.rotation.x = -Math.PI / 2;
  brushRing.renderOrder = 20;
  brushRing.visible = false;
  brushRing.frustumCulled = false;
  scene.add(brushRing);

  const updateBrushRingRadius = (): void => {
    const stamp = createBrushStamp(activeTool, 0, brushSettings);
    brushRing.scale.set(stamp.radius, stamp.radius, 1);
  };
  function refreshBrushRing(): void {
    brushRing.visible = false;
  }
  updateBrushRingRadius();

  // ── Rake pointer interaction ───────────────────────────────────────────
  // Touch pointer tracking: 2+ simultaneous fingers mean an orbit/zoom gesture, not a rake stroke.
  const touchPointers = new Set<number>();

  interface ActiveStroke {
    pointerId: number;
    tool: ToolId;
    lastStampX: number;
    lastStampZ: number;
    spacing: number;
    stamped: number;
    historyBefore: number;
  }
  let activeStroke: ActiveStroke | null = null;

  const stampAt = (tool: ToolId, x: number, z: number, angle: number): void => {
    const stamp: BrushStamp = createBrushStamp(tool, angle, brushSettings);
    sandField.applyBrush(x, z, stamp);
  };

  /** Presses an object's footprint into the sand as one undoable basin stamp. */
  const pressSand = (x: number, z: number, footprint: number, strength = 1): void => {
    sandField.beginStroke();
    sandField.applyBrush(x, z, createObjectDepression(footprint, strength));
    sandField.endStroke();
  };

  const updateHoverRing = (ev: PointerEvent): void => {
    if (activeStroke || ev.pointerType === 'touch') {
      brushRing.visible = false;
      return;
    }
    const hit = pointerToSand(ev);
    if (!hit || !hit.inside) {
      brushRing.visible = false;
      return;
    }
    brushRing.visible = true;
    brushRing.position.set(hit.x, sandField.getHeight(hit.x, hit.z) + 0.012, hit.z);
  };

  const onRakePointerDown = (ev: PointerEvent): void => {
    // Two or more fingers on the canvas means an orbit/zoom gesture, not a rake stroke.
    if (touchPointers.size >= 2) return;
    if (ev.button !== 0 || activeStroke) return;
    const hit = pointerToSand(ev);
    if (!hit || !hit.inside) return;
    const def = TOOLS.find((t) => t.id === activeTool);
    if (!def) return;
    ev.preventDefault();
    // Capture-phase stop: OrbitControls must never see a mouse pointerdown that belongs to raking.
    // Touch pointerdowns must still reach OrbitControls so it can track finger #1 for a two-finger gesture.
    if (ev.pointerType !== 'touch') ev.stopImmediatePropagation();
    // A single click stamps; a drag keeps stamping along the stroke inside one undo group.
    if (def.singleStamp) {
      sandField.beginStroke();
      stampAt(activeTool, hit.x, hit.z, 0);
      sandField.endStroke();
      ambient.playSandStroke(0.8);
      return;
    }
    try {
      canvas.setPointerCapture(ev.pointerId);
    } catch {
      // Best-effort capture: some browsers throw when the pointer is already captured elsewhere.
    }
    const historyBefore = sandField.historyVersion;
    sandField.beginStroke();
    stampAt(activeTool, hit.x, hit.z, 0);
    ambient.playSandStroke(0.8);
    activeStroke = {
      pointerId: ev.pointerId,
      tool: activeTool,
      lastStampX: hit.x,
      lastStampZ: hit.z,
      spacing: stampSpacingFor(activeTool, brushSettings),
      stamped: 1,
      historyBefore,
    };
    brushRing.visible = false;
  };

  const onRakePointerMove = (ev: PointerEvent): void => {
    if (mode !== 'rake') return;
    // Multi-touch: OrbitControls owns the gesture; do not stamp into the sand.
    if (touchPointers.size >= 2) return;
    if (!activeStroke || activeStroke.pointerId !== ev.pointerId) {
      updateHoverRing(ev);
      return;
    }
    const hit = pointerToSand(ev);
    if (!hit || !hit.inside) return;
    const stroke = activeStroke;
    let moved = false;
    // Walk from the last stamp towards the pointer, dropping one stamp every `spacing` metres.
    for (let guard = 0; guard < 400; guard++) {
      const vx = hit.x - stroke.lastStampX;
      const vz = hit.z - stroke.lastStampZ;
      const dist = Math.hypot(vx, vz);
      if (dist < stroke.spacing) break;
      const ux = vx / dist;
      const uz = vz / dist;
      const sx = stroke.lastStampX + ux * stroke.spacing;
      const sz = stroke.lastStampZ + uz * stroke.spacing;
      stampAt(stroke.tool, sx, sz, Math.atan2(vz, vx));
      stroke.lastStampX = sx;
      stroke.lastStampZ = sz;
      stroke.stamped++;
      moved = true;
    }
    if (moved) ambient.playSandStroke(0.75);
  };

  const finishRakeStroke = (ev: PointerEvent, finalStamp: boolean): void => {
    if (!activeStroke || activeStroke.pointerId !== ev.pointerId) return;
    const stroke = activeStroke;
    if (finalStamp) {
      const hit = pointerToSand(ev);
      if (hit && hit.inside) {
        const vx = hit.x - stroke.lastStampX;
        const vz = hit.z - stroke.lastStampZ;
        if (Math.hypot(vx, vz) > stroke.spacing * 0.25) {
          stampAt(stroke.tool, hit.x, hit.z, Math.atan2(vz, vx));
        }
      }
    }
    sandField.endStroke();
    activeStroke = null;
    if (canvas.hasPointerCapture(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId);
  };

  /** Cancels an active one-finger rake stroke when a second finger arrives: multi-touch is an orbit/zoom gesture, not raking. */
  const cancelRakeStrokeForTouch = (): void => {
    if (!activeStroke) return;
    const stroke = activeStroke;
    try {
      if (canvas.hasPointerCapture(stroke.pointerId)) canvas.releasePointerCapture(stroke.pointerId);
    } catch {
      // Best-effort: capture release can throw if the pointer already left the canvas.
    }
    // Close the stroke group first, then restore the pre-stroke sand only if this stroke actually
    // committed an undo snapshot (guards against undoing an earlier unrelated stroke).
    sandField.endStroke();
    if (sandField.historyVersion !== stroke.historyBefore) sandField.undo();
    activeStroke = null;
    brushRing.visible = false;
  };

  // ── Build Mode: library, placement, drag, rotate, scale, delete ────────
  const buildSection = $('build-section');
  const buildHintEl = $('build-hint');
  const libraryEl = $('object-library');
  const inspectorEl = $('object-inspector');
  const inspectorNameEl = $('object-inspector-name');
  const objRotationInput = $<HTMLInputElement>('obj-rotation');
  const objScaleInput = $<HTMLInputElement>('obj-scale');
  const objRotationValue = $('obj-rotation-value');
  const objScaleValue = $('obj-scale-value');
  const objDeleteBtn = $<HTMLButtonElement>('obj-delete');
  const objDeselectBtn = $<HTMLButtonElement>('obj-deselect');
  const modeRakeBtn = $<HTMLButtonElement>('mode-rake');
  const modeBuildBtn = $<HTMLButtonElement>('mode-build');
  const leftPanel = $('left-panel');

  const objectRoot = new THREE.Group();
  objectRoot.name = 'placed-objects';
  scene.add(objectRoot);

  const placedObjects: PlacedObject[] = [];
  const objectGroups = new Map<string, THREE.Group>();
  const libCards = new Map<string, HTMLButtonElement>();
  let objectSeq = 1;
  let selectedId: string | null = null;
  let armedType: string | null = null;

  const RING_OK = '#f6ecd2';
  const RING_BAD = '#d9b48f';
  const ringGeo = new THREE.RingGeometry(0.92, 1.0, 72);
  const selectionRing = new THREE.Mesh(
    ringGeo,
    new THREE.MeshBasicMaterial({ color: RING_OK, transparent: true, opacity: 0.85, depthTest: false, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }),
  );
  selectionRing.name = 'selection-ring';
  selectionRing.rotation.x = -Math.PI / 2;
  selectionRing.renderOrder = 18;
  selectionRing.visible = false;
  selectionRing.frustumCulled = false;
  scene.add(selectionRing);

  const buildRing = new THREE.Mesh(
    ringGeo,
    new THREE.MeshBasicMaterial({ color: RING_OK, transparent: true, opacity: 0.7, depthTest: false, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }),
  );
  buildRing.name = 'build-cursor-ring';
  buildRing.rotation.x = -Math.PI / 2;
  buildRing.renderOrder = 19;
  buildRing.visible = false;
  buildRing.frustumCulled = false;
  scene.add(buildRing);

  const TAU = Math.PI * 2;
  const snapTo = (v: number, step = 0.01): number => Math.round(v / step) * step;
  const wrapAngle = (a: number): number => ((a % TAU) + TAU) % TAU;

  // Build library cards, grouped by category.
  for (const cat of ['rocks', 'stone', 'plants', 'structures'] as ObjectCategory[]) {
    const defs = OBJECT_LIBRARY.filter((d) => d.category === cat);
    if (defs.length === 0) continue;
    const groupEl = document.createElement('div');
    groupEl.className = 'lib-group';
    const titleEl = document.createElement('div');
    titleEl.className = 'lib-group-title';
    titleEl.textContent = OBJECT_CATEGORY_LABELS[cat];
    groupEl.appendChild(titleEl);
    const gridEl = document.createElement('div');
    gridEl.className = 'lib-grid';
    for (const def of defs) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'lib-card';
      card.dataset.objectId = def.id;
      card.title = `${def.label} — ${def.sizeLabel}`;
      card.innerHTML = `<span class="lib-swatch">${def.icon}</span><span class="lib-text"><span class="lib-name">${def.label}</span><span class="lib-size">${def.sizeLabel}</span></span>`;
      card.addEventListener('click', () => armObject(armedType === def.id ? null : def.id));
      gridEl.appendChild(card);
      libCards.set(def.id, card);
    }
    groupEl.appendChild(gridEl);
    libraryEl.appendChild(groupEl);
  }

  function makeObjectId(): string {
    let id: string;
    do {
      id = `obj-${objectSeq++}`;
    } while (objectGroups.has(id));
    return id;
  }

  /** Keeps generated ids unique after loading a garden that already uses obj-N ids. */
  function syncObjectSeq(): void {
    let max = 0;
    for (const o of placedObjects) {
      const m = /^obj-(\d+)$/.exec(o.id);
      if (m) max = Math.max(max, Number(m[1]));
    }
    objectSeq = Math.max(objectSeq, max + 1);
  }

  /** Tray bounds + object–object overlap rule: only moss-under-rock pairs may overlap. */
  function canPlaceAt(type: string, x: number, z: number, scale = 1, ignoreId: string | null = null): boolean {
    const def = getObjectDef(type);
    if (!def) return false;
    const r = def.footprint * scale;
    const edge = 0.02;
    if (Math.abs(x) + r > SAND_HALF_W - edge || Math.abs(z) + r > SAND_HALF_D - edge) return false;
    for (const other of placedObjects) {
      if (other.id === ignoreId) continue;
      const or = objectRadius(other.type, other.scale);
      const dx = other.x - x;
      const dz = other.z - z;
      if (Math.hypot(dx, dz) < r + or - 0.008 && !overlapAllowed(type, other.type)) return false;
    }
    return true;
  }

  function setArmedUI(): void {
    libCards.forEach((card, id) => {
      const on = id === armedType;
      card.classList.toggle('active', on);
      card.setAttribute('aria-pressed', String(on));
    });
    canvas.classList.toggle('armed', armedType !== null && mode === 'build');
  }

  function refreshBuildHint(): void {
    if (mode !== 'build') return;
    if (buildDrag) {
      buildHintEl.textContent = 'Drag to move · release to set the object down';
      return;
    }
    if (armedType) {
      const def = getObjectDef(armedType);
      buildHintEl.textContent = `Click the sand to place ${def?.label ?? 'the object'} · Esc to cancel`;
      return;
    }
    if (selectedId) {
      buildHintEl.textContent = 'Drag to move · Wheel over the object to rotate · Sliders adjust angle and scale';
      return;
    }
    buildHintEl.textContent = 'Pick an object, then click the sand to place it. Left-drag empty space to orbit.';
  }

  function placeSelectionRing(obj: PlacedObject, x = obj.x, z = obj.z, color = RING_OK): void {
    selectionRing.visible = mode === 'build';
    selectionRing.scale.set(objectRadius(obj.type, obj.scale), objectRadius(obj.type, obj.scale), 1);
    selectionRing.position.set(x, SAND_BASE_Y + 0.04, z);
    (selectionRing.material as THREE.MeshBasicMaterial).color.set(color);
  }

  function syncInspector(): void {
    const obj = selectedId ? placedObjects.find((o) => o.id === selectedId) : undefined;
    const def = obj ? getObjectDef(obj.type) : undefined;
    if (!obj || !def) {
      inspectorEl.hidden = true;
      return;
    }
    inspectorEl.hidden = false;
    inspectorNameEl.textContent = def.label;
    objRotationInput.min = '0';
    objRotationInput.max = '360';
    objScaleInput.min = String(def.minScale);
    objScaleInput.max = String(def.maxScale);
    let deg = Math.round((wrapAngle(obj.rotationY) * 180) / Math.PI) % 360;
    if (deg < 0) deg += 360;
    objRotationInput.value = String(deg);
    objRotationValue.textContent = `${deg}°`;
    objScaleInput.value = String(obj.scale);
    objScaleValue.textContent = `${obj.scale.toFixed(2)}×`;
    paintRange(objRotationInput);
    paintRange(objScaleInput);
  }

  function updateSelectionRing(): void {
    const obj = selectedId ? placedObjects.find((o) => o.id === selectedId) : undefined;
    if (!obj || mode !== 'build' || !objectGroups.has(obj.id)) {
      selectionRing.visible = false;
      return;
    }
    placeSelectionRing(obj);
  }

  function selectObject(id: string | null): void {
    if (id && !placedObjects.some((o) => o.id === id)) id = null;
    selectedId = id;
    if (id) {
      armedType = null;
      buildRing.visible = false;
    }
    setArmedUI();
    syncInspector();
    updateSelectionRing();
    refreshBuildHint();
  }

  function armObject(type: string | null): void {
    if (type && !getObjectDef(type)) return;
    armedType = type;
    if (type) selectedId = null;
    buildRing.visible = false;
    setArmedUI();
    syncInspector();
    updateSelectionRing();
    refreshBuildHint();
  }

  // ── W5 contact grounding (O4): rocks sit IN a mounded moss island; other objects get a
  //    soft, light, feathered soil-moss skirt decal (no dark stain-halo) that hides the
  //    sand-to-object seam. The object's basin depression plus this grounding blends it in.
  let skirtMaterial: THREE.MeshStandardMaterial | null = null;
  const getSkirtMaterial = (): THREE.MeshStandardMaterial => {
    if (skirtMaterial) return skirtMaterial;
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const img = ctx.createImageData(size, size);
      let seed = 424242;
      const rnd = (): number => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      // Precompute a 16x16 tileable value-noise grid so the rim edge is ragged/broken
      // (irregular feathered blotches) instead of a geometric circle.
      const NG = 16;
      const noise = new Float32Array(NG * NG);
      for (let k = 0; k < NG * NG; k++) noise[k] = rnd();
      const sampleNoise = (u: number, v: number): number => {
        const gx = (u * 0.5 + 0.5) * NG;
        const gy = (v * 0.5 + 0.5) * NG;
        const x0 = Math.floor(gx);
        const y0 = Math.floor(gy);
        const fx = gx - x0;
        const fy = gy - y0;
        const sx = fx * fx * (3 - 2 * fx);
        const sy = fy * fy * (3 - 2 * fy);
        const at = (ix: number, iy: number): number =>
          noise[(((iy % NG) + NG) % NG) * NG + (((ix % NG) + NG) % NG)];
        const a = at(x0, y0);
        const b = at(x0 + 1, y0);
        const c = at(x0, y0 + 1);
        const d = at(x0 + 1, y0 + 1);
        return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
      };
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const u = ((x + 0.5) / size) * 2 - 1;
          const v = ((y + 0.5) / size) * 2 - 1;
          const ang = Math.atan2(v, u);
          const ragged = sampleNoise(u, v);
          // Irregular outline: low-frequency lobes + noise-broken fringe.
          const wobble = 1 + 0.16 * Math.sin(ang * 3 + 1.1) + 0.1 * Math.sin(ang * 7 + 0.4) + 0.06 * Math.sin(ang * 13 + 2.0);
          const r = Math.hypot(u, v) / (wobble * (0.82 + 0.34 * ragged));
          const i = (y * size + x) * 4;
          if (r >= 1) {
            img.data[i + 3] = 0;
            continue;
          }
          const n = rnd();
          const core = 1 - smoothstep(0.1, 0.55, r);
          // Light warm earth -> muted moss edge (lighter and far more transparent than the
          // old near-black halo), so the decal reads as a soft grounding shadow, not a stain.
          const soilR = 84 + n * 16;
          const soilG = 70 + n * 14;
          const soilB = 54 + n * 12;
          const mossR = 98 + n * 26;
          const mossG = 114 + n * 28;
          const mossB = 76 + n * 20;
          img.data[i] = mossR + (soilR - mossR) * core;
          img.data[i + 1] = mossG + (soilG - mossG) * core;
          img.data[i + 2] = mossB + (soilB - mossB) * core;
          // Feathered broken rim: alpha falls off earlier (0.35..0.92) and is modulated by the
          // noise field so blotchy gaps break the silhouette into irregular lobes.
          const fall = 1 - smoothstep(0.3, 0.94, r);
          img.data[i + 3] = Math.round(150 * fall * (0.55 + 0.45 * ragged));
        }
      }
      ctx.putImageData(img, 0, 0);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    skirtMaterial = new THREE.MeshStandardMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      roughness: 1,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    return skirtMaterial;
  };
  const addGroundSkirt = (group: THREE.Group, def: ReturnType<typeof getObjectDef>): void => {
    if (!def) return;
    // Moss patches sit flush and already carry their own feathered fringe; no skirt.
    if (def.id === 'moss-patch' || def.id === 'moss-twin') return;
    // O4/O4b: rocks sit IN a mounded moss island (radius ≈ 1.38 x rock footprint, 40 mm
    // cushion dome) instead of a flat dark decal. Real-world size: island dia 0.28-0.83 m
    // for small/medium/large rocks. The 45 mm alpha-feather rim sits at the sand plane
    // (geometry rim at +0.5 mm) so the cushion dissolves into the sand without a hard cut.
    if (isRockType(def.id)) {
      const island = createRockMossIsland(def.footprint);
      island.position.y = 0;
      group.add(island);
      return;
    }
    // Real-world size: skirt diameter ≈ 3.1 x object footprint (soft feathered soil/moss blend).
    const radius = def.footprint * 1.55;
    const decal = new THREE.Mesh(new THREE.CircleGeometry(radius, 28), getSkirtMaterial());
    decal.name = 'contact-skirt';
    decal.rotation.x = -Math.PI / 2;
    decal.position.y = 0.004;
    decal.renderOrder = 1;
    decal.receiveShadow = true;
    group.add(decal);
  };

  function createPlacedGroup(data: PlacedObject): THREE.Group {
    const def = getObjectDef(data.type);
    if (!def) throw new Error(`Unknown object type ${data.type}`);
    const group = def.create();
    group.position.set(data.x, SAND_BASE_Y, data.z);
    group.rotation.y = data.rotationY;
    group.scale.setScalar(data.scale);
    group.userData.objectId = data.id;
    group.userData.objectType = data.type;
    addGroundSkirt(group, def);
    return group;
  }

  function addPlacedObject(data: PlacedObject, pressInto: boolean): void {
    const group = createPlacedGroup(data);
    objectRoot.add(group);
    objectGroups.set(data.id, group);
    placedObjects.push(data);
    const def = getObjectDef(data.type);
    if (pressInto && def && def.depression > 0) {
      pressSand(data.x, data.z, def.footprint * data.scale, def.depression);
    }
    requestShadowUpdate();
  }

  function disposeGroup(group: THREE.Group): void {
    const geos = new Set<THREE.BufferGeometry>();
    group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && mesh.geometry) geos.add(mesh.geometry as THREE.BufferGeometry);
    });
    geos.forEach((g) => g.dispose());
  }

  /** Removes an object from state + scene (internal; callers decide whether to announce). */
  function deleteObjectById(id: string): boolean {
    const i = placedObjects.findIndex((o) => o.id === id);
    if (i < 0) return false;
    const group = objectGroups.get(id);
    if (group) {
      objectRoot.remove(group);
      disposeGroup(group);
      objectGroups.delete(id);
    }
    placedObjects.splice(i, 1);
    if (selectedId === id) selectedId = null;
    requestShadowUpdate();
    syncInspector();
    updateSelectionRing();
    refreshBuildHint();
    return true;
  }

  /** Programmatic / UI placement path. Returns the new plain-data object or null when blocked. */
  function placeObjectAt(type: string, x: number, z: number, rotationY = 0, scale?: number): PlacedObject | null {
    const def = getObjectDef(type);
    if (!def) return null;
    const sc = clamp(scale ?? def.defaultScale, def.minScale, def.maxScale);
    const sx = snapTo(x);
    const sz = snapTo(z);
    if (!canPlaceAt(type, sx, sz, sc)) return null;
    const data: PlacedObject = { id: makeObjectId(), type, x: sx, z: sz, rotationY: wrapAngle(rotationY), scale: sc };
    addPlacedObject(data, true);
    return data;
  }

  function tryPlaceArmed(x: number, z: number): boolean {
    if (!armedType) return false;
    const def = getObjectDef(armedType);
    if (!def) return false;
    const placed = placeObjectAt(armedType, x, z, 0, def.defaultScale);
    if (!placed) {
      showToast('No room there — keep clear of the tray edge and other objects (moss may sit under rocks)', true);
      return false;
    }
    armedType = null;
    buildRing.visible = false;
    setArmedUI();
    selectedId = placed.id;
    syncInspector();
    updateSelectionRing();
    refreshBuildHint();
    return true;
  }

  // Keep the renderer ray in sync with a pointer event's screen coordinates.
  function rayFromPointer(ev: { clientX: number; clientY: number }): void {
    const rect = canvas.getBoundingClientRect();
    ndc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, camera);
  }

  function pickObjectId(ev: { clientX: number; clientY: number }): string | null {
    rayFromPointer(ev);
    objectRoot.updateMatrixWorld(true);
    const hits = raycaster.intersectObject(objectRoot, true);
    if (hits.length === 0) return null;
    let o: THREE.Object3D | null = hits[0].object;
    while (o) {
      if (typeof o.userData.objectId === 'string') return o.userData.objectId as string;
      o = o.parent;
    }
    return null;
  }

  function updateBuildCursor(ev: PointerEvent): void {
    if (mode !== 'build' || !armedType || buildDrag) {
      buildRing.visible = false;
      return;
    }
    const def = getObjectDef(armedType);
    if (!def) {
      buildRing.visible = false;
      return;
    }
    const hit = pointerToSand(ev);
    if (!hit || !hit.inside) {
      buildRing.visible = false;
      return;
    }
    const sx = snapTo(hit.x);
    const sz = snapTo(hit.z);
    const ok = canPlaceAt(armedType, sx, sz, def.defaultScale);
    const r = def.footprint * def.defaultScale;
    buildRing.visible = true;
    buildRing.scale.set(r, r, 1);
    buildRing.position.set(sx, SAND_BASE_Y + 0.04, sz);
    (buildRing.material as THREE.MeshBasicMaterial).color.set(ok ? RING_OK : RING_BAD);
  }

  interface BuildDrag {
    pointerId: number;
    id: string;
    offsetX: number;
    offsetZ: number;
    startX: number;
    startZ: number;
    moved: boolean;
  }
  let buildDrag: BuildDrag | null = null;

  function onBuildPointerDown(ev: PointerEvent): void {
    if (ev.button !== 0 || buildDrag) return;
    if (armedType) {
      const hit = pointerToSand(ev);
      if (!hit || !hit.inside) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      tryPlaceArmed(hit.x, hit.z);
      return;
    }
    const picked = pickObjectId(ev);
    if (!picked) {
      if (selectedId) selectObject(null);
      return; // empty sand: OrbitControls owns this left-drag (orbit)
    }
    const obj = placedObjects.find((o) => o.id === picked);
    if (!obj) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    selectObject(obj.id);
    const hit = pointerToSand(ev);
    const hx = hit ? hit.x : obj.x;
    const hz = hit ? hit.z : obj.z;
    buildDrag = {
      pointerId: ev.pointerId,
      id: obj.id,
      offsetX: obj.x - hx,
      offsetZ: obj.z - hz,
      startX: obj.x,
      startZ: obj.z,
      moved: false,
    };
    canvas.classList.add('is-dragging');
    try {
      canvas.setPointerCapture(ev.pointerId);
    } catch {
      /* pointer capture is best-effort */
    }
    refreshBuildHint();
  }

  function onBuildPointerMove(ev: PointerEvent): void {
    if (buildDrag) {
      if (ev.pointerId !== buildDrag.pointerId) return;
      ev.preventDefault();
      const hit = pointerToSand(ev);
      if (!hit) return;
      const obj = placedObjects.find((o) => o.id === buildDrag!.id);
      if (!obj) return;
      const cx = snapTo(clamp(hit.x + buildDrag.offsetX, -SAND_HALF_W, SAND_HALF_W));
      const cz = snapTo(clamp(hit.z + buildDrag.offsetZ, -SAND_HALF_D, SAND_HALF_D));
      if (canPlaceAt(obj.type, cx, cz, obj.scale, obj.id)) {
        if (Math.hypot(cx - obj.x, cz - obj.z) > 0.004) {
          obj.x = cx;
          obj.z = cz;
          const group = objectGroups.get(obj.id);
          group?.position.set(cx, SAND_BASE_Y, cz);
          if (!buildDrag.moved) {
            buildDrag.moved = true;
            refreshBuildHint();
          }
          requestShadowUpdate();
        }
        placeSelectionRing(obj, cx, cz, RING_OK);
      } else {
        (selectionRing.material as THREE.MeshBasicMaterial).color.set(RING_BAD);
      }
      return;
    }
    updateBuildCursor(ev);
  }

  function finishBuildPointer(ev: PointerEvent, cancelled: boolean): void {
    if (!buildDrag || ev.pointerId !== buildDrag.pointerId) return;
    const drag = buildDrag;
    buildDrag = null;
    canvas.classList.remove('is-dragging');
    if (canvas.hasPointerCapture(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId);
    const obj = placedObjects.find((o) => o.id === drag.id);
    if (obj) {
      if (cancelled) {
        obj.x = drag.startX;
        obj.z = drag.startZ;
        objectGroups.get(obj.id)?.position.set(obj.x, SAND_BASE_Y, obj.z);
      } else if (drag.moved) {
        // Set down: press a fresh depression at the final resting place, in one undo group.
        const def = getObjectDef(obj.type);
        if (def && def.depression > 0) pressSand(obj.x, obj.z, def.footprint * obj.scale, def.depression);
      }
    }
    requestShadowUpdate();
    refreshBuildHint();
    updateSelectionRing();
  }

  // Sliders + delete/deselect buttons.
  objRotationInput.addEventListener('input', () => {
    const obj = selectedId ? placedObjects.find((o) => o.id === selectedId) : undefined;
    if (!obj) return;
    const deg = Number(objRotationInput.value);
    obj.rotationY = (deg * Math.PI) / 180;
    const group = objectGroups.get(obj.id);
    if (group) group.rotation.y = obj.rotationY;
    objRotationValue.textContent = `${Math.round(deg)}°`;
    paintRange(objRotationInput);
    requestShadowUpdate();
  });
  objScaleInput.addEventListener('input', () => {
    const obj = selectedId ? placedObjects.find((o) => o.id === selectedId) : undefined;
    if (!obj) return;
    const next = Number(objScaleInput.value);
    if (!canPlaceAt(obj.type, obj.x, obj.z, next, obj.id)) {
      showToast('No room to scale that far here', true);
      syncInspector();
      return;
    }
    obj.scale = next;
    const group = objectGroups.get(obj.id);
    if (group) group.scale.setScalar(next);
    objScaleValue.textContent = `${next.toFixed(2)}×`;
    paintRange(objScaleInput);
    updateSelectionRing();
    requestShadowUpdate();
  });
  objDeleteBtn.addEventListener('click', () => {
    if (!selectedId) return;
    if (deleteObjectById(selectedId)) showToast('Object removed');
  });
  objDeselectBtn.addEventListener('click', () => selectObject(null));

  // Wheel over the selected object rotates it (snapped to 7.5°) instead of zooming the camera.
  function onCanvasWheel(ev: WheelEvent): void {
    if (mode !== 'build' || !selectedId || buildDrag) return;
    const obj = placedObjects.find((o) => o.id === selectedId);
    const group = objectGroups.get(selectedId);
    if (!obj || !group) return;
    rayFromPointer(ev);
    objectRoot.updateMatrixWorld(true);
    const hits = raycaster.intersectObject(group, true);
    if (hits.length === 0) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    const step = (Math.PI / 24) * (ev.deltaY > 0 ? -1 : 1);
    obj.rotationY = wrapAngle(obj.rotationY + step);
    group.rotation.y = obj.rotationY;
    syncInspector();
    requestShadowUpdate();
  }

  // ── Mobile dock: phone-width panels open as sheets via the dock buttons ──
  const mobileToolsBtn = $<HTMLButtonElement>('mobile-tools-btn');
  const mobileGardenBtn = $<HTMLButtonElement>('mobile-garden-btn');
  const rightPanelEl = $('right-panel');
  const closeMobilePanels = (): void => {
    leftPanel.classList.remove('mobile-open');
    rightPanelEl.classList.remove('mobile-open');
    mobileToolsBtn.setAttribute('aria-expanded', 'false');
    mobileGardenBtn.setAttribute('aria-expanded', 'false');
  };
  const toggleMobilePanel = (panel: HTMLElement, btn: HTMLButtonElement): void => {
    const opening = !panel.classList.contains('mobile-open');
    closeMobilePanels();
    if (opening) {
      panel.classList.add('mobile-open');
      btn.setAttribute('aria-expanded', 'true');
      panel.scrollTop = 0;
    }
  };
  mobileToolsBtn.addEventListener('click', () => toggleMobilePanel(leftPanel, mobileToolsBtn));
  mobileGardenBtn.addEventListener('click', () => toggleMobilePanel(rightPanelEl, mobileGardenBtn));

  function setMode(next: 'rake' | 'build'): void {
    closeMobilePanels();
    if (activeStroke) {
      sandField.endStroke();
      activeStroke = null;
    }
    buildDrag = null;
    canvas.classList.remove('is-dragging');
    mode = next;
    document.body.dataset.mode = mode;
    modeRakeBtn.classList.toggle('active', mode === 'rake');
    modeRakeBtn.setAttribute('aria-selected', String(mode === 'rake'));
    modeBuildBtn.classList.toggle('active', mode === 'build');
    modeBuildBtn.setAttribute('aria-selected', String(mode === 'build'));
    // Rake: left = rake, right-drag = orbit, middle = pan. Build: left-drag empty = orbit, right/middle = pan.
    controls.mouseButtons =
      mode === 'rake'
        ? { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE }
        : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
    // Touch gestures per mode: rake disables one-finger orbit (ONE = null); two fingers twist-orbit + pinch-zoom.
    // Build: one finger rotates the camera, two fingers dolly + rotate.
    if (mode === 'rake') {
      controls.touches.ONE = null;
      controls.touches.TWO = THREE.TOUCH.DOLLY_ROTATE;
    } else {
      controls.touches.ONE = THREE.TOUCH.ROTATE;
      controls.touches.TWO = THREE.TOUCH.DOLLY_ROTATE;
    }
    canvas.classList.toggle('mode-rake', mode === 'rake');
    canvas.classList.toggle('mode-build', mode === 'build');
    leftPanel.hidden = mode !== 'rake';
    mobileToolsBtn.hidden = mode !== 'rake';
    buildSection.hidden = mode !== 'build';
    // In Build Mode the Object Library moves to the top of the right panel; Rake Mode puts Camera/Light first.
    const rp = document.getElementById('right-panel');
    const gardenAnchor = document.getElementById('garden-section');
    if (rp && buildSection.parentElement === rp) {
      if (mode === 'build') rp.insertBefore(buildSection, rp.firstElementChild);
      else if (gardenAnchor) rp.insertBefore(buildSection, gardenAnchor);
      rp.scrollTop = 0;
    }
    brushRing.visible = false;
    buildRing.visible = false;
    if (mode === 'rake') {
      armedType = null;
      setArmedUI();
      setHint(hintFor(activeTool));
    } else {
      setHint('Build Mode — pick an object · Drag to move · One finger orbits · Two fingers zoom + orbit');
      refreshBuildHint();
    }
    updateSelectionRing();
  }

  modeRakeBtn.addEventListener('click', () => setMode('rake'));
  modeBuildBtn.addEventListener('click', () => setMode('build'));

  // Capture-phase pointerdown lets Build/Rake claim a gesture before OrbitControls sees it.
  canvas.addEventListener(
    'pointerdown',
    (ev) => {
      // Touching the sand closes any open phone panel sheet first.
      closeMobilePanels();
      if (ev.pointerType === 'touch') touchPointers.add(ev.pointerId);
      // Second+ finger in rake mode: cancel the one-finger rake stroke; OrbitControls takes over the gesture.
      if (mode === 'rake' && touchPointers.size >= 2) cancelRakeStrokeForTouch();
      if (mode === 'rake') {
        const before = activeStroke;
        const prevRedo = sandField.historyVersion;
        onRakePointerDown(ev);
        // If the rake handler accepted the gesture it either started a stroke or pushed history.
        // Touch gestures are left for OrbitControls: no stopImmediatePropagation on touch.
        if (before !== activeStroke || prevRedo !== sandField.historyVersion) {
          if (ev.pointerType !== 'touch') ev.stopImmediatePropagation();
        }
      } else {
        onBuildPointerDown(ev);
      }
    },
    { capture: true },
  );
  canvas.addEventListener('pointermove', (ev) => {
    if (mode === 'rake') onRakePointerMove(ev);
    else onBuildPointerMove(ev);
  });
  canvas.addEventListener('pointerup', (ev) => {
    if (ev.pointerType === 'touch') touchPointers.delete(ev.pointerId);
    if (mode === 'rake') finishRakeStroke(ev, true);
    else finishBuildPointer(ev, false);
  });
  canvas.addEventListener('pointercancel', (ev) => {
    if (ev.pointerType === 'touch') touchPointers.delete(ev.pointerId);
    if (mode === 'rake') finishRakeStroke(ev, false);
    else finishBuildPointer(ev, true);
  });
  canvas.addEventListener('pointerleave', () => {
    if (!activeStroke) brushRing.visible = false;
    if (!buildDrag) buildRing.visible = false;
  });
  canvas.addEventListener('lostpointercapture', (ev) => {
    if (ev.pointerType === 'touch') touchPointers.delete(ev.pointerId);
  });
  canvas.addEventListener('wheel', onCanvasWheel, { passive: false, capture: true });

  setMode('rake');

  // ── Undo / redo / reset ────────────────────────────────────────────────
  const undoBtn = $<HTMLButtonElement>('undo-btn');
  const redoBtn = $<HTMLButtonElement>('redo-btn');
  const resetBtn = $<HTMLButtonElement>('reset-sand-btn');

  const refreshHistoryUI = (): void => {
    undoBtn.disabled = !sandField.canUndo;
    redoBtn.disabled = !sandField.canRedo;
  };
  let lastHistoryVersion = -1;

  const doUndo = (): void => {
    if (activeStroke) return;
    if (sandField.undo()) showToast('Undone');
  };
  const doRedo = (): void => {
    if (activeStroke) return;
    if (sandField.redo()) showToast('Redone');
  };
  undoBtn.addEventListener('click', doUndo);
  redoBtn.addEventListener('click', doRedo);

  // Reset Sand: confirmation lives in the button itself (no modal).
  let resetConfirming = false;
  let resetConfirmTimer = 0;
  const cancelResetConfirm = (): void => {
    resetConfirming = false;
    window.clearTimeout(resetConfirmTimer);
    resetBtn.classList.remove('confirming');
    resetBtn.textContent = 'Reset Sand';
  };
  resetBtn.addEventListener('click', () => {
    if (!resetConfirming) {
      resetConfirming = true;
      resetBtn.classList.add('confirming');
      resetBtn.textContent = 'Click again to reset';
      resetConfirmTimer = window.setTimeout(cancelResetConfirm, 2800);
      return;
    }
    cancelResetConfirm();
    sandField.reset();
    showToast('Sand raked flat');
  });

  window.addEventListener('keydown', (ev) => {
    const target = ev.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
    const key = ev.key.toLowerCase();
    if (key === 'escape' && !galleryOverlay.hidden) {
      ev.preventDefault();
      closeGallery();
      return;
    }
    if (ev.ctrlKey || ev.metaKey) {
      if (key === 'z') {
        ev.preventDefault();
        if (ev.shiftKey) doRedo();
        else doUndo();
      } else if (key === 'y') {
        ev.preventDefault();
        doRedo();
      }
      return;
    }
    if (ev.altKey) return;
    if (key === 'escape') {
      if (mode === 'build') {
        if (armedType) armObject(null);
        else if (selectedId) selectObject(null);
      }
      return;
    }
    if (key === 'delete' || key === 'backspace') {
      if (mode === 'build' && selectedId) {
        ev.preventDefault();
        if (deleteObjectById(selectedId)) showToast('Object removed');
      }
      return;
    }
    if (key === 'b' && !ev.shiftKey) {
      ev.preventDefault();
      setMode('build');
      return;
    }
    if (key === 'r' && !ev.shiftKey) {
      ev.preventDefault();
      setMode('rake');
      return;
    }
    const tool = availableTools.find((t) => t.hotkey === ev.key);
    if (tool) {
      ev.preventDefault();
      if (mode !== 'rake') setMode('rake');
      selectTool(tool.id);
    }
  });

  // ── Camera view presets with a gentle tween ────────────────────────────
  let tween: {
    fromPos: THREE.Vector3;
    toPos: THREE.Vector3;
    fromTarget: THREE.Vector3;
    toTarget: THREE.Vector3;
    start: number;
    duration: number;
  } | null = null;

  const setView = (name: string, immediate = false): void => {
    const preset = VIEWS[name] ?? VIEWS.reset;
    document.querySelectorAll<HTMLButtonElement>('#camera-views button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === name);
    });
    if (immediate) {
      tween = null;
      camera.position.copy(preset.position);
      controls.target.copy(preset.target);
      controls.update();
      return;
    }
    tween = {
      fromPos: camera.position.clone(),
      toPos: preset.position.clone(),
      fromTarget: controls.target.clone(),
      toTarget: preset.target.clone(),
      start: performance.now(),
      duration: 980,
    };
  };

  document.querySelectorAll<HTMLButtonElement>('#camera-views button').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.view ?? 'reset'));
  });
  document.querySelector<HTMLButtonElement>('#camera-views button[data-view="reset"]')?.classList.add('active');
  controls.addEventListener('start', () => {
    tween = null;
    document.querySelectorAll('#camera-views button.active').forEach((b) => b.classList.remove('active'));
  });

  // ── FPS counter ────────────────────────────────────────────────────────
  const fpsCounter = $('fps-counter');
  const fpsToggle = $('fps-toggle');
  let fps = 0;
  let frames = 0;
  let fpsWindowStart = performance.now();
  fpsToggle.addEventListener('click', () => {
    fpsCounter.hidden = !fpsCounter.hidden;
    fpsToggle.setAttribute('aria-pressed', String(!fpsCounter.hidden));
  });

  // ── Optional ambient sound: procedural WebAudio wind + chimes, default OFF ──
  const soundToggle = $<HTMLButtonElement>('sound-toggle');
  const ambient = new AmbientAudio();
  let soundBusy = false;
  const syncSoundUI = (): void => {
    const on = ambient.enabled;
    soundToggle.textContent = on ? 'Sound on' : 'Sound off';
    soundToggle.setAttribute('aria-pressed', String(on));
    soundToggle.classList.toggle('sound-on', on);
    soundToggle.title = on ? 'Ambient wind and chimes on — click to mute' : 'Procedural ambient sound (off by default)';
  };
  soundToggle.addEventListener('click', async () => {
    if (soundBusy) return;
    soundBusy = true;
    try {
      if (ambient.enabled) {
        ambient.stop();
      } else {
        const started = await ambient.start();
        if (!started) showToast('Audio could not start in this browser', true);
      }
      syncSoundUI();
    } finally {
      soundBusy = false;
    }
  });
  syncSoundUI();
  window.addEventListener('pagehide', () => ambient.stop());

  // ── Zen Mode: HUD fades to 10% after 3 s without UI interaction ────────
  // Any pointer/key on the HUD brings it back; interacting with the canvas (raking,
  // orbiting, placing) is not UI interaction, so the chrome stays out of the way.
  const ZEN_IDLE_MS = 3000;
  let zenIdle = false;
  let zenTimer = 0;
  const wakeFromZen = (): void => {
    if (zenIdle) {
      zenIdle = false;
      document.body.classList.remove('zen-idle');
    }
    window.clearTimeout(zenTimer);
    zenTimer = window.setTimeout(() => {
      zenIdle = true;
      document.body.classList.add('zen-idle');
    }, ZEN_IDLE_MS);
  };
  const onUiPointer = (ev: Event): void => {
    const t = ev.target as Element | null;
    if (t && typeof t.closest === 'function' && t.closest('#stage')) return;
    wakeFromZen();
  };
  window.addEventListener('pointerdown', onUiPointer, true);
  window.addEventListener('pointermove', onUiPointer, { capture: true, passive: true });
  window.addEventListener('wheel', onUiPointer, { capture: true, passive: true });
  window.addEventListener('keydown', () => wakeFromZen(), true);
  wakeFromZen();

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight, false);
  });

  updateBrushRingRadius();
  syncToolUI();

  // ── Lighting presets UI ────────────────────────────────────────────────
  const lightingGridEl = $('lighting-presets');
  const lightCards = new Map<LightingPreset, HTMLButtonElement>();
  for (const meta of LIGHTING_PRESETS) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'light-card';
    card.dataset.lighting = meta.id;
    card.title = `${meta.label} — ${meta.blurb}`;
    card.innerHTML = `<span class="light-swatch" style="background: linear-gradient(135deg, ${meta.swatch[0]}, ${meta.swatch[1]})"></span><span class="light-text"><span class="light-label">${meta.label}</span><span class="light-blurb">${meta.blurb}</span></span>`;
    card.addEventListener('click', () => {
      applyLightingPreset(meta.id);
      showToast(`${meta.label} light`);
    });
    lightingGridEl.appendChild(card);
    lightCards.set(meta.id, card);
  }
  function syncLightingUI(preset: LightingPreset): void {
    lightCards.forEach((card, id) => {
      const on = id === preset;
      card.classList.toggle('active', on);
      card.setAttribute('aria-pressed', String(on));
    });
  }
  lightingUIHook = syncLightingUI;
  syncLightingUI(currentLighting);

  // ── Save system, autosave, gallery, export/import ──────────────────────
  const currentNameEl = $('current-garden-name');
  const autosaveStatusEl = $('autosave-status');
  const saveNameInput = $<HTMLInputElement>('save-name');
  const saveBtn = $<HTMLButtonElement>('save-btn');
  const saveAsBtn = $<HTMLButtonElement>('save-as-btn');
  const galleryBtn = $<HTMLButtonElement>('gallery-btn');
  const exportBtn = $<HTMLButtonElement>('export-btn');
  const importBtn = $<HTMLButtonElement>('import-btn');
  const importFileInput = $<HTMLInputElement>('import-file');
  const galleryOverlay = $('gallery-overlay');
  const galleryGrid = $('gallery-grid');
  const galleryEmpty = $('gallery-empty');
  const gallerySubtitle = $('gallery-subtitle');
  const galleryCloseBtn = $<HTMLButtonElement>('gallery-close');

  const SAFE_THUMB = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/;
  let currentGardenName = 'Untitled Garden';
  let hasSavedCurrent = false;
  let renamingName: string | null = null;

  function refreshGardenNameUI(): void {
    currentNameEl.textContent = currentGardenName;
  }

  function setSaveStatus(text: string, good = true): void {
    autosaveStatusEl.textContent = text;
    autosaveStatusEl.classList.toggle('saved', good && text.length > 0);
  }

  function safeFileName(name: string): string {
    return normalizeGardenName(name)
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/\s+/g, '_');
  }

  /** Copies the current 3D canvas into a 480×300 JPEG data URL for gallery thumbnails. */
  function captureThumbnail(): string | undefined {
    try {
      syncSandSurface();
      controls.update();
      // O5: WebGPU path uses RenderPipeline MRT bloom; WebGL path keeps renderer.render.
      renderPipeline ? renderPipeline.render() : renderer.render(scene, camera);
      const src = renderer.domElement as HTMLCanvasElement;
      const sw = src.width;
      const sh = src.height;
      if (sw < 8 || sh < 8) return undefined;
      const targetAspect = 16 / 10;
      let cw = sw;
      let ch = Math.round(sw / targetAspect);
      if (ch > sh) {
        ch = sh;
        cw = Math.round(sh * targetAspect);
      }
      const sx = Math.round((sw - cw) / 2);
      const sy = Math.round((sh - ch) / 2);
      const c = document.createElement('canvas');
      c.width = 480;
      c.height = 300;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) return undefined;
      ctx.fillStyle = '#2e2b27';
      ctx.fillRect(0, 0, 480, 300);
      ctx.drawImage(src, sx, sy, cw, ch, 0, 0, 480, 300);
      // Reject blank or uniform captures (e.g. an unreadable backbuffer) so the gallery uses its placeholder.
      const sample = ctx.getImageData(0, 0, 480, 300).data;
      let sum = 0;
      let sumSq = 0;
      let n = 0;
      for (let i = 0; i < sample.length; i += 4 * 97) {
        const l = sample[i] * 0.299 + sample[i + 1] * 0.587 + sample[i + 2] * 0.114;
        sum += l;
        sumSq += l * l;
        n++;
      }
      const mean = sum / n;
      const variance = sumSq / n - mean * mean;
      if (!(variance > 10)) return undefined;
      const url = c.toDataURL('image/jpeg', 0.82);
      return url.length > 600 ? url : undefined;
    } catch (err) {
      console.warn('[zen] Thumbnail capture failed:', err);
      return undefined;
    }
  }

  /** Snapshots the live garden into a version-1 GardenSave. */
  function captureGarden(name = currentGardenName, withThumbnail = true): GardenSave {
    const save: GardenSave = {
      version: 1,
      name: normalizeGardenName(name),
      savedAt: Date.now(),
      sand: sandField.serialize(),
      objects: placedObjects.map((o) => ({ ...o })),
      lighting: currentLighting,
      camera: {
        x: camera.position.x,
        y: camera.position.y,
        z: camera.position.z,
        tx: controls.target.x,
        ty: controls.target.y,
        tz: controls.target.z,
      },
    };
    if (withThumbnail) {
      const thumb = captureThumbnail();
      if (thumb) save.thumbnail = thumb;
    }
    return save;
  }

  function clearObjectsForLoad(): void {
    for (const g of objectGroups.values()) {
      objectRoot.remove(g);
      disposeGroup(g);
    }
    objectGroups.clear();
    placedObjects.length = 0;
    selectedId = null;
    armedType = null;
    buildDrag = null;
    buildRing.visible = false;
    canvas.classList.remove('is-dragging');
    setArmedUI();
    syncInspector();
    updateSelectionRing();
    refreshBuildHint();
  }

  /** Restores sand, objects, lighting and camera from a GardenSave (throws on bad data without partial load). */
  function applySaveToScene(save: GardenSave): void {
    if (!isValidGarden(save)) throw new Error('Invalid garden data');
    for (const o of save.objects) {
      if (!getObjectDef(o.type)) throw new Error(`Unknown object type "${o.type}"`);
    }
    // SandField.deserialize validates before mutating, so a bad payload leaves the current sand intact.
    sandField.deserialize(save.sand);
    clearObjectsForLoad();
    for (const o of save.objects) {
      const data: PlacedObject = { id: o.id, type: o.type, x: o.x, z: o.z, rotationY: o.rotationY, scale: o.scale };
      placedObjects.push(data);
      objectRoot.add(createPlacedGroup(data));
    }
    syncObjectSeq();
    selectedId = null;
    syncInspector();
    updateSelectionRing();
    refreshBuildHint();
    applyLightingPreset(save.lighting);
    tween = null;
    camera.position.set(save.camera.x, save.camera.y, save.camera.z);
    controls.target.set(save.camera.tx, save.camera.ty, save.camera.tz);
    controls.update();
    document.querySelectorAll('#camera-views button.active').forEach((b) => b.classList.remove('active'));
    requestShadowUpdate();
  }

  function doSave(): void {
    try {
      const typed = saveNameInput.value.trim();
      const target = normalizeGardenName(typed || currentGardenName);
      const existed = !!saves.load(target);
      const stored = saves.store(captureGarden(target, true));
      currentGardenName = stored.name;
      hasSavedCurrent = true;
      saveNameInput.value = '';
      refreshGardenNameUI();
      setSaveStatus(existed ? 'Saved · updated' : 'Saved');
      showToast(existed ? `Updated “${stored.name}”` : `Saved “${stored.name}”`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not save garden', true);
    }
  }

  function doSaveAsNew(): void {
    try {
      const typed = saveNameInput.value.trim();
      const base = typed || (hasSavedCurrent ? `${currentGardenName} copy` : currentGardenName);
      const target = uniqueGardenName(base, new Set(saves.list().map((s) => s.name)));
      const stored = saves.store(captureGarden(target, true));
      currentGardenName = stored.name;
      hasSavedCurrent = true;
      saveNameInput.value = '';
      refreshGardenNameUI();
      setSaveStatus('Saved · new');
      showToast(`Saved as “${stored.name}”`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not save garden', true);
    }
  }

  function downloadText(filename: string, text: string): void {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  saveBtn.addEventListener('click', doSave);
  saveAsBtn.addEventListener('click', doSaveAsNew);
  saveNameInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      doSave();
    }
  });

  exportBtn.addEventListener('click', () => {
    try {
      const live = captureGarden(currentGardenName, true);
      downloadText(`${safeFileName(live.name)}.zen-garden.json`, JSON.stringify(live, null, 2));
      showToast(`Exported “${live.name}”`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not export garden', true);
    }
  });

  importBtn.addEventListener('click', () => importFileInput.click());
  importFileInput.addEventListener('change', async () => {
    const file = importFileInput.files?.[0];
    if (!file) return;
    let storedName: string | null = null;
    try {
      const text = await file.text();
      const imported = saves.importJSON(text);
      storedName = imported.name;
      try {
        applySaveToScene(imported);
      } catch (err) {
        // The stored copy would be unusable (corrupt sand / unknown object); roll it back.
        saves.remove(imported.name);
        throw err;
      }
      storedName = null;
      currentGardenName = imported.name;
      hasSavedCurrent = true;
      saveNameInput.value = '';
      refreshGardenNameUI();
      setSaveStatus('Imported');
      if (!galleryOverlay.hidden) renderGallery();
      showToast(`Imported “${imported.name}”`);
    } catch (err) {
      if (storedName) saves.remove(storedName);
      showToast(err instanceof Error ? `Import failed: ${err.message}` : 'Import failed', true);
    } finally {
      importFileInput.value = '';
    }
  });

  function formatSavedAt(ts: number): string {
    try {
      return new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ts));
    } catch {
      return new Date(ts).toLocaleString();
    }
  }

  function makeButton(label: string, extraClass = ''): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = extraClass === 'primary' ? 'btn primary' : `btn ghost ${extraClass}`.trim();
    b.textContent = label;
    return b;
  }

  function renderGallery(): void {
    const list = saves.list();
    galleryGrid.textContent = '';
    galleryEmpty.hidden = list.length > 0;
    galleryGrid.hidden = list.length === 0;
    gallerySubtitle.textContent =
      list.length > 0
        ? `${list.length} garden${list.length === 1 ? '' : 's'} · stored locally, never uploaded`
        : 'Saved on this device · stored locally, never uploaded';

    for (const save of list) {
      const card = document.createElement('article');
      card.className = 'gallery-card';
      card.dataset.gardenName = save.name;

      const thumb = document.createElement('div');
      thumb.className = 'gallery-thumb';
      if (save.thumbnail && SAFE_THUMB.test(save.thumbnail)) {
        const img = document.createElement('img');
        img.alt = `${save.name} thumbnail`;
        img.src = save.thumbnail;
        thumb.appendChild(img);
      } else {
        const ph = document.createElement('div');
        ph.className = 'thumb-placeholder';
        ph.textContent = '禅';
        thumb.appendChild(ph);
      }

      const body = document.createElement('div');
      body.className = 'gallery-body';

      if (renamingName === save.name) {
        const form = document.createElement('div');
        form.className = 'rename-form';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'rename-input';
        input.maxLength = 48;
        input.value = save.name;
        input.setAttribute('aria-label', 'New garden name');
        const row = document.createElement('div');
        row.className = 'rename-row';
        const ok = makeButton('Save name', 'primary');
        const cancel = makeButton('Cancel');
        const commit = (): void => {
          const res = saves.rename(save.name, input.value);
          if (!res.ok || !res.save) {
            showToast(res.error ?? 'Rename failed', true);
            input.focus();
            return;
          }
          if (hasSavedCurrent && currentGardenName === save.name) {
            currentGardenName = res.save.name;
            refreshGardenNameUI();
          }
          renamingName = null;
          renderGallery();
          showToast(`Renamed to “${res.save.name}”`);
        };
        ok.addEventListener('click', commit);
        cancel.addEventListener('click', () => {
          renamingName = null;
          renderGallery();
        });
        input.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            commit();
          } else if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            renamingName = null;
            renderGallery();
          }
        });
        row.append(ok, cancel);
        const date = document.createElement('p');
        date.className = 'gallery-date';
        date.textContent = formatSavedAt(save.savedAt);
        form.append(input, row);
        body.append(form, date);
        window.setTimeout(() => {
          input.focus();
          input.select();
        }, 0);
      } else {
        const titleRow = document.createElement('div');
        titleRow.className = 'gallery-title-row';
        const titleWrap = document.createElement('div');
        const h3 = document.createElement('h3');
        h3.className = 'gallery-name';
        h3.textContent = save.name;
        const date = document.createElement('p');
        date.className = 'gallery-date';
        date.textContent = formatSavedAt(save.savedAt);
        titleWrap.append(h3, date);
        titleRow.appendChild(titleWrap);
        if (hasSavedCurrent && save.name === currentGardenName) {
          const badge = document.createElement('span');
          badge.className = 'gallery-badge';
          badge.textContent = 'Current';
          titleRow.appendChild(badge);
        }
        body.appendChild(titleRow);

        const actions = document.createElement('div');
        actions.className = 'gallery-actions';
        const loadBtn = makeButton('Load', 'load-btn');
        loadBtn.dataset.action = 'load';
        loadBtn.addEventListener('click', () => {
          try {
            const loaded = saves.load(save.name);
            if (!loaded) throw new Error('Garden not found');
            applySaveToScene(loaded);
            currentGardenName = loaded.name;
            hasSavedCurrent = true;
            saveNameInput.value = '';
            refreshGardenNameUI();
            setSaveStatus('Loaded');
            closeGallery();
            showToast(`Loaded “${loaded.name}”`);
          } catch (err) {
            showToast(err instanceof Error ? `Could not load: ${err.message}` : 'Could not load garden', true);
          }
        });
        const renameBtn = makeButton('Rename');
        renameBtn.dataset.action = 'rename';
        renameBtn.addEventListener('click', () => {
          renamingName = save.name;
          renderGallery();
        });
        const dupBtn = makeButton('Duplicate');
        dupBtn.dataset.action = 'duplicate';
        dupBtn.addEventListener('click', () => {
          try {
            const copy = saves.duplicate(save.name);
            if (!copy) return;
            renderGallery();
            showToast(`Duplicated as “${copy.name}”`);
          } catch (err) {
            showToast(err instanceof Error ? `Could not duplicate: ${err.message}` : 'Could not duplicate garden', true);
          }
        });
        const expBtn = makeButton('Export');
        expBtn.dataset.action = 'export';
        expBtn.addEventListener('click', () => {
          const json = saves.exportJSON(save.name);
          if (!json) return;
          downloadText(`${safeFileName(save.name)}.zen-garden.json`, json);
          showToast(`Exported “${save.name}”`);
        });
        const delBtn = makeButton('Delete', 'danger');
        delBtn.dataset.action = 'delete';
        delBtn.addEventListener('click', () => {
          try {
            if (!saves.remove(save.name)) return;
            if (renamingName === save.name) renamingName = null;
            if (hasSavedCurrent && currentGardenName === save.name) {
              hasSavedCurrent = false;
              setSaveStatus('');
            }
            renderGallery();
            refreshGardenNameUI();
            showToast(`Deleted “${save.name}”`);
          } catch (err) {
            showToast(err instanceof Error ? `Could not delete: ${err.message}` : 'Could not delete garden', true);
          }
        });
        actions.append(loadBtn, renameBtn, dupBtn, expBtn, delBtn);
        body.appendChild(actions);
      }

      card.append(thumb, body);
      galleryGrid.appendChild(card);
    }
  }

  function openGallery(): void {
    renamingName = null;
    renderGallery();
    galleryOverlay.hidden = false;
  }

  function closeGallery(): void {
    galleryOverlay.hidden = true;
    renamingName = null;
  }

  galleryBtn.addEventListener('click', openGallery);
  galleryCloseBtn.addEventListener('click', closeGallery);
  galleryOverlay.addEventListener('pointerdown', (ev) => {
    if (ev.target === galleryOverlay) closeGallery();
  });

  /** Captures the current garden into the autosave draft slot (no gallery entry). */
  function autosaveNow(announce = false): void {
    try {
      const draft = captureGarden(currentGardenName, false);
      autosave.write(draft);
      const t = new Date(draft.savedAt);
      setSaveStatus(`Autosaved ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`);
      if (announce) showToast('Draft autosaved');
    } catch (err) {
      console.warn('[zen] Autosave failed:', err);
    }
  }

  window.setInterval(() => autosaveNow(false), 30000);
  window.addEventListener('pagehide', () => autosaveNow(false));
  window.addEventListener('beforeunload', () => autosaveNow(false));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') autosaveNow(false);
  });

  refreshGardenNameUI();

  /** Built-in editable starter garden: concentric rings around one large rock, a wave pattern,
   * one moss patch and one stone lantern, under Golden Hour lighting. Loads only on true first
   * run — no autosave draft, no named saves, and not a selftest page (which needs a blank tray). */
  function loadStarterGarden(): void {
    sandField.reset();
    sandField.clearHistory();
    sandField.beginStroke();
    sandField.applyBrush(-0.55, -0.18, { radius: 0.58, depth: 0.0064, spacing: 0.034, mode: 'groove', pattern: 'rings' });
    sandField.applyBrush(0.55, 0.35, { radius: 0.25, depth: 0.0058, spacing: 0.034, mode: 'groove', pattern: 'wave', angle: 0.24 });
    sandField.endStroke();
    const rock = placeObjectAt('rock-round-large', -0.55, -0.18, 0.3);
    const moss = placeObjectAt('moss-patch', 0.95, 0.6, 0.2);
    const lantern = placeObjectAt('stone-lantern', 0.95, -0.5, 0.25);
    if (!rock || !moss || !lantern) {
      console.warn('[zen] Starter garden placement blocked:', rock, moss, lantern);
    }
    applyLightingPreset('golden');
    setView('reset', true);
    currentGardenName = 'Starter Garden';
    hasSavedCurrent = false;
    refreshGardenNameUI();
    setSaveStatus('Starter Garden · edit freely or Reset Sand');
    requestShadowUpdate();
  }

  // Restore the last autosaved draft on startup (if any). Explicit garden loads stay in the Gallery.
  // The built-in starter garden loads only on true first run: no autosave, no named saves, and
  // not a selftest page. Autosave always wins when present.
  const startupDraft = autosave.read();
  if (startupDraft) {
    try {
      applySaveToScene(startupDraft);
      currentGardenName = normalizeGardenName(startupDraft.name);
      hasSavedCurrent = !!saves.load(currentGardenName);
      refreshGardenNameUI();
      setSaveStatus('Draft restored');
    } catch (err) {
      console.warn('[zen] Could not restore autosaved draft:', err);
      autosave.clear();
      // Graceful fallback: a failed draft restore still leaves a first-run garden if none exists.
      if (!new URLSearchParams(window.location.search).has('selftest') && saves.list().length === 0) {
        loadStarterGarden();
      }
    }
  } else if (!new URLSearchParams(window.location.search).has('selftest') && saves.list().length === 0) {
    loadStarterGarden();
  }

  const debug: ZenDebug = {
    ready: false,
    renderer: info.label,
    rendererKind: info.kind,
    fps: 0,
    scene,
    camera,
    controls,
    setView: (view: string) => setView(view, true),
    getDefaultCamera: () => ({
      position: [DEFAULT_CAMERA.position.x, DEFAULT_CAMERA.position.y, DEFAULT_CAMERA.position.z],
      target: [DEFAULT_CAMERA.target.x, DEFAULT_CAMERA.target.y, DEFAULT_CAMERA.target.z],
    }),
    sand: sandField,
    getTool: () => activeTool,
    setTool: (id: ToolId) => selectTool(id),
    heightChecksum: () => sandField.checksum(),
    worldToScreen: (x: number, y: number, z: number) => {
      const v = new THREE.Vector3(x, y, z).project(camera);
      const rect = canvas.getBoundingClientRect();
      return { x: rect.left + (v.x * 0.5 + 0.5) * rect.width, y: rect.top + (-v.y * 0.5 + 0.5) * rect.height };
    },
    pressSand,
    getBrushInfo: () => {
      const stamp = createBrushStamp(activeTool, 0, brushSettings);
      return {
        tool: activeTool,
        radius: Number(stamp.radius.toFixed(4)),
        depth: stamp.depth,
        tines: stamp.tines,
        spacing: stamp.spacing,
        pattern: stamp.pattern,
        mode: stamp.mode,
      };
    },
    getMode: () => mode,
    setMode: (next: 'rake' | 'build') => setMode(next),
    getObjects: () => placedObjects.map((o) => ({ ...o })),
    getSelectedId: () => selectedId,
    getArmedType: () => armedType,
    placeObject: (type, x, z, rotationY = 0, scale) => {
      const placed = placeObjectAt(type, x, z, rotationY, scale);
      return placed ? { ...placed } : null;
    },
    removeObject: (id) => deleteObjectById(id),
    selectObject: (id) => selectObject(id),
    armObject: (type) => armObject(type),
    canPlaceAt: (type, x, z, scale = 1, ignoreId = null) => canPlaceAt(type, x, z, scale, ignoreId),
    auditLibrary: () =>
      OBJECT_LIBRARY.map((def) => {
        const g = def.create();
        const b = measureGroupBounds(g);
        disposeGroup(g);
        return {
          id: def.id,
          label: def.label,
          w: b.w,
          h: b.h,
          d: b.d,
          top: b.top,
          minY: b.minY,
          longest: Math.max(b.w, b.h, b.d),
          footprint: def.footprint,
        };
      }),
    auditGrounding: (type) => {
      const def = getObjectDef(type);
      if (!def) return null;
      // Build a throwaway placed group (no scene/state/sand mutation) and report its O4 grounding.
      const g = createPlacedGroup({ id: 'audit', type, x: 0, z: 0, rotationY: 0, scale: 1 });
      const island = g.getObjectByName('moss-island');
      const skirt = g.getObjectByName('contact-skirt');
      const fringe = g.getObjectByName('moss-fringe') as THREE.Mesh | undefined;
      const clumps = g.getObjectByName('moss-clumps') as THREE.InstancedMesh | undefined;
      const ib = island ? measureGroupBounds(island) : null;
      const gb = measureGroupBounds(g);
      let cushionPeak = 0;
      const baseY = g.position.y; // createPlacedGroup seats the group on the sand (SAND_BASE_Y)
      g.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && /^moss-(cushion|satellite|lobe|island-cushion|island-lobe)$/.test(m.name)) {
          m.updateWorldMatrix(true, false);
          const p = m.geometry.getAttribute('position');
          const v = new THREE.Vector3();
          for (let i = 0; i < p.count; i++) {
            v.set(p.getX(i), p.getY(i), p.getZ(i)).applyMatrix4(m.matrixWorld);
            const localY = v.y - baseY;
            if (localY > cushionPeak) cushionPeak = localY;
          }
        }
      });
      // O4b island audit (rocks): sample the 96x16 cushion mesh in polar bins and compare it
      // with the rock silhouette (rock-body vertices transformed to group-local space, where
      // y = 0 is the sand plane). Reports:
      //  - centrePeak: cushion height at the island centre above sand (target 0.030-0.045)
      //  - collarMean / collarMin / collarMax: cushion height where the rock base sits
      //    (target 0.015-0.025 = moss collar up the rock face)
      //  - wrap: fraction of perimeter angles whose collar lies in 0.012-0.030 m (target >= 0.8)
      //  - tuck: min over angles of (island rim radius - rock max silhouette radius) (target >= 0.05)
      let islandAudit: {
        centrePeak: number;
        collarMean: number;
        collarMin: number;
        collarMax: number;
        wrap: number;
        tuck: number;
      } | null = null;
      const islandMain = g.getObjectByName('moss-island-cushion') as THREE.Mesh | undefined;
      const rockBody = g.getObjectByName('rock-body') as THREE.Mesh | undefined;
      if (island && islandMain && rockBody) {
        g.updateMatrixWorld(true);
        const invG = new THREE.Matrix4().copy(g.matrixWorld).invert();
        const mIsl = new THREE.Matrix4().multiplyMatrices(invG, islandMain.matrixWorld);
        const mRock = new THREE.Matrix4().multiplyMatrices(invG, rockBody.matrixWorld);
        const ip = islandMain.geometry.getAttribute('position') as THREE.BufferAttribute;
        const SEG = 96;
        const RINGS = 16;
        const ringY: number[][] = [];
        const ringR: number[][] = [];
        for (let j = 1; j <= RINGS; j++) {
          ringY[j] = [];
          ringR[j] = [];
          for (let s = 0; s < SEG; s++) {
            const v = new THREE.Vector3().fromBufferAttribute(ip, 1 + (j - 1) * SEG + s).applyMatrix4(mIsl);
            ringY[j][s] = v.y;
            ringR[j][s] = Math.hypot(v.x, v.z);
          }
        }
        // Sample the rock base in 24 coarse sectors (15 deg) so sparse vertex tessellation
        // doesn't alias the collar measurement: baseR = widest rock radius at y <= 0.05 m
        // (where the rock meets the moss), maxR = widest silhouette radius at any height.
        const NS = 24;
        const baseR = new Float32Array(NS);
        const maxR = new Float32Array(NS);
        const rp = rockBody.geometry.getAttribute('position') as THREE.BufferAttribute;
        const v = new THREE.Vector3();
        for (let i = 0; i < rp.count; i++) {
          v.fromBufferAttribute(rp, i).applyMatrix4(mRock);
          const r = Math.hypot(v.x, v.z);
          if (r < 1e-4) continue;
          let a = Math.atan2(v.z, v.x);
          if (a < 0) a += Math.PI * 2;
          const k = Math.floor((a / (Math.PI * 2)) * NS) % NS;
          if (r > maxR[k]) maxR[k] = r;
          if (v.y <= 0.05 && r > baseR[k]) baseR[k] = r;
        }
        // Interpolate the island cushion at angle theta: rim radius R(theta) and height at rc.
        const rimAndHeight = (theta: number, rc: number): { rim: number; y: number } => {
          const a = ((theta % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
          const f = (a / (Math.PI * 2)) * SEG;
          const s0 = Math.floor(f) % SEG;
          const s1 = (s0 + 1) % SEG;
          const w = f - Math.floor(f);
          const ringAt = (j: number): { r: number; y: number } => ({
            r: ringR[j][s0] * (1 - w) + ringR[j][s1] * w,
            y: ringY[j][s0] * (1 - w) + ringY[j][s1] * w,
          });
          const rim = ringAt(RINGS).r;
          if (rc >= rim) return { rim, y: 0 };
          for (let j = 1; j < RINGS; j++) {
            const r0 = ringAt(j).r;
            const r1 = ringAt(j + 1).r;
            if (rc <= r1) {
              const y0 = ringAt(j).y;
              const y1 = ringAt(j + 1).y;
              const t = Math.max(0, Math.min(1, (rc - r0) / Math.max(1e-6, r1 - r0)));
              return { rim, y: y0 * (1 - t) + y1 * t };
            }
          }
          return { rim, y: 0 };
        };
        const vCentre = new THREE.Vector3().fromBufferAttribute(ip, 0).applyMatrix4(mIsl);
        let sum = 0;
        let cMin = Infinity;
        let cMax = -Infinity;
        let wrapped = 0;
        let tuckMin = Infinity;
        let n = 0;
        for (let k = 0; k < NS; k++) {
          const theta = ((k + 0.5) / NS) * Math.PI * 2;
          const rc = baseR[k] || maxR[k];
          if (rc <= 0) continue;
          const { rim, y } = rimAndHeight(theta, rc);
          sum += y;
          n++;
          cMin = Math.min(cMin, y);
          cMax = Math.max(cMax, y);
          if (y >= 0.015 && y <= 0.03) wrapped++;
          if (maxR[k] > 0) tuckMin = Math.min(tuckMin, rim - maxR[k]);
        }
        islandAudit = {
          centrePeak: Number(vCentre.y.toFixed(4)),
          collarMean: n ? Number((sum / n).toFixed(4)) : 0,
          collarMin: n ? Number(cMin.toFixed(4)) : 0,
          collarMax: n ? Number(cMax.toFixed(4)) : 0,
          wrap: n ? Number((wrapped / n).toFixed(3)) : 0,
          tuck: Number.isFinite(tuckMin) ? Number(tuckMin.toFixed(4)) : 0,
        };
      }
      const fm = fringe ? (fringe.material as THREE.MeshStandardMaterial) : null;
      const img = fm?.map?.image as HTMLCanvasElement | undefined;
      const out = {
        type,
        hasIsland: !!island,
        hasSkirt: !!skirt,
        hasContactShadow: !!g.getObjectByName('moss-contact-shadow'),
        islandAudit,
        island: ib ? { w: ib.w, d: ib.d, top: ib.top } : null,
        fringe: fringe && fm
          ? {
              alphaTest: fm.alphaTest,
              doubleSide: fm.side === THREE.DoubleSide,
              hasMap: !!fm.map,
              mapIsCanvas: !!img && img.tagName === 'CANVAS',
              mapW: img?.width ?? 0,
              mapH: img?.height ?? 0,
              verts: fringe.geometry.getAttribute('position')?.count ?? 0,
              castShadow: fringe.castShadow,
            }
          : null,
        clumps: clumps ? { isInstanced: !!clumps.isInstancedMesh, count: clumps.count } : null,
        cushionPeak: Number(cushionPeak.toFixed(4)),
        boundsTop: Number(gb.top.toFixed(4)),
        boundsW: Number(gb.w.toFixed(4)),
        boundsD: Number(gb.d.toFixed(4)),
      };
      disposeGroup(g);
      return out;
    },
    getCurrentName: () => currentGardenName,
    getLighting: () => currentLighting,
    setLighting: (preset: LightingPreset) => applyLightingPreset(preset),
    captureSave: (name = currentGardenName, withThumbnail = true) => captureGarden(name, withThumbnail),
    applySave: (save: GardenSave) => applySaveToScene(save),
    autosaveNow: (announce = false) => autosaveNow(announce),
    getRendererSettings: () => {
      const rig = scene.getObjectByName('light-rig');
      const sun = rig?.getObjectByName('sun') as THREE.DirectionalLight | undefined;
      return {
        shadowType: shadowState.type,
        shadowsEnabled: shadowState.enabled,
        toneMapping: renderer.toneMapping,
        exposure: renderer.toneMappingExposure,
        backgroundIsTexture: scene.background instanceof THREE.Texture,
        sunIntensity: sun?.intensity ?? 0,
        moonGlow: lanternGlow(currentLighting),
      };
    },
    getAudio: () => ({ enabled: ambient.enabled, state: ambient.contextState, strokes: ambient.strokeCount }),
    getAtmosphere: () => ({
      world: world.info(),
      worldPass: worldPassEnv?.info() ?? null,
      particles: particles.info(),
      zenIdle,
      fog: scene.fog instanceof THREE.Fog,
      groundMap: !!groundMaterial?.map,
    }),
    isZenIdle: () => zenIdle,
    particleSample: () => particles.sample(),
    playSandSound: () => ambient.playSandStroke(0.8),
  };
  window.__zen = debug;

  // Camera containment: hide/mask world geometry that would block the line of
  // sight from an allowed guest camera to the tray sand, so the tray is never
  // occluded at any allowed angle (O2).
  //  - Walls: back wall z=-3.25 (x ±4.6), right wall x=3.85 (z -3.25..2.55),
  //    height ≤1.22 m -> hide when the camera is outside/approaching those planes
  //    (cam.z < -2.85 or cam.x > 3.45).
  //  - Background flora: hedges at z=-4.8 (h ≤1.8 m) and conifers z ≤-4.6
  //    (h ≤4.4 m) -> hide when cam.z < -3.3.
  //  - Hero tree at (2.95, -2.45), trunk 2.4-2.8 m -> hide behind the back-right
  //    corner or within a 1.8 m ground-plane radius of its base.
  //  - Overhanging branch (grounded trunk at x≈1.7, z≈-0.5, 1.3 m tall; bough and
  //    blossom/pine cards up to y≈1.9 m) and edge flora (fern fronds 0.28-0.45 m,
  //    moss tufts 0.08-0.16 m) are small/low framing elements that CAN sit on a
  //    low-angle sightline to a tray corner. Those are tested conservatively each
  //    frame with ray casts to 9 tray sand sample points and hidden only while
  //    they actually block a sightline (with ~220 ms hysteresis so they don't
  //    flicker); they stay visible for normal framing views (Reset / Low Angle).
  const dressingRoot = scene.getObjectByName('world-dressing');
  const branchBlossom = dressingRoot?.getObjectByName('overhanging-blossom') ?? null;
  const branchPine = dressingRoot?.getObjectByName('overhanging-pine') ?? null;
  const fernGroup = scene.getObjectByName('fern-cards') ?? null;
  const tuftGroup = scene.getObjectByName('moss-tufts') ?? null;
  const edgeTargets: THREE.Object3D[] = [fernGroup, tuftGroup].filter((o): o is THREE.Object3D => o !== null);
  const containRay = new THREE.Raycaster();
  const containDir = new THREE.Vector3();
  const containSamples = [
    new THREE.Vector3(0, 0.09, 0),
    new THREE.Vector3(-1.45, 0.09, -0.95),
    new THREE.Vector3(1.45, 0.09, -0.95),
    new THREE.Vector3(-1.45, 0.09, 0.95),
    new THREE.Vector3(1.45, 0.09, 0.95),
    new THREE.Vector3(-1.45, 0.09, 0),
    new THREE.Vector3(1.45, 0.09, 0),
    new THREE.Vector3(0, 0.09, -0.95),
    new THREE.Vector3(0, 0.09, 0.95),
  ];
  let branchHiddenUntil = 0;
  let edgeHiddenUntil = 0;
  const updateCameraContainment = (): void => {
    if (!worldPassEnv) return;
    const cam = camera.position;
    const hideWalls = cam.z < -2.85 || cam.x > 3.45;
    const hideFlora = cam.z < -3.3;
    const heroDist = Math.hypot(cam.x - 2.95, cam.z + 2.45);
    const hideHero = (cam.z < -1.6 && cam.x > 1.2) || heroDist < 1.8;
    for (const child of worldPassEnv.group.children) {
      if (child.name === 'back-wall' || child.name === 'right-wall' ||
          child.name === 'wall-coping' || child.name === 'wall-posts') {
        child.visible = !hideWalls;
      }
      if (child.name === 'hedges' || child.name === 'hedge-sprigs' || child.name === 'conifers') {
        child.visible = !hideFlora;
      }
      if (child.name === 'hero-tree') {
        child.visible = !hideHero;
      }
    }
    // Ray-test the low framing elements (active branch + edge flora) against the
    // tray sightlines. Branch kind follows the lighting preset (blossom for
    // morning/golden, pine for noon/moonlit — mirrors world.update()).
    const nowMs = performance.now();
    const blossomKind = currentLighting === 'morning' || currentLighting === 'golden';
    const activeBranch = blossomKind ? branchBlossom : branchPine;
    let branchBlocks = false;
    let edgeBlocks = false;
    const origin = cam;
    for (const sample of containSamples) {
      if (branchBlocks && edgeBlocks) break;
      containDir.subVectors(sample, origin);
      const dist = containDir.length();
      if (dist < 1e-4) continue;
      containDir.multiplyScalar(1 / dist);
      containRay.set(origin, containDir);
      containRay.near = 0.05;
      containRay.far = dist - 0.02;
      if (!branchBlocks && activeBranch && containRay.intersectObject(activeBranch, true).length > 0) branchBlocks = true;
      if (!edgeBlocks && edgeTargets.length > 0 && containRay.intersectObjects(edgeTargets, true).length > 0) edgeBlocks = true;
    }
    if (branchBlocks) branchHiddenUntil = nowMs + 220;
    if (edgeBlocks) edgeHiddenUntil = nowMs + 220;
    const hideBranch = nowMs < branchHiddenUntil;
    const hideEdge = nowMs < edgeHiddenUntil;
    if (branchBlossom) branchBlossom.visible = !hideBranch && blossomKind;
    if (branchPine) branchPine.visible = !hideBranch && !blossomKind;
    if (fernGroup) fernGroup.visible = !hideEdge;
    if (tuftGroup) tuftGroup.visible = !hideEdge;
  };

  let firstFrame = true;
  let lastFrameMs = performance.now();
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const frameDt = (now - lastFrameMs) / 1000;
    lastFrameMs = now;
    if (tween) {
      const t = clamp((now - tween.start) / tween.duration, 0, 1);
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      camera.position.lerpVectors(tween.fromPos, tween.toPos, e);
      controls.target.lerpVectors(tween.fromTarget, tween.toTarget, e);
      if (t >= 1) tween = null;
    }
    controls.update();
    updateCameraContainment();
    clampPanTarget();

    // Drifting particles pause while an object is selected in Build Mode.
    particles.setPaused(mode === 'build' && selectedId !== null);
    particles.update(frameDt);

    syncSandSurface();
    if (sandField.historyVersion !== lastHistoryVersion) {
      lastHistoryVersion = sandField.historyVersion;
      refreshHistoryUI();
    }

    // O5: WebGPU path uses RenderPipeline MRT bloom; WebGL path keeps renderer.render.
    renderPipeline ? renderPipeline.render() : renderer.render(scene, camera);

    frames++;
    if (now - fpsWindowStart >= 500) {
      fps = (frames * 1000) / (now - fpsWindowStart);
      frames = 0;
      fpsWindowStart = now;
      debug.fps = fps;
      fpsCounter.textContent = `${Math.round(fps)} FPS`;
      fpsCounter.classList.toggle('low', fps < 55);
    }

    if (firstFrame) {
      firstFrame = false;
      $('loading').classList.add('done');
      debug.ready = true;
      document.body.dataset.ready = 'true';
    }
  });

  window.setTimeout(() => {
    if (!debug.ready) {
      debug.ready = true;
      document.body.dataset.ready = 'true';
    }
  }, 10000);
}

boot().catch((err) => {
  console.error('[zen] Failed to start:', err);
  const text = document.getElementById('loading-text');
  if (text) {
    text.textContent = 'Could not start the renderer. Please enable WebGL 2 or WebGPU and reload.';
  }
  document.body.dataset.ready = 'error';
});
