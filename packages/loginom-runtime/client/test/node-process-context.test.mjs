import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readNodeProcesses} from '../lib/node-process-context.mjs';
import {captureExecutionBaseline,identifyNewExecution,verifyFailedExecution} from '../lib/node-execution-evidence.mjs';
import {nativeErrorText} from '../lib/node-failure.mjs';
import {loginomFeedMetadata} from '../lib/user-results.mjs';
import {withLoginomMetadata} from '../lib/loginom-feed-metadata.mjs';
import {createRedactor} from '../lib/redact.mjs';

function fixture(prefix='ConsoleForm') {
  const base=prefix+';ProgressForm;',elements=new Map();
  const el=(tid,attrs={})=>{
    const e={attrs:{'data-tid':tid,...attrs},children:[],hidden:false,textContent:'',
      getAttribute(k){return this.attrs[k]??null},
      getBoundingClientRect(){return {width:this.hidden?0:100,height:this.hidden?0:20}},
      querySelectorAll(selector){return this.children.filter(c=>selector==='table.x-grid-item'?c.tag==='table'
        :selector==='td[data-tid]'?c.tag==='td':selector==='.x-tree-expander'?c.tag==='expander':false)}};
    e.classList={contains:c=>(e.attrs.class??'').split(' ').includes(c)};elements.set(tid,e);return e;
  };
  const left=el(base+'trpProgress;treepanel;tree'),right=el(base+'trpProgress;grd;tbl');left.id='left';right.id='right';
  const panel=el(prefix);panel.contains=e=>e===left||e===right;
  const menu=el('mnContextMenu;mniShowCompletedProcesses',{class:'x-menu-item-checked'});
  const model=(id,record)=>({isModel:true,internalId:record,childNodes:[],data:{id,loaded:true,loading:false,expanded:true,Status:3,ErrorDetails:'',text:'Node'}});
  const root=model('root',100),group=model('1',101),child=model('1.1',102);root.childNodes=[group];group.childNodes=[child];
  const store={$className:'Ext.data.TreeStore',getRoot:()=>root,isLoading:()=>false};
  const views={left:{el:{dom:left},getStore:()=>store},right:{el:{dom:right},getStore:()=>store}};
  const rows=[];
  for(const m of [group,child]) {
    const row=el('left-'+m.data.id,{'data-recordid':String(m.internalId),'data-boundview':'left',class:m===child?'x-grid-item-selected':''});row.tag='table';
    const r=el('right-'+m.data.id,{'data-recordid':String(m.internalId),'data-boundview':'right'});r.tag='table';
    const id=el(base+'colId_'+m.data.id);id.tag='td';id.textContent=m.data.id;
    const process=el(base+'colProcess_'+m.data.id);process.tag='td';
    const expander=el(base+'colProcess_'+m.data.id+';TreeExpander');expander.tag='expander';process.children=[expander];
    const progress=el(base+'colProgress_'+m.data.id,{class:'bg-progress-ptpsCompleted'});progress.tag='td';
    row.children=[id,process];r.children=[progress];left.children.push(row);right.children.push(r);rows.push({row,r,id,process,progress});
  }
  const masks=[];
  const context=vm.createContext({document:{querySelectorAll:q=>q==='.x-mask-msg,.bg-mask-message'?masks
    :elements.has(JSON.parse(q.slice(10,-1)))?[elements.get(JSON.parse(q.slice(10,-1)))]:[]},
    Ext:{getCmp:id=>views[id]},getComputedStyle:e=>({display:e.hidden?'none':'block',visibility:'visible'})});
  const nodes=[],workspace={getActiveTab:()=>({Controller:{FController:{FDiagram:{FNodes:{FCollection:nodes}}}}})};
  const main={Items:{Workspace:workspace}};context.bg={app:{Application:{FInstance:{FMainForm:main}}}};
  const page={evaluate:(fn,arg)=>{context.evaluateArg=arg;return structuredClone(vm.runInContext('('+fn.toString()+')(evaluateArg)',context));}};
  const node={verified:true,document_id:'doc',workflow_id:'flow',node_id:'node',surface:'graph'};
  return {nodes,main,page,node,readNode:async()=>({...node}),left,right,menu,root,group,child,store,views,rows,masks,el,panel,elements};
}
test('error-toast proof may read the bound hidden cache without rendered control claims',async()=>{
 const f=fixture();f.left.hidden=true;f.right.hidden=true;
 assert.equal((await readNodeProcesses(f.page,{},f.readNode)).reason,'console_not_ready');
 const proof=await readNodeProcesses(f.page,{},f.readNode,true);
 assert.equal(proof.verified,true);assert.ok(proof.processes.every(p=>p.rendered===false));
 f.views.right.getStore=()=>({});
 assert.equal((await readNodeProcesses(f.page,{},f.readNode,true)).reason,'console_store');
});
test('native process inventory binds both split grids and cached tree records',async()=>{
 const f=fixture(),r=await readNodeProcesses(f.page,{},f.readNode);
 assert.equal(r.verified,true);assert.equal(r.processes[1].process_id,'1.1');assert.equal(r.processes[1].selected,true);
 assert.equal(r.processes[0].expanded,true);assert.equal(r.execution_freshness_verified,false);
 assert.equal(r.processes.every(p=>p.rendered),true);
});
test('empty loaded history is a valid pre-launch baseline',async()=>{
 const f=fixture();f.root.childNodes=[];f.left.children=[];f.right.children=[];
 const r=await readNodeProcesses(f.page,{},f.readNode);assert.equal(r.verified,true);assert.deepEqual(r.processes,[]);
});
test('the v1 native error cannot expose a password spanning the old 1000-character read boundary',async()=>{
 const f=fixture(),password='fixture-boundary-value',prefix='native failure: '+'x'.repeat(974)+' ';
 const baseline=captureExecutionBaseline(await readNodeProcesses(f.page,{},f.readNode),f.node);
 const failed={isModel:true,internalId:103,childNodes:[],data:{id:'2',loaded:true,Status:42,
  ErrorDetails:prefix+password+'; diagnostic tail',ProgressBarCls:'bg-progress-ptpsError',CanCancelProcess:false}};
 f.root.childNodes.push(failed);
 const snapshot=await readNodeProcesses(f.page,{},f.readNode);
 const redactor=createRedactor([password]);
 const execution=verifyFailedExecution(identifyNewExecution(baseline,snapshot),snapshot,value=>nativeErrorText(value,redactor));
 const reply={structuredContent:{result_version:'user-v1',operation_id:'boundary',state:'settled',status:'FAILED',
   execution,error:execution.error},content:[]};
 const metadata=withLoginomMetadata(reply,{receipt:loginomFeedMetadata(reply,{tool:'dock_node_wait'})})._meta.loginom;
 assert.equal(metadata.v,1);
 assert.equal(metadata.error.message,(prefix+'[redacted]; diagnostic tail').slice(0,1000));
 assert.equal(metadata.error.attribution,'after_launch');
 assert.equal(metadata.error.node,undefined);
 assert.doesNotMatch(JSON.stringify(metadata),/fixture-/);
});
test('oversized console diagnostics preserve the verified terminal failure without publishing raw text',async()=>{
 const f=fixture(),baseline=captureExecutionBaseline(await readNodeProcesses(f.page,{},f.readNode),f.node);
 const raw='synthetic-detail-'.repeat(300);
 f.root.childNodes.push({isModel:true,internalId:103,childNodes:[],data:{id:'2',loaded:true,Status:42,
  ErrorDetails:raw,ProgressBarCls:'bg-progress-ptpsError',CanCancelProcess:false}});
 const snapshot=await readNodeProcesses(f.page,{},f.readNode);
 const execution=verifyFailedExecution(identifyNewExecution(baseline,snapshot),snapshot);
 assert.equal(execution.status,'failed');
 assert.equal(execution.error.code,'NODE_EXECUTION_FAILED');
 const reply={structuredContent:{result_version:'user-v1',operation_id:'oversized',state:'settled',status:'FAILED',
   execution,error:execution.error},content:[]};
 const {error}=withLoginomMetadata(reply,{receipt:loginomFeedMetadata(reply,{tool:'dock_node_wait'})})._meta.loginom;
 assert.equal(error.attribution,'after_launch');
 assert.equal(error.message,'[сообщение слишком длинное]');
 assert.equal(error.node,undefined);
 assert.doesNotMatch(JSON.stringify(snapshot),/synthetic-detail/);
});
for(const [name,mutate] of Object.entries({
 hidden_console:f=>f.left.hidden=true,loading_store:f=>f.store.isLoading=()=>true,
 foreign_grid:f=>f.views.right.getStore=()=>({}),foreign_dom:f=>f.views.left.el.dom={},
 unloaded_root:f=>f.root.data.loaded=false,missing_root_identity:f=>delete f.root.internalId,
 ambiguous_filter:f=>f.menu.attrs.class='x-menu-item-checked x-menu-item-unchecked',
 unloaded_process:f=>f.child.data.loading=true,duplicate_record:f=>f.child.internalId=f.group.internalId,
 duplicate_dom_record:f=>f.left.children.push(f.left.children[0]),
 foreign_parent:f=>f.child.data.id='2.1',cycle:f=>f.child.childNodes=[f.group],
 visible_mask:f=>f.masks.push(f.el('mask')),
}))test('process read refuses '+name,async()=>{const f=fixture();mutate(f);assert.equal((await readNodeProcesses(f.page,{},f.readNode)).verified,false);});
test('a completed cached record without its matching native progress cell is not rendered completion',async()=>{
 const f=fixture();f.rows[1].progress.attrs.class='bg-progress-ptpsActive';
 const r=await readNodeProcesses(f.page,{},f.readNode);assert.equal(r.verified,true);assert.equal(r.processes[1].rendered,false);
});
test('offscreen cached records remain inventory, not actionable process evidence',async()=>{
 const f=fixture();f.left.children.pop();f.right.children.pop();
 const r=await readNodeProcesses(f.page,{},f.readNode);assert.equal(r.processes.length,2);assert.equal(r.processes[1].rendered,false);
});
test('node identity drift during a process read invalidates all evidence',async()=>{
 const f=fixture();let calls=0;const r=await readNodeProcesses(f.page,{},async()=>({...f.node,node_id:++calls===1?'node':'other'}));
 assert.equal(r.reason,'node_context_changed');
});

test('process status distinguishes running, cancellation and errors without guessed numeric enum values',async()=>{
 const states={ptpsNotStarted:'not_started',ptpsProcessing:'running',ptpsNotResponding:'not_responding',
  ptpsCompleted:'completed',ptpsExplicitCanceled:'cancelled',ptpsError:'failed',ptpsParentCanceled:'parent_cancelled',ptpsParentError:'parent_failed'};
 for(const [key,state] of Object.entries(states)) {
  const f=fixture(),terminal=['completed','cancelled','failed','parent_cancelled','parent_failed'].includes(state);
  Object.assign(f.child.data,{Status:state==='completed'?3:42,ProgressBarCls:'bg-progress-'+key+(state==='running'?' bg-progress-progresscolumn-animate':''),CanCancelProcess:!terminal&&state!=='not_started'});
  const r=await readNodeProcesses(f.page,{},f.readNode),actual=r.processes[1].progress_state;
  assert.deepEqual(actual,{verified:true,state,terminal,can_cancel:f.child.data.CanCancelProcess,source:'native_progress_record'});
 }
});
test('unrecognised, contradictory or incomplete process status never grants cancellation',async()=>{
 for(const mutate of [d=>delete d.CanCancelProcess,d=>d.ProgressBarCls='bg-progress-ptpsFuture',
  d=>d.ProgressBarCls+=' bg-progress-ptpsProcessing',d=>d.Status=42,d=>d.CanCancelProcess=true]) {
  const f=fixture();Object.assign(f.child.data,{Status:3,ProgressBarCls:'bg-progress-ptpsCompleted',CanCancelProcess:false});mutate(f.child.data);
  const r=await readNodeProcesses(f.page,{},f.readNode);assert.equal(r.verified,true);assert.deepEqual(r.processes[1].progress_state,{verified:false});
 }
});

 test('process ownership uses the unique cached model identity without dereferencing proxies',async()=>{
 const f=fixture(),model=new Proxy({},{get(){throw new Error('proxy must not be dereferenced')}});
 f.nodes.push({FGuid:'node',data:model});f.child.data.ModelNode=model;
 const r=await readNodeProcesses(f.page,{},f.readNode);
 assert.deepEqual(r.processes[1].owner,{verified:true,node_id:'node',source:'native_process_model_identity'});
 assert.equal(r.processes[0].owner,undefined);
 });
test('current-output inspection reads native activity behind a hidden console without granting controls',async()=>{
 const f=fixture(),model={};f.nodes.push({FGuid:'node',data:model,FStatus:1,FRunning:true,FLocked:true});
 f.child.data.ModelNode=model;f.left.hidden=true;f.right.hidden=true;
 const r=await readNodeProcesses(f.page,{},f.readNode,false,true);
 assert.equal(r.verified,true);assert.deepEqual(r.native_state,{active:true,running:true,locked:true});
 // Loginom does not update the list behind a hidden console, so the read says which of the two it is.
 assert.equal(r.console_visible,false);f.left.hidden=f.right.hidden=false;
 assert.equal((await readNodeProcesses(f.page,{},f.readNode,false,true)).console_visible,true);
 assert.equal(r.processes[1].rendered,false);assert.equal(r.execution_freshness_verified,false);
});
 for(const [name,mutate] of Object.entries({
 lookalike:f=>f.child.data.ModelNode={},
 foreign:f=>f.nodes[0].FGuid='foreign',
 duplicate_guid:f=>f.nodes.push({FGuid:'node',data:{}}),
 shared_model:f=>f.nodes.push({FGuid:'other',data:f.nodes[0].data}),
 wizard:f=>f.node.surface='wizard',
 }))test('process ownership is withheld for '+name,async()=>{
 const f=fixture(),model={};f.nodes.push({FGuid:'node',data:model});f.child.data.ModelNode=model;mutate(f);
 const r=await readNodeProcesses(f.page,{},f.readNode);assert.equal(r.verified,true);
 assert.equal(r.processes[1].owner,undefined);
 });

for(const prefix of ['ConsoleForm','MF;ConsoleForm'])test('native inventory retains exact '+prefix+' owner and refuses another panel',async()=>{
 const f=fixture(prefix);assert.equal((await readNodeProcesses(f.page,{},f.readNode)).verified,true);
 assert.equal((await readNodeProcesses(f.page,{},f.readNode)).processes[1].process_tid,prefix+';ProgressForm;colProcess_1.1');
 f.el(prefix==='ConsoleForm'?'MF;ConsoleForm':'ConsoleForm');
 assert.equal((await readNodeProcesses(f.page,{},f.readNode)).reason,'console_panel');
});

test('buffered split-grid cells may be rendered before their expander is annotated',async()=>{
 const f=fixture();f.rows[0].process.children=[];
 const r=await readNodeProcesses(f.page,{},f.readNode),group=r.processes[0];
 assert.equal(r.verified,true);assert.equal(group.rendered,true);assert.equal(group.children_loaded,true);
 assert.equal(group.process_tid,'ConsoleForm;ProgressForm;colProcess_1');
 assert.equal(group.expander_tid,null);assert.equal(group.expanded,null);
});

test('existing-output mask is temporary and never admits the hidden process cache',async()=>{
 const f=fixture(),model={};f.nodes.push({FGuid:'node',data:model,FStatus:1,FRunning:true,FLocked:true});
 f.child.data.ModelNode=model;f.left.hidden=true;f.right.hidden=true;
 const mask=f.el('mask');f.masks.push(mask);
 const blocked=await readNodeProcesses(f.page,{},f.readNode,false,true);
 assert.equal(blocked.verified,false);assert.equal(blocked.reason,'console_not_ready');assert.equal(blocked.processes,undefined);
 f.masks.length=0;assert.equal((await readNodeProcesses(f.page,{},f.readNode,false,true)).verified,true);
});
// D52 (series 10, scenario A13): Loginom's buffered split grid kept a duplicated
// painted record after a scroll. The read still refuses every row and execution
// claim, but keeps the cached filter state and history for a pre-launch refresh.
test('a duplicated painted record refuses evidence but keeps the cached filter and history',async()=>{
 const f=fixture();f.left.children.push(f.left.children[0]);
 const r=await readNodeProcesses(f.page,{},f.readNode);
 assert.equal(r.verified,false);assert.equal(r.reason,'duplicate_rendered_record');
 assert.equal(r.processes,undefined);assert.equal(r.show_completed,true);
 assert.deepEqual(r.native_history.map(({progress_state,...row})=>row),[{process_id:'1',parent_id:null,caption:'Node',state:'completed',error:false},
  {process_id:'1.1',parent_id:'1',caption:'Node',state:'completed',error:false}]);
 // A cancelled group is known as finished by this state alone, and only a finished one may leave a full list.
 assert.ok(r.native_history.every(row=>typeof row.progress_state?.verified==='boolean'));
 f.child.data.id='2.1';
 const broken=await readNodeProcesses(f.page,{},f.readNode);
 assert.equal(broken.reason,'duplicate_rendered_record');assert.equal(broken.native_history,undefined);
});

// The own code of Loginom 7.4.2: hiding the console drops its subscription; showing it subscribes and queues a reading of the whole list,
// and so does each report of a calculation under way and the filter of completed processes.
function processForm(f){
 const lock=Symbol('MethodLock_DoProgressUpdate'),listeners=[],begins=[];
 const form={FTreeStore:f.store,FProgressTrackerCookie:null,FShowCompletedProcesses:true,FRefreshGrid:true,[lock]:{FQueue:{IsEmpty:true}}};
 Object.assign(f.store,{updating:0,addListener:(event,fn)=>{(event==='beginupdate'?begins:listeners).push(fn);}});
 f.panel.id='panel';f.views.panel={Controller:{FProgressForm:form}};
 return {form,listeners,main:f.main,read:async()=>(await readNodeProcesses(f.page,{},f.readNode)).list_current,
  hide(){form.FProgressTrackerCookie=null;},show(){form[lock].FQueue.IsEmpty=false;},subscribe(){form.FProgressTrackerCookie={};},
  begin(){form[lock].FQueue.IsEmpty=false;f.store.updating=1;form.FRefreshGrid=false;f.root.childNodes.forEach(n=>{n.data.Deleted=true;});begins.forEach(fn=>fn());},
  end({failed=false}={}){if(!failed)f.root.childNodes.forEach(n=>{n.data.Deleted=false;});f.store.updating=0;listeners.forEach(fn=>fn());},rest(){form[lock].FQueue.IsEmpty=true;}};
}
test('a process read says whether the console has read its list anew since it was opened',async()=>{
 const f=fixture();assert.equal((await readNodeProcesses(f.page,{},f.readNode)).list_current,undefined,'another version of the client says nothing');
 const c=processForm(f);
 assert.equal(await c.read(),false,'not subscribed');
 c.show();assert.equal(await c.read(),false,'opened, not subscribed yet');
 c.subscribe();assert.equal(await c.read(),false,'subscribed, the reading waits in the queue');
 c.begin();assert.equal(await c.read(),false,'the list is being read');
 c.end();c.rest();assert.equal(await c.read(),true);
 c.hide();assert.equal(await c.read(),false,'closed');
 c.show();c.subscribe();assert.equal(await c.read(),false,'opened again: the reading before the closing does not count');
 c.form.FTreeStore={};assert.equal(await c.read(),undefined,'the list of another form');
});
test('one whole reading since the opening is enough though a calculation under way keeps the list being read',async()=>{
 const f=fixture(),c=processForm(f);assert.equal(await c.read(),false);
 c.show();c.subscribe();c.begin();assert.equal(await c.read(),false);
 c.end();c.begin();assert.equal(await c.read(),true,'the second reading is under way, the first has ended');
 assert.equal(c.listeners.length,1,'the client is listened to once per page');
});
test('a reading that failed half way or was made with the other filter does not count',async()=>{
 const f=fixture(),c=processForm(f);await c.read();
 c.show();c.subscribe();c.begin();c.end({failed:true});c.rest();assert.equal(await c.read(),false,'the connection broke off');
 c.form.FShowCompletedProcesses=false;c.begin();c.end();c.rest();assert.equal(await c.read(),false,'only the running ones were asked for');
 c.form.FShowCompletedProcesses=true;c.begin();c.end();assert.equal(await c.read(),true);
});
test('a reading that began before the console was closed does not count for its next opening',async()=>{
 const f=fixture(),c=processForm(f);await c.read();
 c.show();c.subscribe();c.begin();c.hide();c.show();c.subscribe();c.end();assert.equal(await c.read(),false);
 c.begin();c.end();assert.equal(await c.read(),true);
});
// A person had opened the console before: the first look of the runtime falls into the reading that its own opening has begun.
test('a reading under way at the very first look counts once it has ended',async()=>{
 const f=fixture(),c=processForm(f);c.show();c.subscribe();c.begin();assert.equal(await c.read(),false);
 c.end();c.rest();assert.equal(await c.read(),true);
});
// The rows it knew had lost their marks by then, the new ones had not come: nothing in the list shows the break.
for(const lost of ['reconnecting','disconnected'])test('a reading broken off by the connection does not count, also after the connection is back: '+lost,async()=>{
 const f=fixture(),c=processForm(f);await c.read();
 c.show();c.subscribe();c.begin();Object.assign(c.main,lost==='reconnecting'?{FReconnecting:true}:{FMapTree:{FServerConnection:{Connected:false}}});c.end();c.rest();
 assert.equal(await c.read(),false);
 Object.assign(c.main,{FReconnecting:false,FMapTree:{FServerConnection:{Connected:true}}});assert.equal(await c.read(),false,'nothing was read since');
 c.begin();c.end();assert.equal(await c.read(),true);
});
// It subscribes before it is shown and reads nothing: no report has come, and the filter of completed processes is off in each new session.
test('the first console of a session has no list until its filter is pressed',async()=>{
 const f=fixture(),c=processForm(f);c.form.FShowCompletedProcesses=false;delete c.form.FRefreshGrid;c.subscribe();
 f.menu.attrs.class='x-menu-item-unchecked';assert.equal(await c.read(),false);
 f.menu.attrs.class='x-menu-item-checked';assert.equal(await c.read(),false,'pressed, not read');
 c.form.FShowCompletedProcesses=true;c.begin();c.end();c.rest();assert.equal(await c.read(),true);
});
