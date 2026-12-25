import { describe, expect, it, vi } from "vitest";
import { Drive, MemoryCache, type DriveFile } from "../src/core/library/drive";
import { DriveLibrary, openPieceFolder } from "../src/core/library/library";
import { folderIdFromLink, musicxmlOf, parseIndex, requestName, search, type Piece } from "../src/core/library/model";

const INDEX = {
  format: "lento-library",
  version: 1,
  generated: "2026-11-25T00:00:00+00:00",
  pieces: [
    {
      id: "saint-saens_the-swan",
      title: "The Swan",
      composer: "Saint-Saëns",
      tags: ["legato", "vibrato"],
      files: [
        { name: "saint-saens_the-swan.musicxml", kind: "musicxml", variant: "" },
        { name: "saint-saens_the-swan__imslp.pdf", kind: "pdf", variant: "imslp" },
      ],
    },
    {
      id: "bach_cello-suite-1-prelude_bwv1007",
      title: "Cello Suite No. 1: Prelude",
      composer: "J. S. Bach",
      catalog_no: "BWV 1007",
      tags: ["string-crossings"],
      files: [{ name: "bach_cello-suite-1-prelude_bwv1007__barenreiter.pdf", kind: "pdf", variant: "barenreiter" }],
    },
  ],
};

describe("library index", () => {
  it("parses and searches with accents, ids and tags", () => {
    const idx = parseIndex(JSON.stringify(INDEX));
    const ids = (q: string, tag = "") => search(idx.pieces, q, tag).map((p: Piece) => p.id);
    expect(ids("")).toEqual(["bach_cello-suite-1-prelude_bwv1007", "saint-saens_the-swan"]);
    expect(ids("saint saens")).toEqual(["saint-saens_the-swan"]);
    expect(ids("bwv 1007")).toEqual(["bach_cello-suite-1-prelude_bwv1007"]);
    expect(ids("", "vibrato")).toEqual(["saint-saens_the-swan"]);
    expect(ids("swan", "string-crossings")).toEqual([]);
    expect(() => parseIndex('{"pieces": []}')).toThrow(/lento-library/);
  });

  it("reads Drive folder links", () => {
    expect(folderIdFromLink("https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz012345?usp=sharing")).toBe("1AbCdEfGhIjKlMnOpQrStUvWxYz012345");
    expect(folderIdFromLink("https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUvWxYz012345")).toBe("1AbCdEfGhIjKlMnOpQrStUvWxYz012345");
    expect(folderIdFromLink("not a link")).toBeNull();
  });
});

/** A pretend Drive: path -> file, answering the two calls the library makes. */
function fakeDrive(files: Record<string, { id: string; body?: string; modifiedTime?: string }>) {
  const byId = new Map(Object.entries(files).map(([path, f]) => [f.id, { ...f, path }]));
  const calls: string[] = [];
  let online = true;
  let next = 0;
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push((init?.method ?? "GET") + " " + url.pathname + url.search);
    if (!online) throw new TypeError("Failed to fetch");
    if (init?.method === "POST") {
      const text = String(init.body);
      const meta = JSON.parse(text.includes("--lento") ? text.split("\r\n\r\n")[1].split("\r\n")[0] : text) as { name: string; parents: string[] };
      const parent = meta.parents[0] === "ROOT" ? "" : byId.get(meta.parents[0])!.path + "/";
      const content = text.includes("--lento") ? text.split("\r\n\r\n")[2]?.split("\r\n--")[0] : undefined;
      const f = { id: `NEW${next++}`, body: content ?? text, modifiedTime: `m${next}` };
      files[parent + meta.name] = f;
      byId.set(f.id, { ...f, path: parent + meta.name });
      return new Response(JSON.stringify({ id: f.id, name: meta.name, mimeType: "x" }), { status: 200 });
    }
    if (init?.method === "PATCH") {
      const f = byId.get(decodeURIComponent(url.pathname.split("/").pop()!))!;
      if (String(init.body) === JSON.stringify({ trashed: true })) {
        if (f.id.startsWith("HAND")) return new Response(JSON.stringify({ error: { message: "insufficient permissions" } }), { status: 403 });
        delete files[f.path];
        byId.delete(f.id);
        return new Response("{}", { status: 200 });
      }
      f.body = files[f.path].body = String(init.body);
      f.modifiedTime = files[f.path].modifiedTime = `m${next++}`;
      return new Response(JSON.stringify({ id: f.id, name: f.path, mimeType: "x", modifiedTime: f.modifiedTime }), { status: 200 });
    }
    if (url.searchParams.get("alt") === "media") {
      const f = byId.get(decodeURIComponent(url.pathname.split("/").pop()!));
      const body = (f && files[f.path]?.body) ?? f?.body ?? "";
      const range = /^bytes=(\d+)-$/.exec((init?.headers as Record<string, string> | undefined)?.Range ?? "");
      if (range) calls.push(`range ${range[1]}`);
      return new Response(range ? body.slice(Number(range[1])) : body, { status: f ? (range ? 206 : 200) : 404 }); // files may be changed by a test
    }
    if (!url.searchParams.get("q")) {
      const f = byId.get(decodeURIComponent(url.pathname.split("/").pop()!));
      if (!f) return new Response(JSON.stringify({ error: { message: "File not found" } }), { status: 404 });
      return new Response(JSON.stringify({ id: f.id, name: f.path, mimeType: "x", modifiedTime: files[f.path]?.modifiedTime ?? f.modifiedTime }), { status: 200 });
    }
    const m = url.searchParams.get("q")!.match(/^'(.+)' in parents and name = '(.+)' and trashed = false$/)!;
    const parent = m[1] === "ROOT" ? "" : byId.get(m[1])!.path + "/";
    const f = files[parent + m[2].replace(/\\'/g, "'")];
    const out: DriveFile[] = f ? [{ id: f.id, name: m[2], mimeType: "x", modifiedTime: f.modifiedTime, webViewLink: `https://drive/${f.id}`, size: f.body === undefined ? undefined : String(f.body.length) }] : [];
    return new Response(JSON.stringify({ files: out }), { status: 200 });
  }) as typeof fetch;
  return { fetcher, calls, files, setOnline: (v: boolean) => (online = v) };
}

describe("practice logs", () => {
  it("adds to the day's file in the piece's folder, or in the library folder without one", async () => {
    const d = fakeDrive({ pieces: { id: "P" }, "pieces/swan": { id: "S" } });
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache());
    const name = (inPiece: boolean) => (inPiece ? "day.md" : "day - Swan.md");
    await lib.writeLog("swan", name, (old) => `${old}one`);
    await lib.writeLog("swan", name, (old) => `${old} two`);
    expect(d.files["pieces/swan/Practice log/day.md"].body).toBe("one two");
    await lib.writeLog(null, name, () => "scale");
    await lib.writeLog("gone", name, (old) => `${old} gone`); // its folder was split or deleted
    expect(d.files["Practice log/day - Swan.md"].body).toBe("scale gone");
    d.setOnline(false);
    await expect(new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache()).writeLog("swan", name, () => "")).rejects.toThrow();
  });
});

describe("PC status and restart requests", () => {
  it("reads the PC's status past the browser cache, newest copy first, and asks for a restart", async () => {
    const d = fakeDrive({ requests: { id: "R" }, "requests/_status.json": { id: "ST", body: JSON.stringify({ pc: "PC", state: "idle", heartbeat: "x" }) } });
    const caches: (RequestCache | undefined)[] = [];
    const urls: string[] = [];
    const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => {
      caches.push(init?.cache);
      urls.push(String(input));
      return d.fetcher(input, init);
    }) as typeof fetch;
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", fetcher), new MemoryCache());
    expect((await lib.pcStatus())!.pc).toBe("PC");
    expect(caches.slice(-3)).toEqual(["no-store", "no-store", "no-store"]); // two listings and the download
    expect(urls.some((u) => u.includes("orderBy=modifiedTime+desc") && u.includes("_status.json"))).toBe(true);

    await lib.askPcRestart();
    expect(JSON.parse(d.files["requests/_restart.json"].body!)).toMatchObject({ from: "app" });
    const first = d.files["requests/_restart.json"].id;
    await lib.askPcRestart(); // asked again before the PC picked it up: the same file, updated
    expect(d.files["requests/_restart.json"].id).toBe(first);
  });
});

describe("PC status the PC uploads itself", () => {
  const status = (heartbeat: string) => JSON.stringify({ pc: "PC", state: "converting", heartbeat });
  const at = (h: string) => `2026-12-22T${h}:00+00:00`;
  const setup = () => {
    const d = fakeDrive({
      requests: { id: "R" },
      "requests/_status.json": { id: "ST", body: status(at("00:40")) },
      "requests/_live_status.json": { id: "PT", body: JSON.stringify({ file_id: "LIVE" }) },
      "app/status.json": { id: "LIVE", body: status(at("03:35")) },
    });
    return { d, lib: new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache()) };
  };

  it("shows the newer heartbeat when Drive for Desktop is hours behind, and the synced one when that is newer", async () => {
    const { d, lib } = setup();
    expect((await lib.pcStatus())!.heartbeat).toBe(at("03:35"));
    d.files["requests/_status.json"].body = status(at("04:00"));
    expect((await lib.pcStatus())!.heartbeat).toBe(at("04:00"));
  });

  it("falls back to the synced one when the uploaded one can't be read", async () => {
    const { d, lib } = setup();
    d.files["requests/_live_status.json"].body = JSON.stringify({ file_id: "GONE" });
    expect((await lib.pcStatus())!.heartbeat).toBe(at("00:40"));
  });
});

describe("Drive library", () => {
  it("loads the index, opens scores, and falls back to the saved copy offline", async () => {
    const d = fakeDrive({
      "library.json": { id: "IDX", body: JSON.stringify(INDEX), modifiedTime: "t1" },
      pieces: { id: "P" },
      "pieces/saint-saens_the-swan": { id: "S" },
      "pieces/saint-saens_the-swan/saint-saens_the-swan.musicxml": { id: "X", body: "<score-partwise/>", modifiedTime: "t1" },
      "pieces/saint-saens_the-swan/saint-saens_the-swan__imslp.pdf": { id: "PDF" },
    });
    const cache = new MemoryCache();
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), cache);
    const idx = await lib.loadIndex();
    expect(idx.pieces).toHaveLength(2);
    const swan = idx.pieces.find((p) => p.id === "saint-saens_the-swan")!;

    const xml = await lib.open(swan, swan.files[0]);
    expect(new TextDecoder().decode(xml.data)).toBe("<score-partwise/>");
    const pdf = await lib.open(swan, swan.files[1]);
    expect(pdf.data).toBeUndefined();
    expect(pdf.link).toBe("https://drive/PDF");
    // folders are looked up once per session, and an unchanged file is not downloaded again
    const before = d.calls.length;
    await lib.open(swan, swan.files[0]);
    expect(d.calls.slice(before).filter((c) => c.includes("alt=media"))).toHaveLength(0);
    expect(d.calls.filter((c) => c.includes("name+%3D+%27pieces%27"))).toHaveLength(1);

    d.setOnline(false);
    const offline = await lib.open(swan, swan.files[0]);
    expect(offline.offline).toBe(true);
    expect(new TextDecoder().decode(offline.data)).toBe("<score-partwise/>");
    expect((await lib.cachedIndex())!.pieces).toHaveLength(2);
    await expect(lib.open(swan, swan.files[1], true)).rejects.toThrow();
  });
});

describe("MusicXML beside the PDF, and conversion requests", () => {
  it("practises from the MusicXML of the same name, and queues PDFs without one", async () => {
    const pdfWithXml = { name: "a_b__ed.pdf", kind: "pdf" as const, variant: "ed", musicxml: "a_b__ed.musicxml", quality: "REVIEW" };
    expect(musicxmlOf(pdfWithXml)).toEqual({ name: "a_b__ed.musicxml", kind: "musicxml", variant: "ed", quality: "REVIEW" });
    expect(musicxmlOf({ name: "a_b__x.pdf", kind: "pdf", variant: "x" })).toBeNull();
    expect(requestName({ name: "faure_elegie_op24__imslp.pdf", kind: "pdf", variant: "imslp" })).toBe("convert__faure_elegie_op24__imslp.json");

    const d = fakeDrive({ "library.json": { id: "IDX", body: JSON.stringify(INDEX) } });
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache());
    const idx = await lib.loadIndex();
    const bach = idx.pieces.find((p) => p.id.startsWith("bach"))!;
    expect(await lib.requestConversion([{ piece: bach, file: bach.files[0] }], new Date("2026-11-25T00:00:00Z"))).toBe(1);
    expect(d.files["requests"]).toBeDefined(); // the folder was made
    const req = d.files["requests/convert__bach_cello-suite-1-prelude_bwv1007__barenreiter.json"];
    expect(req.body).toContain('"pdf":"bach_cello-suite-1-prelude_bwv1007__barenreiter.pdf"');
    // asking again does not make a second file
    expect(await lib.requestConversion([{ piece: bach, file: bach.files[0] }])).toBe(0);
  });
});

describe("files kept beside a score (score marks)", () => {
  it("creates, updates, reads back, and works offline from the saved copy", async () => {
    const d = fakeDrive({ pieces: { id: "P" }, "pieces/swan": { id: "S" } });
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache());
    expect(await lib.readSidecar("swan", "swan.marks.json")).toBeNull();
    await lib.writeSidecar("swan", "swan.marks.json", { marks: [1] });
    expect(JSON.parse(d.files["pieces/swan/swan.marks.json"].body!)).toEqual({ marks: [1] });
    await lib.writeSidecar("swan", "swan.marks.json", { marks: [1, 2] });
    expect(d.calls.filter((c) => c.startsWith("PATCH"))).toHaveLength(1); // the second save updates the same file
    expect(await lib.readSidecar("swan", "swan.marks.json")).toEqual({ marks: [1, 2] });
    d.setOnline(false);
    expect(await lib.readSidecar("swan", "swan.marks.json")).toEqual({ marks: [1, 2] });
  });
});

describe("checking for a newer index", () => {
  it("downloads library.json again only when Drive's copy changed", async () => {
    const d = fakeDrive({ "library.json": { id: "IDX", body: JSON.stringify(INDEX), modifiedTime: "t1" } });
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache());
    await lib.loadIndex();
    const downloads = () => d.calls.filter((c) => c.includes("alt=media")).length;
    expect(await lib.newerIndex()).toBeNull();
    expect(downloads()).toBe(1);
    d.files["library.json"].modifiedTime = "t2";
    d.files["library.json"].body = JSON.stringify({ ...INDEX, pieces: INDEX.pieces.slice(0, 1) });
    expect((await lib.newerIndex())?.pieces).toHaveLength(1);
    expect(downloads()).toBe(2);
  });
});

describe("favorites and setlists file", () => {
  it("lives beside library.json, created once and then updated, and merges two devices' changes", async () => {
    const { mergeLists, parseLists, setFavorite, emptyLists, favoriteIds } = await import("../src/core/library/lists");
    const d = fakeDrive({});
    const phone = new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache());
    const pc = new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache());
    expect(await phone.readRootJson("lento-lists.json")).toBeNull();
    await phone.writeRootJson("lento-lists.json", setFavorite(emptyLists(), "swan", true, 10));
    expect(d.files["lento-lists.json"]).toBeTruthy();
    // the PC starred something else meanwhile: it reads, merges, writes back the same file
    const remote = parseLists(await pc.readRootJson("lento-lists.json"));
    await pc.writeRootJson("lento-lists.json", mergeLists(setFavorite(emptyLists(), "bach", true, 20), remote));
    expect(d.calls.filter((c) => c.startsWith("PATCH"))).toHaveLength(1);
    expect(favoriteIds(parseLists(await phone.readRootJson("lento-lists.json")))).toEqual(new Set(["swan", "bach"]));
  });
});

describe("removing PDFs from the queue", () => {
  it("bins the app's own request files and leaves a cancel note for the PC about ones made there", async () => {
    const d = fakeDrive({
      requests: { id: "R" },
      "requests/convert__a_b__x.json": { id: "NEWa", body: "{}" },
      "requests/convert__c_d__x.json": { id: "HAND1", body: "{}" },
    });
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache());
    const r = await lib.cancelConversion(["a_b__x.pdf", "c_d__x.pdf", "gone__x.pdf"]);
    expect(r).toEqual({ removed: ["a_b__x.pdf", "gone__x.pdf"], viaPc: ["c_d__x.pdf"], failed: [] });
    expect(d.files["requests/convert__a_b__x.json"]).toBeUndefined();
    expect(d.files["requests/convert__c_d__x.json"]).toBeDefined();
    const note = Object.keys(d.files).find((k) => k.startsWith("requests/_cancel_"));
    expect(note).toBeDefined();
    expect(JSON.parse(String(d.files[note!].body)).pdfs).toEqual(["c_d__x.pdf"]);
  });
});

describe("finding the library by itself", () => {
  it("picks the folder whose library.json sits beside pieces/, and saves it on this device", async () => {
    const { findLibrary, libraryFolder } = await import("../src/core/library/connection");
    const found = [
      { id: "J1", name: "library.json", mimeType: "application/json", parents: ["OLDCOPY"] }, // newest, but no pieces/
      { id: "J2", name: "library.json", mimeType: "application/json", parents: ["LIB"] },
    ];
    const fetcher = (async (input: RequestInfo | URL) => {
      const q = new URL(String(input)).searchParams.get("q")!;
      if (q.startsWith("name = 'library.json'")) return new Response(JSON.stringify({ files: found }), { status: 200 });
      const has = q.startsWith("'LIB' in parents and name = 'pieces'");
      return new Response(JSON.stringify({ files: has ? [{ id: "P", name: "pieces", mimeType: "folder" }] : [] }), { status: 200 });
    }) as typeof fetch;
    expect(await findLibrary(new Drive(async () => "token", fetcher))).toBe("LIB");
    expect(libraryFolder()).toBe("https://drive.google.com/drive/folders/LIB");
    const none = (async () => new Response(JSON.stringify({ files: [] }), { status: 200 })) as typeof fetch;
    expect(await findLibrary(new Drive(async () => "token", none))).toBeNull();
  });
});

describe("Lento App Data", () => {
  const files = (home: string) => ({
    [`${home}library.json`]: { id: "IDX", body: JSON.stringify(INDEX), modifiedTime: "t1" },
    [`${home}lento-lists.json`]: { id: "L", body: '{"a":1}' },
    [`${home}requests`]: { id: "R" },
    [`${home}requests/_status.json`]: { id: "ST", body: JSON.stringify({ pc: "PC", heartbeat: "2026-12-25T00:00:00Z" }) },
    [`${home}_cleaned`]: { id: "C" },
    [`${home}_cleaned/a.pdf`]: { id: "CA" },
    pieces: { id: "P" },
    "pieces/swan": { id: "S" },
    inbox: { id: "I" },
    "inbox/b.pdf": { id: "IB" },
  });
  const open = (d: ReturnType<typeof fakeDrive>) => new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache());

  it("finds Lento's own files there, and the music in the library folder", async () => {
    const d = fakeDrive({ "Lento App Data": { id: "A" }, ...files("Lento App Data/") });
    const lib = open(d);
    expect((await lib.loadIndex()).pieces).toHaveLength(2);
    expect((await lib.pcStatus())!.pc).toBe("PC");
    expect(await lib.readRootJson("lento-lists.json")).toEqual({ a: 1 });
    await lib.writeRootJson("lento-works.json", { w: 1 });
    await lib.sendRequest("x.json", {});
    expect(Object.keys(d.files)).toEqual(expect.arrayContaining(["Lento App Data/lento-works.json", "Lento App Data/requests/x.json"]));
    expect((await lib.fileAt("_cleaned/a.pdf"))!.id).toBe("CA");
    expect((await lib.fileAt("inbox/b.pdf"))!.id).toBe("IB");
    expect(await lib.pieceFolderLink("swan")).toContain("/S");
    expect(Object.keys(d.files).some((f) => f.endsWith("_app_data.json"))).toBe(false); // nothing left to ask
    expect(d.calls.filter((c) => c.includes("Lento+App+Data"))).toHaveLength(1); // looked up once
  });

  it("asks the PC for the move once, and follows the files when they move under an open app", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const d = fakeDrive({ ...files("") });
      const lib = open(d);
      await lib.loadIndex();
      await vi.waitFor(() => expect(d.files["requests/_app_data.json"]).toBeDefined());
      await lib.newerIndex();
      expect(d.calls.filter((c) => c.startsWith("POST"))).toHaveLength(1);
      // the PC moves everything: another app session, with nothing looked up yet but the old place
      const moved = fakeDrive({ ...files("") });
      const late = open(moved);
      await late.readRootJson("lento-lists.json");
      for (const k of ["library.json", "lento-lists.json", "requests", "requests/_status.json"]) delete moved.files[k];
      const after = fakeDrive({ "Lento App Data": { id: "A" }, ...files("Lento App Data/") });
      (late as unknown as { drive: Drive }).drive = new Drive(async () => "token", after.fetcher);
      vi.setSystemTime(Date.now() + 5000);
      expect((await late.pcStatus())!.pc).toBe("PC");
      expect((await late.loadIndex()).pieces).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("finds the library by itself from a library.json inside it", async () => {
    const { findLibrary } = await import("../src/core/library/connection");
    const fetcher = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const q = url.searchParams.get("q");
      if (!q) return new Response(JSON.stringify({ name: "Lento App Data", parents: ["LIB"] }), { status: 200 });
      if (q.startsWith("name = 'library.json'")) return new Response(JSON.stringify({ files: [{ id: "J", name: "library.json", parents: ["APP"] }] }), { status: 200 });
      return new Response(JSON.stringify({ files: q.startsWith("'LIB' in parents and name = 'pieces'") ? [{ id: "P" }] : [] }), { status: 200 });
    }) as typeof fetch;
    expect(await findLibrary(new Drive(async () => "token", fetcher))).toBe("LIB");
  });
});

describe("Open in Drive: a piece's folder", () => {
  const files = {
    pieces: { id: "P" },
    "pieces/saint-saens_the-swan": { id: "SWAN-folder_1" },
    "pieces/saint-saens_the-swan/saint-saens_the-swan.musicxml": { id: "X", body: "<score-partwise/>", modifiedTime: "t1" },
  };
  const swanLink = "https://drive.google.com/drive/folders/SWAN-folder_1";
  type Opened = { url: string | URL | undefined; features?: string; win: { opener: unknown; location: { href: string }; closed: boolean; close(): void } };
  const fakeOpener = (blocked = false) => {
    const opened: Opened[] = [];
    const opener = ((url?: string | URL, _t?: string, features?: string) => {
      const win = { opener: {}, location: { href: String(url ?? "") }, closed: false, close() { this.closed = true; } };
      opened.push({ url, features, win });
      return blocked || features === "noopener" ? null : win;
    }) as unknown as typeof window.open;
    return { opened, opener };
  };

  it("links to the folder, and costs no Drive call once a file of the piece was opened", async () => {
    const d = fakeDrive(files);
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache());
    expect(lib.knownPieceFolderLink("saint-saens_the-swan")).toBeNull();
    await lib.open({ id: "saint-saens_the-swan", title: "", composer: "", files: [] }, { name: "saint-saens_the-swan.musicxml", kind: "musicxml", variant: "" });
    expect(lib.knownPieceFolderLink("saint-saens_the-swan")).toBe(swanLink);
    const before = d.calls.length;
    const { opened, opener } = fakeOpener();
    expect(await openPieceFolder(lib, "saint-saens_the-swan", opener)).toBe(true);
    expect(d.calls.length).toBe(before);
    expect(opened).toHaveLength(1);
    expect(opened[0].url).toBe(swanLink);
    expect(opened[0].features).toBe("noopener");
  });

  it("opens the tab during the click and points it at the folder once Drive answers", async () => {
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", fakeDrive(files).fetcher), new MemoryCache());
    const { opened, opener } = fakeOpener();
    expect(await openPieceFolder(lib, "saint-saens_the-swan", opener)).toBe(true);
    expect(opened).toHaveLength(1);
    expect(opened[0].url).toBe("");
    expect(opened[0].win.location.href).toBe(swanLink);
    expect(opened[0].win.opener).toBeNull();
  });

  it("tries again with the link if the blank tab was blocked", async () => {
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", fakeDrive(files).fetcher), new MemoryCache());
    const { opened, opener } = fakeOpener(true);
    expect(await openPieceFolder(lib, "saint-saens_the-swan", opener)).toBe(true);
    expect(opened.map((o) => o.url)).toEqual(["", swanLink]);
  });

  it("closes the tab and says so when the folder can't be found", async () => {
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", fakeDrive(files).fetcher), new MemoryCache());
    const { opened, opener } = fakeOpener();
    expect(await openPieceFolder(lib, "no-such-piece", opener)).toBe(false);
    expect(opened[0].win.closed).toBe(true);
  });
});

describe("the PC watcher's log in Drive", () => {
  it("fetches only the end of a long log, with its Drive link", async () => {
    const body = Array.from({ length: 3000 }, (_, i) => `2026-12-02 07:00:00  line ${i}`).join("\n") + "\n";
    const d = fakeDrive({ requests: { id: "REQ" }, "requests/_watch.log": { id: "LOG", body, modifiedTime: "t9" } });
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache());
    const got = (await lib.watchLog(10_000))!;
    expect(got.cut).toBe(true);
    expect(got.text.length).toBe(10_000);
    expect(got.text.endsWith("line 2999\n")).toBe(true);
    expect(got.link).toBe("https://drive/LOG");
    expect(d.calls).toContain(`range ${body.length - 10_000}`);
  });
  it("fetches a short log whole, and says when there is none", async () => {
    const d = fakeDrive({ requests: { id: "REQ" }, "requests/_watch.log": { id: "LOG", body: "hello\n" } });
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache());
    expect(await lib.watchLog()).toMatchObject({ text: "hello\n", cut: false });
    const none = new DriveLibrary("ROOT", new Drive(async () => "token", fakeDrive({ requests: { id: "REQ" } }).fetcher), new MemoryCache());
    expect(await none.watchLog()).toBeNull();
  });
});


describe("the library file the PC uploads itself", () => {
  const live = (pieces: number, at: string) => ({ id: "LIVE", body: JSON.stringify({ ...INDEX, pieces: INDEX.pieces.slice(0, pieces) }), modifiedTime: at });

  it("reads whichever library file is newer, and follows the PC's file as it changes", async () => {
    const d = fakeDrive({
      "library.json": { id: "IDX", body: JSON.stringify(INDEX), modifiedTime: "2026-12-15T16:10:59.000Z" },
      requests: { id: "R" },
      "requests/_live_index.json": { id: "PTR", body: JSON.stringify({ file_id: "LIVE" }) },
      "Lento app data/library.json": live(1, "2026-12-16T05:00:00.000Z"),
    });
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache());
    expect((await lib.loadIndex()).pieces).toHaveLength(1); // the PC's newer upload
    expect(await lib.newerIndex(true)).toBeNull();
    d.files["Lento app data/library.json"].modifiedTime = "2026-12-16T05:05:00.000Z";
    d.files["Lento app data/library.json"].body = JSON.stringify(INDEX);
    expect((await lib.newerIndex(true))?.pieces).toHaveLength(2);
  });

  it("keeps using library.json when it is the newer one, or the pointer names a file that's gone", async () => {
    const d = fakeDrive({
      "library.json": { id: "IDX", body: JSON.stringify(INDEX), modifiedTime: "2026-12-16T06:00:00.000Z" },
      requests: { id: "R" },
      "requests/_live_index.json": { id: "PTR", body: JSON.stringify({ file_id: "LIVE" }) },
      "Lento app data/library.json": live(1, "2026-12-16T05:00:00.000Z"),
    });
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache());
    expect((await lib.loadIndex()).pieces).toHaveLength(2);
    d.files["requests/_live_index.json"].body = JSON.stringify({ file_id: "GONE" });
    const fresh = new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache());
    expect((await fresh.loadIndex()).pieces).toHaveLength(2);
  });

  it("asks the PC to rebuild", async () => {
    const d = fakeDrive({ requests: { id: "R" } });
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache());
    await lib.askRebuild();
    expect(JSON.parse(d.files["requests/_rebuild.json"].body!)).toMatchObject({ from: "app" });
  });
});

describe("a score saved in the app, waiting for the PC", () => {
  const swan: Piece = { id: "saint-saens_the-swan", title: "", composer: "", files: [] };
  const file = { name: "saint-saens_the-swan.musicxml", kind: "musicxml" as const, variant: "" };
  const files = () => ({
    pieces: { id: "P" },
    "pieces/saint-saens_the-swan": { id: "S" },
    "pieces/saint-saens_the-swan/saint-saens_the-swan.musicxml": { id: "X", body: "<old/>", modifiedTime: "2026-12-01T00:00:00Z" },
  });

  it("opens the waiting .fixed on any device until the PC puts it in place", async () => {
    const f: Record<string, { id: string; body?: string; modifiedTime?: string }> = files();
    f["pieces/saint-saens_the-swan/saint-saens_the-swan.musicxml.fixed"] = { id: "FX", body: "<slower/>", modifiedTime: "2026-12-18T05:00:00Z" };
    const d = fakeDrive(f);
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache()); // another device
    expect(new TextDecoder().decode((await lib.open(swan, file)).data)).toBe("<slower/>");
    const before = d.calls.length;
    await lib.open(swan, file); // kept on the device, not downloaded again
    expect(d.calls.slice(before).filter((c) => c.includes("alt=media"))).toHaveLength(0);

    // the PC puts it in place: the score is newer now, and is what opens
    delete f["pieces/saint-saens_the-swan/saint-saens_the-swan.musicxml.fixed"];
    f["pieces/saint-saens_the-swan/saint-saens_the-swan.musicxml"].body = "<slower-in-place/>";
    f["pieces/saint-saens_the-swan/saint-saens_the-swan.musicxml"].modifiedTime = "2026-12-18T06:00:00Z";
    expect(new TextDecoder().decode((await lib.open(swan, file)).data)).toBe("<slower-in-place/>");
  });

  it("ignores an old .fixed the score has since replaced", async () => {
    const f: Record<string, { id: string; body?: string; modifiedTime?: string }> = files();
    f["pieces/saint-saens_the-swan/saint-saens_the-swan.musicxml.fixed"] = { id: "FX", body: "<stale/>", modifiedTime: "2026-11-01T00:00:00Z" };
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", fakeDrive(f).fetcher), new MemoryCache());
    expect(new TextDecoder().decode((await lib.open(swan, file)).data)).toBe("<old/>");
  });

  it("saving keeps the new score on this device without downloading it again", async () => {
    const d = fakeDrive(files());
    const lib = new DriveLibrary("ROOT", new Drive(async () => "token", d.fetcher), new MemoryCache());
    await lib.open(swan, file);
    await lib.saveScore(swan.id, file.name, "<saved/>");
    expect(d.files["pieces/saint-saens_the-swan/saint-saens_the-swan.musicxml.fixed"].body).toBe("<saved/>");
    expect(new TextDecoder().decode((await lib.open(swan, file)).data)).toBe("<saved/>");
  });
});
