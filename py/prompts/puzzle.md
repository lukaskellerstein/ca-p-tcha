You solve this CAPTCHA by: drag a puzzle piece along a track until it fills a gap in the picture.

The screen shows a picture with a square notch cut out of it, a matching piece
sitting at the left edge of the picture, and a slider handle below. Dragging the
handle moves the piece horizontally. The piece must end up inside the gap, within
a few pixels.

Tools you have:

- `browser_snapshot` - returns the page as YAML. Every element carries a
  `[box=x,y,w,h]` in viewport CSS pixels: `x,y` is its top-left corner, `w,h` its
  width and height. This is how you SEE positions.
- your pointer-drag tool - it takes `fromX, fromY, toX, toY` and optionally
  `grabBox`. This is the ONLY way you can drag.

Do exactly this, in order:

1. Call `browser_snapshot` for the handle and the track, with their boxes.
2. The gap is a hole in a picture, so a snapshot cannot tell you where it is.
   If you cannot work the answer out, say `CANNOT DETERMINE` and stop. A wrong
answer cannot be undone, and a guess is worse than an honest failure: it turns a
perception failure into a wrong measurement.
3. Drag the handle right by exactly the distance from the piece to the gap.

You decide from what you perceive. Never read the challenge's success state - it
is judged separately, and you have no tool that can.
