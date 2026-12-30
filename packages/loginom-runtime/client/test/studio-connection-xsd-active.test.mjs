import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { readActiveXsdConnection } from '../lib/studio-ops/connection-xsd-browser.mjs';
import { prepareStudioScenario, studioBrowserRuntime } from '../lib/studio-ops/shared-browser.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const firstGuid = 'd0000000-0000-4000-8000-000000000001';
const targetGuid = '{D0000000-0000-4000-8000-000000000002}';
const targetFiles = ['\\schemas\\Beta.xsd', '/schemas/Alpha.xsd'];

function activeXsdFixture() {
  const f = createStudioFixture();
  const module = { ParentNode: f.pkg, FWorkflowNode: f.workflow, FConnectionsNode: { FSubNodes: { FItems: [] } } };
  const list = module.FConnectionsNode;
  f.workflow.ParentNode = module;
  f.controller.FController.FDiagram = {};
  const interfaces = Object.fromEntries([
    'IBGModelConnectionComponentEngine', 'IBGXSDFilesConnection',
    'IBGXSDFilesConnectionConfigurator', 'IBGDerivedFileStorage',
  ].map(name => [name, Symbol(name)]));
  Object.assign(f.globals.bg, interfaces);
  f.globals.safeCast = (value, type) => Promise.resolve(value?.[type] ?? null);
  const gestures = [];
  function addConnection(Guid, XSDFiles, UseBaseFileStorage) {
    const derived = { UseBaseFileStorage };
    const storage = { [interfaces.IBGDerivedFileStorage]: derived };
    const config = { XSDFiles, RootFileStorage: Promise.resolve(storage) };
    const xsd = { Connected: Promise.resolve(true) };
    const connection = { [interfaces.IBGXSDFilesConnection]: xsd, [interfaces.IBGXSDFilesConnectionConfigurator]: config };
    const nativeEngine = { Connection: Promise.resolve(connection) };
    const engine = { [interfaces.IBGModelConnectionComponentEngine]: nativeEngine };
    const node = { Guid: Promise.resolve(Guid), Status: Promise.resolve(4), Component: Promise.resolve({ Engine: engine }) };
    const card = { ParentNode: list, FConnectionNode: node };
    for (const [object, method] of [[connection, 'Connect'], [connection, 'Disconnect'], [connection, 'Execute'],
      [card, 'OpenWizard'], [card, 'Select'], [f.pkg, 'Save'], [f.pkg, 'SaveAs']]) {
      object[method] = () => gestures.push(method);
    }
    Object.defineProperty(config, 'ConnectionPath', { get() { gestures.push('ConnectionPath'); } });
    list.FSubNodes.FItems.push(card);
    return { card, node, nativeEngine, connection, xsd, config, storage, derived };
  }
  const first = addConnection(firstGuid, ['/schemas/Alpha.xsd'], true);
  const target = addConnection(targetGuid, [...targetFiles], false);
  const request = { operation_id: 'observe-xsd', document_id: 'doc-1', workflow_id: 'wf-1' };
  const { browserTask } = prepareStudioScenario(request, f.workspaceContext);
  const task = { ...browserTask, deadline: Date.now() + 30_000 };
  async function read(guid = targetGuid) {
    const result = await runInNewContext(
      `(${readActiveXsdConnection})(${JSON.stringify(task)}, ${studioBrowserRuntime}, ${JSON.stringify(guid)})`,
      f.globals,
    );
    return structuredClone(result);
  }
  return { ...f, module, list, target, first, gestures, addConnection, read };
}

test('reads exact active XSD fields by GUID from the prepared scenario without gestures', async () => {
  const f = activeXsdFixture();
  for (const object of [f.workflow, f.controller, f.pkg, f.module, f.list, f.list.FSubNodes.FItems,
    f.target.card, f.target.node, f.target.connection, f.target.config.XSDFiles, f.target.config, f.target.xsd]) {
    Object.freeze(object);
  }
  assert.deepEqual(await f.read(), {
    connection_id: targetGuid, files: targetFiles, active: true,
    use_base_file_storage_icon: false, identity_confirmed: true,
  });
  assert.deepEqual(await f.read(firstGuid), {
    connection_id: firstGuid, files: ['/schemas/Alpha.xsd'], active: true,
    use_base_file_storage_icon: true, identity_confirmed: true,
  });
  assert.deepEqual(f.gestures, []);
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.deepEqual(f.target.config.XSDFiles, targetFiles);
});

test('withholds XSD fields when the native connection is replaced under the same GUID', async () => {
  const f = activeXsdFixture();
  const { config, nativeEngine, connection } = f.target;
  Object.defineProperty(config, 'XSDFiles', { get() {
    nativeEngine.Connection = Promise.resolve({ ...connection });
    return targetFiles;
  } });
  assert.equal(await f.read(), null);
  assert.deepEqual(f.gestures, []);
});

test('refuses a GUID that identifies two connection cards in the prepared module', async () => {
  for (const duplicate of [targetGuid, targetGuid.slice(1, -1).toLowerCase()]) {
    const f = activeXsdFixture();
    f.addConnection(duplicate, ['/schemas/Other.xsd'], false);
    assert.equal(await f.read(), null);
  }
});

test('withholds XSD fields when the native session is replaced during the read', async () => {
  const f = activeXsdFixture();
  const connection = f.main.FMapTree.FServerConnection;
  Object.defineProperty(f.target.config, 'XSDFiles', { get() {
    // Both sides of the preparation guard can agree on a new session.
    connection.Session = f.prepReceipt.stepSession.nativeSession = {};
    return targetFiles;
  } });
  assert.equal(await f.read(), null);
});

test('withholds fields and the native diagnostic when the XSD source rejects', async () => {
  const f = activeXsdFixture();
  Object.defineProperty(f.target.config, 'XSDFiles', { get() {
    return Promise.reject(Error('Native schema error at /schemas/Private.xsd'));
  } });
  assert.equal(await f.read(), null);
});

test('withholds XSD fields when the native connection stops being active during the read', async () => {
  const f = activeXsdFixture();
  Object.defineProperty(f.target.config, 'XSDFiles', { get() {
    f.target.xsd.Connected = Promise.resolve(false);
    f.target.node.Status = Promise.resolve(2);
    return targetFiles;
  } });
  assert.equal(await f.read(), null);
});

test('refuses XSD fields with invalid native types', async () => {
  for (const files of [undefined, '/schemas/One.xsd', [42], Array(1)]) {
    const f = activeXsdFixture();
    f.target.config.XSDFiles = files;
    assert.equal(await f.read(), null);
  }
  for (const icon of [undefined, 'false', 0]) {
    const f = activeXsdFixture();
    f.target.derived.UseBaseFileStorage = icon;
    assert.equal(await f.read(), null);
  }
});

test('refuses an XSD card outside the exact prepared GUID, module or session', async () => {
  const f = activeXsdFixture();
  assert.equal(await f.read('d0000000-0000-4000-8000-000000000003'), null);
  assert.equal(await f.read(targetGuid.toLowerCase()), null);

  const foreign = activeXsdFixture();
  foreign.target.card.ParentNode = {};
  assert.equal(await foreign.read(), null);

  const moduleMoved = activeXsdFixture();
  moduleMoved.module.ParentNode = {};
  assert.equal(await moduleMoved.read(), null);

  const switched = activeXsdFixture();
  switched.main.FMapTree.FServerConnection.Session = {};
  assert.equal(await switched.read(), null);
});

test('withholds XSD fields if the card inventory changes during the final verification', async () => {
  const f = activeXsdFixture();
  let reads = 0;
  Object.defineProperty(f.target.xsd, 'Connected', { get() {
    if (++reads === 2) f.addConnection(targetGuid, ['/schemas/Other.xsd'], false);
    return Promise.resolve(true);
  } });
  assert.equal(await f.read(), null);
});

test('requires a readable native GUID for every card to confirm uniqueness', async () => {
  const f = activeXsdFixture();
  f.first.node.Guid = Promise.resolve(undefined);
  assert.equal(await f.read(), null);
});

test('refuses active XSD without the native interfaces and storage', async () => {
  for (const name of ['IBGModelConnectionComponentEngine', 'IBGXSDFilesConnection',
    'IBGXSDFilesConnectionConfigurator', 'IBGDerivedFileStorage']) {
    const f = activeXsdFixture();
    delete f.globals.bg[name];
    assert.equal(await f.read(), null);
  }
  const f = activeXsdFixture();
  f.target.config.RootFileStorage = Promise.resolve(null);
  assert.equal(await f.read(), null);
});
