import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {prepareNodeTarget,verifyNodeTargetEffect} from '../lib/node-target.mjs';
import {createNodeTargetBrowserAdapter,readGraph} from '../lib/node-target-browser.mjs';
import {NODE_TYPES} from '../lib/node-contracts.mjs';
function fixture({portIndex=0,xsdSourceNodeId}={}){
 class PackageTreeNode{};class WorkFlowTreeNode{};class ModelForm{};
 const request={document_id:'doc',workflow_ref:{workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'crumb',label:'Scenario'}]}};
 const element=tid=>({getAttribute:()=>tid,textContent:'Scenario',getBoundingClientRect:()=>({width:10,height:10}),classList:{contains:()=>true}});
 const tab=element(request.workflow_ref.tab_tid),root=element('MF;TF-1;ModelForm;cmpDiagram'),body=element('MF;TF-1;Graph;Calc'),portDom=element('MF;TF-1;Graph;Calc;Output_Data-0'),crumb=element('crumb'),labelDom=element('MF;TF-1;Graph;Calc;Label;Label');
 const alternatePortDom=element(null),inside=[];let duplicateShape=false,wrongHit=false;
 root.contains=e=>e===body||e===portDom||e===alternatePortDom||e===labelDom||inside.includes(e);root.querySelectorAll=()=>[body,portDom,labelDom,...inside].filter(e=>e.getAttribute('data-tid'));
 let port={FCell:{visible:true}};
 const node={FGuid:'n',FIconCls:'bg-vendor-icon-calcdata',FCell:{geometry:{x:10,y:10}},FPorts:[{FCollection:[port]}]};
 Object.assign(port,{FGuid:'port-guid',data:{},parent:node,FType:1,FSubType:1});port.FCell.parent=node.FCell;
 let portTid='MF;TF-1;Graph;Calc;Output_Data-'+portIndex,nodeTid='MF;TF-1;Graph;Calc';body.getAttribute=()=>nodeTid;labelDom.getAttribute=()=>nodeTid+';Label;Label';portDom.getAttribute=()=>portTid;
 node.FLabel={parent:node,FCell:{parent:node.FCell,visible:true},FRawValue:'Calc'};
 let bodyRendered=true,rendered=true,labelRendered=true,onPaint=()=>{},pausedPaint=false;
 const extraStates=new Map();
 const graph={container:root,getCellAt:()=>wrongHit?{}:port.FCell,view:{getState:cell=>extraStates.get(cell)??(cell===node.FCell?(bodyRendered?{shape:{node:body}}:null):cell===node.FLabel.FCell?(labelRendered?{text:{node:labelDom}}:null):cell===port.FCell&&rendered?{shape:{node:duplicateShape?alternatePortDom:portDom}}:null)}};
 const model=Object.assign(new ModelForm(),{FCreateDraggedNodeStarted:false,FDraggingOverGraph:false,FDiagram:{FmxGraph:graph,FNodes:{FCollection:[node]}}});
 const packageNode=new PackageTreeNode(),workflowNode=Object.assign(new WorkFlowTreeNode(),{ParentNode:packageNode});
 const activeNode={data:{node:workflowNode}};
 const app={Version:'7.4.2',PackageTreeNode,WorkFlowTreeNode,ModelForm,Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{Node:activeNode,FController:model}})}}}}}};
 const outside=[],windows=[];
 const nodeList=values=>Object.assign(Object.fromEntries(values.map((v,i)=>[i,v])),{length:values.length,[Symbol.iterator]:function*(){yield* values;}});
 const document={querySelectorAll:selector=>nodeList(selector.startsWith('[data-tid^=')?[crumb]:selector.startsWith('.x-window,')?windows:[tab,root,body,portDom,...inside,...outside,...(labelRendered?[labelDom]:[])].filter(e=>selector==='[data-tid='+JSON.stringify(e.getAttribute())+']'))};
 const preparation={id:'doc',document,receipts:new Map([['p',{phase:'verified',workflowId:'wf',packageNode,tab}]])};
 const context=vm.createContext({document,location:{origin:'http://loginom.test'},bg:{app},__loginomDockPreparationV1:preparation,getComputedStyle:()=>({visibility:'visible'}),setTimeout,clearTimeout,requestAnimationFrame:callback=>{if(pausedPaint)return;onPaint();callback(0);}});
 const page={evaluate:(fn,arg)=>vm.runInContext('('+fn.toString()+')('+JSON.stringify(arg)+')',context)};
 const adapter=createNodeTargetBrowserAdapter({origin:'http://loginom.test',build:'7.4.2',pinned:{},xsdSourceNodeId,execute:code=>vm.runInNewContext('('+code+')',{...context})(page)});
 const restLink=(tree=false,mixed=false,ports={})=>{
  const add=(id,icon,suffix)=>{
   const tid='MF;TF-1;Graph;'+id,n={FGuid:id,FIconCls:icon,FCell:{geometry:{x:1,y:1}},FPorts:[]};
   n.FLabel={parent:n,FCell:{parent:n.FCell,visible:false},FRawValue:'Arbitrary label'};
   const p={parent:n,FCell:{parent:n.FCell,visible:true}},dom=element(tid),pd=element(tid+';'+suffix);
   n.FPorts=[{FCollection:[p]}];model.FDiagram.FNodes.FCollection.push(n);inside.push(dom,pd);
   extraStates.set(n.FCell,{shape:{node:dom}});extraStates.set(p.FCell,{shape:{node:pd}});return {node:n,port:p,dom:pd};
  };
  const sourceSuffix=ports.output??(tree?'Output_DataTree-0':'Output_Connection-0');
  const targetSuffix=ports.input??(tree?(mixed?'Input_Data-0':'Input_DataTree-0'):'Input_Connection-0');
  const sourceId=ports.sourceId??'connection',targetId=ports.targetId??'rest';
  const source=add(sourceId,'bg-vendor-icon-restclientconnection',sourceSuffix),target=add(targetId,'bg-vendor-icon-restclient',targetSuffix);
  if(tree)for(const [index,p] of [source.port,target.port].entries())Object.assign(p,{FGuid:'tree-port-'+index,data:{},FType:index===0?1:0});
  const tid='MF;TF-1;Graph;'+[sourceId,sourceSuffix,targetId,targetSuffix].join('|');
  const dom=element(tid),edge={source:source.port.FCell,target:target.port.FCell};
  source.port.FCell.edges=[edge];inside.push(dom);extraStates.set(edge,{shape:{node:dom}});return {source,target,edge,tid,dom};
 };
 const addService=(tid=null)=>{
  const port={parent:node,FType:1,FSubType:10,FCell:{parent:node.FCell,visible:true}},dom=element(tid);
  node.FPorts[0].FCollection.push(port);inside.push(dom);extraStates.set(port.FCell,{shape:{node:dom}});
  return {port,dom,hide:()=>{port.FCell.visible=false;extraStates.set(port.FCell,{});},unrender:()=>extraStates.set(port.FCell,{}),render:()=>extraStates.set(port.FCell,{shape:{node:dom}})};
 };
 const reopened=(readOnly=false)=>{
  const connection={Connected:true,UserName:'worker',Session:{}};
  const form=app.Application.FInstance.FMainForm;
  form.FMapTree={FServerConnection:connection,PackageNodes:{Count:1}};
  Object.assign(packageNode,{PackageFileName:'user\\saved.lgp',ReadOnly:readOnly});
  const record=preparation.receipts.get('p');
  Object.assign(record,{openConnection:connection,openServerSession:connection.Session});
  const read=()=>readGraph(page,{request,types:NODE_TYPES,origin:'http://loginom.test',build:'7.4.2',
    reopened:{account:'worker',path:'/user/saved.lgp',read_only:readOnly}});
  return {form,connection,activeNode,workflowNode,packageNode,record,read,showWindow:()=>{
   const window=element('window');windows.push(window);return window;
  }};
 };
 const renameByHand=({alternate=false}={})=>{
  const suffix=portTid.slice(nodeTid.length);
  nodeTid='MF;TF-1;Graph;Renamed_Calculator';
  node.FLabel.FRawValue='Renamed Calculator';
  portTid=nodeTid+suffix;
  duplicateShape=alternate;
 };
 const refreshPortProxy=()=>{
  const collection=node.FPorts.find(group=>group.FCollection.includes(port)).FCollection;
  const index=collection.indexOf(port);
  port={...port,data:{...port.data}};
  collection[index]=port;
  return port;
 };
 const unverifiedSonn = () => {
  request.target = {kind:'existing', type:'datamining.sonn', ref:{document_id:'doc', workflow_id:'wf', node_id:'n'}};
  node.FIconCls = 'unknown-native-icon';
  node.GetData = () => {throw Error('Graph observation must not call GetData');};
  node.FLabel.FRawValue = 'Самоорганизующаяся сеть';
  for (const [suffix, index, direction] of [['Input_Data-0',0,0],['Output_Data-1',1,1]]) {
   const nativePort = addService(nodeTid + ';' + suffix).port;
   Object.assign(nativePort,{FGuid:suffix, data:{}, FType:direction, FSubType:1, FPortIndex:index});
  }
 };
 return {sonn,unverifiedSonn,refreshPortProxy,page,request,adapter,diagram:model.FDiagram,reopened,crumb,renameByHand,variable:()=>{portTid=portTid.replace('_Data-','_Var-');port.FSubType=3;},mislabeledShape:()=>{alternatePortDom.getAttribute=()=>nodeTid+';Output_Var-3';duplicateShape=true;},tree:()=>{portTid=portTid.replace('_Data-','_DataTree-');},rename:(suffix='Output_Data-'+portIndex,keys='R_Segment')=>{const factor=node.FIconCls===NODE_TYPES['research.factor_analysis'].icon_class,regression=node.FIconCls==='bg-vendor-icon-linregression',cross=node.FIconCls===NODE_TYPES['transform.cross_table'].icon_class,excel=node.FIconCls===NODE_TYPES['imports.excel'].icon_class;nodeTid='MF;TF-1;Graph;'+(excel?'%ExcelPath%':factor?'Фактор._анализ:_X_Y_Z':cross?'cols:_Category;__rows:_'+keys+';__cells:_Amount':regression?'Линрегрессия:_Y_X1_X2_X3':'Квантование:_X');node.FLabel.FRawValue=excel?'%ExcelPath%':factor?'Фактор. анализ: X Y Z':cross?'cols: Category; rows: '+keys.replaceAll('_',' ')+'; cells: Amount':regression?'Линрегрессия: Y X1 X2 X3':'Квантование: X';portTid=nodeTid+';'+suffix;duplicateShape=true;},hideBody:()=>{bodyRendered=false;},showBody:()=>{bodyRendered=true;},changeDocument:()=>{preparation.id='foreign';},restLink,addService,binding:()=>readGraph(page,{request,types:NODE_TYPES,origin:'http://loginom.test',build:'7.4.2',read_bindings:true}),outline:()=>{outside.push(element(portTid),element(labelDom.getAttribute()));},duplicatePort:()=>{const copy=element(portTid);inside.push(copy);return ()=>inside.splice(inside.indexOf(copy),1);},read:()=>adapter.observe(request,Date.now()+1000),input:()=>{portTid='MF;TF-1;Graph;Calc;Input_Data-0';port.FType=0;},alternateShape:()=>{duplicateShape=true;},wrongHit:(enabled=true)=>{wrongHit=enabled;},setPortSuffix:suffix=>{portTid=nodeTid+';'+suffix;},removeLink:link=>inside.splice(inside.indexOf(link.dom),1),losePortTid:()=>{portTid=null;},hide:()=>{rendered=false;},show:()=>{rendered=true;},paintWith:callback=>{onPaint=callback;},pausePaint:()=>{pausedPaint=true;},hideLabel:()=>{labelRendered=false;},port,node,labelDom};
}
for(const readOnly of [false,true])test('reopened graph reads native bindings and the quiet package, readOnly='+readOnly,async()=>{
 const state=fixture().reopened(readOnly);
 state.record.openDialogElement=state.showWindow();
 state.record.openDialog={hidden:true};
 const graph=await state.read();
 assert.equal(graph.complete,true);
 assert.equal(graph.interaction_ready,true);
 assert.equal(graph.nodes[0].ref.node_id,'n');
});

for(const [name,change] of [
 ['active tree node is a descendant',s=>{s.activeNode.data.node={ParentNode:s.workflowNode};}],
 ['native workflow is missing',s=>{s.activeNode.data.node=s.packageNode;}],
 ['connection is down',s=>{s.connection.Connected=false;}],
 ['native form is reconnecting',s=>{s.form.FReconnecting=true;}],
 ['connection object was replaced',s=>{s.form.FMapTree.FServerConnection={...s.connection};}],
 ['native session was replaced',s=>{s.connection.Session={};}],
 ['account differs',s=>{s.connection.UserName='other';}],
 ['package path differs',s=>{s.packageNode.PackageFileName='/foreign/saved.lgp';}],
 ['another package is open',s=>{s.form.FMapTree.PackageNodes.Count=2;}],
 ['read-only state differs',s=>{s.packageNode.ReadOnly=true;}],
 ['an unrelated window is visible',s=>s.showWindow()],
 ['its own picker is still open',s=>{s.record.openDialogElement=s.showWindow();s.record.openDialog={hidden:false};}],
])test('reopened graph refuses when '+name,async()=>{
 const state=fixture().reopened();change(state);
 await assert.rejects(state.read(),/Reopened workspace identity changed/);
});

const stepRead=f=>readGraph(f.page,{request:f.request,types:NODE_TYPES,origin:'http://loginom.test',build:'7.4.2',step_rebaseline:true});

test('the new step commits the renamed port for subsequent strict graph reads',async()=>{
 const f=fixture();await f.read();
 f.renameByHand({alternate:true});
 await assert.rejects(f.binding(),/Visible port identity is not rendered/);
 await stepRead(f);
 const graph=await f.read();
 assert.equal(graph.nodes[0].ref.node_id,'n');
 assert.equal(graph.nodes[0].label,'Renamed Calculator');
 assert.deepEqual(Array.from(graph.nodes[0].outputs),[0]);
});

for(const [fault,change] of [
 ['foreign hit',f=>{f.wrongHit();return ()=>f.wrongHit(false);}],
 ['ambiguous rendering',f=>f.duplicatePort()],
 ['foreign native data',f=>{const data=f.port.data;f.port.data={};return ()=>{f.port.data=data;};}],
])test('new-step port rebinding refuses '+fault+' and binds once ownership is proven',async()=>{
 const f=fixture();await f.read();
 f.renameByHand({alternate:true});
 const restore=change(f);
 await assert.rejects(stepRead(f),/Visible port identity is not rendered/);
 restore();
 assert.deepEqual(Array.from((await stepRead(f)).nodes[0].outputs),[0]);
});

test('a failed complete graph read cannot publish the renamed port into the cache',async()=>{
 const f=fixture();await f.read();
 f.renameByHand({alternate:true});
 const link=f.restLink(true,true);
 await assert.rejects(stepRead(f),/Incompatible tree\/table link/);
 f.removeLink(link);
 await assert.rejects(f.binding(),/Visible port identity is not rendered/);
 await stepRead(f);
 assert.deepEqual(Array.from((await f.binding()).nodes[0].outputs),[0]);
});

test('a new-step caption refresh cannot adopt a connection or unsupported suffix',async()=>{
 const f=fixture();
 f.setPortSuffix('Output_Connection-0');
 assert.deepEqual(Array.from((await f.read()).nodes[0].other_ports),['Output_Connection-0']);
 f.renameByHand({alternate:true});
 await assert.rejects(stepRead(f),/Visible port identity is not rendered/);
 const table=fixture();await table.read();
 table.renameByHand({alternate:true});
 assert.deepEqual(Array.from((await stepRead(table)).nodes[0].outputs),[0]);
});

test('W1 inventories variable ports by native kind without shifting table ordinals',async()=>{
 const f=fixture({portIndex:2}),link=f.restLink();
 const sourceTid='MF;TF-1;Graph;connection;Output_Var-4',targetTid='MF;TF-1;Graph;rest;Input_Var-1';
 link.source.dom.getAttribute=()=>sourceTid;link.target.dom.getAttribute=()=>targetTid;
 link.source.node.FIconCls='bg-vendor-icon-modelvariables';
 for(const [i,p] of [link.source.port,link.target.port].entries())Object.assign(p,{FGuid:'shared-port',data:{},FType:i===0?1:0,FSubType:3});
 // Remove the old service edge drawing from consideration: this test concerns inventory.
 const g=await f.binding(),source=g.nodes.find(n=>n.ref.node_id==='connection'),target=g.nodes.find(n=>n.ref.node_id==='rest');
 assert.equal(source.type,'variables.user');
 assert.deepEqual(JSON.parse(JSON.stringify(source.variable_outputs)),[{kind:'variables',port:0,port_guid:'shared-port',native_index:4}]);
 assert.deepEqual(JSON.parse(JSON.stringify(target.variable_inputs)),[{kind:'variables',port:0,port_guid:'shared-port',native_index:1}]);
 assert.deepEqual(Array.from(g.nodes.find(n=>n.ref.node_id==='n').outputs),[0]);
 assert.deepEqual(Array.from(g.native_bindings.find(n=>n.node_id==='n').outputs),[2]);
});
for(const change of [p=>{p.parent={};},p=>{p.FCell.parent={};},p=>{p.FType=0;},p=>{p.FGuid=null;},p=>{p.data=null;}])test('W1 refuses a variable port with foreign native identity',async()=>{
 const f=fixture(),link=f.restLink();link.source.dom.getAttribute=()=> 'MF;TF-1;Graph;connection;Output_Var-4';
 Object.assign(link.source.port,{FGuid:'v',data:{},FType:1,FSubType:3});change(link.source.port);
 await assert.rejects(f.binding(),/Variable port native identity/);
});
for(const kind of ['variables','control'])test('W1 native reciprocal '+kind+' edge stays outside tabular links',async()=>{
 const f=fixture({portIndex:2}),l=f.restLink(),source='Output_Var-4',target=kind==='variables'?'Input_Var-1':'Input_ControlVar';
 l.source.dom.getAttribute=()=> 'MF;TF-1;Graph;connection;'+source;l.target.dom.getAttribute=()=> 'MF;TF-1;Graph;rest;'+target;
 l.dom.getAttribute=()=> 'MF;TF-1;Graph;connection|'+source+'|rest|'+target;
 for(const [i,p] of [l.source.port,l.target.port].entries())Object.assign(p,{FGuid:'shared',data:{},FType:i===0?1:0,FSubType:i===0||kind==='variables'?3:4});
 l.target.port.FCell.edges=[l.edge];
 const graph=await f.binding();assert.deepEqual(Array.from(graph.links),[]);assert.deepEqual(Array.from(graph.foreign_links),[]);
 assert.deepEqual(JSON.parse(JSON.stringify(graph.variable_links)),[{source:'connection',output:0,target:'rest',input:0,kind,source_port_guid:'shared',target_port_guid:'shared'}]);
 l.target.port.FCell.edges=[];await assert.rejects(f.binding(),/native reciprocity/);
});
for(const direction of ['input','output'])test('tree_io binds '+direction+' DataTree ports without treating them as foreign controls',async()=>{
 const f=fixture();if(direction==='input')f.input();f.tree();
 const graph=await f.binding(),key=direction==='input'?'inputs':'outputs';
 assert.deepEqual(Array.from(graph.nodes[0][key]),[0]);
 assert.deepEqual(Array.from(graph.nodes[0][direction+'_kinds']),['tree']);
 assert.deepEqual(Array.from(graph.nodes[0].other_ports),[]);
 assert.deepEqual(Array.from(graph.native_bindings[0][direction+'_kinds']),['tree']);
 f.alternateShape();assert.deepEqual(Array.from((await f.binding()).nodes[0][key]),[0]);
});
test('tree_io refuses an alternate tree SVG whose hit-test belongs to another native cell',async()=>{
 const f=fixture();f.tree();f.alternateShape();f.wrongHit();
 await assert.rejects(f.binding(),/Visible port identity/);
});
test('tree_io observes a tree-to-tree edge and rejects a mixed table/tree edge',async()=>{
 const good=fixture();good.restLink(true);const graph=await good.binding();
 assert.deepEqual(JSON.parse(JSON.stringify(graph.links)),[{source:'connection',output:0,target:'rest',input:0}]);
 assert.deepEqual(Array.from(graph.foreign_links),[]);
 const bad=fixture();bad.restLink(true,true);await assert.rejects(bad.binding(),/Incompatible tree\/table link/);
});
for(const change of [f=>{f.port.parent={};},f=>{f.port.FCell.parent={};},f=>{f.port.FGuid=null;},f=>{f.port.data=null;},f=>{f.port.FType=0;}])test('tree_io requires the same native owner and port direction',async()=>{
 const f=fixture();f.tree();change(f);await assert.rejects(f.binding(),/Tree port native identity/);
});
test('REST service edge is identified by native node/port types and the exact rendered edge, never labels',async()=>{
 const f=fixture(),link=f.restLink(),g=await f.read();
 assert.deepEqual(Array.from(g.foreign_links),[link.tid]);
 assert.equal(g.rest_connection_links[0].source,'connection');assert.equal(g.rest_connection_links[0].target,'rest');
 for(const change of [l=>l.source.node.FIconCls='bg-vendor-icon-textconnection',l=>l.target.node.FIconCls='bg-vendor-icon-calcdata',
  l=>l.source.port.parent={},l=>l.target.port.FCell.parent={},l=>l.edge.target={},l=>l.source.port.FCell.edges=[]]){
  const bad=fixture(),l=bad.restLink();change(l);const observed=await bad.read();
  assert.equal(observed.foreign_links.length,1);assert.equal(observed.rest_connection_links,undefined);
 }
});
test('outline copies outside the prepared canvas do not replace its port or label bindings',async()=>{
 const f=fixture();f.outline();await f.read();f.alternateShape();assert.deepEqual(Array.from((await f.read()).nodes[0].outputs),[0]);
 f.losePortTid();await assert.rejects(f.read(),/Visible port identity/);
});
test('rerendered port without data-tid retains only its previously bound native identity',async()=>{
 const f=fixture();await f.read();f.alternateShape();
 assert.deepEqual(Array.from((await f.read()).nodes[0].outputs),[0]);
});
test('W1 variable redraw rebinds a mislabeled shape only to its retained native cell',async()=>{
 const f=fixture({portIndex:4});f.variable();await f.read();f.mislabeledShape();
 assert.equal((await f.read()).nodes[0].variable_outputs[0].native_index,4);
 for(const change of [f=>f.wrongHit(),f=>{f.port.data={};},f=>{f.port.parent={};},f=>{f.port.FCell.parent={};}]){
  const invalid=fixture({portIndex:4});invalid.variable();await invalid.read();invalid.mislabeledShape();change(invalid);await assert.rejects(invalid.read());
 }
});

test('builtin port 4 binds the current native cell after a draft replaces the port proxy',async()=>{
 const f=fixture({portIndex:4});f.variable();
 f.node.FIconCls=NODE_TYPES['variables.user'].icon_class;
 const hidden=Array.from({length:4},()=>({FType:1,FSubType:3,FCell:{visible:false}}));
 f.node.FPorts=[{FCollection:[]},{FCollection:[...hidden,f.port]}];
 await f.binding();
 const fresh=f.refreshPortProxy();f.mislabeledShape();
 const {nodes}=await f.binding();
 assert.deepEqual(JSON.parse(JSON.stringify(nodes[0].variable_outputs)),[
  {kind:'variables',port:0,port_guid:fresh.FGuid,native_index:4},
 ]);
 f.wrongHit();
 await assert.rejects(f.binding(),/Variable port native identity changed/);
 f.wrongHit(false);
 const removeDuplicate=f.duplicatePort();
 await assert.rejects(f.binding(),/Variable port native identity changed/);
 removeDuplicate();
});

// LAB-852-I: own Done changes the caption before the port SVG is rebound.
for(const icon of ['bg-vendor-icon-calcvariables','bg-vendor-icon-datatovariables'])test('owned variable source caption redraw rebinds only the fresh native port: '+icon,async()=>{
 const f=fixture();f.variable();f.node.FIconCls=icon;await f.read();
 f.rename('Output_Var-0');
 const after=f.labelDom.getAttribute().replace(';Label;Label','');
 f.page[Symbol.for('loginom-dock.operation-receipts.v1')]=new Map([['own-done',{state:'completed',outcome:{
  status:'SUCCEEDED',action_key:'ui.act',cleanup_complete:true,
  output:{prepared_node_context:{verified:true,document_id:'doc',workflow_id:'wf',node_id:'n',surface:'graph',tid:after}},
  trace:[{event:'wizard_finish_graph_verified',previous_owner:{tid:'crumb>Calc'},node:{part:'body',node_label:after.split(';Graph;')[1]}}]
 }}]]);
 f.losePortTid();let paints=0;
 f.paintWith(()=>{paints++;f.rename('Output_Var-0');});
 const graph=await f.read();
 assert.ok(paints>0);assert.equal(graph.complete,true);
 assert.equal(graph.nodes[0].variable_outputs[0].native_index,0);
 const bound=await f.binding();assert.equal(bound.native_bindings[0].label,after.split(';Graph;')[1]);
});
for(const invalid of ['missing','running','ambiguous','foreign-node','foreign-document','foreign-workflow','wrong-before','wrong-after','foreign-cell','foreign-data','foreign-guid','wrong-hit','duplicate'])test('variable caption redraw refuses '+invalid+' ownership',async()=>{
 const f=fixture();f.variable();f.node.FIconCls='bg-vendor-icon-datatovariables';await f.read();f.rename('Output_Var-0');
 const after=f.labelDom.getAttribute().replace(';Label;Label','');
 const outcome={status:'SUCCEEDED',action_key:'ui.act',cleanup_complete:true,
  output:{prepared_node_context:{verified:true,document_id:'doc',workflow_id:'wf',node_id:'n',surface:'graph',tid:after}},
  trace:[{event:'wizard_finish_graph_verified',previous_owner:{tid:'crumb>Calc'},node:{part:'body',node_label:after.split(';Graph;')[1]}}]};
 const entry={state:'completed',outcome};
 if(invalid==='running')entry.state='running';
 if(invalid==='ambiguous')outcome.status='AMBIGUOUS';
 for(const [name,key] of [['foreign-node','node_id'],['foreign-document','document_id'],['foreign-workflow','workflow_id']])if(invalid===name)outcome.output.prepared_node_context[key]='foreign';
 if(invalid==='wrong-before')outcome.trace[0].previous_owner.tid='crumb>Other';
 if(invalid==='wrong-after')outcome.output.prepared_node_context.tid='MF;TF-1;Graph;Other';
 if(invalid==='foreign-cell')f.port.FCell={...f.port.FCell};
 if(invalid==='foreign-data')f.port.data={};
 if(invalid==='foreign-guid')f.port.FGuid='foreign';
 if(invalid==='wrong-hit')f.wrongHit();
 if(invalid==='duplicate')f.duplicatePort();
 f.page[Symbol.for('loginom-dock.operation-receipts.v1')]=new Map(invalid==='missing'?[]:[['own-done',entry]]);
 await assert.rejects(f.binding(),/Visible port identity/);
});

test('first observation binds an alternate port shape only through its rendered native cell',async()=>{
 const f=fixture();f.alternateShape();
 assert.deepEqual(Array.from((await f.read()).nodes[0].outputs),[0]);
 assert.deepEqual(Array.from((await f.binding()).native_bindings[0].outputs),[0]);
 for(const change of [f=>f.wrongHit(),f=>f.duplicatePort(),f=>f.losePortTid(),f=>{f.port.FGuid=null;},f=>{f.port.data=null;},f=>{f.port.parent={};},f=>{f.port.FCell.parent={};}]){
  const invalid=fixture();invalid.alternateShape();change(invalid);
  await assert.rejects(invalid.read(),/Visible port identity/);
 }
});
test('missing port attribute cannot borrow an unobserved or changed native identity',async()=>{
 const fresh=fixture();fresh.losePortTid();await assert.rejects(fresh.read(),/Visible port identity/);
 for(const change of [f=>f.wrongHit(),f=>f.losePortTid(),f=>{f.port.FGuid='other';},f=>{f.port.data={};},f=>{f.port.parent={};},f=>{f.port.FCell={...f.port.FCell};},f=>{f.port.FCell.parent={};},f=>{f.port.FType=0;},f=>{f.port.FSubType=9;}]){
  const f=fixture();await f.read();f.alternateShape();change(f);await assert.rejects(f.read(),/Visible port identity/);
 }
});
test('port rendered on the next paint is fully rebound before graph acceptance',async()=>{
 const f=fixture();f.hide();f.paintWith(()=>f.show());
 const result=await f.read();assert.equal(result.complete,true);assert.deepEqual(Array.from(result.nodes[0].outputs),[0]);
});
test('suspended animation frames cannot hang a read-only port observation', {timeout:3000},async()=>{
 const f=fixture();f.hide();f.pausePaint();
 await assert.rejects(f.read(),/Visible port identity is not rendered/);
});
test('visible native port without a rendered identity cannot enter a complete graph checkpoint',async()=>{
 const f=fixture();assert.deepEqual(Array.from((await f.read()).nodes[0].outputs),[0]);
 f.hide();await assert.rejects(f.read(),/Visible port identity is not rendered/);
 f.port.FCell.visible=false;assert.deepEqual(Array.from((await f.read()).nodes[0].outputs),[]);
});
test('cached labels preserve wrapping, whitespace and literal HTML independently of rendered text',async()=>{
 for(const label of ['Выручка по товарам','Сверхдлинноенеразрывноеназвание','A_B  C','A\u00a0B','A & <B>','Первая\nвторая']){
  const f=fixture();f.node.FLabel.FRawValue=label;f.labelDom.textContent='Rendered fragments without separators';
  assert.equal((await f.read()).nodes[0].label,label);
 }
});
test('cached label must belong to the GUID and its visible label must bind to the graph',async()=>{
 for(const change of [f=>{f.node.FLabel.parent={};},f=>{f.node.FLabel.FCell.parent={};},f=>{delete f.node.FLabel.FRawValue;},f=>f.hideLabel()]){
  const f=fixture();change(f);await assert.rejects(f.read(),/label.*identity/);
 }
 const f=fixture();f.node.FLabel.FCell.visible=false;f.hideLabel();assert.equal((await f.read()).nodes[0].label,'Calc');
});

test('link binding uses the same verified native port fallback as graph observation',async()=>{
 const f=fixture();await f.read();f.alternateShape();const g=await f.binding();
 assert.equal(g.native_bindings[0].node_id,'n');assert.equal(g.native_bindings[0].label,'Calc');
 assert.deepEqual(Array.from(g.native_bindings[0].outputs),[0]);
 f.wrongHit();await assert.rejects(f.binding(),/Visible port identity/);
});

test('rendered REST client identity is accepted as the requested REST node after creation',async()=>{
 const f=fixture();f.node.FIconCls='bg-vendor-icon-restclient';
 const after=await f.read(),before={...after,nodes:[]};
 assert.equal(after.nodes[0].type,'integration.rest_request');
 const result=verifyNodeTargetEffect({kind:'create',before,parameters:{type:'integration.rest_request'}},after);
 assert.equal(result.node_id,'n');
});

test('JavaScript tabular DOM identity cannot hide a foreign native port type',async()=>{
 const good=fixture();good.node.FIconCls='bg-vendor-icon-javascript';
 assert.deepEqual(Array.from((await good.read()).nodes[0].outputs),[0]);
 const input=fixture();input.node.FIconCls='bg-vendor-icon-javascript';input.input();
 assert.deepEqual(Array.from((await input.read()).nodes[0].inputs),[0]);
 for(const change of [f=>{f.port.FType=0;},f=>{f.port.FSubType=10;}]){
  const f=fixture();f.node.FIconCls='bg-vendor-icon-javascript';change(f);
  await assert.rejects(f.read(),/foreign native type/);
 }
});

test('JavaScript data0 remains fully bound beside its GUID-less service AddPort',async()=>{
 const f=fixture();f.node.FIconCls='bg-vendor-icon-javascript';const service=f.addService();
 const first=await f.binding();assert.equal(first.complete,true);
 assert.deepEqual(Array.from(first.nodes[0].outputs),[0]);assert.deepEqual(Array.from(first.native_bindings[0].outputs),[0]);
 assert.deepEqual(Array.from(first.nodes[0].other_ports),[]);
 service.dom.getAttribute=()=> 'MF;TF-1;Graph;Calc;Output_Add';
 assert.equal(JSON.stringify(await f.binding()),JSON.stringify(first));
 f.losePortTid();await assert.rejects(f.binding(),/Visible port identity/);
});

test('hidden unrendered JavaScript service ports retain their existing graph behavior',async()=>{
 const f=fixture();f.node.FIconCls='bg-vendor-icon-javascript';f.addService().hide();
 const graph=await f.binding();assert.equal(graph.complete,true);assert.deepEqual(Array.from(graph.nodes[0].outputs),[0]);
});

test('pending JavaScript service SVG retains the existing read-only rendering wait',async()=>{
 const f=fixture();f.node.FIconCls='bg-vendor-icon-javascript';const service=f.addService();service.unrender();
 await assert.rejects(f.binding(),/Visible port identity is not rendered/);
 f.paintWith(()=>service.render());assert.equal((await f.read()).complete,true);
});

test('only one owned unlinked output AddPort is outside the JavaScript data-port contract',async()=>{
 for(const change of [
  (f,s)=>{s.port.parent={};},(f,s)=>{s.port.FCell.parent={};},(f,s)=>{s.port.FType=0;},
  (f,s)=>{s.port.FGuid='unexpected-guid';},(f,s)=>{s.port.FCell.edges=[{}];},
  (f,s)=>{s.dom.getAttribute=()=> 'MF;TF-1;Graph;Calc;Output_Data-1';},
  (f,s)=>{s.dom.getAttribute=()=> 'MF;TF-1;Graph;Other;Output_Add';},f=>{f.addService();}
 ]){
  const f=fixture();f.node.FIconCls='bg-vendor-icon-javascript';const service=f.addService();change(f,service);
  await assert.rejects(f.binding(),/port.*(identity|native type)/i);
 }
 const nonJs=fixture();nonJs.addService();await assert.rejects(nonJs.binding(),/Visible port identity/);
 const changed=fixture();changed.node.FIconCls='bg-vendor-icon-javascript';await changed.binding();
 changed.port.FSubType=10;delete changed.port.FGuid;changed.losePortTid();
 await assert.rejects(changed.binding(),/port.*(identity|native type)/i);
});


test('pending native node body is fully rebound on the next paint without skipping its identity',async()=>{
 const f=fixture();f.hideBody();
 await assert.rejects(f.binding(),/Node identity is not rendered/);
 f.paintWith(()=>f.showBody());
 const graph=await f.read();assert.equal(graph.complete,true);assert.equal(graph.nodes[0].ref.node_id,'n');
});
test('node body rendering wait rechecks the prepared document and keeps a finite deadline',async()=>{
 const foreign=fixture();foreign.hideBody();foreign.paintWith(()=>foreign.changeDocument());
 await assert.rejects(foreign.read(),/Prepared graph document changed/);
 const absent=fixture();absent.hideBody();absent.pausePaint();
 await assert.rejects(absent.read(),/Node identity is not rendered/);
});

// Fifth-build frequency-2 journal :415 has the new DOM port TID; :418 has
// its alternate native shape with no attribute and the cached old caption.
test('Binning rebinds the same native output after caption replacement and alternate SVG rendering',async()=>{
 const f=fixture({portIndex:1});f.node.FIconCls='bg-vendor-icon-binning';await f.read();
 f.rename();const observed=await f.read();assert.equal(observed.nodes[0].label,'Квантование: X');
 const bound=await f.binding();assert.deepEqual(Array.from(bound.native_bindings[0].outputs),[1]);
});
test('Binning caption rebinding preserves native identity, unique DOM and exact port suffix guards',async()=>{
 for(const change of [f=>f.wrongHit(),f=>f.duplicatePort(),f=>f.losePortTid(),f=>{f.port.FGuid='foreign';},f=>{f.port.data={};},
  f=>{f.port.parent={};},f=>{f.port.FCell={...f.port.FCell};},f=>{f.port.FCell.parent={};},f=>{f.port.FType=0;},f=>{f.port.FSubType=9;},f=>f.rename('Output_Data-0')]){
  const f=fixture({portIndex:1});f.node.FIconCls='bg-vendor-icon-binning';await f.read();f.rename();change(f);
  await assert.rejects(f.read(),/Visible port identity/);
 }
});
// LAB-693 linreg-short-1/execution-events.jsonl:660: Output_Data-1 has
// an alternate native SVG without TID after the wizard replaces the caption.
test('linear regression rebinds its same native data port after caption replacement',async()=>{
 for(const suffix of ['Input_Data-0','Output_Data-0','Output_Data-1']){
  const f=fixture({portIndex:Number(suffix.at(-1))});f.node.FIconCls='bg-vendor-icon-linregression';
  if(suffix.startsWith('Input_'))f.input();
  await f.read();f.rename(suffix);
  const observed=await f.read();assert.equal(observed.nodes[0].label,'Линрегрессия: Y X1 X2 X3');
  const bound=await f.binding(),direction=suffix.startsWith('Input_')?'inputs':'outputs';
  assert.deepEqual(Array.from(bound.native_bindings[0][direction]),[Number(suffix.at(-1))]);
 }
});
test('linear regression caption rebinding retains native identity, unique DOM and exact suffix guards',async()=>{
 for(const change of [f=>f.wrongHit(),f=>f.duplicatePort(),f=>f.losePortTid(),f=>{f.port.FGuid='foreign';},f=>{f.port.data={};},
  f=>{f.port.parent={};},f=>{f.port.FCell={...f.port.FCell};},f=>{f.port.FCell.parent={};},f=>{f.port.FType=0;},f=>{f.port.FSubType=9;},
  f=>f.rename('Output_Data-0'),f=>f.rename('Input_Data-1'),f=>f.rename('Output_Var-1'),f=>f.changeDocument()]){
  const f=fixture({portIndex:1});f.node.FIconCls='bg-vendor-icon-linregression';await f.read();f.rename();change(f);
  await assert.rejects(f.binding(),/Visible port identity|Prepared graph document changed/);
 }
});
for(const suffix of ['Output_Data-0','Input_Data-0'])test('CrossTable rebinds '+suffix+' after row roles change its automatic caption',async()=>{
  const f=fixture();f.node.FIconCls=NODE_TYPES['transform.cross_table'].icon_class;
  if(suffix.startsWith('Input_'))f.input();
  f.rename(suffix,'R');await f.read();f.rename(suffix);
  const observed=await f.read();assert.equal(observed.nodes[0].label,'cols: Category; rows: R Segment; cells: Amount');
  const bound=await f.binding(),direction=suffix.startsWith('Input_')?'inputs':'outputs';
  assert.deepEqual(Array.from(bound.native_bindings[0][direction]),[0]);
});
test('CrossTable automatic caption changes preserve native ownership, DOM uniqueness and exact port guards',async()=>{
 for(const change of [f=>f.wrongHit(),f=>f.duplicatePort(),f=>f.losePortTid(),f=>{f.port.FGuid='foreign';},f=>{f.port.data={};},
  f=>{f.port.parent={};},f=>{f.port.FCell={...f.port.FCell};},f=>{f.port.FCell.parent={};},f=>{f.port.FType=0;},f=>{f.port.FSubType=9;},
  f=>f.rename('Output_Data-1'),f=>f.rename('Input_Data-0'),f=>f.rename('Output_Var-0'),f=>f.changeDocument()]){
  const f=fixture();f.node.FIconCls=NODE_TYPES['transform.cross_table'].icon_class;
  f.rename('Output_Data-0','R');await f.read();f.rename();change(f);
  await assert.rejects(f.binding(),/Visible port identity|Prepared graph document changed/);
 }
});
// LAB-788 :532/:584/:557: alternate Output_Data-1 shape retains the old caption binding.
for(const suffix of ['Input_Data-0','Output_Data-0','Output_Data-1'])test('factor analysis rebinds only the same '+suffix+' after caption replacement',async()=>{
 const f=fixture({portIndex:Number(suffix.at(-1))});f.node.FIconCls=NODE_TYPES['research.factor_analysis'].icon_class;
 if(suffix.startsWith('Input_'))f.input();await f.read();f.rename(suffix);
 const bound=await f.binding(),direction=suffix.startsWith('Input_')?'inputs':'outputs';
 assert.deepEqual(Array.from(bound.native_bindings[0][direction]),[Number(suffix.at(-1))]);
});
test('factor analysis waits for observable port rendering after rename',async()=>{
 const f=fixture({portIndex:1});f.node.FIconCls=NODE_TYPES['research.factor_analysis'].icon_class;
 await f.read();f.rename();f.hide();await assert.rejects(f.binding(),/Visible port identity/);
 f.paintWith(()=>f.show());assert.equal((await f.read()).complete,true);
});
test('factor analysis rename retains native ownership, exact suffix and unique rendered cell guards',async()=>{
 for(const change of [f=>f.wrongHit(),f=>f.duplicatePort(),f=>f.losePortTid(),f=>{f.port.FGuid='foreign';},f=>{f.port.data={};},
  f=>{f.port.parent={};},f=>{f.port.FCell={...f.port.FCell};},f=>{f.port.FCell.parent={};},f=>{f.port.FType=0;},f=>{f.port.FSubType=9;},
  f=>f.rename('Output_Data-0'),f=>f.rename('Input_Data-1'),f=>f.rename('Output_Var-1'),f=>f.changeDocument()]){
  const f=fixture({portIndex:1});f.node.FIconCls=NODE_TYPES['research.factor_analysis'].icon_class;await f.read();f.rename();change(f);
  await assert.rejects(f.binding(),/Visible port identity|Prepared graph document changed/);
 }
});
// LAB-1446 :411: a bound Excel filename renames the node to %ExcelPath%.
test('bound Excel import rebinds only the same Output_Data-0 after its variable caption',async()=>{
 const f=fixture();f.node.FIconCls=NODE_TYPES['imports.excel'].icon_class;await f.read();f.rename('Output_Data-0');
 const bound=await f.binding();assert.deepEqual(Array.from(bound.native_bindings[0].outputs),[0]);
 for(const change of [f=>f.wrongHit(),f=>f.duplicatePort(),f=>{f.port.FGuid='foreign';},f=>f.rename('Output_Data-1'),f=>f.rename('Output_Var-0')]){
  const g=fixture();g.node.FIconCls=NODE_TYPES['imports.excel'].icon_class;await g.read();g.rename('Output_Data-0');change(g);
  await assert.rejects(g.binding(),/Visible port identity|Prepared graph document changed/);
 }
});
test('bound Excel import keeps its variables input after the %Variable% caption',async()=>{
 const f=fixture();f.node.FIconCls=NODE_TYPES['imports.excel'].icon_class;f.input();f.variable();await f.read();f.rename('Input_Var-0');
 assert.equal((await f.read()).complete,true);
 for(const change of [f=>f.wrongHit(),f=>f.duplicatePort(),f=>f.rename('Input_Var-1'),f=>f.rename('Output_Var-0'),f=>{f.port.FGuid='foreign';}]){
  const g=fixture();g.node.FIconCls=NODE_TYPES['imports.excel'].icon_class;g.input();g.variable();await g.read();g.rename('Input_Var-0');change(g);
  await assert.rejects(g.read(),/Visible port identity|Prepared graph document changed|Variable port/);
 }
});
test('caption rebinding remains refused for other node types',async()=>{
 for(const type of ['transform.calculator','programming.javascript']){
  const f=fixture();f.node.FIconCls=NODE_TYPES[type].icon_class;await f.read();f.rename();
  await assert.rejects(f.read(),/Visible port identity/);
 }
});

test('Coarse Classes rebinds the same output 2 after its native caption replacement',async()=>{
 const f=fixture({portIndex:2});f.node.FIconCls='bg-vendor-icon-coarseclasses';await f.read();
 f.rename();await f.read();assert.deepEqual(Array.from((await f.binding()).native_bindings[0].outputs),[2]);
});
test('Coarse Classes caption rebinding retains GUID, parent, type and suffix guards',async()=>{
 for(const change of [f=>f.wrongHit(),f=>f.duplicatePort(),f=>f.losePortTid(),f=>{f.port.FGuid='foreign';},f=>{f.port.data={};},f=>{f.port.parent={};},f=>{f.port.FCell={...f.port.FCell};},f=>{f.port.FCell.parent={};},f=>{f.port.FType=0;},f=>{f.port.FSubType=9;},f=>f.rename('Output_Data-0')]){
  const f=fixture({portIndex:2});f.node.FIconCls='bg-vendor-icon-coarseclasses';await f.read();f.rename();change(f);
  await assert.rejects(f.read(),/Visible port identity/);
 }
});

test('graph observes a PostgreSQL connection edge to a database import',async()=>{
 const f=fixture(),link=f.restLink();
 link.source.node.FIconCls='bg-vendor-icon-postgresunidacdbconnection';
 link.target.node.FIconCls='bg-vendor-icon-dbimport';
 const graph=await f.read();
 assert.ok(graph.foreign_links.includes(link.tid));
 assert.deepEqual({...graph.rest_connection_links?.[0]},{tid:link.tid,source:'connection',target:'rest',output:'connection:0',input:'connection:0'});
});

test('warehouse service edge requires both native terminals and is not foreign',async()=>{
 const f=fixture(),link=f.restLink();
 link.source.node.FIconCls='bg-vendor-icon-fbddwconnection';
 link.target.node.FIconCls='bg-vendor-icon-ddwimport';
 link.target.port.FCell.edges=[link.edge];
 const graph=await f.read();
 assert.deepEqual(Array.from(graph.foreign_links),[]);
 assert.deepEqual({...graph.rest_connection_links?.[0]},{tid:link.tid,source:'connection',target:'rest',output:'connection:0',input:'connection:0'});
 link.target.port.FCell.edges=[];
 assert.deepEqual(Array.from((await f.read()).foreign_links),[link.tid]);
});

function xsdFixture({
 type='imports.xml',icon='importxml',input=2,output=0,sourceId='connection',targetId='rest',
}={}){
 const f=fixture({xsdSourceNodeId:sourceId});
 const link=f.restLink(false,false,{input:'Input_Connection-'+input,output:'Output_Connection-'+output});
 const {source,target,edge}=link;
 source.node.FIconCls='bg-vendor-icon-xsdfilesconnection';
 target.node.FIconCls='bg-vendor-icon-'+icon;
 Object.assign(source.port,{FGuid:'schema-port',FType:1,FSubType:6,FName:'Connection'});
 Object.assign(target.port,{FGuid:'xml-port',FType:0,FSubType:6,FName:'XSDConnection'});
 source.port.FCell.id='source-cell';
 target.port.FCell.id='target-cell';
 target.port.FCell.edges=[edge];
 const nativeLink={FGuid:'xsd-edge',FSourcePort:source.port,FTargetPort:target.port,FCell:edge};
 f.diagram.FLinks={FCollection:[nativeLink]};
 f.request.target={kind:'existing',type,ref:{document_id:'doc',workflow_id:'wf',node_id:targetId}};
 f.request.inputs=[];
 return {...f,...link,nativeLink};
}

test('XML import binds the expected pre-existing XSD edge in its prepared workflow',async()=>{
 const f=xsdFixture();
 const graph=await f.read();
 assert.deepEqual({...graph.xsd_connection_link},{
  source:'connection',target:'rest',output:'Output_Connection-0',input:'Input_Connection-2',
  source_port_guid:'schema-port',target_port_guid:'xml-port',native_link_guid:'xsd-edge',
 });
 assert.deepEqual(Array.from(graph.foreign_links),[]);
});

const exactXsdCache=value=>({'source-cell':{'target-cell':value}});

for(const name of ['',undefined,null])test('XML import binds an unnamed XSD input with cached compatibility: '+String(name),async()=>{
 const f=xsdFixture();
 if(name===undefined)delete f.target.port.FName;
 else f.target.port.FName=name;
 f.diagram.FValidatedConnectionsCache={FCache:exactXsdCache(true)};
 const graph=await f.read();
 assert.equal(graph.xsd_connection_link.native_link_guid,'xsd-edge');
 assert.deepEqual(Array.from(graph.foreign_links),[]);
});

for(const [name,FCache,missingId] of [
 ['false',exactXsdCache(false)],
 ['undefined',exactXsdCache(undefined)],
 ['1',exactXsdCache(1)],
 ['the reverse pair',{'target-cell':{'source-cell':true}}],
 ['another target',{'source-cell':{'other-cell':true}}],
 ['an inherited source entry',Object.create(exactXsdCache(true))],
 ['an inherited target entry',{'source-cell':Object.create({'target-cell':true})}],
 ['a missing source ID',{undefined:{'target-cell':true}},'source'],
 ['a missing target ID',{'source-cell':{undefined:true}},'target'],
])test('XML graph refuses an unnamed XSD input with '+name,async()=>{
 const f=xsdFixture();
 f.target.port.FName='';
 f.diagram.FValidatedConnectionsCache={FCache};
 if(missingId)delete f[missingId].port.FCell.id;
 await assert.rejects(f.read(),/Expected existing XSD edge/);
});

test('XML move requires the same native XSD edge after the gesture',async()=>{
 const f=xsdFixture(),before=await f.read();
 const position={x:120,y:120};
 const effect={kind:'move',before,parameters:{ref:f.request.target.ref,position}};
 f.target.node.FCell.geometry=position;
 const positionMatches=(node,expected)=>node.position.x===expected.x&&node.position.y===expected.y;
 const after=await f.read();
 assert.deepEqual(verifyNodeTargetEffect(effect,after,positionMatches),{});
 for(const native of [f.nativeLink,f.source.port,f.target.port]){
  const guid=native.FGuid;
  native.FGuid=guid+'-replacement';
  assert.equal(verifyNodeTargetEffect(effect,await f.read(),positionMatches),null);
  native.FGuid=guid;
 }
 const withoutXsd={...after,xsd_connection_link:undefined};
 assert.equal(verifyNodeTargetEffect(effect,withoutXsd,positionMatches),null);
 const beforeWithoutXsd={...before,xsd_connection_link:undefined};
 assert.equal(verifyNodeTargetEffect({...effect,before:beforeWithoutXsd},after,positionMatches),null);
 assert.deepEqual(verifyNodeTargetEffect({...effect,before:beforeWithoutXsd},withoutXsd,positionMatches),{});
});

test('creating or deleting a different node preserves the existing XSD edge',async()=>{
 const f=xsdFixture(),full=await f.read();
 const unrelated=full.nodes.find(n=>n.ref.node_id===f.node.FGuid);
 const graph={...full,nodes:full.nodes.filter(n=>n!==unrelated)};
 const create={kind:'create',before:graph,parameters:{type:unrelated.type}};
 const remove={kind:'delete_node',before:full,parameters:{ref:unrelated.ref}};
 assert.equal(verifyNodeTargetEffect(create,full)?.node_id,unrelated.ref.node_id);
 assert.deepEqual(structuredClone(verifyNodeTargetEffect(remove,graph)),{removed_links:[],removed_variable_links:[],removed_service_links:[]});
 assert.equal(verifyNodeTargetEffect(create,{...full,xsd_connection_link:undefined}),null);
 assert.equal(verifyNodeTargetEffect(remove,{...graph,xsd_connection_link:undefined}),null);
});

test('deleting either XSD endpoint requires the incident edge to disappear',async()=>{
 const f=xsdFixture(),before=await f.read();
 for(const endpoint of [f.source.node,f.target.node]){
  const id=endpoint.FGuid,ref=before.nodes.find(n=>n.ref.node_id===id).ref;
  const effect={kind:'delete_node',before,parameters:{ref}};
  const after={...before,nodes:before.nodes.filter(n=>n.ref.node_id!==id)};
  assert.equal(verifyNodeTargetEffect(effect,after),null);
  assert.deepEqual(structuredClone(verifyNodeTargetEffect(effect,{...after,xsd_connection_link:undefined})),
   {removed_links:[],removed_variable_links:[],removed_service_links:[]});
 }
});

test('an additional unrendered native connection prevents XSD validation',async()=>{
 const f=xsdFixture();
 f.diagram.FLinks.FCollection.push({
  FGuid:'other-edge',FSourcePort:f.source.port,FTargetPort:f.target.port,FCell:{},
 });
 await assert.rejects(f.read(),/Expected existing XSD edge/);
});

for(const [type,icon,input] of [
 ['exports.xml','exportxml',3],
 ['integration.data_to_xml','datatoxml',0],
 ['integration.extract_xml','extractxml',0],
])test(type+' binds the native XSD input for its first slice',async()=>{
 const graph=await xsdFixture({type,icon,input}).read();
 assert.equal(graph.xsd_connection_link.input,'Input_Connection-'+input);
 assert.equal(graph.xsd_connection_link.native_link_guid,'xsd-edge');
});

for(const [name,options] of [
 ['missing source GUID',{sourceId:null}],
 ['another source GUID',{sourceId:'another-source'}],
 ['another target GUID',{targetId:'another-target'}],
 ['another output port',{output:1}],
 ['another import input port',{input:1}],
 ['another export input port',{type:'exports.xml',icon:'exportxml',input:1}],
 ['another generation input port',{type:'integration.data_to_xml',icon:'datatoxml',input:1}],
 ['another extraction input port',{type:'integration.extract_xml',icon:'extractxml',input:1}],
])test('XML graph refuses '+name,async()=>{
 await assert.rejects(xsdFixture(options).read(),/Expected existing XSD edge/);
});

for(const [name,change] of [
 ['a non-XSD source',f=>{f.source.node.FIconCls='bg-vendor-icon-restclientconnection';}],
 ['a different XML target type',f=>{f.target.node.FIconCls='bg-vendor-icon-exportxml';}],
 ['a target from another workflow',f=>{f.request.target.ref.workflow_id='another-workflow';}],
 ['a non-connection source port',f=>{f.source.port.FSubType=1;}],
 ['a non-connection target port',f=>{f.target.port.FSubType=1;}],
 ['a differently named connection input',f=>{f.target.port.FName='Connection';}],
 ['a missing port identity',f=>{delete f.source.port.FGuid;}],
 ['a different cached output terminal',f=>{f.nativeLink.FSourcePort=f.port;}],
 ['a different cached input terminal',f=>{f.nativeLink.FTargetPort=f.port;}],
 ['a different mxGraph terminal',f=>{f.edge.target=f.port.FCell;}],
 ['a missing reciprocal terminal',f=>{f.target.port.FCell.edges=[];}],
 ['a missing edge',f=>{f.diagram.FLinks.FCollection=[];f.removeLink(f);}],
])test('XML graph refuses '+name,async()=>{
 for(const cached of [false,true]){
  const f=xsdFixture();
  if(cached){
   f.target.port.FName='';
   f.diagram.FValidatedConnectionsCache={FCache:exactXsdCache(true)};
  }
  change(f);
  await assert.rejects(f.read(),/Expected existing XSD edge/);
 }
});

test('XML graph refuses another rendered foreign link even in the same workflow',async()=>{
 const f=xsdFixture();
 const other=f.restLink(false,false,{sourceId:'other-service',targetId:'other-consumer'});
 f.diagram.FLinks.FCollection.push({
  FGuid:'other-edge',FSourcePort:other.source.port,FTargetPort:other.target.port,FCell:other.edge,
 });
 await assert.rejects(f.read(),/Expected existing XSD edge/);
});

test('XML graph refuses a second service connection already classified by the graph reader',async()=>{
 const f=xsdFixture();
 const other=f.restLink(false,false,{sourceId:'warehouse',targetId:'warehouse-import'});
 other.source.node.FIconCls='bg-vendor-icon-fbddwconnection';
 other.target.node.FIconCls='bg-vendor-icon-ddwimport';
 other.target.port.FCell.edges=[other.edge];
 f.diagram.FLinks.FCollection.push({
  FGuid:'warehouse-edge',FSourcePort:other.source.port,FTargetPort:other.target.port,FCell:other.edge,
 });
 await assert.rejects(f.read(),/Expected existing XSD edge/);
});

test('table link creation and removal preserve the observed XSD edge',async()=>{
 const f=xsdFixture();
 const table=f.restLink(false,false,{
  sourceId:'data-source',targetId:'data-consumer',output:'Output_Data-0',input:'Input_Data-0',
 });
 const links=f.diagram.FLinks.FCollection;
 links.push({FGuid:'data-edge',FSourcePort:table.source.port,FTargetPort:table.target.port,FCell:table.edge});
 const connected=await f.read(),[edge]=connected.links;
 assert.deepEqual({...edge},{source:'data-source',output:0,target:'data-consumer',input:0});
 assert.equal(connected.xsd_connection_link.target,'rest');
 const guid=f.nativeLink.FGuid;
 f.nativeLink.FGuid=guid+'-replacement';
 const changedConnected=await f.read();
 f.removeLink(table);
 links.pop();
 const changedDisconnected=await f.read();
 f.nativeLink.FGuid=guid;
 const disconnected=await f.read();
 const connect={kind:'connect',before:disconnected,parameters:{edge}};
 const remove={kind:'remove_link',before:connected,parameters:{edge}};
 assert.deepEqual(verifyNodeTargetEffect(connect,connected),{});
 assert.deepEqual(verifyNodeTargetEffect(remove,disconnected),{});
 assert.equal(verifyNodeTargetEffect(connect,changedConnected),null);
 assert.equal(verifyNodeTargetEffect(remove,changedDisconnected),null);
});

test('an unrelated target type still sees the XSD edge as foreign',async()=>{
 const f=xsdFixture();
 f.request.target.type='transform.calculator';
 const graph=await f.read();
 assert.equal(graph.xsd_connection_link,undefined);
 assert.deepEqual(Array.from(graph.foreign_links),[f.tid]);
});

for(const [name,change,error] of [
 ['the source node changes',f=>{f.source.node.FGuid='different-source';},/Expected existing XSD edge/],
 ['the port GUID changes',f=>{f.target.port.FGuid='different-port';},/Graph changed before gesture/],
])test('XML target refuses a move before any UI gesture when '+name,async()=>{
 const f=xsdFixture();
 const before=await f.read(), interactions=[];
 f.page.locator=()=>{interactions.push('locator');throw Error('Unexpected locator');};
 change(f);
 const receipt=await f.adapter.mutate({
  id:'xml-move',kind:'move',before,parameters:{ref:f.request.target.ref,position:{x:120,y:120}},
 },Date.now()+1000);
 assert.equal(receipt.status,'NOT_APPLIED');
 assert.equal(receipt.effect_possible,false);
 assert.equal(receipt.cleanup_complete,true);
 assert.match(receipt.error,error);
 assert.deepEqual(interactions,[]);
});
test('SONN graph type requires the native vendor interface on the rendered node', async () => {
 for (const proven of [true,false]) {
  const fixtureState = fixture();
  fixtureState.sonn(proven);
  const graph = await fixtureState.read();
  assert.equal(graph.nodes[0].type, proven ? 'datamining.sonn' : 'unknown-native-icon');
 }
test('SONN target with an unverified icon refuses before a graph edit, even with its native caption and ports', async () => {
 const f=fixture();
 f.unverifiedSonn();
 const request={...f.request,target:{...f.request.target,label:'Renamed SONN'},inputs:[]};
 const mutate=test.mock.fn();
 const result=await prepareNodeTarget({
  request,operation:{id:'sonn-unverified',deadline:Date.now()+1000},
  adapter:{...f.adapter,mutate},record:async event=>event,
 });
 assert.equal(result.status,'NOT_APPLIED');
 assert.match(result.error,/different component type/);
 assert.equal(result.partial_effect,false);
 assert.equal(result.cleanup_complete,true);
 assert.equal(mutate.mock.callCount(),0);
});

test('SONN creation is refused before palette access when the native icon is unverified',async()=>{
 const f=fixture();
 const request={...f.request,target:{kind:'new',type:'datamining.sonn'},inputs:[]};
 const observe=test.mock.fn();
 const mutate=test.mock.fn();
 for(const mode of ['kohonen','add_only']){
  await assert.rejects(prepareNodeTarget({
   request,operation:{id:'sonn-new',deadline:Date.now()+1000,parameters:{mode}},
   adapter:{...f.adapter,observe,mutate},record:async event=>event,
  }),/existing targets only/);
 }
 assert.equal(observe.mock.callCount(),0);
 assert.equal(mutate.mock.callCount(),0);
});
