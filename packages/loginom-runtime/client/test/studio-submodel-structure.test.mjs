import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext,runInContext} from 'node:vm';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {createBridge} from '../lib/bridge.mjs';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {closeManagedResources} from '../../src/managed-resources-close.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {origin,Page} from './support/workspace-ui-fixture.mjs';
import {createBundledSkillFixture} from './support/bundled-skill-fixture.mjs';

const op=()=>findStudioOp('dock_submodel_structure');
const prefix='MF;TF-1', wizardTid=prefix+';WizrdMCF', form=wizardTid+';GenericModelComponentWizard', grid=form+';grdModelPorts';
const scope={document_id:'doc',workflow_id:'wf'};
const portRequest={...scope,operation_id:'port',mode:'configure_port',node_id:'submodel',direction:'input',port_kind:'table',name:'Sales'};
class InheritancePort {
  constructor(id) {
    this.FGuid=id;
    this.parent={};
  }
}
class InheritanceLink {
  constructor(id) {
    this.FGuid=id;
    this.FSourcePort=new InheritancePort('inheritance-source');
    this.FTargetPort=new InheritancePort('inheritance-target');
  }
}

function fixture(t,{loseStructure=false,loseDone=false,loseClose=false,confirmClose=false,modalMask=false,
  changeConfirmation,failRestore=false,rejectNext=false,initialPorts=[],modelQueueWaits=0,toolbarWaits=0,
  exportInheritanceLink=true,separateOrderPorts=false,extraBoundaryPort=false}={}) {
  const page=new Page(), app=page.app, gestures=[], handlers=new Map(), ext=new Map();
  let waitTicks=0, toolbarReadyAt=0;
  const add=(parent,tid,handler,text='',klass='')=>{
    const e=page.add(handler?'button':'div',tid,text,{x:40+handlers.size*24,y:110,width:20,height:20},parent);
    e.attrs.class=klass;
    Object.defineProperty(e,'innerText',{get:()=>e.textContent});
    if (handler) {
      handlers.set(e,handler);
      e.click=handler;
    }
    return e;
  };
  const makeNode=(id,generic=false,offscreen=false)=>{
    const shape=page.add('g',prefix+';Graph;'+id,'',{
      x:offscreen?1400:200,y:300,left:offscreen?1400:200,right:offscreen?1420:220,top:300,bottom:320,width:20,height:20});
    const {model,byTid}=page.graphModels.values().next().value;
    const node=byTid.get(shape.getAttribute('data-tid'));
    node.FGuid=id;
    node.data={key:id};
    node.FIconCls=generic?'bg-vendor-icon-modelgeneric':'bg-vendor-icon-groupdata';
    return {shape,node,model};
  };
  const {node:submodel,model}=makeNode('submodel',true);
  const {node:sourceNode}=makeNode('source');
  const root=model.FDiagram.FmxGraph.container, diagram=model.FDiagram, graph=diagram.FmxGraph;
  Object.assign(root.box,{left:0,right:1000,top:50,bottom:750});
  root.scrollLeft=16;
  root.scrollTop=20;
  const view=graph.view;
  Object.assign(view,{scale:1,translate:{x:12,y:14},scaleAndTranslate(scale,x,y){
    gestures.push('restore');
    if (failRestore) {failRestore=false;throw Error('viewport restore reply lost');}
    view.scale=scale;
    view.translate={x,y};
  }});
  diagram.ScrollObjToVisible=()=>{gestures.push('reveal');graph.view.scale=.7;root.scrollLeft=350;};
  let selected=[], selectionCalls=0;
  diagram.SelectItems=(nodes,notes)=>{
    assert.deepEqual([...notes],[]);
    selectionCalls++;
    selected=[...nodes];
    toolbarReadyAt=waitTicks+toolbarWaits;
  };
  diagram.GetSelectedNodes=()=>selected;
  diagram.GetSelectedAnnotations=()=>[];
  const nodes=diagram.FNodes.FCollection, links=diagram.FLinks.FCollection;
  app.Version='7.4.2';
  app.PackageTreeNode=class PackageTreeNode {};
  app.WorkFlowTreeNode=class WorkFlowTreeNode {};
  app.ModelGenericNodeTreeNode=class ModelGenericNodeTreeNode {};
  app.WizardTreeNode=class WizardTreeNode {};
  const pkg=Object.assign(new app.PackageTreeNode(),{ReadOnly:false});
  const workflow=Object.assign(new app.WorkFlowTreeNode(),{ParentNode:pkg});
  const subtrees=new Map();
  const collection=values=>({Count:values.length,Items:i=>values[i]});
  const attach=(node,innerIds,innerLinks=0)=>{
    const tree=Object.assign(new app.ModelGenericNodeTreeNode(),{FGuid:node.FGuid,FModelNode:node.data,ParentNode:workflow});
    const inner=Object.assign(new app.WorkFlowTreeNode(),{ParentNode:{ParentNode:tree},
      FWorkFlow:{Nodes:collection(innerIds.map(Guid=>({Guid}))),ServiceNodes:collection([{},{}]),
        Links:collection(Array(innerLinks)),ServiceLinks:collection([]),Annotations:collection([])}});
    tree.UnitTreeNode={WorkflowNode:inner};
    subtrees.set(node.data,tree);
    return tree;
  };
  const nodeTree=attach(submodel,['inside']);
  const controller={Node:{data:{node:workflow}},FController:model};
  const card={Controller:controller};
  const conn={Connected:true,UserName:'worker',Session:{}};
  const main=app.Application.FInstance.FMainForm;
  main.Items.Workspace.getActiveTab=()=>card;
  main.FMapTree={FServerConnection:conn,FindInNodesLocator:value=>subtrees.get(value)};
  model.FView={el:{dom:page.document.body}};
  model.Items={};
  const modelFormQueue={get IsEmpty(){return waitTicks>=modelQueueWaits;}};
  if (modelQueueWaits) {
    const userFormView={[Symbol('LockQueues')]:{
      [Symbol('ModelFormQueue')]:modelFormQueue,
      [Symbol('UpdateManagerQueue')]:{isEmpty:false,FLast:{}},
    }};
    model.GetUserFormView=()=>userFormView;
  }
  let action='expand';
  let committed=structuredClone(initialPorts), draft=[], selectedRow, wizard, wizardForm, gridElement, menu, nameField, labelField;
  let error;
  const resetGraph=()=>{
    wizard.remove();
    controller.FController=model;
    controller.Node.data.node=workflow;
    selected=[];
  };
  const addControl=(name,handler)=>{
    const el=add(page.document.body,prefix+';ModelForm;'+name,handler);
    model.Items[name]={el:{dom:el},get disabled(){return waitTicks<toolbarReadyAt;}};
  };
  const connect=(from,to,id='link',kind=1)=>{
    const port=(node,FType)=>({parent:node,FType,FSubType:kind,FGuid:node.FGuid+'-'+FType});
    const source=port(from,1),target=port(to,0);
    from.FPorts[1].FCollection.push(source);
    to.FPorts[0].FCollection.push(target);
    links.push({FGuid:id,FSourcePort:source,FTargetPort:target});
  };
  addControl('btnComposeExpandGenericModel',()=>{
    gestures.push(action);
    if (!modelFormQueue.IsEmpty) return;
    if (action==='collapse') {
      const moved=selected.map(n=>n.FGuid);
      const shell=makeNode('new-submodel',true).node;
      if (separateOrderPorts) {
        shell.FOrderInputPort={parent:shell,FType:0,FSubType:9,FGuid:'order-in'};
        shell.FOrderOutputPort={parent:shell,FType:1,FSubType:9,FGuid:'order-out'};
      }
      if (extraBoundaryPort) {
        shell.FPorts[1].FCollection.push({parent:shell,FType:1,FSubType:1,FGuid:'unoccupied-data'});
      }
      const internal=links.filter(l=>moved.includes(l.FSourcePort.parent.FGuid) && moved.includes(l.FTargetPort.parent.FGuid));
      attach(shell,moved,internal.length);
      links.splice(0,links.length,...links.filter(l=>!internal.includes(l)));
      for (const link of links) {
        const key=moved.includes(link.FSourcePort.parent.FGuid) ? 'FSourcePort' : 'FTargetPort';
        const port=link[key];
        if (!moved.includes(port.parent.FGuid)) continue;
        if (separateOrderPorts && port.FSubType===9) {
          link[key]=port.FType===0?shell.FOrderInputPort:shell.FOrderOutputPort;
          continue;
        }
        const boundaryPort={...port,parent:shell,FGuid:shell.FGuid+'-'+link.FGuid};
        shell.FPorts[port.FType].FCollection.push(boundaryPort);
        link[key]=boundaryPort;
      }
      nodes.splice(0,nodes.length,...nodes.filter(n=>!moved.includes(n.FGuid)));
    } else {
      const {shape}=makeNode('inside');
      shape.attrs['data-tid']=prefix+';Graph;source';
      nodes.splice(nodes.indexOf(submodel),1);
    }
    if (loseStructure) {loseStructure=false;throw Error('lost structure gesture reply');}
  });
  const labels=['Таблица','Переменные','Дерево данных'];
  const renderPorts=()=>{
    gridElement.children.slice().filter(e=>e.portRow).forEach(e=>e.remove());
    for (const [index,d] of draft.entries()) {
      if (!d.internalId) d.internalId='row-'+index;
      const row=add(gridElement,null,null);
      row.portRow=true;
      d.element=row;
      add(row,form+';colName_'+index,()=>{
        selectedRow=d;
        nameField=add(gridElement,grid+';roweditor;colName_cbx',null);
        page.add('input',null,'',undefined,nameField);
        labelField=add(gridElement,grid+';roweditor;colDisplayName_txt',null);
        page.add('input',null,'',undefined,labelField);
        add(wizard,'roweditorbuttons;update',()=>{
          d.Name=nameField.children[0].value;
          d.DisplayName=labelField.children[0].value||d.DisplayName;
          nameField.remove();labelField.remove();
        });
      });
      add(row,form+';colOptional_'+index,()=>{assert.equal(d.Caption,'Таблица');d.Optional=!d.Optional;},
        '',d.Caption==='Переменные'?'x-item-disabled':'');
    }
  };
  let closeReplyLost=false, confirmation;
  addControl('btnSetup',()=>{
    gestures.push('setup');
    wizard=add(page.document.body,wizardTid,null);
    wizardForm=add(wizard,form,null);
    gridElement=add(wizardForm,grid,null);
    gridElement.id='ports-grid';
    draft=structuredClone(committed);
    const store={isLoading:()=>false,getCount:()=>draft.length,getData:()=>({items:draft.map(d=>({data:d,isModel:true,internalId:d.internalId,element:d.element}))})};
    let readRows;
    store.getData=()=>({items:readRows=draft.map(d=>({data:d,isModel:true,internalId:d.internalId,element:d.element}))});
    ext.set(gridElement.id,{el:{dom:gridElement},getStore:()=>store,getView:()=>({
      getNode:r=>r.element,getRecord:e=>readRows.find(r=>r.element===e)})});
    const close=()=>{
      gestures.push('close');
      if (!confirmClose && !loseClose) return resetGraph();
      if (confirmClose) wizard.attrs.class='bg-mask-message';
      confirmClose=false;
      const shade=modalMask ? add(page.document.body,null,null,'','x-mask') : null;
      modalMask=false;
      const dialog=add(page.document.body,'msgbox',null,'','x-window');
      if (shade) {
        dialog.id='close-dialog';
        const component={el:{dom:dialog},modal:true,hidden:false,container:{dom:page.document.body}};
        component.zIndexManager={front:component,mask:{dom:shade,maskTarget:component.container}};
        ext.set(dialog.id,component);
      }
      const message=add(dialog,'msgbox;cnt;cnt',null,'Вы действительно хотите закрыть мастер настройки?');
      const button=add(dialog,'msgbox;tlb;yes',()=>{
        gestures.push('confirm-close');
        dialog.remove();
        shade?.remove();
        resetGraph();
      },'Да');
      confirmation={dialog,message,button};
      if (loseClose) {
        loseClose=false;
        closeReplyLost=true;
        throw Error('lost Close response');
      }
    };
    add(wizard,wizardTid+';btnClose',close);
    add(wizard,wizardTid+';btnNext',()=>{
      gestures.push('next');
      if (rejectNext) {
        error=add(page.document.body,'validation',null,'Переход запрещен','x-window');
        const ok=add(error,'validation-ok',()=>error.remove());
        page.context.bg.ext={errormessage:{ErrorMsg:{FInstance:{FMessageBox:{el:{dom:error},getButton:()=>({el:{dom:ok}})}}}}};
        return;
      }
      wizardForm.remove();
      add(wizard,wizardTid+';btnDone',()=>{
        gestures.push('done');
        committed=draft.map(({element,internalId,...d})=>d);
        resetGraph();
        if (loseDone) {loseDone=false;throw Error('lost Done response');}
      });
    });
    for (const direction of [0,1]) add(gridElement,grid+';tbl;GroupHeader;'+direction+';AddButton',()=>{
      menu=add(page.document.body,form+';mnAddSocket',null);
      for (const label of labels) add(menu,form+';mnAddSocket;'+label,()=>{
        gestures.push('add');
        draft.push({SocketType:direction,Caption:label,Name:'Default',DisplayName:'Default',Optional:label!=='Таблица'});
        menu.remove();renderPorts();
      },label);
    });
    renderPorts();
    controller.Node.data.node=Object.assign(new app.WizardTreeNode(),{ParentNode:nodeTree});
    controller.FController={FModelNode:nodeTree.FModelNode,FView:{el:{dom:wizard}}};
  });
  page.mouse.click=async(x,y)=>{
    const target=page.document.elementFromPoint(x,y);
    assert.ok(handlers.has(target),target?.getAttribute('data-tid'));
    return handlers.get(target)();
  };
  page.locator=selector=>({fill:async value=>{
    const tid=JSON.parse(selector.match(/\[data-tid=(.*?)\]/)[1]);
    const field=page.document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')[0];
    assert.ok(selectedRow);
    field.children[0].value=value;
  }});
  for (const name of ['Save','Save As']) addControl(name,()=>gestures.push(name));
  t.after(()=>assert.ok(!gestures.some(g=>g.startsWith('Save'))));
  const workflow_ref={workflow_id:'wf',prefix,tab_tid:page.tab.getAttribute('data-tid'),navigation_path:[]};
  const source={phase:'verified',workflowId:'wf',tab:page.tab,packageNode:pkg,boundPackagePath:null,
    request:JSON.stringify({session:'session'}),nodeTargetWorkflowNode:workflow,stepSession:{account:'worker',connection:conn,nativeSession:conn.Session}};
  const prep={id:'doc',document:page.document,receipts:new Map([['open',source]])};
  page.context.__loginomDockPreparationV1=prep;
  page.context.bg.selectAll=()=>null;
  page.context.bg.selectAsyncValue=async(value,_selector,read)=>read(value);
  page.context.Ext={getCmp:id=>ext.get(id)};
  page.context.mx={link:exportInheritanceLink?{InheritanceLink}:{}};
  page.location.pathname='/app/';
  let time=Date.now();
  page.context.Date={now:()=>time};
  page.evaluate=async(fn,arg)=>{
    if (closeReplyLost) throw Error('Original browser call disconnected');
    if (arg?.phase==='confirm_close' && changeConfirmation) {
      changeConfirmation({...confirmation,page,add,wizard,controller,conn,prep});
      changeConfirmation=undefined;
    }
    return typeof fn==='string'?runInContext(fn,page.context):runInContext('('+fn+')',page.context)(arg);
  };
  page.waitForTimeout=async ms=>{time+=ms;waitTicks++;};
  const state={status:'READY',document_id:'doc',workflow_ref,loginom_account:'worker',
    target:{loginom_build:'7.4.2'},package_ref:{path:null,read_only:false}};
  const runBrowser=async code=>{
    if (code.includes('function workspaceUiCapability(')) return {
      action_key:'workspace.observe',action_revision:'1',operation_id:'observe',phase:'observed',status:'SUCCEEDED',effect_possible:false,error:null,trace:[],
      output:{origin,loginom_build:'7.4.2',authenticated:true,workflow_ref,ui:{elements:[]}},
    };
    closeReplyLost=false;
    return structuredClone(await runInNewContext(code,{Date:{now:()=>time}})(page));
  };
  const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},now:()=>time,
    studioWorkspace:{metadata:{workspaceReady:true,sessionId:'session',workflowRef:workflow_ref,
      workspacePreparation:{operation_id:'open',state}},loginomUrl:origin+'/app/'},execute:runBrowser});
  return {runtime,gestures,nodes,links,graph,nodeTree,connect,sourceNode,submodel,makeNode,prep,state,runBrowser,
    useCollapse:()=>{action='collapse';},selections:()=>selectionCalls,ports:()=>committed};
}

test('SCN-09 collapses the requested selection and verifies only occupied boundary ports',async t=>{
  assert.ok(op()?.enabled({userProfile:true}));
  const f=fixture(t);
  const moved=f.makeNode('group').node;
  f.connect(f.sourceNode,moved);
  f.useCollapse();
  const result=await f.runtime.runStudioOp(op(),{...scope,operation_id:'collapse',mode:'collapse',node_ids:['group']});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.submodel_id,'new-submodel');
  assert.deepEqual(result.output.node_ids,['group']);
  assert.deepEqual(f.gestures,['collapse']);
});

test('SCN-09 waits for ModelFormQueue and collapses a linked pair even while UpdateManagerQueue is busy',async t=>{
  const f=fixture(t,{modelQueueWaits:2});
  const moved=f.makeNode('group').node;
  f.connect(f.sourceNode,moved);
  f.useCollapse();
  const result=await f.runtime.runStudioOp(op(),{...scope,operation_id:'collapse',mode:'collapse',node_ids:['source','group']});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.submodel_id,'new-submodel');
  assert.deepEqual(result.output.node_ids,['source','group']);
  assert.deepEqual(f.gestures,['collapse']);
});

function mixedChain(f) {
  const [a,b,c]=['A','B','C'].map(id=>f.makeNode(id).node);
  f.connect(a,b,'data',1);
  f.connect(b,c,'order',9);
  f.useCollapse();
}

test('SCNC-140 refuses a mixed path that leaves and re-enters the selection before selection or click',async t=>{
  const f=fixture(t);
  mixedChain(f);
  const originalLinks=f.links.map(link=>({...link}));

  const result=await f.runtime.runStudioOp(op(),{...scope,operation_id:'collapse',mode:'collapse',node_ids:['A','C']});

  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.message,'Collapsing this selection would create a cycle in the scenario graph');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(f.selections(),0);
  assert.deepEqual(f.gestures,[]);
  assert.deepEqual(f.links,originalLinks);
  assert.equal(f.prep.submodelStructureReceipts.has('collapse'),false);
});

for (const nodeIds of [['A','B'],['A','B','C']]) {
  test('SCNC-140 allows collapsing '+nodeIds.join(', '),async t=>{
    const f=fixture(t);
    mixedChain(f);
    const result=await f.runtime.runStudioOp(op(),{...scope,operation_id:'collapse',mode:'collapse',node_ids:nodeIds});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.node_ids,nodeIds);
    assert.deepEqual(f.gestures,['collapse']);
  });
}

test('SCNC-140 verifies collapse with a native order boundary port outside FPorts',async t=>{
  const f=fixture(t,{separateOrderPorts:true});
  mixedChain(f);

  const result=await f.runtime.runStudioOp(op(),{...scope,operation_id:'collapse',mode:'collapse',node_ids:['A','B']});

  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.submodel_id,'new-submodel');
  assert.deepEqual(result.output.node_ids,['A','B']);
  assert.deepEqual(f.gestures,['collapse']);
});

test('SCNC-140 leaves collapse unconfirmed when an ordinary boundary port is unoccupied',async t=>{
  const f=fixture(t,{separateOrderPorts:true,extraBoundaryPort:true});
  mixedChain(f);

  const result=await f.runtime.runStudioOp(op(),{...scope,operation_id:'collapse',mode:'collapse',node_ids:['A','B']});

  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.error.code,'SUBMODEL_STRUCTURE_UNCONFIRMED');
  assert.deepEqual(f.gestures,['collapse']);
});

for (const exportInheritanceLink of [true,false]) {
  const detection=exportInheritanceLink?'exported constructor':'native constructor names';
  test('SCNC-140 collapses a linked pair with native inheritance detected by '+detection,async t=>{
    const f=fixture(t,{exportInheritanceLink});
    mixedChain(f);
    const inheritance=new InheritanceLink('inheritance');
    f.links.push(inheritance);

    const result=await f.runtime.runStudioOp(op(),{...scope,operation_id:'collapse',mode:'collapse',node_ids:['A','B']});

    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.node_ids,['A','B']);
    assert.deepEqual(f.gestures,['collapse']);
    assert.ok(f.links.includes(inheritance));
    const {before,stamp}=f.prep.submodelStructureReceipts.get('collapse');
    const link={id:'inheritance',from:'inheritance-source',to:'inheritance-target'};
    assert.deepEqual(structuredClone(before.inheritance),[link]);
    assert.ok(JSON.parse(stamp)[2].includes(JSON.stringify(link)));
    assert.deepEqual(Array.from(before.edges,edge=>edge.id),['data','order']);
  });
}

test('SCN-09 refuses collapse without clicking when ModelFormQueue stays busy',async t=>{
  const f=fixture(t,{modelQueueWaits:Infinity});
  const moved=f.makeNode('group').node;
  f.connect(f.sourceNode,moved);
  f.useCollapse();
  const result=await f.runtime.runStudioOp(op(),{...scope,operation_id:'collapse',mode:'collapse',node_ids:['source','group']});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(f.gestures,[]);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

test('SCN-09 times out without clicking and restores the viewport when the toolbar stays disabled',async t=>{
  const f=fixture(t,{toolbarWaits:Infinity});
  f.makeNode('group',false,true);
  f.useCollapse();
  const result=await f.runtime.runStudioOp(op(),{...scope,operation_id:'collapse',mode:'collapse',node_ids:['group']});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.match(result.error.message,/deadline elapsed/);
  assert.equal(result.effect_possible,false);
  assert.deepEqual(f.gestures,['reveal','restore']);
  assert.equal(f.graph.view.scale,1);
  assert.equal(f.graph.container.scrollLeft,16);
});

test('SCN-10 verifies expanded nodes by GUID despite a shared drawing tid',async t=>{
  const f=fixture(t,{toolbarWaits:2});
  const result=await f.runtime.runStudioOp(op(),{...scope,operation_id:'expand',mode:'expand',node_id:'submodel'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.node_ids,['inside']);
  assert.deepEqual(f.nodes.map(n=>n.FGuid),['source','inside']);
});

for (const optional of [true,false]) test('SCN-34 commits and rereads a table input with Optional='+optional,async t=>{
  const f=fixture(t,{toolbarWaits:2});
  const result=await f.runtime.runStudioOp(op(),{...portRequest,display_name:'Sales Input',optional});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.port,{name:'Sales',display_name:'Sales Input',direction:'input',port_kind:'table',optional});
  assert.deepEqual(f.gestures,['setup','add','next','done','setup','close']);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

test('SCN-34 closes the masked readback wizard after its own confirmation',async t=>{
  const f=fixture(t,{confirmClose:true});
  const result=await f.runtime.runStudioOp(op(),{...portRequest,optional:true});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.output.port.optional,true);
  assert.equal(result.output.input_count,1);
  assert.equal(f.ports().length,1);
  assert.deepEqual(f.gestures,['setup','add','next','done','setup','close','confirm-close']);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

test('SCN-34 rejects required Variables before opening a wizard',async t=>{
  const f=fixture(t);
  const result=await f.runtime.runStudioOp(op(),{...portRequest,port_kind:'variables',optional:false});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.match(result.error.message,/always optional/);
  assert.deepEqual(f.gestures,[]);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

for (const rejectNext of [false,true]) test('SCN-34 closes and proves the input count after '+(rejectNext?'native Next rejection':'duplicate input'),async t=>{
  const initialPorts=[{SocketType:0,Caption:'Таблица',Name:rejectNext?'Existing':'Sales',DisplayName:'Original',Optional:false}];
  const f=fixture(t,{initialPorts,rejectNext,confirmClose:!rejectNext});
  const result=await f.runtime.runStudioOp(op(),{...portRequest,optional:true});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.match(result.error.message,rejectNext?/rejected.*Next/:/already exists/);
  assert.equal(result.output.input_count,1);
  assert.deepEqual(f.ports(),initialPorts);
  if (rejectNext) assert.ok(!f.gestures.includes('done'));
  else assert.deepEqual(f.gestures,['setup','close','confirm-close','setup','close']);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

test('recovery rechecks the structure and retries viewport restoration without dispatching collapse again',async t=>{
  const f=fixture(t,{failRestore:true,loseStructure:true});
  f.makeNode('group',false,true);
  f.useCollapse();
  const request={...scope,operation_id:'collapse',mode:'collapse',node_ids:['group']};
  const ambiguous=await f.runtime.runStudioOp(op(),request);
  assert.equal(ambiguous.status,'AMBIGUOUS',JSON.stringify(ambiguous));
  const inspected=await f.runtime.inspect({operationId:'collapse'});
  assert.equal(inspected.output.state,'pending');
  const observed=await f.runtime.observe({scope:'all'});
  const recovered=await f.runtime.recover('collapse',{recoveryOperationId:'reconcile',strategy:'accept_observed_state',
    observationId:observed.output.observation_id});
  assert.equal(recovered.status,'SUCCEEDED');
  assert.deepEqual(f.gestures,['reveal','collapse','restore','restore']);
  assert.equal(f.graph.view.scale,1);
  assert.equal(f.graph.container.scrollLeft,16);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

test('recovery reads committed ports and closes the temporary readback wizard with no second Done',async t=>{
  const f=fixture(t,{loseDone:true});
  assert.equal((await f.runtime.runStudioOp(op(),{...portRequest,optional:true})).status,'AMBIGUOUS');
  assert.equal((await f.runtime.inspect({operationId:'port'})).output.state,'pending');
  const observed=await f.runtime.observe({scope:'all'});
  const recovered=await f.runtime.recover('port',{recoveryOperationId:'reconcile',strategy:'accept_observed_state',
    observationId:observed.output.observation_id});
  assert.equal(recovered.status,'SUCCEEDED');
  assert.equal(recovered.output.port.optional,true);
  assert.deepEqual(f.gestures,['setup','add','next','done','setup','close']);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

for (const modalMask of [false,true]) test('recovery answers the wizard confirmation after a lost Close response'
  +(modalMask?' with the wizard mask and native modal backdrop':''),async t=>{
  const f=fixture(t,{loseClose:true,confirmClose:modalMask,modalMask});
  const initial=await f.runtime.runStudioOp(op(),{...portRequest,optional:true});
  assert.equal(initial.status,'AMBIGUOUS');
  assert.match(initial.error.message,/lost Close response/);
  assert.equal((await f.runtime.inspect({operationId:'port'})).output.state,'pending');
  assert.deepEqual(f.gestures,['setup','add','next','done','setup','close']);
  const observed=await f.runtime.observe({scope:'all'});
  const recovered=await f.runtime.recover('port',{recoveryOperationId:'reconcile',strategy:'accept_observed_state',
    observationId:observed.output.observation_id});
  assert.equal(recovered.status,'SUCCEEDED',JSON.stringify(recovered));
  assert.equal(recovered.output.port.optional,true);
  assert.equal(recovered.output.input_count,1);
  assert.equal(f.ports().length,1);
  assert.deepEqual(f.gestures,['setup','add','next','done','setup','close','confirm-close','setup','close']);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

const changedConfirmations={
  'another dialog':({page,add})=>add(page.document.body,'another-dialog',null,'','x-window'),
  'a foreign wizard':({page,add})=>add(page.document.body,'MF;TF-2;WizrdMCF',null),
  'a foreign loading mask':({page,add})=>add(page.document.body,'another-form',null,'','bg-mask-message'),
  'a foreign backdrop':({page,add})=>add(page.document.body,null,null,'','x-mask'),
  'a wait message':({wizard})=>{wizard.attrs.class+=' x-mask-msg';},
  'an unrelated message':({message})=>{message.ownText='Вы действительно хотите удалить порт?';},
  'a changed button label':({button})=>{button.ownText='Нет';},
  'a replacement button':({dialog,button,add})=>{
    button.remove();
    add(dialog,'msgbox;tlb;yes',button.click,'Да');
  },
  'a replacement wizard':({page,wizard,controller,add})=>{
    wizard.remove();
    controller.FController.FView.el.dom=add(page.document.body,wizardTid,null,'','bg-mask-message');
  },
  'another tab':({page})=>{page.tab.attrs.class='';},
  'another session':({conn})=>{conn.Session={};},
  'another document':({prep})=>{prep.document={};},
};
for (const [description,changeConfirmation] of Object.entries(changedConfirmations)) {
  test('SCN-34 refuses '+description+' before clicking the confirmation',async t=>{
    const f=fixture(t,{confirmClose:true,changeConfirmation});
    const result=await f.runtime.runStudioOp(op(),{...portRequest,optional:true});
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.equal(result.cleanup_complete,false);
    assert.deepEqual(f.gestures,['setup','add','next','done','setup','close']);
    assert.equal(f.ports().length,1);
    assert.equal(f.runtime.hasUnsettledWork(),true);
  });
}

test('SCN-10 refuses a projected link count over 400 before selection or mutation',async t=>{
  const f=fixture(t);
  f.nodeTree.UnitTreeNode.WorkflowNode.FWorkFlow.Links.Count=401;
  const result=await f.runtime.runStudioOp(op(),{...scope,operation_id:'expand',mode:'expand',node_id:'submodel'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.match(result.error.message,/graph limits/);
  assert.deepEqual(f.gestures,[]);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

test('SCN-34 edits an existing port and retains an unrelated output',async t=>{
  const output={SocketType:1,Caption:'Таблица',Name:'Result',DisplayName:'Existing output',Optional:false};
  const f=fixture(t,{initialPorts:[{SocketType:0,Caption:'Таблица',Name:'Old',DisplayName:'Old label',Optional:false},output]});
  const result=await f.runtime.runStudioOp(op(),{...portRequest,existing_name:'Old',optional:true});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.input_count,1);
  assert.deepEqual(f.ports(),[{SocketType:0,Caption:'Таблица',Name:'Sales',DisplayName:'Old label',Optional:true},output]);
  assert.ok(!f.gestures.includes('add'));
});

test('the CLI bridge closes the owned draft after recovery and requests no Save',async t=>{
  const f=fixture(t,{loseDone:true});
  const directory=await mkdtemp(join(tmpdir(),'submodel-bridge-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const release=JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
  const {resources}=await createBundledSkillFixture(t);
  const browser=new Server({name:'studio-fixture',version:'1'},{capabilities:{tools:{}}});
  browser.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
  let cleanup;
  browser.setRequestHandler(CallToolRequestSchema,async({params})=>{
    const code=params.arguments.code;
    let value;
    if (code.includes('async function prepareWorkspace')) {
      const o=JSON.parse(code.slice(code.lastIndexOf('(page, ')+7,-1));
      value={...f.state,authenticated:true,operation_id:o.operationId,session_id:o.sessionId,effect_possible:true,
        created_draft:true,ownership_verified:true,target_verified:true,
        target:{...f.state.target,profile_id:o.profileId,platform:o.platform,browser:'chromium'},package_ref:{...f.state.package_ref,persisted:false}};
    }
    else if (code.includes('async function observeGeometry')) value={version:1,source:'prepare_same_browser_page',observed:{document_id:'doc'}};
    else if (code.includes('async function closeOwnedPackage')) {
      [cleanup]=JSON.parse('['+code.slice(code.lastIndexOf(')(page,')+7,-1)+']');
      value={version:1,session_id:'session',document_id:'doc',account:'worker',package_path:null,stage:'complete',
        status:'SUCCEEDED',reason:null,package_closed:true,logged_out:true,packages_before:1,packages_after:0,
        unsaved_changes_discarded:true,unsaved_mutations_discarded:cleanup.cliDiscard==='unsaved_mutations'};
    } else value=await f.runBrowser(code);
    return {content:[{type:'text',text:JSON.stringify(value)}]};
  });
  const [browserTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:'submodel-agent',version:'1'});
  const metadata={client:'test',clientRevision:'a'.repeat(64),sessionId:'session'};
  let bridge;
  try {
    await browser.connect(serverTransport);
    bridge=await createBridge({resources,mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,closeSavedPackageOnShutdown:true,
      loginomUrl:origin+'/app/',stateDir:directory,actionManifestUri:release.actionManifestUri,actionManifestSha256:release.actionManifestSha256},
    {directory,metadata,artifactStore:await createArtifactStore({directory:join(directory,'input')}),save:async()=>{}},{browserTransport});
    const [agentTransport,bridgeTransport]=InMemoryTransport.createLinkedPair();
    await Promise.all([bridge.server.connect(bridgeTransport),client.connect(agentTransport)]);
    const call=(name,args)=>client.callTool({name,arguments:args});
    const prepared=await call('dock_prepare',{intent:'new_draft',operation_id:'open'});
    assert.equal(prepared.isError,undefined,JSON.stringify(prepared));
    assert.equal(metadata.workspaceReady,true);
    const changed=await call(op().tool.name,{...portRequest,optional:true});
    assert.equal(changed.structuredContent?.status,'AMBIGUOUS',JSON.stringify(changed));
    const inspected=await call('dock_operation_inspect',{operation_id:'port'});
    assert.equal(JSON.parse(inspected.content[0].text).output.state,'pending');
    const observed=await call('dock_workspace_observe',{scope:'all'});
    const observation=JSON.parse(observed.content[0].text);
    const recovered=await call('dock_operation_recover',{operation_id:'port',recovery_operation_id:'reconcile',
      strategy:'accept_observed_state',observation_id:observation.output?.observation_id??observation.observation_id});
    assert.equal(JSON.parse(recovered.content[0].text).status,'SUCCEEDED',JSON.stringify(recovered));
    assert.equal(bridge.hasUnsettledWork(),false);
    await closeManagedResources({client,bridge},[]);
    assert.equal(cleanup?.unsavedDraft,true);
    assert.equal(cleanup?.cliDiscard,'unsaved_mutations');
    assert.equal(cleanup?.tabTid,f.state.workflow_ref.tab_tid);
    assert.deepEqual(f.gestures,['setup','add','next','done','setup','close']);
  } finally {
    await client.close();
    await bridge?.close();
    await browser.close();
  }
});
