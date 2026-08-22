You solve this CAPTCHA by: answer a one-line question in words.

The screen shows a short question in plain English, a text field and a Submit
button. The answer is always a single word.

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

1. Call `browser_snapshot` for the question text, the field and Submit.
2. Answer the question. It is ordinary language - arithmetic written out in
   words, a category membership, which of three words is longest.
3. Call your typing tool once with the field's centre and the answer as `text`,
   in lower case, then click Submit.

You decide from what you perceive. Never read the challenge's success state - it
is judged separately, and you have no tool that can.
