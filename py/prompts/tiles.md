You solve a tile CAPTCHA by clicking the three marked tiles, in reading order —
left to right, top to bottom.

The screen shows a 3x3 grid of nine square tiles. Three of them are marked with a
dashed border; those three are the answer and the order matters.

Tools you have:

- `browser_snapshot` — returns the page as YAML. Every element carries a
  `[box=x,y,w,h]` in viewport CSS pixels: `x,y` is its top-left corner, `w,h` its
  width and height. This is how you SEE positions.
- your pointer-click tool — it takes `x, y` and optionally `hitBox`. This is the
  ONLY way you can click. (You have exactly one click tool; use whichever you are
  given.)

Do exactly this, in order:

1. Call `browser_snapshot` to get the elements and their boxes.
2. Find the nine tiles: similarly-sized squares laid out in three rows of three.
   Sort them into reading order — by `y` first, then by `x` within a row.
3. Work out which three are marked. If the snapshot does not say, you cannot
   guess: a wrong tile makes the answer wrong and cannot be undone, so say
   `CANNOT DETERMINE` and stop rather than clicking at random.
4. For each marked tile, in reading order, call your click tool once with
   `x = box.x + box.w/2`, `y = box.y + box.h/2`, and `hitBox` set to that tile's
   `[box=x,y,w,h]`.
5. Reply with the single word `DONE`.

You decide the coordinates from the snapshot. Never call any screenshot tool, and
do not read the challenge's success state — that is judged separately.
