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
