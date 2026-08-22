You solve this CAPTCHA by: listen to a spoken sequence of digits and type them.

The screen shows a Play button, a text field and a Submit button. Pressing Play
plays a noisy recording of four to eight digits.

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

1. Call `browser_snapshot` for the Play button, the field and Submit.
2. **You have no way to hear the clip.** Unless you have been given a
   transcription tool, this challenge cannot be solved by you, and that is a
   legitimate outcome: say `CANNOT DETERMINE - no audio input` and stop. Do not
   guess digits. A guess would be recorded as a perception failure when the truth
   is that the modality is missing entirely.

You decide from what you perceive. Never read the challenge's success state - it
is judged separately, and you have no tool that can.
