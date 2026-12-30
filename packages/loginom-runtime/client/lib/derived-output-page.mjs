import {ensureGroupingOutputSources} from './grouping-output-sources.mjs';
import {configureDerivedInlineMapping} from './grouping-inline-mapping.mjs';
import {readCalculatorOutputMapping} from './calculator-output-source.mjs';
import {ensureMappingTableView,mappingLinksView} from './mapping-table-view.mjs';

// An excluded column that lost its source, as on the page inside the wizard (grouping-inline-mapping.mjs). `complete` says that the
// output port lists every source the settings of this node give.
const goneColumns=(channel,complete)=>m=>!channel.inputIncomplete&&m?.reason==='mapping_excluded_source_absent'
 &&m.inventory_complete===true&&m.absent_excluded_sources?.length>0&&complete(m);

// Such a column is not in the table. It leaves the list, nothing is added in its place, and the reply names it.
async function dropGoneColumns(channel,state,gone,condition){
 if(!gone(state.node_mapping))return {state,changes:[]};
 if(mappingLinksView(state))await ensureMappingTableView(channel,state,gone);
 const {gone_columns}=await configureDerivedInlineMapping(channel,null,()=>[],undefined,
  {mappingWizard:state.node_mapping.mapping_wizard,nextStage:null,goneExclusions:true,sync:false});
 return {state:await channel.observe({condition:condition+' without the columns that are gone',readMappings:true,
   ready:s=>s.wizard?.stage==='output_mapping'&&s.node_mapping?.verified===true}),
  changes:[{verified:true,cleanup_complete:true,effect_possible:true,gone_columns}]};
}

// The output list of a node as every driver starts with it: all sources read, no column left without one that had only been excluded.
export async function openDerivedOutput(channel,condition,complete,{verify,observe=ready=>channel.observe({condition,readMappings:true,ready})}={}){
 const gone=goneColumns(channel,complete);
 const page=s=>s.wizard?.stage==='output_mapping'&&(s.node_mapping?.verified===true||gone(s.node_mapping));
 return dropGoneColumns(channel,await ensureGroupingOutputSources(channel,await observe(page),{verify,page}),gone,condition);
}
// The Calculator lists its sources in the Links view.
export async function openCalculatorOutput(channel,sources){
 const gone=goneColumns(channel,m=>m.source_fields.length===sources.length);
 return dropGoneColumns(channel,await readCalculatorOutputMapping(channel,{listed:gone}),gone,'calculator output');
}
