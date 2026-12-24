/**
 * Shift+click in a list of checkboxes, as in the Library's Select mode: every box from the last one ticked to this one
 * gets this one's new state. Each checkbox needs its own `value`, so the last one is found again after a redraw.
 * Each box changed fires its usual "change" event.
 */
const BOX = 'input[type="checkbox"]';

/** `also`: other parts of a row (a selector) that tick its box when clicked with Shift, whatever they do otherwise. */
export function rangeTick(list: HTMLElement, also = "label"): void {
  let anchor = ""; // the value of the box last ticked by hand
  list.addEventListener(
    "click",
    (e) => {
      const at = e.target as HTMLElement;
      let box = at.closest<HTMLInputElement>(BOX);
      if (!box) {
        // a click on a row's text: without Shift it does what it always did
        if (!e.shiftKey) return;
        box = at.closest(also)?.closest("li")?.querySelector<HTMLInputElement>(BOX) ?? null;
        if (!box || box.disabled) return;
        e.preventDefault(); // browsers differ on whether Shift+click on a label ticks its box, so it's done here
        e.stopPropagation();
        set(box, !box.checked);
      }
      if (e.shiftKey) {
        window.getSelection()?.removeAllRanges(); // Shift+click would select the text in between
        const boxes = [...list.querySelectorAll<HTMLInputElement>(BOX)];
        const from = boxes.findIndex((b) => b.value === anchor);
        const to = boxes.indexOf(box);
        // the clicked box itself fires its own "change" after this
        if (from >= 0) for (const b of boxes.slice(Math.min(from, to), Math.max(from, to) + 1)) if (b !== box && !b.disabled) set(b, box.checked);
      }
      anchor = box.value;
    },
    true, // before the row's own buttons
  );
}

function set(box: HTMLInputElement, on: boolean): void {
  if (box.checked === on) return;
  box.checked = on;
  box.dispatchEvent(new Event("change", { bubbles: true }));
}
