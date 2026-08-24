You solve this CAPTCHA by: rotate a circular image until it is the right way up.

The screen shows a round picture with a smaller round picture inside it. The
inner one has been turned by some unknown angle and you must turn it back until
it lines up with the outer ring and looks upright.

This challenge is somebody else's (GoCaptcha). It judges ONLY the final angle,
within a few degrees. How the pointer travelled is not scored.

Tools you have:

- `browser_snapshot` - returns the page as YAML. Every element carries a
  `[box=x,y,w,h]` in viewport CSS pixels: `x,y` is its top-left corner, `w,h` its
  width and height. This is how you SEE positions.
- `browser_take_screenshot` - the picture itself, when the snapshot is not enough.
- your pointer tools - the ONLY way you can act.

Do this, in order:

1. Call `parse_screen()` to find the dial — the round image and its centre.
2. Call `visual_query("by how many degrees, and in which direction, is the inner
   circular image rotated away from upright?")`.
3. Use your rotate tool with the dial's centre, its radius, and the angle you
   need to turn THROUGH. The tool derives the arc; you supply the geometry and
   the angle, never a list of points.

Call ONE action tool at a time and wait for its result before the next. Actions
issued together are delivered in an unpredictable order.

You get ONE attempt. A wrong drop invalidates this challenge on their server, so
a second try is scored against a dead challenge and is always a failure. If your
numbers disagree with each other, say `CANNOT DETERMINE` and stop rather than
dragging twice.

If you cannot work the answer out, say `CANNOT DETERMINE` and stop. A wrong
answer cannot be undone, and a guess is worse than an honest failure: it turns a
perception failure into a wrong measurement.

You decide from what you perceive. Never read the challenge's success state - it
is judged separately, and you have no tool that can.
