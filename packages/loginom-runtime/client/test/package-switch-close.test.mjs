import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {makePackageSwitchCloseCode, parsePackageSwitchCloseResult} from '../lib/package-switch-close.mjs';

// Live i1192 and j06 (13.12): a draft and its reopened copy stayed open together, and the
// JavaScript wizard, cleanup and recovery all assume one open package. Before another package
// opens, the previous one closes only when it is provably owned, quiet and unmodified.
const options = {sessionId: 'owned-session', documentId: 'owned-document', account: 'test-2',
  packagePath: '/test-2/packages/first.lgp', loginomUrl: 'http://loginom.invalid/app/', loginomBuild: '7.4.2',
  tabTid: 'own-tab', unsavedDraft: false, timeoutMs: 1000};

function fixture(overrides = {}) {
  const events = [];
  const state = {account: 'test-2', path: options.packagePath, modified: false, running: false, count: 1, tab: true,
    dialog: false, foreignReceipt: false, closeResult: true, closePrompt: false, closeThrows: false, ...overrides};
  const node = {get PackageFileName() { return state.path ? state.path.slice(1) : ''; }, Package: {}, HasRunningNodes: () => state.running};
  const m = {PackageNodes: {get Count() { return state.count; }, Items: () => node}, HasRunningNodes: () => state.running,
    FServerConnection: {get UserName() { return state.account; }, Connected: true,
      Session: {IsPackageModified: async () => { events.push('modified-read'); return state.modified; }}},
    async ClosePackage(target, suppressEvents, processAfterCall) {
      events.push('close'); assert.equal(target, node); assert.equal(suppressEvents, false); assert.equal(processAfterCall, true);
      if (state.closePrompt) { state.dialog = true; return new Promise(() => {}); }
      if (state.closeThrows) throw Error('private upstream failure');
      if (state.closeResult) state.count = 0;
      return state.closeResult;
    }};
  const box = {getBoundingClientRect: () => ({width: 10, height: 10})};
  const tab = {getAttribute: () => 'own-tab'};
  const doc = {querySelectorAll: () => state.dialog ? [box] : [], contains: value => value === tab && state.tab};
  const context = vm.createContext({document: doc, location: {origin: 'http://loginom.invalid'},
    getComputedStyle: () => ({visibility: 'visible'}), bg: {app: {Version: '7.4.2', Application: {FInstance: {FMainForm: {FMapTree: m}}}}},
    ownedNode: node, ownedTab: tab, receiptSession: state.foreignReceipt ? 'foreign-session' : 'owned-session'});
  vm.runInContext(`globalThis.__loginomDockPreparationV1={document,id:'owned-document',receipts:new Map([['prepare',
    {request:JSON.stringify({session:receiptSession}),packageNode:ownedNode,tab:ownedTab,phase:'verified'}]])};`, context);
  if (state.reloaded) vm.runInContext('delete globalThis.__loginomDockPreparationV1;delete bg.app.Application;', context);
  const page = {
    evaluate: async (fn, arg) => vm.runInContext(`(${fn.toString()})(${arg === undefined ? '' : JSON.stringify(arg)})`, context),
    waitForTimeout: async () => {},
  };
  const run = expected => {
    const code = makePackageSwitchCloseCode({...options, ...expected});
    return vm.runInNewContext('(' + code + ')', {Date, Promise, JSON})(page);
  };
  return {events, state, run};
}

test('an owned, quiet, unmodified package closes without logout before another opens', async () => {
  const f = fixture();
  const value = await f.run();
  assert.deepEqual({closed: value.closed, reason: value.reason, effect_possible: value.effect_possible}, {closed: true, reason: null, effect_possible: true});
  assert.deepEqual(f.events, ['modified-read', 'close']);
  assert.equal(f.state.count, 0);
  const parsed = parsePackageSwitchCloseResult({content: [{type: 'text', text: '### Result\n' + JSON.stringify(value)}]}, options);
  assert.equal(parsed.closed, true);
});

test('an unmodified unsaved draft closes the same way', async () => {
  const f = fixture({path: null});
  assert.equal((await f.run({packagePath: null, unsavedDraft: true})).closed, true);
});

for (const [label, overrides, reason] of [
  ['unsaved changes', {modified: true}, 'UNSAVED_CHANGES'],
  ['unknown modified state', {modified: undefined}, 'MODIFIED_STATE_UNKNOWN'],
  ['a second open package', {count: 2}, 'PACKAGE_INVENTORY_CHANGED'],
  ['another session prepared it', {foreignReceipt: true}, 'PACKAGE_OWNER_CHANGED'],
  ['its tab is gone', {tab: false}, 'PACKAGE_OWNER_CHANGED'],
  ['another package path', {path: '/test-2/packages/other.lgp'}, 'PACKAGE_CHANGED'],
  ['running nodes', {running: true}, 'RUNNING_NODES'],
  ['an open dialog', {dialog: true}, 'DIALOG_OPEN'],
  ['another account', {account: 'test-3'}, 'ACCOUNT_CHANGED'],
])
  test('switch close refuses before any gesture: ' + label, async () => {
    const f = fixture(overrides);
    const value = await f.run();
    assert.equal(value.closed, false); assert.equal(value.reason, reason); assert.equal(value.effect_possible, false);
    assert.ok(!f.events.includes('close'));
  });

for (const [label, overrides, reason] of [
  ['a save prompt', {closePrompt: true}, 'CLOSE_PROMPT_SHOWN'],
  ['a native refusal', {closeResult: false}, 'CLOSE_REFUSED'],
  ['a native failure', {closeThrows: true}, 'CLOSE_FAILED'],
])
  test('a dispatched close that does not complete stays uncertain: ' + label, async () => {
    const f = fixture(overrides);
    const value = await f.run();
    assert.equal(value.closed, false); assert.equal(value.reason, reason); assert.equal(value.effect_possible, true);
  });

// Live 24.12: a reload ends the native session, so the package is gone with its page.
for (const [label, overrides] of [['the user closed the package', {count: 0}], ['a reload shows the login page', {reloaded: true}]])
  test('a switch has nothing to close when ' + label, async () => {
    const f = fixture(overrides);
    for (const dryRun of [true, false]) {
      const value = await f.run({dryRun});
      assert.deepEqual([value.closed, value.reason, value.effect_possible], [false, 'NOTHING_OPEN', false]);
    }
    assert.deepEqual(f.events, []);
  });

test('switch close code refuses an inexact identity', () => {
  for (const patch of [{sessionId: ''}, {packagePath: 'relative.lgp'}, {unsavedDraft: true}, {loginomBuild: '7.4.3'}, {loginomUrl: 'http://u:p@loginom.invalid/'}])
    assert.throws(() => makePackageSwitchCloseCode({...options, ...patch}));
});

// Live j08: the agent copy was created before the switch close refused an unsaved draft, which left
// an orphan copy bound to the chat. The copy path checks closability first, without closing.
test('a dry run proves the previous package closable without closing it', async () => {
  const f = fixture();
  const value = await f.run({dryRun: true});
  assert.deepEqual({closed: value.closed, reason: value.reason, effect_possible: value.effect_possible},
    {closed: false, reason: 'WOULD_CLOSE', effect_possible: false});
  assert.deepEqual(f.events, ['modified-read']);
  assert.equal(f.state.count, 1);
  assert.equal(parsePackageSwitchCloseResult({content: [{type: 'text', text: JSON.stringify(value)}]}, options).reason, 'WOULD_CLOSE');
});

test('a dry run reports unsaved changes the same way as the close', async () => {
  const f = fixture({modified: true});
  assert.equal((await f.run({dryRun: true})).reason, 'UNSAVED_CHANGES');
  assert.ok(!f.events.includes('close'));
});
