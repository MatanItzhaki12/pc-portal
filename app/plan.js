'use strict';
// The one place stream settings are chosen. Pure: same input, same output.

const MODES = ['quality', 'balanced', 'performance'];
const CAP = { quality: 40000, balanced: 25000, performance: 15000 }; // kbps
const MARGIN = { quality: 0.7, balanced: 0.55, performance: 0.45 }; // share of measured speed we use
const SAFE = { home: { quality: 25000, balanced: 18000, performance: 12000 }, away: { quality: 10000, balanced: 7000, performance: 5000 } };
const SMOOTH = { quality: 7000, balanced: 4500, performance: 0 }; // below this many kbps, 30 fps looks better than 60

// The size is always the screen's own: a smaller picture stretched over the screen looks pixelated,
// which is worse than fewer bits or fewer frames.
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

  const { width, height } = screen;
  const fps = bitrate < SMOOTH[mode] ? 30 : 60;
  const codec = measured && bitrate < 30000 ? 'HEVC' : 'auto';

  let note;
  if (!measured) note = 'Could not test the link, using safe settings.';
  else if (link.mbps < 6) note = 'The link is very slow. Expect a soft picture.';
  else if (shaky) note = 'The link is unsteady, so there is extra headroom.';
  else note = away ? 'Fitted to your connection to home.' : 'Fitted to your home network.';

  const words = `${width} x ${height}, ${fps} fps, ${bitrate / 1000} Mbps`;
  return { mode, width, height, fps, bitrate, codec, words, note };
}

module.exports = { plan, MODES };
