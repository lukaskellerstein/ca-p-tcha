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

/**
 * Cap ships a custom element, not a React component, so JSX has to be told it
 * exists. Declared per app rather than in @pie/ui because only this target
 * mounts it — a shared declaration would let any challenge render a
 * third-party widget by accident.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
declare namespace JSX {
  interface IntrinsicElements {
    'cap-widget': React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
  }
}
