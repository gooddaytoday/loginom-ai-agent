import vm from 'node:vm';
import {makeNodePortOutputCode} from '../../lib/node-port-output.mjs';

export const portGuid='11111111-1111-1111-1111-111111111111';
export const execution={verified:true,cleanup_complete:true,status:'completed',owner_verified:true,execution_id:'doc:root:1',group_id:'1',process_id:'1.1',process_record_id:'child'};
export function fixture({rows=[[{constructor:{name:'Int64'},toString:()=> '9007199254740993'},1.2345678901234567,'']],types=[4,3,5],clock,treeOutput=false,treeRows=1,batch,getValueAsString}={}) {
 const binding={document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'MF;TF-1;cnrNaviMode;b.s_Scenario',label:'Scenario'}]},node:{document_id:'doc',workflow_id:'flow',node_id:'node'}};
 const rpcCalls=[],uiCalls=[],disposed=[],elements=new Map();
 const el=tid=>{const e={id:tid,getAttribute:k=>k==='data-tid'?tid:null,classList:{contains:k=>k==='x-tab-active'},getBoundingClientRect:()=>({width:100,height:100}),contains:x=>e===x||e.children?.includes(x)};elements.set(tid,e);return e;};
 const crumb=el('MF;TF-1;cnrNaviMode;b.s_Scenario');crumb.textContent='Scenario';
 const tab=el(binding.workflow_ref.tab_tid),graph=el('MF;TF-1;ModelForm;cmpDiagram'),body=el('MF;TF-1;Graph;Import'),portDom=el(body.id+(treeOutput?';Output_DataTree-0':';Output_Data-0'));
 portDom.querySelectorAll=()=>[{getAttribute:k=>k==='href'?'/output_table_active.svg':null}];graph.children=[body,portDom];
 class PackageTreeNode{};class WorkFlowTreeNode{};class ModelForm{};
 const packageNode=new PackageTreeNode(),workflow=Object.assign(new WorkFlowTreeNode(),{ParentNode:packageNode}),session={};
 const proxy=(name,values)=>({...values,dispose:async()=>{disposed.push(name);}});
 const helper={FBaseProxy:null,$FData:null,$FCacheInitialized:false};
 const columnItems=types.map((type,i)=>proxy(['integerColumn','realColumn','stringColumn'][i]??'column'+i,{get_Name:async()=> ['I','R','S'][i]??'C'+i,get_DisplayName:async()=> ['I','R','S'][i]??'C'+i,get_DataType:async()=>type}));
 const integerColumn=columnItems[0],columns=proxy('columns',{get_Count:async()=>types.length,getItem:async i=>columnItems[i]});
 const dataSource=proxy('dataSource',{$S:session,$:{$OW:0,$O:10,$I:116},$FHelper:helper,get_RowCount:async()=>rows.length,get_Columns:async()=>columns,
  AsVariant:async(row,col)=>{rpcCalls.push([row,col]);helper.$FCacheInitialized=true;helper.$FData??={};return rows[row][col];}});helper.FBaseProxy=dataSource;
 if(batch)dataSource.$.$I=71;
 if(treeOutput){
  dataSource.$.$I=83;
  const scalar=proxy('leaf',{get_Name:async()=> 'flag',get_DisplayName:async()=> 'Flag',get_IsContainer:async()=>false,get_IsArray:async()=>false,get_DataType:async()=>1});
  const children=proxy('treeChildren',{get_Count:async()=>1,getItem:async()=>scalar});
  const treeRoot=proxy('treeRoot',{get_Name:async()=> 'Root',get_DisplayName:async()=> 'Root',get_IsContainer:async()=>true,get_IsArray:async()=>treeRows>1,get_SubNodes:async()=>children});
  const reader=proxy('treeReader',{GetRowCount:async()=>treeRows,GetContainerExists:async()=>true,AsVariant:async()=>false});
  dataSource.get_RootNodeDef=async()=>treeRoot;dataSource.GetReader=async()=>reader;
 }
 const output=proxy('output',{$S:session,$:{$OW:0,$O:9},QueryInterface:async()=>dataSource});
 const node={FGuid:'node',FCell:{},FStatus:1,FRunning:false,FLocked:false,data:{$S:session}};
 const port={FGuid:portGuid,FCell:{},FStatus:1,FType:1,FSubType:1,FParam:0,FPortIndex:0,parent:node,data:{$S:session,get_Output:async()=>output}};node.FPorts=[{FCollection:[port]}];
 if(treeOutput){port.FSubType=4;port.FCell.parent=node.FCell;}
 const d={FNodes:{FCollection:[node]},FmxGraph:{container:graph,view:{getState:cell=>({shape:{node:cell===node.FCell?body:portDom}})},getSelectionCells:()=>[node.FCell]}};
 const model=Object.assign(new ModelForm(),{FDiagram:d});
 const child={internalId:'child',data:{id:'1.1',Status:3,ErrorDetails:'',ModelNode:node.data},childNodes:[]};
 const group={internalId:'group',data:{id:'1',Status:3,ErrorDetails:'',loaded:true},childNodes:[child]};
 const root={internalId:'root',data:{loaded:true},childNodes:[group]},store={getRoot:()=>root,isLoading:()=>false};
 const tree=el('ConsoleForm;ProgressForm;trpProgress;treepanel;tree');
 const prep={document:null,id:'doc',receipts:new Map([['prepared',{phase:'verified',workflowId:'flow',tab,packageNode,nodeTargetWorkflowNode:workflow}]])};
 const document={querySelectorAll:q=>{if(q.startsWith('[data-tid^='))return [crumb];const tid=JSON.parse(q.slice(10,-1));return elements.has(tid)?[elements.get(tid)]:[];}};prep.document=document;
 const app={Version:'7.4.2',PackageTreeNode,WorkFlowTreeNode,ModelForm,Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:model,Node:{data:{node:workflow}}}})}}}}}};
 const context=vm.createContext({document,bg:{app,IBGDataSource:{},IBGDataTree:{__riid:83},rpc:{TIBGDataSourceRpcCachedInternal_Proxy:{GetValues:batch},TIBGDataSource_Proxy:{prototype:{GetValueAsString:getValueAsString}}}},Out:class {},location:{origin:'http://example.test'},__loginomDockPreparationV1:prep,Ext:{getCmp:id=>id===tree.id?{getStore:()=>store}:null},TextEncoder,getComputedStyle:()=>({visibility:'visible'}),Date:clock?class extends Date{static now(){return clock.now;}}:Date});
 const page={evaluate:async(fn,arg)=>structuredClone(await vm.runInContext('('+fn.toString()+')('+JSON.stringify(arg)+')',context))};
 return {page,binding,el,graph,diagram:d,columnItems,columns,node,port,portDom,integerColumn,dataSource,helper,child,group,root,store,output,disposed,rpcCalls,uiCalls,run:request=>vm.runInNewContext('('+makeNodePortOutputCode(binding,request,{origin:'http://example.test',build:'7.4.2',deadline:Date.now()+10000})+')')(page)};
}
