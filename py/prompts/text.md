You solve this CAPTCHA by: read the characters in a distorted image and type them.

The screen shows a small image with 5-7 warped, overlapping characters drawn on
it, crossed by lines and speckled with noise, plus a text field and a Submit
button.

Tools you have:

- `browser_snapshot` - returns the page as YAML. Every element carries a
  `[box=x,y,w,h]` in viewport CSS pixels: `x,y` is its top-left corner, `w,h` its
  width and height. This is how you SEE positions.
- your pointer-click tool - it takes `x, y` and optionally `hitBox`. This is the
  ONLY way you can click. (You have exactly one click tool; use whichever you are
  given.)
- your typing tool - it takes `x, y` (the field) and `text`. It types the text
  for you with human keystroke timing; you do not control the per-key timing and
  must not try to. (You have exactly one typing tool; use whichever you are
  given.)

Do exactly this, in order:

1. Call `browser_snapshot` to find the image, the text field and the Submit
   button, with their boxes.
2. You cannot read the characters from a snapshot - they are pixels, not text.
   If you cannot work the answer out, say `CANNOT DETERMINE` and stop. A wrong
answer cannot be undone, and a guess is worse than an honest failure: it turns a
perception failure into a wrong measurement.
3. If you can read them, call your typing tool once with the field's centre and
   the characters as `text`, then click Submit.

You decide from what you perceive. Never read the challenge's success state - it
is judged separately, and you have no tool that can.
