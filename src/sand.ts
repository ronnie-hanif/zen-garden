/**
 * SandField — real displaced heightfield for the zen sand tray.
 *
 * 256 x 256 samples over the 3.0 m x 2.0 m sand bed (~11.8 mm spacing).
 * Heights are stored as signed offsets (metres) from the sand surface
 * (TRAY.sandY = 0.09 m): negative = groove, positive = ridge/mound.
 *
 * All raking, smoothing, mounding, pattern stamping and object depressions go
 * through applyBrush(); tools never touch the samples directly. The renderer
 * reads `offsets` every frame to displace the 65k-vertex sand mesh, so this is
 * genuine geometry displacement, not a decal or painted layer.
 */

export type SandPattern = 'wave' | 'spiral' | 'lines' | 'rings' | 'basin';

/** Inclusive grid-index rectangle of samples changed since the renderer last synced. */
export interface DirtyRect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

export interface BrushStamp {
  radius: number;
  depth: number;
  tines?: number;
  mode: 'groove' | 'smooth' | 'raise' | 'line';
  /** Tine / ring / line spacing in metres (pattern-dependent). */
  spacing?: number;
  /** Direction of travel or pattern orientation, radians (along +X = 0, +Z = PI/2). */
  angle?: number;
  /** Pattern override. Omitted = parallel rake tines (for mode 'groove'). */
  pattern?: SandPattern;
  /** Optional phase offset for wave stamps. */
  phase?: number;
}

export const SAND_W = 3.0;
export const SAND_D = 2.0;
export const SAND_BASE_Y = 0.09;
export const SAND_NX = 256;
export const SAND_NZ = 256;
export const SAND_HALF_W = SAND_W / 2;
export const SAND_HALF_D = SAND_D / 2;
export const SAND_MIN_OFFSET = -0.06;
export const SAND_MAX_OFFSET = 0.085;

const DX = SAND_W / (SAND_NX - 1);
const DZ = SAND_D / (SAND_NZ - 1);
const TAU = Math.PI * 2;
const MAX_HISTORY = 32; // minimum required is 20
const QUANT_SCALE = 50000; // 0.02 mm per unit
const FORMAT_PREFIX = 'ZG1:';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Default sand: flat, with very gentle wind ripples and fine grain-level variation (±~1.2 mm). */
function defaultOffsets(): Float32Array {
  const out = new Float32Array(SAND_NX * SAND_NZ);
  for (let iz = 0; iz < SAND_NZ; iz++) {
    const z = -SAND_HALF_D + iz * DZ;
    for (let ix = 0; ix < SAND_NX; ix++) {
      const x = -SAND_HALF_W + ix * DX;
      const ripple =
        Math.sin(x * 5.1 + z * 2.2 + 0.6) * 0.5 +
        Math.sin(x * 9.4 - z * 6.6 + 1.8) * 0.28 +
        Math.cos(z * 10.5 + x * 3.1 + 0.2) * 0.22;
      const fine = Math.sin(x * 37.0 + z * 29.0) * 0.5 + Math.sin(x * 23.0 - z * 41.0 + 1.1) * 0.5;
      const edge = smoothstep(SAND_HALF_W, SAND_HALF_W - 0.05, Math.abs(x)) * smoothstep(SAND_HALF_D, SAND_HALF_D - 0.05, Math.abs(z));
      out[iz * SAND_NX + ix] = (ripple * 0.00071 + fine * 0.00024) * edge;
    }
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export class SandField {
  readonly nx = SAND_NX;
  readonly nz = SAND_NZ;
  readonly width = SAND_W;
  readonly depth = SAND_D;

  /** Signed heights above the 0.09 m sand surface. Read by the renderer each dirty frame. */
  readonly offsets: Float32Array;

  /** Bumped on every heightfield change (brush stroke, undo, redo, reset, deserialize). */
  version = 1;
  /** Bumped when undo/redo availability changes. */
  historyVersion = 1;

  private undoStack: Float32Array[] = [];
  private redoStack: Float32Array[] = [];
  private pendingStrokeBase: Float32Array | null = null;
  private strokeActive = false;

  // Dirty rectangle since the renderer's last sync (lets a local stamp update ~1k vertices instead of 65k).
  private dirtyMinX = 0;
  private dirtyMaxX = SAND_NX - 1;
  private dirtyMinZ = 0;
  private dirtyMaxZ = SAND_NZ - 1;

  constructor() {
    this.offsets = defaultOffsets();
  }

  /** Returns the accumulated dirty rectangle and clears it. Null when nothing changed since the last call. */
  takeDirtyRect(): DirtyRect | null {
    if (this.dirtyMinX > this.dirtyMaxX || this.dirtyMinZ > this.dirtyMaxZ) return null;
    const rect: DirtyRect = { x0: this.dirtyMinX, x1: this.dirtyMaxX, z0: this.dirtyMinZ, z1: this.dirtyMaxZ };
    this.dirtyMinX = SAND_NX;
    this.dirtyMaxX = -1;
    this.dirtyMinZ = SAND_NZ;
    this.dirtyMaxZ = -1;
    return rect;
  }

  private markDirty(ix0: number, ix1: number, iz0: number, iz1: number): void {
    if (ix0 < this.dirtyMinX) this.dirtyMinX = ix0;
    if (ix1 > this.dirtyMaxX) this.dirtyMaxX = ix1;
    if (iz0 < this.dirtyMinZ) this.dirtyMinZ = iz0;
    if (iz1 > this.dirtyMaxZ) this.dirtyMaxZ = iz1;
  }

  private markFullDirty(): void {
    this.dirtyMinX = 0;
    this.dirtyMaxX = SAND_NX - 1;
    this.dirtyMinZ = 0;
    this.dirtyMaxZ = SAND_NZ - 1;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get undoDepth(): number {
    return this.undoStack.length;
  }

  get redoDepth(): number {
    return this.redoStack.length;
  }

  /** World-space sand surface height at a point, in metres (includes SAND_BASE_Y). Bilinear. */
  getHeight(x: number, z: number): number {
    const fx = clamp((x + SAND_HALF_W) / DX, 0, SAND_NX - 1);
    const fz = clamp((z + SAND_HALF_D) / DZ, 0, SAND_NZ - 1);
    const ix = Math.min(SAND_NX - 2, Math.floor(fx));
    const iz = Math.min(SAND_NZ - 2, Math.floor(fz));
    const tx = fx - ix;
    const tz = fz - iz;
    const i = iz * SAND_NX + ix;
    const h00 = this.offsets[i];
    const h10 = this.offsets[i + 1];
    const h01 = this.offsets[i + SAND_NX];
    const h11 = this.offsets[i + SAND_NX + 1];
    const a = h00 + (h10 - h00) * tx;
    const b = h01 + (h11 - h01) * tx;
    return SAND_BASE_Y + a + (b - a) * tz;
  }

  /** Signed offset from the base sand surface at a grid sample. */
  offsetAt(ix: number, iz: number): number {
    const x = clamp(ix, 0, SAND_NX - 1);
    const z = clamp(iz, 0, SAND_NZ - 1);
    return this.offsets[z * SAND_NX + x];
  }

  // ── History ─────────────────────────────────────────────────────────────

  /** Starts grouping all applyBrush calls until endStroke() into one undo step. */
  beginStroke(): void {
    if (this.strokeActive) return;
    this.strokeActive = true;
    this.pendingStrokeBase = this.offsets.slice();
  }

  /** Ends the current stroke group. A stroke that changed nothing leaves no undo entry. */
  endStroke(): void {
    this.strokeActive = false;
    this.pendingStrokeBase = null;
  }

  private commitChange(preSnapshot: Float32Array | null): void {
    if (this.strokeActive) {
      if (this.pendingStrokeBase) {
        this.pushUndo(this.pendingStrokeBase);
        this.pendingStrokeBase = null;
      }
    } else if (preSnapshot) {
      this.pushUndo(preSnapshot);
    }
  }

  private pushUndo(snapshot: Float32Array): void {
    this.undoStack.push(snapshot);
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack.length = 0;
    this.historyVersion++;
  }

  undo(): boolean {
    if (this.pendingStrokeBase && this.strokeActive) {
      // Undo pressed mid-stroke: cancel the stroke and restore the pre-stroke state.
      // Snapshot the mid-stroke state first so redo can restore it (mirrors the normal path).
      const midStroke = this.offsets.slice();
      this.offsets.set(this.pendingStrokeBase);
      this.pendingStrokeBase = null;
      this.strokeActive = false;
      this.redoStack.push(midStroke);
      this.version++;
      this.historyVersion++;
      this.markFullDirty();
      return true;
    }
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push(this.offsets.slice());
    this.offsets.set(prev);
    this.version++;
    this.historyVersion++;
    this.markFullDirty();
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(this.offsets.slice());
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.offsets.set(next);
    this.version++;
    this.historyVersion++;
    this.markFullDirty();
    return true;
  }

  /** Back to flat, lightly textured sand. Undoable. */
  reset(): void {
    this.pendingStrokeBase = null;
    this.strokeActive = false;
    this.pushUndo(this.offsets.slice());
    this.offsets.set(defaultOffsets());
    this.version++;
    this.historyVersion++;
    this.markFullDirty();
  }

  /** Clears undo history (used when loading a saved garden). */
  clearHistory(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.pendingStrokeBase = null;
    this.strokeActive = false;
    this.historyVersion++;
  }

  // ── Brush engine ────────────────────────────────────────────────────────

  /**
   * Stamps a brush into the heightfield at world-space (cx, cz).
   * Depth is a positive magnitude for groove/line/raise/basin stamps; for
   * 'smooth' it is the blend strength per stamp (0..1).
   * All changes are grouped by beginStroke()/endStroke() when a stroke is active,
   * otherwise every call is its own undo step.
   */
  applyBrush(cx: number, cz: number, brush: BrushStamp): void {
    // Basin stamps follow large scaled object footprints (radius up to 0.95 m); every non-basin stamp keeps the 0.6 m cap.
    const maxRadius = brush.pattern === 'basin' ? 0.95 : 0.6;
    const R = clamp(brush.radius, 0.004, maxRadius);
    const depth = Math.abs(brush.depth);
    const wx0 = Math.max(cx - R, -SAND_HALF_W);
    const wx1 = Math.min(cx + R, SAND_HALF_W);
    const wz0 = Math.max(cz - R, -SAND_HALF_D);
    const wz1 = Math.min(cz + R, SAND_HALF_D);
    if (wx1 <= wx0 || wz1 <= wz0) return;
    // Snapshot before any sample is touched so undo really restores the previous state.
    const preSnapshot = this.strokeActive ? null : this.offsets.slice();
    const ix0 = Math.max(0, Math.floor((wx0 + SAND_HALF_W) / DX));
    const ix1 = Math.min(SAND_NX - 1, Math.ceil((wx1 + SAND_HALF_W) / DX));
    const iz0 = Math.max(0, Math.floor((wz0 + SAND_HALF_D) / DZ));
    const iz1 = Math.min(SAND_NZ - 1, Math.ceil((wz1 + SAND_HALF_D) / DZ));
    if (ix1 < ix0 || iz1 < iz0) return;

    const mode = brush.mode;
    const pattern = brush.pattern;
    const angle = brush.angle ?? 0;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const R2 = R * R;
    const depthClamped = clamp(depth, 0, 0.08);

    // Precomputed constants per stamp kind.
    let spacing = Math.max(0.006, brush.spacing ?? (R * 0.28));
    let halfSpan = 0;
    let useParallel = false;
    if (mode === 'groove') {
      if (!pattern) {
        const tines = Math.max(1, Math.round(brush.tines ?? 1));
        const maxTines = Math.max(1, 2 * Math.floor((R * 0.86) / spacing) + 1);
        const nTines = Math.min(tines, maxTines);
        halfSpan = ((nTines - 1) / 2) * spacing;
        useParallel = true;
      } else if (pattern === 'lines') {
        const maxTines = Math.max(1, 2 * Math.floor((R * 0.86) / spacing) + 1);
        halfSpan = ((maxTines - 1) / 2) * spacing;
        useParallel = true;
      }
    }
    const lineHalfWidth = Math.max(0.0035, brush.spacing ?? R * 0.2);
    const waveLen = spacing * 5.2;
    const waveAmp = spacing * 0.62;
    const wavePhase = brush.phase ?? 0;
    const smoothAlpha = clamp(depth, 0.02, 0.95);
    let changed = false;

    for (let iz = iz0; iz <= iz1; iz++) {
      const dz = -SAND_HALF_D + iz * DZ - cz;
      const row = iz * SAND_NX;
      for (let ix = ix0; ix <= ix1; ix++) {
        const dx = -SAND_HALF_W + ix * DX - cx;
        const r2 = dx * dx + dz * dz;
        if (r2 > R2) continue;
        const u = Math.sqrt(r2) / R;
        const idx = row + ix;
        const cur = this.offsets[idx];

        if (mode === 'raise') {
          const k = 1 - u * u;
          const next = clamp(cur + depthClamped * k * k, SAND_MIN_OFFSET, SAND_MAX_OFFSET);
          if (next !== cur) {
            this.offsets[idx] = next;
            changed = true;
          }
          continue;
        }

        if (mode === 'smooth') {
          const k = 1 - u * u;
          const next = clamp(cur - cur * smoothAlpha * k * k, SAND_MIN_OFFSET, SAND_MAX_OFFSET);
          if (next !== cur) {
            this.offsets[idx] = next;
            changed = true;
          }
          continue;
        }

        if (mode === 'line') {
          const s = -dx * sinA + dz * cosA;
          const d = Math.abs(s);
          let target = 0;
          let reach = 0;
          if (d < lineHalfWidth) {
            const q = d / lineHalfWidth;
            target = -depthClamped * Math.pow(1 - q * q, 1.35);
            reach = 1;
          } else if (d < lineHalfWidth * 2.6) {
            const q = (d - lineHalfWidth) / (lineHalfWidth * 0.8);
            target = depthClamped * 0.3 * Math.exp(-q * q);
            reach = 1;
          }
          if (reach === 0) continue;
          const mask = smoothstep(1.0, 0.78, u);
          const next = clamp(cur + (target - cur) * 0.88 * mask, SAND_MIN_OFFSET, SAND_MAX_OFFSET);
          if (next !== cur) {
            this.offsets[idx] = next;
            changed = true;
          }
          continue;
        }

        // mode === 'groove'
        let target = 0;
        let mask = 1;
        if (useParallel) {
          const s = -dx * sinA + dz * cosA;
          if (halfSpan <= 0) {
            if (Math.abs(s) > spacing * 0.5) continue;
          } else if (Math.abs(s) > halfSpan + spacing * 0.5) {
            continue;
          }
          target = -depthClamped * (0.55 + 0.85 * Math.cos((TAU * s) / spacing));
          mask = smoothstep(1.0, 0.8, u);
        } else if (pattern === 'rings') {
          const r = Math.sqrt(r2);
          target = -depthClamped * (0.55 + 0.85 * Math.cos((TAU * r) / spacing));
          mask = smoothstep(1.0, 0.84, u);
        } else if (pattern === 'wave') {
          const s = -dx * sinA + dz * cosA;
          const t = dx * cosA + dz * sinA;
          const sw = s - waveAmp * Math.sin((TAU * t) / waveLen + wavePhase);
          target = -depthClamped * (0.55 + 0.85 * Math.cos((TAU * sw) / spacing));
          mask = smoothstep(1.0, 0.82, u);
        } else if (pattern === 'spiral') {
          const r = Math.sqrt(r2);
          const theta = Math.atan2(dz, dx);
          const k = spacing * 0.32;
          const fadeCenter = smoothstep(0, k, r);
          target = -depthClamped * (0.55 + 0.85 * Math.cos((TAU * r) / spacing - theta)) * fadeCenter;
          mask = smoothstep(1.0, 0.84, u);
        } else if (pattern === 'basin') {
          // Smooth bowl with a low displaced rim — used for object footprints.
          // Blend factor is 1 inside the basin so the centre drops by the full stamp depth (~8 mm).
          const bowl = Math.pow(1 - u * u, 1.7);
          const rim = 0.38 * Math.exp(-Math.pow((u - 0.88) / 0.1, 2));
          target = depthClamped * (-bowl + rim);
          mask = smoothstep(1.0, 0.9, u);
        } else {
          continue;
        }
        const blend = pattern === 'basin' ? mask : 0.86 * mask;
        const next = clamp(cur + (target - cur) * blend, SAND_MIN_OFFSET, SAND_MAX_OFFSET);
        if (next !== cur) {
          this.offsets[idx] = next;
          changed = true;
        }
      }
    }

    if (changed) {
      this.commitChange(preSnapshot);
      this.markDirty(ix0, ix1, iz0, iz1);
      this.version++;
    }
  }

  // ── Serialization ───────────────────────────────────────────────────────

  /**
   * Compresses the heightfield into a compact base64 string.
   *   quantize to 0.02 mm -> zigzag delta -> base varints -> optionally byte-RLE.
   * 0.02 mm is far below what is visible, so a reloaded garden is visually
   * identical; deserialize() puts samples on the same quantization grid, so
   * serialize -> deserialize -> serialize is byte-identical.
   */
  serialize(): string {
    const count = SAND_NX * SAND_NZ;
    const raw: number[] = [];
    let prev = 0;
    for (let i = 0; i < count; i++) {
      const q = Math.round(this.offsets[i] * QUANT_SCALE);
      let delta = q - prev;
      prev = q;
      let zz = ((delta << 1) ^ (delta >> 31)) >>> 0;
      while (zz >= 0x80) {
        raw.push((zz & 0x7f) | 0x80);
        zz >>>= 7;
      }
      raw.push(zz);
    }

    // Byte-level RLE: [count, value] pairs (count 1..255).
    const rle: number[] = [];
    for (let i = 0; i < raw.length; ) {
      const v = raw[i];
      let run = 1;
      while (i + run < raw.length && raw[i + run] === v && run < 255) run++;
      rle.push(run, v);
      i += run;
    }
    const useRle = rle.length < raw.length;
    const payload = useRle ? rle : raw;
    const bytes = new Uint8Array(5 + payload.length);
    bytes[0] = SAND_NX & 0xff;
    bytes[1] = (SAND_NX >> 8) & 0xff;
    bytes[2] = SAND_NZ & 0xff;
    bytes[3] = (SAND_NZ >> 8) & 0xff;
    bytes[4] = useRle ? 1 : 0;
    bytes.set(payload, 5);
    return FORMAT_PREFIX + bytesToBase64(bytes);
  }

  /** Restores a heightfield produced by serialize(). Clears undo history. Throws on malformed data. */
  deserialize(data: string): void {
    if (typeof data !== 'string' || !data.startsWith(FORMAT_PREFIX)) {
      throw new Error('Unsupported sand data format');
    }
    let bytes: Uint8Array;
    try {
      bytes = base64ToBytes(data.slice(FORMAT_PREFIX.length));
    } catch {
      throw new Error('Corrupt sand data (base64)');
    }
    if (bytes.length < 6) throw new Error('Corrupt sand data (too short)');
    const nx = bytes[0] | (bytes[1] << 8);
    const nz = bytes[2] | (bytes[3] << 8);
    if (nx !== SAND_NX || nz !== SAND_NZ) throw new Error(`Incompatible sand grid ${nx}x${nz}`);
    const flags = bytes[4];
    let payload: Uint8Array;
    if (flags === 1) {
      const out: number[] = [];
      for (let i = 5; i < bytes.length; i += 2) {
        if (i + 1 >= bytes.length) throw new Error('Corrupt RLE stream');
        const count = bytes[i];
        const value = bytes[i + 1];
        for (let k = 0; k < count; k++) out.push(value);
        if (out.length > 4_000_000) throw new Error('Corrupt RLE stream (too long)');
      }
      payload = Uint8Array.from(out);
    } else if (flags === 0) {
      payload = bytes.subarray(5);
    } else {
      throw new Error('Unknown sand compression flag');
    }

    const count = SAND_NX * SAND_NZ;
    const offsets = new Float32Array(count);
    let p = 0;
    let prev = 0;
    for (let i = 0; i < count; i++) {
      let zz = 0;
      let shift = 0;
      for (;;) {
        // Valid deltas need at most 2 bytes (max ±7250 units); reject any 5th byte so
        // `<< shift` can never overflow 32 bits on malformed input.
        if (p >= payload.length || shift > 21) throw new Error('Corrupt sand data (varint)');
        const b = payload[p++];
        zz |= (b & 0x7f) << shift;
        if ((b & 0x80) === 0) break;
        shift += 7;
      }
      const delta = (zz >>> 1) ^ -(zz & 1);
      prev += delta;
      // Malformed deltas must not restore heights the brush engine could never produce.
      const value = Math.fround(prev / QUANT_SCALE);
      offsets[i] = clamp(value, SAND_MIN_OFFSET, SAND_MAX_OFFSET);
    }
    if (p !== payload.length) throw new Error('Corrupt sand data (trailing bytes)');

    this.offsets.set(offsets);
    this.clearHistory();
    this.version++;
    this.markFullDirty();
  }

  /** Cheap checksum used by the selftest (sum of absolute offsets in micrometres). */
  checksum(): number {
    let sum = 0;
    for (let i = 0; i < this.offsets.length; i++) sum += Math.abs(this.offsets[i]);
    return Math.round(sum * 1e6);
  }
}
