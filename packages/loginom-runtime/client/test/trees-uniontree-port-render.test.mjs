import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readGraph} from '../lib/node-target-browser.mjs';
import {NODE_TYPES} from '../lib/node-contracts.mjs';

function unionTreeGraph(){
 const prefix='MF;TF-1',origin='http://loginom.test',build='7.4.2';
 const elements=new Map(),drawing=new Map();
 const element=tid=>{
  const dom={getAttribute:()=>tid,textContent:'Scenario',getBoundingClientRect:()=>({width:10,height:10}),
   classList:{contains:()=>true}};
  elements.set(tid,dom);
  return dom;
 };
 const shape=(cell,tid)=>drawing.set(cell,{shape:{node:element(tid)}});

 const graphPrefix=prefix+';Graph;';
 const tab=element('tab'),crumb=element('crumb'),container=element(prefix+';ModelForm;cmpDiagram');
 container.contains=dom=>{
  const tid=dom.getAttribute();
  return tid.startsWith(graphPrefix)&&elements.get(tid)===dom;
 };
 container.querySelectorAll=()=>[...elements.values()].filter(container.contains);
 const document={querySelectorAll:selector=>selector.startsWith('[data-tid^=')?[crumb]:
  [...elements.values()].filter(dom=>selector==='[data-tid='+JSON.stringify(dom.getAttribute())+']')};

 const addNode=({id,name=id,icon,suffix,guid,direction,subtype,position})=>{
  const tid=graphPrefix+name;
  const node={FGuid:id,FIconCls:icon,FCell:{geometry:{x:position,y:position}}};
  const port={FGuid:guid,data:{},FType:direction,FSubType:subtype,parent:node,FCell:{parent:node.FCell,visible:true}};
  node.FPorts=[{FCollection:[port]}];
  node.FLabel={parent:node,FCell:{parent:node.FCell,visible:name==='Calc'},FRawValue:name==='Calc'?name:'Arbitrary label'};
  if(node.FLabel.FCell.visible)drawing.set(node.FLabel.FCell,{text:{node:element(tid+';Label;Label')}});
  shape(node.FCell,tid);
  shape(port.FCell,tid+';'+suffix);
  return {node,port};
 };
 const calc=addNode({id:'n',name:'Calc',icon:'bg-vendor-icon-calcdata',suffix:'Output_Data-0',guid:'port-guid',
  direction:1,subtype:1,position:10});
 const source=addNode({id:'connection',icon:'bg-vendor-icon-restclientconnection',suffix:'Output_DataTree-0',guid:'tree-port-0',
  direction:1,subtype:2,position:1});
 const target=addNode({id:'rest',icon:'bg-vendor-icon-uniontree',suffix:'Input_DataTree-3',guid:'tree-port-1',
  direction:0,subtype:2,position:1});
 const edge={source:source.port.FCell,target:target.port.FCell};
 source.port.FCell.edges=[edge];target.port.FCell.edges=[edge];
 shape(edge,graphPrefix+'connection|Output_DataTree-0|rest|Input_DataTree-3');
 const native={FGuid:'tree-link',FSourcePort:source.port,FTargetPort:target.port,FCell:edge};

 class PackageTreeNode{}
 class WorkFlowTreeNode{}
 class ModelForm{}
 const packageNode=new PackageTreeNode(),workflowNode=Object.assign(new WorkFlowTreeNode(),{ParentNode:packageNode});
 const model=Object.assign(new ModelForm(),{FCreateDraggedNodeStarted:false,FDraggingOverGraph:false,FDiagram:{
  FmxGraph:{container,view:{getState:cell=>drawing.get(cell)}},
  FNodes:{FCollection:[calc.node,source.node,target.node]},FLinks:{FCollection:[native]},
 }});
 const controller={Node:{data:{node:workflowNode}},FController:model};
 const app={Version:build,PackageTreeNode,WorkFlowTreeNode,ModelForm,
  Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:controller})}}}}}};
 const preparation={id:'doc',document,receipts:new Map([['p',{phase:'verified',workflowId:'wf',packageNode,tab}]])};
 const context=vm.createContext({document,location:{origin},bg:{app},__loginomDockPreparationV1:preparation,
  getComputedStyle:()=>({visibility:'visible'})});
 const page={evaluate:(fn,arg)=>vm.runInContext('('+fn.toString()+')('+JSON.stringify(arg)+')',context)};
 const request={document_id:'doc',workflow_ref:{workflow_id:'wf',prefix,tab_tid:'tab',navigation_path:[{tid:'crumb',label:'Scenario'}]}};
 return {page,request,target,native};
}

test('UnionTree graph reads the tree endpoints and rejects a stale native link with the same drawing',async()=>{
 const {page,request,native,target}=unionTreeGraph();
 const read=()=>readGraph(page,{request:{...request,target:{kind:'existing',type:'trees.union'}},
  types:NODE_TYPES,origin:'http://loginom.test',build:'7.4.2'});
 const graph=structuredClone(await read());
 assert.deepEqual(graph.nodes.find(n=>n.type==='trees.union').tree_input_ports,[{port:0,native_index:3,port_guid:'tree-port-1'}]);
 assert.deepEqual(graph.links,[{source:'connection',output:0,target:'rest',input:0,source_port_guid:'tree-port-0',
  target_port_guid:'tree-port-1',native_link_guid:'tree-link'}]);
 native.FTargetPort={...target.port};
 await assert.rejects(read(),/UnionTree native link identity changed/);
});
