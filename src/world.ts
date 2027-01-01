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
import { createSoftGlowTexture, createBlossomClusterTexture, createPineClusterTexture, mulberry32 } from './procedural';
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
  renderOrder = 1,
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
    m.renderOrder = renderOrder;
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
      // Irregular clustered conifer/cypress: trunk + 6 billowing canopy lobes stacked
      // narrower toward the crown (no straight triangle cone cut-outs).
      const h = 2.4 + rnd() * 3.0;
      const w = 0.55 + rnd() * 0.55;
      const parts: THREE.BufferGeometry[] = [
        placeGeo(new THREE.CylinderGeometry(0.06 * w, 0.12 * w, h * 0.34, 7), 0, h * 0.17, 0, 1, 1, 1),
      ];
      const tiers = 6;
      for (let k = 0; k < tiers; k++) {
        const f = k / (tiers - 1);
        const rad = w * (1.0 - 0.55 * f) * (0.72 + rnd() * 0.22);
        const cy = h * (0.28 + 0.62 * f);
        const ox = (rnd() - 0.5) * w * 0.35;
        const oz = (rnd() - 0.5) * w * 0.35;
        parts.push(placeGeo(canopyGeo(rad, rad * (0.52 + rnd() * 0.2), seed + i * 13 + k * 5), ox, cy, oz, 1, 1, 1));
        if (rnd() < 0.6) {
          const side = rnd() < 0.5 ? -1 : 1;
          parts.push(placeGeo(canopyGeo(rad * 0.62, rad * 0.42, seed + i * 13 + k * 5 + 2), ox + side * rad * 0.7, cy - rad * 0.12, oz + (rnd() - 0.5) * rad * 0.4, 1, 1, 1));
        }
      }
      addMerged(x, z, parts);
    } else {
      // Bamboo clump silhouette: 5-7 slender culms with small ragged canopy tufts at the top
      // (replaces flat pagoda cut-out; irregular clustered silhouette).
      const w = 1.2 + rnd() * 1.0;
      const parts: THREE.BufferGeometry[] = [];
      const culms = 5 + Math.floor(rnd() * 3);
      for (let k = 0; k < culms; k++) {
        const h = w * (1.15 + rnd() * 1.55);
        const ox = (rnd() - 0.5) * w * 0.55;
        const oz = (rnd() - 0.5) * w * 0.35;
        parts.push(placeGeo(new THREE.CylinderGeometry(0.035 * w, 0.055 * w, h, 6), ox, h * 0.5, oz, 1, 1, 1));
        const tuftR = w * (0.16 + rnd() * 0.12);
        parts.push(placeGeo(canopyGeo(tuftR, tuftR * (0.55 + rnd() * 0.2), seed + i * 19 + k * 7), ox + (rnd() - 0.5) * tuftR * 0.7, h * 0.92, oz + (rnd() - 0.5) * tuftR * 0.7, 1, 1, 1));
        if (rnd() < 0.7) {
          parts.push(placeGeo(canopyGeo(tuftR * 0.7, tuftR * 0.42, seed + i * 19 + k * 7 + 3), ox + tuftR * 0.55, h * 0.82, oz + (rnd() - 0.5) * tuftR * 0.6, 1, 1, 1));
        }
      }
      addMerged(x, z, parts);
    }
  }
  group.name = `silhouettes-${seed}`;
  return group;
}

/** Continuous tapered tube along a Catmull-Rom curve: smooth trunk/bough/twigs with no
 * stacked-cylinder seams and tapered sealed tips (no open hollow tube ends). */
function taperedBranchTube(
  points: [number, number, number][],
  radii: number[],
  material: THREE.Material,
  radial = 7,
  tubular = 22,
): THREE.Mesh {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
  const frames = curve.computeFrenetFrames(tubular, false);
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const radiusAt = (t: number): number => {
    if (radii.length === 1) return radii[0];
    const f = t * (radii.length - 1);
    const i = Math.max(0, Math.min(radii.length - 2, Math.floor(f)));
    return radii[i] + (radii[i + 1] - radii[i]) * (f - i);
  };
  const p = new THREE.Vector3();
  for (let i = 0; i <= tubular; i++) {
    const t = i / tubular;
    curve.getPointAt(t, p);
    const N = frames.normals[i];
    const B = frames.binormals[i];
    const r = radiusAt(t);
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const cx = Math.cos(a);
      const sy = Math.sin(a);
      const nx = N.x * cx + B.x * sy;
      const ny = N.y * cx + B.y * sy;
      const nz = N.z * cx + B.z * sy;
      positions.push(p.x + nx * r, p.y + ny * r, p.z + nz * r);
      normals.push(nx, ny, nz);
      uvs.push(j / radial, t * 2.4);
    }
  }
  for (let i = 0; i < tubular; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * (radial + 1) + j;
      const b = a + radial + 1;
      const c = a + 1;
      const d = b + 1;
      indices.push(a, c, b, c, d, b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  // Sealed tip caps: tiny cone-like end vertices close the open tube ends.
  for (const end of [0, 1]) {
    const baseIdx = positions.length / 3;
    const t = end;
    curve.getPointAt(t, p);
    const n = frames.normals[end ? tubular : 0];
    const tangent = curve.getTangentAt(t).multiplyScalar(end ? 1 : -1);
    const start = end ? tubular * (radial + 1) : 0;
    const tipR = Math.max(0.004, radiusAt(t) * 0.55);
    positions.push(p.x + tangent.x * tipR, p.y + tangent.y * tipR, p.z + tangent.z * tipR);
    normals.push(n.x, n.y, n.z);
    uvs.push(0.5, end ? 1 : 0);
    for (let j = 0; j < radial; j++) {
      const a = start + j;
      const b = start + j + 1;
      if (end) indices.push(baseIdx, a, b);
      else indices.push(baseIdx, b, a);
    }
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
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
 * sit 1.4–2.0 m above the ground, ~0.24–0.42 m in span, and reach ~0.35 m over the
 * tray's back-right corner.
 * Only the bough, twigs and foliage cast shadows (dappled shade through the gaps).
 */
function buildBranch(kind: 'blossom' | 'pine'): BranchBuild {
  const rnd = mulberry32(kind === 'blossom' ? 404 : 707);
  const group = new THREE.Group();
  group.name = `overhanging-${kind}`;

  const bark = new THREE.MeshStandardMaterial({
    color: '#4a3b2e',
    roughness: 0.9,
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
  group.add(taperedBranchTube(bough, [0.024, 0.024, 0.022, 0.02, 0.018, 0.013], bark, 7, 28));

  // Grounded trunk + root flare anchoring the bough just outside the back-right tray corner,
  // so the branch reads connected instead of floating at Low Angle / Reset framings.
  // Real-world scale: visible trunk section ~1.3 m tall (ground level to the bough junction),
  // 0.10 m base diameter (radius 0.05), tapering to 0.068 m where it meets the bough.
  // The base sits at ground level (y≈0) after the group's -0.14 offset, and every trunk/root
  // point stays outside the tray footprint (x > 1.6, back-right corner side).
  // Trunk is positioned along the right edge outside the tray (x > 1.6) so it stays in the
  // Low Angle / Reset frame edge and visibly connects the bough to the ground.
  const trunkPts: [number, number, number][] = [
    [1.76, 0.14, -0.74],
    [1.73, 0.5, -0.69],
    [1.7, 0.92, -0.58],
    [1.72, 1.24, -0.5],
    [1.74, 1.45, -0.42],
  ];
  // One continuous tapered trunk (no stacked-cylinder seams); top joins the bough span.
  group.add(taperedBranchTube(trunkPts, [0.05, 0.046, 0.042, 0.038, 0.034], bark, 8, 28));

  // Two short tapered buttress roots at the base, spread outward-down to ground level.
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
  for (const pts of roots) group.add(taperedBranchTube(pts, [0.03, 0.018, 0.006], bark, 5, 12));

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
  for (const pts of twigs) group.add(taperedBranchTube(pts, [0.009, 0.006, 0.0025], bark, 5, 12));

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

  // Foliage: crossed 3-plane alpha cards — one merged geometry made of three
  // PlaneGeometry(1,1) planes (one horizontal rotateX(-PI/2), two vertical
  // rotateY(0) / rotateY(PI/2)), so a cluster reads from any framing angle without
  // solid circle/pancake pads or solid icosahedron petals/leaves. The procedural
  // alpha map (alphaTest 0.35) cuts the transparent gaps into a ragged organic
  // silhouette; the material carries the cluster colour, so no instance colours.
  // Real-world scale: cluster card span ~0.24–0.42 m at scale 1.0 (0.24–0.42 m across);
  // 2 cards per anchor — 12 anchors x 2 = 24 cards per kind ('blossom-clusters' / 'pine-clusters').
  const card = mergeGeometries(
    [
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.PlaneGeometry(1, 1).rotateY(0),
      new THREE.PlaneGeometry(1, 1).rotateY(Math.PI / 2),
    ],
    false,
  )!;
  const mat = new THREE.MeshStandardMaterial({
    map: kind === 'blossom' ? createBlossomClusterTexture(404) : createPineClusterTexture(707),
    alphaTest: 0.35,
    side: THREE.DoubleSide,
    roughness: 0.88,
    metalness: 0,
    transparent: false,
  });
  const total = anchors.length * 2; // 12 anchors x 2 cards = 24 cards per kind
  const inst = new THREE.InstancedMesh(card, mat, total);
  inst.castShadow = true;
  inst.receiveShadow = false;
  inst.name = kind === 'blossom' ? 'blossom-clusters' : 'pine-clusters';
  const dummy = new THREE.Object3D();
  let idx = 0;
  for (const [ax, ay, az] of anchors) {
    for (let i = 0; i < 2; i++) {
      // Small random offset from the anchor (~0.12–0.28 m), random yaw/tilt.
      const ox = (rnd() - 0.5) * 0.28;
      const oy = (rnd() - 0.5) * 0.12 - 0.04; // slight droop below the anchor
      const oz = (rnd() - 0.5) * 0.28;
      dummy.position.set(ax + ox, ay + oy, az + oz);
      dummy.rotation.set((rnd() - 0.5) * 0.6, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.5);
      const s = 0.24 + rnd() * 0.18; // cluster span ~0.24–0.42 m
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      inst.setMatrixAt(idx++, dummy.matrix);
    }
  }
  inst.instanceMatrix.needsUpdate = true;
  group.add(inst);
  return { group, kind };
}

export function createWorldDressing(scene: THREE.Scene): WorldDressing {
  const root = new THREE.Group();
  root.name = 'world-dressing';
  scene.add(root);

  const layers: Record<LayerKey, Layer> = {
    near: { material: new THREE.MeshBasicMaterial({ color: '#8b8f84', fog: true, transparent: true, opacity: 0.78, depthWrite: false }), group: null as unknown as THREE.Group },
    mid: { material: new THREE.MeshBasicMaterial({ color: '#aeb0a3', fog: true, transparent: true, opacity: 0.58, depthWrite: false }), group: null as unknown as THREE.Group },
    far: { material: new THREE.MeshBasicMaterial({ color: '#d9cfc3', fog: true, transparent: true, opacity: 0.36, depthWrite: false }), group: null as unknown as THREE.Group },
  };
  // Rings sit well outside the tray + camera orbit (nearest silhouette edge > 11 m from origin)
  // so they only ever read as a soft horizon backdrop, never obstructing the garden. Semi-
  // transparent hazy layers (drawn far -> near) dissolve hard cut-out edges into the haze.
  layers.near.group = buildSilhouetteLayer(layers.near.material, 101, 20, 27, 16, 3);
  layers.mid.group = buildSilhouetteLayer(layers.mid.material, 202, 28, 38, 18, 2);
  layers.far.group = buildSilhouetteLayer(layers.far.material, 303, 42, 56, 16, 1);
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
