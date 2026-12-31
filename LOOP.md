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

**Delivered**
- `src/sand.ts`: `SandField` — real 256×256 heightfield over the 3.0×2.0 m sand bed (offsets from y = 0.09 m, evaluated range −60…+85 mm). Exports `BrushStamp`, `getHeight`, `applyBrush`, `undo`/`redo`, `reset`, `serialize`/`deserialize`, plus `beginStroke`/`endStroke` for grouping a drag into one undo step.
  - Brush modes implemented: parallel tine grooves with raised shoulders, smoothing, raise, freehand line, pattern ring/wave/spiral/line/basin, all writing samples directly. Target-blend stamps overwrite prior relief inside their footprint so overlapping drag stamps do not stack unboundedly.
  - History: 32 steps (requirement ≥ 20), grouped pointer strokes, redo stack, undoable reset, pre-change snapshot bug caught and fixed before gate (snapshots are now taken before samples are touched).
  - Serialization: 0.02 mm quantization → zigzag delta varints → optional byte-RLE → base64 with format tag `ZG1:`; grid + format validated on load; corrupt input throws. Decoded samples land on the quantization grid so save→load→save is byte-identical and visually identical.
- Sand rendering (wired in `main.ts`): dedicated 256×256-vertex buffer geometry displaced from `sandField.offsets`; procedural sand albedo/normal/roughness (tiled 9×6, ≈0.65 mm/texel) + computed vertex colours blending groove `#b8a67e`, base `#d9c9a3`, ridge highlight `#efe3c2` with curvature cavity shading; smooth vertex normals recomputed only when the heightfield version changes. Real receive-shadow surface; no decal layer.
- `src/tools.ts`: `ToolId`, `TOOLS` (all 6 definitions with inline SVG icons; Phase 1 UI exposes the Wooden Rake and Smoothing Rake), `BrushSettings`, `createBrushStamp()`, `stampSpacingFor()`. Wooden rake: 4–12 tines scaled by Tool width, spacing 18–56 mm, moving drag orientation, depth 5 mm. Smoothing rake: 16 cm radius at 100% width, 0.62 blend per stamp, 3 cm stamp spacing.
- HUD: left Tools panel with icons, hotkeys 1/3, tine-spacing and tool-width sliders with live outputs, Undo/Redo buttons with state, Reset Sand with in-button confirm (`Click again to reset`, 2.8 s auto-cancel, undoable). Pointer: left-drag rakes sand, right-drag orbits, middle-drag pans, wheel zooms; brush cursor ring follows the pointer; custom canvas cursors.
- Undo via Ctrl+Z / Ctrl+Shift+Z (also Ctrl+Y), toast feedback on undo/redo/reset.

**Decisions**
- **D006 — Height offsets relative to sand surface.** `offsets[]` store metres relative to `TRAY.sandY`; `getHeight()` returns world Y (0.09 + offset). This keeps the serialized format independent of tray constants and makes target-based smoothing simple.
- **D007 — Brush semantics.** `depth` is a positive magnitude for groove/line/raise/basin; for `smooth` it is the per-stamp blend strength. Parallel rake stamps leave sand outside their tine span untouched so the head only cuts where tines touch.
- **D008 — Rake geometry.** Rake head radius is derived from tine count and spacing (`(halfSpan + 0.48·spacing)/0.82`) so 18–56 mm spacing and 65–150% tool width always produce a properly framed head.
- **D009 — Smoothing strength tuned during gate.** First pass left 41% of relief over the raked area; increased blend to 0.62 and stamp spacing to 3 cm → test now leaves 12% on a single pass. Test path corrected to cover the whole raked band.

**Gate**
- `npm run build` — PASS.
- `npm run selftest` — PASS, 22/22 checks. New: rake stroke changes heightfield (checksum 16.94M → 31.05M), groove/ridge extents (−7.0 mm / +1.5 mm), Ctrl+Z restores exact pre-stroke serialization, redo restores raked serialization, smoothing reduces excess relief by 88%, 21 undo steps verified, Reset Sand confirm + flatten + undoable.
- Visual check (agent-browser, forced WebGL, 1440×900): flat sand texture reads well; horizontal wooden-rake stroke shows 7 crisp tined grooves with real depth shading and soft ridge highlights; HUD panels sit left/right and do not cover the tray centre.

**Notes / follow-ups**
- Headless WebGL FPS during an active rake stroke read ~44 FPS on the software GL rasteriser; real-GPU measurement and optimisation are deferred to Phase 6 (target 60, simplify if < 55).
- Sand albedo shows a faint low-frequency tiling repeat at distance; revisit in Phase 5 realism loops.

## Phase 2 — Remaining 4 tools + pattern stamps + sand-under-object depression

**Delivered**
- All six tools are now live in the toolbar and on hotkeys 1–6:
  - `1` Wooden Rake — parallel tine grooves, 18–56 mm spacing, 4–12 tines by tool width.
  - `2` Round Rake — single click stamps concentric rings around the clicked point (ring spacing = tine spacing, radius 13–31 cm by tool width).
  - `3` Smoothing Rake — levels sand back towards the base plane.
  - `4` Stick — single freehand groove with small raised shoulders, follows drag direction.
  - `5` Mound — raises a smooth hill from overlapping raise stamps.
  - `6` Pattern Stamp — single click stamps Wave, Spiral or Straight Lines; preset segmented control appears in tool options only for this tool, spacing uses the tine-spacing slider.
- `tools.ts`: `createObjectDepression(footprintRadius, strength)` returns a `BrushStamp` (`mode: 'groove'`, `pattern: 'basin'`): a smooth bowl with a low displaced rim sized from the object's footprint. `main.ts` exposes `pressSand(x, z, footprint, strength)` which wraps it in one undo group; Build Mode will call this on placement and after move drags.
- Sand engine basin/rings/wave/spiral/line patterns were already implemented in `phase 1`; Phase 2 wires all UI, exposes brush info debug hook, and validates them.
- Brush cursor ring updates radius for every tool/setting; contextual option rows hide irrelevant controls.

**Decisions**
- **D010 — Round Rake and Pattern Stamp are single-click stamps.** Dragging continuously with a ring/pattern brush would smear overlapping medallions; a click gives a crisp, deliberate imprint. Wooden rake, stick, mound and smoothing rake stay continuous drag tools.
- **D011 — Pattern presets are circular medallions.** Wave is a sinusoidal set of grooves (tilted 0.24 rad, 5.2× spacing wavelength, 0.62× spacing amplitude), Spiral is an Archimedean spiral with radial spacing = tine spacing, Lines is full-width parallel grooves across the disc. All are carved as real relief, not decals, and fade cleanly at the disc edge.
- **D012 — Depression depth scales with footprint.** `depth = clamp(3.2 mm + footprint × 27 mm, 4 mm, 12.5 mm)` and bowl radius `footprint × 1.42 + 18 mm`; a large rock presses ≈10 mm, a small one ≈6 mm. Basin stamps also displace a rim outside the footprint.

**Gate**
- `npm run build` — PASS.
- `npm run selftest` — PASS, 32/32 checks. New tool checks: six toolbar buttons; hotkeys 2/4/5/6; pattern control visibility; tine spacing 32→50→20 mm changes radius 0.136→0.212→0.085 m; round rake alternates 8 groove/ridge bands (−5.5 mm / +1.1 mm); stick groove −6.8 mm; mound peak +9.2 mm; Wave/Spiral/Lines produce three distinct carved heightfields (−5.8 mm each); footprint stamp lowers centre 6.4 mm and raises rim +2.7 mm; undo restores exact serialization.

**Notes / follow-ups**
- Phase 2 visual screenshot through agent-browser mouse calls failed because PowerShell parsed the nested debug JSON coordinates as nulls; tool rendering will be verified in the Phase 5 screenshot pass via Playwright helpers (selftest already proves the carved heightfields).

## Phase 3 — Build Mode + full object library

_Pending._

## Phase 4 — Save system + gallery + export/import

_Pending._

## Phase 5 — Lighting presets + realism loops

_Pending._

## Phase 6 — Perf pass, HUD polish, README

_Pending._
