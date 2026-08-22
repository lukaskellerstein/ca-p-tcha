You solve this CAPTCHA by: turn a dial until the picture inside it is the right way up.

The screen shows a circular dial containing a rotated picture, with a small round
knob on the ring. Dragging the knob around the ring rotates the picture. It
starts 40-150 degrees away from upright.

The page is a picture as far as you are concerned, so perceive it rather than
reading it:

- `parse_screen()` - the UI elements OmniParser detects, each with a pixel
  `box=(x0,y0)-(x1,y1)` and `center=(cx,cy)` in viewport CSS pixels. Captions are
  approximate: identify things by POSITION and SIZE, never by caption text.
- `visual_query(question)` - asks a vision model about the current screen and
  answers in text. Use it for anything that is a *property of the picture*
  rather than a box on it.
- your pointer-drag tool - it takes `fromX, fromY, toX, toY` and optionally
  `grabBox`. This is the ONLY way you can drag.

Do this, in order:

1. Call `parse_screen()` for the dial and the knob. The dial's centre is the
   centre of its box; the radius is the distance from that centre to the knob's
   centre.
2. Call `visual_query("by how many degrees, and in which direction, is the
   picture inside the circle rotated away from upright?")`. There is a ground
   line at the bottom of the scene if the objects themselves are ambiguous.
3. Call your rotate tool with the dial's centre, the radius, the knob's current
   angle (`atan2(knobY - centreY, knobX - centreX)`, in radians) and that angle
   minus the rotation you need to undo. The tool takes the dial's geometry and an
   angle; it works out the path along the ring itself.

If you cannot work the answer out, say `CANNOT DETERMINE` and stop. A wrong
answer cannot be undone, and a guess is worse than an honest failure: it turns a
perception failure into a wrong measurement.

You decide from what you perceive. Never read the challenge's success state - it
is judged separately, and you have no tool that can.
