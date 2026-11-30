import { addAbortListener } from 'node:events';
import { setTimeout } from 'node:timers/promises';

const placementTimeoutMs = 2200; // Leave time for the host's 2700 ms IPC timeout.

function deadline(shutdown, timeoutMs = 1800) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return shutdown ? AbortSignal.any([shutdown, timeout]) : timeout;
}

async function within(signal, start) {
  signal.throwIfAborted();
  let listener;
  try {
    return await Promise.race([start(), new Promise((_resolve, reject) => {
      listener = addAbortListener(signal, () => reject(signal.reason));
    })]);
  } finally {
    listener?.[Symbol.dispose]();
  }
}

async function detach(session) {
  try { await session.detach(); } catch {}
}

async function withCDP(signal, attach, action) {
  let session;
  try {
    await within(signal, async () => {
      const acquired = await attach();
      if (signal.aborted) void detach(acquired);
      else session = acquired;
    });
    const send = (...args) => within(signal, () => session.send(...args));
    return await action(send);
  } finally {
    if (session) {
      const detached = detach(session);
      await within(signal, () => detached).catch(() => undefined);
    }
  }
}

async function withWindow(page, unavailable, action, signal) {
  if (!page || page.isClosed()) return 'no-window';
  try {
    return await withCDP(signal, () => page.context().newCDPSession(page), async send => {
      const {windowId, bounds} = await send('Browser.getWindowForTarget');
      return action(send, windowId, bounds);
    });
  } catch {
    return page.isClosed() ? 'no-window' : unavailable;
  }
}

export async function showBrowserWindow(page, platform = process.platform, shutdown) {
  const signal = deadline(shutdown);
  return withWindow(page, 'manual', async (send, windowId, bounds) => {
    if (bounds.windowState === 'minimized')
      await send('Browser.setWindowBounds', {windowId, bounds:{windowState:'normal'}});
    await send('Page.bringToFront');
    await within(signal, async () => {
      const focused = await page.waitForFunction(() => document.hasFocus(), undefined, {timeout:500});
      await focused.dispose();
    });
    if (platform === 'win32') {
      const browser = page.context().browser();
      if (!browser) return 'manual';
      return withCDP(signal, () => browser.newBrowserCDPSession(), async send => {
        const {processInfo} = await send('SystemInfo.getProcessInfo');
        const pid = processInfo.find(process => process.type === 'browser')?.id;
        return Number.isSafeInteger(pid) && pid > 0 ? {pid} : 'manual';
      });
    }
    return 'focused';
  }, signal);
}

const geometry = ['left', 'top', 'width', 'height'];
const matches = (observed, expected, tolerance = 1) => observed.windowState === expected.windowState &&
  geometry.every(key => Math.abs(observed[key] - expected[key]) <= tolerance);
export const validWindowBounds = rect => rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) &&
  rect.width > 0 && rect.height > 0;

export function readWindowBounds(page, signal = deadline()) {
  return withWindow(page, undefined, (_send, _id, bounds) => bounds, signal).then(bounds => bounds === 'no-window' ? undefined : bounds);
}

export async function prepareBrowserWindow(page, rect, shutdown) {
  const signal = deadline(shutdown, placementTimeoutMs);
  const initial = await readWindowBounds(page, signal);
  if (!rect || (initial?.windowState === 'normal' && initial.width > rect.width &&
      initial.left + initial.width === rect.x + rect.width && initial.top === rect.y && initial.height === rect.height)) return initial;
  await placeBrowserWindow(page, rect, { shutdown: signal });
  return readWindowBounds(page, signal);
}

export function placeBrowserWindow(page, rect, { baseline, confirmed, attempted, restoring, onBaseline, onAttempt, onRestore, mayPlace, shutdown } = {}) {
  if (!validWindowBounds(rect)) return 'layout-unavailable';
  const signal = deadline(shutdown, placementTimeoutMs);
  return withWindow(page, 'layout-unavailable', async (send, windowId, bounds) => {
    const requested = {left:rect.x, top:rect.y, width:rect.width, height:rect.height};
    const expected = {...requested, windowState:'normal'};
    const restoredBounds = typeof restoring === 'object' ? restoring : undefined;
    const previous = confirmed ?? restoredBounds ?? baseline;
    if (!baseline) onBaseline?.(bounds);
    const recovered = !confirmed && attempted && matches(bounds, attempted);
    const restored = restoring === 'acknowledged' && bounds.windowState === 'normal';
    if (!recovered && !restored) {
      // A late unmaximize can look like a manual move until the restore is confirmed.
      if (restoring === 'requested' && bounds.windowState === 'normal') return 'layout-unavailable';
      if (previous && !matches(bounds, previous, 0)) return 'moved';
    }
    if (restored) onRestore?.(bounds);
    if (mayPlace && !mayPlace()) return 'unchanged';
    if (matches(bounds, expected)) return bounds;
    if (confirmed || recovered) return 'unchanged';
    const waitForBounds = async (matches, pollingSignal = signal) => {
      while (true) {
        const reply = await send('Browser.getWindowBounds', {windowId}).catch(() => undefined);
        if (reply && matches(reply.bounds)) return reply.bounds;
        await setTimeout(35, undefined, {signal: pollingSignal});
      }
    };
    if (bounds.windowState !== 'normal') {
      signal.throwIfAborted();
      onRestore?.('requested');
      // Read back while the restore reply is outstanding so a lost reply can still leave observed bounds.
      const [reply, readback] = await Promise.allSettled([
        send('Browser.setWindowBounds', {windowId, bounds:{windowState:'normal'}}),
        waitForBounds(bounds => bounds.windowState === 'normal'),
      ]);
      if (readback.status === 'fulfilled') onRestore?.(readback.value);
      else if (reply.status === 'fulfilled') onRestore?.('acknowledged');
      if (reply.status === 'rejected') throw reply.reason;
      if (readback.status === 'rejected') throw readback.reason;
    }
    signal.throwIfAborted();
    onAttempt?.(expected);
    await send('Browser.setWindowBounds', {windowId, bounds:requested});
    return waitForBounds(observed => matches(observed, expected), deadline(signal, 350));
  }, signal);
}
