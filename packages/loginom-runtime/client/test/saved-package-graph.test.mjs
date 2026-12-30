import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {createHash, webcrypto} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {verifyColdPackageFile} from '../../../../scripts/node-acceptance/cold-reader-policy.mjs';
import {TextReader, Uint8ArrayWriter, ZipWriter} from '@zip.js/zip.js';
import {chromium} from 'playwright';
import {chromiumSandbox} from './support/chromium-fixture.mjs';
import {compareSavedPackageGraph, makeSavedPackageGraphCode, makeSavedPackageReleaseCode, nativeSaveVersionReaderCode, parseSavedPackageBytes, parseSavedPackageRead, readSavedPackageFacts, readSaveGraph, savedGraphMessage, savedNodeSettings} from '../lib/saved-package-graph.mjs';
import {pageSha256Script} from '../lib/page-sha256.mjs';
import {readPackageState} from '../lib/package-state.mjs';
import {child, items, withSavedPackage} from '../lib/saved-package-reader.mjs';

const moduleId = '27cb94a9-f6e9-35ff-80b7-bc7d01ba6aa7';
const otherModuleId = 'f77fb422-5c66-4a05-8bda-8115d293531c';
const join = '4527f5b0-c77f-4fcc-91be-fccae0406581';
const sortingNode = '4abeb776-ab7c-48ba-ba43-0858d760c9e1';
const extraNode = '39cf4420-a2c9-4455-8868-ea2605be1ae7';
const serviceNode = '6620f9de-e585-39c7-88a9-35255088ebb7';
const output = '4ba0e2c2-69ad-3a32-bbdc-75714efe7a51';
const input = '9dc72a3f-56bf-3bfc-84ec-f979daf4da6b';
const before = {
  workflowPath:[moduleId],
  nodes:[{id:join.toUpperCase(), label:'Слияние'}, {id:sortingNode, label:'Сортировка', sorting:true,
    sortingOrder:{keys:['Region','Revenue'],fields:['Region','Revenue']}}],
  links:[[join, output, sortingNode, input]],
};
const mtime = '2026-11-27T15:00:00.000Z';
const responseFor = value => ({content:[{type:'text',text:`### Result\n${JSON.stringify(value)}\n### Ran Playwright code`}]});
const readResponse = bytes => responseFor({fileExists:true,mtime,size:bytes.length,base64:bytes.toString('base64')});

function captureDiagram(diagram, {submodel, bg={}}={}) {
  class PackageTreeNode {}
  class ModelUnitItemTreeNode {}
  class ModelGenericNodeTreeNode {}
  class WorkFlowTreeNode {}
  const session = {}, nativeSession = {};
  const pack = Object.assign(new PackageTreeNode(), {Package:{$S:session}, HasRunningNodes:() => false});
  const module = Object.assign(new ModelUnitItemTreeNode(), {ParentNode:pack,
    ModelUnitItem:{$S:session, get_Guid:async () => moduleId}});
  const workflow = unit => Object.assign(new WorkFlowTreeNode(), {ParentNode:unit, WorkFlow:{$S:session}});
  module.WorkflowNode = workflow(module);
  let active = module.WorkflowNode;
  if (submodel) {
    const owner = Object.assign(new ModelGenericNodeTreeNode(), {ParentNode:active, FGuid:submodel});
    owner.UnitTreeNode = {ParentNode:owner};
    active = owner.UnitTreeNode.WorkflowNode = workflow(owner.UnitTreeNode);
  }
  const card = {Controller:{Node:{data:{node:active}}, FController:{FDiagram:diagram, FWorkFlow:active.WorkFlow}}};
  const form = {Items:{Workspace:{getActiveTab:() => card}}, FMapTree:{FServerConnection:{Connected:true, Session:nativeSession}}};
  const capture = vm.runInNewContext('('+readSaveGraph.toString()+')', {setTimeout,clearTimeout,TextEncoder,
    bg:{...bg, app:{PackageTreeNode,ModelUnitItemTreeNode,ModelGenericNodeTreeNode,WorkFlowTreeNode,
      Application:{FInstance:{FMainForm:form}}}}});
  return capture(2000);
}

async function fixture({label='Слияние', fixedOrder=true, linked=true, joinId=join, extra=false, service=false,
  inputColumns=['Revenue', 'Region'], inputSync=false}={}) {
  const columns = order => order.map(name => `<Item Name="${name}"/>`).join('');
  const archive = new ZipWriter(new Uint8ArrayWriter(), {useWebWorkers:false});
  await archive.add('Unit_0/Info.xml', new TextReader(`<Info Guid="${moduleId}" Name="Unit1"/>`));
  await archive.add('Unit_0/Unit.xml', new TextReader(`<Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><WorkFlow>
    <Nodes>${joinId ? `<Item Guid="${joinId}" DisplayName="${label}"/>` : ''}<Item Guid="${sortingNode}" DisplayName="Сортировка">
      <Component><InputSockets><Item Name="DataSource"><Socket><DataSource${inputSync ? ' SyncThroughColumns="true"' : ''}><ColumnDefs>${columns(inputColumns)}</ColumnDefs></DataSource></Socket></Item></InputSockets>
      <OutputSockets><Item Name="DataSource"><Socket><DataSource SyncThroughColumns="${!fixedOrder}"><ColumnDefs>${fixedOrder ? columns(['Region', 'Revenue']) : ''}</ColumnDefs></DataSource></Socket></Item></OutputSockets>
      <Engine xsi:type="TBGSortingEngine"><SortingColumns>${columns(['Region', 'Revenue'])}</SortingColumns></Engine></Component>
    </Item>${extra ? `<Item Guid="${extraNode}" DisplayName="Новый узел"/>` : ''}</Nodes><Links>${linked ? `<Item><SourcePort NodeGuid="${joinId}" PortGuid="${output}"/><TargetPort NodeGuid="${sortingNode}" PortGuid="${input}"/></Item>` : ''}</Links>
    ${service ? `<ServiceNodes><Item Guid="${serviceNode}" Name="VariablesNode" DisplayName="Переменные сценария"/></ServiceNodes>` : ''}
    </WorkFlow></Unit>`));
  return readResponse(Buffer.from(await archive.close()));
}

async function compare({graph=before,intendedLabels,...options}={}) {
  const bytes = parseSavedPackageBytes(await fixture(options));
  return {status:'compared', ...await compareSavedPackageGraph({bytes,before:graph,intendedLabels})};
}

test('cold reread verifies the actual native release contract and archive version', async t => {
  const {bytes} = parseSavedPackageRead(await fixture());
  const native = {fileExists:true, mtime, size:bytes.length, base64:bytes.toString('base64')};
  const version = {mtime, size:bytes.length, hash:createHash('sha256').update(bytes).digest('hex')};
  const owner = {token:'fixture-owner'};
  const load = () => import('../lib/saved-package-graph.mjs');
  for (const [state, expected, reason] of [
    ['released', version, null],
    ['released', {...version, mtime:'2026-11-27T15:00:01.000Z'}, 'CASE_PORT_OPENED_FILE_VERSION_CHANGED'],
    ['pending', version, 'CASE_PORT_OPENED_FILE_VERSION_UNKNOWN'],
    ['unavailable', version, 'CASE_PORT_OPENED_FILE_VERSION_UNKNOWN'],
  ]) await t.test(state+' / '+(reason ?? 'verified'), async () => {
    const document = {};
    const read = {document, token:owner.token, released:state==='released'};
    const context = vm.createContext({document, __loginomDockSavedFileReadV1:state==='unavailable'?undefined:read});
    const page = {evaluate:(fn, token) => vm.runInContext('('+fn.toString()+')',context)(token)};
    let calls = 0;
    const execute = async code => ++calls===1 ? native : vm.runInNewContext('('+code+')')(page);
    const proof = await verifyColdPackageFile({load,execute,owner,expected});
    assert.equal(calls,2);
    if (reason===null) assert.deepEqual(proof, {file:version,reason});
    else if (state==='released') assert.deepEqual(proof, {file:version,reason,diagnostic:{stage:'compare',release_state:state}});
    else assert.deepEqual(proof, {reason,diagnostic:{stage:'release',release_state:state}});
  });
});

test('a saved rename follows the node GUID and offers a request, not a mutation', async () => {
  const report = await compare({label:'Левое'});
  assert.deepEqual(report.saved_labels.find(node => node.node_id === join), {node_id:join, label:'Левое'});
  assert.equal(report.changes.length, 1);
  const [change] = report.changes;
  assert.equal(change.kind, 'node_renamed');
  assert.equal(change.repair.label, 'Попросить исправить');
  assert.match(change.repair.prompt, new RegExp(join));
  assert.match(savedGraphMessage(report), /В сохранённом пакете имя узла отличается: «Слияние» → «Левое»/);
});

test('an earlier rename differs from agent intent without attributing it to Save', async () => {
  const graph = {...before, nodes:[{...before.nodes[0], label:'Левое'}, before.nodes[1]]};
  const report = await compare({graph,label:'Левое',intendedLabels:new Map([[join,'Слияние']])});
  assert.equal(report.changes[0].before, 'Слияние');
  assert.equal(report.changes[0].saved, 'Левое');
  assert.match(savedGraphMessage(report), /В сохранённом пакете имя узла отличается: «Слияние» → «Левое»/);
});

test('an extra unlinked GUID is reported as a saved graph difference', async () => {
  const file = parseSavedPackageRead(await fixture({extra:true}));
  const {graphs, evidence} = await readSavedPackageFacts({file,before});
  const report = {status:'compared', ...await compareSavedPackageGraph({bytes:file.bytes,graphs,before})};
  assert.equal(evidence.workflowGuidMatch,false);
  assert.deepEqual(report.changes,[{kind:'node_added',node_id:extraNode}]);
  assert.match(savedGraphMessage(report),/есть узлы, которых не было/);
  assert.doesNotMatch(savedGraphMessage(report),/расхождений нет/);
});

test('saved autosync falls back to input order, exposing a lost custom output order', async () => {
  const report = await compare({fixedOrder:false});
  assert.deepEqual(report.changes, [{kind:'sorting_field_order', node_id:sortingNode, label:'Сортировка',
    before:['Region','Revenue'], saved:['Revenue','Region']}]);
  assert.match(savedGraphMessage(report), /изменился порядок полей/);
});

// i1359: an autosynced input saves only its key definitions; a reopen lists them before the other synchronized columns.
test('saved autosync with partial input definitions compares the complete reopened order', async () => {
  const graph = fields => ({...before, nodes:[before.nodes[0], {...before.nodes[1], sortingOrder:{keys:['Region','Revenue'], fields}}]});
  const partial = {fixedOrder:false, inputSync:true, inputColumns:['Region', 'Revenue']};
  const kept = await compare({graph:graph(['Region','Revenue','Units']), ...partial});
  assert.deepEqual(kept.changes, []);
  assert.deepEqual(kept.unchecked_sorting, []);
  const moved = await compare({graph:graph(['Units','Region','Revenue']), ...partial});
  assert.deepEqual(moved.changes, [{kind:'sorting_field_order', node_id:sortingNode, label:'Сортировка',
    before:['Units','Region','Revenue'], saved:['Region','Revenue','Units']}]);
});

test('Save keeps the place of each node that the diagram shows', async () => {
  const drawn = (id, label, geometry) => {
    const node = {FGuid:id, FIconCls:'', FPorts:[], ...(geometry && {FCell:{geometry}})};
    node.FLabel = {parent:node, FRawValue:label};
    return node;
  };
  const graph = await captureDiagram({FLinks:{FCollection:[]},
    FNodes:{FCollection:[drawn(join, 'Слияние', {x:480, y:120, width:56}), drawn(extraNode, 'Новый узел')]}});
  assert.deepEqual(JSON.parse(JSON.stringify(graph.nodes)), [{id:join, label:'Слияние', sorting:false, x:480, y:120},
    {id:extraNode, label:'Новый узел', sorting:false}]);
});

test('Save compares Sorting against the native order after a manual edit', async () => {
  const session = {}, held = new Set();
  const derivedType = {}, dataSourceType = {};
  const handle = api => {
    const proxy = {...api, $S:session, dispose:async () => { held.delete(proxy); }};
    held.add(proxy);
    return proxy;
  };
  const collection = current => handle({get_Count:async () => current.length,
    getItem:async index => handle({get_Name:async () => current[index]})});
  let liveFields = ['Region','Revenue'], liveKeys = ['Region','Revenue'], autosync = false;
  const node = {FGuid:sortingNode, FIconCls:'bg-vendor-icon-sorting'};
  node.FLabel = {parent:node, FRawValue:'Сортировка'};
  node.data = {$S:session, get_Component:async () => handle({get_Engine:async () => handle({
    QueryInterface:async () => handle({get_SortingColumns:async () => collection(liveKeys)}),
  })})};
  node.FPorts = [{FCollection:[{parent:node,FType:1,FSubType:1,data:{$S:session,get_Socket:async () => handle({
    get_Output:async () => handle({QueryInterface:async type => type === derivedType
      ? handle({get_ColumnDefs:async () => collection(autosync ? [] : liveFields), get_SyncThroughColumns:async () => autosync})
      : handle({get_Columns:async () => collection(liveFields)})}),
  })}}]}];
  const diagram = {FNodes:{FCollection:[node]},FLinks:{FCollection:[]}};
  const snapshot = () => captureDiagram(diagram,
    {bg:{IBGSortingEngine:{},IBGCustomDerivedDataSource:derivedType,IBGDataSource:dataSourceType}});
  const original = await snapshot();
  autosync = true;
  liveFields = ['Revenue','Region'];
  liveKeys = ['Revenue','Region'];
  const edited = await snapshot();
  assert.equal(held.size,0);
  const sortingOnly = {joinId:null,linked:false,fixedOrder:false};
  assert.deepEqual((await compare({graph:original,...sortingOnly})).changes.map(change=>change.kind),['sorting_field_order']);
  const report = await compare({graph:edited,...sortingOnly});
  assert.deepEqual(report.changes.map(change=>[change.kind,Array.from(change.before),change.saved]),
    [['sorting_key_order',['Revenue','Region'],['Region','Revenue']]]);
  assert.deepEqual(report.unchecked_sorting,[]);
});

test('Save evidence compares all native modules, including workflow links inside a submodel', async () => {
  const session = {}, nativeSession = {}, genericType = {};
  const handle = methods => ({$S:session, ...methods});
  const collection = values => handle({get_Count:() => values.length, getItem:index => values[index]});
  const workflow = (nodes, links = []) => handle({get_Nodes:() => collection(nodes), get_Links:() => collection(links),
    get_ServiceNodes:() => collection([]), get_ServiceLinks:() => collection([])});
  const node = (id, label, nested) => handle({get_Guid:() => id, get_DisplayName:() => label,
    get_Component:() => handle({get_Engine:() => handle({QueryInterface:type =>
      nested && type === genericType ? handle({get_Model:() => handle({get_WorkFlow:() => nested})}) : null})})});
  const port = (owner, id) => handle({get_Guid:() => id, get_Parent:() => handle({get_ParentNode:() => owner})});
  const source = node(join, 'Source'), sink = node(sortingNode, 'Sink');
  const link = handle({get_SourcePort:() => port(source, output), get_TargetPort:() => port(sink, input)});
  const unit = (id, name, model) => handle({get_Guid:() => id, get_Name:() => name, get_DisplayName:() => '',
    get_ModelUnit:() => handle({get_WorkFlow:() => model})});
  const firstModule = '1968a95c-4095-46e7-9c2c-f0312e9b8cb5', secondModule = 'f77fb422-5c66-4a05-8bda-8115d293531c';
  const mainFlow = workflow([source]);
  const otherFlow = workflow([node(extraNode, 'Nested', workflow([source, sink], [link]))]);
  const units = [unit(firstModule, 'First', mainFlow), unit(secondModule, 'Second', otherFlow)];
  class PackageTreeNode {}
  const pack = Object.assign(new PackageTreeNode(), {Package:handle({get_ModelUnits:() => collection(units)}),
    HasRunningNodes:() => false});
  const uiNode = {FGuid:join};
  uiNode.FLabel = {parent:uiNode, FRawValue:'Source'};
  const diagram = {FNodes:{FCollection:[uiNode]}, FLinks:{FCollection:[]}};
  const card = {Controller:{Node:{data:{node:{ParentNode:pack}}},FController:{FDiagram:diagram}}};
  const connection = {Connected:true, Session:nativeSession};
  const form = {Items:{Workspace:{getActiveTab:() => card}}, FMapTree:{FServerConnection:connection}};
  const capture = vm.runInNewContext('('+readSaveGraph.toString()+')', {setTimeout,clearTimeout,bg:{IBGModelGenericComponentEngine:genericType,
    app:{PackageTreeNode, Application:{FInstance:{FMainForm:form}}}}});
  const captured = await capture(2000);
  const read = async targetPort => {
    const archive = new ZipWriter(new Uint8ArrayWriter(), {useWebWorkers:false});
    const add = (path, xml) => archive.add(path, new TextReader(xml));
    const graphNode = (id, label, body = '') => `<Item Guid="${id}" DisplayName="${label}">${body}</Item>`;
    await add('Unit_0/Info.xml', `<Info Guid="${firstModule}" Name="First"/>`);
    await add('Unit_1/Info.xml', `<Info Guid="${secondModule}" Name="Second"/>`);
    await add('Unit_0/Unit.xml', `<Unit><WorkFlow><Nodes>${graphNode(join, 'Source')}</Nodes></WorkFlow></Unit>`);
    const internal = `<ModelUnit><WorkFlow><Nodes>${graphNode(join, 'Source')}${graphNode(sortingNode, 'Sink')}</Nodes><Links><Item>
      <SourcePort NodeGuid="${join}" PortGuid="${output}"/><TargetPort NodeGuid="${sortingNode}" PortGuid="${targetPort}"/>
      </Item></Links></WorkFlow></ModelUnit>`;
    await add('Unit_1/Unit.xml', `<Unit><WorkFlow><Nodes>${graphNode(extraNode,'Nested',
      `<Component><Engine>${internal}</Engine></Component>`)}</Nodes></WorkFlow></Unit>`);
    await add('PackageIndex.xml', `<PackageIndex><Units>${['Unit_0','Unit_1'].map(path =>
      `<Item BasePath="${path}"><Unit XMLFile="${path}/Unit.xml"/><Info XMLFile="${path}/Info.xml"/></Item>`).join('')}</Units></PackageIndex>`);
    return {fileExists:true, mtime, bytes:Buffer.from(await archive.close())};
  };
  const matching = await read(input);
  assert.equal((await readSavedPackageFacts({file:matching,before:captured})).packageGraphMatch,true);
  assert.equal((await readSavedPackageFacts({file:await read(output),before:captured})).packageGraphMatch,false);
  connection.Connected = false;
  assert.equal((await readSavedPackageFacts({file:matching,before:await capture(2000)})).packageGraphMatch,false);
});

// Beta 13.12: a REST connection reference feeds the REST through a service link whose source is the
// module-level connection, outside the workflow node lists. Both the native read and the saved file
// carry it; the strict endpoint check rejected every REST package, so its Save kept no version and
// the next overwrite of the agent's own package was refused.
test('Save evidence matches a REST package whose service link starts at a module connection', async () => {
  const session = {}, nativeSession = {}, genericType = {};
  const connection = '6226ed81-3e44-4a1b-9c33-1f0a2b3c4d5e', connectionPort = 'e98be5ba-1111-4222-8333-444455556666';
  const restInput = '66c6387c-7777-4888-9999-aaaabbbbcccc';
  const handle = methods => ({$S:session, ...methods});
  const collection = values => handle({get_Count:() => values.length, getItem:index => values[index]});
  const node = (id, label) => handle({get_Guid:() => id, get_DisplayName:() => label,
    get_Component:() => handle({get_Engine:() => handle({QueryInterface:() => null})})});
  const rest = node(join, 'REST-запрос');
  const port = (owner, id) => handle({get_Guid:() => id, get_Parent:() => handle({get_ParentNode:() => owner})});
  const serviceLink = handle({get_SourcePort:() => port(node(connection, 'Echo'), connectionPort), get_TargetPort:() => port(rest, restInput)});
  const flow = handle({get_Nodes:() => collection([rest]), get_Links:() => collection([]),
    get_ServiceNodes:() => collection([]), get_ServiceLinks:() => collection([serviceLink])});
  const unit = handle({get_Guid:() => moduleId, get_Name:() => 'Unit1', get_DisplayName:() => 'Модуль1',
    get_ModelUnit:() => handle({get_WorkFlow:() => flow})});
  class PackageTreeNode {}
  const pack = Object.assign(new PackageTreeNode(), {Package:handle({get_ModelUnits:() => collection([unit])}), HasRunningNodes:() => false});
  const uiNode = {FGuid:join};
  uiNode.FLabel = {parent:uiNode, FRawValue:'REST-запрос'};
  const card = {Controller:{Node:{data:{node:{ParentNode:pack}}},FController:{FDiagram:{FNodes:{FCollection:[uiNode]}, FLinks:{FCollection:[]}}}}};
  const form = {Items:{Workspace:{getActiveTab:() => card}}, FMapTree:{FServerConnection:{Connected:true, Session:nativeSession}}};
  const capture = vm.runInNewContext('('+readSaveGraph.toString()+')', {setTimeout,clearTimeout,bg:{IBGModelGenericComponentEngine:genericType,
    app:{PackageTreeNode, Application:{FInstance:{FMainForm:form}}}}});
  const captured = await capture(2000);
  assert.equal(captured.modules?.length, 1);
  const read = async source => {
    const archive = new ZipWriter(new Uint8ArrayWriter(), {useWebWorkers:false});
    const add = (path, xml) => archive.add(path, new TextReader(xml));
    await add('Unit_0/Info.xml', `<Info Guid="${moduleId}" Name="Unit1" DisplayName="Модуль1"/>`);
    await add('Unit_0/Unit.xml', `<Unit><WorkFlow><Nodes><Item Guid="${join}" DisplayName="REST-запрос"/></Nodes><ServiceLinks><Item>
      <SourcePort NodeGuid="${source}" PortGuid="${connectionPort}"/><TargetPort NodeGuid="${join}" PortGuid="${restInput}"/>
      </Item></ServiceLinks></WorkFlow></Unit>`);
    await add('PackageIndex.xml', `<PackageIndex><Units><Item BasePath="Unit_0"><Unit XMLFile="Unit_0/Unit.xml"/><Info XMLFile="Unit_0/Info.xml"/></Item></Units></PackageIndex>`);
    return {fileExists:true, mtime, bytes:Buffer.from(await archive.close())};
  };
  assert.equal((await readSavedPackageFacts({file:await read(connection),before:captured})).packageGraphMatch,true);
  assert.equal((await readSavedPackageFacts({file:await read(extraNode),before:captured})).packageGraphMatch,false,
    'another module connection is still a difference');
});

test('missing links are identified by both node and port GUIDs', async () => {
  assert.deepEqual((await compare({linked:false})).changes, [{kind:'link_removed', endpoints:[join,output,sortingNode,input]}]);
});

test('the same labels, links and field order produce no discrepancy', async () => {
  const report = await compare();
  assert.deepEqual(report.changes, []);
  assert.deepEqual(report.unchecked_sorting, []);
  assert.match(savedGraphMessage(report), /расхождений нет/);
});

test('Save recognizes scenario variables serialized only in ServiceNodes', async () => {
  const graph = {...before, nodes:[...before.nodes, {id:serviceNode,label:'Переменные сценария'}]};
  const file = parseSavedPackageRead(await fixture({service:true}));
  const {graphs, evidence} = await readSavedPackageFacts({file,before:graph});
  const report = {status:'compared', ...await compareSavedPackageGraph({graphs,before:graph})};

  assert.deepEqual(report.changes, []);
  assert.match(savedGraphMessage(report), /расхождений нет/);
  assert.equal(evidence.workflowGuidMatch,true);
});

for (const scenario of ['lost last regular node', 'service-only workflow', 'moved to another module', 'moved out of a submodel'])
test('Save readback for '+scenario, async () => {
  const source = await readFile(new URL('../../../../docs/node-development/nodes/variables-datatovar/fixtures/aggregate-source.lgp',
    import.meta.url));
  const {info, original, emptyUnit, emptyWorkflow, regular} = await withSavedPackage(source, 64*1024, async ({xml}) => {
    const unit = await xml('Unit_0/Unit.xml');
    const workflow = child(unit, 'WorkFlow'), nodes = child(workflow, 'Nodes'), [node] = items(nodes);
    const regular = {id:node.getAttribute('Guid'), label:node.getAttribute('DisplayName')};
    const original = unit.toString();
    workflow.removeChild(nodes);
    return {info:(await xml('Unit_0/Info.xml')).toString(), original, emptyUnit:unit.toString(),
      emptyWorkflow:workflow.toString(), regular};
  });
  const service = {id:serviceNode, label:'Переменные сценария'};
  const serviceOnly = scenario === 'service-only workflow', nested = scenario === 'moved out of a submodel';
  const diagramNodes = (serviceOnly ? [service] : [regular, service]).map(({id,label}) => {
    const node = {FGuid:id};
    node.FLabel = {parent:node, FRawValue:label};
    return node;
  });
  const graph = await captureDiagram({FNodes:{FCollection:diagramNodes},FLinks:{FCollection:[]}},
    {submodel:nested ? extraNode : undefined});
  const archive = new ZipWriter(new Uint8ArrayWriter(), {useWebWorkers:false});
  const add = (path, xml) => archive.add(path, new TextReader(xml));
  await add('Unit_0/Info.xml', info);
  const nestedWithNodeOutside = original.replace('</Nodes>',
    `<Item Guid="${extraNode}" Name="Submodel"><Component><Engine><ModelUnit>${emptyWorkflow}</ModelUnit></Engine></Component></Item></Nodes>`);
  await add('Unit_0/Unit.xml', nested ? nestedWithNodeOutside : emptyUnit);
  if (scenario === 'moved to another module' || serviceOnly) {
    await add('Unit_1/Info.xml', `<Info Guid="${otherModuleId}" Name="Unit2"/>`);
    await add('Unit_1/Unit.xml', original);
  }
  const file = parseSavedPackageRead(readResponse(Buffer.from(await archive.close())));
  const {graphs, evidence} = await readSavedPackageFacts({file,before:graph});
  const report = await compareSavedPackageGraph({graphs,before:graph});
  assert.deepEqual(report.saved_labels, [{node_id:service.id, label:service.label}]);
  assert.deepEqual(report.changes, serviceOnly ? [] : [{kind:'node_missing', node_id:regular.id, before:regular.label}]);
  assert.equal(evidence.workflowGuidMatch,serviceOnly);
  if (!serviceOnly) assert.doesNotMatch(savedGraphMessage(report),/расхождений нет/);
});

test('an unverified archive cannot be reported as an unchanged graph', async () => {
  const bytes = Buffer.from('not a package');
  await assert.rejects(compareSavedPackageGraph({bytes,before}));
  assert.deepEqual(await readSavedPackageFacts({file:parseSavedPackageRead(readResponse(bytes)),before}), {fileExists:true});
  assert.match(savedGraphMessage({status:'unavailable'}), /Пакет сохранён, но/);
});

test('a saved module GUID must be unique even when the package index omits a unit', async () => {
  const archive = new ZipWriter(new Uint8ArrayWriter(), {useWebWorkers:false});
  await archive.add('PackageIndex.xml', new TextReader('<PackageIndex><Units><Item BasePath="Unit_0"/></Units></PackageIndex>'));
  const xml = `<Unit><WorkFlow><Nodes><Item Guid="${join}" DisplayName="Слияние"/></Nodes></WorkFlow></Unit>`;
  for (const path of ['Unit_0', 'Unit_1']) {
    await archive.add(path+'/Info.xml', new TextReader(`<Info Guid="${moduleId}" Name="Unit1"/>`));
    await archive.add(path+'/Unit.xml', new TextReader(xml));
  }
  const file = parseSavedPackageRead(readResponse(Buffer.from(await archive.close())));
  const {graphs, evidence} = await readSavedPackageFacts({file,before});
  assert.equal(evidence.workflowGuidMatch,null);
  await assert.rejects(compareSavedPackageGraph({graphs,before}), /Saved workflow identity unavailable/);
});

test('the same package node count can have a different workflow GUID inventory', async () => {
  const {evidence} = await readSavedPackageFacts({file:parseSavedPackageRead(await fixture()),before});
  assert.equal(evidence.kind,'savedFileRead');
  assert.equal(evidence.scope,'package');
  assert.equal(evidence.nodeCount,2);
  assert.equal(evidence.workflowGuidMatch,true);
  const changed = await readSavedPackageFacts({file:parseSavedPackageRead(await fixture({joinId:input})),before});
  assert.equal(changed.evidence.nodeCount,2);
  assert.equal(changed.evidence.workflowGuidMatch,false);
  assert.notEqual(changed.evidence.file.hash,evidence.file.hash);
});

test('the saved settings hashes follow the node GUID across unrelated graph changes', async () => {
  const settings = async options => {
    const {graphs} = await readSavedPackageFacts({file:parseSavedPackageRead(await fixture(options))});
    return savedNodeSettings(graphs);
  };
  const [original] = await settings();
  assert.equal(original.node_id, sortingNode);
  assert.match(original.engine_sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(await settings({label:'Новый заголовок', extra:true, linked:false}), [original]);
  const [changed] = await settings({fixedOrder:false});
  assert.equal(changed.node_id, original.node_id);
  assert.notEqual(changed.component_sha256, original.component_sha256);
});

for (const [method, lazy, plain] of [['SavePackage',false],['SavePackage',true],['SavePackageAs',true],['SavePackageAs',true,true]]) {
  test('native '+method+(lazy?' thenable':' Promise')+(plain?' on a plain http address':'')+' pins the written bytes before its caller can change the stored version', async () => {
    const origin=(plain?'http':'https')+'://loginom.invalid', path='/account/saved.lgp', key='namespace/save';
    const binding={origin,loginom_build:'7.4.2',loginom_account:'account',document_id:'document',session_id:'session'};
    const document={}, original=Buffer.from('amount * 3'), replacement=Buffer.from('amount * 2');
    let file=original, opened=0, locked=false, subscriptions=0;
    const pending=Promise.withResolvers(), proxy={};
    const thenable={then(resolve,reject){
      subscriptions++;
      return pending.promise.then(resolve,reject);
    }};
    const save=() => lazy ? thenable : pending.promise;
    const storage={
      GetFileInfo: name => name===path ? {Size:file.length,Time:new Date(mtime),Attributes:0} : null,
      OpenFile(name, mode, share) {
        assert.deepEqual([name,mode,share],[path,0,3]);
        opened++;
        locked=true;
        const snapshot=file;
        return {Size:snapshot.length, ReadBuffer(bytes) { bytes.set(snapshot); }};
      },
    };
    const session={SavePackage:save,SavePackageAs:save,get_FileStorage:async()=>storage};
    const connection={Connected:true,UserName:'account',Session:session};
    class PackageTreeNode {
      Package=proxy;
      PackageFileName=method==='SavePackage'?path:'/account/previous.lgp';
      HasRunningNodes(){return false;}
    }
    const pack=new PackageTreeNode(), card={Controller:{Node:{data:{node:pack}}}};
    const FMapTree={FServerConnection:connection,PackageNodes:{Count:1,Items:()=>pack}};
    const form={FMapTree,FReconnecting:false,Items:{Workspace:{getActiveTab:()=>card}}};
    const preparation={document,id:'document',receipts:new Map([['prepare',{
      phase:'verified',workflowId:'workflow',packageNode:pack,request:'{"session":"session"}',
      stepSession:{connection,nativeSession:session},
    }]]),saveConnectionGuard:{key:'session/'+key,readSession:session}};
    const context=vm.createContext({document,location:{origin},Date,crypto:plain?{}:webcrypto,setTimeout,clearTimeout,
      bg:{app:{Version:'7.4.2',PackageTreeNode,Application:{FInstance:{FMainForm:form}}},
        TBGFileOpenMode:{fomRead:0},TBGShareFileMode:{sfmShareDenyWrite:3},TBGFileInfoAttributes:{fiaReadOnly:2,fiaHidden:4}},
      __loginomDockPreparationV1:preparation,
      ReleaseObject:async value=>{if(value.ReadBuffer) locked=false;},
    });
    vm.runInContext(pageSha256Script(origin+'/app/'),context);
    const install=vm.runInContext('('+readPackageState.toString()+')',context);
    await install({origin,build:'7.4.2',documentId:'document',operationId:'prepare',account:'account',
      sessionId:'session',trackCopyPath:true,observeSavesOnly:true});
    const watch=vm.runInContext(nativeSaveVersionReaderCode(),context);
    const options={binding,path,key,operationId:'save',deadline:Date.now()+5000};
    assert.equal((await watch({...options,command:'arm'}))?.armed,true);
    const captured=watch({...options,command:'take'});
    const response=session[method](proxy,path);
    if (!lazy) assert.equal(response,pending.promise);
    assert.equal(opened,0);
    const followingWork=response.then(()=>{
      assert.equal(opened,1,'OpenFile must be sent from native completion');
      file=replacement;
    });
    pending.resolve();
    await followingWork;
    const proof=await captured;
    assert.equal(proof.version.operationId,'save');
    assert.equal(proof.version.path,path);
    assert.equal(proof.version.file.hash,createHash('sha256').update(original).digest('hex'));
    assert.equal(proof.version.file.size,original.length);
    assert.equal(proof.version.file.mtime,mtime);
    assert.equal(proof.pendingRelease,false);
    assert.equal(locked,false);
    assert.equal(subscriptions,lazy?1:0);
  });
}

const noStream = ['missing','listing failed','access unknown'];
for (const [title, scenarios] of [
  ['saved-file read releases the file for the next Save and closes only its own Files tab',
    ['success','owner check failed','read failed','return failed','read stalled','open stalled',
      'release stalled','reload stalled','existing',...noStream]],
  ['historical step reads from a manually opened tab of the same package and restores it',
    ['manual tab','dirty before read','dirty during read','different package','different session']],
  ['confirmed Save verifies a native package through session storage',
    ['files toolbar unavailable','open refused','version changed','size changed','attributes changed','stream size mismatch','dirty check stalled']],
  ['a quiet diagram read leaves the window alone and lets go of the file when it fails',
    ['quiet success','read stalled','open refused','version changed','dirty during read','release stalled','open stalled']],
]) test(title, async () => {
  const origin='https://loginom.invalid', path='/account/saved.lgp', tabTid='fixture-workflow';
  const browser=await chromium.launch({chromiumSandbox, executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER, args:['--no-proxy-server']});
  try {
    const page=await browser.newPage();
    await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:
      '<div data-tid="fixture-workflow" class="x-tab-active">Workflow</div><button data-tid="MF;cntMain;tlbMainToolbar;btnFilestorage">Files</button>'}));
    const token='owned-read';
    const options={origin,path,tabTid,build:'7.4.2',documentId:'doc',sessionId:'session',account:'account',token};
    const execute=Function('return '+makeSavedPackageGraphCode(options))();
    const executeTarget=Function('return '+makeSavedPackageGraphCode({...options,tabTid:undefined,
      target:{preparationId:'current',workflowId:'historical'}}))();
    const executeAfterSave=Function('return '+makeSavedPackageGraphCode({...options,afterSave:true}))();
    const releaseStatus=Function('return '+makeSavedPackageReleaseCode(token))();
    const historical = scenarios.includes('manual tab');
    const confirmedSave = scenarios.includes('files toolbar unavailable');
    const bytes = confirmedSave ? parseSavedPackageBytes(await fixture()) : Buffer.of(42);
    const saved = {fileExists:true,mtime,size:bytes.length,base64:bytes.toString('base64')};
    for (const scenario of scenarios) {
      await page.goto(origin);
      await page.evaluate(({scenario,path,tabTid,bytes})=>{
        const workflow=document.querySelector('[data-tid="'+tabTid+'"]');
        class PackageTreeNode { PackageFileName=path; Package={}; HasRunningNodes(){return false;} }
        const stat={Time:new Date('2026-11-27T15:00:00.000Z'),Size:bytes.length,Attributes:0};
        const changed = {
          'version changed':{Time:new Date('2026-11-27T15:00:01.000Z')},
          'size changed':{Size:bytes.length+1},
          'attributes changed':{Attributes:2},
        }[scenario];
        const lookupMiss=['missing','listing failed','access unknown'].includes(scenario);
        const listing=scenario==='access unknown'?[{FileName:'SAVED.LGP'}]:[];
        class FileStorageForm {
          FFileStorage={GetFileInfo:filename=>filename===path&&!lookupMiss
              ? {...stat,...(readStarted&&changed)} : null,
            async OpenFile(filename, mode, share) {
              if (filename!==path || mode!==0 || share!==3) throw Error('Expected a deny-write read');
              if (scenario==='open refused') throw Error('OpenFile refused');
              if (scenario==='open stalled') await new Promise(resolve=>{finishOpening=resolve;});
              locked=true;
              return stream;
            },
            DirectoryExists:directory=>directory==='/account',
            FileInfoList:{GetFileInfoItemsEx(directory,masks,attributes){
              if(directory!=='/account/'||masks[0]!=='saved.lgp'||attributes!==5)throw Error('Unexpected listing');
              if(scenario==='listing failed')throw Error('Listing refused');
              return listing;
            }}};
        }
        const pack=new PackageTreeNode(), card={Controller:{Node:{data:{node:pack}}},tab:{el:{dom:workflow}}};
        const filesTab=document.createElement('div');
        filesTab.dataset.tid='fixture-files';
        filesTab.innerHTML='Files <button data-ref="closeEl">Close</button>';
        const files={Controller:{FController:new FileStorageForm()},tab:{el:{dom:filesTab}}};
        let active=card, finishOpening, finishRelease, finishDirtyCheck, locked=false, readStarted=false;
        const cards=[card];
        const mount=()=>{if(!cards.includes(files)){cards.push(files);document.body.append(filesTab);}};
        if(scenario==='existing')mount();
        filesTab.querySelector('button').onclick=()=>{cards.splice(cards.indexOf(files),1);filesTab.remove();active=card;};
        workflow.onclick=()=>{if(scenario!=='return failed')active=card;};
        const toolbar=document.querySelector('[data-tid$="btnFilestorage"]');
        toolbar.onclick=()=>{mount();active=files;};
        if(scenario==='files toolbar unavailable')toolbar.disabled=true;
        const stream={
          Size:scenario==='stream size mismatch' ? bytes.length+1 : bytes.length,
          ReadBuffer(chunk) {
            readStarted=true;
            if (scenario==='read failed') throw Error('Read refused');
            if (scenario==='read stalled') return new Promise(()=>{});
            chunk.set(bytes);
          },
        };
        const session={
          get_FileStorage:async()=>files.Controller.FController.FFileStorage,
          IsPackageModified:async proxy=>{
            if(proxy!==pack.Package)throw Error('Incorrect native package');
            if(scenario==='dirty check stalled' && readStarted)
              await new Promise(resolve=>{finishDirtyCheck=resolve;});
            return scenario==='dirty before read'||scenario==='dirty during read'&&readStarted;
          },
        };
        const connection={Connected:true,UserName:'account',Session:session};
        const FMapTree={FServerConnection:connection,PackageNodes:{Count:1,Items:()=>pack}};
        const Workspace={getActiveTab(){
          if(scenario==='owner check failed')throw Error('Owner check refused');
          return active;
        },items:{items:cards}};
        globalThis.bg={app:{Version:'7.4.2',PackageTreeNode,Application:{FInstance:{FMainForm:{Items:{Workspace},FMapTree}}}},
          TBGFileOpenMode:{fomRead:0},TBGShareFileMode:{sfmShareDenyWrite:3},
          TBGFileInfoAttributes:{fiaNormalFilesOnly:1,fiaReadOnly:2,fiaHidden:4},
          selectAllAsync:async rows=>accept=>accept(rows),forEach:(rows,accept)=>rows.forEach(accept),filestorage:{}};
        globalThis.ReleaseObject=async(object, immediate)=>{
          if (object!==stream) return;
          if (!immediate) throw Error('Expected immediate file release');
          if (['release stalled','reload stalled'].includes(scenario)) await new Promise(resolve=>{finishRelease=resolve;});
          locked=false;
        };
        const owner={packageNode:pack,request:'{"session":"session"}'};
        globalThis.__loginomDockPreparationV1={document,id:'doc',receipts:new Map([
          ['current',{...owner,phase:'verified',workflowId:'module-b',stepSession:{connection,nativeSession:session}}],
          ['older',{...owner,phase:'superseded',workflowId:'historical',openConnection:connection,
            openServerSession:scenario==='different session'?{}:session,
            packageNode:scenario==='different package'?new PackageTreeNode():pack}],
        ])};
        globalThis.observedTabs=()=>({active:active===card?'workflow':'files',files:cards.includes(files),readStarted});
        globalThis.trySave=()=>locked?'locked':'saved';
        globalThis.finishOpening=()=>{finishOpening();};
        globalThis.finishRelease=()=>{finishRelease();};
        globalThis.dirtyCheckPending=()=>!!finishDirtyCheck;
        globalThis.finishDirtyCheck=()=>finishDirtyCheck?.();
      },{scenario,path,tabTid,bytes:[...bytes]});
      if (scenarios.includes('quiet success')) {
        const executeQuiet = Function('return '+makeSavedPackageGraphCode({...options,tabTid:undefined,
          target:{preparationId:'current',workflowId:'historical'},quiet:true,budgetMs:500}))();
        const started = Date.now();
        if (scenario==='quiet success') assert.deepEqual(await executeQuiet(page),saved);
        else if (scenario==='dirty during read') assert.deepEqual(await executeQuiet(page),{saveRequired:true});
        else await assert.rejects(executeQuiet(page), /timed out|refused|version changed/);
        assert.ok(Date.now()-started < 5000, scenario+' must stay within the bound');
        assert.equal((await page.evaluate(()=>globalThis.observedTabs())).files,false,scenario);
        // Only a native open or release that has not answered keeps the lock, and only until it does.
        if (scenario==='release stalled' || scenario==='open stalled') {
          assert.deepEqual(await releaseStatus(page),{state:'pending'},scenario);
          await page.evaluate(scenario=>scenario==='open stalled'?globalThis.finishOpening():globalThis.finishRelease(),scenario);
          await page.waitForFunction(()=>globalThis.__loginomDockSavedFileReadV1.released===true,null,{timeout:2000});
        }
        assert.deepEqual(await releaseStatus(page),{state:'released'},scenario);
        assert.equal(await page.evaluate(()=>globalThis.trySave()),'saved',scenario);
        continue;
      }
      if (confirmedSave) {
        if (scenario==='files toolbar unavailable') {
          const result = await executeAfterSave(page);
          assert.deepEqual(result, saved);
          const file = parseSavedPackageRead(responseFor(result));
          const {evidence} = await readSavedPackageFacts({file,before});
          assert.equal(evidence.kind, 'savedFileRead');
          assert.equal(evidence.file.hash, createHash('sha256').update(bytes).digest('hex'));
          assert.equal(evidence.workflowGuidMatch, true);
          assert.deepEqual(await page.evaluate(()=>globalThis.observedTabs()),{active:'workflow',files:false,readStarted:true});
        } else if (scenario==='dirty check stalled') {
          const reading = executeAfterSave(page);
          let concurrentWrite;
          try {
            await page.waitForFunction(()=>globalThis.dirtyCheckPending(), null, {timeout:2000});
            concurrentWrite = await page.evaluate(()=>globalThis.trySave());
          } finally {
            await page.evaluate(()=>globalThis.finishDirtyCheck());
            assert.deepEqual(await reading,saved);
          }
          assert.equal(concurrentWrite,'saved');
        } else {
          await assert.rejects(executeAfterSave(page), scenario==='open refused'
            ? /OpenFile refused/ : /Saved package (version|stream size)/);
        }
        assert.deepEqual(await releaseStatus(page),{state:'released'},scenario);
        assert.equal(await page.evaluate(()=>globalThis.trySave()),'saved',scenario);
        continue;
      }
      if (historical) {
        if (scenario.startsWith('different')) await assert.rejects(executeTarget(page), /Saved package owner changed/);
        else if (scenario.startsWith('dirty')) {
          const result = await executeTarget(page);
          assert.deepEqual(result, {saveRequired:true});
          assert.throws(() => parseSavedPackageBytes({content:[{type:'text',text:JSON.stringify(result)}]}),
            {code:'PACKAGE_SCHEMA_SAVE_REQUIRED'});
        } else assert.deepEqual(await executeTarget(page), saved);
        assert.deepEqual(await releaseStatus(page),{state:'released'},scenario);
        assert.deepEqual(await page.evaluate(()=>globalThis.observedTabs()),{
          active:'workflow',files:false,readStarted:scenario==='manual tab'||scenario==='dirty during read',
        },scenario);
        continue;
      }
      if (scenario.endsWith('failed') || scenario.endsWith('stalled')) await assert.rejects(execute(page), /Owner check refused|Read refused|Listing refused|Timeout|timed out/);
      else if(noStream.includes(scenario)) assert.deepEqual(await execute(page), {fileExists:scenario==='missing'?false:null});
      else assert.deepEqual(await execute(page), saved);
      const unsettled = ['open stalled','release stalled','reload stalled'].includes(scenario);
      assert.deepEqual(await releaseStatus(page),{state:unsettled?'pending':'released'},scenario);
      if (scenario==='reload stalled') {
        await page.goto(origin);
        assert.deepEqual(await releaseStatus(page),{state:'unavailable'});
        continue;
      }
      if(scenario==='open stalled')await page.evaluate(()=>globalThis.finishOpening());
      if(scenario==='release stalled'){
        assert.equal(await page.evaluate(()=>globalThis.trySave()),'locked',scenario);
        await page.evaluate(()=>globalThis.finishRelease());
      }
      assert.deepEqual(await releaseStatus(page),{state:'released'},scenario);
      assert.equal(await page.evaluate(()=>globalThis.trySave()),'saved',scenario);
      assert.deepEqual(await page.evaluate(()=>globalThis.observedTabs()),{active:'workflow',files:scenario==='existing',
        readStarted:!['open stalled','owner check failed',...noStream].includes(scenario)},scenario);
    }
  } finally { await browser.close(); }
});
