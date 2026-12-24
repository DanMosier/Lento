/**
 * Asking before a swipe down refreshes the page. The browser's own pull-to-refresh can't be stopped halfway to show
 * a question, so while a screen wants to ask, it is switched off (the `ask-refresh` class, see style.css) and the
 * same swipe is recognised here instead.
 */
const PULL = 120; // px the finger must travel down, about what Chrome on Android asks for

/** Whether something between the touched element and the page is scrolled down, so the swipe just scrolls it back. */
function insideScrolled(el: Element | null): boolean {
  for (; el && el !== document.body && el !== document.documentElement; el = el.parentElement) if (el.scrollTop > 0) return true;
  return false;
}

/** Calls `refresh` when a one-finger swipe down from the top of the page is let go. */
export function onPullToRefresh(refresh: () => void): void {
  let start: { x: number; y: number } | null = null;
  // Passive listeners: they never hold up scrolling.
  const opts = { passive: true } as const;
  document.addEventListener("touchstart", (e) => {
    start = null;
    if (e.touches.length !== 1 || !document.documentElement.classList.contains("ask-refresh")) return;
    if (window.scrollY > 0 || document.querySelector("dialog[open]") || insideScrolled(e.target as Element)) return;
    start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }, opts);
  document.addEventListener("touchcancel", () => (start = null), opts);
  document.addEventListener("touchend", (e) => {
    if (!start) return;
    const { x, y } = start;
    start = null;
    const t = e.changedTouches[0];
    const down = t.clientY - y;
    if (window.scrollY <= 0 && down >= PULL && down > 2 * Math.abs(t.clientX - x)) refresh();
  }, opts);
}

/** Turns the browser's own pull-to-refresh off (and this one on), or back. */
export function askBeforeRefresh(on: boolean): void {
  document.documentElement.classList.toggle("ask-refresh", on);
}
