import { describe, expect, it } from "vitest";
import { scanBadge } from "../src/convert/scan-grade";
import type { LibraryFile } from "../src/core/library/model";

const file = (extra: Partial<LibraryFile>): LibraryFile => ({ name: "a.pdf", ...extra }) as LibraryFile;

describe("scan badge", () => {
  it("shows nothing until the PC has checked the PDF", () => {
    expect(scanBadge(file({}))).toBeNull();
    expect(scanBadge(null)).toBeNull();
    expect(scanBadge(file({ scan: "odd" as never }))).toBeNull();
  });
  it("uses the PC's reason when there is one", () => {
    const b = scanBadge(file({ scan: "poor", likely: 21, scan_note: "21% likely: very small print" }));
    expect(b).toEqual({ grade: "poor", label: "Poor scan", note: "21% likely: very small print" });
  });
  it("falls back to the likelihood, kept between 0 and 100", () => {
    expect(scanBadge(file({ scan: "good", likely: 96.4 }))?.note).toBe("96% likely to convert well");
    expect(scanBadge(file({ scan: "check", likely: 140 }))?.note).toBe("100% likely to convert well");
  });
});
