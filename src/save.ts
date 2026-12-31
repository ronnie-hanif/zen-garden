import type { LightingPreset } from './lighting';
import type { PlacedObject } from './objects';

/**
 * A saved garden. version: 1 is a contract — never change this shape without a
 * migration. `sand` is the compressed heightfield from SandField.serialize();
 * `thumbnail` is a JPEG/PNG data URL captured from the WebGL/WebGPU canvas at save time.
 */
export interface GardenSave {
  version: 1;
  name: string;
  savedAt: number;
  sand: string;
  objects: PlacedObject[];
  lighting: LightingPreset;
  camera: { x: number; y: number; z: number; tx: number; ty: number; tz: number };
  thumbnail?: string;
}

const SAVES_KEY = 'zen-garden.saves.v1';
const AUTOSAVE_KEY = 'zen-garden.autosave.v1';
const LIGHTING_PRESETS: LightingPreset[] = ['morning', 'noon', 'golden', 'moonlit'];
const SAFE_THUMB = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/;

/** In-memory fallback if localStorage is unavailable (e.g. privacy mode). */
const memory = new Map<string, string>();

function lsGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return memory.get(key) ?? null;
  }
}

function lsSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
    memory.delete(key);
  } catch (err) {
    // Re-throw quota errors so the caller can tell the user their garden was not saved.
    if (err instanceof DOMException && (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED')) {
      throw new Error('Local storage is full — delete an old garden and try again');
    }
    memory.set(key, value);
  }
}

function lsRemove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
  memory.delete(key);
}

export function normalizeGardenName(raw: string): string {
  const cleaned = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48);
  return cleaned || 'Untitled Garden';
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Shape validation for files and autosave payloads. Throws nothing. */
export function isValidGarden(data: unknown): data is GardenSave {
  if (!data || typeof data !== 'object') return false;
  const d = data as Record<string, unknown>;
  if (d.version !== 1) return false;
  if (typeof d.name !== 'string' || typeof d.savedAt !== 'number' || !Number.isFinite(d.savedAt)) return false;
  if (typeof d.sand !== 'string' || d.sand.length < 16) return false;
  if (!LIGHTING_PRESETS.includes(d.lighting as LightingPreset)) return false;
  const cam = d.camera as Record<string, unknown> | undefined;
  if (!cam || typeof cam !== 'object') return false;
  if (!['x', 'y', 'z', 'tx', 'ty', 'tz'].every((k) => typeof cam[k] === 'number' && Number.isFinite(cam[k] as number))) return false;
  if (!Array.isArray(d.objects)) return false;
  for (const item of d.objects) {
    if (!item || typeof item !== 'object') return false;
    const o = item as Record<string, unknown>;
    if (typeof o.id !== 'string' || o.id.length === 0) return false;
    if (typeof o.type !== 'string' || o.type.length === 0) return false;
    if (!['x', 'z', 'rotationY', 'scale'].every((k) => typeof o[k] === 'number' && Number.isFinite(o[k] as number))) return false;
  }
  if (d.thumbnail !== undefined && typeof d.thumbnail !== 'string') return false;
  return true;
}

function readAll(): Record<string, GardenSave> {
  const raw = lsGet(SAVES_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, GardenSave> = {};
    for (const [name, value] of Object.entries(parsed)) {
      if (isValidGarden(value)) out[name] = value;
    }
    return out;
  } catch {
    console.warn('[zen] Saved gardens store was corrupt; ignoring it.');
    return {};
  }
}

function writeAll(all: Record<string, GardenSave>): void {
  lsSet(SAVES_KEY, JSON.stringify(all));
}

/** Returns `base` if free, otherwise the next free "base 2", "base 3", … name. */
export function uniqueGardenName(base: string, existing: Set<string>): string {
  const clean = normalizeGardenName(base);
  if (!existing.has(clean)) return clean;
  for (let i = 2; i < 1000; i++) {
    const suffix = ` ${i}`;
    const candidate = `${clean.slice(0, 48 - suffix.length).trimEnd()}${suffix}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${clean.slice(0, 36)} ${Date.now().toString(36)}`;
}

export interface RenameResult {
  ok: boolean;
  error?: string;
  save?: GardenSave;
}

export const saves = {
  /** All explicitly saved gardens, newest first. */
  list(): GardenSave[] {
    return Object.values(readAll()).sort((a, b) => b.savedAt - a.savedAt || a.name.localeCompare(b.name));
  },

  load(name: string): GardenSave | null {
    const all = readAll();
    return all[name] ? clone(all[name]) : null;
  },

  /** Creates or updates a named garden. Throws if storage is full. */
  store(save: GardenSave): GardenSave {
    if (!isValidGarden(save)) throw new Error('Save data is not a valid version 1 garden');
    const all = readAll();
    const clean: GardenSave = {
      version: 1,
      name: normalizeGardenName(save.name),
      savedAt: save.savedAt,
      sand: save.sand,
      objects: clone(save.objects),
      lighting: save.lighting,
      camera: { ...save.camera },
    };
    if (save.thumbnail && SAFE_THUMB.test(save.thumbnail)) clean.thumbnail = save.thumbnail;
    all[clean.name] = clean;
    writeAll(all);
    return clone(clean);
  },

  remove(name: string): boolean {
    const all = readAll();
    if (!all[name]) return false;
    delete all[name];
    writeAll(all);
    return true;
  },

  /** Duplicates a saved garden under a new unique "… copy" name. */
  duplicate(name: string): GardenSave | null {
    const all = readAll();
    const src = all[name];
    if (!src) return null;
    const newName = uniqueGardenName(`${src.name} copy`, new Set(Object.keys(all)));
    const copy: GardenSave = { ...clone(src), name: newName, savedAt: Date.now() };
    all[newName] = copy;
    writeAll(all);
    return clone(copy);
  },

  /** Renames in place, refusing to overwrite another garden. */
  rename(oldName: string, newName: string): RenameResult {
    const all = readAll();
    const src = all[oldName];
    if (!src) return { ok: false, error: 'Garden not found' };
    const target = normalizeGardenName(newName);
    if (target === oldName) return { ok: true, save: clone(src) };
    if (all[target]) return { ok: false, error: 'A garden with that name already exists' };
    delete all[oldName];
    src.name = target;
    all[target] = src;
    writeAll(all);
    return { ok: true, save: clone(src) };
  },

  /** Single-file JSON export of a saved garden (pretty-printed). */
  exportJSON(name: string): string | null {
    const save = this.load(name);
    return save ? JSON.stringify(save, null, 2) : null;
  },

  /**
   * Imports a version 1 garden from JSON. Invalid files throw with a readable
   * message. Name collisions are resolved by appending " (imported)" + number so
   * an existing garden is never silently overwritten.
   */
  importJSON(json: string): GardenSave {
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      throw new Error('That file is not valid JSON');
    }
    if (parsed && typeof parsed === 'object' && (parsed as Record<string, unknown>).version !== 1) {
      throw new Error('Unsupported garden version (expected version 1)');
    }
    if (!isValidGarden(parsed)) throw new Error('That file is not a Zen Garden save');
    const all = readAll();
    const base = normalizeGardenName(parsed.name);
    const finalName = all[base] ? uniqueGardenName(`${base} (imported)`, new Set(Object.keys(all))) : base;
    const imported: GardenSave = {
      version: 1,
      name: finalName,
      savedAt: Date.now(),
      sand: parsed.sand,
      objects: clone(parsed.objects),
      lighting: parsed.lighting,
      camera: { ...parsed.camera },
    };
    if (parsed.thumbnail && SAFE_THUMB.test(parsed.thumbnail)) imported.thumbnail = parsed.thumbnail;
    all[finalName] = imported;
    writeAll(all);
    return clone(imported);
  },
};

/** Draft autosave slot: written every 30 s and on unload, separate from the gallery. */
export const autosave = {
  write(save: GardenSave): void {
    try {
      lsSet(AUTOSAVE_KEY, JSON.stringify(save));
    } catch (err) {
      console.warn('[zen] Autosave failed:', err);
    }
  },
  read(): GardenSave | null {
    const raw = lsGet(AUTOSAVE_KEY);
    if (!raw) return null;
    try {
      const parsed: unknown = JSON.parse(raw);
      return isValidGarden(parsed) ? parsed : null;
    } catch {
      return null;
    }
  },
  clear(): void {
    lsRemove(AUTOSAVE_KEY);
  },
};
