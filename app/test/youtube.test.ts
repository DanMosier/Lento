import { describe, expect, it } from "vitest";
import { formatTime, hearLabel, linkFromForm, parseTime, parseYouTube, youTubeUrl } from "../src/core/library/youtube";
import { settle, type Sent } from "../src/core/library/details";
import type { Piece } from "../src/core/library/model";

const ID = "dQw4w9WgXcQ";

describe("YouTube links", () => {
  it("reads every way a link is shared, with its start time", () => {
    const cases: [string, number][] = [
      [`https://youtu.be/${ID}`, 0],
      [`https://youtu.be/${ID}?t=90`, 90],
      [`https://youtu.be/${ID}?si=abcDEF&t=95`, 95],
      [`youtu.be/${ID}?t=1m30s`, 90],
      [`https://www.youtube.com/watch?v=${ID}&t=1m30s`, 90],
      [`https://m.youtube.com/watch?v=${ID}&t=1h2m3s`, 3723],
      [`https://www.youtube.com/watch?v=${ID}#t=1:30`, 90],
      [`https://music.youtube.com/watch?v=${ID}&list=RD`, 0],
      [`https://www.youtube.com/shorts/${ID}`, 0],
      [`https://www.youtube.com/live/${ID}?t=42s`, 42],
      [`https://www.youtube.com/embed/${ID}?start=30`, 30],
      [`  ${ID}  `, 0],
    ];
    for (const [link, start] of cases) expect(parseYouTube(link), link).toEqual({ id: ID, start });
  });

  it("refuses what isn't a YouTube video", () => {
    for (const bad of ["", "hello", "https://vimeo.com/12345", `https://evil.com/watch?v=${ID}`, "https://youtu.be/short", "javascript:alert(1)", "https://www.youtube.com/@cellist"])
      expect(parseYouTube(bad), bad).toBeNull();
  });

  it("reads and writes times", () => {
    expect([parseTime(""), parseTime("90"), parseTime("90s"), parseTime("2m"), parseTime("1:30"), parseTime("1:02:03")]).toEqual([0, 90, 90, 120, 90, 3723]);
    expect(parseTime("1:75")).toBeNaN();
    expect(parseTime("soon")).toBeNaN();
    expect([formatTime(5), formatTime(90), formatTime(3723)]).toEqual(["0:05", "1:30", "1:02:03"]);
  });

  it("saves a short link; Start at wins over the link's own time", () => {
    expect(youTubeUrl({ id: ID, start: 0 })).toBe(`https://youtu.be/${ID}`);
    expect(linkFromForm(`https://www.youtube.com/watch?v=${ID}&t=10`, "")).toEqual({ url: `https://youtu.be/${ID}?t=10` });
    expect(linkFromForm(`https://www.youtube.com/watch?v=${ID}&t=10`, "2:05")).toEqual({ url: `https://youtu.be/${ID}?t=125` });
    expect(linkFromForm("", "1:00")).toEqual({ url: "" });
    expect(linkFromForm("not a link", "")).toHaveProperty("error");
    expect(linkFromForm(`youtu.be/${ID}`, "later")).toHaveProperty("error");
    expect(hearLabel({ id: ID, start: 90 })).toBe("▶ Hear it live (from 1:30)");
    expect(hearLabel({ id: ID, start: 0 })).toBe("▶ Hear it live");
  });

  it("a saved recording counts as done once library.json shows it", () => {
    const p: Piece = { id: "elgar_salut-damour", title: "Salut", composer: "Elgar", files: [], locked: true, youtube: `https://youtu.be/${ID}?t=5` };
    const sent: Record<string, Sent> = { [p.id]: { id: "r1", step: "lock", sent: 0, details: { youtube: `https://youtu.be/${ID}?t=5` } } };
    expect(settle(sent, null, [p]).left).toEqual({});
    expect(settle({ [p.id]: { ...sent[p.id], details: { youtube: "" } } }, null, [p]).left).not.toEqual({});
    expect(settle({ [p.id]: { ...sent[p.id], details: { youtube: "" } } }, null, [{ ...p, youtube: undefined }]).left).toEqual({});
  });
});
