import assert from 'node:assert/strict';
import test from 'node:test';
import {runInContext,runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {origin,scriptGraphFixture} from './support/workspace-ui-fixture.mjs';

const build='7.4.2', prefix='MF;TF-1', graphPrefix=prefix+';Graph;';
const request={operation_id:'paste',document_id:'doc',workflow_id:'wf',node_ids:['filter']};

function fixture(t,{loseReply=false}={}) {
  const {page,model,byTid,node,add,body}=scriptGraphFixture('Filter','bg-vendor-icon-filterdata');
  node.FPorts[1].FCollection.pop();
  add.remove();
  const diagram=model.FDiagram, graph=diagram.FmxGraph;
  const nodes=diagram.FNodes.FCollection, links=diagram.FLinks.FCollection;
  diagram.FAnnotation={FCollection:[]};
  const initNode=(item,label,id,icon,x)=>{
    Object.assign(item,{FGuid:id,FIconCls:'bg-vendor-icon-'+icon,GetData:()=>item.data});
    item.FCell.geometry={x,y:100};
    item.FLabel.FRawValue=label;
    return item;
  };
  initNode(node,'Filter','filter','filterdata',220);
  const addNode=(label,id,icon,x)=>{
    page.add('g',graphPrefix+label,'',{x,y:100,width:80,height:60});
    page.add('g',graphPrefix+label+';Label;Label',label);
    return initNode(byTid.get(graphPrefix+label),label,id,icon,x);
  };
  const addLink=(source,target,id,output=0,input=0)=>{
    const tid=graphPrefix+`${source}|Output_Data-${output}|${target}|Input_Data-${input}`;
    page.add('path',tid);
    const link=links.at(-1);
    link.FGuid=id;
    link.FSourcePort.FPortIndex=output;
    link.FTargetPort.FPortIndex=input;
    return link;
  };
  addNode('Source','source','sorting',100);
  addNode('Neighbor','neighbor','sorting',470);
  addLink('Source','Filter','incoming');

  const gestures=[];
  let selected=[], buffer, pasteEffect, waitEffect;
  graph.getSelectionCells=()=>selected.map(item=>item.FCell);
  diagram.GetSelectedNodes=()=>selected;
  diagram.GetSelectedAnnotations=()=>[];
  diagram.SelectItems=(items,annotations)=>{
    assert.equal(annotations.length,0);
    gestures.push('select');
    selected=[...items];
  };
  page.app.ModelNodesClipboard={GetBuffer:()=>buffer};
  model.FWorkFlow={};
  page.app.ModelForm.prototype.OnCopyClick=function () {
    gestures.push('copy');
    buffer={WorkFlow:this.FWorkFlow,Nodes:selected.map(item=>item.GetData()),Annotations:[],Cut:false};
    this.Items.btnPaste.disabled=false;
  };
  page.app.ModelForm.prototype.OnPaste=async function () {
    gestures.push('paste');
    const copies=new Map(selected.map(item=>{
      const {FGuid,FIconCls,FLabel,FCell}=item;
      return [item,addNode(FLabel.FRawValue+' copy',FGuid+'-copy',FIconCls.slice('bg-vendor-icon-'.length),FCell.geometry.x+300)];
    }));
    for (const link of [...links]) {
      const from=link.FSourcePort, to=link.FTargetPort;
      if (copies.has(to.parent)) {
        addLink((copies.get(from.parent)??from.parent).FLabel.FRawValue,copies.get(to.parent).FLabel.FRawValue,
          link.FGuid+'-copy',from.FPortIndex,to.FPortIndex);
      }
    }
    selected=[...copies.values()];
    await pasteEffect?.();
  };
  model.FCreateDraggedNodeStarted=false;
  model.FDraggingOverGraph=false;
  const toolbar=page.add('div',prefix+';ModelForm;toolbar');
  model.FView={el:{dom:page.document.body}};
  model.Items={};
  for (const [name,handler] of [
    ['btnCopy',model.OnCopyClick],['btnPaste',model.OnPaste],
    ['btnSave',()=>gestures.push('Save')],['btnSaveAs',()=>gestures.push('Save As')],
  ]) {
    const el=page.add('button',prefix+';ModelForm;'+name,'',undefined,toolbar);
    model.Items[name]={el:{dom:el},scope:model,handler,disabled:name==='btnPaste'};
  }
  t.after(()=>assert.ok(!gestures.some(gesture=>gesture.startsWith('Save'))));

  page.app.Version=build;
  page.location.pathname='/app/';
  page.app.PackageTreeNode=class PackageTreeNode {};
  page.app.WorkFlowTreeNode=class WorkFlowTreeNode {};
  const pkg=Object.assign(new page.app.PackageTreeNode(),{ReadOnly:false});
  const workflow=Object.assign(new page.app.WorkFlowTreeNode(),{ParentNode:pkg});
  const main=page.app.Application.FInstance.FMainForm;
  main.Items.Workspace.getActiveTab=()=>({Controller:{FController:model,Node:{data:{node:workflow}}}});
  const conn={Connected:true,UserName:'worker',Session:{}};
  main.FMapTree={FServerConnection:conn};
  const workflow_ref={workflow_id:'wf',prefix,tab_tid:page.tab.getAttribute('data-tid'),navigation_path:[]};
  const receipt={phase:'verified',workflowId:'wf',tab:page.tab,packageNode:pkg,boundPackagePath:null,
    request:JSON.stringify({session:'session'}),stepWorkflowNode:workflow,
    stepSession:{account:'worker',connection:conn,nativeSession:conn.Session}};
  page.context.__loginomDockPreparationV1={id:'doc',document:page.document,receipts:new Map([['open',receipt]])};
  let clock=Date.now();
  const now=()=>clock;
  page.context.Date={now};
  page.evaluate=async (fn,arg)=>typeof fn==='string'
    ? runInContext(fn,page.context)
    : runInContext('('+fn+')',page.context)(arg);
  page.waitForTimeout=async ms=>{
    clock+=ms;
    waitEffect?.();
  };
  const state={status:'READY',document_id:'doc',workflow_ref,loginom_account:'worker',
    target:{loginom_build:build},package_ref:{path:null,read_only:false}};
  const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},now,
    studioWorkspace:{metadata:{workspaceReady:true,sessionId:'session',workflowRef:workflow_ref,
      workspacePreparation:{operation_id:'open',state}},loginomUrl:origin+'/app/'},
    execute:async code=>{
      const result=await runInNewContext(code,{Date:{now}})(page);
      if (loseReply && !code.includes('"receipt_read":true')) throw Error('Lost original Paste reply');
      return structuredClone(result);
    }});

  return {runtime,gestures,nodes,links,node,addNode,addLink,canvas:body.parentElement,
    onPaste:callback=>{pasteEffect=callback;},onWait:callback=>{waitEffect=callback;}};
}

test('pastes one node with its incoming connection and leaves the existing graph in place', async t=>{
  const op=findStudioOp('dock_scenario_clipboard');
  assert.ok(op?.enabled({userProfile:true}), 'Copy/Paste is unavailable in the Studio tool registry');
  const {runtime,gestures,nodes,links}=fixture(t);
  const originals=nodes.map(item=>[item.FGuid,item.FLabel.FRawValue,{...item.FCell.geometry}]);
  const result=await runtime.runStudioOp(op,request);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.deepEqual(result.output.pasted_node_ids,['filter-copy']);
  assert.deepEqual(result.output.pasted_link_ids,['incoming-copy']);
  assert.deepEqual(nodes.slice(0,3).map(item=>[item.FGuid,item.FLabel.FRawValue,item.FCell.geometry]),originals);
  assert.equal(links.at(-1).FSourcePort.parent.FGuid,'source');
  assert.equal(links.at(-1).FTargetPort.parent.FGuid,'filter-copy');
  assert.deepEqual(await runtime.runStudioOp(op,request),result);
  assert.deepEqual(gestures,['select','copy','paste']);
});

test('pastes a connected pair with both the external and internal link and waits for the canvas mask', async t=>{
  const op=findStudioOp('dock_scenario_clipboard');
  const {runtime,gestures,links,addNode,addLink,canvas,onPaste,onWait}=fixture(t);
  addNode('Upstream','upstream','sorting',40);
  addLink('Upstream','Source','external');
  onPaste(()=>{canvas.attrs.class='x-masked';});
  let waits=0;
  onWait(()=>{if (++waits===2) delete canvas.attrs.class;});

  const pair={...request,node_ids:['source','filter']};
  const result=await runtime.runStudioOp(op,pair);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.deepEqual(result.output.pasted_node_ids,['filter-copy','source-copy']);
  assert.deepEqual(result.output.pasted_link_ids,['external-copy','incoming-copy']);
  assert.deepEqual(links.map(link=>[link.FSourcePort.parent.FGuid,link.FTargetPort.parent.FGuid]),[
    ['source','filter'],['upstream','source'],['source-copy','filter-copy'],['upstream','source-copy'],
  ]);
  assert.equal(waits,2);
  assert.deepEqual(await runtime.runStudioOp(op,{...pair,node_ids:['filter','source']}),result);
  assert.deepEqual(gestures,['select','copy','paste']);
});

for (const limit of ['nodes','links']) {
  test(`checks the ${limit} limit before selection and permits the exact boundary`,async t=>{
    const op=findStudioOp('dock_scenario_clipboard');
    const {runtime,gestures,nodes,links,addNode,addLink}=fixture(t);
    let node_ids=['source','filter'];
    if (limit==='nodes') {
      for (let i=0;i<196;i++) addNode('Extra'+i,'extra-'+i,'sorting',600+i*80);
    } else {
      for (let i=0;i<397;i++) addLink('Source','Neighbor','neighbor-'+i,0,i);
      addNode('Upstream','upstream','sorting',40);
      addLink('Upstream','Source','external');
    }
    const refused=await runtime.runStudioOp(op,{...request,node_ids});
    assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused.error));
    assert.match(refused.error.message,/no room/);
    assert.deepEqual(gestures,[]);

    const exact=await runtime.runStudioOp(op,{...request,operation_id:'exact'});
    assert.equal(exact.status,'SUCCEEDED',JSON.stringify(exact.error));
    assert.equal(limit==='nodes'?nodes.length:links.length,limit==='nodes'?200:400);
  });
}

test('refuses missing, system and duplicate node identities before UI actions',async t=>{
  const op=findStudioOp('dock_scenario_clipboard');
  const {runtime,gestures,addNode}=fixture(t);
  addNode('Variables','system','modelvariables',600);
  for (const id of ['system','missing']) {
    const result=await runtime.runStudioOp(op,{...request,operation_id:id,node_ids:['filter',id]});
    assert.equal(result.status,'NOT_APPLIED');
    assert.equal(result.effect_possible,false);
  }
  await assert.rejects(runtime.runStudioOp(op,{...request,node_ids:['filter','filter']}),/unique node IDs/);
  assert.deepEqual(gestures,[]);
});

test('keeps an unverifiable Paste ambiguous if an existing neighbor moved',async t=>{
  const op=findStudioOp('dock_scenario_clipboard');
  const {runtime,gestures,nodes,onPaste}=fixture(t);
  onPaste(()=>{nodes.find(node=>node.FGuid==='neighbor').FCell.geometry.x+=40;});
  const result=await runtime.runStudioOp(op,request);
  assert.equal(result.status,'AMBIGUOUS');
  assert.match(result.error.message,/changed an existing node/);
  assert.equal(result.effect_possible,true);
  assert.deepEqual(await runtime.runStudioOp(op,request),result);
  const inspection=await runtime.inspect({operationId:request.operation_id});
  assert.equal(inspection.output.outcome.status,'AMBIGUOUS');
  await assert.rejects(runtime.runStudioOp(op,{...request,operation_id:'another'}),/pending Dock operation/);
  assert.deepEqual(gestures,['select','copy','paste']);
});

test('recovers the original browser receipt after a lost reply without dispatching Paste again',async t=>{
  const op=findStudioOp('dock_scenario_clipboard');
  const {runtime,gestures}=fixture(t,{loseReply:true});
  const result=await runtime.runStudioOp(op,request);
  assert.equal(result.status,'AMBIGUOUS');
  assert.deepEqual(await runtime.runStudioOp(op,request),result);
  const inspection=await runtime.inspect({operationId:request.operation_id});
  assert.equal(inspection.output.state,'resolved');
  assert.equal(inspection.output.outcome.status,'SUCCEEDED');
  assert.deepEqual((await runtime.runStudioOp(op,request)).output.pasted_node_ids,['filter-copy']);
  assert.deepEqual(gestures,['select','copy','paste']);
});
