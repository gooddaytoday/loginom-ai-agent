import test from 'node:test';
import assert from 'node:assert/strict';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {NODE_TYPES} from '../lib/node-contracts.mjs';
import {nodeApplyInputSchema} from '../lib/node-api.mjs';
test('variables calculator registers a native scalar handler independently of table calculator',()=>{
 const support=createCandidateNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'});
 const handler=support.nodeApplyHandlers.get('variables.calculator');assert.ok(handler);
 assert.deepEqual(handler.modes,['expression']);assert.equal(NODE_TYPES['variables.calculator'].tabular_outputs,0);
 assert.equal(NODE_TYPES['variables.calculator'].variable_outputs,1);assert.equal(NODE_TYPES['variables.calculator'].palette_group,'Переменные');
 assert.equal(NODE_TYPES['variables.user'].palette_group,'Трансформация');
 assert.ok(nodeApplyInputSchema.properties.target.properties.type.enum.includes('variables.calculator'));
 const request={target:{kind:'new'},inputs:[],mappings:[],read:{ports:[],variable_ports:[0]}};
 handler.validate({expressions:[{target:{kind:'new'},name:'a',label:'A',type:'integer',formula:'NULL'}]},'expression',request);
 assert.throws(()=>handler.validate({expressions:[{target:{kind:'new'},name:'a',label:'A',type:'integer',formula:'1'}]},'expression',{...request,read:{ports:[0]}}));
});

// D53 live A10 (package check without the agent): after Done of the unchanged «limit_vat» the graph settled (two equal
// samples), then Loginom replaced the node's SVG body (ref …1179 → …1215, same native identity and box, epoch 19459 →
// 19480). The selection before execution refused UI_REFERENCE_STALE without a gesture, and the run ended AMBIGUOUS; the
// same happened to Grouping and Variables union at this shared step. Only a proved replacement of the same prepared body
// is re-observed and selected once more.
for(const variant of ['same','foreign','masked'])test('D53 the variables calculator reselects only its proved replaced body after Done: '+variant,async()=>{
 const {createVariablesCalculatorNodeSupport}=await import('../lib/variables-calculator-node.mjs');
 const node={document_id:'doc',workflow_id:'flow',node_id:'calc'};
 const workflow={workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'scenario',label:'Scenario'}]};
 const tid='MF;TF-1;Graph;limit_vat',records=[],actions=[];
 let replaced=false,pending;
 const state=()=>({origin:'https://loginom.test',loginom_build:'7.4.2',workflow_ref:workflow,graph_identity:{status:'observed',container_ref:'graph'},
  dom_epoch:{document:'dom',revision:replaced?2:1},scan:{complete:true},wizard:{status:'absent'},
  prepared_node_context:{...node,verified:true,surface:'graph',locked:false,tid},
  ui:{dialogs:[],masks:replaced&&variant==='masked'?[{kind:'busy'}]:[],truncated:{dialogs:false,masks:false},elements:[{
   tid,ref:replaced?'ui-new-body':'ui-old-body',scope:'graph',identity:{native:replaced&&variant==='foreign'?'other':'calc'},
   graph_node:{part:'body'},signature:{tag:'g'},bounding_box:{x:1004,y:244,width:56,height:60},
   allowed_actions:['click'],interaction:{state:'point_observed'}}]}});
 const deadline=Date.now()+10000;
 const operation={id:'calc',deadline,action:{action_key:'node.apply',revision:'1'},parameters:{mode:'expression'},nodeApply:{request:{mode:'expression'},node}};
 const driver=createVariablesCalculatorNodeSupport({targetOrigin:'https://loginom.test',targetBuild:'7.4.2'}).nodeApplyDriverFactory({
  operation,now:Date.now,receiptOptions:()=>({}),
  onRecord:async row=>{records.push(structuredClone(row));if(row.phase==='node_step_prepared')pending=row;return structuredClone(row);},
  execute:async code=>{
   if(pending){const row=pending;pending=null;actions.push(row.action);
    const stale=row.action.ref==='ui-old-body';replaced=true;
    return {operation_id:row.internal_operation_id,action_key:'ui.act',status:stale?'NOT_APPLIED':'SUCCEEDED',
     phase:'preconditions',effect_possible:!stale,cleanup_complete:true,trace:[],
     ...(stale?{error:{code:'UI_REFERENCE_STALE',message:'Observed control is detached, hidden, disabled, or replaced'},output:state()}:{})};}
   if(code.includes('async function readOutputContext('))return {verified:true,node_context:state().prepared_node_context};
   return {status:'SUCCEEDED',output:state()};
  }});
 const run=driver.finishGraph('done',{document_id:node.document_id,workflow_ref:workflow,node,deadline});
 if(variant!=='same'){
  // Another identity or a late mask is not a proved replacement: the refusal stays, without a second gesture.
  await assert.rejects(run,/Observed control is detached/);assert.deepEqual(actions,[{verb:'click',ref:'ui-old-body'}]);return;
 }
 await run;
 assert.deepEqual(actions,[{verb:'click',ref:'ui-old-body'},{verb:'click',ref:'ui-new-body'}]);
 assert.deepEqual(records.filter(r=>r.phase==='node_step_refresh_authorized').map(r=>r.reason),['prepared_graph_body_replaced']);
});
