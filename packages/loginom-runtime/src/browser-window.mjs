import childProcess from 'node:child_process';
import { addAbortListener } from 'node:events';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';

const placementTimeoutMs = 2200; // Leave time for the host's 2700 ms IPC timeout.
const boundsReadTimeoutMs = 250;
const restoreSettleMs = 600;
// Chromium can report normal at the old size until the window manager applies the restored size.
const restoreStepSamples = 3;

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

const xprop = promisify((args, signal, done) =>
  childProcess.execFile('xprop', args, {signal, timeout:250, maxBuffer:16_384}, done));
const startupPlacements = new WeakMap();

function isX11Window(page) {
  return process.platform === 'linux' && process.env.DISPLAY && page.viewportSize?.() === null &&
    !(process.env.WAYLAND_DISPLAY && process.env.XDG_SESSION_TYPE === 'wayland');
}

const wmOwner = text => text.match(/^_NET_SUPPORTING_WM_CHECK\(WINDOW\): window id # (0x[0-9a-f]+)$/mi)?.[1];

// On X11 CDP positions the client. Only the active WM can supply its server-side frame.
async function x11Window(page, signal) {
  const budget = deadline(signal, 250);
  const query = args => xprop(args, budget).catch(() => '');
  const root = await query(['-root', '_NET_SUPPORTING_WM_CHECK', '_NET_CLIENT_LIST']);
  const wm = wmOwner(root);
  if (!wm) return;
  const clients = root.match(/^_NET_CLIENT_LIST\(WINDOW\):.*$/m)?.[0];
  const ids = (clients?.match(/0x[0-9a-f]+/gi) ?? []).slice(-64);
  const frame = await x11Frame(page, ids, query, budget);
  // The root properties and client extents can survive the WM process.
  const owner = await query(['-id', wm, '_NET_SUPPORTING_WM_CHECK']);
  if (wmOwner(owner) === wm) return {wm, frame};
}

async function x11Frame(page, ids, query, signal) {
  const browser = ids.length && page.context().browser?.();
  if (!browser) return;
  const pid = await withCDP(signal, () => browser.newBrowserCDPSession(), async send => {
    const {processInfo} = await send('SystemInfo.getProcessInfo');
    return processInfo.find(process => process.type === 'browser')?.id;
  }).catch(() => undefined);
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  const windows = await Promise.all(ids.map(id => query(['-id', id, '_NET_WM_PID', '_NET_FRAME_EXTENTS'])));
  const owned = windows.filter(properties => Number(properties.match(/^_NET_WM_PID\(CARDINAL\) = (\d+)$/m)?.[1]) === pid);
  if (owned.length !== 1) return;
  const extents = owned[0].match(/^_NET_FRAME_EXTENTS\(CARDINAL\) = (\d+), (\d+), (\d+), (\d+)$/m)?.slice(1).map(Number);
  if (extents?.every(Number.isSafeInteger) && extents.some(Boolean)) return extents;
}

export async function prepareBrowserWindow(page, rect, shutdown, onRestore) {
  const signal = deadline(shutdown, placementTimeoutMs);
  if (!rect) return readWindowBounds(page, signal);
  let baseline;
  let restoring;
  const placed = await placeBrowserWindow(page, rect, {
    shutdown: signal,
    startup: true,
    onBaseline: observed => { baseline = observed; },
    onRestore: transition => { restoring = transition; },
    onAttempt: () => { restoring = undefined; },
  });
  onRestore?.(restoring);
  if (restoring) return baseline;
  return typeof placed === 'string' ? readWindowBounds(page, signal) : placed;
}

export function placeBrowserWindow(page, rect, { baseline, confirmed, attempted, restoring, onBaseline, onAttempt, onRestore, mayPlace, shutdown, startup = false } = {}) {
  if (!validWindowBounds(rect)) return 'layout-unavailable';
  const signal = deadline(shutdown, placementTimeoutMs);
  return withWindow(page, 'layout-unavailable', async (send, windowId, bounds) => {
    const slot = {left:rect.x, top:rect.y, width:rect.width, height:rect.height};
    // An unconfirmed restore is handed to the next request as its observation, a confirmed one as its bounds.
    const observation = restoring?.before ? restoring : undefined;
    const previous = confirmed ?? (observation ? undefined : restoring) ?? baseline;
    if (!baseline) onBaseline?.(bounds);
    const readBounds = async (pollingSignal = signal) => {
      const reply = await send('Browser.getWindowBounds', {windowId}, deadline(pollingSignal, boundsReadTimeoutMs))
        .catch(() => undefined);
      return reply?.bounds;
    };
    const waitForBounds = async (ready, pollingSignal = signal) => {
      while (true) {
        const observed = await readBounds(pollingSignal);
        if (await ready(observed, pollingSignal)) return observed;
        await setTimeout(35, undefined, {signal: pollingSignal});
      }
    };
    const x11 = isX11Window(page);
    const windows = process.platform === 'win32' && page.viewportSize?.() === null;
    const canMaximize = x11 || windows;
    const minimumWidth = Math.min(rect.width, 1280);
    const viewport = async (pollingSignal = signal) => (await send('Runtime.evaluate', {
      expression: '({width:innerWidth,scale:devicePixelRatio,x:screen.availLeft,y:screen.availTop,' +
        'workWidth:screen.availWidth,workHeight:screen.availHeight})', returnByValue:true,
    }, pollingSignal)).result.value;
    const fillsWorkArea = view => view?.scale === 1 && view.x === rect.x && view.y === rect.y &&
      view.workWidth === rect.width && Math.abs(view.workHeight - rect.height) <= 1;
    const fitsMaximized = async (observed, pollingSignal = signal) => {
      if (observed?.windowState !== 'maximized') return false;
      // A maximized window may still report a native title bar or invisible resize borders.
      const view = await viewport(pollingSignal);
      return fillsWorkArea(view) && view.width >= minimumWidth;
    };
    const inWorkArea = view => view?.scale === 1 &&
      view.x <= rect.x && view.x + view.workWidth >= rect.x + rect.width &&
      view.y <= rect.y && view.y + view.workHeight >= rect.y + rect.height;
    const minimumOuterWidth = (observed, view) => minimumWidth + Math.max(0, observed.width - view.width);
    const windowsBounds = (observed, view) => {
      if (!inWorkArea(view)) return slot;
      const width = Math.min(view.workWidth, Math.max(rect.width, minimumOuterWidth(observed, view)));
      return {...slot, left:Math.min(rect.x, view.x + view.workWidth - width), width};
    };
    let windowsView;
    const placement = async observed => {
      if (windows) {
        windowsView = await viewport().catch(() => undefined);
        return windowsBounds(observed, windowsView);
      }
      if (!x11) return slot;
      const native = await x11Window(page, signal);
      if (!native) {
        startupPlacements.delete(page);
        return slot;
      }
      const {wm, frame} = native;
      if (frame) {
        const [left, right, top, bottom] = frame;
        let width = rect.width - left - right;
        let x = rect.x + left;
        const view = await viewport().catch(() => undefined);
        if (inWorkArea(view)) {
          // Use room outside the planned slot if the frame consumes more than the reserved width.
          width = Math.min(Math.max(width, minimumOuterWidth(observed, view)), view.workWidth - left - right);
          x = Math.min(x, view.x + view.workWidth - right - width);
        }
        return {left:x, top:rect.y + top, width:Math.max(1, width), height:Math.max(1, rect.height - top - bottom)};
      }
      const initial = startupPlacements.get(page);
      if (initial?.wm === wm && sameGeometry(initial.slot, slot)) return initial.bounds;
      if (startup && observed.top > rect.y && observed.top + observed.height <= rect.y + rect.height) {
        const view = await viewport().catch(() => undefined);
        if (view?.scale === 1 && view.y === rect.y && view.workHeight === rect.height &&
            view.width >= minimumWidth && observed.left >= view.x &&
            observed.left + observed.width <= view.x + view.workWidth) {
          // Keep the window manager's first placement if the native frame query is unavailable.
          startupPlacements.set(page, {wm, slot, bounds:observed});
          return observed;
        }
      }
      return slot;
    };
    const confirm = async (observed, measured) => {
      if (!canMaximize) return observed;
      const view = measured ?? await viewport();
      if (view?.width >= minimumWidth) return observed;
      const maximize = fillsWorkArea(view);
      // The measured frame can change when Chromium moves to the target monitor.
      const adjusted = windows && !maximize ? windowsBounds(observed, view) : slot;
      if (!maximize && (!windows || adjusted.width <= observed.width)) return observed;
      const current = await readBounds();
      if (!current) return 'layout-unavailable';
      if (!matches(current, observed, 0)) return 'moved';
      if (mayPlace && !mayPlace()) return 'unchanged';
      onAttempt?.({...adjusted, windowState:maximize ? 'maximized' : 'normal'});
      await send('Browser.setWindowBounds', {windowId, bounds:maximize ? {windowState:'maximized'} : adjusted});
      return waitForBounds(maximize ? fitsMaximized : async (next, pollingSignal) =>
        next && matches(next, {...adjusted, windowState:'normal'}) &&
        (await viewport(pollingSignal)).width >= minimumWidth, deadline(signal, 350));
    };
    const maximized = canMaximize && await fitsMaximized(bounds);
    const recovered = !confirmed && attempted && (attempted.windowState === 'maximized'
      ? maximized && sameGeometry(attempted, slot)
      : matches(bounds, attempted));
    const resume = observation && bounds.windowState === 'normal';
    if (!resume && !recovered && previous && !matches(bounds, previous, 0)) return 'moved';
    if (mayPlace && !mayPlace()) return 'unchanged';
    // Confirm an existing full-width placement before considering a restore.
    if (maximized) return bounds;
    // Chromium can enforce a wider minimum and keep its right edge at the requested edge.
    if (startup && bounds.windowState === 'normal' && bounds.width > slot.width &&
        bounds.left + bounds.width === slot.left + slot.width && bounds.top === slot.top && bounds.height === slot.height)
      return confirm(bounds);
    let normal = bounds;
    let requested = bounds.windowState === 'normal' ? await placement(bounds) : slot;
    const matchesPlacement = observed => matches(observed, {...requested, windowState:'normal'});
    if (matchesPlacement(bounds)) return confirm(bounds, windowsView);
    if (confirmed || recovered) return 'unchanged';
    if (resume || bounds.windowState !== 'normal') {
      signal.throwIfAborted();
      // Read back while the restore reply is outstanding so a lost reply can still leave observed bounds.
      const restored = resume
        ? await awaitRestore(readBounds, observation, undefined, onRestore, signal)
        : await awaitRestore(readBounds, {before:bounds}, send('Browser.setWindowBounds', {windowId, bounds:{windowState:'normal'}}),
          onRestore, signal);
      if (typeof restored === 'string') return restored;
      normal = restored;
      requested = await placement(restored);
      if (matchesPlacement(restored)) return confirm(restored, windowsView);
    }
    // Measuring the frame takes time. Respect a move or newly started work during the lookup.
    if (x11 || windows) {
      const current = await readBounds();
      if (!current) return 'layout-unavailable';
      if (!matches(current, normal, 0)) return 'moved';
      if (mayPlace && !mayPlace()) return 'unchanged';
    }
    signal.throwIfAborted();
    onAttempt?.({...requested, windowState:'normal'});
    await send('Browser.setWindowBounds', {windowId, bounds:requested});
    const placed = await waitForBounds(observed => observed && matchesPlacement(observed), deadline(signal, 350));
    return confirm(placed);
  }, signal);
}

// Polls until the restored geometry can be attributed to the restore and replaced. The observation outlives a
// request that ends first, so a lost reply or a late restore only delays placement; the next request continues it
// only from the pre-restore geometry or an unchanged candidate. Any other observed change is the user's.
async function awaitRestore(readBounds, observation, reply, onRestore, signal) {
  const before = observation.before;
  const expanded = before.windowState === 'maximized' || before.windowState === 'fullscreen';
  let failure;
  reply?.then(() => { observation.acknowledgedAt = performance.now(); }, error => { failure = { error }; });
  onRestore?.(observation);
  // Since the pre-restore geometry was last seen: 'read' after a lost read, 'request' across requests.
  let gap = reply ? undefined : 'request';
  let committed;
  for (let first = true; ; first = false) {
    if (!first) {
      if (failure && committed) throw failure.error;
      await setTimeout(35, undefined, {signal});
    }
    const sentAt = performance.now();
    const observed = await readBounds();
    const now = performance.now();
    if (!observed) {
      gap ??= 'read';
      continue;
    }
    // A later window state cannot replace the geometry already attributed to the restore.
    if (committed && !sameGeometry(observed, committed)) return 'moved';
    // The pre-restore geometry cannot contain a manual move, so seeing it again closes a gap.
    if (sameGeometry(observed, before)) gap = undefined;
    if (observed.windowState !== 'normal') {
      if (!committed) observation.candidate = undefined;
      continue;
    }
    let candidate = observation.candidate;
    if (candidate && sameGeometry(observed, candidate.bounds)) candidate.samples++;
    else if (candidate) {
      // Only the request that sent the restore can see the window manager apply the restored size.
      const step = reply && candidate.oldSize && candidate.samples <= restoreStepSamples && !sameDimensions(observed, before);
      if (!step) return 'layout-unavailable';
      candidate = undefined;
    }
    if (!candidate) {
      if (gap === 'request') return 'layout-unavailable';
      candidate = observation.candidate = {
        bounds: observed, since: now, samples: 1, oldSize: expanded && sameDimensions(observed, before), continuous: !gap,
      };
    }
    const acknowledgedAt = observation.acknowledgedAt;
    // A sample after a lost read is attributed to the restore only once Chromium acknowledged it.
    if (!candidate.continuous && acknowledgedAt === undefined && (failure || !reply)) return 'layout-unavailable';
    // A sample after a gap or at the old size may still change, so it must stay unchanged for a while,
    // and the old size also for longer than the window manager takes to apply the restored size.
    const settleMs = candidate.continuous && !candidate.oldSize ? 0 : restoreSettleMs;
    const settled = (!candidate.oldSize || candidate.samples > restoreStepSamples) && (candidate.continuous
      ? now - candidate.since >= settleMs
      : acknowledgedAt !== undefined && now - Math.max(acknowledgedAt, candidate.since) >= settleMs);
    if (settled && !committed) {
      committed = candidate.bounds;
      onRestore?.(committed);
    }
    // While its restore command is outstanding, a request writes only after a sample that follows the acknowledgement.
    if (committed && (!reply || acknowledgedAt !== undefined && sentAt >= acknowledgedAt &&
        now - Math.max(acknowledgedAt, candidate.since) >= settleMs)) return committed;
  }
}
