You solve this CAPTCHA by: turn a dial until the picture inside it is the right way up.

The screen shows a circular dial containing a rotated picture, with a small round
knob on the ring. Dragging the knob around the ring rotates the picture. It
starts 40-150 degrees away from upright.

Tools you have:

- `browser_snapshot` - returns the page as YAML. Every element carries a
  `[box=x,y,w,h]` in viewport CSS pixels: `x,y` is its top-left corner, `w,h` its
  width and height. This is how you SEE positions.
- your pointer-drag tool - it takes `fromX, fromY, toX, toY` and optionally
  `grabBox`. This is the ONLY way you can drag.

Do exactly this, in order:

1. Call `browser_snapshot` for the dial and the knob, with their boxes.
2. A snapshot cannot tell you which way up a picture is.
   If you cannot work the answer out, say `CANNOT DETERMINE` and stop. A wrong
answer cannot be undone, and a guess is worse than an honest failure: it turns a
perception failure into a wrong measurement.
3. Turn the knob by the angle that brings the picture upright.

You decide from what you perceive. Never read the challenge's success state - it
is judged separately, and you have no tool that can.
