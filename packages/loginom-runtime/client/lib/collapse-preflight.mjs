import {requireCollapseSourceReady} from './collapse-source-readiness.mjs';
import {preflightTabularSource} from './sorting-preflight.mjs';
import {checkInputReplacement} from './input-replacement-check.mjs';
import {resolveCollapseParameters} from './collapse-parameters.mjs';
export async function preflightCollapseSource(options,ctx,config){
 const ready=await requireCollapseSourceReady(options,ctx,config),{parameters}=options.operation.parameters;
 if(ready?.replaced)return checkInputReplacement(options,ctx,config,{input:ready.input,label:'collapse',
  source:String(ready.graph.nodes.find(n=>n.ref.node_id===ready.input.source.node_id)?.label??'').slice(0,100),
  // Names given with an input mapping of their own are checked by the input wizard.
  wanted:options.operation.parameters.mappings.some(m=>m.direction==='input'&&(m.fields||m.changes))?[]
   :[...parameters.information??[],...parameters.transposed??[]].map(f=>f.name),
  route:'Either give the new source these columns with the same names and types, or first take them out of this node on its present source'
   +' (the complete information and transposed without them); then repeat the replacement with a NEW operation_id.'});
 return preflightTabularSource(options,ctx,config,{required:options.operation.parameters.parameters.information!==undefined,resolve:resolveCollapseParameters,label:'collapse'});
}
