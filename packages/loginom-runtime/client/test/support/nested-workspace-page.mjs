import assert from 'node:assert/strict';
import vm from 'node:vm';

// LAB-1543 DOM: entering keeps TF-1 and changes breadcrumbs; service GUIDs
// repeat. Leaving can retain the selected owner's breadcrumb.
export function nestedWorkspacePage({loseReply=false,foreignOwner=false,block=false,trialFail=null,loseDispatchReply=false,entryOnSelection=false,foreignSelection=false,playwrightErrors=false,tablePorts=false,linkMask=null,disconnectAt=null,replaceDrag=false,dragStart='press',targetIcon=null,linkViewport=false,appendInput=false,rejectLink=false,secondLevel=false,inactiveControl=false}={}) {
  class PackageTreeNode {}; class WorkFlowTreeNode {}; class ModelForm {};
  const prefix='MF;TF-1',tabTid='MF;cntMain;cntWorkspace;Workspace;t.br;tb-1';
  const element=(tid,text='')=>({tid,textContent:text,isConnected:true,getAttribute:()=>tid,
    getBoundingClientRect:()=>({width:20,height:20}),classList:{contains:()=>true},querySelectorAll:s=>s==='.maptree-icon-workflow'&&text==='Scenario'?[{}]:[]});
  const tab=element(tabTid),root=element(prefix+';ModelForm;cmpDiagram');
  const views=[];
  if(linkViewport) Object.assign(root,{scrollLeft:120,scrollTop:12,
    getBoundingClientRect:()=>({x:100,y:100,width:900,height:600})});
  const pkg=new PackageTreeNode();pkg.PackageFileName='/worker/nested.lgp';
  const outer=Object.assign(new WorkFlowTreeNode(),{ParentNode:pkg});
  const owner={FGuid:'supernode',ParentNode:outer};
  const inner=Object.assign(new WorkFlowTreeNode(),{ParentNode:{ParentNode:owner}});
  const nestedOwner={FGuid:'nested-supernode',ParentNode:inner};
  const deepest=Object.assign(new WorkFlowTreeNode(),{ParentNode:{ParentNode:nestedOwner}});
  let selectedNestedOwner=false;
  let current=outer,crumbs=['Server','Packages','Package','Module','Scenario'],clicks=0,masked=false;
  const states=new Map(),nodes=[];
  const add=(id,label,icon)=>{
    const node={FGuid:id,FIconCls:icon,FCell:{geometry:{x:100,y:100}},FPorts:[],data:{}};
    node.FLabel={parent:node,FCell:{parent:node.FCell,visible:true},FRawValue:label};
    states.set(node.FCell,{shape:{node:element(prefix+';Graph;'+label)}});
    states.set(node.FLabel.FCell,{text:{node:element(prefix+';Graph;'+label+';Label;Label',label)}});
    nodes.push(node);return node;
  };
  const composite=add('supernode','Подмодель','bg-vendor-icon-modelgeneric');
  owner.FModelNode=composite.data;
  const nestedComposite=secondLevel&&add('nested-supernode','Вложенная','bg-vendor-icon-modelgeneric');
  if(secondLevel)nestedOwner.FModelNode=nestedComposite.data;
  const service=add('repeated-guid','Переменные_сценария','bg-vendor-icon-user-variables');
  const innerService=add('repeated-guid','Переменные_сценария','bg-vendor-icon-user-variables');
  const calc=add('calc','Калькулятор','bg-vendor-icon-calcdata');
  const input=add('input','Входной_узел','bg-vendor-icon-nullvendor');
  const output=add('output','Выходной_узел','bg-vendor-icon-nullvendor');
  const addPort=({node,direction,x,suffix=direction+'_Data-0',subtype=1},i)=>{
    const nodeTid=states.get(node.FCell).shape.node.tid;
    const drawing={...element(nodeTid+';'+suffix),contains:e=>e===drawing,
      getBoundingClientRect:()=>{
        if(!linkViewport)return {x,y:10,width:20,height:20};
        const scale=graph.view.scale;
        return {x:100+(i===0?100:i===1?(linkViewport==='scroll'?800:2200):400)*scale-root.scrollLeft,
          y:100+200*scale-root.scrollTop,width:16*scale,height:24*scale};
      }};
    const cell={id:'port-'+i,parent:node.FCell,visible:true,edges:[]};
    const port={FCell:cell,FGuid:'native-'+i,FType:direction==='Output'?1:0,FSubType:subtype,parent:node,data:{}};
    node.FPorts.push({FCollection:[port]});
    states.set(cell,{shape:{node:drawing}});
    return {node,drawing,cell};
  };
  const tablePortsFor=()=>{
    const javascript=typeof appendInput==='string';
    const target=javascript?add('filter','JavaScript','bg-vendor-icon-javascript')
      :appendInput?add('filter','Объединение','bg-vendor-icon-uniondata'):add('filter','Фильтр строк','bg-vendor-icon-filterdata');
    return [
      {node:add('sorting','Сортировка','bg-vendor-icon-sorting'),direction:'Output',x:10},
      {node:target,direction:'Input',x:50},
      {node:add('other-filter','Другой фильтр','bg-vendor-icon-filterdata'),direction:'Input',x:90},
      ...(appendInput?[{node:target,direction:'Input',x:150,suffix:'Input_Add',subtype:10}]:[]),
      ...(javascript?[
        {node:target,direction:'Input',x:180,suffix:'Input_Var-1',subtype:3},
        {node:target,direction:'Output',x:210},
      ]:[]),
    ].map(addPort);
  };
  const outerPorts=tablePorts?tablePortsFor():[],innerPorts=tablePorts?tablePortsFor():[];
  const addLink=([{node:sourceNode,cell:source,drawing:sourceDrawing},{node:targetNode,cell:target,drawing:targetDrawing}],guid)=>{
    const cell={source,target};
    source.edges.push(cell);target.edges.push(cell);
    const tid=prefix+';Graph;'+[sourceNode.FLabel.FRawValue,sourceDrawing.tid.split(';').at(-1),
      targetNode.FLabel.FRawValue,targetDrawing.tid.split(';').at(-1)].join('|');
    states.set(cell,{shape:{node:element(tid)}});
    return {FGuid:guid,FCell:cell};
  };
  const outerLinks=tablePorts?[addLink([outerPorts[0],outerPorts[2]],'preserved-outer')]:[];
  const innerLinks=tablePorts?[addLink([innerPorts[0],innerPorts[2]],'preserved-inner')]:[];
  const gestures=[],moves=[];
  const ports=()=>current===outer?outerPorts:innerPorts;
  const links=()=>current===outer?outerLinks:innerLinks;
  const drawings=()=>[...ports().map(port=>port.drawing),...links().map(link=>states.get(link.FCell).shape.node)];
  const graph={container:root,view:{getState:cell=>states.get(cell)}};
  const viewport=()=>({scale:graph.view.scale,x:root.scrollLeft,y:root.scrollTop});
  let pressViewport;
  if(linkViewport) Object.assign(graph.view,{scale:1,translate:{x:0,y:0},
    setScale(scale){this.scale=scale;views.push(scale);}});
  root.contains=e=>[...states.values()].some(s=>s.shape?.node===e||s.text?.node===e);
  root.querySelectorAll=q=>drawings().filter(e=>q==='[data-tid]'||q==='[data-tid='+JSON.stringify(e.tid)+']');
  const diagram={FmxGraph:graph,GenericInputNode:input,GenericOutputNode:output,get FIsSubmodel(){return current===inner;},
    FLinks:{get FCollection(){return links();}},
    FNodes:{get FCollection(){return [...(current===outer?[composite,service]:[calc,innerService,input,output,...(secondLevel&&current===inner?[nestedComposite]:[])]),...new Set(ports().map(port=>port.node))];}}};
  const model=Object.assign(new ModelForm(),{FDiagram:diagram});
  let linkMasked=false, linkMaskShown=false, elapsed=0;
  const form={...element(prefix+';ModelForm'),contains:e=>e===root,
    classList:{contains:cls=>cls==='bg-mask-message'&&linkMasked},
    closest:()=>null,matches:selector=>selector.split(',').includes('.bg-mask-message')&&linkMasked};
  const foreignMask={...form};
  model.FView={el:{dom:form}};
  const enter=element(prefix+';Graph;Подмодель;GenericEnterLabel;Label');
  composite.FEnterLabel={parent:composite,FCell:{parent:composite.FCell}};
  let entryVisible=!entryOnSelection,selections=0;
  composite.FEnterLabel.FCell.visible=entryVisible;
  if(entryVisible)states.set(composite.FEnterLabel.FCell,{text:{node:enter}});
  const selection=element(prefix+';Graph;Подмодель;NodesControls');
  composite.FControls={parent:foreignSelection?{}:composite,FCell:{parent:composite.FCell}};
  states.set(composite.FControls.FCell,{shape:{node:selection}});
  const nestedEnter=element(prefix+';Graph;Вложенная;GenericEnterLabel;Label');
  if(secondLevel){
    nestedComposite.FEnterLabel={parent:nestedComposite,FCell:{parent:nestedComposite.FCell}};
    states.set(nestedComposite.FEnterLabel.FCell,{text:{node:nestedEnter}});
  }
  const leave=element(prefix+';Graph;LeaveSubmodelLabel;Label');
  const inactiveEntry=element(enter.tid);
  states.set({}, {text:{node:leave}});
  const crumbsNow=()=>crumbs.map((v,i)=>element(prefix+';cnrNaviMode;b.s_'+crumbs.slice(0,i+1).join('>'),v));
  const all=()=>[tab,form,root,selection,...(inactiveControl?[inactiveEntry]:[]),...(current===outer?(entryVisible?[enter]:[]):[leave,...(secondLevel&&current===inner?[nestedEnter]:[])]),...crumbsNow(),...drawings(),...model.FDiagram.FNodes.FCollection.flatMap(n=>[states.get(n.FCell).shape.node,states.get(n.FLabel.FCell).text.node])];
  const mask={...element('mask'),matches:()=>true};
  const picker={...element('OpenDialogForm'),id:'picker',selector:'.x-window',
    closest(selector){return selector==='[data-tid="OpenDialogForm"]'?this:null;},
    contains(e){return e===this;},
    getBoundingClientRect:()=>({x:283,y:-2327,width:730,height:500})};
  const pickerComponent={$className:'bg.filedialog.view.OpenDialogForm',hidden:true,el:{dom:picker}};
  const windows=tablePorts?[picker]:[];
  const foreignDialog={...element('foreign-dialog'),selector:'[role="alertdialog"]',closest:()=>null};
  const recoveryDialog={...foreignDialog,tid:'session-recovery'};
  let declined=false;
  let foreignFirst;
  const disconnect=()=>{
    if(replaceDrag)foreignFirst=graph.connectionHandler.first={};
    connection.Connected=false;
    windows.push(recoveryDialog);
  };
  const icon={};
  let iconShown=false;
  const document={get title(){return current===deepest?'Вложенная - Loginom':current===inner?'Подмодель - Loginom':'Package - Loginom';},
    querySelectorAll(q){
    if(q.startsWith('[data-tid^='))return crumbsNow();
    if(q.startsWith('[role='))return [
      ...(q.includes('.bg-mask-message')&&(masked||block)?[mask]:[]),
      ...(q.includes('.bg-mask-message')&&linkMasked?[linkMask==='foreign mask'?foreignMask:form]:[]),
      ...windows.filter(window=>q.split(',').includes(window.selector)),
    ];
    return all().filter(e=>q==='[data-tid='+JSON.stringify(e.tid)+']' && !(selectedNestedOwner&&e.tid.includes('cnrNaviMode')));
  },
    elementsFromPoint(x,y){
      if(linkViewport && (x<100 || x>=1000 || y<100 || y>=700))return [];
      const drawing=ports().find(({drawing})=>{
        const box=drawing.getBoundingClientRect();
        return box.x+box.width/2===x;
      })?.drawing;
      return iconShown&&drawing===ports()[1]?.drawing?[icon,drawing]:drawing?[drawing]:[];
    },
    elementFromPoint(x,y){return this.elementsFromPoint(x,y)[0];}};
  root.ownerDocument=document;
  const releaseListeners=new Map();
  let originalMouseDown, originalFireEvent;
  const window={
    addEventListener:(type,listener)=>releaseListeners.set(type,listener),
    removeEventListener:(type,listener)=>{
      assert.equal(releaseListeners.get(type),listener);
      releaseListeners.delete(type);
    },
  };
  const ref={workflow_id:'outer',tab_tid:tabTid,prefix,navigation_path:crumbsNow().map(e=>({tid:e.tid,label:e.textContent}))};
  const receipt={phase:'verified',workflowId:'outer',packageNode:pkg,tab,nodeTargetWorkflowNode:outer,crumbs:ref.navigation_path,
    ...(tablePorts?{request:JSON.stringify({session:'session',intent:'open_package'}),openDialog:pickerComponent,openDialogElement:picker}:{})};
  const preparation={id:'doc',document,receipts:new Map([['initial',receipt]])};
  const app={Version:'7.4.2',PackageTreeNode,WorkFlowTreeNode,ModelForm};
  class TabForm {
    async SetNode(target){
      assert.equal(target.data.node,current);
      clicks++;
      selectedNestedOwner=false;
      if(current===outer)crumbs=crumbs.slice(0,5);
    }
  }
  const activeTab={Controller:Object.assign(new TabForm(),{
    Node:{data:{get node(){return selectedNestedOwner?nestedOwner:current===outer&&crumbs.length===6?owner:current;}}},
    FController:model,...(secondLevel?{FMapStore:{GetNodeByRef:node=>({data:{node}})}}:{}),
  })};
  if(secondLevel)app.TabForm=TabForm;
  const workspace={getActiveTab:()=>activeTab};
  const connection={UserName:'worker',Connected:true,Session:{}};
  app.Application={FInstance:{FMainForm:{Items:{Workspace:workspace},FMapTree:{FServerConnection:connection}}}};
  class BrowserDate extends Date { static now(){return Date.now()+elapsed;} }
  const context=vm.createContext({document,window,Date:BrowserDate,setTimeout,clearTimeout,innerWidth:secondLevel?1280:1000,innerHeight:800,location:{origin:'https://app.loginom.ai',pathname:'/app/'},getComputedStyle:()=>({visibility:'visible'}),
    __loginomDockPreparationV1:preparation,bg:{app},Ext:{getCmp:id=>id===picker.id?pickerComponent:undefined}});
  const handles=new WeakMap();
  const page={evaluate:(fn,args)=>{
      let value;
      // Playwright rethrows a page error as "page.evaluate: Error: <message>\n    at ...".
      try{
        const evaluate=vm.runInContext('('+fn.toString()+')',context);
        if(handles.has(args?.binding)){
          const {binding,...plain}=args;
          value=evaluate({...JSON.parse(JSON.stringify(plain)),binding:handles.get(binding)});
        }else value=evaluate(args===undefined?undefined:JSON.parse(JSON.stringify(args)));
      }
      catch(error){if(playwrightErrors)throw Error('page.evaluate: Error: '+error.message+'\n    at eval (eval at evaluate (:291:30), <anonymous>:4:43)');throw error;}
      if(loseDispatchReply&&args?.mode==='dispatch'){loseDispatchReply=false;throw Error('lost dispatch reply');}
      if(disconnectAt==='ready' && args?.context && value?.state==='ready' && connection.Connected)disconnect();
      if(targetIcon && args?.context && value?.state==='ready'){
        const handler=graph.connectionHandler;
        handler.currentState=handler.marker.validState;
        handler.selectedIcon={node:{contains:e=>targetIcon==='owned'&&e===icon}};
        iconShown=true;
      }
      if(linkMask && !linkMaskShown && args?.context && value?.state==='ready' && graph.isMouseDown){
        linkMaskShown=true;
        linkMasked=true;
      }
      return value;
    },
    evaluateHandle:async(fn,args)=>{
      const handle={evaluate:async read=>vm.runInContext('('+read.toString()+')',context)(handles.get(handle)),dispose:async()=>handles.delete(handle)};
      handles.set(handle,page.evaluate(fn,args));
      return handle;
    },
    locator:selector=>({hover:async()=>{
      assert.equal(selector,'[data-tid='+JSON.stringify(prefix+';Graph;Подмодель')+']');
      // Hover alone does not reveal the entry in the observed live DOM.
    },click:async options=>{if(selector.includes('NodesControls')){if(!options?.trial){selections++;entryVisible=true;composite.FEnterLabel.FCell.visible=true;states.set(composite.FEnterLabel.FCell,{text:{node:enter}});}return;}if(options?.trial){
      const failure=trialFail;trialFail=null;
      if(failure==='throw')throw Error('locator.click: Timeout exceeded (trial)');
      if(failure==='block')masked=true;
      return;
    }clicks++;
    if(inactiveControl&&selector.includes('GenericEnterLabel'))assert.ok(selector.startsWith('[data-tid='+JSON.stringify(root.tid)+'] '));
    if(selector.includes('Вложенная')&&selector.includes('GenericEnterLabel')){assert.equal(current,inner);current=deepest;}else if(selector.includes('GenericEnterLabel')){current=inner;crumbs.push('Подмодель','Модуль','Сценарий');if(foreignOwner)owner.FGuid='foreign';}else if(selector.includes('LeaveSubmodelLabel')){if(current===deepest){current=inner;selectedNestedOwner=true;}else{current=outer;crumbs=crumbs.slice(0,5).concat('Подмодель');}}else if(selector.includes('cnrNaviMode'))crumbs=crumbs.slice(0,5);else throw Error('Unexpected click');masked=true;if(loseReply){loseReply=false;throw Error('lost click reply');}}}),
    waitForTimeout:async ms=>{
      masked=false;
      if(!linkMasked)return;
      elapsed+=ms;
      if(linkMask==='deadline')return;
      if(linkMask==='foreign dialog'){
        windows.push(foreignDialog);
        return;
      }
      linkMasked=false;
      if(linkMask==='receipt changed')for(const [id,value] of preparation.receipts)
        if(value.phase==='verified')preparation.receipts.set(id,{...value});
      if(linkMask==='gesture changed')graph.connectionHandler={...graph.connectionHandler,first:{}};
      if(linkMask==='port changed')ports()[1].node.FPorts[0].FCollection[0].FGuid='replacement-port';
    },mouse:{up:async()=>{}}};
  if(tablePorts){
    pkg.ReadOnly=false;
    receipt.stepSession={connection,nativeSession:connection.Session,account:connection.UserName};
    Object.assign(model,{FCreateDraggedNodeStarted:false,FDraggingOverGraph:false});
    let escaped=false;
    const linkEndpoints=()=>[ports()[0],ports()[appendInput?4:1]];
    page.keyboard={press:async key=>{
      assert.equal(key,'Escape');
      gestures.push('Escape');
      if(windows.includes(recoveryDialog)){
        declined=true;
        connection.Session=null;
        windows.splice(windows.indexOf(recoveryDialog),1);
        return;
      }
      escaped=true;
      linkMasked=false;
      if(windows.includes(foreignDialog))windows.splice(windows.indexOf(foreignDialog),1);
    }};
    graph.connectionHandler={
      mouseDown(_sender,me){
        this.start(me.getState());
        me.consume();
      },
      start(state){
        const [{cell:source},{cell:target}]=linkEndpoints();
        graph.isMouseDown=true;
        Object.assign(this,{first:{},previous:state,marker:{validState:{cell:target}}});
        diagram.FValidatedConnectionsCache={FCache:{[source.id]:{[target.id]:!rejectLink}}};
        this.fireEvent({getName:()=>'start',getProperty:name=>name==='state'?state:null});
      },
      fireEvent(event){
        if(event.getName()==='start')diagram.FHandlers.FConnectionHandler.FDelegationHandler={FMouseDown:true};
      },
      reset(){
        gestures.push('cancel');
        this.first=null;
        this.marker.validState=null;
      },
    };
    ({mouseDown:originalMouseDown,fireEvent:originalFireEvent}=graph.connectionHandler);
    diagram.FHandlers={FConnectionHandler:{}};
    page.mouse={
      click:async(x,y)=>{
        assert.ok(appendInput);
        assert.equal(document.elementFromPoint(x,y),ports()[3].drawing);
        clicks++;
        const activePorts=ports(), node=activePorts[3].node;
        const variables=activePorts[4];
        activePorts.splice(4,0,addPort({node,direction:'Input',x:120,suffix:'Input_Data-2'},activePorts.length));
        if (variables) {
          variables.drawing.tid=variables.drawing.tid.replace(/-1$/,'-2');
          variables.drawing.getAttribute=()=>variables.drawing.tid;
          if (appendInput==='javascript-replaced-variable')
            node.FPorts.find(group=>group.FCollection[0].FCell===variables.cell).FCollection[0].FGuid='replacement-variable';
        }
      },
      move:async(...point)=>{moves.push(point);},
      down:async()=>{
        pressViewport=viewport();
        gestures.push('down');
        const [{cell:source,drawing}]=ports();
        const handler=graph.connectionHandler, state={cell:source};
        const event={type:'pointerdown',button:0,isTrusted:dragStart!=='synthetic',target:drawing,eventPhase:2};
        let consumed=false;
        const me={getEvent:()=>event,getState:()=>state,getCell:()=>source,
          consume:()=>{consumed=true;},isConsumed:()=>consumed};
        releaseListeners.get(event.type)?.(event);
        if(dragStart!=='programmatic')handler.mouseDown(graph,me);
        if(dragStart==='programmatic'||dragStart==='duplicate')handler.start(state);
        event.eventPhase=0;
        if(dragStart!=='press')foreignFirst=handler.first;
        if(disconnectAt==='press')disconnect();
      },
      up:async()=>{
        gestures.push('up');
        let suppressed=false;
        for(const type of ['pointerup','mouseup','click']){
          releaseListeners.get(type)?.({button:0,preventDefault(){},stopImmediatePropagation(){suppressed=true;}});
        }
        if(suppressed)return;
        if(windows.includes(recoveryDialog))throw Error('Release reached recovery dialog');
        graph.isMouseDown=false;
        if(!escaped && graph.connectionHandler.first)links().push(addLink(linkEndpoints(),'link-'+(current===outer?'outer':'inner')));
      },
    };
  }
  return {page,ref,receipt,preparation,gestures,moves,pickerComponent,windows,maskShown:()=>linkMaskShown,
    views,viewport,pressViewport:()=>pressViewport,
    recovery:()=>({open:windows.includes(recoveryDialog),declined,session:connection.Session}),
    pressObservationStopped:()=>graph.connectionHandler.mouseDown===originalMouseDown
      && graph.connectionHandler.fireEvent===originalFireEvent && releaseListeners.size===0,
    replacementHeld:()=>foreignFirst && graph.isMouseDown && graph.connectionHandler.first===foreignFirst
      && diagram.FHandlers.FConnectionHandler.FDelegationHandler.FMouseDown,
    rawLinks:()=>links().map(link=>link.FGuid),
    execute:code=>vm.runInNewContext('('+code+')',{Date:BrowserDate})(page),
    unmask:()=>{masked=false;},
    clearLinkBlockers:()=>{
      linkMasked=false;
      const index=windows.indexOf(foreignDialog);
      if(index!==-1)windows.splice(index,1);
    },allowLink:()=>{rejectLink=false;},clicks:()=>clicks,selections:()=>selections};
}
