/**
 * Where did the pointer actually finish? (a debugging probe, not a measurement)
 *
 * `exp02-smoke.ts` reports delivery fidelity as peak velocity and duration —
 * the kinematic question. That says nothing about the *endpoint*, and for the
 * families whose verdict is a geometry compare (`/puzzle`, and every GoCaptcha
 * mode) the endpoint is the whole test. A gesture can be kinematically perfect
 * and still be dropped two pixels wide of the gap.
 *
 *   PIE_TARGET=gc-slide PIE_ARM=pie npx tsx scripts/probe-landing.ts
 */

import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const TARGET = process.env.PIE_TARGET ?? 'gc-slide';
const ARM = process.env.PIE_ARM ?? 'pie';
const PREFIX: Record<string, string> = { pie: 'pie', 'robotic-line': 'robotic' };
const prefix = PREFIX[ARM] ?? 'pie';
const SERVER = resolve(import.meta.dirname, '../packages/pie-mcp/src/server.ts');

const client = new Client({ name: 'probe-landing', version: '0.1.0' });
await client.connect(
  new StdioClientTransport({
    command: 'npx',
    args: ['tsx', SERVER],
    cwd: resolve(import.meta.dirname, '..'),
    env: process.env as Record<string, string>,
    stderr: 'inherit',
  }),
);

async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const res = await client.callTool({ name, arguments: args });
  const content = (res.content as { type: string; text?: string }[] | undefined) ?? [];
  const text = content.find((c) => c.type === 'text')?.text ?? 'null';
  if (res.isError) throw new Error(`${name} failed: ${text}`);
  return JSON.parse(text) as T;
}

type Pt = { x: number; y: number };
await call('reset_target');
const plan = await call<{ steps: Record<string, unknown>[] }>('oracle_plan');
console.log(`target ${TARGET} arm ${ARM}`);
console.log(`plan   ${JSON.stringify(plan.steps)}`);

// The action tools answer with fidelity only; the delivered samples go to the
// run's trace file, so that is where the endpoint is read from.
const traceFile = resolve(
  import.meta.dirname,
  `../../reports/exp02/traces/${process.env.PIE_RUN_ID}.jsonl`,
);

for (const step of plan.steps) {
  if (step.kind !== 'drag') continue;
  const from = step.from as Pt;
  const to = step.to as Pt;
  await call(`${prefix}_drag`, {
    fromX: from.x,
    fromY: from.y,
    toX: to.x,
    toY: to.y,
    grabBox: step.grabBox,
  });
  const { readFileSync } = await import('node:fs');
  const lines = readFileSync(traceFile, 'utf8').trim().split('\n');
  const rec = JSON.parse(lines[lines.length - 1]) as { delivered?: Pt[] };
  const last = rec.delivered?.[(rec.delivered?.length ?? 1) - 1];
  console.log(
    `intended end (${to.x.toFixed(2)}, ${to.y.toFixed(2)})   ` +
      `delivered end ${last ? `(${last.x.toFixed(2)}, ${last.y.toFixed(2)})` : 'n/a'}   ` +
      `dx ${last ? (last.x - to.x).toFixed(2) : '—'}  dy ${last ? (last.y - to.y).toFixed(2) : '—'}   ` +
      `samples ${rec.delivered?.length ?? 0}`,
  );
}

const v = await call<{ verdict: string; solved: boolean } | null>('read_verdict');
console.log(`verdict ${v?.verdict}  solved ${v?.solved}`);
await client.close();
process.exit(0);
