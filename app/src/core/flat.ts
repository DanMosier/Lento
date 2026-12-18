/**
 * "Open in Flat": a MusicXML in Flat's online editor (flat.io), beside each Practice button.
 *
 * Flat's import link (https://flat.io/developers/docs/import) takes the score straight into the editor, but only from
 * a public address that allows other sites to read it (CORS). The bundled example pieces are such files (GitHub Pages
 * serves them to anyone), so they go in with one tap. Library scores live in the private Google Drive folder, which
 * Flat can't read, so the app saves the MusicXML onto the device and opens Flat's library, where
 * "New score › Import file" picks it up. Nothing is uploaded anywhere by the app itself.
 */

export const FLAT_LIBRARY = "https://flat.io/my-library";

/** Flat's one-step import link for a public MusicXML (or MIDI) file. */
export function flatImportUrl(fileUrl: string, title: string): string {
  const q = new URLSearchParams({ url: fileUrl, title: title.trim() || "New music score" });
  return `https://flat.io/score/import-url?${q}`;
}

/** A file name Flat's importer accepts: the title, with the score's own extension (.musicxml, .xml or .mxl). */
export function flatFileName(name: string, title: string): string {
  const ext = /\.(musicxml|xml|mxl)$/i.exec(name)?.[0].toLowerCase() ?? ".musicxml";
  const base = (title.trim() || name.replace(/\.[^.]+$/, "")).replace(/[\\/:*?"<>|]+/g, "-").trim() || "score";
  return base + ext;
}

/** Opens a public file in Flat's editor in a new tab. */
export function openPublicInFlat(fileUrl: string, title: string, opener: typeof window.open = (...a) => window.open(...a)): void {
  opener(flatImportUrl(new URL(fileUrl, location.href).href, title), "_blank", "noopener");
}

/**
 * Saves the score onto the device and points the tab (opened earlier, during the tap, so it isn't blocked as a popup)
 * at Flat's library, where it can be imported. Returns the saved file's name.
 */
export function saveForFlat(data: ArrayBuffer, name: string, title: string, win: Window | null): string {
  const file = flatFileName(name, title);
  const mxl = file.toLowerCase().endsWith(".mxl");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], { type: mxl ? "application/vnd.recordare.musicxml" : "application/vnd.recordare.musicxml+xml" }));
  a.download = file;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  if (win) {
    win.opener = null;
    win.location.href = FLAT_LIBRARY;
  } else {
    window.open(FLAT_LIBRARY, "_blank", "noopener");
  }
  return file;
}

export const FLAT_STEPS = "In Flat, press New score › Import file and pick it from Downloads.";
