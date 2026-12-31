import type { BrushStamp } from './sand';

export type ToolId = 'rake' | 'round-rake' | 'smooth' | 'stick' | 'mound' | 'pattern';
export type PatternPreset = 'wave' | 'spiral' | 'lines';

export interface ToolDef {
  id: ToolId;
  label: string;
  hotkey: string;
  description: string;
  /** Inline SVG icon (procedural, no external assets). */
  icon: string;
  /** Single-click stamp tools do not repeat along a drag. */
  singleStamp: boolean;
}

export interface BrushSettings {
  tineSpacingMm: number;
  widthPercent: number;
  pattern: PatternPreset;
}

export const DEFAULT_BRUSH_SETTINGS: BrushSettings = {
  tineSpacingMm: 32,
  widthPercent: 100,
  pattern: 'wave',
};

const ic = (paths: string): string =>
  `<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

export const TOOLS: ToolDef[] = [
  {
    id: 'rake',
    label: 'Wooden Rake',
    hotkey: '1',
    description: 'Parallel tine grooves',
    icon: ic('<path d="M12 13v8"/><path d="M4 6h16"/><path d="M6 6l1.6 7M10 6l.8 7M14 6l-.8 7M18 6l-1.6 7"/>'),
    singleStamp: false,
  },
  {
    id: 'round-rake',
    label: 'Round Rake',
    hotkey: '2',
    description: 'Concentric circles',
    icon: ic('<circle cx="12" cy="12" r="8.2"/><circle cx="12" cy="12" r="4.8"/><circle cx="12" cy="12" r="1.2"/>'),
    singleStamp: true,
  },
  {
    id: 'smooth',
    label: 'Smoothing Rake',
    hotkey: '3',
    description: 'Flatten and level',
    icon: ic('<path d="M3 7c2.2-2.4 4.6 2.4 7 0s4.8 2.4 7 0 2.4-1.4 4 0"/><path d="M3 12.5h18"/><path d="M3 18h18"/>'),
    singleStamp: false,
  },
  {
    id: 'stick',
    label: 'Stick',
    hotkey: '4',
    description: 'Freehand writing',
    icon: ic('<path d="M5 19L18.5 5.5"/><path d="M15.5 4.5l4 4"/><path d="M4 20c2.8-.5 4-1.8 4.8-3.8"/>'),
    singleStamp: false,
  },
  {
    id: 'mound',
    label: 'Mound',
    hotkey: '5',
    description: 'Raise a smooth hill',
    icon: ic('<path d="M2.5 18.5c2.8 0 4.2-9.5 8-9.5s4.6 9.5 7.2 9.5"/><path d="M15 18.5c1.4 0 2.2-3.6 3.9-3.6 1.2 0 1.8 1.7 2.6 3.6"/>'),
    singleStamp: false,
  },
  {
    id: 'pattern',
    label: 'Pattern Stamp',
    hotkey: '6',
    description: 'Wave · spiral · lines',
    icon: ic('<path d="M12 12a1.6 1.6 0 1 1 1.6 1.6 3.2 3.2 0 1 1-3.2-3.2 4.8 4.8 0 1 1 4.8 4.8 6.4 6.4 0 1 0-6.4-6.4"/><path d="M18.5 5.5a9 9 0 1 1-13 0"/>'),
    singleStamp: true,
  },
];

export const TOOL_IDS: ToolId[] = TOOLS.map((t) => t.id);

export function getTool(id: string): ToolDef {
  return TOOLS.find((t) => t.id === id) ?? TOOLS[0];
}

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

/** Typical world-space distance between consecutive stamps while dragging. */
export function stampSpacingFor(tool: ToolId, settings: BrushSettings): number {
  const w = settings.widthPercent / 100;
  switch (tool) {
    case 'rake':
      return 0.016 + 0.006 * w;
    case 'smooth':
      return 0.03 * w;
    case 'stick':
      return 0.013 * w;
    case 'mound':
      return 0.03 * w;
    default:
      return Number.POSITIVE_INFINITY;
  }
}

/** Pattern stamps are capped at 0.45 m radius; the brush preview ring uses this exact radius. */
export const PATTERN_MAX_RADIUS = 0.45;
/** Object footprint depression: ~8 mm deep, radius = footprint × 1.15 (Iteration-2 spec). */
export const OBJECT_DEPRESSION_DEPTH = 0.008;
export const OBJECT_DEPRESSION_RADIUS_FACTOR = 1.15;
/** Mound stamp: tuned so one drag at 100% width raises a ~2 cm smooth hill. */
export const MOUND_STAMP_DEPTH = 0.0035;

/**
 * Sand depression pressed in around an object's footprint: a smooth bowl with a
 * low displaced rim (BrushStamp mode 'groove', pattern 'basin'). Used by Build
 * Mode on placement and after a move drag. Radius = footprint × 1.15 m, depth ≈ 8 mm.
 */
export function createObjectDepression(footprintRadius: number, strength = 1): BrushStamp {
  const footprint = clamp(footprintRadius, 0.04, 0.8);
  return {
    radius: footprint * OBJECT_DEPRESSION_RADIUS_FACTOR,
    depth: OBJECT_DEPRESSION_DEPTH * clamp(strength, 0.1, 1.5),
    mode: 'groove',
    pattern: 'basin',
    angle: 0,
  };
}

/**
 * Turns the active tool plus UI settings and stroke direction into a BrushStamp.
 * Every tool feeds SandField.applyBrush through this single path.
 */
export function createBrushStamp(tool: ToolId, angle: number, settings: BrushSettings): BrushStamp {
  const w = clamp(settings.widthPercent / 100, 0.5, 1.8);
  const spacing = clamp(settings.tineSpacingMm / 1000, 0.012, 0.07);

  switch (tool) {
    case 'rake': {
      const tines = clamp(Math.round(7 * w), 4, 12);
      const halfSpan = ((tines - 1) / 2) * spacing;
      // Head radius wraps the outermost tines plus their shoulders; edge fades over the last 18%.
      const radius = clamp((halfSpan + spacing * 0.48) / 0.82, 0.075, 0.32);
      return { radius, depth: 0.0058, tines, spacing, angle, mode: 'groove' };
    }
    case 'round-rake': {
      const radius = clamp(0.1 + 0.1 * w, 0.13, 0.31);
      return { radius, depth: 0.0054, spacing, angle: 0, mode: 'groove', pattern: 'rings' };
    }
    case 'smooth': {
      return { radius: clamp(0.16 * w, 0.1, 0.28), depth: 0.62, mode: 'smooth' };
    }
    case 'stick': {
      const radius = clamp(0.07 * w, 0.05, 0.11);
      return { radius, depth: 0.0074, spacing: clamp(0.0112 * w, 0.006, 0.02), angle, mode: 'line' };
    }
    case 'mound': {
      return { radius: clamp(0.16 * w, 0.1, 0.3), depth: MOUND_STAMP_DEPTH, mode: 'raise', angle };
    }
    case 'pattern': {
      const radius = clamp(0.3 * w, 0.2, PATTERN_MAX_RADIUS);
      return {
        radius,
        depth: 0.0055,
        spacing,
        mode: 'groove',
        pattern: settings.pattern,
        angle: settings.pattern === 'wave' ? 0.24 : 0,
      };
    }
  }
}
