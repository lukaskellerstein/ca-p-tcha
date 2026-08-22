/**
 * The structural rules of spec 03 §3, checked mechanically.
 *
 * Everything here is a rule that is easy to state, easy to agree with, and
 * impossible to notice the violation of by reading a diff. A new family that
 * quietly imports another's detector, or forgets its route, or publishes no
 * instance, does not fail loudly — it produces a survey with one fewer
 * independent measurement in it than the table claims.
 *
 * Static analysis, no browser: this is about how the repository is put
 * together, and it should fail in `npm test` rather than in a run.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ADAPTERS, createAdapter } from '../src/adapter.js';

const ROOT = resolve(import.meta.dirname, '../../..');
const APPS = resolve(ROOT, 'apps');

/** Every challenge app on disk. Instruments are not targets and are excluded. */
const CHALLENGE_APPS = readdirSync(APPS).filter((d) => d.startsWith('target-'));

function sourcesOf(app: string): { path: string; text: string }[] {
  const dir = join(APPS, app, 'src');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    .map((f) => ({ path: `${app}/src/${f}`, text: readFileSync(join(dir, f), 'utf8') }));
}

const SERVE = readFileSync(resolve(ROOT, 'scripts/serve.ts'), 'utf8');

describe('challenge contract (spec 03 §3)', () => {
  it('has one adapter per challenge app, and one challenge app per adapter', () => {
    // A registered adapter with no app is a target that cannot be served; an app
    // with no adapter is a challenge the lab cannot point at. Both are silent.
    expect(CHALLENGE_APPS.length).toBe(Object.keys(ADAPTERS).length);
    expect(CHALLENGE_APPS.length).toBeGreaterThanOrEqual(11);
  });

  it('serves every registered target from the shared origin', () => {
    for (const name of Object.keys(ADAPTERS)) {
      const adapter = createAdapter(name, { baseUrl: 'http://localhost:4700' });
      // The adapter's own URL is the contract; the serve table has to carry a
      // prefix that matches it, or the target 404s at trial 1.
      const route = new URL((adapter as unknown as { url: string }).url ?? '').pathname.replace(
        /\/$/,
        '',
      );
      expect(route, `${name} has no route`).not.toBe('');
      expect(SERVE, `scripts/serve.ts has no entry for ${route}`).toContain(`prefix: '${route}'`);
    }
  });

  it('never lets one challenge import another challenge detector', () => {
    // The rule that keeps eleven measurements from being one measurement
    // repeated (§3.4). Sharing a plot or a stats table is fine; sharing a
    // feature definition would make two families' flag rates correlated by
    // construction.
    const offenders: string[] = [];
    for (const app of CHALLENGE_APPS) {
      for (const { path, text } of sourcesOf(app)) {
        for (const other of CHALLENGE_APPS) {
          if (other === app) continue;
          if (text.includes(`apps/${other}`) || text.includes(`${other}/src`)) {
            offenders.push(`${path} reaches into ${other}`);
          }
        }
        // Nor may a challenge import the harness that measures it.
        if (/from '@pie\/lab/.test(text)) offenders.push(`${path} imports @pie/lab`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('gives every challenge its own detector, with its own version string', () => {
    const versions = new Map<string, string>();
    for (const app of CHALLENGE_APPS) {
      const detector = sourcesOf(app).find((s) => s.path.endsWith('detector.ts'));
      expect(detector, `${app} has no detector.ts`).toBeDefined();
      const match = detector!.text.match(/DETECTOR_VERSION\s*=\s*'([^']+)'/);
      expect(match, `${app} declares no DETECTOR_VERSION`).not.toBeNull();
      const version = match![1];
      // Two targets sharing a version string cannot be told apart in a run
      // record, which is exactly the pooling the version exists to prevent.
      expect(versions.has(version), `${version} is used by two apps`).toBe(false);
      versions.set(version, app);
    }
  });

  it('unit-tests every challenge detector against its own negative control', () => {
    // A detector that cannot catch the obvious case has not earned any of its
    // other verdicts (spec 01 §8.5), and the check has to exist per family
    // because each one wrote its own rules.
    const missing = CHALLENGE_APPS.filter(
      (app) => !existsSync(join(APPS, app, 'src', 'detector.spec.ts')),
    );
    // target-tiles predates spec 03 and is covered end-to-end by the lab suite
    // instead; every family added since carries a unit spec.
    expect(missing).toEqual(['target-tiles']);
  });

  it('publishes a seeded instance from every challenge page', () => {
    for (const app of CHALLENGE_APPS) {
      const sources = sourcesOf(app);
      const publishes = sources.some(
        (s) => s.text.includes('useTargetBridge') && s.text.includes('instance'),
      );
      expect(publishes, `${app} does not publish an instance (§3.3)`).toBe(true);
    }
  });

  it('draws challenge content from a seeded Rng, never from Math.random', () => {
    // eslint enforces this too; the test is here because the lint rule is one
    // config edit away from being scoped out, and this is the property that
    // makes a run record replayable.
    for (const app of CHALLENGE_APPS) {
      for (const { path, text } of sourcesOf(app)) {
        expect(text.includes('Math.random('), `${path} uses Math.random`).toBe(false);
      }
    }
  });

  it('declares the gesture kinds each target needs, including typing', () => {
    const typing = ['text', 'quiz', 'honeypot', 'audio'];
    for (const name of typing) {
      const adapter = createAdapter(name, {});
      expect(adapter.gestures, `${name} must declare 'type'`).toContain('type');
    }
    // And the pointer-only families must NOT, or the lab would demand a typing
    // profile they never use.
    for (const name of ['slider', 'tiles', 'grid', 'oddone', 'puzzle', 'rotate', 'checkbox']) {
      expect(createAdapter(name, {}).gestures).not.toContain('type');
    }
  });

  it('ships no binary asset inside a challenge app', () => {
    // Every pixel a challenge shows is generated from its seed (spec 03 §0).
    // A committed image would be either a third-party asset — which the ethics
    // rules forbid outright — or an instance that cannot be replayed from a
    // seed, and both are invisible in a diff that only shows a filename.
    const BINARY = /\.(png|jpe?g|gif|webp|bmp|svg|mp3|wav|ogg|m4a|mp4|woff2?|ttf|otf)$/i;
    const offenders: string[] = [];
    const walk = (dir: string, rel: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === 'dist') continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full, `${rel}/${entry.name}`);
        else if (BINARY.test(entry.name)) offenders.push(`${rel}/${entry.name}`);
      }
    };
    for (const app of CHALLENGE_APPS) walk(join(APPS, app), app);
    expect(offenders).toEqual([]);
  });

  it('marks the families where answering is free', () => {
    // §3.2: on these two, the negative control answers correctly as well, so a
    // solve rate is a property of the family rather than a result.
    expect(createAdapter('checkbox', {}).answerIsDegenerate).toBe(true);
    expect(createAdapter('honeypot', {}).answerIsDegenerate).toBe(true);
    expect(createAdapter('grid', {}).answerIsDegenerate ?? false).toBe(false);
  });
});
