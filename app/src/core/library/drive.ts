/** The few Google Drive calls the Library needs, plus an offline copy of what was opened. */

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  webViewLink?: string;
  /** Bytes, as Drive sends it (a string). Folders have none. */
  size?: string;
}

/** Gets an OAuth access token; `fresh` asks for a new one after a 401. */
export type TokenSource = (fresh?: boolean) => Promise<string>;

const API = "https://www.googleapis.com/drive/v3/files";
const FIELDS = "id,name,mimeType,modifiedTime,webViewLink,size";

export class Drive {
  constructor(
    private readonly token: TokenSource,
    private readonly fetcher: typeof fetch = (...a) => fetch(...a),
  ) {}

  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    const go = async (fresh: boolean) =>
      this.fetcher(url, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${await this.token(fresh)}` } });
    let res = await go(false);
    if (res.status === 401) res = await go(true);
    if (!res.ok) {
      let why = `${res.status}`;
      try {
        why = ((await res.json()) as { error?: { message?: string } }).error?.message ?? why;
      } catch {
        /* not JSON */
      }
      throw new Error(`Google Drive said: ${why}`);
    }
    return res;
  }

  /**
   * The file or folder called `name` directly inside `folderId`, or null. The most recently changed one if there are
   * several. `fresh` skips the browser's HTTP cache (for files the PC rewrites every few seconds).
   */
  async child(folderId: string, name: string, fresh = false): Promise<DriveFile | null> {
    const q = `'${quote(folderId)}' in parents and name = '${quote(name)}' and trashed = false`;
    const url = `${API}?${new URLSearchParams({ q, fields: `files(${FIELDS})`, orderBy: "modifiedTime desc", pageSize: "10", supportsAllDrives: "true", includeItemsFromAllDrives: "true" })}`;
    const { files } = (await (await this.request(url, fresh ? { cache: "no-store" } : {})).json()) as { files: DriveFile[] };
    return files[0] ?? null;
  }

  /** A file's details by id, or null if it is gone or in the bin. `fresh` skips the browser's HTTP cache. */
  async meta(id: string, fresh = false): Promise<DriveFile | null> {
    try {
      const url = `${API}/${encodeURIComponent(id)}?${new URLSearchParams({ fields: `${FIELDS},trashed`, supportsAllDrives: "true" })}`;
      const f = (await (await this.request(url, fresh ? { cache: "no-store" } : {})).json()) as DriveFile & { trashed?: boolean };
      return f.trashed ? null : f;
    } catch {
      return null;
    }
  }

  /** The folder that holds folder `id`, when `id` is called `name`; else null. */
  async parentIf(id: string, name: string): Promise<string | null> {
    const url = `${API}/${encodeURIComponent(id)}?${new URLSearchParams({ fields: "name,parents", supportsAllDrives: "true" })}`;
    try {
      const f = (await (await this.request(url)).json()) as { name?: string; parents?: string[] };
      return f.name === name ? (f.parents?.[0] ?? null) : null;
    } catch {
      return null;
    }
  }

  /** Files called `name` anywhere in the user's Drive (not in the bin), newest first, with their folders. */
  async find(name: string): Promise<(DriveFile & { parents?: string[] })[]> {
    const q = `name = '${quote(name)}' and trashed = false and mimeType != 'application/vnd.google-apps.folder'`;
    const url = `${API}?${new URLSearchParams({ q, fields: `files(${FIELDS},parents)`, orderBy: "modifiedTime desc", pageSize: "20" })}`;
    return ((await (await this.request(url)).json()) as { files: (DriveFile & { parents?: string[] })[] }).files ?? [];
  }

  /** Every file whose name starts with `start`, anywhere in the user's Drive (not in the bin), without its folder. */
  async named(start: string): Promise<DriveFile[]> {
    const q = `name contains '${quote(start)}' and trashed = false and mimeType != 'application/vnd.google-apps.folder'`;
    const out: DriveFile[] = [];
    let page = "";
    do {
      const url = `${API}?${new URLSearchParams({ q, fields: "nextPageToken,files(id,name,mimeType,modifiedTime)", pageSize: "1000", ...(page && { pageToken: page }) })}`;
      const got = (await (await this.request(url, { cache: "no-store" })).json()) as { files: DriveFile[]; nextPageToken?: string };
      out.push(...got.files);
      page = got.nextPageToken ?? "";
    } while (page);
    return out.filter((f) => f.name.startsWith(start));
  }

  /** Creates a folder, or a small JSON file, inside `parentId`. */
  async create(parentId: string, name: string, content?: object): Promise<DriveFile> {
    const meta = { name, parents: [parentId], mimeType: content ? "application/json" : "application/vnd.google-apps.folder" };
    if (!content) {
      const res = await this.request(`${API}?fields=${FIELDS}&supportsAllDrives=true`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(meta),
      });
      return (await res.json()) as DriveFile;
    }
    const boundary = "lento" + Math.random().toString(36).slice(2);
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
      `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(content)}\r\n--${boundary}--`;
    const res = await this.request(`https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=${FIELDS}&supportsAllDrives=true`, {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body,
    });
    return (await res.json()) as DriveFile;
  }

  /** Replaces the contents of a JSON file this app created. */
  async update(id: string, content: object): Promise<DriveFile> {
    const res = await this.request(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(id)}?uploadType=media&fields=${FIELDS}&supportsAllDrives=true`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(content),
    });
    return (await res.json()) as DriveFile;
  }

  /** Creates a text file (such as a corrected MusicXML score) inside `parentId`, or replaces one this app made. */
  async putText(parentId: string, name: string, text: string, type: string, existingId?: string): Promise<DriveFile> {
    if (existingId) {
      const res = await this.request(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingId)}?uploadType=media&fields=${FIELDS}&supportsAllDrives=true`, {
        method: "PATCH",
        headers: { "Content-Type": type },
        body: text,
      });
      return (await res.json()) as DriveFile;
    }
    const boundary = "lento" + Math.random().toString(36).slice(2);
    const meta = { name, parents: [parentId], mimeType: type };
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
      `--${boundary}\r\nContent-Type: ${type}; charset=UTF-8\r\n\r\n${text}\r\n--${boundary}--`;
    const res = await this.request(`https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=${FIELDS}&supportsAllDrives=true`, {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body,
    });
    return (await res.json()) as DriveFile;
  }

  /**
   * Uploads a new binary file (such as a PDF) into `parentId`. Up to 5 MB goes in one request; a bigger file goes
   * the way Google asks for those, a resumable upload (one request to start it, one with the bytes).
   */
  async putBytes(parentId: string, name: string, bytes: Uint8Array, type: string): Promise<DriveFile> {
    const meta = { name, parents: [parentId], mimeType: type };
    const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
    if (bytes.byteLength <= 5 * 1024 * 1024) {
      const boundary = "lento" + Math.random().toString(36).slice(2);
      const body = new Blob([
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${type}\r\n\r\n`,
        bytes as Uint8Array<ArrayBuffer>,
        `\r\n--${boundary}--`,
      ]);
      const res = await this.request(`${UPLOAD}?uploadType=multipart&fields=${FIELDS}&supportsAllDrives=true`, {
        method: "POST",
        headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
        body,
      });
      return (await res.json()) as DriveFile;
    }
    const start = await this.request(`${UPLOAD}?uploadType=resumable&fields=${FIELDS}&supportsAllDrives=true`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": type },
      body: JSON.stringify(meta),
    });
    const at = start.headers.get("Location");
    if (!at) throw new Error("Google Drive didn't start the upload.");
    const res = await this.request(at, { method: "PUT", headers: { "Content-Type": type }, body: new Blob([bytes as Uint8Array<ArrayBuffer>]) });
    return (await res.json()) as DriveFile;
  }

  /** The names of everything directly inside `folderId` (up to 1,000). */
  async names(folderId: string): Promise<string[]> {
    const q = `'${quote(folderId)}' in parents and trashed = false`;
    const url = `${API}?${new URLSearchParams({ q, fields: "files(name)", pageSize: "1000", supportsAllDrives: "true", includeItemsFromAllDrives: "true" })}`;
    return ((await (await this.request(url)).json()) as { files: { name: string }[] }).files.map((f) => f.name);
  }

  /** Moves a file this app created to the Drive bin (it can be restored from there for 30 days). */
  async trash(id: string): Promise<void> {
    await this.request(`${API}/${encodeURIComponent(id)}?supportsAllDrives=true`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trashed: true }),
    });
  }

  /** A file's bytes. `fresh` skips the browser's HTTP cache. */
  async download(id: string, fresh = false): Promise<ArrayBuffer> {
    return (await this.request(`${API}/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, fresh ? { cache: "no-store" } : {})).arrayBuffer();
  }

  /** A file's bytes from `from` to its end (the tail of a log), so a long file isn't fetched whole. */
  async downloadFrom(id: string, from: number): Promise<ArrayBuffer> {
    if (from <= 0) return this.download(id);
    return (await this.request(`${API}/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, { headers: { Range: `bytes=${from}-` } })).arrayBuffer();
  }
}

function quote(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

// ---- offline copies ----

export interface Saved {
  data: ArrayBuffer;
  modifiedTime?: string;
  webViewLink?: string;
}

export interface FileCache {
  get(key: string): Promise<Saved | undefined>;
  put(key: string, value: Saved): Promise<void>;
  keys(): Promise<string[]>;
}

export class MemoryCache implements FileCache {
  readonly map = new Map<string, Saved>();
  async get(key: string) {
    return this.map.get(key);
  }
  async put(key: string, value: Saved) {
    this.map.set(key, value);
  }
  async keys() {
    return [...this.map.keys()];
  }
}

/** IndexedDB, so scores opened once still open with no connection. Falls back to memory if blocked. */
export class IdbCache implements FileCache {
  private db: Promise<IDBDatabase | null>;
  private fallback = new MemoryCache();

  constructor(name = "lento-library") {
    this.db = new Promise((resolve) => {
      try {
        const req = indexedDB.open(name, 1);
        req.onupgradeneeded = () => req.result.createObjectStore("files");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  private async run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
    const db = await this.db;
    if (!db) return undefined;
    return new Promise((resolve) => {
      const req = fn(db.transaction("files", mode).objectStore("files"));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(undefined);
    });
  }

  async get(key: string) {
    if (!(await this.db)) return this.fallback.get(key);
    return this.run<Saved>("readonly", (s) => s.get(key));
  }
  async put(key: string, value: Saved) {
    if (!(await this.db)) return this.fallback.put(key, value);
    await this.run("readwrite", (s) => s.put(value, key));
  }
  async keys() {
    if (!(await this.db)) return this.fallback.keys();
    return ((await this.run<IDBValidKey[]>("readonly", (s) => s.getAllKeys())) ?? []).map(String);
  }
}
