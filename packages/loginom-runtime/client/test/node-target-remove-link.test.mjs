import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createNodeTargetBrowserAdapter,ownedLinkPoint} from '../lib/node-target-browser.mjs';
import {verifyNodeTargetEffect} from '../lib/node-target.mjs';

function fixture({budget=180000,bend=true,duplicate=false,wrongSelection=false,contextLost=false,inputPort=0,outputPort=0,bindingsFault=null,selectionChange=null,selectionGuidChanged=false,service=false,selectionMasks=0,maskSelectionChanged=false,miss=null,toolbarHidden=false,bars=[toolbarHidden?'hidden':'visible'],flapping=false,lostYes=false,box='msgbox',text='Удалить выделенную связь?'}={}) {
  const start=Date.now();let clock=start,clicked=0,deleted=0,contextChecks=0,masked=0,hitTests=0,reveals=0;const commands=[];
  const request={document_id:'doc',workflow_ref:{workflow_id:'wf',prefix:'MF;TF-1'}};
  const edge={source:'source',output:0,target:'target',input:0};
  const graph={complete:true,document_id:'doc',workflow_ref:request.workflow_ref,dom_epoch:1,interaction_ready:true,
    nodes:['source','target'].map(id=>({ref:{document_id:'doc',workflow_id:'wf',node_id:id},label:id,dom_epoch:1,...(miss?{position:{x:64,y:64}}:{})})),links:[edge],foreign_links:[]};
  const tid=service?'MF;TF-1;Graph;source|Output_Connection-0|target|Input_Connection-0':'MF;TF-1;Graph;source|Output_Data-'+outputPort+'|target|Input_Data-'+inputPort;
  if(service){
    Object.assign(edge,{tid,output:'connection:0',input:'connection:0'});
    graph.links=[];graph.foreign_links=[tid];graph.rest_connection_links=[edge];
    graph.nodes[0].type='bg-vendor-icon-restclientconnection';graph.nodes[0].other_ports=['Output_Connection-0'];
    graph.nodes[1].type='integration.rest_request';graph.nodes[1].other_ports=['Input_Connection-0'];
  }
  // Loginom redraws the toolbar while the selected link is being checked: its button hides in the overflow, returns or goes dead.
  const redrawn=()=>{if(flapping)bars.push(bars[0]==='visible'?'hidden':'visible');if(bars.length>1)bars.shift();};
  const page={
    evaluate:async(fn,arg)=>{
      if(fn.toString().includes('FLinks.FCollection')){if(clicked)redrawn();return (graph.rest_connection_links??graph.links).map(e=>[selectionGuidChanged&&clicked?'changed':e.guid??'link',e.source,'source-port',e.target,'target-port']);}
      if(arg?.types){
        if(clicked&&!deleted&&selectionMasks>0){selectionMasks--;masked++;throw Error('Graph is blocked');}
        const result=structuredClone(graph);
        if(arg.read_bindings){
          result.native_bindings=[{node_id:'source',label:'source',inputs:[],outputs:[outputPort]},{node_id:'target',label:'target',inputs:[inputPort],outputs:[]}];
          if(bindingsFault==='missing')result.native_bindings.pop();
          if(bindingsFault==='port')result.native_bindings[1].inputs=[];
          if(bindingsFault==='graph')result.nodes[0].label='changed';
        }
        return result;
      }
      if(arg?.epoch){contextChecks++;if(contextLost&&clicked)throw Error('Node target document/workflow/DOM epoch changed');return;}
      if(typeof arg==='string' && ['source','target'].includes(arg))return 'MF;TF-1;Graph;'+arg;
      if(arg===tid)return !(maskSelectionChanged&&masked>0);
      if(arg===undefined && fn.toString().includes('getSelectionCells'))return [{edge:true,tid:wrongSelection?'another-link':tid}];
      throw Error('Unexpected evaluate: '+fn);
    },
    locator:selector=>({
      locator:child=>page.locator(child),
      count:async()=>selector.includes(';Graph;source|')&&!selector.includes(tid)?0:selector.includes('TargetBend')&&duplicate?2:1,
      isVisible:async()=>selector.includes('TargetBend')?bend:selector.includes('btnRemoveSelected')?bars[0]!=='hidden':true,
      isEnabled:async()=>!(selector.includes('btnRemoveSelected')&&bars[0]==='dead'),
      evaluate:async()=>{
        // Native canvas viewport for link navigation: both ports already fit.
        if(selector.includes(';ModelForm;cmpDiagram')){reveals++;return {x:324,y:100,width:950,height:694,viewportWidth:1280,viewportHeight:800,scale:1,
          translate:{x:0,y:0},scroll:{x:0,y:0},node_bounds:{x:400,y:200,width:100,height:100}};}
        if(selector.includes(tid)&&!selector.includes('TargetBend')&&miss&&(++hitTests===1||miss==='always'))
          return {covered_by:['Отбор','Итог']};
        return {x:100,y:100};
      },
      waitFor:async()=>{},
      textContent:async()=>text,getAttribute:async k=>k==='data-tid'?box+';cnt;cnt;cmp':null,
      press:async key=>{commands.push(selector.includes(';ModelForm;cmpDiagram')?'diagram:'+key:'other:'+key);},
      click:async()=>{if(selector.includes('btnRemoveSelected'))commands.push('toolbar');if(selector.includes(box+';tlb;yes')){if(lostYes)throw Error('Yes reply lost');deleted++;graph.links=[];if(service){graph.foreign_links=[];graph.rest_connection_links=[];}}},
    }),
    mouse:{click:async()=>{clicked++;selectionChange?.(graph);},move:async()=>{}},
    waitForTimeout:async ms=>{clock+=ms;if(bars[0]==='dead')redrawn();},
  };
  class Clock extends Date {static now(){return clock;}}
  const adapter=createNodeTargetBrowserAdapter({origin:'http://example.test',build:'7.4.2',execute:code=>vm.runInNewContext('('+code+')',{Date:Clock})(page)});
  return {adapter,request,edge,graph,page,start,deadline:start+budget,stats:()=>({clicked,deleted,contextChecks,masked,reveals,commands,elapsed:clock-start})};
}
async function run(options) {
  const f=fixture(options);const before=await f.adapter.observe(f.request,f.deadline);
  const effect={id:'remove',kind:'remove_link',parameters:{edge:f.edge},before};
  return {...f,effect,receipt:await f.adapter.mutate(effect,f.deadline)};
}
for(const budget of [2000,180000])test('missing selection returns an ambiguous receipt before transport deadline: '+budget,async()=>{
  const f=await run({budget,bend:false});
  assert.equal(f.receipt.status,'AMBIGUOUS');assert.equal(f.receipt.effect_possible,true);assert.equal(f.receipt.cleanup_complete,true);
  assert.match(f.receipt.error,/Readiness timeout: owned_link_selection_visible/);
  assert.equal(f.stats().elapsed,Math.min(15000,budget-1000));
  assert.equal(f.stats().clicked,1);assert.equal(f.stats().deleted,0);assert.ok(f.stats().contextChecks>1);
  const recovered=await f.adapter.reconcile(f.effect,f.graph,f.deadline);
  assert.equal(recovered.verified,true);assert.equal(recovered.cleanup_complete,true);
  assert.equal(verifyNodeTargetEffect(f.effect,f.graph),null,'a completed ambiguous receipt is not deletion proof');
  assert.equal(f.stats().clicked,1,'reconciliation must not replay the click');
});
test('insufficient selection budget refuses the primitive before its click',async()=>{
  const f=await run({budget:1000});assert.equal(f.receipt.status,'NOT_APPLIED');assert.equal(f.receipt.effect_possible,false);
  assert.equal(f.stats().clicked,0);assert.equal(f.stats().deleted,0);
});
test('selection wait detects a changed prepared context',async()=>{
  const f=await run({bend:false,contextLost:true});assert.equal(f.receipt.status,'AMBIGUOUS');
  assert.match(f.receipt.error,/document\/workflow\/DOM epoch changed/);assert.equal(f.stats().deleted,0);assert.equal(f.stats().elapsed,0);
});
test('duplicate bend identity cannot authorize deletion',async()=>{
  const f=await run({duplicate:true});assert.equal(f.receipt.status,'AMBIGUOUS');assert.equal(f.stats().deleted,0);
});
test('visible bend cannot authorize deleting another selected object',async()=>{
  const f=await run({wrongSelection:true});assert.equal(f.receipt.status,'AMBIGUOUS');
  assert.match(f.receipt.error,/selection includes another object/);assert.equal(f.stats().deleted,0);
});
test('unique selected owned link deletes once and passes full graph verification',async()=>{
  const f=await run({});assert.equal(f.receipt.status,'SUCCEEDED');assert.equal(f.receipt.cleanup_complete,true);
  assert.equal(f.stats().clicked,1);assert.equal(f.stats().deleted,1);assert.ok(verifyNodeTargetEffect(f.effect,f.graph));
});
// Live Mac lab: a drag-scroll probe left the replaced link off the view.
test('a link out of view is revealed once, then deleted with one click',async()=>{
  const f=await run({miss:'once'});assert.equal(f.receipt.status,'SUCCEEDED',f.receipt.error);
  assert.ok(f.stats().reveals>0);assert.equal(f.stats().clicked,1);assert.equal(f.stats().deleted,1);assert.ok(verifyNodeTargetEffect(f.effect,f.graph));
});
test('a link that stays unreachable after navigation is refused before any click',async()=>{
  const f=await run({miss:'always'});assert.equal(f.receipt.status,'NOT_APPLIED',f.receipt.error);assert.equal(f.receipt.effect_possible,false);
  assert.match(f.receipt.error,/no reachable curve point.*lies under «Отбор», «Итог».*target\.position.*NEW operation_id/);assert.ok(f.stats().reveals>0);assert.equal(f.stats().clicked,0);assert.equal(f.stats().deleted,0);
});
test('D31 native removal resolves the typed service edge rather than tabular port 0',async()=>{
  const f=await run({service:true});assert.equal(f.receipt.status,'SUCCEEDED',f.receipt.error);
  assert.equal(f.stats().clicked,1);assert.equal(f.stats().deleted,1);assert.ok(verifyNodeTargetEffect(f.effect,f.graph));
});
for(const fault of ['wrongSelection','selectionGuidChanged'])test('D31 service deletion preserves '+fault+' guard',async()=>{
  const f=await run({service:true,[fault]:true});assert.equal(f.receipt.status,'AMBIGUOUS');assert.equal(f.stats().deleted,0);
});

test('D19 removal resolves logical input 0 to the rendered REST Input_Data-2',async()=>{
  const f=await run({inputPort:2});assert.equal(f.receipt.status,'SUCCEEDED',f.receipt.error);
  assert.equal(f.stats().deleted,1);assert.ok(verifyNodeTargetEffect(f.effect,f.graph));
});
test('removal resolves both source and target native indexes from the same owned graph',async()=>{
  const f=await run({inputPort:2,outputPort:3});assert.equal(f.receipt.status,'SUCCEEDED',f.receipt.error);
  assert.equal(f.stats().clicked,1);assert.equal(f.stats().deleted,1);
});
for(const bindingsFault of ['missing','port','graph'])test('removal refuses '+bindingsFault+' native binding before a click',async()=>{
  const f=await run({inputPort:2,bindingsFault});assert.equal(f.receipt.status,'NOT_APPLIED');
  assert.equal(f.receipt.effect_possible,false);assert.equal(f.stats().clicked,0);assert.equal(f.stats().deleted,0);
});

test('owned link selection may redraw node DOM without changing the graph',async()=>{
  const f=await run({inputPort:2,selectionChange:g=>{for(const n of g.nodes)n.dom_epoch++;}});
  assert.equal(f.receipt.status,'SUCCEEDED',f.receipt.error);assert.equal(f.stats().deleted,1);
  assert.ok(verifyNodeTargetEffect(f.effect,f.graph));
});
for(const [name,change] of Object.entries({
  document:g=>{g.document_id='other';},
  workflow:g=>{g.workflow_ref.workflow_id='other';},
  graph_epoch:g=>{g.dom_epoch++;},
  node_identity:g=>{g.nodes[0].ref.node_id='other';},
  node_label:g=>{g.nodes[0].label='other';},
  node_added:g=>{g.nodes.push(structuredClone(g.nodes[0]));},
  link_identity:g=>{g.links[0].guid='other';},
  link_source:g=>{g.links[0].source='other';},
  link_output:g=>{g.links[0].output++;},
  link_target:g=>{g.links[0].target='other';},
  link_input:g=>{g.links[0].input++;},
  link_added:g=>{g.links.push({...g.links[0]});},
  foreign_link:g=>{g.foreign_links.push({...g.links[0]});},
}))test('selection redraw cannot hide a changed '+name,async()=>{
  const f=await run({selectionChange:g=>{for(const n of g.nodes)n.dom_epoch++;change(g);}});
  assert.equal(f.receipt.status,'AMBIGUOUS');assert.equal(f.receipt.effect_possible,true);
  assert.equal(f.stats().clicked,1);assert.equal(f.stats().deleted,0);
});

test('same endpoints cannot hide a changed native link GUID after selection',async()=>{
  const f=await run({selectionGuidChanged:true,selectionChange:g=>{for(const n of g.nodes)n.dom_epoch++;}});
  assert.equal(f.receipt.status,'AMBIGUOUS');assert.match(f.receipt.error,/graph changed before deletion/);
  assert.equal(f.stats().deleted,0);
});

for(const selectionMasks of [1,3])test('D45 waits through the selected-link loading mask without replay: '+selectionMasks,async()=>{
 const f=await run({selectionMasks});
 assert.equal(f.receipt.status,'SUCCEEDED',f.receipt.error);assert.equal(f.stats().clicked,1);assert.equal(f.stats().deleted,1);
 assert.equal(f.stats().masked,selectionMasks);assert.ok(verifyNodeTargetEffect(f.effect,f.graph));
});
for(const fault of ['maskSelectionChanged','selectionGuidChanged'])test('D45 mask wait retains fresh '+fault+' refusal',async()=>{
 const f=await run({selectionMasks:2,[fault]:true});
 assert.equal(f.receipt.status,'AMBIGUOUS');assert.equal(f.stats().clicked,1);assert.equal(f.stats().deleted,0);
});
test('D45 persistent selected-link mask retains ambiguity under the original deadline',async()=>{
 const f=await run({budget:2000,selectionMasks:1000});
 assert.equal(f.receipt.status,'AMBIGUOUS');assert.equal(f.stats().clicked,1);assert.equal(f.stats().deleted,0);
 assert.ok(f.stats().elapsed<=1000);assert.ok(f.stats().masked>1);assert.equal(f.receipt.cleanup_complete,true);
});
// 2.5: in a 1024x633 window the graph toolbar moves its delete button into the overflow menu. As for a node,
// the hidden owned command is the focused diagram's Delete key; the exact link confirmation stays required.
test('a selected link is deleted with Delete when the toolbar button is hidden in its overflow',async()=>{
  const f=await run({toolbarHidden:true});
  assert.equal(f.receipt.status,'SUCCEEDED',f.receipt.error);assert.equal(f.receipt.cleanup_complete,true);
  assert.deepEqual(f.stats().commands,['diagram:Delete']);
  assert.equal(f.stats().clicked,1);assert.equal(f.stats().deleted,1);assert.ok(verifyNodeTargetEffect(f.effect,f.graph));
});
test('a visible toolbar button still deletes the selected link with one click',async()=>{
  const f=await run({});assert.equal(f.receipt.status,'SUCCEEDED',f.receipt.error);assert.deepEqual(f.stats().commands,['toolbar']);
});
// Live 28.12: the new node was selected, the link that Loginom drew to it was selected next, and the toolbar was still being redrawn.
// Only the way to give the command had changed, nothing had been pressed, and the step stopped with an unknown outcome.
for(const [bars,pressed] of [[['visible','hidden'],'diagram:Delete'],[['hidden','visible'],'toolbar'],[['visible','dead','visible'],'toolbar']])
test('a toolbar redrawn after the selection only changes how the link is deleted: '+bars.join(' → '),async()=>{
  const f=await run({bars});
  assert.equal(f.receipt.status,'SUCCEEDED',f.receipt.error);assert.equal(f.receipt.cleanup_complete,true);assert.equal(f.receipt.deletion_unconfirmed,undefined);
  assert.deepEqual(f.stats().commands,[pressed]);assert.equal(f.stats().clicked,1);assert.equal(f.stats().deleted,1);assert.ok(verifyNodeTargetEffect(f.effect,f.graph));
});
test('a toolbar that never comes to rest gets no command, and the receipt says that the deletion was not confirmed',async()=>{
  const f=await run({flapping:true});
  assert.equal(f.receipt.status,'AMBIGUOUS');assert.equal(f.receipt.cleanup_complete,true);assert.equal(f.receipt.deletion_unconfirmed,true);
  assert.match(f.receipt.error,/^Owned link selection or graph changed before deletion: the delete command changed \((?:toolbar → delete_key|delete_key → toolbar)\)$/);
  assert.deepEqual(f.stats().commands,[]);assert.equal(f.stats().clicked,1);assert.equal(f.stats().deleted,0);
});
test('a removal is marked as not confirmed from its selection until the answer Yes',async()=>{
  const marked=async options=>{const {receipt}=await run(options);return [receipt.status,receipt.deletion_unconfirmed];};
  assert.deepEqual(await marked({budget:1000}),['NOT_APPLIED',undefined]);
  assert.deepEqual(await marked({bend:false}),['AMBIGUOUS',true]);
  assert.deepEqual(await marked({text:'Удалить выделенные связи?'}),['AMBIGUOUS',true]);
  assert.deepEqual(await marked({lostYes:true}),['AMBIGUOUS',undefined]);
});

// D3a (verify-run, 1 of 2): the refusal named none of its four conditions, so the live case stayed unexplained.
for(const [options,reason] of [
 [{selectionMasks:1,maskSelectionChanged:true},/the owned link is no longer the single selection$/],
 [{selectionGuidChanged:true},/: native link identities changed$/],
 [{selectionChange:g=>{g.nodes[0].label='other';}},/: the observed graph changed$/],
])test('D3a the refusal names its failed condition: '+reason.source,async()=>{
 const f=await run(options);
 assert.equal(f.receipt.status,'AMBIGUOUS');assert.equal(f.stats().deleted,0);
 assert.match(f.receipt.error,/^Owned link selection or graph changed before deletion: /);assert.match(f.receipt.error,reason);
});

// D48b: the shared question box is numbered (msgbox-1) after Loginom's native error box took the plain tid.
test('D48b numbered msgbox-1 link deletion confirms with its own Yes',async()=>{
  const f=await run({box:'msgbox-1'});assert.equal(f.receipt.status,'SUCCEEDED',f.receipt.error);
  assert.equal(f.stats().deleted,1);assert.ok(verifyNodeTargetEffect(f.effect,f.graph));
});
test('D48b a numbered msgbox-1 box with another question is never answered Yes',async()=>{
  const f=await run({box:'msgbox-1',text:'Удалить выделенные связи?'});assert.equal(f.receipt.status,'AMBIGUOUS');assert.equal(f.stats().deleted,0);
});

// Run 12d: on a dense scheme all five measured points of the old link lay under other drawings, so it could not be replaced.
function curve(t,covers){
  const link={getAttribute:()=>'MF;TF-1;Graph;a|Output_Data-0|b|Input_Data-0',contains:()=>false,closest:()=>link,querySelectorAll:()=>[path]};
  const path={getTotalLength:()=>1000,getPointAtLength:l=>({x:l,y:0}),getScreenCTM:()=>({a:1,b:0})};
  link.contains=e=>e===path;const asked=[];
  const saved=[globalThis.document,globalThis.DOMPoint];
  globalThis.DOMPoint=class {constructor(x,y){this.x=x;this.y=y;}matrixTransform(){return {x:this.x+100,y:this.y+200};}};
  globalThis.document={elementFromPoint:(x,y)=>{asked.push([x,y]);return covers(x-100,y-200)??path;}};
  t.after(()=>{[globalThis.document,globalThis.DOMPoint]=saved;});
  return {point:ownedLinkPoint(link),asked,own:(x,y)=>covers(x-100,y-200)===undefined};
}
const drawing=name=>({closest:()=>({getAttribute:()=>'MF;TF-1;Graph;'+name})});
test('the middle of a free link is still the first choice',t=>{
  assert.deepEqual(curve(t,()=>undefined).point,{x:600,y:200});
});
test('a link is reached through a short free stretch of its curve',t=>{
  const f=curve(t,x=>x>730&&x<742?undefined:drawing('Итог;Label'));
  assert.ok(f.own(f.point.x,f.point.y),JSON.stringify(f.point));
});
test('a link whose line runs under a neighbour is reached at its own edge, never on the neighbour',t=>{
  const f=curve(t,(x,y)=>y>2?undefined:drawing('c|Output_Data-0|d|Input_Data-0'));
  assert.ok(f.own(f.point.x,f.point.y),JSON.stringify(f.point));
});
test('a fully covered link names what lies over it instead of a point',t=>{
  const f=curve(t,x=>drawing(x<500?'Отбор;Label;Label':'Итог'));
  assert.equal(f.point.x,undefined);assert.deepEqual([...f.point.covered_by].sort(),['Итог','Отбор']);
});
