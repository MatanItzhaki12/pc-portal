'use strict';
// Turns Tailscale on when away and undoes only what this app did.
// The marker file records that, so a crash is cleaned up later (by pc-portal.sh or the next start).
// Words in the marker: "down" = we turned it on, "routes" = we turned accept-routes on.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, read } = require('./system');

// Where Tailscale can be. Ours comes last: one that is already on the Deck is used as it is. Also in pc-portal.sh.
const OURS = '/opt/pc-portal-tailscale/tailscale';
const PLACES = ['/opt/tailscale/tailscale', '/usr/bin/tailscale', OURS];

class Tailscale {
  constructor({ bin, marker, upTimeout = 30000, loginTimeout = 180000 }) {
    Object.assign(this, { given: bin, marker, upTimeout, loginTimeout, child: null });
  }

  get bin() { return this.given || PLACES.find((p) => fs.existsSync(p)) || null; }

  get ours() { return this.bin === OURS; }

  async status() {
    if (!this.bin) return { state: 'Missing', url: null };
    const r = await run(this.bin, ['status', '--json'], { timeout: 8000 });
    try {
      const j = JSON.parse(r.out);
      return { state: j.BackendState, url: j.AuthURL || null };
    } catch {
      return { state: 'Unavailable', url: null };
    }
  }

  owned() {
    return read(this.marker).split(/\s+/).filter(Boolean);
  }

  mark(words) {
    fs.mkdirSync(path.dirname(this.marker), { recursive: true });
    fs.writeFileSync(this.marker, [...new Set(words)].join('\n') + '\n');
  }

  async routesOn() {
    const r = await run(this.bin, ['debug', 'prefs'], { timeout: 8000 });
    try { return JSON.parse(r.out).RouteAll === true; } catch { return false; }
  }

  async version() { return (await run(this.bin, ['version'], { timeout: 8000 })).out.split('\n')[0].trim(); }

  // Resolves {ok, needsLogin, url, error}. onLogin(url, qr) fires when a sign-in link appears, and again with its picture.
  async up(onLogin) {
    let { state, url } = await this.status();
    if (['Unavailable', 'Missing'].includes(state)) return { ok: false, error: 'Tailscale does not answer. Set it up again in Settings.' };

    if (this.stopped) return { ok: false }; // the app is closing: start nothing new
    if (state !== 'Running') {
      this.mark([...this.owned(), 'down']); // written first: a crash during "up" is still cleaned up
      let seen = null;
      let said = '';
      let drawn = false;
      const found = (text) => {
        said += text;
        const m = said.match(/https:\/\/login\.tailscale\.com\/\S+(?=\s|$)/);
        if (!m) return;
        const rows = said.split('\n').filter((l) => /^[█▀▄ ]{20,}$/.test(l));
        const qr = rows.length > 9 && /^▀+$/.test(rows.at(-1)) ? rows.join('\n') : null; // the last row is half a margin
        if (m[0] === seen && !(qr && !drawn)) return;
        seen = m[0];
        drawn = !!qr;
        onLogin?.(seen, qr);
      };
      if (url) found(`${url}\n`);
      // Bare "up": any flag makes the CLI demand every non-default setting again. The timeout is ours.
      // Except for the first sign-in of ours: it would put the two settings we need back to their defaults.
      const first = this.ours && state === 'NeedsLogin' ? ['--qr', '--qr-format=small', `--operator=${os.userInfo().username}`, '--accept-routes'] : [];
      const r = await run(this.bin, ['up', ...first], {
        timeout: state === 'NeedsLogin' ? this.loginTimeout : this.upTimeout,
        onText: found,
        onChild: (c) => { this.child = c; },
      });
      this.child = null;
      ({ state, url } = await this.status());
      if (state !== 'Running') {
        if (state === 'NeedsMachineAuth') return { ok: false, error: 'Approve this Deck in your Tailscale admin page, then try again.' };
        const needsLogin = state === 'NeedsLogin' || !!seen;
        return {
          ok: false, needsLogin, url: seen || url,
          error: needsLogin ? 'Tailscale needs you to sign in.'
            : r.code === -2 ? 'Tailscale took too long to connect.' : 'Tailscale could not connect.',
        };
      }
    }

    // Home is reached through a route the NAS shares, which Linux ignores unless accepted.
    if (!(await this.routesOn())) {
      this.mark([...this.owned(), 'routes']);
      const r = await run(this.bin, ['set', '--accept-routes=true'], { timeout: 10000 });
      if (r.code !== 0) return { ok: false, error: 'Tailscale would not accept the route to home.' };
    }
    return { ok: true };
  }

  async logout() {
    return (await run(this.bin, ['logout'], { timeout: 20000 })).code === 0;
  }

  cancel() {
    this.child?.kill('SIGKILL');
  }

  // Undo what we did. Keeps the marker if a command fails so it is retried.
  async release() {
    this.cancel();
    const words = this.owned();
    if (!words.length) return true;
    if (!this.bin) { fs.rmSync(this.marker, { force: true }); return true; } // removed meanwhile
    let ok = true;
    if (words.includes('routes')) ok = (await run(this.bin, ['set', '--accept-routes=false'], { timeout: 10000 })).code === 0;
    if (words.includes('down')) ok = (await run(this.bin, ['down'], { timeout: 15000 })).code === 0 && ok;
    if (ok) fs.rmSync(this.marker, { force: true });
    return ok;
  }
}

module.exports = { Tailscale };
