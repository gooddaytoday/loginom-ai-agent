import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {verifyNodeTargetEffect} from '../lib/node-target.mjs';
import {createNodeTargetBrowserAdapter,readGraph} from '../lib/node-target-browser.mjs';
import {NODE_TYPES} from '../lib/node-contracts.mjs';
import {releasePendingNode} from '../lib/node-pending-release.mjs';
function fixture({portIndex=0}={}){
 class PackageTreeNode{};class WorkFlowTreeNode{};class ModelForm{};
 const request={document_id:'doc',workflow_ref:{workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'tab',navigation_path:[{tid:'crumb',label:'Scenario'}]}};
 const element=tid=>({getAttribute:()=>tid,textContent:'Scenario',getBoundingClientRect:()=>({width:10,height:10}),classList:{contains:()=>true}});
 const tab=element('tab'),root=element('MF;TF-1;ModelForm;cmpDiagram'),body=element('MF;TF-1;Graph;Calc'),portDom=element('MF;TF-1;Graph;Calc;Output_Data-0'),crumb=element('crumb'),labelDom=element('MF;TF-1;Graph;Calc;Label;Label');
 const alternatePortDom=element(null),inside=[];let duplicateShape=false,wrongHit=false;
 root.contains=e=>e===body||e===portDom||e===alternatePortDom||e===labelDom||inside.includes(e);root.querySelectorAll=()=>[body,portDom,labelDom,...inside].filter(e=>e.getAttribute('data-tid'));
 const port={FCell:{visible:true}},node={FGuid:'n',data:{},FIconCls:'bg-vendor-icon-calcdata',FCell:{geometry:{x:10,y:10}},FPorts:[{FCollection:[port]}]};
 Object.assign(port,{FGuid:'port-guid',data:{},parent:node,FType:1,FSubType:1});port.FCell.parent=node.FCell;
 let portTid='MF;TF-1;Graph;Calc;Output_Data-'+portIndex,nodeTid='MF;TF-1;Graph;Calc';body.getAttribute=()=>nodeTid;labelDom.getAttribute=()=>nodeTid+';Label;Label';portDom.getAttribute=()=>portTid;
 node.FLabel={parent:node,FCell:{parent:node.FCell,visible:true},FRawValue:'Calc'};
 let bodyRendered=true,rendered=true,labelRendered=true,onPaint=()=>{},pausedPaint=false;
 const extraStates=new Map();
 const graph={container:root,getCellAt:()=>wrongHit?{}:port.FCell,view:{getState:cell=>extraStates.get(cell)??(cell===node.FCell?(bodyRendered?{shape:{node:body}}:null):cell===node.FLabel.FCell?(labelRendered?{text:{node:labelDom}}:null):rendered?{shape:{node:duplicateShape?alternatePortDom:portDom}}:null)}};
 const nativeLinks=[];
 const model=Object.assign(new ModelForm(),{FCreateDraggedNodeStarted:false,FDraggingOverGraph:false,FDiagram:{FmxGraph:graph,FNodes:{FCollection:[node]},FLinks:{FCollection:nativeLinks}}});
 const packageNode=new PackageTreeNode(),workflowNode=Object.assign(new WorkFlowTreeNode(),{ParentNode:packageNode});
 const activeNode={data:{node:workflowNode}};
 const app={Version:'7.4.2',PackageTreeNode,WorkFlowTreeNode,ModelForm,Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{Node:activeNode,FController:model}})}}}}}};
 const outside=[],windows=[],crumbs=[crumb],components=new Map();
 class ModelNodeTreeNode{}
 app.ModelNodeTreeNode=ModelNodeTreeNode;
 const showNodeInNavigation=()=>{
  const tree=Object.assign(new ModelNodeTreeNode(),{ParentNode:workflowNode,FGuid:node.FGuid,FModelNode:node.data});
  const tail=element('crumb>'+nodeTid.split(';Graph;')[1]);tail.id='node-crumb';tail.textContent=node.FLabel.FRawValue;
  activeNode.data.node=tree;crumbs.push(tail);components.set(tail.id,{el:{dom:tail},_node:activeNode});
  return {tree,tail};
 };
 const nodeList=values=>Object.assign(Object.fromEntries(values.map((v,i)=>[i,v])),{length:values.length,[Symbol.iterator]:function*(){yield* values;}});
 const document={querySelectorAll:selector=>nodeList(selector.startsWith('[data-tid^=')?crumbs:selector.startsWith('.x-window,')?windows:[tab,root,body,portDom,...inside,...outside,...(labelRendered?[labelDom]:[])].filter(e=>selector==='[data-tid='+JSON.stringify(e.getAttribute())+']'))};
 const preparation={id:'doc',document,receipts:new Map([['p',{phase:'verified',workflowId:'wf',packageNode,tab}]])};
 const context=vm.createContext({document,Ext:{getCmp:id=>components.get(id)},location:{origin:'http://loginom.test'},bg:{app},__loginomDockPreparationV1:preparation,getComputedStyle:()=>({visibility:'visible'}),setTimeout,clearTimeout,requestAnimationFrame:callback=>{if(pausedPaint)return;onPaint();callback(0);}});
 const page={evaluate:(fn,arg)=>vm.runInContext('('+fn.toString()+')('+JSON.stringify(arg)+')',context)};
 const adapter=createNodeTargetBrowserAdapter({origin:'http://loginom.test',build:'7.4.2',pinned:{},execute:code=>vm.runInNewContext('('+code+')',{...context})(page)});
 const restLink=(tree=false,mixed=false,table=false,[sourceId,targetId]=['connection','rest'])=>{
  const add=(id,icon,suffix)=>{
   const tid='MF;TF-1;Graph;'+id,n={FGuid:id,FIconCls:icon,FCell:{geometry:{x:1,y:1}},FPorts:[]};
   n.FLabel={parent:n,FCell:{parent:n.FCell,visible:false},FRawValue:'Arbitrary label'};
   const p={parent:n,FCell:{parent:n.FCell,visible:true}},dom=element(tid),pd=element(tid+';'+suffix);
   n.FPorts=[{FCollection:[p]}];model.FDiagram.FNodes.FCollection.push(n);inside.push(dom,pd);
   extraStates.set(n.FCell,{shape:{node:dom}});extraStates.set(p.FCell,{shape:{node:pd}});return {node:n,port:p,dom:pd};
  };
  const sourceSuffix=table?'Output_Data-0':tree?'Output_DataTree-0':'Output_Connection-0',targetSuffix=table?'Input_Data-0':tree?(mixed?'Input_Data-0':'Input_DataTree-0'):'Input_Connection-0';
  const source=add(sourceId,'bg-vendor-icon-restclientconnection',sourceSuffix),target=add(targetId,'bg-vendor-icon-restclient',targetSuffix);
  if(tree)for(const [index,p] of [source.port,target.port].entries())Object.assign(p,{FGuid:'tree-port-'+index,data:{},FType:index===0?1:0});
  const tid='MF;TF-1;Graph;'+sourceId+'|'+sourceSuffix+'|'+targetId+'|'+targetSuffix,dom=element(tid),edge={source:source.port.FCell,target:target.port.FCell};
  const native={FSourcePort:source.port,FTargetPort:target.port};
  if(table){
   Object.assign(source.port,{FGuid:'source-port',FType:1,FSubType:1,data:{}});
   Object.assign(target.port,{FGuid:'target-port',FType:0,FSubType:1,data:{}});
   Object.assign(native,{FGuid:'edge-guid',FCell:edge});
   target.port.FCell.edges=[edge];
  }
  nativeLinks.push(native);
  source.port.FCell.edges=[edge];inside.push(dom);extraStates.set(edge,{shape:{node:dom}});return {source,target,edge,tid,dom,native,detach:()=>nativeLinks.splice(nativeLinks.indexOf(native),1)};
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
 return {adapter,page,request,reopened,crumb,showNodeInNavigation,renameByHand,variable:()=>{portTid=portTid.replace('_Data-','_Var-');port.FSubType=3;},mislabeledShape:()=>{alternatePortDom.getAttribute=()=>nodeTid+';Output_Var-3';duplicateShape=true;},tree:()=>{portTid=portTid.replace('_Data-','_DataTree-');},rename:(suffix='Output_Data-'+portIndex,keys='R_Segment')=>{const factor=node.FIconCls===NODE_TYPES['research.factor_analysis'].icon_class,regression=node.FIconCls==='bg-vendor-icon-linregression',cross=node.FIconCls===NODE_TYPES['transform.cross_table'].icon_class,excel=node.FIconCls===NODE_TYPES['imports.excel'].icon_class;nodeTid='MF;TF-1;Graph;'+(excel?'%ExcelPath%':factor?'Фактор._анализ:_X_Y_Z':cross?'cols:_Category;__rows:_'+keys+';__cells:_Amount':regression?'Линрегрессия:_Y_X1_X2_X3':'Квантование:_X');node.FLabel.FRawValue=excel?'%ExcelPath%':factor?'Фактор. анализ: X Y Z':cross?'cols: Category; rows: '+keys.replaceAll('_',' ')+'; cells: Amount':regression?'Линрегрессия: Y X1 X2 X3':'Квантование: X';portTid=nodeTid+';'+suffix;duplicateShape=true;},hideBody:()=>{bodyRendered=false;},showBody:()=>{bodyRendered=true;},changeDocument:()=>{preparation.id='foreign';},restLink,addService,binding:()=>readGraph(page,{request,types:NODE_TYPES,origin:'http://loginom.test',build:'7.4.2',read_bindings:true}),outline:()=>{outside.push(element(portTid),element(labelDom.getAttribute()));},duplicatePort:()=>{const copy=element(portTid);inside.push(copy);return ()=>inside.splice(inside.indexOf(copy),1);},read:()=>adapter.observe(request,Date.now()+1000),input:()=>{portTid='MF;TF-1;Graph;Calc;Input_Data-0';port.FType=0;},alternateShape:()=>{duplicateShape=true;},smallPort:(hit,away=0)=>{
  // The boxes of a live node inside a submodel at the scale 0.42: the page is 3 px away from the diagram, give or take the rounding.
  const box=(e,x,y,width,height)=>{e.getBoundingClientRect=()=>({x,y,width,height});};
  duplicateShape=true;graph.getCellAt=()=>hit;box(body,103.2,103.7,24,32);box(portDom,126.6,114.9+away,6,10);box(alternatePortDom,126.6,114.9,6,10);
  extraStates.set(node.FCell,{shape:{node:body},x:100,y:100,width:23.75,height:32.23});
  extraStates.set(port.FCell,{shape:{node:alternatePortDom},x:123.3,y:111.6,width:6.36,height:10.18});},wrongHit:(enabled=true)=>{wrongHit=enabled;},setPortSuffix:suffix=>{portTid=nodeTid+';'+suffix;},removeLink:link=>inside.splice(inside.indexOf(link.dom),1),losePortTid:()=>{portTid=null;},hide:()=>{rendered=false;},show:()=>{rendered=true;},paintWith:callback=>{onPaint=callback;},pausePaint:()=>{pausedPaint=true;},hideLabel:()=>{labelRendered=false;},port,node,labelDom};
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

test('historical input snapshot proves the exact rendered native edge and both port GUIDs',async()=>{
 const state=fixture(),link=state.restLink(false,false,true);
 const observed=await state.read();
 const snapshot=()=>readGraph(state.page,{request:state.request,types:NODE_TYPES,origin:'http://loginom.test',build:'7.4.2',
  capture_input_for:'rest',read_only:true});
 const {input_link,...graph}=structuredClone(await snapshot());
 assert.deepEqual(graph,structuredClone(observed));
 assert.deepEqual(input_link,{nodeId:'connection',portGuid:'source-port',inputPortGuid:'target-port',linkGuid:'edge-guid'});
 assert.equal(observed.input_link,undefined);
 link.native.FCell={...link.edge};
 assert.equal((await snapshot()).input_link,undefined);
});

test('the shared read-only graph has native endpoint GUIDs and does not rebind a manually renamed port',async()=>{
 const f=fixture(),link=f.restLink(true);
 const snapshot=()=>readGraph(f.page,{request:f.request,types:NODE_TYPES,origin:'http://loginom.test',build:'7.4.2',
   step_rebaseline:true,read_only:true,include_native_links:true});
 await f.read();
 assert.deepEqual(structuredClone((await snapshot()).native_links),[
  {source:'connection',output:'tree-port-0',target:'rest',input:'tree-port-1'},
 ]);
 f.renameByHand({alternate:true});
 f.removeLink(link);
 assert.equal((await snapshot()).native_links.length,1);
 link.detach();
 const fresh=structuredClone(await snapshot());
 assert.deepEqual(fresh.native_links,[]);
 assert.equal(fresh.nodes.find(node=>node.ref.node_id==='n').label,'Renamed Calculator');
 await assert.rejects(f.binding(),/Visible port identity is not rendered/);
});

test('the detailed schema snapshot has native endpoint GUIDs and does not rebind a manually renamed port',async()=>{
 const f=fixture(),link=f.restLink(true);
 const snapshot=()=>readGraph(f.page,{request:f.request,types:NODE_TYPES,origin:'http://loginom.test',build:'7.4.2',
   read_only:true,snapshot_details:true});
 await f.read();
 assert.deepEqual(structuredClone((await snapshot()).links),[
  {source:'connection',output:'tree-port-0',target:'rest',input:'tree-port-1'},
 ]);
 f.renameByHand({alternate:true});
 f.removeLink(link);
 assert.equal((await snapshot()).links.length,1);
 link.detach();
 const fresh=structuredClone(await snapshot());
 assert.deepEqual(fresh.links,[]);
 assert.equal(fresh.nodes.find(node=>node.guid==='n').label,'Renamed Calculator');
 await assert.rejects(f.binding(),/Visible port identity is not rendered/);
});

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
for(const [name,hit] of [['a link',{edge:true}],['nothing',null]])test('an alternate SVG of a small port with '+name+' at its centre is bound by its place beside the body',async()=>{
 const f=fixture();f.smallPort(hit);
 assert.deepEqual(Array.from((await f.read()).nodes[0].outputs),[0]);
 const neighbour=fixture();neighbour.smallPort(hit,12);
 await assert.rejects(neighbour.read(),/Visible port identity is not rendered/);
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
test('a connection link of any other type names its two native nodes, never its captions',async()=>{
 for(const icon of ['bg-vendor-icon-postgresunidacdbconnection','bg-vendor-icon-1cv8connection','bg-vendor-icon-modelconnectionreference']){
  const f=fixture(),link=f.restLink();link.source.node.FIconCls=icon;link.native.FCell=link.edge;
  const g=structuredClone(await f.read());
  assert.deepEqual(g.foreign_links,[link.tid]);assert.equal(g.rest_connection_links,undefined);
  assert.deepEqual(g.foreign_link_ends,[{source:'connection',target:'rest'}]);
 }
 const typed=fixture(),rest=typed.restLink();rest.native.FCell=rest.edge;
 assert.deepEqual(structuredClone(await typed.read()).foreign_link_ends,[{source:'connection',target:'rest'}]);
 assert.equal((await fixture().read()).foreign_link_ends,undefined);
 for(const change of [l=>{l.native.FCell={...l.edge};},l=>l.detach(),l=>{l.native.FSourcePort={parent:{FGuid:'connection'}};},l=>{l.native.FTargetPort=undefined;}]){
  const f=fixture(),link=f.restLink();link.source.node.FIconCls='bg-vendor-icon-1cv8connection';link.native.FCell=link.edge;change(link);
  const g=await f.read();
  assert.equal(g.foreign_links.length,1);assert.equal(g.foreign_link_ends,undefined);
 }
});
test('an execution-order link is listed among the unknown links, and each of them names its own two nodes',async()=>{
 const f=fixture(),order=f.restLink(false,false,false,['Выгрузка','Итог']),database=f.restLink(false,false,false,['Сервер','Импорт']);
 // The live reading of «Порядок выполнения» (Loginom 7.4.2): Продажи|Output_Order|Итог|Input_Order.
 for(const [end,suffix] of [['source','Output_Order'],['target','Input_Order']]){const tid='MF;TF-1;Graph;'+order[end].node.FGuid+';'+suffix;order[end].dom.getAttribute=()=>tid;}
 order.tid='MF;TF-1;Graph;Выгрузка|Output_Order|Итог|Input_Order';order.dom.getAttribute=()=>order.tid;
 for(const link of [order,database])link.native.FCell=link.edge;
 // The captions and the GUIDs sort in opposite directions.
 order.source.node.FGuid='z-export';order.target.node.FGuid='z-total';database.source.node.FGuid='a-server';database.target.node.FGuid='a-import';
 database.source.node.FIconCls='bg-vendor-icon-postgresunidacdbconnection';
 const g=structuredClone(await f.read());
 assert.deepEqual(g.foreign_links,[order.tid,database.tid]);
 assert.deepEqual(g.foreign_link_ends,[{source:'z-export',target:'z-total'},{source:'a-server',target:'a-import'}]);
 assert.deepEqual(g.links,[]);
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

// LAB-852-I: own Done changes the caption before the port SVG is rebound.
for(const icon of ['bg-vendor-icon-calcvariables','bg-vendor-icon-datatovariables'])test('owned variable source caption redraw rebinds only the fresh native port: '+icon,async()=>{
 const f=fixture();f.variable();f.node.FIconCls=icon;await f.read();
 f.rename('Output_Var-0');
 const after=f.labelDom.getAttribute().replace(';Label;Label','');
 f.page[Symbol.for('loginom-dock.operation-receipts.v1')]=new Map([['own-done',JSON.stringify({state:'completed',outcome:{
  status:'SUCCEEDED',action_key:'ui.act',cleanup_complete:true,
  output:{prepared_node_context:{verified:true,document_id:'doc',workflow_id:'wf',node_id:'n',surface:'graph',tid:after}},
  trace:[{event:'wizard_finish_graph_verified',previous_owner:{tid:'crumb>Calc'},node:{part:'body',node_label:after.split(';Graph;')[1]}}]
 }})]]);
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
 f.page[Symbol.for('loginom-dock.operation-receipts.v1')]=new Map(invalid==='missing'?[]:[['own-done',JSON.stringify(entry)]]);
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
test('replacement recovery keeps its native output after the automatic caption redraw',async()=>{
 const f=fixture({portIndex:1});f.node.FIconCls=NODE_TYPES['transform.replace_columns'].icon_class;
 await f.read();
 f.renameByHand({alternate:true});
 const graph=await f.binding();
 assert.equal(graph.nodes[0].ref.node_id,'n');
 assert.equal(graph.nodes[0].label,'Renamed Calculator');
 assert.deepEqual(Array.from(graph.native_bindings[0].outputs),[1]);
 for(const change of [g=>g.wrongHit(),g=>g.duplicatePort(),g=>{g.port.FGuid='other';},g=>g.setPortSuffix('Output_Data-0')]){
  const g=fixture({portIndex:1});g.node.FIconCls=f.node.FIconCls;
  await g.read();g.renameByHand({alternate:true});change(g);
  await assert.rejects(g.binding(),/Visible port identity is not rendered/);
 }
});

test('Variables to Table keeps its native output after its automatic caption redraw',async()=>{
 // B10 13/1: «Переменные в таблицу» became «В столбцы: threshold_q (+5)» between two operations; its output SVG
 // lost data-tid and the release proof refused «Visible port identity is not rendered».
 const icon=NODE_TYPES['variables.to_table'].icon_class;
 const f=fixture({portIndex:0});f.node.FIconCls=icon;
 await f.read();
 f.renameByHand({alternate:true});
 const graph=await f.binding();
 assert.equal(graph.nodes[0].ref.node_id,'n');
 assert.deepEqual(Array.from(graph.native_bindings[0].outputs),[0]);
 for(const change of [g=>g.wrongHit(),g=>g.duplicatePort(),g=>{g.port.FGuid='other';},g=>g.setPortSuffix('Output_Data-1')]){
  const g=fixture({portIndex:0});g.node.FIconCls=icon;
  await g.read();g.renameByHand({alternate:true});change(g);
  await assert.rejects(g.binding(),/Visible port identity is not rendered/);
 }
});

test('recovery reads the same graph with its renamed node selected in navigation',async()=>{
 const node={document_id:'doc',workflow_id:'wf',node_id:'n'};
 for(const fault of [null,'ancestor','node','data','component']){
  const f=fixture();f.node.FIconCls=NODE_TYPES['transform.replace_columns'].icon_class;
  await f.read();f.renameByHand({alternate:true});
  const {tree,tail}=f.showNodeInNavigation();
  if(fault==='ancestor')f.crumb.textContent='Other scenario';
  if(fault==='node')tree.FGuid='other';
  if(fault==='data')tree.FModelNode={};
  if(fault==='component')tail.id='unbound';
  const receipt={status:'AMBIGUOUS',action_key:'ui.act',effect_possible:true,cleanup_complete:true,
   error:{code:'WIZARD_CONTEXT_CHANGED'},trace:[{event:'ui_gesture_applied',verb:'finish_wizard'}]};
  const operation={deadline:Date.now()+10000,lastReceipt:{id:'apply:n1'},nodeTargetAdapter:f.adapter,
   nodeApply:{pending:{phase:'output_mapping'},node,request:{...f.request,target:{type:'transform.replace_columns'}}}};
  const inspect=()=>releasePendingNode({operation,readReceipt:async()=>({state:'completed',receipt}),
   channel:{observe:async()=>({wizard:{status:'absent'},prepared_node_context:{...node,verified:true,surface:'graph',locked:false},
    ui:{dialogs:[],masks:[]}})}});
  if(fault){await assert.rejects(inspect(),/Workflow navigation changed/);continue;}
  const released=await inspect();
  assert.equal(released.cleanup_complete,true);
  assert.equal(released.graph.nodes[0].ref.node_id,node.node_id);
  assert.deepEqual(Array.from(released.graph.nodes[0].outputs),[0]);
  await assert.rejects(f.binding(),/Workflow navigation changed/);
 }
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

// D12 (A10): a caption may contain '|' («Замена_(перем.):_limit|Единственный»).
// The link TID splits only at a known caption and its own port, exactly once.
for(const ids of [['Замена_(перем.):_limit|Единственный','Приёмник'],['Источник','Приёмник|Output_Data-0|x']])
test('a table link whose caption contains a vertical bar is read with its exact endpoints: '+ids.join(' → '),async()=>{
 const f=fixture();f.restLink(false,false,true,ids);
 const graph=await f.read();
 assert.deepEqual(JSON.parse(JSON.stringify(graph.links.map(({source,output,target,input})=>({source,output,target,input})))),[{source:ids[0],output:0,target:ids[1],input:0}]);
 assert.deepEqual(JSON.parse(JSON.stringify(graph.foreign_links)),[]);
});

test('a link TID with two valid caption splits is foreign, not a guessed link',async()=>{
 const f=fixture();
 // «A» → «B|Output_Data-0|C» and «A|Output_Data-0|B» → «C» render the same TID.
 f.restLink(false,false,true,['A','B|Output_Data-0|C']);f.restLink(false,false,true,['A|Output_Data-0|B','C']);
 const graph=await f.read();
 assert.deepEqual(JSON.parse(JSON.stringify(graph.links)),[]);
 const tid='MF;TF-1;Graph;A|Output_Data-0|B|Output_Data-0|C|Input_Data-0';
 assert.deepEqual(JSON.parse(JSON.stringify(graph.foreign_links)),[tid,tid]);
});

test('D63 first observation binds a repainted variables port through its tagged twin and native cell only',async()=>{
 const f=fixture({portIndex:4});f.variable();f.alternateShape();
 const node=(await f.read()).nodes[0];
 assert.equal(node.variable_outputs.length,1);assert.equal(node.variable_outputs[0].native_index,4);
 assert.equal((await f.binding()).native_bindings[0].variable_outputs[0].port_guid,'port-guid');
 for(const [name,change] of [['foreign hit',f=>f.wrongHit()],['duplicate tid',f=>f.duplicatePort()],['no tagged twin',f=>f.losePortTid()],
  ['Data suffix',f=>f.setPortSuffix('Output_Data-4')],['Input_Var on an output',f=>f.setPortSuffix('Input_Var-4')],['control suffix',f=>f.setPortSuffix('Input_ControlVar')],
  ['foreign node suffix',f=>f.setPortSuffix('Other;Output_Var-4')],['no native guid',f=>{f.port.FGuid=null;}],['wrong subtype',f=>{f.port.FSubType=9;}]]){
  const invalid=fixture({portIndex:4});invalid.variable();invalid.alternateShape();change(invalid);
  await assert.rejects(invalid.read(),/Visible port identity|Variable port native identity|Port identity belongs/,name);
 }
 const input=fixture({portIndex:4});input.variable();input.input();input.setPortSuffix('Input_Var-4');input.alternateShape();
 assert.equal((await input.read()).nodes[0].variable_inputs.length,1);
 const wrong=fixture({portIndex:4});wrong.variable();wrong.input();wrong.setPortSuffix('Output_Var-4');wrong.alternateShape();
 await assert.rejects(wrong.read(),/Visible port identity/);
});
