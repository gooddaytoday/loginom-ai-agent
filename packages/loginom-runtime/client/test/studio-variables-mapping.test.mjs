import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {runInNewContext} from 'node:vm';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {createBridge} from '../lib/bridge.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {closeManagedResources} from '../../src/managed-resources-close.mjs';
import {createBundledSkillFixture} from './support/bundled-skill-fixture.mjs';

const request = {operation_id:'edit', document_id:'doc', workflow_id:'flow', node_id:'node'};
const studioWorkspace = {
  loginomUrl:'https://studio.example.test/app/',
  metadata:{
    workspaceReady:true, sessionId:'session', workflowRef:{workflow_id:'flow'},
    workspacePreparation:{operation_id:'prepare', state:{
      status:'READY', document_id:'doc', workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'tab'},
      package_ref:{read_only:false}, loginom_account:'test', target:{loginom_build:'7.4.2'},
    }},
  },
};

test('Dock registers the submodel port operation with a Latin Name and six typed values', () => {
  const operation = findStudioOp('dock_variables_mapping');
  assert.ok(operation);
  const input = {kind:'submodel', change:'upsert', name:'SubOnly', type:'variant', value:{type:'string',value:'text'}};
  const admitted = operation.prepare({...request,...input}, {studioWorkspace});
  assert.deepEqual(admitted.parameters, {document_id:'doc',workflow_id:'flow',node_id:'node',...input});
  for (const [type,value] of [['boolean',true],['datetime','2026-01-02T03:04:05'],['real',1.25],['integer',42],['string',''],['variant',null]])
    assert.doesNotThrow(() => operation.prepare({...request,...input,type,value},{studioWorkspace}));
  for (const name of ['9Sub','Подмодель','a'.repeat(129),'A\n'])
    assert.throws(() => operation.prepare({...request,...input,name},{studioWorkspace}), /Latin/);
});

async function runBrowser(input,page,budgetMs=2000) {
  const operation = findStudioOp('dock_variables_mapping');
  const prepared = operation.prepare({...request,...input},{studioWorkspace});
  const code = operation.browserCode({...prepared.browserTask,operationId:request.operation_id,deadline:Date.now()+budgetMs});
  return Function('page','return '+code)(page);
}

test('the builtin submodel port applies changes once and reopens for readback', async () => {
  const ui = variablePage({rows:[row('Keep',6,['5','neighbor'])]});
  const upsert = {kind:'submodel',change:'upsert',name:'SubOnly',type:'integer',value:42};
  const added = await runBrowser(upsert,ui.page);
  assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));
  assert.equal((await runBrowser({...upsert,value:43},ui.page)).status,'SUCCEEDED');
  assert.equal((await runBrowser({kind:'submodel',change:'remove',name:'SubOnly'},ui.page)).status,'SUCCEEDED');
  assert.deepEqual(ui.rows,[row('Keep',6,['5','neighbor'])]);
  assert.deepEqual(ui.parent,[row('ParentOnly',4,'7')]);
  assert.equal(ui.gestures.filter(action=>action==='done').length,3);
  assert.equal(ui.gestures.filter(action=>action==='open').length,6);
  assert.equal(ui.gestures.some(action=>/save/i.test(action)),false);
});

function row(name,type,value,source=null) {
  return {id:name,name,label:name,type,value,source,metadata:[null,false]};
}

function variablePage({rows=[],sources=[],auto=false,hidden=false,relinks={},lockedEditor=false,compactIds=false,
  linkRemoves,linkDisablesAutosync=false}={}) {
  const parent = [row('ParentOnly',4,'7')], gestures = [];
  let wizard, editor, dialog, menu, linksMode, mode, start, pending;
  let stored = structuredClone(rows);
  const control = (action,perform) => ({x:action,y:0,perform});
  const snapshot = () => ({rows:structuredClone(wizard),sources,autosync:auto,linksMode:!!linksMode});
  const page = {
    async evaluate(_inspect,{task,step,detail}) {
      mode = task.parameters;
      switch (step) {
        case 'start': return true;
        case 'release': return true;
        case 'target': return {guid:'port',visible:!hidden};
        case 'dismiss_hover': return null;
        case 'node_menu': return control('node_menu',()=>{menu='node';});
        case 'show': return control('show',()=>{hidden=false;menu=null;});
        case 'port_menu': return control('port_menu',()=>{menu='port';});
        case 'open': return control('open',()=>{
          menu=null;
          linksMode=false;
          wizard=structuredClone(stored).map((r,index)=>({...r,id:compactIds?index:r.id,source:r.source??relinks[r.name]??null}));
        });
        case 'surface': return editor?'editor':dialog??(wizard?'wizard':menu??'graph');
        case 'inventory': return snapshot();
        case 'row': return control('select',()=>{pending=detail.name;});
        case 'links_mode_active': return !!linksMode;
        case 'links_mode': return control('links_mode',()=>{linksMode=true;});
        case 'link_start':
          start = detail;
          return control('link_start');
        case 'link_end': return control('link_end',()=>{
          wizard.find(r=>r.name===detail.name).source=start.name;
          if (linkRemoves) wizard=wizard.filter(r=>r.name!==linkRemoves);
          if (linkDisablesAutosync) auto=false;
        });
        case 'clear_links': return control('clear_links',()=>{for(const r of wizard)r.source=null;});
        case 'clear_links_state': return wizard.every(r=>!r.source)?'cleared':null;
        case 'remove': return control('remove',()=>{
          wizard=wizard.filter(r=>r.name!==detail.name);
          auto=false;
        });
        case 'add': case 'edit':
          return control(step,()=>{editor={name:step==='edit'?pending:'',type:4,value:null};});
        case 'editor': return {type:editor.type,isNull:editor.value===null,disabled:lockedEditor};
        case 'value': return {x:'value',y:0,field:'value'};
        case 'name': return {x:'name',y:0,field:'name'};
        case 'label': return {x:'label',y:0,field:'label'};
        case 'toggle_null': return control('toggle_null',()=>{editor.value=editor.value===null?'0':null;});
        case 'type_picker': return control('type_picker');
        case 'type_choice': return control('type_choice',()=>{editor.type=detail;});
        case 'apply': return control('apply',()=>{
          const existing=wizard.find(r=>r.name===editor.name);
          if(existing) {existing.type=editor.type;existing.value=editor.value;}
          else wizard.push(row(editor.name,editor.type,editor.value));
          editor=null;
        });
        case 'done': return control('done',()=>{stored=structuredClone(wizard);wizard=null;});
        case 'close': return control('close',()=>{wizard=null;});
        case 'escape_editor': return true;
      }
      throw Error('Unexpected browser step '+step);
    },
    mouse:{
      async click(x) {gestures.push(x); ui.control?.perform?.();},
      async move(x) {ui.pointer=x;},
      async down() {},
      async up() {gestures.push(ui.pointer);ui.control?.perform?.();},
    },
    locator(field) {
      return {
        async count() {return 1;},
        async fill(value) {gestures.push('fill '+field);editor[field]=value;},
        async press() {},
      };
    },
    keyboard:{async press() {gestures.push('dismiss editor');editor=null;}},
    async waitForTimeout() {},
  };
  const ui = {page,gestures,parent,get rows(){return stored;}};
  const evaluate = page.evaluate;
  page.evaluate = async (...args) => {
    const result = await evaluate(...args);
    ui.control = result && typeof result==='object' && 'x' in result?result:null;
    return result;
  };
  return ui;
}

test('VAR-17 matches names case-insensitively and preserves a neighboring Variant across NULL and typed edits', async () => {
  const ui = variablePage({rows:[row('Keep',6,[5,'neighbor']),row('SubOnly',4,'12')]});
  const result = await runBrowser({kind:'submodel',change:'upsert',name:'subonly',type:'integer',value:null},ui.page);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(ui.rows,[row('Keep',6,[5,'neighbor']),row('SubOnly',4,null)]);
  assert.deepEqual(ui.parent,[row('ParentOnly',4,'7')]);
});

test('VAR-17 accepts the native ID renumbering of surviving Names on reopen', async () => {
  const ui = variablePage({rows:[row('SubOnly',4,'1'),row('Keep',6,[5,'neighbor'])],compactIds:true});
  const result = await runBrowser({kind:'submodel',change:'remove',name:'SubOnly'},ui.page);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(ui.rows.map(({id,...value})=>value),[{name:'Keep',label:'Keep',type:6,value:[5,'neighbor'],source:null,metadata:[null,false]}]);
});

test('VAR-13 reveals Input_ControlVar and verifies an unlinked default by reopening the wizard', async () => {
  const ui = variablePage({hidden:true,rows:[row('Threshold',4,'10')]});
  assert.equal((await runBrowser({kind:'control',change:'show'},ui.page)).status,'SUCCEEDED');
  const result = await runBrowser({kind:'control',change:'default',name:'Threshold',type:'integer',value:25},ui.page);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(ui.rows,[row('Threshold',4,'25')]);
  assert.equal(ui.gestures.filter(action=>action==='open').length,2);
  assert.equal(ui.gestures.filter(action=>action==='show').length,1);
  assert.equal(ui.gestures.some(action=>/save/i.test(action)),false);
});

test('VAR-13 refuses a connected variable or a disabled editor and closes its wizard', async () => {
  for (const [source,locked] of [['SourceThreshold',false],[null,true]]) {
    const original = row('Threshold',4,'10',source);
    const ui = variablePage({rows:[original],lockedEditor:locked});
    const result = await runBrowser({kind:'control',change:'default',name:'Threshold',type:'integer',value:25},ui.page);
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.ok(ui.gestures.includes('close'));
    assert.equal(ui.gestures.includes('dismiss editor'),locked);
    assert.equal(ui.gestures.some(action=>/fill|apply|done|save/i.test(action)),false);
    assert.deepEqual(ui.rows,[original]);
  }
});

test('VAR-19 adds an output, links in rbLinks and reads back deletion with autosync disabled', async () => {
  const ui = variablePage({rows:[row('Extra',4,'10')],sources:[{name:'Input',type:4}],auto:true});
  const base = {kind:'mapping',port:0};
  const added = await runBrowser({...base,change:'add',name:'Wanted',type:'integer',value:42},ui.page);
  assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));
  const linked = await runBrowser({...base,change:'link',name:'Wanted',source:'Input'},ui.page);
  assert.equal(linked.status,'SUCCEEDED',JSON.stringify(linked));
  assert.ok(ui.gestures.indexOf('links_mode')<ui.gestures.indexOf('link_end'));
  assert.equal(linked.output.source,'Input');
  const removed = await runBrowser({...base,change:'remove',name:'Extra'},ui.page);
  assert.equal(removed.status,'SUCCEEDED',JSON.stringify(removed));
  assert.equal(removed.output.autosync,false);
  assert.deepEqual(removed.output.links,[{name:'Wanted',source:'Input'}]);
  assert.deepEqual(ui.rows,[row('Wanted',4,'42','Input')]);
  assert.equal(ui.gestures.some(action=>/save/i.test(action)),false);
});

test('VAR-19 links with autosync and removes a separate output after Studio drops the passthrough', async () => {
  const extra = row('ExtraQa',4,'10');
  const target = row('TargetQa',4,'42');
  const ui = variablePage({rows:[row('SourceQa',4,'1','SourceQa'),extra,target],
    sources:[{name:'SourceQa',type:4}],auto:true,compactIds:true,
    linkRemoves:'SourceQa',linkDisablesAutosync:true});
  const base = {kind:'mapping',port:0};
  const link = {...base,change:'link',name:'TargetQa',source:'SourceQa'};
  const linked = await runBrowser(link,ui.page);
  assert.equal(linked.status,'SUCCEEDED',JSON.stringify(linked));
  assert.equal(linked.output.autosync,false);
  assert.deepEqual(linked.output.links,[{name:'TargetQa',source:'SourceQa'}]);
  assert.deepEqual(ui.rows.map(({name,value})=>({name,value})),[
    {name:'ExtraQa',value:'10'},{name:'TargetQa',value:'42'},
  ]);
  const operation = findStudioOp('dock_variables_mapping');
  const {browserTask} = operation.prepare({...request,...link},{studioWorkspace});
  const verify = operation.verifyCode({...browserTask,operationId:request.operation_id,deadline:Date.now()+2000});
  const verified = await runInNewContext(verify)(ui.page);
  assert.equal(verified.status,'SUCCEEDED',JSON.stringify(verified));
  assert.deepEqual(structuredClone(verified.output),linked.output);

  const removed = await runBrowser({...base,change:'remove',name:'ExtraQa'},ui.page);
  assert.equal(removed.status,'SUCCEEDED',JSON.stringify(removed));
  assert.deepEqual(removed.output.links,[{name:'TargetQa',source:'SourceQa'}]);
  assert.deepEqual(ui.rows.map(r=>r.name),['TargetQa']);
  assert.equal(ui.gestures.filter(action=>action==='open').length,5);
  assert.equal(ui.gestures.filter(action=>action==='done').length,2);
  assert.equal(ui.gestures.filter(action=>/save/i.test(action)).length,0);
});

test('VAR-19 removes the extra output first and then links with autosync off', async () => {
  const ui = variablePage({rows:[row('SourceQa',4,'1','SourceQa'),row('ExtraQa',4,'10'),row('TargetQa',4,'42')],
    sources:[{name:'SourceQa',type:4}],auto:true});
  const base = {kind:'mapping',port:0};
  const removed = await runBrowser({...base,change:'remove',name:'ExtraQa'},ui.page);
  assert.equal(removed.status,'SUCCEEDED',JSON.stringify(removed));
  assert.equal(removed.output.autosync,false);
  const linked = await runBrowser({...base,change:'link',name:'TargetQa',source:'SourceQa'},ui.page);
  assert.equal(linked.status,'SUCCEEDED',JSON.stringify(linked));
  assert.equal(linked.output.autosync,false);
  assert.deepEqual(linked.output.links,[{name:'TargetQa',source:'SourceQa'}]);
  assert.deepEqual(ui.rows,[row('SourceQa',4,'1'),row('TargetQa',4,'42','SourceQa')]);
  assert.equal(ui.gestures.filter(action=>/save/i.test(action)).length,0);
});

for (const [linkRemoves,auto] of [['ExtraQa',true],['SourceQa',false]])
test(`VAR-19 refuses to link when ${linkRemoves} disappears with autosync ${auto?'on':'off'}`, async () => {
  const original = [row('SourceQa',4,'1','SourceQa'),row('ExtraQa',4,'10'),row('TargetQa',4,'42')];
  const ui = variablePage({rows:original,sources:[{name:'SourceQa',type:4}],auto,linkRemoves});
  const result = await runBrowser({kind:'mapping',port:0,change:'link',name:'TargetQa',source:'SourceQa'},ui.page);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.message,'The output inventory changed beyond its links');
  assert.deepEqual(ui.rows,original);
  assert.equal(ui.gestures.filter(action=>/done|save/i.test(action)).length,0);
});

test('VAR-19 reports when Studio restores a cleared link on reopen', async () => {
  const ui = variablePage({rows:[row('Same',4,'10','Same')],sources:[{name:'Same',type:4}],relinks:{Same:'Same'}});
  const result = await runBrowser({kind:'mapping',change:'clear_links',port:'control'},ui.page);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.links,[{name:'Same',source:'Same'}]);
  assert.equal(result.output.link_count,1);
  assert.equal(result.output.auto_relinked,true);
  assert.equal(result.output.requested_state_reached,false);
  assert.ok(ui.gestures.includes('clear_links'));
});

for (const scenario of ['applied default','unchanged default','clear with native relink'])
test('actionRuntime revalidates a lost reply for '+scenario+' and blocks a new write until inspection', async () => {
  const clear = scenario==='clear with native relink';
  const changed = scenario!=='unchanged default';
  const expectedRows = clear?[row('Threshold',4,'10','Threshold')]:[row('Threshold',4,'25')];
  const ui = variablePage(clear?{rows:expectedRows,relinks:{Threshold:'Threshold'}}
    :{rows:[row('Threshold',4,changed?'10':'25')]});
  const issued = clear?{...request,kind:'mapping',change:'clear_links',port:'control'}
    :{...request,kind:'control',change:'default',name:'Threshold',type:'integer',value:25};
  const op = findStudioOp('dock_variables_mapping');
  let lost = false;
  const runtime = createActionRuntime({
    pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace,
    execute:async code=>{
      const result = await runInNewContext(code)(ui.page);
      if (!lost && result.action_key===op.action.action_key) {
        lost = true;
        throw Error('Lost original reply');
      }
      return structuredClone(result);
    },
  });
  const uncertain = await runtime.runStudioOp(op,issued);
  assert.equal(uncertain.status,'AMBIGUOUS');
  assert.equal(runtime.hasUnsettledWork(),true);
  assert.deepEqual(await runtime.runStudioOp(op,issued),uncertain);
  await assert.rejects(runtime.runStudioOp(op,{...issued,operation_id:'next'}),/pending Dock operation/);
  const inspected = await runtime.inspect({operationId:issued.operation_id});
  assert.equal(inspected.output.outcome.status,'SUCCEEDED',JSON.stringify(inspected));
  assert.equal(runtime.hasUnsettledWork(),false);
  assert.equal(inspected.output.outcome.output.changed,changed);
  if (clear) assert.equal(inspected.output.outcome.output.auto_relinked,true);
  assert.equal(ui.gestures.filter(action=>action==='open').length,changed?3:2);
  assert.equal(ui.gestures.filter(action=>action==='done').length,changed?1:0);
  if (!clear) assert.deepEqual(ui.rows,expectedRows);
  assert.equal(ui.gestures.some(action=>/save/i.test(action)),false);
});

for (const clear of [false,true])
test('CLI recovers interrupted readback after '+(clear?'clearing links that Studio reattaches':'setting the control default'), async t => {
  const ui = variablePage(clear
    ? {rows:[row('Same',4,'10','Same')],sources:[{name:'Same',type:4}],relinks:{Same:'Same'}}
    : {rows:[row('Threshold',4,'10')]});
  const evaluate = ui.page.evaluate;
  let failedReadback = false;
  let foreignPort = false;
  ui.page.evaluate = async (inspect,args) => {
    if (foreignPort && args.step==='target') return {visible:true,guid:'other-port'};
    if (!failedReadback && args.step==='inventory' && ui.gestures.includes('done')) {
      failedReadback = true;
      throw Error('Readback interrupted after Done');
    }
    return evaluate(inspect,args);
  };
  const directory = await mkdtemp(join(tmpdir(),'studio-mapping-recovery-'));
  t.after(() => rm(directory,{recursive:true,force:true}));
  const release = JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
  const {loginomUrl} = studioWorkspace;
  const origin = new URL(loginomUrl).origin;
  const metadata = structuredClone(studioWorkspace.metadata);
  const prepared = metadata.workspacePreparation;
  const workflow = prepared.state.workflow_ref;
  Object.assign(metadata,{client:'test',clientRevision:'d'.repeat(64),skillRevision:'a'.repeat(64),
    workflowRef:workflow,targetIdentity:prepared.state.target});
  Object.assign(prepared,{attempted:true,identity:JSON.stringify({intent:'new_draft'})});
  Object.assign(prepared.state,{created_draft:true,package_ref:{read_only:false,persisted:false,path:null}});

  const browser = new Server({name:'studio-fixture',version:'1'},{capabilities:{tools:{}}});
  browser.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
  browser.setRequestHandler(CallToolRequestSchema,async({params})=>{
    const code = params.arguments.code;
    let result;
    if (code.includes('function workspaceUiCapability(')) {
      result = {action_key:'workspace.observe',action_revision:'1',operation_id:'observe',phase:'observed',
        status:'SUCCEEDED',effect_possible:false,error:null,trace:[],
        output:{origin,loginom_build:'7.4.2',authenticated:true,workflow_ref:workflow,ui:{elements:[]}}};
    } else if (code.includes('async function closeOwnedPackage')) {
      const [options] = JSON.parse('['+code.slice(code.lastIndexOf(')(page,')+7,-1)+']');
      assert.equal(options.tabTid,workflow.tab_tid);
      assert.equal(options.cliDiscard,'unsaved_mutations');
      ui.gestures.push('close package');
      result = {version:1,session_id:'session',document_id:'doc',account:'test',package_path:null,
        status:'SUCCEEDED',package_closed:true,logged_out:true,unsaved_changes_discarded:true,
        unsaved_mutations_discarded:true,packages_before:1,packages_after:0,reason:null};
    } else {
      result = await runInNewContext(code)(ui.page);
    }
    return {content:[{type:'text',text:JSON.stringify(result)}]};
  });
  const [browserTransport,serverTransport] = InMemoryTransport.createLinkedPair();
  await browser.connect(serverTransport);
  const bridge = await createBridge({mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,
    loginomUrl,stateDir:directory,closeSavedPackageOnShutdown:true,
    actionManifestUri:release.actionManifestUri,actionManifestSha256:release.actionManifestSha256},
    {directory,metadata,artifactStore:await createArtifactStore({directory:join(directory,'input')}),save:async()=>{}},
    {browserTransport});
  const client = new Client({name:'studio-agent',version:'1'});
  const [agentTransport,bridgeTransport] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([bridge.server.connect(bridgeTransport),client.connect(agentTransport)]);
    const call = (name,args) => client.callTool({name,arguments:args});
    const edit = {...request,...(clear
      ? {kind:'mapping',change:'clear_links',port:'control'}
      : {kind:'control',change:'default',name:'Threshold',type:'integer',value:25})};
    const outcome = await call('dock_variables_mapping',edit);
    assert.equal(outcome.structuredContent?.status,'AMBIGUOUS',JSON.stringify(outcome));
    assert.deepEqual(ui.rows,clear?[row('Same',4,'10')]:[row('Threshold',4,'25')]);
    assert.equal(bridge.hasUnsettledWork(),true);
    const blocked = await call('dock_variables_mapping',{...edit,operation_id:'next'});
    assert.match(blocked.content[0].text,/pending Dock operation/);

    const inspected = JSON.parse((await call('dock_operation_inspect',{operation_id:edit.operation_id})).content[0].text);
    assert.deepEqual(inspected.output.recovery_options,['accept_observed_state'],JSON.stringify(inspected));
    const observation = JSON.parse((await call('dock_workspace_observe',{scope:'all'})).content[0].text);
    const recovery = {operation_id:edit.operation_id,
      observation_id:observation.output?.observation_id,
      strategy:'accept_observed_state',recovery_operation_id:'verify-edit'};
    foreignPort = true;
    const refused = await call('dock_operation_recover',{...recovery,recovery_operation_id:'verify-foreign'});
    assert.equal(JSON.parse(refused.content[0].text).request_rejected,true,JSON.stringify(refused));
    assert.equal(bridge.hasUnsettledWork(),true);
    assert.equal(ui.gestures.filter(action=>action==='open').length,2);
    foreignPort = false;
    const recovered = JSON.parse((await call('dock_operation_recover',recovery)).content[0].text);
    assert.equal(recovered.status,'SUCCEEDED',JSON.stringify(recovered));
    assert.equal(recovered.cleanup_complete,true);
    if (clear) {
      assert.equal(recovered.output.auto_relinked,true);
      assert.equal(recovered.output.requested_state_reached,false);
      assert.deepEqual(recovered.output.links,[{name:'Same',source:'Same'}]);
    }
    assert.equal(bridge.hasUnsettledWork(),false);
    assert.equal(ui.gestures.filter(action=>action==='open').length,3);
    if (!clear) assert.equal((await call('dock_variables_mapping',{...edit,operation_id:'next'})).structuredContent?.status,'SUCCEEDED');
    const closed = await bridge.close();
    assert.equal(closed.package_cleanup?.status,'SUCCEEDED',JSON.stringify(closed));
    assert.equal(closed.package_cleanup.package_closed,true);
    assert.equal(ui.gestures.filter(action=>action==='done').length,1);
    assert.equal(ui.gestures.filter(action=>action==='close package').length,1);
    assert.equal(ui.gestures.some(action=>/save/i.test(action)),false);
  } finally {
    await client.close();
    await bridge.close();
  }
});

const browserPath = process.env.LOGINOM_DOCK_TEST_BROWSER || chromium.executablePath();

test('the native browser guard rejects parent scope and cancels an x-item-disabled control editor', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t);
  const root = await runBrowser({kind:'submodel',change:'upsert',name:'SubOnly',type:'integer',value:1},page);
  assert.equal(root.status,'NOT_APPLIED',JSON.stringify(root));
  assert.match(root.error.message,/Enter the submodel/);
  const show = await runBrowser({kind:'control',change:'show'},page);
  assert.equal(show.status,'SUCCEEDED',JSON.stringify(show));
  const locked = await runBrowser({kind:'control',change:'default',name:'Threshold',type:'integer',value:25},page);
  assert.equal(locked.status,'NOT_APPLIED',JSON.stringify(locked));
  assert.match(locked.error.message,/locked/);
  assert.equal(locked.cleanup_complete,true);
  assert.equal(await page.locator('[role="dialog"]').count(),0);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),['show','open','edit','cancel editor','close wizard']);

  await page.evaluate(()=>{globalThis.testLockEditor=false;});
  const updated = await runBrowser({kind:'control',change:'default',name:'Threshold',type:'integer',value:25},page);
  assert.equal(updated.status,'SUCCEEDED',JSON.stringify(updated));
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures.slice(5)),
    ['open','edit','apply','done','open','close wizard']);
});

test('VAR-19 edits the target grid and promptly refuses links on a control port without a source', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t);
  assert.equal((await runBrowser({kind:'control',change:'show'},page)).status,'SUCCEEDED');
  await page.evaluate(()=>{globalThis.testLockEditor=false;globalThis.testHiddenLinks=true;});
  const mapping = {kind:'mapping',port:'control'};
  for (const input of [
    {kind:'control',change:'default',name:'Threshold',type:'integer',value:25},
    {...mapping,change:'remove',name:'Threshold'},
    {...mapping,change:'add',name:'ToC',type:'integer',value:3},
  ]) {
    const result = await runBrowser(input,page);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  }
  for (const input of [
    {...mapping,change:'link',name:'ToC',source:'SrcC'},
    {...mapping,change:'clear_links'},
  ]) {
    const result = await runBrowser(input,page);
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.match(result.error.message,/no connected variable source/i);
    assert.equal(result.cleanup_complete,true);
    assert.equal(await page.locator('[data-tid="MF;TF-1;WizrdMCF"]').count(),0);
    await page.evaluate(()=>{globalThis.testHiddenLinks=false;});
  }
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures.filter(action=>action==='done')),['done','done','done']);
});

test('VAR-19 clears connected sources through the target toolbar, then links to a different output', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t);
  assert.equal((await runBrowser({kind:'control',change:'show'},page)).status,'SUCCEEDED');
  await page.evaluate(()=>{globalThis.testConnectedSource=true;});
  const base = {kind:'mapping',port:'control'};
  const link = {...base,change:'link',name:'ToC',source:'SrcC'};
  const clear = {...base,change:'clear_links'};
  for (const toolbar of ['foreign','disabled']) {
    await page.evaluate(value=>{globalThis.testClearButton=value;},toolbar);
    const refused = await runBrowser(clear,page);
    assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
    if (toolbar==='foreign') {
      assert.match(refused.error.message,/Timed out waiting for clear_links.*btnOrderLinks.*redacted/);
      assert.doesNotMatch(refused.error.message,/btnPrivateFixture|btnTargetClearLinks/);
    } else assert.match(refused.error.message,/clear links button is disabled/i);
    assert.equal(refused.cleanup_complete,true);
  }
  await page.evaluate(()=>{globalThis.testClearButton='confirmation';});
  const cleared = await runBrowser(clear,page);
  assert.equal(cleared.status,'SUCCEEDED',JSON.stringify(cleared));
  assert.equal(cleared.output.requested_state_reached,true);
  assert.equal(cleared.output.autosync,true);
  assert.deepEqual(cleared.output.links,[]);

  const linked = await runBrowser(link,page);
  assert.equal(linked.status,'SUCCEEDED',JSON.stringify(linked));
  assert.deepEqual(linked.output.links,[{name:'ToC',source:'SrcC'}]);
  const locked = await runBrowser({kind:'control',change:'default',name:'ToC',type:'integer',value:25},page);
  assert.equal(locked.status,'NOT_APPLIED',JSON.stringify(locked));
  assert.equal(locked.cleanup_complete,true);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures.filter(action=>/clear|drag|apply|done|save/i.test(action))),
    ['clear links','confirm clear','done','drag link','done']);
});

test('VAR-19 waits for a Clear Links button with a nested TID after switching to Links mode', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t);
  assert.equal((await runBrowser({kind:'control',change:'show'},page)).status,'SUCCEEDED');
  await page.evaluate(()=>{
    globalThis.testConnectedSource=true;
    globalThis.testClearButton='delayed nested';
    globalThis.testClearPrompt='Loginom 7.4.2';
  });
  const result = await runBrowser({kind:'mapping',port:'control',change:'clear_links'},page);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.requested_state_reached,true);
  assert.deepEqual(result.output.links,[]);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),[
    'show','open','clear links','confirm clear','done','open','close wizard',
  ]);
});

test('VAR-19 reassigns an automatically restored link in one wizard opening and preserves its neighbors', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t);
  await page.setViewportSize({width:1280,height:1000});
  assert.equal((await runBrowser({kind:'control',change:'show'},page)).status,'SUCCEEDED');
  await page.evaluate(()=>{
    globalThis.testConnectedSource=true;
    globalThis.testAutoRelink=true;
    globalThis.testClearButton='text';
    globalThis.testClearPrompt=false;
  });
  const mapping = {kind:'mapping',port:'control'};
  const cleared = await runBrowser({...mapping,change:'clear_links'},page);
  assert.equal(cleared.status,'SUCCEEDED',JSON.stringify(cleared));
  assert.equal(cleared.output.auto_relinked,true);
  assert.equal(cleared.output.requested_state_reached,false);
  assert.deepEqual(cleared.output.links,[{name:'SrcC',source:'SrcC'},{name:'Keep',source:'Keep'}]);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),[
    'show','open','clear links','done','open','close wizard',
  ]);

  const link = {...mapping,change:'link',name:'ToC',source:'SrcC'};
  await page.evaluate(()=>{
    globalThis.testGestures.length=0;
    globalThis.testClearButton='alias';
    globalThis.testClearPrompt='Подтвердить';
  });
  const reassigned = await runBrowser(link,page);
  assert.equal(reassigned.status,'SUCCEEDED',JSON.stringify(reassigned));
  assert.deepEqual(reassigned.output.links,[{name:'ToC',source:'SrcC'},{name:'Keep',source:'Keep'}]);
  assert.equal(reassigned.output.autosync,true);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),[
    'open','clear links','confirm clear','drag link','drag link','done','open','close wizard',
  ]);
  const unchanged = await runBrowser(link,page);
  assert.equal(unchanged.status,'SUCCEEDED',JSON.stringify(unchanged));
  assert.equal(unchanged.output.changed,false);
  const defaultValue = {kind:'control',change:'default',type:'integer'};
  const locked = await runBrowser({...defaultValue,name:'ToC',value:25},page);
  assert.equal(locked.status,'NOT_APPLIED',JSON.stringify(locked));
  assert.equal(locked.cleanup_complete,true);
  const neighbor = await runBrowser({...defaultValue,name:'Unlinked',value:42},page);
  assert.equal(neighbor.status,'SUCCEEDED',JSON.stringify(neighbor));
  assert.equal(neighbor.output.changed,false);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures.filter(action=>/done|save|apply/i.test(action))),['done']);
});

test('VAR-19 replaces a link on the requested target when the new source is free', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t);
  await page.setViewportSize({width:1280,height:1000});
  assert.equal((await runBrowser({kind:'control',change:'show'},page)).status,'SUCCEEDED');
  await page.evaluate(()=>{
    globalThis.testConnectedSource=true;
    globalThis.testExtraSource=true;
    globalThis.testOtherCells=true;
    globalThis.testIgnoreDrop='SrcC';
  });
  const link = {kind:'mapping',port:'control',change:'link',name:'SrcC',source:'Keep'};
  const refused = await runBrowser(link,page);
  assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
  assert.match(refused.error.message,/requested mapping link was not verified/);
  assert.equal(refused.cleanup_complete,true);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),[
    'show','open','clear links','confirm clear','close wizard',
  ]);
  await page.evaluate(()=>{
    globalThis.testGestures.length=0;
    globalThis.testIgnoreDrop=null;
  });
  const replaced = await runBrowser(link,page);
  assert.equal(replaced.status,'SUCCEEDED',JSON.stringify(replaced));
  assert.deepEqual(replaced.output.links,[{name:'SrcC',source:'Keep'}]);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),[
    'open','clear links','confirm clear','drag link','done','open','close wizard',
  ]);
});

test('VAR-19 cleans up a timed-out editor and its modal mask before managed CLI closes an opened saved package', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t);
  const packagePath = '/test-account/result.lgp';
  await page.evaluate(path=>{
    globalThis.testLockEditor=false;
    globalThis.testTimeoutEditor=true;
    const {FMapTree:map} = bg.app.Application.FInstance.FMainForm;
    const receipt = __loginomDockPreparationV1.receipts.get('prepare');
    const pkg = Object.assign(receipt.packageNode,{PackageFileName:path,Package:{},HasRunningNodes:()=>false});
    map.PackageNodes = {Count:1,Items:()=>pkg};
    map.HasRunningNodes = ()=>false;
    map.FServerConnection.Session.IsPackageModified = ()=>false;
    map.ClosePackage = (target,force,check)=> {
      if (target!==pkg || force!==false || check!==true || document.querySelector('.x-mask,[role="dialog"],[role="alertdialog"]'))
        return false;
      globalThis.testGestures.push('close package');
      receipt.tab.remove();
      map.PackageNodes.Count=0;
      return true;
    };
    document.body.insertAdjacentHTML('beforeend',`
      <button data-tid="MF;cntMain;tlbMainToolbar;btnAvatar">test</button>
      <div data-tid="MF;AppMenuForm" hidden>
        <span data-tid="MF;AppMenuForm;p.h;p.t">test</span>
        <button data-tid="MF;AppMenuForm;btnLogOut">Log out</button>
      </div>
      <div data-tid="LoginForm;Login;edtUsername" hidden><input></div>`);
    const at = tid => document.querySelector('[data-tid='+JSON.stringify(tid)+']');
    const avatar = at('MF;cntMain;tlbMainToolbar;btnAvatar'), menu = at('MF;AppMenuForm');
    avatar.onclick = ()=>{menu.hidden=false;};
    at('MF;AppMenuForm;btnLogOut').onclick = ()=>{
      avatar.hidden=true;
      menu.hidden=true;
      at('LoginForm;Login;edtUsername').hidden=false;
    };
  },packagePath);
  const directory = await mkdtemp(join(tmpdir(),'studio-mapping-timeout-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const {resources} = await createBundledSkillFixture(t);
  const release = JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
  const browser = new Server({name:'studio-timeout-fixture',version:'1'},{capabilities:{tools:{}}});
  t.after(()=>browser.close());
  browser.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
  browser.setRequestHandler(CallToolRequestSchema,async({params})=>{
    const {code} = params.arguments;
    let value;
    if (code.includes('async function prepareWorkspace(')) {
      const {expectedBuild,profileId,platform} = JSON.parse(code.slice(code.lastIndexOf(')(page, ')+8,-1));
      const state = studioWorkspace.metadata.workspacePreparation.state;
      value = {...state,authenticated:true,target_verified:true,created_draft:false,ownership_verified:true,effect_possible:true,
        operation_id:'prepare',session_id:'session',target:{loginom_build:expectedBuild,profile_id:profileId,platform,browser:'chromium'},
        workflow_ref:{...state.workflow_ref,navigation_path:[]},package_ref:{path:packagePath,persisted:true,read_only:false}};
    } else if (code.includes('async function observeGeometry')) {
      value = {version:1,source:'prepare_same_browser_page',observed:{document_id:'doc'}};
    } else {
      const script = code.includes('function runVariablesMapping(') && code.includes('"operationId":"edit"')
        ? code.replace(/"deadline":\d+/, `"deadline":${Date.now()+2400}`) : code;
      value = await runInNewContext(script)(page);
    }
    return {content:[{type:'text',text:JSON.stringify(value)}]};
  });
  const [browserTransport,serverTransport] = InMemoryTransport.createLinkedPair();
  await browser.connect(serverTransport);
  const {loginomUrl} = studioWorkspace;
  const metadata = {sessionId:'session',client:'test',clientRevision:'d'.repeat(64),workspaceReady:false};
  const bridge = await createBridge({mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,resources,
    loginomUrl,stateDir:directory,closeSavedPackageOnShutdown:true,
    actionManifestUri:release.actionManifestUri,actionManifestSha256:release.actionManifestSha256},
  {directory,metadata,artifactStore:await createArtifactStore({directory:join(directory,'input')}),save:async()=>{}},{browserTransport});
  t.after(()=>bridge.close());
  const client = new Client({name:'studio-agent',version:'1'});
  t.after(()=>client.close());
  const [agentTransport,bridgeTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([bridge.server.connect(bridgeTransport),client.connect(agentTransport)]);
  const call = (name,args) => client.callTool({name,arguments:args});
  const ready = await call('dock_prepare',{intent:'open_package',package_path:packagePath,operation_id:'prepare'});
  assert.equal(metadata.workspaceReady,true,JSON.stringify(ready));
  const shown = await call('dock_variables_mapping',{...request,operation_id:'show',kind:'control',change:'show'});
  assert.equal(shown.structuredContent?.status,'SUCCEEDED',JSON.stringify(shown));
  const failed = await call('dock_variables_mapping',{...request,kind:'control',change:'default',name:'Threshold',type:'integer',value:25});
  const closed = await bridge.close();
  assert.equal(closed.package_cleanup?.status,'SUCCEEDED',JSON.stringify({failed,closed}));
  await closeManagedResources({bridge},[]);
  assert.equal(failed.structuredContent?.status,'NOT_APPLIED',JSON.stringify(failed));
  assert.equal(failed.structuredContent?.cleanup_complete,true);
  assert.match(failed.structuredContent?.error.message,/Timed out waiting for value/);
  assert.equal(closed.package_cleanup.package_closed,true);
  assert.equal(closed.package_cleanup.logged_out,true);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),
    ['show','open','edit','cancel editor','close wizard','confirm close','close package']);
});

test('VAR-17 uses the rendered port 4 of the entered submodel across create, edit and delete', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t,true);
  const variable = {kind:'submodel',change:'upsert',name:'SubOnly',type:'string',value:'sub-ok'};
  for (const [input,rows] of [
    [variable,[['SubOnly',5,'sub-ok']]],
    [{...variable,value:'sub-edited'},[['SubOnly',5,'sub-edited']]],
    [{kind:'submodel',change:'remove',name:'SubOnly'},[]],
  ]) {
    const result = await runBrowser(input,page,4000);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.port_guid,'submodel-port-4');
    assert.equal(result.cleanup_complete,true);
    assert.deepEqual(await page.evaluate(()=>globalThis.testLocalRows),rows);
    assert.deepEqual(await page.evaluate(()=>globalThis.testParentRows),[['ParentOnly',5,'parent']]);
  }
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),[
    'open','add','apply','done','open','close wizard',
    'open','edit','apply','done','open','close wizard',
    'open','remove','done','open','close wizard',
  ]);
});

test('VAR-17 dismisses its port menu when port 4 disappears before the wizard opens', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t,true);
  await page.evaluate(()=>{globalThis.testHidePortInMenu=true;});
  const op = findStudioOp('dock_variables_mapping');
  const runtime = createActionRuntime({
    pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace,
    execute:code=>runInNewContext(code)(page),
  });
  const result = await runtime.runStudioOp(op,{...request,kind:'submodel',change:'upsert',name:'SubOnly',type:'string',value:'sub-ok'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.match(result.error.message,/native variable port is unavailable/);
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.effect_possible,false);
  assert.equal(runtime.hasUnsettledWork(),false);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),['dismiss menu']);
});

async function openNativeVariablesPage(t,submodel=false) {
  const browser = await chromium.launch({executablePath:browserPath,headless:true});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:1280,height:720}});
  await page.route(studioWorkspace.loginomUrl,route=>route.fulfill({
    contentType:'text/html',
    body:'<!doctype html><meta charset="UTF-8"><body></body>',
  }));
  await page.goto(studioWorkspace.loginomUrl);
  await page.evaluate(nativeVariablesFixture,submodel);
  return page;
}

function nativeVariablesFixture(submodel) {
  const prefix = 'MF;TF-1';
  const wizardTid = prefix+';WizrdMCF';
  const formTid = wizardTid+';'+(submodel?'VariablesEditValuesWizard':'TuneVariablesMappingWizard');
  const editorTid = submodel?'EditVariableForm':'EditTuneVariableForm';
  document.body.dataset.tid = 'MF';
  const components = new Map();
  const gestures = globalThis.testGestures = [];
  globalThis.testLockEditor = !submodel;
  globalThis.testLocalRows = [];
  globalThis.testParentRows = [['ParentOnly',5,'parent']];
  const type = submodel?5:4;
  const variable = (Name,ID,DisplayValue) => ({ID,Name,DisplayName:Name,DataType:type,DisplayValue,ValueIsNull:false,OriginType:1});
  let stored = submodel?[]:[variable('Threshold',0,10)];
  const src = {isModel:true,data:variable('SrcC',0,20)};
  const keep = {isModel:true,data:variable('Keep',1,30)};
  let connected = false;
  const make = (parent,tid,text='',tag='div') => {
    const element = document.createElement(tag);
    element.id = 'fixture-'+components.size;
    element.style.cssText = 'display:block;width:240px;padding:4px;margin:4px';
    element.dataset.tid = tid;
    element.textContent = text;
    parent.append(element);
    components.set(element.id,{el:{dom:element}});
    return element;
  };
  const native = (element,implementation) => Object.assign(components.get(element.id),implementation);
  const backdrop = () => {
    const mask = make(document.body,'');
    mask.className = 'x-mask';
    mask.style.cssText = 'position:fixed;inset:0;z-index:10';
    return () => setTimeout(()=>mask.remove(),160);
  };
  const button = (parent,tid,text,click) => {
    const element = make(parent,tid,text,'button');
    element.onclick = click;
    return element;
  };
  class ModelForm {}
  class WizardModelComponentForm {}
  class WizardTreeNode {}
  class ModelNodeTreeNode {}
  class ModelInputPortsTreeNode {}
  class ModelOutputPortsTreeNode {}
  class ModelServiceNodeTreeNode {}
  class ModelPortTreeNode {}

  const connection = {Connected:true,UserName:'test',Session:{}};
  const pkg = {ReadOnly:false};
  const parentWorkflow = {ParentNode:pkg};
  const workflow = submodel?{ParentNode:{ParentNode:{ParentNode:parentWorkflow}}}:parentWorkflow;
  const tab = make(document.body,'tab');
  tab.classList.add('x-tab-active');
  const canvas = make(document.body,prefix+';ModelForm;cmpDiagram');
  const bodyTid = prefix+';Graph;'+(submodel?'Переменные_сценария':'Filter');
  const body = make(canvas,bodyTid,submodel?'Переменные сценария':'Filter','button');
  const node = {FGuid:'node',FLocked:false,data:{},FCell:{},FIconCls:submodel?'bg-vendor-icon-modelvariables':'bg-vendor-icon-filter'};
  const endpoint = {FGuid:submodel?'submodel-port-4':'control-port',FCell:{parent:node.FCell},FType:submodel?1:0,
    FSubType:submodel?3:4,FPortIndex:submodel?4:0,parent:node,data:{}};
  node.FPorts = [{FCollection:[endpoint]}];
  let port, alternateShape;
  if (submodel) {
    const portTid = bodyTid+';Output_Var-4';
    const parentGraph = make(document.body,prefix+';ParentGraph');
    make(make(parentGraph,bodyTid),portTid,'Parent port').oncontextmenu = event => {
      event.preventDefault();
      gestures.push('parent port');
      globalThis.testParentRows = [];
    };
    port = make(canvas,portTid,'Переменные пользователя','button');
    // mxGraph can retain the TID on a different SVG than the current shape.
    alternateShape = make(canvas,'', 'Alternate renderer');
    port.oncontextmenu = openMenu;
  }
  const graph = {
    container:canvas,
    view:{getState:cell=>({shape:{node:cell===node.FCell?body:alternateShape??port}})},
    getCellAt(x,y) {
      const bounds = canvas.getBoundingClientRect();
      const el = document.elementFromPoint(x+bounds.left,y+bounds.top);
      return el===port?endpoint.FCell:el===body?node.FCell:null;
    },
    getSelectionCells:()=>[node.FCell],
  };
  const model = Object.assign(new ModelForm(),{FDiagram:{FIsSubmodel:submodel,FNodes:{FCollection:[node]},FmxGraph:graph}});
  const controller = {FController:model,Node:{data:{node:workflow}}};
  const app = {
    Version:'7.4.2',ModelForm,WizardTreeNode,ModelNodeTreeNode,ModelInputPortsTreeNode,ModelOutputPortsTreeNode,ModelServiceNodeTreeNode,ModelPortTreeNode,
    Application:{FInstance:{FMainForm:{FMapTree:{FServerConnection:connection},Items:{Workspace:{getActiveTab:()=>({Controller:controller})}}}}},
  };
  globalThis.bg = {app};
  globalThis.Ext = {getCmp:id=>components.get(id)};
  globalThis.__loginomDockPreparationV1 = {document,id:'doc',receipts:new Map([['prepare',{
    phase:'verified', workflowId:'flow', request:'{"session":"session"}', tab, packageNode:pkg, nodeTargetWorkflowNode:workflow,
    stepSession:{account:'test',connection,nativeSession:connection.Session},
    ...(submodel?{navigationParentWorkflow:parentWorkflow}:{}),
  }]])};

  body.oncontextmenu = event => {
    event.preventDefault();
    const menu = make(document.body,'mn');
    model.FNodeContextMenu = native(menu,{});
    button(menu,'mn;mniShowControlVariablesPort','Показать порт управляющих переменных',()=>{
      gestures.push('show');
      menu.remove();
      port = make(canvas,bodyTid+';Input_ControlVar','Control','button');
      port.oncontextmenu = openMenu;
    });
  };
  function openMenu(event) {
    event.preventDefault();
    const menu = make(document.body,'mn');
    model.FPortContextMenu = native(menu,{});
    model.FCurrentPortMenu = endpoint;
    if (globalThis.testHidePortInMenu) {
      port.style.visibility = 'hidden';
      document.addEventListener('keydown',event=>{
        if (event.key!=='Escape') return;
        gestures.push('dismiss menu');
        menu.remove();
        port.style.visibility = '';
      },{once:true});
    }
    button(menu,'mn;mniConfigurePort','Настроить порт',()=>{
      gestures.push('open');
      menu.remove();
      openWizard();
    });
  }
  function openWizard() {
    canvas.style.display='none';
    const root = make(document.body,wizardTid);
    controller.FController = Object.assign(new WizardModelComponentForm(),{FView:{el:{dom:root}},FModelSocket:{}});
    if (submodel) {
      const loading = make(root,wizardTid+';loading','Загрузка');
      loading.classList.add('x-mask-msg');
      setTimeout(()=>{
        loading.remove();
        renderWizard(root);
      },150);
      return;
    }
    renderWizard(root);
  }
  function renderWizard(root) {
    const form = make(root,formTid);
    const nodeTree = Object.assign(submodel?new ModelServiceNodeTreeNode():new ModelNodeTreeNode(),
      {ParentNode:workflow,FGuid:node.FGuid,FModelNode:node.data});
    const group = Object.assign(submodel?new ModelOutputPortsTreeNode():new ModelInputPortsTreeNode(),{ParentNode:nodeTree});
    const portTree = Object.assign(new ModelPortTreeNode(),{ParentNode:group,FModelNodePort:endpoint.data});
    controller.Node.data.node = Object.assign(new WizardTreeNode(),{ParentNode:portTree});
    if (submodel) make(make(form,formTid+';colTargetDelete'),'').classList.add('x-mask');
    if (globalThis.testHiddenLinks) {
      const radio = make(form,formTid+';rbLinks');
      native(radio,{getValue:()=>false});
      radio.hidden = true;
      radio.style.display = 'none';
      make(form,formTid+';grdSourceColumns').style.display = 'none';
    }
    if (globalThis.testConnectedSource && !connected) {
      connected = true;
      stored = [{...src.data,ConnectedRecord:src},variable('ToC',1,10)];
      if (globalThis.testAutoRelink) stored.push({...variable('Keep',2,31),ConnectedRecord:keep},variable('Unlinked',3,42));
    }
    const sources = globalThis.testAutoRelink || globalThis.testExtraSource?[src,keep]:[src];
    let linksMode = false, dragged, sourceGrid, linksToggle;
    if (connected) {
      const radio = make(form,formTid+';rbLinks');
      native(radio,{getValue:()=>linksMode});
      linksToggle = button(radio,formTid+';rbLinks;DisplayEl','Связи',()=>{
        linksMode = true;
        sourceGrid.style.display = 'block';
      });
      native(make(form,formTid+';btnAutoSyncThroughColumns'),{pressed:true});
      sourceGrid = make(form,formTid+';grdSourceColumns');
      sourceGrid.style.display = 'none';
      const sourceRows = new Map();
      for (const record of sources) {
        const name = record.data.Name;
        const sourceRow = make(sourceGrid,formTid+';source_row_'+name,name);
        sourceRows.set(record,sourceRow);
        const key = globalThis.testOtherCells?'colSourceVariable_':'colSourceName_';
        const cell = make(sourceRow,formTid+';'+key+name,name);
        cell.classList.add('x-grid-cell');
        cell.onpointerdown = ()=>{dragged=record;};
      }
      native(sourceGrid,{
        getStore:()=>({isLoading:()=>false,getCount:()=>sources.length,getData:()=>({items:sources})}),
        getView:()=>({getNode:record=>sourceRows.get(record),getRecord:element=>sources.find(record=>sourceRows.get(record)===element)}),
      });
    }
    const grid = make(form,formTid+';grdTargetColumns');
    const rendered = new Map();
    let selected = [];
    const renderRow = data => {
      for (const [element,record] of rendered) if (record.data.ID===data.ID) {
        rendered.delete(element);
        element.remove();
      }
      const record = {isModel:true,data};
      const rowElement = make(grid,formTid+';row_'+data.Name,data.Name);
      rendered.set(rowElement,record);
      rowElement.onclick = ()=>{selected=[record];};
      const key = globalThis.testOtherCells?'colTargetVariable_':'colDisplayName_';
      const nameCell = make(rowElement,formTid+';'+key+data.Name,data.Name);
      nameCell.classList.add('x-grid-cell');
      nameCell.onpointerup = ()=>{
        const source = dragged;
        dragged = null;
        if (globalThis.testIgnoreDrop===data.Name) return;
        if (!source || record.data.ConnectedRecord || [...rendered.values()].some(row=>row.data.ConnectedRecord===source)) return;
        record.data.ConnectedRecord = source;
        gestures.push('drag link');
      };
      const cell = make(rowElement,formTid+';colTargetDelete_'+data.Name);
      make(cell,formTid+';deleteIcon','','img').onclick = () => {
        gestures.push('remove');
        rendered.delete(rowElement);
        rowElement.remove();
      };
    };
    for (const data of stored) {
      const restored = globalThis.testAutoRelink && sources.find(record=>record.data.Name===data.Name
        && !stored.some(row=>row.ConnectedRecord===record));
      renderRow({...data,ConnectedRecord:data.ConnectedRecord??(restored || null)});
    }
    native(grid,{
      getStore:()=>({isLoading:()=>false,getCount:()=>rendered.size,getData:()=>({items:[...rendered.values()]})}),
      getView:()=>({getNode:record=>[...rendered].find(([,candidate])=>candidate===record)?.[0],getRecord:element=>rendered.get(element)}),
      getSelectionModel:()=>({getSelection:()=>selected}),
    });
    const renderClearButton = () => {
      const toolbarTid = formTid+';tlbTarget';
      const foreign = globalThis.testClearButton==='foreign';
      if (foreign) {
        for (const suffix of ['btnOrderLinks','btnPrivateFixture']) {
          button(form,toolbarTid+';'+suffix,'Other control',()=>gestures.push('unexpected click')).classList.add('x-btn');
        }
      }
      const toolbar = make(foreign?root:form,toolbarTid);
      const alias = globalThis.testClearButton==='alias';
      const clear = button(toolbar,toolbarTid+';'+(alias?'btnClearLinks':'btnTargetClearLinks'),alias?'×':'Удалить все связи',()=>{
        gestures.push(foreign?'foreign clear':'clear links');
        const title = globalThis.testClearPrompt??'Подтвердить';
        const clearRows = () => {
          for (const {data} of rendered.values()) data.ConnectedRecord = null;
        };
        if (title===false) return clearRows();
        const dialog = make(document.body,'msgbox',title+' Вы действительно хотите удалить все связи?');
        dialog.setAttribute('role','alertdialog');
        button(dialog,'msgbox;tlb;yes','Да',()=>{
          clearRows();
          gestures.push('confirm clear');
          dialog.remove();
        });
        button(dialog,'msgbox;tlb;no','Нет',()=>dialog.remove());
      });
      clear.classList.add('x-btn');
      native(clear,{isXType:xtype=>xtype==='button'});
      clear.disabled = globalThis.testClearButton==='disabled';
      if (globalThis.testClearButton==='text') clear.removeAttribute('data-tid');
      if (globalThis.testClearButton==='delayed nested') {
        const label = document.createElement('span');
        label.dataset.tid = clear.dataset.tid;
        label.textContent = clear.textContent;
        clear.removeAttribute('data-tid');
        clear.replaceChildren(label);
      }
    };
    if (connected) {
      if (globalThis.testClearButton==='delayed nested')
        linksToggle.addEventListener('click',()=>setTimeout(renderClearButton,200),{once:true});
      else renderClearButton();
    }
    const openEditor = edit => {
      const record = selected[0];
      gestures.push(edit?'edit':'add');
      const clearMask = globalThis.testTimeoutEditor ? backdrop() : null;
      const modal = make(document.body,editorTid);
      modal.setAttribute('role','dialog');
      if (clearMask) modal.style.cssText += ';position:relative;z-index:11';
      native(modal,{$className:'bg.wizards.variables.view.EditVariableForm',Controller:{}});
      const field = (name,value)=>native(make(modal,editorTid+';'+name),{getValue:()=>value});
      const inputField = (parent,key,value) => {
        const wrapper = make(parent,editorTid+';'+key);
        const input = make(wrapper,editorTid+';'+key+';InputEl','','input');
        input.value = value;
        native(wrapper,{inputEl:{dom:input},getValue:()=>input.value});
        return input;
      };
      const typeField = field('cbxDataType',type);
      if (globalThis.testLockEditor) typeField.el.dom.classList.add('x-item-disabled');
      field('cbxNullValue',false);
      const name = inputField(modal,'edtName',edit?record.data.Name:'');
      const label = inputField(modal,'edtDisplayName',edit?record.data.DisplayName:'');
      button(modal,editorTid+';btnCancel','Отмена',()=>{gestures.push('cancel editor');modal.remove();clearMask?.();});
      const panel = make(modal,editorTid+';pgcValue');
      const input = inputField(panel,'pgcValue;'+(submodel?'txt':'Int64Field'),edit?String(record.data.DisplayValue):'');
      if (clearMask) input.style.display='none';
      button(modal,editorTid+';btnApply','Применить',()=>{
        gestures.push('apply');
        const id = edit ? record.data.ID : Math.max(-1,...[...rendered.values()].map(({data})=>data.ID))+1;
        renderRow({...variable(name.value,id,submodel?input.value:Number(input.value)),DisplayName:label.value});
        modal.remove();
      });
    };
    button(form,formTid+';btnEditMappingColumn','Изменить',()=>openEditor(true));
    button(form,formTid+';btnAddMappingColumn','Добавить',()=>openEditor(false));
    const returnToGraph = () => {
      root.remove();
      canvas.style.display='block';
      controller.FController=model;
      controller.Node.data.node=workflow;
    };
    button(root,wizardTid+';btnClose','Закрыть',()=>{
      gestures.push('close wizard');
      if (!globalThis.testTimeoutEditor) return returnToGraph();
      const clearMask = backdrop();
      const dialog = make(document.body,'msgbox','Подтвердить Вы действительно хотите закрыть мастер настройки?');
      dialog.setAttribute('role','alertdialog');
      dialog.style.cssText += ';position:relative;z-index:11';
      button(dialog,'msgbox;tlb;yes','Да',()=>{
        gestures.push('confirm close');
        dialog.remove();
        returnToGraph();
        clearMask();
      });
      button(dialog,'msgbox;tlb;no','Нет',()=>{dialog.remove();clearMask();});
    });
    button(root,wizardTid+';btnDone','Готово',()=>{
      gestures.push('done');
      stored=[...rendered.values()].map(({data})=>data);
      if (submodel) globalThis.testLocalRows=stored.map(data=>[data.Name,data.DataType,data.DisplayValue]);
      returnToGraph();
    });
    button(root,'Save','Save',()=>gestures.push('unexpected save'));
    button(root,'SaveAs','Save As',()=>gestures.push('unexpected save as'));
  }
}
