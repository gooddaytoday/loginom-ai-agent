import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyTableNumericFormat} from '../lib/node-output-procedure.mjs';
import {edges,graphEdgeFixture} from './support/graph-edge-fixture.mjs';
const integer={index:0,key:'Id',type:'integer'},real={index:2,key:'Amount',type:'real'};
const f=(target,custom=true)=>({source_index:target.index,name_key:target.key,...Object.fromEntries(Object.entries({formatting:true,custom,decimal_digits:'0',currency:'',thousands:false,scientific:false,format_string:target.type==='real'?'0.################E+00':'0'}).map(([k,value])=>[k,{status:'observed',value}]))});
test('numeric format readback accepts the native canonical integer representation',()=>{
 assert.equal(verifyTableNumericFormat(f(integer,false),integer).representation,'standard_integer');
 assert.equal(verifyTableNumericFormat(f(integer),integer).representation,'custom');
 assert.equal(verifyTableNumericFormat(f(real),real).mask,'0.################E+00');
});
for(const [name,change] of Object.entries({wrong_field:s=>s.source_index=4,wrong_key:s=>s.name_key='other',
 rounded:s=>s.format_string.value='0.00',disabled:s=>s.formatting.value=false,
 grouped:s=>s.thousands.value=true,currency:s=>s.currency.value='$',scientific:s=>s.scientific.value=true,
 decimals:s=>s.decimal_digits.value='2',unobserved:s=>s.custom.status='unobserved',
}))test('numeric readback refuses '+name,()=>{const s=f(integer,false);change(s);assert.throws(()=>verifyTableNumericFormat(s,integer));});
test('a standard real format cannot replace the explicit seventeen-digit mask',()=>assert.throws(()=>verifyTableNumericFormat(f(real,false),real)));

test('datetime readback requires its own field and explicit millisecond mask',async()=>{
 const {verifyTableDateTimeFormat}=await import('../lib/node-output-procedure.mjs');
 const target={index:1,key:'Moment',type:'datetime'},state={source_index:1,name_key:'Moment',formatting:{status:'observed',value:true},custom:{status:'observed',value:true},format_string:{status:'observed',value:'yyyy-mm-dd hh:nn:ss.zzz'}};
 assert.equal(verifyTableDateTimeFormat(state,target).precision,'millisecond');
 for(const change of [s=>s.source_index=0,s=>s.name_key='other',s=>s.custom.value=false,s=>s.formatting.value=false,s=>s.format_string.value='YYYY-MM-DD HH:mm:ss.SSS']) {
  const altered=structuredClone(state);change(altered);assert.throws(()=>verifyTableDateTimeFormat(altered,target));
 }
});

test('empty default datetime masks are applied without selecting away and verified in a fresh cancelled dialog',async()=>{
 const {restoreEmptyDateTimeFormats}=await import('../lib/node-output-procedure.mjs');
 const table={table_tid:'table',view_guid:'view',port_guid:'port'},targets=[0,1].map(index=>({index,key:'D'+index,type:'datetime'}));
 const originals=targets.map(t=>({...t,settings:{formatting:true,custom:false,format_string:''}}));
 const stored=['exact','exact'],events=[];let open=false,selected=null,draft,dirty=false,epoch=0;
 const control=(ref,extra={})=>({ref,tid:ref,allowed_actions:['click','set_checked','fill','press'],interaction:{state:'point_observed'},...extra});
 const state=()=>{
  const fields=targets.map(t=>({index:t.index,source_index:t.index,name_key:t.key,type:t.type,record_id:'r'+t.index,status:'observed',label:'Same',format_string:stored[t.index]}));
  const values=draft&&Object.fromEntries(Object.entries(draft).map(([k,value])=>[k,{status:'observed',value,input_ref:k}]));
  return {ui:{dialogs:open?['format']:[],elements:open?[
   ...fields.map(f=>control('f'+f.index,{table_field:f})),...['formatting','custom','format_string'].map(ref=>control(ref)),
   control('table;ModalWindow_BrowseFormat;btnApply'),control('table;ModalWindow_BrowseFormat;btnCancel')]:[control('table;btnDataGridFormat')]},
   node_outputs:{tables:[{active:true,view_guid:'view'}]},table_settings:open?{status:'observed',kind:'format',format:{
    page:{schema_id:'s'+epoch,status:'complete_definition_page',offset:0,limit:8,total_columns:2,next_offset:null},fields,metadata_fields:fields,
    ...(selected===null?{}:{selected_datetime:{name_key:'D'+selected,source_index:selected,...values}})}}:null};
 };
 const channel={observe:async o=>{const s=state();assert.equal(o.ready(s),true,o.condition);return structuredClone(s);},
  perform:async o=>{const s=state();assert.equal(o.ready(s),true,o.condition);const a=o.resolve(s);events.push(a);
   if(a.ref==='table;btnDataGridFormat'){assert.equal(open,false);open=true;selected=null;dirty=false;epoch++;return;}
   if(/^f[01]$/.test(a.ref)){assert.equal(dirty,false,'selecting away would replace the empty default');selected=Number(a.ref.slice(1));draft={formatting:true,custom:stored[selected]!=='',format_string:stored[selected]};return;}
   if(a.verb==='fill'){draft.format_string=a.text;dirty=true;return;}
   if(a.verb==='set_checked'){draft[a.ref]=a.checked;dirty=true;return;}
   if(a.verb==='press'){assert.equal(a.key,'Tab');return;}
   if(a.ref.endsWith('btnApply')){assert.equal(draft.custom,true);assert.equal(draft.format_string,'');stored[selected]='';open=false;dirty=false;return;}
   if(a.ref.endsWith('btnCancel')){assert.equal(dirty,false,'verification must be read-only');open=false;return;}
   assert.fail('Unexpected '+JSON.stringify(a));
  }};
 const result=await restoreEmptyDateTimeFormats(channel,table,targets,originals);
 assert.deepEqual(stored,['','']);assert.equal(result.length,2);assert.ok(result.every(r=>r.verified_after_apply));
 assert.equal(events.filter(a=>a.ref.endsWith('btnApply')).length,2);assert.equal(events.filter(a=>a.ref.endsWith('btnCancel')).length,2);
 await assert.rejects(restoreEmptyDateTimeFormats(channel,table,targets,[{...originals[0],settings:{...originals[0].settings,format_string:'nonempty'}}]),/Only an observed/);
});

test('new output tables reveal offscreen cards within their exact port before adding and entering',async()=>{
 const {openNewOutputTable}=await import('../lib/node-output-procedure.mjs');
 for(const fault of ['none','already_selected','selected_without_controls','foreign_port','stalled']){
  let views=false,selected=false,added=false,active=false,top=0,nodeClicked=false;const actions=[];
  const control=(ref,extra={})=>({ref,tid:ref,allowed_actions:['click'],interaction:{state:'point_observed'},bounding_box:{y:100},...extra});
  const card=(ref,kind,guid,outside)=>control(ref,{viewer_card:{kind,port_guid:'port',port_panel_ref:'panel',...(guid?{view_guid:guid}:{})},
   scroll:{ref:'scroll',top,max_top:800},bounding_box:{y:outside?1000:100},interaction:{state:outside?'outside_viewport':'point_observed'},
   allowed_actions:outside?[]:[kind==='enter'?'enter_table':'click','scroll']});
  const snapshot=()=>({prepared_node_context:{verified:true,document_id:'doc',workflow_id:'wf',node_id:'node',surface:views?'views':'graph',tid:'node'},
   ui:{elements:views?[control('vendor',{viewer_vendor:{kind:'table',selected}}),
    {...card('anchor','enter','old',false),...(fault==='foreign_port'?{viewer_card:{kind:'enter',port_guid:'other',port_panel_ref:'foreign',view_guid:'old'}}:{})},
    card('add','add',null,top<400),...(added?[card('new','enter','new',top<800)]:[])]:[
     control('node',{graph_node:{part:'body'},...(fault==='already_selected'?{allowed_actions:[],interaction:{state:'obscured'}}:{})}),...(fault!=='selected_without_controls'||nodeClicked?[control('views',{allowed_actions:['open_node_views']})]:[])]},
   node_outputs:{verified:true,node_selected:['already_selected','selected_without_controls'].includes(fault),surface:views?'views':'graph',ports:[{index:0,port_guid:'port',active:true}],
    tables:[{view_guid:'old',port_guid:'port',active:false},...(added?[{view_guid:'new',port_guid:'port',active,table_tid:active?'table':null}]:[])]}});
  const channel={observe:async o=>{const s=snapshot();assert.equal(o.ready(s),true,o.condition);return s;},perform:async o=>{
   const s=snapshot();assert.equal(o.ready(s),true,o.condition);const a=o.resolve(s);actions.push(a);
   if(a.ref==='node')nodeClicked=true;if(a.ref==='views')views=true;if(a.ref==='vendor')selected=true;
   if(a.verb==='scroll'){assert.ok(['anchor','add'].includes(a.ref));if(fault!=='stalled')top+=400;}
   if(a.ref==='add'&&a.verb==='click'){assert.equal(top>=400,true);added=true;}
   if(a.ref==='new'){assert.equal(top>=800,true);active=true;}
  }};
  if(['none','already_selected','selected_without_controls'].includes(fault)){const r=await openNewOutputTable(channel,0);assert.equal(r.table.view_guid,'new');assert.equal(actions.filter(a=>a.verb==='scroll').length,2);assert.equal(actions.filter(a=>a.ref==='node').length,fault==='already_selected'?0:1);}
  else {await assert.rejects(openNewOutputTable(channel,0),/scroll/);assert.equal(added,false);assert.equal(active,false);}
 }
});

// Hunt run 01a: like the settings button, the visualizers of a node cut by the edge are past the window or under the splitter.
test('the visualizers of a node cut by the edge are opened after the whole node is shown',async()=>{
 const {openNewOutputTable}=await import('../lib/node-output-procedure.mjs');
 for(const [edge,place] of Object.entries({...edges,middle:{x:700}}))for(const extra of [{},{selected:true},{without:[';Input_Data-0',';Output_Data-0']}]){
  const f=graphEdgeFixture({...place,...extra}),opened=Error('visualizers opened');
  const channel={...f.channel,observe:async o=>{const s=f.state();s.node_outputs.ports=[{index:0,port_guid:'port',active:true}];
   if(f.calls.at(-1)==='open_node_views ;Visualizers')throw opened;if(o.ready(s)!==true)throw Error('Not observed: '+o.condition);return s;}};
  await assert.rejects(openNewOutputTable(channel,0),e=>e===opened,edge);
  if(edge==='middle')assert.ok(!f.calls.includes('reveal'));
 }
});

test('wide precision readback visits stored fields once without returning to column zero',async()=>{
 const {configureTablePrecision}=await import('../lib/node-output-procedure.mjs');
 for(const corrupt of [false,true]) {
  const table={table_tid:'table',view_guid:'view',port_guid:'port'},count=27;
  const stored=Array.from({length:count},()=>({formatting:true,custom:true,format_string:'0.00',thousands:false,scientific:false,decimal_digits:'0',currency:''}));
  let selected=null,draft,offset=0,open=true;const selections=[],observations=[];
  const fields=()=>stored.map((v,index)=>({index,source_index:index,name_key:'F'+index,type:'real',record_id:'r'+index,status:'observed',selected:selected===index,format_string:v.format_string}));
  const control=(ref,extra={})=>({ref,tid:ref,allowed_actions:['click','fill','press','set_checked'],interaction:{state:'point_observed'},...extra});
  const state=()=>({table_settings:{status:'observed',kind:'format',format:{
   page:{status:'complete_definition_page',schema_id:'schema',offset,limit:8,total_columns:count,next_offset:offset+8<count?offset+8:null},
   metadata_fields:fields().slice(offset,offset+8),fields:fields(),
   selected_numeric:selected===null?null:{source_index:selected,name_key:'F'+selected,...Object.fromEntries(Object.entries(draft).map(([k,value])=>[k,{status:'observed',value,input_ref:k}]))}}},
   ui:{dialogs:open?['format']:[],elements:[...fields().map(f=>control('f'+f.index,{table_field:f})),control('format_string'),control('table;ModalWindow_BrowseFormat;btnApply')]},
   node_outputs:{tables:[{active:true,view_guid:'view'}]}});
  const channel={observe:async o=>{observations.push(o.condition);offset=o.tableFormatPage?.offset??offset;const s=state();assert.equal(o.ready(s),true,o.condition);return s;},perform:async o=>{
   const s=state();assert.equal(o.ready(s),true,o.condition);const a=o.resolve(s);
   if(/^f\d+$/.test(a.ref)){
    if(selected!==null)stored[selected]={...draft, ...(corrupt&&selected===12?{format_string:'0.00'}:{})};
    selected=Number(a.ref.slice(1));draft={...stored[selected]};selections.push(selected);
   }else if(a.verb==='fill')draft.format_string=a.text;
   else if(a.ref.endsWith('btnApply')){stored[selected]={...draft};open=false;}
  }};
  if(corrupt)await assert.rejects(configureTablePrecision(channel,table,{alreadyOpen:true}),/format differs|mask differs/);
  else {
   const proof=await configureTablePrecision(channel,table,{alreadyOpen:true});
   assert.equal(proof.numeric_formats.length,count);assert.equal(proof.dialog_readback_verified,true);
   assert.equal(observations.filter(c=>/^Table format field .* available$/.test(c)).length,8,
    'only the first selection and metadata-page transitions need field availability reads');
   assert.deepEqual(selections,[...Array(count).keys(),...Array(count).keys()]);
   assert.equal(stored.every(s=>s.format_string==='0.################E+00'),true);
   open=true;selections.length=0;
   const restored=await configureTablePrecision(channel,table,{alreadyOpen:true,restore:proof.original_formats});
   assert.equal(restored.restored,true);
   assert.deepEqual(selections,[...Array(count).keys(),...Array(count).keys()]);
   assert.equal(stored.every(s=>s.format_string==='0.00'),true);
  }
 }
});

for(const pressed of [false,true])for(const omit of [null,'data_types','filter'])test('Table settings reuse the latest observation with fallback: '+pressed+'/'+omit,async()=>{
 const {prepareTableRead}=await import('../lib/node-output-procedure.mjs');
 const table={table_tid:'table',view_guid:'view',port_guid:'port'},toggles={nulls:pressed,data_types:pressed};
 const reads=[],actions=[];let filtering=true,dialog=false,latest;
 const state=(missing)=>({node_outputs:{tables:[{...table,active:true}]},ui:{dialogs:dialog?['filter']:[],elements:[
  ...Object.entries(toggles).filter(([kind])=>missing!==kind).map(([kind,pressed])=>({ref:kind,view_toggle:{kind,pressed},allowed_actions:['click']})),
  ...(missing==='filter'?[]:[{ref:'filter',tid:'table;btnDataGridFilter',allowed_actions:['click']}]),
  {ref:'enabled',interaction:{state:'point_observed'},allowed_actions:['set_checked']},
  {ref:'apply',tid:'table;ModalWindow_BrowseFilter;btnApply',allowed_actions:['click']}
 ]},table_settings:{filter:{enabled:{status:'observed',value:filtering,input_ref:'enabled'}}}});
 const channel={observe:async o=>{reads.push(o.condition);
  latest=state(o.condition==='Table nulls toggle available'||o.condition==='Table nulls enabled'?omit:null);
  assert.equal(o.ready(latest),true,o.condition);return latest;
 },perform:async o=>{assert.equal(o.initialObservation,latest,'the consumed snapshot must still be current');assert.equal(o.ready(latest),true);
  const a=o.resolve(latest);actions.push(a);latest=null;
  if(a.ref in toggles)toggles[a.ref]=true;
  if(a.ref==='filter')dialog=true;
  if(a.ref==='enabled')filtering=false;
  if(a.ref==='apply')dialog=false;
 }};
 const proof=await prepareTableRead(channel,table);
 assert.equal(proof.filter_enabled,false);assert.equal(toggles.nulls&&toggles.data_types,true);
 assert.equal(reads.includes('Table data_types toggle available'),omit==='data_types');
 assert.equal(reads.includes('Table Filter available'),omit==='filter'&&pressed,
  'a subsequent toggle read may already restore the missing Filter');
 assert.equal(actions.filter(a=>a.ref==='filter').length,1);assert.equal(actions.filter(a=>a.ref==='apply').length,1);
});
