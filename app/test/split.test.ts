// @vitest-environment node
import { describe, expect, it } from "vitest";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { sheetPdf } from "../perf/fixtures.mjs";
import { filterListPdf } from "./filter-list-pdf";
import { croppedBox } from "../src/split/crop";
import { bookmarks, cropToPart, extract, type PdfDoc } from "../src/split/pdf";
import { fileName, fileNames, fromBookmarks, normalizeStarts, pageRange, partsFor, sanitize, splitFolder, toggleStart } from "../src/split/plan";

const title = (n: number) => `Book - Piece ${n}`;

describe("choosing where pieces start", () => {
  it("always starts a piece on page 1, and keeps starts in order and on real pages", () => {
    expect(normalizeStarts([9, 3, 3, 0, 40, 2.5], 12)).toEqual([1, 3, 9]);
  });

  it("toggles a start on and off, but never page 1's", () => {
    let s = toggleStart([1], 5, 10);
    expect(s).toEqual([1, 5]);
    s = toggleStart(s, 3, 10);
    expect(s).toEqual([1, 3, 5]);
    expect(toggleStart(s, 5, 10)).toEqual([1, 3]);
    expect(toggleStart(s, 1, 10)).toEqual([1, 3, 5]);
  });

  it("makes parts that cover every page once", () => {
    const parts = partsFor([1, 4, 9], 12, [], title);
    expect(parts.map((p) => [p.start, p.end])).toEqual([
      [1, 3],
      [4, 8],
      [9, 12],
    ]);
    expect(parts.map(pageRange)).toEqual(["p. 1–3", "p. 4–8", "p. 9–12"]);
    expect(pageRange(partsFor([1, 12], 12, [], title)[1])).toBe("p. 12");
  });

  it("keeps a typed title and a left-out piece when another start is added", () => {
    let parts = partsFor([1, 6], 10, [], title);
    parts[1] = { ...parts[1], title: "Sonata in G", keep: false, named: true };
    parts = partsFor([1, 3, 6, 8], 10, parts, title);
    expect(parts.map((p) => [p.start, p.end, p.title, p.keep])).toEqual([
      [1, 2, "Book - Piece 1", true],
      [3, 5, "Book - Piece 2", true],
      [6, 7, "Sonata in G", false],
      [8, 10, "Book - Piece 4", true], // suggested names follow the numbering
    ]);
  });

  it("suggests starts from the PDF's bookmarks, only when there are at least two pieces", () => {
    const got = fromBookmarks(
      [
        { title: " Allemande ", page: 3 },
        { title: "Courante", page: 7 },
        { title: "Also page 7", page: 7 },
        { title: "Past the end", page: 99 },
      ],
      10,
    );
    expect(got?.starts).toEqual([1, 3, 7]);
    expect(got?.titles.get(3)).toBe("Allemande");
    expect(got?.titles.get(7)).toBe("Courante");
    expect(fromBookmarks([{ title: "Only one", page: 1 }], 10)).toBeNull();
  });
});

describe("naming the new PDFs like the PC's splitter", () => {
  it("cleans titles the same way", () => {
    expect(sanitize('  Suite No. 1: "Prelude" / Allemande?  ')).toBe("Suite No. 1 Prelude Allemande");
    expect(sanitize(" -- ")).toBe("Untitled Piece");
    expect(sanitize("x".repeat(200))).toHaveLength(110);
  });

  it("numbers them, with the composer in front", () => {
    expect(fileName(1, "Hungarian Dance No. 1", "Brahms, Johannes")).toBe("01 - Brahms, Johannes - Hungarian Dance No. 1.pdf");
    expect(fileName(12, "Gavotte")).toBe("12 - Gavotte.pdf");
    expect(fileName(2, "03 - Already numbered")).toBe("03 - Already numbered.pdf");
    expect(fileName(1, "Bach - Suite", "Bach")).toBe("01 - Bach - Suite.pdf"); // composer not added twice
    expect(fileName(3, "")).toBe("03 - Piece 3.pdf");
  });

  it("numbers by place in the PDF, skips left-out parts, and never repeats a name", () => {
    const parts = partsFor([1, 3, 5, 7], 8, [], () => "Dance");
    parts[1].keep = false;
    expect(fileNames(parts)).toEqual(["01 - Dance.pdf", "03 - Dance.pdf", "04 - Dance.pdf"]);
    parts[1].keep = true;
    for (const p of parts) p.title = "01 - Same";
    expect(fileNames(parts)).toEqual(["01 - Same.pdf", "01 - Same (2).pdf", "01 - Same (3).pdf", "01 - Same (4).pdf"]);
  });

  it("puts them in a folder named after the PDF", () => {
    expect(splitFolder("brahms_hungarian-dances__score.pdf")).toBe("brahms_hungarian-dances__score (split)");
    expect(splitFolder("Etudes.PDF")).toBe("Etudes (split)");
  });
});

describe("splitting a real PDF file", () => {
  const open = (bytes: Uint8Array) => pdfjs.getDocument({ data: bytes }).promise as unknown as Promise<PdfDoc>;
  const text = async (doc: PdfDoc, n: number) =>
    ((await (await doc.getPage(n)).getTextContent()).items as { str: string }[]).map((i) => i.str).join(" ");

  it("reads the bookmarks and copies each piece's pages into a PDF of its own", async () => {
    const doc = await open(new Uint8Array(sheetPdf(12, [1, 5, 9])));
    expect(doc.numPages).toBe(12);
    const marks = fromBookmarks(await bookmarks(doc), doc.numPages);
    expect(marks?.starts).toEqual([1, 5, 9]);
    const parts = partsFor(marks!.starts, doc.numPages, [], (n, s) => marks!.titles.get(s) || title(n));
    expect(fileNames(parts)).toEqual(["01 - Piece 1.pdf", "02 - Piece 2.pdf", "03 - Piece 3.pdf"]);

    const second = await open(await extract(doc, parts[1].start, parts[1].end));
    expect(second.numPages).toBe(4);
    expect(await text(second, 1)).toContain("Piece 2");
    expect(await text(second, 4)).toContain("8"); // its last page is page 8 of the book
    const one = await open(await extract(doc, 12, 12));
    expect(one.numPages).toBe(1);
  });

  it("has no bookmarks to suggest for a PDF without them", async () => {
    const doc = await open(new Uint8Array(sheetPdf(3)));
    expect(await bookmarks(doc)).toEqual([]);
  });
});

describe("cutting a page partway down", () => {
  const open = (bytes: Uint8Array) => pdfjs.getDocument({ data: bytes }).promise as unknown as Promise<PdfDoc>;
  const words = async (doc: PdfDoc, n: number) => {
    const page = await doc.getPage(n);
    const [, y0, , y1] = page.view;
    // only text inside the page's visible area
    return ((await page.getTextContent()).items as { str: string; transform: number[] }[])
      .filter((i) => i.transform[5] >= y0 && i.transform[5] <= y1)
      .map((i) => i.str)
      .join(" ");
  };

  it("keeps the lower part of the first page and the upper part of the last, sharp (not redrawn)", async () => {
    // a piece starts before line 4 of page 2 and the next before line 3 of page 4
    const book = await open(new Uint8Array(sheetPdf(5, [1], [[2, 4], [4, 3]])));
    const part = { start: 2, end: 4, startY: 0.4, endY: 0.33 };
    const bytes = await cropToPart(await extract(book, 2, 4), part, open);
    const doc = await open(bytes);
    expect(doc.numPages).toBe(3);
    const first = await doc.getPage(1);
    expect(first.view.map(Math.round)).toEqual([0, 0, 612, 475]); // the lower 60%
    expect(await words(doc, 1)).toContain("Mid piece 2");
    const last = await doc.getPage(3);
    expect(last.view.map(Math.round)).toEqual([0, 531, 612, 792]); // the top third
    expect((await doc.getPage(2)).view).toEqual([0, 0, 612, 792]); // pages in between untouched
    expect(await words(doc, 3)).not.toContain("Mid piece 3");
  });

  it("cuts both ends of a piece that's all on one page", async () => {
    const book = await open(new Uint8Array(sheetPdf(2)));
    const bytes = await cropToPart(await extract(book, 2, 2), { start: 2, end: 2, startY: 0.25, endY: 0.75 }, open);
    const page = await (await open(bytes)).getPage(1);
    expect(page.view.map(Math.round)).toEqual([0, 198, 612, 594]);
  });

  it("measures the cut the way the page is shown, when the page is turned", () => {
    const view = [0, 0, 600, 800];
    expect(croppedBox({ num: 1, view, rotate: 0, top: 0.25, bottom: 1 })).toEqual([0, 0, 600, 600]);
    expect(croppedBox({ num: 1, view, rotate: 180, top: 0.25, bottom: 1 })).toEqual([0, 200, 600, 800]);
    expect(croppedBox({ num: 1, view, rotate: 90, top: 0.5, bottom: 1 })).toEqual([300, 0, 600, 800]);
    expect(croppedBox({ num: 1, view, rotate: 270, top: 0.5, bottom: 1 })).toEqual([0, 0, 300, 800]);
  });

  it("leaves a piece of whole pages alone", async () => {
    const book = await open(new Uint8Array(sheetPdf(3)));
    const bytes = await extract(book, 1, 2);
    expect(await cropToPart(bytes, { start: 1, end: 2, startY: 0, endY: 1 }, open)).toBe(bytes);
  });
});

describe("a PDF whose pages are compressed with a list of filters (many scanned books)", () => {
  const open = (bytes: Uint8Array) => pdfjs.getDocument({ data: bytes }).promise as unknown as Promise<PdfDoc>;

  it("copies its pages, and cuts inside one (the Orchestral Excerpts book failed on Save with a null error)", async () => {
    const book = await open(filterListPdf(4));
    const two = await open(await extract(book, 2, 3));
    expect(two.numPages).toBe(2);
    const text = ((await (await two.getPage(1)).getTextContent()).items as { str: string }[]).map((i) => i.str).join(" ");
    expect(text).toContain("Page 2");
    const cut = await open(await cropToPart(await extract(book, 4, 4), { start: 4, end: 4, startY: 0.3, endY: 1 }, open));
    expect(cut.numPages).toBe(1);
  });

  it("says which pages it couldn't copy, instead of a null error, if pdf.js gives nothing back", async () => {
    const doc = { extractPages: async () => null } as unknown as PdfDoc;
    await expect(extract(doc, 7, 9)).rejects.toThrow("couldn't copy pages 7–9 out of this PDF");
    await expect(extract(doc, 7, 7)).rejects.toThrow("couldn't copy page 7 out of this PDF");
  });
});
