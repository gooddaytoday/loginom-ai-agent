import test from 'node:test';
import assert from 'node:assert/strict';
import {NODE_TYPES,validateNodeTargetRequest} from '../lib/node-contracts.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {isUnchangedTransformExecution} from '../lib/node-read-contract.mjs';
import {validateConditionParameters} from '../lib/control-condition-parameters.mjs';
import {conditionConfigurationReadback} from '../lib/control-condition-readback.mjs';
import {readConditionOutputs,conditionDraftRefusal} from '../lib/control-condition-node.mjs';
import {NodeProcedureStepError} from '../lib/node-procedure.mjs';
import {configureCondition} from '../lib/control-condition-procedure.mjs';

const ref=node=>({document_id:'d',workflow_id:'w',node_id:node});
const workflow_ref={workflow_id:'w',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'x',label:'Сценарий'}]};
const ports={kind:'new',type:'control.condition'};
const existing={kind:'existing',type:'control.condition',ref:ref('c')};
const branch={name:'Detailed',variable:'Mode',operator:'=',value:1};
const request=(target,extra={})=>({document_id:'d',workflow_ref,target,inputs:[],finish:'done',...extra});

test('Condition registers an observed native type with a table input, two branch outputs and variables',()=>{
 const t=NODE_TYPES['control.condition'];
 assert.equal(t.icon_class,'bg-vendor-icon-condition');
 assert.equal(t.palette_group,'Управление');
 assert.deepEqual([t.tabular_inputs,t.tabular_outputs,t.variable_inputs,t.variable_outputs],[1,2,1,2]);
 assert.deepEqual(t.modes,['ports','variable_branch']);
 // An existing configured Condition accepts its table link at input 0 only.
 validateNodeTargetRequest({document_id:'d',workflow_ref,target:existing,inputs:[{source:ref('s'),output:0,input:0}]});
 assert.throws(()=>validateNodeTargetRequest({document_id:'d',workflow_ref,target:existing,inputs:[{source:ref('s'),output:0,input:1}]}),/does not exist/);
 const handler=createCandidateNodeSupport({}).nodeApplyHandlers.get('control.condition');
 assert.deepEqual(handler.modes,['ports','variable_branch']);
 assert.equal(handler.parameter_schema.properties.branches.maxItems,1);
});

test('ports creates the inputs of a new unlinked Condition only',()=>{
 validateConditionParameters({},'ports',request(ports));
 for(const [p,r,message] of [
  [{branches:[branch]},request(ports),/parameters \{\}/],
  [{},request(existing),/NEW Condition/],
  [{},request(ports,{inputs:[{source:ref('s'),output:0,input:0}]}),/no links yet/],
  [{},request(ports,{finish:'execute'}),/finish done/],
 ])assert.throws(()=>validateConditionParameters(p,'ports',r),message);
});

test('variable_branch accepts one variable equality branch and refuses unsupported shapes before mutation',()=>{
 const linked=request(existing,{finish:'execute',inputs:[{source:ref('t'),output:0,input:0}],variable_inputs:[{source:ref('v'),output:4,input:0,kind:'variables'}]});
 validateConditionParameters({branches:[branch]},'variable_branch',linked);
 validateConditionParameters({branches:[{...branch,value:'North'}]},'variable_branch',linked);
 for(const [p,message] of [
  [{branches:[branch,{...branch,name:'Second'}]},/exactly one user branch/],
  [{branches:[{...branch,operator:'>'}]},/only operator =/],
  [{branches:[{...branch,aggregation:'sum'}]},/branch name/],
  [{branches:[{...branch,name:'Иначе'}]},/not Иначе/],
  [{branches:[{...branch,value:true}]},/integer or single-line string/],
  [{branches:[branch],debug:'else'},/unsupported parameter/],
 ])assert.throws(()=>validateConditionParameters(p,'variable_branch',linked),message);
 assert.throws(()=>validateConditionParameters({branches:[branch]},'variable_branch',request(ports)),/existing Condition/);
 assert.throws(()=>validateConditionParameters({branches:[branch]},'variable_branch',{...linked,inputs:[{source:ref('t'),output:0,input:1}]}),/input 0/);
});

test('re-execution after an upstream variable change stays in the Condition handler to report branch activity',()=>{
 const rerun={target:existing,finish:'execute',mode:'variable_branch',inputs:[],mappings:[],parameters:{}};
 assert.equal(isUnchangedTransformExecution(rerun),false);
 validateConditionParameters({},'variable_branch',rerun);
 assert.throws(()=>validateConditionParameters({},'variable_branch',{...rerun,finish:'done'}),/exactly one user branch/);
 assert.throws(()=>validateConditionParameters({},'variable_branch',{...rerun,variable_inputs:[{source:ref('v'),output:4,input:0,kind:'variables'}]}),/exactly one user branch/);
});

const owner={verified:true,document_id:'d',workflow_id:'w',node_id:'c',surface:'wizard',tid:'MF;TF-1;WizrdMCF'};
const configuration={verified:true,mode:'variable_branch',node_context:owner,debug_mode:false,
 ports:[{index:0,kind:'table',name:'',label:'Порт1',pass_to_output:true},{index:1,kind:'variables',name:'',label:'Порт2',pass_to_output:true}],
 branches:[{index:0,name:'Detailed'}],conditions:[{index:0,variable:'Mode',relation:'=',value:1}]};
const phases=c=>[{phase:'configure',status:'verified',receipt_id:'op:configure',value:{verified:true,cleanup_complete:true,configuration:c,validation:{status:'accepted_by_loginom_next',node_context:owner}}},
 {phase:'finish',status:'verified',receipt_id:'op:finish',value:{verified:true,cleanup_complete:true,settings_applied:true,mode:'execute',node_context:owner}}];

test('readback names each branch output port and the built-in Иначе',()=>{
 const r=conditionConfigurationReadback({node:ref('c'),phases:phases(configuration),operation_id:'op'});
 assert.deepEqual(r.branches,[{name:'Detailed',output_port:0,conditions:[{variable:'Mode',relation:'=',value:1}]},{name:'Иначе',output_port:1,conditions:null}]);
 assert.deepEqual(r.inputs.map(i=>[i.kind,i.port]),[['table',0],['variables',0]]);
 for(const bad of [{...configuration,debug_mode:true},{...configuration,branches:[...configuration.branches,{index:1,name:'B'}]},
  {...configuration,ports:[configuration.ports[0],{...configuration.ports[1],pass_to_output:false}]}])
  assert.throws(()=>conditionConfigurationReadback({node:ref('c'),phases:phases(bad),operation_id:'op'}),/required/);
});

test('reports which branch executed and refuses to read the blocked branch port',async()=>{
 const reads=[];
 const channel={observe:async({ready})=>{const s={node_outputs:{verified:true,surface:'graph',ports:[
   {index:0,label:'Detailed - Порт1',active:false},{index:1,label:'Иначе - Порт1',active:true}]}};assert.equal(ready(s),true);return s;},
  readOutputPort:async({port})=>{reads.push(port);return {output:{port,port_guid:'g'+port,sample_complete:true,schema:[{name:'OrderID',type:'integer'}]}};}};
 const ctx={execution:{execution_id:'e'},receipt_id:'r',portExecution:{}};
 const out=await readConditionOutputs(channel,{ports:[1],sample_rows:10,require_exact_numbers:false},ctx);
 assert.deepEqual(out.ports.map(p=>[p.port,p.schema[0].index]),[[1,0]]);
 assert.deepEqual(out.branch_activity,[{port:0,label:'Detailed - Порт1',executed:false},{port:1,label:'Иначе - Порт1',executed:true}]);
 await assert.rejects(readConditionOutputs(channel,{ports:[0],sample_rows:10,require_exact_numbers:false},ctx),/did not execute/);
 assert.deepEqual(reads,[1]);
});

test('reads branch ports only when exactly one of the two branches executed',async()=>{
 const states=active=>({node_outputs:{verified:true,surface:'graph',ports:active.map((a,index)=>({index,label:'P'+index,active:a}))}});
 const channel=sequence=>({observe:async({ready})=>{const s=sequence.find(s=>ready(s));if(!s)throw Error('observation timed out');return s;},
  readOutputPort:async({port})=>({output:{port,port_guid:'g'+port,sample_complete:true,schema:[{name:'OrderID',type:'integer'}]}})});
 const ctx={execution:{execution_id:'e'},receipt_id:'r',portExecution:{}},read={ports:[1],sample_rows:10,require_exact_numbers:false};
 // Icons may still be inactive right after Execute: wait for the one active branch.
 const out=await readConditionOutputs(channel([states([false,false]),states([false,true])]),read,ctx);
 assert.deepEqual(out.branch_activity.map(b=>b.executed),[false,true]);
 for(const bad of [[true,true],[false,false],[false,true,false]])
  await assert.rejects(readConditionOutputs(channel([states(bad)]),read,ctx),/timed out/);
});

// configureCondition with a scripted wizard: native stores load after the page
// is shown. As observed live (run 1794590461778939609, journal :1118), a reopened
// wizard never resolves the saved row's field object against the editor list.
function wizard({text='Порт2.Mode',value=1,emptyReads=2,branch='Detailed',selected=0}={}){
 const log=[],ui={page:'ports',editor:false,reads:0,editorReads:0,selected};
 const options=[['*',false],['OrderID',false],['Amount',false],['Mode',true]].map(([name,variable],i)=>({record_id:'f'+i,name,variable,socket_guid:variable?'v':'t',data_type:1}));
 const read=()=>{
  ui.reads++;
  if(ui.page==='ports')return {verified:true,page:'ports',error:null,ports:ui.reads<=emptyReads?[]:[
   {index:0,record_id:'1',kind:'table',name:'',label:'Порт1',pass_to_output:true},{index:1,record_id:'2',kind:'variables',name:'',label:'Порт2',pass_to_output:true}]};
  if(ui.page==='done')return {verified:true,page:'done',error:null};
  if(ui.editor)ui.editorReads++;
  const loaded=ui.editor&&ui.editorReads>emptyReads;
  return {verified:true,page:'branches',error:null,branches:[{index:0,record_id:'b',name:branch,active_in_debug:false}],selected_branch:ui.selected,debug_mode:false,
   conditions:ui.reads<=emptyReads+3?[]:[{index:0,record_id:'c',field_text:text,field:null,
    data_type:1,aggregation:0,relation:'=',value,or:false,case_sensitive:false}],
   field_options:ui.editor?(loaded?options:[]):null};
 };
 const locator=selector=>({click:async()=>{log.push(['click',selector]);
   // Loginom's row tid has '_' for whitespace; any other spelling waits like Playwright until its timeout.
   if(selector.includes(';colBranch_')){if(!selector.includes('colBranch_'+branch.replace(/\s/g,'_')+'"'))throw Error('locator.click: Timeout 15000ms exceeded.');ui.selected=0;}
   if(selector.includes(';btnNext'))ui.page=ui.page==='ports'?'branches':'done';
   if(selector.includes('colField_0'))ui.editor=true;},
  dblclick:async()=>log.push(['dblclick',selector]),count:async()=>1,first(){return this;},waitFor:async()=>{}});
 const page={locator,waitForTimeout:async()=>{},evaluate:async(fn,arg)=>fn===read?read(arg):true,
  keyboard:{press:async key=>{log.push(['press',key]);if(key==='Escape')ui.editor=false;},type:async text=>log.push(['type',text])}};
 const readNode=async()=>({verified:true,surface:'wizard',document_id:'d',workflow_id:'w',node_id:'c'});
 return {log,run:()=>configureCondition(page,{mode:'variable_branch',parameters:{},binding:{workflow_ref:{prefix:'MF;TF-1'}},deadline:Date.now()+3000},readNode,read)};
}

test('re-execution {} waits for loaded stores and matches the saved field cell to an input variable read-only',async()=>{
 const w=wizard(),r=await w.run();
 assert.equal(r.status,'SUCCEEDED',r.error);
 assert.deepEqual(r.configuration.conditions,[{index:0,variable:'Mode',relation:'=',value:1}]);
 assert.deepEqual(r.configuration.ports.map(p=>p.kind),['table','variables']);
 // Opened the editor list, chose nothing, cancelled with Escape.
 assert.ok(w.log.some(([a,s])=>a==='click'&&s.includes('celleditor;cbx;trg_picker')));
 assert.equal(w.log.some(([a,s])=>a==='click'&&s.includes('boundlist')),false);
 assert.deepEqual(w.log.filter(([a])=>a==='press'||a==='type'),[['press','Escape'],['press','Escape']]);
});

// D31 live B20 №2 (Beta 1, ses_d83c77bbbffeGU2li8ps57X1z5, calls 32 and 36): in the reopened package the branch
// «По операторам» was not selected, and its row was clicked as colBranch_По операторам until the 15 s timeout.
test('D31 a reopened unselected branch with a space in its name is selected by its native row tid',async()=>{
 const w=wizard({branch:'По операторам',selected:null}),r=await w.run();
 assert.equal(r.status,'SUCCEEDED',r.error);
 assert.ok(w.log.some(([a,s])=>a==='click'&&s.includes(';colBranch_По_операторам"')));
 assert.deepEqual(r.configuration.branches,[{index:0,name:'По операторам'}]);
});

// D31: the procedure's own discard proof (A13) becomes a configure refusal only with the same unlocked node on its graph.
test('D31 a stopped Condition step with its graph discard proof is a configure refusal',()=>{
 const graph={verified:true,document_id:'d',workflow_id:'w',node_id:'c',surface:'graph',locked:false};
 const receipt=closed=>({status:'AMBIGUOUS',effect_possible:true,cleanup_complete:true,error:{message:'[branches] locator.click: Timeout 15000ms exceeded.'},
  output:{status:'AMBIGUOUS',verified:false,effect_possible:true,cleanup_complete:true,draft_discarded:true,settings_applied:false,closed_node_context:closed,node_context:owner}});
 const refusal=conditionDraftRefusal(new NodeProcedureStepError(receipt(graph))).nodePhaseRefusal;
 assert.equal(refusal.verification,'condition_draft_discarded');assert.equal(refusal.settings_unchanged,true);
 assert.deepEqual(refusal.proof.closed.node_context,graph);
 for(const closed of [undefined,{...graph,surface:'wizard'},{...graph,locked:true}])
  assert.equal(conditionDraftRefusal(new NodeProcedureStepError(receipt(closed))).nodePhaseRefusal,undefined);
 assert.equal(conditionDraftRefusal(Object.assign(Error('transport lost'),{receipt:receipt(graph)})).nodePhaseRefusal,undefined);
});

for(const [name,options,message] of [
 ['a table field',{text:'Порт1.Amount'},/"Порт1.Amount" is not exactly one input variable/],
 ['a variable name on the table port',{text:'Порт1.Mode'},/"Порт1.Mode" is not exactly one input variable/],
 ['an unrendered field cell',{text:null},/null is not exactly one input variable/],
 ['an unsupported stored value',{value:'unsupported'},/not one variable = value branch/],
])test('re-execution {} refuses '+name+' without changing the node',async()=>{
 const w=wizard(options),r=await w.run();
 // Refused on the branches page: nothing typed or chosen, Done never reached.
 assert.equal(r.verified,false);assert.match(r.error,message);
 assert.equal(w.log.some(([a,s])=>a==='type'||s?.includes('boundlist')),false);
 assert.equal(w.log.filter(([,s])=>s?.includes(';btnNext')).length,1);
});

// A13 (Beta, macOS): renaming the default branch stopped with «Condition branch
// name did not settle». In the runtime Chromium on macOS Control+A only moves the
// caret to the line start, so the typed name was prepended to the old one
// (ctrla.mjs on the Mac: "СводУсловие 1"). This wizard keeps macOS key semantics.
function branchWizard(t,{foreign=false}={}){
 let clock=Date.now();t.mock.method(Date,'now',()=>clock);
 const ui={page:'ports',name:'Условие 1',editor:null,picker:false,conditions:[],question:false,closed:false,log:[]};
 const options=[['store_id',false],['mode',true]].map(([name,variable],i)=>({record_id:'f'+i,name,variable,socket_guid:variable?'v':'t',data_type:1}));
 const read=()=>ui.page==='ports'?{verified:true,page:'ports',error:null,ports:[
  {index:0,record_id:'1',kind:'table',name:'',label:'Порт1',pass_to_output:true},{index:1,record_id:'2',kind:'variables',name:'',label:'Порт2',pass_to_output:true}]}
  :ui.page==='done'?{verified:true,page:'done',error:null}
  :{verified:true,page:'branches',error:null,branches:[{index:0,record_id:'b',name:ui.name,active_in_debug:false}],selected_branch:0,debug_mode:false,
   conditions:structuredClone(ui.conditions),field_options:ui.picker?options:null};
 const edit=target=>{ui.editor={target,text:target==='name'?ui.name:String(ui.conditions[0]?.value??''),selected:false};ui.editor.caret=ui.editor.text.length;};
 const locator=selector=>({count:async()=>1,first(){return this;},waitFor:async()=>{},
  click:async()=>{ui.log.push('click '+selector.split(';').at(-1).split('"')[0]);
   if(selector.includes(';btnClose'))ui.question=true;
   else if(selector.includes(';btnNext'))ui.page=ui.page==='ports'?'branches':'done';
   else if(selector.includes('ConditionsView;btnAdd'))ui.conditions=[{index:0,record_id:'c',field_text:null,field:null,data_type:1,aggregation:0,relation:'=',value:null,or:false,case_sensitive:false}];
   else if(selector.includes('colField_0'))ui.editor={target:'field'};
   else if(selector.includes('trg_picker'))ui.picker=true;
   else if(selector.includes('boundlist')){const o=options.find(o=>selector.includes(JSON.stringify(o.record_id)));ui.conditions[0].field={name:o.name,variable:o.variable,socket_guid:o.socket_guid,data_type:o.data_type};ui.picker=false;}
   else if(selector.includes('colCompareValue_0'))edit('value');},
  dblclick:async()=>{if(selector.includes('colBranch_'))edit('name');}});
 const keyboard={
  press:async key=>{const e=ui.editor;ui.log.push(key);
   if(key==='Escape'){if(ui.picker)ui.picker=false;else ui.editor=null;}
   else if(key==='ControlOrMeta+A'||key==='Meta+A'){if(e)e.selected=true;}
   else if(key==='Control+A'){if(e){e.selected=false;e.caret=0;}}
   else if(key==='Enter'&&e){
    if(e.target==='name')ui.name=e.text;
    if(e.target==='value')ui.conditions[0].value=/^-?\d+$/.test(e.text)?Number(e.text):e.text;
    ui.editor=null;}},
  type:async text=>{const e=ui.editor;if(!e?.text&&e?.text!=='')return;
   if(e.selected){e.text=text;e.selected=false;}else e.text=e.text.slice(0,e.caret)+text+e.text.slice(e.caret);e.caret+=text.length;}};
 // The native close question is answered by a click on its own «Да».
 const page={locator,keyboard,waitForTimeout:async ms=>{clock+=ms;},
  mouse:{click:async()=>{if(ui.question){ui.log.push('confirm close');ui.question=false;ui.closed=true;}}},
  evaluate:async(fn,arg)=>{if(fn===read)return read(arg);const code=fn.toString();
   if(code.includes(';boundlist'))return ui.picker||!!ui.editor;
   if(code.includes('x-message-box'))return ui.question?{x:1,y:1}:null;
   return true;}};
 // foreign: another wizard replaces this one once the field list opens.
 const readNode=async()=>({verified:true,surface:ui.closed?'graph':'wizard',...(ui.closed?{locked:false}:{}),document_id:'d',workflow_id:'w',node_id:foreign&&ui.picker?'other':'c'});
 return {ui,run:parameters=>configureCondition(page,{mode:'variable_branch',parameters,binding:{workflow_ref:{prefix:'MF;TF-1'}},deadline:clock+60000},readNode,read)};
}

test('variable_branch replaces the default branch name with the platform select-all, then sets the variable condition',async t=>{
 const w=branchWizard(t),r=await w.run({branches:[{name:'Свод',variable:'mode',operator:'=',value:1}]});
 assert.equal(r.status,'SUCCEEDED',r.error);
 assert.equal(w.ui.name,'Свод');
 assert.deepEqual(r.configuration.branches,[{index:0,name:'Свод'}]);
 assert.deepEqual(r.configuration.conditions,[{index:0,variable:'mode',relation:'=',value:1}]);
 assert.equal(w.ui.page,'done');
});

// A13: after a gesture the stop left the uncommitted wizard open and release
// refused it in the Desktop. Here the field list is still open when the named
// variable is missing: the procedure closes the list, then its own wizard.
test('a stop after a gesture discards only its own draft and reports cleanup once the node is back on its graph',async t=>{
 const w=branchWizard(t),r=await w.run({branches:[{name:'Свод',variable:'nosuch',operator:'=',value:1}]});
 assert.equal(r.status,'AMBIGUOUS');assert.equal(r.effect_possible,true);
 assert.match(r.error,/^\[condition\] Condition variable "nosuch" is not an input variable/);
 assert.equal(r.cleanup_complete,true);assert.equal(r.draft_discarded,true);assert.equal(r.settings_applied,false);
 assert.equal(w.ui.closed,true);assert.equal(w.ui.picker,false);
 assert.deepEqual(w.ui.log.slice(w.ui.log.indexOf('Escape')),['Escape','Escape','click btnClose','confirm close']);
});

test('a stop under another owner presses no key and leaves cleanup unconfirmed',async t=>{
 const w=branchWizard(t,{foreign:true}),r=await w.run({branches:[{name:'Свод',variable:'mode',operator:'=',value:1}]});
 assert.equal(r.status,'AMBIGUOUS');assert.match(r.error,/owner changed/);
 assert.equal(r.cleanup_complete,false);assert.equal(r.draft_discarded,undefined);
 assert.equal(w.ui.closed,false);
 assert.deepEqual(w.ui.log.filter(e=>e==='Escape'||e.startsWith('click btnClose')||e==='confirm close'),[]);
});

// D54 live A13 №6 (Beta 2, ses_d7f20a015ffe34w6fJ5JQGCrmW, journal 10fc529f… lines 995–996): right after Next the new
// node's branch store held its one branch with an empty DisplayName and no selection. That read was taken as settled,
// and colBranch_ (a row tid Loginom never renders) was clicked until the 15 s timeout; Playwright's call log reached the model.
function portsWizard(t,{blankReads=4,rowTid=true,menuItem=true}={}){
 let clock=Date.now();t.mock.method(Date,'now',()=>clock);
 const ui={page:'ports',ports:[],menu:false,branchReads:0,selected:null,closed:false,clicks:[]};
 const name=()=>ui.branchReads<=blankReads?'':'Ветвь1';
 const read=()=>{
  if(ui.page==='ports')return {verified:true,page:'ports',error:null,ports:ui.ports.map((p,index)=>({index,record_id:String(index+1),kind:p.kind,name:'',label:'Порт'+(index+1),pass_to_output:p.pass}))};
  if(ui.page==='done')return {verified:true,page:'done',error:null};
  ui.branchReads++;
  return {verified:true,page:'branches',error:null,branches:[{index:0,record_id:'b',name:name(),active_in_debug:false}],selected_branch:ui.selected,debug_mode:false,conditions:[],field_options:null};
 };
 const locator=(selector,options)=>({count:async()=>selector.includes('btnAdd;mn;mn.i')?(ui.menu?1:0):1,first(){return this;},
  waitFor:async()=>{if(selector.includes('btnAdd;mn;mn.i')&&!ui.menu)throw Error('waitFor timeout');},
  click:async()=>{ui.clicks.push(selector);
   if(selector.includes('btnAdd;mn;mn.i')){
    if(!menuItem){clock+=15000;throw Error('locator.click: Timeout 15000ms exceeded.\nCall log:\n  - waiting for locator(\''+selector+'\').first()\n');}
    ui.ports.push({kind:options.hasText==='Таблица'?'table':'variables',pass:false});ui.menu=false;}
   else if(selector.includes(';btnAdd"'))ui.menu=true;
   else if(selector.includes('colPassToOutput_'))ui.ports[Number(/colPassToOutput_(\d+)/.exec(selector)[1])].pass=true;
   else if(selector.includes(';btnNext'))ui.page=ui.page==='ports'?'branches':'done';
   else if(selector.includes(';btnClose'))ui.closed=true;
   else if(selector.includes(';colBranch_')){
    // Playwright waits for a visible row with exactly this tid; Loginom renders it from the current name.
    if(!rowTid||name()===''||!selector.includes(';colBranch_'+name()+'"')){clock+=15000;
     throw Error('locator.click: Timeout 15000ms exceeded.\nCall log:\n  - waiting for locator(\''+selector+'\')\n');}
    ui.selected=0;}}});
 const page={locator,waitForTimeout:async ms=>{clock+=ms;},keyboard:{press:async()=>{},type:async()=>{}},mouse:{click:async()=>{}},
  evaluate:async(fn,arg)=>fn===read?read(arg):fn.toString().includes('x-message-box')?null:false};
 const readNode=async()=>({verified:true,surface:ui.closed?'graph':'wizard',...(ui.closed?{locked:false}:{}),document_id:'d',workflow_id:'w',node_id:'c'});
 return {ui,run:()=>configureCondition(page,{mode:'ports',parameters:{},binding:{workflow_ref:{prefix:'MF;TF-1'}},deadline:clock+600000},readNode,read)};
}

test('D54 a new Condition waits for its native branch name before selecting the branch row',async t=>{
 const w=portsWizard(t),r=await w.run();
 assert.equal(r.status,'SUCCEEDED',r.error);
 assert.deepEqual(r.configuration.branches,[{index:0,name:'Ветвь1'}]);
 assert.deepEqual(w.ui.clicks.filter(s=>s.includes('colBranch_')),['[data-tid="MF;TF-1;WizrdMCF;ConditionParamsWizard;colBranch_Ветвь1"]:visible']);
 assert.equal(w.ui.page,'done');
});

for(const [name,options,message] of [
 ['a branch name that never arrives',{blankReads:Infinity},/^\[branches\] Condition branch inventory did not settle: branches$/],
 ['a branch row that never becomes visible',{rowTid:false},/^\[branches\] Condition control ConditionParamsWizard;colBranch_Ветвь1 did not become visible within 15 s$/],
 ['an add menu item that never becomes clickable',{menuItem:false},/^\[ports\] Condition control ConditionSocketsWizard;btnAdd;mn;mn\.i did not become visible within 15 s$/],
])test('D54 '+name+' is a wizard readiness refusal with its own code and no Playwright call log',async t=>{
 const w=portsWizard(t,options),r=await w.run();
 assert.equal(r.status,'AMBIGUOUS');assert.match(r.error,message);
 assert.equal(r.error_code,'CONDITION_WIZARD_NOT_READY');
 assert.doesNotMatch(r.error,/locator\.|Call log|Timeout \d+ms/);
 // The ports were added, so the draft is discarded and the same node is proved back on its graph.
 assert.equal(r.cleanup_complete,true);assert.equal(r.draft_discarded,true);assert.equal(r.settings_applied,false);
 assert.equal(w.ui.closed,true);
});

test('D54 other Condition stops keep a Condition step code, and only readiness refusals ask for a plain repeat',async t=>{
 const w=branchWizard(t),r=await w.run({branches:[{name:'Свод',variable:'nosuch',operator:'=',value:1}]});
 assert.equal(r.error_code,'CONDITION_STEP_UNCONFIRMED');
 const graph={verified:true,document_id:'d',workflow_id:'w',node_id:'c',surface:'graph',locked:false};
 const receipt=code=>({status:'AMBIGUOUS',effect_possible:true,cleanup_complete:true,error:{code,message:'[branches] Condition branch inventory did not settle: branches'},
  output:{status:'AMBIGUOUS',verified:false,effect_possible:true,cleanup_complete:true,draft_discarded:true,settings_applied:false,closed_node_context:graph,node_context:owner}});
 assert.equal(conditionDraftRefusal(new NodeProcedureStepError(receipt('CONDITION_WIZARD_NOT_READY'))).nodePhaseRefusal.wizard_not_ready,true);
 assert.equal(conditionDraftRefusal(new NodeProcedureStepError(receipt('CONDITION_STEP_UNCONFIRMED'))).nodePhaseRefusal.wizard_not_ready,undefined);
});
