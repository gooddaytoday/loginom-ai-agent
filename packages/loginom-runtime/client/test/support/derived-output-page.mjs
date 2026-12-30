import assert from 'node:assert/strict';

// The output page of a node whose columns come from its source, as Loginom 7.4.2 showed it live on 2026-12-27: Delete removes one
// column and switches synchronisation off, «Синхронизировать» adds the missing ones, and an excluded column that lost its source stays.
export function derivedOutputPage({sources,active,excluded=[],form='DerivedDataSourceOutputSocketWizard',fetched=true,autosync=false,follows=true,extra={},view='table',spoil=()=>{},gives=m=>m,port=0}={}){
 const node={verified:true,document_id:'doc',workflow_id:'wf',node_id:'n',surface:'wizard',output_port:{port}};
 // A source is a name, or a whole field where the node checks labels and types.
 const known=new Map(sources.map(x=>typeof x==='string'?[x,{name:x,label:'Метка '+x,type:'real'}]:[x.name,x]));
 const all=[...known.values()].map(({name,label,type},index)=>({record_id:'s:'+name,field_id:String(index),index,name,label,type,required:false}));
 let listed=fetched?all:[],rows=[...active.map(name=>({name,excluded:false})),...excluded.map(name=>({name,excluded:true}))],selected=null,picked=[],revision=0,stage='output_mapping';
 const gestures=[];
 const mapping=()=>{
  const groups=new Map(),target_fields=rows.map(({name,excluded},index)=>{
   const source=listed.find(s=>s.name===name)??null,group_index=groups.get(excluded)??0;groups.set(excluded,group_index+1);
   return {record_id:'t:'+name,field_id:'t'+name,index,name,label:excluded?name:known.get(name)?.label??'Метка '+name,type:known.get(name)?.type??'real',required:false,group_index,excluded,inherited:false,
    exclusion_source:excluded?source:null,data_kind:excluded?'Неопределенное':'Непрерывный',source:excluded?null:source};});
  const absent=listed.length?target_fields.filter(f=>f.excluded&&!f.exclusion_source).map(f=>f.name):[];
  const value={verified:!absent.length,inventory_complete:true,source_identity_verified:listed.length>0&&!absent.length,node_context:node,autosync,mapping_wizard:form,
   source_fields:listed,target_fields,...(view==='links'?{source_selection:{verified:true,record_ids:picked}}:{}),...extra,...(absent.length?{reason:'mapping_excluded_source_absent',absent_excluded_sources:absent}:{})};
  spoil(value,revision);return value;};
 const el=(key,extra={})=>({tid:'root;'+form+';'+key,ref:'ref-'+key,allowed_actions:['click'],...extra});
 const radio=(key,checked)=>el(key+';DisplayEl',{check_state:{checked},signature:{check_state:{kind:'radio',source:'loginom_ext',checked}}});
 const state=(offset=0)=>{
  const m=mapping(),total=m.target_fields.length,fields=m.target_fields.slice(offset,offset+8).map(f=>({status:'observed',index:f.index,name:f.name,label:f.label,name_ref:'cell-'+f.name,selected:selected===f.name}));
  return structuredClone({wizard:{status:'observed',stage,root_tid:'root',root_ref:'rr',output_columns:{fields,auto_sync:{status:'observed',value:m.autosync,ref:'ref-btnAutoSyncThroughColumns'},page:{status:'complete_definition_page',offset,limit:8,returned:fields.length,next_offset:offset+fields.length===total?null:offset+fields.length,schema_id:'schema',total_columns:total}}},
   prepared_node_context:node,node_mapping:m,ui:{elements:[radio('rbLinks',view==='links'),radio('rbTable',view==='table'),...(view==='links'?[el('btnGetSourceColumns',{visible:true,enabled:true}),el('btnCreateMapping'),
     ...listed.map(s=>el('colSourceName_'+s.name,{ref:'source-'+s.name,date_time_cell:{role:'output_source',record_id:s.record_id,field_key:s.name}}))]:[]),el('btnSyncThroughColumns'),el('btnAutoSyncThroughColumns'),{tid:'root;btnNext',ref:'ref-next',allowed_actions:['wizard_step']},
    ...fields.map(f=>({ref:f.name_ref,allowed_actions:['click','press']}))]}});};
 const channel={
  // A page that never comes is the readiness timeout of the real channel.
  observe:async spec=>{const s=state(spec.outputColumnPage?.offset);
   if(!spec.ready(s))throw Error('Node procedure readiness timeout: '+spec.condition);return s;},
  perform:async spec=>{
   const s=state(spec.initialObservation?.wizard.output_columns.page.offset);assert.ok(spec.ready(s),spec.condition);assert.ok(spec.identity(s),'identity');const a=spec.resolve(s);gestures.push((a.key??a.verb)+' '+a.ref);revision++;
   if(a.ref==='ref-rbLinks;DisplayEl')view='links';else if(a.ref==='ref-rbTable;DisplayEl')view='table';
   // With its own synchronisation on, Loginom follows the variables while it reads them (live 2026-12-27).
   else if(a.ref==='ref-btnGetSourceColumns'){listed=all;if(autosync&&follows)rows=[...rows.filter(r=>r.excluded||all.some(x=>x.name===r.name)),
    ...all.filter(x=>!rows.some(r=>r.name===x.name)).map(x=>({name:x.name,excluded:false}))].sort((a,b)=>a.excluded-b.excluded);}
   else if(a.key==='Delete'){assert.equal(a.ref,'cell-'+selected);rows=rows.filter(r=>r.name!==selected);selected=null;autosync=false;}
   else if(a.ref==='ref-btnAutoSyncThroughColumns')autosync=!autosync;
   else if(a.ref.startsWith('cell-'))selected=a.ref.slice(5);
   else if(a.ref.startsWith('source-'))picked=['s:'+a.ref.slice(7)];
   else if(a.ref==='ref-btnCreateMapping'){const add=picked.map(id=>({name:id.slice(2),excluded:false}));
    rows=gives([...rows.filter(r=>!r.excluded),...add,...rows.filter(r=>r.excluded)]);}
   else if(a.ref==='ref-btnSyncThroughColumns'){const add=listed.filter(x=>!rows.some(r=>r.name===x.name)).map(x=>({name:x.name,excluded:false}));
    rows=[...rows.filter(r=>!r.excluded),...add,...rows.filter(r=>r.excluded)];}
   else if(a.ref==='ref-next')stage=a.expected_stage;
   else assert.fail('Unexpected gesture '+a.ref);}};
 return {channel,node,gestures,deleted:()=>gestures.filter(g=>g.startsWith('Delete ')).map(g=>g.slice(12))};
}
