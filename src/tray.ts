import * as THREE from 'three';

/**
 * Hard dimensions of the original tray footprint (metres). These remain the
 * source of truth for placement bounds, collision and sand geometry — the
 * visible wooden sandbox frame was removed in O3.5 (player order: no frame,
 * no replacement edge; sand bounds/mechanics stay byte-identical).
 *  - outer footprint: 3.2 m x 2.2 m (legacy frame envelope; placement bounds)
 *  - sand opening: 3.0 m x 2.0 m, sand surface at y = 0.09 m
 */
export const TRAY = {
  outerW: 3.2,
  outerD: 2.2,
  frameH: 0.12,
  boardT: 0.08,
  lipW: 0.02,
  lipH: 0.08,
  sandW: 3.0,
  sandD: 2.0,
  sandY: 0.09,
  halfW: 1.5,
  halfD: 1.0,
} as const;

/**
 * O3.5 (player order, Jan 1 2027): the visible wooden sandbox frame is fully
 * removed — rails, rabbet lips, walnut floor and corner pins are gone, with no
 * replacement edge geometry. The sand bed, heightfield, bounds and all
 * placement/raking mechanics are byte-identical (sand mesh lives in main.ts).
 *
 * Returns an empty named group so `scene.getObjectByName('tray')` and the
 * pointer-occlusion raycast in main.ts keep working unchanged.
 */
export function buildTray(): THREE.Group {
  const tray = new THREE.Group();
  tray.name = 'tray';
  return tray;
}
