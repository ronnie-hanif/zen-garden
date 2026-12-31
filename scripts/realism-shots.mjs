#!/usr/bin/env node
/**
 * Realism screenshot harness (Phase 5 evidence).
 *
 * Serves dist/ on a private port, builds the curated hero garden from sand
 * stamps + the real object library, switches lighting via the HUD, then saves
 * Top-Down and Low Angle screenshots (with HUD and clean 3D-only crops) to
 * screenshots/<loop>-*.png.
 *
 * Usage: node scripts/realism-shots.mjs   (env: ZEN_LOOP=loop1, ZEN_LIGHTING=golden)
 */
import { preview } from 'vite';
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = 4180;
const LABEL = process.env.ZEN_LOOP || 'baseline';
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
  candidates.push('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe');
  for (const c of candidates) if (c && fs.existsSync(c)) return c;
  throw new Error('No Chromium browser found');
}

function heroScene() {
  const s = window.__zen.sand;
  s.clearHistory();
  s.reset();
  s.clearHistory();
  const q = window.__zen.setMode('rake');
  void q;
  // 1) Centre: four broad wooden-rake passes flowing behind the bridge and pine.
  s.beginStroke();
  for (const z of [-0.82, -0.54, -0.26, 0.02]) {
    for (let x = 0.0; x <= 0.68; x += 0.016) {
      s.applyBrush(x, z, { radius: 0.186, depth: 0.006, tines: 9, spacing: 0.034, angle: 0, mode: 'groove' });
    }
  }
  // 2) Front-right: three smaller rake passes framing the front edge.
  for (const z of [0.66, 0.85]) {
    for (let x = 0.28; x <= 1.18; x += 0.015) {
      s.applyBrush(x, z, { radius: 0.142, depth: 0.0056, tines: 7, spacing: 0.032, angle: 0, mode: 'groove' });
    }
  }
  s.endStroke();
  // 3) Large concentric rings around the big boulder (top-left).
  s.applyBrush(-0.98, -0.2, { radius: 0.58, depth: 0.0064, spacing: 0.034, mode: 'groove', pattern: 'rings' });
  // 4) Spiral medallion at front-left-centre.
  s.applyBrush(-0.05, 0.73, { radius: 0.215, depth: 0.0066, spacing: 0.028, mode: 'groove', pattern: 'spiral' });
  // 5) Wave medallion behind-left of centre.
  s.applyBrush(-0.18, -0.69, { radius: 0.255, depth: 0.0058, spacing: 0.034, mode: 'groove', pattern: 'wave', angle: 0.24 });
  // 6) Water-ripple rings around the basin.
  s.applyBrush(1.0, 0.02, { radius: 0.38, depth: 0.0052, spacing: 0.029, mode: 'groove', pattern: 'rings' });
  s.applyBrush(1.0, 0.02, { radius: 0.17, depth: 0.0048, spacing: 0.029, mode: 'groove', pattern: 'rings' });
  s.endStroke();
  s.clearHistory();

  // Build mode + curated objects (placements verified by canPlaceAt; moss sits under rocks).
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
    report.push({ type, ok: !!placed, x, z });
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

const report = await page.evaluate(heroScene);
const failed = report.filter((r) => !r.ok);
console.log(`Hero garden: ${report.length - failed.length}/${report.length} placed`, failed.length ? failed : '');

// Pick lighting through the real HUD cards.
await page.click(`#lighting-presets .light-card[data-lighting="${LIGHTING}"]`);
await page.waitForTimeout(300);

const shoot = async (view) => {
  await page.click(`#camera-views button[data-view="${view}"]`);
  await page.waitForTimeout(1250);
  const fps = await page.evaluate(() => Number(window.__zen.fps.toFixed(1)));
  await page.screenshot({ path: path.join(OUT, `${LABEL}-${view}.png`) });
  // Clean 3D-only capture for close scoring of grain, grooves, PBR and shadows.
  const style = await page.addStyleTag({ content: '.topbar,.panel,.hint-bar,.toast{display:none!important}' });
  await page.waitForTimeout(180);
  await page.screenshot({ path: path.join(OUT, `${LABEL}-${view}-clean.png`) });
  await page.evaluate((el) => el.remove(), style);
  await page.waitForTimeout(120);
  return fps;
};
const topFps = await shoot('top');
const lowFps = await shoot('low');

// Close-up at ~0.32 m viewing distance: verifies individual sand grain + groove relief per art spec.
await page.evaluate(() => {
  window.__zen.camera.position.set(0.42, 0.32, 0.22);
  window.__zen.controls.target.set(0.3, 0.09, 0.0);
  window.__zen.controls.update();
});
await page.waitForTimeout(450);
{
  const style = await page.addStyleTag({ content: '.topbar,.panel,.hint-bar,.toast{display:none!important}' });
  await page.waitForTimeout(180);
  await page.screenshot({ path: path.join(OUT, `${LABEL}-closeup.png`) });
  await page.evaluate((el) => el.remove(), style);
}
console.log(JSON.stringify({ label: LABEL, lighting: LIGHTING, topFps, lowFps, errors }));
await browser.close();
await new Promise((resolve) => server.httpServer.close(resolve));
