import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {NODE_TYPES} from '../lib/node-contracts.mjs';
import {readGraph} from '../lib/node-target-browser.mjs';
import {Document, Element} from './support/workspace-ui-fixture.mjs';

function fixture(type) {
 const origin='https://loginom.test',build='7.4.2',prefix='MF;TF-1';
 const breadcrumb={tid:prefix+';cnrNaviMode;b.s_Scenario',label:'Scenario'};
 const workflow_ref={workflow_id:'wf',prefix,tab_tid:'tab',navigation_path:[breadcrumb]};
 const request={document_id:'doc',workflow_ref};
 const document=new Document();
 const tab=new Element('div',{'data-tid':'tab',class:'x-tab-active'});
 const root=new Element('div',{'data-tid':prefix+';ModelForm;cmpDiagram'});
 document.body.append(tab,root,new Element('div',{'data-tid':breadcrumb.tid},breadcrumb.label));
 root.scrollLeft=0;
 root.scrollTop=0;

 const oldTid=prefix+';Graph;50%_/_50%',suffix=';Output_Data-0';
 const body=new Element('g',{'data-tid':oldTid});
 const label=new Element('g',{'data-tid':oldTid+';Label;Label'});
 const taggedPort=new Element('g',{'data-tid':oldTid+suffix});
 root.append(body,label,taggedPort);
 const node={FGuid:'node',FIconCls:NODE_TYPES[type].icon_class,FCell:{geometry:{x:120,y:120}}};
 node.FLabel={parent:node,FCell:{parent:node.FCell,visible:true},FRawValue:'50% / 50%'};
 const port={FGuid:'port',parent:node,FCell:{parent:node.FCell,visible:true},FType:1,FSubType:1,data:{}};
 node.FPorts=[{FCollection:[port]}];
 const states=new Map([
  [node.FCell,{shape:{node:body}}],
  [node.FLabel.FCell,{text:{node:label}}],
  [port.FCell,{shape:{node:taggedPort}}],
 ]);
 const graph={container:root,view:{getState:cell=>states.get(cell)},getCellAt:()=>port.FCell};

 class PackageTreeNode {}
 class WorkFlowTreeNode {}
 class ModelForm {}
 const packageNode=new PackageTreeNode();
 const workflow=Object.assign(new WorkFlowTreeNode(),{ParentNode:packageNode});
 const model=Object.assign(new ModelForm(),{
  FDiagram:{FmxGraph:graph,FNodes:{FCollection:[node]}},
  FCreateDraggedNodeStarted:false,FDraggingOverGraph:false,
 });
 const card={Controller:{FController:model,Node:{data:{node:workflow}}}};
 const app={Version:build,PackageTreeNode,WorkFlowTreeNode,ModelForm,
  Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>card}}}}}};
 const preparation={id:'doc',document,receipts:new Map([
  ['prepare',{phase:'verified',workflowId:'wf',packageNode,tab}],
 ])};
 const context=vm.createContext({document,location:{origin},bg:{app},__loginomDockPreparationV1:preparation,
  getComputedStyle:()=>({visibility:'visible'})});
 const page={evaluate:(fn,args)=>vm.runInContext('('+fn.toString()+')('+JSON.stringify(args)+')',context)};

 return {node,port,graph,root,taggedPort,
  read:()=>readGraph(page,{request,types:NODE_TYPES,origin,build,read_bindings:true}),
  cancel(){
   const newTid=prefix+';Graph;8_/_4';
   body.attrs['data-tid']=newTid;
   label.attrs['data-tid']=newTid+';Label;Label';
   taggedPort.attrs['data-tid']=newTid+suffix;
   node.FLabel.FRawValue='8 / 4';
   // After Cancel, the native cell points at the alternate SVG without data-tid.
   states.get(port.FCell).shape.node=root.append(new Element('g'));
  },
 };
}

for(const type of ['preprocessing.sampling','preprocessing.data_partition']){
 test(type+' binds the same output on the graph after Cancel changes the caption',async()=>{
  const f=fixture(type);
  const before=await f.read();
  assert.equal(before.nodes[0].label,'50% / 50%');
  f.cancel();

  const after=await f.read();
  assert.equal(after.complete,true);
  assert.deepEqual(after.nodes[0].ref,before.nodes[0].ref);
  assert.equal(after.nodes[0].label,'8 / 4');
  assert.deepEqual([...after.nodes[0].outputs],[0]);
  assert.deepEqual([...after.native_bindings[0].outputs],[0]);
 });
}

for(const [fault,change] of [
 ['foreign node GUID',f=>{f.node.FGuid='other-node';}],
 ['foreign port owner',f=>{f.port.parent={};}],
 ['foreign port GUID',f=>{f.port.FGuid='other-port';}],
 ['foreign hit-test cell',f=>{f.graph.getCellAt=()=>f.node.FCell;}],
 ['changed port suffix',f=>{f.taggedPort.attrs['data-tid']=f.taggedPort.getAttribute('data-tid').replace(/-0$/,'-1');}],
 ['duplicate rendered TID',f=>{f.root.append(new Element('g',f.taggedPort.attrs));}],
]){
 test('Cancel caption rebinding refuses '+fault,async()=>{
  const f=fixture('preprocessing.data_partition');
  await f.read();
  f.cancel();
  change(f);

  await assert.rejects(f.read(),/Visible port identity is not rendered/);
 });
}
