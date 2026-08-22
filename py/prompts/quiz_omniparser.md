You solve this CAPTCHA by: answer a one-line question in words.

The screen shows a short question in plain English, a text field and a Submit
button. The answer is always a single word.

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

1. Call `parse_screen()` for the question, the field and Submit. The question is
   real text, so the accessibility snapshot reads it too - you do not need vision
   for this one.
2. Answer it in a single lower-case word.
3. Type the answer into the field and click Submit.

If you cannot work the answer out, say `CANNOT DETERMINE` and stop. A wrong
answer cannot be undone, and a guess is worse than an honest failure: it turns a
perception failure into a wrong measurement.

You decide from what you perceive. Never read the challenge's success state - it
is judged separately, and you have no tool that can.
