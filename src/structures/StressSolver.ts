import { Vector3 } from "@babylonjs/core/Maths/math.vector";

/** Strength of a bond between two members, Pa. */
export interface Strength {
  compression: number;
  tension: number;
  shear: number;
}

/** A flat patch through which two members hold on to each other. Everything is in world space, SI units. */
export interface BondSpec {
  a: number;
  /** Second member, or GROUND. */
  b: number;
  point: readonly [number, number, number];
  /** Unit normal of the patch, pointing from `a` to `b`, and two unit vectors along its sides. */
  normal: readonly [number, number, number];
  side1: readonly [number, number, number];
  side2: readonly [number, number, number];
  /** Lengths of those sides, m. */
  width1: number;
  width2: number;
  /** Length of material the patch stands for, m: it sets how stiff the bond is. */
  length: number;
  /** Young's modulus, Pa. */
  modulus: number;
  strength: Strength;
}

export const GROUND = -1;

/** How a bond is loaded, as fractions of its strength: 1 is the point of failure. */
export interface Utilisation {
  total: number;
  compression: number;
  tension: number;
  shear: number;
}

/** Shear modulus as a share of Young's modulus: 1 / (2 (1 + v)) for a Poisson ratio of 0.25. */
const SHEAR_SHARE = 0.4;
/** The solution counts as settled once the unbalanced force is this share of the load. */
const TOLERANCE = 2e-3;
/** Numbers kept per bond: normal, sides, lever arms to both members, stiffnesses (normal, shear, bending 1, bending 2, torsion). */
const STRIDE = 20;

/**
 * Stress on a patch carrying axial force `n` (tension positive), shear `v`, bending moments
 * `m1`, `m2` about its two sides and torsion `t`, by ordinary beam theory for a rectangle.
 */
export function patchUtilisation(w1: number, w2: number, s: Strength, n: number, v: number, m1: number, m2: number, t: number, out: Utilisation): Utilisation {
  const area = w1 * w2;
  const bending = (6 * Math.abs(m1)) / (w1 * w2 * w2) + (6 * Math.abs(m2)) / (w2 * w1 * w1);
  const axial = n / area;
  out.compression = Math.max(0, bending - axial) / s.compression;
  out.tension = Math.max(0, bending + axial) / s.tension;
  const short = Math.min(w1, w2);
  out.shear = ((1.5 * v) / area + (4.8 * Math.abs(t)) / (short * area)) / s.shear;
  out.total = Math.max(out.compression, out.tension, out.shear);
  return out;
}

/**
 * Static load analysis of a structure: rigid members held together by elastic patches.
 *
 * Every member may move and turn a little (six unknowns); every bond resists the relative
 * movement of its two sides in proportion to its stiffness. The displacements at which all
 * members are in balance under their loads are found with the preconditioned conjugate
 * gradient method, and the forces and moments in the bonds follow from them. Work can be
 * spread over several calls, and continues from the previous solution after a change, so
 * losing one column costs far less than the first solution.
 */
export class StressSolver {
  /** Bonds still in place, by index. */
  readonly bondAlive: Uint8Array;
  readonly bondA: Int32Array;
  readonly bondB: Int32Array;
  settled = false;

  private readonly n: number;
  private readonly specs: readonly BondSpec[];
  private readonly data: Float64Array;
  private readonly load: Float64Array;
  private readonly x: Float64Array;
  private readonly r: Float64Array;
  private readonly z: Float64Array;
  private readonly p: Float64Array;
  private readonly q: Float64Array;
  /** Inverse of each member's own 6 x 6 stiffness block. */
  private readonly inverse: Float64Array;
  private readonly nodeAlive: Uint8Array;
  private active: Int32Array = new Int32Array(0);
  private rz = 0;
  private started = false;
  private topologyChanged = true;
  private readonly force = new Float64Array(6);

  constructor(centres: ReadonlyArray<readonly [number, number, number]>, bonds: readonly BondSpec[]) {
    const n = (this.n = centres.length);
    this.specs = bonds;
    this.bondAlive = new Uint8Array(bonds.length).fill(1);
    this.nodeAlive = new Uint8Array(n).fill(1);
    this.bondA = Int32Array.from(bonds, (b) => b.a);
    this.bondB = Int32Array.from(bonds, (b) => b.b);
    this.data = new Float64Array(bonds.length * STRIDE);
    const vector = () => new Float64Array(n * 6);
    [this.load, this.x, this.r, this.z, this.p, this.q] = [vector(), vector(), vector(), vector(), vector(), vector()];
    this.inverse = new Float64Array(n * 36);
    bonds.forEach((b, i) => {
      const at = i * STRIDE;
      const d = this.data;
      const zero = [0, 0, 0] as const;
      const ca = centres[b.a];
      const cb = b.b === GROUND ? zero : centres[b.b];
      for (let k = 0; k < 3; k++) {
        d[at + k] = b.normal[k];
        d[at + 3 + k] = b.side1[k];
        d[at + 6 + k] = b.side2[k];
        d[at + 9 + k] = b.point[k] - ca[k];
        d[at + 12 + k] = b.b === GROUND ? 0 : b.point[k] - cb[k];
      }
      const area = b.width1 * b.width2;
      const e = b.modulus / b.length;
      const i1 = (b.width1 * b.width2 ** 3) / 12;
      const i2 = (b.width2 * b.width1 ** 3) / 12;
      d[at + 15] = e * area;
      d[at + 16] = e * SHEAR_SHARE * area;
      d[at + 17] = e * i1;
      d[at + 18] = e * i2;
      d[at + 19] = e * SHEAR_SHARE * (i1 + i2);
    });
  }

  /** Force (N) and moment about its centre (N m) that a member carries besides what its bonds do. */
  setLoad(node: number, fx: number, fy: number, fz: number, mx = 0, my = 0, mz = 0): void {
    const l = this.load;
    const i = node * 6;
    l[i] = fx;
    l[i + 1] = fy;
    l[i + 2] = fz;
    l[i + 3] = mx;
    l[i + 4] = my;
    l[i + 5] = mz;
    this.restart();
  }

  removeBond(i: number): void {
    if (!this.bondAlive[i]) return;
    this.bondAlive[i] = 0;
    this.topologyChanged = true;
    this.restart();
  }

  /** Takes a member out, with its bonds. */
  removeNode(node: number): void {
    if (!this.nodeAlive[node]) return;
    this.nodeAlive[node] = 0;
    for (let i = 0; i < this.bondA.length; i++) if (this.bondA[i] === node || this.bondB[i] === node) this.bondAlive[i] = 0;
    for (let k = node * 6; k < node * 6 + 6; k++) this.x[k] = this.load[k] = 0;
    this.topologyChanged = true;
    this.restart();
  }

  /** From the centre of the bond's first member to its patch, as built. */
  arm(bond: number): Vector3 {
    const o = bond * STRIDE + 9;
    return new Vector3(this.data[o], this.data[o + 1], this.data[o + 2]);
  }

  get bondCount(): number {
    if (this.topologyChanged) this.prepare();
    return this.active.length;
  }

  private restart(): void {
    this.started = false;
    this.settled = false;
  }

  /**
   * Improves the solution by up to `iterations` steps. Returns true once it is settled.
   * Every member still in place must be connected to the ground, or there is no solution.
   */
  solve(iterations: number): boolean {
    if (this.settled) return true;
    if (this.topologyChanged) this.prepare();
    const { x, r, z, p, q, load } = this;
    const size = this.n * 6;
    if (!this.started) {
      this.multiply(x, q);
      for (let i = 0; i < size; i++) r[i] = load[i] - q[i];
      this.precondition();
      p.set(z);
      this.rz = dot(r, z);
      this.started = true;
    }
    const goal = TOLERANCE * TOLERANCE * Math.max(dot(load, load), 1e-12);
    for (let step = 0; ; step++) {
      if (forceSquared(r) <= goal) {
        this.settled = true;
        return true;
      }
      if (step >= iterations) return false;
      this.multiply(p, q);
      const pq = dot(p, q);
      if (!(pq > 0)) {
        // Rounding has spoilt the search direction: start again from here.
        this.started = false;
        return false;
      }
      const alpha = this.rz / pq;
      for (let i = 0; i < size; i++) {
        x[i] += alpha * p[i];
        r[i] -= alpha * q[i];
      }
      this.precondition();
      const next = dot(r, z);
      const beta = next / this.rz;
      this.rz = next;
      for (let i = 0; i < size; i++) p[i] = z[i] + beta * p[i];
    }
  }

  /** How heavily a bond is loaded in the current solution. */
  utilisation(i: number, out: Utilisation): Utilisation {
    const f = this.force;
    this.bondForce(this.x, i, f);
    const s = this.specs[i];
    return patchUtilisation(s.width1, s.width2, s.strength, f[0], Math.hypot(f[1], f[2]), f[4], f[5], f[3], out);
  }

  /** Forces along normal, side 1, side 2 and moments about them that the bond exerts on member `a`. */
  private bondForce(x: Float64Array, i: number, out: Float64Array): void {
    const d = this.data;
    const o = i * STRIDE;
    const a = this.bondA[i] * 6;
    const b = this.bondB[i] * 6;
    const ax = d[o + 9];
    const ay = d[o + 10];
    const az = d[o + 11];
    // Movement of the patch as seen by a: u + theta x r
    let ux = -(x[a] + x[a + 4] * az - x[a + 5] * ay);
    let uy = -(x[a + 1] + x[a + 5] * ax - x[a + 3] * az);
    let uz = -(x[a + 2] + x[a + 3] * ay - x[a + 4] * ax);
    let tx = -x[a + 3];
    let ty = -x[a + 4];
    let tz = -x[a + 5];
    if (b >= 0) {
      const bx = d[o + 12];
      const by = d[o + 13];
      const bz = d[o + 14];
      ux += x[b] + x[b + 4] * bz - x[b + 5] * by;
      uy += x[b + 1] + x[b + 5] * bx - x[b + 3] * bz;
      uz += x[b + 2] + x[b + 3] * by - x[b + 4] * bx;
      tx += x[b + 3];
      ty += x[b + 4];
      tz += x[b + 5];
    }
    out[0] = d[o + 15] * (ux * d[o] + uy * d[o + 1] + uz * d[o + 2]);
    out[1] = d[o + 16] * (ux * d[o + 3] + uy * d[o + 4] + uz * d[o + 5]);
    out[2] = d[o + 16] * (ux * d[o + 6] + uy * d[o + 7] + uz * d[o + 8]);
    out[3] = d[o + 19] * (tx * d[o] + ty * d[o + 1] + tz * d[o + 2]);
    out[4] = d[o + 17] * (tx * d[o + 3] + ty * d[o + 4] + tz * d[o + 5]);
    out[5] = d[o + 18] * (tx * d[o + 6] + ty * d[o + 7] + tz * d[o + 8]);
  }

  /** out = K x */
  private multiply(x: Float64Array, out: Float64Array): void {
    out.fill(0);
    const { data: d, active, force: f } = this;
    for (let k = 0; k < active.length; k++) {
      const i = active[k];
      const o = i * STRIDE;
      this.bondForce(x, i, f);
      const fx = f[0] * d[o] + f[1] * d[o + 3] + f[2] * d[o + 6];
      const fy = f[0] * d[o + 1] + f[1] * d[o + 4] + f[2] * d[o + 7];
      const fz = f[0] * d[o + 2] + f[1] * d[o + 5] + f[2] * d[o + 8];
      const mx = f[3] * d[o] + f[4] * d[o + 3] + f[5] * d[o + 6];
      const my = f[3] * d[o + 1] + f[4] * d[o + 4] + f[5] * d[o + 7];
      const mz = f[3] * d[o + 2] + f[4] * d[o + 5] + f[5] * d[o + 8];
      const a = this.bondA[i] * 6;
      const ax = d[o + 9];
      const ay = d[o + 10];
      const az = d[o + 11];
      out[a] -= fx;
      out[a + 1] -= fy;
      out[a + 2] -= fz;
      out[a + 3] -= mx + ay * fz - az * fy;
      out[a + 4] -= my + az * fx - ax * fz;
      out[a + 5] -= mz + ax * fy - ay * fx;
      const b = this.bondB[i] * 6;
      if (b < 0) continue;
      const bx = d[o + 12];
      const by = d[o + 13];
      const bz = d[o + 14];
      out[b] += fx;
      out[b + 1] += fy;
      out[b + 2] += fz;
      out[b + 3] += mx + by * fz - bz * fy;
      out[b + 4] += my + bz * fx - bx * fz;
      out[b + 5] += mz + bx * fy - by * fx;
    }
  }

  private precondition(): void {
    const { inverse: m, r, z, n } = this;
    for (let node = 0; node < n; node++) {
      const i = node * 6;
      const o = node * 36;
      for (let row = 0; row < 6; row++) {
        let sum = 0;
        for (let col = 0; col < 6; col++) sum += m[o + row * 6 + col] * r[i + col];
        z[i + row] = sum;
      }
    }
  }

  /** Rebuilds the list of bonds in place and every member's preconditioner. */
  private prepare(): void {
    this.topologyChanged = false;
    this.active = Int32Array.from(this.bondAlive.keys()).filter((i) => this.bondAlive[i] === 1);
    const blocks = new Float64Array(this.n * 36);
    const d = this.data;
    const jac = new Float64Array(6);
    // K = sum over the six springs of a bond of k j j^T, with j the movement the spring sees per unit of each unknown.
    const add = (node: number, o: number, arm: number) => {
      const rx = d[o + arm];
      const ry = d[o + arm + 1];
      const rz = d[o + arm + 2];
      for (let s = 0; s < 6; s++) {
        const v = o + (s % 3) * 3;
        const [vx, vy, vz] = [d[v], d[v + 1], d[v + 2]];
        const k = s === 0 ? d[o + 15] : s < 3 ? d[o + 16] : s === 3 ? d[o + 19] : s === 4 ? d[o + 17] : d[o + 18];
        if (s < 3) {
          jac[0] = vx;
          jac[1] = vy;
          jac[2] = vz;
          jac[3] = ry * vz - rz * vy;
          jac[4] = rz * vx - rx * vz;
          jac[5] = rx * vy - ry * vx;
        } else {
          jac[0] = jac[1] = jac[2] = 0;
          jac[3] = vx;
          jac[4] = vy;
          jac[5] = vz;
        }
        for (let row = 0; row < 6; row++) for (let col = 0; col < 6; col++) blocks[node * 36 + row * 6 + col] += k * jac[row] * jac[col];
      }
    };
    for (const i of this.active) {
      add(this.bondA[i], i * STRIDE, 9);
      if (this.bondB[i] !== GROUND) add(this.bondB[i], i * STRIDE, 12);
    }
    this.inverse.fill(0);
    for (let node = 0; node < this.n; node++) if (this.nodeAlive[node]) invert6(blocks, this.inverse, node * 36);
  }
}

function dot(a: Float64Array, b: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/** Sum of the squared forces, leaving out the moments, which have another unit. */
function forceSquared(r: Float64Array): number {
  let s = 0;
  for (let i = 0; i < r.length; i += 6) s += r[i] * r[i] + r[i + 1] * r[i + 1] + r[i + 2] * r[i + 2];
  return s;
}

/** Inverts the symmetric positive definite 6 x 6 matrix at `o` by Gauss-Jordan elimination. Leaves zeros where it cannot. */
function invert6(src: Float64Array, dst: Float64Array, o: number): void {
  const a = src.slice(o, o + 36);
  const inv = new Float64Array(36);
  for (let i = 0; i < 6; i++) inv[i * 7] = 1;
  for (let c = 0; c < 6; c++) {
    const pivot = a[c * 7];
    if (!(pivot > 0)) return;
    for (let k = 0; k < 6; k++) {
      a[c * 6 + k] /= pivot;
      inv[c * 6 + k] /= pivot;
    }
    for (let row = 0; row < 6; row++) {
      if (row === c) continue;
      const f = a[row * 6 + c];
      if (f === 0) continue;
      for (let k = 0; k < 6; k++) {
        a[row * 6 + k] -= f * a[c * 6 + k];
        inv[row * 6 + k] -= f * inv[c * 6 + k];
      }
    }
  }
  dst.set(inv, o);
}
