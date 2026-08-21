/**
 * PIE §7 — randomness.
 *
 * The fast Rng keeps its 64-bit state in two uint32 halves. That is easy to get
 * subtly wrong, so it is checked against a BigInt reference implementation of
 * PCG32 written independently here in the test.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Rng, randomSeed, seedFrom, splitSeed } from '@pie/core';
import { mean, stddev } from '@pie/core';

const M = 6364136223846793005n;
const MASK64 = (1n << 64n) - 1n;

/** Textbook PCG32 in BigInt. Slow, obviously correct, used only as an oracle. */
class RefPcg32 {
  private state = 0n;
  private inc = 0n;
  constructor(initstate: bigint, initseq: bigint) {
    this.inc = ((initseq << 1n) | 1n) & MASK64;
    this.state = 0n;
    this.step();
    this.state = (this.state + initstate) & MASK64;
    this.step();
  }
  private step(): void {
    this.state = (this.state * M + this.inc) & MASK64;
  }
  next(): number {
    const old = this.state;
    this.step();
    const xorshifted = Number((((old >> 18n) ^ old) >> 27n) & 0xffffffffn);
    const rot = Number(old >> 59n);
    return ((xorshifted >>> rot) | (xorshifted << ((-rot >>> 0) & 31))) >>> 0;
  }
}

function refFromSeed(seed: string): RefPcg32 {
  const s = splitSeed(seed);
  const initstate = (BigInt(s.stateHi) << 32n) | BigInt(s.stateLo);
  const initseq = (BigInt(s.incHi) << 32n) | BigInt(s.incLo);
  return new RefPcg32(initstate, initseq);
}

/** Every .ts file under a directory, recursively. */
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

describe('PCG32', () => {
  it('matches a BigInt reference implementation bit for bit', () => {
    for (const seed of [
      '00000000000000000000000000000001',
      'deadbeefcafebabe0123456789abcdef',
      'ffffffffffffffffffffffffffffffff',
      randomSeed(),
    ]) {
      const fast = new Rng(seed);
      const ref = refFromSeed(seed);
      for (let i = 0; i < 2000; i++) {
        expect(fast.nextUint32()).toBe(ref.next());
      }
    }
  });

  it('is reproducible: the same seed yields an identical stream', () => {
    const seed = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
    const a = new Rng(seed);
    const b = new Rng(seed);
    const xs = Array.from({ length: 500 }, () => a.gaussian());
    const ys = Array.from({ length: 500 }, () => b.gaussian());
    expect(xs).toEqual(ys);
  });

  it('decorrelates different seeds', () => {
    const a = new Rng(seedFrom('trial', 1));
    const b = new Rng(seedFrom('trial', 2));
    const xs = Array.from({ length: 200 }, () => a.nextUint32());
    const ys = Array.from({ length: 200 }, () => b.nextUint32());
    expect(xs).not.toEqual(ys);
    // and not merely offset by one draw
    expect(xs.slice(1)).not.toEqual(ys.slice(0, 199));
  });

  it('produces uniform floats in [0,1)', () => {
    const r = new Rng('0f0e0d0c0b0a09080706050403020100');
    const bins = new Array(10).fill(0);
    const n = 200_000;
    for (let i = 0; i < n; i++) {
      const u = r.nextFloat();
      expect(u).toBeGreaterThanOrEqual(0);
      expect(u).toBeLessThan(1);
      bins[Math.floor(u * 10)]++;
    }
    // chi-square, 9 dof, 0.999 critical value ~ 27.9
    const expected = n / 10;
    const chi2 = bins.reduce((acc, c) => acc + ((c - expected) * (c - expected)) / expected, 0);
    expect(chi2).toBeLessThan(27.9);
  });

  it('produces standard normals via Box-Muller', () => {
    const r = new Rng('1234567890abcdef1234567890abcdef');
    const xs = Array.from({ length: 200_000 }, () => r.gaussian(0, 1));
    expect(Math.abs(mean(xs))).toBeLessThan(0.01);
    expect(Math.abs(stddev(xs) - 1)).toBeLessThan(0.01);
    // Kurtosis of a normal is 3; a broken Box-Muller usually gets this wrong.
    const m = mean(xs);
    const s = stddev(xs);
    const k = mean(xs.map((x) => Math.pow((x - m) / s, 4)));
    expect(Math.abs(k - 3)).toBeLessThan(0.1);
  });

  it('bans Math.random() across the library (§7 guardrail)', () => {
    // Comments are stripped first: several modules explain *why* Math.random is
    // banned, and the guardrail must fire on call sites, not on prose.
    const stripComments = (src: string) =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
    // Both packages, not just this one: an unseeded draw anywhere in the
    // library makes a generated gesture unreproducible, and the lab's driver
    // and baselines are just as capable of introducing one as the engine is.
    const files = [...walk('packages/core/src'), ...walk('packages/lab/src')];
    expect(files.length).toBeGreaterThan(15);
    const offenders = files.filter((f) =>
      /Math\s*\.\s*random/.test(stripComments(readFileSync(f, 'utf8'))),
    );
    expect(offenders).toEqual([]);
  });

  it('rejects malformed seeds', () => {
    expect(() => new Rng('not-hex')).toThrow();
  });
});
