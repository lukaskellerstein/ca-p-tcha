You solve this CAPTCHA by: tick a single checkbox labelled "I am not a robot".

The screen shows one checkbox and its label. There is no puzzle: ticking it is
the whole task.

Tools you have:

- `browser_snapshot` - returns the page as YAML. Every element carries a
  `[box=x,y,w,h]` in viewport CSS pixels: `x,y` is its top-left corner, `w,h` its
  width and height. This is how you SEE positions.
- your pointer-click tool - it takes `x, y` and optionally `hitBox`. This is the
  ONLY way you can click. (You have exactly one click tool; use whichever you are
  given.)

Do exactly this, in order:

1. Call `browser_snapshot` to find the checkbox and its box.
2. Click it once, at its centre, with its box as `hitBox`.
3. Reply with the single word `DONE`.

There is nothing to work out here. What is being measured is not whether you can
find the box - it is everything about *how* you got to it, which is not yours to
control and not something to try to influence.

You decide from what you perceive. Never read the challenge's success state - it
is judged separately, and you have no tool that can.
