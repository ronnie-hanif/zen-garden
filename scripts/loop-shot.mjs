#!/usr/bin/env node
/**
 * Micro-loop evidence screenshots + metrics (30-loop program M1-M30).
 *
 * Usage:
 *   ZEN_LOOP=m2 ZEN_SHOT=mound node scripts/loop-shot.mjs
 *   node scripts/loop-shot.mjs sheet <out-name> <cols> <cellWidth> <file...>   (contact sheet from screenshots/)
 *
 * Every case prints a single JSON line with measurements + captured files.
 */
import { preview } from 'vite';
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'screenshots');
fs.mkdirSync(OUT, { recursive: true });

function findChrome() {
  const candidates = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  const local = process.env.LOCALAPPDATA || '';
  for (const base of [path.join(local, 'ms-playwright'), path.join(process.env.HOME || '', '.cache', 'ms-playwright')]) {
    try {
      for (const d of fs.readdirSync(base)) {
        if (!d.startsWith('chromium')) continue;
        for (const rel of ['chrome-win/chrome.exe', 'chrome-win64/chrome.exe', 'chrome-win/headless_shell.exe']) {
          const p = path.join(base, d, rel);
          if (fs.existsSync(p)) candidates.push(p);
        }
      }
    } catch {}
  }
  candidates.push('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe');
  for (const c of candidates) if (c && fs.existsSync(c)) return c;
  throw new Error('No Chromium browser found');
}

// ---------------------------------------------------------------- sheet mode
if (process.argv[2] === 'sheet') {
  const [, , , name, colsArg, widthArg, ...files] = process.argv;
  const cols = Number(colsArg) || 2;
  const cellW = Number(widthArg) || 640;
  const browser = await chromium.launch({ headless: true, executablePath: findChrome() });
  const page = await browser.newPage({ viewport: { width: cols * cellW + (cols + 1) * 10, height: 400 } });
  const cells = files
    .map((f) => {
      const p = path.join(OUT, f);
      if (!fs.existsSync(p)) return '';
      const b64 = fs.readFileSync(p).toString('base64');
      return `<figure><img src="data:image/png;base64,${b64}"><figcaption>${f}</figcaption></figure>`;
    })
    .join('');
  await page.setContent(`<style>body{margin:0;background:#111;display:grid;grid-template-columns:repeat(${cols},${cellW}px);gap:8px;padding:8px;font:13px sans-serif;color:#ddd}figure{margin:0}img{width:100%;display:block}figcaption{padding:3px 2px}</style>${cells}`);
  await page.waitForTimeout(150);
  const outFile = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: outFile, fullPage: true });
  console.log(JSON.stringify({ sheet: path.basename(outFile), count: files.length }));
  await browser.close();
  process.exit(0);
}

// ---------------------------------------------------------------- shot mode
const PORT = 4181;
const LABEL = process.env.ZEN_LOOP || 'loop';
const SHOT = process.env.ZEN_SHOT || 'build';
const HIDE_HUD = '.topbar,.panel,.hint-bar,.toast,.loading{display:none!important}';

const server = await preview({ root: ROOT, logLevel: 'silent', preview: { port: PORT, strictPort: true, host: '127.0.0.1' } });
const browser = await chromium.launch({ headless: true, executablePath: findChrome(), args: ['--ignore-gpu-blocklist', '--use-angle=d3d11'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`http://127.0.0.1:${PORT}/?renderer=webgl`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__zen?.ready === true, null, { timeout: 20000 });
await page.waitForTimeout(350);

const out = { label: LABEL, shot: SHOT, files: [], errors };
await page.waitForTimeout(1600);
out.startFps = await page.evaluate(() => Number(window.__zen.fps.toFixed(1)));
out.idleFps = await page.evaluate(() => new Promise((resolve) => {
  let n = 0; const start = performance.now();
  const tick = (t) => { n++; if (t - start >= 1200) resolve(Number((((n - 1) * 1000) / (t - start)).toFixed(1))); else requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}));
const file = (suffix) => path.join(OUT, `${LABEL}-${suffix}.png`);
let suppressWake = false;
const snap = async (suffix, opts, wake = true) => {
  const f = file(suffix);
  if (wake && !suppressWake) {
    // Wake the HUD from Zen Mode so UI evidence shots show the panels, not the 10% idle state.
    await page.mouse.move(130, 36);
    await page.mouse.move(134, 38);
    await page.waitForTimeout(480);
  }
  await page.screenshot({ path: f, ...(opts || {}) });
  out.files.push(path.basename(f));
  return f;
};
const clean = async (fn) => {
  const style = await page.addStyleTag({ content: HIDE_HUD });
  await page.waitForTimeout(180);
  suppressWake = true;
  try { await fn(); } finally {
    suppressWake = false;
    await page.evaluate((el) => el.remove(), style);
    await page.waitForTimeout(120);
  }
};
const setLighting = async (preset) => {
  await page.click(`#lighting-presets .light-card[data-lighting="${preset}"]`);
  await page.waitForTimeout(300);
};
const flat = async () => page.evaluate(() => {
  const s = window.__zen.sand;
  s.clearHistory(); s.reset(); s.clearHistory();
});

/** Hero garden from realism-shots.mjs (raked sand + curated object plan). */
const HERO = () => {
  const s = window.__zen.sand;
  s.clearHistory(); s.reset(); s.clearHistory();
  window.__zen.setMode('rake');
  s.beginStroke();
  for (const z of [-0.82, -0.54, -0.26, 0.02]) for (let x = 0.0; x <= 0.68; x += 0.016) s.applyBrush(x, z, { radius: 0.186, depth: 0.006, tines: 9, spacing: 0.034, angle: 0, mode: 'groove' });
  for (const z of [0.66, 0.85]) for (let x = 0.28; x <= 1.18; x += 0.015) s.applyBrush(x, z, { radius: 0.142, depth: 0.0056, tines: 7, spacing: 0.032, angle: 0, mode: 'groove' });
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
  for (const [type, x, z, rot] of plan) report.push({ type, ok: !!window.__zen.placeObject(type, x, z, rot) });
  window.__zen.selectObject(null);
  window.__zen.armObject(null);
  return report;
};
const hero = async () => {
  await page.evaluate(HERO);
  await page.evaluate(() => window.__zen.setView('reset'));
  await page.waitForTimeout(300);
};
const setCam = async (px, py, pz, tx, ty, tz) => {
  await page.evaluate(([a, b, c, d, e, f]) => {
    window.__zen.camera.position.set(a, b, c);
    window.__zen.controls.target.set(d, e, f);
    window.__zen.controls.update();
  }, [px, py, pz, tx, ty, tz]);
  await page.waitForTimeout(450);
};
const dragWorld = async (from, to, steps = 30) => {
  const pts = await page.evaluate(([a, b]) => {
    const z = window.__zen;
    const p0 = z.worldToScreen(a[0], a[1], a[2]);
    const p1 = z.worldToScreen(b[0], b[1], b[2]);
    return { p0, p1 };
  }, [from, to]);
  await page.mouse.move(pts.p0.x, pts.p0.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await page.mouse.move(pts.p0.x + (pts.p1.x - pts.p0.x) * t, pts.p0.y + (pts.p1.y - pts.p0.y) * t);
  }
  await page.mouse.up();
  await page.waitForTimeout(120);
};

if (SHOT === 'build') {
  await flat();
  await page.evaluate(() => {
    const s = window.__zen.sand;
    s.beginStroke();
    for (let x = -0.8; x <= 0.4; x += 0.018) s.applyBrush(x, -0.5, { radius: 0.16, depth: 0.006, tines: 8, spacing: 0.034, angle: 0, mode: 'groove' });
    for (let x = -0.8; x <= 0.4; x += 0.018) s.applyBrush(x, 0.45, { radius: 0.16, depth: 0.006, tines: 8, spacing: 0.034, angle: 0, mode: 'groove' });
    s.endStroke();
    s.clearHistory();
    window.__zen.setMode('build');
  });
  out.info = await page.evaluate(() => {
    const z = window.__zen;
    const p1 = z.placeObject('rock-round-large', -0.15, 0.05, 0.4);
    const p2 = z.placeObject('stone-lantern', 0.55, -0.25, 0.2);
    const p3 = z.placeObject('moss-patch', -0.55, -0.35, 0.1);
    z.selectObject(p1 ? p1.id : null);
    return { placed: [!!p1, !!p2, !!p3], selected: z.getSelectedId() };
  });
  await page.waitForTimeout(500);
  out.panel = await page.evaluate(() => {
    const rp = document.getElementById('right-panel');
    const insp = document.getElementById('object-inspector');
    const lib = document.getElementById('object-library');
    const ir = insp.getBoundingClientRect();
    const lr = lib.getBoundingClientRect();
    return {
      inspectorVisible: !insp.hidden && insp.offsetParent !== null,
      inspectorName: document.getElementById('object-inspector-name')?.textContent,
      panelOverflow: getComputedStyle(rp).overflowY,
      inspectorAboveLibrary: ir.bottom <= lr.top + 1,
      inspectorHeight: Math.round(ir.height),
      libraryOverflow: getComputedStyle(lib).overflowY,
      cards: lib.querySelectorAll('.lib-card').length,
    };
  });
  await snap('build-selected');
}

if (SHOT === 'mound') {
  await flat();
  await page.evaluate(() => window.__zen.setView('top'));
  await page.waitForTimeout(1150);
  await page.evaluate(() => window.__zen.setTool('mound'));
  await page.waitForTimeout(100);
  await dragWorld([-0.5, 0.09, 0.1], [0.5, 0.09, 0.1], 34);
  await page.waitForTimeout(300);
  out.mound = await page.evaluate(() => {
    const s = window.__zen.sand;
    const base = s.getHeight(-1.2, -0.8);
    let max = -Infinity, at = null;
    for (let x = -0.6; x <= 0.6; x += 0.02) for (let z = 0.0; z <= 0.2; z += 0.02) {
      const h = s.getHeight(x, z);
      if (h > max) { max = h; at = [Number(x.toFixed(2)), Number(z.toFixed(2))]; }
    }
    return { base: Number(base.toFixed(4)), peak: Number(max.toFixed(4)), riseCm: Number(((max - base) * 100).toFixed(2)), at, brush: window.__zen.getBrushInfo() };
  });
  await clean(() => snap('mound-top'));
  await setCam(0.0, 0.62, 0.95, 0.0, 0.1, 0.1);
  await clean(() => snap('mound-side'));
}

if (SHOT === 'depression') {
  await flat();
  await page.evaluate(() => window.__zen.setMode('build'));
  const before = await page.evaluate(() => {
    const s = window.__zen.sand;
    const pts = [[0, 0], [0.2, 0], [0.3, 0], [0.36, 0], [0.45, 0]];
    return pts.map(([x, z]) => Number(s.getHeight(x, z).toFixed(4)));
  });
  out.depression = await page.evaluate(() => {
    const z = window.__zen;
    const p = z.placeObject('rock-round-large', 0, 0, 0.3);
    const s = z.sand;
    const pts = [[0, 0], [0.2, 0], [0.3, 0], [0.36, 0], [0.45, 0]];
    return { id: !!p, after: pts.map(([x, zz]) => Number(s.getHeight(x, zz).toFixed(4))), audit: z.auditLibrary().find((d) => d.id === 'rock-round-large') };
  });
  out.depression.before = before;
  out.depression.deltaMm = before.map((b, i) => Number(((out.depression.after[i] - b) * 1000).toFixed(2)));
  await page.evaluate(() => window.__zen.selectObject(null));
  await setCam(0.28, 0.7, 0.95, 0.1, 0.09, 0.0);
  await clean(() => snap('depression'));
}

if (SHOT === 'pattern') {
  await flat();
  await page.evaluate(() => window.__zen.setView('top'));
  await page.waitForTimeout(1150);
  await page.evaluate(() => window.__zen.setTool('pattern'));
  const presets = ['wave', 'spiral', 'lines'];
  const spots = [[-0.75, 0.25], [0.0, 0.25], [0.75, 0.25]];
  for (let i = 0; i < presets.length; i++) {
    await page.click(`#pattern-presets button[data-pattern="${presets[i]}"]`);
    await page.waitForTimeout(80);
    const p = await page.evaluate(([x, z]) => window.__zen.worldToScreen(x, 0.09, z), spots[i]);
    await page.mouse.move(p.x - 30, p.y - 10);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(250);
  }
  // Cap check: widen brush past the cap and confirm ring radius == PATTERN_MAX_RADIUS (0.45).
  await page.evaluate(() => {
    const el = document.getElementById('brush-size');
    el.value = '150';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const pw = await page.evaluate(([x, z]) => window.__zen.worldToScreen(x, 0.09, z), [0.0, -0.55]);
  await page.mouse.move(pw.x - 12, pw.y - 6);
  await page.mouse.move(pw.x, pw.y);
  await page.waitForTimeout(220);
  out.pattern = await page.evaluate(() => {
    const ring = window.__zen.scene.getObjectByName('brush-ring');
    const s = window.__zen.sand;
    let lo = Infinity, hi = -Infinity;
    for (let x = -1.2; x <= 1.2; x += 0.02) for (let z = -0.4; z <= 0.6; z += 0.02) {
      const h = s.getHeight(x, z); lo = Math.min(lo, h); hi = Math.max(hi, h);
    }
    return { brush: window.__zen.getBrushInfo(), ringScale: ring ? Number(ring.scale.x.toFixed(3)) : 0, ringVisible: !!ring && ring.visible, reliefMm: Number(((hi - lo) * 1000).toFixed(2)) };
  });
  await clean(() => snap('pattern-top', { clip: { x: 240, y: 180, width: 960, height: 560 } }));
}

if (SHOT === 'rings') {
  await page.click('#camera-views button[data-view="top"]');
  await page.waitForTimeout(1300);
  await flat();
  const tools = await page.$$eval('#tool-buttons .tool-btn', (els) => els.map((e) => e.getAttribute('data-tool')));
  out.rings = [];
  for (const tool of tools) {
    await page.evaluate((t) => window.__zen.setTool(t), tool);
    await page.mouse.move(560, 380);
    await page.mouse.move(720, 450);
    await page.mouse.move(724, 452);
    await page.waitForTimeout(220);
    const info = await page.evaluate(() => {
      const b = window.__zen.getBrushInfo();
      const ring = window.__zen.scene.getObjectByName('brush-ring');
      const mat = ring && ring.material;
      return { tool: window.__zen.getTool(), visible: !!ring && ring.visible, radius: b.radius, ringScale: ring ? Number(ring.scale.x.toFixed(3)) : 0, opacity: mat ? Number(mat.opacity.toFixed(2)) : 0 };
    });
    suppressWake = true;
    const f = await snap(`ring-${tool}`, { clip: { x: 420, y: 250, width: 600, height: 400 } });
    suppressWake = false;
    out.rings.push({ ...info, file: path.basename(f) });
  }
}

if (SHOT === 'clay') {
  await hero();
  await page.evaluate(() => window.__zen.setMode('rake'));
  await page.waitForTimeout(150);
  await page.click('#reset-sand-btn');
  await page.waitForTimeout(180);
  await snap('clay-left', { clip: { x: 0, y: 0, width: 330, height: 900 } });
  await page.evaluate(() => {
    const z = window.__zen;
    const o = z.getObjects()[0];
    z.setMode('build');
    z.selectObject(o.id);
  });
  await page.waitForTimeout(350);
  out.clay = await page.evaluate(() => {
    const reds = [];
    const isRed = (c) => {
      const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c || '');
      if (!m) return false;
      const [r, g, b] = [+m[1], +m[2], +m[3]];
      return r > 150 && r - Math.max(g, b) > 60;
    };
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el);
      for (const prop of ['color', 'backgroundColor', 'borderTopColor', 'borderBottomColor', 'borderLeftColor', 'borderRightColor']) {
        if (isRed(cs[prop])) reds.push(`${el.id || el.className || el.tagName}:${prop}=${cs[prop]}`);
      }
    }
    return {
      resetLabel: document.getElementById('reset-sand-btn').textContent.trim(),
      redCount: reds.length, reds: reds.slice(0, 8),
      inspector: !document.getElementById('object-inspector').hidden,
      deleteLabel: document.getElementById('obj-delete').textContent.trim(),
    };
  });
  await snap('clay-ui');
  await snap('clay-panel', { clip: { x: 1050, y: 0, width: 390, height: 900 } });
}

if (SHOT === 'undo') {
  await flat();
  await page.evaluate(() => window.__zen.setView('top'));
  await page.waitForTimeout(1150);
  await page.evaluate(() => window.__zen.setTool('rake'));
  await page.mouse.move(430, 450);
  await page.mouse.down();
  for (let x = 430; x <= 950; x += 18) await page.mouse.move(x, 452);
  await page.mouse.up();
  await page.waitForTimeout(250);
  out.undo = await page.evaluate(() => {
    const z = window.__zen;
    const s = z.sand;
    const after = z.heightChecksum();
    const ruff = () => { let lo = Infinity, hi = -Infinity; for (let x = -1.2; x <= 1.2; x += 0.03) for (let zz = -0.6; zz <= 0.6; zz += 0.03) { const h = s.getHeight(x, zz); lo = Math.min(lo, h); hi = Math.max(hi, h); } return hi - lo; };
    const ruffAfter = ruff();
    const u1 = s.undo(); const ruffUndo = ruff();
    const r1 = s.redo(); const ruffRedo = ruff();
    // Depth: stamp 24 distinct strokes, then undo 24 times.
    s.reset(); s.clearHistory();
    for (let i = 0; i < 24; i++) { s.beginStroke(); s.applyBrush(-1 + (i % 8) * 0.28, -0.5 + Math.floor(i / 8) * 0.45, { radius: 0.14, depth: 0.006, tines: 6, spacing: 0.034, angle: 0, mode: 'groove' }); s.endStroke(); }
    const peak = ruff();
    let undos = 0;
    while (s.undo()) { undos++; if (undos > 40) break; }
    const afterUndoAll = ruff();
    let redos = 0;
    while (s.redo()) { redos++; if (redos > 40) break; }
    return {
      after: Number(after.toFixed(1)), ruffAfter: Number((ruffAfter * 1000).toFixed(2)), undoOk: u1, ruffUndo: Number((ruffUndo * 1000).toFixed(2)), redoOk: r1, ruffRedo: Number((ruffRedo * 1000).toFixed(2)),
      deepStrokes: 24, peakMm: Number((peak * 1000).toFixed(2)), undos, afterUndoAllMm: Number((afterUndoAll * 1000).toFixed(2)), redos,
    };
  });
  await clean(() => snap('undo-redone', { clip: { x: 300, y: 250, width: 840, height: 420 } }));
}

if (SHOT === 'hotkeys') {
  await flat();
  await page.evaluate(() => window.__zen.setView('top'));
  await page.waitForTimeout(1100);
  const seen = [];
  for (const k of ['1', '2', '3', '4', '5', '6']) {
    await page.keyboard.press(k);
    await page.waitForTimeout(70);
    seen.push(await page.evaluate(() => window.__zen.getTool()));
  }
  await page.keyboard.press('1');
  const spacing = {};
  for (const v of ['18', '56']) {
    await page.evaluate((val) => {
      const el = document.getElementById('tine-spacing');
      el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, v);
    await page.waitForTimeout(70);
    spacing[v] = await page.evaluate(() => ({ info: window.__zen.getBrushInfo(), label: document.getElementById('tine-spacing-value').textContent }));
  }
  out.hotkeys = { seen, spacing };
  await snap('hotkeys-panel', { clip: { x: 0, y: 0, width: 330, height: 900 } });
}

if (SHOT === 'views') {
  await hero();
  const res = {};
  for (const v of ['top', 'low', 'reset']) {
    await page.click(`#camera-views button[data-view="${v}"]`);
    await page.waitForTimeout(1250);
    res[v] = await page.evaluate(() => {
      const c = window.__zen.camera.position, t = window.__zen.controls.target;
      return { cam: [c.x, c.y, c.z].map((n) => Number(n.toFixed(2))), target: [t.x, t.y, t.z].map((n) => Number(n.toFixed(2))), fps: Number(window.__zen.fps.toFixed(1)) };
    });
    await clean(() => snap(`view-${v}`));
  }
  out.views = res;
}

if (SHOT === 'closeup-grain') {
  await flat();
  await page.evaluate(() => {
    const s = window.__zen.sand;
    s.beginStroke();
    for (const z of [-0.2, 0.02, 0.24]) for (let x = 0.0; x <= 0.7; x += 0.016) s.applyBrush(x, z, { radius: 0.186, depth: 0.0062, tines: 9, spacing: 0.034, angle: 0, mode: 'groove' });
    s.endStroke(); s.clearHistory();
  });
  await setCam(0.42, 0.32, 0.22, 0.3, 0.09, 0.0);
  await clean(() => snap('closeup-grain'));
}

if (SHOT === 'grooves') {
  await flat();
  await page.evaluate(() => {
    const s = window.__zen.sand;
    s.beginStroke();
    for (const z of [-0.45, -0.17, 0.11, 0.39]) for (let x = -1.0; x <= 0.25; x += 0.016) s.applyBrush(x, z, { radius: 0.186, depth: 0.006, tines: 9, spacing: 0.034, angle: 0, mode: 'groove' });
    s.endStroke();
    s.applyBrush(0.72, 0.1, { radius: 0.3, depth: 0.0064, spacing: 0.034, mode: 'groove', pattern: 'rings' });
    s.applyBrush(0.72, 0.1, { radius: 0.16, depth: 0.0058, spacing: 0.03, mode: 'groove', pattern: 'spiral' });
    s.clearHistory();
  });
  await page.evaluate(() => window.__zen.setView('top'));
  await page.waitForTimeout(1200);
  out.grooves = await page.evaluate(() => {
    const s = window.__zen.sand;
    let lo = Infinity, hi = -Infinity;
    for (let x = -1.0; x <= 1.0; x += 0.02) for (let z = -0.6; z <= 0.6; z += 0.02) { const h = s.getHeight(x, z); lo = Math.min(lo, h); hi = Math.max(hi, h); }
    return { troughY: Number(lo.toFixed(4)), ridgeY: Number(hi.toFixed(4)), depthMm: Number(((hi - lo) * 1000).toFixed(2)) };
  });
  await clean(() => snap('grooves-top', { clip: { x: 240, y: 150, width: 960, height: 600 } }));
}

if (SHOT === 'closeup-rock' || SHOT === 'closeup-moss' || SHOT === 'closeup-mossrock') {
  await hero();
  if (SHOT === 'closeup-rock') await setCam(-0.42, 0.44, 0.14, -0.98, 0.16, -0.2);
  if (SHOT === 'closeup-moss') await setCam(-0.12, 0.36, -0.06, -0.5, 0.1, -0.55);
  if (SHOT === 'closeup-mossrock') await setCam(-0.52, 0.58, 0.36, -0.98, 0.16, -0.2);
  await clean(() => snap(SHOT));
}

if (SHOT === 'low-world' || SHOT === 'branch') {
  await hero();
  await setLighting('morning');
  if (SHOT === 'low-world') {
    await page.click('#camera-views button[data-view="low"]');
    await page.waitForTimeout(1250);
    await clean(() => snap('low-morning'));
  } else {
    await page.evaluate(() => window.__zen.setView('reset'));
    await page.waitForTimeout(350);
    await clean(() => snap('branch-reset-morning'));
    await page.click('#camera-views button[data-view="top"]');
    await page.waitForTimeout(1250);
    await clean(() => snap('branch-top-morning'));
  }
  await setLighting('noon');
}

if (SHOT === 'ground') {
  await hero();
  for (const preset of ['noon', 'morning']) {
    await setLighting(preset);
    await page.click('#camera-views button[data-view="low"]');
    await page.waitForTimeout(1250);
    out[`ground_${preset}`] = await page.evaluate(() => {
      const z = window.__zen;
      const ground = z.scene.getObjectByName('ground');
      return { groundPresent: !!ground, atm: { groundMap: z.getAtmosphere().groundMap, fog: z.getAtmosphere().fog } };
    });
    await clean(() => snap(`ground-${preset}-low`));
  }
  await setLighting('noon');
}

if (SHOT === 'fog') {
  await hero();
  for (const preset of ['morning', 'noon', 'moonlit']) {
    await setLighting(preset);
    await page.click('#camera-views button[data-view="low"]');
    await page.waitForTimeout(1250);
    out[`fog_${preset}`] = await page.evaluate(() => {
      const z = window.__zen;
      const fog = z.scene.fog;
      const atm = z.getAtmosphere();
      return { fog: !!fog, near: fog?.near, far: fog?.far, color: fog ? '#' + fog.color.getHexString() : null, world: atm.world };
    });
    await clean(() => snap(`fog-${preset}-low`));
  }
  await setLighting('noon');
}

if (SHOT === 'glow') {
  await hero();
  for (const preset of ['golden', 'moonlit']) {
    await setLighting(preset);
    await setCam(1.36, 0.42, 0.12, 0.98, 0.3, -0.55);
    out[`glow_${preset}`] = await page.evaluate(() => window.__zen.getRendererSettings());
    await clean(() => snap(`glow-${preset}-lantern`));
  }
  await setLighting('noon');
  await page.evaluate(() => window.__zen.setView('reset'));
  await page.waitForTimeout(400);
}

if (SHOT.startsWith('particles')) {
  const presetFor = { 'particles-petals': 'morning', 'particles-dust': 'noon', 'particles-fireflies': 'moonlit', 'particles-pause': 'noon' }[SHOT];
  await hero();
  await setLighting(presetFor);
  if (SHOT === 'particles-petals') {
    await setCam(-0.2, 0.85, 0.4, 0.2, 0.75, -0.4);
    const a = await page.evaluate(() => window.__zen.particleSample());
    await page.waitForTimeout(700);
    const b = await page.evaluate(() => window.__zen.particleSample());
    out.particles = { info: await page.evaluate(() => window.__zen.getAtmosphere().particles), a, b };
    await clean(() => snap('particles-petals'));
  } else if (SHOT === 'particles-dust') {
    await setCam(0.3, 0.7, 0.8, 0.25, 0.55, -0.3);
    const a = await page.evaluate(() => window.__zen.particleSample());
    await page.waitForTimeout(700);
    const b = await page.evaluate(() => window.__zen.particleSample());
    out.particles = { info: await page.evaluate(() => window.__zen.getAtmosphere().particles), a, b };
    await clean(() => snap('particles-dust'));
  } else if (SHOT === 'particles-fireflies') {
    await page.click('#camera-views button[data-view="low"]');
    await page.waitForTimeout(1250);
    const a = await page.evaluate(() => window.__zen.particleSample());
    await page.waitForTimeout(700);
    const b = await page.evaluate(() => window.__zen.particleSample());
    out.particles = { info: await page.evaluate(() => window.__zen.getAtmosphere().particles), a, b };
    await clean(() => snap('particles-fireflies'));
  } else {
    out.pause = await page.evaluate(async () => {
      const z = window.__zen;
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const info0 = z.getAtmosphere().particles;
      z.setMode('rake');
      const t0 = z.particleSample(); await sleep(500); const t1 = z.particleSample();
      z.setMode('build');
      const o = z.getObjects()[0];
      z.selectObject(o.id);
      await sleep(120);
      const p0 = z.particleSample(); await sleep(500); const p1 = z.particleSample();
      z.selectObject(null);
      await sleep(120);
      const q0 = z.particleSample(); await sleep(500); const q1 = z.particleSample();
      return { info0, freeDist: t1.map((v, i) => Number((v - t0[i]).toFixed(4))), pausedDist: p1.map((v, i) => Number((v - p0[i]).toFixed(4))), resumedDist: q1.map((v, i) => Number((v - q0[i]).toFixed(4))) };
    });
  }
  await setLighting('noon');
}

if (SHOT === 'zen') {
  await flat();
  await page.evaluate(() => {
    const s = window.__zen.sand;
    s.beginStroke();
    for (let x = -0.7; x <= 0.7; x += 0.018) s.applyBrush(x, 0.1, { radius: 0.15, depth: 0.006, tines: 8, spacing: 0.034, angle: 0, mode: 'groove' });
    s.endStroke(); s.clearHistory();
    window.__zen.setMode('build');
    window.__zen.placeObject('pine-bonsai', -0.3, -0.35, 0.3);
    window.__zen.placeObject('stone-lantern', 0.5, -0.4, 0.2);
    window.__zen.selectObject(null);
    window.__zen.armObject(null);
    window.__zen.setMode('rake');
  });
  await page.mouse.move(720, 450);
  await page.mouse.move(726, 456);
  await page.waitForFunction(() => window.__zen.isZenIdle() && Number(getComputedStyle(document.querySelector('.topbar')).opacity) <= 0.16, null, { timeout: 12000 });
  await snap('zen-idle', undefined, false);
  await page.mouse.move(120, 34);
  await page.mouse.move(128, 36);
  await page.waitForFunction(() => !window.__zen.isZenIdle() && Number(getComputedStyle(document.querySelector('.topbar')).opacity) >= 0.9, null, { timeout: 12000 });
  await snap('zen-awake');
  out.zen = await page.evaluate(() => ({ idle: window.__zen.isZenIdle(), topbar: Number(getComputedStyle(document.querySelector('.topbar')).opacity), panel: Number(getComputedStyle(document.getElementById('right-panel')).opacity) }));
}

if (SHOT === 'frosted') {
  await hero();
  await page.evaluate(() => { const z = window.__zen; const o = z.getObjects()[0]; z.setMode('build'); z.selectObject(o.id); });
  await page.waitForTimeout(350);
  out.frosted = await page.evaluate(() => {
    const pick = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = getComputedStyle(el);
      const candidates = [cs.getPropertyValue('backdrop-filter'), cs.getPropertyValue('-webkit-backdrop-filter'), cs.backdropFilter, cs.webkitBackdropFilter];
      const blur = candidates.find((v) => v && v.trim() && v.trim() !== 'none') || 'none';
      return { bg: cs.backgroundColor, blur, radius: cs.borderRadius, border: cs.borderTopColor };
    };
    return { panel: pick('#right-panel'), left: pick('#left-panel'), topbar: pick('.topbar'), hint: pick('.hint-bar'), chip: pick('#sound-toggle'), fps: pick('#fps-counter'), card: pick('.lib-card') };
  });
  await snap('frosted-full');
  await snap('frosted-panel', { clip: { x: 1040, y: 0, width: 400, height: 900 } });
}

if (SHOT === 'sound') {
  await flat();
  await page.evaluate(() => window.__zen.setView('top'));
  await page.waitForTimeout(1100);
  const a0 = await page.evaluate(() => window.__zen.getAudio());
  await page.evaluate(() => { window.__zen.setTool('rake'); window.__zen.sand.beginStroke(); window.__zen.sand.applyBrush(0.1, 0.1, { radius: 0.16, depth: 0.006, tines: 8, spacing: 0.034, angle: 0, mode: 'groove' }); window.__zen.sand.endStroke(); });
  await page.mouse.move(500, 450); await page.mouse.down(); await page.mouse.move(620, 452); await page.mouse.up();
  await page.waitForTimeout(150);
  const aOff = await page.evaluate(() => window.__zen.getAudio());
  await page.click('#sound-toggle');
  await page.waitForTimeout(250);
  const aOn = await page.evaluate(() => window.__zen.getAudio());
  await page.mouse.move(500, 470); await page.mouse.down(); await page.mouse.move(700, 472, { steps: 14 }); await page.mouse.up();
  await page.waitForTimeout(150);
  const aOnAfter = await page.evaluate(() => window.__zen.getAudio());
  await page.click('#sound-toggle');
  await page.waitForTimeout(150);
  out.sound = { a0, aOff, aOn, aOnAfter, label: await page.evaluate(() => document.getElementById('sound-toggle').textContent.trim()) };
  await snap('sound-topbar', { clip: { x: 300, y: 0, width: 840, height: 70 } });
}

if (SHOT === 'camera') {
  await hero();
  await page.click('#camera-views button[data-view="top"]');
  await page.waitForTimeout(1200);
  out.camera = await page.evaluate(async () => {
    const z = window.__zen;
    const c = z.controls;
    const base = { dampingFactor: c.dampingFactor, rotateSpeed: c.rotateSpeed, zoomSpeed: c.zoomSpeed, panSpeed: c.panSpeed, enableDamping: c.enableDamping };
    const btn = document.querySelector('#camera-views button[data-view="low"]');
    btn.click();
    const samples = [];
    const start = performance.now();
    for (let i = 0; i < 16; i++) {
      await new Promise((r) => setTimeout(r, 90));
      samples.push({ t: Math.round(performance.now() - start), y: Number(z.camera.position.y.toFixed(2)) });
    }
    return { base, samples };
  });
  await snap('camera-low');
  await page.click('#camera-views button[data-view="reset"]');
  await page.waitForTimeout(1200);
}

if (SHOT === 'polish') {
  await hero();
  await page.waitForTimeout(400);
  out.polish = await page.evaluate(() => {
    const hint = document.getElementById('hint-bar');
    const btns = [...document.querySelectorAll('button')];
    const unlabeled = btns.filter((b) => !(b.textContent.trim() || b.getAttribute('aria-label') || b.getAttribute('title'))).length;
    const canvas = document.getElementById('scene-canvas');
    const tabs = [...document.querySelectorAll('[role="tab"]')].map((e) => ({ id: e.id, selected: e.getAttribute('aria-selected'), tabindex: e.getAttribute('tabindex') }));
    const focusables = [...document.querySelectorAll('button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])')].length;
    window.__zen.setMode('rake');
    return { hint: hint?.textContent?.replace(/\s+/g, ' ').trim(), unlabeledButtons: unlabeled, canvasLabel: canvas?.getAttribute('aria-label'), tabs, focusables, renderer: document.getElementById('renderer-indicator')?.textContent };
  });
  await page.waitForTimeout(200);
  await snap('polish-full');
  out.polish.fps = await page.evaluate(() => Number(window.__zen.fps.toFixed(1)));
}

console.log(JSON.stringify(out));
await browser.close();
await new Promise((resolve) => server.httpServer.close(resolve));
