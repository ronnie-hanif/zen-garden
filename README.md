# 禅 Zen Garden

**▶ Play it live: https://zen-garden-teal.vercel.app** — works on desktop and phone, no install, no account.

A calm, playable zen sand garden in the browser. Rake real displaced sand in a walnut tray, place rocks, a stone lantern, a pine bonsai, moss, a bamboo fence, a water basin, an arched bridge and stepping stones, then save named gardens to return to later. No score, no timer, no fail state, no backend. All assets ship with the app; nothing is fetched at runtime.

Built with **Vite + TypeScript (strict) + Three.js r188**. Rendering uses Three's **WebGPURenderer** when a WebGPU adapter is available and falls back automatically to the classic **WebGLRenderer** otherwise. Every model is procedural geometry. Most textures are procedural canvas noise; the rock, moss and sand surface PBR sets are CC0 textures from ambientCG, stored locally in `public/textures/` and credited in `CREDITS.md`. Nothing is downloaded at runtime.

---

## Run it

```bash
npm install        # dependencies are already pinned in package.json / package-lock.json
npm run dev        # http://localhost:5173
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server on port **5173** (strict port). |
| `npm run build` | Strict TypeScript check (`tsc --noEmit`) + production build to `dist/`. |
| `npm run preview` | Serves the production `dist/` build on port **4173**. |
| `npm run selftest` | Build must exist first; starts a private preview and drives it in headless Chromium. **124 checks.** |
| `node scripts/realism-shots.mjs` | Re-creates the curated hero garden and writes Top-Down / Low Angle / close-up screenshots to `screenshots/` (env: `ZEN_LOOP`, `ZEN_LIGHTING`). |

Requires Node 20+ and a Chromium-based browser for tests (the selftest looks for Playwright's browser, agent-browser's Chrome, then system Chrome/Edge; override with `CHROME_PATH`).

Force the WebGL fallback (also useful for headless rendering or debugging): open `http://localhost:5173/?renderer=webgl`. The active renderer is always shown in the top-right badge: `WebGPU`, `WebGL 2 · fallback`, or `WebGL 2 · forced`.

---

## Controls

### Rake Mode (default)

| Input | Action |
| --- | --- |
| **Left-drag on sand** | Use the active tool. Wooden Rake, Smoothing Rake, Stick and Mound stamp continuously along the drag; Round Rake and Pattern Stamp are single-click stamps. |
| `1` – `6` | Select Wooden Rake, Round Rake, Smoothing Rake, Stick, Mound, Pattern Stamp. |
| **Right-drag** | Orbit the camera. |
| **Middle-drag** | Pan the camera. |
| **Mouse wheel** | Zoom. |
| Tine spacing slider | 18–56 mm (rake head, rings, pattern spacing; heading reflects whichever spacing applies). |
| Tool width slider | 65–150 % (rake tine count 4–12, brush radius, stick width, mound radius). |
| Pattern preset buttons | Wave / Spiral / Lines (shown when Pattern Stamp is active). |
| `Ctrl+Z` / `Ctrl+Shift+Z` (or `Ctrl+Y`) | Undo / redo sand edits. History holds **32** steps (spec ≥ 20). |
| **Reset Sand** | Two-click confirm inside the button itself (no modal); the reset is undoable. |

### Build Mode

Toggle with the **Rake Mode / Build Mode** switch or keys `R` / `B`.

| Input | Action |
| --- | --- |
| Click a library card | Arm placement (card highlights). Move over the sand to see a footprint ring: cream = valid, terracotta = blocked. |
| Click the sand | Place the armed object at a 0.01 m snap; it presses a sand basin under its base, becomes selected and disarms placement. |
| Left-click an object | Select it (shows the selection ring and Object inspector). |
| Left-drag an object | Move it (snapped, kept inside the tray and clear of other objects). Release presses a fresh depression. |
| Mouse wheel **over the selected object** | Rotate it in 7.5° steps without zooming the camera. |
| Left-drag empty sand / ground | Orbit. Right-drag or middle-drag: pan. Wheel elsewhere: zoom. |
| Rotate slider | Set any angle 0–360°. |
| Scale slider | Clamp to each object's limits (usually 0.6–1.6×; moss 0.5–2.0×; tree 0.75–1.35×). A size that would collide or leave the tray is refused with a toast and the slider snaps back. |
| `Delete` / `Backspace` or **Delete Object** | Remove the selected object. |
| `Esc` | Cancel an armed placement; otherwise deselect. |
| `1` – `6` from Build Mode | Switch back to Rake Mode with that tool active. |

**Placement rules:** object footprints must stay inside the sand bed (`|x| + radius ≤ 1.48 m`, `|z| + radius ≤ 0.98 m`). Footprint circles may not overlap, except **moss and rock pairs** (moss under rocks is always allowed; moss-on-moss and moss-on-other are blocked). Overlapping placement is rejected with an in-app toast.

### Camera, light, sound, HUD

| Control | Action |
| --- | --- |
| **Top-Down** | Overhead view sized to fit between panels — best for raking. |
| **Low Angle** | Low three-quarter grazing view. |
| **Reset View** | Default three-quarter view. |
| **Light: Morning / Noon / Golden Hour / Moonlit** | Switches key light colour/intensity/angle, fill, hemisphere, ambient, exposure, backdrop gradient, PCF shadow softness and lantern-window glow (brightest under Moonlit). |
| **Sound off / on** | Optional procedural WebAudio ambience (brown-noise wind with slow filter/volume gusts + sparse pentatonic sine chimes through a synthetic echo) plus a very soft sand-stroke whisper while raking. Default **OFF**; no audio files. |
| **FPS** button | Toggles the FPS readout (shown in the top bar by default). |
| Renderer badge | `WebGPU`, `WebGL 2 · fallback` or `WebGL 2 · forced` — decided once at startup. |

### Gardens, saving and sharing

The **Garden** panel is always available in the right sidebar (scroll if the panel is full):

| Control | Action |
| --- | --- |
| Name field + **Save** (or Enter) | Save under the typed name, or update the current garden when the field is empty. |
| **Save As New** | Always creates a new unique garden (`Name`, `Name 2`, …); never overwrites. |
| **Gallery** | Overlay grid of saved gardens with canvas thumbnail, name, date and Current badge. Cards offer **Load**, **Rename** (inline field), **Duplicate** (`… copy`), **Export** and **Delete**. Close via Close, clicking the backdrop, or `Esc`. |
| **Export JSON** | Downloads the **live** garden as `<name>.zen-garden.json`. Gallery cards export their stored copy. |
| **Import JSON** | Loads a version-1 `.zen-garden.json` file. Name collisions become `Name (imported)`, never overwriting. Invalid/unsupported files are rejected with a toast. |

- **Autosave** writes a draft every 30 s, when the tab becomes hidden, and on page hide/unload. The draft is restored on next startup as "Draft restored"; only named saves appear in the Gallery.
- **Where data lives:** browser `localStorage` only — keys `zen-garden.saves.v1` and `zen-garden.autosave.v1`. No uploads, no accounts, no network.

---

## What is in the box

### Sand
- Real **256 × 256 heightfield** over the 3.0 × 2.0 m sand bed, stored as signed metre offsets from the y = 0.09 m surface. Raking displaces geometry; it is not a paint or decal layer.
- Six tools, all routed through `SandField.applyBrush()`:
  1. **Wooden Rake** — 4–12 tines, 18–56 mm spacing, grooves follow drag direction, soft ridges between grooves.
  2. **Round Rake** — concentric rings around the clicked point.
  3. **Smoothing Rake** — blends relief back toward the base plane.
  4. **Stick** — single freehand groove with raised shoulders.
  5. **Mound** — overlapping raise stamps build a smooth hill.
  6. **Pattern Stamp** — Wave, Spiral and Straight-Lines medallions with real depth.
- **Object depressions:** placing any library object presses a size-scaled basin stamp (bowl + displaced rim, ~8 mm deep at strength 1, radius = footprint x 1.15; basin stamps cap at 0.95 m so scaled bridges/stepping stones/fences are not truncated) into the sand; moving an object stamps a fresh basin at the resting place.
- **Shading:** procedural sand albedo / normal / roughness textures (generated at startup, tiled at 6×4 / 10×7 / 7×5, anisotropy 12) plus per-vertex palette shading from height, local curvature and a two-cell cavity term (`#b8a67e` groove → `#d9c9a3` base → `#efe3c2` ridge). Analytic heightfield normals are updated only inside the dirty rectangle of each stamp, so continuous raking stays fast.
- History: 32 undo steps, strokes grouped per drag, redo stack, undoable reset. Compressed save format: 0.02 mm quantization → zigzag delta varints → optional byte RLE → base64 (`ZG1:`); round-trips byte-identically on the quantization grid.

### Object library — 17 procedural objects (all required items present)

| Category | Items |
| --- | --- |
| Rocks (3 shapes × 3 sizes) | Round Rock S/M/L, Flat Rock S/M/L, Jagged Rock S/M/L — longest dimension 0.18 / 0.32 / 0.55 m at scale 1.0. |
| Stone & Water | Stone Lantern (0.55 m tall, 0.41 m roof), Water Basin (Ø 0.45 m × 0.28 m, clearcoat water with ripples), Arched Bridge (0.90 m long, 0.22 m peak), Stepping Stones (3 irregular slabs, Ø 0.28 m × 0.04 m each). |
| Trees & Moss | Pine Bonsai (0.70 m tall, tapered branches, foliage pads + instanced needle fringe), Moss Patch and Moss Twin (0.40 × 0.40 m, ≤ 0.015 m thick, irregular cushions). |
| Fence | Bamboo Fence segment (1.0 m long, 0.35 m tall, posts, canes, two rails, cord lashings). |

Every dimension above is asserted by the selftest via exact vertex-bounds auditing (`measureGroupBounds`), including instanced needles.

### Tray and environment
- **Outer tray:** 3.20 × 2.20 m, 0.12 m tall walnut frame. Main boards are **0.08 m** thick with a 0.02 m inner rabbet lip, giving a **3.00 × 2.00 m** sand opening and 0.09 m sand surface. Procedural walnut albedo/normal/roughness, rounded bevels and small brass corner pins.
- **World beyond the tray (Ethereal pass):** the tray sits on a 120 m matte ground plane shaded by a per-preset radial clearing texture (inner ≈ 6 m, mid ≈ 20 m, dissolving into the horizon colour beyond ≈ 45 m). Three depth rings of procedural garden silhouettes (soft hills, hedges, conifers, a pagoda-roof hint — ~50 meshes at 20–56 m) fade into the preset backdrop, matched by a soft `THREE.Fog` (9 → 56 m). One overhanging branch enters from the back-right corner: cherry blossom (Morning / Golden Hour) or pine pads (Noon / Moonlit), ~1.3–1.6 m above the ground, casting dappled shade across the tray.
- **Lighting:** ACES filmic tone mapping, PCF soft shadows (`PCFShadowMap` + tuned `shadow.radius`; r188 removed `PCFSoftShadowMap`), 2048² shadow map refreshed only when casters/lighting change, pastel per-preset backdrop gradient, matched fog. Bloom is faked with additive glow sprites (lantern halo, sun/moon halo, fireflies, dust) plus emissive materials — no post-processing chain. Lantern windows are emissive and brighten under Moonlit.
- **Drifting particles:** one slow 150-point system per preset — petals (Morning / Golden Hour), dust motes (Noon), fireflies (Moonlit). Vertical speed is capped at 0.24 m/s (slower than a falling leaf); the system pauses while a Build Mode object is selected.
- **Zen Mode HUD:** after 3 s without UI interaction the HUD fades to 10% opacity; any pointer/key over the HUD wakes it. Panels are frosted-glass (translucent, blurred backdrop), with no red anywhere in the UI.
- **Camera:** `OrbitControls` with softened damping (no snapping), zoom/pan/orbit limits, three eased view presets.

### Save format (version 1 — do not change without migration)

```json
{
  "version": 1,
  "name": "Evening Stillness",
  "savedAt": 1798683881674,
  "sand": "ZG1:…",
  "objects": [{ "id": "obj-1", "type": "rock-round-medium", "x": 0.3, "z": 0.15, "rotationY": 0, "scale": 1 }],
  "lighting": "golden",
  "camera": { "x": 1.15, "y": 2.1, "z": 2.9, "tx": 0.08, "ty": 0.18, "tz": -0.04 },
  "thumbnail": "data:image/jpeg;base64,…"
}
```

`thumbnail` is optional (a 480×300 JPEG captured from the 3D canvas at save time; the gallery falls back to a 禅 placeholder if absent). Saved garden records and exports are validated on load; unknown versions, malformed objects, corrupt sand or unsupported files are rejected before any live state is changed.

---

## Performance

Measured by `npm run selftest` in headless Chromium (Chrome 159, 1440×900, DPR 1, forced-WebGL hardware path, 7 placed objects, 256² sand mesh):

- **Idle garden:** ≈ 94–100 FPS across runs (60 FPS target met); M30 final gate 100 FPS.
- **Continuous raking stress** (one 7-tine stamp + one sand-mesh dirty-rect sync every rendered frame for 2.5 s): ≈ 87–100 FPS across runs (budget floor 55 FPS); M30 final gate 100 FPS.
- Realism harness at 1440×900 with 11 objects under the curated garden: 100 FPS Top-Down and Low Angle under Noon, Golden Hour and Moonlit (M30).

Perf measures that make this hold up:
- Dirty-rectangle sand updates: a local brush stamp updates roughly 1–3k vertices instead of all 65,536; full-grid rebuilds happen only on undo/redo/reset/load.
- Analytic heightfield normals instead of `computeVertexNormals()` every frame.
- Static shadow map (`autoUpdate = false`) refreshed only on object/lighting edits; sand only receives shadows.
- Shared procedural PBR materials, instanced pine needles, capped device pixel ratio at 2, lightweight geometries.
- WebGPU headless FPS numbers are not meaningful here (Windows headless Chromium often runs WebGPU on a software adapter); the WebGL numbers above are the reproducible gate.

---

## Realism pass

Logged in detail during development: four capped loops (screenshots at Top-Down and Low Angle, scored 1–5 on sand grain, groove depth, stone PBR, shadow softness and overall mood). Scores improved **2.75 → 3.6 → 3.8 → 4.1** and stopped after Loop 4 because the average reached 4.0. Final honest scores: **Top-Down 4.0, Low Angle 4.2, overall 4.1 / 5** (Golden Hour; Noon-only Loop 3 was 3.8). A 0.32 m close-up confirms individual sand grains and normal-map relief are clearly visible up close.

Reproduce with `npm run build && node scripts/realism-shots.mjs` (defaults to the last loop's Golden Hour hero garden).

### Ethereal pass (amends the realism pass)
A de-stress and mood pass layered onto the same sandbox tray (mechanics unchanged): soft pastel lighting presets with matched fog and radial ground clearing, three silhouette rings around the tray, an overhanging cherry-blossom / pine branch that casts dappled shade, highlight-only glow via additive sprites and emissive materials (no post-processing chain), a single slow particle system (petals / dust / fireflies, capped at 0.24 m/s, paused during Build Mode selection), frosted-glass HUD that fades to 10% after 3 s of no UI interaction (Zen Mode), softened camera damping, and a very soft procedural sand-stroke whisper when sound is on. The realism rubric gains a sixth line, **ethereal mood**; Loop 8 scores all six lines under Noon (Golden Hour / Moonlit as supplementary). Results were logged in the project's development log.

---

## Project layout

```
index.html                   HUD markup (all element ids used by main.ts)
src/main.ts                  boot, renderer selection, scene, sand mesh, tools UI, Build Mode, camera, save/gallery, lighting UI, sound toggle, perf hooks
src/sand.ts                  SandField: 256² heightfield, brush engine, undo/redo, compressed serialization, dirty rectangles
src/tools.ts                 six tool definitions, BrushStamp generation, object-depression stamp
src/objects.ts               17 procedural object factories + PBR material library + object rules (overlap, footprints, bounds)
src/procedural.ts            seeded noise + procedural canvas textures (sand, walnut, stone, moss/foliage, bamboo, water ripple, ground, backdrop)
src/tray.ts                  walnut tray geometry + hard dimensions
src/lighting.ts              four lighting presets, PCF shadow rig, gradient backdrop, lantern glow levels
src/save.ts                  version-1 GardenSave, localStorage saves/autosave, validation, duplicate/rename/import/export
src/world.ts                 Ethereal world dressing: silhouette rings, overhanging blossom/pine branch, sun halo, fog/palette sync
src/particles.ts             slow drifting atmosphere particles (petals / dust / fireflies)
src/audio.ts                 procedural WebAudio wind + chimes + soft sand-stroke whisper (default off)
src/style.css                frosted-glass earth-tone HUD styling, Zen Mode fade, responsive adjustments, reduced-motion support
scripts/selftest.mjs         headless gate: 114 checks across WebGPU + forced WebGL, sand, tools, Build Mode, save/gallery, lighting, perf, audio, ethereal pass
scripts/realism-shots.mjs    curated hero garden screenshot harness
```

No third-party runtime dependencies beyond `three`. Dev tooling: Vite, TypeScript, Playwright (selftest only). `package.json` was only edited in Phase 0 to add the real scripts; no dependencies were added after the initial scaffold.

---

## What was cut or simplified, and why

- **PCF soft shadows via `PCFShadowMap` + `shadow.radius`** rather than the removed `PCFSoftShadowMap` — Three r188 deleted it and logs a warning; `PCFShadowMap` is now the soft PCF path.
- **Circular footprints, not exact per-shape collision meshes** — conservative, rotation-safe, cheap and easy to reason about; the trade-off is that bridge/fence/tree need a little more clearance than their silhouettes alone would suggest.
- **No object-edit undo/redo** — undo history covers sand (including object depressions and move stamps). Deleting or moving an object itself is immediate; sand history is kept intentionally simple.
- **Rotation via mouse wheel over the selected object + slider, no separate 3D rotation handle** — the brief allows "scroll or handle"; the wheel gesture was chosen for tactile feel and confirmed not to zoom the camera.
- **No sound volume slider** — the toggle plus a gentle fixed fade is the full feature; ambience is generated live, so there is no asset pipeline.
- **No scanned assets or environment maps** — procedural-only constraint. Stone and water are convincing procedural PBR but deliberately stylized, especially the pine silhouette; this is reflected honestly in the realism scores (stone PBR 3.5–4.0, not 5).
- **Mobile HUD is functional but desktop-first** — below 900 px the hint bar hides, brand text collapses and panels narrow; the 3D interaction remains pointer/touch-capable, but there is no separate tablet layout.
- **Phase 7 (GitHub/Vercel deploy) was not requested** and is not included; the build is a static `dist/` with `base: './'`, ready for Vite-preset hosting.
- **No backend, accounts or cloud sync** by design.

---

## Credits

Three.js r188 (WebGPURenderer + WebGLRenderer, OrbitControls, RoundedBoxGeometry, BufferGeometryUtils), Vite 8, TypeScript 7, Playwright (testing only). Designed and built with a calm-object ethos: no scores, no timers, no fail state.

## Built as a local-LLM experiment

Zen Garden was built to test a question: how much real software work can a local LLM do on consumer hardware, if it's managed properly?

Setup: a cloud model acted as orchestrator / main agent. **Strata, a locally served Qwen 35B (compact, 128K context) running on an RTX 3060 12GB and 16GB system RAM**, was used delegated-only — as coder and reviewer subagents, never as the main agent, and never during generation of its own task.

Rules of the experiment:
- Every Strata task was a bounded packet with explicit scope and files
- - No result was accepted on the model's say-so: builds, a 124-check selftest, and blind A/B visual scoring against a fixed reference frame gated each loop
  - - Realism work ran in capped loops with a stop rule, not open-ended iteration
 
  Findings:
   
    - - Scoped, well-specified coding tasks: genuinely useful output that shipped
      - - Self-assessment is unreliable — independent/blind scoring scored the same work ~1.5 points lower than self-scores, so the gates mattered more than the model
        - - The bottleneck was system RAM (15/16GB used), not VRAM or raw token speed (~81 tok/s)
