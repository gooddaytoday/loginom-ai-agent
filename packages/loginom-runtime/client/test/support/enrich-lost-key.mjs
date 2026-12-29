import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
const href=file=>new URL('../../lib/'+file,import.meta.url).href,real=file=>import(href(file));
let loginom;
mock.module(href('node-procedure.mjs'),{exports:{...await real('node-procedure.mjs'),createNodeProcedure:()=>loginom.channel}});
mock.module(href('node-execution-procedure.mjs'),{exports:{...await real('node-execution-procedure.mjs'),createNodeExecutionProcedure:()=>({prepare:async()=>{}})}});
mock.module(href('node-wizard-open.mjs'),{exports:{...await real('node-wizard-open.mjs'),openPreparedWizard:async()=>loginom.open()}});
const {createEnrichNodeSupport}=await real('enrich-node.mjs');

const ref=node_id=>({document_id:'doc',workflow_id:'wf',node_id}),node=ref('enrich');
// The same Loginom as in join-lost-key.mjs, with the wizard of an enrichment: the saved key «Ticket = ReplyTo» uses a column that the new
// source of input 1 does not have.
function fixture({key='ReplyTo',autosync=true,lookup='TaxNo',parameters,replaced=false,columns=['ReplyTo','Score'],upstream=['TaxNo','Score']}={}){
 const inputs=[{columns:['Ticket','Tax','Amount'],upstream:['Ticket','Tax','Amount']},{columns,upstream}],log=[];
 let view={surface:'graph'},saved=[['Ticket',key]],draft,synchronize;
 const lost=input=>input.columns.filter(name=>!input.upstream.includes(name));
 const context=()=>({...node,verified:true,surface:view.surface,...(view.surface==='graph'?{tid:'G;Enrich',locked:false}:{tid:'W'}),
  ...(view.port===undefined?{}:{input_port:{direction:'input',port:view.port,native_index:view.port,port_guid:'port-'+view.port,opening_operation_id:'open'}})});
 const element=(tid,verb,more={})=>({tid:'W;'+tid,ref:tid,allowed_actions:[verb],...more});
 const state=()=>{
  const s={prepared_node_context:context(),wizard:{status:'absent'},ui:{elements:[],dialogs:[],masks:[]}};
  if(view.surface==='graph')return s;
  s.wizard={status:'observed',root_tid:'W',root_ref:'wizard-'+view.opened,stage:view.stage,owner_context:{status:'observed',node:{tid:'Enrich'},path:[]}};
  s.ui.elements.push(element('btnClose','click'));
  if(view.port!==undefined){
   const input=inputs[view.port],describe=(name,index)=>({index,name,label:name,type:'string',data_kind:'Дискретный'});
   const source_fields=input.upstream.map((name,i)=>({...describe(name,i),record_id:'s'+i,field_id:String(i)}));
   const target_fields=input.columns.map((name,i)=>({...describe(name,i),record_id:'t'+i,source:source_fields.find(f=>f.name===name)??null}));
   s.node_mapping={verified:true,inventory_complete:true,source_identity_verified:true,autosync,mapping_wizard:'TuneDataSourceMappingWizard',node_context:context(),source_fields,target_fields};
   s.wizard.output_columns={page:{status:'complete_definition_page',schema_id:'input-'+view.port,offset:0,limit:8,total_columns:target_fields.length,returned:target_fields.length,next_offset:null},
    auto_sync:{status:'observed',value:autosync,ref:'TuneDataSourceMappingWizard;btnAutoSyncThroughColumns'},fields:target_fields.map(f=>({...f,status:'observed'}))};
   s.ui.elements.push(element('btnDone','finish_wizard'),element('TuneDataSourceMappingWizard;btnAutoSyncThroughColumns','click'));
  }else if(view.stage==='input_mapping'){
   Object.assign(s.wizard,{title_status:'observed',title:'Настройка входных столбцов',controls:{btnNext:{status:'observed',enabled:true},btnPrev:{status:'observed',enabled:false}}});
   s.ui.elements.push(element('btnNext','wizard_step'),element('TuneDataSourceInputPortWizard;btnAddMappingColumn','click'));
   s.node_enrich={verified:false,reason:'enrich_root'};
  }else if(view.stage==='enrich'){
   const input_fields=inputs.map(input=>input.columns.map((name,index)=>({record_id:name,index,name,label:name,type:'string'})));
   s.node_enrich={verified:true,input_fields,mappings:[{port:1,pairs:draft.map(([main,source])=>({main,source})),unmatched:inputs[1].columns.filter(name=>!draft.some(k=>k[1]===name))}],
    prefixes:{enabled:false,name:'',label:''},editor:null,node_context:context()};
   const box={x:0,y:0,width:20,height:20};
   s.ui.elements.push(element('btnNext','wizard_step'),...input_fields[0].map(f=>element('EnrichDataWizard;normalHeaderCt;chk1_'+f.name,'click',
    {bounding_box:box,interaction:{state:'point_observed',point:{x:10,y:10}},signature:{enrich_field:{port:1,part:'check',field_key:f.name}}})));
  }else s.ui.elements.push(element('btnDone','finish_wizard'));
  return s;
 };
 const channel={
  async openInputPort(port){
   assert.equal(view.surface,'graph');const input=inputs[port],used=saved.map(k=>k[port]);
   synchronize=()=>{if(autosync)input.columns=[...input.columns.filter(name=>input.upstream.includes(name)||used.includes(name)),...input.upstream.filter(name=>!input.columns.includes(name))];};
   synchronize();
   view={surface:'wizard',stage:'input_mapping',port,opened:'port-'+port};log.push('open input '+port);
  },
  async observe({ready,condition}){const s=state();if(!ready(s))throw Error('Node procedure readiness timeout: '+condition);return s;},
  async perform({resolve,ready,initialObservation}){
   assert.ok(ready(initialObservation));const action=resolve(initialObservation);
   if(action.ref==='btnClose'){log.push('close');view={surface:'graph'};}
   else if(action.ref==='btnDone'){log.push('Done '+(view.port??'settings'));if(view.port===undefined)saved=draft;view={surface:'graph'};}
   else if(action.ref==='btnNext'){
    log.push('Next from '+view.stage);view={...view,stage:view.stage==='enrich'?'done':'enrich'};assert.ok([action.expected_stage].flat().includes(view.stage));
   }else if(action.ref.endsWith('btnAutoSyncThroughColumns')){log.push('autosync '+!autosync);autosync=!autosync;synchronize();}
   else if(action.ref.includes(';chk1_')){
    const main=action.ref.split('_').at(-1),off=draft.some(k=>k[0]===main);
    log.push((off?'drop key ':'take key ')+main);draft=off?draft.filter(k=>k[0]!==main):[...draft,[main,lookup]];
   }else assert.fail('Unexpected gesture '+JSON.stringify(action));
  },
 };
 const request={document_id:'doc',workflow_ref:{workflow_id:'wf'},target:{kind:'existing',type:'transform.enrich_data',ref:node},mode:'left',finish:'execute',mappings:[],
  inputs:[{source:ref('fresh'),output:0,input:1,replace_existing:true}],read:{ports:[0],sample_rows:5},
  parameters:parameters??{enrichment:{tables:[{port:1,keys:[{main:'Tax',lookup}]}],prefixes:{enabled:false,name:'',label:''}}}};
 const final_graph={complete:true,nodes:[{ref:node,type:'transform.enrich_data',inputs:[0,1]},...['main','fresh'].map(id=>({ref:ref(id),outputs:[0]}))],
  links:['main','fresh'].map((source,input)=>({source,output:0,target:'enrich',input}))};
 const operation={id:'op',parameters:request,targetPhase:{completed:true,final_graph,receipts:[],replacements:replaced?[{created:{input:1}}]:[]},nodeApply:{request,node,phases:[]}};
 loginom={channel,open(){log.push('open settings');draft=saved;view={surface:'wizard',stage:inputs.some(i=>lost(i).length)?'input_mapping':'enrich',opened:'main'};}};
 const drivers=createEnrichNodeSupport({}).nodeApplyDriverFactory({operation,now:()=>1,onRecord:async e=>e,receiptOptions:()=>({})});
 const ctx=phase=>({receipt_id:'op:'+phase,node,document_id:'doc',workflow_ref:{workflow_id:'wf'},deadline:1e6});
 return {log,saved:()=>saved,inputs:()=>drivers.mapPorts([],ctx('input_mapping')),settings:()=>drivers.openWizard(ctx('open'))};
}
const commits=['open input 0','close','open input 1','Done 1','open input 0','Done 0'];

test('an enrichment takes a source without the column of its old key: the new keys are saved first, then the column goes',async()=>{
 const f=fixture(),inputs=await f.inputs(),steps=[...f.log];
 assert.deepEqual(steps,[...commits,'open settings','Next from input_mapping','drop key Ticket','take key Tax','Next from enrich','Done settings',...commits]);
 assert.deepEqual(f.saved(),[['Tax','TaxNo']]);
 assert.deepEqual(inputs.ports[1].native_mapping.target_fields.map(c=>[c.name,c.source?.name]),[['Score','Score'],['TaxNo','TaxNo']]);
 await f.settings();
});
test('an enrichment whose old key is in the new source as well commits its inputs once',async()=>{
 const f=fixture({key:'Score'});await f.inputs();assert.deepEqual(f.log,commits);
});
test('a key whose column has no source is refused before any Done',async()=>{
 const f=fixture({lookup:'ReplyTo'});await assert.rejects(f.inputs(),/input 1 has no single field "ReplyTo"/);
 assert.equal(f.log.some(e=>e.startsWith('Done')),false);assert.equal(f.log.at(-1),'close');
});
test('Enrich input columns that stay without a source are named instead of continuing',async()=>{
 const f=fixture({autosync:false,lookup:'Score'});
 await assert.rejects(f.inputs(),/Enrich input columns still have no source: input 1 "ReplyTo" \(automatic synchronization is off\)/);
 assert.equal(f.log.filter(e=>e==='open settings').length,1);
});
test('a replaced input without automatic synchronization gets the columns of its new source, and the option stays off',async()=>{
 const f=fixture({autosync:false,replaced:true}),inputs=await f.inputs();
 assert.deepEqual(f.log.slice(0,6),['open input 0','close','open input 1','autosync true','Done 1','open input 1']);assert.deepEqual(f.saved(),[['Tax','TaxNo']]);
 assert.deepEqual(inputs.synchronized_inputs,[{port:1,added:['TaxNo']}]);
 assert.deepEqual(inputs.ports[1].native_mapping.target_fields.map(c=>[c.name,c.source?.name]),[['Score','Score'],['TaxNo','TaxNo']]);
 assert.equal(inputs.ports[1].native_mapping.autosync,false);await f.settings();
});
// The person took Note out of this input. A source with the same fields, as after a filter put before the node, must not bring it back.
test('a replaced input whose columns all have a source keeps the columns the person left in it',async()=>{
 const f=fixture({autosync:false,replaced:true,key:'ReplyTo',lookup:'ReplyTo',upstream:['ReplyTo','Score','Note']}),inputs=await f.inputs();
 assert.deepEqual(f.log,commits);assert.deepEqual(inputs.ports[1].native_mapping.target_fields.map(c=>c.name),['ReplyTo','Score']);
 assert.equal(inputs.synchronized_inputs,undefined);assert.equal(inputs.ports[1].native_mapping.autosync,false);
});
test('a key that only the new source has brings its columns into the replaced input',async()=>{
 const f=fixture({autosync:false,replaced:true,key:'ReplyTo',lookup:'TaxNo',upstream:['ReplyTo','Score','Note','TaxNo']}),inputs=await f.inputs();
 assert.deepEqual(inputs.ports[1].native_mapping.target_fields.map(c=>c.name),['ReplyTo','Score','Note','TaxNo']);
 assert.deepEqual(inputs.synchronized_inputs,[{port:1,added:['Note','TaxNo']}]);
});
