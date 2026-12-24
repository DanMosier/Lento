/** The metronome's click, the same one in Practice (count-in and clicks) and beside a PDF. */

/** Plays a click at audio time `t`. Level 2: first beat of the bar, 1: a beat, 0: a subdivision. */
export function clickAt(ctx: BaseAudioContext, out: AudioNode, t: number, level: 0 | 1 | 2): OscillatorNode {
  const osc = ctx.createOscillator();
  // well above the pitch tracker's range, so clicks heard by the mic are not taken for notes
  osc.frequency.value = [2640, 3150, 3520][level];
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, t);
  env.gain.exponentialRampToValueAtTime([0.1, 0.22, 0.35][level], t + 0.002);
  env.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
  osc.connect(env).connect(out);
  osc.start(t);
  osc.stop(t + 0.06);
  return osc;
}
