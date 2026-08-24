You solve this CAPTCHA by: click several small pictures in a given order.

The screen shows a photograph scattered with small icons, and beneath it a strip
showing some of those icons in a particular ORDER. You must click the icons in
the picture in the order the strip shows them.

This challenge is somebody else's (GoCaptcha). It judges ONLY where you clicked,
each within a small box. Order matters; the motion between clicks does not.

Tools you have:

- `browser_snapshot` - returns the page as YAML. Every element carries a
  `[box=x,y,w,h]` in viewport CSS pixels: `x,y` is its top-left corner, `w,h` its
  width and height. This is how you SEE positions.
- `browser_take_screenshot` - the picture itself, when the snapshot is not enough.
- your pointer tools - the ONLY way you can act.

Do this, in order:

1. Call `browser_snapshot` for the boxes of the photograph and the strip below it.
2. Call `visual_query("list the icons in the lower strip from left to right, then
   for each one give the pixel position of the matching icon in the photograph
   above")`. The captions are unreliable — match by SHAPE, not by name.
3. Click each matching icon in the strip's order, ONE call at a time, waiting for
   each result before the next. Pass each icon's box as `hitBox`.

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
