// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { closeOnBackdrop } from "../src/core/backdrop";

function setup() {
  const dialog = document.createElement("dialog");
  const inner = document.createElement("p");
  inner.textContent = "Some text to select";
  dialog.append(inner);
  document.body.append(dialog);
  const close = vi.fn();
  closeOnBackdrop(dialog, close);
  const press = (on: Element) => on.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  const click = (on: Element) => on.dispatchEvent(new Event("click", { bubbles: true }));
  return { dialog, inner, close, press, click };
}

describe("closing a window from its backdrop", () => {
  it("closes on a tap that starts and ends on the backdrop", () => {
    const { dialog, close, press, click } = setup();
    press(dialog);
    click(dialog);
    expect(close).toHaveBeenCalledTimes(1);
  });
  it("stays open when a text-selection drag starts inside and is let go outside", () => {
    const { dialog, inner, close, press, click } = setup();
    press(inner);
    click(dialog); // the browser sends the click to the dialog (the common ancestor)
    expect(close).not.toHaveBeenCalled();
  });
  it("stays open for clicks inside the window", () => {
    const { inner, close, press, click } = setup();
    press(inner);
    click(inner);
    expect(close).not.toHaveBeenCalled();
  });
  it("forgets an earlier inside press, so the next backdrop tap still closes", () => {
    const { dialog, inner, close, press, click } = setup();
    press(inner);
    click(dialog);
    press(dialog);
    click(dialog);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
