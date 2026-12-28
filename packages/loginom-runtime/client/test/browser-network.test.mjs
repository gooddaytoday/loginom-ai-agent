import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createSocket} from 'node:dgram';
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

test('the Internet closes nothing but the services of Chromium itself', () => {
  const [direct, rules, ...rest] = browserNetworkArguments(undefined);
  assert.equal(direct, '--no-proxy-server');
  assert.deepEqual(rest, []);
  // Only names of Chromium's own services are closed: no Loginom, sign-in server or page of the Internet.
  for (const rule of rules.replace('--host-resolver-rules=', '').split(' , '))
    assert.match(rule, /^MAP [a-z*.-]+\.(?:google|googleapis|gvt1)\.com ~NOTFOUND$/);
  assert.ok(!rules.includes('MAP *.google.com') && !rules.includes('MAP * '));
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

test('no profile asks a public name server, follows hints or offers a WebRTC route', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'browser-network-'));
  try {
    await prepareBrowserProfile(profile);
    const preferences = JSON.parse(await readFile(join(profile, 'Default', 'Preferences'), 'utf8'));
    assert.equal(preferences.webrtc.ip_handling_policy, 'disable_non_proxied_udp');
    assert.equal(preferences.alternate_error_pages.enabled, false);
    assert.equal(preferences.net.network_prediction_options, 2);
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
      await prepareBrowserProfile(profile);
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
    // This computer stays open, over IPv6 too. Nobody opens another page: the person only needs the one with the work.
    const local = createServer((_, response) =>
      response.writeHead(200, {'content-type': 'text/html', 'access-control-allow-origin': '*'}).end('local'));
    await new Promise(resolve => local.listen(0, '::1', resolve));
    local.unref();
    const loopback = {allowed: [own.origin]};
    assert.equal(allowsAddress(loopback, `http://[::1]:${local.address().port}/`), true);
    await assert.rejects(context.newPage());
    assert.equal(context.pages().length, 1);
    assert.equal((await page.goto(`http://[::1]:${local.address().port}/`)).status(), 200);
    assert.equal((await page.goto(own.origin + '/page')).status(), 200);
    assert.deepEqual(hits.filter(hit => hit.startsWith('foreign')), []);
    local.close(); local.closeAllConnections();
    // The administrator adds the server later.
    await restrictBrowser(context, {allowed: [own.origin, foreign.origin]});
    assert.equal(await page.evaluate(url => fetch(url).then(response => response.status), foreign.origin + '/fetch'), 200);
    await restrictBrowser(context, {allowed: [own.origin]});
    await assert.rejects(page.goto(foreign.origin + '/later'), /ERR_INTERNET_DISCONNECTED/);
  } finally { await context.close(); await rm(profile, {recursive: true, force: true}); await close(); }
});

test('no worker, new window, hint, datagram or open socket of a restricted window gets out', {skip: !executablePath || !address}, async () => {
  const {chromium} = await import('playwright-core');
  const hits = [];
  const worker = `onconnect = event => { const port = event.ports[0];
    port.onmessage = message => fetch(message.data).then(() => port.postMessage('reached'), () => port.postMessage('refused')); };`;
  const start = async name => {
    const server = createServer((request, response) => {
      hits.push(name + request.url);
      const script = request.url.startsWith('/shared.js');
      response.writeHead(200, {'content-type': script ? 'text/javascript' : 'text/html', 'access-control-allow-origin': '*'})
        .end(script ? worker : '<!doctype html>ok');
    });
    server.on('connection', () => hits.push(name + ':connection'));
    server.on('upgrade', (request, socket) => {
      const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.on('data', data => { if ((data[0] & 15) === 1) hits.push(name + ':message'); });
      socket.on('error', () => undefined);
    });
    await new Promise(resolve => server.listen(0, '0.0.0.0', resolve));
    return {origin: `http://${address}:${server.address().port}`, close: () => { server.close(); server.closeAllConnections(); }};
  };
  const own = await start('own'), foreign = await start('foreign');
  const datagrams = createSocket('udp4');
  datagrams.on('message', () => hits.push('foreign:datagram'));
  await new Promise(resolve => datagrams.bind(0, '0.0.0.0', resolve));
  const profile = await mkdtemp(join(tmpdir(), 'browser-network-'));
  await prepareBrowserProfile(profile);
  const context = await chromium.launchPersistentContext(profile, {
    executablePath, chromiumSandbox, headless: true, args: browserNetworkArguments(undefined)});
  try {
    const page = context.pages()[0];
    await page.goto(own.origin + '/page');
    const socket = origin => page.evaluate(url => new Promise(resolve => {
      const opened = new WebSocket(url.replace('http', 'ws') + '/socket');
      opened.onopen = () => resolve(true);
      (globalThis.sockets ??= []).push(opened);
    }), origin);
    await socket(own.origin); await socket(foreign.origin);
    const shared = (url, name) => page.evaluate(([url, name]) => new Promise(resolve => {
      const {port} = globalThis[name] ??= new SharedWorker('/shared.js?' + name);
      port.onmessage = event => resolve(event.data);
      port.postMessage(url);
      setTimeout(resolve, 1500, 'silent');
    }), [url, name]);
    // The Internet: the same requests arrive.
    assert.equal(await shared(foreign.origin + '/shared', 'first'), 'reached');
    await restrictBrowser(context, {allowed: [own.origin]});
    await new Promise(resolve => setTimeout(resolve, 300));
    hits.length = 0;
    assert.equal(await shared(foreign.origin + '/shared', 'first'), 'refused');
    assert.equal(await shared(foreign.origin + '/shared', 'second'), 'silent');
    await page.evaluate(([origin, stun]) => {
      for (const opened of sockets) if (opened.readyState === WebSocket.OPEN) opened.send('work');
      document.head.append(Object.assign(document.createElement('link'), {rel: 'preconnect', href: origin}));
      for (let index = 0; index < 6; index++) open(origin + '/popup', '_blank', index % 2 ? 'noopener' : '');
      open('about:blank')?.location.replace(origin + '/popup-later');
      document.body.insertAdjacentHTML('beforeend', `<a id="link" href="${origin}/popup-link" target="_blank">link</a>
        <a id="plain" href="${origin}/popup-ctrl">plain</a><form action="${origin}/popup-form" target="_blank"><button>send</button></form>`);
      if (globalThis.RTCPeerConnection) {
        const peer = new RTCPeerConnection({iceServers: [{urls: stun}]});
        peer.createDataChannel('x');
        void peer.createOffer().then(offer => peer.setLocalDescription(offer));
      }
    }, [foreign.origin, `stun:${address}:${datagrams.address().port}`]);
    await page.click('#link');
    for (const way of [{modifiers: ['ControlOrMeta']}, {modifiers: ['Shift']}, {button: 'middle'}]) await page.click('#plain', way);
    await page.click('button');
    // The page still hears the keys and its own menu; only the browser's action is gone.
    await page.evaluate(() => { for (const type of ['click', 'contextmenu']) addEventListener(type, event => {
      (globalThis.heard ??= []).push(type + (event.ctrlKey || event.metaKey ? '+key' : '') + ':' + event.defaultPrevented); }); });
    await page.click('body', {modifiers: ['ControlOrMeta'], position: {x: 1, y: 1}});
    await page.click('body', {button: 'right', position: {x: 1, y: 1}});
    assert.deepEqual(await page.evaluate(() => heard), ['click+key:false', 'contextmenu:true']);
    await new Promise(resolve => setTimeout(resolve, 1500));
    assert.deepEqual(hits.filter(hit => hit.startsWith('foreign')), []);
    assert.equal(context.pages().length, 1);
    // Loginom's own socket goes on.
    assert.ok(hits.includes('own:message'));
    assert.deepEqual(await page.evaluate(() => sockets.map(opened => opened.readyState === WebSocket.OPEN)), [true, false]);
    assert.equal(await page.evaluate(() => fetch('/fetch').then(response => response.status)), 200);
  } finally {
    await context.close(); await rm(profile, {recursive: true, force: true});
    own.close(); foreign.close(); datagrams.close();
  }
});

// Finding 118, 27.12.2026: Chromium holds a new window, but not its first request. The rule for the window came in time only while
// the process of the window was quick: under load a request reached a foreign server, one window of several hundred.
test('a new window sends nothing even while its process is too busy to hear of it', {skip: !executablePath || !address}, async () => {
  const {chromium} = await import('playwright-core');
  const {own, foreign, hits, close} = await servers();
  const profile = await mkdtemp(join(tmpdir(), 'browser-network-'));
  await prepareBrowserProfile(profile);
  const context = await chromium.launchPersistentContext(profile, {
    executablePath, chromiumSandbox, headless: true, args: browserNetworkArguments(undefined)});
  try {
    const page = context.pages()[0];
    await page.goto(own.origin + '/page');
    await page.evaluate(() => { globalThis.unsaved = 'work'; });
    await restrictBrowser(context, {allowed: [own.origin]});
    const transport = context._connection.toImpl(context)._browser._connection._transport, receive = transport.onmessage;
    transport.onmessage = message => message.method === 'Target.attachedToTarget' && message.params.targetInfo.type === 'page'
      ? void setTimeout(() => receive(message), 150) : receive(message);
    hits.length = 0;
    for (let round = 0; round < 3; round++) {
      await page.evaluate(([origin, round]) => {
        for (let index = 0; index < 6; index++) open(`${origin}/popup-${round}-${index}`, '_blank', index % 2 ? 'noopener' : '');
        open('about:blank')?.location.replace(`${origin}/later-${round}`);
      }, [foreign.origin, round]);
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    assert.deepEqual(hits.filter(hit => hit.startsWith('foreign')), []);
    assert.equal(context.pages().length, 1);
    // The page with the unsaved work goes on, and so do its own documents.
    assert.equal(await page.evaluate(() => globalThis.unsaved), 'work');
    assert.equal(await page.evaluate(url => new Promise(resolve => {
      const frame = Object.assign(document.createElement('iframe'), {src: url, onload: () => resolve(frame.contentDocument.body.textContent)});
      document.body.append(frame);
    }), own.origin + '/frame'), 'ok');
    assert.equal((await page.goto(own.origin + '/page')).status(), 200);
  } finally { await context.close(); await rm(profile, {recursive: true, force: true}); await close(); }
});

test('a page that did not take the rules fails the restriction, and the next attempt closes it', {skip: !executablePath || !address}, async () => {
  const {chromium} = await import('playwright-core');
  const {own, foreign, hits, close} = await servers();
  const profile = await mkdtemp(join(tmpdir(), 'browser-network-'));
  const context = await chromium.launchPersistentContext(profile, {
    executablePath, chromiumSandbox, headless: true, args: browserNetworkArguments(undefined)});
  // The library's session refuses the rule once, as it does while a page changes its process.
  const {rootSession} = context._connection.toImpl(context)._browser._connection;
  const {send} = rootSession.constructor.prototype;
  let refuse = true;
  try {
    const page = context.pages()[0], other = await context.newPage();
    await page.goto(own.origin + '/page');
    rootSession.constructor.prototype.send = function (method, params) {
      if (refuse && method === 'Network.emulateNetworkConditionsByRule') return Promise.reject(Error('refused'));
      return send.call(this, method, params);
    };
    await assert.rejects(restrictBrowser(context, {allowed: [own.origin]}));
    refuse = false;
    await restrictBrowser(context, {allowed: [own.origin]});
    hits.length = 0;
    assert.equal(await reach(page, foreign.origin), 'refused');
    assert.deepEqual(hits, []);
    // A closed page does not fail a later change of the list.
    await other.close();
    await restrictBrowser(context, {allowed: [own.origin, foreign.origin]});
    assert.equal(await reach(page, foreign.origin), 200);
  } finally {
    rootSession.constructor.prototype.send = send;
    await context.close(); await rm(profile, {recursive: true, force: true}); await close();
  }
});
