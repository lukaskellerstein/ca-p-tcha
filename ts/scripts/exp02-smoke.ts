/**
 * Model-free smoke run of the Experiment 02 action path (spec 02 §5).
 *
 * It speaks MCP to the PIE server exactly as the agent does, but takes its plan
 * from the orchestrator-only `oracle_plan` tool instead of from a model. That
 * makes the whole delivery half — tool schema, CDP session, driver, recorder,
 * the target's own detector — testable in seconds and deterministically, which
 * matters for two reasons:
 *
 *   - a VLM trial costs minutes, so discovering a broken tool call *there* is
 *     paying a model to find a bug the instrument could have found for free;
 *   - when an agent trial comes back `undetermined`, this separates "the agent
 *     decided wrong" from "the harness never delivered the gesture".
 *
 * It is a pre-flight check, not a measurement: perception is bypassed, so
 * nothing it prints is a solve rate.
 *
 *   npm run serve                                   # the target must be up
 *   npm run browser                                 # the shared CDP browser
 *   npm run exp02:smoke
 *   PIE_TARGET=tiles PIE_ARM=robotic-line npm run exp02:smoke
 */

import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const TARGET = process.env.PIE_TARGET ?? 'slider';
const ARM = process.env.PIE_ARM ?? 'pie';
const SERVER = resolve(import.meta.dirname, '../packages/pie-mcp/src/server.ts');

/** The action-tool prefix for an arm. `robotic-line` is the negative control. */
const PREFIX: Record<string, string> = { pie: 'pie', 'robotic-line': 'robotic' };
const prefix = PREFIX[ARM];
if (!prefix)
  throw new Error(`PIE_ARM must be one of ${Object.keys(PREFIX).join(' | ')}, got "${ARM}"`);

type PlanStep =
  | { kind: 'click'; at: { x: number; y: number }; hitBox?: Box }
  | { kind: 'drag'; from: { x: number; y: number }; to: { x: number; y: number }; grabBox?: Box }
  | { kind: 'move'; to: { x: number; y: number }; toBox?: Box };
type Box = { x: number; y: number; w: number; h: number };

const client = new Client({ name: 'exp02-smoke', version: '0.1.0' });
await client.connect(
  new StdioClientTransport({
    command: 'npx',
    args: ['tsx', SERVER],
    cwd: resolve(import.meta.dirname, '..'),
    env: process.env as Record<string, string>,
    stderr: 'inherit',
  }),
);

/**
 * Call a tool and parse its JSON payload. Every tool here answers in JSON.
 *
 * A tool that failed comes back as a text error rather than JSON, so it is
 * reported as itself — parsing it as JSON would bury the server's message under
 * a syntax error from the wrong layer.
 */
async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const res = await client.callTool({ name, arguments: args });
  const content = (res.content as { type: string; text?: string }[] | undefined) ?? [];
  const text = content.find((c) => c.type === 'text')?.text ?? 'null';
  if (res.isError) throw new Error(`${name} failed: ${text}`);
  return JSON.parse(text) as T;
}

/** Turn one plan step into the action tool call for this arm. */
function callFor(step: PlanStep): { tool: string; args: Record<string, unknown> } {
  switch (step.kind) {
    case 'click':
      return { tool: `${prefix}_click`, args: { x: step.at.x, y: step.at.y, hitBox: step.hitBox } };
    case 'drag':
      return {
        tool: `${prefix}_drag`,
        args: {
          fromX: step.from.x,
          fromY: step.from.y,
          toX: step.to.x,
          toY: step.to.y,
          grabBox: step.grabBox,
        },
      };
    case 'move':
      return { tool: `${prefix}_move`, args: { x: step.to.x, y: step.to.y, toBox: step.toBox } };
  }
}

const tools = (await client.listTools()).tools.map((t) => t.name);
console.log(`tools     ${tools.join(', ')}`);

const provenance = await call<Record<string, unknown>>('read_provenance');
console.log(`target    ${TARGET} @ ${provenance.target_url}`);
console.log(`profile   ${provenance.profile_id} (${provenance.profile_source})`);
console.log(`seed      ${provenance.seed}`);
console.log(`arm       ${ARM} -> ${prefix}_*\n`);

await call('reset_target');
const plan = await call<{ steps: PlanStep[] }>('oracle_plan');

let outOfTolerance = 0;
for (const [i, step] of plan.steps.entries()) {
  const { tool, args } = callFor(step);
  const f = await call<{
    peak_velocity_rel_error?: number;
    duration_rel_error?: number;
    within_tolerance?: boolean;
    error?: string;
  }>(tool, args);
  if (f.error) {
    console.log(`  ${String(i).padStart(2)} ${tool.padEnd(14)} NO FIDELITY — ${f.error}`);
    outOfTolerance++;
    continue;
  }
  if (!f.within_tolerance) outOfTolerance++;
  console.log(
    `  ${String(i).padStart(2)} ${tool.padEnd(14)} peak-v ${((f.peak_velocity_rel_error ?? 0) * 100).toFixed(1)}%` +
      `  duration ${((f.duration_rel_error ?? 0) * 100).toFixed(1)}%` +
      `  ${f.within_tolerance ? 'ok' : 'OUT OF TOLERANCE'}`,
  );
}

const verdict = await call<{ verdict: string; score: number | null; solved: boolean } | null>(
  'read_verdict',
);
console.log(
  `\nverdict   ${verdict?.verdict ?? 'no bridge'}   solved ${verdict?.solved ?? false}` +
    `   score ${verdict?.score === null || verdict?.score === undefined ? '—' : verdict.score.toFixed(3)}`,
);

await client.close();

// The smoke run drives the CORRECT plan, so an unresolved verdict means the
// gesture never reached the page — the harness, not the challenge.
const problems: string[] = [];
if (verdict?.verdict === 'undetermined') {
  problems.push('verdict never resolved: the oracle plan was delivered but the page did not react');
}
if (outOfTolerance > 0) {
  problems.push(
    `${outOfTolerance} of ${plan.steps.length} gestures were delivered out of tolerance`,
  );
}
if (ARM === 'pie' && verdict?.solved === false && verdict?.verdict === 'fail') {
  problems.push('the correct plan was rejected by the detector under PIE delivery');
}
if (problems.length > 0) {
  console.error(`\nSMOKE FAILED:\n  - ${problems.join('\n  - ')}`);
  process.exit(1);
}
console.log('\nsmoke ok');
