import {nativeErrorText} from './node-failure.mjs';

const requireValue=(value,message)=>{if(!value)throw new Error(message);};
const id=v=>typeof v==='string' && /^[1-9][0-9]*(?:\.[1-9][0-9]*)*$/.test(v);
const nonempty=v=>typeof v==='string' && v.length>0;
const sameNode=(a,b)=>['document_id','workflow_id','node_id'].every(k=>nonempty(a?.[k])&&a[k]===b?.[k]);

function inventory(snapshot,node,rootId) {
  requireValue(snapshot?.verified===true && snapshot.show_completed===true && snapshot.inventory_complete===true,
    'Complete process history with completed entries is required');
  requireValue(nonempty(snapshot.root_id) && (!rootId||snapshot.root_id===rootId)
    && Array.isArray(snapshot.processes) && snapshot.processes.length<=2000,'Process root identity missing or changed');
  requireValue(snapshot.node_context?.verified===true && sameNode(snapshot.node_context,node),'Process history belongs to another prepared node');
  const ps=snapshot.processes,ids=new Set(ps.map(p=>p.process_id)),records=new Set(ps.map(p=>p.record_id));
  requireValue(ids.size===ps.length && records.size===ps.length && ps.every(p=>id(p.process_id)&&nonempty(p.record_id)
    && (p.parent_id===null?!p.process_id.includes('.'):ids.has(p.parent_id)
      && p.process_id.slice(0,p.process_id.lastIndexOf('.'))===p.parent_id)), 'Process IDs, records or parents are ambiguous');
  return ps;
}

// A read does not need a new launch or Show Node gesture. Use the same native
// ModelNode identity that the direct port reader independently checks again.
export function existingOutputExecution(snapshot,node) {
  const ps=inventory(snapshot,node),state=snapshot.native_state;
  requireValue(snapshot.node_context.surface==='graph'&&state
    &&typeof state.running==='boolean'&&typeof state.locked==='boolean','Native node activity is unproved');
  const own=ps.filter(p=>p.owner?.verified===true&&p.owner.node_id===node.node_id
    &&p.owner.source==='native_process_model_identity');
  const waiting=()=>({verified:true,owner_verified:true,cleanup_complete:true,effect_possible:false,status:'pending',execution_id:null});
  if(!own.length&&(state.running||state.locked))return waiting();
  requireValue(own.length>0,'No native execution record belongs to this node');
  const last=own.reduce((a,b)=>BigInt(a.process_id.split('.')[0])>BigInt(b.process_id.split('.')[0])?a:b);
  const groupId=last.process_id.split('.')[0],group=ps.find(p=>p.parent_id===null&&p.process_id===groupId);
  requireValue(own.filter(p=>p.process_id.startsWith(groupId+'.')).length===1&&group,'Latest native execution is ambiguous');
  for(const p of [last,group])requireValue(p.progress_state?.verified===true
    &&p.progress_state.source==='native_progress_record'&&p.error===false
    &&['not_started','running','not_responding','completed'].includes(p.progress_state.state),
    'Latest native execution failed, was cancelled or has unknown progress');
  const pending=[last,group].some(p=>p.progress_state.state!=='completed');
  if(!pending&&(state.running||state.locked))return waiting();
  if(!pending)requireValue(state.active===true&&!state.running&&!state.locked&&group.children_loaded===true,
    'Node output is inactive, locked or stale; no native running execution is proved');
  return {verified:true,owner_verified:true,cleanup_complete:true,effect_possible:false,
    status:pending?'pending':'completed',execution_id:node.document_id+':'+snapshot.root_id+':'+groupId,
    root_id:snapshot.root_id,group_id:groupId,group_record_id:group.record_id,
    process_id:last.process_id,process_record_id:last.record_id};
}

// Loginom keeps the last 20 groups: when newer ones come, the oldest finished ones leave the list (in the Beta's journals of
// December 2026 it was full in nineteen reads of twenty). Whether the later groups are the earlier ones after such a step: what
// stayed is the same, what came is newer and finished, and what left was the oldest and finished. A list that came back only in
// part lacks its newest groups, so it is no such step.
const historyLimit=20;
const finished=p=>p.state==='completed'||p.completed===true||p.terminal===true||p.error===true||p.progress_state?.verified===true&&p.progress_state.terminal===true;
export function continuesHistory(earlier,later,same) {
  const id=p=>BigInt(p.process_id),had=new Map(earlier.map(p=>[p.process_id,p])),has=new Set(later.map(p=>p.process_id));
  const kept=later.filter(p=>had.has(p.process_id)),came=later.filter(p=>!had.has(p.process_id)),left=earlier.filter(p=>!has.has(p.process_id));
  return kept.every(p=>same(had.get(p.process_id),p))
    &&came.every(p=>finished(p)&&earlier.every(old=>id(p)>id(old)))
    &&(!left.length||later.length>=historyLimit&&left.every(p=>finished(p)&&kept.every(old=>id(p)<id(old))));
}

// A browser-local process ID alone is not an execution identity. Retain the
// complete pre-launch inventory, native root incarnation and prepared node.
export function captureExecutionBaseline(snapshot,node) {
  const ps=inventory(snapshot,node);
  // An earlier failed group stays in the history. Record whether each
  // unfinished group was already terminal, so a later pre-process error can
  // never be claimed while another group may still fail and report.
  return {root_id:snapshot.root_id,node:structuredClone(node),roots:ps.filter(p=>p.parent_id===null)
    .map(p=>{const completed=p.state==='completed'&&p.error===false;
      return {process_id:p.process_id,record_id:p.record_id,completed,
        ...(completed?{}:{terminal:p.progress_state?.verified===true&&p.progress_state.terminal===true})};}),launch_verified:false};
}

// known: the identity that the step gave its launch before it left. Other launches beside that one, or a shorter history, no longer matter.
export function identifyNewExecution(baseline,snapshot,known) {
  const roots=inventory(snapshot,baseline.node,baseline.root_id).filter(p=>p.parent_id===null);
  const identity=group=>({group_id:group.process_id,group_record_id:group.record_id,root_id:baseline.root_id,
    node:structuredClone(baseline.node),execution_id:baseline.node.document_id+':'+baseline.root_id+':'+group.process_id,
    owner_verified:false,completed:false});
  if(known){
    const own=roots.find(p=>identity(p).execution_id===known);
    requireValue(own&&!baseline.roots.some(old=>old.process_id===own.process_id||old.record_id===own.record_id),
      'The launch of this step is not in the process history any more');
    return identity(own);
  }
  const missing=baseline.roots.filter(old=>!roots.some(p=>p.process_id===old.process_id&&p.record_id===old.record_id));
  const fresh=roots.filter(p=>!baseline.roots.some(old=>old.process_id===p.process_id));
  // Loginom keeps the last 20 groups and may evict the oldest finished entry,
  // completed or terminally failed, as a new group arrives. Accept only this
  // narrow transition; never accept reset/reused IDs, loss of an active record,
  // multiple launches, or a change of any retained record.
  const ordered=[...baseline.roots].sort((a,b)=>BigInt(a.process_id)<BigInt(b.process_id)?-1:1);
  const rolling=ordered.length>=2&&missing.length===1&&missing[0].process_id===ordered[0].process_id&&(missing[0].completed===true||missing[0].terminal===true)
    &&roots.length===ordered.length&&fresh.length===1&&BigInt(fresh[0].process_id)===BigInt(ordered.at(-1).process_id)+1n
    &&ordered.slice(1).every(old=>roots.some(p=>p.process_id===old.process_id&&p.record_id===old.record_id));
  requireValue(missing.length===0||rolling,'Previous process history disappeared or changed');
  requireValue(fresh.length===1,'Exactly one new execution group is required');
  requireValue(!baseline.roots.some(old=>old.record_id===fresh[0].record_id),'Execution record was reused');
  return identity(fresh[0]);
}

// Loginom numbers the launches of a session one after another, from one. A launch looked for only when its stop is asked for
// is this step's own exactly when it is the next one after the inventory taken before the click. A later number is a later
// launch, by a person as a rule, whatever has become of the own one in the limited history.
export const isNextLaunch=(baseline,execution)=>
  BigInt(execution.group_id)===baseline.roots.reduce((last,p)=>BigInt(p.process_id)>last?BigInt(p.process_id):last,0n)+1n;

export function verifyCompletedExecution(execution,snapshot,owner) {
  const ps=inventory(snapshot,execution.node,execution.root_id);
  const group=ps.find(p=>p.parent_id===null&&p.process_id===execution.group_id&&p.record_id===execution.group_record_id);
  requireValue(group?.state==='completed' && group.error===false && group.children_loaded===true,'New execution group is not completed or loaded');
  // A group may also execute upstream nodes. The UI's Show Node action must
  // independently bind the selected child to the requested node.
  const p=ps.find(p=>p.process_id===owner?.process_id&&p.record_id===owner?.record_id
    && p.process_id.startsWith(execution.group_id+'.'));
  requireValue(ps.filter(p=>p.selected===true).length===1 && p?.rendered===true && p.selected===true && p.state==='completed' && p.error===false,
    'The selected requested node process is not completed');
  requireValue(owner?.verified===true && owner.node_selected===true && sameNode(owner.node,execution.node),
    'Process ownership is not bound to the requested selected node');
  return {verified:true,cleanup_complete:true,effect_possible:false,status:'completed',execution_id:execution.execution_id,
    process_id:p.process_id,process_record_id:p.record_id,group_id:execution.group_id,owner_verified:true};
}

// A dependency can fail before the requested child starts. This proves failure
// of the uniquely identified launch group, not execution of that child.
export function verifyFailedExecution(execution,snapshot,safeText=nativeErrorText) {
  const ps=inventory(snapshot,execution.node,execution.root_id);
  const group=ps.find(p=>p.parent_id===null&&p.process_id===execution.group_id&&p.record_id===execution.group_record_id);
  requireValue(execution.execution_id===execution.node.document_id+':'+execution.root_id+':'+execution.group_id,
    'Failed execution identity differs');
  requireValue(group?.error===true&&group.progress_state?.verified===true&&group.progress_state.state==='failed'
    &&group.progress_state.source==='native_progress_record'&&group.progress_state.terminal===true
    &&group.progress_state.can_cancel===false&&nonempty(group.error_details?.trim()),'Same execution group must have a verified terminal failure and reason');
  const message=safeText(group.error_details);
  return {verified:true,status:'failed',execution_id:execution.execution_id,node:structuredClone(execution.node),
    root_id:execution.root_id,group_id:execution.group_id,group_record_id:execution.group_record_id,
    failure_verified:true,output_refreshed:false,error:{code:'NODE_EXECUTION_FAILED',message,
      native:{source:'native_group_error_details',message}}};
}

// Stronger, opt-in evidence for callers that must attribute a failure to the
// requested child. Never infer this from the group, caption or error text.
export function selectFailedExecutionChild(execution,snapshot,expected) {
  verifyFailedExecution(execution,snapshot);
  const ps=inventory(snapshot,execution.node,execution.root_id);
  requireValue(snapshot.node_context.surface==='graph','Failed child native owner must be observed on its graph');
  const group=ps.find(p=>p.process_id===execution.group_id&&p.record_id===execution.group_record_id);
  requireValue(group.children_loaded===true,'Failed execution children are not loaded');
  const owned=ps.filter(p=>p.parent_id===execution.group_id&&p.owner?.verified===true
    &&p.owner.node_id===execution.node.node_id&&p.owner.source==='native_process_model_identity');
  requireValue(owned.length===1,'Exactly one native-owned failed child is required');
  const child=owned[0],state=child.progress_state;
  requireValue(child.state==='pending_or_failed'&&child.error===true&&nonempty(child.error_details?.trim())&&state?.verified===true
    &&state.state==='failed'&&state.terminal===true&&state.can_cancel===false&&state.source==='native_progress_record',
    'Requested child must have its own verified terminal failure');
  if(expected)requireValue(child.process_id===expected.process_id&&child.record_id===expected.record_id
    &&child.parent_id===expected.parent_id&&child.error_details===expected.error_details
    &&child.error_details_omitted===expected.error_details_omitted,
    'Pinned failed child identity or error changed');
  return structuredClone(child);
}

export function failedExecutionChildError(execution,child,safeText=nativeErrorText) {
  const message=safeText(child.error_details);
  return {code:'NODE_EXECUTION_FAILED',message,native:{source:'native_child_error_details',message,node:structuredClone(execution.node)}};
}

export function verifyFailedChildExecution(execution,snapshot,expected,owner,safeText=nativeErrorText) {
  requireValue(expected,'Pinned failed child is required');
  const child=selectFailedExecutionChild(execution,snapshot,expected);
  requireValue(snapshot.processes.filter(p=>p.selected===true).length===1&&child.selected===true&&child.rendered===true,
    'Failed child must remain the unique selected rendered process');
  requireValue(owner?.verified===true&&owner.node_selected===true&&owner.process_id===child.process_id
    &&owner.record_id===child.record_id&&sameNode(owner.node,execution.node)&&owner.node?.verified===true
    &&owner.node.surface==='graph','Failed child Show Node proof differs');
  return {...verifyFailedExecution(execution,snapshot,safeText),process_id:child.process_id,process_record_id:child.record_id,
    owner_verified:true,ownership_source:'native_process_model_identity_and_show_node',error_source:'native_child_error_details',
    error:failedExecutionChildError(execution,child,safeText)};
}

// Upstream dependencies can add sibling processes to this launch. Their captions
// do not identify the requested child; use cached ModelNode object ownership.
// Show Node remains an independent check before accepting completion.
export function selectExecutionChild(execution,snapshot) {
  const ps=inventory(snapshot,execution.node,execution.root_id);
  const group=ps.find(p=>p.parent_id===null&&p.process_id===execution.group_id&&p.record_id===execution.group_record_id);
  requireValue(group?.children_loaded===true,'Execution children are not loaded');
  const children=ps.filter(p=>p.parent_id===execution.group_id);
  if(children.length===1)return structuredClone(children[0]);
  const owned=children.filter(p=>p.owner?.verified===true&&p.owner.node_id===execution.node.node_id
    &&p.owner.source==='native_process_model_identity');
  requireValue(owned.length===1,'Exactly one native-owned execution child is required');
  return structuredClone(owned[0]);
}

// A read-only pause may outlive a running child. Bind native records rather
// than its progress state; completion still requires the usual Show Node proof.
// A running upstream group may still hold this native-owned child at not_started.
export function verifyExecutionReadWait(execution,snapshot,expected) {
  const ps=inventory(snapshot,execution.node,execution.root_id);
  requireValue(snapshot.node_context.surface==='graph'
    &&execution.execution_id===execution.node.document_id+':'+execution.root_id+':'+execution.group_id,
  'Read wait execution graph identity changed');
  const group=ps.find(p=>p.parent_id===null&&p.process_id===execution.group_id&&p.record_id===execution.group_record_id);
  const child=selectExecutionChild(execution,snapshot);
  requireValue(child.owner?.verified===true&&child.owner.node_id===execution.node.node_id
    &&child.owner.source==='native_process_model_identity','Read wait requires the native-owned child');
  for(const item of [group,child])requireValue(item?.progress_state?.verified===true
    &&item.progress_state.source==='native_progress_record'
    &&(['running','not_responding','completed','failed'].includes(item.progress_state.state)
      ||item===child&&item.error===false&&item.progress_state.state==='not_started'
        &&item.progress_state.terminal===false&&item.progress_state.can_cancel===false
        &&group.error===false&&group.progress_state.state==='running'
        &&group.progress_state.terminal===false&&group.progress_state.can_cancel===true),
  'Read wait native progress state is unverified or cancelled');
  const binding={execution_id:execution.execution_id,node:structuredClone(execution.node),root_id:execution.root_id,
    group_id:group.process_id,group_record_id:group.record_id,process_id:child.process_id,process_record_id:child.record_id,
    ownership_source:'native_process_model_identity'};
  requireValue(!expected||JSON.stringify(binding)===JSON.stringify(expected),'Read wait native records changed');
  return binding;
}

// Freeze the exact cancellable child before opening its menu. A matching
// caption or a running group is not evidence that this is the requested node.
// Return an expected proof to compare with the native menu; this is not itself
// an ownership observation and must never authorize cancellation on its own.
export function expectedExecutionStopProof(execution,snapshot) {
  const ps=inventory(snapshot,execution.node,execution.root_id);
  const group=ps.find(p=>p.parent_id===null&&p.process_id===execution.group_id&&p.record_id===execution.group_record_id);
  requireValue(group?.children_loaded===true,'Execution group is missing or not loaded');
  const child=selectExecutionChild(execution,snapshot),state=child.progress_state;
  const cancellable=p=>p.progress_state?.verified===true && ['running','not_responding'].includes(p.progress_state.state)
    && p.progress_state.terminal===false && p.progress_state.can_cancel===true;
  const proof=(p,waiting={})=>({root_id:execution.root_id,record_id:p.record_id,process_id:p.process_id,node_id:execution.node.node_id,
    owner_verified:true,can_cancel:true,source:'native_process_model_identity',...waiting});
  if(cancellable(child))return proof(child);
  // While a node above is calculated, the requested child only waits and has nothing to cancel. Its group is this very
  // launch: Loginom offers the same Cancel on the row of a group. The waiting child of this node binds it.
  requireValue(state?.verified===true&&state.state==='not_started'&&state.terminal===false&&state.can_cancel===false
    &&child.owner?.verified===true&&child.owner.node_id===execution.node.node_id&&child.owner.source==='native_process_model_identity'
    &&group.error===false&&cancellable(group),'Execution child is not cancellable');
  return proof(group,{waiting_process_id:child.process_id,waiting_record_id:child.record_id});
}

// Nothing of this launch is calculated any more, at any depth.
export const executionAtRest=(execution,snapshot)=>snapshot.processes.filter(p=>p.process_id.startsWith(execution.group_id+'.'))
  .every(p=>p.progress_state?.verified===true&&p.progress_state.can_cancel===false);

export function verifyCancelledExecution(execution,snapshot,proof) {
  const ps=inventory(snapshot,execution.node,execution.root_id);
  requireValue(proof?.root_id===execution.root_id&&proof.node_id===execution.node.node_id&&proof.owner_verified===true
    &&proof.can_cancel===true&&proof.source==='native_process_model_identity','Native cancellation ownership proof required');
  const group=ps.find(p=>p.parent_id===null&&p.process_id===execution.group_id&&p.record_id===execution.group_record_id);
  const owned=selectExecutionChild(execution,snapshot);
  if(proof.waiting_record_id!==undefined){
    requireValue(proof.process_id===execution.group_id&&proof.record_id===execution.group_record_id
      &&owned.process_id===proof.waiting_process_id&&owned.record_id===proof.waiting_record_id,'Cancelled process ownership changed');
    requireValue(group?.progress_state?.verified===true&&group.progress_state.state==='cancelled'&&group.progress_state.terminal===true
      &&group.progress_state.can_cancel===false,'Same execution group must be terminal cancelled');
    requireValue(executionAtRest(execution,snapshot)&&['not_started','cancelled','parent_cancelled'].includes(owned.progress_state.state),
      'A process of the cancelled execution is still active');
    return {verified:true,status:'cancelled',execution_id:execution.execution_id,group_id:execution.group_id,
      process_id:owned.process_id,process_record_id:owned.record_id,owner_verified:true,output_refreshed:false,stop_verified:true};
  }
  const child=ps.find(p=>p.parent_id===execution.group_id&&p.process_id===proof.process_id&&p.record_id===proof.record_id);
  requireValue(owned.process_id===proof.process_id&&owned.record_id===proof.record_id,
    'Cancelled process ownership changed');
  for(const p of [group,child])requireValue(p?.progress_state?.verified===true&&p.progress_state.state==='cancelled'
    &&p.progress_state.terminal===true&&p.progress_state.can_cancel===false,'Same execution records must be terminal cancelled');
  return {verified:true,status:'cancelled',execution_id:execution.execution_id,group_id:execution.group_id,
    process_id:child.process_id,process_record_id:child.record_id,owner_verified:true,
    output_refreshed:false,stop_verified:true};
}
