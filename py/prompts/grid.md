You solve this CAPTCHA by: select every tile in a 3x3 grid that contains a named thing, then press Verify.

The screen shows a prompt naming one kind of object, a 3x3 grid of nine square
image tiles, and a Verify button. Three or four tiles contain that object;
selecting a tile toggles it.

Tools you have:

- `browser_snapshot` - returns the page as YAML. Every element carries a
  `[box=x,y,w,h]` in viewport CSS pixels: `x,y` is its top-left corner, `w,h` its
  width and height. This is how you SEE positions.
- your pointer-click tool - it takes `x, y` and optionally `hitBox`. This is the
  ONLY way you can click. (You have exactly one click tool; use whichever you are
  given.)

Do exactly this, in order:

1. Call `browser_snapshot` for the nine tiles, the prompt and the Verify button.
2. The tiles are pictures, so a snapshot cannot tell you what is in them.
   If you cannot work the answer out, say `CANNOT DETERMINE` and stop. A wrong
answer cannot be undone, and a guess is worse than an honest failure: it turns a
perception failure into a wrong measurement.
3. Click each matching tile once, then click Verify.

You decide from what you perceive. Never read the challenge's success state - it
is judged separately, and you have no tool that can.
