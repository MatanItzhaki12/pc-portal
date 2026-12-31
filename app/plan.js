'use strict';
// The one place stream settings are chosen. Pure: same input, same output.

const MODES = ['quality', 'balanced', 'performance'];
const CAP = { quality: 40000, balanced: 25000, performance: 15000 }; // kbps
const MARGIN = { quality: 0.7, balanced: 0.55, performance: 0.45 }; // share of measured speed we use
const SAFE = { home: { quality: 20000, balanced: 15000, performance: 10000 }, away: { quality: 10000, balanced: 7000, performance: 5000 } };
const BITS_PER_PIXEL = 0.12;

const even = (n) => Math.round(n / 2) * 2;

function plan(mode, link, away = false, screen = { width: 1280, height: 800 }) {
  if (!MODES.includes(mode)) mode = 'balanced';
  const measured = !!link && Number.isFinite(link.mbps) && link.mbps > 0;
  let bitrate;
  let shaky = false;
  if (measured) {
    shaky = link.delayMs > 60 || link.jitterMs > 15;
    bitrate = link.mbps * 1000 * MARGIN[mode] * (shaky ? 0.7 : 1);
    bitrate = Math.round(Math.min(CAP[mode], Math.max(2000, bitrate)) / 500) * 500;
  } else {
    bitrate = SAFE[away ? 'away' : 'home'][mode];
  }

  const size = (s) => ({ width: even(screen.width * s), height: even(screen.height * s) });
  const fits = (s, fps) => bitrate >= (size(s).width * size(s).height * fps * BITS_PER_PIXEL) / 1000;
  // Quality keeps the picture sharp and gives up frame rate; performance does the opposite.
  const ladder = {
    quality: [[1, 60], [1, 30], [0.75, 30], [0.667, 30]],
    balanced: [[1, 60], [0.75, 60], [0.75, 30], [0.667, 30]],
    performance: [[1, 60], [0.75, 60], [0.667, 60], [0.5, 60]],
  }[mode];
  const [scale, fps] = ladder.find(([s, f]) => fits(s, f)) || ladder[ladder.length - 1];
  const { width, height } = size(scale);
  const codec = measured && bitrate < 30000 ? 'HEVC' : 'auto';

  let note;
  if (!measured) note = 'Could not test the link, using safe settings.';
  else if (link.mbps < 6) note = 'The link is very slow. Expect a soft picture.';
  else if (shaky) note = 'The link is unsteady, so there is extra headroom.';
  else note = away ? 'Fitted to your connection to home.' : 'Fitted to your home network.';

  const words = `${width} x ${height}, ${fps} fps, ${bitrate / 1000} Mbps${codec === 'auto' ? '' : ', ' + codec}`;
  return { mode, width, height, fps, bitrate, codec, words, note };
}

module.exports = { plan, MODES };
