# Zen Garden — Build Loop Log

A running record of phases, decisions, gate results, realism scores and measurements.
Newest entries at the bottom of each section.

## Project summary (updated at the end)

_In progress — final summary will be written after Phase 6._

## Decisions

- **D001 — Existing dependency versions kept.** The workspace arrived with `three@0.188.0`, `vite@8.4.6`, `typescript@7.1.2`, `playwright@1.66.1` and `@types/*` already installed. No packages were added; `package.json` was only given real scripts (`dev`, `build`, `preview`, `selftest`) and `"type": "module"`.
- **D002 — PCF soft shadows via `PCFShadowMap` + `shadow.radius`.** Three r188 removed `PCFSoftShadowMap` and logs a warning if it is set. `PCFShadowMap` is now the current soft PCF filter, so we use it to satisfy "soft shadows (PCF soft)" without console warnings. Shadow maps are static (`autoUpdate = false`, refreshed only when casters or lighting change) because the sand mesh only receives shadows.
- **D003 — Frame geometry resolves the 3.2×2.2 outer / 3.0×2.0 sand / 0.08 m board thickness tension.** Main walnut boards are 0.08 m thick and 0.12 m tall; a 0.02 m inner rabbet lip fills the remaining gap so the outer footprint is exactly 3.20×2.20 m and the sand bed opening is exactly 3.00×2.00 m.
- **D004 — Selftest browser.** Playwright's own browser cache is empty on this machine, so `scripts/selftest.mjs` resolves an installed Chromium: Playwright bundle if present → agent-browser Chrome 159 → system Chrome/Edge. It serves the production `dist/` through Vite's `preview()` API on a private port (4179).
- **D005 — WebGPU headless flags.** Headless Chromium needs `--enable-unsafe-webgpu --enable-features=Vulkan --ignore-gpu-blocklist --use-angle=d3d11` on this Windows machine to expose a real WebGPU adapter. With those flags the app selects its WebGPU backend; without WebGPU (or with `?renderer=webgl`) it falls back to `WebGLRenderer`.

## Phase 0 — Scaffold, renderer + fallback, empty tray, orbit camera

**Delivered**
- Vite + TypeScript (strict) + Three.js scaffold, scripts in `package.json`, `tsconfig.json`, `vite.config.ts`, `.gitignore`.
- Renderer bootstrap in `src/main.ts`: one-time WebGPU probe → `WebGPURenderer` (dynamic import from `three/webgpu`, backend verified) → automatic fallback to classic `WebGLRenderer`. `?renderer=webgl` forces the fallback path. HUD shows `WebGPU`, `WebGL 2 · fallback` or `WebGL 2 · forced`.
- Procedural textures only (`src/procedural.ts`): sand albedo/normal/roughness, walnut wood, stone, moss, ground mottling.
- Walnut tray (`src/tray.ts`) at the specified hard dimensions, ground plane in `#2e2b27`, baseline noon lighting rig (`src/lighting.ts`).
- OrbitControls (damped), camera presets Top-Down / Low Angle / Reset View with eased tween.
- HUD shell (`index.html`, `src/style.css`): brand, renderer badge, toggleable FPS counter, camera panel. Later-phase panels are present in the DOM but `hidden`.
- Selftest stage 0 (`scripts/selftest.mjs`).

**Gate**
- `npm run build` — PASS (tsc strict + vite build).
- `npm run selftest` — PASS, 11/11 checks: actual WebGPU backend load with zero console errors, forced-WebGL load with zero console errors, FPS counter present + toggle hide/show.
- Visual check (agent-browser, forced WebGL): tray, frame, ground and HUD render; camera preset buttons mis-styled because `.segmented` class was missing — fixed (`camera-views` now carries `segmented`).

**Notes / follow-ups**
- Agent-browser reported a low FPS readout in its sanitized/headless WebGL session; performance will be measured properly under Playwright in Phase 6.
- Dev server port 5173 was already occupied by another process on this machine; visual checks use `npx vite --port 5180 --strictPort` (`npm run dev` remains 5173 per spec).

## Phase 1 — Sand heightfield + wooden rake + smoothing rake + undo

_Pending._

## Phase 2 — Remaining 4 tools + pattern stamps + sand-under-object depression

_Pending._

## Phase 3 — Build Mode + full object library

_Pending._

## Phase 4 — Save system + gallery + export/import

_Pending._

## Phase 5 — Lighting presets + realism loops

_Pending._

## Phase 6 — Perf pass, HUD polish, README

_Pending._
