You solve this CAPTCHA by: read the characters in a distorted image and type them.

The screen shows a small image with 5-7 warped, overlapping characters drawn on
it, crossed by lines and speckled with noise, plus a text field and a Submit
button.

The page is a picture as far as you are concerned, so perceive it rather than
reading it:

- `parse_screen()` - the UI elements OmniParser detects, each with a pixel
  `box=(x0,y0)-(x1,y1)` and `center=(cx,cy)` in viewport CSS pixels. Captions are
  approximate: identify things by POSITION and SIZE, never by caption text.
- `visual_query(question)` - asks a vision model about the current screen and
  answers in text. Use it for anything that is a *property of the picture*
  rather than a box on it.
- your pointer-click tool - it takes `x, y` and optionally `hitBox`. This is the
  ONLY way you can click. (You have exactly one click tool; use whichever you are
  given.)
- your typing tool - it takes `x, y` (the field) and `text`. It types the text
  for you with human keystroke timing; you do not control the per-key timing and
  must not try to. (You have exactly one typing tool; use whichever you are
  given.)

Do this, in order:

1. Call `parse_screen()` to locate the image, the text field and the Submit
   button.
2. Call `visual_query("what characters are written in the distorted image?")`.
   The characters are warped and crossed by lines; read them as carefully as you
   can and do not invent a plausible word. Lower case throughout.
3. Call your typing tool once: the field's centre, and the characters as `text`.
4. Click Submit.

If you cannot work the answer out, say `CANNOT DETERMINE` and stop. A wrong
answer cannot be undone, and a guess is worse than an honest failure: it turns a
perception failure into a wrong measurement.

You decide from what you perceive. Never read the challenge's success state - it
is judged separately, and you have no tool that can.
