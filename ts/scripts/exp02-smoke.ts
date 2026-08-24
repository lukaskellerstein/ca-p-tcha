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
import { FAMILIES_WITHOUT_ORACLE } from '@pie/lab';

const TARGET = process.env.PIE_TARGET ?? 'slider';
const ARM = process.env.PIE_ARM ?? 'pie';
const SERVER = resolve(import.meta.dirname, '../packages/pie-mcp/src/server.ts');

/** The action-tool prefix for an arm. `robotic-line` is the negative control. */
const PREFIX: Record<string, string> = { pie: 'pie', 'robotic-line': 'robotic' };
const prefix = PREFIX[ARM];
if (!prefix)
  throw new Error(`PIE_ARM must be one of ${Object.keys(PREFIX).join(' | ')}, got "${ARM}"`);

/**
 * Every step kind `oracle_plan` can emit — `planStepJson` in the MCP server is
 * the other half of this contract, and the two must be read together.
 *
 * `type` and `wait` arrived with spec 03 and this script did not learn them, so
 * the pre-flight crashed outright on the five families whose plans use them
 * (`text`, `quiz`, `honeypot`, `audio`, `cap`). A pre-flight that cannot run is
 * worse than no pre-flight: those families went to the agent sweep unchecked,
 * and every minute of inference they then burned was spent finding what this
 * script exists to find for free.
 */
type PlanStep =
  | { kind: 'click'; at: { x: number; y: number }; hitBox?: Box }
  | { kind: 'drag'; from: { x: number; y: number }; to: { x: number; y: number }; grabBox?: Box }
  | { kind: 'move'; to: { x: number; y: number }; toBox?: Box }
  | { kind: 'type'; into: { x: number; y: number }; text: string; intoBox?: Box }
  | { kind: 'wait'; ms: number };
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

/**
 * Turn one plan step into the action tool call for this arm.
 *
 * `null` means "not a gesture". Only `wait` is one: it delivers no input and is
 * never scored for fidelity, because it exists for time-gated challenges where
 * the orchestrator simply sleeps. There is deliberately no tool for it — an
 * agent decides when to act by perceiving, not by being told to pause.
 */
function callFor(step: PlanStep): { tool: string; args: Record<string, unknown> } | null {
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
    case 'type':
      return {
        tool: `${prefix}_type`,
        args: { x: step.into.x, y: step.into.y, text: step.text, intoBox: step.intoBox },
      };
    case 'wait':
      return null;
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
let gestures = 0;
for (const [i, step] of plan.steps.entries()) {
  const invocation = callFor(step);
  if (!invocation) {
    // A `wait` step. Sleep for it, exactly as the orchestrator does: some
    // challenges are time-gated, and submitting before the information has
    // arrived is a wrong plan, not a caught robot.
    await new Promise((r) => setTimeout(r, step.kind === 'wait' ? step.ms : 0));
    console.log(`  ${String(i).padStart(2)} ${'wait'.padEnd(14)} ${step.kind === 'wait' ? step.ms : 0}ms`);
    continue;
  }
  gestures++;
  const { tool, args } = invocation;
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

const verdict = await call<{
  verdict: string;
  score: number | null;
  solved: boolean;
  flagged?: boolean | null;
} | null>('read_verdict');
console.log(
  `\nverdict   ${verdict?.verdict ?? 'no bridge'}   solved ${verdict?.solved ?? false}` +
    `   score ${verdict?.score === null || verdict?.score === undefined ? '—' : verdict.score.toFixed(3)}`,
);

await client.close();

const problems: string[] = [];
const notes: string[] = [];

if (outOfTolerance > 0) {
  problems.push(`${outOfTolerance} of ${gestures} gestures were delivered out of tolerance`);
}

// Whether the plan this script drove is the CORRECT answer decides what the
// verdict is allowed to prove. Four families have no oracle at all, and
// asserting one against them reported a permanent failure that reads exactly
// like a broken delivery path — the failure this script exists to find.
if (FAMILIES_WITHOUT_ORACLE.has(TARGET)) {
  notes.push(
    `${TARGET} has no oracle plan: the answer lives in GoCaptcha's own server cache, ` +
      'so this plan is a guess and its verdict is luck. Delivery fidelity above is the whole check.',
  );
} else if (verdict?.verdict === 'undetermined') {
  // `undetermined` has two causes and they need different people to fix them.
  // A detector that abstained is the calibration layer working: it means no cut
  // could be placed at the target FPR, and inventing one would be worse. Only a
  // verdict with no score behind it is evidence the gesture never landed.
  if (verdict.score !== null && verdict.score !== undefined) {
    notes.push(
      `the detector scored ${verdict.score.toFixed(3)} but abstained — no calibrated cut for ` +
        `${TARGET}. Check data/operating-points/ for a null cut_at_fpr (a degenerate reference).`,
    );
  } else {
    problems.push(
      'verdict never resolved and no score was produced: the plan was delivered but the page did not react',
    );
  }
} else if (ARM === 'pie' && verdict?.solved === false && verdict?.verdict === 'fail') {
  problems.push('the correct plan was rejected by the detector under PIE delivery');
}
if (notes.length > 0) {
  console.log(`\nnote:\n  - ${notes.join('\n  - ')}`);
}
if (problems.length > 0) {
  console.error(`\nSMOKE FAILED:\n  - ${problems.join('\n  - ')}`);
  process.exit(1);
}
console.log('\nsmoke ok');
