import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

test('dedicated SQLite tool exposes only analyst actions and rejects invalid settings', () => {
  const fixture = createStudioFixture();
  const op = findStudioOp('dock_connection_sqlite');
  assert.ok(op, 'The SQLite wizard has no dedicated Dock tool');
  assert.deepEqual(op.tool.inputSchema.properties.action.enum,
    ['check_provider', 'create', 'read', 'update', 'cancel', 'test', 'connect', 'disconnect']);
  const context = fixture.workspaceContext;
  const request = {operation_id:'update', document_id:'doc-1', workflow_id:'wf-1', action:'update', label:'SQLite'};
  for (const timeout of [-1, 2073601])
    assert.throws(() => op.prepare({...request, settings:{timeout}}, context), /timeout.*0.*2073600/i);
  assert.throws(() => op.prepare({...request, settings:{cache_size:2147483648}}, context), /cache_size/i);
  assert.throws(() => op.prepare({...request, settings:{login_prompt:false}}, context), /SQLITE_SAVED_PASSWORD_UNSUPPORTED/);
});

function connectionsFixture(readOnly) {
  const fixture = createStudioFixture({readOnly});
  const {workflow,pkg,controller,document,globals,makeStore,workspaceContext} = fixture;
  const addElement = (...args) => {
    const element = fixture.addElement(...args), matches = element.matches.bind(element);
    element.matches = selector => {
      if (selector.startsWith('#')) return element.id === selector.slice(1);
      const operators = [...selector.matchAll(/\[data-tid([*^$])="([^"]*)"\]/g)];
      if (!operators.length) return matches(selector);
      const value = element.getAttribute('data-tid') ?? '';
      return operators.every(([,op,expected])=>op === '^' ? value.startsWith(expected)
        : op === '$' ? value.endsWith(expected) : value.includes(expected));
    };
    return element;
  };
  const ids = workspaceContext.studioWorkspace.metadata.workflowRef;
  ids.navigation_path = [{label:'Package'},{label:'Module'},{label:'Scenario'}];
  workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref.navigation_path = ids.navigation_path;
  const connections = {}, module = {ParentNode:pkg,FConnectionsNode:connections,FWorkflowNode:workflow};
  connections.ParentNode = module;
  workflow.ParentNode = module;
  const scenarioView = controller.FController;
  const moduleRoot = addElement(document.body,'div'), listRoot = addElement(document.body,'div');
  const moduleView = {FView:{el:{dom:moduleRoot}}};
  class ConnectionsViewWizard {}
  const gestures = [];
  const records = [{
    data:{Title:'Active SQLite',IconCls:'bg-vendor-icon-sqliteunidacdbconnection',ConnectionStatus:1,
      ConnectionPath:'Demo',Data:{Guid:'10000000-0000-4000-8000-000000000001'}},
  }];
  const store = makeStore(records);
  const insertBlank = () => {
    const row = {data:{Title:'SQLite',IconCls:'bg-vendor-icon-sqliteunidacdbconnection',ConnectionStatus:0,
      ConnectionPath:'',Data:{Guid:'10000000-0000-4000-8000-000000000002'}}};
    records.push(row);
    const next = makeStore(records);
    Object.assign(store,next);
  };
  const listView = Object.assign(new ConnectionsViewWizard(),{FView:{el:{dom:listRoot}},Store:store});
  globals.bg.ext = {GetStoreSource:viewStore=>viewStore};
  const action = (parent,tid,text,onClick,ext) => {
    const element = addElement(parent,'div',{tid,text,ext});
    element.onClick = onClick;
    return element;
  };
  const nav = (node,view) => {
    controller.Node.data.node = node;
    controller.FController = view;
  };
  action(document.body,ids.prefix+';cnrNaviMode;b.s_module','Module',()=>nav(module,moduleView),{_node:{data:{node:module}}});
  action(moduleRoot,'Example;ListView;headercontainer;title_Connections','Подключения',()=>nav(connections,listView));
  action(moduleRoot,'Example;ListView;headercontainer;title_Scenario','Scenario',()=>nav(workflow,scenarioView));
  const branch = ids.prefix+';ConnectionsViewWizard;pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных';
  action(listRoot,branch+';TreeExpander','',()=>{
    action(listRoot,branch+'>PostgreSQL;TreeText','PostgreSQL',()=>assert.fail('Wrong SQLite provider'));
    action(listRoot,branch+'>SQLite;TreeText','SQLite',insertBlank);
  });
  const wrap = value => ({
    evaluate:(fn, input)=>fn(value,input),
    evaluateHandle:async(fn,input)=>wrap(await fn(value,input)),
    dispose:async()=>{},
  });
  globals.CSS = {escape:value=>value};
  const page = {
    ...fixture.page,
    evaluateHandle:async expr=>wrap(runInNewContext(expr,globals)),
    locator(selector) {
      const click = ({trial} = {}) => {
        const node = document.querySelectorAll(selector)[0];
        assert.ok(node?.onClick, selector);
        if (!trial) { gestures.push(node.textContent || 'Expand'); node.onClick(); }
      };
      return {click,dblclick:click};
    },
  };
  const runtime = createActionRuntime({
    ...workspaceContext,pinned:{actions:new Map(),selectors:new Map()},
    execute:code=>runInNewContext(code)(page),
  });
  return {runtime,gestures,controller,workflow};
}

test('provider inspection expands the database tree and restores a read-only scenario', async () => {
  const fixture = connectionsFixture(true), op = findStudioOp('dock_connection_sqlite');
  const scope = {document_id:'doc-1',workflow_id:'wf-1'};
  const result = await fixture.runtime.runStudioOp(op,{...scope,operation_id:'providers',action:'check_provider'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.deepEqual(result.output,{...scope,action:'check_provider',sqlite_available:true,
    database_providers:['PostgreSQL','SQLite'],package_saved:false});
  assert.equal(fixture.controller.Node.data.node,fixture.workflow);
  assert.deepEqual(fixture.gestures,['Module','Подключения','Expand','Module','Scenario']);
  await assert.rejects(fixture.runtime.runStudioOp(op,{...scope,operation_id:'create',action:'create'}),/writable/);
});

test('read refuses an active SQLite card without selecting or disconnecting it', async () => {
  const fixture = connectionsFixture(false), op = findStudioOp('dock_connection_sqlite');
  const result = await fixture.runtime.runStudioOp(op,{
    document_id:'doc-1',workflow_id:'wf-1',operation_id:'active-read',action:'read',label:'Active SQLite',
  });
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result.error));
  assert.equal(result.error.code,'SQLITE_WIZARD_ACTIVE_CARD');
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(fixture.gestures,['Module','Подключения','Module','Scenario']);
});

test('blank create adds one inactive card and repeats only the receipt on the same operation ID', async () => {
  const fixture = connectionsFixture(false), op = findStudioOp('dock_connection_sqlite');
  const request = {document_id:'doc-1',workflow_id:'wf-1',operation_id:'new',action:'create'};
  const result = await fixture.runtime.runStudioOp(op,request);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.deepEqual(result.output,{
    document_id:'doc-1',workflow_id:'wf-1',action:'create',connection_id:'10000000-0000-4000-8000-000000000002',
    status:'untested',active:false,provider:'sqlite',label:'SQLite',package_saved:false,wizard_opened:false,
  });
  assert.deepEqual(await fixture.runtime.runStudioOp(op,request),result);
  assert.deepEqual(fixture.gestures,['Module','Подключения','Expand','SQLite','Module','Scenario']);
});
