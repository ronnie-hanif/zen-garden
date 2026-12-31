import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { createWoodTextures } from './procedural';

/**
 * Hard dimensions of the tray (metres). These are the source of truth for all
 * placement bounds and art review.
 *  - outer: 3.2 m x 2.2 m
 *  - frame: 0.12 m tall, main boards 0.08 m thick, plus a 0.02 m inner rabbet lip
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

function woodMaterial(
  textures: ReturnType<typeof createWoodTextures>,
  repeat: [number, number],
  rotation: number,
  color = '#ffffff',
): THREE.MeshStandardMaterial {
  const map = textures.map.clone();
  const normalMap = textures.normalMap.clone();
  const roughnessMap = textures.roughnessMap.clone();
  for (const t of [map, normalMap, roughnessMap]) {
    t.repeat.set(repeat[0], repeat[1]);
    t.rotation = rotation;
    t.center.set(0.5, 0.5);
    t.needsUpdate = true;
  }
  return new THREE.MeshStandardMaterial({
    map,
    normalMap,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughnessMap,
    roughness: 1,
    metalness: 0,
    color,
  });
}

/**
 * Builds the walnut tray: 3.2 m x 2.2 m outer footprint, 0.12 m tall frame,
 * 0.08 m thick main boards with a 0.02 m inner lip framing the 3.0 m x 2.0 m sand bed.
 */
export function buildTray(): THREE.Group {
  const tray = new THREE.Group();
  tray.name = 'tray';

  const longTex = createWoodTextures(5);
  const shortTex = createWoodTextures(17);
  // 3.2 m walnut boards: the long rails read as one continuous board with subtle grain repeats.
  const longMat = woodMaterial(longTex, [2.2, 1.1], 0, '#ffffff');
  const shortMat = woodMaterial(shortTex, [1.5, 1.1], Math.PI / 2, '#f4eee6');
  const lipMat = woodMaterial(longTex, [2.4, 0.8], 0, '#d6c2ad');
  const baseMat = new THREE.MeshStandardMaterial({ color: '#3a281a', roughness: 0.88, metalness: 0 });

  const bevel = 0.007;
  const addBoard = (
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    mat: THREE.Material,
    name: string,
  ): void => {
    const geo = new RoundedBoxGeometry(w, h, d, 2, bevel);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = name;
    tray.add(mesh);
  };

  const railH = TRAY.frameH;
  const railY = railH / 2;
  const railCenter = TRAY.halfD + TRAY.lipW + TRAY.boardT / 2; // 1.06 m from centre
  // Long rails: 3.2 m long, 0.08 m thick, 0.12 m tall.
  addBoard(TRAY.outerW, railH, TRAY.boardT, 0, railY, railCenter, longMat, 'frame-front');
  addBoard(TRAY.outerW, railH, TRAY.boardT, 0, railY, -railCenter, longMat, 'frame-back');
  // Short rails: 0.08 m thick, spanning between the long rails.
  const shortLen = railCenter * 2 - TRAY.boardT; // 2.04 m
  const sideCenter = TRAY.halfW + TRAY.lipW + TRAY.boardT / 2; // 1.56 m from centre
  addBoard(TRAY.boardT, railH, shortLen, sideCenter, railY, 0, shortMat, 'frame-right');
  addBoard(TRAY.boardT, railH, shortLen, -sideCenter, railY, 0, shortMat, 'frame-left');

  // Inner rabbet lip: 0.02 m wide, fills the gap between sand bed and main boards.
  const lipY = TRAY.frameH - TRAY.lipH / 2 - 0.002;
  addBoard(TRAY.sandW, TRAY.lipH, TRAY.lipW, 0, lipY, TRAY.halfD + TRAY.lipW / 2, lipMat, 'lip-front');
  addBoard(TRAY.sandW, TRAY.lipH, TRAY.lipW, 0, lipY, -(TRAY.halfD + TRAY.lipW / 2), lipMat, 'lip-back');
  addBoard(TRAY.lipW, TRAY.lipH, TRAY.sandD, TRAY.halfW + TRAY.lipW / 2, lipY, 0, lipMat, 'lip-right');
  addBoard(TRAY.lipW, TRAY.lipH, TRAY.sandD, -(TRAY.halfW + TRAY.lipW / 2), lipY, 0, lipMat, 'lip-left');

  // Tray floor under the sand.
  const floor = new THREE.Mesh(
    new RoundedBoxGeometry(TRAY.outerW - 0.04, 0.04, TRAY.outerD - 0.04, 2, 0.008),
    baseMat,
  );
  floor.position.y = 0.02;
  floor.receiveShadow = true;
  floor.castShadow = true;
  floor.name = 'tray-floor';
  tray.add(floor);

  // Small dark brass corner pins, one per joint (0.012 m radius) — tactile detail.
  const pinMat = new THREE.MeshStandardMaterial({ color: '#8d7753', roughness: 0.42, metalness: 0.65 });
  const pinGeo = new THREE.CylinderGeometry(0.012, 0.012, 0.004, 16);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const pin = new THREE.Mesh(pinGeo, pinMat);
      pin.position.set(sx * (sideCenter + 0.012), TRAY.frameH + 0.001, sz * (railCenter + 0.012));
      pin.castShadow = false;
      pin.receiveShadow = true;
      tray.add(pin);
    }
  }

  return tray;
}
