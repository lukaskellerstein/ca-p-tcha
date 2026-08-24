You solve this CAPTCHA by: drag a puzzle piece sideways until it sits in the gap in the picture.

The screen shows a photograph with a small piece cut out of it, and the matching
piece sitting at the left of the SAME ROW as the gap. The piece moves
horizontally only, so the gap is always at the piece's own height — you are
solving for one number, the horizontal distance.

This challenge is somebody else's (GoCaptcha). It judges ONLY where the piece is
dropped, within about 4 pixels. Nothing about how you move is scored here, but
your tolerance for error is tighter than on our own puzzle.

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

1. Call `browser_snapshot` and take the photograph's box and the loose piece's
   box from the two `<img>` elements. EVERY pixel number you use comes from here.
2. Call `visual_query("what fraction of the photograph's width, between 0 and 1,
   is the gap's left edge from the photograph's left edge?")`. Ask for a
   FRACTION, never for pixels: the vision model does not know the viewport and
   the numbers it invents for pixels are in the wrong scale.
3. Compute `targetX = pictureBox.x + fraction * pictureBox.w + pieceBox.w / 2`.
   Drag the piece from its centre to `targetX`, keeping y EXACTLY as it is, and
   pass the piece's box as `grabBox`.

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
