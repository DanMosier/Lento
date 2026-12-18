/**
 * "Before converting" in a piece's window: after Make MusicXML (or Try again), the window asks whether to split or
 * crop the PDF first, then converts. Split opens the PDF splitter (a book of several pieces: each gets its own
 * MusicXML, so this PDF isn't converted), Crop opens the crop window (the PC reads only the sections kept). Loaded
 * on the tap, so the Library itself stays as light.
 */
import type { LibraryFile, Piece } from "../core/library/model";

export interface BeforeConvertHost {
  /** Queues the conversion; the button is disabled meanwhile. */
  convert: (b: HTMLButtonElement) => Promise<void>;
  /** Back to the piece's window. */
  back: () => void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

/** A big choice button: a label and a line under it saying what it does. */
function choice(label: string, what: string, cls: string): HTMLButtonElement {
  const b = el("button", undefined, `lib-before-choice ${cls}`);
  b.type = "button";
  b.append(el("strong", label), el("small", what));
  return b;
}

export function beforeConvertPanel(p: Piece, f: LibraryFile, host: BeforeConvertHost): HTMLElement {
  const box = el("div", undefined, "lib-before");
  box.append(el("h3", "Before converting"), el("p", [p.title, f.name].filter(Boolean).join(" · "), "lib-before-name"));
  box.append(el("p", "Do you want to split or crop the PDF first?", "lib-before-ask"));
  const n = f.split_pieces ?? 0;
  if (n >= 2) box.append(el("p", `Your PC thinks this PDF holds ${n} pieces. Splitting it gives each piece its own MusicXML.`, "lib-before-hint"));

  const choices = el("div", undefined, "lib-before-choices");
  const split = choice("Split the PDF", "Several pieces or movements in one PDF: save each as its own piece, then convert them one by one.", "lib-before-split");
  const crop = choice("Crop the score area", "Convert only part of it, such as skipping a title page or notes. The PDF itself isn't changed.", "lib-before-crop");
  const cropNow = el("small", undefined, "lib-before-now");
  crop.append(cropNow);
  choices.append(split, crop);

  const said = el("p", undefined, "lib-before-said");
  said.setAttribute("role", "status");
  const acts = el("div", undefined, "lib-before-acts");
  const back = el("button", "Back", "lib-before-back");
  back.type = "button";
  const go = el("button", undefined, "primary lib-before-go");
  go.type = "button";
  acts.append(back, go);
  box.append(choices, said, acts);

  const showCrop = async () => {
    const { cropOf } = await import("../import/crop");
    const c = cropOf(f);
    cropNow.textContent = c ? `Now: your PC reads ${c}` : "";
    crop.classList.toggle("on", !!c);
    go.textContent = c ? "Convert the cropped part" : "Convert the whole PDF";
  };
  go.textContent = "Convert the whole PDF";
  void showCrop();

  back.addEventListener("click", () => host.back());
  go.addEventListener("click", () => void host.convert(go));
  crop.addEventListener("click", async () => {
    said.textContent = "";
    try {
      const { openCrop } = await import("../import/crop");
      await openCrop(p, f, (text) => {
        said.textContent = text;
        void showCrop();
      });
    } catch (e) {
      said.textContent = `Couldn't open the crop window: ${(e as Error).message}`;
    }
  });
  split.addEventListener("click", async () => {
    said.textContent = "";
    try {
      const { openBook } = await import("../split/open-book");
      await openBook(p, f, undefined, () => {
        // its pieces are converted on their own once your PC files them, so this PDF isn't
        choices.hidden = true;
        go.hidden = true;
        back.textContent = "Done";
        said.textContent = "Split saved. Each piece shows up in the Library once your PC files it; make its MusicXML from its own window.";
      });
    } catch (e) {
      said.textContent = `Couldn't open the splitter: ${(e as Error).message}`;
    }
  });
  return box;
}
