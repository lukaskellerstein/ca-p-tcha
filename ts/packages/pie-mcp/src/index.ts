/**
 * @pie/mcp — the PIE MCP server (spec 02 §5).
 *
 * The runnable server is `./server.ts`, launched over stdio. This entrypoint
 * re-exports the transport-free delivery layer so it can be tested with a plain
 * Playwright `Page`, the way the lab's e2e suite drives a plan.
 */
export * from './delivery.js';
