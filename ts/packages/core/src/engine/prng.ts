/**
 * PCG32 (PIE §7).
 *
 * `Math.random()` cannot be seeded, which makes the reproducibility requirement
 * unsatisfiable and hides seed reuse — one of the named failure modes. Every
 * random number in this repo comes from an explicitly seeded `Rng`, one
 * instance per gesture, and the seed travels in the `Manifest`.
 *
 * The 64-bit state is held as two uint32 halves and advanced with Math.imul,
 * rather than BigInt: the calibrator draws tens of millions of numbers and
 * BigInt arithmetic makes that measurably slow.
 */

const MULT_HI = 0x5851f42d;
const MULT_LO = 0x4c957f2d;

/** 64x64 -> low 64 bits, as [hi, lo] uint32 pairs. */
function mul64(aHi: number, aLo: number, bHi: number, bLo: number): [number, number] {
  const a0 = aLo & 0xffff;
  const a1 = aLo >>> 16;
  const b0 = bLo & 0xffff;
  const b1 = bLo >>> 16;

  const c0 = a0 * b0;
  let c1 = (c0 >>> 16) + a1 * b0;
  let c2 = c1 >>> 16;
  c1 = (c1 & 0xffff) + a0 * b1;
  c2 += c1 >>> 16;

  const lo = (((c1 & 0xffff) << 16) | (c0 & 0xffff)) >>> 0;
  let hi = (c2 + a1 * b1) >>> 0;
  hi = (hi + Math.imul(aLo, bHi) + Math.imul(aHi, bLo)) >>> 0;
  return [hi, lo];
}

function add64(aHi: number, aLo: number, bHi: number, bLo: number): [number, number] {
  const lo = (aLo >>> 0) + (bLo >>> 0);
  const carry = lo > 0xffffffff ? 1 : 0;
  return [(aHi + bHi + carry) >>> 0, lo >>> 0];
}

/** Parse a hex string into two 64-bit values (state seed, sequence selector). */
export function splitSeed(seedHex: string): {
  stateHi: number;
  stateLo: number;
  incHi: number;
  incLo: number;
} {
  const hex = seedHex.replace(/^0x/, '').toLowerCase();
  if (!/^[0-9a-f]+$/.test(hex)) throw new Error(`Rng: seed must be hex, got "${seedHex}"`);
  const padded = hex.padStart(32, '0').slice(-32);
  const u32 = (i: number) => parseInt(padded.slice(i * 8, i * 8 + 8), 16) >>> 0;
  return { stateHi: u32(0), stateLo: u32(1), incHi: u32(2), incLo: u32(3) };
}

export class Rng {
  private sHi = 0;
  private sLo = 0;
  private iHi = 0;
  private iLo = 1;
  private spare: number | null = null;
  readonly seed: string;

  constructor(seed: string) {
    this.seed = seed;
    const { stateHi, stateLo, incHi, incLo } = splitSeed(seed);
    // inc = (initseq << 1) | 1
    this.iHi = ((incHi << 1) | (incLo >>> 31)) >>> 0;
    this.iLo = ((incLo << 1) | 1) >>> 0;
    this.sHi = 0;
    this.sLo = 0;
    this.step();
    const sum = add64(this.sHi, this.sLo, stateHi, stateLo);
    this.sHi = sum[0];
    this.sLo = sum[1];
    this.step();
  }

  private step(): void {
    const m = mul64(this.sHi, this.sLo, MULT_HI, MULT_LO);
    const s = add64(m[0], m[1], this.iHi, this.iLo);
    this.sHi = s[0];
    this.sLo = s[1];
  }

  nextUint32(): number {
    const oldHi = this.sHi;
    const oldLo = this.sLo;
    this.step();

    // xorshifted = (((state >> 18) ^ state) >> 27) & 0xffffffff
    const sh18Hi = oldHi >>> 18;
    const sh18Lo = ((oldLo >>> 18) | (oldHi << 14)) >>> 0;
    const xHi = (sh18Hi ^ oldHi) >>> 0;
    const xLo = (sh18Lo ^ oldLo) >>> 0;
    const xorshifted = (((xLo >>> 27) | (xHi << 5)) >>> 0) >>> 0;

    const rot = oldHi >>> 27; // state >> 59
    return ((xorshifted >>> rot) | (xorshifted << ((-rot >>> 0) & 31))) >>> 0;
  }

  /** Uniform in [0, 1). 53-bit mantissa from two draws. */
  nextFloat(): number {
    const hi = this.nextUint32() >>> 5; // 27 bits
    const lo = this.nextUint32() >>> 6; // 26 bits
    return (hi * 67108864 + lo) / 9007199254740992;
  }

  uniform(a: number, b: number): number {
    return a + (b - a) * this.nextFloat();
  }

  /** Integer in [a, b] inclusive. */
  int(a: number, b: number): number {
    return a + Math.floor(this.nextFloat() * (b - a + 1));
  }

  bool(p = 0.5): boolean {
    return this.nextFloat() < p;
  }

  /** Box-Muller from this same stream. Never mix in an unseeded source. */
  gaussian(mu = 0, sigma = 1): number {
    if (this.spare !== null) {
      const s = this.spare;
      this.spare = null;
      return mu + sigma * s;
    }
    let u = 0;
    let v = 0;
    let sq = 0;
    do {
      u = this.nextFloat() * 2 - 1;
      v = this.nextFloat() * 2 - 1;
      sq = u * u + v * v;
    } while (sq >= 1 || sq === 0);
    const f = Math.sqrt((-2 * Math.log(sq)) / sq);
    this.spare = v * f;
    return mu + sigma * (u * f);
  }

  /** Draw from a fitted `{mu, sigma}`, optionally truncated. */
  normal(d: { mu: number; sigma: number }, lo = -Infinity, hi = Infinity): number {
    if (!(d.sigma > 0)) return Math.min(hi, Math.max(lo, d.mu));
    for (let i = 0; i < 16; i++) {
      const x = this.gaussian(d.mu, d.sigma);
      if (x >= lo && x <= hi) return x;
    }
    return Math.min(hi, Math.max(lo, d.mu));
  }

  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)];
  }
}

/**
 * Production seed. 16 bytes of CSPRNG entropy, hex encoded.
 *
 * Uses the Web Crypto global rather than `node:crypto`, so this module stays
 * importable from a browser bundle. `globalThis.crypto` is standard in Node 19+
 * and in every browser; this package is the isomorphic half of the repo and a
 * bare `node:` import here would break every app that consumes it.
 */
export function randomSeed(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

/**
 * Deterministic seed derived from a label — used by the calibrator so that the
 * loss surface is a fixed function of theta rather than a stochastic one (§6.6).
 */
export function seedFrom(label: string, index: number): string {
  // FNV-1a over the label, then splat with the index. Cheap and stable across runs.
  let h = 0x811c9dc5;
  const s = `${label}#${index}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  const a = h >>> 0;
  const b = Math.imul(h ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  const c = Math.imul(b ^ (index + 1), 0xc2b2ae35) >>> 0;
  const d = Math.imul(c ^ 0x27d4eb2f, 0x165667b1) >>> 0;
  return [a, b, c, d].map((u) => u.toString(16).padStart(8, '0')).join('');
}
