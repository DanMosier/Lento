import { describe, expect, it } from "vitest";
import { flatFileName, flatImportUrl } from "../src/core/flat";

describe("Open in Flat", () => {
  it("builds Flat's import link with the file address and title", () => {
    const u = new URL(flatImportUrl("https://danmosier.github.io/Lento/examples/a b.musicxml", "Swan & Lake"));
    expect(u.origin + u.pathname).toBe("https://flat.io/score/import-url");
    expect(u.searchParams.get("url")).toBe("https://danmosier.github.io/Lento/examples/a b.musicxml");
    expect(u.searchParams.get("title")).toBe("Swan & Lake");
    expect(new URL(flatImportUrl("x.xml", " ")).searchParams.get("title")).toBe("New music score");
  });

  it("names the saved file after the title, keeping the score's extension", () => {
    expect(flatFileName("bach-prelude.musicxml", "Prelude: G major")).toBe("Prelude- G major.musicxml");
    expect(flatFileName("x.MXL", "Suite")).toBe("Suite.mxl");
    expect(flatFileName("x.xml", "")).toBe("x.xml");
    expect(flatFileName("noext", "T")).toBe("T.musicxml");
  });
});
