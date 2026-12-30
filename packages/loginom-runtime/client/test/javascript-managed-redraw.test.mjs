import test from 'node:test';
import assert from 'node:assert/strict';
import {openManagedJavascriptExistingWizard} from '../lib/javascript-managed-existing.mjs';
import {makeJavascriptManagedSelectionBodyCode} from '../lib/javascript-managed-selection.mjs';

// D65: Loginom redraws the node shape between the managed capture and the body
// pre-click check ("Private selection DOM changed", kind replacement, before any
// gesture). The refusal settles with no effect and the opening takes a fresh
// capture of the same owner (at most twice); after a click nothing is repeated.
const tid='MF;TF-1;Graph;JS',deadline=Date.now()+60000;
const prepared={document_id:'document',workflow_ref:{workflow_id:'workflow',prefix:'MF;TF-1',
  tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1'}};
const node={document_id:'document',workflow_id:'workflow',node_id:'node'};
const graphState={prepared_node_context:{...node,verified:true,surface:'graph',tid,locked:false},wizard:{status:'absent'}};
const replacement=(over={})=>'page.evaluate: Error: Private selection DOM changed: '+JSON.stringify({kind:'replacement',
  phase:'managed_pre_select_click',after_gesture:false,replacements:0,previous_connected:false,node_selected:false,...over});

// The real body code against a page whose pre-click inspect throws.
const bodyTask=()=>({mode:'body',operation_id:'op-1',gesture_id:'op-1:body',owner:node,
  workflow_ref:{tab_tid:prepared.workflow_ref.tab_tid,prefix:'MF;TF-1'},targetOrigin:'http://test',targetBuild:'7.4.2',deadline,
  expected:{ready:false,blocked:false,body_point:{x:10,y:20},dom_replacements:0,node_selected:false}});
async function runBody(message){
  const task=bodyTask(),clicks=[],lease={handle:{},identity:JSON.stringify([task.owner,task.workflow_ref,task.targetOrigin,task.targetBuild,task.deadline])};
  const page={[Symbol.for('loginom-dock.javascript-owned-selection-v1')]:new Map([['op-1',lease]]),
    evaluate:async()=>{throw new Error(message);},mouse:{click:async(x,y)=>clicks.push([x,y])}};
  const code=makeJavascriptManagedSelectionBodyCode(task);
  const run=(0,eval)('('+code+')');
  try{return {result:await run(page),clicks,lease};}catch(error){return {error,clicks,lease};}
}
test('D65 a pre-click shape redraw refuses the body gesture with no effect and no click',async()=>{
  const r=await runBody(replacement());
  assert.equal(r.error,undefined);
  assert.deepEqual([r.result.status,r.result.phase,r.result.effect_possible,r.result.cleanup_complete,r.result.error.code],
    ['NOT_APPLIED','preflight',false,true,'SELECTION_DOM_REPLACED']);
  assert.equal(r.clicks.length,0);assert.notEqual(r.lease.bodyAttempted,true);
});
for(const [name,over] of Object.entries({afterGesture:{after_gesture:true},replaced:{replacements:1},
  oldAttached:{previous_connected:true},selected:{node_selected:true},otherPhase:{phase:'post_body'},otherKind:{kind:'current_shape'}}))
test('D65 guard: '+name+' stays an uncertain exception',async()=>{
  const r=await runBody(replacement(over));
  assert.match(r.error?.message??'',/Private selection DOM changed/);assert.equal(r.clicks.length,0);
});
test('D65 guard: owner change stays an uncertain exception',async()=>{
  const r=await runBody('page.evaluate: Error: Private selection native owner changed');
  assert.match(r.error?.message??'',/native owner changed/);
});

// The opening around it.
function exec({modes,ids,bodies,afterClick=false}){
  let n=0;
  return async code=>{
    if(code.includes('runManagedJavascriptSelectionBody')){
      const id=code.match(/"gesture_id":"([^"]+)"/)[1];modes.push('body');ids.push(id);
      const ok=afterClick||bodies<=n++;
      return {status:ok?'SUCCEEDED':'NOT_APPLIED',phase:ok?'gesture_returned':'preflight',effect_possible:ok,cleanup_complete:true,
        action_key:'javascript.selection.body',action_revision:'1',operation_id:id,output:ok?{body_gesture_returned:true}:{},
        error:ok?null:{code:'SELECTION_DOM_REPLACED',message:'x'},trace:[]};
    }
    if(code.includes('runManagedJavascriptSetting')){
      const id=code.match(/"gesture_id":"([^"]+)"/)[1];modes.push('setting');
      return {status:'NOT_APPLIED',phase:'preflight',effect_possible:false,cleanup_complete:true,action_key:'javascript.selection.setting',
        action_revision:'1',operation_id:id,output:{},error:{code:'SETTING_SNAPSHOT_CHANGED',message:'x'},trace:[]};
    }
    const mode=code.match(/"mode":"(\w+)"/)?.[1];ids.push(code.match(/"operation_id":"([^"]+)"/)?.[1]);modes.push(mode??'type');
    if(!mode)return {verified:true,node_id:'node',icon_class:'bg-vendor-icon-javascript'};
    if(mode==='capture')return {ready:false,node_selected:false,body_point:{x:10,y:20},node_tid:tid,dom_replacements:0};
    if(mode==='inspect')return {ready:true,node_tid:tid,setting_point:{x:1,y:1}};
    if(mode==='dispose')return {disposed:true};
    throw Error('unexpected browser call '+mode);
  };
}
const open=execute=>openManagedJavascriptExistingWizard({prepared,node,deadline,targetOrigin:'http://test',
  channel:{observe:async()=>graphState},execute,record:async e=>e,receiptOptions:()=>({})});
for(const redraws of [1,2])test('D65 '+redraws+' pre-click redraw(s): fresh capture, a single click, opening continues',async()=>{
  const modes=[],ids=[];
  await assert.rejects(open(exec({modes,ids,bodies:redraws})),/Setting refused/);
  assert.deepEqual(modes,[...Array(redraws).fill(['capture','body','dispose']).flat(),'capture','body','inspect','setting']);
  const bodyIds=ids.filter((id,i)=>modes[i]==='body');
  assert.equal(new Set(bodyIds).size,redraws+1);
});
test('D65 three redraws in a row stop after two repeats with no effect, lease disposed',async()=>{
  const modes=[],ids=[];
  await assert.rejects(open(exec({modes,ids,bodies:99})),error=>{
    assert.match(error.message,/SELECTION_DOM_REPLACED/);
    assert.deepEqual(error.nodePhaseRefusal,{phase:'open',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});return true;});
  assert.deepEqual(modes,Array(3).fill(['capture','body','dispose']).flat());
});
test('D65 a body that clicked is never repeated',async()=>{
  const modes=[],ids=[];
  await assert.rejects(open(exec({modes,ids,bodies:0,afterClick:true})),/Setting refused/);
  assert.equal(modes.filter(m=>m==='body').length,1);assert.equal(modes.filter(m=>m==='dispose').length,0);
});

// The node was outside the viewport: showing it is a gesture, but its receipt proves an unchanged graph. Without a
// click, every later refusal is then free of effects and the operation can be released (no dead end).
for(const [name,fault,message] of [['redraws','redraws',/SELECTION_DOM_REPLACED/],['a covered node','covered',/not revealed/],['a lost capture','capture',/lost capture/]])
for(const proof of [true,false])test('D65 shown node, no click, '+name+': '+(proof?'proved unchanged graph has no effect':'no proof keeps the opening uncertain'),async()=>{
  const modes=[],ids=[],run=exec({modes,ids,bodies:99});let shown=false;
  const point=()=>!shown?{state:'outside_viewport',point:null}:fault==='covered'?{state:'point_observed',point:null}:{state:'point_observed',point:{x:5,y:5}};
  const channel={observe:async()=>({...graphState,ui:{elements:[{tid,graph_node:{part:'body'},interaction:point()}]}}),
    revealGraphNode:async()=>{shown=true;return proof?{status:'SUCCEEDED',effect_possible:true,cleanup_complete:true,output:{verified:true,graph_unchanged:true}}:undefined;}};
  const execute=async code=>{if(fault==='capture'&&code.includes('"mode":"capture"'))throw Error('lost capture reply');return run(code);};
  await assert.rejects(openManagedJavascriptExistingWizard({prepared,node,deadline,targetOrigin:'http://test',channel,execute,
    record:async e=>e,receiptOptions:()=>({})}),error=>{assert.match(error.message,message);
    assert.deepEqual(error.nodePhaseRefusal,proof?{phase:'open',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true}:undefined);return true;});
  assert.equal(modes.includes('setting'),false);
});
test('D65 a click after the node was shown stays uncertain even with an unchanged graph before it',async()=>{
  const modes=[],ids=[];let shown=false;
  const channel={observe:async()=>({...graphState,ui:{elements:[{tid,graph_node:{part:'body'},interaction:shown?{state:'point_observed',point:{x:5,y:5}}:{state:'outside_viewport',point:null}}]}}),
    revealGraphNode:async()=>{shown=true;return {output:{graph_unchanged:true}};}};
  await assert.rejects(openManagedJavascriptExistingWizard({prepared,node,deadline,targetOrigin:'http://test',channel,
    execute:exec({modes,ids,bodies:0,afterClick:true}),record:async e=>e,receiptOptions:()=>({})}),error=>{assert.equal(error.nodePhaseRefusal,undefined);return true;});
  assert.equal(modes.filter(m=>m==='body').length,1);
});

// D70: Loginom briefly masks the page right after the body click. The settled click is never repeated; the read-only
// check waits for the mask to go away. A blocker that stays still refuses with the opening uncertain.
for(const [name,blockedReads] of [['a brief mask',3],['a blocker that stays',Infinity]])test('D70 after the body click '+name,async()=>{
  const modes=[],ids=[],run=exec({modes,ids,bodies:0,afterClick:true});let reads=0;
  const execute=async code=>{
    const reply=await run(code);
    return code.includes('"mode":"inspect"')&&!code.includes('runManagedJavascriptSetting')&&++reads<=blockedReads?{ready:false,blocked:true,node_tid:tid,dom_replacements:0}:reply;
  };
  await assert.rejects(openManagedJavascriptExistingWizard({prepared,node,deadline:Date.now()+1500,targetOrigin:'http://test',
    channel:{observe:async()=>graphState},execute,record:async e=>e,receiptOptions:()=>({})}),error=>{
    assert.match(error.message,blockedReads===3?/Setting refused/:/blocked after gesture/);assert.equal(error.nodePhaseRefusal,undefined);return true;});
  assert.equal(modes.filter(m=>m==='body').length,1);
  assert.equal(modes.includes('setting'),blockedReads===3);
});
