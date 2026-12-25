/** A library folder in Google Drive: reads library.json and fetches files, keeping offline copies. */
import { Drive, type DriveFile, type FileCache } from "./drive";
import { APP_DATA, APP_DATA_READY, APP_FOLDERS, LIVE_POINTER, LIVE_STATUS_POINTER, PC_PAUSE, PC_REBUILD, PC_RESTART, cancelFileName, parseIndex, requestName, requestNameOf, type LibraryFile, type LibraryIndex, type PcStatus, type Piece } from "./model";

export const INDEX_KEY = "library.json";
/** The PC watcher's log, in requests/ (written by lento_library/watch.py). */
export const WATCH_LOG = "_watch.log";
/** Where practice logs go, inside each piece's folder (lento_library/originals.py moves it with a deleted piece). */
export const LOG_FOLDER = "Practice log";

export function fileKey(piece: Piece, file: LibraryFile): string {
  return `pieces/${piece.id}/${file.name}`;
}

/** The offline copy's stamp when it holds a `<score>.fixed` waiting for the PC, not the score itself. */
const fixedStamp = (f: DriveFile): string => `fixed:${f.id}@${f.modifiedTime ?? ""}`;

export const folderLink = (id: string): string => `https://drive.google.com/drive/folders/${encodeURIComponent(id)}`;

/**
 * Opens a piece's Drive folder in a new tab (or the Drive app). Call it from a click: when the folder isn't known yet
 * the tab opens first, while the click still counts, so it isn't blocked as a popup, and is pointed at the folder
 * once Drive answers. Returns false (closing that tab) if the folder couldn't be found.
 */
export async function openPieceFolder(lib: DriveLibrary, pieceId: string, opener: typeof window.open = (...a) => window.open(...a)): Promise<boolean> {
  const known = lib.knownPieceFolderLink(pieceId);
  if (known) {
    opener(known, "_blank", "noopener");
    return true;
  }
  const win = opener("", "_blank");
  try {
    const link = await lib.pieceFolderLink(pieceId);
    if (!win) {
      opener(link, "_blank", "noopener"); // the blank tab was blocked: one more try now Drive has answered
      return true;
    }
    win.opener = null;
    win.location.href = link;
    return true;
  } catch {
    win?.close();
    return false;
  }
}

/** What the saved copy of the index was made from: which file, and when it changed. */
const stamp = (f: DriveFile): string => `${f.id}@${f.modifiedTime ?? ""}`;

export class DriveLibrary {
  private ids = new Map<string, string>(); // path -> Drive folder id, for this session

  constructor(
    readonly rootId: string,
    private readonly drive: Drive,
    private readonly cache: FileCache,
  ) {}

  private dataId = ""; // the "Lento App Data" folder, once found
  private looked: { at: number; found: Promise<string> } | null = null;

  /** The folder of Lento's own files: "Lento App Data", or the library folder itself until the PC has moved them. */
  private async data(again = false): Promise<string> {
    if (this.dataId) return this.dataId;
    if (!this.looked || again || Date.now() - this.looked.at > 30_000) {
      const looked = { at: Date.now(), found: this.drive.child(this.rootId, APP_DATA, again).then((f) => (this.dataId = f?.id ?? "") || this.rootId) };
      this.looked = looked;
      looked.found.catch(() => this.looked === looked && (this.looked = null)); // offline: look again next time
    }
    return this.looked.found;
  }

  /** One of Lento's own files or folders by name. Not where it was: the PC may just have moved it, so look again. */
  private async child(name: string, fresh = false): Promise<DriveFile | null> {
    const home = await this.data();
    const f = await this.drive.child(home, name, fresh);
    if (f || home !== this.rootId || (this.looked && Date.now() - this.looked.at < 3000)) return f;
    const now = await this.data(true);
    return now === home ? null : this.drive.child(now, name, true);
  }

  private saidReady = false;

  /** Tells the PC once that this app reads "Lento App Data", so it can move Lento's files there (app_data.py). */
  private async readyForAppData(): Promise<void> {
    if (this.saidReady || this.dataId) return;
    this.saidReady = true;
    try {
      const requests = this.ids.get("requests") ?? (await this.child("requests"))?.id;
      if (!requests || this.dataId) return; // no PC has worked on this library, or it is done
      this.ids.set("requests", requests);
      if (!(await this.drive.child(requests, APP_DATA_READY))) await this.drive.create(requests, APP_DATA_READY, { at: new Date().toISOString(), from: "app" });
    } catch {
      this.saidReady = false; // no connection: with the next look at the library
    }
  }

  /** The saved index, if this device has loaded the library before. Works offline. */
  async cachedIndex(): Promise<LibraryIndex | null> {
    const saved = await this.cache.get(INDEX_KEY);
    return saved ? parseIndex(new TextDecoder().decode(saved.data)) : null;
  }

  /**
   * The index from Drive only if it is newer than this device's copy (one small metadata call when it isn't), else
   * null. For checking quietly in the background.
   */
  async newerIndex(fresh = false): Promise<LibraryIndex | null> {
    const f = await this.indexFile(fresh);
    if (!f) return null;
    const saved = await this.cache.get(INDEX_KEY);
    if (saved && saved.modifiedTime && saved.modifiedTime === stamp(f)) return null;
    return this.loadIndex(f);
  }

  /** Fetches library.json from Drive and saves it for offline use. */
  async loadIndex(known?: DriveFile): Promise<LibraryIndex> {
    const f = known ?? (await this.indexFile());
    if (!f) throw new Error("There is no library.json in that folder yet. Run lento-library build on your PC first.");
    const saved = await this.cache.get(INDEX_KEY);
    if (saved && saved.modifiedTime && saved.modifiedTime === stamp(f)) return parseIndex(new TextDecoder().decode(saved.data));
    const data = await this.drive.download(f.id, true);
    const index = parseIndex(new TextDecoder().decode(data)); // check before saving over a good copy
    await this.cache.put(INDEX_KEY, { data, modifiedTime: stamp(f) });
    return index;
  }

  /**
   * The newer of the two library files: library.json in the library folder (synced by Google Drive for Desktop),
   * and the one the PC uploads itself once signed in, named in requests/_live_index.json.
   */
  private async indexFile(fresh = false): Promise<DriveFile | null> {
    const [main, live] = await Promise.all([this.child(INDEX_KEY, fresh), this.liveIndexFile()]);
    if (live || main) void this.readyForAppData();
    if (!live || !main) return live ?? main;
    return (live.modifiedTime ?? "") > (main.modifiedTime ?? "") ? live : main;
  }

  private liveId = ""; // the PC's own library file, once found (it keeps the same id)

  private async liveIndexFile(): Promise<DriveFile | null> {
    if (this.liveId) {
      const f = await this.drive.meta(this.liveId, true);
      if (f) return f;
      this.liveId = ""; // gone (made again under a new id): read the pointer again
    }
    try {
      const requests = this.ids.get("requests") ?? (await this.child("requests"))?.id;
      if (!requests) return null;
      this.ids.set("requests", requests);
      const pointer = await this.drive.child(requests, LIVE_POINTER, true);
      if (!pointer) return null;
      const id = (JSON.parse(new TextDecoder().decode(await this.drive.download(pointer.id, true))) as { file_id?: unknown }).file_id;
      const f = typeof id === "string" && id ? await this.drive.meta(id, true) : null;
      if (f) this.liveId = f.id;
      return f;
    } catch {
      return null; // no pointer, or it can't be read: library.json in the folder still works
    }
  }

  /**
   * Asks the PC's watcher to rebuild library.json now (requests/_rebuild.json). It checks every 10 s, also while it
   * converts; once the PC uploads the index itself (drive-login) the new one is in Drive seconds later.
   */
  async askRebuild(): Promise<void> {
    let requests = this.ids.get("requests") ?? (await this.child("requests"))?.id;
    if (!requests) requests = (await this.drive.create(await this.data(), "requests")).id;
    this.ids.set("requests", requests);
    const body = { asked: new Date().toISOString(), from: "app" };
    const had = await this.drive.child(requests, PC_REBUILD, true);
    if (had) await this.drive.update(had.id, body);
    else await this.drive.create(requests, PC_REBUILD, body);
  }

  /**
   * Asks the PC to make MusicXML for these PDFs: one small file each in requests/, which
   * `lento-library convert` picks up. Returns how many were newly requested. With `reconvert`, the PC sets aside
   * MusicXML the PDF already has (as <name>.prev) and converts it again. With `engine`, the PC reads these PDFs with
   * that engine only (lento_library/cli.py convert_pdfs).
   */
  async requestConversion(items: { piece: Piece; file: LibraryFile }[], when = new Date(), reconvert = false, engine?: string): Promise<number> {
    let requests = this.ids.get("requests") ?? (await this.child("requests"))?.id;
    if (!requests) requests = (await this.drive.create(await this.data(), "requests")).id;
    this.ids.set("requests", requests);
    let made = 0;
    for (const { piece, file } of items) {
      const name = requestName(file);
      const had = await this.drive.child(requests, name);
      const body = {
        piece_id: piece.id,
        pdf: file.name,
        requested: when.toISOString(),
        ...(reconvert ? { reconvert: true } : {}),
        ...(engine ? { engine } : {}), // one engine for this PDF alone (Send to Flat), instead of the settings' order
      };
      if (had && !reconvert) continue;
      if (had) await this.drive.update(had.id, body);
      else await this.drive.create(requests, name, body);
      made++;
    }
    return made;
  }

  /**
   * Moves a queued PDF to the front: its request gets `priority` (now), and the PC converts the PDF given priority
   * most recently next, even one it hadn't picked up yet (lento_library/cli.py next_folder). Returns false when the
   * request can't be changed from here (made on the PC itself: Drive lets the app change only files it created).
   */
  async prioritizeConversion(piece: Piece, file: LibraryFile, when = new Date()): Promise<boolean> {
    let requests = this.ids.get("requests") ?? (await this.child("requests"))?.id;
    if (!requests) requests = (await this.drive.create(await this.data(), "requests")).id;
    this.ids.set("requests", requests);
    const name = requestName(file);
    const had = await this.drive.child(requests, name);
    let body: Record<string, unknown> = { piece_id: piece.id, pdf: file.name, requested: when.toISOString() };
    if (had) {
      try {
        const old = JSON.parse(new TextDecoder().decode(await this.drive.download(had.id))) as unknown;
        if (old && typeof old === "object") body = { ...body, ...(old as Record<string, unknown>) };
      } catch {
        /* an empty or odd request: written afresh */
      }
    }
    body.priority = when.toISOString();
    try {
      if (had) await this.drive.update(had.id, body);
      else await this.drive.create(requests, name, body);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Takes PDFs off the PC's queue by binning their request files. The PC skips a PDF whose request is gone, and
   * stops one it is converting now (Cancel). A request this app can't bin (made on the PC itself: Drive lets the app
   * change only files it created) goes in a cancel note (requests/_cancel_<time>.json) that the PC reads within a
   * few seconds: those are `viaPc`. `failed`: not even the note could be written.
   */
  async cancelConversion(pdfNames: string[]): Promise<{ removed: string[]; viaPc: string[]; failed: string[] }> {
    const removed: string[] = [];
    const viaPc: string[] = [];
    const requests = this.ids.get("requests") ?? (await this.child("requests"))?.id;
    if (!requests) return { removed: pdfNames, viaPc, failed: [] };
    this.ids.set("requests", requests);
    for (const name of pdfNames) {
      const f = await this.drive.child(requests, requestNameOf(name));
      if (!f) {
        removed.push(name); // already gone (converted, or removed on another device)
        continue;
      }
      try {
        await this.drive.trash(f.id);
        removed.push(name);
      } catch {
        viaPc.push(name);
      }
    }
    if (!viaPc.length) return { removed, viaPc, failed: [] };
    try {
      await this.drive.create(requests, cancelFileName(), { pdfs: viaPc, asked: new Date().toISOString(), from: "app" });
      return { removed, viaPc, failed: [] };
    } catch {
      return { removed, viaPc: [], failed: viaPc };
    }
  }

  /**
   * Pauses or resumes the PC's conversions (requests/_pause.json). Paused, the PC stops the PDF converting now (it
   * stays queued and starts over on Resume) and starts no other until Resume. The note stays until Resume, so a
   * pause lasts when the PC restarts.
   */
  async setPaused(paused: boolean): Promise<void> {
    let requests = this.ids.get("requests") ?? (await this.child("requests"))?.id;
    if (!requests) requests = (await this.drive.create(await this.data(), "requests")).id;
    this.ids.set("requests", requests);
    const body = { paused, asked: new Date().toISOString(), from: "app" };
    const had = await this.drive.child(requests, PC_PAUSE, true);
    if (had) await this.drive.update(had.id, body);
    else await this.drive.create(requests, PC_PAUSE, body);
  }

  /** What the PC's watcher last reported, or null if it has never run. Always fetched fresh, past any cache. */
  async pcStatus(): Promise<PcStatus | null> {
    const requests = this.ids.get("requests") ?? (await this.child("requests"))?.id;
    if (!requests) return null;
    this.ids.set("requests", requests);
    const [main, live] = await Promise.allSettled([this.syncedStatus(requests), this.liveStatus(requests)]);
    const b = live.status === "fulfilled" ? live.value : null;
    if (main.status === "rejected") {
      if (b) return b;
      throw main.reason;
    }
    const a = main.value;
    if (!a || !b) return a ?? b;
    return Date.parse(b.heartbeat) > Date.parse(a.heartbeat) ? b : a;
  }

  private async statusFile(id: string): Promise<PcStatus> {
    return JSON.parse(new TextDecoder().decode(await this.drive.download(id, true))) as PcStatus;
  }

  /** requests/_status.json, as Google Drive for Desktop last uploaded it: it can be hours behind. */
  private async syncedStatus(requests: string): Promise<PcStatus | null> {
    const f = await this.drive.child(requests, "_status.json", true);
    return f ? this.statusFile(f.id) : null;
  }

  private liveStatusId = ""; // the status the PC uploads itself, once found (it keeps the same id)

  /** The status the PC uploads itself once signed in, named in requests/_live_status.json; null without one. */
  private async liveStatus(requests: string): Promise<PcStatus | null> {
    if (this.liveStatusId) {
      try {
        return await this.statusFile(this.liveStatusId);
      } catch {
        this.liveStatusId = ""; // gone (made again under a new id): read the pointer again
      }
    }
    try {
      const pointer = await this.drive.child(requests, LIVE_STATUS_POINTER, true);
      if (!pointer) return null;
      const id = (JSON.parse(new TextDecoder().decode(await this.drive.download(pointer.id, true))) as { file_id?: unknown }).file_id;
      if (typeof id !== "string" || !id) return null;
      const s = await this.statusFile(id);
      this.liveStatusId = id;
      return s;
    } catch {
      return null; // no pointer, or it can't be read: requests/_status.json still works
    }
  }

  /**
   * Asks the PC's watcher to restart itself (requests/_restart.json). It looks for the request every 30 s or so once
   * Google Drive has brought it over, then starts again and reports in at once. Nothing happens if it isn't running.
   */
  async askPcRestart(): Promise<void> {
    let requests = this.ids.get("requests") ?? (await this.child("requests"))?.id;
    if (!requests) requests = (await this.drive.create(await this.data(), "requests")).id;
    this.ids.set("requests", requests);
    const body = { asked: new Date().toISOString(), from: "app" };
    const had = await this.drive.child(requests, PC_RESTART, true);
    if (had) await this.drive.update(had.id, body);
    else await this.drive.create(requests, PC_RESTART, body);
  }

  /**
   * The end of the PC watcher's log (requests/_watch.log): at most the last `tailBytes`, fetched fresh, plus its
   * Drive link for the whole file. `cut` says the text starts part-way through, so its first line may be partial.
   * Null if the watcher has never written one.
   */
  async watchLog(tailBytes = 48_000): Promise<{ text: string; link?: string; modifiedTime?: string; cut: boolean } | null> {
    const requests = this.ids.get("requests") ?? (await this.child("requests"))?.id;
    if (!requests) return null;
    this.ids.set("requests", requests);
    const f = await this.drive.child(requests, WATCH_LOG);
    if (!f) return null;
    const size = Number(f.size);
    const from = Number.isFinite(size) && size > tailBytes ? size - tailBytes : 0;
    const data = await this.drive.downloadFrom(f.id, from);
    let text = new TextDecoder().decode(data);
    let cut = from > 0;
    if (text.length > tailBytes * 1.5) {
      text = text.slice(-tailBytes); // Drive sent the whole file anyway
      cut = true;
    }
    return { text, link: f.webViewLink, modifiedTime: f.modifiedTime, cut };
  }

  /**
   * A small JSON file kept beside a piece's scores (for example score marks: `<score>.marks.json`). Returns null
   * if there isn't one yet. Uses the offline copy when Drive can't be reached.
   */
  async readSidecar(pieceId: string, name: string): Promise<unknown | null> {
    const key = `pieces/${pieceId}/${name}`;
    const saved = await this.cache.get(key);
    const parse = (d: ArrayBuffer) => JSON.parse(new TextDecoder().decode(d)) as unknown;
    try {
      const f = await this.drive.child(await this.folder(["pieces", pieceId]), name);
      if (!f) return null;
      if (saved && saved.modifiedTime === f.modifiedTime) return parse(saved.data);
      const data = await this.drive.download(f.id);
      await this.cache.put(key, { data, modifiedTime: f.modifiedTime });
      return parse(data);
    } catch (e) {
      if (saved) return parse(saved.data);
      throw e;
    }
  }

  /** Writes that file to Drive (creating it the first time) and keeps a copy for offline use. */
  async writeSidecar(pieceId: string, name: string, content: object): Promise<void> {
    const folderId = await this.folder(["pieces", pieceId]);
    const f = await this.drive.child(folderId, name);
    const saved = f ? await this.drive.update(f.id, content) : await this.drive.create(folderId, name, content);
    await this.cache.put(`pieces/${pieceId}/${name}`, { data: new TextEncoder().encode(JSON.stringify(content)).buffer as ArrayBuffer, modifiedTime: saved.modifiedTime });
  }

  /**
   * Adds to a practice log: a text file in the "Practice log" folder inside a piece's folder, or inside the library
   * folder when there is no piece (or its folder is gone). `merge` gets the file as it is in Drive now ("" if new),
   * since another device may have added to it. Nothing here is kept offline.
   */
  async writeLog(pieceId: string | null, name: (inPiece: boolean) => string, merge: (old: string) => string): Promise<void> {
    let parent: string | null = null;
    if (pieceId)
      try {
        parent = await this.folder(["pieces", pieceId]);
      } catch (e) {
        if (!/is missing from Drive/.test((e as Error).message)) throw e;
      }
    const file = name(parent !== null);
    parent ??= this.rootId;
    const dir = (await this.drive.child(parent, LOG_FOLDER)) ?? (await this.drive.create(parent, LOG_FOLDER));
    const f = await this.drive.child(dir.id, file, true);
    const old = f ? new TextDecoder().decode(await this.drive.download(f.id, true)) : "";
    await this.drive.putText(dir.id, file, merge(old), "text/markdown", f?.id);
  }

  /** Every practice log in Drive: which files there are, and when each changed. They sit in the pieces' own folders. */
  practiceLogs(): Promise<DriveFile[]> {
    return this.drive.named(`${LOG_FOLDER} 2`); // "Practice log 2026-12-24.md", not the folders
  }

  async practiceLog(id: string): Promise<string> {
    return new TextDecoder().decode(await this.drive.download(id, true));
  }

  /**
   * A small JSON file this app keeps in the library folder itself, beside library.json (for example favorites and
   * setlists). Null if there isn't one yet. Always fetched fresh: it is how other devices' changes arrive.
   */
  async readRootJson(name: string): Promise<unknown | null> {
    const f = await this.child(name);
    if (!f) return null;
    this.ids.set(`root:${name}`, f.id);
    return JSON.parse(new TextDecoder().decode(await this.drive.download(f.id))) as unknown;
  }

  /** Writes that file (creating it the first time). The PC's watcher ignores it: it isn't a score. */
  async writeRootJson(name: string, content: object): Promise<void> {
    const id = this.ids.get(`root:${name}`) ?? (await this.child(name))?.id;
    const saved = id ? await this.drive.update(id, content) : await this.drive.create(await this.data(), name, content);
    this.ids.set(`root:${name}`, saved.id ?? id);
  }

  /**
   * A text file in the library folder itself, such as organize-plan.csv (written on the PC). Null if there isn't one.
   * Downloaded only when it changed since this device last read it.
   */
  async readRootText(name: string): Promise<{ text: string; modifiedTime?: string } | null> {
    const f = await this.child(name);
    if (!f) return null;
    const key = `root/${name}`;
    const saved = await this.cache.get(key);
    let data = saved?.data;
    if (!data || !saved?.modifiedTime || saved.modifiedTime !== f.modifiedTime) {
      data = await this.drive.download(f.id);
      await this.cache.put(key, { data, modifiedTime: f.modifiedTime });
    }
    return { text: new TextDecoder().decode(data), modifiedTime: f.modifiedTime };
  }

  /**
   * A file anywhere in the library folder by its path ("New downloads (to file)/Elgar - Salut.pdf"), for previews of
   * files not filed yet. Null if it isn't there (filed or moved since).
   */
  async fileAt(path: string): Promise<DriveFile | null> {
    const parts = path.split("/").filter(Boolean);
    if (parts.length === 1) return this.child(parts[0]);
    let folderId: string;
    try {
      folderId = await this.folder(parts.slice(0, -1));
    } catch {
      return null;
    }
    return this.drive.child(folderId, parts[parts.length - 1]);
  }

  /** A file's bytes by its Drive id, fetched fresh and not kept (previews). */
  async downloadId(id: string): Promise<ArrayBuffer> {
    return this.drive.download(id);
  }

  /**
   * A JSON file the PC's watcher writes in requests/ (such as _organize.json), fetched fresh. Null if not there. With
   * `keep`, it is saved on this device (cachedRequestsJson) and downloaded again only when it has changed.
   */
  async readRequestsJson(name: string, keep = false): Promise<unknown | null> {
    const requests = this.ids.get("requests") ?? (await this.child("requests"))?.id;
    if (!requests) return null;
    this.ids.set("requests", requests);
    const f = await this.drive.child(requests, name);
    if (!f) return null;
    const key = `requests/${name}`;
    const saved = keep ? await this.cache.get(key) : undefined;
    const data = saved && saved.modifiedTime && saved.modifiedTime === f.modifiedTime ? saved.data : await this.drive.download(f.id);
    const out = JSON.parse(new TextDecoder().decode(data)) as unknown;
    if (keep && data !== saved?.data) await this.cache.put(key, { data, modifiedTime: f.modifiedTime });
    return out;
  }

  /** A watcher file as last fetched with readRequestsJson(name, true), or null. Works offline. */
  async cachedRequestsJson(name: string): Promise<unknown | null> {
    const saved = await this.cache.get(`requests/${name}`);
    try {
      return saved ? (JSON.parse(new TextDecoder().decode(saved.data)) as unknown) : null;
    } catch {
      return null;
    }
  }

  /**
   * Asks the PC to move a book PDF already split (with its MusicXML and catalog row) to "Originals (pre-split)" in
   * the library folder, which Lento doesn't read; or, with "move-split", every PDF marked split that is still in the
   * library; or to put one back. "delete" (PDF review's Delete) is the same move into "Deleted (recoverable)", and
   * "undelete" its undo. Done by lento_library/originals.py; nothing is ever really deleted.
   */
  async originalRequest(step: "move" | "move-split" | "put-back" | "delete" | "undelete" | "delete-piece" | "undelete-piece", piece?: string, pdf?: string): Promise<void> {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await this.sendRequest(`original__${id}.json`, { id, step, ...(piece ? { piece, pdf } : {}), at: new Date().toISOString() });
  }

  /** Leaves a request for the PC's watcher in requests/ (made if needed), e.g. organize__<id>.json. */
  async sendRequest(name: string, content: object): Promise<void> {
    let requests = this.ids.get("requests") ?? (await this.child("requests"))?.id;
    if (!requests) requests = (await this.drive.create(await this.data(), "requests")).id;
    this.ids.set("requests", requests);
    await this.drive.create(requests, name, content);
  }

  /**
   * Saves a corrected score as `<score>.fixed` beside it. The app can't change the PC's files, so the PC's watcher
   * puts it in place of the score (keeping the converter's version as `<score>.orig`).
   */
  async writeFixedScore(pieceId: string, scoreName: string, xml: string): Promise<DriveFile> {
    const folderId = await this.folder(["pieces", pieceId]);
    const name = `${scoreName}.fixed`;
    const f = await this.drive.child(folderId, name);
    return this.drive.putText(folderId, name, xml, "application/vnd.recordare.musicxml+xml", f?.id);
  }

  /**
   * Saves a score changed in Practice (such as a new default tempo): as `<score>.fixed` for the PC's watcher to put
   * in place, and as this device's copy right away. Until the PC has run, open() reads the waiting `.fixed` on every
   * device, so the change shows everywhere at once. When the PC replaces the score in Drive, its newer copy is
   * downloaded as usual.
   */
  async saveScore(pieceId: string, scoreName: string, xml: string): Promise<void> {
    const fixed = await this.writeFixedScore(pieceId, scoreName, xml);
    const key = `pieces/${pieceId}/${scoreName}`;
    const saved = await this.cache.get(key);
    const data = new TextEncoder().encode(xml).buffer as ArrayBuffer;
    await this.cache.put(key, { ...saved, data, modifiedTime: fixed.modifiedTime ? fixedStamp(fixed) : saved?.modifiedTime });
  }

  /** A PDF's bytes, fetched fresh and not kept for offline use (for splitting, which needs Drive anyway). */
  async downloadPdf(piece: Piece, file: LibraryFile): Promise<ArrayBuffer> {
    const f = await this.drive.child(await this.folder(["pieces", piece.id]), file.name);
    if (!f) throw new Error(`${file.name} is missing from Drive. Run lento-library build again.`);
    return this.drive.download(f.id);
  }

  /**
   * Saves the pieces of a split PDF (or MusicXML) in inbox/<folder>/ (made if needed), where the PC's splitter puts them too, to
   * be filed into pieces/ like any new download. Never replaces a file already there: a clash gets " (2)" added.
   * Returns the names used and the folder's Drive link.
   */
  async saveSplit(folder: string, files: { name: string; bytes: Uint8Array }[], progress: (done: number) => void = () => {}): Promise<{ names: string[]; link?: string }> {
    const inbox = this.ids.get("inbox") ?? (await this.drive.child(this.rootId, "inbox"))?.id ?? (await this.drive.create(this.rootId, "inbox")).id;
    this.ids.set("inbox", inbox);
    const dir = (await this.drive.child(inbox, folder)) ?? (await this.drive.create(inbox, folder));
    const taken = new Set((await this.drive.names(dir.id)).map((n) => n.toLowerCase()));
    const names: string[] = [];
    for (const f of files) {
      let name = f.name;
      for (let k = 2; taken.has(name.toLowerCase()); k++) name = f.name.replace(/(\.[a-z]+)?$/i, ` (${k})$1`);
      await this.drive.putBytes(dir.id, name, f.bytes, /\.pdf$/i.test(name) ? "application/pdf" : "application/vnd.recordare.musicxml+xml");
      taken.add(name.toLowerCase());
      names.push(name);
      progress(names.length);
    }
    return { names, link: dir.webViewLink };
  }

  /**
   * The link to a piece's folder in Drive (drive.google.com/drive/folders/<id>), where its PDF and MusicXML can be
   * changed. Usually costs nothing: opening one of the piece's files already looked the folder up.
   */
  async pieceFolderLink(pieceId: string): Promise<string> {
    return folderLink(await this.folder(["pieces", pieceId]));
  }

  /** That link right away if this session has already looked the folder up, else null. */
  knownPieceFolderLink(pieceId: string): string | null {
    const id = this.ids.get(`pieces/${pieceId}`);
    return id ? folderLink(id) : null;
  }

  private async folder(path: string[]): Promise<string> {
    let id = APP_FOLDERS.includes(path[0]) ? await this.data() : this.rootId;
    for (let i = 0; i < path.length; i++) {
      const key = path.slice(0, i + 1).join("/");
      const known = this.ids.get(key);
      if (known) {
        id = known;
        continue;
      }
      const f = await this.drive.child(id, path[i]);
      if (!f) throw new Error(`The folder ${key} is missing from Drive. Run lento-library build again.`);
      this.ids.set(key, (id = f.id));
    }
    return id;
  }

  /**
   * The file's bytes (and its Drive link). Uses the offline copy when it is current, or when Drive can't be reached.
   * PDFs are only looked up, not downloaded, unless `download` is set.
   */
  async open(piece: Piece, file: LibraryFile, download = file.kind === "musicxml"): Promise<{ data?: ArrayBuffer; link?: string; offline: boolean }> {
    const key = fileKey(piece, file);
    const saved = await this.cache.get(key);
    try {
      const folderId = await this.folder(["pieces", piece.id]);
      // A MusicXML changed in the app (Save as default tempo, a Review fix) waits beside it as <score>.fixed until
      // the PC puts it in place, which can be hours into a conversion batch. Newer than the score, it is what the
      // score is about to become, so it is opened instead. Looked up alongside the score: no extra wait.
      const [f, fix] = await Promise.all([
        this.drive.child(folderId, file.name),
        download && file.kind === "musicxml" ? this.drive.child(folderId, `${file.name}.fixed`) : Promise.resolve(null),
      ]);
      if (!f) throw new Error(`${file.name} is missing from Drive. Run lento-library build again.`);
      if (!download) return { link: f.webViewLink, offline: false };
      const waiting = fix && (fix.modifiedTime ?? "") > (f.modifiedTime ?? "") ? fix : null;
      const stamp = waiting ? fixedStamp(waiting) : f.modifiedTime;
      if (saved && saved.modifiedTime === stamp) return { data: saved.data, link: f.webViewLink, offline: false };
      const data = await this.drive.download((waiting ?? f).id);
      await this.cache.put(key, { data, modifiedTime: stamp, webViewLink: f.webViewLink });
      return { data, link: f.webViewLink, offline: false };
    } catch (e) {
      if (saved) return { data: saved.data, link: saved.webViewLink, offline: true };
      throw e;
    }
  }
}
