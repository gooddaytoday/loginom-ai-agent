import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

// A patch names no file, and its verified source is another file than the import reads. The wizard is open by then: the step has
// to close it and end with a known refusal, or the next step of the work is blocked by an unknown outcome.
test('an import that reads another file than its verified source closes its wizard and ends as a known refusal',()=>{
 const result=spawnSync(process.execPath,['--experimental-test-module-mocks','--input-type=module','-e',`
import assert from 'node:assert/strict';
import {mock} from 'node:test';
const lib=${JSON.stringify(new URL('../lib/',import.meta.url).href)},href=name=>new URL(name,lib).href;
const real=async name=>({...await import(href(name)+'?other-file-real')});
const node={document_id:'doc',workflow_id:'wf',node_id:'import'},owner={status:'observed',node:{tid:'N'},path:[{tid:'wf',label:'Scenario'}]};
let stage='graph',closed=0;
const field=value=>({status:'observed',truncated:false,value,input_ref:'input',display_ref:'display',owner_ref:'owner'});
const fields=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,field(v)]));
const state=()=>({prepared_node_context:{...node,verified:true,locked:false,surface:stage==='graph'?'graph':'wizard',tid:'N'},
 wizard:stage==='graph'?{status:'absent'}:{status:'observed',stage,root_tid:'W',root_ref:'W',owner_context:owner,
  import_source:{fields:fields({source_path:'/test/old.csv',connection:'Local',encoding:'UTF-8 (65001)',rows_to_skip:'0',first_line_as_title:true})}},ui:{elements:[],dialogs:[],masks:[]}});
const channel={observe:async options=>{const s=state();if(!options.ready(s))throw Error('not observed: '+options.condition);return s;},
 perform:async options=>assert.fail('no gesture: '+options.condition),act:async()=>assert.fail('no gesture')};
mock.module(href('node-procedure.mjs'),{exports:{...await real('node-procedure.mjs'),createNodeProcedure:()=>channel}});
mock.module(href('node-graph-selection.mjs'),{exports:{...await real('node-graph-selection.mjs'),selectPreparedGraphNode:async()=>{}}});
mock.module(href('node-wizard-open.mjs'),{exports:{...await real('node-wizard-open.mjs'),openPreparedWizard:async()=>{stage='text_import_file';}}});
mock.module(href('node-wizard-close.mjs'),{exports:{...await real('node-wizard-close.mjs'),closePreparedWizard:async()=>{closed++;stage='graph';
 return {verified:true,cleanup_complete:true,effect_possible:false,mode:'close',draft_discarded:true,settings_applied:false,execution_started:false,node_context:{...node,verified:true,surface:'graph',locked:false}};}}});
const {createTextImportNodeSupport}=await import(href('text-import-node.mjs')),{applyNode}=await import(href('node-apply.mjs'));
const support=createTextImportNodeSupport({targetOrigin:'http://localhost',targetBuild:'7.4.2'});
const request={operation_id:'other',contract_revision:'1.0.0',document_id:'doc',workflow_ref:{workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'MF;TF-1;cnrNaviMode;b.s_x',label:'S'}]},
 target:{kind:'existing',type:'imports.text',ref:node},inputs:[],mode:'delimited',mappings:[],finish:'done',read:{ports:[],sample_rows:0,require_exact_numbers:false},
 parameters:{source:{kind:'storage',server_source_ref:'storage-new'},settings:{columns:[{name:'Title',label:'Название'}]}},budgets:{configure_ms:60000,execute_ms:60000,total_ms:60000}};
const operation={id:'other',parameters:request,nodeTargetAdapter:{observe:async()=>assert.fail('not asked')}},onRecord=async e=>structuredClone(e);
const drivers=support.nodeApplyDriverFactory({operation,onRecord,now:Date.now,receiptOptions:()=>({}),readReceipt:async()=>null,execute:async()=>assert.fail('no script'),
 resolveStorageSource:async()=>({verified:true,kind:'storage',server_source_ref:'storage-new',destination:'/test/new.csv'})});
const result=await applyNode({request,operation,handlers:support.nodeApplyHandlers,record:onRecord,
 drivers:{...drivers,prepareTarget:async()=>({verified:true,cleanup_complete:true,effect_possible:false,node}),mapPorts:async()=>({verified:true,cleanup_complete:true,effect_possible:false,mappings:[]})}});
assert.equal(closed,1,JSON.stringify(result));
assert.deepEqual([result.status,result.cleanup_complete,result.pending_phase,result.execution.status],['FAILED',true,null,'not_requested'],JSON.stringify(result));
assert.match(result.error.message,/parameters\\.source names \\/test\\/new\\.csv, and this Import reads \\/test\\/old\\.csv\\. Add settings\\.source\\.source_path/);
assert.equal(result.next_step.tool,'dock_node_apply');assert.match(result.next_step.instruction,/draft was discarded/);
assert.match(result.next_step.instruction,/settings\\.source\\.source_path.*or a reference to the file this Import reads/);assert.doesNotMatch(result.next_step.instruction,/source names\\/labels|Keep the verified upload source/);
`],{encoding:'utf8',timeout:30000});
 assert.equal(result.status,0,result.stdout+result.stderr);
});
