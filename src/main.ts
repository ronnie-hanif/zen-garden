import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { WebGPURenderer } from 'three/webgpu';
import './style.css';
import { applyLighting } from './lighting';
import { createGroundTexture, createSandTextures } from './procedural';
import {
  SAND_BASE_Y,
  SAND_HALF_D,
  SAND_HALF_W,
  SAND_NX,
  SAND_NZ,
  SandField,
  type BrushStamp,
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
  sand: SandField;
  getTool: () => ToolId;
  setTool: (id: ToolId) => void;
  heightChecksum: () => number;
  worldToScreen: (x: number, y: number, z: number) => { x: number; y: number };
  pressSand: (x: number, z: number, footprint: number, strength?: number) => void;
  getBrushInfo: () => Record<string, number | string | undefined>;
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

// Default three-quarter view, high top-down (raking) view, and a low grazing angle.
const VIEWS: Record<string, ViewPreset> = {
  reset: { position: new THREE.Vector3(0, 3.3, 3.95), target: new THREE.Vector3(0, 0.08, 0.02) },
  top: { position: new THREE.Vector3(0, 4.98, 0.24), target: new THREE.Vector3(0, 0.09, 0.02) },
  low: { position: new THREE.Vector3(2.6, 0.66, 2.85), target: new THREE.Vector3(0, 0.15, 0.02) },
};

// Palette ratios for heightfield shading: groove #b8a67e, ridge highlight #efe3c2 over base #d9c9a3.
const GROOVE_RATIO: [number, number, number] = [0.69, 0.645, 0.575];
const RIDGE_RATIO: [number, number, number] = [1.15, 1.18, 1.24];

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
  // Rake mode: left button belongs to raking; right-drag orbits, middle-drag pans, wheel zooms.
  controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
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

  // ── Sand heightfield mesh ─────────────────────────────────────────────
  const sandField = new SandField();
  const sandTex = createSandTextures();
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
  sandGeo.setAttribute('position', posAttr);
  sandGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  sandGeo.setAttribute('color', colAttr);
  sandGeo.setIndex(new THREE.BufferAttribute(indices, 1));
  sandGeo.computeVertexNormals();
  const normalAttr = sandGeo.getAttribute('normal') as THREE.BufferAttribute;
  normalAttr.setUsage(THREE.DynamicDrawUsage);

  const sandMat = new THREE.MeshStandardMaterial({
    map: sandTex.map,
    normalMap: sandTex.normalMap,
    normalScale: new THREE.Vector2(0.9, 0.9),
    roughnessMap: sandTex.roughnessMap,
    roughness: 1,
    metalness: 0,
    vertexColors: true,
  });
  const sandMesh = new THREE.Mesh(sandGeo, sandMat);
  sandMesh.name = 'sand';
  sandMesh.receiveShadow = true;
  sandMesh.castShadow = false;
  sandMesh.frustumCulled = false;
  scene.add(sandMesh);

  /** Pushes the heightfield into the sand mesh: real displacement, height-shaded vertex colours, recomputed normals. */
  const updateSandSurface = (): void => {
    const off = sandField.offsets;
    for (let iz = 0; iz < SAND_NZ; iz++) {
      const row = iz * SAND_NX;
      const rowPrev = (iz > 0 ? iz - 1 : 0) * SAND_NX;
      const rowNext = (iz < SAND_NZ - 1 ? iz + 1 : SAND_NZ - 1) * SAND_NX;
      for (let ix = 0; ix < SAND_NX; ix++) {
        const i = row + ix;
        const rel = off[i];
        positions[i * 3 + 1] = SAND_BASE_Y + rel;
        const left = off[row + (ix > 0 ? ix - 1 : 0)];
        const right = off[row + (ix < SAND_NX - 1 ? ix + 1 : SAND_NX - 1)];
        const up = off[rowPrev + ix];
        const down = off[rowNext + ix];
        const curvature = rel - (left + right + up + down) * 0.25;
        // Grooves darken towards #b8a67e; ridges lift towards #efe3c2. Curvature adds cavity occlusion.
        const grooveMix = clamp(smoothstep(0.00015, 0.0075, -rel) * 0.6 + smoothstep(0.00025, 0.0026, -curvature) * 0.4, 0, 1);
        const ridgeMix = clamp(smoothstep(0.0001, 0.0032, rel) * 0.55 + smoothstep(0.00025, 0.002, curvature) * 0.45, 0, 1);
        let cr = 1 + (GROOVE_RATIO[0] - 1) * grooveMix;
        let cg = 1 + (GROOVE_RATIO[1] - 1) * grooveMix;
        let cb = 1 + (GROOVE_RATIO[2] - 1) * grooveMix;
        cr += (RIDGE_RATIO[0] - cr) * ridgeMix;
        cg += (RIDGE_RATIO[1] - cg) * ridgeMix;
        cb += (RIDGE_RATIO[2] - cb) * ridgeMix;
        colors[i * 3] = cr;
        colors[i * 3 + 1] = cg;
        colors[i * 3 + 2] = cb;
      }
    }
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    sandGeo.computeVertexNormals();
    normalAttr.needsUpdate = true;
  };
  updateSandSurface();

  let lastSandVersion = sandField.version;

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
        return 'Drag on the sand to rake · Right-drag to orbit · Wheel to zoom';
      case 'smooth':
        return 'Drag across grooves to smooth them level · Right-drag to orbit';
      case 'round-rake':
        return 'Click the sand to press concentric rings';
      case 'stick':
        return 'Drag to draw freehand lines in the sand';
      case 'mound':
        return 'Drag gently to raise a smooth hill';
      case 'pattern':
        return 'Click the sand to stamp the chosen pattern';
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
  const brushRing = new THREE.Mesh(
    new THREE.RingGeometry(0.9, 1.0, 64),
    new THREE.MeshBasicMaterial({
      color: '#f6ecd2',
      transparent: true,
      opacity: 0.55,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    }),
  );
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
  interface ActiveStroke {
    pointerId: number;
    tool: ToolId;
    lastStampX: number;
    lastStampZ: number;
    spacing: number;
    stamped: number;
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

  const onPointerDown = (ev: PointerEvent): void => {
    if (ev.button !== 0 || activeStroke) return;
    const hit = pointerToSand(ev);
    if (!hit || !hit.inside) return;
    const def = TOOLS.find((t) => t.id === activeTool);
    if (!def) return;
    ev.preventDefault();
    // A single click stamps; a drag keeps stamping along the stroke inside one undo group.
    if (def.singleStamp) {
      sandField.beginStroke();
      stampAt(activeTool, hit.x, hit.z, 0);
      sandField.endStroke();
      return;
    }
    canvas.setPointerCapture(ev.pointerId);
    sandField.beginStroke();
    stampAt(activeTool, hit.x, hit.z, 0);
    activeStroke = {
      pointerId: ev.pointerId,
      tool: activeTool,
      lastStampX: hit.x,
      lastStampZ: hit.z,
      spacing: stampSpacingFor(activeTool, brushSettings),
      stamped: 1,
    };
    brushRing.visible = false;
  };

  const onPointerMove = (ev: PointerEvent): void => {
    if (!activeStroke || activeStroke.pointerId !== ev.pointerId) {
      updateHoverRing(ev);
      return;
    }
    const hit = pointerToSand(ev);
    if (!hit || !hit.inside) return;
    const stroke = activeStroke;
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
    }
  };

  const finishStroke = (ev: PointerEvent, finalStamp: boolean): void => {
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

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', (ev) => finishStroke(ev, true));
  canvas.addEventListener('pointercancel', (ev) => finishStroke(ev, false));
  canvas.addEventListener('pointerleave', () => {
    if (!activeStroke) brushRing.visible = false;
  });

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
    const tool = availableTools.find((t) => t.hotkey === ev.key);
    if (tool) {
      ev.preventDefault();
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
      duration: 720,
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

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight, false);
  });

  canvas.classList.add('mode-rake');
  updateBrushRingRadius();
  syncToolUI();

  const debug: ZenDebug = {
    ready: false,
    renderer: info.label,
    rendererKind: info.kind,
    fps: 0,
    scene,
    camera,
    controls,
    setView: (view: string) => setView(view, true),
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

    if (sandField.version !== lastSandVersion) {
      lastSandVersion = sandField.version;
      updateSandSurface();
    }
    if (sandField.historyVersion !== lastHistoryVersion) {
      lastHistoryVersion = sandField.historyVersion;
      refreshHistoryUI();
    }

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
