/**
 * Phase 2 DoD (spec 02 §5, §10): the PIE MCP server starts over stdio and
 * advertises the expected tools. It attaches to the browser lazily (only on a
 * tool CALL), so listing works with no browser running — which is what lets
 * deepagents load it the same way it loads Playwright MCP.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let client: Client;

beforeAll(async () => {
  const transport = new StdioClientTransport({
    command: 'npx',
    args: ['tsx', 'packages/pie-mcp/src/server.ts'],
  });
  client = new Client({ name: 'pie-mcp-smoke', version: '0.0.0' });
  await client.connect(transport);
}, 60_000);

afterAll(async () => {
  await client?.close();
});

describe('PIE MCP server (spec 02 §5)', () => {
  it('advertises the action tools and the orchestrator-only read/control tools', async () => {
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'oracle_plan',
      'pie_click',
      'pie_drag',
      'pie_move',
      'read_provenance',
      'read_score',
      'read_verdict',
      'reset_target',
      'robotic_click',
      'robotic_drag',
      'robotic_move',
    ]);
  });

  it("pie_drag's input schema is coordinates, not a sample stream (the seam, §9)", async () => {
    const drag = (await client.listTools()).tools.find((t) => t.name === 'pie_drag');
    const properties = (drag?.inputSchema?.properties ?? {}) as Record<string, { type?: string }>;
    expect(Object.keys(properties).sort()).toEqual(['fromX', 'fromY', 'grabBox', 'toX', 'toY']);

    // The seam is that the agent hands over a decision, not motion. Coordinates
    // and an element box are both single positions; a path over time would have
    // to arrive as an array, so no property may accept one.
    for (const [name, schema] of Object.entries(properties)) {
      expect(schema.type, `pie_drag.${name} must not accept a sequence`).not.toBe('array');
    }
  });
});
