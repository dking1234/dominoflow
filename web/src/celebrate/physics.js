// Rigid-body world for the celebration dominoes (Rapier), shared with the Cascade showcase.
// Every tile is a real dynamic body with a rounded-box collider; nothing is keyframed.
import RAPIER from '@dimforge/rapier3d-compat';
import { DOMINO, mulberry32 } from './layouts.js';

// Tiles are 1 unit tall. Gravity is scaled as if each tile were 7 cm, a large display domino.
export const GRAVITY = 9.81 / 0.07;
export const FIXED_DT = 1 / 120; // tested: every tile falls on all seeds at this rate
const MAX_STEPS_PER_FRAME = 24;
const FALLEN_COS = Math.cos((62 * Math.PI) / 180); // tilted past 62° counts as fallen

let ready = null;
export const initPhysics = () => (ready ??= RAPIER.init({}));

export class DominoWorld {
  constructor(layout, seed = 11) {
    this.layout = layout;
    this.seed = seed;
    this.n = layout.length;
    this.positions = new Float32Array(this.n * 3);
    this.quaternions = new Float32Array(this.n * 4);
    // State one step earlier, so rendering can blend between steps (smooth at any refresh rate).
    this.prevPositions = new Float32Array(this.n * 3);
    this.prevQuaternions = new Float32Array(this.n * 4);
    this.tilt = new Float32Array(this.n); // 0 = standing, 1 = flat
    this.motion = new Float32Array(this.n); // angular speed, for the "active" glow
    this.fallenAt = new Float32Array(this.n).fill(-1);
    this.build();
  }

  build() {
    this.world?.free();
    const rand = mulberry32(this.seed);
    const world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 });
    world.timestep = FIXED_DT;
    world.numSolverIterations = 4;
    world.integrationParameters.numAdditionalFrictionIterations = 2;

    const floor = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0));
    world.createCollider(RAPIER.ColliderDesc.cuboid(400, 0.5, 400).setFriction(0.65).setRestitution(0.02), floor);

    const { h, w, t, radius } = DOMINO;
    this.bodies = this.layout.map((d) => {
      const q = yawQuat(d.yaw);
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(d.x, h / 2 + 0.0005, d.z)
          .setRotation(q)
          .setLinearDamping(0.02)
          .setAngularDamping(0.04)
          .setCanSleep(true),
      );
      // Thin side (t) along the path, so the tile topples forward along the path direction.
      world.createCollider(
        RAPIER.ColliderDesc.roundCuboid(t / 2 - radius, h / 2 - radius, w / 2 - radius, radius)
          .setFriction(0.32 + rand() * 0.1)
          .setRestitution(0.03 + rand() * 0.04)
          .setDensity(1 + (rand() - 0.5) * 0.12),
        body,
      );
      body.sleep();
      return body;
    });
    this.world = world;
    this.time = 0;
    this.acc = 0;
    this.started = false;
    this.fallen = 0;
    this.fallenAt.fill(-1);
    this.read();
    this.snapshot();
  }

  /** Back to the exact starting arrangement. */
  reset() {
    this.build();
  }

  /** Nudge the first tile forward: it tips, gravity does the rest. */
  start() {
    if (this.started) return;
    this.started = true;
    const b = this.bodies[0];
    const yaw = this.layout[0].yaw;
    const fx = Math.cos(yaw);
    const fz = -Math.sin(yaw);
    // ω = up × forward makes the top move forward.
    b.wakeUp();
    // A fingertip push near the top edge, like flicking a real tile.
    const p = b.translation();
    const j = b.mass() * 1.4;
    b.applyImpulseAtPoint({ x: fx * j, y: 0, z: fz * j }, { x: p.x, y: DOMINO.h * 0.92, z: p.z }, true);
  }

  /** Advance by real elapsed seconds × speed, in fixed steps (same result at any frame rate). */
  advance(seconds) {
    this.acc += Math.min(seconds, 0.1);
    let steps = 0;
    while (this.acc >= FIXED_DT && steps < MAX_STEPS_PER_FRAME) {
      if (this.acc < 2 * FIXED_DT || steps === MAX_STEPS_PER_FRAME - 1) this.snapshot();
      this.world.step();
      this.acc -= FIXED_DT;
      this.time += FIXED_DT;
      steps += 1;
    }
    if (steps) this.read();
    if (steps === MAX_STEPS_PER_FRAME) this.acc = 0; // too far behind: drop time rather than spiral
    return steps;
  }

  /** How far between the previous and current step the clock is (0..1), for blending. */
  get alpha() {
    return Math.min(1, this.acc / FIXED_DT);
  }

  snapshot() {
    this.prevPositions.set(this.positions);
    this.prevQuaternions.set(this.quaternions);
  }

  /** Copy body transforms out and update fallen / motion state. */
  read() {
    const { positions: p, quaternions: q, tilt, motion } = this;
    let fallen = 0;
    for (let i = 0; i < this.n; i++) {
      const b = this.bodies[i];
      const t = b.translation();
      const r = b.rotation();
      p[i * 3] = t.x;
      p[i * 3 + 1] = t.y;
      p[i * 3 + 2] = t.z;
      q[i * 4] = r.x;
      q[i * 4 + 1] = r.y;
      q[i * 4 + 2] = r.z;
      q[i * 4 + 3] = r.w;
      // Local up (0,1,0) rotated: its y component.
      const upY = 1 - 2 * (r.x * r.x + r.z * r.z);
      tilt[i] = Math.min(1, Math.max(0, 1 - upY));
      if (b.isSleeping()) motion[i] = 0;
      else {
        const w = b.angvel();
        motion[i] = Math.hypot(w.x, w.y, w.z);
      }
      if (upY < FALLEN_COS) {
        fallen += 1;
        if (this.fallenAt[i] < 0) this.fallenAt[i] = this.time;
      }
    }
    this.fallen = fallen;
  }

  get progress() {
    return this.fallen / this.n;
  }

  get done() {
    return this.fallen === this.n;
  }

  /** Where the action is: average position of tiles that are mid-fall (weighted toward the newest). */
  front() {
    let x = 0;
    let z = 0;
    let dx = 0;
    let dz = 0;
    let wsum = 0;
    const p = this.positions;
    for (let i = 0; i < this.n; i++) {
      const m = this.motion[i];
      if (m < 0.5 || this.tilt[i] > 0.97) continue;
      const w = m;
      x += p[i * 3] * w;
      z += p[i * 3 + 2] * w;
      // The path heading at this tile = the direction the wave is travelling there.
      const yaw = this.layout[i].yaw;
      dx += Math.cos(yaw) * w;
      dz -= Math.sin(yaw) * w;
      wsum += w;
    }
    return wsum ? { x: x / wsum, z: z / wsum, dx: dx / wsum, dz: dz / wsum, active: wsum } : null;
  }

  /** Jump ahead (used by tests and the debug console): run the chain to `seconds` of sim time. */
  seek(seconds) {
    this.start();
    while (this.time < seconds && !this.done) this.advance(0.1);
  }

  dispose() {
    this.world?.free();
    this.world = null;
  }
}

function yawQuat(yaw) {
  return { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
}
