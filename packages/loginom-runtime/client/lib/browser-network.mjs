// The network of every Loginom browser. `network` is `undefined` on the Internet; in the closed contour it is
// `{allowed}`: the origins the Host let this launch open, Loginom's own among them. The traffic is direct in both modes.

const loopback = ['MAP localhost localhost', 'MAP 127.0.0.1 127.0.0.1', 'MAP ::1 [::1]'];

/**
 * Chromium's own command line closes the contour: the resolver answers for the allowed servers and this computer, so a
 * page, a worker, a prefetch and the browser's background requests all end before DNS. A rule per host and port also
 * closes the other ports of an allowed server; `EXCLUDE host` would leave them open.
 */
export function browserNetworkArguments(network) {
  if (!network) return ['--no-proxy-server'];
  const servers = network.allowed.flatMap(origin => {
    const url = URL.parse(origin);
    // A comma, a space or a mask in the name would change the rules themselves.
    if (!url || !/^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])$/i.test(url.hostname)) return [];
    const server = `${url.hostname}:${url.port || (url.protocol === 'https:' ? 443 : 80)}`;
    return [`MAP ${server} ${server}`];
  });
  return ['--no-proxy-server', '--host-resolver-rules=' + [...new Set(servers), ...loopback, 'MAP * ~NOTFOUND'].join(' , ')];
}

/** What the resolver rules do not cover: Chromium asks 8.8.8.8 after a failed name, and WebRTC sends UDP to an IP. */
export function browserNetworkPreferences(preferences, network) {
  if (!network) return preferences;
  return {
    ...preferences,
    alternate_error_pages: { ...preferences.alternate_error_pages, enabled: false },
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

/**
 * Close the contour around a window that is already open: its command line cannot change, and the package in it may hold
 * unsaved work. The window stays until the package is safe; meanwhile Chromium keeps its pages offline for every server
 * but the allowed ones. Playwright's `route` would miss sockets and prefetches of a loaded page and drop its HTTP cache.
 */
export async function restrictBrowser(context, network) {
  const known = restricted.get(context);
  const state = known ?? { network, sessions: new Map() };
  state.network = network;
  const apply = async page => {
    const session = state.sessions.get(page) ?? await context.newCDPSession(page);
    state.sessions.set(page, session);
    await session.send('Network.enable');
    await session.send('Network.emulateNetworkConditionsByRule', { matchedNetworkConditions: offlineRules(state.network) });
  };
  if (!known) {
    restricted.set(context, state);
    context.on('page', page => {
      page.once('close', () => state.sessions.delete(page));
      void apply(page).catch(() => undefined);
    });
  }
  await Promise.all(context.pages().map(apply));
}
