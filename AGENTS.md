# Zen Garden — project brief for the coding agent

## What this is
A web-based, playable zen sand garden. The user rakes real sand in a wooden tray, builds and designs their own garden with rocks, a lantern, trees and other objects, and saves named gardens to return to later. It should feel calm, tactile and beautiful — a digital object you fidget with, not a game with winning or losing. There is no score, no timer, no fail state.
Stack: Vite + TypeScript (strict) + Three.js (latest stable). Renderer is Three.js WebGPURenderer with automatic fallback to WebGLRenderer when WebGPU is unavailable. No backend, no accounts, no runtime external network assets. Models and textures were fully procedural until Dec 31, 2026; downloaded assets are now allowed under the ASSET POLICY section below (CC0-first, licence-logged, size-budgeted). Procedural remains the default where it already looks right (sand system, particles, audio).

## Commands
- `npm run dev` — dev server on port 5173
- `npm run build` — type-check + production build. This is the source of truth for "it works".
- `npm run selftest` — headless selftest (see Selftest). Must pass before any phase is called done.

## Agent setup (hybrid — read this first)
- Main agent: DeepSeek V4.1 Flash (OpenCode Go, Build mode). You own architecture, integration, and all final merged code.
- Subagents (local Strata Qwen4) defined in `.opencode/agent/`: `@strata-coder` (writer: code, edits, build fixes) and `@strata-reviewer` (read-only: review, contract checks, bug hunting; it cannot edit files). MAX 2 AT A TIME; never run 2 subagents on the same file, only ONE subagent writes code at a time, and verify every subagent result yourself (read the diff + build/selftest) before accepting it. Log every delegation in `LOOP.md` (subagent, task given, result, verified yes/no).
- **TIERED DELEGATION (player order, Jan 1 2027 — replaces mandatory pair on every loop):**
  - **Tier S** — single-file diff, CSS/constants/copy only, no mechanics contact: main works alone; log "TIER S".
  - **Tier M** — multi-file or a new module, no frozen-system contact: ONE subagent (coder if the risk is writing, reviewer if the risk is judgment) plus main.
  - **Tier L** — touches mechanics-adjacent code, the rendering pipeline, save/localStorage schema, build config, or roughly 300+ lines: full Strata pair, disjoint scopes, as before.
  - Log the tier for every loop. The old "at least 2 subagent tasks per phase" rule is replaced by: at least one subagent task per phase unless every loop in the phase is Tier S, in which case log why.
  - Never delegate design decisions; the main agent still owns architecture, integration, and all final merged code.
- **SUBAGENT TIMEBOXES (player order, Jan 1 2027):** review tasks 15 minutes wall-clock; code tasks 30 minutes. On expiry collect the partial output, log `TIMEBOX` in `LOOP.md` with what was salvaged, and proceed — finish it yourself or re-scope smaller. No silent long waits.
- **TIERED GATES (player order, Jan 1 2027):** quick gate (`npm run build` + `npm run selftest`) after every loop; full gate (build + selftest + FPS + screenshot set) once per phase and at the final. FPS spot-check inside a loop only when that loop touches rendering, materials, or world geometry.
- **ESCALATION TRIGGERS (player order, Jan 1 2027):** escalate to `@kimi-lead` for a plan (not code) when the same approach fails twice, a blind pair rejects a change twice, or you face an architectural choice this file does not cover. Log the trigger that fired.
- **STATE BLOCK (player order, Jan 1 2027):** keep a short STATE section at the very top of `LOOP.md` — current phase, loops done, next loop, open decisions, latest gate numbers — updated at every loop boundary. After any context compaction, re-read STATE first.
- **PUSH RULE (player order, Jan 1 2027):** push after every loop commit.
- Never ask questions. The question tool is denied by config. Make the reasonable choice, log it in `LOOP.md` under DECISIONS, keep going.
- Do not use 100% of the machine: no parallel builds, no parallel subagent builds.
- Log every phase, decision, gate result and realism score in `LOOP.md`. A session that ends without updating `LOOP.md` did not finish properly.

## Local model constraints (@strata-coder — Strata Qwen4-35B-A3B Compact, local, $0 Go allowance)
The local model is the default worker for suitable tasks; the main (Go) model is the architect, integrator and verifier. These rules decide who does what — they are not advice, they are gates.

### Delegate to @strata-coder (local CAN and SHOULD do these)
- Single-file implementation against a written contract in this file (a tool, an object factory, a lighting preset, a save helper).
- Boilerplate and scaffolding that follows an existing pattern in the codebase.
- Mechanical refactors: renames, moves, extracting a helper, applying the same change in several places.
- Build-error fixes where the full error text is included in the task.
- HUD/CSS styling iterations against a stated visual spec.
- Read-only work: code review against a contract, verification passes, searching/summarising the codebase, drafting README/docs.
- Writing or extending selftests for behaviour that already exists.

### Never delegate (main model only)
- Architecture, design decisions, and any change to the exported contracts in this file.
- Multi-file debugging where the root cause is unknown (the local model's weakness is whole-system reasoning, not typing).
- Final integration and merging of any subagent output.
- Save-schema (`GardenSave`) changes or migrations.
- Accepting its own work: a subagent never verifies a change it made itself.

### How every delegation must be shaped
- TASK PACKET, no packet = no delegation. Every task given to @strata-coder includes: (1) one objective, (2) the exact files in scope — exclusive, no other subagent touches them concurrently, (3) the contract/signatures to honour, (4) the acceptance check (`npm run build` + `npm run selftest`), (5) what NOT to touch.
- One objective per task, sized to roughly one file or ~150 lines of output. Split bigger work; do not hand the local model a whole phase.
- Give it the relevant file contents/contract in the packet — do not make it re-derive context from the whole repo.

### Limits
- MAX 2 subagents at a time, and only ONE writing code at a time (the second may only do read-only work concurrently). Never 2 writers, never 2 subagents on the same file.
- MAX 6 delegations per phase. At least 2 per phase (see Agent setup) — a phase outside 2–6 logged delegations needs a reason logged in `LOOP.md`.
- Resource cap: this machine has 16 GB RAM and the local model pages under load — no parallel builds, no subagent build running while the main agent builds.

### Verification and failure
- The main agent verifies EVERY subagent result itself: read the diff, run `npm run build` + `npm run selftest`. Unverified subagent output is not done.
- Retry budget: if a subagent task fails verification twice, the main agent does it itself and logs the failure. No third retry, no delegation loops.
- Fallback: if the Strata server is down or @strata-coder errors twice in a session, proceed main-only for that phase, log `LOCAL UNAVAILABLE` in `LOOP.md`, and flag it in the phase report. Never silently substitute a built-in (Go) subagent and call it Strata.
- Self-done exception: if the main agent does a task from the CAN list itself, it logs why (`SELF-DONE: <reason>`) in `LOOP.md`. Exceptions are allowed; invisible ones are not.

## File map and contracts (create these in Phase 0–1; do NOT break the signatures after)
- `src/main.ts` — scene, camera, renderer wiring (WebGPU first, WebGL fallback, renderer name shown in HUD), lights, main loop. Owns mode switching (Rake / Build) and wires the modules below together. HUD elements are grabbed by id from `index.html`; reuse those ids, do not rename them.
- `src/sand.ts`
  - `export class SandField` — the sand heightfield, minimum 256x256 samples over the sand area.
  - `getHeight(x: number, z: number): number` — world-space height at a point.
  - `applyBrush(cx: number, cz: number, brush: BrushStamp): void` — stamps a brush into the heightfield (this is how all raking works; see Sand rules).
  - `undo(): boolean` / `redo(): boolean` — history, minimum 20 steps.
  - `reset(): void` — back to flat, lightly textured sand.
  - `serialize(): string` / `deserialize(data: string): void` — compressed heightfield for saving. Round-trip must be lossless enough that a reloaded garden is visually identical.
  - `export interface BrushStamp { radius: number; depth: number; tines?: number; mode: 'groove' | 'smooth' | 'raise' | 'line' }`
- `src/tools.ts` — the 6 rake tools (see Mechanics). Each tool produces `BrushStamp`s fed to `SandField.applyBrush`; tools never write the heightfield directly. Exports `export type ToolId = 'rake' | 'round-rake' | 'smooth' | 'stick' | 'mound' | 'pattern'` and `export const TOOLS: ToolDef[]` (id, label, hotkey 1–6).
- `src/objects.ts` — build-mode object library (see Mechanics). Every object is a factory `() => THREE.Group` registered in `export const OBJECT_LIBRARY: ObjectDef[]` (`{ id, label, create, defaultScale, minScale, maxScale }`). Placed objects are plain data: `export interface PlacedObject { id: string; type: string; x: number; z: number; rotationY: number; scale: number }`.
- `src/save.ts` — named gardens in localStorage. `export interface GardenSave { version: 1; name: string; savedAt: number; sand: string; objects: PlacedObject[]; lighting: LightingPreset; camera: { x: number; y: number; z: number; tx: number; ty: number; tz: number }; thumbnail?: string }` and `export const saves = { list(), load(name), store(save), remove(name), duplicate(name), exportJSON(name), importJSON(json) }`. Autosave the current garden every 30 s and on page unload. Never change the `version: 1` shape without a migration.
- `src/lighting.ts` — `export type LightingPreset = 'morning' | 'noon' | 'golden' | 'moonlit'` and `export function applyLighting(scene: THREE.Scene, preset: LightingPreset): void`. Soft shadows (PCF soft), ACES tone mapping.
- `index.html` — HUD: toolbar (tools + mode toggle), lighting preset selector, camera view presets, Save / Gallery controls, FPS counter (toggleable), renderer indicator. Reuse existing element ids.
- `src/style.css` — HUD styling. Calm, minimal, earth tones; UI must never cover the centre of the tray.

## Rules for every task
1. Assets: procedural by default, downloads allowed under ASSET POLICY below. No new npm dependencies beyond `three` (and Vite/TypeScript dev tooling set up in Phase 0). Never edit `package.json` or `vite.config.ts` after Phase 0 without logging why in `LOOP.md`.
2. Do not change the exported names/signatures listed above. Other files depend on them.
3. Extend working code; do not rewrite a working file wholesale unless the task says to.
4. BUILD GATE: after each meaningful step, run `npm run build` AND `npm run selftest`. Fix errors before moving on. Never finish a phase with a failing gate.
5. RETRY RULE: if the same fix fails 3 times, stop, write in `LOOP.md` why you think it is failing, and try a different approach.
6. Git commit at each green phase boundary: `phase N: <name>`. Never commit a failing build.
7. When you finish, report against the task's checklist item by item — done or not done, no rounding up.
8. Keep new features in the file that owns them (sand behaviour in `sand.ts`, objects in `objects.ts`, etc.) and wire them in `src/main.ts`.
9. Any new visual element must state its real-world size in metres in a code comment next to the geometry/scale definition (e.g. `// 0.42 m wide, 0.88 m tall lantern`). Dimensions in comments are the source of truth for art review.
10. Performance budget: locked 60 FPS target on a mid-range laptop; if a feature drops the perf selftest below 55 FPS, simplify the feature — do not ship it slow.

## Mechanics spec (the product — all required)
### Sand
- Sand is a real heightfield: raking displaces it. Grooves depress, ridges rise on either side of a groove. A paint/decal layer that only darkens the surface is NOT acceptable.
- Placing an object presses a visible depression into the sand around its base (stamp a `smooth`/`groove` depression via `SandField.applyBrush` on placement and on move).
- Tools (toolbar + hotkeys 1–6): 1) Wooden rake — parallel tine grooves, tine spacing adjustable; 2) Round rake — concentric circles around a point; 3) Smoothing rake — flattens/levels; 4) Stick — single freehand line; 5) Mound — raises a smooth hill; 6) Pattern stamps — wave, spiral, straight-line presets.
- Undo Ctrl+Z / redo Ctrl+Shift+Z, minimum 20 steps. Reset Sand button with its confirm state in the button itself, no modal.
### Build mode
- Toggle: Rake Mode / Build Mode. In Build Mode: click library item to place, drag to move, handle or wheel to rotate, slider to scale (within the def's min/max), Delete key or button to remove.
- Objects stay inside the tray bounds. Object–object overlap is allowed only for moss under rocks.
- Library (all procedural, all required): rocks (3 shapes x 3 sizes), stone lantern, pine/bonsai tree, moss patches (flat, irregular edge), bamboo fence segment, stone water basin, small arched bridge, stepping stones.
### Camera and feel
- OrbitControls: orbit, zoom, pan. View presets: Top-Down (best for raking), Low Angle, Reset View.
- Lighting presets: Morning, Noon, Golden Hour, Moonlit.
- Optional ambient sound toggle: procedural WebAudio only (wind/chime), no audio files. Default OFF.

## Build order (in order, gate each phase)
- Phase 0: Scaffold, renderer + fallback, empty tray, orbit camera, this AGENTS.md, LOOP.md.
- Phase 1: Sand heightfield + wooden rake + smoothing rake + undo.
- Phase 2: Remaining 4 tools + pattern stamps + sand depression under objects.
- Phase 3: Build Mode + full object library.
- Phase 4: Save system + gallery + export/import JSON.
- Phase 5: Lighting presets + realism loops (capped — see Art spec).
- Phase 6: Perf pass, HUD polish, README with controls list.
- Phase 7 (only when asked): GitHub push + Vercel deploy (Vite preset, build `npm run build`, output `dist`), live URL logged in `LOOP.md`.

## Selftest (headless, must pass every phase)
- App loads with no console errors on WebGPU AND with WebGL forced.
- A rake stroke changes heightfield values; undo restores them.
- Placing, moving and deleting an object updates state.
- Save -> reload -> garden restores identically (sand, objects, lighting, camera).
- FPS counter present in HUD.

## ART SPEC — measurable
### Hard dimensions (metres)
- **Tray:** 3.2 m x 2.2 m outer, wooden frame 0.12 m tall, frame boards 0.08 m thick. Sand area inside: 3.0 m x 2.0 m, sand surface at y = 0.09.
- **Sand grain:** procedural grain normal/roughness detail readable at 0.3 m viewing distance; heightfield grid artifacts must not be visible at Top-Down view.
- **Rocks:** small 0.18 m, medium 0.32 m, large 0.55 m at scale 1.0 (longest dimension).
- **Stone lantern:** 0.55 m tall. **Water basin:** 0.45 m diameter, 0.28 m tall. **Bridge:** 0.9 m long, arch peak 0.22 m. **Stepping stones:** 0.28 m diameter, 0.04 m thick. **Pine/bonsai:** 0.7 m tall at scale 1.0. **Bamboo fence segment:** 1.0 m long, 0.35 m tall. **Moss patch:** 0.4 m diameter at scale 1.0, no more than 0.015 m thick.
### Palette (hex)
- Sand: base `#d9c9a3`, shadowed groove `#b8a67e`, ridge highlight `#efe3c2`
- Tray wood: walnut `#6b4a2f`, darker edge `#54381f`
- Stone: base `#8a8d90`, roughness variation to `#6f7276`, mossy tint `#7d8b6a`
- Moss: `#5f7a45` to `#74905a`; pine foliage: `#3e5c3a` to `#55784e`; pine trunk `#5a4230`
- Bamboo: `#c2a878`; water in basin: `#7fa8b8` (slight transmission/opacity, no env map dependency)
- Background / ground beyond tray: deep warm grey `#2e2b27`; UI: earth-tone minimal, text `#ece5d8` on `#1f1d1a` panels
### Photorealism — scored and capped
"Photoreal" here means, in screenshots: individual sand grain visible up close, rake grooves with real depth shading and soft ridge highlights, PBR stone with roughness variation, soft contact shadows under every object, no flat/unlit surfaces, no visible heightfield grid.
- In Phase 5 only: screenshot Top-Down and Low Angle, score 1–5 each on sand grain, groove depth, stone PBR, shadow softness, overall mood. Log every score in `LOOP.md`.
- STOP when the average is >= 4/5 OR after 8 realism loops, whichever comes first. Report final scores honestly — never claim a 5 you did not reach. No open-ended "iterate until photoreal" loops.

## ETHEREAL DIRECTION (player order, Dec 31, 2026 — overrides the Art Spec where they conflict)
Reference frames: `docs/concepts/` (3 Gemini frames: rake close-up with mossy rock and cherry blossom; courtyard garden top-down; dusk lantern build view). They are DIRECTION, not literal targets — see Canon below.
- The point of this app is de-stressing. It is a literal sandbox: tactile sand, slow input, no pressure. Every visual and UI decision is judged by "does this lower the player's shoulders?"
- Ethereal look, defined measurably: soft diffused light with gentle bloom on highlights only; a light haze / depth falloff so edges dissolve instead of ending; drifting particles (petals, dust motes, dusk fireflies by preset) moving slowly, never faster than a falling leaf; pastel-leaning palette (blossom pink `#e8b4c4`, soft sage, warm cream sand) over the earth tones; long soft shadows; nothing in the scene is pure black or pure white.
- The tray must sit IN a world, not a void: a surrounding ground plane and a soft backdrop (distant garden silhouettes / gradient sky by lighting preset) so Low Angle never shows the tray floating in darkness. A cherry-blossom or pine branch overhanging one corner of the frame (procedural, low-poly is fine) casts dappled shade.
- Canon: the sandbox TRAY and its mechanics stay exactly as specced — do NOT rebuild this into a full walkable courtyard (frames 2–3 show courtyards; that is their mood, not their layout). Frame 1 (rake close-up) is the primary target for sand, rock and moss materials. Floating sky lanterns in frame 3 are mood only — out of scope as objects. The frosted-glass UI language in frames 2–3 (soft translucent panels, rounded, minimal) IS canon for HUD styling.
- WORLD PASS (player order, Jan 1 2027 — SUPERSEDES the tray-only world rule above): the player has authorised a surrounding environment around the tray — enclosure (low garden wall segments + wooden engawa-style deck strip), textured perimeter ground (slate flagstone apron, dark soil, moss/fern edge flora, stepping-stone path) and background flora (hedges, conifers, ONE hero Japanese maple/cherry tree) — as framing, not a courtyard rebuild. The tray and sand mechanics stay exactly as specced/unchanged; the tray remains hero, wall/deck heights capped so Top-Down composition stays tray-first; UI unchanged except where later player orders override (see PLAYER OVERRIDE below).
- De-stress rules: UI fades to near-invisible after 3 s of no UI interaction ("Zen Mode", any key/mouse to the UI brings it back); no sudden sounds, no flashing, no red anywhere in the UI; tool strokes have a soft sand sound (procedural WebAudio, very low volume) when sound is on; camera moves are damped/slowed — no snapping.
- New realism-rubric line: score "ethereal mood" (haze, bloom restraint, particle drift, palette softness) 1–5 alongside the existing five lines in Phase 5. The gate average now covers six lines.
- PLAYER OVERRIDE (Jan 1 2027, player latitude order via Alfred — overrides the old bottom-dock cut canon / "UI unchanged" above): O6 (after O5) adds a frosted translucent bottom dock for primary tools, slim expandable icon drawers for secondary controls, and a translucent radial placement ring on the sand in Build Mode. Hard constraint: mobile sheets and the O1 one-layer sheet ghosting fix must survive — rerun the O1 390×844 sheet harness and the full selftest after O6; any sheet regression reverts O6. Zen Mode fade still applies. O3.5 (before O4) removes the visible wooden sandbox frame entirely — no replacement edge; sand bounds/mechanics stay byte-identical. O7 (after O6): shift sand albedo into #d9d7d2–#e2dfd9 with a blind pair on rock close-up + Top-Down before keeping; optional rake-contact dust puffs ONLY if post-O5 FPS headroom is ≥15 FPS above the 55 floor (≥70 FPS at 1440×900), otherwise log and skip. Final scoring moves to after O7. Next-version headline (do NOT build now): wall-to-wall free-form gravel field with moss islands inside the rakeable area (mechanics redesign).

## ASSET POLICY (player decision, Dec 31, 2026 — supersedes all procedural-only rules above where they conflict)
Downloaded assets are allowed. The procedural-only rule produced a measured ceiling of ~2.7/5 against the Frame 1 reference across three independent scorings (L4 2.79, L8 2.59, A5 2.71); the player has lifted it to break that ceiling.
- SOURCES: CC0 / public-domain first — ambientCG, Poly Haven, Kenney, Quaternius. Other free licences (e.g. CC-BY) only when no CC0 equivalent exists, and attribution then goes in CREDITS.md AND the README. PAID or subscription assets: never without the player's explicit approval for that specific asset.
- LICENCE LOG (mandatory, no exceptions): every downloaded asset is recorded in `CREDITS.md` at the repo root BEFORE or IN the same commit that adds it: asset name, source page URL, licence, download date, and the files it produced. An asset without a CREDITS.md entry does not ship — treat it like a failing selftest.
- BUDGETS: textures at 2K resolution max (1K preferred for anything not hero-close-up); models in glTF/GLB only, decimated to the project's scale needs; total downloaded-asset weight in the repo <= 75 MB; prefer compressed formats (WebP/JPEG albedo where quality allows, KTX2 if already available — no new build tooling without logging why). Runtime must still load everything locally — no hotlinking or CDN fetches at runtime.
- DISCIPLINE UNCHANGED: build + selftest gates, FPS floor 55 (look budget >= 90 at 1440x900), before/after screenshot proof for visual changes, @vision-reviewer as the only visual scorer, one technique per loop, commit per loop. Downloaded assets replace procedural TECHNIQUE, not the validation protocol.
- Keep procedural where it already wins: the sand heightfield system, particles, and WebAudio sound stay procedural and untouched unless a loop explicitly scopes them.

## LOOK PASS (player order, Dec 31, 2026 — current priority: look first, mechanics later)
The 30-loop program is complete (30/30, Noon gate 4.2). The player has directed: get the LOOK down first, then drill mechanics. Until the Look Pass closes, do not start mechanics work.
- Primary reference: Frame 1 in `docs/concepts/` (rake close-up) is the material target. The measured gaps, in priority order: (1) rocks read faceted/low-poly — Stone PBR has scored 4.0 at every checkpoint (M10/M20/M30); (2) moss reads flat/tinted, not fuzzy or volumetric — moss patches also read as flat pasted shapes with no height or contact shadow; (3) sand is matte — no glint/sparkle in raking light; (4) the overhanging branch reads disconnected/floating at some framings; (5) Low Angle background silhouettes read as smooth low-poly blobs.
- Targets for the Look Pass: Stone PBR >= 4.5 and Noon gate average >= 4.5 on the six-line rubric, scored from BUILT-output screenshots (production build, computed/rendered checks — the M26 lesson: source-level audits do not cover build output). Downloaded assets are now allowed under ASSET POLICY (player decision, Dec 31, 2026 — the procedural-only ceiling measured ~2.7/5 vs Frame 1 across three independent scorings). No new npm dependencies. FPS gate >= 55 stands; if a material technique costs more than ~10 FPS at 1440x900, simplify it rather than shipping it.
- Parked for the mechanics phase (do NOT work on these during the Look Pass; log any new findings under this heading): Reset View returns to the app default camera, not the draft-restored camera (mismatch observed Dec 31, unverified as bug); right HUD panel overflows/clips at narrow viewport widths (~890 px observed); brush-feel and mechanics drilling generally.

## Browser automation
Use `agent-browser` for browser automation and visual checks. Before the first use in a session, run `agent-browser skills get core` and follow it. Prefer agent-browser screenshots for visual/realism scoring.
