'use strict';
/**
 * Autopilot runner: starts the mission runs the app owes aminDamon (kickoff, check-in, final report) for every project in
 * Autopilot mode. His own work sessions are ordinary auto tasks (auto-tasks.js AutoTaskRunner). Pure with injected hooks,
 * so it is testable without Electron.
 *
 * Hooks:
 *   list()                          -> [{ projectPath }] of the projects with a live mission
 *   next(projectPath, now)          -> 'kickoff' | 'checkin' | 'final' | null   (autopilot-store nextAction; advances state)
 *   isOnline()                      -> Promise<boolean>
 *   canStart()                      -> boolean (a free app-wide task slot)
 *   launch(projectPath, kind)       -> Promise<{ done: Promise }>: creates the chat and starts the run
 *   sweep()                         optional: housekeeping on every tick (e.g. pause the auto tasks of ended missions)
 *   log(...)                        optional
 */
class AutopilotRunner {
  constructor(hooks, { now = Date.now, tickMs = 30000 } = {}) {
    this.h = hooks;
    this.now = now;
    this.tickMs = tickMs;
    this.inflight = new Set(); // projects with a mission run being launched or running (one at a time per mission)
    this.timer = null;
    this.ticking = false;
  }

  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      try { this.h.sweep?.(); } catch (err) { this.h.log?.('sweep failed:', err.message); }
      let online = null;
      for (const { projectPath } of this.h.list() || []) {
        if (this.inflight.has(projectPath)) continue;
        let kind = null;
        try { kind = this.h.next(projectPath, this.now()); } catch (err) { this.h.log?.('next failed:', err.message); }
        if (!kind) continue;
        if (online === null) { try { online = !!(await this.h.isOnline()); } catch { online = false; } }
        if (!online) continue; // the run stays due: it starts on the first tick that is online
        let free = false;
        try { free = !!this.h.canStart(); } catch { free = false; }
        if (!free) continue;
        await this._launch(projectPath, kind);
      }
    } finally {
      this.ticking = false;
    }
  }

  async _launch(projectPath, kind) {
    this.inflight.add(projectPath);
    let started;
    try {
      started = await this.h.launch(projectPath, kind);
    } catch (err) {
      this.inflight.delete(projectPath);
      this.h.log?.(`could not start the ${kind} run:`, err && err.message ? err.message : String(err));
      return;
    }
    Promise.resolve(started && started.done).catch(() => {}).then(() => this.inflight.delete(projectPath));
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { this.tick().catch(() => {}); }, this.tickMs);
    if (this.timer.unref) this.timer.unref();
    this.tick().catch(() => {});
  }

  stop() { if (this.timer) { clearInterval(this.timer); this.timer = null; } }
}

module.exports = { AutopilotRunner };
