import { describe, expect, it } from "vitest";
import { mergeLists, parseLists, type Lists } from "../src/core/library/lists";
import { mergeWorks, parseWorks } from "../src/core/library/works";
import { mergeSplit, parseSplit } from "../src/convert/split-list";
import { mergeRenames, renamePiece, type RenameBatch } from "../src/core/library/renames";

const OLD = "bach-js_cello-suite-no-1";
const NEW = "Bach, Johann Sebastian - Cello Suite No. 1";
const RENAME: RenameBatch = { at: 1000, pieces: { [OLD]: NEW }, files: { [`${OLD}__score.pdf`]: `${NEW}.pdf` } };
const UNDO: RenameBatch = { at: 2000, pieces: { [NEW]: OLD }, files: { [`${NEW}.pdf`]: `${OLD}__score.pdf` } };

describe("renamed pieces", () => {
  it("follows every rename oldest first, so an undo goes back", () => {
    expect(renamePiece([RENAME], OLD)).toBe(NEW);
    expect(renamePiece(mergeRenames([UNDO], [RENAME]), OLD)).toBe(OLD);
    expect(renamePiece([RENAME], "other_piece")).toBe("other_piece");
  });

  it("a phone's old copy of the setlists and favorites can't bring the old ids back", () => {
    const phone: Lists = parseLists({
      favorites: { [OLD]: { on: true, at: 10 } },
      setlists: { s1: { id: "s1", name: "Recital", pieces: [OLD, "x_y"], created: 1, updated: 5 } },
    });
    const drive = parseLists({
      favorites: { [NEW]: { on: true, at: 10 } },
      setlists: { s1: { id: "s1", name: "Recital", pieces: [NEW, "x_y"], created: 1, updated: 5 } },
      renamed: [RENAME],
    });
    const merged = mergeLists(phone, drive);
    expect(Object.keys(merged.favorites)).toEqual([NEW]);
    expect(merged.setlists.s1.pieces).toEqual([NEW, "x_y"]);
    expect(merged.renamed).toEqual([RENAME]);
    expect(mergeLists(drive, phone).setlists.s1.pieces).toEqual([NEW, "x_y"]); // either way round
  });

  it("works' movements follow the rename", () => {
    const phone = parseWorks({ works: { w: { id: "w", title: "Suite", movements: [OLD], created: 1, updated: 5 } } });
    const drive = parseWorks({ works: { w: { id: "w", title: "Suite", movements: [NEW], created: 1, updated: 5 } }, renamed: [RENAME] });
    expect(mergeWorks(phone, drive).works.w.movements).toEqual([NEW]);
  });

  it("the split list follows renamed pieces and PDFs", () => {
    const e = { piece: OLD, pdf: `${OLD}__score.pdf`, title: "Suite", state: "flagged", flagged: 5, at: 5 };
    const merged = mergeSplit(parseSplit({ entries: { k: e } }), parseSplit({ entries: {}, renamed: [RENAME] }));
    expect(Object.keys(merged.entries)).toEqual([`${NEW}/${NEW}.pdf`]);
  });
});
