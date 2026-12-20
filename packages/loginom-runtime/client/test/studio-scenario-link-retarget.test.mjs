import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {chromium} from 'playwright-core';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {createBridge} from '../lib/bridge.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createBundledSkillFixture} from './support/bundled-skill-fixture.mjs';

const origin='http://scenario.test';
const prefix='MF;TF-1';
const workflow={workflow_id:'workflow',tab_tid:'scenario-tab',prefix,navigation_path:[]};
const request={operation_id:'retarget',document_id:'document',workflow_id:'workflow',
  link_guid:'original-link',target_node_guid:'new',port_index:0};

async function fixture(t,variant) {
  const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,
    chromiumSandbox:true,args:['--no-proxy-server']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:720,height:340}});
  await page.route(origin+'/**',route=>route.fulfill({contentType:'text/html',body:`<!doctype html>
    <div class="x-tab-active" data-tid="${workflow.tab_tid}">Package</div>
    <div data-tid="${prefix};ModelForm;cmpDiagram" style="overflow:auto;width:620px;height:260px">
      <svg width="2000" height="420" style="display:block"><g></g></svg>
    </div>
    <button>Save</button><button>Save As</button>`}));
  await page.goto(origin+'/app/');
  await page.evaluate(({workflow,request,variant})=>{
    const root=document.querySelector('[data-tid$=";cmpDiagram"]'),layer=root.querySelector('g');
    const events=[];
    for (const button of document.querySelectorAll('button')) button.onclick=()=>events.push(button.textContent);
    function draw(tag,attrs) {
      const element=document.createElementNS('http://www.w3.org/2000/svg',tag);
      for (const [key,value] of Object.entries(attrs)) element.setAttribute(key,value);
      layer.append(element);
      return element;
    }
    function node(id,label,x,y) {
      return {FGuid:id,FLabel:{FRawValue:label},FIconCls:id==='old'?'bg-vendor-icon-joindata':'bg-vendor-icon-table',
        GetNodeName(){return {then:resolve=>resolve(this.FLabel.FRawValue)};},
        FCell:{geometry:{x,y}},FPorts:[{FCollection:[]}]};
    }
    const distant=['offscreen','hidden-bend','invalid-drop','lost-reply','lost-mouse-up','ignored-mouse-up'].includes(variant);
    const nodes=[node('source','Source',400,55),node('old','Left join',550,55),
      node('new','Union',distant?1540:515,145),node('other','Other',385,98)];
    const states=new Map(),ports=[];
    function port(owner,tid,id,direction,subtype,name) {
      const {x,y}=owner.FCell.geometry;
      const drawing=draw('rect',{x:x-5,y:y-5,width:10,height:10,'data-tid':workflow.prefix+';Graph;'+owner.FGuid+';'+tid});
      const cell={id:owner.FGuid+'-'+id,parent:owner.FCell,edges:[]};
      const value={FGuid:id,FType:direction,FSubType:subtype,FDisplayName:{then:resolve=>resolve(name)},FCell:cell,parent:owner};
      states.set(cell,{cell,shape:{node:drawing}});
      ports.push(value);
      owner.FPorts[0].FCollection.push(value);
      return value;
    }
    const out=port(nodes[0],'Output_Data-0','out',1,1,'Output');
    const old=port(nodes[1],'Input_Data-1','old-in',0,1,'Right');
    const target=port(nodes[2],variant==='incompatible'?'Input_Var-0':'Input_Data-0','new-in',0,
      variant==='incompatible'?3:1,'First input');
    const other=port(nodes[3],'Input_Data-0',variant==='shared-port-guid'?'new-in':'other-in',0,1,'Input');
    function edge(id,from,to) {
      const fromPosition=from.parent.FCell.geometry,toPosition=to.parent.FCell.geometry;
      const tid=`${workflow.prefix};Graph;${from.parent.FGuid}|Output_Data-0|${to.parent.FGuid}|Input_Data-1`;
      const drawing=draw('path',{d:`M ${fromPosition.x},${fromPosition.y} L ${toPosition.x},${toPosition.y}`,
        'data-tid':tid,stroke:'black','stroke-width':6});
      layer.prepend(drawing);
      const cell={edge:true,source:from.FCell,target:to.FCell};
      from.FCell.edges.push(cell);
      to.FCell.edges.push(cell);
      states.set(cell,{cell,shape:{node:drawing}});
      return {FGuid:id,FSourcePort:from,FTargetPort:to,FCell:cell};
    }
    const original=edge(request.link_guid,out,old);
    const links=[original,edge('other-link',out,other)];
    if (variant==='occupied') {
      const owner=node('occupant-source','Occupant source',430,185);
      nodes.push(owner);
      links.push(edge('occupant',port(owner,'Output_Data-0','occupant-out',1,1,'Output'),target));
    }
    if (variant==='cycle') {
      const downstream=port(nodes[2],'Output_Data-0','new-out',1,1,'Output');
      const intermediate=port(nodes[3],'Output_Data-0','other-out',1,1,'Output');
      const sourceInput=port(nodes[0],'Input_Data-0','source-in',0,1,'Input');
      links.push(edge('downstream',downstream,other),edge('back-to-source',intermediate,sourceInput));
    }
    let selection=[],bend;
    const view={scale:1,translate:{x:0,y:0},getState:cell=>states.get(cell),
      scaleAndTranslate(scale,x,y){
        events.push(['scale',scale]);
        Object.assign(view,{scale,translate:{x,y}});
        layer.setAttribute('transform',`scale(${scale}) translate(${x} ${y})`);
      },
      setScale(scale){view.scaleAndTranslate(scale,view.translate.x,view.translate.y);}};
    const graph={container:root,view,isMouseDown:false,getSelectionCells:()=>selection,
      getCellAt(x,y){
        const {left,top}=root.getBoundingClientRect();
        return ports.find(p=>{
          const box=states.get(p.FCell).shape.node.getBoundingClientRect();
          const px=x+left-root.scrollLeft,py=y+top-root.scrollTop;
          return px>=box.left&&px<=box.right&&py>=box.top&&py<=box.bottom;
        })?.FCell;
      }};
    const handler={index:null,isTarget:false,reset(){handler.index=null;handler.isTarget=false;},
      marker:{validState:null}};
    graph.selectionCellsHandler={getHandler:cell=>cell===original.FCell&&selection.includes(cell)?handler:null};
    const drawing=states.get(original.FCell).shape.node;
    drawing.addEventListener('click',()=>{
      events.push('select');
      selection=[original.FCell];
      if (variant==='hidden-bend') return;
      const {x,y}=original.FTargetPort.parent.FCell.geometry;
      bend=draw('rect',{x:x-3.5,y:y-3.5,width:7,height:7,
        'data-tid':drawing.getAttribute('data-tid')+';TargetBend'});
      bend.addEventListener('mousedown',event=>{
        if (!event.isTrusted) return;
        events.push('bend-down');
        graph.isMouseDown=true;
        handler.index=1;
        handler.isTarget=true;
        states.get(target.FCell).shape.node.removeAttribute('data-tid');
      });
    });
    root.addEventListener('mousemove',event=>{
      if (!handler.isTarget) return;
      const {left,top}=root.getBoundingClientRect();
      const cell=graph.getCellAt(event.clientX-left+root.scrollLeft,event.clientY-top+root.scrollTop);
      handler.marker.validState=variant==='invalid-drop'?null:view.getState(cell);
    });
    root.addEventListener('mouseup',event=>{
      if (!handler.isTarget) return;
      graph.isMouseDown=false;
      handler.reset();
      const destination=ports.find(port=>port.FCell===handler.marker.validState?.cell);
      if (!destination || event.target!==states.get(destination.FCell).shape.node || variant==='ignored-mouse-up') return;
      events.push('drop');
      const displaced=links.find(link=>link.FTargetPort===destination);
      if (displaced) {
        for (const port of [displaced.FSourcePort,destination])
          port.FCell.edges=port.FCell.edges.filter(cell=>cell!==displaced.FCell);
        states.get(displaced.FCell).shape.node.remove();
        links.splice(links.indexOf(displaced),1);
      }
      original.FTargetPort.FCell.edges=[];
      destination.FCell.edges.push(original.FCell);
      original.FTargetPort=destination;
      original.FCell.target=destination.FCell;
      const {x,y}=destination.parent.FCell.geometry;
      drawing.setAttribute('d',`M 400,55 L ${x},${y}`);
      nodes[1].FLabel.FRawValue='Join';
      if (variant==='recreated-link') original.FGuid='replacement-link';
      if (variant==='unrelated-change') links[1].FGuid='different-unrelated-link';
      bend.remove();
    });
    root.scrollLeft=280;
    root.scrollTop=13;
    const nativeWorkflow={},connection={Connected:true,UserName:'worker',Session:{}};
    const diagram={FNodes:{FCollection:nodes},FLinks:{FCollection:links},FmxGraph:graph};
    if (variant==='native-incompatible') diagram.FValidatedConnectionsCache={FCache:{[out.FCell.id]:{[target.FCell.id]:false}}};
    class ModelForm { FDiagram=diagram; }
    const tab={Controller:{Node:{data:{node:nativeWorkflow}},FController:new ModelForm()}};
    const main={FMapTree:{FServerConnection:connection},Items:{Workspace:{getActiveTab:()=>tab}}};
    globalThis.bg={app:{Version:'7.4.2',ModelForm,Application:{FInstance:{FMainForm:main}}}};
    globalThis.__loginomDockPreparationV1={id:request.document_id,document,receipts:new Map([['prepared',{
      phase:'verified',workflowId:workflow.workflow_id,stepWorkflowNode:nativeWorkflow,packageNode:{ReadOnly:false},
      tab:document.querySelector('.x-tab-active'),request:JSON.stringify({session:'session'}),
      stepSession:{account:'worker',connection,nativeSession:connection.Session}}]])};
    globalThis.fixtureState=()=>({events,links:links.map(link=>[link.FGuid,link.FSourcePort.FGuid,link.FTargetPort.FGuid]),
      nodes:nodes.map(n=>n.FGuid),view:[view.scale,view.translate.x,view.translate.y,root.scrollLeft,root.scrollTop]});
  },{workflow,request,variant});
  if (['lost-mouse-up','ignored-mouse-up'].includes(variant)) {
    const up=page.mouse.up.bind(page.mouse);
    let lost=false;
    page.mouse.up=async()=>{
      await up();
      if (lost) return;
      lost=true;
      throw Error('Fixture lost the mouse-up reply');
    };
  }
  const metadata={workspaceReady:true,sessionId:'session',workflowRef:workflow,
    workspacePreparation:{operation_id:'prepared',state:{status:'READY',document_id:request.document_id,
      workflow_ref:workflow,loginom_account:'worker',package_ref:{read_only:false},target:{loginom_build:'7.4.2'}}}};
  const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:{metadata,loginomUrl:origin+'/app/'},
    execute:code=>code.includes('function workspaceUiCapability(')
      ? {action_key:'workspace.observe',action_revision:'1',operation_id:'read-ui',phase:'observed',
        status:'SUCCEEDED',effect_possible:false,error:null,trace:[],
        output:{origin,loginom_build:'7.4.2',authenticated:true,workflow_ref:workflow,ui:{elements:[]}}}
      : new Function('page','return ('+code+')(page)')(page)});
  return {page,runtime,run:args=>runtime.runStudioOp(findStudioOp('dock_scenario_link_retarget'),args),
    state:()=>page.evaluate(()=>globalThis.fixtureState())};
}

test('SCN-29 inspects the original operation after a lost drop reply and closes the draft without saving',async t=>{
  const {page,state}=await fixture(t,'lost-reply');
  await page.evaluate(() => {
    const {FMapTree:map}=bg.app.Application.FInstance.FMainForm;
    const receipt=__loginomDockPreparationV1.receipts.get('prepared');
    const node=Object.assign(receipt.packageNode,{Package:{},HasRunningNodes:()=>false});
    receipt.request=JSON.stringify({session:'session',intent:'new_draft'});
    receipt.packageInventoryBefore=0;
    map.PackageNodes={Count:1,Items:()=>node};
    map.HasRunningNodes=()=>false;
    map.FServerConnection.Session.IsPackageModified=async()=>false;
    map.ClosePackage=async()=>{
      map.PackageNodes.Count=0;
      receipt.tab.remove();
      return true;
    };
    document.body.insertAdjacentHTML('beforeend',`
      <button data-tid="MF;cntMain;tlbMainToolbar;btnAvatar">worker</button>
      <div data-tid="MF;AppMenuForm" hidden>
        <span data-tid="MF;AppMenuForm;p.h;p.t">worker</span>
        <button data-tid="MF;AppMenuForm;btnLogOut">Log out</button>
      </div>
      <div data-tid="LoginForm;Login;edtUsername" hidden><input></div>`);
    const at=tid=>document.querySelector('[data-tid='+JSON.stringify(tid)+']');
    const avatar=at('MF;cntMain;tlbMainToolbar;btnAvatar'),menu=at('MF;AppMenuForm');
    avatar.onclick=()=>{menu.hidden=false;};
    at('MF;AppMenuForm;btnLogOut').onclick=()=>{
      avatar.hidden=true;
      menu.hidden=true;
      at('LoginForm;Login;edtUsername').hidden=false;
    };
  });
  const directory=await mkdtemp(join(tmpdir(),'studio-retarget-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const {resources}=await createBundledSkillFixture(t);
  const release=JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
  const browser=new Server({name:'retarget-browser',version:'1'},{capabilities:{tools:{}}});
  t.after(()=>browser.close());
  browser.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
  browser.setRequestHandler(CallToolRequestSchema,async({params})=>{
    const {code}=params.arguments;
    let value;
    if (code.includes('async function prepareWorkspace(')) {
      const {expectedBuild,profileId,platform}=JSON.parse(code.slice(code.lastIndexOf(')(page, ')+8,-1));
      value={status:'READY',authenticated:true,target_verified:true,created_draft:true,ownership_verified:true,effect_possible:true,
        target:{loginom_build:expectedBuild,profile_id:profileId,platform,browser:'chromium'},loginom_account:'worker',
        operation_id:'prepared',document_id:request.document_id,workflow_ref:workflow,
        package_ref:{path:null,persisted:false,read_only:false}};
    } else {
      value=await Function('return ('+code+')')()(page);
      if (value.action_key==='scenario.link.retarget' && value.operation_id===request.operation_id && value.status==='SUCCEEDED'
        && code.includes('function browserReceipt(')) throw Error('Fixture lost the browser reply after drop');
    }
    return {content:[{type:'text',text:JSON.stringify(value)}]};
  });
  const [browserTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  await browser.connect(serverTransport);
  const metadata={sessionId:'session',client:'test',clientRevision:'d'.repeat(64),workspaceReady:false};
  const bridge=await createBridge({mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,resources,
    closeSavedPackageOnShutdown:true,loginomUrl:origin+'/app/',stateDir:directory,
    storageDirectories:{inputs:'/user',packages:'/user',exports:'/user'},
    actionManifestUri:release.actionManifestUri,actionManifestSha256:release.actionManifestSha256},
  {directory,metadata,artifactStore:await createArtifactStore({directory:join(directory,'input')}),save:async()=>{}},{browserTransport});
  t.after(()=>bridge.close());
  const client=new Client({name:'retarget-agent',version:'1'});
  t.after(()=>client.close());
  const [agentTransport,bridgeTransport]=InMemoryTransport.createLinkedPair();
  await Promise.all([bridge.server.connect(bridgeTransport),client.connect(agentTransport)]);
  const call=(name,args)=>client.callTool({name,arguments:args});
  const tool='dock_scenario_link_retarget';
  const prepared=await call('dock_prepare',{intent:'new_draft',operation_id:'prepared'});
  assert.equal(metadata.workspaceReady,true,prepared.content[0].text);
  const before=await state();
  const outcome=(await call(tool,request)).structuredContent;
  assert.equal(outcome?.status,'AMBIGUOUS',JSON.stringify(outcome));
  assert.equal(bridge.hasUnsettledWork(),true);

  const inspect=async()=>JSON.parse((await call('dock_operation_inspect',{operation_id:request.operation_id})).content[0].text).output;
  const setScroll=scroll=>page.evaluate(scroll=>{document.querySelector('[data-tid$=";cmpDiagram"]').scrollLeft=scroll;},scroll);
  await setScroll(0);
  assert.equal((await inspect()).state,'pending','A changed viewport must prevent settlement');
  assert.equal(bridge.hasUnsettledWork(),true);
  await setScroll(before.view[3]);
  const renameOtherLink=guid=>page.evaluate(guid=>{
    const {Items}=bg.app.Application.FInstance.FMainForm;
    Items.Workspace.getActiveTab().Controller.FController.FDiagram.FLinks.FCollection[1].FGuid=guid;
  },guid);
  await renameOtherLink('changed-other-link');
  assert.equal((await inspect()).state,'pending','A changed unrelated link must prevent settlement');
  await renameOtherLink(before.links[1][0]);
  const inspected=await inspect();
  assert.equal(inspected.state,'resolved',JSON.stringify(inspected));
  assert.equal(inspected.outcome.status,'SUCCEEDED');
  assert.equal(inspected.outcome.output.link_guid,request.link_guid);
  assert.equal(inspected.outcome.output.previous_target_port_guid,'old-in');
  assert.equal(inspected.outcome.output.target_port_guid,'new-in');
  assert.equal(bridge.hasUnsettledWork(),false);
  const after=await state();
  assert.ok(after.events[0][1]<before.view[0]);
  assert.deepEqual(after,{...before,links:[['original-link','out','new-in'],before.links[1]],
    events:[after.events[0],'select','bend-down','drop',['scale',1]]});

  const next=await call(tool,{...request,operation_id:'next',target_node_guid:'old',port_index:1});
  assert.equal(next.structuredContent?.status,'SUCCEEDED',JSON.stringify(next));
  assert.deepEqual((await state()).links,before.links);
  const completed=await bridge.close();
  assert.equal(completed.package_cleanup?.status,'SUCCEEDED',JSON.stringify(completed));
  assert.equal(completed.package_cleanup.package_closed,true);
  assert.equal(completed.package_cleanup.logged_out,true);
  assert.deepEqual((await state()).events.filter(event=>event==='Save'||event==='Save As'),[]);
});

test('SCN-29 drags the selected TargetBend and preserves the link GUID, source, and rest of the graph',async t=>{
  const op=findStudioOp('dock_scenario_link_retarget');
  assert.ok(op,'The Studio registry is missing the link-retarget operation');
  const f=await fixture(t);
  const before=await f.state();
  const outcome=await f.run(request);
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.equal(outcome.output.link_guid,request.link_guid);
  assert.equal(outcome.output.target_port_guid,'new-in');
  assert.equal(outcome.output.package_saved,false);
  assert.deepEqual(await f.run(request),outcome);
  assert.deepEqual(await f.state(),{...before,events:['select','bend-down','drop'],
    links:[['original-link','out','new-in'],before.links[1]]});
});

test('SCN-29 accepts current endpoints and a named input, zooms and scrolls, and restores the viewport',async t=>{
  const f=await fixture(t,'offscreen');
  const before=await f.state();
  const {link_guid,port_index,...ids}=request;
  const outcome=await f.run({...ids,source_node_guid:'source',source_port:'Output_Data-0',
    current_target_node_guid:'old',current_target_port:1,port_name:'First input'});
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  const after=await f.state();
  assert.deepEqual(after.view,before.view);
  assert.deepEqual(after.links,[['original-link','out','new-in'],before.links[1]]);
  assert.ok(after.events[0][1]<before.view[0]);
  assert.deepEqual(after.events.slice(1),['select','bend-down','drop',['scale',1]]);
});

test('SCN-29 offers observation-based recovery when the browser returns an ambiguous drop receipt',async t=>{
  const {runtime,run,state}=await fixture(t,'lost-mouse-up');
  const before=await state();
  assert.equal((await run(request)).status,'AMBIGUOUS');
  const {output}=await runtime.inspect({operationId:request.operation_id});
  assert.equal(output.state,'pending');
  assert.deepEqual(output.recovery_options,['accept_observed_state']);
  const observation=await runtime.observe({scope:'all'});
  const recovered=await runtime.recover(request.operation_id,{strategy:'accept_observed_state',
    recoveryOperationId:'verified-retarget',observationId:observation.output.observation_id});
  assert.equal(recovered.status,'SUCCEEDED');
  assert.equal(recovered.output.link_guid,request.link_guid);
  assert.equal(runtime.hasUnsettledWork(),false);
  const after=await state();
  assert.deepEqual(after,{...before,links:[['original-link','out','new-in'],before.links[1]],
    events:[after.events[0],'select','bend-down','drop',['scale',1]]});
});

test('SCN-29 settles a lost mouse-up with the original link and restored viewport as NOT_APPLIED',async t=>{
  const {runtime,run,state}=await fixture(t,'ignored-mouse-up');
  const before=await state();
  const outcome=await run(request);
  assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
  assert.equal(outcome.effect_possible,false);
  assert.equal(runtime.hasUnsettledWork(),false);
  const after=await state();
  assert.deepEqual(after,{...before,events:[after.events[0],'select','bend-down',['scale',1]]});
});

for (const [variant,overrides,code] of [
  ['occupied',{},'OCCUPIED'],
  ['incompatible',{},'INCOMPATIBLE'],
  ['native-incompatible',{},'INCOMPATIBLE'],
  ['cycle',{},'CYCLE'],
  ['missing link',{link_guid:'absent'},'LINK_NOT_UNIQUE'],
  ['missing port',{port_index:99},'PORT_NOT_UNIQUE'],
  ['missing current port',{link_guid:undefined,source_node_guid:'source',source_port:'out',
    current_target_node_guid:'old',current_target_port:99},'LINK_NOT_UNIQUE'],
]) test('SCN-29 refuses '+variant+' before any gesture and clears pending',async t=>{
  const f=await fixture(t,variant);
  const before=await f.state();
  const args=Object.fromEntries(Object.entries({...request,...overrides}).filter(([,value])=>value!==undefined));
  const outcome=await f.run(args);
  assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
  assert.equal(outcome.error.code,'SCENARIO_RETARGET_'+code);
  assert.equal(outcome.effect_possible,false);
  assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.deepEqual(await f.state(),before);
});

for (const [variant,gesture] of [['hidden-bend',['select']],['invalid-drop',['select','bend-down']]])
  test('SCN-29 restores the viewport and keeps the graph intact after '+variant,async t=>{
    const f=await fixture(t,variant);
    const before=await f.state();
    const outcome=await f.run(request);
    assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
    assert.equal(outcome.effect_possible,false);
    assert.equal(f.runtime.hasUnsettledWork(),false);
    const after=await f.state();
    assert.ok(after.events[0][1]<before.view[0]);
    assert.deepEqual(after,{...before,events:[after.events[0],...gesture,['scale',1]]});
  });

test('SCN-29 validates selector combinations and publishes a bounded MCP schema',async t=>{
  const op=findStudioOp('dock_scenario_link_retarget');
  assert.equal(op.enabled({userProfile:true}),true);
  assert.equal(op.enabled({userProfile:false}),false);
  assert.ok(op.tool.description.length<=500);
  assert.ok(Buffer.byteLength(JSON.stringify(op.tool.inputSchema))<2000);
  const f=await fixture(t);
  await assert.rejects(f.run({...request,source_node_guid:'source'}),/either link_guid/);
  await assert.rejects(f.run({...request,target_port:'new-in'}),/exactly one target port/);
  assert.deepEqual((await f.state()).events,[]);
});

for (const variant of ['recreated-link','unrelated-change'])
  test('SCN-29 leaves an ambiguous receipt on '+variant+' after drop',async t=>{
    const f=await fixture(t,variant);
    const before=await f.state();
    const {port_index,...ids}=request;
    const outcome=await f.run({...ids,target_port:'new-in'});
    assert.equal(outcome.status,'AMBIGUOUS',JSON.stringify(outcome));
    assert.equal(outcome.error.code,'SCENARIO_RETARGET_UNEXPECTED_DELTA');
    assert.equal(outcome.effect_possible,true);
    assert.equal(f.runtime.hasUnsettledWork(),true);
    const after=await f.state();
    assert.deepEqual(after.view,before.view);
    assert.deepEqual(after.events,['select','bend-down','drop']);
  });

test('SCN-29 scopes an explicit port GUID to its specified node',async t=>{
  const f=await fixture(t,'shared-port-guid');
  const before=await f.state();
  const {port_index,...ids}=request;
  const outcome=await f.run({...ids,target_port:'new-in'});
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.deepEqual(await f.state(),{...before,events:['select','bend-down','drop'],
    links:[['original-link','out','new-in'],before.links[1]]});
});

test('SCNC-78 refuses a named replacement that does not occupy the requested input',async t=>{
  const f=await fixture(t,'occupied');
  const before=await f.state();
  const outcome=await f.run({...request,replace_occupied:{
    link_guid:'original-link',occupied_link_guid:'other-link',
  }});
  assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
  assert.equal(outcome.error.code,'SCENARIO_RETARGET_REPLACEMENT_MISMATCH');
  assert.equal(outcome.effect_possible,false);
  assert.deepEqual(await f.state(),before);
});

test('SCNC-78 replaces only the named occupant and preserves the independent branch',async t=>{
  const f=await fixture(t,'occupied');
  const before=await f.state();
  const outcome=await f.run({...request,replace_occupied:{
    link_guid:'original-link',occupied_link_guid:'occupant',
  }});
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.equal(outcome.output.replaced_link_guid,'occupant');
  assert.equal(outcome.output.package_saved,false);
  assert.deepEqual(await f.state(),{...before,events:['select','bend-down','drop'],
    links:[['original-link','out','new-in'],before.links[1]]});
});
