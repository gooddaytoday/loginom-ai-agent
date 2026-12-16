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
 assert.deepEqual(await preflightVariablesToTable({operation:operation(request(),graph(link('calc',0)))},ctx),
  {verified:true,cleanup_complete:true,target_variable_inputs:[{source:ref('calc'),output:0,input:0,kind:'variables'}]});
 assert.deepEqual(observed,[[{document_id:'doc',workflow_ref:{workflow_id:'wf'}},5,'signal']]);
 await assert.rejects(preflightVariablesToTable({operation:operation(request(),graph())},ctx),/нет связи/);
 await assert.rejects(preflightVariablesToTable({operation:operation(request(),{...graph(link('calc',0)),complete:false})},ctx),/полный граф/);
 for(const change of [r=>r.target={kind:'new',type:'variables.to_table'},r=>r.finish='close',
  r=>r.variable_inputs=[{source:ref('calc'),output:0,input:0,kind:'variables'}]]){
  observed.length=0;
  assert.deepEqual(await preflightVariablesToTable({operation:operation(request(change),graph())},ctx),{verified:true,cleanup_complete:true,not_applicable:true});
  assert.equal(observed.length,0);
 }
});
