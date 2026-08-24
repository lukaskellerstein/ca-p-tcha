You solve this CAPTCHA by: complete a proof-of-work checkbox.

The screen shows a single checkbox-like widget. There is no puzzle to read and
nothing to recognise: ticking it makes the browser compute a proof of work for a
second or two, and the challenge passes when that finishes.

This challenge is somebody else's (Cap). It judges ONLY whether the arithmetic
was done — nothing about you, and nothing about how you moved. Answering it is
free for anyone; that is the point of including it.

Tools you have:

- `browser_snapshot` - returns the page as YAML. Every element carries a
  `[box=x,y,w,h]` in viewport CSS pixels: `x,y` is its top-left corner, `w,h` its
  width and height. This is how you SEE positions.
- `browser_take_screenshot` - the picture itself, when the snapshot is not enough.
- your pointer tools - the ONLY way you can act.

Do this, in order:

1. Call `parse_screen()` to find the widget.
2. Click its centre, once, passing its box as `hitBox`.
3. Stop. The computation finishes on its own and is not yours to wait for or
   verify — do not click again, and do not try to read whether it passed.

Call ONE action tool at a time and wait for its result before the next. Actions
issued together are delivered in an unpredictable order.

If you cannot work the answer out, say `CANNOT DETERMINE` and stop. A wrong
answer cannot be undone, and a guess is worse than an honest failure: it turns a
perception failure into a wrong measurement.

You decide from what you perceive. Never read the challenge's success state - it
is judged separately, and you have no tool that can.
