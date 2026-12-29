import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
const href=file=>new URL('../../lib/'+file,import.meta.url).href,real=file=>import(href(file));
let loginom;
mock.module(href('node-procedure.mjs'),{exports:{...await real('node-procedure.mjs'),createNodeProcedure:()=>loginom.channel}});
mock.module(href('node-execution-procedure.mjs'),{exports:{...await real('node-execution-procedure.mjs'),createNodeExecutionProcedure:()=>({prepare:async()=>{}})}});
mock.module(href('node-wizard-open.mjs'),{exports:{...await real('node-wizard-open.mjs'),openPreparedWizard:async()=>loginom.open()}});
const {createJoinNodeSupport}=await real('join-node.mjs');

const node={document_id:'doc',workflow_id:'wf',node_id:'join'};
// Loginom 7.4.2 as observed live: a column that a saved key uses stays in the input after its source is gone; while it is there, the
// node wizard opens on «Настройка входных столбцов». Once no saved key uses it, automatic synchronization drops it when the port opens.
function fixture({keys=[['Invoice','Invoice'],['Currency','PaymentCurrency']],columns=['Invoice','PaymentCurrency','PaidRub'],upstream=['Invoice','PaidRub'],
 autosync=true,page=()=>{},lostNext=false,mappings=[],again=false,replaced=false,requested=[{left:'Invoice',right:'Invoice'}],
 parameters={keys:requested,case_sensitive:true,include_joined_keys:false}}={}){
 const inputs=[{columns:['Invoice','Currency','Amount'],upstream:['Invoice','Currency','Amount']},{columns,upstream}],log=[];
 let view={surface:'graph'},draft,synchronize;
 const lost=input=>input.columns.filter(name=>!input.upstream.includes(name));
 const context=()=>({...node,verified:true,surface:view.surface==='graph'?'graph':'wizard',...(view.surface==='graph'?{tid:'G;Join',locked:false}:{tid:'W'}),
  ...(view.port===undefined?{}:{input_port:{direction:'input',port:view.port,native_index:view.port,port_guid:'port-'+view.port,opening_operation_id:'open'}})});
 const element=(tid,verb,more={})=>({tid:'W;'+tid,ref:tid,allowed_actions:[verb],...more});
 const state=()=>{
  const s={prepared_node_context:context(),wizard:{status:'absent'},ui:{elements:[],dialogs:[],masks:[]}};
  if(view.surface==='graph')return s;
  s.wizard={status:'observed',root_tid:'W',root_ref:'wizard-'+view.opened,stage:view.stage,owner_context:{status:'observed',node:{tid:'Join'},path:[]}};
  s.ui.elements.push(element('btnClose','click'));
  if(view.port!==undefined){
   const input=inputs[view.port],describe=(name,index)=>({index,name,label:name,type:'string',data_kind:'Дискретный'});
   const source_fields=input.upstream.map((name,i)=>({...describe(name,i),record_id:'s'+i,field_id:String(i)}));
   const target_fields=input.columns.map((name,i)=>({...describe(name,i),record_id:'t'+i,source:source_fields.find(f=>f.name===name)??null}));
   s.node_mapping={verified:true,inventory_complete:true,source_identity_verified:true,autosync,mapping_wizard:'TuneDataSourceMappingWizard',node_context:context(),source_fields,target_fields};
   s.wizard.output_columns={page:{status:'complete_definition_page',schema_id:'input-'+view.port,offset:0,limit:8,total_columns:target_fields.length,returned:target_fields.length,next_offset:null},
    auto_sync:{status:'observed',value:autosync,ref:'TuneDataSourceMappingWizard;btnAutoSyncThroughColumns'},
    fields:target_fields.map(f=>({...f,status:'observed'}))};
   s.ui.elements.push(element('btnDone','finish_wizard'),element('TuneDataSourceMappingWizard;btnAutoSyncThroughColumns','click'));
  }else if(view.stage==='input_mapping'){
   Object.assign(s.wizard,{title_status:'observed',title:'Настройка входных столбцов',controls:{btnNext:{status:'observed',enabled:true},btnPrev:{status:'observed',enabled:false}}});
   s.ui.elements.push(element('btnNext','wizard_step'),element('TuneDataSourceInputPortWizard;btnAddMappingColumn','click'));
   s.node_join={verified:false,reason:'join_root'};page(s);
  }else if(view.stage==='join'){
   const input_fields=inputs.map((input,side)=>input.columns.map(name=>({name,label:name,type:'string',record_id:side+name})));
   s.node_join={verified:true,input_fields,keys:draft.map(([left,right])=>({left,right})),mode:'left',case_sensitive:true,include_joined_keys:false,selected_left:view.selected??[],node_context:context()};
   s.ui.elements.push(element('btnNext','wizard_step'),...input_fields.flatMap((fields,side)=>fields.map(f=>element('JoinDataWizard;'+(side?'colDisplayName_':'colSourceName_')+f.name,side?'drag':'right_click',
    {signature:{join_field:{side:side?'right':'left',field_key:f.name,record_id:f.record_id,wizard_root_ref:s.wizard.root_ref}}}))));
   if(view.selected)s.ui.elements.push({tid:'mn;btnRemoveSelectedLinks',ref:'remove',allowed_actions:['click']});
  }else s.ui.elements.push(element('btnDone','finish_wizard'));
  return s;
 };
 const channel={
  async openInputPort(port){
   assert.equal(view.surface,'graph');const input=inputs[port],used=keys.map(k=>k[port]);
   synchronize=()=>{if(autosync)input.columns=[...input.columns.filter(name=>input.upstream.includes(name)||used.includes(name)),...input.upstream.filter(name=>!input.columns.includes(name))];};
   synchronize();
   view={surface:'wizard',stage:'input_mapping',port,opened:(loginom.count=(loginom.count??0)+1)};log.push('open input '+port);
  },
  async observe({ready,condition}){const s=state();if(!ready(s))throw Error('Node procedure readiness timeout: '+condition);return s;},
  async perform({resolve,ready,initialObservation}){
   assert.ok(ready(initialObservation));const action=resolve(initialObservation);
   if(action.ref==='btnClose'){log.push('close');view={surface:'graph'};}
   else if(action.ref==='btnDone'){log.push('Done '+(view.port??'settings'));if(view.port===undefined)keys=draft;view={surface:'graph'};}
   else if(action.ref==='btnNext'){
    log.push('Next from '+view.stage);if(lostNext)throw Error('Lost Next reply');
    view={...view,stage:view.stage==='join'?'done':'join'};assert.ok([action.expected_stage].flat().includes(view.stage));
   }else if(action.verb==='right_click')view={...view,selected:[action.ref.split('_').at(-1)]};
   else if(action.ref==='remove'){draft=draft.filter(k=>k[0]!==view.selected[0]);log.push('remove key '+view.selected[0]);view={...view,selected:undefined};}
   else if(action.ref.endsWith('btnAutoSyncThroughColumns')){log.push('autosync '+!autosync);autosync=!autosync;synchronize();}
   else assert.fail('Unexpected gesture '+JSON.stringify(action));
  },
 };
 const request={document_id:'doc',workflow_ref:{workflow_id:'wf'},target:{kind:'existing',type:'transform.join_data',ref:node},mode:'left',finish:'execute',mappings,
  inputs:again?[]:[{source:{...node,node_id:'paid'},output:0,input:1,replace_existing:true}],read:{ports:[0],sample_rows:5},parameters:structuredClone(parameters)};
 const operation={id:'op',parameters:request,nodeApply:{request,node,phases:[]},...(replaced?{targetPhase:{replacements:[{created:{input:1}}]}}:{})};
 loginom={channel,open(){log.push('open settings');draft=keys;view={surface:'wizard',stage:inputs.some(i=>lost(i).length)?'input_mapping':'join',opened:'main'};}};
 const drivers=createJoinNodeSupport({}).nodeApplyDriverFactory({operation,now:()=>1,onRecord:async e=>e,receiptOptions:()=>({})});
 const ctx=phase=>({receipt_id:'op:'+phase,node,document_id:'doc',workflow_ref:{workflow_id:'wf'},deadline:1e6});
 return {log,saved:()=>keys,inputs:()=>drivers.mapPorts(mappings,ctx('input_mapping')),settings:()=>drivers.openWizard(ctx('open')),
  preflight:()=>drivers.beforeTarget(ctx('target')),configure:()=>drivers.configureCalculator(ctx('configure'),parameters),sent:()=>operation.nodeApply.request.parameters};
}

const columns=inputs=>inputs.ports.map(p=>p.native_mapping.target_fields.map(c=>[c.name,c.source?.name]));
const clean=[[['Invoice','Invoice'],['Currency','Currency'],['Amount','Amount']],[['Invoice','Invoice'],['PaidRub','PaidRub']]];
const commits=['open input 0','close','open input 1','Done 1','open input 0','Done 0'];

for(const [name,options] of [['a replaced Join input without the old key column',{}],['the next request after that replacement',{again:true}],
 ['a later request that lists the fields of that input',{again:true,mappings:[{direction:'input',port:1,fields:['Invoice','PaidRub'].map(name=>({source:{kind:'configured_field',name}}))}]}]])
 test(name+' reaches the key page and keeps no column without a source',async()=>{
  const f=fixture(options),inputs=await f.inputs(),steps=[...f.log];
  await f.settings();
  assert.deepEqual(steps,[...commits,'open settings','Next from input_mapping','remove key Currency','Next from join','Done settings',...commits]);
  assert.deepEqual(f.saved(),[['Invoice','Invoice']]);
  assert.deepEqual(columns(inputs),clean);
 });
test('requested manual synchronization is set only after the column without a source is gone',async()=>{
 const f=fixture({mappings:[{direction:'input',port:1,autosync:false}]}),inputs=await f.inputs();
 assert.deepEqual(columns(inputs),clean);assert.equal(inputs.ports[1].native_mapping.autosync,false);
 assert.deepEqual(f.log.slice(-4),['autosync false','Done 1','open input 0','Done 0']);
});
test('a saved Join whose inputs all have sources commits them once and does not open its settings early',async()=>{
 const f=fixture({keys:[['Invoice','Invoice']],columns:['Invoice','PaidRub']}),inputs=await f.inputs();
 assert.deepEqual(f.log,commits);assert.deepEqual(columns(inputs),clean);
});
test('a requested key whose column has no source is refused before any Done',async()=>{
 const f=fixture({requested:[{left:'Invoice',right:'Invoice'},{left:'Currency',right:'PaymentCurrency'}]});
 await assert.rejects(f.inputs(),/Join key is absent or ambiguous/);
 assert.deepEqual(f.log,['open input 0','close','open input 1','close']);
});
test('Join input columns that stay without a source are named instead of continuing',async()=>{
 const f=fixture({autosync:false});
 await assert.rejects(f.inputs(),/Join input columns still have no source: input 1 "PaymentCurrency" \(automatic synchronization is off\)/);
 assert.equal(f.log.filter(e=>e==='open settings').length,1);
});
// Live 28.12 (left aside then): with the option off Loginom adds no column for a new field and keeps those that lost their source, so
// the request was refused when the link had already been replaced.
for(const [name,keys] of [['a saved key uses a lost column',undefined],['no key uses the lost column',[['Invoice','Invoice']]]])
 test('a replaced input without automatic synchronization gets the columns of its new source, and the option stays off: '+name,async()=>{
  const f=fixture({autosync:false,replaced:true,columns:['Invoice','PaymentCurrency'],keys}),inputs=await f.inputs();
  assert.deepEqual(f.log.slice(0,6),['open input 0','close','open input 1','autosync true','Done 1','open input 1']);
  assert.deepEqual(inputs.synchronized_inputs,[{port:1,added:['PaidRub']}]);
  assert.deepEqual(columns(inputs),clean);
  assert.equal(inputs.ports[1].native_mapping.autosync,false);assert.equal(f.log.filter(e=>e.startsWith('autosync')).at(-1),'autosync false');
  await f.settings();assert.deepEqual(f.saved(),[['Invoice','Invoice']]);
 });
// The person took PaidRub out of this input. A source with the same fields, as after a filter put before the join, must not bring it back.
test('a replaced input whose columns all have a source keeps the columns the person left in it',async()=>{
 const f=fixture({autosync:false,replaced:true,keys:[['Invoice','Invoice']],columns:['Invoice']}),inputs=await f.inputs();
 assert.deepEqual(f.log,commits);assert.deepEqual(columns(inputs)[1],[['Invoice','Invoice']]);assert.equal(inputs.synchronized_inputs,undefined);
 assert.equal(inputs.ports[1].native_mapping.autosync,false);
});
test('a key that only the new source has brings its columns into the replaced input',async()=>{
 const f=fixture({autosync:false,replaced:true,keys:[['Invoice','PaidRub']],requested:[{left:'Invoice',right:'PaidNo'}],columns:['PaidRub'],upstream:['PaidNo','PaidRub','Note']});
 const inputs=await f.inputs();
 assert.deepEqual(columns(inputs)[1].map(c=>c[0]),['PaidRub','PaidNo','Note']);assert.deepEqual(inputs.synchronized_inputs,[{port:1,added:['PaidNo','Note']}]);
});
test('a Join input-columns page of another owner, port or kind gets no Next',async()=>{
 for(const page of [s=>s.prepared_node_context.node_id='other',s=>s.prepared_node_context.output_port={},s=>s.wizard.title='Другой мастер',s=>s.wizard.owner_context.status='unobserved',
  s=>s.wizard.controls.btnNext.enabled=false,s=>s.wizard.controls.btnPrev.enabled=true,s=>s.ui.elements.pop()]){
  const f=fixture({page});await assert.rejects(f.inputs(),/readiness timeout: join configuration or owned initial input columns/);
  assert.equal(f.log.at(-1),'open settings');
 }
});
test('a lost reply to that Next is never replayed',async()=>{
 const f=fixture({lostNext:true});await assert.rejects(f.inputs(),/Lost Next reply/);
 assert.equal(f.log.filter(e=>e==='Next from input_mapping').length,1);assert.equal(f.log.at(-1),'Next from input_mapping');
});

// Run 12f: a column is led through an existing Join, and the request names only what changes.
const both={keys:[['Invoice','Invoice'],['Currency','PaymentCurrency']],upstream:['Invoice','PaymentCurrency','PaidRub'],again:true};
const saved={keys:[{left:'Invoice',right:'Invoice'},{left:'Currency',right:'PaymentCurrency'}],case_sensitive:true,include_joined_keys:false};
const paid=[{direction:'input',port:1,fields:['Invoice','PaymentCurrency','PaidRub'].map(name=>({source:{kind:'configured_field',name}}))}];
for(const parameters of [{},{case_sensitive:true},{keys:saved.keys}])test('an existing Join keeps the settings that a request leaves out: '+JSON.stringify(Object.keys(parameters)),async()=>{
 const f=fixture({...both,parameters,mappings:paid});await f.preflight();
 assert.deepEqual(f.sent(),saved);assert.deepEqual(f.log.splice(0),['open settings','close','open input 0','close','open input 1','close']);
 await f.inputs();await f.settings();const done=await f.configure();
 assert.deepEqual(done.changes,[]);assert.deepEqual(done.keys,saved.keys);assert.deepEqual(f.saved(),both.keys);
});
test('a request that changes no input and no setting does not open the settings for them',async()=>{
 const f=fixture({...both,parameters:{}});await f.preflight();assert.deepEqual(f.log,[]);assert.deepEqual(f.sent(),{});
});
test('a saved key that the change would lose is refused with the settings to send back',async()=>{
 const f=fixture({...both,parameters:{},mappings:[{direction:'input',port:1,fields:paid[0].fields.map(x=>x.source.name==='PaymentCurrency'?{...x,name:'Other'}:x)}]});
 await assert.rejects(f.preflight(),e=>/input 1 has no single field "PaymentCurrency"/.test(e.message)&&e.message.includes('parameters:'+JSON.stringify(saved)));
 assert.equal(f.log.some(e=>e.startsWith('Done')),false);
});
test('a saved Join without keys is not turned into a mode that needs them',async()=>{
 const f=fixture({...both,keys:[],parameters:{},mappings:paid});await assert.rejects(f.preflight(),/mode left needs parameters\.keys/);
 assert.equal(f.log.some(e=>e.startsWith('Done')),false);
});
