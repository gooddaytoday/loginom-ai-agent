import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {networkInterfaces, tmpdir} from 'node:os';
import {join} from 'node:path';
import {allowsAddress, browserNetworkArguments, restrictBrowser} from '../lib/browser-network.mjs';
import {prepareBrowserProfile} from '../lib/browser-launch.mjs';
import {loginBrowser} from '../../src/connection-check.mjs';
import {chromiumSandbox} from './support/chromium-fixture.mjs';

const executablePath = process.env.LOGINOM_DOCK_TEST_BROWSER;
// Loopback is always open, so foreign addresses are tried on the machine's own external address.
const address = Object.values(networkInterfaces()).flat().find(item => item?.family === 'IPv4' && !item.internal)?.address;

test('the Internet leaves only the direct connection', () => {
  assert.deepEqual(browserNetworkArguments(undefined), ['--no-proxy-server']);
});

test('the closed contour names every allowed server with its port and nothing else', () => {
  assert.deepEqual(browserNetworkArguments({allowed: [
    'https://loginom.example', 'http://login.example:8080', 'http://192.0.2.10', 'http://[2001:db8::5]:8083',
  ]}), ['--no-proxy-server', '--host-resolver-rules=' + [
    'MAP loginom.example:443 loginom.example:443', 'MAP login.example:8080 login.example:8080',
    'MAP 192.0.2.10:80 192.0.2.10:80', 'MAP [2001:db8::5]:8083 [2001:db8::5]:8083',
    'MAP localhost localhost', 'MAP 127.0.0.1 127.0.0.1', 'MAP ::1 [::1]', 'MAP * ~NOTFOUND',
  ].join(' , ')]);
});

test('a name that could change the rules opens nothing', () => {
  assert.deepEqual(browserNetworkArguments({allowed: ['http://a,map.example', 'http://*.example', 'not an address']}),
    browserNetworkArguments({allowed: []}));
});

test('an address passes by scheme, host and port', () => {
  const network = {allowed: ['https://loginom.example', 'http://login.example:8080']};
  for (const url of ['https://loginom.example/app', 'wss://loginom.example/ws', 'http://login.example:8080/',
    'http://localhost:9000/', 'ws://127.0.0.1:1/', 'http://[::1]:5/', 'about:blank', 'data:text/plain,x', 'blob:https://a.example/1'])
    assert.equal(allowsAddress(network, url), true, url);
  for (const url of ['http://loginom.example/', 'https://loginom.example:8443/', 'https://sub.loginom.example/',
    'https://loginom.example.evil.example/', 'http://192.0.2.1/', 'file:///etc/hosts', 'nonsense'])
    assert.equal(allowsAddress(network, url), false, url);
  assert.equal(allowsAddress(undefined, 'https://anything.example/'), true);
});

test('the profile of the closed contour asks no public name server and offers no WebRTC route', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'browser-network-'));
  const preferences = async () => JSON.parse(await readFile(join(profile, 'Default', 'Preferences'), 'utf8'));
  try {
    await prepareBrowserProfile(profile);
    assert.equal((await preferences()).webrtc, undefined);
    assert.equal((await preferences()).alternate_error_pages, undefined);
    await prepareBrowserProfile(profile, undefined, {allowed: []});
    assert.equal((await preferences()).webrtc.ip_handling_policy, 'disable_non_proxied_udp');
    assert.equal((await preferences()).alternate_error_pages.enabled, false);
  } finally { await rm(profile, {recursive: true, force: true}); }
});

test('a Loginom address outside the contour is refused before the browser starts', async () => {
  const phases = [];
  await assert.rejects(loginBrowser({
    browserPath: '/absent/chromium', profile: join(tmpdir(), 'absent-profile'), network: {allowed: ['https://loginom.example']},
    candidate: {url: 'https://other.example/app', username: 'analyst', password: ''}, onPhase: async event => { phases.push(event); },
  }), {message: 'LOGINOM_NETWORK_CLOSED'});
  assert.deepEqual(phases, []);
});

async function servers() {
  const hits = [];
  const start = async name => {
    const server = createServer((request, response) => {
      hits.push(name + request.url);
      response.writeHead(200, {'content-type': 'text/html', 'access-control-allow-origin': '*'}).end('<!doctype html>ok');
    });
    server.on('upgrade', (request, socket) => { hits.push(name + request.url); socket.destroy(); });
    await new Promise(resolve => server.listen(0, '0.0.0.0', resolve));
    return {origin: `http://${address}:${server.address().port}`, close: () => new Promise(resolve => {
      server.close(resolve); server.closeAllConnections();
    })};
  };
  const own = await start('own'), foreign = await start('foreign');
  return {own, foreign, hits, close: () => Promise.all([own.close(), foreign.close()])};
}

// Every request here is a page's own: an image, a script request, a socket and a prefetched link.
const reach = (page, origin) => page.evaluate(async origin => {
  const settle = start => new Promise(resolve => { start(resolve); setTimeout(resolve, 3000); });
  await Promise.all([
    settle(done => { const image = new Image(); image.onload = image.onerror = done; image.src = origin + '/image'; }),
    settle(done => { const socket = new WebSocket(origin.replace('http', 'ws') + '/socket'); socket.onopen = socket.onclose = done; }),
    settle(done => { const link = Object.assign(document.createElement('link'), {rel: 'prefetch', href: origin + '/prefetch'});
      link.onload = link.onerror = done; document.head.append(link); }),
  ]);
  return fetch(origin + '/fetch').then(response => response.status, () => 'refused');
}, origin);

test('Chromium itself reaches another port of the server only on the Internet', {skip: !executablePath || !address}, async () => {
  const {chromium} = await import('playwright-core');
  const {own, foreign, hits, close} = await servers();
  try {
    for (const network of [undefined, {allowed: [own.origin]}]) {
      hits.length = 0;
      const profile = await mkdtemp(join(tmpdir(), 'browser-network-'));
      await prepareBrowserProfile(profile, undefined, network);
      const context = await chromium.launchPersistentContext(profile, {
        executablePath, chromiumSandbox, headless: true, args: browserNetworkArguments(network)});
      try {
        const page = context.pages()[0];
        await page.goto(own.origin + '/page');
        const result = await reach(page, foreign.origin);
        assert.equal(result, network ? 'refused' : 200);
        assert.deepEqual(hits.filter(hit => hit.startsWith('foreign')).sort(),
          network ? [] : ['foreign/fetch', 'foreign/image', 'foreign/prefetch', 'foreign/socket']);
        assert.ok(hits.includes('own/page'));
      } finally { await context.close(); await rm(profile, {recursive: true, force: true}); }
    }
  } finally { await close(); }
});

test('a window opened on the Internet stops reaching foreign servers without losing its page', {skip: !executablePath || !address}, async () => {
  const {chromium} = await import('playwright-core');
  const {own, foreign, hits, close} = await servers();
  const profile = await mkdtemp(join(tmpdir(), 'browser-network-'));
  const context = await chromium.launchPersistentContext(profile, {
    executablePath, chromiumSandbox, headless: true, args: browserNetworkArguments(undefined)});
  try {
    const page = context.pages()[0];
    await page.goto(own.origin + '/page');
    await page.evaluate(() => { globalThis.unsaved = 'work'; });
    assert.equal(await reach(page, foreign.origin), 200);
    await restrictBrowser(context, {allowed: [own.origin]});
    hits.length = 0;
    assert.equal(await reach(page, foreign.origin), 'refused');
    assert.deepEqual(hits, []);
    assert.equal(await page.evaluate(() => fetch('/fetch').then(response => response.status)), 200);
    assert.equal(await page.evaluate(() => globalThis.unsaved), 'work');
    // This computer stays open, over IPv6 too, and a page opened later is closed as well.
    const local = createServer((_, response) => response.writeHead(200, {'content-type': 'text/html'}).end('local'));
    await new Promise(resolve => local.listen(0, '::1', resolve));
    local.unref();
    const later = await context.newPage();
    assert.equal((await later.goto(`http://[::1]:${local.address().port}/`)).status(), 200);
    // The rules reach a new page a few milliseconds after it opens.
    await new Promise(resolve => setTimeout(resolve, 300));
    await assert.rejects(later.goto(foreign.origin + '/later'), /ERR_INTERNET_DISCONNECTED/);
    assert.deepEqual(hits.filter(hit => hit.startsWith('foreign')), []);
    local.close(); local.closeAllConnections();
    // The administrator adds the server later.
    await restrictBrowser(context, {allowed: [own.origin, foreign.origin]});
    assert.equal(await page.evaluate(url => fetch(url).then(response => response.status), foreign.origin + '/fetch'), 200);
  } finally { await context.close(); await rm(profile, {recursive: true, force: true}); await close(); }
});
