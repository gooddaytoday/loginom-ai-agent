import { addAbortListener } from 'node:events';
import { setTimeout } from 'node:timers/promises';

const placementTimeoutMs = 2200; // Leave time for the host's 2700 ms IPC timeout.
const boundsReadTimeoutMs = 250;
const restoreSettleMs = 600;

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
    const send = (method, params, commandSignal = signal) => within(commandSignal, () => session.send(method, params));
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
const sameDimensions = (a, b) => a.width === b.width && a.height === b.height;
const matches = (observed, expected, tolerance = 1) => observed.windowState === expected.windowState &&
  geometry.every(key => Math.abs(observed[key] - expected[key]) <= tolerance);
export const validWindowBounds = rect => rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) &&
  rect.width > 0 && rect.height > 0;

export function readWindowBounds(page, signal = deadline()) {
  return withWindow(page, undefined, (_send, _id, bounds) => bounds, signal).then(bounds => bounds === 'no-window' ? undefined : bounds);
}

export async function prepareBrowserWindow(page, rect, shutdown, onRestore) {
  const signal = deadline(shutdown, placementTimeoutMs);
  let baseline = await readWindowBounds(page, signal);
  if (!rect || (baseline?.windowState === 'normal' && baseline.width > rect.width &&
      baseline.left + baseline.width === rect.x + rect.width && baseline.top === rect.y && baseline.height === rect.height)) return baseline;
  let restoring;
  await placeBrowserWindow(page, rect, {
    shutdown: signal,
    onBaseline: observed => { baseline = observed; },
    onRestore: transition => { restoring = transition; },
    onAttempt: () => { restoring = undefined; },
  });
  onRestore?.(restoring);
  return restoring ? baseline : readWindowBounds(page, signal);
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
    const atTarget = matches(bounds, expected);
    if (restoring === 'requested' && bounds.windowState === 'normal') {
      // An uncertain restore permits confirming the target without a geometry write.
      if (!atTarget && !recovered) return 'layout-unavailable';
    } else if (!recovered && previous && !matches(bounds, previous, 0)) return 'moved';
    if (mayPlace && !mayPlace()) return 'unchanged';
    if (atTarget) return bounds;
    if (confirmed || recovered) return 'unchanged';
    const readBounds = async (pollingSignal = signal) => {
      const reply = await send('Browser.getWindowBounds', {windowId}, deadline(pollingSignal, boundsReadTimeoutMs))
        .catch(() => undefined);
      return reply?.bounds;
    };
    const waitForBounds = async (ready, pollingSignal = signal) => {
      while (true) {
        const observed = await readBounds(pollingSignal);
        if (ready(observed)) return observed;
        await setTimeout(35, undefined, {signal: pollingSignal});
      }
    };
    if (bounds.windowState !== 'normal') {
      signal.throwIfAborted();
      onRestore?.('requested');
      const expanded = bounds.windowState === 'maximized' || bounds.windowState === 'fullscreen';
      let interrupted = false;
      let acknowledgedAt;
      let sameSize;
      // Read back while the restore reply is outstanding so a lost reply can still leave observed bounds.
      const [reply, readback] = await Promise.allSettled([
        send('Browser.setWindowBounds', {windowId, bounds:{windowState:'normal'}}).then(() => {
          acknowledgedAt = performance.now();
        }),
        waitForBounds(observed => {
          // A normal sample immediately after a gap could already contain a manual move.
          if (!observed) interrupted = true;
          else if (matches(observed, bounds, 0)) interrupted = false;
          if (observed?.windowState !== 'normal') {
            sameSize = undefined;
            return false;
          }
          if (!expanded || !sameDimensions(observed, bounds)) return true;
          // Chromium can report normal before the window manager applies the restored size.
          const now = performance.now();
          sameSize ??= { bounds: observed, since: now, changed: false };
          sameSize.changed ||= !matches(observed, sameSize.bounds, 0);
          return !interrupted && !sameSize.changed && acknowledgedAt !== undefined &&
            now - Math.max(acknowledgedAt, sameSize.since) >= restoreSettleMs;
        }),
      ]);
      const sameSizeRestore = readback.status === 'fulfilled' && expanded && sameDimensions(readback.value, bounds);
      if (readback.status === 'fulfilled' && !interrupted && !sameSizeRestore) onRestore?.(readback.value);
      if (reply.status === 'rejected') throw reply.reason;
      if (readback.status === 'rejected') throw readback.reason;
      if (interrupted) return 'layout-unavailable';
      // The first normal read can precede the restore acknowledgement.
      const current = await readBounds();
      if (!current) return 'layout-unavailable';
      if (sameSizeRestore && (current.windowState !== 'normal' || !sameDimensions(current, readback.value)))
        return 'layout-unavailable';
      if (!matches(current, readback.value, 0)) return 'moved';
      if (sameSizeRestore) onRestore?.(current);
    }
    signal.throwIfAborted();
    onAttempt?.(expected);
    await send('Browser.setWindowBounds', {windowId, bounds:requested});
    return waitForBounds(observed => observed && matches(observed, expected), deadline(signal, 350));
  }, signal);
}
