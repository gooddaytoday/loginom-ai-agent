import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceCalculatorInputColumns} from '../lib/calculator-procedure.mjs';

// Live r03 (7.4.2): an existing Calculator opened on «Настройка входных столбцов» after its lost links were deleted.
// node.apply waited 15 s for the expression page without pressing Next, twice on the same node.
function inputColumnsFixture(change=()=>{},lost=false){
 const node={verified:true,surface:'wizard',document_id:'doc',workflow_id:'flow',node_id:'calc'};
 const s={prepared_node_context:node,wizard:{status:'observed',stage:'input_mapping',title_status:'observed',title:'Настройка входных столбцов',root_ref:'wizard',root_tid:'root',
  owner_context:{status:'observed',node:{tid:'workflow>Calc',icon:'bg-vendor-icon-calcdata'},path:[]},controls:{btnNext:{status:'observed',enabled:true},btnPrev:{status:'observed',enabled:false}}},ui:{elements:[
   {tid:'root;TuneDataSourceInputPortWizard;btnAddMappingColumn'},
   {tid:'root;btnNext',ref:'ui-next',allowed_actions:['wizard_step']}
  ]}};
 const request={target:{kind:'existing',type:'transform.calculator',ref:{document_id:'doc',workflow_id:'flow',node_id:'calc'}}},actions=[];
 change(s,request);
 const channel={observe:async spec=>{assert.equal(spec.readCalculator,true);if(!spec.ready(s))throw Error('Readiness refused');return structuredClone(s);},
  perform:async spec=>{assert.ok(spec.ready(s));assert.deepEqual(spec.identity(s),{node_context:s.prepared_node_context,owner:s.wizard.owner_context,root_ref:s.wizard.root_ref});
   const a=spec.resolve(s);actions.push(a);if(lost)throw Error('Lost Next reply');s.wizard.stage='calculator';}};
 return {s,request,actions,run:()=>advanceCalculatorInputColumns(channel,request)};
}
test('existing Calculator advances only its owned initial input columns once to the expression page',async()=>{
 const f=inputColumnsFixture();await f.run();assert.deepEqual(f.actions,[{verb:'wizard_step',ref:'ui-next',expected_stage:'calculator'}]);
});
test('Calculator already on its verified expression page does not click Next',async()=>{
 const f=inputColumnsFixture(s=>{s.wizard.stage='calculator';s.node_calculator={verified:true};});await f.run();assert.deepEqual(f.actions,[]);
});
test('Calculator input-columns transition refuses other owners, ports, pages and new nodes',async()=>{
 for(const change of [s=>s.prepared_node_context.node_id='other',s=>s.prepared_node_context.surface='graph',s=>s.prepared_node_context.input_port={},
  s=>s.wizard.title='Другой мастер',s=>s.wizard.controls.btnNext.enabled=false,s=>s.wizard.controls.btnPrev.enabled=true,s=>s.ui.elements.shift(),
  s=>s.wizard.owner_context.status='unobserved',(_s,r)=>r.target.kind='new']){
  const f=inputColumnsFixture(change);await assert.rejects(f.run(),/Readiness refused/);assert.deepEqual(f.actions,[]);
 }
});
test('lost Calculator initial Next reply is never replayed',async()=>{
 const f=inputColumnsFixture(()=>{},true);await assert.rejects(f.run(),/Lost Next reply/);assert.equal(f.actions.length,1);
});
