/**
 * A small round Play/Pause button pinned to the bottom corner of the screen, for a phone held upright: while the
 * score scrolls down with the music, the real Play button is far up the page, out of reach.
 *
 * It shows only when it's useful: a score is open, Play can be pressed, and either the real Play button has
 * scrolled out of sight or something is playing or paused. Score focus has its own bar, so it hides there (CSS).
 * Nothing runs per frame: one IntersectionObserver and one MutationObserver on the real button.
 */
import { $ } from "../core/app";

export interface FloatPlayParts {
  play: HTMLButtonElement; // the real Play/Stop button
  hasScore: () => boolean;
  playing: () => boolean;
  paused: () => boolean;
  /** Pressed while playing: pause (keep the cursor where it is). */
  pause: () => void;
  /** Pressed while stopped or paused: play, or carry on from the pause. */
  resume: () => void;
}

const PLAY_ICON = '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor"/></svg>';

export function setUpFloatPlay(p: FloatPlayParts): { refresh: () => void } {
  const btn = $<HTMLButtonElement>("float-play");
  let topInView = true;
  let shownAs = "";

  const refresh = () => {
    const playing = p.playing();
    btn.hidden = !p.hasScore() || p.play.disabled || (topInView && !playing && !p.paused());
    const as = playing ? "pause" : "play";
    if (as === shownAs) return;
    shownAs = as;
    btn.innerHTML = playing ? PAUSE_ICON : PLAY_ICON;
    btn.setAttribute("aria-label", playing ? "Pause" : "Play");
    btn.classList.toggle("on", playing);
  };

  new IntersectionObserver((entries) => {
    topInView = entries[entries.length - 1].isIntersecting;
    refresh();
  }).observe(p.play);
  new MutationObserver(refresh).observe(p.play, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["disabled", "hidden"] });

  btn.addEventListener("click", () => {
    if (p.playing()) p.pause();
    else p.resume();
  });
  refresh();
  return { refresh };
}
