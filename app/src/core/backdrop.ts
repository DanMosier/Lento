/**
 * Close a modal <dialog> when the user taps or clicks its backdrop, but only
 * when the press also began on the backdrop. A drag that starts inside the
 * window (selecting text, say) and is let go outside it must not close it:
 * the browser sends that click to the dialog itself, which looks just like a
 * backdrop tap unless we check where the press started.
 */
export function closeOnBackdrop(dialog: HTMLDialogElement, close: () => void = () => dialog.close()): void {
  let pressedOnBackdrop = false;
  dialog.addEventListener("pointerdown", (e) => {
    pressedOnBackdrop = e.target === dialog;
  });
  dialog.addEventListener("click", (e) => {
    const fromBackdrop = pressedOnBackdrop && e.target === dialog;
    pressedOnBackdrop = false;
    if (fromBackdrop) close();
  });
}
