import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { createPackageStateReader } from '../lib/package-state.mjs';

function fixture(runtimeId) {
  const origin = 'https://loginom.test';
  const data = { time: 100, modified: false, onRead: () => {}, login: false, avatar: true, blocker: false };
  const visible = { getBoundingClientRect: () => ({ width: 10, height: 10 }) };
  const tab = {};
  const document = {
    contains: (element) => element === tab && data.tabAttached === true,
    querySelectorAll: () => data.blocker ? [visible] : [],
    querySelector: (selector) => selector.endsWith(' input') ? data.login && visible : data.avatar && visible,
  };
  const owned = { PackageFileName: '', Package: {}, HasRunningNodes: () => false };
  const other = { PackageFileName: 'user/other.lgp', Package: {} };
  const packages = [owned, other];
  const session = {
    async SavePackage() {},
    async SavePackageAs() {},
    async IsPackageModified(proxy) {
      assert.equal(proxy, packages[0].Package);
      await data.onRead();
      return data.modified;
    },
  };
  const connection = { Connected: true, UserName: 'user', Session: session };
  const map = {
    FServerConnection: connection,
    PackageNodes: { get Count() { return packages.length; }, Items: i => packages[i] },
  };
  const form = {
    FMapTree: map,
    Items: { Workspace: { getActiveTab: () => ({ Controller: { Node: { data: { node: other } } } }) } },
  };
  const receipt = {
    workflowId: 'workflow', phase: 'verified', request: JSON.stringify({ session: 'chat' }), packageNode: owned, tab,
    openConnection: connection, openServerSession: session,
    stepSession: { connection, nativeSession: session },
  };
  const globals = {
    document, location: { origin }, getComputedStyle: () => ({ visibility: 'visible' }),
    bg: { app: { Version: '7.4.2', Application: { FInstance: { FMainForm: form } } } },
    __loginomDockPreparationV1: { document, id: 'doc', receipts: new Map([['prepare', receipt]]) },
  };
  const metadata = {
    sessionId: 'chat', workspaceReady: true, targetIdentity: { loginom_build: '7.4.2' },
    workspacePreparation: {
      operation_id: 'prepare',
      state: { document_id: 'doc', loginom_account: 'user', workflow_ref: { tab_tid: 'owned' } },
    },
  };
  const tabs = [];
  const page = { url: () => origin, isClosed: () => false, context: () => ({ pages: () => [page, ...tabs] }),
    evaluate: (read, input) => runInNewContext(`(${read})(input)`, { ...globals, input, setTimeout, clearTimeout }) };
  const read = createPackageStateReader(metadata, origin, { now: () => data.time, runtimeId });
  const snapshot = (save, busy, inventory, confirmedLogout) => read(page, save, busy, inventory, confirmedLogout);
  const copySnapshot = (options, busy = false) => read(page, undefined, busy, false, false, options);
  const recordClose = () => {
    globals.__loginomDockCleanupV1 = { document, tab, packageNode: owned, connection, serverSession: session, closed: true };
  };
  const stepRefresh = (tabTid = 'owned', packageNode = owned) => {
    const { phase, request, stepSession } = receipt;
    globals.__loginomDockPreparationV1.receipts.set('refresh', { phase, request, packageNode, stepSession, workflowId: tabTid, stepRefresh: true });
    metadata.workspacePreparation = {
      operation_id: 'refresh',
      state: { ...metadata.workspacePreparation.state, workflow_ref: { tab_tid: tabTid, workflow_id: tabTid } },
    };
  };
  return { snapshot, copySnapshot, data, owned, other, packages, connection, page, tabs, stepRefresh, metadata, recordClose };
}

test('reads the conversation draft even when another package is active', async () => {
  const { snapshot, data } = fixture();
  assert.deepEqual(await snapshot(), {
    open: true, path: null, modified: false, modifiedDetectedAt: null, lastSave: null, staleForSeconds: null, targetId: null,
  });
  data.time = 200;
  data.modified = true;
  assert.deepEqual(await snapshot(), {
    open: true, path: null, modified: true, modifiedDetectedAt: 200, lastSave: null, staleForSeconds: null, targetId: null,
  });
  data.time = 300;
  assert.equal((await snapshot()).modifiedDetectedAt, 200);
  data.modified = false;
  assert.equal((await snapshot()).modifiedDetectedAt, null);
  data.modified = true;
  assert.equal((await snapshot()).modifiedDetectedAt, 300);
});

test('quit inventory does not confuse a closed bound package with an empty Loginom window', async () => {
  const { snapshot, packages, data } = fixture();
  assert.equal((await snapshot()).open, true);
  packages.shift();
  data.modified = true;
  assert.equal((await snapshot()).open, false);
  assert.equal(await snapshot(undefined, false, true), null);
  packages.pop();
  assert.deepEqual(await snapshot(undefined, false, true), { open: false, path: null, modified: null, targetId: null });
});

test('quit inventory requires the prepared node even after a copy read follows its proxy', async () => {
  const { snapshot, copySnapshot, owned, packages, metadata } = fixture('runtime');
  metadata.workspacePreparation.state.workflow_ref.workflow_id = 'workflow';
  owned.PackageFileName = 'user/Sales.lgp';
  assert.equal((await snapshot()).targetId, null);
  packages.pop();
  const options = { openedPackage: { documentID: 'doc', workflowID: 'workflow', path: '/user/Sales.lgp' } };
  const { targetId } = await snapshot(undefined, false, true);
  assert.ok(targetId);
  assert.equal((await snapshot()).targetId, targetId);
  packages[0] = { ...owned, PackageFileName: 'user/Sales-v2.lgp' };
  const replacement = await copySnapshot(options);
  assert.equal(replacement.copy.path, '/user/Sales-v2.lgp');
  assert.equal(replacement.targetId, null);
  assert.equal(await snapshot(undefined, false, true), null);
});

test('quit inventory is unknown while the managed Chromium has another tab', async () => {
  const { snapshot, packages, tabs, data } = fixture();
  packages.pop();
  data.modified = true;
  const alone = await snapshot(undefined, false, true);
  assert.equal(alone.open, true);
  assert.equal(alone.modified, true);
  tabs.push({});
  assert.equal(await snapshot(undefined, false, true), null);
  tabs.pop();
  assert.deepEqual(await snapshot(undefined, false, true), alone);
});

test('quit inventory rechecks the signed-out window after a confirmed Close and Logout', async () => {
  const { snapshot, data, packages, connection, other, tabs, stepRefresh, recordClose } = fixture();
  const inventory = (confirmedLogout = true) => snapshot(undefined, false, true, confirmedLogout);
  packages.length = 0;
  connection.Connected = false;
  Object.assign(data, { login: true, avatar: false });
  assert.equal(await inventory(), null);
  recordClose();
  assert.equal(await inventory(false), null);
  assert.deepEqual(await inventory(), { open: false, path: null, modified: null, targetId: null });
  for (const flag of ['avatar', 'blocker', 'tabAttached']) {
    data[flag] = true;
    assert.equal(await inventory(), null, flag);
    data[flag] = false;
  }
  data.login = false;
  assert.equal(await inventory(), null);
  data.login = true;
  connection.Connected = true;
  assert.equal(await inventory(), null);
  connection.Connected = false;
  packages.push(other);
  assert.equal(await inventory(), null);
  packages.pop();
  tabs.push({});
  assert.equal(await inventory(), null);
  tabs.pop();
  stepRefresh('different', other);
  assert.equal(await inventory(), null);
});

test('quit inventory confirms a closed window only when its context has no pages', async () => {
  const { snapshot, page } = fixture();
  const lastSave = { path: '/user/result.lgp', confirmedAt: 90 };
  const pages = [{}];
  page.isClosed = () => true;
  page.context = () => ({ pages: () => pages });
  assert.equal(await snapshot(lastSave, false, true), null);
  pages.pop();
  assert.deepEqual(await snapshot(lastSave, false, true), {
    open: false, path: null, modified: null, targetId: null,
  });
  assert.deepEqual(await snapshot(lastSave), {
    open: false, path: null, modified: null, modifiedDetectedAt: null, lastSave, staleForSeconds: null, targetId: null,
  });
});

test('a confirmed Save separates edits even when polling misses the clean state', async () => {
  const { snapshot, data, owned } = fixture();
  owned.PackageFileName = 'user/result.lgp';
  data.time = 1000;
  data.modified = true;
  assert.equal((await snapshot()).modifiedDetectedAt, 1000);

  // Loginom saves the clean package before another edit, between RPC polls.
  data.time = 2000;
  data.modified = false;
  const lastSave = { path: '/user/result.lgp', confirmedAt: data.time };
  data.time = 3000;
  data.modified = true;
  assert.deepEqual(await snapshot(lastSave), {
    open: true, path: lastSave.path, modified: true, modifiedDetectedAt: 3000, lastSave, staleForSeconds: null, targetId: null,
  });
  data.time = 4000;
  assert.equal((await snapshot(lastSave)).modifiedDetectedAt, 3000);
});

test('reports confirmed Save independently of current dirty state and package closure', async () => {
  const { snapshot, data, owned, packages } = fixture();
  owned.PackageFileName = 'user\\result.lgp';
  const lastSave = { path: '/user/result.lgp', confirmedAt: 90 };
  assert.deepEqual(await snapshot(lastSave), {
    open: true, path: '/user/result.lgp', modified: false, modifiedDetectedAt: null, lastSave, staleForSeconds: null, targetId: null,
  });
  data.modified = true;
  assert.deepEqual(await snapshot(lastSave), {
    open: true, path: '/user/result.lgp', modified: true, modifiedDetectedAt: 100, lastSave, staleForSeconds: null, targetId: null,
  });
  packages.shift();
  assert.deepEqual(await snapshot(lastSave), {
    open: false, path: null, modified: null, modifiedDetectedAt: null, lastSave, staleForSeconds: null, targetId: null,
  });
});

test('keeps open state when dirty status is unavailable and rejects a changed native session', async () => {
  const { snapshot, data, connection } = fixture();
  data.modified = 'false';
  assert.deepEqual(await snapshot(), {
    open: true, path: null, modified: null, modifiedDetectedAt: null, lastSave: null, staleForSeconds: null, targetId: null,
  });
  data.modified = false;
  data.onRead = () => { connection.Session = {}; };
  const unknown = {
    open: null, path: null, modified: null, modifiedDetectedAt: null, lastSave: null, staleForSeconds: null, targetId: null,
  };
  assert.deepEqual(await snapshot(), unknown);
  assert.deepEqual(await snapshot(undefined, true), unknown);
});

test('keeps the dirty timestamp when existing_workflow refreshes the receipt for another workflow tab', async () => {
  const { snapshot, data, owned, stepRefresh } = fixture();
  owned.PackageFileName = 'user/result.lgp';
  data.modified = true;
  const before = await snapshot();
  assert.equal(before.open, true);
  stepRefresh('another-workflow');
  data.time = 200;
  assert.deepEqual(await snapshot(), before);
});

test('returns the last confirmed observation with its age while the runtime is busy', async () => {
  const { snapshot, data, owned, page } = fixture();
  owned.PackageFileName = 'user/result.lgp';
  data.modified = true;
  assert.equal((await snapshot(undefined, true)).open, null);
  const confirmed = await snapshot();
  const evaluate = page.evaluate;
  page.evaluate = () => assert.fail('busy snapshot must not read the page');
  const lastSave = { path: '/user/result.lgp', confirmedAt: 150 };
  data.time = 200;
  assert.deepEqual(await snapshot(lastSave, true), { ...confirmed, lastSave, staleForSeconds: 0 });
  data.time = 2650;
  assert.deepEqual(await snapshot(lastSave, true), { ...confirmed, lastSave, staleForSeconds: 2 });
  page.evaluate = evaluate;
  data.modified = false;
  assert.deepEqual(await snapshot(lastSave), {
    ...confirmed, modified: false, modifiedDetectedAt: null, lastSave, staleForSeconds: null,
  });
});

test('a busy snapshot is unknown until the current preparation has been observed', async () => {
  const { snapshot, data, owned, packages, metadata, page, stepRefresh } = fixture();
  owned.PackageFileName = 'user/result.lgp';
  data.modified = true;
  const confirmed = await snapshot();
  const lastSave = { path: confirmed.path, confirmedAt: 150 };
  const unknown = {
    open: null, path: null, modified: null, modifiedDetectedAt: null, lastSave, staleForSeconds: null, targetId: null,
  };
  const evaluate = page.evaluate;
  page.evaluate = () => assert.fail('busy snapshot must not read the page');
  metadata.workspaceReady = false;
  assert.deepEqual(await snapshot(lastSave, true), unknown);
  metadata.workspaceReady = true;
  packages[0] = { PackageFileName: 'user/new.lgp', Package: {} };
  stepRefresh('another-workflow', packages[0]);
  assert.deepEqual(await snapshot(lastSave, true), unknown);

  page.evaluate = evaluate;
  data.modified = false;
  const fresh = { ...unknown, open: true, path: '/user/new.lgp', modified: false };
  assert.deepEqual(await snapshot(lastSave), fresh);
  data.time = 2300;
  assert.deepEqual(await snapshot(lastSave, true), { ...fresh, staleForSeconds: 2 });
});

test('an incomplete read preserves the last confirmed dirty state and its age', async () => {
  const { snapshot, data, owned } = fixture();
  owned.PackageFileName = 'user/result.lgp';
  data.modified = true;
  const confirmed = await snapshot();
  const lastSave = { path: '/user/result.lgp', confirmedAt: 1500 };
  data.time = 1600;
  data.modified = undefined;
  assert.deepEqual(await snapshot(lastSave), { ...confirmed, lastSave, staleForSeconds: 1 });
  data.time = 2650;
  assert.deepEqual(await snapshot(), { ...confirmed, staleForSeconds: 2 });
  assert.deepEqual(await snapshot(undefined, true), { ...confirmed, staleForSeconds: 2 });
  data.modified = false;
  const clean = await snapshot();
  assert.equal(clean.modified, false);
  assert.equal(clean.modifiedDetectedAt, null);
  assert.equal(clean.staleForSeconds, null);
  data.time = 4000;
  data.modified = undefined;
  assert.deepEqual(await snapshot(), { ...clean, staleForSeconds: 1 });
  owned.PackageFileName = 'user/another.lgp';
  assert.deepEqual(await snapshot(), { ...clean, path: '/user/another.lgp', modified: null });
});

test('does not attach an old dirty confirmation to a different pathless draft', async () => {
  const { snapshot, data, owned, packages, stepRefresh } = fixture();
  data.modified = true;
  assert.equal((await snapshot()).modified, true);
  packages[0] = { ...owned, Package: {} };
  stepRefresh('another-workflow', packages[0]);
  data.modified = undefined;
  assert.deepEqual(await snapshot(), {
    open: true, path: null, modified: null, modifiedDetectedAt: null, lastSave: null, staleForSeconds: null, targetId: null,
  });
});

test('times out a native read without starting another until the native reply settles', async t => {
  const { snapshot, data, stepRefresh } = fixture();
  data.modified = true;
  const confirmed = await snapshot();
  const blocked = Promise.withResolvers();
  let reads = 0;
  data.onRead = () => {
    reads++;
    return blocked.promise;
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  data.time = 3200;
  const first = snapshot();
  t.mock.timers.tick(3000);
  const timedOut = await first;
  stepRefresh('another-workflow');
  data.time = 4500;
  const retry = snapshot();
  t.mock.timers.tick(3000);
  const whilePending = await retry;
  assert.equal(reads, 1);
  assert.deepEqual(timedOut, { ...confirmed, staleForSeconds: 3 });
  assert.deepEqual(whilePending, { ...confirmed, staleForSeconds: 4 });
  assert.deepEqual(await snapshot(undefined, true), whilePending);

  blocked.reject(new Error('Native read failed'));
  await new Promise(resolve => setImmediate(resolve));
  data.onRead = () => { reads++; };
  data.modified = false;
  assert.deepEqual(await snapshot(), { ...confirmed, modified: false, modifiedDetectedAt: null });
  assert.equal(reads, 2);
});

test('times out a stalled evaluation and does not poll again until it settles', async t => {
  const { snapshot, page } = fixture();
  const evaluate = page.evaluate;
  const blocked = Promise.withResolvers();
  let evaluations = 0;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  page.evaluate = () => {
    evaluations++;
    return blocked.promise;
  };
  const unknown = {
    open: null, path: null, modified: null, modifiedDetectedAt: null, lastSave: null, staleForSeconds: null, targetId: null,
  };
  const pending = snapshot();
  t.mock.timers.tick(4000);
  assert.deepEqual(await pending, unknown);
  const retry = snapshot();
  t.mock.timers.tick(4000);
  assert.deepEqual(await retry, unknown);
  assert.equal(evaluations, 1);
  blocked.resolve(null);
  await blocked.promise;
  page.evaluate = evaluate;
  assert.equal((await snapshot()).open, true);
});

test('an outer evaluation timeout retains confirmation only for the same preparation', async t => {
  const { snapshot, data, owned, packages, page, stepRefresh } = fixture();
  owned.PackageFileName = 'user/result.lgp';
  data.modified = true;
  const confirmed = await snapshot();
  const lastSave = { path: confirmed.path, confirmedAt: 150 };
  const evaluate = page.evaluate;
  let blocked = Promise.withResolvers();
  let evaluations = 0;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  page.evaluate = () => {
    evaluations++;
    return blocked.promise;
  };
  data.time = 4300;
  const stalled = snapshot(lastSave);
  t.mock.timers.tick(4000);
  assert.deepEqual(await stalled, { ...confirmed, lastSave, staleForSeconds: 4 });
  data.time = 5300;
  assert.deepEqual(await snapshot(lastSave), { ...confirmed, lastSave, staleForSeconds: 5 });
  assert.equal(evaluations, 1);
  blocked.resolve(null);
  await blocked.promise;

  blocked = Promise.withResolvers();
  const replaced = snapshot(lastSave);
  packages[0] = { PackageFileName: 'user/new.lgp', Package: {} };
  stepRefresh('another-workflow', packages[0]);
  t.mock.timers.tick(4000);
  const unknown = {
    open: null, path: null, modified: null, modifiedDetectedAt: null, lastSave, staleForSeconds: null, targetId: null,
  };
  assert.deepEqual(await replaced, unknown);
  assert.deepEqual(await snapshot(lastSave), unknown);
  assert.equal(evaluations, 2);
  blocked.resolve(null);
  await blocked.promise;
  page.evaluate = evaluate;
  data.modified = false;
  assert.deepEqual(await snapshot(lastSave), { ...unknown, open: true, path: '/user/new.lgp', modified: false });
});

test('busy polling keeps the aged state but cannot copy a path that may have changed', async () => {
  const { copySnapshot, data, owned, packages, metadata } = fixture();
  metadata.workspacePreparation.state.workflow_ref.workflow_id = 'workflow';
  owned.PackageFileName = 'user/Sales.lgp';
  const copyOptions = { openedPackage: { documentID: 'doc', workflowID: 'workflow', path: '/user/Sales.lgp' } };
  data.modified = true;
  assert.equal((await copySnapshot(copyOptions)).copy.path, '/user/Sales.lgp');

  owned.PackageFileName = 'user/Sales-v2.lgp';
  data.time += 2000;
  data.modified = false;
  const busy = await copySnapshot(copyOptions, true);
  assert.equal(busy.modified, true);
  assert.equal(busy.staleForSeconds, 2);
  assert.equal(busy.copy, undefined);

  const fresh = await copySnapshot(copyOptions);
  assert.equal(fresh.copy.path, '/user/Sales-v2.lgp');
  assert.equal(fresh.copy.lastSave, false);
  packages.shift();
  const closed = await copySnapshot(copyOptions);
  assert.equal(closed.copy.path, '/user/Sales-v2.lgp');
  assert.equal(closed.copy.lastSave, true);
});

for (const proof of ['original native node', 'observed replacement node', 'unobserved replacement node', 'missing native proxy'])
test('copy after Save As and closure between polls: '+proof, async () => {
  const { copySnapshot, data, owned, packages, metadata, connection } = fixture();
  metadata.workspacePreparation.state.workflow_ref.workflow_id = 'workflow';
  owned.PackageFileName = 'user/Sales.lgp';
  const options = { save: { document_id: 'doc', workflow_id: 'workflow', path: '/user/Sales.lgp', confirmedAt: 150 } };
  assert.equal((await copySnapshot(options)).copy.path, '/user/Sales.lgp');

  if (proof === 'observed replacement node') {
    packages[0] = { ...owned };
    assert.equal((await copySnapshot(options)).copy.path, '/user/Sales.lgp');
  }
  await connection.Session.SavePackageAs(owned.Package, 'user/Sales-v2.lgp');
  if (proof === 'unobserved replacement node') packages[0] = { ...owned };
  packages[0].PackageFileName = 'user/Sales-v2.lgp';
  if (proof === 'missing native proxy') packages[0].Package = undefined;
  packages.shift();

  for (const time of [2100, 4100]) {
    data.time = time;
    const closed = await copySnapshot(options);
    assert.equal(closed.open, false);
    assert.equal(closed.copy, undefined);
  }
});

test('Save As needs a settled call and the destination visible in an open poll', async () => {
  const { copySnapshot, data, owned, packages, metadata, connection } = fixture();
  metadata.workspacePreparation.state.workflow_ref.workflow_id = 'workflow';
  owned.PackageFileName = 'user/Sales.lgp';
  const options = { openedPackage: { documentID: 'doc', workflowID: 'workflow', path: '/user/Sales.lgp' } };
  const completion = Promise.withResolvers();
  const nativeSession = connection.Session;
  nativeSession.SavePackageAs = function (proxy, filename) {
    assert.equal(this, nativeSession);
    assert.equal(proxy, owned.Package);
    assert.equal(filename, 'user/Sales-v2.lgp');
    return completion.promise;
  };

  assert.equal((await copySnapshot(options)).copy.path, '/user/Sales.lgp');
  const pending = nativeSession.SavePackageAs(owned.Package, 'user/Sales-v2.lgp');
  assert.equal(pending, completion.promise);
  data.time += 2000;
  assert.equal((await copySnapshot(options)).copy, undefined);
  completion.resolve();
  await pending;
  assert.equal((await copySnapshot(options)).copy, undefined);

  packages[0] = { Package: owned.Package, PackageFileName: 'user/Sales-v2.lgp' };
  const confirmed = await copySnapshot(options);
  assert.equal(confirmed.copy.path, '/user/Sales-v2.lgp');
  packages.shift();
  const closed = await copySnapshot(options);
  assert.equal(closed.open, false);
  assert.equal(closed.copy.path, '/user/Sales-v2.lgp');
  assert.equal(closed.copy.lastSave, true);
});

for (const pollAfterSave of [false, true]) {
  test('a same-name Save needs a new open poll before closure: '+pollAfterSave, async () => {
    const { copySnapshot, owned, packages, metadata, connection } = fixture();
    metadata.workspacePreparation.state.workflow_ref.workflow_id = 'workflow';
    owned.PackageFileName = 'user/Sales.lgp';
    const options = { openedPackage: { documentID: 'doc', workflowID: 'workflow', path: '/user/Sales.lgp' } };
    assert.equal((await copySnapshot(options)).copy.path, '/user/Sales.lgp');
    await connection.Session.SavePackage(owned.Package);
    if (pollAfterSave) assert.equal((await copySnapshot(options)).copy.path, '/user/Sales.lgp');
    packages.shift();

    const expected = pollAfterSave ? '/user/Sales.lgp' : undefined;
    assert.equal((await copySnapshot(options)).copy?.path, expected);
    assert.equal((await copySnapshot(options)).copy?.path, expected);
  });
}

test('a session without a native save observer does not authorize copy after closure', async () => {
  const { copySnapshot, owned, packages, metadata, connection } = fixture();
  metadata.workspacePreparation.state.workflow_ref.workflow_id = 'workflow';
  owned.PackageFileName = 'user/Sales.lgp';
  const options = { openedPackage: { documentID: 'doc', workflowID: 'workflow', path: '/user/Sales.lgp' } };
  Object.defineProperty(connection.Session, 'SavePackageAs', { value: connection.Session.SavePackageAs, writable: false, configurable: false });

  assert.equal((await copySnapshot(options)).copy.path, '/user/Sales.lgp');
  packages.shift();
  const closed = await copySnapshot(options);
  assert.equal(closed.open, false);
  assert.equal(closed.copy, undefined);
});

for (const transition of ['close', 'rename', 'reopen', 'unverified replacement', 'close during read of the new path',
  'close after renaming during the read', 'close after renaming without native proof'])
test('copy after a package transition during native state read: '+transition, async () => {
  const { copySnapshot, data, owned, packages, metadata } = fixture();
  metadata.workspacePreparation.state.workflow_ref.workflow_id = 'workflow';
  owned.PackageFileName = 'user/Sales.lgp';
  const options = { openedPackage: { documentID: 'doc', workflowID: 'workflow', path: '/user/Sales.lgp' } };
  data.modified = true;
  assert.equal((await copySnapshot(options)).copy.path, '/user/Sales.lgp');

  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  data.onRead = () => { entered.resolve(); return release.promise; };
  if (transition === 'close during read of the new path')
    packages[0] = { PackageFileName: 'user/Sales-v2.lgp', Package: owned.Package };
  const reading = copySnapshot(options);
  await entered.promise;
  if (transition.startsWith('close after renaming')) {
    owned.PackageFileName = 'user/Sales-v2.lgp';
    if (transition.endsWith('without native proof')) owned.Package = undefined;
  }
  if (transition.startsWith('close')) packages.shift();
  else if (transition === 'rename') owned.PackageFileName = 'user/Sales-v2.lgp';
  else packages[0] = { PackageFileName: 'user/Sales-v2.lgp', Package: transition === 'reopen' ? owned.Package : {} };
  release.resolve();
  const changed = await reading;
  assert.equal(changed.modified, null);
  if (!transition.startsWith('close')) packages.shift();

  const closed = await copySnapshot(options);
  if (transition === 'unverified replacement') {
    assert.equal(changed.copy, undefined);
    assert.equal(closed.open, null);
    assert.equal(closed.copy, undefined);
  } else if (transition.startsWith('close after renaming')) {
    assert.equal(changed.open, false);
    assert.equal(changed.copy, undefined);
    assert.equal(closed.open, false);
    assert.equal(closed.copy, undefined);
  } else {
    const path = transition === 'close' ? '/user/Sales.lgp' : '/user/Sales-v2.lgp';
    assert.equal(changed.copy.path, path);
    assert.equal(closed.open, false);
    assert.equal(closed.copy.path, path);
    assert.equal(closed.copy.lastSave, true);
  }
});

for (const proof of ['native package proxy', 'verified preparation', 'unverified replacement'])
test('Save As with a new native package node uses '+proof, async () => {
  const { copySnapshot, data, owned, packages, metadata, stepRefresh } = fixture();
  metadata.workspacePreparation.state.workflow_ref.workflow_id = 'workflow';
  owned.PackageFileName = 'user/Sales.lgp';
  const options = { openedPackage: { documentID: 'doc', workflowID: 'workflow', path: '/user/Sales.lgp' } };
  data.modified = true;
  assert.equal((await copySnapshot(options)).copy.path, '/user/Sales.lgp');

  const proxy = proof === 'native package proxy' ? owned.Package : {};
  packages[0] = { PackageFileName: 'user/Sales-v2.lgp', Package: proxy };
  data.time += 2000;
  data.modified = false;
  const busy = await copySnapshot(options, true);
  assert.equal(busy.staleForSeconds, 2);
  assert.equal(busy.copy, undefined);

  if (proof === 'verified preparation') stepRefresh('workflow', packages[0]);
  const fresh = await copySnapshot(options);
  if (proof === 'unverified replacement') {
    assert.equal(fresh.open, null);
    assert.equal(fresh.copy, undefined);
    packages.shift();
    assert.equal((await copySnapshot(options)).copy, undefined);
  } else {
    assert.equal(fresh.open, true);
    assert.equal(fresh.copy.path, '/user/Sales-v2.lgp');
    assert.equal(fresh.copy.lastSave, false);
    packages.shift();
    const closed = await copySnapshot(options);
    assert.equal(closed.open, false);
    assert.equal(closed.copy.path, '/user/Sales-v2.lgp');
  }
});
