// The network of every Loginom browser. `network` is `undefined` on the Internet; in the closed contour it is
// `{allowed}`: the origins the Host let this launch open, Loginom's own among them. The traffic is direct in both modes.

// Chromium's own services: sign-in, push messages, extension and component updates, Safe Browsing. Loginom's window needs
// none of them, and a window opened on the Internet would keep asking them after the contour closes.
const services = ['accounts.google.com', 'android.clients.google.com', 'clients*.google.com', 'mtalk.google.com',
  'update.googleapis.com', 'optimizationguide-pa.googleapis.com', 'safebrowsing*.googleapis.com', '*.gvt1.com'];
const loopback = ['MAP localhost localhost', 'MAP 127.0.0.1 127.0.0.1', 'MAP ::1 [::1]'];

/**
 * Chromium's own command line closes the contour: the resolver answers for the allowed servers and this computer, so a
 * page, a worker, a prefetch and the browser's background requests all end before DNS. A rule per host and port also
 * closes the other ports of an allowed server; `EXCLUDE host` would leave them open.
 */
export function browserNetworkArguments(network) {
  if (!network) return ['--no-proxy-server', '--host-resolver-rules=' + services.map(name => `MAP ${name} ~NOTFOUND`).join(' , ')];
  const servers = network.allowed.flatMap(origin => {
    const url = URL.parse(origin);
    // A comma, a space or a mask in the name would change the rules themselves.
    if (!url || !/^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])$/i.test(url.hostname)) return [];
    const server = `${url.hostname}:${url.port || (url.protocol === 'https:' ? 443 : 80)}`;
    return [`MAP ${server} ${server}`];
  });
  return ['--no-proxy-server', '--host-resolver-rules=' + [...new Set(servers), ...loopback, 'MAP * ~NOTFOUND'].join(' , ')];
}

/**
 * What the resolver rules do not cover, off in every network mode, because a browser opened on the Internet may find
 * itself in the contour later and Loginom needs none of it: Chromium asks 8.8.8.8 after a failed name, WebRTC sends UDP
 * to an IP address, and hints (`preconnect`, `dns-prefetch`, speculation rules) go around the rules of a page.
 */
export function browserNetworkPreferences(preferences) {
  return {
    ...preferences,
    alternate_error_pages: { ...preferences.alternate_error_pages, enabled: false },
    net: { ...preferences.net, network_prediction_options: 2 },
    webrtc: { ...preferences.webrtc, ip_handling_policy: 'disable_non_proxied_udp' },
  };
}

/** The check of `packages/product/src/network-address.ts` for the Runtime, which ships without the product's TypeScript. */
export function allowsAddress(network, address) {
  if (!network) return true;
  const url = URL.parse(address);
  if (!url) return false;
  if (['data:', 'blob:', 'about:'].includes(url.protocol)) return true;
  const scheme = { 'http:': 'http:', 'ws:': 'http:', 'https:': 'https:', 'wss:': 'https:' }[url.protocol];
  if (!scheme) return false;
  if (url.hostname === 'localhost' || url.hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(url.hostname)) return true;
  return network.allowed.includes(new URL(`${scheme}//${url.host}`).origin);
}

const restricted = new WeakMap();
const withoutDatagrams = 'for (const name of ["WebTransport", "RTCPeerConnection", "webkitRTCPeerConnection"]) delete globalThis[name]';
const conditions = { latency: 0, downloadThroughput: -1, uploadThroughput: -1 };

// URLPattern reads `:name` as a group, so the colons of an IPv6 address are escaped. The first match wins.
function offlineRules({ allowed }) {
  const own = [...allowed.map(origin => URL.parse(origin)).filter(Boolean).map(url => ({
    secure: url.protocol === 'https:', host: url.hostname, port: url.port && ':' + url.port,
  })), ...['localhost', '127.0.0.1', '[::1]'].flatMap(host => [true, false].map(secure => ({ secure, host, port: ':*' })))];
  return [
    ...own.flatMap(({ secure, host, port }) => (secure ? ['https', 'wss'] : ['http', 'ws']).map(scheme => ({
      ...conditions, urlPattern: `${scheme}://${host.replaceAll(':', '\\:')}${port}/*`, offline: false,
    }))),
    { ...conditions, urlPattern: '*://*:*/*', offline: true },
  ];
}

// The rules end new requests. A socket a page opened before them would go on, so it is found and closed.
async function closeOpened(target, network) {
  const close = `function (allowed) {
    const allowsAddress = ${allowsAddress};
    for (const opened of this) if (!opened.url || !allowsAddress({ allowed }, opened.url)) opened.close();
  }`;
  for (const name of ['WebSocket', 'EventSource', 'RTCPeerConnection', 'WebTransport']) {
    const { result } = await target.send('Runtime.evaluate', { expression: `globalThis.${name}?.prototype` });
    if (!result.objectId) continue;
    const { objects } = await target.send('Runtime.queryObjects', { prototypeObjectId: result.objectId });
    await target.send('Runtime.callFunctionOn', { objectId: objects.objectId, functionDeclaration: close, arguments: [{ value: network.allowed }] });
  }
}

/**
 * Close the contour around a browser that is already open: its command line cannot change, and the package in it may hold
 * unsaved work. The window stays until the package is safe; meanwhile Chromium keeps every page, frame and worker offline
 * for every server but the allowed ones. A new target waits for its rules before its first request. Playwright's `route`
 * would miss sockets, workers and prefetches and drop the HTTP cache.
 */
export async function restrictBrowser(context, network) {
  const known = restricted.get(context);
  if (known) {
    known.network = network;
    await known.ready;
    // A target that is gone leaves the set by itself, so a refusal here is a page without the rules: the Host asks again.
    await Promise.all([...known.targets].map(async target => {
      await known.apply(target).catch(error => { if (known.targets.has(target)) throw error; });
      await closeOpened(target, network).catch(() => undefined);
    }));
    return;
  }
  const state = { network, targets: new Set(), ready: undefined };
  // Sent in one burst: a new target can start as soon as Playwright's own session is ready with it.
  state.apply = target => Promise.all([
    target.send('Network.enable'),
    target.send('Network.emulateNetworkConditionsByRule', { matchedNetworkConditions: offlineRules(state.network) }),
  ]);
  restricted.set(context, state);
  state.ready = attachTargets(context, state);
  await state.ready.catch(error => { restricted.delete(context); throw error; });
}

// Chromium attaches to workers and new windows of the whole browser only through "flat" sessions, which Playwright's
// public API does not pass on. The window's panel and lock use the same inner objects of the pinned version.
async function attachTargets(context, state) {
  const connection = context._connection?.toImpl?.(context)?._browser?._connection;
  if (typeof connection?.rootSession?.createChildSession !== 'function') throw Error('LOGINOM_NETWORK_RESTRICT_FAILED');
  // Until the restriction is confirmed, a page that did not take the rules fails it. Later ones answer to nobody.
  const opened = [];
  const sessions = new Map();
  const events = parent => (method, params) => {
    if (method === 'Target.attachedToTarget') {
      const attached = attach(parent(), params);
      attached.catch(() => undefined);
      if (!params.waitingForDebugger) opened.push(attached);
    }
    if (method === 'Target.detachedFromTarget') {
      const target = sessions.get(params.sessionId);
      sessions.delete(params.sessionId);
      state.targets.delete(target);
      target?.dispose();
    }
  };
  const attach = async (parent, { sessionId, targetInfo, waitingForDebugger }) => {
    const target = parent.createChildSession(sessionId, events(() => target));
    sessions.set(sessionId, target);
    // The rules reach a shared worker only after it has started, so a new one does not start. Loginom uses none.
    if (targetInfo.type === 'shared_worker' && waitingForDebugger) {
      await browser.send('Target.closeTarget', { targetId: targetInfo.targetId });
      return;
    }
    const rules = state.apply(target).then(() => state.targets.add(target));
    rules.catch(() => undefined);
    if (!waitingForDebugger) await closeOpened(target, state.network).catch(() => undefined);
    // WebTransport and WebRTC ignore the rules when the address is an IP.
    const page = targetInfo.type === 'page' || targetInfo.type === 'iframe';
    const rest = [
      ...(page ? [target.send('Page.addScriptToEvaluateOnNewDocument', { source: withoutDatagrams })] : []),
      target.send('Runtime.evaluate', { expression: withoutDatagrams }),
      // Frames of another site and the workers of a page are targets of their own.
      target.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }),
      target.send('Runtime.runIfWaitingForDebugger'),
    ];
    await Promise.allSettled([rules, ...rest]);
    // Pages of Chromium's own interface have no network of their own to close, and a page may close meanwhile.
    if (page && sessions.has(sessionId)) await rules;
  };
  const { sessionId } = await connection.rootSession.send('Target.attachToBrowserTarget');
  const browser = connection.rootSession.createChildSession(sessionId, events(() => browser));
  try {
    await browser.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
      filter: [{ type: 'browser', exclude: true }, { type: 'tab', exclude: true }, {}] });
    await Promise.all(opened);
  } catch (error) {
    await browser.detach().catch(() => undefined);
    throw error;
  }
}
