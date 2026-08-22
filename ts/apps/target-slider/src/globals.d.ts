/**
 * The `window.__pie_target` contract used to be declared here, in the app that
 * fulfils it. It is now published by `useTargetBridge` in @pie/ui, which owns
 * the one implementation (spec 03 §3.1), and declared once by @pie/lab, which
 * is the side that reads it.
 *
 * Two ambient declarations of the same property have to be textually identical
 * types or nothing compiles, so eleven challenge apps each declaring their own
 * would make every change to the bridge an eleven-file edit.
 */
export {};
