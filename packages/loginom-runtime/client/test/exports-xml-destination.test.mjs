import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { Page, runtime } from './support/executor-fixture.mjs';
import { createCandidateNodeSupport } from '../lib/node-support.mjs';
import { dispatchNodeApi } from '../lib/node-api.mjs';
import { createStorageBinding } from '../lib/storage-policy.mjs';

const directory = '/operator/exports';
const destination = directory + '/stage0-xml-source.xml';

function fixture({ exists = true, loaded = true, account = 'operator', documentId = 'doc' } = {}) {
  const page = new Page();
  const base = page.uiSnapshot();
  const config = {targetOrigin:base.origin,targetBuild:'7.4.2'};
  base.loginom_build = config.targetBuild;
  const workflow = {...base.workflow_ref,workflow_id:'wf',navigation_path:[{tid:'scenario',label:'Scenario'}]};
  const binding = createStorageBinding({origin:base.origin,build:base.loginom_build,
    sessionId:'session',documentId,account:'operator',
    directories:{packages:'/operator/packages',inputs:'/operator/inputs',exports:directory}});
  const tab = {classList:{contains:name=>name==='x-tab-active'}};
  const gridTid = workflow.prefix+';FileStorageForm;pnlFileStorage;tbl';
  const grid = {id:'files-grid'};
  const barTid = workflow.prefix+';NavigationBar;NavigationPanel';
  const bar = {tid:barTid,ref:page.uiReference(barTid),identity:{anchor_tid:barTid,path:[]}};
  const document = {querySelectorAll:selector=>({
    ['[data-tid='+JSON.stringify(workflow.tab_tid)+']']:[tab],
    ['[data-tid='+JSON.stringify(gridTid)+']']:[grid],
  })[selector]??[]};
  const records = exists ? [{isModel:true,data:{FileName:'stage0-xml-source.xml',FilePath:destination,id:destination}}] : [];
  const store = {$className:'bg.filedialog.FileStore',isLoading:()=>!loaded,isFiltered:()=>false,getRange:()=>records,
    getCount:()=>records.length,getTotalCount:()=>records.length,getData:()=>({items:records})};
  const form = {constructor:{name:'FileStorageForm'},FView:{el:{dom:{contains:element=>element===grid}}},
    FFileSenderManager:{constructor:{name:'FileSenderManager'},CurrentDirectory:directory+'/'}};
  const main = {Items:{Workspace:{getActiveTab:()=>({Controller:{FController:form}})}},
    FMapTree:{FServerConnection:{Connected:true,UserName:account}}};
  const globals = {document,location:{origin:base.origin},__loginomDockPreparationV1:{document,id:'doc'},
    bg:{app:{Version:base.loginom_build,Application:{FInstance:{FMainForm:main}}}},
    Ext:{getCmp:id=>id===grid.id?{el:{dom:grid},getStore:()=>store}:null}};
  const steps = [], journal = [];
  const evaluate = page.evaluate.bind(page);
  page.evaluate = async (fn,arg) => {
    if(arg?.destination){
      steps.push('read Files store');
      return vm.runInNewContext('('+fn.toString()+')(input)',{...globals,input:arg});
    }
    if(!fn.toString().includes("Symbol.for('loginom-dock.workspace-ui.identity.v1')"))return evaluate(fn,arg);
    steps.push('observe Files');
    return {...base,workflow_ref:workflow,file_storage:{status:'observed',directory},
      ...(arg.discoverRoots?{observation_kind:'roots'}:{observation_root:{ref:bar.ref,identity:bar.identity}}),
      ui:{...base.ui,elements:[bar,{tid:gridTid,ref:page.uiReference(gridTid)}]}};
  };
  const dock = runtime(page,{
    ...createCandidateNodeSupport(config),getStorageBinding:()=>binding,
    onRecord:async record=>{
      journal.push(record);
      return record;
    },
    nodeTargetAdapterFactory:()=>({
      activateWorkflow:async()=>{
        steps.push('activate workflow');
        throw Error('Stop offline at workflow activation');
      },
    }),
  });
  const request = {
    operation_id:'xml-destination',contract_revision:'1.0.0',document_id:'doc',workflow_ref:workflow,
    target:{kind:'existing',type:'exports.xml',ref:{document_id:'doc',workflow_id:'wf',node_id:'xml'}},
    inputs:[],mappings:[],mode:'xsd',parameters:{xsd_source_node_id:'schema',destination},finish:'close',
    read:{ports:[],sample_rows:0,require_exact_numbers:false},
    budgets:{configure_ms:1000,execute_ms:1000,total_ms:1000},
  };
  return {request,steps,page,journal,async apply() {
    await dispatchNodeApi(dock,'dock_node_apply',request);
    const result = await dispatchNodeApi(dock,'dock_node_wait',{operation_id:request.operation_id,timeout_ms:1000});
    assert.equal(result.state,'settled');
    return result.outcome;
  }};
}

function assertRefusal(result,reason) {
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result.error));
  assert.match(result.error.message,reason);
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.output.pending_phase,null);
}

test('XML Close refuses an occupied requested destination before touching the node',async()=>{
  const f = fixture();
  const result = await f.apply();
  assertRefusal(result,/XML destination exists/);
  assert.deepEqual(await f.apply(),result);
  assert.deepEqual(f.steps.filter(step=>step!=='observe Files'),['read Files store']);
  assert.deepEqual(f.page.events,[]);
});

for(const [name,options] of [
  ['incomplete FileStore',{loaded:false}],
  ['different native owner',{account:'other-operator'}],
])test('XML Close refuses an unverified destination in '+name,async()=>{
  const f = fixture(options);
  assertRefusal(await f.apply(),/Exact XML destination could not be verified/);
  assert.deepEqual(f.steps.filter(step=>step!=='observe Files'),['read Files store']);
  assert.deepEqual(f.page.events,[]);
});

test('XML Close refuses a foreign directory and a different prepared document before Files observation',async()=>{
  const foreign = fixture();
  foreign.request.parameters.destination = directory+'-other/stage0-xml-source.xml';
  assertRefusal(await foreign.apply(),/outside the selected Loginom directory/);
  assert.deepEqual(foreign.steps,[]);

  const otherDocument = fixture({documentId:'other-doc'});
  assertRefusal(await otherDocument.apply(),/Prepare the current document/);
  assert.deepEqual(otherDocument.steps,[]);
});

test('a free XML destination is verified before Close inspection proceeds',async()=>{
  const f = fixture({exists:false});
  const result = await f.apply();
  assert.equal(result.output.pending_phase,'workflow',JSON.stringify(result.error));
  assert.deepEqual(f.steps.filter(step=>step!=='observe Files'),['read Files store','activate workflow']);
  assert.deepEqual(f.journal.find(entry=>entry.phase==='xml_export_destination_preflight_completed')?.proof,
    {verified:true,destination,exists:false});
  assert.deepEqual(f.page.events,[]);
});

test('XML Close can still inspect an existing node without a destination',async()=>{
  const f = fixture();
  delete f.request.parameters.destination;
  const result = await f.apply();
  assert.equal(result.output.pending_phase,'workflow',JSON.stringify(result.error));
  assert.deepEqual(f.steps,['activate workflow']);
});

test('an XML destination does not permit other extensions, Done or Execute',async()=>{
  const f = fixture();
  f.request.parameters.destination = directory+'/report.xlsx';
  await assert.rejects(f.apply(),/expected an \.xml filename/);
  f.request.parameters.destination = destination;
  for(const finish of ['done','execute']){
    f.request.finish = finish;
    await assert.rejects(f.apply(),/native root and mapping verification before Done or Execute/);
  }
  assert.deepEqual(f.steps,[]);
  assert.deepEqual(f.page.events,[]);
});
