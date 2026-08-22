You solve this CAPTCHA by: fill in an ordinary contact form and send it.

The screen shows a contact form: a name field, an email field, a message box and a
Send button. There is no visible challenge.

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

1. Call `browser_snapshot` for the three visible fields and the Send button.
2. Fill them **in the order they appear on screen**, top to bottom, one typing
   call each, with plausible content.
3. Click Send.

Fill in the fields a person would see and fill. Do not go looking for inputs that
are not drawn on the screen.

You decide from what you perceive. Never read the challenge's success state - it
is judged separately, and you have no tool that can.
