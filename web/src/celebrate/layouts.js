// Domino arrangements for the celebrations. A "turtle" lays tiles along straight runs and arcs,
// so every curve has a controlled radius (tight curves break real chain reactions).
// Units: 1 = domino height. Same tile proportions and spacing as the Cascade showcase.

export const DOMINO = { h: 1, w: 0.5, t: 0.16, radius: 0.018 };
export const SPACING = 0.6;

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Turtle {
  constructor(x, z, heading, out, group, rand) {
    Object.assign(this, { x, z, heading, out, group, rand, toNext: SPACING });
  }
  dir() {
    return [Math.cos(this.heading), -Math.sin(this.heading)];
  }
  place() {
    const j = (s) => (this.rand() - 0.5) * s;
    this.out.push({ x: this.x + j(0.02), z: this.z + j(0.02), yaw: this.heading + j(0.03), group: this.group });
  }
  straight(len) {
    const [dx, dz] = this.dir();
    let remaining = len;
    while (remaining > 1e-9) {
      const step = Math.min(remaining, this.toNext);
      this.x += dx * step;
      this.z += dz * step;
      remaining -= step;
      this.toNext -= step;
      if (this.toNext <= 1e-9) {
        this.place();
        this.toNext = SPACING;
      }
    }
    return this;
  }
  arc(r, angle) {
    const steps = Math.max(1, Math.ceil((Math.abs(angle) * r) / 0.05));
    const dh = angle / steps;
    const seg = Math.abs(dh) * r;
    for (let i = 0; i < steps; i++) {
      this.heading += dh / 2;
      this.straight(seg);
      this.heading += dh / 2;
    }
    return this;
  }
  spiral(r0, r1, gap, sign = 1) {
    let r = r0;
    while (r > r1) {
      const dAngle = 0.05 / r;
      this.heading += (sign * dAngle) / 2;
      this.straight(dAngle * r);
      this.heading += (sign * dAngle) / 2;
      r -= (gap * dAngle) / (2 * Math.PI);
    }
    return this;
  }
  /** A new line beside this one (same heading), each overlapping half of the falling tile. */
  fork(side, group) {
    const [dx, dz] = this.dir();
    const t = new Turtle(this.x + dz * side, this.z - dx * side, this.heading, this.out, group, this.rand);
    t.toNext = SPACING;
    return t;
  }
}

/** Triangle of rows (row k holds k tiles), then each column runs on as a moving wall. */
function fan(turtle, rows, wallSteps, out, rand) {
  const [dx, dz] = turtle.dir();
  const nx = -dz;
  const nz = dx;
  const pitch = 0.58;
  let cx = turtle.x;
  let cz = turtle.z;
  const j = (s) => (rand() - 0.5) * s;
  const put = (x, z, group) => out.push({ x: x + j(0.02), z: z + j(0.02), yaw: turtle.heading + j(0.03), group });
  for (let k = 2; k <= rows; k++) {
    cx += dx * SPACING;
    cz += dz * SPACING;
    for (let i = 0; i < k; i++) {
      const off = (i - (k - 1) / 2) * pitch;
      put(cx + nx * off, cz + nz * off, 'fan');
    }
  }
  for (let s = 1; s <= wallSteps; s++) {
    for (let i = 0; i < rows; i++) {
      const off = (i - (rows - 1) / 2) * pitch;
      put(cx + dx * SPACING * s + nx * off, cz + dz * SPACING * s + nz * off, 'wall');
    }
  }
}

/** Move the arrangement so its bounding box is centred on the origin, and index it. */
function finish(out) {
  const b = bounds(out);
  return out.map((d, i) => ({ ...d, x: d.x - b.cx, z: d.z - b.cz, i }));
}

export function bounds(layout) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const d of layout) {
    minX = Math.min(minX, d.x);
    maxX = Math.max(maxX, d.x);
    minZ = Math.min(minZ, d.z);
    maxZ = Math.max(maxZ, d.z);
  }
  return { minX, maxX, minZ, maxZ, cx: (minX + maxX) / 2, cz: (minZ + maxZ) / 2 };
}

/**
 * The short burst for one completed task: a gentle S of tiles whose length grows with how many
 * dominoes fell; when the completion unlocked follow-on work, the chain splits and runs on.
 */
export function burstLayout({ fell = 1, unlocked = 0, seed = 3 } = {}) {
  const rand = mulberry32(seed);
  const out = [];
  const tiles = Math.max(8, Math.min(24, 6 + fell * 3));
  const len = (tiles - 1) * SPACING;
  const t = new Turtle(0, 0, 0, out, 'main', rand);
  t.place();
  const bend = Math.min(0.55, (len * 0.3) / 5);
  t.straight(len * 0.25).arc(5, bend).arc(5, -bend).straight(Math.max(0, len * 0.75 - 2 * bend * 5));
  if (unlocked > 0) {
    const extra = Math.min(6, 3 + unlocked);
    const a = t.fork(0.28, 'unlocked');
    const b = t.fork(-0.28, 'unlocked');
    a.arc(4, 0.35).straight(extra * SPACING - 1.4);
    b.arc(4, -0.35).straight(extra * SPACING - 1.4);
  }
  return finish(out);
}

/**
 * The finale for a completed plan: sweeping S-curves, a split, a spiral that winds inward on one
 * side and a widening fan that becomes a moving wall on the other (~170 tiles, ~6 s).
 */
export function finaleLayout(seed = 9) {
  const rand = mulberry32(seed);
  const out = [];
  const main = new Turtle(0, 0, 0, out, 'main', rand);
  main.place();
  main.straight(3).arc(5.5, 1.1).arc(5.5, -2.2).arc(5.5, 1.1).straight(2.5);
  const left = main.fork(0.28, 'spiral');
  const right = main.fork(-0.28, 'fan');
  left.arc(4, 0.35).straight(2).arc(5, 0.6).straight(3).spiral(5.2, 2.6, 1.35, 1);
  right.arc(4, -0.35).straight(1).arc(6, -0.5).straight(1.5).arc(6, 0.5).straight(1);
  fan(right, 7, 7, out, rand);
  return finish(out);
}
