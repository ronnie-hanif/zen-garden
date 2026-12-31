import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { WebGPURenderer } from 'three/webgpu';
import './style.css';
import { applyLighting } from './lighting';
import { createGroundTexture, createSandTextures } from './procedural';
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
        const adapter = await Promise.race([
          nav.gpu.requestAdapter(),
          delay(1800).then(() => null),
        ]);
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
export interface ShadowMapControls {
  enabled: boolean;
  type: THREE.ShadowMapType;
  autoUpdate: boolean;
  needsUpdate: boolean;
}

export function shadowControls(renderer: Renderer): ShadowMapControls {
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

// Default three-quarter view, high top-down (raking) view, and a low grazing angle.
const VIEWS: Record<string, ViewPreset> = {
  reset: { position: new THREE.Vector3(0, 3.3, 3.95), target: new THREE.Vector3(0, 0.08, 0.02) },
  top: { position: new THREE.Vector3(0, 4.98, 0.24), target: new THREE.Vector3(0, 0.09, 0.02) },
  low: { position: new THREE.Vector3(2.6, 0.66, 2.85), target: new THREE.Vector3(0, 0.15, 0.02) },
};

async function boot(): Promise<void> {
  const info = await createRenderer();
  const renderer = info.renderer;
  const canvas = renderer.domElement as HTMLCanvasElement;

  configureRenderer(renderer);
  const rendererBadge = $('renderer-indicator');
  rendererBadge.textContent = info.label;
  rendererBadge.classList.add(info.kind === 'webgpu' ? 'webgpu' : 'webgl');
  rendererBadge.title =
    info.kind === 'webgpu'
      ? 'Rendering with the WebGPU backend of Three.js WebGPURenderer'
      : 'Rendering with Three.js WebGLRenderer (WebGPU unavailable or forced off)';

  const scene = new THREE.Scene();
  applyLighting(scene, 'noon');
  renderer.toneMappingExposure = Number(scene.userData.exposure ?? 1);

  const camera = new THREE.PerspectiveCamera(38, window.innerWidth / window.innerHeight, 0.03, 80);
  camera.position.copy(VIEWS.reset.position);

  const controls = new OrbitControls(camera, canvas);
  controls.target.copy(VIEWS.reset.target);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.rotateSpeed = 0.62;
  controls.zoomSpeed = 0.8;
  controls.panSpeed = 0.7;
  controls.minDistance = 0.32;
  controls.maxDistance = 8.5;
  controls.minPolarAngle = 0.015;
  controls.maxPolarAngle = Math.PI / 2 - 0.025;
  controls.screenSpacePanning = false;
  controls.update();

  // Ground beyond the tray: deep warm grey #2e2b27, matte and lightly mottled.
  const groundTex = createGroundTexture();
  groundTex.repeat.set(5, 5);
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(46, 46),
    new THREE.MeshStandardMaterial({ map: groundTex, roughness: 0.97, metalness: 0 }),
  );
  ground.name = 'ground';
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.002;
  ground.receiveShadow = true;
  scene.add(ground);

  const tray = buildTray();
  scene.add(tray);

  // Sand placeholder material is created here so Phase 1 only needs to swap in the heightfield mesh.
  void createSandTextures;

  // HUD: camera presets with a gentle tween.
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
      duration: 720,
    };
  };

  document.querySelectorAll<HTMLButtonElement>('#camera-views button').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.view ?? 'reset'));
  });
  const resetBtn = document.querySelector<HTMLButtonElement>('#camera-views button[data-view="reset"]');
  resetBtn?.classList.add('active');
  // Any manual orbit cancels an in-flight preset tween.
  controls.addEventListener('start', () => {
    tween = null;
    document.querySelectorAll('#camera-views button.active').forEach((b) => b.classList.remove('active'));
  });

  // HUD: FPS counter (toggleable; hidden state is persisted for the session only).
  const fpsCounter = $('fps-counter');
  const fpsToggle = $('fps-toggle');
  let fpsVisible = true;
  let fps = 0;
  let frames = 0;
  let fpsWindowStart = performance.now();
  fpsToggle.addEventListener('click', () => {
    fpsVisible = !fpsVisible;
    fpsCounter.hidden = !fpsVisible;
    fpsToggle.setAttribute('aria-pressed', String(fpsVisible));
  });

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight, false);
  });

  const debug: ZenDebug = {
    ready: false,
    renderer: info.label,
    rendererKind: info.kind,
    fps: 0,
    scene,
    camera,
    controls,
    setView: (view: string) => setView(view, true),
  };
  window.__zen = debug;

  let firstFrame = true;
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    if (tween) {
      const t = clamp((now - tween.start) / tween.duration, 0, 1);
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      camera.position.lerpVectors(tween.fromPos, tween.toPos, e);
      controls.target.lerpVectors(tween.fromTarget, tween.toTarget, e);
      if (t >= 1) tween = null;
    }
    controls.update();
    renderer.render(scene, camera);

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

  // If the tab is throttled or WebGPU init is slow, make sure the loading curtain never lingers forever.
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
