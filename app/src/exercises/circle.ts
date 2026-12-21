/**
 * Scales and arpeggios, 2 or 3 octaves up and down in eighth notes, one key or all twelve round the circle of fifths
 * with a bar of rest after each. Clefs change where the fewest ledger lines need them; each key starts and ends in bass.
 */
import {
  ACC, CLEF_NAMES, CLEFS, LEDGER_W, PREF, STEPS, cheapest, degree, keyAlters, ledgers, octaveAtLeast, pitchXml, scoreXml,
} from "./music";
import type { Clef, Key, Mode, Pitch } from "./music";

export type Kind = "scale" | "arpeggio";

function sequence(kind: Kind, octs: number, mode: Mode, k: Key, o: number): Pitch[] {
  const top = 7 * octs;
  const upDeg: number[] = [];
  for (let d = 0; d <= top; d++) if (kind === "scale" || [0, 2, 4].includes(d % 7)) upDeg.push(d);
  const { up: us, down: ds } = STEPS[mode];
  const up = upDeg.map((d) => degree(k.step, k.alter, o, d, 12 * Math.floor(d / 7) + us[d % 7]));
  const dn = upDeg.slice(0, -1).reverse().map((d) => degree(k.step, k.alter, o, d, 12 * Math.floor(d / 7) + ds[d % 7]));
  return [...up, ...dn];
}

const CHANGE = 4.0;
const changeCost = (pos: number): number => (pos === 0 ? 1.5 : pos === 4 ? 2.5 : pos % 2 === 0 ? 4.0 : 6.0);

/** One clef per note (changes may fall mid-bar): fewest ledger lines, with a cost for each change. */
function chooseClefs(notes: Pitch[], pos: number[]): Clef[] {
  const cost: Record<Clef, number>[] = [];
  const back: Record<Clef, Clef>[] = [{} as Record<Clef, Clef>];
  const first = {} as Record<Clef, number>;
  for (const c of CLEF_NAMES) first[c] = LEDGER_W * ledgers(notes[0], c) ** 2 + PREF[c] + (c === "bass" ? 0 : CHANGE);
  cost.push(first);
  for (const n of notes.slice(1)) {
    const row = {} as Record<Clef, number>;
    const br = {} as Record<Clef, Clef>;
    const prev = cost[cost.length - 1];
    const ch = changeCost(pos[cost.length]);
    for (const c of CLEF_NAMES) {
      const best = cheapest((p) => prev[p] + (p === c ? 0 : ch));
      row[c] = prev[best] + (best === c ? 0 : ch) + LEDGER_W * ledgers(n, c) ** 2 + PREF[c];
      br[c] = best;
    }
    cost.push(row);
    back.push(br);
  }
  const last = cost[cost.length - 1];
  let c = cheapest((k) => last[k] + (k === "bass" ? 0 : CHANGE)); // end each key in bass
  const out: Clef[] = [c];
  for (let i = notes.length - 1; i > 0; i--) {
    c = back[i][c];
    out.push(c);
  }
  return out.reverse();
}

const TYPES: Record<number, [string, boolean]> = {
  1: ["eighth", false], 2: ["quarter", false], 3: ["quarter", true], 4: ["half", false], 6: ["half", true], 8: ["whole", false],
};

export function label(kind: Kind, mode: Mode, k: Key): string {
  if (mode === "major") return `${k.name} major`;
  if (kind === "arpeggio") return `${k.name} minor`;
  return `${k.name} ${mode === "melodic" ? "melodic" : mode} minor`;
}

/**
 * The MusicXML for the given keys (one, or all twelve in circle-of-fifths order). With both kinds, each key has its scale
 * and then its arpeggio.
 */
export function circle(kinds: Kind[], octs: 2 | 3, mode: Mode, keys: Key[], title: string): string {
  type Ev = [Pitch, number];
  const pieces: { label: string; fifths: number; bars: Ev[][] }[] = [];
  for (const k of keys) for (const kind of kinds) {
    const o = octaveAtLeast(k.step, k.alter, 36);
    const seq = sequence(kind, octs, mode, k, o);
    const n = seq.length - 1;
    let fin = 2;
    while ((n + fin) % 8) fin++;
    const evs: Ev[] = [...seq.slice(0, -1).map((x): Ev => [x, 1]), [seq[seq.length - 1], fin]];
    const bars: Ev[][] = [];
    let cur: Ev[] = [];
    let t = 0;
    for (const e of evs) {
      cur.push(e);
      t += e[1];
      if (t === 8) {
        bars.push(cur);
        cur = [];
        t = 0;
      }
    }
    pieces.push({ label: label(kind, mode, k) + (kinds.length > 1 ? ` ${kind}` : ""), fifths: k.fifths, bars });
  }
  const clefs: Clef[] = [];
  for (const p of pieces) // each key starts afresh in bass clef
    clefs.push(...chooseClefs(p.bars.flat().map((e) => e[0]), p.bars.flatMap((b) => b.map((_, i) => i))));

  // Systems: one key per system when it fits (5 bars with the rest), else two.
  const meas: string[] = [];
  let mno = 0;
  let ci = 0;
  let curClef: Clef | null = null;
  let onPage = 0;
  let page = 1;
  const perPage: Record<number, number> = { 1: 9, 2: 10 };
  const xmlMode = mode === "major" ? "major" : "minor";
  pieces.forEach((p, ki) => {
    const nb = p.bars.length + 1;
    const splits = nb <= 5 ? [0] : [0, Math.floor((nb + 1) / 2)];
    const newPage = ki > 0 && onPage + splits.length > (perPage[page] ?? 10);
    if (newPage) {
      page++;
      onPage = 0;
    }
    onPage += splits.length;
    const kalt = keyAlters(p.fifths);
    for (let bi = 0; bi < nb; bi++) {
      mno++;
      let x = `<measure number="${mno}">`;
      if (bi === 0 && ki > 0) x += newPage ? '<print new-page="yes"/>' : '<print new-system="yes"/>';
      else if (splits.slice(1).includes(bi)) x += '<print new-system="yes"/>';
      let attr = "";
      if (bi === nb - 1 && curClef !== "bass") {
        attr += CLEFS.bass[0];
        curClef = "bass";
      }
      if (mno === 1) attr += "<divisions>2</divisions>";
      if (bi === 0 && ki % kinds.length === 0) attr += `<key><fifths>${p.fifths}</fifths><mode>${xmlMode}</mode></key>`;
      if (mno === 1) attr += "<time><beats>4</beats><beat-type>4</beat-type></time>";
      if (attr) x += `<attributes>${attr}</attributes>`;
      if (bi === 0) {
        x += `<direction placement="above"><direction-type><words font-weight="bold">${p.label}</words></direction-type></direction>`;
        if (mno === 1)
          x += '<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>80</per-minute></metronome></direction-type><sound tempo="80"/></direction>';
      }
      if (bi === nb - 1) {
        x += '<note><rest measure="yes"/><duration>8</duration><voice>1</voice></note>';
        x += `<barline location="right"><bar-style>${ki === pieces.length - 1 ? "light-heavy" : "light-light"}</bar-style></barline>`;
      } else {
        const state = new Map<string, number>();
        const b = p.bars[bi];
        const eighths = b.map((e, i) => (e[1] === 1 ? i : -1)).filter((i) => i >= 0);
        b.forEach(([n, d], i) => {
          const want = clefs[ci++];
          let s = "";
          if (want !== curClef) {
            s += `<attributes>${CLEFS[want][0]}</attributes>`;
            curClef = want;
          }
          s += `<note>${pitchXml(n)}<duration>${d}</duration><voice>1</voice>`;
          const [typ, dot] = TYPES[d];
          s += `<type>${typ}</type>` + (dot ? "<dot/>" : "");
          const sk = `${n.step}${n.octave}`;
          const prev = state.get(sk) ?? kalt[n.step];
          if (n.alter !== prev) s += `<accidental>${ACC[n.alter]}</accidental>`;
          state.set(sk, n.alter);
          if (d === 1) {
            const g = eighths.filter((j) => Math.floor(j / 4) === Math.floor(i / 4));
            if (g.length > 1) s += `<beam number="1">${i === g[0] ? "begin" : i === g[g.length - 1] ? "end" : "continue"}</beam>`;
          }
          x += s + "</note>";
        });
      }
      meas.push(x + "</measure>");
    }
  });
  return scoreXml(title, meas);
}
