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
const held = new WeakMap();
// WebTransport and WebRTC ignore the rules when the address is an IP.
const withoutDatagrams = 'for (const name of ["WebTransport", "RTCPeerConnection", "webkitRTCPeerConnection"]) delete globalThis[name];';
// A tab the browser itself opens, for a link with Ctrl, Shift or the middle button or from its own menu, starts loading
// before anybody can stop it there, so it does not open. Loginom has its own menu and selects nodes with the same keys:
// only the browser's action goes.
const withoutTabs = `addEventListener("contextmenu", event => event.preventDefault(), { capture: true });
for (const type of ["click", "auxclick"]) addEventListener(type, event => {
  if (!event.ctrlKey && !event.metaKey && !event.shiftKey && event.button !== 1) return;
  if (event.composedPath().some(node => node.localName === "a" || node.localName === "area")) event.preventDefault();
}, { capture: true });`;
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
 * for every server but the allowed ones, and opens no new window: a person needs only the one with the package.
 * Playwright's `route` would miss sockets, workers and prefetches and drop the HTTP cache.
 */
export async function restrictBrowser(context, network) {
  const known = restricted.get(context);
  if (known) {
    known.network = network;
    known.hold.network = network;
    await known.ready;
    // A target that is gone leaves the set by itself, so a refusal here is a page without the rules: the Host asks again.
    await Promise.all([...known.targets].map(async target => {
      await known.apply(target).catch(error => { if (known.targets.has(target)) throw error; });
      await closeOpened(target, network).catch(() => undefined);
    }));
    return;
  }
  const connection = context._connection?.toImpl?.(context)?._browser?._connection;
  if (typeof connection?.rootSession?.createChildSession !== 'function' || typeof connection._rawSend !== 'function'
    || typeof connection._transport?.onmessage !== 'function') throw Error('LOGINOM_NETWORK_RESTRICT_FAILED');
  const state = { network, targets: new Set(), hold: holdNewTargets(connection, network), ready: undefined };
  state.apply = target => Promise.all(targetRules(state.network).map(([method, params]) => target.send(method, params)));
  restricted.set(context, state);
  state.ready = attachTargets(connection, state);
  await state.ready.catch(error => { restricted.delete(context); throw error; });
}

const targetRules = network => [
  ['Network.enable', {}],
  ['Network.emulateNetworkConditionsByRule', { matchedNetworkConditions: offlineRules(network) }],
];

// Chromium holds a new target until somebody lets it go, and Playwright does so on its own session as soon as it can. A
// session of ours would race with that, so the news of a new target is read before Playwright gets it and passed on once
// the rules are in force. Of a new window Playwright never hears: it is closed while still held. Only a window its opener
// can reach has to be let go first, because the opener stands still meanwhile. Every request of such a window fails here,
// and it is closed when it has none left: Chromium lets a stopped request go as the window closes.
function holdNewTargets(connection, network) {
  // One for the life of the browser: a repeated attempt finds it in place, and a failed one leaves it.
  const hold = held.get(connection) ?? { network };
  hold.network = network;
  if (held.has(connection)) return hold;
  held.set(connection, hold);

  const transport = connection._transport;
  const receive = transport.onmessage;
  const answers = new Map();
  const waiting = new Set();
  const refused = new Map();
  const ask = async (sessionId, method, params) => {
    const answer = Promise.withResolvers();
    answers.set(connection._rawSend(sessionId, method, params), answer);
    return answer.promise;
  };
  const admit = async message => {
    const { sessionId, targetInfo: { type, targetId, canAccessOpener } } = message.params;
    // The rules reach a shared worker only after it has started. Loginom uses none.
    if (type === 'shared_worker' || (type === 'page' && !canAccessOpener)) return ask('', 'Target.closeTarget', { targetId });
    if (type === 'page') {
      const closeSoon = delay => {
        clearTimeout(refused.get(sessionId)?.timer);
        const timer = setTimeout(() => void ask('', 'Target.closeTarget', { targetId }).catch(() => undefined), delay);
        timer.unref();
        refused.set(sessionId, { closeSoon, timer });
      };
      closeSoon(1000);
      await ask(sessionId, 'Fetch.enable', { patterns: [{ urlPattern: '*' }] });
      return ask(sessionId, 'Runtime.runIfWaitingForDebugger', {});
    }
    waiting.add(sessionId);
    await Promise.all(targetRules(hold.network).map(([method, params]) => ask(sessionId, method, params))).catch(() => undefined);
    if (waiting.delete(sessionId)) receive(message);
  };
  transport.onmessage = message => {
    const answer = answers.get(message.id);
    if (answer) {
      answers.delete(message.id);
      if (message.error) answer.reject(Error(message.error.message));
      else answer.resolve(message.result);
      return;
    }
    // A window or a worker that is gone meanwhile has nothing left to stop.
    if (message.method === 'Target.attachedToTarget' && message.params.waitingForDebugger) return void admit(message).catch(() => undefined);
    if (message.method === 'Target.detachedFromTarget') {
      const { sessionId } = message.params;
      clearTimeout(refused.get(sessionId)?.timer);
      if (refused.delete(sessionId) || waiting.delete(sessionId)) return;
    }
    if (refused.has(message.sessionId)) {
      if (message.method !== 'Fetch.requestPaused') return;
      const { requestId } = message.params;
      void ask(message.sessionId, 'Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => undefined);
      return refused.get(message.sessionId).closeSoon(300);
    }
    receive(message);
  };
  return hold;
}

// Chromium attaches to workers and frames of the whole browser only through "flat" sessions, which Playwright's public
// API does not pass on. The window's panel and lock use the same inner objects of the pinned version.
async function attachTargets(connection, state) {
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
    const rules = state.apply(target).then(() => state.targets.add(target));
    rules.catch(() => undefined);
    if (!waitingForDebugger) await closeOpened(target, state.network).catch(() => undefined);
    const page = targetInfo.type === 'page' || targetInfo.type === 'iframe';
    const rest = [
      // The frames of the same site share the target of their page, so the script runs in every document it has now.
      page ? target.send('Page.addScriptToEvaluateOnNewDocument', { source: withoutDatagrams + withoutTabs, runImmediately: true })
        : target.send('Runtime.evaluate', { expression: withoutDatagrams }),
      // Frames of another site and the workers of a page are targets of their own.
      target.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }),
      target.send('Runtime.runIfWaitingForDebugger'),
    ];
    await Promise.allSettled([rules, ...rest]);
    // Pages of Chromium's own interface have no network of their own to close, and a page may close meanwhile.
    if (page && sessions.has(sessionId)) await rules;
  };
  const { sessionId } = await connection.rootSession.send('Target.attachToBrowserTarget');
  const targets = events(() => browser);
  const browser = connection.rootSession.createChildSession(sessionId, (method, params) => {
    if (method !== 'Fetch.requestPaused') return targets(method, params);
    const { requestId, request } = params;
    void (allowsAddress(state.network, request.url) ? browser.send('Fetch.continueRequest', { requestId })
      : browser.send('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' })).catch(() => undefined);
  });
  try {
    // Chromium holds a new window, but not its first request: that leaves as soon as the opener asks for it, and the rules of
    // the window are late whenever this process is busy. So a document of any window waits here, before there is a window.
    await browser.send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document' }] });
    await browser.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
      filter: [{ type: 'browser', exclude: true }, { type: 'tab', exclude: true }, {}] });
    await Promise.all(opened);
  } catch (error) {
    await browser.detach().catch(() => undefined);
    throw error;
  }
}
