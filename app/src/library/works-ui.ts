/**
 * Library › a work's window (its movements, each with Practice and PDF; rename, reorder, remove, ungroup), making a
 * work from ticked pieces, and the "Find works" list of pieces whose titles read as movements of one work. Loaded
 * only when one of these opens, so the Library itself stays as light as before. See core/library/works.ts.
 */
import type { Piece } from "../core/library/model";
import { commonTitle, createWork, deleteWork, editWork, moveInWork, movementLabel, removeFromWork, splitTitle, suggestWorks, type Suggestion, type WorkView } from "../core/library/works";
import { changeWorks } from "../core/library/works-store";

export interface WorksHost {
  /** A piece's files with their Practice and PDF buttons, as the piece window shows them. */
  item(p: Piece): HTMLElement;
  /** Opens a piece's own window. */
  showPiece(p: Piece): void;
  /** Opens a made work's window. */
  showWork(id: string): void;
  /** Edit details of these pieces together. */
  editAll(pieces: Piece[]): void;
  isFavorite(): boolean;
  toggleFavorite(): void;
  say(text: string): void;
  close(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function btn(text: string, fn: () => void, cls = "", title = ""): HTMLButtonElement {
  const b = el("button", text, cls);
  b.type = "button";
  if (title) b.title = title;
  b.addEventListener("click", fn);
  return b;
}

/** A work's window: its movements in order, each ready to practise. */
export function workWindow(v: WorkView, host: WorksHost): HTMLElement {
  const box = el("div", "", "lib-work");
  const head = el("div", "", "piece-head");
  head.append(el("strong", v.work.title), el("span", [v.piece.composer, `${v.movements.length} movements`].filter(Boolean).join(" · "), "piece-meta"));
  const fav = host.isFavorite();
  const acts = el("div", "", "lib-list-actions");
  const s = btn(fav ? "★ Favorite" : "☆ Favorite", () => host.toggleFavorite(), "lib-fav-btn", fav ? "Remove the work from favorites" : "Add the whole work to favorites");
  s.setAttribute("aria-pressed", String(fav));
  const rename = btn("Rename", () => {
    form.hidden = !form.hidden;
    rename.setAttribute("aria-expanded", String(!form.hidden));
    if (!form.hidden) title.focus();
  });
  rename.setAttribute("aria-expanded", "false");
  acts.append(
    s,
    btn("Edit all movements", () => host.editAll(v.movements), "", "Change composer, opus, year and more for every movement at once"),
    rename,
    btn("Ungroup", () => void (ask.hidden = false), "", "Make the movements pieces of their own again (nothing is deleted)"),
  );

  const form = el("form", "", "lib-work-form");
  form.hidden = true;
  const title = el("input");
  title.value = v.work.title;
  title.maxLength = 120;
  title.setAttribute("aria-label", "Work title");
  form.append(title, el("button", "Save", "primary"));
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!title.value.trim()) return title.focus();
    changeWorks((w) => editWork(w, v.work.id, { title: title.value }));
    host.say(`Renamed to ${title.value.trim()}.`);
  });

  const ask = el("div", "", "lib-edit-ask");
  ask.hidden = true;
  ask.append(
    el("p", `Make the ${v.movements.length} movements of "${v.work.title}" pieces of their own again? Their files and details stay as they are.`),
    btn("Cancel", () => (ask.hidden = true)),
    btn("Yes, ungroup", () => {
      changeWorks((w) => deleteWork(w, v.work.id));
      host.say(`"${v.work.title}" ungrouped: its movements are pieces of their own again.`);
      host.close();
    }, "danger"),
  );

  const list = el("ol", "", "lib-work-list");
  v.movements.forEach((m, i) => {
    const li = el("li", "", "lib-work-mvt");
    const it = host.item(m);
    const name = it.querySelector(".piece-head strong");
    if (name) name.textContent = movementLabel(v.work, m, i);
    const tools = el("div", "", "lib-work-tools");
    const up = btn("↑", () => changeWorks((w) => moveInWork(w, v.work.id, v.work.movements.indexOf(m.id), -1)), "", "Move up");
    up.setAttribute("aria-label", `Move ${m.title} up`);
    up.disabled = i === 0;
    const down = btn("↓", () => changeWorks((w) => moveInWork(w, v.work.id, v.work.movements.indexOf(m.id), 1)), "", "Move down");
    down.setAttribute("aria-label", `Move ${m.title} down`);
    down.disabled = i === v.movements.length - 1;
    tools.append(
      up,
      down,
      btn("Details", () => host.showPiece(m), "link", "This movement's own window: favorite, setlists, edit"),
      btn("Take out", () => {
        changeWorks((w) => removeFromWork(w, m.id));
        host.say(`${m.title} is a piece of its own again.`);
      }, "link", "Take this movement out of the work (it stays in the library as a piece)"),
    );
    it.querySelector(".piece-head")?.after(tools);
    li.append(it);
    list.append(li);
  });
  const hint = el("p", "To add a movement, open that piece and choose this work under \"Add to work\", or tick pieces in Select mode.", "hint");
  box.append(head, acts, form, ask, list, hint);
  return box;
}

/** Orders pieces as movements: by the number in their titles where they have one, else as they are. */
export function movementOrder(pieces: Piece[]): Piece[] {
  const n = (p: Piece) => splitTitle(p.title)?.n ?? Number.POSITIVE_INFINITY;
  return pieces.map((p, i) => ({ p, i })).sort((a, b) => n(a.p) - n(b.p) || a.i - b.i).map((x) => x.p);
}

/** "Make a work" from ticked pieces: a name (guessed from their titles) and the order. */
export function makeWorkPanel(pieces: Piece[], host: WorksHost, done: () => void): HTMLElement {
  const box = el("div", "", "lib-work lib-make-work");
  box.append(el("h2", `Make a work of ${pieces.length} pieces`, "lib-work-h"));
  const order = movementOrder(pieces);
  const form = el("form", "", "lib-work-form");
  const title = el("input");
  title.value = commonTitle(order.map((p) => p.title));
  title.maxLength = 120;
  title.setAttribute("aria-label", "Work title");
  const lab = el("label", "", "org-field");
  lab.append(el("span", "Title of the work"), title);
  form.append(lab, el("button", "Make the work", "primary"));
  const ol = el("ol", "", "lib-work-order");
  for (const p of order) ol.append(el("li", p.title));
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!title.value.trim()) return title.focus();
    let id = "";
    changeWorks((w) => {
      const r = createWork(w, title.value, order.map((p) => p.id));
      id = r.id;
      return r.works;
    });
    host.say(`Made "${title.value.trim()}" with ${order.length} movements.`);
    done();
    host.showWork(id);
  });
  box.append(form, el("p", "Movements, in this order (you can reorder them in the work's window):", "hint"), ol);
  return box;
}

/** "Find works": every group of pieces whose titles read as movements of one work, to group with a tap. */
export function suggestionsPanel(pieces: Piece[], taken: Set<string>, host: WorksHost): HTMLElement {
  const box = el("div", "", "lib-work lib-suggest");
  const found = suggestWorks(pieces, taken);
  box.append(el("h2", "Find works", "lib-work-h"));
  if (!found.length) {
    box.append(el("p", "No pieces look like movements of one work (titles such as \"Symphony No. 9 - Mvt. 2\" or \"Suite No. 1: I. Prelude\"). You can still tick pieces and press Make a work.", "hint"));
    return box;
  }
  const note = el("p", `${found.length} possible ${found.length === 1 ? "work" : "works"} from your pieces' titles. Check the movements, then group the ones that are right.`, "hint");
  const all = btn(`Group all ${found.length}`, () => {
    changeWorks((w) => found.reduce((acc, g) => createWork(acc, g.title, g.pieces.map((p) => p.id)).works, w));
    host.say(`Made ${found.length} works.`);
    host.close();
  }, "primary");
  const list = el("ul", "", "lib-suggest-list");
  for (const g of found) list.append(suggestionItem(g, host));
  box.append(note, all, list);
  return box;
}

function suggestionItem(g: Suggestion, host: WorksHost): HTMLLIElement {
  const li = el("li", "", "lib-suggest-item");
  const head = el("div", "", "piece-head");
  head.append(el("strong", g.title), el("span", `${g.composer} · ${g.pieces.length} movements`, "piece-meta"));
  const ol = el("ol", "", "lib-work-order");
  for (const p of g.pieces) ol.append(el("li", p.title));
  const b = btn("Group", () => {
    changeWorks((w) => createWork(w, g.title, g.pieces.map((p) => p.id)).works);
    host.say(`Made "${g.title}" with ${g.pieces.length} movements.`);
    b.disabled = true;
    b.textContent = "Grouped ✓";
  }, "", `Make these ${g.pieces.length} pieces movements of "${g.title}"`);
  li.append(head, ol, b);
  return li;
}
