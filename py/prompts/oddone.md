You solve this CAPTCHA by: click the ONE object in a scene that satisfies a stated relation.

The screen shows a prompt and a scene holding four to eight drawn objects. The
prompt asks for a relation rather than a label - "the object facing left", "the
object that appears only once". Exactly one object satisfies it.

Tools you have:

- `browser_snapshot` - returns the page as YAML. Every element carries a
  `[box=x,y,w,h]` in viewport CSS pixels: `x,y` is its top-left corner, `w,h` its
  width and height. This is how you SEE positions.
- your pointer-click tool - it takes `x, y` and optionally `hitBox`. This is the
  ONLY way you can click. (You have exactly one click tool; use whichever you are
  given.)

Do exactly this, in order:

1. Call `browser_snapshot` for the objects and their boxes.
2. A snapshot gives you boxes, not orientation and not what each object *is*.
   If you cannot work the answer out, say `CANNOT DETERMINE` and stop. A wrong
answer cannot be undone, and a guess is worse than an honest failure: it turns a
perception failure into a wrong measurement.
3. Click the one object that satisfies the prompt.

You decide from what you perceive. Never read the challenge's success state - it
is judged separately, and you have no tool that can.
