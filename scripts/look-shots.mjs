#!/usr/bin/env node
/**
 * Look Pass screenshot harness (production dist/ output).
 *
 * Captures per-loop evidence from the production build:
 *   - hero Top-Down (HUD + clean 3D)
 *   - hero Low Angle (HUD + clean 3D)
 *   - 0.3 m material close-ups: rock + moss, moss patch, sand/rake
 *
 * Usage: ZEN_LOOP=L1 ZEN_LIGHTING=noon node scripts/look-shots.mjs
 */
import { preview } from 'vite';
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = 4183;
const LABEL = process.env.ZEN_LOOP || 'look';
const LIGHTING = process.env.ZEN_LIGHTING || 'noon';
const OUT = path.join(ROOT, 'screenshots');
fs.mkdirSync(OUT, { recursive: true });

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
    for (const d of fs.readdirSync(agentBrowsers).filter((x) => x.startsWith('chrome-')).sort().reverse()) {
      candidates.push(path.join(agentBrowsers, d, 'chrome.exe'));
    }
  }
  candidates.push('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe');
  for (const c of candidates) if (c && fs.existsSync(c)) return c;
  throw new Error('No Chromium browser found');
}

function heroScene() {
  const s = window.__zen.sand;
  s.clearHistory();
  s.reset();
  s.clearHistory();
  window.__zen.setMode('rake');
  s.beginStroke();
  for (const z of [-0.82, -0.54, -0.26, 0.02]) {
    for (let x = 0.0; x <= 0.68; x += 0.016) {
      s.applyBrush(x, z, { radius: 0.186, depth: 0.006, tines: 9, spacing: 0.034, angle: 0, mode: 'groove' });
    }
  }
  for (const z of [0.66, 0.85]) {
    for (let x = 0.28; x <= 1.18; x += 0.015) {
      s.applyBrush(x, z, { radius: 0.142, depth: 0.0056, tines: 7, spacing: 0.032, angle: 0, mode: 'groove' });
    }
  }
  s.endStroke();
  s.applyBrush(-0.98, -0.2, { radius: 0.58, depth: 0.0064, spacing: 0.034, mode: 'groove', pattern: 'rings' });
  s.applyBrush(-0.05, 0.73, { radius: 0.215, depth: 0.0066, spacing: 0.028, mode: 'groove', pattern: 'spiral' });
  s.applyBrush(-0.18, -0.69, { radius: 0.255, depth: 0.0058, spacing: 0.034, mode: 'groove', pattern: 'wave', angle: 0.24 });
  s.applyBrush(1.0, 0.02, { radius: 0.38, depth: 0.0052, spacing: 0.029, mode: 'groove', pattern: 'rings' });
  s.applyBrush(1.0, 0.02, { radius: 0.17, depth: 0.0048, spacing: 0.029, mode: 'groove', pattern: 'rings' });
  s.endStroke();
  s.clearHistory();

  window.__zen.setMode('build');
  const plan = [
    ['rock-round-large', -0.98, -0.2, 0.5],
    ['moss-patch', -0.98, -0.2, 0.2],
    ['rock-flat-medium', -0.5, -0.55, -0.4],
    ['moss-patch', -0.52, -0.56, 1.3],
    ['rock-flat-small', -1.24, 0.28, 0.6],
    ['moss-twin', -1.24, 0.28, 0.0],
    ['pine-bonsai', 0.38, -0.5, 0.35],
    ['stone-lantern', 0.98, -0.55, 0.25],
    ['water-basin', 1.0, 0.02, 0.0],
    ['arched-bridge', 0.36, 0.42, 0.0],
    ['stepping-stones', -0.62, 0.5, 0.15],
  ];
  const report = [];
  for (const [type, x, z, rot] of plan) {
    const placed = window.__zen.placeObject(type, x, z, rot);
    report.push({ type, ok: !!placed });
  }
  window.__zen.selectObject(null);
  window.__zen.armObject(null);
  window.__zen.setView('reset');
  return report;
}

const server = await preview({ root: ROOT, logLevel: 'silent', preview: { port: PORT, strictPort: true, host: '127.0.0.1' } });
const browser = await chromium.launch({
  headless: true,
  executablePath: findChrome(),
  args: ['--ignore-gpu-blocklist', '--use-angle=d3d11'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`http://127.0.0.1:${PORT}/?renderer=webgl`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__zen?.ready === true, null, { timeout: 20000 });
await page.waitForTimeout(350);

const hero = await page.evaluate(heroScene);
const placedCount = hero.filter((r) => r.ok).length;
console.log(`Hero garden: ${placedCount}/${hero.length} placed`);

await page.click(`#lighting-presets .light-card[data-lighting="${LIGHTING}"]`);
await page.waitForTimeout(300);

const files = [];
const resizeCam = async (px, py, pz, tx, ty, tz) => {
  await page.evaluate(([a, b, c, d, e, f]) => {
    window.__zen.camera.position.set(a, b, c);
    window.__zen.controls.target.set(d, e, f);
    window.__zen.controls.update();
  }, [px, py, pz, tx, ty, tz]);
  await page.waitForTimeout(450);
};

const shootHero = async (view) => {
  await page.click(`#camera-views button[data-view="${view}"]`);
  await page.waitForTimeout(1250);
  const fps = await page.evaluate(() => Number(window.__zen.fps.toFixed(1)));
  const full = path.join(OUT, `look-${LABEL}-${LIGHTING}-${view}.png`);
  await page.screenshot({ path: full });
  files.push(path.basename(full));
  const cleanFile = path.join(OUT, `look-${LABEL}-${LIGHTING}-${view}-clean.png`);
  const style = await page.addStyleTag({ content: '.topbar,.panel,.hint-bar,.toast,.loading{display:none!important}' });
  await page.waitForTimeout(180);
  await page.screenshot({ path: cleanFile });
  await page.evaluate((el) => el.remove(), style);
  await page.waitForTimeout(120);
  files.push(path.basename(cleanFile));
  return fps;
};
const topFps = await shootHero('top');
const lowFps = await shootHero('low');

const closeups = [
  ['closeup-rock', [-0.52, 0.36, 0.08, -0.98, 0.18, -0.20]],
  ['closeup-moss', [-0.30, 0.24, -0.34, -0.50, 0.12, -0.55]],
  ['closeup-sand', [0.42, 0.32, 0.22, 0.30, 0.09, 0.0]],
  ['closeup-branch', [2.35, 1.9, 0.55, 1.55, 1.5, -0.5]],
];
for (const [name, cam] of closeups) {
  await resizeCam(...cam);
  const cleanFile = path.join(OUT, `look-${LABEL}-${LIGHTING}-${name}.png`);
  const style = await page.addStyleTag({ content: '.topbar,.panel,.hint-bar,.toast,.loading{display:none!important}' });
  await page.waitForTimeout(180);
  await page.screenshot({ path: cleanFile });
  await page.evaluate((el) => el.remove(), style);
  await page.waitForTimeout(120);
  files.push(path.basename(cleanFile));
}

console.log(JSON.stringify({ label: LABEL, lighting: LIGHTING, heroPlaced: placedCount, topFps, lowFps, files, errors }));
await browser.close();
await new Promise((resolve) => server.httpServer.close(resolve));
