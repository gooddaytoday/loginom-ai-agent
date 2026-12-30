import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceCrossTableConfiguration} from '../lib/crosstable-node.mjs';
const root='MF;TF-1;WizrdMCF';
const owner={verified:true,document_id:'doc',workflow_id:'wf',node_id:'cross',tid:root};
function fixture(fault){
 let stage='crosstable';const calls=[];
 const changed={configuration:{node_context:owner},verified:true};
 // Captured native stage titles differ: the inline mapping page uses its own
 // heading even though its prepared GUID and wizard root remain the same.
 const state=()=>({wizard:{status:'observed',stage,root_tid:root,
  title:stage==='output_mapping'?'Настройка соответствия между столбцами':'Кросс-таблица'},
  prepared_node_context:fault==='owner'&&stage==='output_mapping'?{...owner,node_id:'foreign'}:owner,
  node_crosstable:{verified:true,dialogs:[]},node_mapping:{verified:false,reason:'mapping_render_bound'},
  ui:{elements:[{tid:root+';btnNext',ref:'next',allowed_actions:['wizard_step']}]}});
 const channel={async observe(o){calls.push(o);const s=state();if(fault==='title'&&stage==='output_mapping')s.wizard.title='Other';
  if(fault==='root'&&stage==='output_mapping')s.wizard.root_tid='Other';assert.ok(o.ready(s));return s;},
  async perform(o){const s=state();assert.ok(o.ready(s));assert.equal(o.resolve(s).verb,'wizard_step');stage=stage==='crosstable'?'output_mapping':'done';}};
 return {channel,changed,calls};
}
test('new inline output advances without pretending an empty mapping is a full inventory',async()=>{
 const f=fixture();const r=await advanceCrossTableConfiguration(f.channel,f.changed);
 assert.equal(r.validation.status,'accepted_by_loginom_next');assert.equal(r.validation.node_context,owner);
 assert.ok(f.calls.every(o=>o.readMappings!==true));assert.equal(r.configuration,f.changed.configuration);
});
test('deferred inline output still refuses a foreign node, wizard or title',async()=>{
 for(const fault of ['owner','root','title']){
  const f=fixture(fault);await assert.rejects(advanceCrossTableConfiguration(f.channel,f.changed),/inline output owner/);
 }
});

// Live 2026-12-24: «Goods» is the renamed Product. Rows change to M: Loginom kept the output «Goods» without a source and
// asked about lost links on Next. A pivot by Product and M keeps the rename.
const column=(name,index,type='real')=>({record_id:'s-'+name,field_id:String(index),index,name,label:name,type,required:true});
function saved({sources,rows}){
 let stage='crosstable',fetched=false,selected=null,targets=rows.map(([name,source],index)=>({record_id:'t-'+name,field_id:'f'+index,index,group_index:index,name,label:name,type:'real',required:false,inherited:false,excluded:false,exclusion_source:null,data_kind:'Непрерывный',from:source}));
 const calls=[],form=root+';DerivedDataSourceMappingEngineOutputPortWizard;',listed=()=>fetched?sources:[];
 const view=()=>targets.map(({from,...f},index)=>({...f,index,group_index:index,source:listed().find(s=>s.name===from)??null}));
 const state=options=>{const offset=options?.outputColumnPage?.offset??0,all=view(),fields=all.slice(offset,offset+8).map(f=>({...f,status:'observed',name_ref:'row-'+f.name,selected:selected===f.name}));
  return {wizard:{status:'observed',stage,root_tid:root,root_ref:'w',title:stage==='output_mapping'?'Настройка соответствия между столбцами':'Кросс-таблица',
    ...(stage==='output_mapping'&&all.length?{output_columns:{fields,page:{status:'complete_definition_page',schema_id:'x',offset,limit:8,total_columns:all.length,returned:fields.length,next_offset:offset+fields.length===all.length?null:offset+fields.length}}}:{})},
   prepared_node_context:owner,node_crosstable:{verified:true,dialogs:[]},node_mapping:{verified:true,inventory_complete:all.length>0,mapping_wizard:'DerivedDataSourceMappingEngineOutputPortWizard',autosync:false,node_context:owner,source_fields:listed(),target_fields:all},
   ui:{elements:[...all.map(f=>({ref:'row-'+f.name,allowed_actions:['click','press']})),{tid:root+';btnNext',ref:'next',allowed_actions:['wizard_step']},...['rbLinks;DisplayEl','btnGetSourceColumns','rbTable;DisplayEl','btnSyncThroughColumns'].map(key=>({tid:form+key,ref:key,allowed_actions:['click']}))]}};};
 const channel={async observe(o){const s=state(o);assert.ok(o.ready(s),o.condition);return s;},async perform(o){const a=o.resolve(state());calls.push(a.ref+(a.key?' '+a.key:''));
  if(a.ref==='next')stage=stage==='crosstable'?'output_mapping':'done';if(a.ref==='btnGetSourceColumns')fetched=true;if(a.ref.startsWith('row-')&&!a.key)selected=a.ref.slice(4);
  if(a.key==='Delete')targets=targets.filter(f=>f.name!==selected);
  if(a.ref==='btnSyncThroughColumns')targets=[...targets.map(f=>({...f,type:sources.find(s=>s.name===f.from).type})),...sources.filter(s=>!targets.some(f=>f.from===s.name)).map((s,i)=>({record_id:'new-'+s.name,field_id:'n'+i,name:s.name,label:s.label,type:s.type,required:false,inherited:false,excluded:false,exclusion_source:null,data_kind:'Непрерывный',from:s.name}))];}};
 return {channel,calls,names:()=>targets.map(f=>f.name)};
}
const changed={configuration:{node_context:owner},verified:true};
test('a renamed output whose rows are gone is removed and the new rows get an output',async()=>{
 const f=saved({sources:[column('M',0,'integer'),column('C_1',1,'integer')],rows:[['Goods','Product'],['C_1','C_1']]});
 const r=await advanceCrossTableConfiguration(f.channel,changed,true);
 assert.deepEqual(f.names(),['C_1','M']);assert.equal(r.processes_changed,true);assert.equal(r.validation.status,'accepted_by_loginom_next');
 assert.deepEqual(f.calls,['next','rbLinks;DisplayEl','btnGetSourceColumns','rbTable;DisplayEl','row-Goods','row-Goods Delete','btnSyncThroughColumns','next']);
});
test('a rename survives while its rows stay in the pivot',async()=>{
 const f=saved({sources:[column('Product',0,'string'),column('M',1,'integer'),column('C_1',2)],rows:[['Goods','Product'],['C_1','C_1']]});
 await advanceCrossTableConfiguration(f.channel,changed,true);assert.deepEqual(f.names(),['Goods','C_1','M']);assert.equal(f.calls.some(c=>c.endsWith('Delete')),false);
});
test('a saved output without renames goes on as before',async()=>{
 const f=saved({sources:[],rows:[]}),r=await advanceCrossTableConfiguration(f.channel,changed,true);
 assert.deepEqual(f.calls,['next','next']);assert.equal(r.processes_changed,undefined);
});
