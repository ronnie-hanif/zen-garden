/**
 * Ethereal world dressing — puts the tray IN a world instead of a void.
 *
 *  - Distant garden silhouettes (hills, hedges, conifers, a pagoda-roof hint) in three
 *    depth layers, flat-shaded and faded by the preset's fog into the backdrop horizon.
 *  - One overhanging procedural branch anchored outside the back-right corner of the tray:
 *    cherry blossom for Morning / Golden Hour, pine for Noon / Moonlit. It casts dappled
 *    shade across the tray corner through the real sun shadow map.
 *  - Soft additive sun/moon halo sprite (faked highlight bloom; no post-processing).
 *
 * Everything is procedural geometry + canvas textures; nothing is loaded from disk or network.
 * Lighting colours come from scene.userData.worldPalette / glow / sunPosition set by applyLighting().
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createSoftGlowTexture, mulberry32 } from './procedural';
import type { LightingPreset } from './lighting';

type LayerKey = 'near' | 'mid' | 'far';

interface Layer {
  material: THREE.MeshBasicMaterial;
  group: THREE.Group;
}

export interface WorldInfo {
  silhouettes: number;
  layers: number;
  branch: 'blossom' | 'pine';
  glow: boolean;
  fog: boolean;
}

export interface WorldDressing {
  update(preset: LightingPreset): void;
  info(): WorldInfo;
  group: THREE.Group;
}

/** Places a geometry in local silhouette space via a compose matrix. */
function placeGeo(
  geo: THREE.BufferGeometry,
  x: number,
  y: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  rotY = 0,
): THREE.BufferGeometry {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY),
    new THREE.Vector3(sx, sy, sz),
  );
  geo.applyMatrix4(m);
  return geo;
}

/** Deformed rounded canopy sphere (indexed, smooth enough to read as billowing foliage). */
function canopyGeo(radius: number, squash: number, seed: number): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, 14, 10);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const n =
      1 +
      0.16 * Math.sin(x * 2.7 + y * 2.1 + seed) +
      0.09 * Math.sin(z * 4.3 - x * 3.1 + seed * 1.7) +
      0.05 * Math.sin(y * 6.1 + z * 5.3 + seed * 0.6);
    p.setXYZ(i, x * n * radius, y * n * squash, z * n * radius);
  }
  p.needsUpdate = true;
  g.computeVertexNormals();
  return g;
}

/** Displaced hill dome: stretched hemisphere with soft ridgeline variation. */
function hillGeo(w: number, h: number, depth: number, seed: number): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const ridge = 1 + 0.12 * Math.sin(x * 4.2 + seed) + 0.07 * Math.sin(z * 5.5 + seed * 1.9);
    p.setXYZ(i, x * w * 0.5, y * h * ridge, z * depth);
  }
  p.needsUpdate = true;
  g.computeVertexNormals();
  return g;
}

/**
 * Builds one depth ring of richer garden silhouettes around the tray (deterministic).
 * Every silhouette is merged into one indexed BufferGeometry (one draw call per item):
 *  - displaced hills, some with a secondary ridge
 *  - broadleaf / hedge masses: 4-6 overlapping deformed canopy spheres + a small trunk
 *  - layered conifers: trunk + 4 stacked cone tiers tapering to a spire
 *  - pagoda hint: base, two stacked upturned eaves and finial
 */
function buildSilhouetteLayer(
  material: THREE.MeshBasicMaterial,
  seed: number,
  inner: number,
  outer: number,
  count: number,
): THREE.Group {
  const rnd = mulberry32(seed);
  const group = new THREE.Group();
  const addMerged = (x: number, z: number, parts: THREE.BufferGeometry[]): void => {
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const m = new THREE.Mesh(merged, material);
    m.position.set(x, 0, z);
    m.rotation.y = rnd() * Math.PI * 2;
    m.castShadow = false;
    m.receiveShadow = false;
    m.matrixAutoUpdate = false;
    m.updateMatrix();
    group.add(m);
  };

  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2 + (rnd() - 0.5) * 0.34;
    const radius = inner + rnd() * (outer - inner);
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    const kind = rnd();
    if (kind < 0.36) {
      // Low ridged hill (6-11 m wide, 0.8-2.1 m tall), sometimes with a secondary ridge.
      const w = 6 + rnd() * 5;
      const h = 0.8 + rnd() * 1.3;
      const depth = w * 0.4 * (0.7 + rnd() * 0.5);
      const parts = [placeGeo(hillGeo(w, h, depth, seed + i * 11), 0, -0.05, 0, 1, 1, 1)];
      if (rnd() < 0.55) {
        const w2 = w * (0.45 + rnd() * 0.25);
        const h2 = h * (0.55 + rnd() * 0.3);
        parts.push(placeGeo(hillGeo(w2, h2, depth * 0.75, seed + i * 11 + 5), (rnd() - 0.5) * w * 0.8, -0.05, (rnd() - 0.5) * depth, 1, 1, 1));
      }
      addMerged(x, z, parts);
    } else if (kind < 0.62) {
      // Broadleaf / hedge mass: 4-6 billowing canopy lobes + small trunk (2.5-4 m across).
      const s = 1.0 + rnd() * 1.3;
      const parts: THREE.BufferGeometry[] = [];
      parts.push(
        placeGeo(
          new THREE.CylinderGeometry(0.1 * s, 0.18 * s, s * 0.9, 8),
          0,
          s * 0.45,
          0,
          1,
          1,
          1,
        ),
      );
      const lobes = 4 + Math.floor(rnd() * 3);
      for (let k = 0; k < lobes; k++) {
        const a = rnd() * Math.PI * 2;
        const rr = (k === 0 ? 0 : 0.45 + rnd() * 0.6) * s;
        const rad = (k === 0 ? 0.95 : 0.55 + rnd() * 0.45) * s;
        const squash = rad * (0.72 + rnd() * 0.25);
        const cy = s * (0.85 + rnd() * 0.55);
        parts.push(placeGeo(canopyGeo(rad, squash, seed + i * 17 + k * 3), Math.cos(a) * rr, cy, Math.sin(a) * rr, 1, 1, 1));
      }
      addMerged(x, z, parts);
    } else if (kind < 0.9) {
      // Layered conifer: trunk + four stacked cone tiers (2.4-5.4 m tall, 0.55-1.1 m wide).
      const h = 2.4 + rnd() * 3.0;
      const w = 0.55 + rnd() * 0.55;
      const parts: THREE.BufferGeometry[] = [
        placeGeo(new THREE.CylinderGeometry(0.06 * w, 0.12 * w, h * 0.28, 7), 0, h * 0.14, 0, 1, 1, 1),
      ];
      const tiers = 4;
      for (let k = 0; k < tiers; k++) {
        const tierW = w * (1.0 - k * 0.19);
        const tierH = h * 0.34;
        const cy = h * (0.24 + k * 0.19) + tierH * 0.34;
        parts.push(placeGeo(new THREE.ConeGeometry(1, 1, 12), 0, cy, 0, tierW, tierH, tierW));
      }
      addMerged(x, z, parts);
    } else {
      // Pagoda hint: base, lower eave, upper body, upper eave and finial (1.2-2.2 m wide).
      const w = 1.2 + rnd() * 1.0;
      const parts: THREE.BufferGeometry[] = [
        placeGeo(new THREE.BoxGeometry(1, 1, 1), 0, w * 0.16, 0, w * 0.62, w * 0.32, w * 0.5),
        placeGeo(new THREE.ConeGeometry(1, 1, 8), 0, w * 0.45, 0, w * 0.82, w * 0.3, w * 0.72),
        placeGeo(new THREE.BoxGeometry(1, 1, 1), 0, w * 0.68, 0, w * 0.36, w * 0.24, w * 0.32),
        placeGeo(new THREE.ConeGeometry(1, 1, 8), 0, w * 0.92, 0, w * 0.62, w * 0.26, w * 0.58),
        placeGeo(new THREE.ConeGeometry(1, 1, 6), 0, w * 1.1, 0, w * 0.06, w * 0.18, w * 0.06),
      ];
      addMerged(x, z, parts);
    }
  }
  group.name = `silhouettes-${seed}`;
  return group;
}

/** Tapered branch tube from a list of control points (procedural, few segments). */
function branchTube(points: [number, number, number][], radius: number, material: THREE.Material, radial = 6): THREE.Mesh {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
  const geo = new THREE.TubeGeometry(curve, 22, radius, radial, false);
  const m = new THREE.Mesh(geo, material);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

interface BranchBuild {
  group: THREE.Group;
  kind: 'blossom' | 'pine';
}

/**
 * One overhanging branch entering from outside the back-right corner of the tray.
 * Real-world scale: main bough ~1.7 m long, 2.2 cm thick at the root; foliage clusters
 * sit 1.4–2.0 m above the ground and reach ~0.35 m over the tray's back-right corner.
 * Only the bough, twigs and foliage cast shadows (dappled shade through the gaps).
 */
function buildBranch(kind: 'blossom' | 'pine'): BranchBuild {
  const rnd = mulberry32(kind === 'blossom' ? 404 : 707);
  const group = new THREE.Group();
  group.name = `overhanging-${kind}`;

  const bark = new THREE.MeshStandardMaterial({
    color: kind === 'blossom' ? '#4b3a33' : '#463a30',
    roughness: 0.93,
    metalness: 0,
  });

  // Main bough: root outside the tray (x≈2.6, y≈0.72, z≈-0.12) arcs up and over the back-right corner.
  const bough: [number, number, number][] = [
    [2.62, 0.7, -0.12],
    [2.36, 1.12, -0.28],
    [2.06, 1.38, -0.42],
    [1.72, 1.52, -0.4],
    [1.42, 1.56, -0.3],
    [1.16, 1.5, -0.16],
  ];
  group.add(branchTube(bough, 0.022, bark, 7));

  // Grounded trunk + root flare anchoring the bough just outside the back-right tray corner,
  // so the branch reads connected instead of floating at Low Angle / Reset framings.
  // Real-world scale: visible trunk section ~1.3 m tall (ground level to the bough junction),
  // 0.10 m base diameter (radius 0.05), tapering to 0.068 m where it meets the bough.
  // The base sits at ground level (y≈0) after the group's -0.14 offset, and every trunk/root
  // point stays outside the tray footprint (x > 1.6, back-right corner side).
  // Trunk is positioned along the right edge outside the tray (x > 1.6) so it stays in the
  // Low Angle / Reset frame edge and visibly connects the bough to the ground.
  const trunkLower: [number, number, number][] = [
    [1.76, 0.14, -0.74],
    [1.72, 0.52, -0.68],
  ];
  const trunkMid: [number, number, number][] = [
    [1.72, 0.52, -0.68],
    [1.7, 0.92, -0.58],
    [1.72, 1.24, -0.5],
  ];
  const trunkUpper: [number, number, number][] = [
    [1.72, 1.24, -0.5],
    [1.74, 1.45, -0.42],
  ];
  // Overlapping tube segments share control points so the taper reads seamless; the top
  // point [1.74, 1.45, -0.42] lands on the bough's [2.06, 1.38, -0.42] / [1.72, 1.52, -0.4] span.
  group.add(branchTube(trunkLower, 0.05, bark, 7));
  group.add(branchTube(trunkMid, 0.042, bark, 7));
  group.add(branchTube(trunkUpper, 0.034, bark, 7));

  // Two short buttress roots at the base, spreading outward-down to ground level (~0.05 m diameter).
  const roots: [number, number, number][][] = [
    [
      [1.76, 0.36, -0.68],
      [1.7, 0.2, -0.78],
      [1.66, 0.14, -0.84],
    ],
    [
      [1.78, 0.3, -0.66],
      [1.86, 0.16, -0.84],
      [1.9, 0.12, -0.9],
    ],
  ];
  for (const pts of roots) group.add(branchTube(pts, 0.025, bark, 5));

  const twigs: [number, number, number][][] = [
    [
      [2.2, 1.3, -0.38],
      [2.05, 1.32, -0.82],
      [1.85, 1.28, -1.12],
    ],
    [
      [1.95, 1.46, -0.42],
      [1.98, 1.64, -0.78],
      [1.92, 1.72, -1.05],
    ],
    [
      [1.6, 1.56, -0.36],
      [1.45, 1.7, -0.66],
      [1.32, 1.75, -0.88],
    ],
    [
      [1.38, 1.55, -0.3],
      [1.34, 1.42, -0.02],
      [1.46, 1.34, 0.2],
    ],
    [
      [1.5, 1.55, -0.34],
      [1.6, 1.68, -0.05],
      [1.74, 1.74, 0.12],
    ],
  ];
  for (const pts of twigs) group.add(branchTube(pts, 0.008, bark, 5));

  // Cluster anchor points: twig tips + a few along the bough, biased over the back-right corner.
  const anchors: [number, number, number][] = [
    [1.85, 1.28, -1.12],
    [2.0, 1.48, -0.86],
    [1.92, 1.72, -1.05],
    [1.3, 1.73, -0.86],
    [1.46, 1.34, 0.2],
    [1.74, 1.74, 0.12],
    [2.06, 1.36, -0.6],
    [2.26, 1.26, -0.3],
    [1.16, 1.5, -0.16],
    [1.62, 1.64, -0.56],
    [1.36, 1.66, -0.68],
    [1.58, 1.48, 0.0],
  ];

  if (kind === 'blossom') {
    // Cherry blossom: many small rosettes (icosahedra) in petal pink / blush / cream.
    const perCluster = 12;
    const total = anchors.length * perCluster;
    // 3.8 cm diameter blossom rosette (0.019 m radius, low-poly icosahedron).
    const petalGeo = new THREE.IcosahedronGeometry(0.019, 0);
    const mat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.82,
      metalness: 0,
      emissive: '#e8b4c4',
      emissiveIntensity: 0.08,
    });
    const inst = new THREE.InstancedMesh(petalGeo, mat, total);
    inst.castShadow = true;
    inst.receiveShadow = false;
    inst.name = 'blossom-petals';
    const dummy = new THREE.Object3D();
    const palette = [new THREE.Color('#e8b4c4'), new THREE.Color('#f3d3dc'), new THREE.Color('#f7e6e2'), new THREE.Color('#dfa2b6')];
    let idx = 0;
    for (const [ax, ay, az] of anchors) {
      for (let i = 0; i < perCluster; i++) {
        const r = 0.02 + rnd() * 0.11;
        const a = rnd() * Math.PI * 2;
        const b = (rnd() - 0.5) * 1.5;
        dummy.position.set(ax + Math.cos(a) * r, ay + Math.sin(b) * r * 0.6 - 0.015, az + Math.sin(a) * r);
        dummy.rotation.set(rnd() * 3.1, rnd() * 3.1, rnd() * 3.1);
        const s = 0.7 + rnd() * 0.65;
        dummy.scale.set(s, s * 0.6, s);
        dummy.updateMatrix();
        inst.setMatrixAt(idx, dummy.matrix);
        inst.setColorAt(idx, palette[Math.floor(rnd() * palette.length)]);
        idx++;
      }
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    group.add(inst);
    // A few tiny soft leaves for contrast — 3 cm diameter (0.015 m radius).
    const leafGeo = new THREE.IcosahedronGeometry(0.015, 0);
    const leafMat = new THREE.MeshStandardMaterial({ color: '#7f9a6c', roughness: 0.9, metalness: 0 });
    const leaves = new THREE.InstancedMesh(leafGeo, leafMat, anchors.length * 2);
    leaves.castShadow = true;
    let li = 0;
    for (const [ax, ay, az] of anchors) {
      for (let i = 0; i < 2; i++) {
        dummy.position.set(ax + (rnd() - 0.5) * 0.2, ay + (rnd() - 0.5) * 0.09 - 0.035, az + (rnd() - 0.5) * 0.2);
        dummy.rotation.set(rnd() * 3.1, rnd() * 3.1, rnd() * 3.1);
        dummy.scale.set(1, 0.45, 0.7);
        dummy.updateMatrix();
        leaves.setMatrixAt(li++, dummy.matrix);
      }
    }
    leaves.instanceMatrix.needsUpdate = true;
    group.add(leaves);
  } else {
    // Pine: flat layered needle pads (squashed icosahedra) in sage/pine greens.
    const perCluster = 4;
    const total = anchors.length * perCluster;
    // 12.4 cm diameter pine needle pad (0.062 m radius, flattened icosahedron).
    const padGeo = new THREE.IcosahedronGeometry(0.062, 1);
    const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.94, metalness: 0 });
    const inst = new THREE.InstancedMesh(padGeo, mat, total);
    inst.castShadow = true;
    inst.receiveShadow = false;
    inst.name = 'pine-pads';
    const dummy = new THREE.Object3D();
    const palette = [new THREE.Color('#3e5c3a'), new THREE.Color('#4c6d45'), new THREE.Color('#55784e'), new THREE.Color('#466340')];
    let idx = 0;
    for (const [ax, ay, az] of anchors) {
      for (let i = 0; i < perCluster; i++) {
        dummy.position.set(ax + (rnd() - 0.5) * 0.17, ay + (rnd() - 0.5) * 0.06 - 0.015, az + (rnd() - 0.5) * 0.17);
        dummy.rotation.set(0, rnd() * 3.1, 0);
        const s = 0.72 + rnd() * 0.62;
        dummy.scale.set(s * 1.3, s * 0.4, s * 1.05);
        dummy.updateMatrix();
        inst.setMatrixAt(idx, dummy.matrix);
        inst.setColorAt(idx, palette[Math.floor(rnd() * palette.length)]);
        idx++;
      }
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    group.add(inst);
  }
  return { group, kind };
}

export function createWorldDressing(scene: THREE.Scene): WorldDressing {
  const root = new THREE.Group();
  root.name = 'world-dressing';
  scene.add(root);

  const layers: Record<LayerKey, Layer> = {
    near: { material: new THREE.MeshBasicMaterial({ color: '#5e6658', fog: true }), group: null as unknown as THREE.Group },
    mid: { material: new THREE.MeshBasicMaterial({ color: '#878a7c', fog: true }), group: null as unknown as THREE.Group },
    far: { material: new THREE.MeshBasicMaterial({ color: '#c9c0b2', fog: true }), group: null as unknown as THREE.Group },
  };
  // Rings sit well outside the tray + camera orbit (nearest silhouette edge > 11 m from origin)
  // so they only ever read as a soft horizon backdrop, never obstructing the garden.
  layers.near.group = buildSilhouetteLayer(layers.near.material, 101, 20, 27, 16);
  layers.mid.group = buildSilhouetteLayer(layers.mid.material, 202, 28, 38, 18);
  layers.far.group = buildSilhouetteLayer(layers.far.material, 303, 42, 56, 16);
  root.add(layers.far.group, layers.mid.group, layers.near.group);

  const blossom = buildBranch('blossom');
  const pine = buildBranch('pine');
  // Drop the whole branch ~0.14 m so its foliage sits inside the Low Angle frame corner
  // (clusters then hang 1.05–1.65 m above the ground).
  blossom.group.position.y = -0.14;
  pine.group.position.y = -0.14;
  root.add(blossom.group, pine.group);
  let silhouetteCount = 0;
  for (const key of ['near', 'mid', 'far'] as LayerKey[]) silhouetteCount += layers[key].group.children.length;

  // Sun / moon halo: one additive sprite far along the key-light direction (faked bloom).
  const glowMat = new THREE.SpriteMaterial({
    map: createSoftGlowTexture(),
    color: '#fff2da',
    transparent: true,
    opacity: 0.22,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  const sunGlow = new THREE.Sprite(glowMat);
  sunGlow.name = 'sun-halo';
  // 16 m additive sun/moon halo sprite (fake bloom).
  sunGlow.scale.set(16, 16, 1);
  root.add(sunGlow);

  let currentKind: 'blossom' | 'pine' = 'pine';
  let currentGlow = true;

  const update = (preset: LightingPreset): void => {
    const palette = scene.userData.worldPalette as { near: string; mid: string; far: string } | undefined;
    if (palette) {
      layers.near.material.color.set(palette.near);
      layers.mid.material.color.set(palette.mid);
      layers.far.material.color.set(palette.far);
    }
    currentKind = preset === 'morning' || preset === 'golden' ? 'blossom' : 'pine';
    blossom.group.visible = currentKind === 'blossom';
    pine.group.visible = currentKind === 'pine';

    const glow = scene.userData.glow as { color: string; opacity: number } | undefined;
    const sunPos = scene.userData.sunPosition as [number, number, number] | undefined;
    if (glow) {
      glowMat.color.set(glow.color);
      glowMat.opacity = glow.opacity;
      currentGlow = glow.opacity > 0.01;
    }
    if (sunPos) {
      const dir = new THREE.Vector3(sunPos[0], sunPos[1], sunPos[2]).normalize();
      // Place the 16 m halo 34 m along the key-light direction.
      sunGlow.position.copy(dir.multiplyScalar(34));
    }
    sunGlow.visible = currentGlow;
  };

  return {
    group: root,
    update,
    info: () => ({
      silhouettes: silhouetteCount,
      layers: 3,
      branch: currentKind,
      glow: currentGlow && sunGlow.visible,
      fog: scene.fog instanceof THREE.Fog,
    }),
  };
}
