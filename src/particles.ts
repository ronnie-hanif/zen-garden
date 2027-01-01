/**
 * One slow drifting particle system for the Ethereal mood.
 *
 * Per lighting preset a single THREE.Points cloud takes one character:
 *   Morning / Golden Hour → cherry-blossom petals falling and swaying
 *   Noon                  → warm dust motes hanging in the sun
 *   Moonlit               → pale fireflies hovering above the sand (additive glow)
 *
 * Speed cap: nothing moves vertically faster than 0.24 m/s (terminal drift of a
 * falling petal) — the system is meant to feel like slow breathing, never weather.
 * Paused while an object is selected in Build Mode so placement stays calm/readable.
 */
import * as THREE from 'three';
import { createSoftGlowTexture, mulberry32 } from './procedural';
import type { LightingPreset } from './lighting';

export type ParticleMode = 'petals' | 'dust' | 'fireflies';

export interface ParticleInfo {
  mode: ParticleMode;
  count: number;
  paused: boolean;
  maxFallSpeed: number;
  opacity: number;
}

const COUNT = 150;
const BOUNDS = { x0: -2.7, x1: 2.7, z0: -2.0, z1: 2.0, y0: 0.1, y1: 2.05 };
/** Hard ceiling on vertical speed (m/s): slower than a leaf falling through still air. */
export const MAX_FALL_SPEED = 0.24;

function createPetalTexture(): THREE.CanvasTexture {
  const S = 64;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.translate(S / 2, S / 2);
    ctx.rotate(-0.5);
    const g = ctx.createRadialGradient(-3, 0, 1, 0, 0, S * 0.46);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.55, 'rgba(255,240,244,0.95)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    // Petal: soft teardrop with a slight notch at the tip.
    ctx.moveTo(-26, 0);
    ctx.quadraticCurveTo(-8, -19, 14, -13);
    ctx.quadraticCurveTo(28, -8, 24, 0);
    ctx.quadraticCurveTo(28, 8, 14, 13);
    ctx.quadraticCurveTo(-8, 19, -26, 0);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

interface ModeStyle {
  mode: ParticleMode;
  size: number;
  opacity: number;
  blending: THREE.Blending;
  additive: boolean;
  color: [number, number, number];
  palette: THREE.Color[];
  maxVx: number;
  maxVz: number;
  maxVy: number;
  swayAmp: number;
}

const STYLES: Record<LightingPreset, ModeStyle> = {
  morning: {
    mode: 'petals',
    size: 0.058,
    opacity: 0.9,
    blending: THREE.NormalBlending,
    additive: false,
    color: [0.97, 0.92, 0.94],
    palette: [new THREE.Color('#f6c9d6'), new THREE.Color('#e8b4c4'), new THREE.Color('#fbe7ea'), new THREE.Color('#f2d6c8')],
    maxVx: 0.15,
    maxVz: 0.11,
    maxVy: 0.2,
    swayAmp: 0.16,
  },
  noon: {
    mode: 'dust',
    size: 0.021,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    additive: true,
    color: [0.99, 0.96, 0.9],
    palette: [new THREE.Color('#fff4dc'), new THREE.Color('#f8e8c8'), new THREE.Color('#fffaf0')],
    maxVx: 0.05,
    maxVz: 0.045,
    maxVy: 0.035,
    swayAmp: 0.06,
  },
  golden: {
    mode: 'petals',
    size: 0.06,
    opacity: 0.92,
    blending: THREE.NormalBlending,
    additive: false,
    color: [0.98, 0.9, 0.86],
    palette: [new THREE.Color('#f8d2c4'), new THREE.Color('#eeaeb9'), new THREE.Color('#fde6d2'), new THREE.Color('#f4c0c9')],
    maxVx: 0.17,
    maxVz: 0.12,
    maxVy: 0.21,
    swayAmp: 0.19,
  },
  moonlit: {
    mode: 'fireflies',
    size: 0.06,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    additive: true,
    color: [0.93, 0.95, 0.88],
    palette: [new THREE.Color('#fff2b8'), new THREE.Color('#ffe28a'), new THREE.Color('#e6f0c0')],
    maxVx: 0.07,
    maxVz: 0.06,
    maxVy: 0.075,
    swayAmp: 0.1,
  },
};

/**
 * Settled cherry-blossom petals resting on the sand (Morning / Golden Hour only).
 * Procedural 3D petals with slight cup/curl, instanced in one draw call; pastel pink
 * palette from the Ethereal direction, no pure white/black.
 */
export function createSettledPetals(baseY = 0.09): THREE.Group {
  const group = new THREE.Group();
  group.name = 'settled-petals';
  const pts = [
    [0, 0.003, -0.026],
    [-0.015, 0.0018, -0.006],
    [0.015, 0.0018, -0.006],
    [-0.008, 0.0008, 0.016],
    [0.008, 0.0008, 0.016],
    [0, 0.004, -0.004],
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts.flat(), 3));
  geo.setIndex([0, 1, 5, 0, 5, 2, 1, 3, 5, 5, 3, 4, 5, 4, 2]);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const mat = new THREE.MeshStandardMaterial({
    color: '#f3e1e5',
    roughness: 0.78,
    metalness: 0,
    side: THREE.DoubleSide,
    emissive: '#e8b4c4',
    emissiveIntensity: 0.06,
  });
  const count = 56;
  const inst = new THREE.InstancedMesh(geo, mat, count);
  inst.name = 'settled-petals-mesh';
  inst.castShadow = false;
  inst.receiveShadow = true;
  const rng = mulberry32(4242);
  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();
  const palette = ['#e8b4c4', '#f3d3dc', '#f2d6c8', '#dfa2b6', '#f7e6e2'];
  for (let i = 0; i < count; i++) {
    // Scatter with a slight bias toward edges/corners and the branch side (back-right).
    const edgeBias = rng() < 0.55;
    let x: number;
    let z: number;
    if (edgeBias) {
      if (rng() < 0.5) {
        x = (rng() < 0.5 ? -1 : 1) * (0.82 + rng() * 0.58);
        z = -0.86 + rng() * 1.72;
      } else {
        x = -1.38 + rng() * 2.76;
        z = (rng() < 0.5 ? -1 : 1) * (0.6 + rng() * 0.28);
      }
    } else {
      x = -1.2 + rng() * 2.4;
      z = -0.82 + rng() * 1.64;
    }
    dummy.position.set(x, baseY + 0.0016, z);
    dummy.rotation.set((rng() - 0.5) * 0.22, rng() * Math.PI * 2, (rng() - 0.5) * 0.22);
    const s = 0.75 + rng() * 0.6;
    dummy.scale.set(s, s, s);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
    tint.set(palette[i % palette.length]);
    inst.setColorAt(i, tint);
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  group.add(inst);
  return group;
}

export class AtmosphereParticles {
  readonly points: THREE.Points;
  private readonly material: THREE.PointsMaterial;
  private readonly geo: THREE.BufferGeometry;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly colorAttr: THREE.BufferAttribute;
  private readonly base: Float32Array;
  private readonly phase: Float32Array;
  private readonly speed: Float32Array;
  private readonly petalTex: THREE.CanvasTexture;
  private readonly glowTex: THREE.CanvasTexture;
  private style: ModeStyle = STYLES.noon;
  private paused = false;
  private time = 0;

  constructor(scene: THREE.Scene) {
    const rnd = mulberry32(9090);
    const positions = new Float32Array(COUNT * 3);
    const colors = new Float32Array(COUNT * 3);
    this.base = new Float32Array(COUNT * 3);
    this.phase = new Float32Array(COUNT);
    this.speed = new Float32Array(COUNT * 3);
    for (let i = 0; i < COUNT; i++) {
      const x = BOUNDS.x0 + rnd() * (BOUNDS.x1 - BOUNDS.x0);
      const y = BOUNDS.y0 + rnd() * (BOUNDS.y1 - BOUNDS.y0);
      const z = BOUNDS.z0 + rnd() * (BOUNDS.z1 - BOUNDS.z0);
      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = z;
      this.base[i * 3] = x;
      this.base[i * 3 + 1] = y;
      this.base[i * 3 + 2] = z;
      this.phase[i] = rnd() * Math.PI * 2;
      this.speed[i * 3] = rnd() * 2 - 1;
      this.speed[i * 3 + 1] = rnd() * 2 - 1;
      this.speed[i * 3 + 2] = rnd() * 2 - 1;
    }
    this.geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(positions, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.colorAttr = new THREE.BufferAttribute(colors, 3);
    this.colorAttr.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('position', this.posAttr);
    this.geo.setAttribute('color', this.colorAttr);
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 6);

    this.petalTex = createPetalTexture();
    this.glowTex = createSoftGlowTexture();
    this.material = new THREE.PointsMaterial({
      size: 0.03,
      map: this.glowTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.6,
      depthWrite: false,
      sizeAttenuation: true,
      blending: THREE.AdditiveBlending,
      fog: false,
      toneMapped: true,
    });
    this.points = new THREE.Points(this.geo, this.material);
    this.points.name = 'atmosphere-particles';
    this.points.frustumCulled = false;
    this.points.renderOrder = 12;
    scene.add(this.points);
    this.applyStyle();
  }

  private applyStyle(): void {
    const s = this.style;
    this.material.size = s.size;
    this.material.opacity = s.opacity;
    this.material.blending = s.blending;
    this.material.map = s.mode === 'petals' ? this.petalTex : this.glowTex;
    this.material.color.setRGB(s.color[0], s.color[1], s.color[2]);
    this.material.needsUpdate = true;
    const col = this.colorAttr.array as Float32Array;
    for (let i = 0; i < COUNT; i++) {
      const c = s.palette[i % s.palette.length];
      const tint = 0.82 + 0.18 * ((i * 37) % 11) / 10;
      col[i * 3] = c.r * tint;
      col[i * 3 + 1] = c.g * tint;
      col[i * 3 + 2] = c.b * tint;
    }
    this.colorAttr.needsUpdate = true;
    this.points.visible = true;
  }

  setPreset(preset: LightingPreset): void {
    this.style = STYLES[preset] ?? STYLES.noon;
    this.applyStyle();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** Position of the first particle (selftest hook to prove drift / pause). */
  sample(): [number, number, number] {
    const a = this.posAttr.array as Float32Array;
    return [a[0], a[1], a[2]];
  }

  info(): ParticleInfo {
    return {
      mode: this.style.mode,
      count: COUNT,
      paused: this.paused,
      maxFallSpeed: Math.min(MAX_FALL_SPEED, this.style.maxVy + 0.02),
      opacity: this.style.opacity,
    };
  }

  update(dt: number): void {
    if (this.paused) return;
    const step = Math.min(0.05, Math.max(0, dt));
    this.time += step;
    const s = this.style;
    const pos = this.posAttr.array as Float32Array;
    const t = this.time;
    for (let i = 0; i < COUNT; i++) {
      const i3 = i * 3;
      const ph = this.phase[i];
      const sx = this.speed[i3];
      const sy = this.speed[i3 + 1];
      const sz = this.speed[i3 + 2];
      const vy = (s.mode === 'petals' ? -1 : 1) * (0.35 + 0.65 * Math.abs(sy)) * s.maxVy;
      // Keep the final vertical velocity (including sway) strictly under the falling-leaf cap in both directions.
      const clampedVy = Math.max(-MAX_FALL_SPEED, Math.min(MAX_FALL_SPEED, vy));
      const finalVy = Math.max(-MAX_FALL_SPEED, Math.min(MAX_FALL_SPEED, clampedVy + Math.sin(t * 0.83 + ph * 1.7) * 0.02));
      pos[i3] += (sx * s.maxVx + Math.sin(t * 0.55 + ph) * s.swayAmp * 0.22) * step;
      pos[i3 + 1] += finalVy * step;
      pos[i3 + 2] += (sz * s.maxVz + Math.cos(t * 0.47 + ph * 0.6) * s.swayAmp * 0.2) * step;

      // Keep the cloud within the region, wrapping gently so the drift never ends.
      if (pos[i3] > BOUNDS.x1) pos[i3] = BOUNDS.x0;
      else if (pos[i3] < BOUNDS.x0) pos[i3] = BOUNDS.x1;
      if (pos[i3 + 2] > BOUNDS.z1) pos[i3 + 2] = BOUNDS.z0;
      else if (pos[i3 + 2] < BOUNDS.z0) pos[i3 + 2] = BOUNDS.z1;
      if (s.mode === 'petals') {
        if (pos[i3 + 1] < BOUNDS.y0) {
          pos[i3 + 1] = BOUNDS.y1;
          pos[i3] = BOUNDS.x0 + ((ph * 97.13) % 1) * (BOUNDS.x1 - BOUNDS.x0);
          pos[i3 + 2] = BOUNDS.z0 + ((ph * 53.7) % 1) * (BOUNDS.z1 - BOUNDS.z0);
        }
      } else {
        if (pos[i3 + 1] > BOUNDS.y1) pos[i3 + 1] = BOUNDS.y0 + 0.25;
        else if (pos[i3 + 1] < BOUNDS.y0) pos[i3 + 1] = BOUNDS.y0 + 0.25;
      }
    }
    this.posAttr.needsUpdate = true;
    // Fireflies breathe as a group: a slow, never-flashing opacity sway.
    if (this.style.mode === 'fireflies') {
      this.material.opacity = this.style.opacity * (0.82 + 0.18 * Math.sin(t * 0.7));
    }
  }
}
