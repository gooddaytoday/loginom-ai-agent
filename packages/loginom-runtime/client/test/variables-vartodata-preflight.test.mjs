import test from 'node:test';
import assert from 'node:assert/strict';
import {preflightVariablesToTable,variablesToTableGraphSource} from '../lib/variables-vartodata-preflight.mjs';

const ref=node_id=>({document_id:'doc',workflow_id:'wf',node_id});
const request=(change=()=>{})=>{const r={document_id:'doc',workflow_ref:{workflow_id:'wf'},inputs:[],mode:'columns',parameters:{},mappings:[],
 finish:'execute',target:{kind:'existing',type:'variables.to_table',ref:ref('table')}};change(r);return r;};
const node=(id,type,label,ports=[])=>({ref:ref(id),type,label,variable_outputs:ports.map(port=>({kind:'variables',port,port_guid:id+port}))});
const graph=(...links)=>({complete:true,document_id:'doc',workflow_ref:{workflow_id:'wf'},
 nodes:[node('vars','variables.user','Переменные сценария',[0,4]),node('calc','variables.calculator','Расчёт',[0]),node('table','variables.to_table','В столбцы: a')],
 links:[],...(links.length?{variable_links:links}:{})});
const link=(source,output,input=0,kind='variables')=>({source,output,target:'table',input,kind,source_port_guid:'s',target_port_guid:'t'});
const ran=(...ids)=>()=>ids.map(id=>({cleanup_confirmed:true,outcome:{status:'SUCCEEDED',cleanup_complete:true,
 output:{node:ref(id),cleanup_complete:true,execution:{status:'completed',execution_id:'e-'+id}}}}));

// D44 live B10 №2: an unchanged run of an existing converter without variable_inputs takes its current graph link. Without
// exactly one link on variables input 0 nothing changes before the target, and the refusal names the graph's sources.
test('D44 the existing converter keeps its only variable link and refuses none or several with graph sources',async()=>{
 assert.deepEqual(variablesToTableGraphSource(request(),graph(link('calc',0),link('vars',4,0,'control'))),
  {source:ref('calc'),output:0,input:0,kind:'variables'});
 const refusal=fn=>{try{fn();}catch(error){return error;}assert.fail('refusal expected');};
 const none=refusal(()=>variablesToTableGraphSource(request(),graph()));
 assert.match(none.message,/нет связи на входе переменных 0; передай variable_inputs/);
 assert.deepEqual(none.nodePhaseRefusal,{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});
 assert.deepEqual(JSON.parse(none.message.slice(none.message.indexOf('[{"source"'))),[
  {source:ref('vars'),label:'Переменные сценария',outputs:[0,4]},{source:ref('calc'),label:'Расчёт',outputs:[0]}]);
 const several=refusal(()=>variablesToTableGraphSource(request(),graph(link('calc',0),link('vars',4))));
 assert.match(several.message,/несколько связей/);
 assert.deepEqual(JSON.parse(several.message.slice(several.message.indexOf('[{"source"'))),[{source:ref('calc'),output:0},{source:ref('vars'),output:4}]);

 const observed=[];
 const operation=(r,g)=>({parameters:r,nodeTargetAdapter:{observe:async(...args)=>{observed.push(args);return g;}}});
 const ctx={deadline:5,signal:'signal'};
 assert.deepEqual(await preflightVariablesToTable({operation:operation(request(),graph(link('calc',0))),nodeHistory:ran('calc')},ctx),
  {verified:true,cleanup_complete:true,target_variable_inputs:[{source:ref('calc'),output:0,input:0,kind:'variables'}]});
 assert.deepEqual(observed,[[{document_id:'doc',workflow_ref:{workflow_id:'wf'}},5,'signal']]);
 await assert.rejects(preflightVariablesToTable({operation:operation(request(),graph())},ctx),/нет связи/);
 await assert.rejects(preflightVariablesToTable({operation:operation(request(),{...graph(link('calc',0)),complete:false})},ctx),/полный граф/);
 for(const change of [r=>r.target={kind:'new',type:'variables.to_table'},r=>r.finish='close',
  r=>r.variable_inputs=[{source:ref('calc'),output:0,input:1,kind:'variables'}]]){
  observed.length=0;
  assert.deepEqual(await preflightVariablesToTable({operation:operation(request(change),graph())},ctx),{verified:true,cleanup_complete:true,not_applicable:true});
  assert.equal(observed.length,0);
 }
});

// D50 live A10 №5 (package check without the agent): an unchanged run of the existing «Переменные в таблицу» in a reopened
// package, whose variable chain had not run in this session, opened an empty derived output and ended AMBIGUOUS on a readiness
// timeout. Nothing was read or changed yet: refuse before the target with the route to run the variables source first.
test('D50 an existing converter whose variables source has not run in this session is refused before the target with the run route',async()=>{
 const operation=g=>({parameters:request(),nodeTargetAdapter:{observe:async()=>g}}),ctx={deadline:5,signal:'signal'};
 const failed=()=>[{cleanup_confirmed:true,outcome:{status:'AMBIGUOUS',cleanup_complete:false,output:{node:ref('calc'),cleanup_complete:false,execution:{status:'pending'}}}}];
 for(const nodeHistory of [undefined,()=>[],ran('vars'),failed]){
  await assert.rejects(preflightVariablesToTable({operation:operation(graph(link('calc',0))),nodeHistory},ctx),error=>{
   assert.deepEqual(error.nodePhaseRefusal,{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});
   assert.match(error.message,/источник переменных на входе 0 «Расчёт» не выполнен в этой сессии/);
   assert.ok(error.message.includes('dock_node_apply с target:{kind:"existing",ref:'+JSON.stringify(ref('calc'))+'}, inputs:[] и finish:"execute"'));
   return true;
  });
 }
 assert.deepEqual(await preflightVariablesToTable({operation:operation(graph(link('calc',0))),nodeHistory:ran('calc')},ctx),
  {verified:true,cleanup_complete:true,target_variable_inputs:[{source:ref('calc'),output:0,input:0,kind:'variables'}]});
 // Scenario variables are static: the user output needs no run.
 assert.deepEqual(await preflightVariablesToTable({operation:operation(graph(link('vars',4))),nodeHistory:()=>[]},ctx),
  {verified:true,cleanup_complete:true,target_variable_inputs:[{source:ref('vars'),output:4,input:0,kind:'variables'}]});
});

// Repeating the current link in variable_inputs rewires nothing: the output is
// just as empty until that source runs.
test('D50 applies when variable_inputs repeats the current source',async()=>{
 const same=request(r=>r.variable_inputs=[{source:ref('calc'),output:0,input:0,kind:'variables'}]);
 const run=(r,g,nodeHistory)=>preflightVariablesToTable({operation:{parameters:r,nodeTargetAdapter:{observe:async()=>g}},nodeHistory},{deadline:5,signal:'signal'});
 await assert.rejects(run(same,graph(link('calc',0)),()=>[]),error=>{
  assert.deepEqual(error.nodePhaseRefusal,{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});
  assert.match(error.message,/«Расчёт» не выполнен в этой сессии/);return true;
 });
 const passed={verified:true,cleanup_complete:true,not_applicable:true};
 assert.deepEqual(await run(same,graph(link('calc',0)),ran('calc')),passed);
 // A new link, or another output of the same node, is left to the target.
 for(const g of [graph(),graph(link('vars',4)),graph(link('calc',1))])assert.deepEqual(await run(same,g,()=>[]),passed);
});
