import {closePreparedWizard} from './node-wizard-close.mjs';
import {openPreparedWizard} from './node-wizard-open.mjs';
import {selectPreparedGraphNode} from './node-graph-selection.mjs';

// Names from other systems that a formula is often written with; Loginom reports an unknown one in capitals.
const LOGINOM_FUNCTIONS={UPPERCASE:'Upper',TOUPPER:'Upper',UCASE:'Upper',LOWERCASE:'Lower',TOLOWER:'Lower',LCASE:'Lower',
 SUBSTRING:'SubStr',MID:'SubStr',LEN:'Count',LENGTH:'Count',INDEXOF:'Find',INSTR:'Find',LTRIM:'TrimLeft',RTRIM:'TrimRight',
 COALESCE:'NVL',IFNULL:'NVL',CONCATENATE:'Concat',POWER:'Pow'};
export function unknownFunctionHint(message){
 const name=/Неизвестная функция:\s*([^\s()]{1,64})/.exec(message??'')?.[1];
 if(!name)return '';
 const known=LOGINOM_FUNCTIONS[name.toUpperCase()];
 return 'Loginom has no function '+name+'; '+(known?'use '+known:'search Loginom Help for its name there')+'. ';
}
const need=(v,m)=>{if(!v)throw Error(m);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const identity=s=>Object.fromEntries(['document_id','workflow_id','node_id'].map(k=>[k,s.prepared_node_context?.[k]]));
function configuration(s){
 const c=s.node_calculator;
 need(s.prepared_node_context?.verified===true&&s.wizard?.stage==='calculator'
  &&c?.verified===true&&c.inventory_complete===true&&c.mode==='expression','Complete calculator rejection baseline required');
 return {mode:c.mode,expressions:c.expressions.map(e=>Object.fromEntries(
  ['name','label','type','formula','replace','intermediate','cached','description'].map(k=>[k,e[k]]))),
  // The reopened wizard can list the fields in another order, which is not a setting of the node.
  input_fields:c.input_fields.map(e=>Object.fromEntries(['name','label','type','data_kind'].map(k=>[k,e[k]]))).sort((a,b)=>a.name<b.name?-1:1)};
}
const closedFor=(c,node)=>c?.verified===true&&c.cleanup_complete===true&&c.draft_discarded===true
 &&c.settings_applied===false&&c.node_context?.verified===true
 &&Object.keys(node).every(k=>c.node_context[k]===node[k]);
const syntaxReceipt=r=>({action_key:r.action_key,operation_id:r.operation_id,status:r.status,effect_possible:r.effect_possible,
 cleanup_complete:r.cleanup_complete,error:{code:r.error.code,message:r.error.message},
 output:{prepared_node_context:{verified:true,...identity(r.output)},wizard:{stage:r.output.wizard.stage,root_ref:r.output.wizard.root_ref,
  calculator_validation:structuredClone(r.output.wizard.calculator_validation),
  ...(r.output.wizard.calculator_preview?.status==='observed'?{calculator_preview:structuredClone(r.output.wizard.calculator_preview)}:{})}},
 trace:r.trace.filter(e=>['wizard_calculator_validation_failed','wizard_calculator_preview_error_dismissed'].includes(e.event)).map(({event,root_ref,message})=>({event,root_ref,message}))});
export function verifiedCalculatorSyntaxFailure(error,baseline){
 const r=error?.receipt,w=r?.output?.wizard,n=r?.output?.prepared_node_context,v=w?.calculator_validation;
 return r?.action_key==='ui.act'&&r.status==='AMBIGUOUS'&&r.effect_possible===true&&r.cleanup_complete===true
  &&r.error?.code==='WIZARD_CALCULATOR_VALIDATION_FAILED'&&typeof r.operation_id==='string'
  &&n?.verified===true&&same(identity(baseline),Object.fromEntries(['document_id','workflow_id','node_id'].map(k=>[k,n[k]])))
  &&w?.stage==='calculator'&&w.root_ref===baseline.wizard.root_ref&&v?.status==='observed'
  &&v.root_ref===w.root_ref&&v.message===r.error.message
  &&(v.source==='loginom_wizard_error_tooltip'||v.source==='loginom_calculator_preview_console'
    &&w.calculator_preview?.status==='observed'&&w.calculator_preview.errors?.length>0&&w.calculator_preview.errors.join('\n')===v.message
    ||v.source==='loginom_calculator_preview_error_dialog'&&/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(v.field_name??'')
      // Loginom names the expression by its label; the browser has bound that label to this one field.
      &&[v.field_name,v.quoted_as].includes(/Ошибка разбора выражения\s*(?:"([^"\r\n]{1,256})"|«([^»\r\n]{1,256})»)/.exec(v.message)?.slice(1).find(Boolean)??null)
      &&r.trace?.filter(e=>e.event==='wizard_calculator_preview_error_dismissed'&&e.root_ref===w.root_ref&&e.message===v.message).length===1)
  &&r.trace?.filter(e=>e.event==='wizard_calculator_validation_failed'&&e.root_ref===w.root_ref&&e.message===v.message).length===1;
}
export function verifiedCalculatorRequestRefusal(refusal,node){
 const p=refusal?.proof;
 const syntax=refusal?.verification==='calculator_syntax_rejected_draft_restored';
 return (refusal?.verification==='calculator_request_rejected_before_edit'||syntax)&&!!p
  &&p.settings_readback_verified===true&&!!node&&['document_id','workflow_id','node_id'].every(k=>typeof node[k]==='string'&&p.node?.[k]===node[k])&&same(p.before,p.after)
  &&p.before&&typeof p.before==='object'&&p.after&&typeof p.after==='object'
  &&closedFor(p.first_close,node)&&closedFor(p.closed,node)
  &&(!syntax||p.syntax_failure_verified===true&&p.graph_before&&p.graph_after&&same(p.graph_before,p.graph_after)
   &&same(identity(p.validation_baseline??{}),node)
   &&verifiedCalculatorSyntaxFailure({receipt:p.validation_receipt},p.validation_baseline));
}

// Only called for synchronous patch validation BEFORE the first editor action,
// and only for an existing node with no requested connections/mappings.
// Cancellation alone is insufficient: reopen and compare retained settings.
export async function rejectUnchangedCalculatorDraft(channel,baseline,error,{close=closePreparedWizard,open=openPreparedWizard,
 syntax=false,graphBefore,readGraph,
 select=async channel=>{const s=await channel.observe({condition:'same calculator graph after rejected draft',ready:s=>s.prepared_node_context?.surface==='graph'&&s.wizard?.status==='absent'});
  await selectPreparedGraphNode(channel,s,'reselect retained calculator for rejection verification',{refreshReplacedBody:syntax});}}={}){
 const node=identity(baseline),before=configuration(baseline);
 need(Object.values(node).every(v=>typeof v==='string'&&v.length),'Exact calculator identity required');
 if(syntax){
  need(verifiedCalculatorSyntaxFailure(error,baseline)&&graphBefore&&typeof readGraph==='function','Verified syntax refusal and graph baseline required');
  if(error.receipt.output.wizard.calculator_validation.source==='loginom_calculator_preview_console') {
   const preview=await channel.observe({condition:'same calculator preview refusal before rollback',
    ready:s=>s.wizard?.stage==='calculator'&&s.wizard.calculator_preview?.status==='observed'});
   need(same(identity(preview),node)&&preview.wizard.root_ref===baseline.wizard.root_ref
    &&same(preview.wizard.calculator_preview,error.receipt.output.wizard.calculator_preview),'Calculator preview refusal changed');
   await channel.perform({condition:'close rejected calculator preview',initialObservation:preview,
    ready:s=>same(s.wizard?.calculator_preview,preview.wizard.calculator_preview),identity:identity,
    resolve:s=>{
     const controls=s.ui.elements.filter(e=>e.tid===s.wizard.calculator_preview.root_tid+';p.h;close'&&e.allowed_actions.includes('click'));
     need(controls.length===1,'Unique rejected calculator preview close required');return {verb:'click',ref:controls[0].ref};
    }});
  }
  const current=await channel.observe({condition:'same calculator syntax refusal before rollback',readCalculator:true,
   ready:s=>s.wizard?.stage==='calculator'&&s.node_calculator?.verified===true});
  need(same(identity(current),node)&&current.wizard.root_ref===baseline.wizard.root_ref
   &&(error.receipt.output.wizard.calculator_validation.source==='loginom_calculator_preview_error_dialog'
    ?current.ui.dialogs.length===0&&current.wizard.calculator_preview?.status==='absent'
    :error.receipt.output.wizard.calculator_validation.source==='loginom_calculator_preview_console'
    ?current.wizard.calculator_preview?.status==='absent'
    :same(current.wizard.calculator_validation,error.receipt.output.wizard.calculator_validation)),'Calculator validation refusal changed');
 }
 const first_close=await close(channel);need(closedFor(first_close,node),'Calculator cancellation unconfirmed');
 await select(channel);
 await open(channel);
 const reopened=await channel.observe({condition:'retained calculator after rejected request',readCalculator:true,
  ready:s=>s.wizard?.stage==='calculator'&&s.node_calculator?.verified===true&&s.node_calculator?.inventory_complete===true});
 const after=configuration(reopened);
 need(same(identity(reopened),node)&&same(before,after),'Calculator settings changed during rejection verification');
 const closed=await close(channel);need(closedFor(closed,node),'Calculator rejection cleanup unconfirmed');
 const graphAfter=syntax?await readGraph():null;
 if(syntax)need(same(graphBefore,graphAfter),'Calculator graph changed during syntax rollback');
 error.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,
  verification:syntax?'calculator_syntax_rejected_draft_restored':'calculator_request_rejected_before_edit',proof:{node,before,after,first_close,closed,settings_readback_verified:true,
   ...(syntax?{syntax_failure_verified:true,graph_before:graphBefore,graph_after:graphAfter,validation_receipt:syntaxReceipt(error.receipt),
    validation_baseline:{prepared_node_context:baseline.prepared_node_context,wizard:{root_ref:baseline.wizard.root_ref}}}:{})}};
 throw error;
}
