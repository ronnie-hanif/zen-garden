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

function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failures++;
  const mark = ok ? 'PASS' : 'FAIL';
  console.log(`  [${mark}] ${name}${detail ? ` — ${detail}` : ''}`);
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

  const launchArgs = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--use-angle=d3d11'];
  const browser = await chromium.launch({ headless: true, executablePath, args: launchArgs });
  const consoles = [];
  try {
    // ── 1. Load on WebGPU + forced-WebGL ────────────────────────────────
    section('Boot — WebGPU and forced WebGL');
    let webgpuOk = false;
    {
      const { context, page, errors, info } = await openPage(browser, baseUrl, 'selftest=1');
      webgpuOk = info.kind === 'webgpu';
      console.log(`  (auto renderer selected: "${info.renderer}", kind=${info.kind})`);
      check('WebGPU: HTTP 200 and page ready', info.ready === true);
      check('WebGPU: loaded with WebGPURenderer (no fallback)', webgpuOk, `"${info.renderer}"`);
      check('WebGPU: canvas has a non-zero backing store', info.canvasW > 0 && info.canvasH > 0, `${info.canvasW}x${info.canvasH}`);
      check('WebGPU: no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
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

      // Mound: raises a smooth positive hill.
      await page.keyboard.press('5');
      const flatBeforeMound = await sandSnapshot();
      await dragWorld([0.25, 0.09, 0.1], [0.52, 0.09, 0.16], 12);
      const moundSnap = await sandSnapshot();
      const moundInfo = await page.evaluate(() => ({ center: window.__zen.sand.getHeight(0.38, 0.13) - 0.09, edge: window.__zen.sand.getHeight(0.66, 0.13) - 0.09 }));
      check(
        'Mound raises a smooth positive hill in the heightfield',
        moundSnap.serial !== flatBeforeMound.serial && moundSnap.undo === flatBeforeMound.undo + 1 && moundSnap.max > 0.006 && moundInfo.center > 0.006 && Math.abs(moundInfo.edge) < 0.003,
        `peak +${(moundSnap.max * 1000).toFixed(2)} mm, centre +${(moundInfo.center * 1000).toFixed(2)} mm`,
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

      // Sand depression under an object footprint (same basin stamp Build Mode uses on placement/move).
      const depBefore = await sandSnapshot();
      const depCenterBefore = await page.evaluate(() => window.__zen.sand.getHeight(0.1, 0.25));
      await page.evaluate(() => window.__zen.pressSand(0.1, 0.25, 0.16, 1));
      await page.waitForTimeout(120);
      const depAfter = await sandSnapshot();
      const depProbe = await page.evaluate(() => {
        const s = window.__zen.sand;
        const y = (x, z) => s.getHeight(x, z) - 0.09;
        const rimRadius = (0.16 * 1.42 + 0.018) * 0.88;
        return { centerRel: y(0.1, 0.25), rimRel: y(0.1, 0.25 + rimRadius) };
      });
      check(
        'Object footprint stamp presses a visible depression with a displaced rim',
        depAfter.serial !== depBefore.serial && depAfter.undo === depBefore.undo + 1 && depProbe.centerRel < depCenterBefore - 0.09 - 0.004 && depProbe.rimRel > 0.001,
        `centre ${(depProbe.centerRel * 1000).toFixed(2)} mm, rim +${(depProbe.rimRel * 1000).toFixed(2)} mm`,
      );
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(120);
    }

    // ── further phases get appended below as the app grows ──────────────
    await webgl.context.close();
  } finally {
    await browser.close();
    await new Promise((resolve) => server.httpServer.close(resolve));
  }

  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} checks passed.`);
  if (failures > 0) {
    console.error(`${failures} check(s) failed.`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('\nSelftest crashed:', err);
  process.exit(1);
});
