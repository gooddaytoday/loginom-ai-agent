import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { loginBrowser, loginomAddress, requireLoginAddress } from '../../src/connection-check.mjs';
import {connectionTimelineScript} from '../lib/connection-recovery.mjs';

const loginUrl = 'https://loginom.invalid/app/';

function loginAddressMismatchClass() {
  try {
    requireLoginAddress({ url: () => 'https://other.invalid/' }, new URL(loginUrl));
  } catch (error) {
    assert.equal(error.constructor.name, 'LoginAddressMismatch');
    return error.constructor;
  }
  assert.fail('Expected requireLoginAddress to reject the other origin');
}

function browserFixture(mock, pageUrl = loginUrl) {
  const close = mock.fn(async () => {});
  const context = {
    addInitScript: async () => {},
    pages: () => [{ url: () => pageUrl }],
    close,
  };
  const launchPersistentContext = mock.fn(async () => context);
  const onRetry = mock.fn(async () => {});
  const login = vm.runInNewContext('(' + loginBrowser.toString() + ')', {
    require: () => ({ chromium: { launchPersistentContext } }),
    browserLaunch: () => ({ args: [], viewport: { width: 1280, height: 800 } }),
    mkdir: async () => {},
    browserEnvironment: () => ({}),
    browserLoggingArguments: () => [],
    browserDownloadScript: () => '',
    connectionTimelineScript,
    setTimeout, clearTimeout, performance,
    loginPage: async () => ({ authenticated: true }),
    process: { platform: 'linux', env: {} },
    URL, loginomAddress, requireLoginAddress,
    LoginAddressMismatch: loginAddressMismatchClass(),
  });
  const run = (keepOpen) => login({
    browserPath: '/own/chromium',
    profile: '/own/profile',
    candidate: { url: loginUrl },
    headless: true,
    keepOpen,
    onRetry,
  });
  return { run, launchPersistentContext, close, onRetry };
}

for (const keepOpen of [true, false]) {
  test('browser signal ownership follows keepOpen=' + keepOpen, async ({ mock }) => {
    const { run, launchPersistentContext, close } = browserFixture(mock);
    const result = await run(keepOpen);
    const launched = launchPersistentContext.mock.calls[0].arguments[1];
    for (const key of ['handleSIGINT', 'handleSIGTERM', 'handleSIGHUP']) {
      assert.equal(launched[key], !keepOpen, key);
    }
    assert.equal(close.mock.callCount(), keepOpen ? 0 : 1);
    assert.equal(result.authenticated, true);
  });
}

test('browser closes without retry after a cross-origin redirect', async ({ mock }) => {
  const { run, launchPersistentContext, close, onRetry } = browserFixture(mock, 'https://other.invalid/app/');
  await assert.rejects(run(true), { message: 'LOGINOM_LOGIN_UNAVAILABLE' });
  assert.equal(launchPersistentContext.mock.callCount(), 1);
  assert.equal(onRetry.mock.callCount(), 0);
  assert.equal(close.mock.callCount(), 1);
});
