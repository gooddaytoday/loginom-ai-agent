import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {createContext,runInContext,runInNewContext} from 'node:vm';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {actionReply,createBridge} from '../lib/bridge.mjs';
import {boundedUserToolReply} from '../lib/user-response-budget.mjs';
import {compactActionResult} from '../lib/user-results.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {closeManagedResources} from '../../src/managed-resources-close.mjs';
import {createBundledSkillFixture} from './support/bundled-skill-fixture.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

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
  if (input.change==='find') {
    const context = createContext({page,__end__:()=>{}});
    assert.equal(runInContext('typeof TextEncoder',context),'undefined');
    return structuredClone(await runInContext(code,context));
  }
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

test('date writes refuse fractional seconds before acting and preserve valid seconds', async () => {
  const ui = variablePage();
  const base = {kind:'scenario',change:'upsert',name:'When',type:'datetime'};
  const date = '2024-02-29T03:04:05';
  for (const value of [date+'.123','2026-02-31T03:04:05']) {
    await assert.rejects(runBrowser({...base,value},ui.page),/declared variable type/);
    await assert.rejects(runBrowser({...base,type:'variant',value:{type:'datetime',value}},ui.page),/declared variable type/);
  }
  assert.deepEqual(ui.gestures,[]);
  for (const value of [date,date+'.000']) {
    const result = await runBrowser({...base,value},ui.page);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(ui.rows,[row('When',2,date+'.000')]);
  }
  assert.equal(ui.gestures.filter(action=>action==='done').length,1);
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
        case 'closed_wizard': return !wizard?true:null;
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
        case 'autosync_state': return auto;
        case 'set_autosync': return control('set_autosync',()=>{auto=!auto;});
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
        async fill(value) {
          gestures.push('fill '+field);
          editor[field] = field==='value' && editor.type===2 && value.length===19 ? value+'.000' : value;
        },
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
  assert.equal(result.error.message,'The output inventory changed beyond its links [stage=inventory cleanup=ok]');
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

test('a prepared root scenario can add and remove a NULL local override', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t,'scenario');
  await page.evaluate(()=>{globalThis.testLockAfterDone=true;});
  const input = {kind:'scenario',name:'Override'};
  const added = await runBrowser({...input,change:'upsert',type:'string',value:null},page,5000);
  assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));
  assert.deepEqual(await page.evaluate(()=>globalThis.testLocalRows),[['Override',5,null]]);
  const removed = await runBrowser({...input,change:'remove'},page,5000);
  assert.equal(removed.status,'SUCCEEDED',JSON.stringify(removed));
  assert.deepEqual(await page.evaluate(()=>globalThis.testLocalRows),[]);
});

test('renaming a local variable releases its old Name without changing its NULL', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t,'scenario');
  const input = {kind:'scenario',name:'Override'};
  assert.equal((await runBrowser({...input,change:'upsert',type:'string',value:null},page)).status,'SUCCEEDED');
  const renamed = await runBrowser({...input,change:'rename',new_name:'LocalOnly'},page);
  assert.equal(renamed.status,'SUCCEEDED',JSON.stringify(renamed));
  assert.deepEqual(await page.evaluate(()=>globalThis.testLocalRows),[['LocalOnly',5,null]]);
  assert.equal((await runBrowser({...input,change:'remove'},page)).output.changed,false);
});

test('hiding an unconnected control port preserves its defaults when it is shown again', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t);
  const control = change => runBrowser({kind:'control',change},page);
  const shown = await control('show');
  assert.equal(shown.status,'SUCCEEDED',JSON.stringify(shown));
  const hidden = await control('hide');
  assert.equal(hidden.status,'SUCCEEDED',JSON.stringify(hidden));
  assert.equal(hidden.output.port_guid,shown.output.port_guid);
  assert.equal((await control('hide')).output.changed,false);
  assert.equal((await control('show')).status,'SUCCEEDED');
  const unchanged = await runBrowser({kind:'control',change:'default',name:'Threshold',type:'integer',value:10},page);
  assert.equal(unchanged.status,'SUCCEEDED',JSON.stringify(unchanged));
  assert.equal(unchanged.output.changed,false);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),
    ['show','hide','show','open','close wizard']);
});

for (const settles of [true,false]) test(
  settles?'VARS-151 waits for the control mapping relation before linking'
    :'VARS-151 refuses a control mapping with a persistently imprecise unlinked Int64',
  {skip:!existsSync(browserPath)}, async t => {
    const page = await openNativeVariablesPage(t);
    assert.equal((await runBrowser({kind:'control',change:'show'},page)).status,'SUCCEEDED');
    await page.evaluate(settles=>{
      globalThis.testConnectedSource = true;
      globalThis.testExtraSource = true;
      globalThis.testUnsafeMappingValue = settles?'SrcC':'ToC';
    },settles);
    const result = await runBrowser({kind:'mapping',port:'control',change:'link',name:'ToC',source:'Keep'},page,5000);
    const gestures = await page.evaluate(()=>globalThis.testGestures);
    if (settles) {
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
      assert.deepEqual(result.output.links,[{name:'SrcC',source:'SrcC'},{name:'ToC',source:'Keep'}]);
      assert.deepEqual(gestures,['show','open','drag link','done','open','close wizard']);
    } else {
      assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.effect_possible,false);
      assert.equal(result.cleanup_complete,true);
      assert.equal(result.error.message,'A variable value cannot be verified without losing precision [stage=inventory cleanup=ok]');
      assert.deepEqual(gestures,['show','open','close wizard']);
    }
  },
);

test('one-shot synchronization reads back native pairs without enabling autosync', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t);
  assert.equal((await runBrowser({kind:'control',change:'show'},page)).status,'SUCCEEDED');
  await page.evaluate(()=>{
    globalThis.testConnectedSource = true;
    globalThis.testExtraSource = true;
    globalThis.testManualSync = true;
  });
  const result = await runBrowser({kind:'mapping',port:'control',change:'sync'},page,5000);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.autosync,false);
  assert.deepEqual(result.output.links,[{name:'SrcC',source:'SrcC'},{name:'Keep',source:'Keep'}]);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),
    ['show','open','sync','done','open','close wizard']);
});

test('sync replaces an orphaned automatic target and preserves its manual neighbor on reopen', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t);
  assert.equal((await runBrowser({kind:'control',change:'show'},page)).status,'SUCCEEDED');
  await page.evaluate(()=>{
    globalThis.testConnectedSource = true;
    globalThis.testExtraSource = true;
    globalThis.testManualSync = true;
    globalThis.testSyncDrops = 'Orphan';
  });
  const result = await runBrowser({kind:'mapping',port:'control',change:'sync'},page,5000);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.links,[{name:'SrcC',source:'SrcC'},{name:'Keep',source:'Keep'}]);
  const neighbor = await runBrowser({kind:'mapping',port:'control',change:'inspect',name:'ToC'},page,5000);
  assert.equal(neighbor.output.target?.description,'ручная цель');
  assert.equal(neighbor.output.target?.source,null);
  assert.equal(neighbor.output.target_count,3);
});

for (const inherited of [false,true]) {
  test('sync refuses to remove a '+(inherited?'derived':'manual')+' target with Required=false', {
    skip:!existsSync(browserPath),
  }, async t => {
    const page = await openNativeVariablesPage(t);
    assert.equal((await runBrowser({kind:'control',change:'show'},page)).status,'SUCCEEDED');
    await page.evaluate(inherited=>{
      globalThis.testConnectedSource = true;
      globalThis.testExtraSource = true;
      globalThis.testManualSync = true;
      globalThis.testSyncDrops = 'ToC';
      globalThis.testSyncNeighborDerived = inherited;
    },inherited);
    const result = await runBrowser({kind:'mapping',port:'control',change:'sync'},page,5000);
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),['show','open','sync','close wizard']);
  });
}

test('native Links toolbar auto-link prefers a compatible Name before case-insensitive label matches without adding targets or changing autosync', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t);
  assert.equal((await runBrowser({kind:'control',change:'show'},page)).status,'SUCCEEDED');
  await page.evaluate(()=>{
    globalThis.testConnectedSource = true;
    globalThis.testExtraSource = true;
    globalThis.testAutoLink = true;
    globalThis.testTargetAutoLink = true;
    globalThis.testAutoLinkLabels = true;
  });
  const result = await runBrowser({kind:'mapping',port:'control',change:'auto_link'},page,5000);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.autosync,true);
  assert.deepEqual(result.output.links,[{name:'SrcC',source:'SrcC'},{name:'ToC',source:'Other'},{name:'KEEP',source:'Keep'}]);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),
    ['show','open','auto link','done','open','close wizard']);
});

test('derived output excludes two rows and restores one linked source without changing the other exclusion', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t,'derived');
  const input = {kind:'derived_output',port:0,port_guid:'derived-port'};
  const inspect = await runBrowser({...input,change:'inspect'},page,5000);
  assert.equal(inspect.status,'SUCCEEDED',JSON.stringify(inspect));
  assert.equal(inspect.output.link_count,2);
  for (const name of ['SrcC','Keep']) {
    const excluded = await runBrowser({...input,change:'exclude',name},page,5000);
    assert.equal(excluded.status,'SUCCEEDED',JSON.stringify(excluded));
  }
  const both = await runBrowser({...input,change:'inspect'},page,5000);
  assert.equal(both.output.link_count,0);
  assert.equal(both.output.excluded_count,2);
  await page.evaluate(()=>{globalThis.testRetainTargetTotal = true;});
  const restored = await runBrowser({...input,change:'restore',name:'SrcC'},page,5000);
  assert.equal(restored.status,'SUCCEEDED',JSON.stringify(restored));
  assert.equal(restored.output.excluded_count,1);
  assert.deepEqual(restored.output.links,[{name:'SrcC',source:'SrcC'}]);
  assert.equal(await page.evaluate(()=>globalThis.testGestures.includes('unexpected save')),false);
});

test('derived output refuses restore without a source and can independently remove and sync an unused row', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t,'derived');
  const input = {kind:'derived_output',port:0,port_guid:'derived-port'};
  const request = {...input,name:'SrcC'};
  const removed = await runBrowser({...request,change:'remove'},page,5000);
  assert.equal(removed.status,'SUCCEEDED',JSON.stringify(removed));
  assert.equal(removed.output.autosync,false);
  const synced = await runBrowser({...input,change:'sync'},page,5000);
  assert.equal(synced.status,'SUCCEEDED',JSON.stringify(synced));
  assert.equal(synced.output.link_count,2);
  assert.equal(synced.output.autosync,false);
  assert.equal((await runBrowser({...request,change:'exclude'},page,5000)).status,'SUCCEEDED');
  await page.evaluate(()=>{globalThis.testMissingOutputSource = true;});
  const refused = await runBrowser({...request,change:'restore'},page,5000);
  assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
  const readback = await runBrowser({...request,change:'inspect'},page,5000);
  assert.equal(readback.output.target?.group,'Исключенные');
  assert.equal(readback.output.excluded_count,1);
});

for (const scope of ['derived-socket','calculator','replacement']) {
  test('VARS-140 removes and resynchronizes a derived row in '+scope, {
    skip:!existsSync(browserPath),
  }, async t => {
    const page = await openNativeVariablesPage(t,scope);
    const input = {kind:'derived_output',port:0,port_guid:'derived-port'};
    const refused = await runBrowser({...input,port_guid:'foreign',change:'inspect'},page);
    assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
    assert.equal(refused.effect_possible,false);
    assert.equal(refused.cleanup_complete,true);
    assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),[]);
    if (scope!=='replacement') {
      await page.evaluate(()=>{globalThis.testReplacePortShape = true;});
      for (const [change,name] of [['inspect'],['exclude','Keep'],['restore','Keep']]) {
        const result = await runBrowser({...input,change,...(name?{name}:{})},page,5000);
        assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
        assert.equal(result.cleanup_complete,true);
        assert.equal(result.output.excluded_count,change==='exclude'?1:0);
      }
    }
    const removed = await runBrowser({...input,change:'remove',name:'SrcC'},page,5000);
    assert.equal(removed.status,'SUCCEEDED',JSON.stringify(removed));
    assert.equal(removed.cleanup_complete,true);
    const synced = await runBrowser({...input,change:'sync'},page,5000);
    assert.equal(synced.status,'SUCCEEDED',JSON.stringify(synced));
    assert.equal(synced.cleanup_complete,true);
    assert.equal(synced.output.autosync,false);
    assert.deepEqual(synced.output.links,[{name:'Keep',source:'Keep'},{name:'SrcC',source:'SrcC'}]);
  });
}

for (const [mode,description] of [
  ['abort','cancels the wizard after Done raises AbortException'],
  ['flag','cancels the wizard when Done sets only IgnoreAbortExceptions'],
  ['blocked_close','reports an uncertain effect when closing the rejected wizard fails'],
  ['before_done','refuses to click Done when the wizard already reports an error'],
]) {
  test('VARS-144 '+description, {skip:!existsSync(browserPath)}, async t => {
    const page = await openNativeVariablesPage(t,'calculator');
    await page.evaluate(mode=>{globalThis.testWizardError=mode;},mode);
    const input = {kind:'derived_output',port:0,port_guid:'derived-port',name:'CalcResult'};
    const result = await runBrowser({...input,change:'remove'},page,10000);
    const blocked = mode==='blocked_close';
    const beforeDone = mode==='before_done';
    assert.equal(result.error?.message,blocked
      ? 'The owned Studio control is disabled [stage=close cleanup=close]'
      : beforeDone
        ? 'The variable wizard already reports a validation error [stage=done cleanup=ok]'
        : 'Studio rejected saving the variable port changes [stage=done cleanup=ok]',JSON.stringify(result));
    assert.equal(result.status,blocked?'AMBIGUOUS':'NOT_APPLIED');
    assert.equal(result.error.code,blocked?'VARIABLE_MAPPING_UNCONFIRMED':'VARIABLE_MAPPING_REFUSED');
    assert.equal(result.phase,blocked?'unverified':'preconditions');
    assert.equal(result.effect_possible,blocked);
    assert.equal(result.cleanup_complete,!blocked);
    assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),[
      'open','remove',...(beforeDone?[]:['done']),...(blocked?[]:['close wizard','confirm close']),
    ]);
    assert.equal(await page.evaluate(()=>globalThis.__loginomDockPreparationV1.variablesMappingReceipts.size),0);
    if (!blocked) {
      const after = await runBrowser({...input,change:'inspect'},page,5000);
      assert.equal(after.status,'SUCCEEDED',JSON.stringify(after));
      assert.equal(after.output.target.name,'CalcResult');
    }
  });
}

for (const timeout of [false,true]) {
  test('C11 '+(timeout?'reports unfinished rollback at the cleanup deadline':'waits for rollback before post-refusal inspect'), {
    skip:!existsSync(browserPath),
  }, async t => {
    const page = await openNativeVariablesPage(t,'calculator');
    await page.evaluate(timeout=>{
      globalThis.testWizardError = 'abort';
      globalThis.testThreeOutputPairs = true;
      globalThis.testRollback = timeout?'manual':'delayed';
    },timeout);
    const input = {kind:'derived_output',port:0,port_guid:'derived-port',name:'CalcResult'};
    const result = await runBrowser({...input,change:'remove'},page,timeout?4000:8000);
    if (timeout) {
      assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
      assert.equal(result.error.code,'VARIABLE_MAPPING_UNCONFIRMED');
      assert.equal(result.effect_possible,true);
      assert.equal(result.cleanup_complete,false);
      assert.match(result.error.message,/\[stage=closed_wizard cleanup=closed_wizard\]$/);
      assert.equal(await page.evaluate(()=>globalThis.bg.EndOperationExNotify===globalThis.testOriginalEndOperation),false);
      await page.evaluate(()=>globalThis.testCompleteRollback());
      await page.waitForFunction(()=>globalThis.bg.EndOperationExNotify===globalThis.testOriginalEndOperation);
    } else {
      assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.error.code,'VARIABLE_MAPPING_REFUSED');
      assert.equal(result.error.message,'Studio rejected saving the variable port changes [stage=done cleanup=ok]');
      assert.equal(result.effect_possible,false);
      assert.equal(result.cleanup_complete,true);
      assert.equal(await page.evaluate(()=>globalThis.bg.EndOperationExNotify===globalThis.testOriginalEndOperation),true);
      const observed = await runBrowser({...input,change:'inspect'},page,5000);
      assert.equal(observed.status,'SUCCEEDED',JSON.stringify(observed));
      assert.equal(observed.output.target.name,'CalcResult');
      assert.equal(observed.output.target_count,3);
      assert.deepEqual([observed.output.source_count,observed.output.link_count],[3,3]);
      assert.deepEqual(observed.output.links,[
        {name:'SrcC',source:'SrcC'},{name:'Keep',source:'Keep'},{name:'CalcResult',source:'CalcResult'},
      ]);
    }
    assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),[
      'open','remove','done','close wizard','confirm close','end cancel','rollback complete',
      ...(timeout?[]:['open','close wizard']),
    ]);
  });
}

for (const [description,cancel,mode,retry] of [
  ['reports uncertain cleanup when the server rejects cancellation',true,'reject',false],
  ['reports an uncertain effect when the server rejects Done',false,'reject',false],
  ['allows a new operation after a rejected cancellation',true,'reject',true],
  ['reports uncertain cleanup when ending the operation throws',true,'throw',false],
]) {
  test('C12 '+description, {skip:!existsSync(browserPath)}, async t => {
    const page = await openNativeVariablesPage(t,'calculator');
    await page.evaluate(({cancel,mode})=>{
      if (cancel) globalThis.testWizardError = 'abort';
      globalThis.testThreeOutputPairs = true;
      globalThis.testRollback = mode;
    },{cancel,mode});
    const input = {kind:'derived_output',port:0,port_guid:'derived-port',name:'CalcResult',change:'remove'};
    const result = await runBrowser(input,page,10000);
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.equal(result.error.code,'VARIABLE_MAPPING_UNCONFIRMED');
    assert.equal(result.effect_possible,true);
    assert.equal(result.cleanup_complete,false);
    assert.equal(result.error.message,
      'Studio failed to finish closing the variable wizard [stage=closed_wizard cleanup=closed_wizard]');
    const gestures = ['open','remove','done',
      ...(cancel?['close wizard','confirm close','end cancel']:['end done'])];
    assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),gestures);
    const restored = () => page.evaluate(()=>globalThis.bg.EndOperationExNotify===globalThis.testOriginalEndOperation
      && !Object.hasOwn(globalThis.bg,Symbol.for('loginom-dock.end-op-observer.v1')));
    assert.equal(await restored(),true);
    if (retry) {
      await page.evaluate(()=>{
        globalThis.testWizardError = null;
        globalThis.testRollback = 'resolve';
      });
      const after = await runBrowser(input,page,8000);
      assert.equal(after.status,'SUCCEEDED',JSON.stringify(after));
      assert.equal(after.effect_possible,true);
      assert.equal(after.cleanup_complete,true);
      assert.equal(await restored(),true);
      assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),
        [...gestures,'open','remove','done','end done','open','close wizard']);
    }
  });
}

for (const [mode,expected] of [['stale',3],['disabled',0],['populated',3]]) {
  test('C11 inspects engine output with '+mode+' sources', {skip:!existsSync(browserPath)}, async t => {
    const page = await openNativeVariablesPage(t,'calculator');
    await page.evaluate(mode=>{
      globalThis.testThreeOutputPairs = true;
      globalThis.testRefreshSource = mode;
    },mode);
    const result = await runBrowser({kind:'derived_output',port:0,port_guid:'derived-port',name:'CalcResult',change:'inspect'},page,5000);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(result.output.changed,false);
    assert.equal(result.output.target_count,3);
    assert.equal(result.output.target.name,'CalcResult');
    assert.equal(result.output.source_count,expected);
    assert.equal(result.output.link_count,expected);
    assert.deepEqual(result.output.links,expected?[
      {name:'SrcC',source:'SrcC'},{name:'Keep',source:'Keep'},{name:'CalcResult',source:'CalcResult'},
    ]:[]);
    assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),[
      'open',...(mode==='stale'?['refresh sources','refresh complete']:[]),'close wizard',
    ]);
  });
}

for (const tooltip of [true,false]) {
  test('C11 '+(tooltip?'moves the cursor off a port tooltip before opening the wizard':'refuses a foreign port overlay'), {
    skip:!existsSync(browserPath),
  }, async t => {
    const page = await openNativeVariablesPage(t,'calculator');
    await page.evaluate(tooltip=>globalThis.testCoverOutputPort(tooltip),tooltip);
    const result = await runBrowser({kind:'derived_output',port:0,port_guid:'derived-port',change:'inspect'},page,5000);
    const gestures = await page.evaluate(()=>globalThis.testGestures);
    if (tooltip) {
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
      assert.deepEqual(gestures,['move away','open','close wizard']);
    } else {
      assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.error.code,'VARIABLE_MAPPING_REFUSED');
      assert.equal(result.effect_possible,false);
      assert.equal(result.cleanup_complete,true);
      assert.match(result.error.message,/Timed out waiting for port_menu/);
      assert.deepEqual(gestures,[]);
    }
  });
}

test('derived output refuses a replacement shape when the hit resolves to another cell', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t,'derived-socket');
  await page.evaluate(()=>{
    globalThis.testReplacePortShape = true;
    globalThis.testForeignPortHit = true;
  });
  const result = await runBrowser({kind:'derived_output',port:0,port_guid:'derived-port',change:'inspect'},page,5000);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'VARIABLE_MAPPING_REFUSED');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.match(result.error.message,/\[stage=open cleanup=ok\]$/);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),['dismiss menu']);
});

test('derived output refuses a matching GUID at a different native index', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t,'calculator');
  await page.evaluate(()=>globalThis.testSetPortIndex(1));
  const result = await runBrowser({kind:'derived_output',port:0,port_guid:'derived-port',change:'inspect'},page);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.match(result.error.message,/admitted GUID and index/);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),[]);
});

test('derived output refuses to exclude a calculated row with the native button disabled', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t,'calculator');
  await page.evaluate(()=>{
    globalThis.testReplacePortShape = true;
    globalThis.testSetCalculatedOutput();
  });
  const input = {kind:'derived_output',port:0,port_guid:'derived-port',name:'SrcC'};
  const before = await runBrowser({...input,change:'inspect'},page,5000);
  assert.equal(before.status,'SUCCEEDED',JSON.stringify(before));
  assert.equal(before.output.target.origin_type,0);
  const result = await runBrowser({...input,change:'exclude'},page,5000);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'VARIABLE_MAPPING_REFUSED');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.match(result.error.message,/disabled \[stage=exclude cleanup=ok\]$/);
  const after = await runBrowser({...input,change:'inspect'},page,5000);
  assert.deepEqual(after,before);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),
    ['open','close wizard','open','close wizard','open','close wizard']);
});

for (const kind of ['automatic','manual','inherited','excluded']) test(
  'derived output sync '+(kind==='automatic'?'removes the stale automatic row':'preserves a protected '+kind+' row'), {
    skip:!existsSync(browserPath),
  }, async t => {
    const page = await openNativeVariablesPage(t,'derived');
    await page.evaluate(kind=>{
      globalThis.testDerivedSyncRow = kind;
      globalThis.testSyncDrops = 'Orphan';
    },kind);
    const input = {kind:'derived_output',port:0,port_guid:'derived-port'};
    const sync = await runBrowser({...input,change:'sync'},page,5000);
    if (kind==='automatic') {
      assert.equal(sync.status,'SUCCEEDED',JSON.stringify(sync));
      assert.equal(sync.output.autosync,true);
      assert.deepEqual(sync.output.links,[
        {name:'SrcC',source:'SrcC'},{name:'Keep',source:'Keep'},{name:'Other',source:'Other'},
      ]);
      assert.equal(sync.output.excluded_count,1);
      assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),['open','sync','done','open','close wizard']);
    } else {
      assert.equal(sync.status,'NOT_APPLIED',JSON.stringify(sync));
      assert.equal(sync.cleanup_complete,true);
      assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),['open','sync','close wizard']);
    }
  },
);

for (const occupied of [true,false]) test(
  `derived output sync validates removal of a stale automatic row with a ${occupied?'busy':'free'} namesake source`, {
    skip:!existsSync(browserPath),
  }, async t => {
    const page = await openNativeVariablesPage(t,'derived');
    await page.evaluate(occupied=>{
      globalThis.testDerivedSyncAmount = {occupied};
      globalThis.testSyncDrops = 'Amount';
      globalThis.testRetainTargetTotal = true;
    },occupied);
    const result = await runBrowser({kind:'derived_output',port:0,port_guid:'derived-port',change:'sync'},page,5000);
    if (occupied) {
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
      assert.deepEqual(result.output.links,[
        {name:'SrcC',source:'SrcC'},{name:'Keep',source:'Keep'},{name:'Manual',source:'AMOUNT'},
      ]);
      assert.equal(result.output.link_count,3);
      assert.equal(result.output.autosync,true);
    } else {
      assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.cleanup_complete,true);
      assert.match(result.error.message,/removed a protected output/);
    }
    assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),
      occupied?['open','sync','done','open','close wizard']:['open','sync','close wizard']);
  },
);

for (const [type,label,accepted] of [[3,'real',true],[6,'Variant',true],[5,'string',false]]) test(
  `derived output sync validates an unchanged integer to ${label} link`, {
    skip:!existsSync(browserPath),
  }, async t => {
    const page = await openNativeVariablesPage(t,'derived');
    await page.evaluate(type=>{
      globalThis.testDerivedSyncAmount = {occupied:true,type};
      globalThis.testSyncDrops = 'Amount';
    },type);
    const result = await runBrowser({kind:'derived_output',port:0,port_guid:'derived-port',change:'sync'},page,5000);
    if (accepted) {
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
      assert.deepEqual(result.output.links,[
        {name:'SrcC',source:'SrcC'},{name:'Keep',source:'Keep'},{name:'Manual',source:'AMOUNT'},
      ]);
      assert.equal(result.output.autosync,true);
    } else {
      assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.cleanup_complete,true);
      assert.match(result.error.message,/changed an existing output definition or link/);
    }
    assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),
      accepted?['open','sync','done','open','close wizard']:['open','sync','close wizard']);
  },
);

for (const [scope,input,name,remaining] of [
  ['scenario',{kind:'scenario'},'Drop','Keep'],
  ['input',{kind:'mapping',port:0},'ToC','SrcC'],
  ['derived',{kind:'derived_output',port:0,port_guid:'derived-port'},'SrcC','Keep'],
]) test(`a complete ${scope} target store can retain the pre-deletion total`, {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t,scope);
  if (scope==='scenario') {
    for (const name of ['Drop','Keep']) {
      const added = await runBrowser({...input,change:'upsert',name,type:'string',value:'qa'},page,5000);
      assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));
    }
  }
  await page.evaluate(()=>{globalThis.testRetainTargetTotal = true;});
  const removed = await runBrowser({...input,change:'remove',name},page,3500);
  assert.equal(removed.status,'SUCCEEDED',JSON.stringify(removed));
  assert.equal(removed.output.changed,true);
  const gestures = await page.evaluate(()=>globalThis.testGestures);
  assert.deepEqual(gestures.slice(-5),['open','remove','done','open','close wizard']);
  if (scope==='scenario') {
    assert.deepEqual(await page.evaluate(()=>globalThis.testLocalRows),[['Keep',5,'qa']]);
  } else {
    const observed = await runBrowser({...input,change:'inspect',name:remaining},page,5000);
    assert.equal(observed.status,'SUCCEEDED',JSON.stringify(observed));
    assert.equal(observed.output.target_count,1);
    assert.deepEqual(observed.output.links,[{name:remaining,source:remaining}]);
    assert.equal(observed.output.autosync,false);
  }
});

for (const state of ['partial','filtered','unloaded','paged','remote','buffered']) test(
  `a historical total cannot admit a ${state} target store after removal`, {
    skip:!existsSync(browserPath),
  }, async t => {
    const page = await openNativeVariablesPage(t,'derived');
    await page.evaluate(state=>{
      globalThis.testRetainTargetTotal = true;
      globalThis.testTargetStoreAfterRemove = state;
    },state);
    const input = {kind:'derived_output',port:0,port_guid:'derived-port'};
    const removed = await runBrowser({...input,change:'remove',name:'SrcC'},page,3500);
    assert.equal(removed.status,'NOT_APPLIED',JSON.stringify(removed));
    assert.equal(removed.effect_possible,false);
    assert.equal(removed.cleanup_complete,true);
    assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),['open','remove','close wizard']);
    const observed = await runBrowser({...input,change:'inspect'},page,5000);
    assert.equal(observed.status,'SUCCEEDED',JSON.stringify(observed));
    assert.equal(observed.output.target_count,2);
  },
);

test('Dock refuses derived inspection on builtin output 4 before opening the values wizard', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t,'scenario');
  const op = findStudioOp('dock_variables_mapping');
  const runtime = createActionRuntime({
    pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace,
    execute:code=>runInNewContext(code)(page),
  });
  const result = await runtime.runStudioOp(op,{...request,kind:'derived_output',change:'inspect',port:4,port_guid:'submodel-port-4'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(runtime.hasUnsettledWork(),false);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),[]);
  assert.equal(await page.locator('[data-tid="MF;TF-1;WizrdMCF"]').count(),0);
  const next = await runtime.runStudioOp(op,{...request,operation_id:'edit-values',kind:'scenario',change:'upsert',
    name:'Override',type:'string',value:null});
  assert.equal(next.status,'SUCCEEDED',JSON.stringify(next));
  assert.deepEqual(await page.evaluate(()=>globalThis.testLocalRows),[['Override',5,null]]);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),['open','add','apply','done','open','close wizard']);
});

test('mapping inspection reports an addressed target and its source without applying the wizard', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t);
  assert.equal((await runBrowser({kind:'control',change:'show'},page)).status,'SUCCEEDED');
  await page.evaluate(()=>{globalThis.testConnectedSource=true;});
  const result = await runBrowser({kind:'mapping',port:'control',change:'inspect',name:'srcc'},page);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.target,{name:'SrcC',display_name:'SrcC',type:4,source:'SrcC',origin_type:1});
  assert.equal(result.output.source_count,1);
  assert.equal(result.output.target_count,2);
  assert.equal(result.output.changed,false);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),['show','open','close wizard']);
});

test('mapping inspection distinguishes hidden Links mode from an empty link list', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t);
  assert.equal((await runBrowser({kind:'control',change:'show'},page)).status,'SUCCEEDED');
  await page.evaluate(()=>{globalThis.testHiddenLinks=true;});
  const result = await runBrowser({kind:'mapping',port:'control',change:'inspect'},page);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.links_available,false);
  assert.equal(result.output.target_count,1);
  assert.equal(result.output.autosync,undefined);
  assert.deepEqual(result.output.links,[]);
});

for (const change of ['inspect','find']) {
  test('VARS-128/133 '+change+' reports a broken pair alongside the healthy link', {
    skip:!existsSync(browserPath),
  }, async t => {
    const page = await openNativeVariablesPage(t,'input');
    await page.evaluate(()=>{globalThis.testBrokenMapping=true;});
    const base = {kind:'mapping',port:0};
    const filter = change==='inspect'?{name:'ToC'}:{side:'target',query:'toc'};
    const result = await runBrowser({...base,change,...filter},page,5000);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    validateActionParameters(findStudioOp('dock_variables_mapping').action.output_schema,result.output);
    assert.deepEqual(result.output.links,[
      {name:'SrcC',source:'SrcC'}, {name:'ToC',source:'MissingSource',broken:true},
    ]);
    if (change==='inspect') assert.equal(result.output.target.broken,true);
    else assert.deepEqual(result.output.matches,[{name:'ToC',display_name:'ToC'}]);
    const write = await runBrowser({...base,change:'remove',name:'ToC'},page,5000);
    assert.equal(write.status,'NOT_APPLIED',JSON.stringify(write));
    assert.deepEqual(await page.evaluate(()=>globalThis.testGestures.filter(action=>/remove|done|save/.test(action))),[]);
  });
}

test('mapping commands refuse a read-only prepared package before dispatch', () => {
  const {workspaceContext} = createStudioFixture({documentId:'doc',workflowId:'flow',readOnly:true});
  const op = findStudioOp('dock_variables_mapping');
  assert.throws(()=>op.prepare({...request,kind:'control',change:'hide'},workspaceContext),/writable workflow/);
});

test('cancelling removal declines the port prompt and verifies the row and its neighbor', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t);
  assert.equal((await runBrowser({kind:'control',change:'show'},page)).status,'SUCCEEDED');
  await page.evaluate(()=>{
    globalThis.testConnectedSource = true;
    globalThis.testConfirmRemove = true;
  });
  const result = await runBrowser({kind:'mapping',port:'control',change:'cancel_remove',name:'ToC'},page,5000);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.changed,false);
  assert.equal(result.output.autosync,true);
  assert.deepEqual(result.output.links,[{name:'SrcC',source:'SrcC'}]);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),
    ['show','open','remove','decline remove','close wizard','open','close wizard']);
});

for (const overlay of ['toast','msgbox','blocking']) {
  test('VARS-139 handles a warning toast with '+overlay, {
    skip:!existsSync(browserPath),
  }, async t => {
    const page = await openNativeVariablesPage(t,'input');
    await page.evaluate(overlay=>{
      globalThis.testRemoveWarning=overlay;
      globalThis.testConfirmRemove=overlay!=='toast';
    },overlay);
    const cancel = overlay==='msgbox';
    const result = await runBrowser({kind:'mapping',port:0,change:cancel?'cancel_remove':'remove',name:'ToC'},page,5000);
    const gestures = await page.evaluate(()=>globalThis.testGestures);
    if (overlay==='blocking') {
      assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
      assert.equal(result.cleanup_complete,false);
      assert.deepEqual(gestures,['open','remove']);
      return;
    }
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.changed,!cancel);
    assert.deepEqual(gestures,['open','remove',cancel?'decline remove':'done',...(cancel?['close wizard']:[]),'open','close wizard']);
  });
}

test('searching the native source filter matches its label and restores the original pairs', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t);
  assert.equal((await runBrowser({kind:'control',change:'show'},page)).status,'SUCCEEDED');
  await page.evaluate(()=>{
    globalThis.testConnectedSource = true;
    globalThis.testExtraSource = true;
    globalThis.testSourceFilter = true;
  });
  const result = await runBrowser({kind:'mapping',port:'control',change:'find',side:'source',query:'еТк'},page,5000);
  const gestures = await page.evaluate(()=>globalThis.testGestures);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify({result,gestures}));
  assert.equal(result.output.match_count,1);
  assert.equal(result.output.matches_truncated,false);
  assert.deepEqual(result.output.matches,[{name:'SrcC',display_name:'Метка источника'}]);
  assert.deepEqual(result.output.links,[{name:'SrcC',source:'SrcC'}]);
  assert.deepEqual(gestures,['show','open','filter','clear filter','close wizard']);
});

test('VARS-122 find returns after the owned node unlocks, then inspect succeeds immediately', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t,'input');
  await page.evaluate(()=>{globalThis.testLockAfterClose='transient'; globalThis.testSourceFilter=true;});
  const base = {kind:'mapping',port:0};
  const find = await runBrowser({...base,change:'find',side:'source',query:'еТк'},page,5000);
  const next = await runBrowser({...base,change:'inspect',name:'SrcC'},page);
  assert.equal(find.status,'SUCCEEDED',JSON.stringify(find));
  assert.equal(next.status,'SUCCEEDED',JSON.stringify(next));
  assert.deepEqual(find.output.matches,[{name:'SrcC',display_name:'Метка источника'}]);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures.filter(action=>/open|close|done|save/.test(action))),
    ['open','close wizard','open','close wizard']);
});

for (const state of ['locked','node','port','controller']) {
  test('VARS-122 cannot confirm cleanup if close leaves '+state, {
    skip:!existsSync(browserPath),
  }, async t => {
    const page = await openNativeVariablesPage(t,'input');
    await page.evaluate(state=>{globalThis.testLockAfterClose=state;},state);
    const result = await runBrowser({kind:'mapping',port:0,change:'inspect'},page,2400);
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.equal(result.cleanup_complete,false);
    assert.match(result.error.message,/\[stage=closed_wizard cleanup=(?:surface|closed_wizard)\]$/);
    assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),['open','close wizard']);
  });
}

test('VARS-122 refuses an initially locked node without opening a wizard', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t,'input');
  await page.evaluate(()=>globalThis.testLockNode());
  const result = await runBrowser({kind:'mapping',port:0,change:'inspect'},page);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.match(result.error.message,/requested unlocked native variable node/);
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),[]);
});

test('mapping diagnostics omit unexpected browser errors', async () => {
  const {page} = variablePage();
  const evaluate = page.evaluate.bind(page);
  const privateDetail = 'PRIVATE_BROWSER_DETAIL'.repeat(20);
  page.evaluate = (fn,input) => {
    if (input.step==='target') throw Error(privateDetail);
    return evaluate(fn,input);
  };
  const result = await runBrowser({kind:'mapping',port:0,change:'inspect'},page);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.message,'The Studio variable operation failed [stage=target cleanup=ok]');
});

test('target label search fits the public MCP reply with complete Unicode matches and adjacent links', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t);
  assert.equal((await runBrowser({kind:'control',change:'show'},page)).status,'SUCCEEDED');
  const label = 'Ставка'+'я漢👩‍💻e\u0301"\\\n\uD800'.repeat(82);
  await page.evaluate(displayName=>{
    globalThis.testConnectedSource = true;
    globalThis.testLongTargetFilter = displayName;
  },label);
  const result = await runBrowser({kind:'mapping',port:'control',change:'find',side:'target',query:'Ставка'},page,5000);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  const delivered = compactActionResult(result);
  const reply = boundedUserToolReply({...actionReply(delivered,{userProfile:true}),structuredContent:delivered});
  assert.equal(reply.isError,undefined);
  assert.equal(result.output.match_count,12);
  assert.equal(result.output.matches_truncated,true);
  assert.ok(result.output.matches.length>0 && result.output.matches.length<12);
  assert.deepEqual(result.output.links,Array.from({length:12},(_,i)=>({name:'Target'+i,source:'Source'+i})));
  assert.deepEqual(result.output.matches,Array.from({length:result.output.matches.length},(_,i)=>({
    name:'Target'+i,display_name:label,
  })));
  const receiptBytes = receipt => Buffer.byteLength(JSON.stringify({
    content:[{type:'text',text:JSON.stringify(receipt)}],structuredContent:receipt,
  }));
  assert.ok(receiptBytes(result)<=42_000);
  const next = {name:'Target'+result.output.matches.length,display_name:label};
  assert.ok(receiptBytes({...result,output:{...result.output,matches:[...result.output.matches,next]}})>42_000);
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),['show','open','close wizard']);
});

test('disabling autosync preserves the pairs and a second call is a no-op', async () => {
  const rows = [row('Keep',4,'10','Keep'),row('Local',4,'20')];
  const ui = variablePage({rows,sources:[{name:'Keep',type:4}],auto:true});
  const input = {kind:'mapping',port:0,change:'set_autosync',enabled:false};
  const applied = await runBrowser(input,ui.page);
  assert.equal(applied.status,'SUCCEEDED',JSON.stringify(applied));
  assert.equal(applied.output.autosync,false);
  assert.deepEqual(applied.output.links,[{name:'Keep',source:'Keep'}]);
  assert.deepEqual(ui.rows,rows);
  assert.equal((await runBrowser(input,ui.page)).output.changed,false);
  assert.equal(ui.gestures.filter(action=>action==='set_autosync').length,1);
  assert.equal(ui.gestures.filter(action=>action==='done').length,1);
});

const portLockToast = 'Узел временно недоступен для редактирования. Попробуйте повторить это действие позже.';

test('VARS-188 reopens the submodel port after overlapping transient lock toasts', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t,true);
  await page.evaluate(toasts=>{globalThis.testOpenToasts = toasts;},[
    {tid:'toast',message:portLockToast},
    {tid:'toast-1',message:portLockToast},
  ]);
  const result = await runBrowser({kind:'submodel',change:'upsert',name:'SubOnly',type:'string',value:'sub-ok'},page,8000);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),
    ['open','dismiss menu','open','dismiss menu','open','add','apply','done','open','close wizard']);
  assert.deepEqual(await page.evaluate(()=>globalThis.testLocalRows),[['SubOnly',5,'sub-ok']]);
  assert.deepEqual(await page.evaluate(()=>globalThis.testParentRows),[['ParentOnly',5,'parent']]);
  assert.equal(await page.locator('[data-tid="MF;TF-1;WizrdMCF"]').count(),0);
});

test('VARS-188 refuses an unrelated numbered info toast and closes the port menu', {
  skip:!existsSync(browserPath),
}, async t => {
  const page = await openNativeVariablesPage(t,true);
  await page.evaluate(toasts=>{globalThis.testOpenToasts = toasts;},[
    {tid:'toast',message:portLockToast},
    {tid:'toast-1',message:'Редактирование порта недоступно.'},
  ]);
  const result = await runBrowser({kind:'submodel',change:'upsert',name:'SubOnly',type:'string',value:'sub-ok'},page,8000);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'VARIABLE_MAPPING_REFUSED');
  assert.match(result.error.message,/unexpected notification.*\[stage=surface cleanup=ok\]$/);
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(await page.evaluate(()=>globalThis.testLocalRows),[]);
  assert.deepEqual(await page.evaluate(()=>globalThis.testGestures),['open','dismiss menu','open','dismiss menu']);
});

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
  const page = await browser.newPage({viewport:{width:1280,height:1000}});
  await page.route(studioWorkspace.loginomUrl,route=>route.fulfill({
    contentType:'text/html',
    body:'<!doctype html><meta charset="UTF-8"><body></body>',
  }));
  await page.goto(studioWorkspace.loginomUrl);
  await page.evaluate(nativeVariablesFixture,submodel);
  return page;
}

function nativeVariablesFixture(scope) {
  const submodel = scope===true;
  const local = submodel || scope==='scenario';
  const engineOutput = scope==='calculator' || scope==='replacement';
  const derived = scope==='derived' || scope==='derived-socket' || engineOutput;
  const input = scope==='input';
  const prefix = 'MF;TF-1';
  const wizardTid = prefix+';WizrdMCF';
  const formTid = wizardTid+';'+(local?'VariablesEditValuesWizard':engineOutput?'DerivedVariablesMappingEngineOutputPortWizard':
    derived?'DerivedVariablesOutputSocketWizard':'TuneVariablesMappingWizard');
  const editorTid = local?'EditVariableForm':'EditTuneVariableForm';
  document.body.dataset.tid = 'MF';
  const components = new Map();
  const gestures = globalThis.testGestures = [];
  globalThis.testLockEditor = !local;
  globalThis.testLocalRows = [];
  globalThis.testParentRows = [['ParentOnly',5,'parent']];
  const type = local?5:4;
  const variable = (Name,ID,DisplayValue) => ({ID,Name,DisplayName:Name,DataType:type,DisplayValue,ValueIsNull:false,OriginType:1});
  let stored = local?[]:[variable('Threshold',0,10)];
  const src = {isModel:true,data:variable('SrcC',0,20)};
  const keep = {isModel:true,data:variable('Keep',1,30)};
  const calc = {isModel:true,data:variable('CalcResult',2,40)};
  const other = {isModel:true,data:{...variable('Other',3,20),DisplayName:'ставка'}};
  const amount = {isModel:true,data:variable('AMOUNT',6,20)};
  const longSources = Array.from({length:12},(_,i)=>({isModel:true,data:variable('Source'+i,i,20)}));
  let connected = derived || input;
  let derivedAuto = true;
  if (derived) stored = [src,keep].map(source=>({...source.data,GroupField:'',Required:false,UsageType:0,ConnectedRecord:source}));
  if (input) stored = [{...src.data,ConnectedRecord:src},variable('ToC',1,10)];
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
  const nodeLabel = scope==='calculator'?'Калькулятор_(переменные)':scope==='replacement'?'Замена_(переменные)':
    scope==='derived-socket'?'Соединение_(переменные)':
    local?'Переменные_сценария':'Filter';
  const bodyTid = prefix+';Graph;'+nodeLabel;
  const body = make(canvas,bodyTid,local?'Переменные сценария':'Filter','button');
  const node = {FGuid:'node',FLocked:false,data:{},FCell:{},FIconCls:local?'bg-vendor-icon-modelvariables':'bg-vendor-icon-filter'};
  const endpoint = {FGuid:local?'submodel-port-4':derived?'derived-port':'control-port',FCell:{parent:node.FCell},FType:local||derived?1:0,
    FSubType:local||derived||input?3:4,FPortIndex:local?4:0,parent:node,data:{}};
  node.FPorts = [{FCollection:[endpoint]}];
  if (derived) {
    globalThis.testSetPortIndex = index=>{endpoint.FPortIndex=index;};
    globalThis.testSetCalculatedOutput = ()=>Object.assign(stored[0],{OriginType:0,ConnectedRecord:null});
  }
  globalThis.testLockNode = ()=>{node.FLocked=true;};
  let port, alternateShape;
  if (local) {
    const portTid = bodyTid+';Output_Var-4';
    const parentGraph = make(document.body,prefix+';ParentGraph');
    make(make(parentGraph,bodyTid),portTid,'Parent port').oncontextmenu = event => {
      event.preventDefault();
      gestures.push('parent port');
      globalThis.testParentRows = [];
    };
    port = make(canvas,portTid,'Переменные пользователя','button');
    // mxGraph can retain the TID on a different SVG than the current shape.
    if (submodel) alternateShape = make(canvas,'', 'Alternate renderer');
    port.oncontextmenu = openMenu;
  }
  if (derived) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('width','120');
    svg.setAttribute('height','24');
    port = document.createElementNS(svg.namespaceURI,'g');
    port.dataset.tid = bodyTid+';Output_Var-0';
    const rect = document.createElementNS(svg.namespaceURI,'rect');
    rect.setAttribute('width','120');
    rect.setAttribute('height','24');
    port.append(rect);
    svg.append(port);
    canvas.append(svg);
    port.oncontextmenu = openMenu;
  }
  if (input) {
    port = make(canvas,bodyTid+';Input_Var-0','Входные переменные','button');
    port.oncontextmenu = openMenu;
  }
  let portOverlay;
  globalThis.testCoverOutputPort = tooltip => {
    const {left,top,width,height} = port.getBoundingClientRect();
    portOverlay = make(document.body,tooltip?'ttip':'foreign-overlay');
    portOverlay.style.cssText = `position:fixed;left:${left}px;top:${top}px;width:${width}px;height:${height}px;z-index:10`;
    const body = make(portOverlay,'', 'Output variable');
    body.className = 'x-tip-body';
    portOverlay.onpointerdown = ()=>gestures.push('overlay hit');
    document.addEventListener('mousemove',event=>{
      if (event.clientX!==1 || event.clientY!==1) return;
      gestures.push('move away');
      if (tooltip) portOverlay.remove();
    });
  };
  const graph = {
    container:canvas,
    view:{getState:cell=>({shape:{node:cell===node.FCell?body:alternateShape??port}})},
    getCellAt(x,y) {
      const bounds = canvas.getBoundingClientRect();
      const el = document.elementFromPoint(x+bounds.left,y+bounds.top);
      if (portOverlay?.contains(el)) return endpoint.FCell;
      if (port?.contains(el))
        return alternateShape && globalThis.testForeignPortHit?node.FCell:endpoint.FCell;
      return el===body?node.FCell:null;
    },
    getSelectionCells:()=>[node.FCell],
  };
  const model = Object.assign(new ModelForm(),{FDiagram:{FIsSubmodel:submodel,FNodes:{FCollection:[node]},
    FLinks:{FCollection:[]},FmxGraph:graph}});
  const controller = {FController:model,Node:{data:{node:workflow}}};
  const app = {
    Version:'7.4.2',ModelForm,WizardTreeNode,ModelNodeTreeNode,ModelInputPortsTreeNode,ModelOutputPortsTreeNode,ModelServiceNodeTreeNode,ModelPortTreeNode,
    Application:{FInstance:{FMainForm:{FMapTree:{FServerConnection:connection},Items:{Workspace:{getActiveTab:()=>({Controller:controller})}}}}},
  };
  globalThis.testOriginalEndOperation = function(assist,cookie,delegate,cancel) {
    if (this!==globalThis.bg || assist!=='assist' || cookie!=='cookie' || delegate!=='delegate'
      || cancel!==Boolean(globalThis.testWizardError)) throw new Error('Unexpected end operation call');
    gestures.push(cancel?'end cancel':'end done');
    if (globalThis.testRollback==='throw') throw new Error('Fixture end operation failure');
    if (globalThis.testRollback==='reject' || globalThis.testRollback==='resolve') {
      const result = globalThis.testRollback==='reject'
        ? Promise.reject(new Error('Fixture end operation failure')) : Promise.resolve();
      return Object.assign(result,{done(){result.catch(()=>{});}});
    }
    const promise = new Promise(resolve=>{
      globalThis.testRollbackPending = true;
      globalThis.testCompleteRollback = ()=>{
        globalThis.testRollbackPending = false;
        gestures.push('rollback complete');
        resolve();
      };
      if (globalThis.testRollback==='delayed') setTimeout(globalThis.testCompleteRollback,1800);
    });
    return Object.assign(promise,{done(){}});
  };
  globalThis.bg = {app,EndOperationExNotify:globalThis.testOriginalEndOperation};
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
    if (port?.isConnected) {
      button(menu,'mn;mniHideControlVariablesPort','Скрыть порт управляющих переменных',()=>{
        gestures.push('hide');
        menu.remove();
        port.remove();
      });
      return;
    }
    button(menu,'mn;mniShowControlVariablesPort','Показать порт управляющих переменных',()=>{
      gestures.push('show');
      menu.remove();
      port = make(canvas,bodyTid+';Input_ControlVar','Control','button');
      port.oncontextmenu = openMenu;
    });
  };
  function openMenu(event) {
    event.preventDefault();
    if (globalThis.testReplacePortShape)
      alternateShape = document.createElementNS('http://www.w3.org/2000/svg','g');
    const menu = make(document.body,'mn');
    model.FPortContextMenu = native(menu,{});
    model.FCurrentPortMenu = endpoint;
    if (globalThis.testHidePortInMenu || globalThis.testForeignPortHit || globalThis.testOpenToasts?.length) {
      if (globalThis.testHidePortInMenu) port.style.visibility = 'hidden';
      document.addEventListener('keydown',event=>{
        if (event.key!=='Escape') return;
        gestures.push('dismiss menu');
        menu.remove();
        port.style.visibility = '';
        globalThis.testForeignPortHit = false;
      },{once:true});
    }
    button(menu,'mn;mniConfigurePort','Настроить порт',()=>{
      gestures.push('open');
      const notice = globalThis.testOpenToasts?.shift();
      if (notice) {
        const toast = make(document.body,notice.tid,'Информация '+notice.message);
        toast.className = 'x-window bg-notify-msg-color-info';
        native(toast,{$className:'Ext.window.Toast',modal:false});
        return;
      }
      menu.remove();
      openWizard();
    });
  }
  function openWizard() {
    if (engineOutput && (globalThis.testWizardError || globalThis.testThreeOutputPairs) && !globalThis.testCalcResultSeeded) {
      globalThis.testCalcResultSeeded = true;
      stored.push({...calc.data,OriginType:0,GroupField:'',Required:false,UsageType:0,
        ConnectedRecord:globalThis.testThreeOutputPairs?calc:null});
    }
    const syncAmount = globalThis.testDerivedSyncAmount;
    if (derived && syncAmount && !globalThis.testDerivedSyncSeeded) {
      globalThis.testDerivedSyncSeeded = true;
      stored.push({...variable('Amount',4,55),OriginType:0,IsDerived:false,Required:false,
        GroupField:'',Broken:true,ConnectedRecord:{data:variable('MissingSource',5,55)}});
      if (syncAmount.occupied) stored.push({...variable('Manual',7,20),DataType:syncAmount.type??type,
        GroupField:'',ConnectedRecord:amount});
    }
    if (derived && globalThis.testDerivedSyncRow && !globalThis.testDerivedSyncSeeded) {
      globalThis.testDerivedSyncSeeded = true;
      const kind = globalThis.testDerivedSyncRow;
      const excluded = kind==='excluded';
      stored.push({...variable('Orphan',4,55),OriginType:Number(kind==='manual'),
        IsDerived:kind==='inherited',Required:false,GroupField:excluded?'Исключенные':'',
        Broken:!excluded,ConnectedRecord:excluded?null:{data:variable('MissingSource',5,55)}});
      stored.push({...variable('Excluded',5,55),OriginType:0,GroupField:'Исключенные',ConnectedRecord:null});
    }
    canvas.style.display='none';
    const root = make(document.body,wizardTid);
    controller.FController = Object.assign(new WizardModelComponentForm(),{FView:{el:{dom:root}},...(derived && scope!=='derived-socket'?{FModelEnginePort:{}}:{FModelSocket:{}})});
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
    const wizardModel = controller.FController;
    const reportWizardError = () => {
      wizardModel.IgnoreAbortExceptions = true;
      wizardModel.FException = globalThis.testWizardError==='flag'?null:new Error('Private fixture validation detail');
      if (wizardModel.FException) root.classList.add('bg-wizard-panel-error');
      doneButton.textContent = 'Всё равно продолжить';
    };
    const nodeTree = Object.assign(local?new ModelServiceNodeTreeNode():new ModelNodeTreeNode(),
      {ParentNode:workflow,FGuid:node.FGuid,FModelNode:node.data});
    const group = Object.assign(local||derived?new ModelOutputPortsTreeNode():new ModelInputPortsTreeNode(),{ParentNode:nodeTree});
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
      if (globalThis.testLongTargetFilter) stored = [...longSources.map((source,i)=>({
        ...variable('Target'+i,i,20),DisplayName:globalThis.testLongTargetFilter,ConnectedRecord:source,
      })),variable('Unmatched',12,10)];
      if (globalThis.testAutoLink) stored.push(variable(globalThis.testAutoLinkLabels?'KEEP':'Keep',2,31));
      if (globalThis.testSyncDrops) {
        stored[1].Description = 'ручная цель';
        stored[1].Required = false;
        stored[1].IsDerived = globalThis.testSyncNeighborDerived===true;
        stored[1].GroupField = '';
        stored.push({...variable('Orphan',3,55),OriginType:0,IsDerived:false,Required:false,
          GroupField:'',Broken:true,ConnectedRecord:{data:variable('MissingSource',4,55)}});
      }
      if (globalThis.testAutoRelink) stored.push({...variable('Keep',2,31),ConnectedRecord:keep},variable('Unlinked',3,42));
    }
    if (input && globalThis.testBrokenMapping) {
      const row = stored.find(row=>row.Name==='ToC');
      row.Broken = true;
      row.ConnectedRecord = {data:variable('MissingSource',4,55)};
    }
    if (globalThis.testSourceFilter) src.data.DisplayName = 'Метка источника';
    const sources = derived?(globalThis.testMissingOutputSource?[keep]:[src,keep])
      :globalThis.testLongTargetFilter?longSources.slice():globalThis.testAutoRelink || globalThis.testExtraSource?[src,keep]:[src];
    if (engineOutput && globalThis.testThreeOutputPairs) sources.push(calc);
    if (derived && globalThis.testDerivedSyncRow) sources.push(other);
    if (derived && globalThis.testDerivedSyncAmount) sources.push(amount);
    if (globalThis.testAutoLinkLabels) {
      keep.data.DisplayName = 'Ставка';
      const target = stored.find(row=>row.Name==='ToC');
      target.DisplayName = 'Ставка';
      target.DataType = 3;
      sources.push(other);
    }
    const refreshSource = engineOutput && globalThis.testRefreshSource;
    const sourcesStale = globalThis.testRollbackPending || refreshSource==='stale' || refreshSource==='disabled';
    let availableSources = sourcesStale?[]:sources;
    let filteredSources = availableSources;
    let linksMode = false, dragged, sourceGrid, linksToggle, autoButton;
    if (connected) {
      if (!derived) {
        const radio = make(form,formTid+';rbLinks');
        native(radio,{getValue:()=>linksMode});
        linksToggle = button(radio,formTid+';rbLinks;DisplayEl','Связи',()=>{
          linksMode = true;
          sourceGrid.style.display = 'block';
        });
      }
      autoButton = native(make(form,formTid+';btnAutoSyncThroughColumns'),{pressed:derived||input?derivedAuto:!globalThis.testManualSync});
      sourceGrid = make(form,formTid+';grdSourceColumns');
      if (!derived) sourceGrid.style.display = 'none';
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
      if (globalThis.testSourceFilter) {
        const field = make(form,formTid+';SourceFilter');
        const input = make(field,formTid+';SourceFilter;InputEl','','input');
        native(field,{inputEl:{dom:input},getValue:()=>input.value});
        input.addEventListener('change',()=>{
          setTimeout(()=>{
            gestures.push(input.value?'filter':'clear filter');
            filteredSources = sources.filter(({data})=>data.DisplayName.toLowerCase().includes(input.value.toLowerCase()));
          },100);
        });
      }
      const sourceStore = {isLoaded:()=>true,isLoading:()=>false,getCount:()=>filteredSources.length,getData:()=>({
        items:filteredSources,getSource:()=>({items:availableSources}),
      })};
      native(sourceGrid,{
        getStore:()=>sourceStore,
        getView:()=>({getNode:record=>sourceRows.get(record),getRecord:element=>sources.find(record=>sourceRows.get(record)===element)}),
      });
    }
    const grid = make(form,formTid+';grdTargetColumns');
    const rendered = new Map();
    let targetQuery = '';
    if (globalThis.testLongTargetFilter || globalThis.testBrokenMapping) {
      sourceGrid.style.maxHeight = grid.style.maxHeight = '175px';
      sourceGrid.style.overflow = grid.style.overflow = 'auto';
      const field = make(form,formTid+';TargetFilter');
      const input = make(field,formTid+';TargetFilter;InputEl','','input');
      native(field,{inputEl:{dom:input},getValue:()=>input.value});
      const filter = () => {targetQuery=input.value;};
      input.addEventListener('change',filter);
      button(field,formTid+';TargetFilter;trg_ClearFilterTrigger','Очистить',()=>{
        input.value='';
        filter();
      });
    }
    const targetRows = () => [...rendered.values()].filter(({data})=>data.DisplayName.toLowerCase().includes(targetQuery.toLowerCase()));
    let selected = [];
    let excludeButton;
    const renderRow = data => {
      for (const [element,record] of rendered) if (record.data.ID===data.ID) {
        rendered.delete(element);
        element.remove();
      }
      if (derived) {
        delete data.ValueIsNull;
        delete data.DisplayValue;
      }
      const record = {isModel:true,data};
      const rowElement = make(grid,formTid+';row_'+data.Name,data.Name);
      rendered.set(rowElement,record);
      rowElement.onclick = ()=>{
        selected=[record];
        if (excludeButton) excludeButton.disabled = data.OriginType===0 && !data.ConnectedRecord;
      };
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
      make(cell,formTid+';deleteIcon','',derived?'div':'img').className = derived?'x-action-col-icon':'';
      cell.firstChild.onclick = () => {
        gestures.push('remove');
        const remove = () => {
          rendered.delete(rowElement);
          rowElement.remove();
          if (input || derived && data.GroupField==='') autoButton.pressed = false;
        };
        if (globalThis.testRemoveWarning) {
          const toast = make(document.body,'toast-1','Переменная используется');
          toast.className = 'x-window bg-notify-msg-color-warning';
          native(toast,{$className:'Ext.window.Toast',modal:false});
        }
        if (!globalThis.testConfirmRemove) return remove();
        const blocking = globalThis.testRemoveWarning==='blocking';
        const dialog = make(document.body,'msgbox',blocking?'Ошибка Блокировка':'Подтвердить Вы действительно хотите удалить строку?');
        dialog.className = 'x-message-box'+(blocking?' bg-notify-msg-color-warning':'');
        dialog.setAttribute('role','alertdialog');
        button(dialog,'msgbox;tlb;yes','Да',()=>{remove();dialog.remove();});
        button(dialog,'msgbox;tlb;no','Нет',()=>{
          gestures.push('decline remove');
          dialog.remove();
        });
      };
    };
    for (const data of stored) {
      const restored = globalThis.testAutoRelink && sources.find(record=>record.data.Name===data.Name
        && !stored.some(row=>row.ConnectedRecord===record));
      const target = {...data,ConnectedRecord:sourcesStale?null:data.ConnectedRecord??(restored || null)};
      if (data.Name===globalThis.testUnsafeMappingValue) {
        target.ConnectedRecord = null;
        Object.defineProperty(target,'DisplayValue',{
          get() {
            if (target.ConnectedRecord) return data.DisplayValue;
            // PrepareRelations finishes after the first synchronous inventory read.
            if (data.ConnectedRecord) queueMicrotask(()=>{target.ConnectedRecord = data.ConnectedRecord;});
            return Number.MAX_SAFE_INTEGER+1;
          },
        });
      }
      renderRow(target);
    }
    if (refreshSource) {
      const refresh = button(form,formTid+';btnGetSourceColumns','Получить исходные переменные',()=>{
        gestures.push('refresh sources');
        setTimeout(()=>{
          availableSources = filteredSources = sources;
          for (const {data} of rendered.values())
            data.ConnectedRecord = stored.find(row=>row.Name===data.Name).ConnectedRecord;
        },100);
        setTimeout(()=>{
          refresh.disabled = true;
          gestures.push('refresh complete');
        },400);
      });
      refresh.disabled = refreshSource==='disabled';
    }
    if (derived) excludeButton = button(form,formTid+';btnAddMappingToExcluded','Добавить в исключенные',()=>{
      const record = selected[0];
      if (!record || record.data.GroupField) return;
      Object.assign(record.data,{GroupField:'Исключенные',OriginType:0,ConnectedRecord:null});
    });
    if (derived || globalThis.testManualSync) {
      button(form,formTid+';btnSyncThroughColumns','Синхронизировать',()=>{
        gestures.push('sync');
        const mask = make(form,formTid+';grdTargetColumns;tbl;loadmask','Загрузка');
        mask.classList.add('x-mask-msg');
        setTimeout(()=>{
          for (const [element,record] of rendered) if (record.data.Name===globalThis.testSyncDrops) {
            rendered.delete(element);
            element.remove();
          }
          if (derived) {
            for (const source of sources) {
              // The Amount fixture exercises validation of the draft after dropping the target.
              if (source===amount) continue;
              if (![...rendered.values()].some(record=>record.data.Name===source.data.Name))
                renderRow({...source.data,OriginType:0,GroupField:'',Required:false,ConnectedRecord:source});
            }
          } else renderRow({...variable('Keep',2,30),ConnectedRecord:keep});
          mask.remove();
        },150);
      });
    }
    if (globalThis.testAutoLink) {
      if (globalThis.testTargetAutoLink) {
        const hidden = button(form,formTid+';btnAutoLink','Связать автоматически',()=>gestures.push('wrong auto link'));
        hidden.style.display = 'none';
      }
      const key = globalThis.testTargetAutoLink?'tlbTarget;btnTargetAutoLink':'btnAutoLink';
      button(form,formTid+';'+key,'Связать автоматически',()=>{
        gestures.push('auto link');
        for (const {data} of rendered.values()) data.ConnectedRecord ??= sources.find(record=>record.data.Name.toUpperCase()===data.Name.toUpperCase())??null;
        if (globalThis.testAutoLinkLabels) {
          const target = [...rendered.values()].find(record=>record.data.Name==='ToC');
          target.data.ConnectedRecord = sources.find(record=>record.data.Name==='Other');
        }
      });
    }
    const targetStore = {isLoaded:()=>true,isLoading:()=>false,getCount:()=>targetRows().length,
      getData:()=>{
        if (globalThis.testWizardError==='before_done' && rendered.size<stored.length) reportWizardError();
        return {items:targetRows(),getSource:()=>({items:[...rendered.values()]})};
      }};
    if (globalThis.testRetainTargetTotal) {
      const state = () => rendered.size<stored.length?globalThis.testTargetStoreAfterRemove:null;
      const rows = () => state()==='filtered'?[]:targetRows();
      Object.assign(targetStore,{
        getCount:()=>rows().length+Number(state()==='partial'),
        getData:()=>({items:rows(),getSource:()=>({items:[...rendered.values()]})}),
        getTotalCount:()=>stored.length,
        getProxy:()=>({$className:state()==='remote'?'Ext.data.proxy.Ajax':'bg.ext.CollectionProxy',enablePaging:state()==='paged'}),
        isFiltered:()=>true,getRemoteFilter:()=>false,isLoaded:()=>state()!=='unloaded',
        complete:true,loadCount:derived?4:1,
      });
      Object.defineProperty(targetStore,'isBufferedStore',{get:()=>state()==='buffered'?true:undefined});
    }
    native(grid,{
      getStore:()=>targetStore,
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
      let isNull = edit && record.data.ValueIsNull;
      const nullBox = field('cbxNullValue',false);
      nullBox.getValue = ()=>isNull;
      nullBox.displayEl = {dom:button(nullBox.el.dom,editorTid+';cbxNullValue;DisplayEl','NULL',()=>{isNull=!isNull;})};
      const name = inputField(modal,'edtName',edit?record.data.Name:'');
      const label = inputField(modal,'edtDisplayName',edit?record.data.DisplayName:'');
      button(modal,editorTid+';btnCancel','Отмена',()=>{gestures.push('cancel editor');modal.remove();clearMask?.();});
      const panel = make(modal,editorTid+';pgcValue');
      const input = inputField(panel,'pgcValue;'+(local?'txt':'Int64Field'),edit?String(record.data.DisplayValue):'');
      if (clearMask) input.style.display='none';
      button(modal,editorTid+';btnApply','Применить',()=>{
        gestures.push('apply');
        const id = edit ? record.data.ID : Math.max(-1,...[...rendered.values()].map(({data})=>data.ID))+1;
        renderRow({...variable(name.value,id,isNull?null:local?input.value:Number(input.value)),
          DisplayName:label.value,ValueIsNull:isNull});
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
    const closeButton = button(root,wizardTid+';btnClose','Закрыть',()=>{
      gestures.push('close wizard');
      const state = globalThis.testLockAfterClose;
      if (state) {
        globalThis.testLockAfterClose=null;
        node.FLocked=true;
        if (state==='transient') setTimeout(()=>{node.FLocked=false;},500);
        returnToGraph();
        if (state==='node') model.FDiagram.FNodes.FCollection=[{...node,FLocked:false}];
        if (state==='port') node.FPorts[0].FCollection=[{...endpoint}];
        if (state==='controller') controller.FController=Object.assign(new ModelForm(),{FDiagram:model.FDiagram});
        return;
      }
      if (!globalThis.testTimeoutEditor && !wizardModel.IgnoreAbortExceptions) return returnToGraph();
      const clearMask = backdrop();
      const dialog = make(document.body,'msgbox','Подтвердить Вы действительно хотите закрыть мастер настройки?');
      dialog.setAttribute('role','alertdialog');
      dialog.style.cssText += ';position:relative;z-index:11';
      button(dialog,'msgbox;tlb;yes','Да',()=>{
        gestures.push('confirm close');
        dialog.remove();
        returnToGraph();
        clearMask();
        if (globalThis.testRollback) globalThis.bg.EndOperationExNotify('assist','cookie','delegate',true).done();
      });
      button(dialog,'msgbox;tlb;no','Нет',()=>{dialog.remove();clearMask();});
    });
    const doneButton = button(root,wizardTid+';btnDone','Готово',()=>{
      gestures.push('done');
      if (globalThis.testWizardError && globalThis.testWizardError!=='before_done') {
        reportWizardError();
        if (globalThis.testWizardError==='blocked_close') closeButton.disabled = true;
        return;
      }
      stored=[...rendered.values()].map(({data})=>data);
      if (derived || input) derivedAuto = autoButton.pressed;
      if (local) globalThis.testLocalRows=stored.map(data=>[data.Name,data.DataType,data.DisplayValue]);
      if (globalThis.testLockAfterDone) {
        node.FLocked = true;
        setTimeout(()=>{node.FLocked=false;},180);
      }
      returnToGraph();
      if (globalThis.testRollback) globalThis.bg.EndOperationExNotify('assist','cookie','delegate',false).done();
    });
    button(root,'Save','Save',()=>gestures.push('unexpected save'));
    button(root,'SaveAs','Save As',()=>gestures.push('unexpected save as'));
  }
}
