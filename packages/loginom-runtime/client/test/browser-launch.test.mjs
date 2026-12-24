import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {browserLaunch, chromiumFeatureOptions} from '../lib/browser-launch.mjs';
import {chromiumSandbox} from './support/chromium-fixture.mjs';

test('Linux and Windows use the original Chromium arguments', async () => {
  const args = ['--no-proxy-server', '--disable-features=Example'];
  for (const platform of ['linux', 'win32'])
    assert.deepEqual(await chromiumFeatureOptions(args, platform), {args});
});

test('macOS Chromium receives one disabled-features flag with all Playwright defaults', {
  skip: process.platform === 'win32',
}, async () => {
  const {chromium} = await import('playwright-core');
  const root = await mkdtemp(join(tmpdir(), 'chromium-arguments-'));
  const executablePath = join(root, 'chromium');
  const argv = join(root, 'argv');
  const prefix = '--disable-features=';
  try {
    // Observe the actual argv Playwright passes to its executable.
    await writeFile(executablePath, '#!/bin/sh\nprintf "%s\\n" "$@" > "$CHROMIUM_ARGV"\n', {mode:0o700});
    const launch = async (options) => {
      await assert.rejects(chromium.launch({
        executablePath,
        env: {...process.env, CHROMIUM_ARGV:argv},
        ...options,
      }), /closed/);
      return (await readFile(argv, 'utf8')).trimEnd().split('\n');
    };
    const defaults = (await launch({})).filter(arg => arg.startsWith(prefix));
    assert.equal(defaults.length, 1);
    const defaultFeatures = defaults[0].slice(prefix.length).split(',');
    assert.ok(defaultFeatures.includes('OptimizationHints'));
    assert.ok(defaultFeatures.includes('ThirdPartyStoragePartitioning'));
    const args = await launch(await chromiumFeatureOptions([
      '--no-proxy-server', '--disable-features=Example,OptimizationHints',
    ], 'darwin'));
    assert.ok(args.includes('--no-proxy-server'));
    const merged = args.filter(arg => arg.startsWith(prefix));
    assert.equal(merged.length, 1);
    assert.deepEqual(new Set(merged[0].slice(prefix.length).split(',')),
      new Set([...defaultFeatures, 'Example', 'SystemNotifications']));
  } finally {
    await rm(root, {recursive:true, force:true});
  }
});

test('acceptance viewport is explicit, bounded and headless only',()=>{
 assert.deepEqual(browserLaunch(true,'linux',{LOGINOM_AI_AGENT_ACCEPTANCE_VIEWPORT:'1024x633'}).viewport,{width:1024,height:633});
 assert.deepEqual(browserLaunch(true,'linux',{LOGINOM_AI_AGENT_ACCEPTANCE_VIEWPORT:'1366x633'}).viewport,{width:1366,height:633});
 assert.deepEqual(browserLaunch(true,'linux',{LOGINOM_AI_AGENT_ACCEPTANCE_VIEWPORT:'1366x768'}).viewport,{width:1366,height:768});
 assert.equal(browserLaunch(false,'linux',{LOGINOM_AI_AGENT_ACCEPTANCE_VIEWPORT:'1366x633'}).viewport,null);
 assert.deepEqual(browserLaunch(true,'linux',{LOGINOM_AI_AGENT_ACCEPTANCE_VIEWPORT:'1920x945'}).viewport,{width:1920,height:945});
 assert.deepEqual(browserLaunch(true,'linux',{LOGINOM_AI_AGENT_ACCEPTANCE_VIEWPORT:'1280x800'}).viewport,{width:1280,height:800});
 assert.deepEqual(browserLaunch(true,'linux',{LOGINOM_AI_AGENT_ACCEPTANCE_VIEWPORT:'1280x665'}).viewport,{width:1280,height:665});
 assert.equal(browserLaunch(false,'linux',{LOGINOM_AI_AGENT_ACCEPTANCE_VIEWPORT:'1920x945'}).viewport,null);
 assert.throws(()=>browserLaunch(true,'linux',{LOGINOM_AI_AGENT_ACCEPTANCE_VIEWPORT:'4000x4000'}),/acceptance viewport/);
});

test('browser launch normalizes headed DPI without incompatible viewport emulation', () => {
  assert.deepEqual(browserLaunch(false, 'linux', {}), {
    args:['--start-maximized','--window-size=1280,800','--force-device-scale-factor=1'], viewport:null, windowMode:'maximized',
  });
  // A fixed size overrides maximization, so desktops must not get it (0.3.8–0.3.9 opened 1280×800).
  for (const [platform, env] of [['darwin',{}],['win32',{}],['linux',{XDG_CURRENT_DESKTOP:'GNOME'}],['linux',{DESKTOP_SESSION:'plasma'}],['linux',{WAYLAND_DISPLAY:'wayland-0'}]])
    assert.deepEqual(browserLaunch(false, platform, env), {
      args:['--start-maximized','--force-device-scale-factor=1'], viewport:null, windowMode:'maximized',
    }, platform + ' ' + JSON.stringify(env));
  assert.deepEqual(browserLaunch(true), {args:[],viewport:{width:1280,height:800},windowMode:'headless'});
  browserLaunch(false, 'linux', {}).args.push('--invalid');
  assert.equal(browserLaunch(false, 'linux', {}).args.length,3);
});

test('Desktop launches a normal window in physical bounds and retains device scale 1', () => {
  assert.deepEqual(browserLaunch(false, 'win32', {}, true), {
    args:['--force-device-scale-factor=1'], viewport:null, windowMode:'normal',
  });
  const linux = {XDG_CURRENT_DESKTOP:'GNOME'};
  assert.deepEqual(browserLaunch(false, 'linux', linux, true), {
    args:['--force-device-scale-factor=1'], viewport:null, windowMode:'normal',
  });
  for (const platform of ['win32', 'linux', 'darwin'])
    assert.deepEqual(browserLaunch(false, platform, {}, true, { x: -1200, y: 50, width: 600, height: 900 }), {
      args:['--force-device-scale-factor=1','--window-position=-1200,50','--window-size=600,900'], viewport:null, windowMode:'normal',
    });
  assert.deepEqual(browserLaunch(true, 'win32', {}, true), browserLaunch(true, 'win32', {}));
});

test('a Mac Desktop window without placement (package view, a chat the app gave no bounds) starts maximized', () => {
  assert.deepEqual(browserLaunch(false, 'darwin', {}, true), {
    args:['--start-maximized','--force-device-scale-factor=1'], viewport:null, windowMode:'maximized',
  });
});

test('headed launch keeps the Files refresh control visible without a window manager', {
  skip: !process.env.LOGINOM_DOCK_TEST_BROWSER || process.env.LOGINOM_DOCK_TEST_HEADED !== '1',
  timeout: 30000,
}, async () => {
  const {chromium} = await import('playwright-core');
  const launch = browserLaunch(false, 'linux', {});
  const browser = await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,
    headless:false, chromiumSandbox, args:launch.args});
  try {
    const page = await browser.newPage({viewport:launch.viewport});
    // Loginom's Files toolbar retains its minimum width in a smaller window.
    await page.setContent(`<style>body{margin:0} #files{position:relative;min-width:1240px;height:100px}
      button{position:absolute;right:6px;top:74px;width:22px;height:22px}</style>
      <div id="files"><button data-tid="MF;TF-3;FileStorageForm;btnRefresh">↻</button></div>`);
    const geometry = await page.locator('[data-tid$=";FileStorageForm;btnRefresh"]').evaluate(element => {
      const box = element.getBoundingClientRect(), x = box.x + box.width / 2, y = box.y + box.height / 2;
      return {width:innerWidth, right:box.right, hit:document.elementFromPoint(x,y) === element};
    });
    assert.equal(page.viewportSize(), null, 'headed context retains native window geometry');
    assert.ok(geometry.right <= geometry.width, JSON.stringify(geometry));
    assert.equal(geometry.hit, true, 'refresh has a visible interaction point');
  } finally {
    await browser.close();
  }
});
