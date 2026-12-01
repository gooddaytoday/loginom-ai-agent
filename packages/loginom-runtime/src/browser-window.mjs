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
const sameGeometry = (a, b) => geometry.every(key => a[key] === b[key]);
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
      // Read back while the restore reply is outstanding so a lost reply can still leave observed bounds.
      const reply = send('Browser.setWindowBounds', {windowId, bounds:{windowState:'normal'}});
      const restored = await awaitRestore(readBounds, reply, bounds, onRestore, signal);
      if (typeof restored === 'string' || matches(restored, expected)) return restored;
    }
    signal.throwIfAborted();
    onAttempt?.(expected);
    await send('Browser.setWindowBounds', {windowId, bounds:requested});
    return waitForBounds(observed => observed && matches(observed, expected), deadline(signal, 350));
  }, signal);
}

// Polls until the restored geometry can be attributed to this restore and replaced. A single lost reply only
// delays the decision. The restore stays unconfirmed after an observed manual change, after a gap that no
// acknowledgement covers, or when the deadline passes first.
async function awaitRestore(readBounds, reply, before, onRestore, signal) {
  const expanded = before.windowState === 'maximized' || before.windowState === 'fullscreen';
  let acknowledgedAt;
  let failure;
  reply.then(() => { acknowledgedAt = performance.now(); }, error => { failure = { error }; });
  // A read was lost since the pre-restore geometry was last seen, so a manual move may be unobserved.
  let gap = false;
  let candidate;
  let committed;
  const commit = restored => {
    if (committed !== restored) onRestore?.(restored);
    committed = restored;
  };
  for (let first = true; ; first = false) {
    if (!first) {
      if (failure && (committed || candidate?.continuous === false)) throw failure.error;
      await setTimeout(35, undefined, {signal});
    }
    const sentAt = performance.now();
    const observed = await readBounds();
    const now = performance.now();
    if (!observed) {
      gap = true;
      continue;
    }
    // The pre-restore geometry cannot contain a manual move, so seeing it again closes a gap.
    if (sameGeometry(observed, before)) gap = false;
    if (observed.windowState !== 'normal') {
      candidate = undefined;
      continue;
    }
    // Chromium can report normal at the old size before the window manager applies the restored size.
    // Any other observed change is the user's, even across a lost read.
    if (candidate && !sameGeometry(observed, candidate.bounds)) {
      if (!candidate.oldSize || sameDimensions(observed, before))
        return committed === candidate.bounds ? 'moved' : 'layout-unavailable';
      candidate = undefined;
    }
    candidate ??= { bounds: observed, since: now, oldSize: expanded && sameDimensions(observed, before), continuous: !gap };
    // A sample after a gap or at the old size may still change, so it must stay unchanged for a while.
    const settleMs = candidate.continuous && !candidate.oldSize ? 0 : restoreSettleMs;
    // Without an acknowledgement only a continuously observed restore is kept for the next request.
    if (candidate.continuous && now - candidate.since >= settleMs) commit(candidate.bounds);
    if (acknowledgedAt !== undefined && sentAt >= acknowledgedAt && now - Math.max(acknowledgedAt, candidate.since) >= settleMs) {
      commit(candidate.bounds);
      return candidate.bounds;
    }
  }
}
