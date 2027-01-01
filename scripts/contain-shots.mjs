#!/usr/bin/env node
/**
 * O2 camera-containment harness (production dist/, 1440x900, forced WebGL).
 *
 * Orbits to 8 compass azimuths at the allowed maximum zoom-out distance and the
 * lowest allowed polar angle (worst case for world geometry occluding the tray),
 * screenshots each, and logs the camera/orbit clamp values plus which world-pass
 * segments are hidden by the containment rule.
 *
 * Usage: ZEN_LOOP=O2-after node scripts/contain-shots.mjs
 */
import { preview } from 'vite';
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = 4186;
const LABEL = process.env.ZEN_LOOP || 'O2';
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
await page.waitForTimeout(450);

const limits = await page.evaluate(() => {
  const c = window.__zen.controls;
  return { minDistance: c.minDistance, maxDistance: c.maxDistance, minPolarAngle: c.minPolarAngle, maxPolarAngle: c.maxPolarAngle };
});

const files = [];
const azimuths = [0, 45, 90, 135, 180, 225, 270, 315];
const rows = [];
for (const azDeg of azimuths) {
  const info = await page.evaluate(
    ({ azDeg, limits }) => {
      const { camera, controls, scene } = window.__zen;
      const d = limits.maxDistance;
      const polar = limits.maxPolarAngle;
      const az = (azDeg * Math.PI) / 180;
      const tx = 0,
        ty = 0.08,
        tz = 0.02;
      camera.position.set(tx + d * Math.sin(polar) * Math.sin(az), ty + d * Math.cos(polar), tz + d * Math.sin(polar) * Math.cos(az));
      controls.target.set(tx, ty, tz);
      controls.update();
      const hidden = [];
      scene.traverse((o) => {
        if (o.name && ['back-wall', 'right-wall', 'wall-coping', 'wall-posts', 'hedges', 'conifers', 'hero-tree', 'overhanging-blossom', 'overhanging-pine', 'fern-cards', 'moss-tufts'].includes(o.name) && !o.visible) hidden.push(o.name);
      });
      return {
        azDeg,
        wantedDistance: d,
        wantedPolar: polar,
        actualPosition: camera.position.toArray().map((v) => Number(v.toFixed(3))),
        actualDistance: Number(camera.position.distanceTo(controls.target).toFixed(3)),
        actualPolar: Number(controls.getPolarAngle().toFixed(3)),
        hidden,
      };
    },
    { azDeg, limits },
  );
  // Give the render loop a few frames to apply containment + settle.
  await page.waitForTimeout(320);
  const vis = await page.evaluate(() => {
    const { camera, controls, scene } = window.__zen;
    const hidden = [];
    scene.traverse((o) => {
      if (o.name && ['back-wall', 'right-wall', 'wall-coping', 'wall-posts', 'hedges', 'conifers', 'hero-tree', 'overhanging-blossom', 'overhanging-pine', 'fern-cards', 'moss-tufts'].includes(o.name) && !o.visible) hidden.push(o.name);
    });
    return {
      actualPosition: camera.position.toArray().map((v) => Number(v.toFixed(3))),
      actualDistance: Number(camera.position.distanceTo(controls.target).toFixed(3)),
      actualPolar: Number(controls.getPolarAngle().toFixed(3)),
      hidden,
    };
  });
  const file = path.join(OUT, `${LABEL}-az${String(azDeg).padStart(3, '0')}.png`);
  // Hide HUD so the tray/world are fully visible in the evidence shot.
  const style = await page.addStyleTag({ content: '.topbar,.panel,.hint-bar,.toast,.loading{display:none!important}' });
  await page.waitForTimeout(140);
  await page.screenshot({ path: file });
  await page.evaluate((el) => el.remove(), style);
  files.push(path.basename(file));
  rows.push({ ...info, ...vis, file: path.basename(file) });
}

console.log(JSON.stringify({ label: LABEL, limits, rows, files, errors }));
await browser.close();
await new Promise((resolve) => server.httpServer.close(resolve));
