import test from 'node:test';
import assert from 'node:assert/strict';
import {createNodeProcedure} from '../lib/node-procedure.mjs';
import {createNodeExecutionProcedure} from '../lib/node-execution-procedure.mjs';

// D60 (Beta, node «Группировка»): before the launch, prepare() opens the console menu and closes it
// with Escape. Loginom's history polling repainted the console, so three gestures in a row were
// refused before the gesture with UI_EPOCH_CHANGED and the step stopped with the menu open.
// Like D57 after the launch, the menu gestures before it wait for a quiet console and retry.
const grid='ConsoleForm;ProgressForm;trpProgress;grd;tbl',filter='mnContextMenu;mniShowCompletedProcesses';
const button='MF;cntMain;tlbMainToolbar;btnProgress';

function fixture({refuseTid=filter,refusals=0,form='before',deadline=60000}={}) {
  let time=1,gestures=0,refused=0,menuOpen=false,consoleOpen=false;const log=[];
  const records=[],node={document_id:'doc',workflow_id:'wf',node_id:'node'};
  const workflow={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]};
  const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:workflow,
    dom_epoch:{document:'dom',revision:1},scan:{complete:true},wizard:{status:'absent'},
    prepared_node_context:{...node,verified:true,surface:'graph',tid:'MF;TF-1;Graph;Node',locked:false},
    node_processes:{verified:true,show_completed:true,inventory_complete:true,root_id:'root',processes:[],node_context:{...node,verified:true,surface:'graph',tid:'MF;TF-1;Graph;Node',locked:false}},
    ui:{elements:[],masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}};
  const refs={[button]:'btn','ConsoleForm;btnClose':'close',[grid]:'grid',[filter]:'filter'},tids=Object.fromEntries(Object.entries(refs).map(([k,v])=>['ui-'+v,k]));
  const el=(tid,allowed)=>({ref:'ui-'+refs[tid],tid,allowed_actions:allowed,signature:tid});
  const layout=()=>{state.ui.elements=[el(button,['click']),
    ...(consoleOpen?[el('ConsoleForm;btnClose',['click']),el(grid,['right_click'])]:[]),
    ...(menuOpen?[el(filter,['click','press'])]:[])];};
  layout();
  const operation={id:'parent',deadline,action:{action_key:'node.apply',revision:'1'}};
  const channel=createNodeProcedure({operation,preparedNodeContext:{document_id:'doc',workflow_ref:workflow,node},
    targetOrigin:state.origin,targetBuild:state.loginom_build,now:()=>time,monotonicNow:()=>time*20+100000,
    wait:async ms=>{time+=ms;},
    record:async r=>{records.push(structuredClone(r));return structuredClone(r);},
    wrapMutation:(code,reference)=>({code,reference}),execute:async code=>{
      if(typeof code==='string') {
        if(code.includes('async function readNodeProcesses('))return structuredClone(state.node_processes);
        return {status:'SUCCEEDED',output:structuredClone(state)};
      }
      const action={...records.findLast(r=>r.phase==='node_step_prepared').action};action.ref=tids[action.ref];
      const receipt=extra=>({action_key:'ui.act',operation_id:code.reference.id,cleanup_complete:true,effect_possible:false,...extra});
      if(action.ref===refuseTid&&refused<refusals) {
        refused++;time+=50;state.dom_epoch.revision++;
        if(form==='before')return receipt({status:'NOT_APPLIED',phase:'preconditions',error:{code:'UI_EPOCH_CHANGED',message:'The document changed while checking the target'},trace:[{event:'ui_observation_started'},{event:'ui_action_failed'}]});
        if(form==='after_checks')return receipt({status:'NOT_APPLIED',phase:'preconditions',error:{code:'UI_EPOCH_CHANGED',message:'The document changed while checking the target'},
          trace:[{event:'ui_observation_started'},{event:'ui_preconditions_verified',verb:action.verb,refs:[action.ref]},{event:'ui_action_failed'}]});
        // The gesture was dispatched; its effect is unknown.
        return receipt({status:'AMBIGUOUS',phase:'gesture',effect_possible:true,error:{code:'UI_EPOCH_CHANGED',message:'The document changed after the gesture'},
          trace:[{event:'ui_preconditions_verified',verb:action.verb,refs:[action.ref]},{event:'ui_gesture_applied',verb:action.verb},{event:'ui_action_failed'}]});
      }
      gestures++;log.push(action.ref+':'+action.verb);
      if(action.ref===button)consoleOpen=true;
      if(action.ref==='ConsoleForm;btnClose')consoleOpen=false;
      if(action.ref===grid&&action.verb==='right_click')menuOpen=true;
      if(action.ref===filter&&action.verb==='press')menuOpen=false;
      layout();
      return receipt({status:'SUCCEEDED',effect_possible:true});
    }});
  const driver=createNodeExecutionProcedure(channel,node);
  return {driver,records,operation,log,stats:()=>({time,gestures,refused}),
    refreshes:()=>records.filter(r=>r.phase==='node_step_refresh_authorized')};
}

test('D60 Escape on the console menu refused three times before the gesture refreshes and then closes the menu',async()=>{
  const f=fixture({refusals:3});
  await f.driver.prepare();
  assert.equal(f.stats().refused,3);
  assert.deepEqual(f.log.filter(x=>x.startsWith(filter)),[filter+':press']);
  const auth=f.refreshes();
  assert.equal(auth.length,3);
  assert.ok(auth.every(r=>r.reason==='process_console_menu_epoch_changed'&&r.effect_possible===false));
  assert.equal(f.operation.deadline,60000);
});

test('D60 the console grid right click refused three times before the gesture refreshes too',async()=>{
  const f=fixture({refuseTid:grid,refusals:3});
  await f.driver.prepare();
  assert.equal(f.stats().refused,3);
  assert.equal(f.log.filter(x=>x===grid+':right_click').length,1);
  assert.equal(f.refreshes().length,3);
});

test('D60 menu gesture refresh stops at eight bound attempts with the exact no-effect refusal',async()=>{
  const f=fixture({refusals:1000,deadline:600000});
  await assert.rejects(f.driver.prepare(),e=>e.receipt?.error?.code==='UI_EPOCH_CHANGED'&&e.receipt.effect_possible===false
    &&e.receipt.status==='NOT_APPLIED');
  assert.equal(f.stats().refused,8);
  assert.equal(f.refreshes().length,7);
});

test('D60 a refusal after the gesture or with a possible effect is not refreshed',async()=>{
  const f=fixture({refusals:1,form:'effect'});
  await assert.rejects(f.driver.prepare());
  assert.equal(f.stats().refused,1);assert.equal(f.refreshes().length,0);
});

test('D60 a refusal after the precondition checks is not refreshed',async()=>{
  const f=fixture({refusals:1,form:'after_checks'});
  await assert.rejects(f.driver.prepare());
  assert.equal(f.refreshes().length,0);
});
