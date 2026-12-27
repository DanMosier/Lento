/**
 * Shared set-up for the browser tests in this folder.
 *
 * Every test gets a `page` with the app open on the home screen and a stand-in for the Google Drive library (so no
 * sign-in or network is needed). After every test, `noBlockers` runs: it fails the test if a window is open but
 * invisible, if the loading screen is stuck, or if the page threw an error. Those are the leftovers that make
 * buttons stop responding.
 *
 * Read docs/TESTING.md for how to run these and read the results.
 */
import { test as base, expect, type Page } from "@playwright/test";

// ---- test data ----

/** A tiny one-part score (four quarter notes on the C string). */
export const SOLO_XML = `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><work><work-title>Test Piece</work-title></work><part-list><score-part id="P1"><part-name>Violoncello</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes><note><pitch><step>C</step><octave>3</octave></pitch><duration>1</duration><type>quarter</type></note><note><pitch><step>D</step><octave>3</octave></pitch><duration>1</duration><type>quarter</type></note><note><pitch><step>E</step><octave>3</octave></pitch><duration>1</duration><type>quarter</type></note><note><pitch><step>F</step><octave>3</octave></pitch><duration>1</duration><type>quarter</type></note></measure><measure number="2"><note><pitch><step>G</step><octave>3</octave></pitch><duration>4</duration><type>whole</type></note></measure></part></score-partwise>`;

/** A two-part score, so Practice asks which part to practise. */
export const DUET_XML = SOLO_XML.replace("<work-title>Test Piece</work-title>", "<work-title>Duet</work-title>")
  .replace("</part-list>", `<score-part id="P2"><part-name>Piano</part-name></score-part></part-list>`)
  .replace(
    "</score-partwise>",
    `<part id="P2"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note></measure><measure number="2"><note><pitch><step>G</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note></measure></part></score-partwise>`,
  );

/** A small PDF with `pages` blank pages, each with its number written on it (for the PDF splitter). */
export function pdfBytes(pages = 3): Buffer {
  const objs: string[] = [];
  const kids = Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(" ");
  objs.push("<< /Type /Catalog /Pages 2 0 R >>");
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`);
  objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (let i = 0; i < pages; i++) {
    const text = `BT /F1 48 Tf 100 600 Td (Page ${i + 1}) Tj ET`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  }
  let out = "%PDF-1.4\n";
  const offsets = objs.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/**
 * The stand-in library: one piece ready to practise, one PDF waiting for MusicXML, one whose conversion failed and
 * one converted score marked "Check". Titles sort so "Bach Suite" comes first.
 */
export const LIBRARY = {
  version: 1,
  generated: "2026-11-26T00:00:00Z",
  pieces: [
    { id: "bach_suite", title: "Bach Suite", composer: "Bach", genre: "Baroque", level: "Intermediate", youtube: "https://youtu.be/dQw4w9WgXcQ?t=90", tags: ["chords"], musicxml: true, discovered: "2025-03-14T18:05:00Z", files: [{ name: "bach_suite__x.pdf", kind: "pdf", variant: "x", musicxml: "bach_suite__x.musicxml", instruments: 1, bars: 42, discovered: "2025-03-14T18:05:00Z", musicxml_discovered: "2026-11-25T09:00:00Z" }] },
    { id: "elgar_salut", title: "Elgar Salut", composer: "Elgar", genre: "Romantic", level: "Beginner", discovered: "2026-11-28T15:30:00Z", files: [{ name: "elgar_salut__x.pdf", kind: "pdf", variant: "x", discovered: "2026-11-28T15:30:00Z", scan: "poor", likely: 34, scan_note: "34% likely to convert well: very small print, crooked", split_checked: true, pdf_review: "approved" }] },
    { id: "faure_elegie", title: "Faure Elegie", composer: "Faure", files: [{ name: "faure_elegie__x.pdf", kind: "pdf", variant: "x", convert_failed: true, convert_error: "too faint" }] },
    { id: "saint_swan", title: "Saint-Saens Swan", composer: "Saint-Saens", locked: true, musicxml: true, files: [{ name: "saint_swan__x.pdf", kind: "pdf", variant: "x", musicxml: "saint_swan__x.musicxml", scan: "check", likely: 62, quality: "REVIEW", quality_note: "left out 116 slurs and 2 octave lines (8va) that did not start or end properly", made_by: "lento", engine: "homr" }] },
  ],
};

/**
 * LIBRARY as Import sees it partway through: Elgar checked and waiting in PDF review, a book of Popper pieces
 * (poor scan, cleaned copy made, looks like 3 pieces) waiting too, and a Dvořák the PC is still checking.
 */
export const IMPORT_LIBRARY = {
  ...LIBRARY,
  pieces: [
    ...LIBRARY.pieces.map((p) => (p.id === "elgar_salut" ? { ...p, files: p.files.map((f) => ({ ...f, pdf_review: undefined })) } : p)),
    { id: "popper_rhapsody", title: "Popper Rhapsody", composer: "Popper", discovered: "2026-12-10T10:00:00Z", files: [{ name: "popper_rhapsody__score.pdf", kind: "pdf", variant: "score", pages: 12, scan: "poor", likely: 30, scan_note: "30% likely to convert well: crooked scan on pages 1, 2; grey paper", split_checked: true, split_pieces: 3, cleaned: "straightened 2 pages (up to 1.8 degrees), made black on white" }] },
    { id: "dvorak_silent", title: "Dvorak Silent Woods", composer: "Dvorak", discovered: "2026-12-11T10:00:00Z", files: [{ name: "dvorak_silent__x.pdf", kind: "pdf", variant: "x", scan: "check", likely: 55 }] },
  ],
};

/** A filing plan like the one the PC writes for a folder of new downloads (organize-plan.csv). */
export const ORGANIZE_PLAN =
  "\uFEFFbatch,source,piece_id,variant,action,composer,title,note\r\n" +
  [
    ["Elgar - Salut d'amour, Op. 12 (cello & piano).pdf", "elgar_salut-damour-op-12", "cello-piano", "move", "Elgar", "Salut d'amour, Op. 12", ""],
    ["Elgar - Salut d'amour (1).pdf", "elgar_salut-damour-op-12", "cello-piano-2", "check", "Elgar", "Salut d'amour", "second download of Elgar - Salut d'amour.pdf"],
    ["Popper - Hungarian Rhapsody Op.68.pdf", "popper_hungarian-rhapsody-op-68", "score", "move", "Popper", "Hungarian Rhapsody Op.68", ""],
    ["Popper - Hungarian Rhapsody Op.68.mxl", "popper_hungarian-rhapsody-op-68", "score", "move", "Popper", "Hungarian Rhapsody Op.68", ""],
    ["Major scales 2 octave.pdf", "exercises_major-scales-2-octave", "score", "move", "", "Major scales 2 octave", ""],
    ["Gabriel's Oboe.mxl", "unknown_gabriels-oboe", "score", "move", "", "Gabriel's Oboe", "no composer found: add one to piece_id and composer if it has one"],
    ["Faure - Elegie.pdf", "faure_elegie", "score", "check", "Fauré", "Elegie", "pieces/faure_elegie/faure_elegie__score.pdf already exists: change the variant to file it beside"],
    ["IMG_0042.pdf", "unknown_img-0042", "score", "check", "", "IMG_0042", "a scan without a name: open it and give it one"],
  ]
    .map(([f, ...rest]) => ["New downloads (to file)", `New downloads (to file)/${f}`, ...rest].map((c) => (/[",]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(","))
    .join("\r\n") +
  "\r\n";

/** What the PC found checking LIBRARY's pieces online (details-check.json): one sure, one less sure, one not found. */
export const DETAILS_CHECK = JSON.stringify({
  total: 3,
  checked: 3,
  locked: 1,
  pieces: {
    bach_suite: {
      at: "2026-12-02T03:00:00Z",
      source: "IMSLP",
      page: "Cello Suite No.1 in G major, BWV 1007 (Bach, Johann Sebastian)",
      url: "https://imslp.org/wiki/Cello_Suite_No.1_in_G_major,_BWV_1007_(Bach,_Johann_Sebastian)",
      score: 0.83,
      sure: true,
      was: { title: "Bach Suite", composer: "Bach", genre: "Baroque" },
      found: { composer: "Johann Sebastian Bach", title: "Cello Suite No.1 in G major, BWV 1007: Prélude", catalog_no: "BWV 1007", key: "G major", year: "1717-23", genre: "Baroque", instrumentation: "cello" },
    },
    elgar_salut: {
      at: "2026-12-02T03:00:10Z",
      source: "IMSLP",
      page: "Salut d'amour, Op.12 (Elgar, Edward)",
      url: "https://imslp.org/wiki/Salut_d'amour,_Op.12_(Elgar,_Edward)",
      score: 0.6,
      sure: false,
      found: { composer: "Edward Elgar", title: "Salut d'amour, Op.12", catalog_no: "Op.12", year: "1888", genre: "Romantic", instrumentation: "violin, piano" },
    },
    faure_elegie: { at: "2026-12-02T03:00:20Z", was: { title: "Faure Elegie", composer: "Faure" } },
  },
});

/** Replaces the Google Drive library with LIBRARY, keeping anything the app saves in memory for this test. */
export async function useFakeLibrary(page: Page, library: object = LIBRARY): Promise<void> {
  // a piece's folder in Drive (Open in Drive), in this page or a new tab
  await page.context().route("https://drive.google.com/drive/folders/**", (r) => r.fulfill({ contentType: "text/html", body: "<p>Drive folder</p>" }));
  await page.route("https://drive.example/**", (r) =>
    // like Drive's real PDF viewer, it adds a history entry inside the frame
    r.fulfill({ contentType: "text/html", body: '<p>PDF</p><script>history.pushState({}, "", location.href + "#2")</script>' }),
  );
  await page.addInitScript(() => localStorage.setItem("lento.library.folder", JSON.stringify("https://drive.google.com/drive/folders/e2etestfolder")));
  await page.goto("/");
  await page.evaluate(
    async ([index, xml, pdf]) => {
      const path = "/src/core/library/library.ts"; // served by the dev server
      const { DriveLibrary } = await import(/* @vite-ignore */ path);
      const saved = new Map<string, unknown>();
      const P = DriveLibrary.prototype as unknown as Record<string, unknown>;
      P.cachedIndex = P.loadIndex = async () => index;
      P.newerIndex = async () => null;
      P.pcStatus = async () => (window as unknown as { __pcStatus?: unknown }).__pcStatus ?? null;
      P.watchLog = async () => (window as unknown as { __watchLog?: unknown }).__watchLog ?? null;
      P.pieceFolderLink = async (id: string) => `https://drive.google.com/drive/folders/folder-${id}`;
      P.readRootJson = async (name: string) => saved.get(`root/${name}`) ?? null;
      P.writeRootJson = async (name: string, content: unknown) => void saved.set(`root/${name}`, content);
      P.readSidecar = async (id: string, name: string) => saved.get(`${id}/${name}`) ?? null;
      P.writeSidecar = async (id: string, name: string, content: unknown) => void saved.set(`${id}/${name}`, content);
      P.writeFixedScore = async () => {};
      P.writeLog = async (id: string | null, name: (inPiece: boolean) => string, merge: (old: string) => string) => {
        const w = window as unknown as { __logs?: Record<string, string> };
        const key = `${id ?? ""}/${name(!!id)}`;
        w.__logs = { ...w.__logs, [key]: merge(w.__logs?.[key] ?? "") };
      };
      P.practiceLogs = async () => ((window as unknown as { __practiceLogs?: { name: string }[] }).__practiceLogs ?? []).map((l, i) => ({ id: `log${i}`, name: l.name, mimeType: "text/markdown", modifiedTime: "1" }));
      P.practiceLog = async (id: string) => {
        const w = window as unknown as { __practiceLogs: { text: string }[]; __logReads?: number };
        w.__logReads = (w.__logReads ?? 0) + 1;
        return w.__practiceLogs[Number(id.slice(3))].text;
      };
      P.saveScore = async (id: string, name: string, xml: string) => void ((window as unknown as { __savedScore?: unknown }).__savedScore = { id, name, xml });
      // filing new downloads: the PC's plan, the requests the app leaves, and the PC's answer (see ORGANIZE_PLAN)
      P.readRootText = async (name: string) => {
        const w = window as unknown as { __orgPlan?: string; __detailsCheck?: string };
        const text = saved.get(`root/${name}`) ?? (name === "details-check.json" ? w.__detailsCheck : name === "organize-plan.csv" ? w.__orgPlan : undefined);
        return typeof text === "string" ? { text, modifiedTime: "1" } : null;
      };
      P.readRequestsJson = async (name: string) =>
        saved.get(`requests/${name}`) ??
        (name === "_organize.json" ? (window as unknown as { __orgResult?: unknown }).__orgResult : null) ??
        (name === "_split_scan.json" ? (window as unknown as { __splitScan?: unknown }).__splitScan : null) ??
        (name === "_live.json" ? (window as unknown as { __live?: unknown }).__live : null) ??
        (name === "_details.json" ? (window as unknown as { __detailsAnswers?: unknown }).__detailsAnswers : null) ??
        null;
      P.cachedRequestsJson = async () => null;
      P.fileAt = async (path: string) => ({ id: `id:${path}`, name: path.split("/").pop(), mimeType: "" });
      P.downloadId = async () => new TextEncoder().encode(xml).buffer;
      P.sendRequest = async (name: string, content: unknown) => {
        saved.set(`requests/${name}`, content);
        (window as unknown as { __orgSent?: unknown[] }).__orgSent = [...((window as unknown as { __orgSent?: unknown[] }).__orgSent ?? []), content];
      };
      P.requestConversion = async (items: unknown[], _when?: Date, reconvert = false, engine?: string) => {
        (window as unknown as { lastRequest: unknown }).lastRequest = { count: items.length, reconvert, engine };
        return items.length;
      };
      P.cancelConversion = async (names: string[]) => {
        const w = window as unknown as { __cancelled?: string[][] };
        w.__cancelled = [...(w.__cancelled ?? []), names];
        return { removed: names, viaPc: [], failed: [] };
      };
      P.setPaused = async (paused: boolean) => void ((window as unknown as { __paused?: boolean }).__paused = paused);
      P.prioritizeConversion = async (_piece: unknown, file: { name: string }) => {
        (window as unknown as { __prioritized?: string[] }).__prioritized = [...((window as unknown as { __prioritized?: string[] }).__prioritized ?? []), file.name];
        return true;
      };
      P.downloadPdf = async () => Uint8Array.from(atob((window as unknown as { __pdf?: string }).__pdf ?? pdf), (c) => c.charCodeAt(0)).buffer;
      P.open = async (_piece: unknown, file: { kind: string }, download?: boolean) =>
        file.kind === "pdf" ? { link: "https://drive.example/file/d/1/view", offline: false, data: download ? Uint8Array.from(atob(pdf), (c) => c.charCodeAt(0)).buffer : undefined } : { data: new TextEncoder().encode((window as unknown as { __xml?: string }).__xml ?? xml).buffer, offline: false };
    },
    [library, SOLO_XML, pdfBytes(3).toString("base64")] as const,
  );
}

/** Presses an Open in Drive button and checks a new tab opens on that piece's Drive folder. */
export async function expectOpensDriveFolder(page: Page, selector: string, pieceId: string): Promise<void> {
  const [tab] = await Promise.all([page.context().waitForEvent("page", { timeout: 8000 }), page.click(selector)]);
  await tab.waitForURL(`**/drive/folders/folder-${pieceId}`, { timeout: 8000 });
  await tab.close();
}

// ---- sound ----

/** Hears what the page plays: the strongest pitch, in Hz, or null when it is quiet. */
export async function listenToPage(page: Page): Promise<() => Promise<number | null>> {
  await page.evaluate(() => {
    const connect = AudioNode.prototype.connect as (this: AudioNode, ...a: unknown[]) => unknown;
    const w = window as unknown as { tap?: AnalyserNode };
    AudioNode.prototype.connect = function (this: AudioNode, ...a: unknown[]) {
      if (a[0] === this.context.destination && this.context instanceof AudioContext) {
        w.tap ??= new AnalyserNode(this.context, { fftSize: 32768, smoothingTimeConstant: 0 });
        connect.call(this, w.tap);
      }
      return connect.apply(this, a);
    } as typeof AudioNode.prototype.connect;
  });
  return () =>
    page.evaluate(() => {
      const { tap } = window as unknown as { tap?: AnalyserNode };
      if (!tap) return null;
      const x = new Float32Array(tap.frequencyBinCount);
      tap.getFloatFrequencyData(x);
      let k = 1;
      for (let i = 2; i < x.length - 1; i++) if (x[i] > x[k]) k = i;
      if (x[k] < -60) return null;
      const [a, b, c] = [x[k - 1], x[k], x[k + 1]];
      return ((k + (0.5 * (a - c)) / (a - 2 * b + c)) * tap.context.sampleRate) / tap.fftSize;
    });
}

// ---- moving around ----

export const SCREENS = ["practice", "library", "convert", "exercises", "progress", "tuner", "settings"] as const;

/** Opens a feature from the home screen. */
export async function openScreen(page: Page, screen: (typeof SCREENS)[number]): Promise<void> {
  await page.click(`.home-card[data-go="${screen}"]`);
  await expect(page.locator(`#view-${screen}`)).toBeVisible();
  // each feature's code loads the first time its screen opens; wait until it has, so its buttons are wired up
  await page.waitForFunction((s) => performance.getEntriesByName(`lento:entered-${s}`).length > 0, screen, { timeout: 20_000 });
}

/** Opens the Import screen on one of its three tabs. */
/** Opens the Convert screen (it was Import, with three tabs; Convert is all that's left). */
export async function openImport(page: Page, _stage: "convert" = "convert"): Promise<void> {
  await openScreen(page, "convert");
  await expect(page.locator("#imp-convert")).toBeVisible();
}

/** Presses Home (and "Close score and go home" if Practice asks) and checks the home screen shows. */
export async function goHome(page: Page): Promise<void> {
  await page.click("#home-btn");
  const home = page.locator("#view-home");
  const leave = page.locator('#leave-dialog[open] button[value="ok"]');
  // either home shows, or Practice asks first
  await page
    .waitForFunction(() => !document.getElementById("view-home")!.hidden || document.querySelector("#leave-dialog[open]"), null, { timeout: 3000 })
    .catch(() => {});
  if (await leave.isVisible()) await leave.click();
  await expect(home, "Home should go to the home screen").toBeVisible({ timeout: 3000 });
}

/** Opens a MusicXML file in Practice the way a person would, with the Open score button's file picker. */
export async function openScoreFile(page: Page, xml: string, name = "test.musicxml"): Promise<void> {
  await page.setInputFiles("#score-file", { name, mimeType: "application/xml", buffer: Buffer.from(xml) });
}

/** Waits for the score to be drawn and the controls to show. */
export async function scoreReady(page: Page): Promise<void> {
  await page.waitForFunction(() => performance.getEntriesByName("lento:open-score").length > 0, null, { timeout: 20_000 });
  await expect(page.locator("#loading")).toBeHidden({ timeout: 20_000 });
  await expect(page.locator("#sheet svg").first()).toBeVisible();
}

// ---- repeats ----

/** Watches the cursor until playback stops: the bars it was in, in order. `on` starts the screen's ids ("beta-"). */
export async function barsPlayed(page: Page, start: () => Promise<unknown>, on = "", timeout = 20_000): Promise<string> {
  await page.evaluate((on) => {
    const w = window as unknown as { barsSeen: string[] };
    const watched = !!w.barsSeen;
    w.barsSeen = [];
    if (watched) return;
    const look = () => {
      const c = document.querySelector(`#${on}sheet img[id^="cursorImg"]`)?.getBoundingClientRect();
      if (c?.width && document.querySelector(`#${on}play`)!.textContent === "Stop") {
        const [x, y] = [c.left + c.width / 2, c.top + c.height / 2];
        const bar = [...document.querySelectorAll(`#${on}sheet .vf-measure`)].find((m) => {
          const b = m.getBoundingClientRect();
          return x >= b.left && x <= b.right && y >= b.top - 20 && y <= b.bottom + 20;
        });
        const number = bar && String(+bar.id.split("-")[1].slice(1) + 1); // osmd-m0-0 is bar 1
        if (number && w.barsSeen.at(-1) !== number) w.barsSeen.push(number);
      }
      requestAnimationFrame(look);
    };
    look();
  }, on);
  await start();
  await expect(page.locator(`#${on}play`)).toHaveText("Stop");
  await expect(page.locator(`#${on}play`)).toHaveText("Play", { timeout });
  return page.evaluate(() => (window as unknown as { barsSeen: string[] }).barsSeen.join(" "));
}

/** Bars 1 and 2 (a first ending) repeated, then bar 3 (the second ending). */
export function repeatXml(tempo: number): string {
  const notes = ["C", "D", "E", "F"].map((s) => `<note><pitch><step>${s}</step><octave>3</octave></pitch><duration>1</duration><type>quarter</type></note>`).join("");
  const start = `<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes><sound tempo="${tempo}"/>`;
  const ending = (n: number, end: string) => `<barline location="left"><ending number="${n}" type="start"/></barline>${notes}<barline location="right">${end}</barline>`;
  const bars = [start + notes, ending(1, '<ending number="1" type="stop"/><repeat direction="backward"/>'), ending(2, '<ending number="2" type="stop"/>')];
  return `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Cello</part-name></score-part></part-list><part id="P1">${bars.map((b, i) => `<measure number="${i + 1}">${b}</measure>`).join("")}</part></score-partwise>`;
}

// ---- the checks for things that block taps ----

export interface Blocked {
  control: string;
  coveredBy: string;
}

/**
 * The dead-button sweep. Finds every control a person could tap right now (buttons, tabs, menus, checkboxes,
 * sliders, text boxes, "Open score"-style labels, and expandable sections) and, for each, scrolls it into view and
 * asks the browser what is under its center. If that isn't the control itself, something is in the way: an
 * invisible window, the loading screen, a toast, a toolbar, or a page made inert by a modal window. Returns those.
 *
 * When a window (dialog) is open, only the controls inside it are checked, since it is meant to cover the page.
 */
export async function findBlockedControls(page: Page): Promise<Blocked[]> {
  return page.evaluate(async () => {
    const describe = (el: Element | null): string => {
      if (!el) return "nothing (outside the page)";
      // taps fall through to the page itself when an open window has made everything else inert
      if (el === document.documentElement || el === document.body) return "nothing: the page is blocked (usually by an open window)";
      const id = el.id ? `#${el.id}` : "";
      const cls = typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/).join(".")}` : "";
      const label = (el.getAttribute("aria-label") || el.getAttribute("title") || (el as HTMLElement).innerText || "").trim().replace(/\s+/g, " ").slice(0, 40);
      return `<${el.tagName.toLowerCase()}${id}${cls}>${label ? ` "${label}"` : ""}`;
    };
    const dialogs = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")];
    // a window that is open but can't be seen doesn't count: the page behind it is what the person sees and taps
    const seen = (d: Element) => d.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && d.getBoundingClientRect().width > 0;
    const modal = dialogs.filter((d) => d.matches(":modal") && seen(d)).at(-1);
    const scope: ParentNode = modal ?? document;
    const selector = [
      "button",
      "select",
      "summary",
      "input:not([type=hidden]):not([type=file])",
      "label[for]",
      '[role="tab"]',
      "a[href]",
    ].join(",");
    const controls = [...scope.querySelectorAll<HTMLElement>(selector)].filter((el) => {
      if ((el as HTMLButtonElement).disabled) return false;
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      // a <label for> only counts when it is styled as a button (like "Open score")
      if (el.tagName === "LABEL" && !el.classList.contains("button")) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const out: { control: string; coveredBy: string }[] = [];
    for (const el of controls) {
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      // scrolling to the controls checked before can hide one on purpose (the floating Play hides once the real
      // Play button is back in sight): a control that's gone can't be covered
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const r = el.getBoundingClientRect();
      const x = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1);
      const y = Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1);
      // anything partly off-screen after scrolling: test the part that is on screen
      const hit = document.elementFromPoint(x, y);
      const ok = !!hit && (hit === el || el.contains(hit) || (el.tagName === "LABEL" && (el as HTMLLabelElement).control === hit) || (hit as HTMLLabelElement).control === el || hit.closest("label")?.contains(el));
      if (!ok) out.push({ control: describe(el), coveredBy: describe(hit) });
    }
    window.scrollTo(0, 0);
    return out;
  });
}

/** Problems that leave the app looking fine but unresponsive. Empty when all is well. */
export async function findLeftovers(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    for (const d of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) {
      const r = d.getBoundingClientRect();
      const seen = d.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && r.width > 0 && r.height > 0;
      if (!seen) problems.push(`The window #${d.id} is open but invisible${d.matches(":modal") ? ", so it blocks every tap on the page" : ""}`);
    }
    const loading = document.getElementById("loading");
    if (loading && loading.checkVisibility() && !document.querySelector("#view-practice:not([hidden])"))
      problems.push("The loading screen is showing on a screen that isn't Practice");
    for (const el of document.querySelectorAll<HTMLElement>("[inert]")) problems.push(`<${el.tagName.toLowerCase()}#${el.id}> is inert, so nothing in it can be tapped`);
    return problems;
  });
}

/**
 * Waits until the page has stopped scrolling by itself (following a playing score, or a smooth scroll). While it
 * moves, a button can slide away between being scrolled to and being looked at, and seem covered when it isn't.
 */
async function scrollSettled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const giveUp = performance.now() + 3000; // still moving: check anyway
    let last = scrollY;
    let still = performance.now();
    while (performance.now() - still < 200 && performance.now() < giveUp) {
      await new Promise((r) => requestAnimationFrame(r));
      if (scrollY !== last) [last, still] = [scrollY, performance.now()];
    }
  });
}

/** Runs both checks and fails the test (without stopping it) with a plain description of what's wrong. */
export async function expectNothingBlocking(page: Page, where: string): Promise<void> {
  await test.step(`Nothing blocks the buttons: ${where}`, async () => {
    // let a loading screen finish first
    await expect(page.locator("#loading"), `${where}: the loading screen didn't go away`).toBeHidden({ timeout: 20_000 });
    await scrollSettled(page);
    const leftovers = await findLeftovers(page);
    expect.soft(leftovers, `${where}: something left behind blocks the page`).toEqual([]);
    const blocked = await findBlockedControls(page);
    expect.soft(blocked, `${where}: these controls can't be tapped because something covers them`).toEqual([]);
  });
}

// ---- the test fixture ----

export const test = base.extend<{ errors: string[] }>({
  errors: async ({}, use) => use([]),
  page: async ({ page, errors }, use) => {
    page.on("pageerror", (e) => errors.push(e.message));
    await useFakeLibrary(page);
    await use(page);
    // after every test: the leftovers check and no uncaught errors
    const leftovers = await findLeftovers(page).catch(() => []);
    expect.soft(leftovers, "At the end of the test, something left behind blocks the page").toEqual([]);
    expect.soft(errors, "The page threw errors").toEqual([]);
  },
});

export { expect };

/** On a phone the Review window folds the note, Edit, Drive and Flag for splitting away behind More: opens it. */
export async function showReviewMore(page: Page): Promise<void> {
  const more = page.locator("#rv-more");
  await expect(page.locator("#rv-approve")).toBeVisible(); // the window's code loads on the first open
  if ((await more.isVisible()) && (await more.getAttribute("aria-expanded")) !== "true") await more.click();
}
