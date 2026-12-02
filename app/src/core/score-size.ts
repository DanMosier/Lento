/** "20 instruments · 547 bars": how big a score is, from counts the index already has (nothing is parsed here). */
export function scoreSize(instruments?: number, bars?: number): string {
  const out: string[] = [];
  if (instruments) out.push(`${instruments} ${instruments === 1 ? "instrument" : "instruments"}`);
  if (bars) out.push(`${bars} ${bars === 1 ? "bar" : "bars"}`);
  return out.join(" · ");
}
