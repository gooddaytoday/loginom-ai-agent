import test from 'node:test';
import assert from 'node:assert/strict';
import {releasePendingNode} from '../lib/node-pending-release.mjs';
import {node as releasedNode,workflow,graphOf} from './support/node-pending-release-fixture.mjs';

// D60 (Beta, «Группировка»): Escape on the console menu was refused three times before its gesture
// (UI_EPOCH_CHANGED), so the operation's last receipt was a no-effect refusal, not its own right click,
// and the release refused UI_PORT_MENU_VISIBLE for the menu that this operation had opened.
const grid='ConsoleForm;ProgressForm;trpProgress;grd;tbl',filter='mnContextMenu;mniShowCompletedProcesses';
const graph={...releasedNode,verified:true,surface:'graph',locked:false};

// steps: right_click on `rcTid` (own, succeeded), then `after` receipts in order.
function stopped({rcTid=grid,rc=true,after=['refused','refused','refused'],trail=true,lastGesture=false}={}){
 let open=true;const gestures=[],receipts=new Map();let n=2;
 const ref=()=>{n++;const id='apply:n'+n;return {id,operation_id:id,action_key:'ui.act',signature:'s'+n};};
 const menuOutput={prepared_node_context:graph,ui:{elements:[{ref:'ui-filter',tid:filter,allowed_actions:['click','press']}]}};
 const rightClick=(id,tid)=>({operation_id:id,action_key:'ui.act',action_revision:'1',status:'SUCCEEDED',phase:'completed',
  effect_possible:true,cleanup_complete:true,error:null,output:{prepared_node_context:graph,ui:{elements:[{ref:'ui-target',tid}]}},
  trace:[{event:'ui_observation_started'},{event:'ui_preconditions_verified',verb:'right_click',refs:['ui-target']},{event:'ui_gesture_applied',verb:'right_click'}]});
 const refused=id=>({operation_id:id,action_key:'ui.act',action_revision:'1',status:'NOT_APPLIED',phase:'preconditions',
  effect_possible:false,cleanup_complete:true,error:{code:'UI_EPOCH_CHANGED',message:'The document changed since this observation'},
  output:menuOutput,trace:[{event:'ui_observation_started'},{event:'ui_action_failed',code:'UI_EPOCH_CHANGED'}]});
 const applied=id=>({...refused(id),status:'AMBIGUOUS',phase:'gesture',effect_possible:true,
  trace:[{event:'ui_preconditions_verified',verb:'press',refs:['ui-filter']},{event:'ui_gesture_applied',verb:'press'},{event:'ui_action_failed'}]});
 const clicked=id=>({...rightClick(id,'MF;cntMain;tlbMainToolbar;btnProgress'),trace:[{event:'ui_preconditions_verified',verb:'click',refs:['ui-target']},{event:'ui_gesture_applied',verb:'click'}]});
 const refs=[];
 const add=(r,receipt)=>{receipts.set(r.operation_id,receipt(r.operation_id));refs.push(r);};
 if(rc)add(ref(),id=>rightClick(id,rcTid));
 for(const kind of after)add(ref(),{refused,applied,clicked}[kind]);
 if(lastGesture)add(ref(),applied);
 const operation={id:'apply',transportUncertain:false,deadline:Date.now()+10000,lastReceipt:refs.at(-1),
  ...(trail?{receiptTrail:[...refs]}:{}),
  nodeApply:{pending:{phase:'open'},node:releasedNode,request:{document_id:'doc',workflow_ref:workflow,
   target:{kind:'existing',type:'control.condition',ref:releasedNode}}},
  nodeTargetAdapter:{observe:async()=>graphOf()}};
 const state=()=>({wizard:{status:'absent'},prepared_node_context:graph,
  ui:{elements:open?[{tid:filter,ref:'ui-filter',allowed_actions:['click','press']}]:[],dialogs:[],masks:[]}});
 const channel={
  observe:async({condition,ready,quietGraph})=>{
   if(quietGraph&&open)throw Error('Node procedure roots could not be observed: UI_PORT_MENU_VISIBLE');
   const s=state();if(!ready(s))throw Error('Node procedure readiness timeout: '+condition);return s;},
  perform:async({resolve,ready,initialObservation})=>{
   assert.equal(ready(initialObservation),true);const a=resolve(initialObservation);gestures.push(a);
   const r=ref();operation.lastReceipt=r;operation.receiptTrail=[...(operation.receiptTrail??[]),r];
   receipts.set(r.operation_id,{operation_id:r.operation_id,action_key:'ui.act',action_revision:'1',status:'SUCCEEDED',phase:'completed',
    effect_possible:true,cleanup_complete:true,error:null,output:{prepared_node_context:graph,ui:{elements:[{ref:'ui-filter',tid:filter}]}},
    trace:[{event:'ui_preconditions_verified',verb:'press',refs:['ui-filter']},{event:'ui_gesture_applied',verb:'press'}]});
   if(a.verb==='press'&&a.key==='Escape')open=false;return {status:'SUCCEEDED'};}};
 return {gestures,operation,release:()=>releasePendingNode({operation,channel,
  readReceipt:async r=>({state:'completed',receipt:receipts.get(r.operation_id)})})};
}

test('D60 release closes its own console menu with Escape after Escape was refused three times before its gesture',async()=>{
 const s=stopped(),proof=await s.release();
 assert.equal(proof.verified,true);assert.equal(proof.effect_possible,false);
 assert.deepEqual(s.gestures,[{verb:'press',ref:'ui-filter',key:'Escape'}]);
});

test('D60 the process row menu opened by its own right click is also closed behind refused Escapes',async()=>{
 const s=stopped({rcTid:'ConsoleForm;ProgressForm;colProcess_1'}),proof=await s.release();
 assert.equal(proof.verified,true);assert.equal(s.gestures.length,1);
});

for(const [name,options] of Object.entries({
 foreign_graph_menu:{rcTid:'MF;TF-1;Graph;Source'},
 escape_gesture_applied:{lastGesture:true},
 refusal_after_an_applied_escape:{after:['refused','applied','refused']},
 no_own_right_click:{rc:false},
 a_click_between:{after:['refused','clicked','refused']},
 no_receipt_trail:{trail:false},
}))
test('D60 release does not own the menu behind refused Escapes: '+name,async()=>{
 const s=stopped(options);
 await assert.rejects(s.release(),e=>/UI_PORT_MENU_VISIBLE/.test(e.message));
 assert.deepEqual(s.gestures,[]);
});
