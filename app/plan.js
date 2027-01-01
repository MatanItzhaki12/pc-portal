'use strict';
// The one place stream settings are chosen. Pure: same input, same output.

// auto takes as much as the connection can carry; the others stop earlier on purpose.
const MODES = ['auto', 'quality', 'balanced', 'performance'];
const CAP = { auto: 80000, quality: 40000, balanced: 25000, performance: 15000 }; // kbps
const MARGIN = { auto: 0.75, quality: 0.7, balanced: 0.55, performance: 0.45 }; // share of measured speed we use
const SAFE = { home: { auto: 25000, quality: 25000, balanced: 18000, performance: 12000 }, away: { auto: 10000, quality: 10000, balanced: 7000, performance: 5000 } };
const SMOOTH = { auto: 6000, quality: 7000, balanced: 4500, performance: 0 }; // below this many kbps, 30 fps looks better than 60

// Larger than the screen with the same shape, when there are bits to spare. Common monitors know these modes.
const FINER = { '1280x800': [1680, 1050] };
const FINER_FROM = 30000; // kbps

// The size is never below the screen's own: a smaller picture stretched over the screen looks pixelated,
// which is worse than fewer bits or fewer frames.
function plan(mode, link, away = false, screen = { width: 1280, height: 800 }, own = {}) {
  if (!MODES.includes(mode)) mode = 'auto';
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

  if (own.limit) bitrate = Math.min(bitrate, own.limit * 1000);
  const finer = own.finer !== 'off' && measured && ['auto', 'quality'].includes(mode) && bitrate >= FINER_FROM && FINER[`${screen.width}x${screen.height}`];
  const [width, height] = finer || [screen.width, screen.height];
  const fps = own.fps || (bitrate < SMOOTH[mode] ? 30 : 60);
  const codec = own.codec || (measured && bitrate < 30000 ? 'HEVC' : 'auto');

  let note;
  if (!measured) note = 'Could not test the link, using safe settings.';
  else if (link.mbps < 6) note = 'The link is very slow. Expect a soft picture.';
  else if (shaky) note = 'The link is unsteady, so there is extra headroom.';
  else note = away ? 'Fitted to your connection to home.' : 'Fitted to your home network.';

  const words = `${width} x ${height}, ${fps} fps, ${bitrate / 1000} Mbps`;
  return { mode, width, height, fps, bitrate, codec, words, note };
}

// What the advanced settings may hold; the first of each is "let PC Portal decide".
const OWN = { finer: ['', 'off'], codec: ['', 'H.264', 'HEVC', 'AV1'], limit: [0, 10, 20, 40, 60], fps: [0, 30, 60], pacing: ['', 'on'], sound: ['', 'both'] };

module.exports = { plan, MODES, OWN };
