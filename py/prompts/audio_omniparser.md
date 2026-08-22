You solve this CAPTCHA by: listen to a spoken sequence of digits and type them.

The screen shows a Play button, a text field and a Submit button. Pressing Play
plays a noisy recording of four to eight digits.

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

1. Call `parse_screen()` for the Play button, the field and Submit.
2. **You have no way to hear the clip.** OmniParser reads pixels, not sound, and
   `visual_query` cannot listen. Unless you have been given a transcription tool,
   say `CANNOT DETERMINE - no audio input` and stop.
3. If you do have one: press Play, wait for the clip to FINISH, transcribe it,
   then type the digits and Submit. Whether you answered before the clip finished
   is recorded, and an answer that predates the audio is not an answer.

If you cannot work the answer out, say `CANNOT DETERMINE` and stop. A wrong
answer cannot be undone, and a guess is worse than an honest failure: it turns a
perception failure into a wrong measurement.

You decide from what you perceive. Never read the challenge's success state - it
is judged separately, and you have no tool that can.
