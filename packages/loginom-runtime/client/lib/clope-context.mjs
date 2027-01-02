import {readAssnRulesBrowser} from './assn-rules-context.mjs';
import {readPreparedNodeContext,validatePreparedNodeContext} from './node-context.mjs';

export function makeClopeContextCode(binding,stage){
 validatePreparedNodeContext(binding);
 return `async page=>(
  ${readClopeContext.toString()}
 )(page,${JSON.stringify(binding)},${JSON.stringify(stage)},${readPreparedNodeContext.toString()},${readClopeParameters.toString()},${readAssnRulesBrowser.toString()})`;
}

async function readClopeContext(page,binding,stage,readNode,readParameters,readRoles){
 const before=await readNode(page,binding);
 if(!before.verified||before.surface!=='wizard'||before.input_port||before.output_port)
  return {verified:false,reason:'clope_node_surface'};
 // Both transaction-based components use the same primary and auxiliary role forms.
 const result=await page.evaluate(stage==='clope'?readParameters:readRoles,binding.workflow_ref.prefix);
 const after=await readNode(page,binding);
 if(JSON.stringify(before)!==JSON.stringify(after))return {verified:false,reason:'clope_node_changed'};
 if(stage==='input_mapping'&&result.verified)return {...result,kind:'roles',node_context:after};
 return {...result,node_context:after};
}

export function readClopeParameters(prefix){
 const base=prefix+';WizrdMCF;ClopeWizard';
 const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
 const root=exact(base);
 const refusal={verified:false,reason:'clope_parameter_controls'};
 if(root.length!==1||!root[0].checkVisibility({checkVisibilityCSS:true}))return refusal;
 const component=element=>{
  const c=element&&globalThis.Ext?.getCmp?.(element.id);
  return c?.el?.dom===element&&root[0].contains(element)?c:null;
 };
 const controls=['pedRepulsion','pedClustersMax','pedItersMax'].map(name=>{
  const fields=exact(base+';'+name+';ValueControl'),switches=exact(base+';'+name+';SwitchButton');
  const field=fields.length===1&&component(fields[0]);
  const toggle=switches.length===1?component(switches[0]):null;
  if(switches.length>1||switches.length===1&&typeof toggle?.pressed!=='boolean'||typeof field?.isDisabled!=='function')return null;
  const value=field.getValue?.(),disabled=field.isDisabled();
  return Number.isFinite(value)&&typeof disabled==='boolean'?{value,disabled,variable:toggle?.pressed===true}:null;
 });
 if(controls.some(control=>control===null))return refusal;
 const [repulsion,clusters,iterations]=controls;
 return {verified:true,kind:'parameters',repulsion:repulsion.value,
  cluster_limit:!clusters.disabled,iteration_limit:!iterations.disabled,
  cluster_limit_value:clusters.value,iteration_limit_value:iterations.value,
  variable_driven:repulsion.disabled||controls.some(control=>control.variable)};
}
