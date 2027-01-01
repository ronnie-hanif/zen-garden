#!/usr/bin/env node
/**
 * Mobile sheet harness (390x844 touch emulation, production dist/).
 *
 * O1 evidence: opens the phone Garden / Object Library sheet, scrolls through the
 * whole list in steps, screenshots mid-scroll, and logs the sheet's computed
 * paint/compositing styles plus any nested scroll containers.
 *
 * Usage: ZEN_LOOP=O1-before node scripts/mobile-shots.mjs
 */
import { preview } from 'vite';
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = 4185;
const LABEL = process.env.ZEN_LOOP || 'mobile';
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

const server = await preview({ root: ROOT, logLevel: 'silent', preview: { port: PORT, strictPort: true, host: '127.0.0.1' } });
const browser = await chromium.launch({
  headless: true,
  executablePath: findChrome(),
  args: ['--ignore-gpu-blocklist', '--use-angle=d3d11'],
});
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  screen: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
});
const page = await context.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`http://127.0.0.1:${PORT}/?renderer=webgl`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__zen?.ready === true, null, { timeout: 20000 });
await page.waitForTimeout(450);

// Build mode so the Garden sheet carries the full Object Library + Garden sections.
await page.tap('#mode-build');
await page.waitForTimeout(300);
await page.tap('#mobile-garden-btn');
await page.waitForTimeout(500);

const inspect = () =>
  page.evaluate(() => {
    const panel = document.getElementById('right-panel');
    const cs = getComputedStyle(panel);
    const nested = [];
    panel.querySelectorAll('*').forEach((el) => {
      const s = getComputedStyle(el);
      if (/(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 2) {
        nested.push({
          id: el.id || '',
          cls: typeof el.className === 'string' ? el.className : '',
          overflowY: s.overflowY,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
        });
      }
    });
    return {
      open: panel.classList.contains('mobile-open'),
      display: cs.display,
      position: cs.position,
      backdropFilter: cs.backdropFilter || cs.webkitBackdropFilter || 'none',
      webkitBackdropFilter: cs.webkitBackdropFilter || 'none',
      background: cs.backgroundColor,
      overflowY: cs.overflowY,
      overscrollBehavior: cs.overscrollBehaviorY,
      animationName: cs.animationName,
      isolation: cs.isolation,
      transform: cs.transform,
      scrollHeight: panel.scrollHeight,
      clientHeight: panel.clientHeight,
      scrollTop: Math.round(panel.scrollTop),
      nestedScrollers: nested,
      libraryCount: document.querySelectorAll('#object-library .lib-card').length,
      libraryOverflowY: getComputedStyle(document.getElementById('object-library')).overflowY,
    };
  });

const shots = [];
const snap = async (name) => {
  const file = path.join(OUT, `${LABEL}-${name}.png`);
  await page.screenshot({ path: file });
  shots.push(path.basename(file));
};

await snap('garden-open');
const before = await inspect();

// Scripted full scroll through the sheet: small steps like a finger drag + momentum stops.
const scrollTops = [];
const steps = 10;
for (let i = 1; i <= steps; i++) {
  await page.evaluate((frac) => {
    const panel = document.getElementById('right-panel');
    panel.scrollTop = (panel.scrollHeight - panel.clientHeight) * frac;
  }, i / steps);
  await page.waitForTimeout(140);
  scrollTops.push(await page.evaluate(() => Math.round(document.getElementById('right-panel').scrollTop)));
  if (i === Math.round(steps / 2)) await snap('garden-mid');
  if (i === steps) await snap('garden-bottom');
}
const afterScroll = await inspect();

// Tools sheet (left panel) via dock: switch back to rake (Tools button is hidden in build mode), open it.
await page.tap('#mode-rake');
await page.waitForTimeout(350);
await page.tap('#mobile-tools-btn');
await page.waitForTimeout(500);
await snap('tools-open');
const toolsInspect = await page.evaluate(() => {
  const panel = document.getElementById('left-panel');
  const cs = getComputedStyle(panel);
  return {
    open: panel.classList.contains('mobile-open'),
    display: cs.display,
    backdropFilter: cs.backdropFilter || cs.webkitBackdropFilter || 'none',
    background: cs.backgroundColor,
    overflowY: cs.overflowY,
    scrollHeight: panel.scrollHeight,
    clientHeight: panel.clientHeight,
    gardenOpen: document.getElementById('right-panel').classList.contains('mobile-open'),
  };
});

console.log(
  JSON.stringify({
    label: LABEL,
    viewport: '390x844 dpr2 mobile touch',
    before,
    afterScroll,
    scrollTops,
    toolsInspect,
    shots,
    errors,
  }),
);

await browser.close();
await new Promise((resolve) => server.httpServer.close(resolve));
