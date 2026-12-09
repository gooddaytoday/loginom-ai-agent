import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema, ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {chromium} from 'playwright';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {createBridge} from '../lib/bridge.mjs';

const origin = 'https://studio.example';
const prefix = 'MF;TF-1';
const packagePath = 'Сервер>Пакеты>Черновик';
const workflowRef = {
  workflow_id: 'workflow', tab_tid: 'workspace-tab', prefix,
  navigation_path: [
    ['Сервер', ''], ['Сервер>Пакеты', 'Пакеты'], [packagePath, 'Черновик'],
    [packagePath+'>Модуль1', 'Модуль1'], [packagePath+'>Модуль1>Сценарий', 'Сценарий'],
  ].map(([path,label]) => ({tid:prefix+';cnrNaviMode;b.s_'+path, label})),
};

function loadDraft({workflowRef, packagePath}) {
  const {prefix,tab_tid,navigation_path} = workflowRef;
  document.body.innerHTML = `
    <button id="tab" class="x-tab-active" data-tid="${tab_tid}">Черновик</button>
    <div id="crumbs">${navigation_path.map(({tid,label},index) =>
      `<button id="crumb${index}" data-tid="${tid}">${label}</button>`).join('')}</div>
    <div id="surface"></div>
    <div id="dialogs"></div>`;
  const surface = document.querySelector('#surface');
  const dialogs = document.querySelector('#dialogs');
  const components = new Map();
  const bind = (id, fields = {}) => {
    const element = document.getElementById(id);
    components.set(id,{el:{dom:element},...fields});
    return element;
  };
  class PackageTreeNode {}
  const pkg = Object.assign(new PackageTreeNode(),{ReadOnly:false});
  const module = {ParentNode:pkg};
  const workflow = {ParentNode:module};
  const variables = {ParentNode:pkg};
  const connection = {Connected:true, Session:{}, UserName:'worker'};
  const controller = {Node:{data:{node:workflow}}};
  window.Ext = {getCmp:id=>components.get(id)};
  window.bg = {app:{Version:'7.4.2',PackageTreeNode,Application:{FInstance:{FMainForm:{
    FMapTree:{FServerConnection:connection},Items:{Workspace:{getActiveTab:()=>({Controller:controller})}},
  }}}}};
  window.__loginomDockPreparationV1 = {id:'doc', document, receipts:new Map([['prepare',{
    phase:'verified', workflowId:workflowRef.workflow_id, tab:document.querySelector('#tab'), packageNode:pkg,
    stepWorkflowNode:workflow, stepSession:{account:'worker',connection,nativeSession:connection.Session},
    request:JSON.stringify({session:'session',intent:'new_draft'}),
  }]])};
  const actions = window.packageVariableActions = {add:0,apply:0,filteredReads:0};
  window.packageVariablesFiltered = false;
  const rows = window.packageRows = [
    {Name:'Keep',DisplayName:'Existing',DataType:4,Value:7,Hidden:false},
    {Name:'Another',DisplayName:'Another',DataType:5,Value:'unchanged',Hidden:false},
  ];
  const render = () => document.querySelector('#grid').replaceChildren(...rows.map(row=>{
    const item = document.createElement('div');
    item.textContent = row.Name;
    return item;
  }));
  function openEditor() {
    actions.add++;
    dialogs.innerHTML = `<div id="editor" role="dialog" data-tid="PackageVariableEditForm">
      <label id="name" data-tid="PackageVariableEditForm;edtName">Имя<input></label>
      <label id="label" data-tid="PackageVariableEditForm;edtDisplayName">Метка<input></label>
      <div id="kind" data-tid="PackageVariableEditForm;cbxDataType">
        <button id="choose" data-tid="PackageVariableEditForm;cbxDataType;trg_picker">Тип</button>
      </div>
      <label id="null" data-tid="PackageVariableEditForm;cbxNullValue">
        NULL<input type="checkbox" checked>
      </label>
      <label id="value" data-tid="PackageVariableEditForm;pgcValue;txt">Значение<input></label>
      <button id="apply" data-tid="PackageVariableEditForm;btnApply">OK</button>
    </div>`;
    let kind = 4;
    const field = id => document.querySelector('#'+id+' input');
    const choices = [{data:{Value:5,DisplayText:'Строковый'}}];
    const choice = document.createElement('button');
    choice.textContent = 'Строковый';
    const picker = document.createElement('div');
    picker.hidden = true;
    picker.append(choice);
    dialogs.append(picker);
    bind('editor');
    for (const id of ['name','label','value']) bind(id,{getValue:()=>field(id).value});
    bind('null',{getValue:()=>field('null').checked});
    bind('kind',{getValue:()=>kind,getStore:()=>({getData:()=>({items:choices})}),
      picker:{el:{dom:picker},getNode:()=>choice,getRecord:()=>choices[0]}});
    bind('choose').onclick = () => { picker.hidden = false; };
    choice.onclick = () => { kind = 5; picker.hidden = true; };
    bind('apply').onclick = () => {
      actions.apply++;
      rows.push({Name:field('name').value,DisplayName:field('label').value,DataType:kind,
        Value:field('null').checked ? null : field('value').value,Hidden:false});
      if (window.changeOtherRow) rows[0].Value = 99;
      dialogs.replaceChildren();
      render();
    };
  }
  bind('crumb2',{_node:{data:{node:pkg}}}).onclick = () => {
    controller.Node.data.node = pkg;
    document.querySelector('#crumb3').remove();
    document.querySelector('#crumb4').remove();
    surface.innerHTML = `<section id="package">
      <button id="variables" data-tid="${prefix};PackageListForm;cntTile;ListView;headercontainer;title_Переменные">Переменные</button>
    </section>`;
    controller.FController = {FView:{el:{dom:document.querySelector('#package')}}};
    document.querySelector('#variables').ondblclick = () => {
      controller.Node.data.node = variables;
      surface.innerHTML = `<section id="vars">
        <button id="add" data-tid="${prefix};PackageVariablesForm;btnAdd">Добавить</button>
        <div id="grid" data-tid="${prefix};PackageVariablesForm;grdPackageVariables"></div>
      </section>`;
      controller.FController = {FView:{el:{dom:document.querySelector('#vars')}}};
      bind('grid',{getStore:()=>({
        isLoading:()=>false,
        isFiltered:()=>{
          if (window.packageVariablesFiltered) actions.filteredReads++;
          return window.packageVariablesFiltered;
        },
        getData:()=>({items:rows.map(data=>({data}))}),getCount:()=>rows.length,getTotalCount:()=>rows.length,
      })});
      bind('add').onclick = openEditor;
      render();
    };
  };
}

const browserTest = {
  timeout: 40_000, skip:!process.env.LOGINOM_DOCK_TEST_BROWSER && 'Pinned Chromium is required',
};

async function openDraft(t) {
  const directory = await mkdtemp(join(tmpdir(),'studio-package-variable-'));
  t.after(() => rm(directory,{recursive:true,force:true}));
  const chromiumProcess = await chromium.launch({
    executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,chromiumSandbox:true,headless:true,
  });
  t.after(() => chromiumProcess.close());
  const page = await chromiumProcess.newPage();
  await page.route(origin+'/app/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));
  await page.goto(origin+'/app/');
  const reset = () => page.evaluate(loadDraft,{workflowRef,packagePath});
  await reset();
  const browser = new Server({name:'studio-fixture',version:'1'},{capabilities:{tools:{}}});
  t.after(() => browser.close());
  browser.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
  browser.setRequestHandler(CallToolRequestSchema,async ({params})=>{
    const value = await Function('return ('+params.arguments.code+')')()(page);
    if (value?.action_key==='package.variable.create_string' && value.operation_id==='lost-after-apply' && value.status==='SUCCEEDED')
      throw Error('Fixture dropped the browser reply after Apply');
    return {content:[{type:'text',text:JSON.stringify(value)}]};
  });
  const [browserTransport,serverTransport] = InMemoryTransport.createLinkedPair();
  await browser.connect(serverTransport);
  const release = JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
  const metadata = {sessionId:'session',workspaceReady:true,workflowRef,client:'test',
    clientRevision:'d'.repeat(64),skillRevision:'a'.repeat(64),targetIdentity:{loginom_build:'7.4.2'},
    workspacePreparation:{operation_id:'prepare',state:{status:'READY',created_draft:true,
      document_id:'doc',loginom_account:'worker',workflow_ref:workflowRef,target:{loginom_build:'7.4.2'},
      package_ref:{path:null,persisted:false,read_only:false}}},
    storageBinding:{origin,session_id:'session',document_id:'doc',loginom_build:'7.4.2',loginom_account:'worker'},
  };
  const bridge = await createBridge({mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,
    loginomUrl:origin+'/app/',stateDir:directory,storageDirectories:{inputs:'/user',packages:'/user',exports:'/user'},
    actionManifestUri:release.actionManifestUri,actionManifestSha256:release.actionManifestSha256},
    {directory,metadata,artifactStore:await createArtifactStore({directory:join(directory,'input')}),save:async()=>{}},
    {browserTransport});
  t.after(() => bridge.close());
  const client = new Client({name:'studio-agent',version:'1'});
  t.after(() => client.close());
  const [agentTransport,bridgeTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([bridge.server.connect(bridgeTransport),client.connect(agentTransport)]);

  return {page,client,bridge,reset,
    readRows:()=>page.evaluate(()=>window.packageRows),
    readActions:()=>page.evaluate(()=>window.packageVariableActions)};
}

const tool = 'dock_package_string_variable_create';
const request = {name:tool,arguments:{operation_id:'create-area-tag',document_id:'doc',name:'AreaTag'}};
const areaTag = {Name:'AreaTag',DisplayName:'AreaTag',DataType:5,Value:null,Hidden:false};

test('VAR-05 handles new requests on the open package variables page', browserTest, async t => {
  const {page,client,reset,readRows,readActions} = await openDraft(t);
  const before = await readRows();
  const exposed = (await client.listTools()).tools.some(entry=>entry.name===tool);
  const reply = await client.callTool(request).catch(error=>({error:error.message}));
  const after = await readRows();
  t.diagnostic(JSON.stringify({exposed,before,after,status:reply.structuredContent?.status,error:reply.error??reply.structuredContent?.error}));
  assert.deepEqual(after, [...before,areaTag]);
  assert.equal(exposed,true);
  assert.equal(reply.structuredContent?.status,'SUCCEEDED');
  assert.deepEqual(await page.locator('#grid > div').allTextContents(),['Keep','Another','AreaTag']);
  assert.equal((await client.callTool(request)).structuredContent.status,'SUCCEEDED');
  assert.deepEqual(await readRows(),after);

  const repeated = await client.callTool({...request,arguments:{...request.arguments,operation_id:'repeat-area-tag'}});
  const afterRepeated = await readRows();
  const next = await client.callTool({...request,arguments:{...request.arguments,operation_id:'create-next-tag',name:'NextTag'}});
  const afterNext = await readRows();
  t.diagnostic(JSON.stringify({repeated:repeated.structuredContent,next:next.structuredContent,afterRepeated,afterNext}));
  assert.equal(repeated.structuredContent?.status,'NOT_APPLIED');
  assert.equal(repeated.structuredContent?.error.code,'PACKAGE_VARIABLE_EXISTS');
  assert.deepEqual(afterRepeated,after);
  assert.equal(next.structuredContent?.status,'SUCCEEDED');
  assert.deepEqual(afterNext,[...after,{Name:'NextTag',DisplayName:'NextTag',DataType:5,Value:null,Hidden:false}]);

  await page.evaluate(() => { window.__loginomDockPreparationV1.id = 'foreign-doc'; });
  const foreignDocument = await client.callTool({...request,arguments:{...request.arguments,operation_id:'foreign-doc',name:'OtherTag'}});
  assert.equal(foreignDocument.structuredContent?.status,'NOT_APPLIED');
  assert.equal(foreignDocument.structuredContent.effect_possible,false);

  await page.evaluate(() => {
    window.__loginomDockPreparationV1.id = 'doc';
    window.Ext.getCmp('crumb2')._node.data.node = {};
  });
  const foreignPackage = await client.callTool({...request,arguments:{...request.arguments,operation_id:'foreign-package',name:'OtherTag'}});
  assert.equal(foreignPackage.structuredContent?.status,'NOT_APPLIED');
  assert.equal(foreignPackage.structuredContent.effect_possible,false);
  assert.deepEqual(await readRows(),afterNext);
  assert.deepEqual(await readActions(),{add:2,apply:2,filteredReads:0});

  await reset();
  await page.evaluate(() => {
    window.packageRows.push({Name:'AreaTag',DisplayName:'Existing tag',DataType:5,Value:'original'});
  });
  const withExisting = await readRows();
  const duplicate = await client.callTool({...request,arguments:{...request.arguments,operation_id:'duplicate'}});
  assert.equal(duplicate.structuredContent?.error.code,'PACKAGE_VARIABLE_EXISTS');
  assert.equal(duplicate.structuredContent.effect_possible,false);
  assert.deepEqual(await readRows(),withExisting);

  await reset();
  await page.evaluate(() => { window.changeOtherRow = true; });
  const changed = await client.callTool({...request,arguments:{...request.arguments,operation_id:'changed',value:'pkg'}});
  assert.equal(changed.structuredContent?.status,'AMBIGUOUS');
  assert.equal(changed.structuredContent.cleanup_complete,false);
  assert.deepEqual((await readRows()).at(-1),{Name:'AreaTag',DisplayName:'AreaTag',DataType:5,Value:'pkg',Hidden:false});
});

test('VAR-05 settles a filtered preflight and recovers a lost Apply reply without replay', browserTest, async t => {
  const {page,client,bridge,readRows,readActions} = await openDraft(t);
  const before = await readRows();
  await page.evaluate(() => { window.packageVariablesFiltered = true; });

  const filtered = await client.callTool(request);
  const refusedActions = await readActions();
  t.diagnostic(JSON.stringify({filtered:filtered.structuredContent,actions:refusedActions,pending:bridge.hasUnsettledWork()}));
  assert.deepEqual(refusedActions,{add:0,apply:0,filteredReads:1});
  assert.deepEqual(await readRows(),before);
  assert.equal(filtered.structuredContent?.status,'NOT_APPLIED');
  assert.equal(filtered.structuredContent.effect_possible,false);
  assert.equal(filtered.structuredContent.cleanup_complete,true);
  assert.equal(bridge.hasUnsettledWork(),false);

  await page.evaluate(() => { window.packageVariablesFiltered = false; });
  const recovered = await client.callTool({...request,arguments:{...request.arguments,operation_id:'after-filter'}});
  assert.equal(recovered.structuredContent?.status,'SUCCEEDED');
  assert.deepEqual(await readRows(),[...before,areaTag]);

  const nextTag = {Name:'NextTag',DisplayName:'NextTag',DataType:5,Value:null,Hidden:false};
  const retry = {...request,arguments:{...request.arguments,operation_id:'lost-after-apply',name:nextTag.Name}};
  const lost = await client.callTool(retry);
  assert.equal(lost.structuredContent?.status,'AMBIGUOUS');
  assert.equal(bridge.hasUnsettledWork(),true);
  assert.deepEqual(await readRows(),[...before,areaTag,nextTag]);
  assert.deepEqual(await readActions(),{add:2,apply:2,filteredReads:1});

  const repeated = await client.callTool(retry);
  assert.equal(repeated.structuredContent?.status,'AMBIGUOUS');
  const next = {...request,arguments:{...request.arguments,operation_id:'after-recovery',name:'ThirdTag'}};
  const blocked = await client.callTool(next);
  assert.match(blocked.content[0].text,/pending Dock operation/);
  assert.deepEqual(await readActions(),{add:2,apply:2,filteredReads:1});

  const inspected = await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'lost-after-apply'}});
  assert.equal(JSON.parse(inspected.content[0].text).output.outcome.status,'SUCCEEDED');
  assert.equal(bridge.hasUnsettledWork(),false);
  assert.equal((await client.callTool(retry)).structuredContent?.status,'SUCCEEDED');
  assert.deepEqual(await readRows(),[...before,areaTag,nextTag]);
  assert.deepEqual(await readActions(),{add:2,apply:2,filteredReads:1});
  assert.equal((await client.callTool(next)).structuredContent?.status,'SUCCEEDED');
});
