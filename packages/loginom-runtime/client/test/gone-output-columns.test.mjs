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
