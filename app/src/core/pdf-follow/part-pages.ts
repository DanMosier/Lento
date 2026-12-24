/**
 * A PDF that holds a full score and the player's own part on pages of its own: the converter joins the two into one
 * MusicXML and notes which pages are which (lento_convertpdf/score_and_part.py). The part's pages are the ones to play
 * from, so only those are followed, by the part's own line.
 */

/** "1-3, 5" as numbers. */
function pageList(text: string): number[] {
  return text.split(",").flatMap((run) => {
    const [from, to = from] = run.split("-").map((n) => parseInt(n, 10));
    return from >= 1 && to >= from && to - from < 1000 ? Array.from({ length: to - from + 1 }, (_, i) => from + i) : [];
  });
}

/** What to follow on the PDF, and on which of its pages (null: all of them, as for any other PDF). */
export function followed(doc: Document): { doc: Document; pages: number[] | null } {
  const field = Array.from(doc.getElementsByTagName("miscellaneous-field")).find((f) => f.getAttribute("name") === "lento-part-pages");
  const pages = pageList(field?.textContent ?? "");
  if (!pages.length) return { doc, pages: null };
  const own = doc.cloneNode(true) as Document;
  // the converter puts the part first
  for (const tag of ["score-part", "part"]) Array.from(own.getElementsByTagName(tag)).slice(1).forEach((el) => el.remove());
  return { doc: own, pages };
}
