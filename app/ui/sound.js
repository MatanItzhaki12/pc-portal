'use strict';
// A few small sounds, made here so there are no audio files. sound('move' | 'enter' | 'open' | 'back')
const sound = (() => {
  let ctx;
  const tone = (from, to, at, length, volume) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    const t = ctx.currentTime + at;
    o.frequency.setValueAtTime(from, t);
    o.frequency.exponentialRampToValueAtTime(to, t + length);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(volume, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + length);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + length + 0.02);
  };
  const play = {
    move: () => tone(620, 560, 0, 0.05, 0.035),
    enter: () => { tone(330, 495, 0, 0.1, 0.05); tone(495, 660, 0.07, 0.14, 0.04); },
    back: () => tone(420, 260, 0, 0.11, 0.05),
    open: () => { tone(150, 520, 0, 0.34, 0.09); tone(300, 1040, 0.05, 0.42, 0.05); },
  };
  return (name) => {
    if (!state?.sounds) return;
    try { ctx ||= new AudioContext(); play[name](); } catch { /* no audio device */ }
  };
})();
