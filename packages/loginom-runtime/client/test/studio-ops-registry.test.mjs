import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {closeManagedResources} from '../../src/managed-resources-close.mjs';
import {createBridge} from '../lib/bridge.mjs';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {STUDIO_OPS, findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createUserWorkflowBindings} from '../lib/user-workflow.mjs';
import {modulePage,targetModuleGuid} from './support/module-scenario-page.mjs';
import {createBundledSkillFixture} from './support/bundled-skill-fixture.mjs';

const op = findStudioOp('dock_module_scenario_open');
const request = {operation_id:'switch',module_label:'Контроль'};
const thenableName=ids=>({then:resolve=>resolve(ids)});

for(const [scenario,reason] of [
  ['different tab',null],
  ['redrawn tab',null],
  ['different package node','TAB_IDENTITY_CHANGED'],
  ['different preparation session','CONFIRMED_SAVE_REQUIRED'],
  ['different tab receipt session','TAB_IDENTITY_CHANGED'],
  ['detached tab','TAB_IDENTITY_CHANGED'],
  ['unsettled module operation','AMBIGUOUS_OPERATION'],
  ['package page with inactive picker',null],
  ['package page with active picker at exit','DIALOG_OR_OPERATION_OPEN'],
  ['package page with remounted tab',null],
])test('CLI shutdown after module navigation: '+scenario,async t=>{
  const directory=await mkdtemp(join(tmpdir(),'studio-module-cleanup-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const resources=await createBundledSkillFixture(t);
  const redraw=scenario==='redrawn tab';
  const fromPackage=scenario.startsWith('package page');
  const remounted=scenario==='package page with remounted tab';
  const ui=modulePage({depth:fromPackage?0:2,fromPackage,tabChange:fromPackage?(remounted?'entry':null):redraw?'navigator':'package'});
  const {receipt:open,native:picker}=ui.retainPackagePicker({mask:fromPackage&&!remounted});
  const prepared=ui.metadata.workspacePreparation.state;
  const packagePath=prepared.package_ref.path;
  const node=open.packageNode;
  const events=[];
  Object.assign(node,{Package:{},ReadOnly:false,HasRunningNodes:()=>false});
  ui.page.evaluate(()=>{
    const m=bg.app.Application.FInstance.FMainForm.FMapTree;
    const prep=__loginomDockPreparationV1;
    prep.receipts=new Map(prep.receipts);
    const {packageNode,stepSession}=prep.receipts.get('open');
    m.PackageNodes={Count:1,Items:()=>packageNode};
    m.HasRunningNodes=()=>false;
    stepSession.nativeSession.IsPackageModified=()=>false;
  });
  const map=await ui.page.evaluate(()=>bg.app.Application.FInstance.FMainForm.FMapTree);
  map.ClosePackage=(target,...args)=>{
    assert.equal(target,node);
    assert.deepEqual(args,[false,true]);
    events.push('close');
    map.PackageNodes.Count=0;
    ui.state.receipts.get('switch').tab.isConnected=false;
    return true;
  };
  const page={...ui.page,waitForFunction:async fn=>assert.ok(await ui.page.evaluate(fn)),locator(selector){
    const tid=JSON.parse(selector.slice(10,-1));
    if(tid.includes(';t.br;tb'))return {waitFor:async({state})=>{
      assert.equal(state,'detached');
      assert.equal(ui.state.receipts.get('switch').tab.getAttribute('data-tid'),tid);
      assert.equal(ui.state.receipts.get('switch').tab.isConnected,false);
    }};
    if(tid==='MF;cntMain;tlbMainToolbar;btnAvatar')return {click:async()=>events.push('avatar'),isVisible:async()=>!events.includes('logout')};
    if(tid==='MF;AppMenuForm;p.h;p.t')return {innerText:async()=>map.FServerConnection.UserName};
    if(tid==='MF;AppMenuForm;btnLogOut')return {click:async()=>events.push('logout')};
    if(tid==='LoginForm;Login;edtUsername')return {locator:()=>({waitFor:async()=>assert.ok(events.includes('logout'))})};
    return ui.page.locator(selector);
  }};
  const browser=new Server({name:'studio-fixture',version:'1'},{capabilities:{tools:{}}});
  browser.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
  browser.setRequestHandler(CallToolRequestSchema,async({params})=>{
    const code=params.arguments.code;
    let value;
    if(code.includes('async function prepareWorkspace')){
      const options=JSON.parse(code.slice(code.lastIndexOf('(page, ')+7,-1));
      assert.equal(options.intent,'open_package');
      assert.equal(options.packagePath,packagePath);
      value={...prepared,authenticated:true,target_verified:true,session_id:options.sessionId,
        target:{profile_id:options.profileId,loginom_build:options.expectedBuild,platform:options.platform,browser:'chromium'}};
    }
    else if(code.includes('async function observeGeometry'))value={version:1,source:'prepare_same_browser_page',observed:{document_id:'doc'}};
    else {
      value=await runInNewContext(code)(page);
      if(scenario==='unsettled module operation'&&value.operation_id===request.operation_id)throw Error('Studio reply was lost');
    }
    return {content:[{type:'text',text:JSON.stringify(value)}]};
  });
  const [browserTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:'module-agent',version:'1'});
  const metadata={client:'test',clientRevision:'d'.repeat(64),sessionId:'session'};
  const catalogs=JSON.parse(await readFile(new URL('../../../product/loginom-catalogs.json',import.meta.url),'utf8'));
  const release=Object.entries(catalogs).find(([key])=>key.startsWith(process.platform+'-'))?.[1];
  let bridge;
  try{
    await browser.connect(serverTransport);
    bridge=await createBridge({mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,
      loginomUrl:ui.origin+'/app/',stateDir:directory,resources:resources.resources,closeSavedPackageOnShutdown:true,
      actionManifestUri:release.actionManifestUri,actionManifestSha256:release.actionManifestSha256},
      {directory,metadata,artifactStore:await createArtifactStore({directory:join(directory,'input')}),save:async()=>{}},{browserTransport});
    const [agentTransport,bridgeTransport]=InMemoryTransport.createLinkedPair();
    await Promise.all([bridge.server.connect(bridgeTransport),client.connect(agentTransport)]);
    const ready=await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',package_path:packagePath,operation_id:'open'}});
    assert.equal(ready.isError,undefined,JSON.stringify(ready));
    assert.equal(JSON.parse(ready.content[0].text).workspace?.status,'READY');
    assert.match(metadata.workflowRef.tab_tid,/;tb-1$/);
    const switched=await client.callTool({name:op.tool.name,arguments:request});
    const unsettled=scenario==='unsettled module operation';
    assert.equal(switched.structuredContent?.status,unsettled?'AMBIGUOUS':'SUCCEEDED',JSON.stringify(switched));
    assert.equal(bridge.hasUnsettledWork(),unsettled);
    assert.match(metadata.workflowRef.tab_tid,redraw||unsettled||fromPackage&&!remounted?/;tb-1$/:/;tb-2$/);
    const navigation=ui.state.receipts.get('switch');
    assert.equal(open.tab.isConnected,fromPackage&&!remounted);
    assert.equal(navigation.tab.isConnected,true);
    if(scenario==='different package node'){
      const replacement={...node};
      map.PackageNodes.Items=()=>replacement;
    }
    if(scenario==='different preparation session')metadata.workspacePreparation.state.session_id='another-session';
    if(scenario==='different tab receipt session')navigation.request=JSON.stringify({...JSON.parse(navigation.request),session:'another-session'});
    if(scenario==='detached tab')navigation.tab.isConnected=false;
    if(scenario==='package page with active picker at exit')picker.hidden=false;
    if(reason)await assert.rejects(closeManagedResources({bridge},[]),/LOGINOM_RUNTIME_CLEANUP_FAILED/);
    else await closeManagedResources({bridge},[]);
    const {package_cleanup:cleanup}=await bridge.close();
    assert.equal(cleanup.status,reason?'BLOCKED':'SUCCEEDED',JSON.stringify(cleanup));
    assert.equal(cleanup.reason,reason);
    assert.equal(cleanup.package_closed??false,!reason);
    assert.equal(cleanup.save_operation_id,null);
    assert.equal(map.PackageNodes.Count,reason?1:0);
    assert.deepEqual(events,reason?[]:['close','avatar','logout']);
    assert.deepEqual(ui.gestures,ui.expectedGestures);
  }finally{await client.close();await bridge?.close();await browser.close();}
});

test('the local catalog exposes a unique module operation in the user profile without storage directories', () => {
  assert.equal(new Set(STUDIO_OPS.map(op=>op.tool.name)).size, STUDIO_OPS.length);
  assert.equal(new Set(STUDIO_OPS.map(op=>op.action.action_key)).size, STUDIO_OPS.length);
  assert.equal(op.action.action_key,'module.scenario.open');
  assert.equal(op.enabled({userProfile:true,config:{}}),true);
  assert.equal(op.enabled({userProfile:false,config:{}}),false);
  assert.ok(op.tool.description.length<=500);
  assert.ok(Buffer.byteLength(JSON.stringify(op.tool.inputSchema))<=20_000);
  assert.equal(findStudioOp('dock_storage_copy').enabled({userProfile:true,config:{}}),false);
  assert.equal(findStudioOp('browser_run_code_unsafe'),null);
});

test('all registered STUDIO_OPS explicitly declare a valid connectionGuard contract', () => {
  const allowed = new Set(['in-receipt', 'storage-identity']);
  for (const entry of STUDIO_OPS) {
    assert.ok(allowed.has(entry.connectionGuard), `${entry.tool.name}: unexpected connectionGuard=${String(entry.connectionGuard)}`);
    if (entry.tool.name === 'dock_storage_copy') {
      assert.equal(entry.connectionGuard, 'storage-identity', entry.tool.name);
    } else {
      assert.equal(entry.connectionGuard, 'in-receipt', entry.tool.name);
    }
  }
});

test('mutates_package accurately separates read-only and writable Studio operations', () => {
  for (const name of ['view', 'viewport', 'palette', 'commands', 'inspector', 'port_label', 'quick_access']) {
    assert.equal(findStudioOp(`dock_canvas_nodes_${name}`).mutates_package, false, name);
  }
  for (const name of ['clipboard', 'delete_selection', 'label_edit', 'label', 'layout', 'link_label', 'setup']) {
    assert.equal(findStudioOp(`dock_canvas_nodes_${name}`).mutates_package, true, name);
  }
  for (const toolName of [
    'dock_package_variable_list',
    'dock_scenario_variable_read',
    'dock_connection_selection',
    'dock_storage_copy',
  ]) {
    assert.equal(findStudioOp(toolName).mutates_package, false, toolName);
  }
  assert.equal(findStudioOp('dock_visualizer_table_wizard_preview').mutates_package, true);
  assert.equal(findStudioOp('dock_visualizer_regression_report').mutates_package, true);
  for (const mode of ['create', 'update', 'delete']) {
    assert.notEqual(findStudioOp(`dock_package_variable_${mode}`).mutates_package, false, mode);
  }
});

const cleanWizardPreviewFailure = {
  status: 'FAILED', phase: 'unverified', cleanup_complete: true,
  error: {code: 'WIZARD_PREVIEW_UNAVAILABLE', message: 'Wizard preview unavailable'},
  output: {wizard_open: false, preview_open: false, returned_to_scenario: true, package_saved: false},
};

for (const [title, {palette, wizardPreview, wizardFailure, blocked = false, unsettled = false}] of [
  ['dock_canvas_nodes_view does not mark a saved package dirty on bridge shutdown', {}],
  ['dock_canvas_nodes_palette_navigation does not authorize discarding changes after Save', {
    palette: {
      name: 'dock_canvas_nodes_palette_navigation',
      args: {action: 'open_list', section: 'derived', path: ['Текущий модуль']},
      output: {action: 'open_list', section: 'derived', selected_guid: null, row_count: 1, applied: true},
    },
  }],
  ['dock_canvas_nodes_palette_source does not authorize discarding changes after Save', {
    palette: {
      name: 'dock_canvas_nodes_palette_source',
      args: {action: 'inspect', node_id: 'node-1'},
      output: {action: 'inspect', node_id: 'node-1', create_definition: 'available', applied: false},
    },
  }],
  ['bridge shutdown discards a wizard preview deactivation after a confirmed Save', {wizardPreview: true}],
  ['bridge shutdown discards a verified wizard preview failure deactivation after a confirmed Save', {
    wizardFailure: cleanWizardPreviewFailure,
  }],
  ['bridge shutdown blocks a wizard preview with unsaved wizard changes', {
    blocked: true,
    wizardFailure: {...cleanWizardPreviewFailure,
      error: {code: 'WIZARD_PREVIEW_UNSAVED_CHANGES', message: 'Wizard has unsaved changes'},
      output: {...cleanWizardPreviewFailure.output, wizard_open: true, returned_to_scenario: false}},
  }],
  ...[
    ['the wizard still open', {wizard_open: true}],
    ['the preview still open', {preview_open: true}],
    ['no return to the scenario', {returned_to_scenario: false}],
  ].map(([label, output]) => [`bridge shutdown blocks a wizard preview failure with ${label}`, {
    blocked: true,
    wizardFailure: {...cleanWizardPreviewFailure, output: {...cleanWizardPreviewFailure.output, ...output}},
  }]),
  ['bridge shutdown blocks an ambiguous wizard preview', {
    blocked: true, unsettled: true,
    wizardFailure: {...cleanWizardPreviewFailure, status: 'AMBIGUOUS',
      error: {code: 'WIZARD_PREVIEW_UNCONFIRMED', message: 'Wizard preview unconfirmed'}},
  }],
  ['bridge shutdown blocks a wizard preview failure with incomplete cleanup', {
    blocked: true, unsettled: true,
    wizardFailure: {...cleanWizardPreviewFailure, cleanup_complete: false},
  }],
]) test(title, async t => {
  const path = '/test/packages/canvas.lgp';
  const ui = modulePage({depth: 2});
  const {metadata, origin} = ui;
  const {state} = metadata.workspacePreparation;
  Object.assign(state.package_ref, {path, read_only: false});
  metadata.workspacePreparation.attempted = true;
  Object.assign(metadata, {
    client: 'test',
    clientRevision: 'd'.repeat(64),
    skillRevision: 'a'.repeat(64),
    targetIdentity: state.target,
    storageBinding: {
      document_id: state.document_id,
      loginom_account: state.loginom_account,
      directories: {packages: '/test/packages', inputs: '/test/inputs', exports: '/test/exports'},
    },
  });
  const directory = await mkdtemp(join(tmpdir(), 'studio-op-cleanup-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const resources = await createBundledSkillFixture(t);
  const release = JSON.parse(await readFile(new URL('../../../product/loginom-release.json', import.meta.url), 'utf8'));
  const browser = new Server({name: 'studio-op-fixture', version: '1'}, {capabilities: {tools: {}}});
  browser.setRequestHandler(ListToolsRequestSchema, async () => ({tools: [
    {name: 'browser_run_code_unsafe', inputSchema: {type: 'object'}},
  ]}));
  let discardPolicy;
  browser.setRequestHandler(CallToolRequestSchema, async ({params}) => {
    const {code} = params.arguments;
    let value;
    if (code.includes('function closeOwnedPackage')) {
      const options = JSON.parse(code.match(/\)\(page,(\{[^\n]+\}),\d+\)$/)[1]);
      discardPolicy = options.cliDiscard;
      const discarded = discardPolicy === 'unsaved_mutations';
      value = {
        version: 1, session_id: options.sessionId, document_id: options.documentId,
        account: options.account, package_path: options.packagePath,
        status: discarded ? 'SUCCEEDED' : 'BLOCKED', reason: discarded ? null : 'UNSAVED_CHANGES',
        package_closed: discarded, logged_out: discarded, unsaved_changes_discarded: discarded,
        unsaved_mutations_discarded: discarded, packages_before: 1, packages_after: discarded ? 0 : 1,
      };
    } else if (code.includes('"operation_id":"own-save"')) {
      const preparing = code.includes('"mode":"prepare"');
      value = {
        action_key: 'package.save_checkpoint', action_revision: '2', operation_id: 'own-save',
        status: preparing ? 'NOT_APPLIED' : 'SUCCEEDED', phase: preparing ? 'prepared' : 'verified',
        effect_possible: !preparing, cleanup_complete: true, error: null, trace: [],
        ...(preparing ? {checkpoint: {workflow_ref: state.workflow_ref}, output: {}} : {output: {
          package_ref: {kind: 'package', path, active_identity: path}, reopened: false,
          workflow_preserved: true, save_completed: true, persisted_content_verified: false,
        }}),
      };
    } else if (code.includes('"key":"visualizer.table.wizard_preview"')) {
      assert.ok(code.includes('"allow_deactivate":true'));
      value = {
        action_key: 'visualizer.table.wizard_preview', action_revision: '1', operation_id: 'wizard-preview',
        status: 'SUCCEEDED', phase: 'verified', effect_possible: true, cleanup_complete: true,
        error: null, trace: [],
        output: {
          document_id: state.document_id, workflow_id: state.workflow_ref.workflow_id, node_id: 'node-1',
          wizard_opened_by_tool: true, wizard_open: false, preview_open: false,
          returned_to_scenario: true, package_saved: false,
          row_cap: 100, row_count: 0, row_cap_reached: false, rows_truncated: false,
          columns_total: 0, columns_truncated: false, columns: [], rows: [],
          capabilities: {sort: false, filter: false, format: false, search: false, column_visibility: true, column_pin: true},
        },
        ...wizardFailure,
      };
    } else if (palette && code.includes('"operationId":"palette-op"')) {
      value = {
        action_key: findStudioOp(palette.name).action.action_key, action_revision: '1', operation_id: 'palette-op',
        status: 'SUCCEEDED', phase: 'verified', effect_possible: true, cleanup_complete: true,
        error: null, trace: [],
        output: {
          document_id: state.document_id, workflow_id: state.workflow_ref.workflow_id,
          ...palette.output, package_saved: false,
        },
      };
    } else if (code.includes('"key":"canvas.nodes.view"')) {
      value = {
        action_key: 'canvas.nodes.view', action_revision: '1', operation_id: 'view-toggle',
        status: 'SUCCEEDED', phase: 'verified', effect_possible: true, cleanup_complete: true,
        error: null, trace: [],
        output: {
          document_id: state.document_id, workflow_id: state.workflow_ref.workflow_id,
          view: 'table', read_only: false,
          commands: Object.fromEntries(findStudioOp('dock_canvas_nodes_view').action.output_schema.properties.commands.required.map(key => [key, 'available'])),
          selected_node_ids: [],
          inspector: 'closed', selection_known: true, node_revealed: false, package_saved: false,
        },
      };
    } else {
      value = await runInNewContext(code)(ui.page);
    }
    return {content: [{type: 'text', text: JSON.stringify(value)}]};
  });
  const [browserTransport, browserServer] = InMemoryTransport.createLinkedPair();
  const client = new Client({name: 'studio-op-agent', version: '1'});
  let bridge;
  try {
    await browser.connect(browserServer);
    bridge = await createBridge({
      mode: 'executor-replay', resultProfile: 'user-v1', bundledCatalog: true,
      loginomUrl: origin + '/app/', stateDir: directory, resources: resources.resources,
      closeSavedPackageOnShutdown: true,
      actionManifestUri: release.actionManifestUri, actionManifestSha256: release.actionManifestSha256,
    }, {
      directory, metadata, artifactStore: await createArtifactStore({directory: join(directory, 'input')}),
      save: async () => {},
    }, {browserTransport});
    const [agentTransport, bridgeTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(agentTransport), bridge.server.connect(bridgeTransport)]);
    const save = await client.callTool({name: 'dock_action_run', arguments: {
      operation_id: 'own-save', action_key: 'package.save_checkpoint',
      parameters: {path, conflict_policy: 'replace'},
    }});
    assert.equal(JSON.parse(save.content[0].text).status, 'SUCCEEDED', JSON.stringify(save));
    const identity = {document_id: state.document_id, workflow_id: state.workflow_ref.workflow_id};
    const usesWizard = wizardPreview || Boolean(wizardFailure);
    const result = await client.callTool(palette ? {
      name: palette.name,
      arguments: {...identity, operation_id: 'palette-op', ...palette.args},
    } : usesWizard ? {
      name: 'dock_visualizer_table_wizard_preview',
      arguments: {...identity, operation_id: 'wizard-preview', action: 'read', node_id: 'node-1', allow_deactivate: true},
    } : {
      name: 'dock_canvas_nodes_view',
      arguments: {...identity, operation_id: 'view-toggle', action: 'table'},
    });
    assert.equal(result.structuredContent?.status, unsettled ? 'AMBIGUOUS' : wizardFailure?.status ?? 'SUCCEEDED', JSON.stringify(result));
    if (wizardFailure) {
      assert.equal(result.structuredContent.error?.code, unsettled ? 'WIZARD_PREVIEW_UNCONFIRMED' : wizardFailure.error.code);
      assert.equal(result.structuredContent.cleanup_complete, wizardFailure.cleanup_complete);
    }
    assert.equal(result.structuredContent.effect_possible, true);
    assert.equal(bridge.hasUnsettledWork(), unsettled);
    const {package_cleanup: cleanup} = await bridge.close();
    if (blocked) {
      assert.equal(cleanup.status, 'BLOCKED', JSON.stringify(cleanup));
      assert.equal(cleanup.reason, 'AMBIGUOUS_OPERATION');
      assert.equal(discardPolicy, undefined);
    } else if (usesWizard) {
      assert.equal(cleanup.status, 'SUCCEEDED', JSON.stringify({discardPolicy, cleanup}));
      assert.equal(cleanup.save_operation_id, 'own-save');
      assert.equal(cleanup.package_closed, true);
      assert.equal(cleanup.logged_out, true);
      assert.equal(cleanup.unsaved_mutations_discarded, true);
      assert.equal(discardPolicy, 'unsaved_mutations');
    } else {
      assert.equal(cleanup.save_operation_id, 'own-save');
      assert.equal(discardPolicy, 'require_clean');
      if (palette) {
        assert.equal(cleanup.reason, 'UNSAVED_CHANGES');
        assert.equal(findStudioOp(palette.name).mutates_package, false);
      }
    }
  } finally {
    await client.close();
    await bridge?.close();
    await browser.close();
  }
});

test('the user catalog registers the Share URL operation within the tool budgets',()=>{
  const share=findStudioOp('dock_package_open_url');
  assert.equal(share.action.action_key,'package.open_url');
  assert.deepEqual(share.tool.inputSchema.required,['operation_id','url']);
  assert.equal(share.enabled({userProfile:true}),true);
  assert.equal(share.enabled({userProfile:false}),false);
  assert.ok(share.tool.description.length<=500);
  assert.ok(Buffer.byteLength(JSON.stringify(share.tool.inputSchema))<=20_000);
});

test('package variable tools fit the MCP budgets and indicate which operation deletes a row', () => {
  for (const mode of ['create','update','delete']) {
    const op = findStudioOp('dock_package_variable_'+mode);
    assert.equal(op.action.action_key,'package.variable.'+mode);
    assert.ok(op.tool.description.length<=500);
    assert.ok(Buffer.byteLength(JSON.stringify(op.tool.inputSchema))<=20_000);
    assert.ok(Buffer.byteLength(JSON.stringify(op.action.output_schema))<=20_000);
    assert.equal(op.tool.annotations.destructiveHint,mode==='delete');
    assert.equal(typeof op.verifyCode,'function');
  }
});

function fixture(options={}) {
  const ui=modulePage(options);
  const records=[], bindings=createUserWorkflowBindings();
  bindings.remember(ui.metadata.workspacePreparation.state);
  const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:{metadata:ui.metadata,loginomUrl:ui.origin+'/app/',remember:state=>bindings.remember(state),save:async()=>{}},
    onRecord:async event=>records.push(event),
    execute:async code=>{
      if(code.includes('function workspaceUiCapability('))return {action_key:'workspace.observe',action_revision:'1',
        operation_id:'read-ui',phase:'observed',status:'SUCCEEDED',effect_possible:false,error:null,trace:[],
        output:{origin:ui.origin,loginom_build:'7.4.2',authenticated:true,workflow_ref:ui.metadata.workflowRef,ui:{elements:[]}}};
      const result=await runInNewContext(code)(ui.page);
      if(options.lostReply&&code.includes('function browserReceipt(')&&!code.includes('"receipt_read":true'))throw Error('MCP reply lost');
      return structuredClone(result);
    }});
  return {...ui,runtime,records,bindings};
}

test('MOD-05 opens the exact module with a thenable native name, publishes its new workflow and supersedes the source',async()=>{
  const f=fixture({getNodeName:([unit])=>thenableName([unit])});
  const result=await f.runtime.runStudioOp(op,request);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.gestures,f.expectedGestures);
  const ref=result.output.workflow_ref;
  assert.equal(ref.navigation_path[0].label,'');
  assert.equal(ref.navigation_path.at(-2).label,request.module_label);
  assert.notEqual(ref.workflow_id,'old');
  assert.equal(f.state.receipts.get('open').phase,'superseded');
  assert.equal(f.metadata.workflowRef.workflow_id,ref.workflow_id);
  assert.equal(f.bindings.expandNodeDelete({document_id:'doc',workflow_ref:ref}).workflow_ref.workflow_id,ref.workflow_id);
  assert.throws(()=>f.bindings.expandNodeDelete({document_id:'doc',workflow_ref:{workflow_id:'old'}}),/UNKNOWN_PREPARED_WORKFLOW/);
  assert.deepEqual(f.records.map(r=>r.phase),['studio_op_admitted','studio_op_completed']);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

for(const depth of [1,3])test(`MOD-05 opens a module with a thenable native name from a submodel at depth ${depth} with overflowed breadcrumbs`,async()=>{
  const f=fixture({depth,getNodeName:thenableName});
  const result=await f.runtime.runStudioOp(op,request);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.gestures,f.expectedGestures);
  assert.deepEqual(result.output.workflow_ref.navigation_path.map(c=>c.label),['','Пакеты','Пакет','Контроль','Сценарий']);
});

for(const [depth,tabChange,suffix] of [[1,'navigator',1],[2,'package',2],[1,'entry',2]])test(
  `MOD-05 opens a module from a depth-${depth} submodel when Studio changes the tab at ${tabChange}`,async()=>{
    const f=fixture({depth,tabChange,getNodeName:thenableName});
    const result=await f.runtime.runStudioOp(op,request);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    const ref=result.output.workflow_ref;
    assert.equal(ref.tab_tid,`MF;cntMain;cntWorkspace;Workspace;t.br;tb-${suffix}`);
    assert.equal(ref.prefix,`MF;TF-${suffix}`);
    assert.deepEqual(ref.navigation_path.map(c=>c.label),['','Пакеты','Пакет','Контроль','Сценарий']);
    assert.ok(ref.navigation_path.every(c=>c.tid.startsWith(ref.prefix+';cnrNaviMode;b.s_')));
    assert.equal(f.state.receipts.get('switch').tab.getAttribute('data-tid'),ref.tab_tid);
    assert.deepEqual(f.metadata.workflowRef,ref);
    assert.deepEqual(f.gestures,f.expectedGestures);
  });

test('MOD-05 refuses to select a module after the Navigator activates a foreign package',async()=>{
  const f=fixture({depth:2,tabChange:'package',foreignPackage:true});
  const before=f.metadata.workflowRef;
  const result=await f.runtime.runStudioOp(op,request);
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.error.code,'MODULE_PACKAGE_CHANGED');
  assert.equal(f.metadata.workflowRef,before);
  assert.deepEqual(f.gestures,f.expectedGestures.slice(0,2));
});

test('MOD-05 opens a module with a promised native name from the package page without an active graph',async()=>{
  const f=fixture({fromPackage:true,getNodeName:([unit])=>Promise.resolve([unit])});
  const result=await f.runtime.runStudioOp(op,request);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.gestures,f.expectedGestures);
  assert.deepEqual(result.output.workflow_ref.navigation_path.map(c=>c.label),['','Пакеты','Пакет','Контроль','Сценарий']);
});

test('equal module labels with thenable native names require clarification before any navigation',async()=>{
  const f=fixture({sameLabel:true,getNodeName:thenableName}),before=f.metadata.workflowRef;
  const result=await f.runtime.runStudioOp(op,{...request,module_label:'Модуль1'});
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.code,'MODULE_LABEL_AMBIGUOUS');
  assert.deepEqual(result.output.candidates,[{module_id:'Unit1',module_label:'Модуль1'},{module_id:'Unit2',module_label:'Модуль1'}]);
  assert.equal(f.metadata.workflowRef,before);
  assert.deepEqual(f.gestures,[]);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

for(const moduleId of ['Unit2',targetModuleGuid.toUpperCase()])test(`MOD-05 selects the exact duplicate with a thenable native name by ${moduleId}`,async()=>{
  const f=fixture({sameLabel:true,fromPackage:true,getNodeName:thenableName});
  const result=await f.runtime.runStudioOp(op,{...request,module_label:'Модуль1',module_id:moduleId});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.module_id,moduleId.includes('-')?moduleId.toLowerCase():moduleId);
  assert.notEqual(result.output.workflow_ref.workflow_id,'old');
  assert.match(result.output.workflow_ref.navigation_path.at(-1).tid,/>Модуль1-4>Сценарий$/);
  assert.deepEqual(f.metadata.workflowRef,result.output.workflow_ref);
  assert.deepEqual(f.gestures,f.expectedGestures);
});

test('verification after a lost gesture must resolve the requested native duplicate',async()=>{
  let getNodeName=ids=>ids;
  const f=fixture({sameLabel:true,lostClick:true,depth:3,getNodeName:ids=>getNodeName(ids)});
  const requested={...request,module_label:'Модуль1',module_id:'Unit2'};
  assert.equal((await f.runtime.runStudioOp(op,requested)).status,'AMBIGUOUS');
  getNodeName=thenableName;
  const target=f.tabController.Node.data.node;
  const original=f.state.receipts.get('open').packageNode.FSubNodes.FItems[0].FWorkflowNode;
  f.tabController.Node.data.node=original;
  const recover=async recoveryOperationId=>{
    const observed=await f.runtime.observe({});
    return f.runtime.recover('switch',{strategy:'accept_observed_state',recoveryOperationId,
      observationId:observed.output.observation_id});
  };
  await assert.rejects(()=>recover('wrong-duplicate'),/does not prove/);
  assert.equal(f.metadata.workflowRef.workflow_id,'old');
  f.tabController.Node.data.node=target;
  const verified=await recover('correct-duplicate');
  assert.equal(verified.status,'SUCCEEDED',JSON.stringify(verified));
  assert.equal(verified.output.module_id,'Unit2');
  assert.deepEqual(f.gestures,f.expectedGestures);
});

for(const depth of [0,2])test(`MOD-05 selects Unit2 via Navigator with unbound duplicate tiles (depth ${depth})`,async()=>{
  const f=modulePage({sameLabel:true,unboundTiles:true,fromPackage:depth===0,depth,getNodeName:thenableName});
  const options={...request,module_label:'Модуль1',module_id:'Unit2'};
  const {browserTask}=op.prepare(options,{studioWorkspace:{metadata:f.metadata,loginomUrl:f.origin+'/app/'}});
  const code=op.browserCode({...browserTask,operationId:options.operation_id,deadline:Date.now()+500});
  const result=await runInNewContext('page=>'+code)(f.page);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.module_id,'Unit2');
  assert.match(result.output.workflow_ref.navigation_path.at(-1).tid,/>Модуль1-4>Сценарий$/);
  assert.deepEqual(f.gestures,f.expectedGestures);
});

test('the published receipt must match the admitted module ID and package',async()=>{
  const f=fixture({sameLabel:true,fromPackage:true});
  const requested={...request,module_label:'Модуль1',module_id:'Unit2'};
  const {parameters,checkpoint}=op.prepare(requested,{studioWorkspace:{metadata:f.metadata,loginomUrl:f.origin+'/app/'}});
  const result=await f.runtime.runStudioOp(op,requested);
  assert.doesNotThrow(()=>op.validateReceipt({parameters,checkpoint},result));
  const wrongId=structuredClone(result);
  wrongId.output.module_id='Unit1';
  assert.throws(()=>op.validateReceipt({parameters,checkpoint},wrongId),/receipt differs/);
  const wrongPackage=structuredClone(result);
  wrongPackage.output.workflow_ref.navigation_path[2].label='Другой пакет';
  assert.throws(()=>op.validateReceipt({parameters,checkpoint},wrongPackage),/receipt differs/);
});

test('inspection resolves a thenable native name after a lost MCP reply and publishes the switched tab once', async()=>{
  let getNodeName=ids=>ids;
  const f=fixture({lostReply:true,depth:2,tabChange:'package',getNodeName:ids=>getNodeName(ids)});
  const first=await f.runtime.runStudioOp(op,request);
  getNodeName=thenableName;
  assert.equal(first.status,'AMBIGUOUS');
  assert.equal(first.cleanup_complete,false);
  assert.ok(f.records.some(e=>e.phase==='studio_op_unconfirmed' && e.operation_id==='switch' && e.outcome.status==='AMBIGUOUS'));
  assert.equal(f.metadata.workflowRef.workflow_id,'old');
  assert.equal(f.runtime.hasActiveWork(),true);
  assert.throws(()=>f.runtime.assertPreparationAllowed(),/uncertain/);
  const currentOperation=await f.runtime.inspect();
  assert.equal(currentOperation.output.state,'pending');
  assert.equal(f.metadata.workflowRef.workflow_id,'old');
  const inspected=await f.runtime.inspect({operationId:request.operation_id});
  assert.equal(inspected.output.state,'resolved',JSON.stringify(inspected));
  assert.equal(inspected.output.outcome.status,'SUCCEEDED');
  const current=inspected.output.outcome.output.workflow_ref.workflow_id;
  assert.equal(f.metadata.workflowRef.workflow_id,current);
  assert.equal(f.metadata.workflowRef.tab_tid,'MF;cntMain;cntWorkspace;Workspace;t.br;tb-2');
  for(const name of ['inspect','retry']){
    const replay=name==='inspect'?await f.runtime.inspect({operationId:request.operation_id}):await f.runtime.runStudioOp(op,request);
    assert.equal(replay.status,'SUCCEEDED');
  }
  assert.deepEqual(f.gestures,f.expectedGestures);
});

test('a pending native name read respects the navigation deadline', {timeout:2000}, async()=>{
  const f=fixture({getNodeName:()=>({then(){}})});
  const {browserTask}=op.prepare(request,{studioWorkspace:{metadata:f.metadata,loginomUrl:f.origin+'/app/'}});
  const code=op.browserCode({...browserTask,operationId:request.operation_id,deadline:Date.now()+100});
  const result=await runInNewContext('page=>'+code)(f.page);
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.code,'MODULE_SCENARIO_TIMEOUT');
  assert.equal(result.effect_possible,false);
  assert.deepEqual(f.gestures,[]);
});

test('navigation refuses a changed account while a native name is resolving',async()=>{
  const f=fixture({getNodeName:ids=>({then(resolve){
    f.state.receipts.get('open').stepSession.connection.UserName='changed';
    resolve(ids);
  }})});
  const result=await f.runtime.runStudioOp(op,request);
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.code,'MODULE_WORKSPACE_CHANGED');
  assert.deepEqual(f.gestures,[]);
});

test('a lost final gesture stays pending until explicit recovery observes the exact target; no gesture is repeated', async()=>{
  const f=fixture({lostClick:true});
  assert.equal((await f.runtime.runStudioOp(op,request)).status,'AMBIGUOUS');
  assert.equal(f.metadata.workspaceReady,true);
  assert.equal(f.metadata.workspacePreparation.operation_id,'open');
  const held=await f.runtime.inspect({operationId:'switch'});
  assert.equal(held.output.state,'pending');
  assert.deepEqual(held.output.recovery_options,['accept_observed_state']);
  await assert.rejects(()=>f.runtime.recover('switch',{recoveryOperationId:'escape',strategy:'restore_control'}));
  await assert.rejects(()=>f.runtime.recover('switch',{recoveryOperationId:'bad',strategy:'accept_observed_state',observationId:'stale'}));
  const observation=await f.runtime.observe({scope:'all'});
  const args={recoveryOperationId:'proof',strategy:'accept_observed_state',observationId:observation.output.observation_id};
  const verified=await f.runtime.recover('switch',args);
  assert.equal(verified.status,'SUCCEEDED',JSON.stringify(verified));
  assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.deepEqual(await f.runtime.recover('switch',args),verified);
  assert.equal(f.metadata.workflowRef.workflow_id,verified.output.workflow_ref.workflow_id);
  assert.deepEqual(f.gestures,f.expectedGestures);
});

test('inspection cannot publish a successful lost reply after the native account changes',async()=>{
  const f=fixture({lostReply:true});
  assert.equal((await f.runtime.runStudioOp(op,request)).status,'AMBIGUOUS');
  f.state.receipts.get('open').stepSession.connection.UserName='changed';
  const inspected=await f.runtime.inspect({operationId:'switch'});
  assert.equal(inspected.output.state,'pending');
  assert.equal(f.metadata.workflowRef.workflow_id,'old');
  assert.deepEqual(f.gestures,f.expectedGestures);
});

for (const changed of ['account','graph']) test('a lost no-op receipt requires its original native '+changed,async()=>{
  const f=fixture({lostReply:true}),source=f.state.receipts.get('open');
  const held=await f.runtime.runStudioOp(op,{...request,module_label:'Модуль1'});
  assert.equal(held.status,'AMBIGUOUS');
  if(changed==='account')source.stepSession.connection.UserName='changed';
  else f.tabController.Node.data.node={ParentNode:source.packageNode};
  const inspect=()=>f.runtime.inspect({operationId:request.operation_id});
  const refused=await inspect();
  assert.equal(refused.output.state,'pending');
  assert.equal(f.runtime.hasUnsettledWork(),true);
  assert.notEqual(refused.output.outcome.status,'SUCCEEDED');
  source.stepSession.connection.UserName=source.stepSession.account;
  f.tabController.Node.data.node=source.stepWorkflowNode;
  const verified=await inspect();
  assert.equal(verified.output.state,'resolved');
  assert.equal(verified.output.outcome.status,'SUCCEEDED');
  assert.equal(verified.output.outcome.effect_possible,false);
  assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.equal(f.metadata.workflowRef.workflow_id,'old');
  assert.deepEqual(f.gestures,[]);
});

test('already on the exact module is a verified no-op',async()=>{
  const f=fixture(), before=f.metadata.workspacePreparation;
  const result=await f.runtime.runStudioOp(op,{...request,module_label:'Модуль1'});
  assert.equal(result.status,'SUCCEEDED');
  assert.equal(result.effect_possible,false);
  assert.deepEqual(f.gestures,[]);
  assert.equal(f.metadata.workspacePreparation,before);
});

test('a saved package can open a module after its exact native picker and a blocking descendant remain visibly laid out',async()=>{
  const f=fixture();
  f.retainPackagePicker();
  const result=await f.runtime.runStudioOp(op,request);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.gestures,f.expectedGestures);
});

for (const [reason,alter] of [
  ['active picker',p=>{p.native.hidden=false;}],
  ['foreign component',p=>{p.receipt.openDialog={...p.native};}],
  ['foreign element',p=>{p.receipt.openDialogElement={...p.picker};}],
  ['remounted picker',p=>{p.native.el.dom={...p.picker};}],
  ['different dialog class',p=>{p.native.$className='OtherDialog';}],
  ['foreign descendant',p=>{p.child.parentElement=null;}],
]) test('module navigation refuses a visible '+reason,async()=>{
  const f=fixture();
  alter(f.retainPackagePicker());
  const result=await f.runtime.runStudioOp(op,request);
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.code,'MODULE_UI_BLOCKED');
  assert.equal(result.effect_possible,false);
  assert.deepEqual(f.gestures,[]);
});

for (const [phase,completed] of [['module',1],['scenario',2]]) test('an exact visible '+phase+' control reparented to a foreign form receives no click',async()=>{
  const f=fixture({foreignControl:phase});
  const result=await f.runtime.runStudioOp(op,request);
  assert.equal(result.status,'AMBIGUOUS');
  assert.deepEqual(f.gestures,f.expectedGestures.slice(0,completed));
  assert.equal(f.metadata.workflowRef.workflow_id,'old');
  assert.equal(f.runtime.hasUnsettledWork(),true);
});

for (const options of [{duplicate:true},{changeOwner:true}]) test('MOD-05 stops before the next gesture when '+Object.keys(options)[0],async()=>{
  const f=fixture(options);
  assert.equal((await f.runtime.runStudioOp(op,request)).status,'AMBIGUOUS');
  assert.deepEqual(f.gestures,f.expectedGestures.slice(0,1));
  assert.equal(f.metadata.workflowRef.workflow_id,'old');
  assert.equal(f.runtime.hasUnsettledWork(),true);
  const observed=await f.runtime.observe({});
  await assert.rejects(()=>f.runtime.recover('switch',{strategy:'accept_observed_state',recoveryOperationId:'proof',
    observationId:observed.output.observation_id}),/does not prove/);
  assert.equal(f.runtime.hasUnsettledWork(),true);
  assert.deepEqual(f.gestures,f.expectedGestures.slice(0,1));
});

test('the MCP route gates preparation, preserves its structured receipt and retains the host lease until inspection',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'studio-module-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const ui=modulePage();
  const release=JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
  const browser=new Server({name:'studio-fixture',version:'1'},{capabilities:{tools:{}}});
  browser.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
  browser.setRequestHandler(CallToolRequestSchema,async({params})=>{
    const code=params.arguments.code;
    const value=await runInNewContext(code)(ui.page);
    if(['switch','offline-lost'].includes(value.operation_id)&&code.includes('function browserReceipt(')&&!code.includes('"receipt_read":true'))throw Error('Studio reply was lost');
    return {content:[{type:'text',text:JSON.stringify(value)}]};
  });
  const [browserTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:'module-agent',version:'1'});
  const metadata={...ui.metadata,workspaceReady:false,client:'test',clientRevision:'d'.repeat(64),skillRevision:'a'.repeat(64),
    targetIdentity:{loginom_build:'7.4.2'},storageBinding:{origin:ui.origin,session_id:'session',document_id:'doc',loginom_build:'7.4.2',loginom_account:'worker'}};
  let bridge;
  try {
    await browser.connect(serverTransport);
    bridge=await createBridge({mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,
      loginomUrl:ui.origin+'/app/',stateDir:directory,storageDirectories:{inputs:'/user',packages:'/user',exports:'/user'},
      actionManifestUri:release.actionManifestUri,actionManifestSha256:release.actionManifestSha256},
      {directory,metadata,artifactStore:await createArtifactStore({directory:join(directory,'input')}),save:async()=>{}},{browserTransport});
    const [agentTransport,bridgeTransport]=InMemoryTransport.createLinkedPair();
    await Promise.all([bridge.server.connect(bridgeTransport),client.connect(agentTransport)]);
    const call=(name,args)=>client.callTool({name,arguments:args});
    const catalog=await client.listTools();
    assert.deepEqual(catalog.tools.find(t=>t.name===op.tool.name).inputSchema.required,['operation_id','module_label']);
    const blocked=await call(op.tool.name,request);
    assert.equal(blocked.isError,true);
    assert.match(blocked.content[0].text,/NOT_READY/);
    metadata.workspaceReady=true;
    const invalid=await call(op.tool.name,{operation_id:'switch',module_name:'Контроль'});
    assert.equal(invalid.isError,true);
    assert.deepEqual(ui.gestures,[]);
    const connection=ui.state.receipts.get('open').stepSession.connection;
    connection.Connected=false;
    const disconnected=await call(op.tool.name,{...request,operation_id:'offline'});
    assert.equal(disconnected.structuredContent.status,'NOT_APPLIED',JSON.stringify(disconnected));
    assert.equal(disconnected.structuredContent.effect_possible,false);
    assert.deepEqual(ui.gestures,[]);
    assert.equal(bridge.hasUnsettledWork(),false);
    const offline=await call('dock_operation_inspect',{operation_id:'offline'});
    assert.equal(JSON.parse(offline.content[0].text).output.outcome.status,'NOT_APPLIED');
    const lostRefusal=await call(op.tool.name,{...request,operation_id:'offline-lost'});
    assert.equal(lostRefusal.structuredContent.status,'AMBIGUOUS');
    assert.equal(bridge.hasUnsettledWork(),true);
    connection.Connected=true;
    const receipt=await call('dock_operation_inspect',{operation_id:'offline-lost'});
    assert.equal(JSON.parse(receipt.content[0].text).output.outcome.status,'NOT_APPLIED');
    assert.equal(bridge.hasUnsettledWork(),false);
    assert.deepEqual(ui.gestures,[]);
    const switched=await call(op.tool.name,request);
    assert.deepEqual(JSON.parse(switched.content[0].text),switched.structuredContent);
    assert.equal(switched.structuredContent.status,'AMBIGUOUS');
    assert.equal(bridge.hasActiveWork(),true);
    assert.equal(bridge.hasUnsettledWork(),true);
    const refused=await call('dock_operation_recover',{operation_id:'switch',strategy:'restore_control',recovery_operation_id:'escape'});
    assert.equal(JSON.parse(refused.content[0].text).error.code,'REQUEST_REJECTED');
    const inspected=await call('dock_operation_inspect',{operation_id:'switch'});
    assert.equal(JSON.parse(inspected.content[0].text).output.outcome.status,'SUCCEEDED',JSON.stringify(inspected));
    assert.equal(bridge.hasUnsettledWork(),false);
    assert.equal(metadata.workflowRef.navigation_path.at(-2).label,'Контроль');
    assert.deepEqual(ui.gestures,ui.expectedGestures);
  }finally{await client.close();await bridge?.close();await browser.close();}
});
