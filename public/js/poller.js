// Polls a source: every `interval` while it works, retrying sooner with back-off
// (retry, 2×retry, … up to interval) while it fails. Never more than one timer.

export function createPoller({ load, interval, retry, timers = globalThis }) {
  let timer = null, delay = retry, running = false;
  const schedule = (ms) => { timers.clearTimeout(timer); timer = timers.setTimeout(tick, ms); };
  async function tick() {
    timer = null;
    if (!running) return;
    try {
      await load();
      delay = retry;
      if (running) schedule(interval);
    } catch {
      if (running) schedule(delay);
      delay = Math.min(delay * 2, interval);
    }
  }
  return {
    async start() { running = true; delay = retry; timers.clearTimeout(timer); await tick(); },
    stop() { running = false; timers.clearTimeout(timer); timer = null; },
  };
}
