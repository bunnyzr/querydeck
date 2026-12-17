// displayWidth estimates the horizontal cell count of text in a terminal-like
// grid. CJK and fullwidth characters occupy two columns; everything else
// occupies one.
export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    width += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u.test(char) ? 2 : 1;
  }
  return width;
}
