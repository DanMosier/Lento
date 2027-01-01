/** Where a bar lies on the drawn score, for the layers laid over it: the next-bars highlight and the range brackets. */
import type { OpenSheetMusicDisplay } from "opensheetmusicdisplay";

/** Where the drawing starts inside the sheet, in px. Reading it lays the page out, so don't do it on every bar played. */
export function drawingOrigin(sheet: HTMLElement): [number, number] | null {
  const svg = sheet.querySelector("svg");
  if (!svg) return null;
  const c = sheet.getBoundingClientRect();
  const s = svg.getBoundingClientRect();
  return [s.left - c.left + sheet.scrollLeft, s.top - c.top + sheet.scrollTop];
}

/** The box round a bar's staves (all the parts shown), in px, and the bar it's drawn as: a rest of several bars is one. */
export function barBox(osmd: OpenSheetMusicDisplay, [ox, oy]: [number, number], bar: number) {
  const rows = osmd.GraphicSheet?.MeasureList;
  if (!rows) return null;
  let drawn = bar;
  while (drawn > 0 && !rows[drawn]?.some(Boolean)) drawn--;
  const staves = rows[drawn]?.filter(Boolean) ?? [];
  if (!staves.length) return null;
  const unit = 10 * osmd.zoom;
  const top = staves[0].PositionAndShape;
  const bottom = staves[staves.length - 1].PositionAndShape;
  return {
    drawn,
    left: ox + top.AbsolutePosition.x * unit,
    top: oy + (top.AbsolutePosition.y - 1.5) * unit,
    width: top.Size.width * unit,
    height: (bottom.AbsolutePosition.y - top.AbsolutePosition.y + 7) * unit, // the staves and a little round them
  };
}
