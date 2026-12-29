import {createActionRuntime} from '../../lib/executor.mjs';
import {createCandidateNodeSupport} from '../../lib/node-support.mjs';
import {createRedactor} from '../../lib/redact.mjs';
import {actions} from './executor-fixture.mjs';

// The real runtime and the real node drivers over a page that behaves like Loginom 7.4.2 while a launched node is
// calculated: the page is still, the process console was closed before the launch, and a node that waits for a node above it
// is locked, while one that is calculated itself is not and only runs (live 28.12).
const origin='http://example.test',build='7.4.2';
export const node={document_id:'doc',workflow_id:'wf',node_id:'group'},source={...node,node_id:'source'};
const workflow_ref={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]};
const progress='MF;cntMain;tlbMainToolbar;btnProgress',console_='ConsoleForm;ProgressForm;trpProgress;',row=id=>'ConsoleForm;ProgressForm;colProcess_'+id;
export const request=(operation_id='run')=>({operation_id,contract_revision:'1.0.0',document_id:'doc',workflow_ref,
 target:{kind:'existing',type:'transform.group_data',ref:node},inputs:[],mode:'aggregate',parameters:{},mappings:[],finish:'execute',
 read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:300000,execute_ms:300000,total_ms:600000}});
export const editRequest={...request(),target:{kind:'existing',type:'transform.calculator',ref:node},mode:'expression',
 parameters:{expressions:[{target:{kind:'existing',name:'Total'},formula:'Amount * 3'}]}};

// upstream: a node above calculates and the own child still waits; otherwise the own child calculates itself.
// edit: a calculator is changed whose source has not run in this session, so that source is run first.
// closed: that source permits no action, as a script did on 28.12, so its run cannot begin.
// phases: what the driver of the node releases itself; the driver of a script leaves its launch out.
// reply: what the browser answers to Execute: «unproved», the receipt cannot confirm the gesture that was made; «unclicked», nor whether it
// was made at all; «lost», no answer, and the receipt is read later; «never», nor is the receipt; «unsent», read later, it says that nothing was done;
// «foreign», the answer to another call; «refused», the guard of a lost connection kept the call back; «unfinished», the wizard was pressed and
// did not close; «returned», the same, and the node is back on the scheme.
// managed: as in the product, the runtime watches the connection and collects the late answer of a call itself.
// stale: a closed console keeps its list, as it was before the launch or right after it, and reads it anew once it is opened.
// flicker: while the run goes on, every other read of the process console finds it being redrawn.
export function fixture(t,{upstream=true,browserRecovery=true,foreignGroup=false,unowned=false,edit=false,closed=false,flicker=false,empty=false,phases,limit,reply:answer,stale=false,managed=false}={}) {
 const events=[],gestures=[],receipts=new Map();
 const launched=edit?source:node;
 let frozen,removed=false,shown=null,at=launched,locked=false,open=false,menu=null,selected=false,revision=1,processes=[];
 const state=(name,can_cancel=false)=>({verified:true,state:name,can_cancel,source:'native_progress_record',
  terminal:['completed','cancelled','failed','parent_cancelled'].includes(name)});
 const process=(process_id,name,more={})=>({process_id,record_id:'r'+process_id,parent_id:process_id.includes('.')?process_id.split('.')[0]:null,
  state:name==='completed'?'completed':'pending_or_failed',error:name==='cancelled',rendered:true,selected:false,process_tid:row(process_id),expander_tid:null,
  expanded:true,children_loaded:true,caption:process_id,progress_state:state(name,name==='running'),...more});
 const owner={verified:true,node_id:launched.node_id,source:'native_process_model_identity'};
 const turn=(id,name)=>{const at=processes.findIndex(p=>p.process_id===id);processes[at]={...process(id,name),...(processes[at].owner?{owner:processes[at].owner}:{})};};
 // The launches of a session are numbered one after another.
 const group=empty?'1':'2',own=group+(upstream?'.2':'.1');
 const launch=()=>{if(stale==='before')frozen=structuredClone(processes);locked=upstream;processes.push(process(group,'running'),
  ...(upstream?[process(group+'.1','running'),process(own,'not_started',unowned?{}:{owner})]:[process(own,'running',{owner})]));
  if(foreignGroup)processes.push(process('3','running'),process('3.1','running'));
  if(stale==='after')frozen=structuredClone(processes);};
 if(!empty)processes.push(process('1','completed'),process('1.1','completed'));
 const context=()=>at===source&&removed?{verified:false}:({verified:true,...at,surface:'graph',tid:'MF;TF-1;ModelForm;'+at.node_id,locked});
 const cancellation=()=>{
  const p=processes.find(p=>p.record_id===menu),child=processes.find(c=>c.parent_id===p?.process_id&&c.owner);
  if(!p?.progress_state.can_cancel)return null;
  const proof={root_id:'root',record_id:p.record_id,process_id:p.process_id,node_id:launched.node_id,owner_verified:true,can_cancel:true,source:'native_process_model_identity'};
  if(p.owner)return proof;
  return p.parent_id===null&&child?.progress_state.state==='not_started'?{...proof,waiting_process_id:child.process_id,waiting_record_id:child.record_id}:null;
 };
 const unlaunched=['unclicked','unsent','refused','unfinished','returned'];
 const tids=[],ref=tid=>'ui-00000000-0000-4000-8000-000000000000-'+((tids.includes(tid)||tids.push(tid))&&tids.indexOf(tid)+1);
 const element=(tid,allowed_actions,more={})=>({tid,ref:ref(tid),signature:{tid},enabled:true,allowed_actions,interaction:{state:'point_observed'},...more});
 const elements=()=>[element('MF;cntMain;tlbMainToolbar',[]),element('MF;TF-1;ModelForm;cmpDiagram',[]),element('MF;TF-1;NavigationBar;NavigationPanel',[]),
  element(context().tid,closed?[]:['click'],{graph_node:{part:'body'}}),
  ...(open?[element('ConsoleForm',[]),element(console_+'grd;tbl',['right_click']),element('ConsoleForm;btnClose',['click']),
   ...processes.map(p=>element(p.process_tid,['click','right_click'],{process_row:{record_id:p.record_id}}))]:[element(progress,['click'])]),
  ...(selected&&!locked?[element('launch',['execute_graph_node'],{graph_execution:{node_id:at.node_id,mode:'execute',source:'native_selected_graph_node',node_ref:'body'}})]:[]),
  ...(menu?[element('mnContextMenu',[]),element('mnContextMenu;mniShowCompletedProcesses',['click','press']),
   ...(menu!=='grid'?[element('mnContextMenu;mniShowNodeToProcess',['show_process_node'])]:[]),
   ...(menu!=='grid'&&cancellation()?[element('mnContextMenu;mniCancel',['cancel_process'],{process_menu:{action:'mniCancel',cancellation:cancellation()}})]:[])]:[])];
 const output=()=>({origin,loginom_build:build,workflow_ref,dom_epoch:{document:'dom',revision},prepared_node_context:context(),wizard:{status:'absent'},navigation_context:{status:'observed'},
  scan:{complete:true},ui:{elements:elements(),dialogs:[],masks:[],truncated:{elements:false,masks:false,dialogs:false}}});
 let reads=0;
 const inventory=()=>at===source&&removed?{verified:false,reason:'node_context'}:flicker&&processes.some(p=>p.process_id===group)&&++reads%2?{verified:false,reason:'console_store'}:({verified:true,inventory_complete:true,root_id:'root',show_completed:true,console_visible:open,native_state:{active:false,running:processes.some(p=>p.owner&&p.progress_state.state==='running'),locked},
  processes:(stale&&!open&&frozen||processes).map(p=>({...structuredClone(p),selected:p.record_id===menu||p.record_id===shown})),node_context:context()});
 const press=action=>{
  const tid=tids[action.ref.slice(action.ref.lastIndexOf('-')+1)-1];
  gestures.push(action.verb+' '+tid);revision++;
  if(tid===progress)open=true;
  else if(tid==='ConsoleForm;btnClose'){open=false;menu=null;}
  else if(action.verb==='execute_graph_node'){if(!unlaunched.includes(answer))launch();}
  else if(action.verb==='cancel_process'){
   const p=processes.find(p=>p.record_id===menu),group=p.parent_id??p.process_id;menu=null;locked=false;
   for(const c of processes.filter(c=>c.parent_id===group&&c.progress_state.state==='running'))turn(c.process_id,p.parent_id?'cancelled':'parent_cancelled');
   turn(group,'cancelled');
  }else if(action.verb==='show_process_node'){shown=menu;menu=null;selected=true;}
  else if(action.verb==='right_click')menu=processes.find(p=>p.process_tid===tid)?.record_id??'grid';
  else if(action.verb==='press'||tid.startsWith('mnContextMenu;'))menu=null;
  else if(tid===context().tid)selected=true;
 };
 const graph={complete:true,document_id:'doc',workflow_ref,interaction_ready:true,nodes:[...(edit?[{ref:source,type:'transform.sorting',label:'Порядок',position:{x:80,y:280},inputs:[0],outputs:[0],locked:false}]:[]),
  {ref:node,type:edit?'transform.calculator':'transform.group_data',label:'Итог',position:{x:320,y:280},inputs:[0],outputs:[0],locked:false}],
  links:edit?[{source:'source',output:0,target:'group',input:0}]:[],foreign_links:[]};
 const support=createCandidateNodeSupport({targetOrigin:origin,targetBuild:build,redactor:createRedactor()});
 let operation;
 const runtime=createActionRuntime({pinned:{actions,selectors:new Map(),pins:{}},allowCandidate:true,browserRecovery,
  nodeTargetAdapterFactory:()=>({observe:async()=>structuredClone(graph),preflight:async()=>{},verifyWorkflow:async()=>({status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:false,document_id:'doc',workflow_ref}),positionMatches:()=>true,
   reconcile:async()=>({verified:true,cleanup_complete:true}),mutate:async()=>{throw Error('The run changes no node');}}),
  nodeApplyHandlers:support.nodeApplyHandlers,nodeApplyDriverFactory:options=>{operation=options.operation;return {...support.nodeApplyDriverFactory(options),...(phases&&{releasePendingPhases:phases})};},
  onRecord:async e=>{events.push(structuredClone(e));return structuredClone(e);},
  ...(managed&&{lastLoginomReply:()=>Date.now()}),
  execute:async code=>{
   if(managed&&code.includes("method:'HEAD'"))return {status:'SUCCEEDED',error:null,trace:[],output:{reachable:true}};
   if(managed&&code.includes('capability_run'))return {status:'SUCCEEDED',error:null,trace:[],output:{value:structuredClone(receipts.get(operation.lastReceipt.operation_id))}};
   const done={status:'SUCCEEDED',action_revision:'1',error:null,trace:[]};
   at=code.includes(JSON.stringify(source))?source:node;
   const reply=()=>{
    if(code.includes('"receipt_read":true'))return {...done,action_key:'operation.receipt',operation_id:'run',phase:'observed',effect_possible:false,
     output:receipts.has(operation.lastReceipt.operation_id)?{state:'completed',receipt:structuredClone(receipts.get(operation.lastReceipt.operation_id))}:{state:'running'}};
    if(code.includes('async function runNodeProcessControl(')||code.includes('"mode":"act"')){
     const step=events.findLast(e=>e.phase==='node_step_prepared');press(step.action);
     const receipt={...done,action_key:'ui.act',operation_id:step.internal_operation_id,phase:'completed',effect_possible:true,cleanup_complete:true,
      output:{gesture_applied:true}};
     if(answer&&step.action.verb==='execute_graph_node'){
      if(['unproved','unclicked'].includes(answer))Object.assign(receipt,{status:'AMBIGUOUS',phase:'observing',error:{code:'PREPARED_NODE_CONTEXT_CHANGED',message:'The node surface changed during observation'}});
      if(['unfinished','returned'].includes(answer))Object.assign(receipt,{status:'AMBIGUOUS',phase:'observing',error:{code:'WIZARD_FINISH_NOT_CONFIRMED',message:'not confirmed after one wizard completion click'}});
      if(['unproved','unfinished','returned'].includes(answer))Object.assign(receipt,{trace:[{event:'ui_gesture_applied',verb:'execute_graph_node'}],
       output:{...output(),prepared_node_context:{...context(),surface:answer==='unfinished'?'wizard':'graph'}}});
      if(answer==='unsent')Object.assign(receipt,{status:'NOT_APPLIED',phase:'preconditions',effect_possible:false,error:{code:'UI_CONTROL_COVERED',message:'covered'}});
      if(answer==='refused')throw Error('Pinned browser capability call failed [LOGINOM_DISCONNECTED] (reason=dialog)');
      if(answer!=='never')receipts.set(receipt.operation_id,receipt);
      if(answer==='foreign')return {...structuredClone(receipt),operation_id:'other'};
      if(['lost','never','unsent'].includes(answer))throw Error('The browser reply was lost');
     }
     receipts.set(receipt.operation_id,receipt);return structuredClone(receipt);
    }
    if(code.includes('const nativeProcesses=await ('))return {nativeProcesses:inventory(),result:{...done,output:output()}};
    if(code.includes('"mode":"observe"'))return {...done,output:output()};
    if(code.includes('async function readNodeProcesses('))return inventory();
    return {verified:true,surface:'graph',node_selected:selected,tables:[],ports:[{index:0,active:false}],variable_ports:[],node_context:context()};
   };
   return code.includes('output:{value:await (')?{...done,phase:'transport',output:{value:reply()}}:reply();
  }});
 t.after(async()=>{runtime.cancelNodeApply('run');await runtime.waitNodeApply('run',{timeoutMs:5000});});
 return {runtime,events,gestures,operation:()=>operation,scheme:()=>structuredClone(graph),launches:()=>gestures.filter(g=>g.startsWith('execute_graph_node')).length,own,
  cancelled:()=>gestures.filter(g=>g.startsWith('cancel_process')).length,processes:()=>processes,
  complete(){for(const p of processes.filter(p=>p.process_id.startsWith(group)))turn(p.process_id,'completed');locked=false;revision++;},
  // A person starts the node again; keep: the launch of the step stays in the history beside it.
  runAgain({keep=false}={}){const own=processes.filter(p=>p.process_id.startsWith(group));if(!keep)processes=processes.filter(p=>!own.includes(p));
   for(const p of own)processes.push({...process(p.process_id.replace(group,String(+group+1)),'running'),...(p.owner?{owner:p.owner}:{})});locked=upstream;revision++;},
  startOwn(){locked=false;turn(group+'.1','completed');turn(own,'running');},
  // The node above has ended and the own one has not begun: neither its lock nor its state tells that the launch goes on.
  between(){locked=false;turn(group+'.1','completed');turn(own,'not_started');revision++;},
  // A person deletes the source from the scheme.
  removeSource(){removed=true;graph.nodes=graph.nodes.filter(n=>n.ref!==source);graph.links=[];revision++;},
  // A person runs another node beside.
  otherRuns(id='3'){processes.push(process(id,'running'),process(id+'.1','running'));revision++;},
  openConsole(){open=true;revision++;},
  // A person presses Execute on the same node.
  personRuns(){launch();revision++;},
  // The step has pressed Execute and waits.
  async running(){runtime.startNodeApply({...(edit?editRequest:request()),...(limit?{budgets:{configure_ms:limit,execute_ms:limit,total_ms:limit}}:{})});await this.until(()=>this.launches()===1&&(events.at(-1)?.phase==='node_observation_sample'||runtime.nodeApplyStatus('run').state==='settled'));},
  async until(condition){for(const end=Date.now()+10000;!condition();await new Promise(r=>setTimeout(r,20)))
   if(Date.now()>end)throw Error('Waited in vain: '+JSON.stringify([gestures,runtime.nodeApplyStatus('run').outcome?.error,events.at(-1)?.phase,events.at(-1)?.condition]));}};
}
