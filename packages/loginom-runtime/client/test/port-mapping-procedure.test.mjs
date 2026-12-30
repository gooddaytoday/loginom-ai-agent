import test from 'node:test';
import assert from 'node:assert/strict';
import {configureOutputAutosync,configureRequestedOutputAutosync} from '../lib/port-mapping-procedure.mjs';
import {validateNodeUiAction} from '../lib/workspace-ui.mjs';

function fixture(initial=true) {
 let value=initial,mutations=0,changed=false,foreign=false;
 const state=()=>({wizard:{status:'observed',stage:'output_mapping',root_ref:foreign?'other':'root',root_tid:'W',
  output_columns:{auto_sync:{status:'observed',value,ref:'auto'},
   page:{status:'complete_definition_page',schema_id:value?'s1':'s2',offset:0,limit:8,total_columns:1,returned:1,next_offset:null},
   fields:[{status:'observed',index:0,name:changed?'Changed':'Id',label:'Id',type:'integer',data_kind:'Дискретный',source:{cell_ref:'cell-'+mutations,status:'rendered_source',label:'Id',type:'integer'}}]}},
  ui:{elements:[{ref:'auto',tid:'W;ColumnsMappingEngineOutputPortWizard;btnAutoSyncThroughColumns',allowed_actions:['click']}]}});
 const channel={async observe(o){const s=state();if(!o.ready(s))throw new Error('Not ready');return s;},
  async perform(o){const s=state();assert.ok(o.ready(s));assert.deepEqual(o.resolve(s),{verb:'click',ref:'auto'});mutations++;value=!value;channel.afterMutation?.();}};
 return {channel,mutations:()=>mutations,change:()=>{changed=true;},foreign:()=>{foreign=true;}};
}

test('output autosync toggles once and preserves the full definition',async()=>{
 for(const value of [false,true]){const f=fixture(!value),r=await configureOutputAutosync(f.channel,value);
  assert.equal(f.mutations(),1);assert.equal(r.autosync.value,value);assert.equal(r.rendered_definition_preserved,true);assert.equal(r.settings_applied,false);}
});
test('already requested autosync value does not issue another toggle',async()=>{
 const f=fixture(false),r=await configureOutputAutosync(f.channel,false);assert.equal(f.mutations(),0);assert.equal(r.effect_possible,false);
});
test('autosync refuses changed fields and foreign wizard after an effect without retrying',async()=>{
 for(const kind of ['change','foreign']){const f=fixture();f.channel.afterMutation=f[kind];
  await assert.rejects(configureOutputAutosync(f.channel,false));assert.equal(f.mutations(),1);}
});
test('autosync requires an explicit boolean before observation',async()=>{
 await assert.rejects(configureOutputAutosync({},'false'),/boolean/);
});
test('output rename freezes native layout unless the request explicitly keeps autosync',async()=>{
 const rename={direction:'output',port:0,changes:[{source:{kind:'configured_field',name:'Id'},name:'Renamed'}]};
 for(const [mapping,expected,gestures] of [[rename,false,1],[{...rename,autosync:true},true,0]]){
  const f=fixture(),changes=[];
  await configureRequestedOutputAutosync(f.channel,mapping,changes);
  assert.equal(changes[0].autosync.value,expected);
  assert.equal(f.mutations(),gestures);
 }
});
test('a fields-only output order freezes the layout',async()=>{
 const f=fixture(),changes=[];
 const fields=['Amount','Id'].map(name=>({source:{kind:'configured_field',name}}));
 await configureRequestedOutputAutosync(f.channel,{direction:'output',port:0,fields},changes);
 assert.equal(f.mutations(),1);
 assert.deepEqual(changes.map(change=>change.autosync),[{before:true,value:false}]);
});

test('configured mapping resolves duplicate labels by source name with explicit order and exclusion',async()=>{
 const {resolveConfiguredOutputMapping:resolve}=await import('../lib/port-mapping-procedure.mjs');
 const configured=['A','B'].map(name=>({name,label:'Same',type:'string',data_kind:'Дискретный',used:true}));
 const native={verified:true,inventory_complete:true,source_identity_verified:true,autosync:true,
  source_fields:configured.map((c,i)=>({...c,required:false,record_id:'s'+i,field_id:String(i)}))};
 native.target_fields=native.source_fields.map((s,i)=>({name:s.name,label:s.label,type:s.type,data_kind:'Дискретный',required:false,record_id:'t'+i,source:s}));
 const mapping={direction:'output',port:0,autosync:false,fields:[{source:{kind:'configured_field',name:'B'},name:'First'},
  {source:{kind:'configured_field',name:'A'},excluded:true}]};
 const r=resolve(mapping,configured,native);assert.deepEqual(r.fields.map(f=>f.source.name),['B','A']);assert.equal(r.fields[0].name,'First');assert.equal(r.fields[1].excluded,true);
 native.target_fields[1].data_kind='Неопределенное';assert.equal(resolve(mapping,configured,native).fields[0].data_kind,'Неопределенное');
 for(const change of [m=>m.fields.pop(),m=>m.fields[0].source.name='A',m=>m.fields[0].source.name='Missing',m=>m.fields[0].excluded=true,
  m=>m.fields[0].name='A']){const m=structuredClone(mapping);change(m);assert.throws(()=>resolve(m,configured,native));}
 for(const required of [true,undefined]){const restricted=structuredClone(native);restricted.source_fields[0].required=required;assert.throws(()=>resolve(mapping,configured,restricted),/cannot be excluded/);}
 const bad=structuredClone(native);bad.source_fields[0].type='integer';assert.throws(()=>resolve(mapping,configured,bad));
});
test('second output mapping requires the verified exact native port owner',async()=>{
 const {resolveConfiguredOutputMapping:resolve}=await import('../lib/port-mapping-procedure.mjs');
 const configured=[{name:'Id',label:'Id',type:'integer',used:true}],native={verified:true,inventory_complete:true,source_identity_verified:true,autosync:true,
  mapping_wizard:'DerivedDataSourceOutputSocketWizard',source_fields:configured,target_fields:[],
  node_context:{verified:true,output_port:{port:1}}};
 assert.equal(resolve({direction:'output',port:1},configured,native).autosync,true);
 for(const context of [undefined,{verified:false,output_port:{port:1}},{verified:true,output_port:{port:0}},{verified:true,input_port:{port:1}}])
  assert.throws(()=>resolve({direction:'output',port:1},configured,{...native,node_context:context}),/direction/);
 assert.throws(()=>resolve({direction:'input',port:1},configured,native),/direction/);
});

function fieldFixture({links=false,prepared=false,ineligible=false,batchFailure,secondField=false}={}) {
 const original={record_id:'t',field_id:'0',index:0,name:'Amount',label:'Amount',type:'real',data_kind:'Непрерывный',
  source:{record_id:'s',field_id:'0',index:0,name:'Amount',label:'Amount',type:'real'}};
 const targets=[structuredClone(original)];
 if(secondField)targets.push({...structuredClone(original),record_id:'t2',field_id:'1',index:1,name:'Other',label:'Other',
  source:{record_id:'s2',field_id:'1',index:1,name:'Other',label:'Other',type:'real'}});
 const sources=structuredClone(targets.map(target=>target.source));
 let editor=null,draft={},mutations=0,table=!links;
 const field={current:structuredClone(original),source:original.source,name:'Mapped',label:'Сумма'},observations=[],actions=[];
 const property=name=>({status:'observed',value:draft[name],input_ref:'ui-'+name,owner_ref:'owner-'+name});
 const state=()=>{
  const fields=targets.map(target=>({...target,status:'observed',name_ref:'name-'+target.record_id,selected:editor===target}));
  const params=editor?{status:'observed',root_ref:'editor',selected_column:{...editor,status:'observed'},fields:{name:property('name'),label:property('label')}}:undefined;
  return {...(prepared?{prepared_node_context:{verified:true,surface:'wizard'}}:{}),wizard:{status:'observed',stage:'output_mapping',root_ref:'wizard',root_tid:'W',column_parameters:params,
   output_columns:{fields,page:{status:'complete_definition_page',offset:0,limit:8,returned:fields.length,total_columns:fields.length,next_offset:null,schema_id:'schema'}}},
   node_mapping:{verified:true,inventory_complete:true,source_identity_verified:true,autosync:false,source_fields:sources,target_fields:targets,rendered_indices:fields.map(f=>f.index),
    ...(links?{mapping_wizard:'DerivedDataSourceOutputSocketWizard',node_context:{verified:true,node_id:'own'}}:{}),
    ...(links&&!table?{source_selection:{verified:true,record_ids:[]}}:{})},
   ui:{elements:[...(links?['Table','Links'].map(view=>({ref:view,tid:'W;DerivedDataSourceOutputSocketWizard;rb'+view+';DisplayEl',
      signature:{check_state:{kind:'radio',source:'loginom_ext',checked:view==='Table'?table:!table}},allowed_actions:['click']})):[]),
    ...(editor?[...['name','label'].map(k=>({ref:'ui-'+k,wizard_field:{scope:'output_column',name:k,root_ref:'editor',
       wizard_root_ref:'wizard',owner_ref:ineligible&&k==='label'?'foreign':'owner-'+k},allowed_actions:['set_wizard_field']})),
      {ref:'apply',column_close:{scope:'output'},allowed_actions:['apply_output_column']}]:fields.map(f=>({ref:f.name_ref,allowed_actions:['double_click']})))]}};
 };
 const channel={async observe(o){observations.push(o.condition);const s=structuredClone(state());channel.onObserve?.(o,s);if(!o.ready(s))throw Error('Not ready');return s;},
  async perform(o){const s=structuredClone(state());assert.ok(o.ready(s));const a=o.resolve(s);actions.push(a.verb);mutations++;
   if(a.verb==='click'&&a.ref==='Table'){table=true;channel.afterTable?.(targets[0]);}
   else if(a.verb==='double_click'){editor=targets.find(f=>'name-'+f.record_id===a.ref);draft={name:editor.name,label:editor.label};}
   else if(a.verb==='set_wizard_field')draft[a.ref.slice(3)]=a.text;
   else if(a.verb==='set_wizard_fields'){
    validateNodeUiAction(a,s,s.prepared_node_context);
    if(batchFailure)throw batchFailure;
    for(const {ref,text} of a.fields)draft[ref.slice(3)]=text;
    return {output:structuredClone(state())};
   }
   else if(a.verb==='apply_output_column'){Object.assign(editor,draft);channel.afterApply?.(editor);editor=null;}
   else throw Error('Unexpected action');
  }};
 return {channel,field,mutations:()=>mutations,observations,actions};
}
test('output field driver edits name and label once and proves native source preservation',async()=>{
 const {configureOutputField}=await import('../lib/port-mapping-procedure.mjs');
 const f=fieldFixture(),r=await configureOutputField(f.channel,f.field);assert.equal(r.verified,true);assert.equal(r.field.name,'Mapped');assert.equal(r.field.source.record_id,'s');assert.equal(f.mutations(),4);
});
test('prepared output editor uses the batch readback for Apply and verifies the native mapping',async()=>{
 const {configureOutputField}=await import('../lib/port-mapping-procedure.mjs');
 const f=fieldFixture({prepared:true}),result=await configureOutputField(f.channel,f.field);
 assert.equal(result.field.name,'Mapped');assert.equal(result.field.label,'Сумма');
 assert.equal(f.mutations(),3);
 assert.ok(!f.observations.includes('output field Apply ready'));
 assert.ok(f.observations.includes('native output field after Apply'));
});
test('prepared output editor falls back before dispatch if the batch validator rejects a field binding',async()=>{
 const {configureOutputField}=await import('../lib/port-mapping-procedure.mjs');
 const f=fieldFixture({prepared:true,ineligible:true}),result=await configureOutputField(f.channel,f.field);
 assert.equal(result.field.name,'Mapped');assert.equal(result.field.label,'Сумма');
 assert.deepEqual(f.actions,['double_click','set_wizard_field','set_wizard_field','apply_output_column']);
 assert.ok(f.observations.includes('output field Apply ready'));
 assert.ok(f.observations.includes('native output field after Apply'));
});
test('a wholly covered output input is read again until it is visible and only then edited',async()=>{
 const {configureOutputField}=await import('../lib/port-mapping-procedure.mjs');
 const f=fieldFixture({prepared:true}),observe=f.channel.observe;let covered=true,looks=0;
 f.channel.onObserve=(o,s)=>{const input=s.ui.elements.find(e=>e.ref==='ui-name');if(input)input.interaction={state:covered?'point_not_observed':'point_observed'};};
 // The real channel repeats an observation that is not ready.
 f.channel.observe=async o=>{try{return await observe(o);}catch(error){if(o.condition!=='bound output field editor'||!covered)throw error;
  looks++;assert.deepEqual(f.actions,['double_click']);covered=false;return observe(o);}};
 const result=await configureOutputField(f.channel,f.field);
 assert.equal(looks,1);assert.equal(result.field.name,'Mapped');assert.deepEqual(f.actions,['double_click','set_wizard_fields','apply_output_column']);
});
test('prepared output editor refuses further writes after an uncertain batch',async()=>{
 const {configureOutputField}=await import('../lib/port-mapping-procedure.mjs');
 const failure=new Error('Batch receipt uncertain'),f=fieldFixture({prepared:true,batchFailure:failure});
 await assert.rejects(configureOutputField(f.channel,f.field),error=>error===failure);
 assert.deepEqual(f.actions,['double_click','set_wizard_fields']);
});
test('output field driver rejects changed identity and unexpected post-Apply state',async()=>{
 const {configureOutputField}=await import('../lib/port-mapping-procedure.mjs');
 const before=fieldFixture();before.field.current.record_id='foreign';await assert.rejects(configureOutputField(before.channel,before.field));assert.equal(before.mutations(),0);
 const after=fieldFixture();after.channel.afterApply=c=>{c.source={...c.source,record_id:'foreign'};};await assert.rejects(configureOutputField(after.channel,after.field),/unrelated/);assert.equal(after.mutations(),4);
});
test('output field driver preserves a matching field without opening its editor',async()=>{
 const {configureOutputField}=await import('../lib/port-mapping-procedure.mjs');const f=fieldFixture();f.field.name='Amount';f.field.label='Amount';
 assert.equal((await configureOutputField(f.channel,f.field)).effect_possible,false);assert.equal(f.mutations(),0);
});
test('planned output edits bind their baseline after the owned Links to Table switch (D69 p18)',async()=>{
 const {configureOutputFields}=await import('../lib/port-mapping-procedure.mjs');
 const f=fieldFixture({links:true});
 const observations=[],observe=f.channel.observe;
 f.channel.observe=o=>{observations.push(o);return observe(o);};
 const result=await configureOutputFields(f.channel,{direction:'output',port:0,fields:[{source:{kind:'configured_field',name:'Amount'},name:'Mapped',label:'Сумма'}]},
  [{name:'Amount',label:'Amount',type:'real',used:true}]);
 assert.equal(result.verified,true);assert.equal(result.definition.source_selection,undefined);
 assert.equal(result.definition.target_fields[0].name,'Mapped');assert.equal(result.definition.target_fields[0].source.record_id,'s');
 assert.equal(f.mutations(),5);
 assert.equal(observations.filter(o=>o.readMappings&&o.outputColumnPage).length,1,
  'Bind the addressed row and the complete native mapping in one observation');
 assert.equal(observations.filter(o=>o.readMappings&&!o.outputColumnPage).length,3,
  'Reuse the Table view receipt and check the complete mapping after Apply');
});
test('D69 output edits still reject unrelated native changes at the view switch or field Apply',async()=>{
 const {configureOutputFields}=await import('../lib/port-mapping-procedure.mjs');
 for(const stage of ['afterTable','afterApply']){
  const f=fieldFixture({links:true});f.channel[stage]=c=>{c.source={...c.source,record_id:'foreign'};};
  await assert.rejects(configureOutputFields(f.channel,{direction:'output',port:0,fields:[{source:{kind:'configured_field',name:'Amount'},name:'Mapped',label:'Сумма'}]},
   [{name:'Amount',label:'Amount',type:'real',used:true}]),stage==='afterApply'?/unrelated/:/Not ready/);
  assert.equal(f.mutations(),stage==='afterTable'?1:5);
 }
});

test('planned output edits refuse a changed native mapping on the second addressed read',async()=>{
 const {configureOutputFields}=await import('../lib/port-mapping-procedure.mjs');
 const f=fieldFixture({secondField:true});
 const configured=['Amount','Other'].map(name=>({name,label:name,type:'real',used:true}));
 const mapping={direction:'output',port:0,fields:configured.map(({name})=>({source:{kind:'configured_field',name},name:name+'Mapped'}))};
 const normal=fieldFixture({secondField:true});
 const result=await configureOutputFields(normal.channel,mapping,configured);
 assert.deepEqual(result.definition.target_fields.map(field=>field.name),['AmountMapped','OtherMapped']);
 f.channel.onObserve=(options,state)=>{
  if(options.readMappings&&options.outputColumnPage&&f.actions.includes('apply_output_column')){
   assert.equal(state.node_mapping.target_fields[0].name,'AmountMapped');
   state.node_mapping.target_fields[0].label='Changed after Apply';
  }
 };
 await assert.rejects(configureOutputFields(f.channel,mapping,configured),/Not ready/);
 assert.deepEqual(f.actions,['double_click','set_wizard_field','apply_output_column']);
});

function reorderFixture(grouped=false,sourceSelection) {
 const sources=(grouped?['A','B','C','D']:['A','B','C']).map((name,i)=>({name,label:name,record_id:'s'+i,field_id:String(i),index:i,type:'string'}));
 let fields=sources.map((source,index)=>({name:source.name,label:source.label,type:'string',data_kind:'Дискретный',record_id:'t'+index,field_id:String(index),index,source})),selected=null,actions=0;
 if(grouped)fields=fields.map((f,i)=>({...f,excluded:i>=2,group_index:i%2}));
 const state=()=>({wizard:{root_ref:'wizard',root_tid:'W',stage:'output_mapping',output_columns:{page:{status:'complete_definition_page',schema_id:'schema',offset:0,limit:8,total_columns:fields.length,returned:fields.length,next_offset:null},fields:fields.map(f=>({...f,status:'observed',name_ref:f.record_id,selected:f.record_id===selected}))}},
  node_mapping:{verified:true,inventory_complete:true,source_identity_verified:true,autosync:false,...(grouped?{mapping_wizard:'DerivedDataSourceOutputSocketWizard'}:{}),...(sourceSelection===undefined?{}:{source_selection:sourceSelection}),source_fields:sources,target_fields:fields,rendered_indices:fields.map(f=>f.index)},
  ui:{elements:[...fields.map(f=>({ref:f.record_id,allowed_actions:['click']})),{ref:'up',tid:'W;'+(grouped?'DerivedDataSourceOutputSocketWizard':'ColumnsMappingEngineOutputPortWizard')+';btnMoveMappingColumnUp',allowed_actions:['click']}]}});
 const channel={async observe(o){const s=structuredClone(state());channel.onObserve?.(o,s);if(!o.ready(s))throw Error('Not ready');return s;},async perform(o){const s=structuredClone(state());assert.ok(o.ready(s));const a=o.resolve(s);actions++;
  if(a.ref!=='up')selected=a.ref;else{const index=fields.findIndex(f=>f.record_id===selected);assert.ok(index>0);if(grouped)assert.equal(fields[index-1].excluded,fields[index].excluded);[fields[index-1],fields[index]]=[fields[index],fields[index-1]];fields=fields.map((f,index)=>({...f,index,...(grouped?{group_index:index%2}:{})}));if(channel.sourceSelectionAfterMove)sourceSelection=channel.sourceSelectionAfterMove(sourceSelection);channel.afterMove?.(fields);}}};
 return {channel,actions:()=>actions};
}
test('output reorder moves only requested records and retains native source identities',async()=>{
 const {reorderOutputFields}=await import('../lib/port-mapping-procedure.mjs');const f=reorderFixture(),r=await reorderOutputFields(f.channel,['t2','t1','t0']);
 assert.equal(r.moves,3);assert.equal(f.actions(),5);assert.deepEqual(r.definition.target_fields.map(f=>f.source.name),['C','B','A']);
 const noop=await reorderOutputFields(f.channel,['t2','t1','t0']);assert.equal(noop.effect_possible,false);assert.equal(f.actions(),5);
});
test('output reorder selects again when the reconciled selection has the wrong page offset',async()=>{
 const {reorderOutputFields}=await import('../lib/port-mapping-procedure.mjs');
 const f=reorderFixture();
 f.channel.onObserve=(options,state)=>{
  if(options.readMappings&&options.outputColumnPage&&f.actions()===2){
   assert.equal(state.wizard.output_columns.fields[1].selected,true);
   state.wizard.output_columns.page.offset=8;
  }
 };
 const result=await reorderOutputFields(f.channel,['t2','t0','t1']);
 assert.equal(result.moves,2);
 assert.equal(f.actions(),4,'select both times before moving');
 assert.deepEqual(result.definition.target_fields.map(field=>field.record_id),['t2','t0','t1']);
});
test('output reorder stops when post-move readback has a different wizard root or stage',async()=>{
 const {reorderOutputFields}=await import('../lib/port-mapping-procedure.mjs');
 for(const [key,value] of [['root_ref','foreign-wizard'],['stage','input_mapping']]){
  const f=reorderFixture();
  f.channel.onObserve=(options,state)=>{
   if(options.readMappings&&options.outputColumnPage&&f.actions()===2)state.wizard[key]=value;
  };
  await assert.rejects(reorderOutputFields(f.channel,['t2','t0','t1']),/Not ready/);
  assert.equal(f.actions(),2,key);
 }
});
test('output reorder refuses incomplete goals and stops after an unexpected native change',async()=>{
 const {reorderOutputFields}=await import('../lib/port-mapping-procedure.mjs');
 for(const ids of [['t0'],['t0','t0','t2'],['t0','t1','foreign']]){const f=reorderFixture();await assert.rejects(reorderOutputFields(f.channel,ids));assert.equal(f.actions(),0);}
 const f=reorderFixture();f.channel.afterMove=fields=>{fields[0].label='Wrong';};await assert.rejects(reorderOutputFields(f.channel,['t2','t1','t0']),/unrelated/);assert.equal(f.actions(),2);
});

test('output reorder permits only disappearance of a verified empty source selection',async()=>{
 const {reorderOutputFields}=await import('../lib/port-mapping-procedure.mjs');
 const f=reorderFixture(true,{verified:true,record_ids:[]});
 f.channel.sourceSelectionAfterMove=()=>undefined;
 const result=await reorderOutputFields(f.channel,['t1','t0','t3','t2']);
 assert.equal(result.moves,2);assert.equal(f.actions(),4);
 assert.equal(Object.hasOwn(result.definition,'source_selection'),false);
 assert.deepEqual(result.definition.target_fields.map(f=>f.record_id),['t1','t0','t3','t2']);
});
for(const sourceSelection of [
 {verified:true,record_ids:['s0']},
 {verified:false,record_ids:[]},
 {verified:true,record_ids:[],unexpected:true},
])test('output reorder retains the source selection guard: '+JSON.stringify(sourceSelection),async()=>{
 const {reorderOutputFields}=await import('../lib/port-mapping-procedure.mjs');
 const f=reorderFixture(true,sourceSelection);f.channel.sourceSelectionAfterMove=()=>undefined;
 await assert.rejects(reorderOutputFields(f.channel,['t1','t0','t3','t2']),/unrelated native mapping state/);
 assert.equal(f.actions(),2,'stop after the first move, before another selection or move');
});
test('output reorder refuses another mapping change even when empty selection disappears',async()=>{
 const {reorderOutputFields}=await import('../lib/port-mapping-procedure.mjs');
 const f=reorderFixture(true,{verified:true,record_ids:[]});f.channel.sourceSelectionAfterMove=()=>undefined;
 f.channel.afterMove=fields=>{fields[0].source.label='Changed';};
 await assert.rejects(reorderOutputFields(f.channel,['t1','t0','t3','t2']),/unrelated native mapping state/);
 assert.equal(f.actions(),2);
});
test('output reorder refuses a newly nonempty source selection',async()=>{
 const {reorderOutputFields}=await import('../lib/port-mapping-procedure.mjs');
 const f=reorderFixture(true,{verified:true,record_ids:[]});
 f.channel.sourceSelectionAfterMove=()=>({verified:true,record_ids:['s0']});
 await assert.rejects(reorderOutputFields(f.channel,['t1','t0','t3','t2']),/unrelated native mapping state/);
 assert.equal(f.actions(),2);
});

 test('field edit planning breaks cycles without taking an existing or requested name',async()=>{
 const {planOutputFieldEdits:plan}=await import('../lib/port-mapping-procedure.mjs');
 const fields=['A','B','C','DockMappingTemporary1'].map((name,i)=>({current:{record_id:'t'+i,name,label:name},name:['B','C','A',name][i],label:'Label'+i}));
 const steps=plan(fields);assert.equal(steps.filter(s=>s.temporary).length,1);assert.equal(steps.find(s=>s.temporary).name,'DockMappingTemporary2');
 const state=new Map(fields.map(f=>[f.current.record_id,{...f.current}]));
 for(const s of steps){assert.ok(![...state.values()].some(f=>f.record_id!==s.record_id&&f.name.toLowerCase()===s.name.toLowerCase()));state.set(s.record_id,{...state.get(s.record_id),name:s.name,label:s.label});}
 for(const f of fields){assert.equal(state.get(f.current.record_id).name,f.name);assert.equal(state.get(f.current.record_id).label,f.label);}
 const bad=structuredClone(fields);bad[1].name='b';assert.throws(()=>plan(bad),/Ambiguous/);
 const excluded=structuredClone(fields);excluded[0].excluded=true;assert.throws(()=>plan(excluded),/Supported/);
 });
 test('field edit planning leaves matching fields untouched and orders a free rename chain',async()=>{
 const {planOutputFieldEdits:plan}=await import('../lib/port-mapping-procedure.mjs');
 const fields=['A','B','C'].map((name,i)=>({current:{record_id:'t'+i,name,label:name},name:['B','D','C'][i],label:name}));
 assert.deepEqual(plan(fields).map(s=>s.record_id),['t1','t0']);
 assert.deepEqual(plan(fields.map(f=>({...f,name:f.current.name}))),[]);
 });
 test('batch output field edits validate exclusions before opening any editor',async()=>{
 const {configureOutputFields}=await import('../lib/port-mapping-procedure.mjs');const f=fieldFixture();
 const configured=[{name:'Amount',label:'Amount',type:'real',used:true}];
 await assert.rejects(configureOutputFields(f.channel,{direction:'output',port:0,fields:[{source:{kind:'configured_field',name:'Amount'},excluded:true}]},configured),/cannot be excluded/);assert.equal(f.mutations(),0);
 const r=await configureOutputFields(f.channel,{direction:'output',port:0,fields:[{source:{kind:'configured_field',name:'Amount'},name:'Mapped',label:'Сумма'}]},configured);
 assert.equal(r.verified,true);assert.equal(r.edits.length,1);assert.equal(f.mutations(),4);
 });

function exclusionFixture({links=false,rowDelete=false,deleteMode='valid'}={}) {
 const sources=['A','B','C'].map((name,index)=>({record_id:'s'+index,field_id:String(index),index,name,label:name,type:'string',required:false}));
 const native={verified:true,inventory_complete:true,source_identity_verified:true,mapping_wizard:'DerivedDataSourceOutputSocketWizard',autosync:true,source_fields:sources,
  target_fields:sources.map((source,index)=>({...source,record_id:'t'+index,source,group_index:index,excluded:false,inherited:false,exclusion_source:null,data_kind:'Дискретный'})),rendered_indices:[0,1,2]};
 const hasView=links;
 if(hasView){native.source_selection={verified:true,record_ids:[]};native.node_context={verified:true,node_id:'owned'};}
 let selected=null,count=0;
 const state=()=>({node_mapping:structuredClone(native),wizard:{status:'observed',stage:'output_mapping',root_tid:'W',root_ref:'root',output_columns:{
  page:{status:'complete_definition_page',schema_id:'schema',offset:0,limit:8,total_columns:native.target_fields.length,returned:native.target_fields.length,next_offset:null},
  fields:native.target_fields.map(f=>({...f,status:'observed',name_ref:f.record_id,selected:selected===f.record_id}))}},
 ui:{elements:[...native.target_fields.map(f=>({ref:f.record_id,tid:'W;DerivedDataSourceOutputSocketWizard;colName_'+f.name,allowed_actions:['click']})),
  ...(!rowDelete?[{ref:'exclude',tid:'W;DerivedDataSourceOutputSocketWizard;btnAddMappingToExcluded',allowed_actions:['click']}]:selected?[{ref:'inline-exclude',identity:{anchor_tid:(deleteMode==='foreign_wizard'?'OTHER':'W')+';DerivedDataSourceOutputSocketWizard;colTargetDelete_'+(deleteMode==='foreign_field'?'A':native.target_fields.find(f=>f.record_id===selected).name),path:deleteMode==='foreign_path'?[1,0]:[0,0]},
   signature:{tag:deleteMode==='wrong_tag'?'a':'img'},role:'button',visible:deleteMode!=='hidden',enabled:deleteMode!=='disabled',interaction:{state:deleteMode==='no_point'?'point_not_observed':'point_observed'},allowed_actions:deleteMode==='disabled'?[]:['click']},...(deleteMode==='duplicate'?[{ref:'inline-duplicate',identity:{anchor_tid:'W;DerivedDataSourceOutputSocketWizard;colTargetDelete_B',path:[0,0]},signature:{tag:'img'},role:'button',visible:true,enabled:true,interaction:{state:'point_observed'},allowed_actions:['click']}]:[])]:[]),
  ...(rowDelete&&deleteMode==='disabled_toolbar'?[{ref:'exclude',tid:'W;DerivedDataSourceOutputSocketWizard;btnAddMappingToExcluded',allowed_actions:[]}]:[]),
  ...(hasView?['Table','Links'].map(name=>({ref:name,tid:'W;DerivedDataSourceOutputSocketWizard;rb'+name+';DisplayEl',allowed_actions:['click'],signature:{check_state:{kind:'radio',source:'loginom_ext',checked:name==='Links'?links:!links}}})):[])]}});
 const channel={observe:async o=>{const s=state();assert.ok(o.ready(s),o.condition);return s;},perform:async o=>{
  const s=state();assert.ok(o.ready(s));const a=o.resolve(s);count++;
  if(a.ref==='Table'){links=false;delete native.source_selection;channel.afterTable?.(native);}
  else if(['exclude','inline-exclude'].includes(a.ref)){
   const field=native.target_fields.find(f=>f.record_id===selected),source=field.source;
   const groups=new Map();native.target_fields=native.target_fields.filter(f=>f!==field).map((f,index)=>{
    const group_index=groups.get(f.excluded)??0;groups.set(f.excluded,group_index+1);return {...f,index,group_index};
   });
   if(a.ref==='exclude')native.target_fields.push({...source,label:source.name,record_id:'excluded'+count,field_id:String(99+count),index:2,group_index:groups.get(true)??0,excluded:true,inherited:false,source:null,exclusion_source:source,data_kind:'Неопределенное'});
   selected=null;channel.afterExclude?.(native);
  }else {selected=a.ref;channel.afterSelection?.(native);}
 }};
 return {channel,native,count:()=>count};
}
test('exclusion binds its unchanged-mapping baseline after the owned Links to Table switch',async()=>{
 const {excludeOutputField}=await import('../lib/port-mapping-procedure.mjs');
 const f=exclusionFixture({links:true}),r=await excludeOutputField(f.channel,'s1');
 assert.equal(r.verified,true);assert.equal(r.source_identity_verified,true);assert.equal(f.count(),3);
 assert.equal(r.definition.source_selection,undefined);assert.equal(r.excluded_source.record_id,'s1');
 for(const change of [n=>{n.autosync=false;},n=>{n.source_fields[0].name='changed';},n=>{n.node_context.node_id='foreign';}]){
  const bad=exclusionFixture({links:true});bad.channel.afterTable=change;
  await assert.rejects(excludeOutputField(bad.channel,'s1'));assert.equal(bad.count(),1);
 }
});
test('optional exclusion creates one source exclusion, preserves all other fields and is idempotent',async()=>{
 const {excludeOutputField}=await import('../lib/port-mapping-procedure.mjs');
 const f=exclusionFixture(),r=await excludeOutputField(f.channel,'s1');assert.equal(r.verified,true);assert.equal(f.count(),2);
 assert.equal(r.excluded_record.source,null);assert.equal(r.excluded_record.exclusion_source.record_id,'s1');
 assert.deepEqual(r.definition.target_fields.map(f=>f.name),['A','C','B']);
 assert.equal((await excludeOutputField(f.channel,'s1')).effect_possible,false);assert.equal(f.count(),2);
});

test('optional exclusion never substitutes the distinct Table row delete action',async()=>{
 const {excludeOutputField}=await import('../lib/port-mapping-procedure.mjs');
 const f=exclusionFixture({rowDelete:true});
 f.native.source_fields[1].label=f.native.target_fields[1].label='Расстояние до центра кластера';
 await assert.rejects(excludeOutputField(f.channel,'s1'),/Optional output exclusion action unavailable/);
 assert.equal(f.count(),1,'selection only; no destructive row delete');
 for(const deleteMode of ['foreign_wizard','foreign_field','foreign_path','wrong_tag','disabled','hidden','no_point','duplicate','disabled_toolbar']){
  const bad=exclusionFixture({rowDelete:true,deleteMode});
  await assert.rejects(excludeOutputField(bad.channel,'s1'),/Optional output exclusion action unavailable/);
  assert.equal(bad.count(),1,deleteMode+': only selection, no exclusion gesture');
 }
});
test('batch exclusions preserve the active field and repeated full mapping needs no gestures',async()=>{
 const {configureOutputFields}=await import('../lib/port-mapping-procedure.mjs'),f=exclusionFixture();
 const configured=f.native.source_fields.map(s=>({...s,used:true}));
 const mapping={direction:'output',port:0,fields:configured.map(s=>({source:{kind:'configured_field',name:s.name},excluded:s.name!=='A'}))};
 const r=await configureOutputFields(f.channel,mapping,configured);
 assert.equal(r.verified,true);assert.equal(f.count(),4);
 assert.deepEqual(r.definition.target_fields.map(f=>[f.name,f.excluded,f.group_index]),[['A',false,0],['B',true,0],['C',true,1]]);
 const repeat=await configureOutputFields(f.channel,mapping,configured);assert.equal(repeat.effect_possible,false);assert.equal(f.count(),4);
 const restore=structuredClone(mapping);restore.fields[1].excluded=false;
 await assert.rejects(configureOutputFields(f.channel,restore,configured),/Restoring/);assert.equal(f.count(),4);
});
test('exclusion retains source identity when Loginom resets the service label to its name',async()=>{
 const {configureOutputFields}=await import('../lib/port-mapping-procedure.mjs'),f=exclusionFixture();
 f.native.source_fields[1].label='Дата';f.native.target_fields[1].label='Дата';
 const configured=f.native.source_fields.map(s=>({...s,used:true}));
 const mapping={direction:'output',port:0,fields:configured.map(s=>({source:{kind:'configured_field',name:s.name},excluded:s.name==='B'}))};
 const result=await configureOutputFields(f.channel,mapping,configured);
 assert.equal(result.verified,true);assert.equal(result.definition.target_fields.at(-1).label,'B');
 assert.equal(result.definition.target_fields.at(-1).exclusion_source.label,'Дата');
 assert.equal((await configureOutputFields(f.channel,mapping,configured)).effect_possible,false);
 assert.equal(f.count(),2);
});

test('batch exclusion validates immutable names and every restriction before its first gesture',async()=>{
 const {configureOutputFields}=await import('../lib/port-mapping-procedure.mjs');
 for(const change of [
  (f,m)=>{m.fields[1].name='Renamed';},(f,m)=>{m.fields[1].label='Other';},
  f=>{f.native.source_fields[2].required=true;},f=>{f.native.target_fields[2].inherited=true;},
  f=>{delete f.native.mapping_wizard;},(f,m)=>{m.fields[0].name='B';},
 ]) {
  const f=exclusionFixture(),configured=f.native.source_fields.map(s=>({...s,used:true}));
  const mapping={direction:'output',port:0,fields:configured.map(s=>({source:{kind:'configured_field',name:s.name},excluded:s.name!=='A'}))};
  change(f,mapping);await assert.rejects(configureOutputFields(f.channel,mapping,configured));assert.equal(f.count(),0);
 }
});
test('required, inherited, unknown and last output exclusions refuse before a gesture',async()=>{
 const {excludeOutputField}=await import('../lib/port-mapping-procedure.mjs');
 for(const change of [f=>{f.native.source_fields[1].required=true;},f=>{f.native.target_fields[1].required=true;},
  f=>{f.native.target_fields[1].inherited=true;},f=>{delete f.native.target_fields[1].inherited;},
  f=>{f.native.target_fields=f.native.target_fields.slice(1,2);},f=>{f.native.source_fields[1].record_id='other';}]){
  const f=exclusionFixture();change(f);await assert.rejects(excludeOutputField(f.channel,'s1'));assert.equal(f.count(),0);
 }
});
test('exclusion refuses unrelated changes before and after the effect without retry',async()=>{
 const {excludeOutputField}=await import('../lib/port-mapping-procedure.mjs');
 const f=exclusionFixture();f.channel.afterSelection=n=>{n.autosync=false;};await assert.rejects(excludeOutputField(f.channel,'s1'),/changed before/);assert.equal(f.count(),1);
 for(const change of [n=>{n.source_fields[0].label='other';},n=>{n.target_fields[0].name='other';},
  n=>{n.target_fields.at(-1).exclusion_source=n.source_fields[2];},n=>{n.target_fields.at(-1).field_id='0';},n=>{n.autosync=false;}]){
  const f=exclusionFixture();f.channel.afterExclude=change;await assert.rejects(excludeOutputField(f.channel,'s1'));assert.equal(f.count(),2);
 }
});

test('output port Done requires its opening identity and the same unlocked graph afterwards',async()=>{
 const {finishPreparedOutputPort}=await import('../lib/port-mapping-procedure.mjs');
 for(const mode of ['ok','no-receipt','foreign-after','locked-after']) {
  const owner={verified:true,surface:'wizard',document_id:'doc',workflow_id:'flow',node_id:'node',output_port:{direction:'output',port:0,opening_operation_id:'open'}};
  let finished=false,actions=0;
  const state=()=>({prepared_node_context:finished?{verified:true,surface:'graph',document_id:'doc',workflow_id:'flow',node_id:mode==='foreign-after'?'other':'node',locked:mode==='locked-after'}:
   {...owner,...(mode==='no-receipt'?{output_port:null}:{})},node_mapping:{verified:true},wizard:finished?{status:'absent'}:{status:'observed',stage:'output_mapping',root_ref:'root',root_tid:'W'},ui:{elements:[{ref:'done',tid:'W;btnDone',wizard_finish:{mode:'output_port'},allowed_actions:['finish_wizard']}]}});
  const channel={observe:async o=>{const s=state();if(!o.ready(s))throw Error('Owner not ready');return s;},perform:async o=>{const s=state();assert.ok(o.ready(s));assert.deepEqual(o.resolve(s),{verb:'finish_wizard',ref:'done'});actions++;finished=true;}};
  if(mode==='ok'){const r=await finishPreparedOutputPort(channel);assert.equal(r.settings_applied,true);assert.equal(r.package_saved,false);assert.equal(actions,1);}
  else{await assert.rejects(finishPreparedOutputPort(channel));assert.equal(actions,mode==='no-receipt'?0:1);}
 }
});

test('grouped reorder preserves membership and independently orders active and excluded fields',async()=>{
 const {reorderOutputFields}=await import('../lib/port-mapping-procedure.mjs'),f=reorderFixture(true);
 const r=await reorderOutputFields(f.channel,['t3','t1','t2','t0']);
 assert.equal(r.moves,2);assert.equal(f.actions(),4);
 assert.deepEqual(r.definition.target_fields.map(f=>[f.record_id,f.excluded,f.group_index]),[['t1',false,0],['t0',false,1],['t3',true,0],['t2',true,1]]);
 assert.equal((await reorderOutputFields(f.channel,['t3','t1','t2','t0'])).effect_possible,false);assert.equal(f.actions(),4);
});

test('standalone output lifecycle validates its source before committing and preserves metadata across pages',async()=>{
 const {configureSeparateOutputPort}=await import('../lib/port-mapping-procedure.mjs');
 for(const fault of [false,true]){
 const source={name:'A',label:'A',type:'integer',field_id:'a',record_id:'s'},configured=[{...source,used:true}];
 const native={verified:true,inventory_complete:true,source_identity_verified:true,autosync:true,source_fields:[{...source,label:fault?'foreign':'A'}],target_fields:[{...source,record_id:'t',source,data_kind:'Дискретный'}]};
 let opened=false,finished=false,commits=0,reads=0;
 const owner={verified:true,document_id:'doc',workflow_id:'flow',node_id:'node'};
 const state=()=>({prepared_node_context:finished?{...owner,surface:'graph',locked:false}:{...owner,surface:'wizard',output_port:{direction:'output',port:0,opening_operation_id:'open'}},
 node_mapping:{...native,rendered_indices:reads++%2?[0]:[]},wizard:finished?{status:'absent'}:{status:'observed',stage:'output_mapping',root_ref:'root',root_tid:'W'},ui:{elements:[{ref:'done',tid:'W;btnDone',wizard_finish:{mode:'output_port'},allowed_actions:['finish_wizard']}]}});
 const channel={openOutputPort:async port=>{assert.equal(port,0);opened=true;},observe:async o=>{assert.ok(opened);const s=state();assert.ok(o.ready(s));return s;},perform:async o=>{const s=state();assert.ok(o.ready(s));assert.equal(o.resolve(s).verb,'finish_wizard');commits++;finished=true;}};
 if(fault){await assert.rejects(configureSeparateOutputPort(channel,{direction:'output',port:0},configured),/Configured source/);assert.equal(commits,0);}
 else{const r=await configureSeparateOutputPort(channel,{direction:'output',port:0},configured);assert.equal(r.settings_applied,true);assert.equal(r.source_identity_verified,true);assert.equal(commits,1);}
 }
});

test('inline derived output preserves an existing exclusion without a separate-wizard gesture',async()=>{
 const {configureOutputFields}=await import('../lib/port-mapping-procedure.mjs'),f=exclusionFixture();
 f.native.source_fields[1].label='Дата';f.native.target_fields[1].label='Дата';
 const configured=f.native.source_fields.map(s=>({...s,used:true}));
 const mapping={direction:'output',port:0,fields:configured.map(s=>({source:{kind:'configured_field',name:s.name},excluded:s.name==='B'}))};
 await configureOutputFields(f.channel,mapping,configured);
 f.native.mapping_wizard='DerivedDataSourceMappingEngineOutputPortWizard';f.native.autosync=false;
 const before=structuredClone(f.native),actions=f.count();
 const result=await configureOutputFields(f.channel,mapping,configured);
 assert.equal(result.effect_possible,false);assert.deepEqual(result.definition,before);assert.equal(f.count(),actions);
 const newExclusion=structuredClone(mapping);newExclusion.fields[2].excluded=true;
 await assert.rejects(configureOutputFields(f.channel,newExclusion,configured),/separate output wizard/);
 assert.equal(f.count(),actions);assert.deepEqual(f.native,before);
});

for(const form of ['DerivedDataSourceMappingEngineOutputPortWizard','DataSetOutputSocketWizard'])test('grouped reorder retains native membership and indices: '+form,async()=>{
 const {reorderOutputFields}=await import('../lib/port-mapping-procedure.mjs'),f=reorderFixture(true);
 const observe=f.channel.observe,perform=f.channel.perform;
 const adapt=s=>{s.node_mapping.mapping_wizard=form;for(const e of s.ui.elements)if(e.tid)e.tid=e.tid.replace('DerivedDataSourceOutputSocketWizard',form);return s;};
 f.channel.observe=async o=>adapt(await observe({...o,ready:s=>o.ready(adapt(s))}));
 f.channel.perform=async o=>perform({...o,ready:s=>o.ready(adapt(s)),resolve:s=>o.resolve(adapt(s))});
 const result=await reorderOutputFields(f.channel,['t3','t1','t2','t0']);
 assert.deepEqual(result.definition.target_fields.map(f=>[f.record_id,f.excluded,f.group_index]),[['t1',false,0],['t0',false,1],['t3',true,0],['t2',true,1]]);
 assert.equal(f.actions(),4);
});

test('exclusion resets a distinct source label while preserving its actual source identity',async()=>{
 const {configureOutputFields}=await import('../lib/port-mapping-procedure.mjs');
 const f=exclusionFixture();f.native.source_fields[1].label='Типы данных';f.native.target_fields[1].label='Типы данных';
 const configured=f.native.source_fields.map(s=>({...s,used:true}));
 const mapping={direction:'output',port:0,fields:configured.map(s=>({source:{kind:'configured_field',name:s.name},excluded:s.name==='B'}))};
 const r=await configureOutputFields(f.channel,mapping,configured);assert.equal(r.verified,true);
 const removed=r.definition.target_fields.at(-1);assert.equal(removed.label,'B');assert.equal(removed.exclusion_source.label,'Типы данных');
 assert.equal((await configureOutputFields(f.channel,mapping,configured)).effect_possible,false);assert.equal(f.count(),2);
 const bad=exclusionFixture();bad.native.source_fields[1].label='Типы данных';bad.native.target_fields[1].label='Типы данных';
 bad.channel.afterExclude=n=>{n.target_fields.at(-1).label='Типы данных';};
 const {excludeOutputField}=await import('../lib/port-mapping-procedure.mjs');await assert.rejects(excludeOutputField(bad.channel,'s1'),/Excluded record identity/);
});

test('exclusion of a renamed field restores source name and refuses explicit wrong label before mutation',async()=>{
 const {configureOutputFields}=await import('../lib/port-mapping-procedure.mjs');
 const f=exclusionFixture();f.native.source_fields[1].label='Исходная метка';Object.assign(f.native.target_fields[1],{name:'Renamed',label:'Новая метка'});
 const configured=f.native.source_fields.map(s=>({...s,used:true}));
 const mapping={direction:'output',port:0,fields:configured.map(s=>({source:{kind:'configured_field',name:s.name},excluded:s.name==='B'}))};
 const bad=structuredClone(mapping);bad.fields[1].label='Исходная метка';await assert.rejects(configureOutputFields(f.channel,bad,configured),/source name as name and label/);assert.equal(f.count(),0);
 const r=await configureOutputFields(f.channel,mapping,configured);assert.equal(r.definition.target_fields.at(-1).name,'B');assert.equal(r.definition.target_fields.at(-1).label,'B');
 assert.equal(r.definition.target_fields.at(-1).exclusion_source.label,'Исходная метка');
});

// Minimal public projection of batch53 journal1709: the renamed target keeps
// PhaseMarker as its source, with the DataSet autosync option still true.
function dataSetOutputFixture(fault){
 const source=['ObservedID','PhaseMarker'].map((name,i)=>({name,label:name,type:i?'string':'integer',record_id:'s'+i,field_id:String(i),index:i,required:true}));
 const native={verified:true,inventory_complete:true,source_identity_verified:true,mapping_wizard:'DataSetOutputSocketWizard',autosync:true,
  source_fields:structuredClone(source),target_fields:source.map((f,i)=>({...f,name:i?'ManualMarker':f.name,label:i?'ManualMarker':f.label,
   record_id:'t'+i,source:structuredClone(f),group_index:i,excluded:false,inherited:false,required:false,data_kind:i?'Дискретный':'Непрерывный'}))};
 const configured=source.map(f=>({...f,used:true})),mapping={direction:'output',port:0,autosync:false,
  fields:source.map((f,i)=>({source:{kind:'configured_field',name:f.name},name:i?'ManualMarker':f.name,label:i?'ManualMarker':f.label}))};
 const owner={verified:true,document_id:'doc',workflow_id:'flow',node_id:'js'};
 let finished=false,clicks=0,commits=0,opened=0;
 const state=()=>{
  const option={ref:'auto',tid:'W;DataSetOutputSocketWizard;btnAutoSyncThroughColumns',enabled:true,allowed_actions:['click']};
  if(fault==='foreign_control')option.tid='Foreign;DataSetOutputSocketWizard;btnAutoSyncThroughColumns';
  if(fault==='wrong_ref')option.ref='other';
  if(fault==='disabled')option.allowed_actions=[];
  const s={prepared_node_context:finished?{...owner,node_id:fault==='foreign_graph'?'other':'js',surface:'graph',locked:false}:
   {...owner,surface:'wizard',output_port:{direction:'output',port:0,opening_operation_id:'open'}},node_mapping:structuredClone(native),
   wizard:finished?{status:'absent'}:{status:'observed',stage:'output_mapping',root_ref:'root',root_tid:'W',
    output_columns:{auto_sync:{status:'observed',value:native.autosync,ref:'auto'},
     page:{status:'complete_definition_page',schema_id:'schema',offset:0,limit:8,total_columns:2,returned:2,next_offset:null},
     fields:native.target_fields.map(f=>({...f,status:'observed',usage:'Не задано',source:{...f.source,cell_ref:'source-cell-'+clicks}}))}},
   ui:{elements:[option,{ref:'done',tid:'W;btnDone',wizard_finish:{mode:'output_port'},allowed_actions:['finish_wizard']}]}};
  if(fault==='duplicate_control')s.ui.elements.push({...option,ref:'duplicate'});
  if(fault==='competing_wizard')s.ui.elements.push({...option,ref:'duplicate',tid:'W;DerivedDataSourceOutputSocketWizard;btnAutoSyncThroughColumns'});
  return s;
 };
 const channel={openOutputPort:async port=>{assert.equal(port,0);opened++;},observe:async o=>{
  const s=state();if(!o.ready(s))throw Error('Owner not ready');return s;
 },perform:async o=>{
  const s=state();if(fault==='changed_root')s.wizard.root_ref='other';
  if(fault==='changed_option_ref')s.wizard.output_columns.auto_sync.ref='other';
  if(!o.ready(s))throw Error('Bound control changed');o.identity(s);const a=o.resolve(s);
  if(a.verb==='click'){
   assert.equal(a.ref,'auto');clicks++;native.autosync=!native.autosync;
   if(fault==='changed_source')native.target_fields[1].source.label='foreign';
   if(fault?.startsWith('changed_field_'))native.target_fields[1][fault.slice('changed_field_'.length)]='foreign';
  }else if(a.verb==='finish_wizard'){assert.equal(a.ref,'done');commits++;finished=true;}
  else throw Error('Unexpected action');
 }};
 return {channel,native,configured,mapping,get clicks(){return clicks;},get commits(){return commits;},get opened(){return opened;}};
}

test('DataSet standalone mapping preserves renamed source identity through autosync and owned Done',async()=>{
 const {configureSeparateOutputPort}=await import('../lib/port-mapping-procedure.mjs');
 const f=dataSetOutputFixture(),before=structuredClone(f.native),r=await configureSeparateOutputPort(f.channel,f.mapping,f.configured);
 assert.equal(f.opened,1);assert.equal(f.clicks,1);assert.equal(f.commits,1);assert.equal(r.settings_applied,true);assert.equal(r.package_saved,false);
 assert.deepEqual(r.definition,{...before,autosync:false});assert.equal(r.source_identity_verified,true);
 assert.equal(r.definition.target_fields[1].name,'ManualMarker');assert.equal(r.definition.target_fields[1].source.name,'PhaseMarker');
});

test('DataSet autosync keeps its bound unique control and refuses foreign duplicate or replaced identities',async()=>{
 for(const fault of ['foreign_control','wrong_ref','disabled','duplicate_control','competing_wizard','changed_root','changed_option_ref']){
  const f=dataSetOutputFixture(fault);await assert.rejects(configureOutputAutosync(f.channel,false),/control|Bound/);
  assert.equal(f.clicks,0,fault);assert.equal(f.commits,0,fault);
 }
});

test('DataSet autosync refuses changes to source or configured schema after one click',async()=>{
 for(const fault of ['changed_source',...['name','label','type','data_kind'].map(k=>'changed_field_'+k)]){
  const f=dataSetOutputFixture(fault);await assert.rejects(configureOutputAutosync(f.channel,false),/Output definition changed/);
  assert.equal(f.clicks,1,fault);assert.equal(f.commits,0,fault);
 }
});

test('DataSet source mismatch prevents autosync and Done; foreign post-Done graph stays refused',async()=>{
 const {configureSeparateOutputPort}=await import('../lib/port-mapping-procedure.mjs');
 const bad=dataSetOutputFixture();bad.configured[1].type='integer';
 await assert.rejects(configureSeparateOutputPort(bad.channel,bad.mapping,bad.configured),/Configured source/);
 assert.equal(bad.clicks,0);assert.equal(bad.commits,0);
 const foreign=dataSetOutputFixture('foreign_graph');await assert.rejects(configureSeparateOutputPort(foreign.channel,foreign.mapping,foreign.configured),/Owner not ready/);
 assert.equal(foreign.clicks,1);assert.equal(foreign.commits,1);
});
