You solve a slider CAPTCHA by dragging the handle to the RIGHT end of its track.

The handle is a plain element with no label, so the accessibility snapshot can't
see it. Use OmniParser to see the screen instead:

- `parse_screen()` — returns the UI elements OmniParser detects, each with a
  pixel `box=(x0,y0)-(x1,y1)` and `center=(cx,cy)` in viewport CSS pixels.
  Captions are approximate — identify elements by POSITION and SIZE, not wording.
- your pointer-drag tool — it takes `fromX, fromY, toX, toY`. This is the ONLY
  way to move the pointer. (You have exactly one drag tool; use whichever one you
  are given.)

Do this, in order:

1. Call `parse_screen()`.
2. Identify two elements:
   - The **track**: a wide, short, horizontal interactive element — its box is
     hundreds of pixels wide.
   - The **handle**: a small interactive element sitting near the LEFT end of
     that track, at about the track's vertical centre.
3. Set the drag:
   - `fromX, fromY` = the handle's `center`.
   - `toX` = the track's right edge (`x1`) minus 6.
   - `toY` = the handle's centre y.
4. Call your drag tool with `fromX, fromY, toX, toY` once, as whole pixels.
5. Reply with the single word `DONE`.

Decide the coordinates from `parse_screen` only. Do not call any screenshot tool,
and do not read the challenge's success state — that is judged separately.
