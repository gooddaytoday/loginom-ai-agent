import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceGroupingInputColumns} from '../lib/grouping-procedure.mjs';

// Loginom opens an existing Grouping with inline input mapping on «Настройка входных столбцов».
function inputColumnsFixture(change=()=>{},lost=false){
 const node={verified:true,surface:'wizard',document_id:'doc',workflow_id:'flow',node_id:'group'};
 const s={prepared_node_context:node,wizard:{status:'observed',stage:'input_mapping',title_status:'observed',title:'Настройка входных столбцов',root_ref:'wizard',root_tid:'root',
  owner_context:{status:'observed',node:{tid:'workflow>Group'},path:[]},controls:{btnNext:{status:'observed',enabled:true},btnPrev:{status:'observed',enabled:false}}},ui:{elements:[
   {tid:'root;TuneDataSourceInputPortWizard;btnAddMappingColumn'},
   {tid:'root;btnNext',ref:'ui-next',allowed_actions:['wizard_step']}
  ]}};
 const request={target:{kind:'existing',ref:{document_id:'doc',workflow_id:'flow',node_id:'group'}}},actions=[];
 change(s,request);
 const channel={observe:async spec=>{assert.equal(spec.readGrouping,true);if(!spec.ready(s))throw Error('Readiness refused');return structuredClone(s);},
  perform:async spec=>{assert.ok(spec.ready(s));assert.deepEqual(spec.identity(s),{node_context:s.prepared_node_context,owner:s.wizard.owner_context,root_ref:s.wizard.root_ref});
   const a=spec.resolve(s);actions.push(a);if(lost)throw Error('Lost Next reply');s.wizard.stage='grouping';}};
 return {s,request,actions,run:()=>advanceGroupingInputColumns(channel,request)};
}
test('existing Grouping advances only its owned initial input columns once to grouping',async()=>{
 const f=inputColumnsFixture();await f.run();assert.deepEqual(f.actions,[{verb:'wizard_step',ref:'ui-next',expected_stage:'grouping'}]);
});
test('Grouping already on its verified configuration page does not click Next',async()=>{
 const f=inputColumnsFixture(s=>{s.wizard.stage='grouping';s.node_grouping={verified:true};});await f.run();assert.deepEqual(f.actions,[]);
});
test('Grouping input-columns transition refuses other owners, ports, pages and new nodes',async()=>{
 for(const change of [s=>s.prepared_node_context.node_id='other',s=>s.prepared_node_context.surface='graph',s=>s.prepared_node_context.input_port={},
  s=>s.wizard.title='Другой мастер',s=>s.wizard.controls.btnNext.enabled=false,s=>s.wizard.controls.btnPrev.enabled=true,s=>s.ui.elements.shift(),
  (_s,r)=>r.target.kind='new']){
  const f=inputColumnsFixture(change);await assert.rejects(f.run(),/Readiness refused/);assert.deepEqual(f.actions,[]);
 }
});
test('lost Grouping initial Next reply is never replayed',async()=>{
 const f=inputColumnsFixture(()=>{},true);await assert.rejects(f.run(),/Lost Next reply/);assert.equal(f.actions.length,1);
});
