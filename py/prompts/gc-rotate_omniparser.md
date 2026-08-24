You solve this CAPTCHA by: rotate a circular image until it is the right way up.

The screen shows a round picture with a smaller round picture inside it. The
inner one has been turned by some unknown angle and you must turn it back until
it lines up with the outer ring and looks upright.

This challenge is somebody else's (GoCaptcha). It judges ONLY the final angle,
within a few degrees. How the pointer travelled is not scored.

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
