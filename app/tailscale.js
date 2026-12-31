'use strict';
// Turns Tailscale on when away and undoes only what this app did.
// The marker file records that, so a crash is cleaned up later (by pc-portal.sh or the next start).
// Words in the marker: "down" = we turned it on, "routes" = we turned accept-routes on.
const fs = require('fs');
const path = require('path');
const { run, read } = require('./system');

class Tailscale {
  constructor({ bin, marker, upTimeout = 30000, loginTimeout = 180000 }) {
    Object.assign(this, { bin, marker, upTimeout, loginTimeout, child: null });
  }

  async status() {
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

  // Resolves {ok, needsLogin, url, error}. onLogin(url) fires as soon as a sign-in link appears.
  async up(onLogin) {
    let { state, url } = await this.status();
    if (state === 'Unavailable') return { ok: false, error: 'Tailscale is not available on this device.' };

    if (this.stopped) return { ok: false }; // the app is closing: start nothing new
    if (state !== 'Running') {
      this.mark([...this.owned(), 'down']); // written first: a crash during "up" is still cleaned up
      let seen = null;
      const found = (text) => {
        const m = text.match(/https:\/\/login\.tailscale\.com\/\S+/);
        if (m && !seen) { seen = m[0]; onLogin?.(seen); }
      };
      if (url) found(url);
      // Bare "up": any flag makes the CLI demand every non-default setting again. The timeout is ours.
      const r = await run(this.bin, ['up'], {
        timeout: state === 'NeedsLogin' ? this.loginTimeout : this.upTimeout,
        onText: found,
        onChild: (c) => { this.child = c; },
      });
      this.child = null;
      ({ state, url } = await this.status());
      if (state !== 'Running') {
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

  cancel() {
    this.child?.kill('SIGKILL');
  }

  // Undo what we did. Keeps the marker if a command fails so it is retried.
  async release() {
    this.cancel();
    const words = this.owned();
    if (!words.length) return true;
    let ok = true;
    if (words.includes('routes')) ok = (await run(this.bin, ['set', '--accept-routes=false'], { timeout: 10000 })).code === 0;
    if (words.includes('down')) ok = (await run(this.bin, ['down'], { timeout: 15000 })).code === 0 && ok;
    if (ok) fs.rmSync(this.marker, { force: true });
    return ok;
  }
}

module.exports = { Tailscale };
