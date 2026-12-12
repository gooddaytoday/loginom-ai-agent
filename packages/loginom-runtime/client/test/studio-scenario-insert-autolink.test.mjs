import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {createBridge} from '../lib/bridge.mjs';
import {createBundledSkillFixture} from './support/bundled-skill-fixture.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

test('SCN-27 exposes an explicit Alt drop through the Studio registry', () => {
  const operation = findStudioOp('dock_scenario_insert_autolink');
  assert.ok(operation?.enabled({userProfile:true}), 'Studio cannot add a node with explicit autolinking');
  assert.ok(operation.tool.description.length <= 500);
  assert.ok(Buffer.byteLength(JSON.stringify(operation.tool.inputSchema)) <= 20_000);
  assert.equal(typeof operation.verifyCode, 'function');
});

const op=findStudioOp('dock_scenario_insert_autolink');
const origin='https://studio.example';
const workflowRef={workflow_id:'workflow',prefix:'MF;TF',tab_tid:'tab',navigation_path:[]};
const base={operation_id:'edit',document_id:'document',workflow_id:'workflow',
  node_type:'transform.calculator',position:{x:256,y:96}};
const insert={...base,mode:'insert',link_guid:'direct'};
const paletteTid='MF;TF;ModelForm;colVendors_Компоненты>Трансформация>Калькулятор;TreeText';
const tableOutputGuid='4ba0e2c2-69ad-3a32-bbdc-75714efe7a51';
const tableInputGuid='table-input-template';

function studio({direct=true, nodes=2, links=direct?1:0, restoreFailures=0, failDownstream=false, lostReply=false,
  autolinkSubtypes=[1], nearbySourceX, promptReadFailures=0, dragProxy, dragOverlay, gridSize, snapOffset=0,
  paletteOffscreen=false, delayedDrop=false, droppedIcon='calcdata', hiddenControlPort=false,
  invalidPortCell=false, linkedPortWithoutCell=false, sharedTablePortGuids=false, beforeDrop, previewId}={}) {
  let now=Date.now();
  const clock={now:()=>now};
  const gestures=[];
  const dropSteps=[];
  let dropTicks=0;
  const point={x:0,y:0};
  const rect=(x,y,width,height)=>({x,y,width,height,right:x+width,bottom:y+height});
  const contains=(r,{x,y})=>x>=r.x && x<r.right && y>=r.y && y<r.bottom;
  const element=(tid,getBoundingClientRect,parent)=>({
    isConnected:true,tid,parent,getBoundingClientRect,getAttribute:key=>key==='data-tid'?tid:null,
    contains(child){return child===this || !!child && this.contains(child.parent);},
    matches:()=>false,closest(selector){
      return selector==='[data-tid='+JSON.stringify(parent?.tid)+']' ? parent : null;
    },
  });
  const canvas='MF;TF;ModelForm;cmpDiagram';
  const form=element('MF;TF;ModelForm',()=>rect(0,0,350,274));
  const root=element(canvas,()=>rect(0,0,350,240),form);
  root.scrollLeft=16;
  root.scrollTop=0;
  const tab=element('tab',()=>rect(10,0,100,20));
  tab.classList={contains:cls=>cls==='x-tab-active'};
  let paletteY=paletteOffscreen?350:60;
  const palette=element(paletteTid,()=>rect(400,paletteY,130,16));
  const proxy=element(null,()=>rect(point.x-2,point.y-2,16,16));
  proxy.closest=selector=>selector.split(',').includes('.x-dd-drag-proxy')?proxy:null;
  const proxyChild=element(null,proxy.getBoundingClientRect,proxy);
  proxyChild.closest=proxy.closest;
  const overlay=element(null,()=>rect(30,32,220,150));
  overlay.id='drag-overlay';
  const overlaySelector={dialog:'.x-window',hidden:'.x-window',mask:'.x-mask-msg',wizard:'WizrdMCF'}[dragOverlay];
  const toolbar=element('MF;TF;ModelForm;tlbModel',()=>rect(0,244,300,30));
  const remove=element('MF;TF;ModelForm;btnRemoveSelected',()=>rect(30,248,20,20),toolbar);
  const dialog=element('dialog',()=>rect(30,32,220,150));
  const message=element('msgbox;cnt;cnt;cmp',()=>rect(60,40,120,18),dialog);
  message.textContent='Удалить выделенную связь?';
  message.closest=selector=>selector.includes('.x-window')?dialog:null;
  const yes=element('msgbox;tlb;yes',()=>rect(62,70,30,30),dialog);
  const no=element('msgbox;tlb;no',()=>rect(94,70,30,30),dialog);
  let popup=false, selection=[], alt=false, held=null, pointerCell=null;
  const drawings=new Map();
  const project=(x,y)=>({x:(x+view.translate.x)*view.scale-root.scrollLeft,y:(y+view.translate.y)*view.scale-root.scrollTop});
  const view={scale:1,translate:{x:0,y:0}, getState:cell=>({shape:{node:drawings.get(cell)}}),
    setScale(scale){this.scale=scale;},
    scaleAndTranslate(scale,x,y){this.scale=scale;this.translate={x,y};}};
  const handler={marker:{},reset(){this.first=null;this.previous=null;}};
  const delegation={FMouseDown:false};
  const graph={container:root,view,gridSize,connectionHandler:handler,getSelectionCells:()=>selection,
    getCellAt:(x,y)=>{
      const cell=hitTest({x:x-root.scrollLeft,y:y-root.scrollTop})?.cell;
      return (cell===previewNode?.FCell && previewLink?.FCell) || cell || null;
    }};
  const allNodes=[], allLinks=[];
  const addPort=(node,direction,subtype=1)=>{
    const g=node.FCell.geometry;
    const cell={id:node.FGuid+'-'+direction+(subtype===1?'':'-'+subtype),parent:node.FCell,edges:[]};
    const portGuid=sharedTablePortGuids && subtype===1 ? (direction?tableOutputGuid:tableInputGuid) : cell.id;
    const port={FGuid:portGuid,FCell:cell,FType:direction,FSubType:subtype,parent:node,
      GetCoordsForAutoLink:()=>({left:g.x+view.translate.x+(direction?57:-16)+7.5*view.scale,top:g.y+view.translate.y+18})};
    // Model hover redraws the ports without retaining a data-tid.
    const svg=element(null,()=>{
      const p=project(g.x+direction*56-4,g.y+12);
      return rect(p.x,p.y,8*view.scale,12*view.scale);
    },root);
    svg.cell=cell;
    drawings.set(cell,svg);
    node.FPorts.push({FCollection:[port]});
    return port;
  };
  const addNode=(id,icon,x,y,input=true,output=true)=>{
    const g={x,y,width:56,height:56};
    const node={FGuid:id,FIconCls:'bg-vendor-icon-'+icon,FCell:{geometry:g},FPorts:[], GetNodeName:async()=>id};
    const body=element(id,()=>{const p=project(x,y);return rect(p.x,p.y,56*view.scale,56*view.scale);},root);
    body.cell=node.FCell;
    drawings.set(node.FCell,body);
    if (input) addPort(node,0);
    if (output) addPort(node,1);
    if (hiddenControlPort) node.FPorts.push({FCollection:[
      {FGuid:id+'-control',FCell:null,FType:0,FSubType:3,FVisible:false,parent:node},
    ]});
    allNodes.push(node);
    return node;
  };
  const port=(node,direction)=>node.FPorts.flatMap(group=>group.FCollection).find(port=>port.FType===direction);
  const addLink=(id,from,to)=>{
    const cell={edge:true,source:from.FCell,target:to.FCell};
    const mid=()=>{const a=drawings.get(from.FCell).getBoundingClientRect(), b=drawings.get(to.FCell).getBoundingClientRect();
      return {x:(a.x+a.width/2+b.x+b.width/2)/2,y:(a.y+b.y)/2+5};};
    const edge=element(id,()=>{const p=mid();return rect(p.x-3,p.y-3,6,6);},root);
    Object.assign(edge,{cell,querySelectorAll:()=>[],getTotalLength:()=>1,getPointAtLength:mid,getScreenCTM:()=>({})});
    drawings.set(cell,edge);
    from.FCell.edges.push(cell);
    to.FCell.edges.push(cell);
    allLinks.push({FGuid:id,FCell:cell,FSourcePort:from,FTargetPort:to});
  };
  const sorting=addNode('sorting','sorting',96,96,true,false);
  for (const subtype of autolinkSubtypes) addPort(sorting,1,subtype);
  const filter=addNode('filter','filterdata',560,96);
  if (nearbySourceX!==undefined) addNode('other','sorting',nearbySourceX,96);
  if (direct) addLink('direct',port(sorting,1),port(filter,0));
  if (invalidPortCell) port(sorting,1).FCell.parent=filter.FCell;
  if (linkedPortWithoutCell) port(sorting,1).FCell=null;
  for (let i=2;i<nodes;i++) addNode('filler-'+i,'sorting',800+i*70,650);
  if (links>allLinks.length) {
    const filler=allNodes.length>2?allNodes.at(-1):addNode('filler','sorting',800,650);
    for (let i=allLinks.length;i<links;i++) addLink('link-'+i,port(filler,1),port(filler,0));
  }
  const linkPorts=()=>allNodes.flatMap(node=>node.FPorts.flatMap(group=>group.FCollection));
  let previewNode, previewLink;
  const removeLink=link=>{
    allLinks.splice(allLinks.indexOf(link),1);
    for (const terminal of [link.FCell.source,link.FCell.target])
      terminal.edges.splice(terminal.edges.indexOf(link.FCell),1);
  };
  const clearPreview=()=>{
    if (!previewNode) return;
    if (previewLink) removeLink(previewLink);
    previewLink=undefined;
    allNodes.splice(allNodes.indexOf(previewNode),1);
    previewNode=undefined;
  };
  const hitTest=p=>{
    const candidates=[...(popup?[yes,no,message,dialog]:[]),remove,palette,
      ...linkPorts().filter(port=>port.FCell).map(port=>drawings.get(port.FCell)),...allNodes.map(node=>drawings.get(node.FCell)),
      ...allLinks.map(link=>drawings.get(link.FCell)),root];
    return candidates.find(e=>(e.parent!==root || contains(root.getBoundingClientRect(),p)) && contains(e.getBoundingClientRect(),p))??null;
  };
  const classes=new Set();
  form.matches=selector=>classes.has(selector);
  const closePrompt=()=>{popup=false;classes.delete('.bg-mask-message');};
  remove.click=()=>{
    assert.equal(selection.length,1);
    gestures.push('remove');
    popup=true;
    classes.add('.bg-mask-message');
  };
  yes.click=()=>{
    gestures.push('confirm');
    const [cell]=selection;
    for (const terminal of [cell.source,cell.target]) terminal.edges.splice(terminal.edges.indexOf(cell),1);
    allLinks.splice(allLinks.findIndex(link=>link.FCell===cell),1);
    closePrompt();
  };
  no.click=()=>{gestures.push('cancel');closePrompt();};

  class ModelForm {}
  const model=new ModelForm();
  model.FDiagram={FmxGraph:graph,FInitialScale:1,FNodes:{FCollection:allNodes},FLinks:{FCollection:allLinks},
    FHandlers:{FConnectionHandler:{FDelegationHandler:delegation}},FValidatedConnectionsCache:{FCache:{}}};
  const workflow={}, connection={Connected:true,UserName:'worker',Session:{}};
  const card={Controller:{FController:model,Node:{data:{node:workflow}}}};
  const document={querySelectorAll(query){
    if (query.startsWith('[data-tid^=')) return [];
    if (!query.startsWith('[data-tid=')) {
      if (popup) return [dialog,form];
      if (held!==palette) return [];
      return [...(dragProxy && query.includes('.x-window')?[dragProxy==='child'?proxyChild:proxy]:[]),
        ...(overlaySelector && query.includes(overlaySelector)?[overlay]:[])];
    }
    const tid=JSON.parse(query.slice(10,-1));
    return [tab,form,root,palette,remove,...(popup?[message,yes,no]:[])].filter(el=>el.tid===tid);
  },elementFromPoint(x,y){
    if (x<0 || x>=600 || y<0 || y>=300) return null;
    if (dragProxy && held===palette && contains(proxy.getBoundingClientRect(),{x,y}))
      return dragProxy==='child'?proxyChild:proxy;
    return hitTest({x,y});
  }};
  const receipt={phase:'verified', workflowId:'workflow',tab,request:JSON.stringify({session:'session'}),
    stepWorkflowNode:workflow,packageNode:{ReadOnly:false},stepSession:{account:'worker',connection,nativeSession:connection.Session}};
  const prep={id:'document',document,receipts:new Map([['open',receipt]])};
  const main={Items:{Workspace:{getActiveTab:()=>card}},FMapTree:{FServerConnection:connection}};
  const pageEnv={Date:clock,setTimeout,clearTimeout,document,location:{origin,pathname:'/app/'},innerWidth:600,innerHeight:300,
    DOMPoint:class {constructor(x,y){this.x=x;this.y=y;}matrixTransform(){return this;}},
    getComputedStyle:()=>({visibility:'visible'}),window:{addEventListener(){},removeEventListener(){}},
    Ext:{getCmp:id=>dragOverlay==='hidden' && id===overlay.id ? {el:{dom:overlay},hidden:true} : undefined},
    bg:{app:{Version:'7.4.2',ModelForm,Application:{FInstance:{FMainForm:main}}}},
    __loginomDockPreparationV1:prep};
  const page={
    locator(selector) {
      assert.equal(selector,'[data-tid='+JSON.stringify(paletteTid)+']');
      return {scrollIntoViewIfNeeded:async()=>{
        if (paletteOffscreen) {
          gestures.push('scroll palette row');
          paletteY=76;
        }
      }};
    },
    evaluate:async (fn,args)=>{
      if (args?.command==='restore' && restoreFailures>0) {
        restoreFailures--;
        throw Error('viewport restore interrupted');
      }
      if (['confirm_remove','cancel_remove'].includes(args?.command) && promptReadFailures>0) {
        promptReadFailures--;
        throw Error('confirmation read interrupted');
      }
      if (['check_drop_start','check_drop'].includes(args?.command))
        beforeDrop?.({command:args.command,root,sorting,allNodes,allLinks,addNode,addLink,removeLink,port,
          select:cell=>{selection=[cell];}});
      try {
        return await runInNewContext('('+fn+')',pageEnv)(structuredClone(args));
      } catch (error) {
        throw Error('page.evaluate: Error: '+error.message+'\n    at private-page-script:42:1');
      }
    },
    waitForTimeout:async ms=>{
      now+=ms;
      if (paletteY===76) paletteY=60;
      if (dropSteps.length) {
        dropTicks++;
        dropSteps.shift()();
      }
    },
    keyboard:{
      down:async key=>{assert.equal(key,'Alt');alt=true;gestures.push('Alt down');},
      up:async key=>{assert.equal(key,'Alt');alt=false;gestures.push('Alt up');},
    },
    mouse:{
      move:async (x,y)=>{
        if (paletteY===76 && contains(palette.getBoundingClientRect(),{x,y})) paletteY=60;
        Object.assign(point,{x,y});
        if (held===palette) {
          clearPreview();
          model.FDraggingOverGraph=contains(root.getBoundingClientRect(),point);
          if (previewId!==undefined && model.FDraggingOverGraph) {
            previewNode=addNode(previewId,'calcdata',(x+root.scrollLeft)/view.scale-view.translate.x,
              (y+root.scrollTop)/view.scale-view.translate.y,!alt,false);
            if (previewId===null) previewNode.FIconCls='';
            if (!alt) {
              addLink(undefined,port(sorting,1),port(previewNode,0));
              previewLink=allLinks.at(-1);
            }
          }
        }
        pointerCell=hitTest(point)?.cell;
        if (held?.edges && handler.first && pointerCell?.edges && pointerCell!==held) {
          const value=!(failDownstream && held.id==='new-1');
          model.FDiagram.FValidatedConnectionsCache.FCache[held.id]={[pointerCell.id]:value};
          handler.marker.validState={cell:pointerCell};
        }
      },
      down:async ()=>{
        const hit=hitTest(point);
        held=hit===palette?palette:hit?.cell;
        if (held===palette) {
          model.FCreateDraggedNodeStarted=true;
        } else {
          assert.ok(held?.edges,'pressed exact port');
          graph.isMouseDown=delegation.FMouseDown=true;
          handler.previous={cell:held};
          handler.first={};
        }
      },
      up:async ()=>{
        clearPreview();
        if (held===palette && model.FDraggingOverGraph) {
          gestures.push(alt?'drop with Alt':'drop with autolinking');
          const step=gridSize??8;
          const x=Math.round(((point.x+root.scrollLeft)/view.scale-view.translate.x)/step)*step+snapOffset;
          const y=Math.round(((point.y+root.scrollTop)/view.scale-view.translate.y)/step)*step+snapOffset;
          const created=addNode('new',droppedIcon,x,y,alt);
          if (!alt) for (const subtype of autolinkSubtypes) {
            const input=addPort(created,0,subtype);
            const target=input.GetCoordsForAutoLink();
            const candidates=linkPorts().filter(p=>p.FType===1 && p.FSubType===input.FSubType).map(p=>{
              const output=p.GetCoordsForAutoLink();
              const dx=target.left-output.left, dy=target.top-output.top;
              return {port:p,dx,dy,distance:dx*dx+dy*dy};
            }).filter(p=>p.dx>0 && p.dx<192).sort((a,b)=>a.distance-b.distance);
            if (candidates.length && Math.abs(candidates[0].dy)<64)
              addLink('auto-'+subtype,candidates[0].port,input);
          }
          if (delayedDrop) {
            const {FIconCls:icon,FPorts:ports}=created;
            const geometry=created.FCell.geometry;
            if (droppedIcon==='calcdata') created.FIconCls=alt?'':undefined;
            created.FCell.geometry=undefined;
            created.FPorts=undefined;
            dropSteps.push(
              ()=>{created.FCell.geometry=geometry;created.FPorts=[];},
              ()=>{created.FIconCls=icon;created.FPorts=alt&&direct?ports.slice(0,1):[];},
              ()=>{created.FPorts=ports;},
            );
          }
        } else if (handler.first && handler.marker.validState) {
          const from=linkPorts().find(port=>port.FCell===held);
          const to=linkPorts().find(port=>port.FCell===pointerCell);
          gestures.push('link '+from.parent.FGuid+' to '+to.parent.FGuid);
          addLink('rewire-'+gestures.length,from,to);
        }
        model.FCreateDraggedNodeStarted=model.FDraggingOverGraph=graph.isMouseDown=delegation.FMouseDown=false;
        handler.reset();
        held=null;
      },
      click:async (x,y)=>{selection=[hitTest({x,y}).cell];gestures.push('select direct');},
    },
  };
  const metadata={workspaceReady:true,sessionId:'session',workflowRef,workspacePreparation:{operation_id:'open',
    state:{status:'READY',document_id:'document',workflow_ref:workflowRef,loginom_account:'worker',
      package_ref:{read_only:false},target:{loginom_build:'7.4.2'}}}};
  const observation={action_key:'workspace.observe',action_revision:'1',operation_id:'read-ui',phase:'observed',
    status:'SUCCEEDED',effect_possible:false,error:null,trace:[],output:{origin,loginom_build:'7.4.2',authenticated:true,
      workflow_ref:workflowRef,ui:{elements:[]}}};
  let lose=lostReply;
  const execute=async code=>{
    if (code.includes('function workspaceUiCapability(')) return observation;
    const value=structuredClone(await runInNewContext(code,{Date:clock})(page));
    if (lose && code.includes('function browserReceipt(') && !code.includes('"receipt_read":true')) {
      lose=false;
      throw Error('MCP reply lost');
    }
    return value;
  };
  const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},now:clock.now,execute,
    studioWorkspace:{metadata,loginomUrl:origin+'/app/'}});
  return {runtime,metadata,execute,gestures,dropTicks:()=>dropTicks,
    links:()=>allLinks.map(l=>[l.FSourcePort.parent.FGuid,l.FTargetPort.parent.FGuid]),
    viewport:()=>[view.scale,view.translate.x,view.translate.y,root.scrollLeft,root.scrollTop]};
}

test('SCN-04 splices only the original link with hidden control ports on all nodes',async ()=>{
  const f=studio({links:2,hiddenControlPort:true});
  const result=await f.runtime.runStudioOp(op,insert);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.requested_state_verified,true);
  assert.equal(result.output.package_saved,false);
  assert.equal(result.output.direct_link_present,false);
  assert.deepEqual(result.output.missing_link_guids,['direct']);
  assert.deepEqual(f.links(),[['filler','filler'],['sorting','new'],['new','filter']]);
  assert.deepEqual(await f.runtime.runStudioOp(op,insert),result);
  assert.deepEqual(f.gestures,['Alt down','drop with Alt','Alt up','link sorting to new','select direct','remove','confirm','link new to filter']);
  assert.deepEqual(f.viewport(),[1,0,0,16,0]);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

test('SCN-04 inserts between the exact nodes when table port GUIDs repeat',async ()=>{
  const f=studio({links:2,sharedTablePortGuids:true});
  const result=await f.runtime.runStudioOp(op,insert);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.requested_state_verified,true);
  assert.equal(result.output.package_saved,false);
  assert.equal(result.output.direct_link_present,false);
  assert.deepEqual(result.output.missing_link_guids,['direct']);
  assert.deepEqual(result.output.new_links.map(edge=>[
    edge.source_node_id,edge.source_port_guid,edge.target_node_id,edge.target_port_guid,
  ]),[
    ['sorting',tableOutputGuid,'new',tableInputGuid],
    ['new',tableOutputGuid,'filter',tableInputGuid],
  ]);
  assert.deepEqual(f.links(),[['filler','filler'],['sorting','new'],['new','filter']]);
  assert.deepEqual(f.gestures,['Alt down','drop with Alt','Alt up','link sorting to new','select direct','remove','confirm','link new to filter']);
});

for (const autolink of [true,false]) test('SCN-27 with shared table GUIDs and hidden control ports verifies '+(autolink?'one native autolink':'zero links with Alt'),async ()=>{
  const f=studio({direct:false,hiddenControlPort:true,sharedTablePortGuids:true});
  const result=await f.runtime.runStudioOp(op,{...base,mode:'add',autolink,...(autolink?{source_node_id:'sorting'}:{})});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.requested_state_verified,true);
  assert.equal(result.output.package_saved,false);
  assert.deepEqual(result.output.new_links,autolink?[{
    link_guid:'auto-1',source_node_id:'sorting',source_port_guid:tableOutputGuid,
    target_node_id:'new',target_port_guid:tableInputGuid,
  }]:[]);
  assert.deepEqual(f.links(),autolink?[['sorting','new']]:[]);
  assert.deepEqual(f.gestures,autolink?['drop with autolinking']:['Alt down','drop with Alt','Alt up']);
});

for (const [label,options,code] of [
  ['a repeated table port GUID on the same node',{sharedTablePortGuids:true,autolinkSubtypes:[1,1]},'SCENARIO_PORT_IDENTITY_UNAVAILABLE'],
  ['a port cell owned by another node',{invalidPortCell:true},'SCENARIO_PORT_IDENTITY_UNAVAILABLE'],
  ['a link whose endpoint has no cell',{linkedPortWithoutCell:true},'SCENARIO_LINK_IDENTITY_UNAVAILABLE'],
]) test('SCN-04 refuses '+label,async ()=>{
  const f=studio(options);
  const result=await f.runtime.runStudioOp(op,insert);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,code);
  assert.equal(result.output.package_saved,false);
  assert.deepEqual(f.gestures,[]);
  assert.deepEqual(f.links(),[['sorting','filter']]);
});

for (const [label,request,expectedLinks] of [
  ['SCN-04 insert',insert,[['sorting','new'],['new','filter']]],
  ['SCN-27 native autolink',{...base,mode:'add',autolink:true,source_node_id:'sorting'},[['sorting','new']]],
  ['SCN-27 add with Alt',{...base,mode:'add',autolink:false},[]],
]) test(label+' waits for the dropped node to materialize',async ()=>{
  const f=studio({direct:request.mode==='insert',delayedDrop:true});
  const result=await f.runtime.runStudioOp(op,request);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(f.dropTicks(),3);
  assert.deepEqual(result.output.node_ids,['new']);
  assert.deepEqual(f.links(),expectedLinks);
  assert.equal(result.output.package_saved,false);
});

for (const [label,request,expectedLinks] of [
  ['SCN-04 insert',insert,[['sorting','new'],['new','filter']]],
  ['SCN-27 add with Alt',{...base,mode:'add',autolink:false},[]],
]) for (const previewId of ['preview',null]) test(label+' ignores a drag preview '+(previewId?'with':'without')+' GUID',async ()=>{
  const f=studio({direct:request.mode==='insert',previewId});
  const result=await f.runtime.runStudioOp(op,request);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.ok(f.gestures.includes('drop with Alt'));
  assert.deepEqual(result.output.node_ids,['new']);
  assert.deepEqual(f.links(),expectedLinks);
  assert.equal(result.output.package_saved,false);
});

test('SCN-27 ignores a GUID-less preview link and verifies the final autolink',async ()=>{
  const f=studio({direct:false,previewId:null});
  const result=await f.runtime.runStudioOp(op,{...base,mode:'add',autolink:true,source_node_id:'sorting'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.gestures,['drop with autolinking']);
  assert.deepEqual(result.output.node_ids,['new']);
  assert.deepEqual(result.output.new_links.map(link=>link.link_guid),['auto-1']);
  assert.deepEqual(f.links(),[['sorting','new']]);
  assert.equal(result.output.package_saved,false);
});

test('SCN-27 refuses an extra link between original nodes during an autolink preview',async ()=>{
  const f=studio({direct:false,previewId:null,beforeDrop({command,sorting,allNodes,addLink,port}){
    if (command==='check_drop') addLink('other',port(sorting,1),port(allNodes[1],0));
  }});
  const result=await f.runtime.runStudioOp(op,{...base,mode:'add',autolink:true,source_node_id:'sorting'});
  assert.equal(result.error.code,'SCENARIO_GRAPH_CHANGED_BEFORE_DROP');
  assert.equal(result.status,'AMBIGUOUS');
  assert.deepEqual(f.gestures,[]);
  assert.deepEqual(f.links(),[['sorting','filter']]);
  assert.equal(result.output.package_saved,false);
});

test('SCN-04 immediately refuses a different materializing palette node',async ()=>{
  const f=studio({delayedDrop:true,droppedIcon:'sorting'});
  const result=await f.runtime.runStudioOp(op,insert);
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.phase,'add_node');
  assert.equal(result.error.code,'SCENARIO_UNEXPECTED_NODE_OR_LINK_DELTA');
  assert.equal(f.dropTicks(),0);
  assert.deepEqual(f.links(),[['sorting','filter']]);
  assert.deepEqual(f.gestures,['Alt down','drop with Alt','Alt up']);
});

for (const [label,options] of [
  ['native palette drag proxy with .x-window',{dragProxy:'window'}],
  ['.x-window inside the native palette drag proxy',{dragProxy:'child'}],
  ['hidden ExtJS window',{dragOverlay:'hidden'}],
]) test('SCN-27 drops despite a '+label,async ()=>{
  const f=studio({direct:false,...options});
  const result=await f.runtime.runStudioOp(op,{...base,mode:'add',autolink:false});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.node_ids,['new']);
  assert.deepEqual(result.output.new_links,[]);
  assert.equal(result.output.package_saved,false);
  assert.deepEqual(f.gestures,['Alt down','drop with Alt','Alt up']);
  assert.deepEqual(f.viewport(),[1,0,0,16,0]);
});

for (const dragOverlay of ['dialog','mask','wizard']) test('SCN-27 blocks an active drag when a '+dragOverlay+' appears',async ()=>{
  const f=studio({direct:false,dragProxy:'window',dragOverlay,previewId:null});
  const result=await f.runtime.runStudioOp(op,{...base,mode:'add',autolink:false});
  assert.equal(result.error.code,'SCENARIO_GRAPH_BLOCKED');
  assert.equal(result.phase,'add_node');
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(result.output.node_ids,[]);
  assert.equal(result.output.viewport_restored,true);
  assert.equal(result.output.package_saved,false);
  assert.deepEqual(f.gestures,['Alt down','Alt up']);
});

test('SCN-04 tolerates selection and subpixel geometry and scroll changes before drop',async ()=>{
  const f=studio({hiddenControlPort:true,beforeDrop({root,sorting,select}){
    sorting.FCell.geometry.x+=0.25;
    root.scrollLeft+=0.25;
    select(sorting.FCell);
  }});
  const result=await f.runtime.runStudioOp(op,insert);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.package_saved,false);
  assert.deepEqual(f.links(),[['sorting','new'],['new','filter']]);
  assert.deepEqual(f.viewport(),[1,0,0,16,0]);
});

for (const [label,stage,change,previewId] of [
  ['a node appears','check_drop_start',({addNode})=>addNode('other','sorting',800,700)],
  ['a node disappears','check_drop',({allNodes})=>allNodes.pop()],
  ['a node icon changes','check_drop_start',({sorting})=>{sorting.FIconCls='bg-vendor-icon-filterdata';}],
  ['a node moves','check_drop_start',({sorting})=>{sorting.FCell.geometry.x+=8;}],
  ['a link appears','check_drop',({allNodes,sorting,addLink,port})=>
    addLink('other',port(allNodes.at(-1),1),port(sorting,0))],
  ['a link disappears','check_drop_start',({allLinks,removeLink})=>removeLink(allLinks[0])],
  ['an original node moves with a preview','check_drop',({sorting})=>{sorting.FCell.geometry.x+=8;},null],
  ['an original link disappears with a preview','check_drop',({allLinks,removeLink})=>removeLink(allLinks[0]),null],
]) test('SCN-04 refuses a drop when '+label,async ()=>{
  const f=studio({nodes:3,previewId,beforeDrop({command,...graph}){
    if (command===stage) change(graph);
  }});
  const result=await f.runtime.runStudioOp(op,insert);
  assert.equal(result.error.code,'SCENARIO_GRAPH_CHANGED_BEFORE_DROP');
  if (stage==='check_drop') assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.output.package_saved,false);
  assert.deepEqual(f.gestures,stage==='check_drop'?['Alt down','Alt up']:[]);
});

test('SCN-27 preserves the refusal code and phase from a wrapped Playwright error',async ()=>{
  const f=studio({direct:false});
  const result=await f.runtime.runStudioOp(op,{...base,mode:'add',autolink:false,position:{x:96,y:96}});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.phase,'preflight');
  assert.equal(result.error.code,'SCENARIO_POSITION_OCCUPIED');
  assert.doesNotMatch(JSON.stringify(result),/private-page-script/);
  assert.deepEqual(f.gestures,[]);
});

for (const gridSize of [undefined,16]) test(`SCN-27 verifies (200, 100) on the ${gridSize??8}px grid`,async ()=>{
  const f=studio({direct:false,gridSize,snapOffset:gridSize===undefined?0.0625:0});
  const result=await f.runtime.runStudioOp(op,{...base,mode:'add',autolink:false,position:{x:200,y:100}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.node_ids,['new']);
  assert.equal(result.output.requested_state_verified,true);
});

test('SCN-27 scrolls a clipped palette row into view and waits for it to settle before dragging',async ()=>{
  const f=studio({direct:false,paletteOffscreen:true});
  const result=await f.runtime.runStudioOp(op,{...base,mode:'add',autolink:false});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.node_ids,['new']);
  assert.deepEqual(f.gestures,['scroll palette row','Alt down','drop with Alt','Alt up']);
  assert.deepEqual(f.viewport(),[1,0,0,16,0]);
});

for (const [offset,status] of [
  [56,'NOT_APPLIED'],[64,'NOT_APPLIED'],[72,'NOT_APPLIED'],
  [80,'SUCCEEDED'],[96,'SUCCEEDED'],[160,'SUCCEEDED'],
]) test(`SCN-27 with shared table GUIDs returns ${status} at source offset +${offset}`,async ()=>{
  const f=studio({direct:false,sharedTablePortGuids:true});
  const result=await f.runtime.runStudioOp(op,{...base,mode:'add',autolink:true,source_node_id:'sorting',
    position:{x:96+offset,y:96}});
  assert.equal(result.status,status,JSON.stringify(result));
  assert.equal(result.output.package_saved,false);
  if (status==='NOT_APPLIED') {
    assert.equal(result.phase,'preflight');
    assert.equal(result.effect_possible,false);
    assert.equal(result.error.code,'SCENARIO_AUTOLINK_ZONE_REQUIRED');
    assert.deepEqual(f.gestures,[]);
    assert.deepEqual(f.links(),[]);
  } else {
    assert.deepEqual(f.gestures,['drop with autolinking']);
    assert.deepEqual(f.links(),[['sorting','new']]);
  }
});

test('SCN-27 counts a native non-table autolink to the new node',async ()=>{
  const f=studio({direct:false,autolinkSubtypes:[3]});
  const result=await f.runtime.runStudioOp(op,{...base,mode:'add',autolink:true,source_node_id:'sorting'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.links(),[['sorting','new']]);
});

test('SCN-27 refuses a closer compatible source before dragging',async ()=>{
  const f=studio({direct:false,nearbySourceX:176});
  const result=await f.runtime.runStudioOp(op,{...base,mode:'add',autolink:true,source_node_id:'sorting'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'SCENARIO_AUTOLINK_SOURCE_AMBIGUOUS');
  assert.deepEqual(f.gestures,[]);
  assert.deepEqual(f.links(),[]);
});

test('SCN-27 prefers the requested source to a farther aligned output at offset +80',async ()=>{
  const f=studio({direct:false,nearbySourceX:24});
  const result=await f.runtime.runStudioOp(op,{...base,mode:'add',autolink:true,source_node_id:'sorting',
    position:{x:176,y:96}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.package_saved,false);
  assert.deepEqual(f.gestures,['drop with autolinking']);
  assert.deepEqual(f.links(),[['sorting','new']]);
});

test('SCN-27 accepts a farther aligned output and one free link at the limit',async ()=>{
  const f=studio({direct:false,nearbySourceX:24,links:399});
  const result=await f.runtime.runStudioOp(op,{...base,mode:'add',autolink:true,source_node_id:'sorting'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(f.links().length,400);
  assert.deepEqual(f.links().at(-1),['sorting','new']);
});

test('SCN-27 reserves two compatible input types before dragging at 399 links',async ()=>{
  const f=studio({direct:false,links:399,autolinkSubtypes:[1,3]});
  const result=await f.runtime.runStudioOp(op,{...base,mode:'add',autolink:true,source_node_id:'sorting'});
  assert.equal(f.links().length,399);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'SCENARIO_GRAPH_LIMIT');
  assert.deepEqual(f.gestures,[]);
});

test('SCN-04 can address the unique table edge by endpoints',async ()=>{
  const f=studio();
  const result=await f.runtime.runStudioOp(op,{...base,mode:'insert',source_node_id:'sorting',target_node_id:'filter',
    output_port:0,input_port:0});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.links(),[['sorting','new'],['new','filter']]);
});

for (const [label,options,request,code] of [
  ['node limit',{nodes:200},insert,'SCENARIO_GRAPH_LIMIT'],
  ['net link limit',{links:400},insert,'SCENARIO_GRAPH_LIMIT'],
  ['autolink limit',{direct:false,links:400},{...base,mode:'add',autolink:true,source_node_id:'sorting'},'SCENARIO_GRAPH_LIMIT'],
  ['missing link',{direct:false},insert,'SCENARIO_DIRECT_TABLE_LINK_REQUIRED'],
  ['occupied position',{}, {...insert,position:{x:96,y:96}},'SCENARIO_POSITION_OCCUPIED'],
  ['outside autolink zone',{direct:false},{...base,mode:'add',autolink:true,source_node_id:'sorting',position:{x:312,y:96}},
    'SCENARIO_AUTOLINK_ZONE_REQUIRED'],
]) test('preflight refuses '+label+' before any gesture',async ()=>{
  const f=studio(options);
  const linksBefore=f.links();
  const result=await f.runtime.runStudioOp(op,request);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,code);
  assert.deepEqual(f.gestures,[]);
  assert.deepEqual(f.links(),linksBefore);
  assert.deepEqual(f.viewport(),[1,0,0,16,0]);
});

test('preflight refuses an insert node without a table input',async ()=>{
  const f=studio();
  for (const node_type of ['imports.text','control.condition'])
    await assert.rejects(f.runtime.runStudioOp(op,{...insert,node_type}),/required table ports/);
  assert.deepEqual(f.gestures,[]);
});

test('Alt permits adding a node at 400 existing links',async ()=>{
  const f=studio({links:400});
  const result=await f.runtime.runStudioOp(op,{...base,mode:'add',autolink:false});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(f.links().length,400);
  assert.deepEqual(f.gestures,['Alt down','drop with Alt','Alt up']);
});

async function recover(f,operationId) {
  const inspected=await f.runtime.inspect({operationId});
  assert.equal(inspected.output.state,'pending');
  assert.deepEqual(inspected.output.recovery_options,['accept_observed_state']);
  const observation=await f.runtime.observe({});
  return f.runtime.recover(operationId,{strategy:'accept_observed_state',recoveryOperationId:'reconcile',
    observationId:observation.output.observation_id});
}

test('verifyCode dismisses the owned masked removal prompt without deleting the original link',async ()=>{
  const f=studio({promptReadFailures:2});
  const result=await f.runtime.runStudioOp(op,insert);
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.phase,'remove_direct');
  assert.deepEqual(f.links(),[['sorting','filter'],['sorting','new']]);
  const gestures=f.gestures.slice();

  const accepted=await recover(f,insert.operation_id);
  assert.equal(accepted.status,'SUCCEEDED',JSON.stringify(accepted));
  assert.equal(accepted.phase,'observed_state_accepted');
  assert.equal(accepted.output.direct_link_present,true);
  assert.equal(accepted.output.package_saved,false);
  assert.deepEqual(f.links(),[['sorting','filter'],['sorting','new']]);
  assert.deepEqual(f.gestures,[...gestures,'cancel']);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

test('recovery retries viewport restoration and releases the pending operation without repeating a mutation',async ()=>{
  const f=studio({restoreFailures:1});
  const result=await f.runtime.runStudioOp(op,insert);
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.error.code,'SCENARIO_VIEWPORT_UNCONFIRMED');
  assert.equal(result.output.requested_state_verified,true);
  assert.equal(result.output.viewport_restored,false);
  assert.notDeepEqual(f.viewport(),[1,0,0,16,0]);
  const gestures=f.gestures.slice();
  const recovered=await recover(f,insert.operation_id);
  assert.equal(recovered.status,'SUCCEEDED',JSON.stringify(recovered));
  assert.equal(recovered.output.requested_state_verified,true);
  assert.equal(recovered.output.viewport_restored,true);
  assert.deepEqual(f.viewport(),[1,0,0,16,0]);
  assert.deepEqual(f.gestures,gestures);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

test('a rejected downstream gesture reports the actual partial splice and can be acknowledged',async ()=>{
  const f=studio({failDownstream:true});
  const result=await f.runtime.runStudioOp(op,insert);
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.phase,'connect_downstream');
  assert.equal(result.error.code,'SCENARIO_PORTS_REJECTED');
  assert.equal(result.output.requested_state_verified,false);
  assert.deepEqual(result.output.node_ids,['new']);
  assert.deepEqual(result.output.missing_link_guids,['direct']);
  assert.equal(result.output.direct_link_present,false);
  assert.deepEqual(f.links(),[['sorting','new']]);
  const gestures=f.gestures.slice();
  const accepted=await recover(f,insert.operation_id);
  assert.equal(accepted.status,'SUCCEEDED',JSON.stringify(accepted));
  assert.equal(accepted.phase,'observed_state_accepted');
  assert.equal(accepted.output.requested_state_verified,false);
  assert.equal(accepted.output.package_saved,false);
  assert.deepEqual(f.gestures,gestures);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

test('inspection of a lost successful reply independently verifies the same topology',async ()=>{
  const f=studio({lostReply:true});
  assert.equal((await f.runtime.runStudioOp(op,insert)).status,'AMBIGUOUS');
  const gestures=f.gestures.slice();
  const inspected=await f.runtime.inspect({operationId:insert.operation_id});
  assert.equal(inspected.output.state,'resolved',JSON.stringify(inspected));
  assert.equal(inspected.output.outcome.output.requested_state_verified,true);
  assert.deepEqual(f.gestures,gestures);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

test('the CLI bridge can discard and close an owned draft with shared table GUIDs after recovery, with zero saves',{timeout:10_000},async t=>{
  const directory=await mkdtemp(join(tmpdir(),'insert-autolink-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const resources=await createBundledSkillFixture(t);
  const release=JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
  const f=studio({restoreFailures:1,sharedTablePortGuids:true});
  const browser=new Server({name:'studio-fixture',version:'1'},{capabilities:{tools:{}}});
  browser.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
  let saved=0, cleanupCalls=0;
  browser.setRequestHandler(CallToolRequestSchema,async({params})=>{
    const code=params.arguments.code;
    let value;
    if (code.includes('async function prepareWorkspace')) {
      const options=JSON.parse(code.slice(code.lastIndexOf('(page, ')+7,-1));
      value={...f.metadata.workspacePreparation.state, status:'READY',authenticated:true,target_verified:true,
        loginom_account:'worker',created_draft:true,ownership_verified:true,effect_possible:true,operation_id:'open',
        target:{profile_id:options.profileId,loginom_build:'7.4.2',platform:options.platform,browser:'chromium'},
        package_ref:{path:null,persisted:false,read_only:false}};
    } else if (code.includes('async function observeGeometry')) {
      value={version:1,source:'prepare_same_browser_page',observed:{document_id:'document'}};
    } else if (code.includes('async function closeOwnedPackage')) {
      const [options]=JSON.parse('['+code.slice(code.lastIndexOf(')(page,')+7,-1)+']');
      cleanupCalls++;
      assert.equal(options.cliDiscard,'unsaved_mutations');
      assert.equal(options.unsavedDraft,true);
      value={version:1,status:'SUCCEEDED',session_id:'session',document_id:'document',account:'worker',
        package_path:null,unsaved_changes_discarded:true,unsaved_mutations_discarded:true,reason:null,
        package_closed:true,logged_out:true,packages_before:1,packages_after:0};
    } else if (code.includes('__loginomConnectionTimelineV1') && !code.includes('async function editScenario')) {
      value={status:'SUCCEEDED',action_key:'connection.timeline',action_revision:'1',phase:'observed',
        effect_possible:false,trace:[],error:null,output:{timeline:null}};
    } else {
      if (/"action_key":"package\.save(?:_as|_checkpoint)?"/.test(code)) saved++;
      value=await f.execute(code);
    }
    return {content:[{type:'text',text:JSON.stringify(value)}]};
  });
  const [browserTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:'insert-autolink-agent',version:'1'});
  const metadata={client:'test',clientRevision:'d'.repeat(64),sessionId:'session'};
  let bridge;
  try {
    await browser.connect(serverTransport);
    bridge=await createBridge({mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,
      resources:resources.resources,loginomUrl:origin+'/app/',stateDir:directory,closeSavedPackageOnShutdown:true,
      storageDirectories:{inputs:'/user',packages:'/user',exports:'/user'},
      actionManifestUri:release.actionManifestUri,actionManifestSha256:release.actionManifestSha256},
    {directory,metadata,artifactStore:await createArtifactStore({directory:join(directory,'input')}),save:async()=>{}},{browserTransport});
    const [agentTransport,bridgeTransport]=InMemoryTransport.createLinkedPair();
    await Promise.all([bridge.server.connect(bridgeTransport),client.connect(agentTransport)]);
    const call=async(name,args)=>{
      const result=await client.callTool({name,arguments:args});
      assert.ok(!result.isError,JSON.stringify(result));
      return JSON.parse(result.content[0].text);
    };
    const prepared=await call('dock_prepare',{intent:'new_draft',operation_id:'open'});
    assert.equal(prepared.workspace.status,'READY',JSON.stringify(prepared));
    assert.equal((await call(op.tool.name,insert)).status,'AMBIGUOUS');
    assert.equal(bridge.hasUnsettledWork(),true);
    const inspected=await call('dock_operation_inspect',{operation_id:'edit'});
    assert.deepEqual(inspected.output.recovery_options,['accept_observed_state']);
    const observed=await call('dock_workspace_observe',{scope:'all'});
    const recovered=await call('dock_operation_recover',{operation_id:'edit',observation_id:observed.output.observation_id,
      strategy:'accept_observed_state',recovery_operation_id:'reconcile'});
    assert.equal(recovered.status,'SUCCEEDED',JSON.stringify(recovered));
    assert.equal(bridge.hasUnsettledWork(),false);
    assert.deepEqual(f.viewport(),[1,0,0,16,0]);
    const closed=await bridge.close();
    assert.equal(closed.browser_transport_closed,true);
    assert.equal(closed.package_cleanup.status,'SUCCEEDED',JSON.stringify(closed));
    assert.equal(cleanupCalls,1);
    assert.equal(saved,0);
    assert.equal(f.gestures.filter(gesture=>gesture.startsWith('drop')).length,1);
  } finally {
    await client.close();
    await bridge?.close();
    await browser.close();
  }
});
