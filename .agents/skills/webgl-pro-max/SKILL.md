---
name: webgl-pro-max
description: "Use when building 3D websites with Three.js r188, R3F v9/v10, WebGPU/TSL or GLSL shaders, GSAP splines, and Rapier physics. Do NOT use for: 2D UI/dashboards (poise-ui) or PR security (broomship)."
license: MIT
compatibility: "Python 3.10+ (stdlib only for static audits); Playwright Chromium optional for live SwiftShader WebGL verification."
metadata:
  author: deveshpunjabi
  version: "1.0.0"
  tags:
    - threejs
    - webgl
    - webgpu
    - shaders
    - rapier
---

# WebGL Pro Max

## Purpose

Build 60 FPS interactive 3D websites using Three.js r188+, React Three Fiber v9/v10, procedural GLSL/TSL shaders, GSAP ScrollTrigger camera splines, and `@react-three/rapier` 3D physics with automated static and Chromium WebGL verification.

## Prerequisites

- Python 3.10+ (standard library only for static Three.js r188/Rapier/disposal audits; zero outbound network calls).
- Optional for live WebGL canvas checks: `pip install playwright && python -m playwright install chromium` plus a local dev server (`http://127.0.0.1:<port>`).
- Zero external `.glb`/`.hdr` asset CDNs or API keys required.

## Instructions

1. **Set calibration dials** from the prompt (or apply defaults):
   - `CINEMA_LEVEL` (`1`–`3`, default `2`): `1` ambient hero + key light; `2` scroll spline + bloom + pointer parallax; `3` multi-stage fly-through + volumetric shaders + physics.
   - `SHADER_COMPLEXITY` (`1`–`3`, default `2`): `1` procedural PBR; `2` custom GLSL/TSL shaders; `3` multi-pass post-processing, GPU particles, and fog/terrain.
   - `FPS_FLOOR` (default `60`): shed particles, clamp DPR, or drop secondary passes if frame time exceeds `16.6ms`.
2. **Inspect `package.json` first and lock exactly one renderer path** before scaffolding (never mix APIs across paths):
   - **Path 0 — Vanilla Three.js r188 (zero React / Vite / Astro / static HTML):** Load [references/vanilla-three.md](references/vanilla-three.md). Use `WebGPURenderer` (await `renderer.init()` once, then synchronous `renderer.render()`) or `WebGLRenderer`, `THREE.Timer`, procedural `PMREMGenerator` + `RoomEnvironment`, `ResizeObserver`, and full `.dispose()` teardown.
   - **Path A — R3F v9 (stable) or R3F v10 `@react-three/fiber/legacy` (WebGL2 + GLSL):** `<Canvas>` with `gl={{ ... }}`, `THREE.ShaderMaterial` (GLSL), `@react-three/postprocessing` (`EffectComposer`, `Bloom`). Never import `three/tsl` or `RenderPipeline`.
   - **Path B — R3F v10 alpha (`@react-three/fiber@next`, default WebGPU + TSL):** `<Canvas>` uses `WebGPURenderer` by default (automatic WebGL2 fallback, `renderer={{ ... }}`, `state.renderer`), `three/tsl` + `MeshStandardNodeMaterial`, `RenderPipeline` (`three/webgpu`) + `three/addons/tsl/display/*`. Never import `@react-three/postprocessing` or `EffectComposer`.
   - **Cross-version R3F context-loss guard (v9 & v10-alpha safe):** Always resolve the canvas element via `onCreated={(state) => { const dom = (state.renderer ?? state.gl)?.domElement; dom?.addEventListener("webglcontextlost", (e) => e.preventDefault()); }}`.
3. **Load only the 1-level reference needed** for the active task (never chain-load across `references/`):
   - Vanilla Three.js r188 lifecycle (`THREE.Timer`, `PMREMGenerator`, `ResizeObserver`, teardown) -> [references/vanilla-three.md](references/vanilla-three.md)
   - Studio lighting (`PMREMGenerator`/`RoomEnvironment`), PBR glass/metal archetypes & HTML-over-WebGL art direction -> [references/scene-archetypes.md](references/scene-archetypes.md)
   - Procedural GLSL/TSL shaders (iridescent glass, simplex terrain, GPU particles, fog) -> [references/shaders/procedural-presets.md](references/shaders/procedural-presets.md)
   - GSAP `ScrollTrigger` + `CatmullRomCurve3` camera rails -> [references/camera-splines.md](references/camera-splines.md)
   - `@react-three/rapier` `<InstancedRigidBodies>`, pointer springs, zero-rerender `useFrame` -> [references/physics-and-motion.md](references/physics-and-motion.md)
   - Three.js r181–r188 removals, `.dispose()` lifecycle, `< 60` draw calls, PBR lighting -> [references/perf-budgets.md](references/perf-budgets.md)
4. **Enforce strict 3D engineering guardrails**:
   - **Three.js r181–r188 removals & deprecations:** Never import removed addons (`GTAOPass`, `SSAOPass`, `SAOPass`, `SSRPass`, `TAARenderPass`, `Refractor`, `Water2`, `ProgressiveLightMap`, `CubeUVReflectionMapping`, `SSRShader`, `ReflectorForSSRPass`, `WaterRefractionShader`), deprecated `new THREE.Clock()` (use `THREE.Timer`), `PCFSoftShadowMap` (use `PCFShadowMap`), `renderAsync()`/`computeAsync()`, `rangeFog` (use `densityFogFactor`), `viewportResolution` (use `screenSize`), `LightProbe`/`LightProbeGenerator`, `THREE.PostProcessing` (use `RenderPipeline`), or `trackTimestamp` (use `GPUTimer`).
   - **Zero-hallucinated assets & zero CDN HDRIs:** Build procedural geometry, GLSL/TSL shaders, and procedural lighting (`<Environment resolution={256}><Lightformer ... /></Environment>` or `PMREMGenerator` + `RoomEnvironment`) by default; never invent remote `.glb`/`.gltf`/`.hdr`/`.exr`/`.fbx`/`.obj` URLs or use `<Environment preset="...">` CDN fetches.
   - **Physics & zero-rerender `useFrame`:** Wrap `<Physics>` in `<Suspense>`, batch swarms with `<InstancedRigidBodies>` + `InstancedMesh` (`< 60` draw calls), and mutate refs/uniforms directly inside `useFrame` (never call React `setState`).
   - **Resilience:** Clamp `dpr=[1, 2]`, handle `webglcontextlost`/`webglcontextrestored`, render a static poster for `prefers-reduced-motion: reduce`, and `.dispose()` every imperative `new THREE.*` resource on unmount.
5. **Run the mandatory fail-closed verification gate** (`--static-dir` and `--url`) and fix every error until `status: "PASS"` (exit `0`).

## Available Scripts

| Script | Purpose | Command |
|---|---|---|
| `scripts/webgl_audit.py` | Static Three.js r188/Rapier/`useFrame`/disposal scanner + live Chromium SwiftShader canvas variance & scroll-sweep gate | `python .agents/skills/webgl-pro-max/scripts/webgl_audit.py --static-dir ./src --url http://127.0.0.1:3000 --json` |
| `scripts/validate_skill.py` | Validates `SKILL.md` frontmatter, 1-level references, Unicode hygiene, and zero-egress Python AST | `python .agents/skills/webgl-pro-max/scripts/validate_skill.py .agents/skills/webgl-pro-max/SKILL.md` |
| `scripts/run_evals.py` | Validates `evals/evals.json` schema and deterministic cross-skill trigger routing | `python .agents/skills/webgl-pro-max/scripts/run_evals.py .agents/skills/webgl-pro-max/evals/evals.json --json` |

## Examples

### Example 1: Static r188 + Physics + Asset Audit

```bash
python .agents/skills/webgl-pro-max/scripts/webgl_audit.py --static-dir ./src --json
```

### Example 2: Live Headless Chromium WebGL Canvas & Scroll Sweep

```bash
python .agents/skills/webgl-pro-max/scripts/webgl_audit.py --url http://127.0.0.1:3000 --json
```

## Limitations

- Scoped strictly to 3D WebGL/WebGPU scenes and 3D physics; delegate standard 2D layouts/dashboards to `poise-ui` and security hooks/PR hardening to `broomship`.
- Headless Chromium uses SwiftShader software rendering, which validates shaders, draw rendering, pixel variance, and scroll exceptions rather than native GPU hardware FPS.
- Live `--url` audits restrict targets to loopback hosts (`127.0.0.1`, `localhost`, `[::1]`) or local `file://` paths.

## Troubleshooting

| Error | Cause | Solution |
|---|---|---|
| `Mixed WebGPU and WebGL2 post-processing` | `@react-three/postprocessing` imported alongside `WebGPURenderer` / `three/tsl` | Lock to Path A (`@react-three/fiber/legacy` + `EffectComposer`) or Path B (R3F v10 WebGPU + `RenderPipeline`) |
| `Canvas appears blank (low pixel variance)` | Shader compile error, camera clipping, or unlit PBR material | Check console shader errors in JSON output, verify camera near/far planes, and add PMREM/key lighting |
| `setState called inside useFrame` | React state setter triggered every animation frame | Store frame values in `useRef` and mutate Three.js objects, uniforms, or Rapier handles directly |
