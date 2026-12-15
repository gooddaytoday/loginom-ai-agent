import test from 'node:test';
import assert from 'node:assert/strict';
import {predictNewCalculatorOutput,preflightCalculatorSource,preflightInactiveCalculatorSource} from '../lib/calculator-preflight.mjs';
import {preflightInactiveTabularSource} from '../lib/grouping-preflight.mjs';
import {resolveGroupingParameters} from '../lib/grouping-parameters.mjs';
const input=[{name:'amount',label:'Amount',type:'real'},{name:'category',label:'Category',type:'string'}];
const parameters={expressions:[{target:{kind:'new'},name:'tax',label:'Tax',type:'real',formula:'amount*0.2',replace:false}]};
const layout=names=>[{direction:'output',port:0,fields:names.map(name=>({source:{kind:'configured_field',name}}))}];
test('new calculator predicts all inherited and calculated output fields',()=>{
 assert.deepEqual(predictNewCalculatorOutput(parameters,input).map(f=>f.name),['tax','amount','category']);
 assert.equal(predictNewCalculatorOutput(parameters,input,layout(['category','tax','amount'])).length,3);
});

test('an intermediate expression is not an output field and cannot be mapped',()=>{
 const helper={target:{kind:'new'},name:'helper',label:'Helper',type:'real',formula:'amount+1',replace:false,intermediate:true};
 const both={expressions:[helper,...parameters.expressions]};
 assert.deepEqual(predictNewCalculatorOutput(both,input).map(f=>f.name),['tax','amount','category']);
 assert.equal(predictNewCalculatorOutput(both,input,layout(['category','tax','amount'])).length,3);
 assert.throws(()=>predictNewCalculatorOutput(both,input,layout(['helper','category','tax','amount'])),/full output list|unknown or repeated source/);
});

function inactiveFixture(fault){
 const node={document_id:'doc',workflow_id:'flow',node_id:'import'},tid='source',port={index:0,port_guid:'port',tid:tid+';Output_Data-0',active:false};
 // A reopened package's inactive Calculator opens in Table mode with no cached sources; its fetch omits unused inputs.
 const reopened=fault?.startsWith('reopened');let links=false,fetched=false;
 const icon=fault?.startsWith('boundary')?'bg-vendor-icon-nullvendor':fault==='calculated'||reopened?'bg-vendor-icon-calcdata':'bg-vendor-icon-importtextfile';
 const form=fault==='calculated'||reopened?'DerivedDataSourceOutputSocketWizard':'DataSetOutputSocketWizard';
 const fetchedMapping=()=>fault==='reopened_refused'?{verified:false,reason:'mapping_excluded_source',source_identity_verified:false}
  :{verified:false,reason:'mapping_excluded_source_absent',source_identity_verified:false,inventory_complete:true,mapping_wizard:form,
   absent_excluded_sources:[fault==='reopened_unwitnessed'?'category':'since'],source_fields:[{...input[0],record_id:'s0'}],
   target_fields:[{...input[0],excluded:false,source:{...input[0],record_id:'s0'},exclusion_source:null},{...input[1],excluded:false,source:null,exclusion_source:null},
    {name:'since',label:'Since',type:'datetime',excluded:true,source:null,exclusion_source:null}]};
 const owner={...node,verified:true,surface:'wizard',output_port:{direction:'output',port:0,native_index:0,port_guid:'port',opening_operation_id:'open',node_icon_class:icon}};
 const root='wizard',events=[];let opened=false,closed=false,selected=fault!=='deselected';
 // A reopened package's inactive Import hides its Links/Table switch and its source grid until it executes.
 const hidden=fault?.startsWith('hidden');
 const state=()=>({prepared_node_context:closed?{...node,verified:true,surface:'graph',locked:false,tid}:owner,
  wizard:closed?{status:'absent'}:{status:'observed',stage:'output_mapping',root_ref:root,root_tid:root,port_context:{status:'observed',kind:'output_data',node:{ref:'node'},port:{ref:'port'}}},
  ui:{dialogs:[],masks:[],elements:[...(hidden?[]:[{tid:root+';'+form+';rbTable;DisplayEl',allowed_actions:['set_checked'],check_state:{checked:true}}]),
   ...(reopened?[{tid:root+';'+form+';rbLinks;DisplayEl',ref:'links',allowed_actions:['click'],check_state:{checked:links}},
    {tid:root+';'+form+';btnGetSourceColumns',ref:'fetch',visible:links,enabled:true,allowed_actions:['click']}]
    :[{tid:root+';'+form+';btnGetSourceColumns',visible:true,enabled:false,allowed_actions:['click']}]),
   {tid:root+';btnClose',ref:'close',allowed_actions:['click']},
   {tid,ref:'source',graph_node:{part:'body'},interaction:{state:'point_observed'},allowed_actions:['click']}]},
  node_mapping:reopened?fetched?fetchedMapping():{verified:false,reason:'mapping_source_render_bound',source_identity_verified:false}:hidden?{verified:false,inventory_complete:true,source_identity_verified:false,reason:'mapping_source_pending',configured_inventory_verified:true,
   mapping_wizard:'DataSetOutputSocketWizard',...(fault?.startsWith('hidden_unwitnessed')?{}:{source_pending:{kind:'hidden_source_column'}}),source_fields:[],
   target_fields:input.map(f=>({...f,excluded:false,source:null}))}
   :{verified:true,inventory_complete:fault!=='incomplete',source_identity_verified:true,target_fields:input.map(f=>({...f,excluded:false}))},
  node_outputs:{verified:true,node_selected:selected,ports:selected?[{...port,port_guid:fault==='changed_port'?'other':'port',active:fault==='activated'}]:[]}});
 const channel={openOutputPort:async index=>{assert.equal(index,0);opened=true;events.push('open');},
  observe:async o=>{assert.ok(opened);const s=state();assert.ok(o.ready(s),o.condition);events.push(o.readMappings?'schema':o.readOutputs?'outputs':'observe');return structuredClone(s);},
  perform:async o=>{const s=state();assert.ok(o.ready(s));const a=o.resolve(s);
   if(a.ref==='links'||a.ref==='fetch'){assert.equal(a.verb,'click');if(a.ref==='links')links=true;else fetched=true;events.push(a.ref);return {status:'SUCCEEDED'};}
   if(a.ref==='source'){assert.equal(closed,true);events.push('select');if(fault==='hidden_unwitnessed_select')throw Error('unknown select');selected=true;return {status:'SUCCEEDED'};}
   assert.deepEqual(a,{verb:'click',ref:'close'});events.push('close');if(fault==='close'||fault==='hidden_unwitnessed_close')throw Error('unknown close');closed=true;
   // As on the stand, cancelling a refused source's editor deselects it and hides its ports until a select gesture.
   if(fault?.startsWith('hidden_unwitnessed'))selected=false;
   return {status:'SUCCEEDED'};}};
 const binding={document_id:'doc',workflow_ref:{workflow_id:'flow'},node};
 const source={channel,binding,port,state:{prepared_node_context:{...node,tid},ui:{elements:[{tid,signature:{native_graph:{status:'non_script',icon:fault==='foreign_type'?'bg-vendor-icon-javascript':icon,node_id:node.node_id}}}]}}};
 const request={document_id:'doc',workflow_ref:binding.workflow_ref,parameters:fault==='invalid_expression'?{expressions:[{...parameters.expressions[0],name:'amount'}]}:parameters,mappings:[]};
 const options={operation:{id:'l505',deadline:100000,parameters:request,nodeTargetAdapter:{observe:async()=>({complete:true,document_id:'doc',workflow_ref:binding.workflow_ref,
  nodes:[{ref:{...node,workflow_id:fault==='boundary-foreign'?'foreign':'flow'},type:'bg-vendor-icon-nullvendor',boundary_role:fault==='boundary-output'?'output':fault==='boundary-missing'?undefined:'input',inputs:[],outputs:[0]}]})}},onRecord:async e=>{events.push('journal');return fault==='ack'?{}:structuredClone(e);}};
 return {events,source,options,run:()=>preflightInactiveCalculatorSource(options,source)};
}
test('inactive calculator preflight reads native fields, cancels and journals unchanged activity without execution',async()=>{
 const f=inactiveFixture(),proof=await f.run();
 assert.deepEqual(proof.schema,input);assert.equal(proof.parameters_valid,true);assert.equal(proof.settings_changed,false);
 assert.deepEqual(proof.source_activity,{before:false,after:false,changed:false});assert.equal(proof.cancellation.draft_discarded,true);
 assert.ok(f.events.indexOf('schema')<f.events.indexOf('close'));assert.ok(f.events.indexOf('close')<f.events.indexOf('outputs'));
 assert.equal(f.events.at(-1),'journal');
});
test('LAB-1615 inactive native input boundary defers schema validation to the owned Calculator wizard',async()=>{
 const f=inactiveFixture('boundary'),proof=await f.run();
 assert.equal(proof.validation_deferred,'input_mapping');assert.equal(proof.settings_changed,false);
 assert.deepEqual(proof.source_activity,{before:false,after:false,changed:false});
 assert.deepEqual(f.events,['journal']);
});
for(const fault of ['boundary-foreign','boundary-output','boundary-missing'])test('LAB-1615 refuses an unbound nullvendor source before opening its editor: '+fault,async()=>{
 const f=inactiveFixture(fault);await assert.rejects(f.run());assert.deepEqual(f.events,[]);
});
test('incomplete Calculator table mapping refuses with confirmed source cleanup before a target can be created',async()=>{
 const f=inactiveFixture();
 f.options.operation.parameters.mappings=[{direction:'input',port:0,fields:[{source:{kind:'configured_field',name:'amount'}}]}];
 await assert.rejects(f.run(),error=>error.nodePhaseRefusal?.cleanup_complete===true&&/Input mapping/.test(error.message));
 assert.ok(f.events.includes('close'));assert.equal(f.events.at(-1),'journal');
});
test('inactive calculator source is reselected after native editor cancellation hides its ports',async()=>{
 const f=inactiveFixture('deselected');assert.equal((await f.run()).verified,true);
 assert.ok(f.events.indexOf('close')<f.events.indexOf('select'));assert.equal(f.events.at(-1),'journal');
});
for(const fault of ['incomplete','changed_port','activated','foreign_type','close','ack'])test('inactive calculator source fails closed: '+fault,async()=>{
 const f=inactiveFixture(fault);await assert.rejects(f.run());
 if(fault==='foreign_type')assert.deepEqual(f.events,[]);
 if(['changed_port','activated','close'].includes(fault))assert.ok(!f.events.includes('journal'));
});
test('invalid calculator request closes the source editor before returning a settled refusal',async()=>{
 const f=inactiveFixture('invalid_expression');await assert.rejects(f.run(),e=>e.nodePhaseRefusal?.cleanup_complete===true&&/collides/.test(e.message));
 assert.ok(f.events.includes('close'));assert.equal(f.events.at(-1),'journal');
});
for(const fault of [undefined,'calculated'])test('grouping reuses the owned inactive schema and its cancellation: '+fault,async()=>{
 const f=inactiveFixture(fault);f.options.operation.parameters.parameters={group_by:[{kind:'input_field',name:'category'}],
  measures:[{field:{kind:'input_field',name:'amount'},function:'count',name:'Count',label:'Count'}]};
 const proof=await preflightInactiveTabularSource(f.options,f.source,{label:'grouping',
  sourceIcons:['bg-vendor-icon-importtextfile','bg-vendor-icon-calcdata'],resolve:resolveGroupingParameters});
 assert.equal(proof.verified,true);assert.equal(proof.parameters_valid,true);
 assert.deepEqual(proof.source_activity,{before:false,after:false,changed:false});assert.ok(f.events.includes('close'));
});
test('a reopened inactive Import without a Table switch yields its configured schema to Grouping and cancels its editor',async()=>{
 const f=inactiveFixture('hidden');f.options.operation.parameters.parameters={group_by:[{kind:'input_field',name:'category'}],
  measures:[{field:{kind:'input_field',name:'amount'},function:'sum',name:'Total',label:'Total'}]};
 const proof=await preflightInactiveTabularSource(f.options,f.source,{label:'grouping',
  sourceIcons:['bg-vendor-icon-importtextfile','bg-vendor-icon-calcdata'],resolve:resolveGroupingParameters});
 assert.deepEqual(proof.schema,input);assert.equal(proof.parameters_valid,true);assert.equal(proof.cancellation.draft_discarded,true);
 assert.ok(f.events.indexOf('schema')<f.events.indexOf('close'));assert.equal(f.events.at(-1),'journal');
});
test('a reopened inactive Import without a Table switch yields its configured schema to Calculator',async()=>{
 const f=inactiveFixture('hidden'),proof=await f.run();
 assert.deepEqual(proof.schema,input);assert.equal(proof.cancellation.draft_discarded,true);assert.equal(f.events.at(-1),'journal');
});
const groupInactive=f=>{f.options.operation.parameters.parameters={group_by:[{kind:'input_field',name:'category'}],
  measures:[{field:{kind:'input_field',name:'amount'},function:'sum',name:'Total',label:'Total'}]};
 return preflightInactiveTabularSource(f.options,f.source,{label:'grouping',
  sourceIcons:['bg-vendor-icon-importtextfile','bg-vendor-icon-calcdata'],resolve:resolveGroupingParameters});};
test('a reopened inactive Calculator whose fetch omits an excluded input yields its configured outputs to Grouping',async()=>{
 const f=inactiveFixture('reopened'),proof=await groupInactive(f);
 assert.deepEqual(proof.schema,input);assert.equal(proof.parameters_valid,true);assert.equal(proof.cancellation.draft_discarded,true);
 assert.deepEqual(f.events.filter(e=>['links','fetch','close'].includes(e)),['links','fetch','close']);assert.equal(f.events.at(-1),'journal');
});
for(const fault of ['reopened_refused','reopened_unwitnessed'])test('a reopened Calculator mapping without an excluded-only absence witness stays refused: '+fault,async()=>{
 const f=inactiveFixture(fault);
 await assert.rejects(groupInactive(f),e=>e.nodePhaseRefusal?.cleanup_complete===true&&/calculator output mapping after source fetch/.test(e.message));
 assert.ok(f.events.includes('close'));assert.ok(!f.events.includes('journal'));
});
test('a pending configured schema without its native hidden-source witness is not read',async()=>{
 const f=inactiveFixture('hidden_unwitnessed');await assert.rejects(f.run());assert.ok(!f.events.includes('journal'));
});
test('an unexpected failure while the source editor is open cancels it and refuses with confirmed cleanup',async()=>{
 const f=inactiveFixture('hidden_unwitnessed');
 await assert.rejects(f.run(),e=>e.nodePhaseRefusal?.status==='NOT_APPLIED'&&e.nodePhaseRefusal.cleanup_complete===true);
 assert.ok(f.events.includes('close'));assert.ok(!f.events.includes('journal'));
});
test('a refused source is reselected after its confirmed cancellation so a retry can confirm its port',async()=>{
 const f=inactiveFixture('hidden_unwitnessed');
 await assert.rejects(f.run(),e=>e.nodePhaseRefusal?.status==='NOT_APPLIED'&&e.nodePhaseRefusal.cleanup_complete===true);
 assert.deepEqual(f.events.filter(e=>['close','outputs','select','journal'].includes(e)),['close','outputs','select','outputs']);
});
test('a failed reselection after a confirmed cancellation keeps the original settled refusal',async()=>{
 const f=inactiveFixture('hidden_unwitnessed_select');
 await assert.rejects(f.run(),e=>{assert.equal(e.message,'complete inactive calculator source schema');
  assert.deepEqual(e.nodePhaseRefusal,{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});return true;});
 assert.deepEqual(f.events.filter(e=>['close','outputs','select','journal'].includes(e)),['close','outputs','select']);
});
test('an unconfirmed cancellation after a failure keeps the original failure unsettled',async()=>{
 const f=inactiveFixture('hidden_unwitnessed_close');
 await assert.rejects(f.run(),e=>e.nodePhaseRefusal===undefined&&!/unknown close/.test(e.message));
 assert.equal(f.events.at(-1),'close');
});
test('incomplete, extra, repeated and conflicting output fields fail before target mutation',()=>{
 for(const names of [['tax'],['tax','amount','unknown'],['tax','tax','category'],['tax','amount','category','extra']])
  assert.throws(()=>predictNewCalculatorOutput(parameters,input,layout(names)),/Invalid mappings.fields/);
 const mapping=layout(['tax','amount','category']);mapping[0].fields[0].name='category';
 assert.throws(()=>predictNewCalculatorOutput(parameters,input,mapping),/conflicting output name/);
 mapping[0].fields[0].name='tax';mapping[0].fields[0].excluded=true;
 assert.throws(()=>predictNewCalculatorOutput(parameters,input,mapping),/calculated output/);
 mapping[0].fields[0].excluded=false;mapping[0].fields[1].excluded=true;
 assert.equal(predictNewCalculatorOutput(parameters,input,mapping).length,3);
});
test('replacement and expression ordering are checked against the live input schema',()=>{
 assert.throws(()=>predictNewCalculatorOutput({expressions:[{...parameters.expressions[0],name:'amount'}]},input),/collides/);
 assert.throws(()=>predictNewCalculatorOutput({expressions:[{...parameters.expressions[0],replace:true}]},input),/missing/);
 assert.throws(()=>predictNewCalculatorOutput({...parameters,order:['absent']},input),/every resulting expression/);
 assert.deepEqual(predictNewCalculatorOutput({expressions:[{...parameters.expressions[0],name:'amount',replace:true}]},input).map(f=>f.name),['amount','category']);
});
test('existing calculator retains its native schema path; new calculator requires explicit input',async()=>{
 const options={operation:{parameters:{target:{kind:'existing'},parameters,inputs:[],mappings:[]}},execute:()=>{throw Error('No browser call expected');}};
 assert.equal((await preflightCalculatorSource(options,{},{})).validation_deferred,'input_mapping');
 options.operation.parameters.target.kind='new';
 await assert.rejects(()=>preflightCalculatorSource(options,{},{}),error=>{
  assert.match(error.message,/requires an explicit input/);
  assert.deepEqual(error.nodePhaseRefusal,{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});return true;
 });
});

test('LAB-505 configured inactive text import reaches the owned schema editor without F3 or Execute',async()=>{
 const node={document_id:'doc',workflow_id:'flow',node_id:'import'},tid='MF;TF;Graph;Import';
 const workflow={workflow_id:'flow',prefix:'MF;TF',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb',navigation_path:[{tid:'path',label:'Scenario'}]};
 const owner={...node,verified:true,surface:'graph',locked:false,tid};
 const port={index:0,native_index:0,port_guid:'output',tid:tid+';Output_Data-0',active:false,activity_source:'rendered_port_icon'};
 const operation={id:'l505',action:{action_key:'node.apply',revision:'1'},deadline:100000,parameters:{document_id:'doc',workflow_ref:workflow,target:{kind:'new'},parameters,inputs:[{source:node,input:0,output:0}],mappings:[]}};
 const options={operation,now:()=>1000,onRecord:async e=>e,receiptOptions:()=>({}),execute:async code=>{
  assert.ok(!code.includes('"key":"F3"')&&!code.includes('"verb":"execute_graph_node"'));
  if(code.includes('readOutputContext'))return {verified:true,node_context:owner,ports:[port]};
  if(code.includes('openPreparedOutputPort'))throw Error('OWNED_SCHEMA_EDITOR');
  return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:false,output:{origin:'https://example.test',loginom_build:'7.4.2',workflow_ref:workflow,
   dom_epoch:{document:'doc'},prepared_node_context:owner,wizard:{status:'absent'},scan:{complete:true},
   ui:{elements:[{tid,ref:'body',signature:{native_graph:{status:'non_script',icon:'bg-vendor-icon-importtextfile',node_id:node.node_id}},allowed_actions:['click']},
    {tid:port.tid,ref:'port',signature:{native_graph:{status:'non_script',icon:'bg-vendor-icon-importtextfile'}},allowed_actions:['click','press']}],dialogs:[],masks:[],truncated:{dialogs:false,masks:false}}}};
 }};
 await assert.rejects(()=>preflightCalculatorSource(options,{}, {targetOrigin:'https://example.test',targetBuild:'7.4.2'}),/OWNED_SCHEMA_EDITOR/);
});
