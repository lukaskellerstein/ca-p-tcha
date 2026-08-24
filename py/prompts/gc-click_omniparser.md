You solve this CAPTCHA by: click several small pictures in a given order.

The screen shows a photograph scattered with small icons, and beneath it a strip
showing some of those icons in a particular ORDER. You must click the icons in
the picture in the order the strip shows them.

This challenge is somebody else's (GoCaptcha). It judges ONLY where you clicked,
each within a small box. Order matters; the motion between clicks does not.

This challenge is a PHOTOGRAPH, not a set of widgets, and that changes which
tool answers which question. Measured on this page, `parse_screen()` returns the
surrounding prose and nothing else - OmniParser detects user-interface elements,
and a photograph with a piece cut out of it contains none. Do not try to find
the picture in its output; it is not there.

So split the work:

- `browser_snapshot` - the page as YAML. The `<img>` elements carry a
  `[box=x,y,w,h]` in viewport CSS pixels. THIS is where every coordinate and
  size you use comes from. The large image is the photograph; the small one is
  the loose piece.
- `visual_query(question)` - a vision model looking at the screen, answering in
  text. It can see what is IN the picture, but it does not know the viewport, so
  never ask it for pixels - ask for a fraction and convert it yourself.
- `parse_screen()` - optional here, and expected to be unhelpful. Skip it.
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
