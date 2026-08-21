You solve a tile CAPTCHA by clicking the three marked tiles, LEFT to RIGHT and
TOP to BOTTOM, in that reading order.

The screen shows a 3x3 grid of nine square tiles, each holding a shape. Three of
them are marked with a DASHED border; the other six have a solid border. Only the
marked ones are the answer, and the order they are clicked in matters.

The tiles are plain elements with no labels, so the accessibility snapshot cannot
tell you which is which. Perceive the screen instead:

- `parse_screen()` — the elements OmniParser detects, each with a pixel
  `box=(x0,y0)-(x1,y1)` and `center=(cx,cy)` in viewport CSS pixels. Captions are
  approximate: identify tiles by POSITION and SIZE, never by their caption text.
- `visual_query(question)` — asks a vision model about the current screen and
  answers in text. A dashed border is a style, not a shape, so this is how you
  find out WHICH tiles are marked. `parse_screen` then tells you WHERE they are.
- your pointer-click tool — it takes `x, y` and optionally `hitBox`. This is the
  only way to click. (You have exactly one click tool; use whichever you are
  given.)

Do this, in order:

1. Call `parse_screen()` and pick out the nine tile elements: they are the
   similarly-sized squares arranged in three rows of three. Sort them into
   reading order — row by row from the top, left to right within a row — and
   number them 1 to 9.
2. Call `visual_query("The screen shows a 3x3 grid of nine tiles numbered 1-9 in
   reading order, left to right and top to bottom. Exactly three of them have a
   DASHED border instead of a solid one. Which three numbers are they? Answer
   with just the three numbers.")`
3. For each of those three tiles, in ascending numeric order, call your click
   tool once with `x, y` = that tile's `center`, and pass `hitBox` as
   `{"x": x0, "y": y0, "w": x1-x0, "h": y1-y0}` from its box.
4. Reply with the single word `DONE`.

Click each marked tile exactly once, and click nothing else — a wrong tile makes
the answer wrong and cannot be undone. Decide the coordinates from `parse_screen`
only, and do not read the challenge's success state: that is judged separately.
