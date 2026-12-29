import test from 'node:test';
import assert from 'node:assert/strict';
import {derivedOutputPage} from './support/derived-output-page.mjs';
import {configureGroupingOutput,groupingOutputDefinitions} from '../lib/grouping-output.mjs';
import {configureJoinOutput} from '../lib/join-mappings.mjs';
import {joinOutputFields} from '../lib/join-parameters.mjs';
import {configureUnionOutput} from '../lib/union-mappings.mjs';
import {configureColUnionOutput} from '../lib/col-union-mappings.mjs';
import {configureEnrichOutput} from '../lib/enrich-mappings.mjs';
import {configureUngroupOutput} from '../lib/ungroup-mappings.mjs';
import {ungroupOutputFields} from '../lib/ungroup-parameters.mjs';
import {configureReformOutput} from '../lib/reform-output.mjs';
import {configureReplacementOutput,replacementSources} from '../lib/replacement-output.mjs';
import {configureDateTimeOutput} from '../lib/date-time-output.mjs';
import {configureSlidingWindowOutput} from '../lib/sliding-window-output.mjs';
import {configureSmoothingOutput} from '../lib/smoothing-output.mjs';
import {configureCollapseOutput} from '../lib/collapse-output.mjs';
import {collapseOutputSources} from '../lib/collapse-output-sources.mjs';
import {openCalculatorOutput} from '../lib/derived-output-page.mjs';
import {configureSortingOutput} from '../lib/sorting-output.mjs';
import {configureDerivedInlineMapping,validateGroupingInlineSources} from '../lib/grouping-inline-mapping.mjs';
import {validateSortingInlineSources} from '../lib/sorting-inline-mapping.mjs';
import {validateUnionInlineSources} from '../lib/union-node.mjs';
import {validateJoinInlineSources} from '../lib/join-node.mjs';
import {validateEnrichInlineSources} from '../lib/enrich-node.mjs';
import {configureOutputFields,reorderOutputFields,resolveConfiguredOutputMapping} from '../lib/port-mapping-procedure.mjs';

// Finding 96. Loginom keeps an excluded column in the output list after its source went away above the node. Every node below shows its
// output on the same page, and its driver waited there until the timeout. The configurations are those of an unchanged run.
const field=(name,type='string')=>({name,label:'Метка '+name,type}),id=field('Id'),amount=field('Amount','real'),region=field('Region');
const node={verified:true,document_id:'doc',workflow_id:'wf',node_id:'n'};
const grouping={keys:[id],measures:[{...amount,functions:1}]};
const join={input_fields:[[id,amount],[field('Code'),region]],keys:[{left:'Id',right:'Code'}],mode:'inner',include_joined_keys:false};
const append={input_fields:[[id,amount],[region]],mappings:[{port:1,pairs:[],unmatched:['Region']}],prefixes:{enabled:false}};
const ungroup={method:'shares',input_fields:[[id,amount],[region,field('Share','real')]],ungroup:{value_fields:['Amount'],item_fields:['Region'],share_fields:['Share'],keys:[]}};
const reform={verified:true,inventory_complete:true,source_identity_verified:true,node_context:node,fields:[id,amount].map((f,i)=>({...f,field_id:String(i),excluded:false}))};
const replacement={node_context:node,input_fields:[id,amount],rules:[{field:{name:'Id'}}]};
const kinds={
 sorting:[configureSortingOutput,{input_fields:[id,amount]},[id,amount]],
 grouping:[configureGroupingOutput,grouping,groupingOutputDefinitions(grouping)],
 join:[configureJoinOutput,join,joinOutputFields(join)],
 union:[configureUnionOutput,append,[id,amount,region]],
 'union of columns':[configureColUnionOutput,append,[id,amount,region]],
 enrich:[configureEnrichOutput,append,[id,amount,region]],
 ungroup:[configureUngroupOutput,ungroup,ungroupOutputFields({...ungroup,ungroup:{value_field:'Amount',item_field:'Region',share_field:'Share'}})],
 reform:[configureReformOutput,reform,[id,amount]],
 replacement:[configureReplacementOutput,replacement,replacementSources(replacement,'replace'),{produce_mode:'replace'}],
 'date and time':[configureDateTimeOutput,{input_fields:[id,amount]},[id,amount]],
 'sliding window':[configureSlidingWindowOutput,{fields:[{...amount,history:1,horizon:0},{...id,history:0,horizon:0}]},[{...amount,name:'Amount_H_1'},amount,id]],
 collapse:[configureCollapseOutput,{information:[id],transposed:[amount]},collapseOutputSources({information:[id],transposed:[amount]})],
 smoothing:[configureSmoothingOutput,{input_fields:[id,amount],fields:[{...amount,used:true}]},[id,amount,{...amount,name:'Amount_S'}]],
};
const page=(kind,options)=>{
 const [configure,configuration,sources,extra,view]=kinds[kind],f=derivedOutputPage({sources,active:sources.map(s=>s.name),excluded:['Old'],extra,view,...options});
 return {...f,sources,run:(more={})=>configure(f.channel,{...configuration,...more},{},{},{target:{kind:'existing'}})};};
// The Calculator reads the page itself and continues with its own mapping: here only its opening is run.
kinds.calculator=[async channel=>{const {state,changes}=await openCalculatorOutput(channel,[id,amount]);
 assert.equal(state.node_mapping.verified,true,'readiness timeout');return {native_mapping:state.node_mapping,changes,effect_possible:changes.length>0};},{},[id,amount],{},'links'];
const names=m=>m.target_fields.map(f=>(f.excluded?'-':'')+f.name);
for(const kind of Object.keys(kinds)){
 for(const fetched of [true,false])test(kind+': an excluded column whose source is gone goes away and is named (sources already listed: '+fetched+')',async()=>{
  const f=page(kind,{fetched}),r=await f.run();
  assert.deepEqual(names(r.native_mapping),f.sources.map(s=>s.name));assert.deepEqual(f.deleted(),['Old']);
  assert.equal(r.effect_possible,true);assert.equal(r.native_mapping.autosync,false);
  assert.deepEqual(r.changes.flatMap(c=>c.gone_columns??[]),['Old']);
 });
 test(kind+': an exclusion is kept while its source is there or may only be unread',async()=>{
  const last=kinds[kind][2].at(-1).name,kept=page(kind,{active:kinds[kind][2].slice(0,-1).map(s=>s.name),excluded:[last]});
  // A driver may refuse this layout for its own reasons; the exclusion stays in any case.
  await kept.run().catch(()=>{});assert.deepEqual(kept.deleted(),[]);
  const unread=page(kind);unread.channel.inputIncomplete=true;await assert.rejects(unread.run());assert.deepEqual(unread.deleted(),[]);
  const partial=page(kind,{sources:kinds[kind][2].slice(0,-1),active:kinds[kind][2].slice(0,-1).map(s=>s.name)});
  await assert.rejects(partial.run());assert.deepEqual(partial.deleted(),[]);
 });
}

// Finding 114. Two fields came to the source later and have no column: automatic synchronisation is off. The mapping names one of them.
const source=name=>({kind:'configured_field',name});
// These drivers give every new field of their sources a column by themselves, the first five unless a full layout names the columns.
const joined=['join','union','union of columns','enrich','ungroup'],generated=['collapse','smoothing'];
// The Calculator does these steps in its own file; the Filter and Missing Values use the Sorting, the Filter for both outputs.
kinds.calculator=[async (channel,configuration,parameters,mapping)=>{
 const {state,changes}=await openCalculatorOutput(channel,[id,amount]),result=m=>({native_mapping:m,changes,effect_possible:changes.length>0});
 if(!mapping.fields&&!mapping.changes)return result(state.node_mapping);
 const {definition}=await configureOutputFields(channel,mapping,[id,amount].map(f=>({...f,used:true})));changes.push({});
 await reorderOutputFields(channel,resolveConfiguredOutputMapping(mapping,[id,amount].map(f=>({...f,used:true})),definition).fields.map(f=>f.current.record_id));
 return result((await channel.observe({condition:'calculator output',ready:s=>s.node_mapping.verified})).node_mapping);},...kinds.calculator.slice(1)];
kinds['second output of a filter']=[(channel,c,p,mapping,request)=>configureSortingOutput(channel,c,p,{...mapping,port:1},request),{input_fields:[id,amount]},[id,amount],undefined,undefined,{port:1}];
for(const kind of Object.keys(kinds)){
 const late=[...kinds[kind][2]].map(f=>f.name),bare=late.splice(late.length>2?-2:-1),[named]=bare.slice(-1),kept=late;
 const open=mapping=>{const f=page(kind,{active:kept,excluded:[],...kinds[kind][5]});return {...f,run:()=>kinds[kind][0](f.channel,kinds[kind][1],{},{direction:'output',port:0,...mapping},{target:{kind:'existing'}})};};
 for(const [form,mapping] of [['changes',{changes:[{source:source(named),excluded:false}]}],['fields',{fields:[...kept,...generated.includes(kind)?bare:[named]].map(n=>({source:source(n)}))}]]){
 const all=generated.includes(kind)||form==='changes'&&joined.includes(kind);
 test(kind+': a new source field named in the '+form+' of the mapping gets its column, and only it',async()=>{
  const f=open(mapping),r=await f.run();
  assert.deepEqual(names(r.native_mapping),[...kept,...all?bare:[named]]);assert.equal(r.native_mapping.autosync,false);assert.equal(r.effect_possible,true);
  assert.deepEqual(f.deleted(),[]);if(!all)assert.deepEqual(f.gestures.filter(g=>g.includes('source-')||g.includes('Mapping')||g.includes('Sync')),['click source-'+named,'click ref-btnCreateMapping']);
 });}
 if(![...joined,...generated].includes(kind))test(kind+': a new source field that is not named stays without a column',async()=>{
  const f=open({}),r=await f.run();assert.deepEqual(names(r.native_mapping),kept);assert.deepEqual(f.gestures.filter(g=>g.includes('Sync')||g.includes('CreateMapping')||g.includes('Delete')),[]);
 });
}
const three={...reform,fields:[id,amount,region].map((f,i)=>({...f,field_id:String(i),excluded:false}))};
test('a column is added only when nothing else on the page changes',async()=>{
 for(const [name,gives,wanted] of [['a lost column',rows=>rows.slice(1),/retained output definition changed/],['a foreign column',rows=>[...rows,{name:'Foreign',excluded:false}],/retained output definition changed/]]){
  const f=derivedOutputPage({sources:[id,amount,region],active:['Id','Amount'],gives});
  await assert.rejects(configureReformOutput(f.channel,three,{},{changes:[{source:source('Region'),excluded:false}]}),wanted,name);
 }
 // An excluded field is on the page already: to bring it back is another change.
 const excluded=derivedOutputPage({sources:[id,amount,region],active:['Id','Amount'],excluded:['Region']});
 await assert.rejects(configureReformOutput(excluded.channel,three,{},{changes:[{source:source('Region'),excluded:false}]}),/Restoring an excluded source/);
 // A full layout still has to name every column there is.
 const short=derivedOutputPage({sources:[id,amount,region],active:['Id','Amount']});
 await assert.rejects(configureReformOutput(short.channel,three,{},{fields:[{source:source('Region')}]}),/every configured source field.*Id, Amount/);
 // A field without a column may be named as excluded: nothing is to be done for it.
 const left=derivedOutputPage({sources:[id,amount,region],active:['Id','Amount']}),r=await configureReformOutput(left.channel,three,{},{fields:[{source:source('Id')},{source:source('Amount')},{source:source('Region'),excluded:true}]});
 assert.deepEqual(names(r.native_mapping),['Id','Amount']);assert.deepEqual(left.gestures.filter(g=>g.includes('Mapping')),[]);
});
test('the settings of a reform that name the new field give it its column',async()=>{
 const f=derivedOutputPage({sources:[id,amount,region],active:['Id','Amount']});
 const r=await configureReformOutput(f.channel,three,{changes:[{field:{kind:'input_field',name:'Region'},excluded:false}]},{});
 assert.deepEqual(names(r.native_mapping),['Id','Amount','Region']);assert.equal(r.native_mapping.autosync,false);
});

// Once the settings of a node change, Loginom shows its output list on a page inside the wizard, before the port has one. Live
// 2026-12-27: a Union waited there. The settings name every source of that page.
const engine='DerivedDataSourceMappingEngineOutputPortWizard';
const inline={
 union:[validateUnionInlineSources,append,[id,amount,region]],
 join:[validateJoinInlineSources,join,joinOutputFields(join)],
 enrich:[validateEnrichInlineSources,append,[id,amount,region]],
 sorting:[validateSortingInlineSources,{input_fields:[id,amount]},[id,amount]],
 grouping:[validateGroupingInlineSources,grouping,groupingOutputDefinitions(grouping)],
};
for(const [kind,[validate,configuration,sources]] of Object.entries(inline)){
 const open=options=>{const f=derivedOutputPage({sources,active:sources.map(s=>s.name),excluded:['Old'],form:engine,...options});
  return {...f,run:()=>configureDerivedInlineMapping(f.channel,configuration,validate,undefined,{sourceOf:f=>f.source??f.exclusion_source})};};
 test(kind+': the page inside the wizard loses the excluded column that is gone, and goes on',async()=>{
  const f=open(),r=await f.run();
  assert.deepEqual(names(r.after),sources.map(s=>s.name));assert.deepEqual(f.deleted(),['Old']);assert.deepEqual(r.gone_columns,['Old']);
  assert.equal(f.gestures.at(-1),'wizard_step ref-next');
 });
 test(kind+': the page inside the wizard keeps an exclusion that may only be unread',async()=>{
  const f=open();f.channel.inputIncomplete=true;await assert.rejects(f.run());
  const partial=open({sources:sources.slice(0,-1),active:sources.slice(0,-1).map(s=>s.name)});await assert.rejects(partial.run());
  assert.deepEqual([...f.deleted(),...partial.deleted()],[]);
 });
}
