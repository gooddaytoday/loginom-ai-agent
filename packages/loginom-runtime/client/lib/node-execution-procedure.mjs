import {NodeReadinessTimeout} from './node-procedure.mjs';
import {isPreparedBodyReplacement,isPreparedNodeCut} from './node-graph-selection.mjs';
import {continuesHistory,captureExecutionBaseline,identifyNewExecution,isNextLaunch,verifyCompletedExecution,verifyFailedExecution,selectFailedExecutionChild,verifyFailedChildExecution,selectExecutionChild,expectedExecutionStopProof,executionAtRest,verifyCancelledExecution,verifyExecutionReadWait} from './node-execution-evidence.mjs';

const requireValue=(v,m)=>{if(!v)throw new Error(m);};
const one=(xs,message)=>{requireValue(xs.length===1,message);return xs[0];};
const button='MF;cntMain;tlbMainToolbar;btnProgress';
const grid='ConsoleForm;ProgressForm;trpProgress;grd;tbl';
const filter='mnContextMenu;mniShowCompletedProcesses';
const showNode='mnContextMenu;mniShowNodeToProcess';
const consoleTid=(actual,canonical)=>actual===canonical||canonical.startsWith('ConsoleForm;')&&actual==='MF;'+canonical;
const consoleMenuIdentity=s=>({epoch:s.dom_epoch,root:s.node_processes?.root_id,
  grid:one(s.ui.elements.filter(e=>consoleTid(e.tid,grid)),'Unique console grid required').signature});
const processControl=(process,part='process_tid')=>s=>s.node_processes?.processes.find(p=>
  p.process_id===process.process_id&&p.record_id===process.record_id)?.[part];

export async function returnToExecutedWorkflow(channel,node) {
  const sameNode=s=>s.prepared_node_context?.verified===true&&s.prepared_node_context.surface==='graph'
    &&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===node[k]);
  let s=await channel.observe({condition:'executed node navigation available',readNavigation:true,ready:s=>sameNode(s)
    &&(s.navigation_context?.status==='observed'||s.node_context?.status==='observed')});
  if(s.navigation_context?.status==='observed')return;
  const context=s.node_context,path=context.path?.slice(0,-1);
  const boundNavigation=s.prepared_node_context.navigation_node;
  requireValue(context.kind==='node'&&path?.length&&(context.node?.tid===path.at(-1).tid+'>'
    +s.prepared_node_context.tid.split(';Graph;')[1]||boundNavigation?.tid===context.node?.tid&&boundNavigation?.label===context.node?.label),'Execution navigation does not belong to the prepared node');
  const workflow=path.at(-1),identity=()=>({node,path});
  const controls=s=>{
    const breadcrumb=s.ui.elements.filter(e=>e.tid===workflow.tid&&e.label===workflow.label);
    return breadcrumb.length?breadcrumb.filter(e=>e.allowed_actions.includes('click')):s.ui.elements.filter(e=>e.tid===s.workflow_ref?.prefix+';up'&&e.allowed_actions.includes('click'));
  };
  await channel.perform({condition:'return from executed node to its scenario',initialObservation:s,
    ready:s=>sameNode(s)&&JSON.stringify(s.node_context?.path)===JSON.stringify(context.path)&&controls(s).length===1,
    identity,resolve:s=>({verb:'click',ref:one(controls(s),'Scenario navigation unavailable').ref})});
  await channel.observe({condition:'executed scenario navigation restored',readNavigation:true,ready:s=>sameNode(s)
    &&s.navigation_context?.status==='observed'&&JSON.stringify(s.navigation_context.path)===JSON.stringify(path.map(({tid,label})=>({tid,label})))});
}

// Private, host-owned driver. All gestures use the existing operation gate,
// opaque UI references, pre-gesture epoch guards and durable step receipts.
// A caller never supplies selectors or a sequence of browser instructions.
export async function revealExecutionControl(channel,node,initial,process,tid,verb='click') {
  let state=initial,reset=false,step=1000,lastDirection=0;
  const root=initial.node_processes?.root_id;
  const matches=s=>{const target=typeof tid==='function'?tid(s):tid;return typeof target==='string'&&target.length>0
    ?s.ui.elements.filter(e=>e.tid===target&&e.allowed_actions.includes(verb)):[];};
  const valid=s=>s.prepared_node_context?.verified===true
    &&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===node[k])
    &&s.node_processes?.verified===true&&s.node_processes.root_id===root
    &&s.node_processes.processes.some(p=>p.process_id===process.process_id&&p.record_id===process.record_id);
  for(let count=0;count<32;count++) {
    requireValue(valid(state),'Process identity changed while revealing its control');
    if(matches(state).length===1)return state;
    requireValue(matches(state).length===0,'Process control is ambiguous');
    const owners=state.ui.elements.filter(e=>consoleTid(e.tid,'ConsoleForm;ProgressForm;trpProgress;treepanel;tree')
      &&e.process_grid&&e.scroll?.ref===e.ref&&e.allowed_actions.includes('scroll'));
    const owner=one(owners,'Bound process scroll owner unavailable');
    if(!reset&&owner.scroll.top===0)reset=true;
    // The complete native tree supplies order even when the target row is
    // outside the rendered viewport. Move toward that row instead of first
    // jumping to the beginning of a long buffered list.
    const ordered=state.node_processes.processes;
    const targetIndex=ordered.findIndex(p=>p.process_id===process.process_id&&p.record_id===process.record_id);
    const visibleIndices=ordered.flatMap((p,i)=>typeof p.process_tid==='string'&&state.ui.elements.some(e=>
      e.tid===p.process_tid&&e.allowed_actions.some(a=>a==='click'||a==='right_click'))?[i]:[]);
    const direction=visibleIndices.length&&targetIndex>Math.max(...visibleIndices)?1
      :visibleIndices.length&&targetIndex<Math.min(...visibleIndices)?-1:reset?1:-1;
    // A short console shows a few rows; a fixed 1000 px step can jump over the target row
    // forever (live r03: 73 processes, six visible rows). Step by the estimated distance to
    // the target row and halve the step whenever the direction reverses.
    const shown=visibleIndices.length?[Math.min(...visibleIndices),Math.max(...visibleIndices)]:null;
    const rowHeight=shown&&ordered.length>shown[1]-shown[0]+1&&owner.scroll.max_top>0
      ?owner.scroll.max_top/(ordered.length-(shown[1]-shown[0]+1)):null;
    if(lastDirection&&direction!==lastDirection)step=Math.max(1,Math.floor(step/2));
    lastDirection=direction;
    const distance=rowHeight&&targetIndex>=0
      ?Math.ceil((Math.abs(targetIndex-(direction>0?shown[1]:shown[0]))+1)*rowHeight):step;
    const magnitude=Math.max(1,Math.min(step,distance));
    const delta=direction>0?Math.min(magnitude,owner.scroll.max_top-owner.scroll.top):-Math.min(magnitude,owner.scroll.top);
    requireValue(delta!==0,'Process control unavailable within complete scroll range');
    const previousTop=owner.scroll.top,gridId=owner.process_grid.grid_id;
    await channel.perform({condition:'reveal exact process control',initialObservation:state,launchedProcessGesture:true,confirmIdentity:s=>s.dom_epoch,
      ready:s=>valid(s)&&s.ui.elements.some(e=>e.ref===owner.ref&&e.process_grid?.grid_id===gridId
        &&e.scroll?.ref===e.ref&&e.scroll.top===previousTop&&e.allowed_actions.includes('scroll')),
      resolve:()=>({verb:'scroll',ref:owner.ref,delta_y:delta}),
      identity:()=>({node,process_id:process.process_id,record_id:process.record_id,root_id:root,grid_id:gridId})});
    state=await channel.observe({condition:'process list moved for the same process',readProcesses:true,
      ready:s=>valid(s)&&s.ui.elements.some(e=>e.process_grid?.grid_id===gridId&&e.scroll?.ref===e.ref
        &&(delta>0?e.scroll.top>previousTop:e.scroll.top<previousTop))});
  }
  throw new Error('Process reveal exceeded bounded scroll steps');
}

export function createNodeExecutionProcedure(channel,node,{allowDeactivate=false,verifyFailedChild=false,retainReadWait=false,launched:launchedFrom}={}) {
  let baseline=launchedFrom,execution,stopPromise,readWaitBinding,consoleControl,launchSucceeded=false,launchAttempted=false,deactivationAttempted=false,failedChildAttempted=false;
  const launched=()=>launchSucceeded||channel.launchIssued===true;
  const observe=(condition,ready=()=>true,extra={})=>channel.observe({condition,readProcesses:true,ready,...extra});
  const control=(s,tid,verb='click')=>{const current=typeof tid==='function'?tid(s):tid;
    return typeof current==='string'&&current.length?s.ui.elements.filter(e=>consoleTid(e.tid,current)&&e.allowed_actions.includes(verb)):[];};
  const act=async(s,tid,verb='click',identity=()=>node,key)=>channel.perform({condition:'execution control '+tid,
    initialObservation:s,ready:s=>control(s,tid,verb).length===1,
    ...(typeof tid==='function'&&verb==='right_click'?{launchedProcessGesture:true,confirmIdentity:s=>s.dom_epoch}:{}),
    ...(launched()&&consoleControl&&tid===button&&verb==='click'?{settleProcessConsole:consoleControl}:{}),
    ...(tid===grid?{confirmIdentity:consoleMenuIdentity}:tid==='ConsoleForm;btnUnpin'||tid===filter&&!launched()?{confirmIdentity:s=>s.dom_epoch}:{}),
    // D60: menu gestures before the launch wait for a quiet console between refused attempts.
    ...(!launched()&&(tid===grid&&verb==='right_click'||tid===filter)?{consoleMenuGesture:true}:{}),
    resolve:s=>({verb,ref:one(control(s,tid,verb),'Unique execution control required').ref,...(key?{key}:{})}),identity});
  const consoleVisible=s=>s.ui.elements.filter(e=>consoleTid(e.tid,grid)).length===1;
  async function openConsole(condition='process console visible',ready=()=>true,extra={}) {
    consoleControl??=channel.launchConsoleControl;
    let s=await observe('prepared node available for process console',s=>consoleVisible(s)||control(s,button).length===1,{readProcesses:false,readProcessControls:true,
      ...(launched()&&consoleControl?{settleProcessConsole:consoleControl}:{})});
    if(!launched()){
      const buttons=control(s,button);
      consoleControl=buttons.length===1&&buttons[0].signature?{ref:buttons[0].ref,signature:structuredClone(buttons[0].signature)}:undefined;
    }
    if(!consoleVisible(s)){
      requireValue(!launched()||consoleControl,'Confirmed launch requires its pre-launch console control');
      await act(s,button);
    }
    // The control-only read above has no native inventory, even when the
    // console was already open. Refresh inventory in the consumer's own
    // readiness read instead of discarding one full inventory immediately.
    return observe(condition,s=>consoleVisible(s)&&ready(s),extra);
  }
  async function closeConsole(s,identity) {
    if(consoleVisible(s))await act(s,'ConsoleForm;btnClose','click',identity);
    const closed=await observe('process console closed',s=>!consoleVisible(s),{readProcesses:false,readProcessControls:true});
    // An initially open ConsoleForm scopes out the toolbar. Retain its
    // control after Close, before launch, also in the shared channel.
    if(!launched()&&!consoleControl){
      const buttons=control(closed,button);
      if(buttons.length===1&&buttons[0].signature)
        consoleControl={ref:buttons[0].ref,signature:structuredClone(buttons[0].signature)};
    }
    return closed;
  }
  const processes=s=>s.node_processes?.verified===true&&s.node_processes.show_completed===true;
  // The list before the launch must hold the groups that the settings of this node have made: one that comes later would pass for
  // the launch. A console just opened still shows the list from before it was closed. While something is calculated the list is read
  // again and again and may never rest; it is then taken as it is.
  const history=s=>processes(s)&&(s.node_processes.list_current!==false||s.node_processes.processes.some(p=>p.parent_id===null
    &&p.progress_state?.verified===true&&p.progress_state.terminal===false));
  async function revealChildren(s,group) {
    // The current guarded inventory can already contain the expanded tree.
    // An empty group still needs the regular rendering and load path.
    if(group.rendered===true&&group.expanded===true&&group.children_loaded===true
      &&s.node_processes.processes.some(p=>p.parent_id===group.process_id))return s;
    // A cached process can be complete while its virtualized row is offscreen.
    // Buffered split grids can retain matching DOM cells (rendered=true)
    // below the viewport, before the snapshot annotates their expander tid.
    // Reveal the exact record before requiring its painted expander identity.
    if(group.rendered!==true||group.expanded!==true&&!group.expander_tid){
      const current=state=>state.node_processes?.processes.find(p=>p.process_id===group.process_id&&p.record_id===group.record_id);
      s=await revealExecutionControl(channel,node,s,group,state=>current(state)?.process_tid);
      if(current(s)?.rendered!==true){
        // Native completion can precede the split grid's completed progress
        // class while the same row is already actionable. Wait without scrolling
        // or replaying execution, under the ordinary observation/parent deadline.
        const root=s.node_processes.root_id;
        s=await observe('execution group rendering settled',state=>{
          requireValue(processes(state)&&state.node_processes.root_id===root
            &&state.node_processes.node_context?.verified===true
            &&['document_id','workflow_id','node_id'].every(k=>state.node_processes.node_context[k]===node[k]),
          'Execution group owner changed before rendering');
          requireValue(current(state),'Execution group replaced before rendering');
          return current(state).rendered===true;
        });
      }
      group=current(s);requireValue(group?.rendered===true,'Execution group did not become visible');
    }
    if(group.expanded!==true&&!group.expander_tid){
      // A fast empty Import can paint its completed group before adding the
      // child/expander. Completion and loaded=true alone do not prove a leaf.
      s=await observe('execution group expansion available',state=>{
        requireValue(processes(state)&&state.node_processes.root_id===s.node_processes.root_id
          &&state.node_processes.node_context?.verified===true
          &&['document_id','workflow_id','node_id'].every(k=>state.node_processes.node_context[k]===node[k]),
        'Execution group owner changed before expansion');
        const current=state.node_processes.processes.find(p=>p.process_id===group.process_id&&p.record_id===group.record_id);
        requireValue(current,'Execution group replaced before expansion');
        return current.expanded===true||typeof current.expander_tid==='string'&&current.expander_tid.length>0;
      });
      group=s.node_processes.processes.find(p=>p.process_id===group.process_id&&p.record_id===group.record_id);
    }
    if(group.expanded!==true) {
      requireValue(group.expander_tid,'Execution group expander must be identified');
      const expander=processControl(group,'expander_tid');
      s=await revealExecutionControl(channel,node,s,group,expander);
      await act(s,expander,'click',s=>{
        const g=s.node_processes?.processes?.find(p=>p.process_id===group.process_id&&p.record_id===group.record_id);
        requireValue(g?.expanded!==true&&g.rendered===true,'Execution group changed before expansion');
        return {node,process_id:g.process_id,record_id:g.record_id};
      });
    }
    return observe('execution child processes loaded',s=>processes(s)&&s.node_processes.processes.some(p=>
      p.process_id===group.process_id&&p.record_id===group.record_id&&p.children_loaded===true&&p.expanded===true));
  }
  const runGroup=s=>one(s.node_processes.processes.filter(p=>p.parent_id===null&&p.process_id===execution.group_id
    &&p.record_id===execution.group_record_id),'Stop execution group replaced');
  const ended=s=>{const state=runGroup(s).progress_state;return state?.verified===true&&state.terminal===true;};
  // Everything up to the open menu of the exact process of this launch; null when the run has ended by itself.
  async function openCancelMenu() {
    // A running console is redrawn, and the cancelled node loses its lock between two reads: a read that proves nothing is
    // taken again, while another root or record in a proved one refuses.
    let s=await openConsole('process console visible',processes);
    requireValue(s.node_processes.root_id===execution.root_id,'Stop process root changed');
    if(ended(s))return null;
    s=await revealChildren(s,runGroup(s));
    const target=expectedExecutionStopProof(execution,s.node_processes);
    const child=one(s.node_processes.processes.filter(p=>p.record_id===target.record_id),'Stop child replaced');
    const childTid=processControl(child);
    s=await revealExecutionControl(channel,node,s,child,childTid,'right_click');
    const sameTarget=s=>processes(s)&&JSON.stringify(expectedExecutionStopProof(execution,s.node_processes))===JSON.stringify(target);
    const cancellableRow=s=>control(s,childTid,'right_click').filter(e=>e.process_row?.record_id===target.record_id);
    await channel.perform({condition:'open exact cancellable process menu',initialObservation:s,processControl:execution,
      ready:s=>sameTarget(s)&&cancellableRow(s).length===1,
      resolve:s=>({verb:'right_click',ref:one(cancellableRow(s),'Stop process row unavailable').ref}),
      identity:()=>({node,...target})});
    const cancel=s=>control(s,'mnContextMenu;mniCancel','cancel_process').filter(e=>
      JSON.stringify(e.process_menu?.cancellation)===JSON.stringify(target));
    s=await observe('native owner-bound process cancel available',s=>processes(s)&&(!sameTarget(s)||cancel(s).length===1));
    requireValue(sameTarget(s),'The process to stop changed as its menu opened');
    return {s,target,sameTarget,cancel};
  }
  async function cancelRun() {
    requireValue(execution,'An identified execution is required');
    let menu;
    for(let again=true;;again=false) {
      try{menu=await openCancelMenu();if(!menu)return null;break;}
      catch(error) {
        // Nothing is cancelled yet. Between two reads the run may have ended, or the calculation may have passed from the node
        // above to this one: look once more. A gesture with an unknown outcome is never followed by another.
        if(channel.uncertain||error.receipt&&error.receipt.status!=='NOT_APPLIED')throw error;
        const s=await observe('own launch after an interrupted stop',processes);
        requireValue(s.node_processes.root_id===execution.root_id,'Stop process root changed');
        if(control(s,filter,'press').length===1) {
          await act(s,filter,'press',()=>node,'Escape');
          await observe('process menu closed after an interrupted stop',s=>processes(s)&&!control(s,filter,'press').length);
        }
        if(ended(s))return null;
        if(!again)throw error;
      }
    }
    const {target,sameTarget,cancel}=menu;
    let {s}=menu;
    const proof=structuredClone(one(cancel(s),'Native stop proof unavailable').process_menu.cancellation);
    await channel.perform({condition:'cancel exact node execution',initialObservation:s,processControl:execution,
      ready:s=>sameTarget(s)&&cancel(s).length===1,
      resolve:s=>({verb:'cancel_process',ref:one(cancel(s),'Native stop control changed').ref}),
      identity:()=>({node,...proof})});
    const terminal=s=>{
      if(!processes(s))return false;
      requireValue(s.node_processes.root_id===execution.root_id,'Stop process root changed');
      const group=s.node_processes.processes.find(p=>p.process_id===execution.group_id&&p.record_id===execution.group_record_id);
      const child=s.node_processes.processes.find(p=>p.process_id===proof.process_id&&p.record_id===proof.record_id);
      requireValue(group&&child,'Stopped process records replaced');
      return [group,child].every(p=>p.progress_state?.verified===true&&p.progress_state.terminal===true)
        &&(target.waiting_record_id===undefined||executionAtRest(execution,s.node_processes));
    };
    // A request to an outside service may need its time to break off. This wait only reads; four windows bound it.
    const condition='same node execution terminal after cancel';
    for(let left=3;;left--){
      try{s=await observe(condition,terminal);break;}
      catch(error){if(!left||!(error instanceof NodeReadinessTimeout)||error.condition!==condition)throw error;}
    }
    const receipt=verifyCancelledExecution(execution,s.node_processes,proof);
    await closeConsole(s);
    return {...receipt,cleanup_complete:true};
  }
  const driver=Object.freeze({
    async prepare({keepConsoleOpen=false}={}) {
      requireValue(typeof keepConsoleOpen==='boolean','Owned process console mode must be boolean');
      requireValue(!baseline,'Execution baseline has already been captured');
      const menuReady=s=>consoleVisible(s)&&control(s,grid,'right_click').length===1;
      // History polling can repaint a long console after its UI snapshot.
      // Pin using control-only quiet observations, including no-effect refreshes;
      // capture the complete native inventory only after the pin has settled.
      let s=await (keepConsoleOpen?openConsole('process console pin controls settled',()=>true,
        {readProcesses:false,readProcessControls:true,confirmIdentity:s=>s.dom_epoch}):openConsole('process console menu settled',menuReady,
        {confirmIdentity:consoleMenuIdentity}));
      if(keepConsoleOpen) {
        const pinned=s=>consoleVisible(s)&&control(s,'ConsoleForm;btnPin').length===1
          &&control(s,'ConsoleForm;btnUnpin').length===0;
        if(!pinned(s)) {
          requireValue(control(s,'ConsoleForm;btnUnpin').length===1
            &&control(s,'ConsoleForm;btnPin').length===0,'Owned process console pin state unavailable');
          await act(s,'ConsoleForm;btnUnpin');
          s=await observe('owned process console pinned before launch',pinned,{readProcesses:false,readProcessControls:true});
        }
      }
      // A long buffered process list can repaint after the panel becomes
      // visible. Require two matching epochs before its menu gesture, and
      // retain this readiness check on strictly pre-gesture recovery.
      if(keepConsoleOpen)s=await observe('process console menu settled',menuReady,{confirmIdentity:consoleMenuIdentity});
      // Opening the native menu establishes the filter's actual cached state,
      // including an empty history. Never clear or delete earlier processes.
      await act(s,grid,'right_click');
      // D52: a duplicated painted record refuses every read until the list is
      // rebuilt; only this pre-launch filter refresh can rebuild it.
      const duplicated=s=>s.node_processes?.verified===false&&s.node_processes.reason==='duplicate_rendered_record'
        &&typeof s.node_processes.show_completed==='boolean'&&Array.isArray(s.node_processes.native_history);
      s=await observe('completed process filter observed',s=>(s.node_processes?.verified===true||duplicated(s))&&control(s,filter).length===1);
      const repaint=duplicated(s);
      if(!s.node_processes.show_completed) {
        await act(s,filter);s=await observe('completed process history loaded',history);
      } else {
        // D52: an earlier failed group is as settled as a completed one; it must
        // not disable the refresh for the rest of a long history.
        const settled=p=>p.state==='completed'&&p.error===false||p.progress_state?.verified===true
          &&p.progress_state.terminal===true&&p.progress_state.can_cancel===false;
        if(repaint||s.node_processes.processes.length>=30&&s.node_processes.processes.every(settled)) {
          // Loginom's buffered view can duplicate a painted record after a
          // long sequence of insertions. Refresh the native history BEFORE
          // capturing a baseline: the filter recreates local record IDs, so
          // it must never be toggled while tracking an execution.
          // Groups of the node's own configure may still come meanwhile, and the oldest ones leave a full list for them.
          const previous=repaint?s.node_processes.native_history:s.node_processes.processes;
          const row=({process_id,parent_id,caption,state,error})=>({process_id,parent_id,caption,state,error});
          const group=(ps,root)=>JSON.stringify(ps.filter(p=>p.process_id===root||p.process_id.startsWith(root+'.')).map(row));
          const roots=ps=>ps.filter(p=>p.parent_id===null);
          const refreshed=ps=>continuesHistory(roots(previous),roots(ps),({process_id})=>group(previous,process_id)===group(ps,process_id));
          await act(s,filter);
          s=await observe('completed history temporarily hidden',s=>s.node_processes?.verified===true&&s.node_processes.show_completed===false);
          s=await observe('history refresh menu settled',s=>consoleVisible(s)&&control(s,grid,'right_click').length===1,{confirmIdentity:consoleMenuIdentity});
          await act(s,grid,'right_click');
          s=await observe('completed history filter disabled',s=>control(s,filter).length===1&&s.node_processes?.show_completed===false);
          await act(s,filter);
          s=await observe('complete history refreshed before execution baseline',s=>history(s)&&refreshed(s.node_processes.processes));
        } else {
          await act(s,filter,'press',()=>node,'Escape');s=await observe('completed process menu closed',history);
        }
      }
      baseline=captureExecutionBaseline(s.node_processes,node);
      if(!keepConsoleOpen){
        // D39: groups of this node's own configure (input activation, calculation preview) can still repaint into the
        // history after the filter settles (P08 №5: groups 2 and 3 arrived 280 ms after the baseline, and the launch
        // then showed two fresh groups). Nothing is launched yet: close only from a history equal to the baseline;
        // when Close meets a repainted history, take that history, with only finished groups added, as the baseline.
        const roots=x=>x.node_processes?.processes?.filter(p=>p.parent_id===null).map(p=>[p.process_id,p.record_id])??null;
        for(let attempt=0;;attempt++){
          try{await closeConsole(s,x=>({node,history:roots(x)}));break;}
          catch(error){
            if(attempt>=3||!/recovery target or intent changed/.test(String(error?.message)))throw error;
            s=await observe('process history repainted before launch',history);
            const repainted=captureExecutionBaseline(s.node_processes,node);
            requireValue(continuesHistory(baseline.roots,repainted.roots,(old,r)=>r.record_id===old.record_id),'Process history changed before launch');
            baseline=repainted;
          }
        }
      }
      await channel.bindExecutionBaseline?.(baseline);
      return structuredClone(baseline);
    },
    // Only a caller holding receipts that prove every launch/deactivation
    // gesture was refused before taking effect may clear this one-flight guard.
    allowRefusedLaunch(proof) {
      requireValue(proof?.verified===true&&proof.launch_effect===false&&baseline&&!execution,'A proved no-effect launch refusal is required');
      launchAttempted=false;deactivationAttempted=false;
    },
    async launchGraph(graph) {
      requireValue(baseline&&!execution&&!launchAttempted&&!deactivationAttempted,'A prepared, not-yet-launched graph execution is required');
      const same=s=>s.prepared_node_context?.verified===true&&s.prepared_node_context.surface==='graph'
        &&s.prepared_node_context.locked===false&&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===node[k])
        &&s.wizard?.status==='absent'&&s.node_outputs?.verified===true;
      let s=graph&&same(graph)?graph:await channel.observe({condition:'configured graph node ready for execution',readOutputs:true,ready:same});
      const body=s.ui.elements.filter(e=>e.tid===s.prepared_node_context.tid&&e.graph_node?.part==='body');
      // The launch control is in the toolbar: only a missing selection needs the body itself.
      if(body.length===1&&(body[0].interaction?.state==='outside_viewport'
        ||!s.node_outputs.node_selected&&body[0].interaction?.state==='point_not_observed'&&isPreparedNodeCut(s))) {
        await channel.revealGraphNode();
        s=await channel.observe({condition:'configured graph node revealed before execution',readOutputs:true,
          ready:s=>same(s)&&s.ui.elements.some(e=>e.tid===s.prepared_node_context.tid&&e.graph_node?.part==='body'&&e.interaction?.state==='point_observed')});
      }
      if(!s.node_outputs.node_selected) {
        const tid=s.prepared_node_context.tid;
        await channel.perform({condition:'select the configured node for execution',initialObservation:s,
          refreshReplacedBody:isPreparedBodyReplacement,
          ready:s=>same(s)&&s.ui.elements.some(e=>e.tid===tid&&e.graph_node?.part==='body'&&e.allowed_actions.includes('click')),
          resolve:s=>({verb:'click',ref:one(s.ui.elements.filter(e=>e.tid===tid&&e.graph_node?.part==='body'),'Exact graph body required').ref}),identity:()=>({node})});
        s=undefined;
      }
      const launch=s=>s.ui.elements.filter(e=>e.graph_execution?.node_id===node.node_id&&e.allowed_actions.includes('execute_graph_node'));
      const launchReady=s=>same(s)&&s.node_outputs.node_selected&&launch(s).length===1;
      if(allowDeactivate){
        const deactivate=s=>s.ui.elements.filter(e=>e.graph_execution?.node_id===node.node_id&&e.graph_execution.mode==='deactivate'&&e.allowed_actions.includes('deactivate_graph_node'));
        const selected=s=>same(s)&&s.node_outputs.node_selected&&(launch(s).length===1||deactivate(s).length===1);
        if(!s||!selected(s))s=await channel.observe({condition:'selected node execution state',readOutputs:true,ready:selected});
        if(deactivate(s).length===1){
          deactivationAttempted=true;
          await channel.perform({condition:'deactivate the owned completed node before fresh execution',initialObservation:s,
            ready:s=>same(s)&&s.node_outputs.node_selected&&deactivate(s).length===1,
            resolve:s=>({verb:'deactivate_graph_node',ref:one(deactivate(s),'Unique native deactivation control required').ref}),
            identity:s=>({node,deactivation:one(deactivate(s),'Unique native deactivation control required').graph_execution})});
          s=undefined;
        }
      }
      if(!s||!launchReady(s))s=await channel.observe({condition:'native execution control for selected node',readOutputs:true,ready:launchReady});
      // Never repeat an issued or uncertain launch in this driver instance.
      launchAttempted=true;
      // D53: a deactivation (or execution elsewhere) can keep Loginom redrawing the graph for a while. A refreshed
      // attempt after a no-effect refusal binds only a quiet graph: two equal document epochs, not the next redraw.
      const result=await channel.perform({condition:'execute the configured graph node',initialObservation:s,
        ready:launchReady,confirmIdentity:s=>s.dom_epoch,
        resolve:s=>({verb:'execute_graph_node',ref:one(launch(s),'Unique native execution control required').ref}),
        identity:s=>{
          // A native graph redraw replaces the opaque body ref without changing
          // the launch owner or intent. The fresh gesture still checks that ref.
          const {node_ref,...control}=one(launch(s),'Unique native execution control required').graph_execution;
          return {node,launch:control};
        }});
      launchSucceeded=result.status==='SUCCEEDED';
      return {verified:true,launch_gesture_verified:true,execution_completed:false,receipt:result};
    },
    // known: the identity this launch already had, when the stop comes after the step has left.
    async identify({known}={}) {
      requireValue(baseline&&!execution,'A pre-launch baseline without an identified execution is required');
      const old=new Set(baseline.roots.map(p=>p.process_id));
      const s=await openConsole('one new node execution group',s=>{
        if(!processes(s))return false;
        return s.node_processes.processes.some(p=>p.parent_id===null&&!old.has(p.process_id));
      },{pollExecution:true});
      const found=identifyNewExecution(baseline,s.node_processes,known);
      requireValue(known||channel.stopRequested!==true||isNextLaunch(baseline,found),
        'The launch of this step is not in the process history any more, and the launch found there is another one');
      execution=found;
      return structuredClone(execution);
    },
    // The terminal receipt of the cancelled run, or of one that ended by itself before there was anything to cancel.
    stop() {
      // Even an unknown receipt or failed terminal wait must not cause a
      // second cancel gesture on another call. Recovery inspects this execution.
      return stopPromise??=cancelRun().then(receipt=>{if(!receipt)return driver.waitCompleted();channel.launchEnded?.();return receipt;});
    },
    // The same for a step that has left: a run that ended by itself is not read, only its console is closed.
    async stopRetained() {
      const receipt=await (stopPromise??=cancelRun());
      if(!receipt)await closeConsole(await openConsole('process console visible',processes));
      return receipt;
    },
    async verifyReadWaitContinuation(proof) {
      requireValue(retainReadWait&&execution&&readWaitBinding&&!stopPromise&&proof?.read_only===true
        &&proof.cleanup_complete===true&&proof.execution_id===execution.execution_id
        &&JSON.stringify(proof.native_execution)===JSON.stringify(readWaitBinding),
      'An owned read wait pause is required for continuation');
      const snapshot=await observe('same native execution before read wait continuation',s=>{
        requireValue(s.prepared_node_context?.verified===true&&s.prepared_node_context.surface==='graph'
          &&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===node[k]),
        'Read wait prepared node changed');
        verifyExecutionReadWait(execution,s.node_processes,readWaitBinding);return true;
      });
      return verifyExecutionReadWait(execution,snapshot.node_processes,readWaitBinding);
    },
    async waitCompleted(options) {
      const receipt=await waitEnd(options);
      channel.launchEnded?.();
      return receipt;
    },
  });
  async function waitEnd({signal,stopSignal}={}) {
      requireValue(execution,'An identified execution is required');
      let s;
      const condition='new node execution completed';
      // A bounded read window is not the execution deadline. Continue observing
      // the same group; the channel retains total budget, signal and step limits.
      for(;;) {
        try {
          s=await observe(condition,s=>{
            signal?.throwIfAborted();
            if(processes(s)) {
              requireValue(s.node_processes.root_id===execution.root_id,'Execution process root changed');
              const group=s.node_processes.processes.find(p=>p.parent_id===null&&p.process_id===execution.group_id
                &&p.record_id===execution.group_record_id);
              requireValue(group,'Execution group replaced while waiting');
              // A dependency can still be running before our child exists.
              // No resume proof exists until that child's native owner appears.
              if(retainReadWait&&(readWaitBinding||s.node_processes.processes.some(p=>p.parent_id===execution.group_id
                &&p.owner?.verified===true&&p.owner.node_id===node.node_id&&p.owner.source==='native_process_model_identity')))
                readWaitBinding=verifyExecutionReadWait(execution,s.node_processes,readWaitBinding);
              if(group.state==='completed'&&group.error===false)return true;
              if(group.progress_state?.state==='failed') {verifyFailedExecution(execution,s.node_processes);return true;}
              if(group.progress_state?.verified===true&&group.progress_state.terminal===true)
                throw Error('Node execution ended without success: '+group.progress_state.state);
            }
            stopSignal?.throwIfAborted();
            return false;
          },{pollExecution:true});
          break;
        } catch(error) {
          // Only this loop is read-only. Once ownership/console gestures begin,
          // interruption must retain an unresolved phase until reconciled.
          if(signal?.aborted&&error===signal.reason&&!stopSignal?.aborted&&(!retainReadWait||readWaitBinding)) {
            const interrupted=new Error(String(error.message??error));
            interrupted.nodeExecutionWaitPause={execution_id:execution.execution_id,
              read_only:true,cleanup_complete:true,...(retainReadWait?{native_execution:structuredClone(readWaitBinding)}:{})};
            throw interrupted;
          }
          if(!(error instanceof NodeReadinessTimeout)||error.condition!==condition)throw error;
        }
      }
      const group=one(s.node_processes.processes.filter(p=>p.process_id===execution.group_id&&p.record_id===execution.group_record_id),'Execution group replaced');
      const failed=group.progress_state?.state==='failed';
      if(failed&&!verifyFailedChild) {
        const receipt=verifyFailedExecution(execution,s.node_processes,channel.nativeErrorText);
        await act(s,'ConsoleForm;btnClose','click',fresh=>verifyFailedExecution(execution,fresh.node_processes));
        await observe('failed execution console closed',s=>!consoleVisible(s));
        await returnToExecutedWorkflow(channel,node);
        return {...receipt,cleanup_complete:true,effect_possible:false};
      }
      if(failed){
        requireValue(!failedChildAttempted,'Failed child ownership already attempted; no gesture replay');
        failedChildAttempted=true;
      }
      s=await revealChildren(s,group);
      const child=failed?selectFailedExecutionChild(execution,s.node_processes):selectExecutionChild(execution,s.node_processes);
      const checkChild=(state,selected=false)=>{
        if(!failed)return;
        const fresh=selectFailedExecutionChild(execution,state.node_processes,child);
        if(selected)requireValue(fresh.selected===true&&fresh.rendered===true
          &&state.node_processes.processes.filter(p=>p.selected).length===1,'Failed child selection changed');
      };
      const childTid=processControl(child);
      s=await revealExecutionControl(channel,node,s,child,childTid,'right_click');
      await act(s,childTid,'right_click',s=>{
        checkChild(s);
        requireValue(s.node_processes.processes.some(p=>p.process_id===child.process_id&&p.record_id===child.record_id&&p.rendered),'Process row changed');
        return {node,process_id:child.process_id,record_id:child.record_id};
      });
      s=await observe('Show Node available for the new process',s=>{
        checkChild(s,true);return processes(s)&&control(s,showNode,'show_process_node').length===1
          &&s.node_processes.processes.filter(p=>p.selected).length===1&&s.node_processes.processes.some(p=>p.selected&&p.record_id===child.record_id);
      });
      await act(s,showNode,'show_process_node',s=>{
        checkChild(s,true);return {node,process_id:child.process_id,record_id:child.record_id,
          selected:s.node_processes.processes.filter(p=>p.selected).map(p=>p.record_id)};
      });
      // Switching back from Files can hide the process panel. Reopen it for
      // a fresh check of the same execution; this never launches the node.
      s=await openConsole('new process selects the prepared graph node',s=>processes(s)&&s.node_outputs?.verified===true
        &&s.node_outputs.node_selected===true&&s.prepared_node_context.surface==='graph',{readOutputs:true});
      const owner={verified:true,process_id:child.process_id,record_id:child.record_id,
        node_selected:s.node_outputs.node_selected,node:s.prepared_node_context};
      const receipt=failed?verifyFailedChildExecution(execution,s.node_processes,child,owner,channel.nativeErrorText)
        :verifyCompletedExecution(execution,s.node_processes,owner);
      await closeConsole(s);
      await returnToExecutedWorkflow(channel,node);
      return failed?{...receipt,cleanup_complete:true,effect_possible:false}:receipt;
  }
  return driver;
}

// Whether this launch is still calculated. Loginom locks a node that waits for the nodes above it; one that is calculated
// itself is not locked, and only its own state tells (live 28.12: a script under way passed for ended). Between the two it is
// neither. An open process console then still shows the group of the launch. A closed one keeps the list from the time it was
// closed (live 29.12), so there the node has to stay still for a second.
export async function launchGoesOn({channel,node,made}) {
  const baseline=channel.executionBaseline;
  for(let left=50,still=0;;left--) {
    const s=await channel.readExistingProcesses(),state=s.native_state;
    // A list of processes painted twice proves none of them, but the state of the node is its own.
    if((s.verified===true||s.reason==='duplicate_rendered_record')&&typeof state?.running==='boolean'&&typeof state.locked==='boolean') {
      if(state.running||state.locked)return true;
      const group=s.verified===true&&s.console_visible===true&&s.root_id===baseline?.root_id
        &&s.processes.find(p=>p.parent_id===null&&isNextLaunch(baseline,{group_id:p.process_id})
          // An unproved launch may have left that number to a person: another node running there is no reason to wait.
          &&(made||p.children_loaded!==true||s.processes.some(c=>c.parent_id===p.process_id&&c.owner?.node_id===node.node_id)));
      if(group)return group.state!=='completed'&&group.progress_state?.terminal!==true;
      if(++still===5)return false;
    }
    // The console is redrawn, or the lock changed between the two reads of the node.
    else requireValue(left&&(s.verified===true||['node_context_changed','console_store','process_root','console_not_ready'].includes(s.reason)),
      'The state of the launched node could not be read: '+(s.reason??'native state'));
    await new Promise(resolve=>setTimeout(resolve,200));
  }
}

// The step that launched its node has stopped waiting, while the run goes on and holds the node. A request to stop it
// identifies the run by the inventory taken before that launch, exactly as the step itself would have done.
export async function stopLaunchedExecution(run) {
  const {channel,node,made,execution_id:known}=run;
  await channel.observe({condition:'launched node before its stop',ready:s=>s.prepared_node_context?.verified===true
    &&s.prepared_node_context.surface==='graph'&&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===node[k])});
  // It has ended by itself: nothing to stop, and its result stays unverified.
  if(!await launchGoesOn(run))return null;
  requireValue(channel.launchIssued===true&&channel.executionBaseline,'No launch of this step is known');
  requireValue(made,'Loginom did not confirm that this step has launched the calculation, so the one under way may be started by a person');
  const driver=createNodeExecutionProcedure(channel,node,{launched:channel.executionBaseline});
  await channel.recordStop(await driver.identify({known}));
  return driver.stopRetained();
}

// Final lifecycle after a separate output-port wizard has saved its settings.
// This does not reopen the node wizard or treat intermediate Done as final.
// Training is a separate native launch. Its completed process must settle
// before the ordinary Execute captures a new process-history baseline.
export async function trainConfiguredNode(channel,node) {
  const driver=createNodeExecutionProcedure(channel,node);
  await driver.prepare();
  const ready=s=>s.prepared_node_context?.surface==='graph'&&s.wizard?.status==='absent'
    &&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===node[k]);
  const graph=await channel.observe({condition:'owned node before training',ready});
  await channel.perform({condition:'open training menu of owned node',initialObservation:graph,ready,
    identity:()=>node,resolve:s=>({verb:'right_click',ref:one(s.ui.elements.filter(e=>e.tid===s.prepared_node_context.tid&&e.graph_node?.part==='body'&&e.allowed_actions.includes('right_click')),'Owned training node body required').ref})});
  const menu=s=>s.ui.elements.filter(e=>e.label==='Обучить узел'&&e.tid?.startsWith('mn;')&&e.allowed_actions.includes('click'));
  const observed=await channel.observe({condition:'native Train command',readTraining:true,ready:s=>ready(s)&&menu(s).length===1});
  await channel.perform({condition:'train owned node once',initialObservation:observed,ready:s=>ready(s)&&menu(s).length===1,
    identity:()=>node,resolve:s=>({verb:'click',ref:one(menu(s),'One native Train command required').ref})});
  await driver.identify();
  const completed=await driver.waitCompleted();
  requireValue(completed.verified===true&&completed.owner_verified===true,'Native training completion is unconfirmed');
  return {status:'trained',node:structuredClone(node),execution_id:completed.execution_id};
}

export async function finishConfiguredGraph(channel,driver,mode,node) {
  requireValue(['done','execute'].includes(mode),'A configured graph supports Done or Execute; Close belongs to the node draft');
  const graph=await channel.observe({condition:'configured node and ports returned to graph',readOutputs:true,
    ready:s=>s.prepared_node_context?.verified===true&&s.prepared_node_context.surface==='graph'&&s.prepared_node_context.locked===false
      &&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===node[k])&&s.wizard?.status==='absent'
      &&s.node_outputs?.verified===true});
  let launch,execution;
  if(mode==='execute') {
    requireValue(driver&&typeof driver.launchGraph==='function'&&typeof driver.identify==='function','Common graph execution driver required');
    launch=await driver.launchGraph(graph);
    requireValue(launch.verified===true&&launch.launch_gesture_verified===true&&launch.receipt?.status==='SUCCEEDED'
      &&launch.receipt.cleanup_complete===true&&typeof launch.receipt.operation_id==='string'&&launch.receipt.operation_id.length>0
      &&launch.receipt.action_key==='ui.act'&&launch.receipt.action_revision==='1'&&launch.receipt.output?.gesture_applied===true,'Graph launch is unconfirmed');
    execution=await driver.identify();
    requireValue(execution?.node&&['document_id','workflow_id','node_id'].every(k=>execution.node[k]===node[k])
      &&typeof execution.execution_id==='string'&&execution.execution_id.length>0,'Fresh graph execution identity required');
  }
  return {verified:true,cleanup_complete:true,effect_possible:mode==='execute',mode,settings_applied:true,
    execution_started:mode==='execute',execution_id:execution?.execution_id??null,
    ...(execution?{execution_group:execution,launch_receipt:{operation_id:launch.receipt.operation_id,action_key:launch.receipt.action_key,action_revision:launch.receipt.action_revision,gesture_applied:true}}:{}),
    node_context:graph.prepared_node_context,package_saved:false,reopen_performed:false};
}
