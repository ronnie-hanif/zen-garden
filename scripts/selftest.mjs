#!/usr/bin/env node
/**
 * Zen Garden headless selftest.
 *
 * Serves the production build (dist/) with Vite preview and drives it with
 * Playwright Chromium. Checks, per the project brief:
 *  - app loads without console errors on WebGPU and with WebGL forced
 *  - raking changes heightfield values and undo restores them
 *  - placing / moving / deleting an object updates state
 *  - save -> reload restores sand, objects, lighting and camera identically
 *  - FPS counter is present in the HUD and toggleable
 *
 * Optional phase subset via ZEN_SELFTEST_PHASE=0|1|... (used by the phase gates
 * while the app is being built; the final selftest runs everything).
 */
import { preview } from 'vite';
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PHASE = process.env.ZEN_SELFTEST_PHASE ? Number(process.env.ZEN_SELFTEST_PHASE) : 99;
const PORT = 4179;

function findChrome() {
  const candidates = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  try {
    const bundled = chromium.executablePath();
    if (bundled) candidates.push(bundled);
  } catch {
    /* ignore */
  }
  const home = os.homedir();
  const agentBrowsers = path.join(home, '.agent-browser', 'browsers');
  if (fs.existsSync(agentBrowsers)) {
    const dirs = fs
      .readdirSync(agentBrowsers)
      .filter((d) => d.startsWith('chrome-'))
      .sort()
      .reverse();
    for (const d of dirs) candidates.push(path.join(agentBrowsers, d, 'chrome.exe'));
  }
  candidates.push(
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  );
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  throw new Error('No Chromium-based browser found. Run `npx playwright install chromium` or set CHROME_PATH.');
}

const results = [];
let failures = 0;
let skipped = 0;

function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failures++;
  const mark = ok ? 'PASS' : 'FAIL';
  console.log(`  [${mark}] ${name}${detail ? ` — ${detail}` : ''}`);
}

function skip(name, detail = '') {
  skipped++;
  results.push({ name, ok: true, skipped: true, detail });
  console.log(`  [SKIP] ${name}${detail ? ` — ${detail}` : ''}`);
}

function section(title) {
  console.log(`\n${title}`);
}

async function openPage(browser, baseUrl, query) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  const response = await page.goto(`${baseUrl}?${query}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.body.dataset.ready === 'true' && window.__zen?.ready === true, null, {
    timeout: 20000,
  });
  await page.waitForTimeout(350);
  const info = await page.evaluate(() => ({
    renderer: document.getElementById('renderer-indicator')?.textContent?.trim() ?? '',
    kind: window.__zen?.rendererKind,
    ready: window.__zen?.ready,
    title: document.title,
    canvasW: document.getElementById('scene-canvas')?.width ?? 0,
    canvasH: document.getElementById('scene-canvas')?.height ?? 0,
  }));
  return { context, page, errors, status: response?.status() ?? 0, info };
}

async function testBoot(browser, baseUrl, { name, query, expectKind }) {
  const { context, page, errors, status } = await openPage(browser, baseUrl, query);
  const info = await page.evaluate(() => ({
    renderer: document.getElementById('renderer-indicator')?.textContent?.trim() ?? '',
    kind: window.__zen?.rendererKind,
    ready: window.__zen?.ready,
    title: document.title,
    canvasW: document.getElementById('scene-canvas')?.width ?? 0,
    canvasH: document.getElementById('scene-canvas')?.height ?? 0,
  }));
  check(`${name}: HTTP 200 and page ready`, status === 200 && info.ready === true, `status ${status}`);
  check(`${name}: renderer indicator shows ${expectKind}`, info.kind === expectKind && info.renderer.length > 0, `"${info.renderer}"`);
  check(`${name}: canvas has a non-zero backing store`, info.canvasW > 0 && info.canvasH > 0, `${info.canvasW}x${info.canvasH}`);
  check(`${name}: no console errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
  return { context, page, errors, info };
}

async function main() {
  const distIndex = path.join(ROOT, 'dist', 'index.html');
  if (!fs.existsSync(distIndex)) {
    console.error('dist/index.html is missing — run `npm run build` first.');
    process.exit(1);
  }
  console.log(`Zen Garden selftest — phase subset: ${PHASE >= 99 ? 'ALL' : PHASE}`);

  const executablePath = findChrome();
  const server = await preview({
    root: ROOT,
    logLevel: 'silent',
    preview: { port: PORT, strictPort: true, host: '127.0.0.1' },
  });
  const baseUrl = `http://127.0.0.1:${PORT}/`;

  // Local (Windows/D3D11) uses --use-angle=d3d11. CI has no GPU: when ZEN_CI_WEBGPU=1
  // is set, request SwiftShader software WebGPU/ANGLE instead so the WebGPU boot checks
  // can still run on ubuntu-latest.
  const launchArgs = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'];
  if (process.env.ZEN_CI_WEBGPU === '1') {
    launchArgs.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--use-gl=angle');
  } else if (process.env.ZEN_SELFTEST_SKIP_WEBGPU === '1') {
    // CI has no GPU: use the fastest software WebGL path so forced-WebGL phases can run.
    launchArgs.push('--use-gl=angle', '--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox');
  } else {
    launchArgs.push('--use-angle=d3d11');
  }
  const browser = await chromium.launch({ headless: true, executablePath, args: launchArgs });
  const consoles = [];
  try {
    // ── 1. Load on WebGPU + forced-WebGL ────────────────────────────────
    section('Boot — WebGPU and forced WebGL');
    const skipWebGPU = process.env.ZEN_SELFTEST_SKIP_WEBGPU === '1';
    let webgpuOk = false;
    if (skipWebGPU) {
      // CI runners have no WebGPU adapter: report the WebGPU boot checks explicitly as
      // SKIPPED (counted separately, never silently passed). Every other phase still runs
      // unchanged on forced WebGL; local runs without the flag assert WebGPU strictly.
      const wgpuNames = [
        'WebGPU: HTTP 200 and page ready',
        'WebGPU: loaded with WebGPURenderer (no fallback)',
        'WebGPU: canvas has a non-zero backing store',
        'WebGPU: no console errors',
      ];
      if (PHASE >= 3) {
        wgpuNames.push(
          'WebGPU: library objects with PBR, water and instancing render with no console errors',
          'WebGPU: renderer produces real pixels (non-blank canvas snapshot of the lit scene)',
        );
      }
      console.log('  (ZEN_SELFTEST_SKIP_WEBGPU=1: WebGPU boot path skipped in CI; verified locally on a GPU host)');
      for (const name of wgpuNames) skip(name, 'skipped in CI — no WebGPU adapter; forced-WebGL phases still run');
    } else {
      const { context, page, errors, info } = await openPage(browser, baseUrl, 'selftest=1');
      webgpuOk = info.kind === 'webgpu';
      console.log(`  (auto renderer selected: "${info.renderer}", kind=${info.kind})`);
      check('WebGPU: HTTP 200 and page ready', info.ready === true);
      check('WebGPU: loaded with WebGPURenderer (no fallback)', webgpuOk, `"${info.renderer}"`);
      check('WebGPU: canvas has a non-zero backing store', info.canvasW > 0 && info.canvasH > 0, `${info.canvasW}x${info.canvasH}`);
      check('WebGPU: no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
      if (PHASE >= 3) {
        // Exercise TSL/WebGPU material paths: PBR stone, transparent physical water, instanced pine needles, double-sided lathe.
        await page.evaluate(() => {
          window.__zen.setMode('build');
          window.__zen.placeObject('rock-round-large', -1.0, -0.32, 0.4);
          window.__zen.placeObject('moss-patch', -0.7, -0.5, 0.2);
          window.__zen.placeObject('pine-bonsai', 0.42, -0.52, 0.3);
          window.__zen.placeObject('stone-lantern', 1.06, -0.5, 0.3);
          window.__zen.placeObject('water-basin', 1.05, 0.02);
          window.__zen.placeObject('arched-bridge', 0.3, 0.44, 0.1);
        });
        await page.waitForTimeout(1100);
        const wgpuObjects = await page.evaluate(() => ({ count: window.__zen.getObjects().length, renderer: window.__zen.rendererKind }));
        check(
          'WebGPU: library objects with PBR, water and instancing render with no console errors',
          wgpuObjects.count === 6 && wgpuObjects.renderer === 'webgpu' && errors.length === 0,
          `placed ${wgpuObjects.count}, errors ${errors.length}${errors.length ? `: ${errors[0]}` : ''}`,
        );
        const wgpuShot = await page.evaluate(() => {
          const s = window.__zen.captureSave('wgpu-probe', true);
          return { len: s.thumbnail?.length ?? 0, head: s.thumbnail?.slice(0, 23) ?? '' };
        });
        check(
          'WebGPU: renderer produces real pixels (non-blank canvas snapshot of the lit scene)',
          wgpuShot.len > 1000 && wgpuShot.head === 'data:image/jpeg;base64,',
          `${wgpuShot.len} char JPEG thumbnail`,
        );
      }
      await context.close();
    }

    const webgl = await testBoot(browser, baseUrl, {
      name: 'Forced WebGL',
      query: 'renderer=webgl&selftest=1',
      expectKind: 'webgl',
    });
    consoles.push(webgl);

    // ── 2. FPS counter present and toggleable ───────────────────────────
    section('HUD — FPS counter');
    {
      const { page } = webgl;
      await page.waitForTimeout(700);
      const before = await page.evaluate(() => {
        const el = document.getElementById('fps-counter');
        return { text: el?.textContent?.trim() ?? '', hidden: el?.hidden, visible: !!el && el.offsetParent !== null };
      });
      check('FPS counter present with a numeric readout', /\d+\s*FPS/.test(before.text), `"${before.text}"`);
      await page.click('#fps-toggle');
      const afterHide = await page.evaluate(() => {
        const el = document.getElementById('fps-counter');
        return { hidden: el?.hidden, visible: !!el && el.offsetParent !== null };
      });
      check('FPS counter hides when toggled off', afterHide.hidden === true && afterHide.visible === false);
      await page.click('#fps-toggle');
      const afterShow = await page.evaluate(() => {
        const el = document.getElementById('fps-counter');
        return { hidden: el?.hidden, visible: !!el && el.offsetParent !== null };
      });
      check('FPS counter returns when toggled on', afterShow.hidden === false && afterShow.visible === true);
    }

    // Shared helpers for the interaction phases on the forced-WebGL page.
    const { page } = webgl;
    const sandSnapshot = () =>
      page.evaluate(() => {
        const s = window.__zen.sand;
        let min = Infinity;
        let max = -Infinity;
        for (const v of s.offsets) {
          if (v < min) min = v;
          if (v > max) max = v;
        }
        return {
          serial: s.serialize(),
          checksum: s.checksum(),
          undo: s.undoDepth,
          redo: s.redoDepth,
          min,
          max,
        };
      });
    const worldPoint = async (x, y, z) => page.evaluate(([px, py, pz]) => window.__zen.worldToScreen(px, py, pz), [x, y, z]);
    const dragWorld = async (a, b, steps = 28) => {
      const pts = await page.evaluate(
        ([pa, pb]) => [window.__zen.worldToScreen(pa[0], pa[1], pa[2]), window.__zen.worldToScreen(pb[0], pb[1], pb[2])],
        [a, b],
      );
      await page.mouse.move(pts[0].x, pts[0].y);
      await page.mouse.down();
      await page.mouse.move(pts[1].x, pts[1].y, { steps });
      await page.mouse.up();
      await page.waitForTimeout(180);
    };
    const clickWorld = async (x, z) => {
      const p = await worldPoint(x, 0.09, z);
      await page.mouse.click(p.x, p.y);
      await page.waitForTimeout(160);
    };
    const setRange = async (selector, value) => {
      await page.evaluate(
        ([sel, val]) => {
          const el = document.querySelector(sel);
          el.value = String(val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        },
        [selector, value],
      );
      await page.waitForTimeout(60);
    };
    const cleanFlat = async () => {
      await page.evaluate(() => {
        const s = window.__zen.sand;
        s.clearHistory();
        s.reset();
        s.clearHistory();
      });
      await page.waitForTimeout(100);
    };

    // ── 3. Sand heightfield: rake, undo/redo, smoothing, reset ──────────
    if (PHASE >= 1) {
      section('Sand — rake stroke, undo/redo, smoothing, reset');
      const initial = await sandSnapshot();
      await dragWorld([-0.82, 0.09, 0.34], [0.82, 0.09, 0.34]);
      const raked = await sandSnapshot();
      check('Rake stroke changes heightfield values', raked.checksum !== initial.checksum && raked.undo === initial.undo + 1, `checksum ${initial.checksum} -> ${raked.checksum}`);
      check('Rake stamp creates real grooves and raised ridges', raked.min < -0.002 && raked.max > 0.0003, `min ${(raked.min * 1000).toFixed(2)} mm, max ${(raked.max * 1000).toFixed(2)} mm`);

      await page.keyboard.press('Control+z');
      await page.waitForTimeout(160);
      const undone = await sandSnapshot();
      check('Undo (Ctrl+Z) restores the exact pre-stroke heightfield', undone.serial === initial.serial && undone.checksum === initial.checksum, `checksum ${undone.checksum}`);
      check('Undo pushes the stroke onto the redo stack', undone.redo === 1 && undone.undo === initial.undo);

      await page.keyboard.press('Control+Shift+z');
      await page.waitForTimeout(160);
      const redone = await sandSnapshot();
      check('Redo (Ctrl+Shift+Z) restores the raked heightfield', redone.serial === raked.serial, `checksum ${redone.checksum}`);

      // Smoothing rake levels what the wooden rake carved.
      await page.keyboard.press('3');
      await page.waitForTimeout(80);
      const toolAfterKey = await page.evaluate(() => window.__zen.getTool());
      check('Hotkey 3 selects the smoothing rake', toolAfterKey === 'smooth', toolAfterKey);
      await dragWorld([-0.88, 0.09, 0.3], [0.88, 0.09, 0.3], 40);
      const smoothed = await sandSnapshot();
      const carvedSignal = raked.checksum - initial.checksum;
      const remainingSignal = smoothed.checksum - initial.checksum;
      check(
        'Smoothing rake levels the raked area towards flat',
        remainingSignal < carvedSignal * 0.35 && smoothed.undo === raked.undo + 1,
        `excess relief ${carvedSignal} -> ${remainingSignal} (${Math.round((remainingSignal / carvedSignal) * 100)}% left)`,
      );

      // Undo depth: at least 20 steps must be available. Stamp 21 small dabs programmatically, then undo all 21.
      await page.evaluate(() => {
        const s = window.__zen.sand;
        for (let i = 0; i < 21; i++) {
          s.applyBrush(-0.9 + i * 0.09, -0.55, { radius: 0.05, depth: 0.004, tines: 1, angle: 0.4, mode: 'groove' });
        }
      });
      const beforeDeepUndo = await page.evaluate(() => window.__zen.sand.checksum());
      const deepResult = await page.evaluate(() => {
        const s = window.__zen.sand;
        let undoneCount = 0;
        for (let i = 0; i < 21; i++) if (s.undo()) undoneCount++;
        return { undoneCount, checksum: s.checksum(), redo: s.redoDepth };
      });
      check('Undo history holds at least 20 steps (21 tested)', deepResult.undoneCount === 21 && deepResult.checksum !== beforeDeepUndo, `undid ${deepResult.undoneCount}, redo depth ${deepResult.redo}`);
      // Put the history back to a clean slate, then carve a tuft so Reset has something to flatten.
      await page.evaluate(() => {
        const s = window.__zen.sand;
        s.clearHistory();
        s.reset();
        s.clearHistory();
      });
      await page.waitForTimeout(120);
      await dragWorld([-0.45, 0.09, 0.1], [0.45, 0.09, 0.1], 22);

      // Reset Sand button carries its own confirm state (no modal), second click flattens the sand.
      const carved = await sandSnapshot();
      await page.click('#reset-sand-btn');
      const confirming = await page.evaluate(() => {
        const btn = document.getElementById('reset-sand-btn');
        return { cls: btn?.classList.contains('confirming'), text: btn?.textContent?.trim() ?? '' };
      });
      const afterFirstClick = await sandSnapshot();
      check('Reset Sand first click asks for confirmation inside the button', confirming.cls === true && /again/i.test(confirming.text) && afterFirstClick.serial === carved.serial, `"${confirming.text}"`);
      await page.click('#reset-sand-btn');
      await page.waitForTimeout(180);
      const afterReset = await sandSnapshot();
      const resetButtonText = await page.evaluate(() => document.getElementById('reset-sand-btn')?.textContent?.trim() ?? '');
      check(
        'Reset Sand second click returns to the flat, lightly textured default',
        afterReset.serial === initial.serial && afterReset.checksum !== carved.checksum && resetButtonText === 'Reset Sand',
        `checksum ${carved.checksum} -> ${afterReset.checksum}`,
      );
      check('Reset is undoable', afterReset.undo === carved.undo + 1);
      await page.keyboard.press('1');
    }

    // ── 4. Remaining four tools, pattern presets, object depression ─────
    if (PHASE >= 2) {
      section('Rake tools — round rake, stick, mound, pattern stamps, object depression');

      const toolIds = await page.$$eval('#tool-buttons .tool-btn', (els) => els.map((e) => e.getAttribute('data-tool')));
      check(
        'Toolbar lists all six tools',
        ['rake', 'round-rake', 'smooth', 'stick', 'mound', 'pattern'].every((id) => toolIds.includes(id)) && toolIds.length === 6,
        toolIds.join(', '),
      );

      // Hotkeys 2, 4, 5, 6 select the four new tools; pattern options appear only for Pattern Stamp.
      await page.keyboard.press('2');
      const t2 = await page.evaluate(() => ({ tool: window.__zen.getTool(), patternHidden: document.getElementById('pattern-option')?.hidden }));
      await page.keyboard.press('4');
      const t4 = await page.evaluate(() => window.__zen.getTool());
      await page.keyboard.press('5');
      const t5 = await page.evaluate(() => window.__zen.getTool());
      await page.keyboard.press('6');
      const t6 = await page.evaluate(() => ({ tool: window.__zen.getTool(), patternHidden: document.getElementById('pattern-option')?.hidden }));
      check(
        'Hotkeys 2/4/5/6 select Round Rake, Stick, Mound and Pattern Stamp',
        t2.tool === 'round-rake' && t4 === 'stick' && t5 === 'mound' && t6.tool === 'pattern',
        `${t2.tool}, ${t4}, ${t5}, ${t6.tool}`,
      );
      check('Pattern preset control appears for the Pattern Stamp tool', t2.patternHidden === true && t6.patternHidden === false);

      // Tine spacing slider really changes the generated rake head.
      await page.keyboard.press('1');
      await page.waitForTimeout(60);
      const headBefore = await page.evaluate(() => window.__zen.getBrushInfo());
      await setRange('#tine-spacing', 50);
      const headWide = await page.evaluate(() => ({ info: window.__zen.getBrushInfo(), label: document.getElementById('tine-spacing-value')?.textContent }));
      await setRange('#tine-spacing', 20);
      const headNarrow = await page.evaluate(() => ({ info: window.__zen.getBrushInfo(), label: document.getElementById('tine-spacing-value')?.textContent }));
      check(
        'Tine spacing slider (18–56 mm) changes rake stamp radius and readout',
        headWide.label === '50 mm' && headNarrow.label === '20 mm' && headWide.info.radius > headBefore.radius && headNarrow.info.radius < headBefore.radius && headWide.info.spacing === 0.05,
        `spacing 32→50→20 mm, radius ${headBefore.radius} → ${headWide.info.radius} → ${headNarrow.info.radius}`,
      );
      await setRange('#tine-spacing', 32);

      // Round rake: one click presses concentric rings around the clicked point.
      await cleanFlat();
      await page.keyboard.press('2');
      const flatBeforeRound = await sandSnapshot();
      await clickWorld(-0.5, -0.42);
      const roundSnap = await sandSnapshot();
      const ringProfile = await page.evaluate(() => {
        const s = window.__zen.sand;
        let lo = 1;
        let hi = -1;
        let signChanges = 0;
        let prev = 0;
        for (let r = 0.005; r <= 0.19; r += 0.002) {
          const v = s.getHeight(-0.5 + r, -0.42) - 0.09;
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
          const sign = v > 0.0002 ? 1 : v < -0.0002 ? -1 : 0;
          if (sign !== 0 && prev !== 0 && sign !== prev) signChanges++;
          if (sign !== 0) prev = sign;
        }
        return { lo, hi, signChanges };
      });
      check(
        'Round rake presses concentric rings (alternating ridges and grooves)',
        roundSnap.serial !== flatBeforeRound.serial && roundSnap.undo === flatBeforeRound.undo + 1 && ringProfile.lo < -0.002 && ringProfile.hi > 0.0005 && ringProfile.signChanges >= 4,
        `min ${(ringProfile.lo * 1000).toFixed(2)} mm, max ${(ringProfile.hi * 1000).toFixed(2)} mm, ${ringProfile.signChanges} groove/ridge alternations`,
      );
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(120);

      // Stick: freehand line.
      await page.keyboard.press('4');
      const flatBeforeStick = await sandSnapshot();
      await dragWorld([-0.95, 0.09, -0.58], [-0.35, 0.09, -0.7], 22);
      const stickSnap = await sandSnapshot();
      check(
        'Stick draws a single freehand groove',
        stickSnap.serial !== flatBeforeStick.serial && stickSnap.undo === flatBeforeStick.undo + 1 && stickSnap.min < -0.003,
        `deepest ${(stickSnap.min * 1000).toFixed(2)} mm, undo ${stickSnap.undo}`,
      );
      const stickSerial = stickSnap.serial;
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(120);

      // Mound (Iteration-2): one drag at 100% width must raise a smooth ~2 cm hill.
      // Before/after readout: centre sample increases, shoulder rises less, edges untouched.
      await page.keyboard.press('5');
      await setRange('#brush-size', 100);
      const flatBeforeMound = await sandSnapshot();
      const moundBefore = await page.evaluate(() => {
        const y = (x, z) => window.__zen.sand.getHeight(x, z) - 0.09;
        return { center: y(0.3, 0.12), shoulder: y(0.3, 0.12 + 0.08), edgeA: y(0.3, 0.12 + 0.2), edgeB: y(0.3, 0.12 - 0.2), brush: window.__zen.getBrushInfo() };
      });
      await dragWorld([0.08, 0.09, 0.12], [0.52, 0.09, 0.12], 18);
      const moundSnap = await sandSnapshot();
      const moundAfter = await page.evaluate(() => {
        const y = (x, z) => window.__zen.sand.getHeight(x, z) - 0.09;
        return { center: y(0.3, 0.12), shoulder: y(0.3, 0.12 + 0.08), edgeA: y(0.3, 0.12 + 0.2), edgeB: y(0.3, 0.12 - 0.2) };
      });
      const moundCenterGain = moundAfter.center - moundBefore.center;
      const moundShoulderGain = moundAfter.shoulder - moundBefore.shoulder;
      const moundEdgeDelta = Math.max(Math.abs(moundAfter.edgeA - moundBefore.edgeA), Math.abs(moundAfter.edgeB - moundBefore.edgeB));
      check(
        'Mound drag raises a smooth ~2 cm hill: centre increases while edges stay put',
        moundSnap.serial !== flatBeforeMound.serial &&
          moundSnap.undo === flatBeforeMound.undo + 1 &&
          moundCenterGain >= 0.016 &&
          moundCenterGain <= 0.026 &&
          moundShoulderGain > 0.004 &&
          moundShoulderGain < moundCenterGain * 0.8 &&
          moundEdgeDelta < 0.00005,
        `centre ${(moundBefore.center * 1000).toFixed(2)} → ${(moundAfter.center * 1000).toFixed(2)} mm (Δ +${(moundCenterGain * 1000).toFixed(2)} mm), shoulder Δ +${(moundShoulderGain * 1000).toFixed(2)} mm, edge Δ ${(moundEdgeDelta * 1000).toFixed(3)} mm`,
      );
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(120);
      check('Undo after stick/mound restores the flat sand', (await sandSnapshot()).serial === flatBeforeStick.serial);
      void stickSerial;

      // Pattern stamps: wave, spiral, straight lines — each distinct and carved.
      await page.keyboard.press('6');
      await page.waitForTimeout(80);
      const patternResults = {};
      const patternSpots = { wave: [-0.68, -0.52], spiral: [0.68, -0.52], lines: [0.0, -0.58] };
      for (const preset of ['wave', 'spiral', 'lines']) {
        await page.click(`#pattern-presets button[data-pattern="${preset}"]`);
        const before = await sandSnapshot();
        await clickWorld(patternSpots[preset][0], patternSpots[preset][1]);
        const after = await sandSnapshot();
        patternResults[preset] = {
          changed: after.serial !== before.serial,
          undoOne: after.undo === before.undo + 1,
          min: after.min,
          serial: after.serial,
          active: await page.evaluate(() => document.querySelector('#pattern-presets button.active')?.getAttribute('data-pattern')),
        };
      }
      const distinct = new Set(Object.values(patternResults).map((p) => p.serial)).size === 3;
      const allCarved = Object.values(patternResults).every((p) => p.changed && p.undoOne && p.active && p.min < -0.002);
      check(
        'Pattern stamps — Wave, Spiral and Lines each carve a distinct pattern',
        distinct && allCarved,
        Object.entries(patternResults)
          .map(([k, v]) => `${k}:${v.changed ? 'carved' : 'no-op'} (${(v.min * 1000).toFixed(1)} mm)`)
          .join(', '),
      );

      // Object footprint stamp (Iteration-2): smooth groove basin, depth ≈ 8 mm, radius = footprint × 1.15.
      const depBefore = await sandSnapshot();
      const depCenterBefore = await page.evaluate(() => {
        window.__depBeforeOffsets = Float32Array.from(window.__zen.sand.offsets);
        return window.__zen.sand.getHeight(0.1, 0.25);
      });
      await page.evaluate(() => window.__zen.pressSand(0.1, 0.25, 0.16, 1));
      await page.waitForTimeout(120);
      const depAfter = await sandSnapshot();
      const depProbe = await page.evaluate(() => {
        const s = window.__zen.sand;
        const before = window.__depBeforeOffsets;
        delete window.__depBeforeOffsets;
        const cx = 0.1;
        const cz = 0.25;
        const footprint = 0.16;
        const expectedRadius = footprint * 1.15;
        const dx = 3.0 / 255;
        const dz = 2.0 / 255;
        let maxDist = 0;
        let changed = 0;
        for (let iz = 0; iz < 256; iz++) {
          for (let ix = 0; ix < 256; ix++) {
            const i = iz * 256 + ix;
            if (Math.abs(s.offsets[i] - before[i]) > 2e-6) {
              changed++;
              const wx = -1.5 + ix * dx;
              const wz = -1.0 + iz * dz;
              maxDist = Math.max(maxDist, Math.hypot(wx - cx, wz - cz));
            }
          }
        }
        const rimRel = s.getHeight(cx, cz + expectedRadius * 0.88) - 0.09;
        const centerAfter = s.getHeight(cx, cz);
        return { centerAfter, maxDist, changed, rimRel, expectedRadius };
      });
      const depCenterDrop = depCenterBefore - depProbe.centerAfter;
      check(
        'Object depression: groove basin ≈ 8 mm deep, radius = footprint × 1.15, smooth bowl + low rim',
        depAfter.serial !== depBefore.serial &&
          depAfter.undo === depBefore.undo + 1 &&
          depCenterDrop >= 0.0066 &&
          depCenterDrop <= 0.0094 &&
          depProbe.maxDist <= depProbe.expectedRadius + 0.008 &&
          depProbe.maxDist >= depProbe.expectedRadius - 0.02 &&
          depProbe.rimRel > 0.0005,
        `centre drop ${(depCenterDrop * 1000).toFixed(2)} mm, changed radius ${depProbe.maxDist.toFixed(3)} m (expected ${depProbe.expectedRadius.toFixed(3)} m), rim ${(depProbe.rimRel * 1000).toFixed(2)} mm, ${depProbe.changed} samples`,
      );
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(120);
    }

    // ── 5. Build Mode: library, placement, drag, rotate, scale, delete ──
    if (PHASE >= 3) {
      section('Build Mode — procedural library, placement, move, rotate, scale, overlap, delete');

      await page.click('#mode-build');
      await page.waitForTimeout(180);
      const modeInfo = await page.evaluate(() => ({
        mode: window.__zen.getMode(),
        buildHidden: document.getElementById('build-section')?.hidden,
        leftHidden: document.getElementById('left-panel')?.hidden,
        activeBuild: document.getElementById('mode-build')?.classList.contains('active'),
      }));
      check(
        'Mode toggle switches to Build Mode (library visible, rake tools tucked away)',
        modeInfo.mode === 'build' && modeInfo.buildHidden === false && modeInfo.leftHidden === true && modeInfo.activeBuild === true,
      );

      const cardIds = await page.$$eval('#object-library .lib-card', (els) => els.map((e) => e.getAttribute('data-object-id')));
      const requiredIds = [
        'rock-round-small', 'rock-round-medium', 'rock-round-large',
        'rock-flat-small', 'rock-flat-medium', 'rock-flat-large',
        'rock-jagged-small', 'rock-jagged-medium', 'rock-jagged-large',
        'stone-lantern', 'pine-bonsai', 'moss-patch', 'moss-twin', 'bamboo-fence', 'water-basin', 'arched-bridge', 'stepping-stones',
      ];
      check('Library cards include all required objects (9 rocks, lantern, pine, moss, fence, basin, bridge, stepping stones)', requiredIds.every((id) => cardIds.includes(id)) && cardIds.length === 17, `${cardIds.length} cards`);

      const audit = await page.evaluate(() => window.__zen.auditLibrary());
      const A = Object.fromEntries(audit.map((a) => [a.id, a]));
      const fmt = (id) => `${id}: w${A[id].w.toFixed(3)} top${A[id].top.toFixed(3)}`;
      const rocksOk = ['small', 'medium', 'large'].every((size, i) => {
        const target = [0.18, 0.32, 0.55][i];
        return ['round', 'flat', 'jagged'].every((shape) => {
          const a = A[`rock-${shape}-${size}`];
          return a && Math.abs(a.longest - target) <= 0.0035;
        });
      });
      check('Rocks: 3 shapes × 3 sizes, longest dimension 0.18 / 0.32 / 0.55 m', rocksOk, `M round ${A['rock-round-medium'].longest.toFixed(3)} m, L flat ${A['rock-flat-large'].longest.toFixed(3)} m`);
      check('Stone lantern is 0.55 m tall', Math.abs(A['stone-lantern'].top - 0.55) <= 0.004 && Math.abs(A['stone-lantern'].h - 0.55) <= 0.004, fmt('stone-lantern'));
      check('Water basin is 0.45 m diameter × 0.28 m tall', Math.abs(A['water-basin'].w - 0.45) <= 0.004 && Math.abs(A['water-basin'].d - 0.45) <= 0.004 && Math.abs(A['water-basin'].top - 0.28) <= 0.004, fmt('water-basin'));
      check('Arched bridge is 0.90 m long with a 0.22 m arch peak', Math.abs(A['arched-bridge'].w - 0.9) <= 0.005 && Math.abs(A['arched-bridge'].top - 0.22) <= 0.004, fmt('arched-bridge'));
      check('Stepping stones are 0.04 m thick (3 × Ø 0.28 m slabs)', Math.abs(A['stepping-stones'].top - 0.04) <= 0.003 && A['stepping-stones'].w > 0.7 && A['stepping-stones'].w < 1.0, fmt('stepping-stones'));
      check('Pine bonsai is 0.70 m tall', Math.abs(A['pine-bonsai'].top - 0.7) <= 0.004 && Math.abs(A['pine-bonsai'].h - 0.7) <= 0.004, fmt('pine-bonsai'));
      check(
        'Moss patches are 0.40 m diameter and at most 0.015 m thick',
        ['moss-patch', 'moss-twin'].every((id) => Math.abs(A[id].w - 0.4) <= 0.004 && Math.abs(A[id].d - 0.4) <= 0.004 && A[id].top <= 0.015),
        `${fmt('moss-patch')}; ${fmt('moss-twin')}`,
      );
      check('Bamboo fence segment is 1.0 m long × 0.35 m tall', Math.abs(A['bamboo-fence'].w - 1.0) <= 0.005 && Math.abs(A['bamboo-fence'].top - 0.35) <= 0.004, fmt('bamboo-fence'));

      // O4/O4b: moss patches read as mounded islands (peak ≥ 10 mm, ≤ 15 mm cap) with an
      // alpha-cutout sprig fringe + ≥ 800 instanced micro-tufts; rocks sit IN a real moss
      // cushion dome (centre peak 0.030-0.045 m, hip collar 0.015-0.025 m, ≥80% of the large
      // rock base perimeter wrapped, ≥0.05 m tucked under the rock silhouette); non-rock
      // objects keep the softened contact skirt.
      const o4Info = await page.evaluate(() => ({
        patch: window.__zen.auditGrounding('moss-patch'),
        twin: window.__zen.auditGrounding('moss-twin'),
        rock: window.__zen.auditGrounding('rock-round-large'),
        rockMedium: window.__zen.auditGrounding('rock-round-medium'),
        rockSmall: window.__zen.auditGrounding('rock-round-small'),
        lantern: window.__zen.auditGrounding('stone-lantern'),
      }));
      const mossIslandOk = (m) =>
        !!m &&
        !m.hasIsland &&
        !m.hasSkirt &&
        m.cushionPeak >= 0.01 &&
        m.boundsTop <= 0.015 &&
        Math.abs(m.boundsW - 0.4) <= 0.004 &&
        Math.abs(m.boundsD - 0.4) <= 0.004 &&
        !!m.fringe &&
        m.fringe.alphaTest >= 0.3 &&
        m.fringe.doubleSide &&
        m.fringe.hasMap &&
        m.fringe.mapIsCanvas &&
        m.fringe.mapW === 512 &&
        m.fringe.mapH === 512 &&
        m.fringe.verts >= 300 &&
        m.fringe.castShadow &&
        !!m.clumps &&
        m.clumps.isInstanced &&
        m.clumps.count >= 800;
      const rockDomeOk = (r, { requireWrapTuck = false } = {}) => {
        const ia = r?.islandAudit;
        if (!r || !ia) return false;
        const ok =
          r.hasIsland &&
          !r.hasSkirt &&
          ia.centrePeak >= 0.03 &&
          ia.centrePeak <= 0.045 &&
          ia.collarMean >= 0.015 &&
          ia.collarMean <= 0.025 &&
          ia.collarMin >= 0.012 &&
          ia.collarMax <= 0.03;
        if (!ok) return false;
        if (requireWrapTuck) return ia.wrap >= 0.8 && ia.tuck >= 0.05;
        return true;
      };
      const o4Checks = {
        patch: mossIslandOk(o4Info.patch),
        twin: mossIslandOk(o4Info.twin),
        rockIsland:
          rockDomeOk(o4Info.rock, { requireWrapTuck: true }) &&
          Math.abs((o4Info.rock.island?.w ?? 0) - 0.3 * 1.38 * 2) <= 0.02 &&
          Math.abs((o4Info.rock.island?.d ?? 0) - 0.3 * 1.38 * 2) <= 0.02,
        rockMediumIsland: rockDomeOk(o4Info.rockMedium),
        rockSmallIsland: rockDomeOk(o4Info.rockSmall),
        lanternSkirt: !!o4Info.lantern && o4Info.lantern.hasSkirt && !o4Info.lantern.hasIsland,
      };
      check(
        'O4b: moss patches/twin are mounded islands (peak ≥ 10 mm, ≤ 15 mm cap, 0.400 m span) with alpha-cutout sprig fringe + ≥ 800 instanced micro-tufts; rocks sit IN a 30-45 mm moss cushion dome with a 15-25 mm collar, ≥80% wrapped + ≥50 mm tuck on the large rock; non-rock objects keep the soft skirt',
        Object.values(o4Checks).every(Boolean),
        `failed [${Object.entries(o4Checks).filter(([, v]) => !v).map(([k]) => k).join(', ')}] | patch ${JSON.stringify(o4Info.patch)} | twin ${JSON.stringify(o4Info.twin)} | rock ${JSON.stringify(o4Info.rock)} | rockM ${JSON.stringify(o4Info.rockMedium)} | rockS ${JSON.stringify(o4Info.rockSmall)} | lantern ${JSON.stringify(o4Info.lantern)}`,
      );

      // Place via the real UI: arm a library card, click the sand.
      const beforePlaceCenter = await page.evaluate(() => window.__zen.sand.getHeight(0.3, 0.15));
      await page.click('#object-library .lib-card[data-object-id="rock-round-medium"]');
      await page.waitForTimeout(100);
      const armedInfo = await page.evaluate(() => ({
        armed: window.__zen.getArmedType(),
        activeCard: document.querySelector('#object-library .lib-card.active')?.getAttribute('data-object-id'),
        hint: document.getElementById('build-hint')?.textContent ?? '',
      }));
      check('Clicking a library card arms placement and highlights the card', armedInfo.armed === 'rock-round-medium' && armedInfo.activeCard === 'rock-round-medium' && /Click the sand to place/.test(armedInfo.hint), armedInfo.hint);

      const placePt = await worldPoint(0.3, 0.09, 0.15);
      await page.mouse.click(placePt.x, placePt.y);
      await page.waitForTimeout(260);
      const placedInfo = await page.evaluate(() => ({
        objects: window.__zen.getObjects(),
        selected: window.__zen.getSelectedId(),
        inspectorHidden: document.getElementById('object-inspector')?.hidden,
        center: window.__zen.sand.getHeight(0.3, 0.15),
        undo: window.__zen.sand.undoDepth,
        armed: window.__zen.getArmedType(),
      }));
      const rock = placedInfo.objects[0];
      check(
        'Clicking the sand places the armed object and selects it',
        placedInfo.objects.length === 1 && rock?.type === 'rock-round-medium' && placedInfo.selected === rock?.id && placedInfo.inspectorHidden === false && placedInfo.armed === null,
        JSON.stringify(rock),
      );
      const placeDrop = beforePlaceCenter - placedInfo.center;
      check(
        'Placing a rock stamps a smooth ~8 mm depression, radius = footprint × 1.15',
        placeDrop >= 0.0066 && placeDrop <= 0.0094,
        `sand centre ${((beforePlaceCenter - 0.09) * 1000).toFixed(2)} → ${((placedInfo.center - 0.09) * 1000).toFixed(2)} mm (Δ ${(placeDrop * 1000).toFixed(2)} mm; radius ${(0.175 * 1.15).toFixed(3)} m)`,
      );

      // Drag the rock to a new spot on the sand.
      const undoBeforeMove = placedInfo.undo;
      const fromPt = await worldPoint(rock.x, 0.17, rock.z);
      const toPt = await worldPoint(0.78, 0.09, 0.08);
      await page.mouse.move(fromPt.x, fromPt.y);
      await page.mouse.down();
      await page.mouse.move(toPt.x, toPt.y, { steps: 24 });
      await page.mouse.up();
      await page.waitForTimeout(280);
      const movedInfo = await page.evaluate(() => ({
        objects: window.__zen.getObjects(),
        selected: window.__zen.getSelectedId(),
        undo: window.__zen.sand.undoDepth,
      }));
      const movedRock = movedInfo.objects[0];
      const movedCenterRel = movedRock ? await page.evaluate(([x, z]) => window.__zen.sand.getHeight(x, z) - 0.09, [movedRock.x, movedRock.z]) : 0;
      check(
        'Dragging an object moves it on the tray and keeps it selected',
        !!movedRock && Math.hypot(movedRock.x - rock.x, movedRock.z - rock.z) > 0.2 && movedInfo.selected === rock.id,
        `moved (${rock.x}, ${rock.z}) → (${movedRock?.x}, ${movedRock?.z})`,
      );
      check(
        'Moving an object stamps a fresh ~8 mm depression at its new resting place',
        movedCenterRel <= -0.006 && movedCenterRel >= -0.0105 && movedInfo.undo === undoBeforeMove + 1,
        `sand under rock centre ${(movedCenterRel * 1000).toFixed(2)} mm after move, undo +${movedInfo.undo - undoBeforeMove}`,
      );

      // Wheel over the selected object rotates it instead of zooming the camera.
      const beforeWheel = await page.evaluate(() => ({
        rot: window.__zen.getObjects()[0].rotationY,
        cam: window.__zen.camera.position.toArray(),
      }));
      const overObj = await worldPoint(movedRock.x, 0.17, movedRock.z);
      await page.mouse.move(overObj.x, overObj.y);
      await page.mouse.wheel(0, -120);
      await page.waitForTimeout(180);
      const afterWheel = await page.evaluate(() => ({
        rot: window.__zen.getObjects()[0].rotationY,
        cam: window.__zen.camera.position.toArray(),
      }));
      const camDelta = Math.hypot(afterWheel.cam[0] - beforeWheel.cam[0], afterWheel.cam[1] - beforeWheel.cam[1], afterWheel.cam[2] - beforeWheel.cam[2]);
      const rotDelta = Math.abs(afterWheel.rot - beforeWheel.rot);
      check(
        'Scrolling over the selected object rotates it by 7.5° without zooming the camera',
        rotDelta > 0.1 && rotDelta < 0.2 && camDelta < 0.002,
        `rotation Δ ${(rotDelta * 180 / Math.PI).toFixed(1)}°, camera Δ ${camDelta.toFixed(5)} m`,
      );

      // Rotation and scale sliders.
      await setRange('#obj-rotation', 90);
      await setRange('#obj-scale', 1.25);
      const sliderInfo = await page.evaluate(() => ({
        objects: window.__zen.getObjects(),
        rotLabel: document.getElementById('obj-rotation-value')?.textContent,
        scaleLabel: document.getElementById('obj-scale-value')?.textContent,
        scaleMin: document.getElementById('obj-scale')?.min,
        scaleMax: document.getElementById('obj-scale')?.max,
      }));
      const scaled = sliderInfo.objects[0];
      check(
        'Rotation slider sets 90° and scale slider sets 1.25× within the object limits',
        Math.abs(scaled.rotationY - Math.PI / 2) < 0.01 && Math.abs(scaled.scale - 1.25) < 0.001 && sliderInfo.rotLabel === '90°' && sliderInfo.scaleLabel === '1.25×' && sliderInfo.scaleMin === '0.6' && sliderInfo.scaleMax === '1.6',
        `rotation ${sliderInfo.rotLabel}, scale ${sliderInfo.scaleLabel} (limits ${sliderInfo.scaleMin}–${sliderInfo.scaleMax})`,
      );

      // Collision rules: tray edge blocks, object overlap blocks, moss under rock allowed.
      const pp = A['rock-round-small'] && scaled;
      const rules = await page.evaluate(
        ([x, z]) => ({
          rockOnRock: window.__zen.canPlaceAt('rock-jagged-small', x, z, 1),
          mossOnRock: window.__zen.canPlaceAt('moss-patch', x, z, 1),
          mossOnMoss: window.__zen.canPlaceAt('moss-twin', x, z, 1),
          edgeLeft: window.__zen.canPlaceAt('rock-flat-large', -1.42, 0, 1),
          edgeCorner: window.__zen.canPlaceAt('water-basin', 1.35, 0.9, 1),
          inBounds: window.__zen.canPlaceAt('water-basin', 1.1, 0.6, 1),
        }),
        [pp.x, pp.z],
      );
      check(
        'Tray bounds reject objects that would cross the frame',
        rules.edgeLeft === false && rules.edgeCorner === false && rules.inBounds === true,
        `left edge ${rules.edgeLeft}, corner ${rules.edgeCorner}, interior ${rules.inBounds}`,
      );
      check(
        'Object overlap is blocked except for moss under a rock',
        rules.rockOnRock === false && rules.mossOnRock === true,
        `rock-on-rock ${rules.rockOnRock}, moss-on-rock ${rules.mossOnRock}`,
      );

      // Real UI rejection: arm a rock and click on top of the existing rock → blocked.
      await page.click('#object-library .lib-card[data-object-id="rock-jagged-small"]');
      const blockPt = await worldPoint(scaled.x, 0.09, scaled.z);
      await page.mouse.click(blockPt.x, blockPt.y);
      await page.waitForTimeout(180);
      const blocked = await page.evaluate(() => ({
        count: window.__zen.getObjects().length,
        armed: window.__zen.getArmedType(),
        toast: document.getElementById('toast')?.textContent ?? '',
      }));
      check(
        'Overlapping rock placement is rejected through the UI and surfaces a reason',
        blocked.count === 1 && blocked.armed === 'rock-jagged-small' && /No room/.test(blocked.toast),
        blocked.toast,
      );

      // Moss under the rock is allowed, even when clicked right on the same spot.
      await page.keyboard.press('Escape');
      await page.click('#object-library .lib-card[data-object-id="moss-patch"]');
      await page.mouse.click(blockPt.x, blockPt.y);
      await page.waitForTimeout(220);
      const mossPlaced = await page.evaluate(() => ({
        objects: window.__zen.getObjects(),
        selected: window.__zen.getSelectedId(),
        inspectorName: document.getElementById('object-inspector-name')?.textContent,
      }));
      const moss = mossPlaced.objects.find((o) => o.type === 'moss-patch');
      check(
        'Moss can be placed overlapping a rock (moss under rock)',
        mossPlaced.objects.length === 2 && !!moss && mossPlaced.selected === moss.id && mossPlaced.inspectorName === 'Moss Patch',
        JSON.stringify(moss ? { x: moss.x, z: moss.z } : null),
      );
      const mossMoss = await page.evaluate(
        ([x, z]) => window.__zen.canPlaceAt('moss-twin', x, z, 1),
        [moss ? moss.x : 0, moss ? moss.z : 0],
      );
      check('Moss-on-moss overlap is rejected (only moss-under-rock is allowed)', mossMoss === false);

      // Delete via button, then via keyboard.
      await page.evaluate((id) => window.__zen.selectObject(id), rock.id);
      await page.waitForTimeout(80);
      await page.click('#obj-delete');
      await page.waitForTimeout(160);
      const afterDeleteBtn = await page.evaluate(() => ({
        objects: window.__zen.getObjects(),
        selected: window.__zen.getSelectedId(),
        inspectorHidden: document.getElementById('object-inspector')?.hidden,
        rootChildren: document.querySelector('#object-library') ? window.__zen.scene.getObjectByName('placed-objects')?.children.length : -1,
      }));
      check(
        'Delete Object button removes the selected rock from state and scene',
        afterDeleteBtn.objects.length === 1 && afterDeleteBtn.objects[0].type === 'moss-patch' && afterDeleteBtn.selected === null && afterDeleteBtn.inspectorHidden === true && afterDeleteBtn.rootChildren === 1,
      );
      await page.evaluate((id) => window.__zen.selectObject(id), moss.id);
      await page.waitForTimeout(80);
      await page.keyboard.press('Delete');
      await page.waitForTimeout(160);
      const afterDeleteKey = await page.evaluate(() => ({
        objects: window.__zen.getObjects(),
        rootChildren: window.__zen.scene.getObjectByName('placed-objects')?.children.length ?? -1,
        inspectorHidden: document.getElementById('object-inspector')?.hidden,
      }));
      check('Delete key removes the selected moss object', afterDeleteKey.objects.length === 0 && afterDeleteKey.rootChildren === 0 && afterDeleteKey.inspectorHidden === true);

      // Escape cancels an armed placement; switching back to Rake restores the tools.
      await page.click('#object-library .lib-card[data-object-id="rock-flat-small"]');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(80);
      const escaped = await page.evaluate(() => window.__zen.getArmedType());
      await page.click('#mode-rake');
      await page.waitForTimeout(160);
      const backToRake = await page.evaluate(() => ({
        mode: window.__zen.getMode(),
        leftHidden: document.getElementById('left-panel')?.hidden,
        buildHidden: document.getElementById('build-section')?.hidden,
      }));
      check(
        'Escape disarms placement and Rake Mode restores the tools panel',
        escaped === null && backToRake.mode === 'rake' && backToRake.leftHidden === false && backToRake.buildHidden === true,
      );
    }

    // ── 6. Save system, gallery, export/import, autosave ────────────────
    if (PHASE >= 4) {
      section('Save system — named saves, gallery CRUD, reload, export/import, autosave');

      const readSaves = () =>
        page.evaluate(() => {
          const all = JSON.parse(localStorage.getItem('zen-garden.saves.v1') || '{}');
          const out = {};
          for (const [k, v] of Object.entries(all)) {
            out[k] = {
              version: v.version,
              savedAt: v.savedAt,
              sand: v.sand,
              objects: v.objects,
              lighting: v.lighting,
              camera: v.camera,
              thumbKind: typeof v.thumbnail === 'string' ? v.thumbnail.slice(0, 23) : null,
              thumbLen: typeof v.thumbnail === 'string' ? v.thumbnail.length : 0,
            };
          }
          return out;
        });
      const liveState = () =>
        page.evaluate(() => ({
          name: window.__zen.getCurrentName(),
          sand: window.__zen.sand.serialize(),
          objects: window.__zen.getObjects(),
          lighting: window.__zen.getLighting(),
          camera: {
            x: window.__zen.camera.position.x,
            y: window.__zen.camera.position.y,
            z: window.__zen.camera.position.z,
            tx: window.__zen.controls.target.x,
            ty: window.__zen.controls.target.y,
            tz: window.__zen.controls.target.z,
          },
        }));
      const camClose = (a, b, eps = 1e-5) => ['x', 'y', 'z', 'tx', 'ty', 'tz'].every((k) => Math.abs(a[k] - b[k]) <= eps);
      const sameGarden = (a, b) =>
        a.sand === b.sand && JSON.stringify(a.objects) === JSON.stringify(b.objects) && a.lighting === b.lighting && camClose(a.camera, b.camera);

      // Build a distinctive garden: two rake strokes, six objects, golden lighting, off-default camera.
      await cleanFlat();
      await page.keyboard.press('1');
      await dragWorld([-0.85, 0.09, 0.18], [0.85, 0.09, 0.18], 34);
      await dragWorld([-0.7, 0.09, -0.02], [0.62, 0.09, -0.06], 30);
      const setup = await page.evaluate(() => {
        window.__zen.setLighting('golden');
        const ok = [];
        ok.push(!!window.__zen.placeObject('rock-round-large', -0.85, -0.32, 0.4));
        ok.push(!!window.__zen.placeObject('moss-patch', -0.85, -0.32, 0.3));
        ok.push(!!window.__zen.placeObject('pine-bonsai', 0.5, -0.42, 0.3));
        ok.push(!!window.__zen.placeObject('stone-lantern', 1.05, -0.35, 0.25));
        ok.push(!!window.__zen.placeObject('water-basin', -0.85, 0.45, 0));
        ok.push(!!window.__zen.placeObject('arched-bridge', 0.45, 0.42, 0.05));
        window.__zen.camera.position.set(1.15, 2.1, 2.9);
        window.__zen.controls.target.set(0.08, 0.18, -0.04);
        window.__zen.controls.update();
        return ok;
      });
      await page.waitForTimeout(220);
      check('Save test fixture: 6 objects placed, golden lighting, custom camera', setup.every(Boolean), setup.join(', '));
      const savedLive = await liveState();

      // Save via the real HUD.
      await page.fill('#save-name', 'Selftest Sanctuary');
      await page.click('#save-btn');
      await page.waitForTimeout(260);
      const afterSave = await readSaves();
      const rec = afterSave['Selftest Sanctuary'];
      const toastAfterSave = await page.evaluate(() => document.getElementById('toast')?.textContent ?? '');
      check(
        'Save writes a named version-1 garden to localStorage',
        !!rec && rec.version === 1 && rec.sand === savedLive.sand && JSON.stringify(rec.objects) === JSON.stringify(savedLive.objects) && rec.lighting === 'golden' && camClose(rec.camera, savedLive.camera, 1e-9),
        `name "Selftest Sanctuary", ${rec?.objects.length ?? 0} objects, sand ${rec?.sand.length ?? 0} chars`,
      );
      check(
        'Save captures a canvas thumbnail at save time (JPEG/PNG data, not placeholder)',
        rec?.thumbKind === 'data:image/jpeg;base64,' && rec.thumbLen > 1000,
        `${rec?.thumbKind}, ${rec?.thumbLen} chars`,
      );
      const nameAfterSave = await page.evaluate(() => ({ current: window.__zen.getCurrentName(), label: document.getElementById('current-garden-name')?.textContent, input: document.getElementById('save-name')?.value }));
      check('HUD shows the saved garden name as current and clears the name field', nameAfterSave.current === 'Selftest Sanctuary' && nameAfterSave.label === 'Selftest Sanctuary' && nameAfterSave.input === '' && /Saved/.test(toastAfterSave), toastAfterSave);

      // Gallery CRUD: duplicate → rename → delete.
      await page.click('#gallery-btn');
      await page.waitForTimeout(160);
      const galleryOpen = await page.evaluate(() => ({
        hidden: document.getElementById('gallery-overlay')?.hidden,
        cards: Array.from(document.querySelectorAll('.gallery-card')).map((c) => c.getAttribute('data-garden-name')),
        badge: document.querySelector('.gallery-card .gallery-badge')?.textContent,
        hasImg: !!document.querySelector('.gallery-card .gallery-thumb img'),
      }));
      check(
        'Gallery opens as a grid with thumbnail, name, date and Current badge',
        galleryOpen.hidden === false && galleryOpen.cards.length === 1 && galleryOpen.cards[0] === 'Selftest Sanctuary' && galleryOpen.badge === 'Current' && galleryOpen.hasImg === true,
        JSON.stringify(galleryOpen),
      );
      await page.click('.gallery-card[data-garden-name="Selftest Sanctuary"] [data-action="duplicate"]');
      await page.waitForTimeout(160);
      const afterDup = await page.evaluate(() => Array.from(document.querySelectorAll('.gallery-card')).map((c) => c.getAttribute('data-garden-name')));
      check('Duplicate creates a new "… copy" garden and shows it in the gallery', afterDup.length === 2 && afterDup.includes('Selftest Sanctuary copy'), afterDup.join(' | '));

      await page.click('.gallery-card[data-garden-name="Selftest Sanctuary copy"] [data-action="rename"]');
      await page.waitForTimeout(120);
      await page.fill('.rename-input', 'Morning Study');
      await page.click('.rename-row .btn.primary');
      await page.waitForTimeout(180);
      const afterRename = await page.evaluate(() => ({
        cards: Array.from(document.querySelectorAll('.gallery-card')).map((c) => c.getAttribute('data-garden-name')),
        stored: Object.keys(JSON.parse(localStorage.getItem('zen-garden.saves.v1') || '{}')).sort(),
      }));
      check('Rename edits the garden name in the gallery and in storage', afterRename.cards.includes('Morning Study') && !afterRename.cards.includes('Selftest Sanctuary copy') && afterRename.stored.includes('Morning Study'), afterRename.cards.join(' | '));

      await page.click('.gallery-card[data-garden-name="Morning Study"] [data-action="delete"]');
      await page.waitForTimeout(160);
      const afterDel = await page.evaluate(() => ({
        cards: Array.from(document.querySelectorAll('.gallery-card')).map((c) => c.getAttribute('data-garden-name')),
        stored: Object.keys(JSON.parse(localStorage.getItem('zen-garden.saves.v1') || '{}')),
      }));
      check('Delete removes the garden from the gallery and localStorage', afterDel.cards.length === 1 && afterDel.cards[0] === 'Selftest Sanctuary' && afterDel.stored.length === 1, afterDel.stored.join(', '));
      await page.click('#gallery-close');
      await page.waitForTimeout(120);
      check('Gallery Close button hides the overlay', await page.evaluate(() => document.getElementById('gallery-overlay')?.hidden === true));

      // Save As New under a fresh name.
      await page.fill('#save-name', 'Second Garden');
      await page.click('#save-as-btn');
      await page.waitForTimeout(260);
      const afterSaveAs = await readSaves();
      const nameAfterAs = await page.evaluate(() => window.__zen.getCurrentName());
      check('Save As New creates a separate named save without touching the first', Object.keys(afterSaveAs).length === 2 && !!afterSaveAs['Second Garden'] && !!afterSaveAs['Selftest Sanctuary'] && nameAfterAs === 'Second Garden', Object.keys(afterSaveAs).join(', '));

      // Load the canonical garden back through the gallery; state must match the saved record exactly.
      await page.click('#gallery-btn');
      await page.waitForTimeout(140);
      await page.click('.gallery-card[data-garden-name="Selftest Sanctuary"] [data-action="load"]');
      await page.waitForTimeout(320);
      const reloadedCanonical = await liveState();
      const expected = {
        sand: afterSave['Selftest Sanctuary'].sand,
        objects: afterSave['Selftest Sanctuary'].objects,
        lighting: afterSave['Selftest Sanctuary'].lighting,
        camera: afterSave['Selftest Sanctuary'].camera,
      };
      check(
        'Gallery Load restores sand, objects, lighting and camera exactly from a saved garden',
        sameGarden(reloadedCanonical, expected) && reloadedCanonical.name === 'Selftest Sanctuary',
        `sand ${reloadedCanonical.sand.length} chars, ${reloadedCanonical.objects.length} objects, ${reloadedCanonical.lighting}`,
      );
      check('Gallery Load closes the overlay and updates the Current badge source', await page.evaluate(() => document.getElementById('gallery-overlay')?.hidden === true && document.getElementById('current-garden-name')?.textContent === 'Selftest Sanctuary'));

      // Reload the page: beforeunload autosaves, startup restores the draft identically.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.__zen?.ready === true, null, { timeout: 20000 });
      await page.waitForTimeout(360);
      const afterReload = await liveState();
      const autoInfo = await page.evaluate(() => {
        const raw = localStorage.getItem('zen-garden.autosave.v1');
        if (!raw) return null;
        const a = JSON.parse(raw);
        return { version: a.version, name: a.name, sand: a.sand, objects: a.objects, lighting: a.lighting, camera: a.camera, savedAt: a.savedAt };
      });
      check(
        'Autosave writes the draft on unload and the reloaded page restores it identically',
        !!autoInfo && autoInfo.version === 1 && sameGarden(afterReload, expected) && afterReload.name === 'Selftest Sanctuary',
        `draft "${autoInfo?.name}", ${autoInfo?.objects.length ?? 0} objects, sand ${autoInfo?.sand.length ?? 0} chars`,
      );

      // Deliberately wreck the live garden, then reload the saved copy from the Gallery (not from autosave).
      await page.evaluate(() => {
        window.__zen.setMode('rake');
        for (const o of window.__zen.getObjects()) window.__zen.removeObject(o.id);
        const s = window.__zen.sand;
        s.clearHistory();
        s.reset();
        s.beginStroke();
        s.applyBrush(0, 0, { radius: 0.2, depth: 0.006, mode: 'line', spacing: 0.02, angle: 0.6 });
        s.endStroke();
        window.__zen.setLighting('noon');
        window.__zen.camera.position.set(0, 3.3, 3.95);
        window.__zen.controls.target.set(0, 0.08, 0.02);
        window.__zen.controls.update();
      });
      await page.waitForTimeout(200);
      const wrecked = await liveState();
      await page.click('#gallery-btn');
      await page.waitForTimeout(160);
      const galleryCardsAfterReload = await page.evaluate(() => Array.from(document.querySelectorAll('.gallery-card')).map((c) => c.getAttribute('data-garden-name')));
      await page.click('.gallery-card[data-garden-name="Selftest Sanctuary"] [data-action="load"]');
      await page.waitForTimeout(340);
      const loadedAgain = await liveState();
      check(
        'Save → reload → Load restores the garden identically (sand, objects, lighting, camera)',
        !sameGarden(wrecked, expected) && sameGarden(loadedAgain, expected) && galleryCardsAfterReload.length === 2,
        `cards: ${galleryCardsAfterReload.join(', ')}; restored ${loadedAgain.objects.length} objects, ${loadedAgain.lighting}, sand ${loadedAgain.sand.length} chars`,
      );

      // Gallery closes with Escape too.
      await page.click('#gallery-btn');
      await page.waitForTimeout(120);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(120);
      check('Escape closes the gallery overlay', await page.evaluate(() => document.getElementById('gallery-overlay')?.hidden === true));

      // Export the live garden as a single JSON download.
      const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.click('#export-btn')]);
      const exportPath = path.join(os.tmpdir(), `zen-selftest-export-${Date.now()}.json`);
      await download.saveAs(exportPath);
      const exported = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
      const exportOk =
        exported.version === 1 &&
        exported.name === 'Selftest Sanctuary' &&
        exported.sand === expected.sand &&
        JSON.stringify(exported.objects) === JSON.stringify(expected.objects) &&
        exported.lighting === 'golden' &&
        camClose(exported.camera, expected.camera, 1e-9) &&
        typeof exported.thumbnail === 'string' &&
        exported.thumbnail.startsWith('data:image/jpeg');
      check(
        'Export downloads one self-contained version-1 JSON file (sand, objects, lighting, camera, thumbnail)',
        exportOk && download.suggestedFilename().endsWith('.zen-garden.json'),
        `${download.suggestedFilename()}, ${fs.statSync(exportPath).size} bytes`,
      );

      // Import that file through the hidden file input: name collision resolves to "… (imported)" and restores state.
      const savesBeforeImport = await readSaves();
      await page.setInputFiles('#import-file', exportPath);
      await page.waitForTimeout(520);
      const savesAfterImport = await readSaves();
      const afterImport = await liveState();
      check(
        'Import loads an exported JSON file into the live garden and records it as a new save',
        afterImport.name === 'Selftest Sanctuary (imported)' &&
          sameGarden(afterImport, expected) &&
          Object.keys(savesAfterImport).length === Object.keys(savesBeforeImport).length + 1 &&
          !!savesAfterImport['Selftest Sanctuary (imported)'],
        `saves: ${Object.keys(savesAfterImport).sort().join(', ')}`,
      );

      // Invalid import is rejected without changing state or storage.
      const badPath = path.join(os.tmpdir(), `zen-selftest-bad-${Date.now()}.json`);
      fs.writeFileSync(badPath, JSON.stringify({ version: 2, name: 'Bad', sand: 'x', objects: [], lighting: 'noon', camera: {} }));
      await page.setInputFiles('#import-file', badPath);
      await page.waitForTimeout(320);
      const badImport = await page.evaluate(() => ({
        toast: document.getElementById('toast')?.textContent ?? '',
        isError: document.getElementById('toast')?.classList.contains('error'),
        current: window.__zen.getCurrentName(),
      }));
      const savesAfterBad = await readSaves();
      check(
        'Invalid import (unsupported version) is rejected with an error toast and no state change',
        badImport.isError === true && /Import failed/.test(badImport.toast) && badImport.current === 'Selftest Sanctuary (imported)' && Object.keys(savesAfterBad).length === Object.keys(savesAfterImport).length,
        badImport.toast,
      );

      // Autosave helper (same path the 30 s interval / unload hooks call) writes the live draft.
      const autoBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('zen-garden.autosave.v1') || 'null'));
      await page.evaluate(() => {
        window.__zen.setMode('build');
        window.__zen.placeObject('rock-jagged-small', 0.0, -0.65, 0.4);
        window.__zen.autosaveNow(false);
      });
      await page.waitForTimeout(180);
      const autoAfter = await page.evaluate(() => JSON.parse(localStorage.getItem('zen-garden.autosave.v1') || 'null'));
      const liveAfterAuto = await liveState();
      check(
        'Autosave draft updates to the live garden (new object + heightfield) without touching the gallery saves',
        !!autoAfter && autoBefore && autoAfter.savedAt >= autoBefore.savedAt && autoAfter.objects.length === 7 && autoAfter.sand === liveAfterAuto.sand && Object.keys(await readSaves()).length === 3,
        `draft objects ${autoBefore?.objects.length} → ${autoAfter?.objects.length}, draft sand ${autoAfter?.sand.length} chars`,
      );

      try {
        fs.unlinkSync(exportPath);
        fs.unlinkSync(badPath);
      } catch {
        /* temp cleanup is best-effort */
      }
    }

    // ── 7. Lighting presets + camera view presets ───────────────────────
    if (PHASE >= 5) {
      section('Lighting presets & camera views');
      const lightingIds = await page.$$eval('#lighting-presets .light-card', (els) => els.map((e) => e.getAttribute('data-lighting')));
      check(
        'Lighting selector offers Morning, Noon, Golden Hour and Moonlit',
        lightingIds.length === 4 && ['morning', 'noon', 'golden', 'moonlit'].every((id) => lightingIds.includes(id)),
        lightingIds.join(', '),
      );

      const readPreset = () =>
        page.evaluate(() => {
          let lanternGlowNow = 0;
          window.__zen.scene.getObjectByName('placed-objects')?.traverse((o) => {
            if (o.isMesh && o.material && o.material.emissive && typeof o.material.emissiveIntensity === 'number' && o.material.emissive.getHex() !== 0) {
              lanternGlowNow = Math.max(lanternGlowNow, o.material.emissiveIntensity);
            }
          });
          return {
            lighting: window.__zen.getLighting(),
            sceneLighting: window.__zen.scene.userData.lighting,
            active: document.querySelector('#lighting-presets .light-card.active')?.getAttribute('data-lighting'),
            renderer: window.__zen.getRendererSettings(),
            lanternGlow: lanternGlowNow,
          };
        });

      const presets = {};
      for (const id of ['morning', 'noon', 'golden', 'moonlit']) {
        await page.click(`#lighting-presets .light-card[data-lighting="${id}"]`);
        await page.waitForTimeout(170);
        presets[id] = await readPreset();
      }
      check(
        'Each lighting card applies its preset to the scene and shows the active state',
        ['morning', 'noon', 'golden', 'moonlit'].every((id) => presets[id].lighting === id && presets[id].sceneLighting === id && presets[id].active === id),
        Object.entries(presets).map(([k, v]) => `${k}:${v.active}`).join(', '),
      );
      const exposures = new Set(Object.values(presets).map((p) => p.renderer.exposure.toFixed(2)));
      const sunLevels = new Set(Object.values(presets).map((p) => p.renderer.sunIntensity.toFixed(2)));
      check(
        'Presets vary key-light colour/intensity and exposure (not just a tint)',
        exposures.size >= 3 && sunLevels.size >= 3,
        `exposures ${[...exposures].join('/')}; sun intensities ${[...sunLevels].join('/')}`,
      );
      check(
        'Renderer uses ACES tone mapping, PCF soft shadows, gradient backdrop and real shadow refresh',
        Object.values(presets).every((p) => p.renderer.toneMapping === 4 && p.renderer.shadowType === 1 && p.renderer.shadowsEnabled === true && p.renderer.backgroundIsTexture === true),
      );
      check(
        'Lantern windows glow brighter under Moonlit than Noon',
        presets.moonlit.lanternGlow > presets.noon.lanternGlow + 0.3,
        `noon ${presets.noon.lanternGlow.toFixed(2)} → moonlit ${presets.moonlit.lanternGlow.toFixed(2)}`,
      );

      // Restore a pleasant default for the camera checks.
      await page.click('#lighting-presets .light-card[data-lighting="golden"]');
      await page.waitForTimeout(150);

      const camState = () =>
        page.evaluate(() => ({
          pos: window.__zen.camera.position.toArray(),
          target: window.__zen.controls.target.toArray(),
          active: document.querySelector('#camera-views button.active')?.getAttribute('data-view'),
        }));
      await page.click('#camera-views button[data-view="top"]');
      await page.waitForTimeout(1050);
      const camTop = await camState();
      await page.click('#camera-views button[data-view="low"]');
      await page.waitForTimeout(1050);
      const camLow = await camState();
      await page.click('#camera-views button[data-view="reset"]');
      await page.waitForTimeout(1050);
      const camReset = await camState();
      const near = (a, b, eps = 0.03) => a.every((v, i) => Math.abs(v - b[i]) <= eps);
      check(
        'Top-Down preset moves the camera overhead for raking',
        camTop.active === 'top' && near(camTop.pos, [0, 4.98, 0.24]) && near(camTop.target, [0, 0.09, 0.02]),
        `pos (${camTop.pos.map((v) => v.toFixed(2)).join(', ')})`,
      );
      check(
        'Low Angle preset moves the camera to a low grazing view',
        camLow.active === 'low' && near(camLow.pos, [2.55, 1.02, 2.95], 0.08) && near(camLow.target, [0, 0.12, 0]),
        `pos (${camLow.pos.map((v) => v.toFixed(2)).join(', ')})`,
      );
      check(
        'Reset View preset returns to the default three-quarter view',
        camReset.active === 'reset' && near(camReset.pos, [0, 3.54, 4.24], 0.08) && near(camReset.target, [0, 0.08, 0.02]),
        `pos (${camReset.pos.map((v) => v.toFixed(2)).join(', ')})`,
      );

      check('No console errors across the complete interaction run', webgl.errors.length === 0, webgl.errors.slice(0, 3).join(' | '));
    }

    // ── 8. Perf pass + ambient sound + HUD polish ───────────────────────
    if (PHASE >= 6) {
      section('Performance & ambient sound');

      // Build Mode puts the Object Library at the top of the right panel; Rake Mode restores Camera first.
      await page.evaluate(() => {
        window.__zen.setMode('build');
        window.__zen.armObject(null);
        window.__zen.selectObject(null);
      });
      await page.waitForTimeout(140);
      const orderBuild = await page.evaluate(() => ({
        first: document.getElementById('right-panel')?.firstElementChild?.id,
        hidden: document.getElementById('build-section')?.hidden,
      }));
      await page.evaluate(() => {
        window.__zen.setMode('rake');
        window.__zen.selectObject(null);
        window.__zen.armObject(null);
        window.__zen.camera.position.set(0, 3.54, 4.24);
        window.__zen.controls.target.set(0, 0.08, 0.02);
        window.__zen.controls.update();
      });
      await page.waitForTimeout(220);
      const orderRake = await page.evaluate(() => ({ first: document.getElementById('right-panel')?.firstElementChild?.id }));
      check(
        'HUD polish: Object Library leads the right panel in Build Mode; Camera leads in Rake Mode',
        orderBuild.first === 'build-section' && orderBuild.hidden === false && orderRake.first === 'camera-section',
        `build: #${orderBuild.first}, rake: #${orderRake.first}`,
      );

      // Measure rendered frames via requestAnimationFrame: idle garden + continuous raking (one stamp + one
      // dirty-rect mesh sync every frame, the worst-case per-frame sand update).
      const perf = await page.evaluate(async () => {
        const measure = (fn, ms) =>
          new Promise((resolve) => {
            let frames = 0;
            let start = null;
            const tick = (t) => {
              if (start === null) start = t;
              fn(frames);
              frames++;
              if (t - start >= ms) resolve(((frames - 1) * 1000) / (t - start));
              else requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          });
        const idle = await measure(() => undefined, 2500);
        const s = window.__zen.sand;
        s.beginStroke();
        const stress = await measure((frame) => {
          s.applyBrush(-0.95 + ((frame * 0.011) % 1.9), 0.08 + Math.sin(frame * 0.08) * 0.24, {
            radius: 0.15,
            depth: 0.0058,
            tines: 7,
            spacing: 0.032,
            angle: 0.15,
            mode: 'groove',
          });
        }, 2500);
        s.endStroke();
        s.undo();
        return {
          idle: Number(idle.toFixed(1)),
          stress: Number(stress.toFixed(1)),
          objects: window.__zen.getObjects().length,
          viewport: `${window.innerWidth}x${window.innerHeight}`,
          renderer: window.__zen.rendererKind,
        };
      });
      check('Idle garden holds the 60 FPS target', perf.idle >= 60, `${perf.idle} FPS with ${perf.objects} placed objects, ${perf.viewport}, ${perf.renderer}`);
      check('Performance budget: continuous raking stays ≥ 55 FPS', perf.stress >= 55, `${perf.stress} FPS during continuous rake stamps + per-frame mesh sync (target 60, floor 55)`);

      // Ambient sound: procedural WebAudio only; default off; toggles on/off.
      const audioBefore = await page.evaluate(() => ({
        text: document.getElementById('sound-toggle')?.textContent ?? '',
        pressed: document.getElementById('sound-toggle')?.getAttribute('aria-pressed'),
        audio: window.__zen.getAudio(),
      }));
      check('Ambient sound defaults to OFF', audioBefore.audio.enabled === false && audioBefore.text === 'Sound off' && audioBefore.pressed === 'false' && audioBefore.audio.state === 'closed', JSON.stringify(audioBefore.audio));
      await page.click('#sound-toggle');
      await page.waitForTimeout(500);
      const audioOn = await page.evaluate(() => ({
        text: document.getElementById('sound-toggle')?.textContent ?? '',
        pressed: document.getElementById('sound-toggle')?.getAttribute('aria-pressed'),
        audio: window.__zen.getAudio(),
        toast: document.getElementById('toast')?.textContent ?? '',
      }));
      check(
        'Sound toggle starts procedural WebAudio wind + chimes (running context, no audio files)',
        audioOn.audio.enabled === true && audioOn.audio.state === 'running' && audioOn.text === 'Sound on' && audioOn.pressed === 'true' && !/could not start/i.test(audioOn.toast),
        JSON.stringify(audioOn.audio),
      );
      await page.click('#sound-toggle');
      await page.waitForTimeout(300);
      const audioOff = await page.evaluate(() => ({
        text: document.getElementById('sound-toggle')?.textContent ?? '',
        pressed: document.getElementById('sound-toggle')?.getAttribute('aria-pressed'),
        audio: window.__zen.getAudio(),
      }));
      check('Muting fades the ambience out and returns the toggle to OFF', audioOff.audio.enabled === false && audioOff.text === 'Sound off' && audioOff.pressed === 'false');

      check('No console errors after perf, audio and HUD checks', webgl.errors.length === 0, webgl.errors.slice(0, 3).join(' | '));
    }

    // ── 9. Iteration-2 fixes (video review): stamp cap/preview, selected panel ──
    if (PHASE >= 7) {
      section('Iteration-2 fixes — Pattern Stamp cap + preview, Build panel with selection');

      await cleanFlat();
      await page.keyboard.press('6');
      await setRange('#brush-size', 150);
      await page.waitForTimeout(100);
      const capInfo = await page.evaluate(() => window.__zen.getBrushInfo());
      const patternPt = await worldPoint(0.2, 0.09, -0.1);
      await page.mouse.move(patternPt.x, patternPt.y);
      await page.waitForTimeout(120);
      const ringInfo = await page.evaluate(() => {
        const ring = window.__zen.scene.getObjectByName('brush-ring');
        const tool = window.__zen.getTool();
        window.__patternBefore = Float32Array.from(window.__zen.sand.offsets);
        return { visible: !!ring && ring.visible, radius: ring ? Number(ring.scale.x.toFixed(4)) : 0, tool };
      });
      check(
        'Pattern Stamp radius is capped at 0.45 m at 150% width',
        capInfo.tool === 'pattern' && Math.abs(capInfo.radius - 0.45) < 1e-6,
        `radius ${capInfo.radius} m (cap 0.45 m)`,
      );
      check(
        'Preview circle matches the stamped radius (outer edge = stamp radius)',
        ringInfo.visible && ringInfo.tool === 'pattern' && Math.abs(ringInfo.radius - capInfo.radius) < 0.002,
        `ring radius ${ringInfo.radius} m vs stamp radius ${capInfo.radius} m`,
      );
      await page.mouse.click(patternPt.x, patternPt.y);
      await page.waitForTimeout(220);
      const stampProbe = await page.evaluate(() => {
        const s = window.__zen.sand;
        const before = window.__patternBefore;
        delete window.__patternBefore;
        const cx = 0.2;
        const cz = -0.1;
        const dx = 3.0 / 255;
        const dz = 2.0 / 255;
        let maxDist = 0;
        let changed = 0;
        for (let iz = 0; iz < 256; iz++) {
          for (let ix = 0; ix < 256; ix++) {
            const i = iz * 256 + ix;
            if (Math.abs(s.offsets[i] - before[i]) > 1e-6) {
              changed++;
              maxDist = Math.max(maxDist, Math.hypot(-1.5 + ix * dx - cx, -1.0 + iz * dz - cz));
            }
          }
        }
        return { maxDist, changed };
      });
      check(
        'Actual stamped area stays inside the preview circle and fills it',
        stampProbe.changed > 500 && stampProbe.maxDist <= 0.45 + 0.008 && stampProbe.maxDist >= 0.42,
        `furthest carved sample ${stampProbe.maxDist.toFixed(3)} m from centre (${stampProbe.changed} samples), preview radius 0.450 m`,
      );
      await setRange('#brush-size', 100);
      await cleanFlat();

      // Build Mode panel with an object selected: one scrollable column, no overlap, no clipped/ellipsis labels.
      await page.click('#mode-build');
      await page.waitForTimeout(160);
      await page.evaluate(() => {
        for (const o of window.__zen.getObjects()) window.__zen.removeObject(o.id);
        window.__zen.armObject(null);
        window.__zen.selectObject(null);
      });
      // Iteration-2: arched-bridge at max scale 1.4 — large basin depression (radius 0.7728 m).
      const bridgeBefore = await page.evaluate(() => {
        window.__bridgeBeforeOffsets = Float32Array.from(window.__zen.sand.offsets);
        return window.__zen.sand.getHeight(0, 0);
      });
      const bridgePlaced = await page.evaluate(() => window.__zen.placeObject('arched-bridge', 0, 0, 0, 1.4));
      await page.waitForTimeout(160);
      const bridgeProbe = await page.evaluate(() => {
        const s = window.__zen.sand;
        const before = window.__bridgeBeforeOffsets;
        delete window.__bridgeBeforeOffsets;
        const cx = 0;
        const cz = 0;
        const footprint = 0.48 * 1.4;
        const expectedRadius = footprint * 1.15;
        const dx = 3.0 / 255;
        const dz = 2.0 / 255;
        let maxDist = 0;
        let changed = 0;
        for (let iz = 0; iz < 256; iz++) {
          for (let ix = 0; ix < 256; ix++) {
            const i = iz * 256 + ix;
            if (Math.abs(s.offsets[i] - before[i]) > 2e-6) {
              changed++;
              const wx = -1.5 + ix * dx;
              const wz = -1.0 + iz * dz;
              maxDist = Math.max(maxDist, Math.hypot(wx - cx, wz - cz));
            }
          }
        }
        const centerAfter = s.getHeight(cx, cz);
        return { centerAfter, maxDist, changed, expectedRadius };
      });
      const bridgeCenterDrop = bridgeBefore - bridgeProbe.centerAfter;
      check(
        'Arched-bridge max-scale depression: basin radius ≈ 0.7728 m, centre ≈ 8 mm',
        bridgePlaced !== null &&
          bridgePlaced.scale === 1.4 &&
          bridgeCenterDrop >= 0.0066 &&
          bridgeCenterDrop <= 0.0094 &&
          bridgeProbe.maxDist <= bridgeProbe.expectedRadius + 0.008 &&
          bridgeProbe.maxDist >= bridgeProbe.expectedRadius - 0.02,
        `centre drop ${(bridgeCenterDrop * 1000).toFixed(2)} mm, changed radius ${bridgeProbe.maxDist.toFixed(3)} m (expected ${bridgeProbe.expectedRadius.toFixed(3)} m), ${bridgeProbe.changed} samples`,
      );
      await page.evaluate((id) => window.__zen.removeObject(id), bridgePlaced?.id ?? null);
      await page.waitForTimeout(120);
      await cleanFlat();
      const panelFixture = await page.evaluate(() => {
        const ids = [];
        for (const [type, x, z, rot] of [
          ['rock-round-large', -0.85, -0.25, 0.3],
          ['pine-bonsai', 0.45, -0.45, 0.2],
          ['stone-lantern', 1.0, -0.4, 0.2],
          ['water-basin', 0.9, 0.25, 0.0],
        ]) {
          const p = window.__zen.placeObject(type, x, z, rot);
          ids.push(p ? p.id : null);
        }
        return ids;
      });
      await page.evaluate((id) => window.__zen.selectObject(id), panelFixture[0]);
      await page.waitForTimeout(260);
      await page.screenshot({ path: path.join(ROOT, 'screenshots', 'iter2-build-selected.png') });
      const panelLayout = await page.evaluate(() => {
        const panel = document.getElementById('right-panel');
        const inspector = document.getElementById('object-inspector');
        const library = document.getElementById('object-library');
        const build = document.getElementById('build-section');
        const pr = panel.getBoundingClientRect();
        const ir = inspector.getBoundingClientRect();
        const lr = library.getBoundingClientRect();
        const br = build.getBoundingClientRect();
        const labelIssues = [];
        let cards = 0;
        document.querySelectorAll('#object-library .lib-card').forEach((card) => {
          cards++;
          const cr = card.getBoundingClientRect();
          if (cr.right > pr.right + 1 || cr.left < pr.left - 1) labelIssues.push(`card ${card.getAttribute('data-object-id')} outside panel`);
          card.querySelectorAll('.lib-name, .lib-size').forEach((el) => {
            const cs = getComputedStyle(el);
            if (el.scrollWidth > el.clientWidth + 1) labelIssues.push(`${el.textContent}: scrollWidth ${el.scrollWidth} > ${el.clientWidth}`);
            if (el.getClientRects().length === 0) labelIssues.push(`${el.textContent}: not rendered`);
            if (cs.textOverflow === 'ellipsis') labelIssues.push(`${el.textContent}: ellipsis`);
          });
        });
        return {
          inspectorVisible: !inspector.hidden && inspector.offsetParent !== null,
          inspectorName: document.getElementById('object-inspector-name')?.textContent,
          inspectorInsidePanel: ir.left >= pr.left - 1 && ir.right <= pr.right + 1,
          inspectorInView: ir.top >= pr.top - 1 && ir.bottom <= pr.bottom + 1,
          noStackOverlap: ir.bottom <= lr.top + 1 && lr.top >= br.top,
          order: ir.top < lr.top,
          panelOverflowY: getComputedStyle(panel).overflowY,
          libraryOverflowY: getComputedStyle(library).overflowY,
          cards,
          labelIssues,
          inspectorH: Math.round(ir.height),
          buildFirst: panel.firstElementChild === build,
        };
      });
      check(
        'Build panel with a selected object: inspector stacks alone in the single scrollable column',
        panelLayout.inspectorVisible &&
          panelLayout.inspectorName === 'Round Rock L' &&
          panelLayout.inspectorInsidePanel &&
          panelLayout.inspectorInView &&
          panelLayout.noStackOverlap &&
          panelLayout.order &&
          panelLayout.buildFirst &&
          ['auto', 'scroll'].includes(panelLayout.panelOverflowY) &&
          !['auto', 'scroll'].includes(panelLayout.libraryOverflowY),
        `inspector "${panelLayout.inspectorName}" ${panelLayout.inspectorH}px high, fully in view; panel overflow-y ${panelLayout.panelOverflowY}; library ${panelLayout.libraryOverflowY}`,
      );
      check(
        'All 17 library labels render in full (no ellipsis, clipping or horizontal overflow)',
        panelLayout.cards === 17 && panelLayout.labelIssues.length === 0,
        panelLayout.labelIssues.length ? panelLayout.labelIssues.slice(0, 4).join(' | ') : '17 cards, names + sizes fully visible',
      );
      await page.evaluate(() => {
        for (const o of window.__zen.getObjects()) window.__zen.removeObject(o.id);
        window.__zen.selectObject(null);
        window.__zen.armObject(null);
      });
      await cleanFlat();
      await page.click('#mode-rake');
      await page.keyboard.press('1');
      await page.waitForTimeout(160);
      check('No console errors after Iteration-2 checks', webgl.errors.length === 0, webgl.errors.slice(0, 3).join(' | '));
    }

    // ── 10. Ethereal pass: sand hardening, world/atmosphere, particles, Zen Mode, sand sound ──
    if (PHASE >= 8) {
      section('Ethereal pass — sand hardening, world + atmosphere, particles, Zen Mode, sand sound');

      // SandField review fixes (main-model hardening after read-only review).
      const sandFix = await page.evaluate(() => {
        const s = window.__zen.sand;
        s.reset();
        s.clearHistory();
        const flatSum = s.checksum();
        s.beginStroke();
        s.applyBrush(-0.4, 0.2, { radius: 0.12, depth: 0.006, tines: 5, spacing: 0.03, mode: 'groove' });
        const midSum = s.checksum();
        const u = s.undo(); // mid-stroke undo: must capture redo snapshot before restoring
        const undoSum = s.checksum();
        const r = s.redo();
        const redoSum = s.checksum();

        // Malformed 5-byte varint (continuation bit set on every byte) must be rejected.
        const corrupt5 = `ZG1:${btoa(String.fromCharCode(0, 1, 0, 1, 0, 0x80, 0x80, 0x80, 0x80, 0x80))}`;
        let fiveByteRejected = false;
        try {
          s.deserialize(corrupt5);
        } catch {
          fiveByteRejected = true;
        }
        // Huge but well-formed delta (8,000,000 -> first offset far above SAND_MAX_OFFSET) must clamp.
        const raw = [];
        let zz = 8000000;
        while (zz >= 0x80) {
          raw.push((zz & 0x7f) | 0x80);
          zz >>>= 7;
        }
        raw.push(zz);
        for (let i = 1; i < 256 * 256; i++) raw.push(0);
        const bytes = new Uint8Array(5 + raw.length);
        bytes[0] = 0;
        bytes[1] = 1;
        bytes[2] = 0;
        bytes[3] = 1;
        bytes[4] = 0;
        bytes.set(raw, 5);
        let bin = '';
        for (let i = 0; i < bytes.length; i += 4096) bin += String.fromCharCode(...bytes.subarray(i, i + 4096));
        let clampOk = false;
        let clampedVal = 0;
        try {
          s.deserialize(`ZG1:${btoa(bin)}`);
          clampedVal = s.offsets[0];
          clampOk = clampedVal <= 0.085 + 1e-5 && clampedVal >= 0.0845 && s.offsets[1] <= 0.085 + 1e-5;
        } catch {
          clampOk = false;
        }
        s.reset();
        s.clearHistory();
        return { flatSum, midSum, undoSum, redoSum, u, r, fiveByteRejected, clampOk, clampedVal };
      });
      check(
        'Mid-stroke undo restores pre-stroke sand and redo restores the mid-stroke heightfield',
        sandFix.u === true && sandFix.r === true && sandFix.midSum > 0 && sandFix.undoSum === sandFix.flatSum && sandFix.redoSum === sandFix.midSum,
        `flat ${sandFix.flatSum}, mid ${sandFix.midSum}, undo ${sandFix.undoSum}, redo ${sandFix.redoSum}`,
      );
      check('Malformed 5-byte varint sand data is rejected', sandFix.fiveByteRejected === true);
      check('Corrupt oversized delta is clamped to the brush engine height range', sandFix.clampOk === true, `first offset ${(sandFix.clampedVal * 1000).toFixed(2)} mm (max 85.00 mm)`);

      // World + atmosphere per lighting preset.
      const presetWorld = await page.evaluate(() => {
        const z = window.__zen;
        const out = {};
        for (const p of ['morning', 'noon', 'golden', 'moonlit']) {
          z.setLighting(p);
          const a = z.getAtmosphere();
          const fog = z.scene.fog;
          const bg = z.scene.background;
          out[p] = {
            fog: a.fog,
            fogColor: fog ? `#${fog.color.getHexString()}` : null,
            fogFar: fog ? fog.far : 0,
            backgroundIsTexture: bg instanceof Object && !!bg.isTexture,
            world: a.world,
            particles: a.particles,
            groundMap: a.groundMap,
            exposure: z.getRendererSettings().exposure,
          };
        }
        z.setLighting('noon');
        return out;
      });
      const branchOk =
        presetWorld.morning.world.branch === 'blossom' &&
        presetWorld.golden.world.branch === 'blossom' &&
        presetWorld.noon.world.branch === 'pine' &&
        presetWorld.moonlit.world.branch === 'pine';
      check(
        'Each lighting preset has a soft backdrop, matched depth fog, ground clearing and 3 silhouette layers',
        Object.values(presetWorld).every(
          (p) => p.fog && p.backgroundIsTexture && p.groundMap && p.fogFar >= 45 && p.world.silhouettes >= 30 && p.world.layers === 3 && p.world.glow,
        ),
        Object.entries(presetWorld)
          .map(([k, v]) => `${k}: fog->${v.fogColor} far ${v.fogFar.toFixed(0)} m, ${v.world.silhouettes} silhouettes, haze ${v.exposure.toFixed(2)}`)
          .join('; '),
      );
      check('Overhanging branch follows the preset: cherry blossom (Morning/Golden), pine (Noon/Moonlit)', branchOk, Object.entries(presetWorld).map(([k, v]) => `${k}:${v.world.branch}`).join(', '));
      const particleModes = Object.fromEntries(Object.entries(presetWorld).map(([k, v]) => [k, v.particles.mode]));
      check(
        'One particle system changes with the preset: petals (Morning/Golden), dust (Noon), fireflies (Moonlit) and never exceeds falling-leaf speed',
        particleModes.morning === 'petals' &&
          particleModes.golden === 'petals' &&
          particleModes.noon === 'dust' &&
          particleModes.moonlit === 'fireflies' &&
          Object.values(presetWorld).every((p) => p.particles.count >= 100 && p.particles.maxFallSpeed <= 0.241),
        `${JSON.stringify(particleModes)}; max vertical speed ${Math.max(...Object.values(presetWorld).map((p) => p.particles.maxFallSpeed)).toFixed(3)} m/s`,
      );

      // Lantern halo (faked highlight bloom) responds to lighting preset.
      const halo = await page.evaluate(() => {
        const z = window.__zen;
        z.setLighting('noon');
        const placed = z.placeObject('stone-lantern', 0.9, -0.45, 0.2);
        const sprite = z.scene.getObjectByName('lantern-halo');
        const read = () => (sprite ? { opacity: sprite.material.opacity, additive: sprite.material.blending === 2, isSprite: sprite.isSprite === true } : null);
        const noon = read();
        z.setLighting('moonlit');
        const moon = read();
        z.setLighting('golden');
        const golden = read();
        z.setLighting('noon');
        if (placed) z.removeObject(placed.id);
        return { noon, moon, golden };
      });
      check(
        'Stone lantern carries an additive glow halo that brightens from Noon to Moonlit (faked bloom, no post-processing)',
        !!halo.noon && halo.noon.isSprite && halo.noon.additive && halo.moon.opacity > halo.noon.opacity + 0.2 && halo.golden.opacity > halo.noon.opacity,
        `noon ${halo.noon?.opacity.toFixed(2)} -> golden ${halo.golden?.opacity.toFixed(2)} -> moonlit ${halo.moon?.opacity.toFixed(2)}`,
      );

      // Particles drift in play, then freeze while a Build Mode object is selected, then resume.
      await cleanFlat();
      await page.evaluate(() => {
        for (const o of window.__zen.getObjects()) window.__zen.removeObject(o.id);
        window.__zen.armObject(null);
        window.__zen.selectObject(null);
        window.__zen.setMode('rake');
        window.__zen.setLighting('noon');
      });
      await page.waitForTimeout(260);
      const pA = await page.evaluate(() => window.__zen.particleSample());
      await page.waitForTimeout(420);
      const pB = await page.evaluate(() => window.__zen.particleSample());
      const movedDrift = Math.hypot(pB[0] - pA[0], pB[1] - pA[1], pB[2] - pA[2]);
      const pauseInfo = await page.evaluate(() => {
        const z = window.__zen;
        z.setMode('build');
        const placed = z.placeObject('rock-round-medium', 0.1, 0.1, 0);
        z.selectObject(placed ? placed.id : null);
        return placed ? placed.id : null;
      });
      await page.waitForTimeout(200);
      const pausedA = await page.evaluate(() => ({ s: window.__zen.particleSample(), atm: window.__zen.getAtmosphere().particles }));
      await page.waitForTimeout(420);
      const pausedB = await page.evaluate(() => window.__zen.particleSample());
      const froze = Math.hypot(pausedB[0] - pausedA.s[0], pausedB[1] - pausedA.s[1], pausedB[2] - pausedA.s[2]);
      await page.evaluate(() => window.__zen.selectObject(null));
      await page.waitForTimeout(420);
      const resumed = await page.evaluate(() => window.__zen.particleSample());
      const resumedMove = Math.hypot(resumed[0] - pausedB[0], resumed[1] - pausedB[1], resumed[2] - pausedB[2]);
      check(
        'Particles drift slowly in play and pause while a Build Mode object is selected, then resume',
        movedDrift > 1e-4 && movedDrift < 0.2 && pausedA.atm.paused === true && froze < 1e-6 && resumedMove > 1e-4,
        `drift ${movedDrift.toFixed(4)} m in 0.42 s, paused drift ${froze.toFixed(6)} m, resumed ${resumedMove.toFixed(4)} m`,
      );
      await page.evaluate(() => {
        for (const o of window.__zen.getObjects()) window.__zen.removeObject(o.id);
        window.__zen.selectObject(null);
        window.__zen.armObject(null);
        window.__zen.setMode('rake');
      });
      await cleanFlat();

      // Camera damping slowed for calm moves.
      const camFeel = await page.evaluate(() => {
        const c = window.__zen.controls;
        return { damping: c.enableDamping, factor: c.dampingFactor, rotate: c.rotateSpeed, zoom: c.zoomSpeed };
      });
      check(
        'Camera damping is slowed (no snapping): damped orbit/zoom with heavier inertia',
        camFeel.damping === true && camFeel.factor <= 0.06 && camFeel.rotate <= 0.52 && camFeel.zoom < 0.75,
        `dampingFactor ${camFeel.factor}, rotateSpeed ${camFeel.rotate}, zoomSpeed ${camFeel.zoom}`,
      );

      // Sound ON gains a very soft procedural sand-stroke whisper; silent when OFF.
      await page.click('#sound-toggle');
      await page.waitForTimeout(420);
      const strokesBefore = await page.evaluate(() => window.__zen.getAudio().strokes);
      await page.evaluate(() => window.__zen.playSandSound());
      await page.waitForTimeout(120);
      await page.evaluate(() => window.__zen.playSandSound());
      await page.waitForTimeout(80);
      const strokesOn = await page.evaluate(() => window.__zen.getAudio());
      await page.click('#sound-toggle');
      await page.waitForTimeout(250);
      await page.evaluate(() => window.__zen.playSandSound());
      await page.waitForTimeout(100);
      const strokesOff = await page.evaluate(() => window.__zen.getAudio());
      check(
        'Sand stroke sound plays (very soft procedural WebAudio) only while sound is ON',
        strokesOn.enabled === true && strokesOn.strokes >= strokesBefore + 1 && strokesOff.enabled === false && strokesOff.strokes === strokesOn.strokes,
        `strokes ${strokesBefore} -> ${strokesOn.strokes} (on) -> ${strokesOff.strokes} (off)`,
      );

      // Zen Mode: HUD fades to 10% after 3 s without UI interaction; any UI pointer/key brings it back.
      // Wait on the state rather than a fixed sleep so slow/software-rendered hosts don't race the CSS transition.
      await page.mouse.move(720, 880);
      await page.waitForFunction(
        () => {
          const el = document.querySelector('.topbar');
          return window.__zen.isZenIdle() && document.body.classList.contains('zen-idle') && el && Number(getComputedStyle(el).opacity) <= 0.16;
        },
        null,
        { timeout: 12000 },
      ).catch(() => {});
      const zenIdle = await page.evaluate(() => {
        const topbar = document.querySelector('.topbar');
        const panel = document.getElementById('right-panel');
        const hint = document.getElementById('hint-bar');
        return {
          idle: window.__zen.isZenIdle(),
          bodyClass: document.body.classList.contains('zen-idle'),
          topbarOpacity: topbar ? Number(getComputedStyle(topbar).opacity) : -1,
          panelOpacity: panel ? Number(getComputedStyle(panel).opacity) : -1,
          hintOpacity: hint ? Number(getComputedStyle(hint).opacity) : -1,
          galleryDisplay: getComputedStyle(document.getElementById('gallery-overlay')).display,
        };
      });
      check(
        'Zen Mode: HUD fades to ~10% after 3 s with no UI interaction (overlays stay usable)',
        zenIdle.idle === true &&
          zenIdle.bodyClass === true &&
          zenIdle.topbarOpacity <= 0.16 &&
          zenIdle.topbarOpacity >= 0.04 &&
          zenIdle.panelOpacity <= 0.16 &&
          zenIdle.hintOpacity <= 0.16,
        `topbar ${zenIdle.topbarOpacity.toFixed(2)}, panel ${zenIdle.panelOpacity.toFixed(2)}, hint ${zenIdle.hintOpacity.toFixed(2)}`,
      );
      // Move over the top bar (real UI) to wake it, then wait for the CSS transition to finish.
      await page.mouse.move(120, 34);
      await page.mouse.move(126, 36);
      await page.waitForFunction(
        () => {
          const t = document.querySelector('.topbar');
          const p = document.getElementById('right-panel');
          return !window.__zen.isZenIdle() && t && p && Number(getComputedStyle(t).opacity) >= 0.9 && Number(getComputedStyle(p).opacity) >= 0.9;
        },
        null,
        { timeout: 12000 },
      ).catch(() => {});
      const zenAwake = await page.evaluate(() => {
        const topbar = document.querySelector('.topbar');
        const panel = document.getElementById('right-panel');
        return {
          idle: window.__zen.isZenIdle(),
          bodyClass: document.body.classList.contains('zen-idle'),
          topbarOpacity: topbar ? Number(getComputedStyle(topbar).opacity) : -1,
          panelOpacity: panel ? Number(getComputedStyle(panel).opacity) : -1,
        };
      });
      check(
        'Zen Mode wakes on UI pointer interaction: HUD returns to full opacity',
        zenAwake.idle === false && zenAwake.bodyClass === false && zenAwake.topbarOpacity >= 0.9 && zenAwake.panelOpacity >= 0.9,
        `topbar ${zenAwake.topbarOpacity.toFixed(2)}, panel ${zenAwake.panelOpacity.toFixed(2)}`,
      );

      check('No console errors after Ethereal checks', webgl.errors.length === 0, webgl.errors.slice(0, 3).join(' | '));
    }

    // ── MVP shakedown: S1 starter experience (fresh context, normal URL) ──
    if (PHASE >= 8) {
      section('MVP shakedown — starter experience');
      const starter = await openPage(browser, baseUrl, 'renderer=webgl');
      const starterInfo = await starter.page.evaluate(() => {
        const z = window.__zen;
        let maxAbs = 0;
        for (const v of z.sand.offsets) maxAbs = Math.max(maxAbs, Math.abs(v));
        return {
          objects: z.getObjects().map((o) => o.type).sort(),
          lighting: z.getLighting(),
          name: z.getCurrentName(),
          reliefMm: Number((maxAbs * 1000).toFixed(2)),
          status: document.getElementById('autosave-status')?.textContent?.trim() ?? '',
        };
      });
      const autosavePayload = await starter.page.evaluate(() => ({
        version: 1,
        name: 'Autosave Draft',
        savedAt: Date.now(),
        sand: window.__zen.sand.serialize(),
        objects: [{ id: 'auto-1', type: 'pine-bonsai', x: 0.4, z: -0.4, rotationY: 0, scale: 1 }],
        lighting: 'moonlit',
        camera: { x: 1.0, y: 2.0, z: 3.0, tx: 0, ty: 0.1, tz: 0 },
      }));
      // Player can Reset Sand to blank with the built-in starter; objects remain normal/editable.
      await starter.page.click('#reset-sand-btn');
      await starter.page.waitForTimeout(80);
      await starter.page.click('#reset-sand-btn');
      await starter.page.waitForTimeout(160);
      const afterReset = await starter.page.evaluate(() => {
        let maxAbs = 0;
        for (const v of window.__zen.sand.offsets) maxAbs = Math.max(maxAbs, Math.abs(v));
        return {
          objects: window.__zen.getObjects().map((o) => o.type).sort(),
          reliefMm: Number((maxAbs * 1000).toFixed(2)),
        };
      });
      const starterOk =
        starter.errors.length === 0 &&
        starterInfo.lighting === 'golden' &&
        starterInfo.name === 'Starter Garden' &&
        starterInfo.objects.length === 3 &&
        starterInfo.objects.includes('rock-round-large') &&
        starterInfo.objects.includes('moss-patch') &&
        starterInfo.objects.includes('stone-lantern') &&
        starterInfo.reliefMm >= 3 &&
        afterReset.objects.length === 3 &&
        afterReset.reliefMm <= 2.5;
      check(
        'First run (fresh profile): starter garden present and editable (rings/wave, rock, moss, lantern, Golden Hour; Reset Sand blanks sand)',
        starterOk,
        `objects ${starterInfo.objects.join(', ')}; lighting ${starterInfo.lighting}; name "${starterInfo.name}"; relief ${starterInfo.reliefMm} mm -> reset ${afterReset.reliefMm} mm; errors ${starter.errors.length}`,
      );
      await starter.context.close();

      const autosaveContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
      await autosaveContext.addInitScript((payload) => {
        localStorage.setItem('zen-garden.autosave.v1', JSON.stringify(payload));
      }, autosavePayload);
      const autosavePage = await autosaveContext.newPage();
      const autosaveErrors = [];
      autosavePage.on('console', (msg) => {
        if (msg.type() === 'error') autosaveErrors.push(msg.text());
      });
      autosavePage.on('pageerror', (err) => autosaveErrors.push(`pageerror: ${err.message}`));
      await autosavePage.goto(`${baseUrl}?renderer=webgl`, { waitUntil: 'domcontentloaded' });
      await autosavePage.waitForFunction(() => document.body.dataset.ready === 'true' && window.__zen?.ready === true, null, { timeout: 20000 });
      await autosavePage.waitForTimeout(250);
      const autoInfo = await autosavePage.evaluate(() => ({
        objects: window.__zen.getObjects().map((o) => o.type),
        lighting: window.__zen.getLighting(),
        name: window.__zen.getCurrentName(),
        status: document.getElementById('autosave-status')?.textContent?.trim() ?? '',
      }));
      const autosaveWins =
        autosaveErrors.length === 0 &&
        autoInfo.name === 'Autosave Draft' &&
        autoInfo.lighting === 'moonlit' &&
        autoInfo.objects.length === 1 &&
        autoInfo.objects[0] === 'pine-bonsai' &&
        autoInfo.status === 'Draft restored';
      check(
        'Profile with autosave: autosave draft wins over the built-in starter garden',
        autosaveWins,
        `name "${autoInfo.name}"; lighting ${autoInfo.lighting}; objects ${autoInfo.objects.join(', ')}; status "${autoInfo.status}"; errors ${autosaveErrors.length}`,
      );
      await autosaveContext.close();

      // ── S2 panel overflow: right HUD panel must not clip text at 1280 / 1024 px ──
      const auditRightPanel = () => {
        const panel = document.getElementById('right-panel');
        const pr = panel.getBoundingClientRect();
        const issues = [];
        panel.querySelectorAll('*').forEach((el) => {
          const txt = (el.textContent || '').trim();
          if (!txt || el.children.length > 0) return;
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return;
          const cs = getComputedStyle(el);
          if (el.scrollWidth > el.clientWidth + 1) issues.push(`${el.className || el.id || el.tagName}: scrollWidth ${el.scrollWidth}>${el.clientWidth}`);
          if (cs.textOverflow === 'ellipsis') issues.push(`${el.className || el.id || el.tagName}: ellipsis`);
          if (r.right > pr.right + 1 || r.left < pr.left - 1) issues.push(`${el.className || el.id || el.tagName}: outside panel`);
        });
        const overflowY = getComputedStyle(panel).overflowY;
        if (overflowY !== 'auto' && overflowY !== 'scroll') issues.push(`panel overflow-y ${overflowY}`);
        if (pr.right > window.innerWidth + 1) issues.push(`panel right ${Math.round(pr.right)} > viewport ${window.innerWidth}`);
        return { issues: issues.slice(0, 4), panelW: Math.round(pr.width), overflowY };
      };
      for (const width of [1280, 1024]) {
        const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1 });
        const page = await ctx.newPage();
        const errors = [];
        page.on('console', (msg) => {
          if (msg.type() === 'error') errors.push(msg.text());
        });
        page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
        await page.goto(`${baseUrl}?renderer=webgl&selftest=1`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.body.dataset.ready === 'true' && window.__zen?.ready === true, null, { timeout: 20000 });
        await page.waitForTimeout(200);
        const rakeAudit = await page.evaluate(auditRightPanel);
        await page.evaluate(() => window.__zen.setMode('build'));
        await page.waitForTimeout(200);
        const buildAudit = await page.evaluate(auditRightPanel);
        const allIssues = [...rakeAudit.issues, ...buildAudit.issues];
        check(
          `S2: right HUD panel text never clips/ellipsizes/overflows at ${width} px (rake + build panels)`,
          errors.length === 0 && allIssues.length === 0,
          `panel ${rakeAudit.panelW}px, overflow-y ${rakeAudit.overflowY}; issues ${allIssues.length ? allIssues.join(' | ') : 'none'}; errors ${errors.length}`,
        );
        await ctx.close();
      }

      // ── S3 reset view consistency: first-run boot = DEFAULT_CAMERA; Reset View returns to it ──
      const s3Ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
      const s3Page = await s3Ctx.newPage();
      const s3Errors = [];
      s3Page.on('console', (msg) => {
        if (msg.type() === 'error') s3Errors.push(msg.text());
      });
      s3Page.on('pageerror', (err) => s3Errors.push(`pageerror: ${err.message}`));
      await s3Page.goto(`${baseUrl}?renderer=webgl`, { waitUntil: 'domcontentloaded' });
      await s3Page.waitForFunction(() => document.body.dataset.ready === 'true' && window.__zen?.ready === true, null, { timeout: 20000 });
      await s3Page.waitForTimeout(350);
      const nearCam = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 1e-3);
      const readCam = () =>
        s3Page.evaluate(() => ({
          pos: window.__zen.camera.position.toArray(),
          target: window.__zen.controls.target.toArray(),
          def: window.__zen.getDefaultCamera(),
          active: document.querySelector('#camera-views button.active')?.getAttribute('data-view'),
        }));
      const s3Boot = await readCam();
      check(
        'S3 (a): first-run boot opens on DEFAULT_CAMERA (position + target) with Reset View active',
        s3Errors.length === 0 &&
          !!s3Boot.def &&
          nearCam(s3Boot.pos, s3Boot.def.position) &&
          nearCam(s3Boot.target, s3Boot.def.target) &&
          s3Boot.active === 'reset',
        `pos (${s3Boot.pos.map((v) => v.toFixed(3)).join(', ')}); target (${s3Boot.target.map((v) => v.toFixed(3)).join(', ')}); default (${s3Boot.def?.position?.join(', ')} | ${s3Boot.def?.target?.join(', ')}); active "${s3Boot.active}"`,
      );
      // Move the camera well off-default, then press Reset View and wait past the 980 ms tween.
      await s3Page.evaluate(() => {
        window.__zen.camera.position.set(1.2, 2.4, 3.1);
        window.__zen.controls.target.set(0.3, 0.2, -0.2);
        window.__zen.controls.update();
      });
      await s3Page.waitForTimeout(200);
      const s3Moved = await readCam();
      await s3Page.click('#camera-views button[data-view="reset"]');
      await s3Page.waitForTimeout(1150);
      const s3Reset = await readCam();
      const s3MovedOff =
        !nearCam(s3Moved.pos, s3Moved.def.position) || !nearCam(s3Moved.target, s3Moved.def.target);
      check(
        'S3 (b): move camera off-default -> Reset View returns exactly to DEFAULT_CAMERA (position + target)',
        s3Errors.length === 0 &&
          s3MovedOff &&
          nearCam(s3Reset.pos, s3Reset.def.position) &&
          nearCam(s3Reset.target, s3Reset.def.target) &&
          s3Reset.active === 'reset',
        `moved (${s3Moved.pos.map((v) => v.toFixed(2)).join(', ')}) -> reset (${s3Reset.pos.map((v) => v.toFixed(3)).join(', ')}); target (${s3Reset.target.map((v) => v.toFixed(3)).join(', ')}); active "${s3Reset.active}"; errors ${s3Errors.length}`,
      );
      await s3Ctx.close();

      // ── O2 camera containment: clamped orbit + tray never occluded at 8 compass angles ──
      const o2Ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
      const o2Page = await o2Ctx.newPage();
      const o2Errors = [];
      o2Page.on('console', (msg) => {
        if (msg.type() === 'error') o2Errors.push(msg.text());
      });
      o2Page.on('pageerror', (err) => o2Errors.push(`pageerror: ${err.message}`));
      await o2Page.goto(`${baseUrl}?renderer=webgl&selftest=1`, { waitUntil: 'domcontentloaded' });
      await o2Page.waitForFunction(() => document.body.dataset.ready === 'true' && window.__zen?.ready === true, null, { timeout: 20000 });
      await o2Page.waitForTimeout(400);
      const o2Limits = await o2Page.evaluate(() => {
        const c = window.__zen.controls;
        return {
          maxDistance: c.maxDistance,
          maxPolarAngle: c.maxPolarAngle,
          minDistance: c.minDistance,
          minPolarAngle: c.minPolarAngle,
        };
      });
      check(
        'O2 (a): orbit clamped as a guest in the garden (maxDistance <= 5.8 m, maxPolarAngle <= 1.43 rad)',
        o2Errors.length === 0 && o2Limits.maxDistance <= 5.8001 && o2Limits.maxPolarAngle <= 1.4301 && o2Limits.maxDistance >= 5.0,
        `maxDistance ${o2Limits.maxDistance}; maxPolarAngle ${o2Limits.maxPolarAngle}; minDistance ${o2Limits.minDistance}; minPolar ${o2Limits.minPolarAngle}; errors ${o2Errors.length}`,
      );
      // Pan clamp: shove the orbit target far outside the garden, frames run, expect it clamped back.
      await o2Page.evaluate(() => {
        window.__zen.controls.target.set(6, 2, 6);
        window.__zen.controls.update();
      });
      await o2Page.waitForTimeout(160);
      const o2Pan = await o2Page.evaluate(() => window.__zen.controls.target.toArray().map((v) => Number(v.toFixed(3))));
      check(
        'O2 (b): pan target is clamped to the tray footprint (cannot drag the orbit off the garden)',
        Math.abs(o2Pan[0]) <= 1.701 && o2Pan[1] >= 0.039 && o2Pan[1] <= 0.351 && Math.abs(o2Pan[2]) <= 1.201,
        `target after far pan attempt: (${o2Pan.join(', ')})`,
      );
      // 8 compass azimuths at max zoom-out + lowest allowed polar: the camera must be inside the
      // clamp and no VISIBLE world-pass / world-dressing mesh may block the line of sight to any of
      // 9 tray sand sample points (centre, 4 corners, 4 edge midpoints). Pure in-page segment-triangle
      // ray casts against every visible mesh (Mesh + InstancedMesh) of those two world groups.
      const o2Orbit = await o2Page.evaluate(async () => {
        const { camera, controls, scene } = window.__zen;
        const V = {
          sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
          cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
          dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
        };
        const visible = (o) => {
          let n = o;
          while (n) {
            if (n.visible === false) return false;
            n = n.parent;
          }
          return true;
        };
        const mat4Apply = (m, x, y, z) => {
          const e = m.elements;
          return [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]];
        };
        // Segment O->P vs triangle: returns true if it hits strictly before P.
        const segHitsTri = (O, P, a, b, c) => {
          const D = V.sub(P, O);
          const e1 = V.sub(b, a);
          const e2 = V.sub(c, a);
          const h = V.cross(D, e2);
          const det = V.dot(e1, h);
          if (Math.abs(det) < 1e-9) return false;
          const inv = 1 / det;
          const s = V.sub(O, a);
          const u = inv * V.dot(s, h);
          if (u < -1e-4 || u > 1 + 1e-4) return false;
          const q = V.cross(s, e1);
          const v = inv * V.dot(D, q);
          if (v < -1e-4 || u + v > 1 + 1e-4) return false;
          const t = inv * V.dot(e2, q);
          return t > 0.002 && t < 0.998;
        };
        const collectWorldMeshes = () => {
          const out = [];
          for (const rootName of ['world-pass', 'world-dressing']) {
            const root = scene.getObjectByName(rootName);
            if (!root) continue;
            root.traverse((o) => {
              if (!visible(o)) return;
              if (o.isMesh && o.geometry?.attributes?.position) out.push(o);
            });
          }
          return out;
        };
        const blockedByMesh = (mesh, O, P) => {
          const pos = mesh.geometry.attributes.position;
          const idx = mesh.geometry.index;
          const count = idx ? idx.count : pos.count;
          const instCount = mesh.isInstancedMesh ? mesh.count : 1;
          const local = new Array(pos.count);
          for (let i = 0; i < pos.count; i++) local[i] = [pos.getX(i), pos.getY(i), pos.getZ(i)];
          for (let inst = 0; inst < instCount; inst++) {
            const mat = mesh.matrixWorld.clone();
            if (mesh.isInstancedMesh) {
              const im = mesh.instanceMatrix.array;
              const off = inst * 16;
              const m = { elements: Array.from(im.slice(off, off + 16)) };
              // matrixWorld * instanceMatrix
              const mul = () => {
                const a = mesh.matrixWorld.elements;
                const b = m.elements;
                const r = new Array(16);
                for (let col = 0; col < 4; col++) {
                  for (let row = 0; row < 4; row++) {
                    r[col * 4 + row] = a[0 * 4 + row] * b[col * 4 + 0] + a[1 * 4 + row] * b[col * 4 + 1] + a[2 * 4 + row] * b[col * 4 + 2] + a[3 * 4 + row] * b[col * 4 + 3];
                  }
                }
                return { elements: r };
              };
              mat.elements = mul().elements;
            }
            for (let i = 0; i < count; i += 3) {
              const i0 = idx ? idx.getX(i) : i;
              const i1 = idx ? idx.getX(i + 1) : i + 1;
              const i2 = idx ? idx.getX(i + 2) : i + 2;
              const a = mat4Apply(mat, ...local[i0]);
              const b = mat4Apply(mat, ...local[i1]);
              const c = mat4Apply(mat, ...local[i2]);
              if (segHitsTri(O, P, a, b, c)) return true;
            }
          }
          return false;
        };
        const trayPoints = [
          [0, 0.09, 0],
          [-1.45, 0.09, -0.95],
          [1.45, 0.09, -0.95],
          [-1.45, 0.09, 0.95],
          [1.45, 0.09, 0.95],
          [-1.45, 0.09, 0],
          [1.45, 0.09, 0],
          [0, 0.09, -0.95],
          [0, 0.09, 0.95],
        ];
        const d = controls.maxDistance;
        const polar = controls.maxPolarAngle;
        const tx = 0,
          ty = 0.08,
          tz = 0.02;
        const rows = [];
        for (const azDeg of [0, 45, 90, 135, 180, 225, 270, 315]) {
          const az = (azDeg * Math.PI) / 180;
          camera.position.set(tx + d * Math.sin(polar) * Math.sin(az), ty + d * Math.cos(polar), tz + d * Math.sin(polar) * Math.cos(az));
          controls.target.set(tx, ty, tz);
          controls.update();
          await new Promise((r) => setTimeout(r, 140));
          camera.updateMatrixWorld(true);
          scene.updateMatrixWorld(true);
          const O = camera.position.toArray();
          const meshes = collectWorldMeshes();
          const blocked = [];
          for (const p of trayPoints) {
            for (const m of meshes) {
              if (blockedByMesh(m, O, p)) {
                const chain = [];
                let nn = m;
                while (nn) {
                  if (nn.name) chain.push(nn.name);
                  nn = nn.parent;
                }
                blocked.push({ pt: p, mesh: chain.length ? chain.join(' < ') : m.type });
                break;
              }
            }
          }
          const hidden = [];
          scene.traverse((o) => {
            if (o.name && ['back-wall', 'right-wall', 'wall-coping', 'wall-posts', 'hedges', 'hedge-sprigs', 'conifers', 'hero-tree'].includes(o.name) && !o.visible) hidden.push(o.name);
          });
          const hiddenCount = hidden.length;
          rows.push({
            azDeg,
            pos: camera.position.toArray().map((v) => Number(v.toFixed(3))),
            dist: Number(camera.position.distanceTo(controls.target).toFixed(3)),
            polar: Number(controls.getPolarAngle().toFixed(3)),
            hiddenCount,
            hidden,
            blocked: blocked.slice(0, 3),
            blockedCount: blocked.length,
            meshCount: meshes.length,
          });
        }
        return rows;
      });
      const o2BadDist = o2Orbit.filter((r) => r.dist > 5.8005 || Math.abs(r.polar - 1.43) > 0.01);
      check(
        'O2 (c): 8 compass angles at max zoom-out respect the distance + polar clamp',
        o2Errors.length === 0 && o2BadDist.length === 0 && o2Orbit.length === 8,
        o2Orbit.map((r) => `az${r.azDeg}: d ${r.dist} polar ${r.polar}`).join(' | '),
      );
      check(
        'O2 (d): tray sand is never occluded by visible world geometry at any of the 8 compass angles at max zoom-out',
        o2Orbit.every((r) => r.blockedCount === 0),
        o2Orbit.map((r) => `az${r.azDeg}: blocked ${r.blockedCount}/${r.meshCount} meshes hidden ${r.hiddenCount}${r.blocked.length ? ' [' + r.blocked.map((b) => `${b.mesh}@${b.pt.join(',')}`).join(';') + ']' : ''}`).join(' | '),
      );
      // O3 iter3: hedges (cutout-leaf canopy texture + alpha-cutout sprig silhouette cards),
      // crossed alpha-cutout sprite-card conifers, and textured hero blossom canopy. All
      // albedos are 512x512 sRGB canvases derived from CC0 Leaf001; normals are Leaf001 linear.
      const o3Flora = await o2Page.evaluate(() => {
        const scene = window.__zen.scene;
        const pass = scene.getObjectByName('world-pass');
        const hedges = scene.getObjectByName('hedges');
        const sprigs = scene.getObjectByName('hedge-sprigs');
        const conifers = scene.getObjectByName('conifers');
        const heroBlossom = scene.getObjectByName('hero-blossom-a');
        const describe = (mesh) => {
          if (!mesh) return null;
          const mat = mesh.material;
          const img = mat?.map?.image ?? null;
          const nimg = mat?.normalMap?.image ?? null;
          const pos = mesh.geometry?.attributes?.position;
          mesh.geometry?.computeBoundingBox?.();
          const bb = mesh.geometry?.boundingBox;
          return {
            isMesh: !!mesh.isMesh,
            verts: pos ? pos.count : 0,
            hasMap: !!mat?.map,
            hasNormalMap: !!mat?.normalMap,
            mapSrc: img ? String(img.currentSrc || img.src || '') : '',
            normalSrc: nimg ? String(nimg.currentSrc || nimg.src || '') : '',
            mapIsCanvas: img ? img.tagName === 'CANVAS' : false,
            mapSize: img ? [img.width, img.height] : null,
            mapSrgb: mat?.map?.colorSpace === 'srgb',
            normalIsSrgb: mat?.normalMap?.colorSpace === 'srgb',
            mapRepeat: mat?.map ? [mat.map.repeat.x, mat.map.repeat.y] : null,
            alphaTest: mat?.alphaTest ?? 0,
            doubleSide: mat?.side === 2,
            color: mat?.color ? [mat.color.r, mat.color.g, mat.color.b] : null,
            bbox: bb ? { x: bb.max.x - bb.min.x, y: bb.max.y - bb.min.y, z: bb.max.z - bb.min.z, minY: bb.min.y } : null,
          };
        };
        return {
          lighting: scene.userData.lighting,
          info: window.__zen.getAtmosphere?.().worldPass ?? null,
          hedges: describe(hedges),
          sprigs: describe(sprigs),
          conifers: describe(conifers),
          heroBlossom: describe(heroBlossom),
          passChildren: pass ? pass.children.length : 0,
        };
      });
      const canvas512Srgb = (m) => !!m?.mapIsCanvas && m?.mapSize?.[0] === 512 && m?.mapSize?.[1] === 512 && !!m?.mapSrgb;
      const leafNormalLinear = (m) => /leaf001_normal/i.test(m?.normalSrc || '') && !m?.normalIsSrgb;
      const cutoutCard = (m) => (m?.alphaTest ?? 0) >= 0.3 && !!m?.doubleSide;
      const o3Checks = {
        merged: o3Flora.hedges?.isMesh && o3Flora.sprigs?.isMesh && o3Flora.conifers?.isMesh && o3Flora.heroBlossom?.isMesh,
        textured: !!o3Flora.hedges?.hasMap && !!o3Flora.hedges?.hasNormalMap && !!o3Flora.sprigs?.hasMap && !!o3Flora.sprigs?.hasNormalMap && !!o3Flora.conifers?.hasMap && !!o3Flora.conifers?.hasNormalMap && !!o3Flora.heroBlossom?.hasMap && !!o3Flora.heroBlossom?.hasNormalMap,
        canopyAlbedo: canvas512Srgb(o3Flora.hedges) && canvas512Srgb(o3Flora.conifers) && canvas512Srgb(o3Flora.sprigs) && canvas512Srgb(o3Flora.heroBlossom),
        leafNormal: leafNormalLinear(o3Flora.hedges) && leafNormalLinear(o3Flora.sprigs) && leafNormalLinear(o3Flora.conifers) && leafNormalLinear(o3Flora.heroBlossom),
        tiled: (o3Flora.hedges?.mapRepeat?.[0] ?? 0) > 1,
        // Conifers + hedge sprigs are alpha-cutout DoubleSide card meshes (not solid cones).
        sprigAndConiferCards: cutoutCard(o3Flora.sprigs) && cutoutCard(o3Flora.conifers),
        heroBlossomTreated: canvas512Srgb(o3Flora.heroBlossom) && leafNormalLinear(o3Flora.heroBlossom),
        floraCount: o3Flora.info?.floraCount === 11,
        noPureWhite: (o3Flora.hedges?.color || []).every((v) => v < 0.995) && (o3Flora.conifers?.color || []).every((v) => v < 0.995) && (o3Flora.sprigs?.color || []).every((v) => v < 0.995),
        // Irregular silhouettes stay in the real-world envelope: hedges ~2.2-3.2 m wide, <= ~2.1 m tall;
        // conifers ~4.4 m tall (max spec), bases near ground.
        hedgeSize: (o3Flora.hedges?.bbox?.y ?? 0) >= 1.1 && (o3Flora.hedges?.bbox?.y ?? 0) <= 2.3,
        coniferHeight: Math.abs((o3Flora.conifers?.bbox?.y ?? 0) - 4.4) <= 0.35,
        vertexBudget: (o3Flora.hedges?.verts ?? 0) < 4000 && (o3Flora.sprigs?.verts ?? 0) < 4000 && (o3Flora.conifers?.verts ?? 0) < 4000,
      };
      check(
        'O3: hedges (cutout-leaf canopy + alpha sprig silhouette cards), alpha-cutout sprite-card conifers and textured hero blossom canopy use 512 Leaf001-derived canvases + Leaf001 linear normals, off-white tint (no pure white), floraCount 11',
        o2Errors.length === 0 && Object.values(o3Checks).every(Boolean),
        `failed [${Object.entries(o3Checks).filter(([, v]) => !v).map(([k]) => k).join(', ')}] | hedges ${JSON.stringify(o3Flora.hedges)} | sprigs ${JSON.stringify(o3Flora.sprigs)} | conifers ${JSON.stringify(o3Flora.conifers)} | blossom ${JSON.stringify(o3Flora.heroBlossom)} | info ${JSON.stringify(o3Flora.info)}`,
      );
      await o2Ctx.close();

      // ── S4 touch input at phone viewport 390x844 ──
      const s4Ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        hasTouch: true,
        isMobile: true,
      });
      const s4Page = await s4Ctx.newPage();
      const s4Errors = [];
      s4Page.on('console', (msg) => {
        if (msg.type() === 'error') s4Errors.push(msg.text());
      });
      s4Page.on('pageerror', (err) => s4Errors.push(`pageerror: ${err.message}`));
      await s4Page.goto(`${baseUrl}?renderer=webgl&selftest=1`, { waitUntil: 'domcontentloaded' });
      await s4Page.waitForFunction(() => document.body.dataset.ready === 'true' && window.__zen?.ready === true, null, { timeout: 20000 });
      await s4Page.waitForTimeout(400);
      const s4Center = await s4Page.evaluate(() => window.__zen.worldToScreen(0, 0.09, 0));
      const s4Layout = await s4Page.evaluate((c) => {
        const dock = document.getElementById('mobile-dock');
        const lp = document.getElementById('left-panel');
        const rp = document.getElementById('right-panel');
        const hint = document.getElementById('hint-bar');
        const at = document.elementFromPoint(c.x, c.y);
        return {
          dock: getComputedStyle(dock).display,
          left: getComputedStyle(lp).display,
          right: getComputedStyle(rp).display,
          hintDisplay: getComputedStyle(hint).display,
          hintText: hint.textContent?.trim() ?? '',
          atCenter: at?.id ?? at?.className ?? at?.tagName ?? '',
        };
      }, s4Center);
      await s4Page.tap('#mobile-tools-btn');
      await s4Page.waitForTimeout(120);
      const s4ToolsOpen = await s4Page.evaluate(() => ({
        leftClass: document.getElementById('left-panel').className,
        display: getComputedStyle(document.getElementById('left-panel')).display,
      }));
      await s4Page.tap('#mobile-garden-btn');
      await s4Page.waitForTimeout(120);
      const s4GardenOpen = await s4Page.evaluate(() => ({
        leftClass: document.getElementById('left-panel').className,
        rightClass: document.getElementById('right-panel').className,
        rightDisplay: getComputedStyle(document.getElementById('right-panel')).display,
      }));
      await s4Page.tap('#mobile-garden-btn');
      await s4Page.waitForTimeout(120);
      const s4Closed = await s4Page.evaluate(() => ({
        rightClass: document.getElementById('right-panel').className,
        rightDisplay: getComputedStyle(document.getElementById('right-panel')).display,
      }));
      check(
        'S4 (a): phone 390x844 layout makes tray centre touchable (panels collapsed to dock; dock opens/closes tools + garden sheets; touch hint visible)',
        s4Errors.length === 0 &&
          s4Layout.dock === 'flex' &&
          s4Layout.left === 'none' &&
          s4Layout.right === 'none' &&
          s4Layout.atCenter === 'scene-canvas' &&
          s4Layout.hintDisplay !== 'none' &&
          s4Layout.hintText.includes('Two fingers') &&
          s4ToolsOpen.leftClass.includes('mobile-open') &&
          s4ToolsOpen.display !== 'none' &&
          s4GardenOpen.rightClass.includes('mobile-open') &&
          !s4GardenOpen.leftClass.includes('mobile-open') &&
          s4GardenOpen.rightDisplay !== 'none' &&
          !s4Closed.rightClass.includes('mobile-open') &&
          s4Closed.rightDisplay === 'none',
        `dock ${s4Layout.dock}; panels ${s4Layout.left}/${s4Layout.right}; atCenter ${s4Layout.atCenter}; hint "${s4Layout.hintText.slice(0, 32)}…"; tools open ${s4ToolsOpen.display}; garden open ${s4GardenOpen.rightDisplay}; closed ${s4Closed.rightDisplay}; errors ${s4Errors.length}`,
      );

      // O1: phone Garden/Object Library sheet must be ONE clean scrolling layer:
      // no backdrop-filter on the scroller, near-opaque background, no transform animation,
      // and no nested scroll container (iOS Safari ghosting fix).
      await s4Page.tap('#mode-build');
      await s4Page.waitForTimeout(180);
      await s4Page.tap('#mobile-garden-btn');
      await s4Page.waitForTimeout(220);
      const o1Sheet = await s4Page.evaluate(() => {
        const panel = document.getElementById('right-panel');
        const cs = getComputedStyle(panel);
        const lib = document.getElementById('object-library');
        const nested = [];
        panel.querySelectorAll('*').forEach((el) => {
          const s = getComputedStyle(el);
          if (/(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 2) nested.push(el.id || el.className || el.tagName);
        });
        const bg = cs.backgroundColor.match(/rgba?\(([^)]+)\)/);
        const parts = bg ? bg[1].split(',').map((v) => parseFloat(v)) : [];
        const bgAlpha = parts.length === 4 ? parts[3] : 1;
        panel.scrollTop = 99999;
        const scrolled = panel.scrollTop;
        return {
          display: cs.display,
          backdrop: cs.backdropFilter,
          webkitBackdrop: cs.webkitBackdropFilter,
          bgAlpha,
          animation: cs.animationName,
          overflowY: cs.overflowY,
          scrollHeight: panel.scrollHeight,
          clientHeight: panel.clientHeight,
          scrolled: Math.round(scrolled),
          nested: nested.filter((n) => n !== 'gallery-grid'),
          libOverflow: getComputedStyle(lib).overflowY,
          cards: lib.querySelectorAll('.lib-card').length,
        };
      });
      check(
        'O1 (a): phone Garden/Object Library sheet scrolls as ONE layer (no backdrop-filter on scroller, near-opaque bg, no transform animation, no nested scroll)',
        s4Errors.length === 0 &&
          o1Sheet.display === 'flex' &&
          o1Sheet.backdrop === 'none' &&
          (o1Sheet.webkitBackdrop === 'none' || o1Sheet.webkitBackdrop === undefined) &&
          o1Sheet.bgAlpha >= 0.9 &&
          o1Sheet.animation === 'none' &&
          o1Sheet.overflowY === 'auto' &&
          o1Sheet.libOverflow === 'visible' &&
          o1Sheet.cards === 17 &&
          o1Sheet.nested.length === 0,
        `display ${o1Sheet.display}; backdrop ${o1Sheet.backdrop}/${o1Sheet.webkitBackdrop}; bgAlpha ${o1Sheet.bgAlpha}; animation ${o1Sheet.animation}; overflow ${o1Sheet.overflowY}; lib ${o1Sheet.libOverflow} (${o1Sheet.cards} cards); nested ${o1Sheet.nested.length}; errors ${s4Errors.length}`,
      );
      check(
        'O1 (b): phone sheet scrolls its full Object Library list in one scroller',
        o1Sheet.scrollHeight > o1Sheet.clientHeight && o1Sheet.scrolled > 100,
        `scrollHeight ${o1Sheet.scrollHeight}px, clientHeight ${o1Sheet.clientHeight}px, scrolled ${o1Sheet.scrolled}px`,
      );
      await s4Page.tap('#mobile-garden-btn');
      await s4Page.tap('#mode-rake');
      await s4Page.waitForTimeout(180);

      const s4Cdp = await s4Ctx.newCDPSession(s4Page);
      const camDist = (pos, target) => Math.hypot(pos[0] - target[0], pos[1] - target[1], pos[2] - target[2]);
      // One-finger touch drag on sand: rakes; camera must not orbit.
      const s4PreRake = await s4Page.evaluate(() => ({
        checksum: window.__zen.sand.checksum(),
        cam: window.__zen.camera.position.toArray(),
        target: window.__zen.controls.target.toArray(),
        canUndo: window.__zen.sand.canUndo,
      }));
      await s4Cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: s4Center.x, y: s4Center.y, id: 1 }] });
      for (let i = 1; i <= 10; i++) {
        await s4Cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: s4Center.x + i * 8, y: s4Center.y + i * 3, id: 1 }],
        });
        await s4Page.waitForTimeout(20);
      }
      await s4Cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await s4Page.waitForTimeout(260);
      const s4PostRake = await s4Page.evaluate(() => ({
        checksum: window.__zen.sand.checksum(),
        cam: window.__zen.camera.position.toArray(),
        target: window.__zen.controls.target.toArray(),
        canUndo: window.__zen.sand.canUndo,
      }));
      check(
        'S4 (b): one-finger touch drag on sand at 390x844 rakes (heightfield changes, undo available) without orbiting the camera',
        s4Errors.length === 0 &&
          s4PostRake.checksum !== s4PreRake.checksum &&
          s4PostRake.canUndo === true &&
          camDist(s4PostRake.cam, s4PostRake.target) === camDist(s4PreRake.cam, s4PreRake.target),
        `checksum ${s4PreRake.checksum} -> ${s4PostRake.checksum}; undo ${s4PreRake.canUndo} -> ${s4PostRake.canUndo}; camera move Δ ${Math.abs(camDist(s4PostRake.cam, s4PostRake.target) - camDist(s4PreRake.cam, s4PreRake.target)).toFixed(5)} m; errors ${s4Errors.length}`,
      );

      // Two-finger pinch + twist over the sand: camera zooms/orbits, sand checksum unchanged.
      const s4PrePinch = await s4Page.evaluate(() => ({
        checksum: window.__zen.sand.checksum(),
        cam: window.__zen.camera.position.toArray(),
        target: window.__zen.controls.target.toArray(),
      }));
      await s4Cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [
          { x: s4Center.x - 40, y: s4Center.y - 20, id: 1 },
          { x: s4Center.x + 40, y: s4Center.y + 20, id: 2 },
        ],
      });
      await s4Page.waitForTimeout(30);
      for (let i = 1; i <= 8; i++) {
        await s4Cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [
            { x: s4Center.x - 40 - i * 4, y: s4Center.y - 20 - i * 2, id: 1 },
            { x: s4Center.x + 40 + i * 4, y: s4Center.y + 20 + i * 2, id: 2 },
          ],
        });
        await s4Page.waitForTimeout(25);
      }
      await s4Cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await s4Page.waitForTimeout(1300);
      const s4PostPinch = await s4Page.evaluate(() => ({
        checksum: window.__zen.sand.checksum(),
        cam: window.__zen.camera.position.toArray(),
        target: window.__zen.controls.target.toArray(),
      }));
      const distBefore = camDist(s4PrePinch.cam, s4PrePinch.target);
      const distAfter = camDist(s4PostPinch.cam, s4PostPinch.target);
      check(
        'S4 (c): two-finger pinch/twist over the sand orbits & zooms the camera while leaving the sand unchanged (no accidental rake)',
        s4Errors.length === 0 &&
          s4PostPinch.checksum === s4PrePinch.checksum &&
          Math.abs(distAfter - distBefore) > 0.15 &&
          camDist(s4PostPinch.cam, s4PrePinch.cam) > 0.15,
        `distance ${distBefore.toFixed(3)} -> ${distAfter.toFixed(3)} m; camera Δ ${camDist(s4PostPinch.cam, s4PrePinch.cam).toFixed(3)} m; sand ${s4PrePinch.checksum === s4PostPinch.checksum ? 'unchanged' : 'CHANGED'}; errors ${s4Errors.length}`,
      );

      // After the multi-touch cancel, a fresh one-finger rake must still work and undo must restore it.
      const s4PreAgain = await s4Page.evaluate(() => window.__zen.sand.checksum());
      await s4Cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: s4Center.x - 30, y: s4Center.y + 10, id: 1 }] });
      for (let i = 1; i <= 8; i++) {
        await s4Cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: s4Center.x - 30 + i * 6, y: s4Center.y + 10 + i * 2, id: 1 }],
        });
        await s4Page.waitForTimeout(20);
      }
      await s4Cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await s4Page.waitForTimeout(250);
      const s4AfterAgain = await s4Page.evaluate(() => window.__zen.sand.checksum());
      const s4Undone = await s4Page.evaluate(() => {
        const ok = window.__zen.sand.undo();
        return { ok, checksum: window.__zen.sand.checksum() };
      });
      check(
        'S4 (d): after a two-finger gesture, one-finger raking still works and undo restores the sand',
        s4Errors.length === 0 && s4AfterAgain !== s4PreAgain && s4Undone.ok === true && s4Undone.checksum === s4PreAgain,
        `checksum ${s4PreAgain} -> ${s4AfterAgain} -> undo ${s4Undone.checksum} (ok ${s4Undone.ok}); errors ${s4Errors.length}`,
      );
      await s4Ctx.close();
    }

    // ── further phases get appended below as the app grows ──────────────
    await webgl.context.close();
  } finally {
    await browser.close();
    await new Promise((resolve) => server.httpServer.close(resolve));
  }

  const counted = results.filter((r) => !r.skipped);
  const passed = counted.filter((r) => r.ok).length;
  if (skipped > 0) {
    console.log(`\n${passed}/${counted.length} checks passed (${skipped} skipped, 0 failed).`);
    if (failures > 0) console.error(`${failures} check(s) failed.`);
  } else {
    console.log(`\n${passed}/${results.length} checks passed.`);
    if (failures > 0) console.error(`${failures} check(s) failed.`);
  }
  if (failures > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('\nSelftest crashed:', err);
  process.exit(1);
});
