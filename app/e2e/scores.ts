/** Small scores used by both the unit tests and the browser tests. */

/** Four movements in one file, numbered as MuseScore does it: 1-3, then 1-2 with a Menuet II counting on (3-4), then 1-2 untitled. */
export function suiteXml(): string {
  const bar = (n: number, first = "", last = false): string =>
    `<measure number="${n}">${first}${["C", "D", "E", "F"].map((s) => `<note><pitch><step>${s}</step><octave>3</octave></pitch><duration>1</duration><type>quarter</type></note>`).join("")}${last ? '<barline location="right"><bar-style>light-heavy</bar-style></barline>' : ""}</measure>`;
  const start = (title: string, clef = ""): string =>
    `<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>${clef}</attributes><direction placement="above"><direction-type><words>cresc.</words></direction-type></direction>` +
    (title ? `<direction placement="above"><direction-type><words font-weight="bold" font-size="12">${title}</words></direction-type></direction>` : "");
  const f = "<clef><sign>F</sign><line>4</line></clef>";
  return `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><work><work-title>Small Suite</work-title></work><part-list><score-part id="P1"><part-name>Violoncello</part-name></score-part></part-list><part id="P1">${[
    bar(1, start("Prélude", f)), bar(2), bar(3, "", true), bar(1, start("Menuet I")), bar(2, "", true), bar(3, start("Menuet II.")), bar(4, "", true), bar(1, start("")), bar(2, "", true),
  ].join("")}</part></score-partwise>`;
}
