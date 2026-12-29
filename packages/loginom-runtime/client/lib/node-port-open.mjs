import {readPreparedNodeContext,validatePreparedNodeContext} from './node-context.mjs';

export function makePreparedOutputPortOpenCode(binding,options) {
 return makePreparedPortOpenCode(binding,options,'output');
}
export function makePreparedInputPortOpenCode(binding,options) {
 return makePreparedPortOpenCode(binding,options,'input');
}
export function makePreparedInputPortReconcileCode(binding,options,releaseOpening) {
 return makePreparedPortOpenCode(binding,options,'input',
  releaseOpening?{release_opening:releaseOpening}:{reconcile_only:true});
}
export function makeImportVariableInputReleaseCode(binding,{operation_id,port_guid,origin,build,deadline}) {
 validatePreparedNodeContext(binding);
 if(typeof operation_id!=='string'||!/^[A-Za-z0-9_.:-]{1,160}$/.test(operation_id)
   ||typeof port_guid!=='string'||!port_guid||!Number.isSafeInteger(deadline)
   ||typeof origin!=='string'||typeof build!=='string')throw Error('Exact Import input opening required');
 const task={binding,operation_id,port_guid,origin,build,deadline,direction:'input',kind:'variables',port:0,release_read:true};
 return `async page=>(${openPreparedOutputPort.toString()})(page,${JSON.stringify(task)},${readPreparedNodeContext.toString()})`;
}
function makePreparedPortOpenCode(binding,options,direction,privateOptions={}) {
 validatePreparedNodeContext(binding);
 if(!options||Object.keys(options).sort().join(',')!=='build,deadline,operation_id,origin,port'
   ||!Number.isInteger(options.port)||options.port<0||options.port>99
   ||typeof options.operation_id!=='string'||! /^[A-Za-z0-9_.:-]{1,160}$/.test(options.operation_id)
   ||!Number.isSafeInteger(options.deadline)||typeof options.origin!=='string'||typeof options.build!=='string')throw Error('Exact bounded output port opening required');
 return `async page=>(${openPreparedOutputPort.toString()})(page,${JSON.stringify({binding,...options,direction,...privateOptions})},${readPreparedNodeContext.toString()})`;
}

// A local opening receipt retains UI object identity across graph -> port wizard.
// Proxy objects are compared by reference only; no proxy property/method is used.
export async function openPreparedOutputPort(page,task,readNode=readPreparedNodeContext) {
 let effect=false;const trace=[],direction=task.direction??'output';
 const remaining=(deadline=task.deadline)=>{const n=Math.min(deadline,task.deadline)-Date.now();if(n<=0)throw Error('Output port opening deadline');return n;};
 const at=tid=>page.locator('[data-tid='+JSON.stringify(tid)+']');
 const inspect=mode=>page.evaluate(({task,mode})=>{
  const direction=task.direction??'output',input=direction==='input',control=task.kind==='control',variables=task.kind==='variables';
  if(variables&&!input&&task.port!==4)throw Error('Only builtin user output four is editable');
  if(control&&(!input||task.port!==0))throw Error('Control input only');
  if(!['input','output'].includes(direction))throw Error('Invalid port direction');
  const b=task.binding,app=globalThis.bg?.app,p=globalThis.__loginomDockPreparationV1;
  const fail=m=>{throw Error(m);},exact=t=>[...document.querySelectorAll('[data-tid='+JSON.stringify(t)+']')];
  // Inside a submodel Loginom draws the graph 3 px away from its own coordinates. At the smallest scales a port is 6 px wide,
  // so its centre on the page is past the port for getCellAt, which names a link there or nothing. Its own drawing is the proof.
  const drawnAs=(graph,port,dom)=>graph.view.getState(port.FCell)?.shape?.node===dom;
  // A redrawn port loses its name to another drawing. That one stands where the port does beside the body of its node: the same
  // distance on the page and in the diagram, give or take the rounding. The next port is several times farther.
  const besideBody=(graph,node,port,dom)=>{
   const own=graph.view.getState(port.FCell),body=graph.view.getState(node.FCell),box=dom.getBoundingClientRect(),bodyBox=body?.shape?.node?.getBoundingClientRect?.();
   return !!own&&!!bodyBox&&[['x','width'],['y','height']].every(([at,size])=>{
    const centre=b=>b[at]+b[size]/2;return Math.abs(centre(box)-centre(bodyBox)-centre(own)+centre(body))<=2;});
  };
  if(location.origin!==task.origin||app?.Version!==task.build||p?.document!==document||p.id!==b.document_id)fail('Port opening document changed');
  const receipts=input?(p.inputPortOpenReceipts??=new Map()):(p.outputPortOpenReceipts??=new Map()),r=receipts.get(task.operation_id);
  if(r&&(r.request!==JSON.stringify(b)+':'+task.port||variables!==(r.kind==='variables')))fail('Port opening operation reused with another target');
  if(mode==='release_reserved'){if(r?.phase==='reserved')receipts.delete(task.operation_id);return null;}
  const records=[...p.receipts.values()].filter(r=>r.phase==='verified'&&r.workflowId===b.workflow_ref.workflow_id);
  const prepared=records.find(r=>r.nodeTargetWorkflowNode);
  const tabs=exact(b.workflow_ref.tab_tid);
  if(!prepared||records.some(r=>r.tab!==prepared.tab||r.packageNode!==prepared.packageNode)
    ||tabs.length!==1||tabs[0]!==prepared.tab||!tabs[0].classList.contains('x-tab-active'))fail('Port opening workflow changed');
  const card=app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab(),model=card?.Controller?.FController;
  const visible=e=>e?.checkVisibility({checkVisibilityCSS:true});
  const ownGraphMask=e=>{
   const roots=exact(b.workflow_ref.prefix+';ModelForm'),diagrams=exact(b.workflow_ref.prefix+';ModelForm;cmpDiagram');
   const nodes=model?.FDiagram?.FNodes?.FCollection?.filter(n=>n.FGuid===b.node.node_id);
   const user=variables&&!input&&task.port===4&&prepared.nodeTargetWorkflowNode.ParentNode instanceof app.ModelUnitItemTreeNode;
   return (input||user)&&model instanceof app.ModelForm&&card.Controller.Node?.data?.node===prepared.nodeTargetWorkflowNode
    &&roots.length===1&&roots[0]===e&&e.getAttribute('data-tid')===b.workflow_ref.prefix+';ModelForm'&&model.FView?.el?.dom===e
    &&diagrams.length===1&&model.FDiagram.FmxGraph.container===diagrams[0]&&e.contains(diagrams[0])
    &&e.classList?.contains('bg-mask-message')===true&&!e.classList.contains('x-mask')&&!e.classList.contains('x-mask-msg')
    &&e.getAttribute('role')!=='dialog'&&nodes?.length===1&&nodes[0].FLocked===false
    &&(input||nodes[0].FIconCls==='bg-vendor-icon-modelvariables')
    &&(!r||r.graph===model&&r.workflow===prepared.nodeTargetWorkflowNode&&r.packageNode===prepared.packageNode
      &&r.node===nodes[0]&&r.node.data===r.nodeData&&r.port.parent===r.node&&r.port.data===r.portData&&r.port.FGuid===r.portGuid
      &&(r.port.FPortIndex===undefined||r.port.FPortIndex===r.nativeIndex));
  };
  const visibleMenus=()=>[...new Set([...exact('mn'),...document.querySelectorAll('.x-menu')])].filter(visible);
  if(['await_open','deactivation_issued'].includes(mode)) {
   if(!r||r.phase!=='open_issued'||r.workflow!==prepared.nodeTargetWorkflowNode||r.packageNode!==prepared.packageNode
     ||r.node.FGuid!==r.node_id||r.node.data!==r.nodeData||r.port.FGuid!==r.portGuid||r.port.data!==r.portData
     ||r.port.parent!==r.node||r.port.FPortIndex!==undefined&&r.port.FPortIndex!==r.nativeIndex)fail('Port confirmation identity changed');
   const dialogs=[...document.querySelectorAll('[role="dialog"],.x-message-box')].filter(visible);
   if(!dialogs.length) {
    if(mode==='deactivation_issued')fail('Port confirmation disappeared before gesture');
    const wizard=exact(b.workflow_ref.prefix+';WizrdMCF');
    return wizard.length===1&&visible(wizard[0])?{wizard:true}:{pending:true,wizard_count:wizard.length,wizard_visible:wizard.map(visible).slice(0,4),controller_type:typeof model?.constructor?.name==='string'?model.constructor.name.slice(0,120):null,node_locked:r.node.FLocked===true,port_menu_same:r.graph.FCurrentPortMenu===r.port};
   }
   const dialog=dialogs[0],native=globalThis.Ext?.getCmp?.(dialog.id);
   const normalize=s=>s.replace(/\s+/g,' ').trim();
   const question='Loginom '+task.build+' Настройка порта приведет к деактивации узла. Вы действительно хотите начать настраивать порт? Да Да, больше не спрашивать Нет';
   const checks={one_dialog:dialogs.length===1,native_dialog:native?.el?.dom===dialog,question:normalize(dialog.innerText)===question,
     graph:model===r.graph,port:r.graph.FCurrentPortMenu===r.port,unlocked:r.node.FLocked!==true,workflow:card.Controller.Node?.data?.node===r.workflow};
   if(Object.values(checks).some(v=>!v))fail('Port deactivation question owner changed: '+JSON.stringify({checks,
     controller:typeof model?.constructor?.name==='string'?model.constructor.name.slice(0,64):null,
     wizard_visible:exact(b.workflow_ref.prefix+';WizrdMCF').some(visible)}));
   const masks=[...document.querySelectorAll('.x-mask,.x-mask-msg,.bg-mask-message')].filter(visible);
   if(masks.some(e=>!ownGraphMask(e)&&!(e.classList.contains('bg-mask-message')&&e.getAttribute('data-tid')===b.workflow_ref.prefix
       &&e.contains(r.graph.FDiagram.FmxGraph.container))
     &&!(e.classList?.contains('x-mask')===true&&e.classList?.contains('x-mask-msg')!==true&&!e.textContent.trim()
       &&e.parentElement?.getAttribute('data-tid')==='MF')))fail('Port confirmation has an unrelated mask');
   let yes;const confirmationControls=[];
   for(const [name,label] of Object.entries({yes:'Да',no:'Да, больше не спрашивать',cancel:'Нет'})) {
    // Ext retains hidden buttons from earlier dialogs with these same tids. D33: a box shown while such a
    // retained one exists is numbered (msgbox-1;tlb;yes after a native error box), as elsewhere in the runtime.
    const own=new RegExp('^msgbox(?:-\\d+)?;tlb;'+name+'$');
    const matches=[...document.querySelectorAll('[data-tid^="msgbox"]')].filter(x=>own.test(x.getAttribute('data-tid')??'')),es=matches.filter(visible),e=es[0],control=e&&globalThis.Ext?.getCmp?.(e.id);
    confirmationControls.push({tid:e?.getAttribute('data-tid')??'msgbox;tlb;'+name,matches:matches.length,visible_matches:es.length});
    if(es.length!==1||!dialog.contains(e)||!visible(e)||normalize(e.textContent)!==label
      ||control?.el?.dom!==e||control.disabled===true||e.closest('.x-item-disabled,.x-btn-disabled'))fail('Port confirmation control changed: '+name+' '+JSON.stringify({
       matches:matches.length,visible_matches:es.length,in_dialog:!!e&&dialog.contains(e),
       label_matches:!!e&&normalize(e.textContent)===label,native_matches:!!e&&control?.el?.dom===e,
       disabled:control?.disabled===true,disabled_ancestor:!!e?.closest('.x-item-disabled,.x-btn-disabled')}));
    if(name==='yes')yes=e;
   }
   if(r.confirmation&&(r.confirmation.dialog!==dialog||r.confirmation.native!==native||r.confirmation.yes!==yes))fail('Port confirmation instance changed');
   r.confirmation??={dialog,native,yes};
   if(mode==='deactivation_issued')r.phase='deactivation_issued';
   return {deactivation:true,phase:r.phase,port_guid:r.portGuid,node_id:r.node_id,yes_tid:yes.getAttribute('data-tid'),confirmation_controls:confirmationControls};
  }
  if(mode==='lookup')return r?{phase:r.phase,port_guid:r.port.FGuid}:null;
  if(['cleanup_menu','verify_menu_closed','reconcile_menu','release_opening'].includes(mode)) {
   const immediateCleanup=mode==='cleanup_menu'||mode==='verify_menu_closed';
   if(mode==='release_opening'){
    const expected=task.release_opening,menuOnly=expected.surface==='graph';
    const phases=menuOnly?['menu_issued']:['open_issued','deactivation_issued','verified'];
    if(!input||!r||r.portGuid!==expected.port_guid||r.nativeIndex!==expected.native_index
     ||!['graph','wizard'].includes(expected.surface)
     ||!phases.includes(r.phase)&&!(r.phase==='released'&&!!r.menuClosed===menuOnly))
     fail('Original input opening receipt changed');
   }else if(!r||(r.phase!=='menu_issued'&&!(mode==='reconcile_menu'&&r.phase==='released'&&r.menuClosed)))return null;
   const diagram=model?.FDiagram,roots=exact(b.workflow_ref.prefix+';ModelForm;cmpDiagram');
   const nodes=diagram?.FNodes?.FCollection?.filter(n=>n.FGuid===b.node.node_id);
   if(model!==r.graph||card.Controller.Node?.data?.node!==r.workflow||r.workflow!==prepared.nodeTargetWorkflowNode
    ||r.packageNode!==prepared.packageNode||roots.length!==1||diagram?.FmxGraph?.container!==roots[0]
    ||r.menuGraphRoot&&r.menuGraphRoot!==roots[0]
    ||nodes?.length!==1||nodes[0]!==r.node||r.node.data!==r.nodeData||r.node.FLocked!==false
    ||!r.node.FPorts.some(group=>group.FCollection.includes(r.port))||r.port.parent!==r.node||r.port.data!==r.portData
    ||r.port.FGuid!==r.portGuid||r.portCell!==undefined&&r.port.FCell!==r.portCell
    ||r.port.FPortIndex!==undefined&&r.port.FPortIndex!==r.nativeIndex)fail('Retained port menu graph changed');
   const menu=model.FPortContextMenu,dom=menu?.el?.dom,menus=visibleMenus(),owner=model.FCurrentPortMenu;
   if(r.menu&&r.menu!==menu||r.menuDom&&r.menuDom!==dom||owner!=null&&owner!==r.port)fail('Retained port menu owner changed');
   if(exact(b.workflow_ref.prefix+';WizrdMCF').some(visible))fail('Port menu no longer rests on its graph');
   if(menus.length||visible(dom)){
    if(mode!=='cleanup_menu'||menus.length!==1||menus[0]!==dom||!exact('mn').includes(dom)||!visible(dom)
     ||owner!==r.port||globalThis.Ext?.getCmp?.(dom.id)!==menu||typeof menu.hide!=='function')fail('Original port menu closure unconfirmed');
    r.menu=menu;r.menuDom=dom;r.menuObserved=true;
    try{menu.hide();}catch{fail('Native port menu hide failed');}
    return {hide_issued:true};
   }
   if(immediateCleanup&&r.menuObserved!==true)fail('Original port menu was not observed');
   const blockers=[...document.querySelectorAll('[role="dialog"],.bg-dialog,.x-message-box,.x-mask,.x-mask-msg,.bg-mask-message')].filter(visible);
   if(blockers.length){
    if(!immediateCleanup&&blockers.every(ownGraphMask))return {reason:'port_graph_busy'};
    fail('Original port opening graph is blocked');
   }
   // Abandon commits the release after its quiet graph readback.
   if(mode!=='reconcile_menu'){
    if(r.phase==='menu_issued')r.menuClosed=true;
    r.phase='released';
   }
   return {phase:r.phase,verified:true,surface:'graph',document_id:r.document_id,workflow_id:r.workflow_id,node_id:r.node_id,
    direction,port:r.portIndex,native_index:r.nativeIndex,port_guid:r.portGuid,opening_operation_id:r.operation_id};
  }
  const blockers=[...document.querySelectorAll('[role="dialog"],.x-mask,.x-mask-msg,.bg-mask-message')].filter(e=>e.checkVisibility({checkVisibilityCSS:true}));
  const blocked=blockers.find(e=>{
   const parent=e.parentElement,column=parent&&globalThis.Ext?.getCmp?.(parent.id),roots=exact(b.workflow_ref.prefix+';WizrdMCF'),grid=exact(b.workflow_ref.prefix+';WizrdMCF;TuneVariablesMappingWizard;grdTargetColumns');
   const ownDisabledHeader=(control||variables&&input)&&mode==='finish'&&e.classList?.contains('x-mask')===true&&e.classList?.contains('x-mask-msg')!==true&&!e.textContent.trim()
    &&parent?.getAttribute('data-tid')===b.workflow_ref.prefix+';WizrdMCF;TuneVariablesMappingWizard;colTargetDelete'
    &&column?.$className==='Ext.grid.column.Action'&&column.el.dom===parent&&column.disabled===true&&roots.length===1&&roots[0].contains(parent)
    &&grid.length===1&&Ext.getCmp(grid[0].id).getStore().isLoading()===false;
   // Ext masks a disabled delete-all column even when the mapping wizard is ready.
   // This one native control mask is not a wizard loading overlay.
   const emptyInput=input&&task.port===0
    &&['grdSourceColumns;tbl','grdTargetColumns;tbl'].every(key=>{
     const grids=exact(b.workflow_ref.prefix+';WizrdMCF;TuneDataSourceMappingWizard;'+key);
     const view=grids.length===1&&globalThis.Ext?.getCmp?.(grids[0].id),store=view?.getStore?.();
     return grids.length===1&&roots.length===1&&roots[0].contains(grids[0])&&view?.el?.dom===grids[0]
      &&store?.$className==='Ext.data.Store'&&store.isLoading?.()===false&&store.getCount?.()===0
      &&store.getTotalCount?.()===0&&Array.isArray(store.getData?.()?.items)&&store.getData().items.length===0;
    });
   // D50: an empty derived output (Variables to Table) masks the same disabled header in its own wizard.
   const columnTid=(emptyInput?['TuneDataSourceMappingWizard']:variables?['VariablesEditValuesWizard']
    :['DataSetOutputSocketWizard','DerivedDataSourceOutputSocketWizard']).map(w=>b.workflow_ref.prefix+';WizrdMCF;'+w+';colTargetDelete')
    .find(tid=>tid===parent?.getAttribute('data-tid'));
   const ownDisabledDataHeader=mode==='finish'&&(!input||emptyInput)&&columnTid!==undefined&&e.classList?.contains('x-mask')
    &&!e.classList.contains('x-mask-msg')&&!e.classList.contains('bg-mask-message')
    &&e.getAttribute('role')!=='dialog'&&!e.textContent.trim()
    &&parent?.getAttribute('data-tid')===columnTid&&exact(columnTid).length===1
    &&roots.length===1&&model?.FView?.el?.dom===roots[0]&&roots[0].contains(parent)
    &&column?.el?.dom===parent&&column.disabled===true
    &&blockers.filter(mask=>mask.parentElement===parent).length===1;
   // Only a script input is ordinarily empty. Other nodes show an empty mapping until their upstream has run (a reopened
   // package): admit it once it has stayed loaded and empty, so that a mapping still being filled is not mistaken for it.
   if(ownDisabledDataHeader&&emptyInput&&!['bg-vendor-icon-javascript','bg-vendor-icon-python'].includes(r?.node?.FIconCls)){
    r.emptySince??=Date.now();
    return Date.now()-r.emptySince<1500;
   }
   return !ownDisabledHeader&&!ownDisabledDataHeader&&!ownGraphMask(e);
  });
  if(blocked){
   if(mode==='finish')return {pending:true,reason:'port_wizard_loading'};
   let detail='';
   // Failure-only identity, without text/values or actionable references.
   try{
    const describe=e=>e?{tag:e.tagName?.toLowerCase().slice(0,16)??null,
     tid:e.getAttribute('data-tid')?.slice(0,96)??null,role:e.getAttribute('role')?.slice(0,24)??null,
     class:e.getAttribute('class')?.slice(0,64)??null}:null;
    const diagnostic={mode,layer:describe(blocked),parent:describe(blocked.parentElement)};
    for(let limit=48;JSON.stringify(diagnostic).length>360;limit=Math.floor(limit/2))
     for(const e of [diagnostic.layer,diagnostic.parent])if(e)
      for(const key of ['tag','tid','role','class'])if(typeof e[key]==='string')e[key]=e[key].slice(0,limit);
    detail=': '+JSON.stringify(diagnostic);
   }catch{}
   fail('Port opening blocked'+detail);
  }
  // Graph refresh and port Done can leave this exact ModelForm busy.
  if(mode!=='release_read'&&blockers.some(ownGraphMask))return {pending:true,reason:'port_graph_busy'};
  if(mode==='begin') {
   if(r)fail('Port opening already reserved');
   if(receipts.size>=128)fail('Port opening receipt bound exceeded');
   const pending=[...(p.inputPortOpenReceipts?.values()??[]),...(p.outputPortOpenReceipts?.values()??[])].some(v=>v.workflow===prepared.nodeTargetWorkflowNode&&!['verified','released'].includes(v.phase));
   if(pending)fail('Another output port opening is unresolved');
   const d=model?.FDiagram,roots=exact(b.workflow_ref.prefix+';ModelForm;cmpDiagram');
   if(!(model instanceof app.ModelForm)||roots.length!==1||d?.FmxGraph?.container!==roots[0])fail('Port opening graph unavailable');
   const ns=d.FNodes?.FCollection?.filter(n=>n.FGuid===b.node.node_id);
   if(ns?.length!==1||ns[0].FLocked===true)fail('Port opening node unavailable');
   const node=ns[0],nodeDom=d.FmxGraph.view.getState(node.FCell)?.shape?.node,tid=nodeDom?.getAttribute('data-tid');
   if(variables&&!input&&(node.FIconCls!=='bg-vendor-icon-modelvariables'||!(prepared.nodeTargetWorkflowNode.ParentNode instanceof app.ModelUnitItemTreeNode)))fail('Root builtin variables required');
   if(!tid||!roots[0].contains(nodeDom)||!Array.isArray(node.FPorts)||node.FPorts.length>16)fail('Port opening graph binding');
   const candidates=[];
   for(const list of node.FPorts){if(!Array.isArray(list.FCollection)||list.FCollection.length>100)fail('Port inventory bound');candidates.push(...list.FCollection);}
   const ports=[],graphBox=roots[0].getBoundingClientRect();
   for(const dom of document.querySelectorAll('[data-tid^='+JSON.stringify(tid+';'+(control?'Input_ControlVar':(input?'Input':'Output')+(variables?'_Var-':'_Data-')))+']')) {
    // The outline keeps a cloned SVG with identical tids after closing. Only
    // the prepared graph's own port can participate in native hit binding.
    if(!roots[0].contains(dom))continue;
    const ptid=dom.getAttribute('data-tid'),suffix=ptid.slice((tid+';'+(control?'Input_ControlVar':(input?'Input':'Output')+(variables?'_Var-':'_Data-'))).length);
    // A just-cancelled builtin wizard can retain a duplicate output-3 SVG.
    // Only output 4 participates in the user-value operation; bind its exact
    // live hit and retained native identity without borrowing other outputs.
    if(variables&&!input&&suffix!=='4')continue;
    if(control?suffix!=='':!/^[0-9]{1,2}$/.test(suffix))fail('Unknown output port identifier');
    const index=control?candidates.findIndex(p=>p.FCell===d.FmxGraph.view.getState(p.FCell)?.cell&&d.FmxGraph.view.getState(p.FCell)?.shape?.node===dom):Number(suffix),box=dom.getBoundingClientRect();
    if(index<0)fail('Control port native ordinal unavailable');
    if(box.width<=0||box.height<=0||exact(ptid).filter(e=>roots[0].contains(e)).length!==1)fail('Port DOM unavailable');
    const cell=d.FmxGraph.getCellAt(box.x-graphBox.x+roots[0].scrollLeft+box.width/2,box.y-graphBox.y+roots[0].scrollTop+box.height/2);
    const drawn=candidates.filter(port=>drawnAs(d.FmxGraph,port,dom));
    const hit=candidates.filter(port=>port.FCell===cell);
    const matches=(drawn.length===1?drawn:hit.length?hit:candidates.filter(port=>besideBody(d.FmxGraph,node,port,dom))).filter(port=>port.parent===node&&port.data);
    if(matches.length!==1)fail('Port native hit identity unavailable');
    ports.push({port:matches[0],dom,tid:ptid,index});
   }
   ports.sort((a,b)=>a.index-b.index);
   // Union's dynamic tabular inputs retain an SVG creation index that includes
   // the hidden variable socket. Their native tree indexes are tabular ordinals.
   // Rebind on every opening; the exact cell, GUID and tree owner remain required.
      const dynamicUnion=input&&['bg-vendor-icon-uniondata','bg-vendor-icon-enrichdata','bg-vendor-icon-coluniondata','bg-vendor-icon-replacecolumns'].includes(node.FIconCls);
   for(const [ordinal,p] of ports.entries()){
    p.nativeIndex=dynamicUnion?ordinal:p.index;
    if(p.port.FPortIndex!==undefined&&p.port.FPortIndex!==p.nativeIndex)fail('Port native hit identity unavailable');
   }
   if(new Set(ports.map(v=>v.index)).size!==ports.length||new Set(ports.map(v=>v.port.FGuid)).size!==ports.length)fail('Duplicate output ports');
   const target=variables&&!input?ports.find(p=>p.index===4):ports[task.port];if(!target)fail('Requested output port absent');
   if(variables&&!input){
    const previous=prepared.nodeTargetPortIdentities?.get(target.port);
    if(target.port.FType!==1||target.port.FSubType!==3||!previous||previous.graph!==d.FmxGraph||previous.node!==node
      ||previous.cell!==target.port.FCell||previous.guid!==target.port.FGuid||previous.data!==target.port.data||previous.tid!==target.tid)fail('Retained builtin user output identity changed');
   }
   if(variables&&input&&(target.port.FType!==0||target.port.FSubType!==3))fail('Variable input native kind changed');
   if(visibleMenus().length)fail('An existing context menu is open');
   const rec={direction,...(variables?{kind:'variables'}:{}),request:JSON.stringify(b)+':'+task.port,phase:'reserved',graph:model,node,nodeData:node.data,
    port:target.port,portData:target.port.data,portGuid:target.port.FGuid,portCell:target.port.FCell,portDom:target.dom,
    portTid:target.tid,nativeIndex:target.nativeIndex,portIndex:task.port,workflow:prepared.nodeTargetWorkflowNode,packageNode:prepared.packageNode,
    document_id:b.document_id,workflow_id:b.workflow_ref.workflow_id,node_id:b.node.node_id,operation_id:task.operation_id,
    mappingRead:input&&variables&&task.read_only===true};
   receipts.set(task.operation_id,rec);return {phase:rec.phase,port:rec.portIndex,port_tid:rec.portTid,port_guid:rec.port.FGuid,native_index:rec.nativeIndex};
  }
  if(!r||r.workflow!==prepared.nodeTargetWorkflowNode||r.packageNode!==prepared.packageNode)fail('Port opening receipt missing or changed');
  if(r.node.FGuid!==r.node_id||r.node.data!==r.nodeData||r.port.FGuid!==r.portGuid||r.port.data!==r.portData
    ||r.port.parent!==r.node||r.port.FPortIndex!==undefined&&r.port.FPortIndex!==r.nativeIndex)fail('Retained port identity changed');
  if(variables&&input&&(r.port.FType!==0||r.port.FSubType!==3))fail('Variable input native kind changed');
  if(mode==='release_read') {
   const visible=e=>e.checkVisibility({checkVisibilityCSS:true});
   const roots=exact(b.workflow_ref.prefix+';ModelForm;cmpDiagram');
   if(blockers.length||!input||!variables||r.kind!=='variables'||!r.mappingRead||r.portIndex!==0||r.nativeIndex!==0||r.portGuid!==task.port_guid
    ||r.port.FType!==0||r.port.FSubType!==3||!['bg-vendor-icon-importtextfile','bg-vendor-icon-importexcelfile'].includes(r.node.FIconCls)
    ||!['menu_issued','open_issued','deactivation_issued','verified','released'].includes(r.phase)
    ||model!==r.graph||card.Controller.Node?.data?.node!==r.workflow||r.node.FLocked!==false
    ||model.FDiagram.FNodes.FCollection.filter(n=>n.FGuid===r.node_id).length!==1||!model.FDiagram.FNodes.FCollection.includes(r.node)
    ||roots.length!==1||model.FDiagram.FmxGraph.container!==roots[0]
    ||!r.node.FPorts.some(group=>group.FCollection.includes(r.port))
    ||exact(b.workflow_ref.prefix+';WizrdMCF').some(visible)||exact('mn').some(visible)
    ||[...document.querySelectorAll('.x-window,.x-menu')].some(visible))fail('Original Import input is not on its quiet graph');
   r.phase='released';
   return {verified:true,opening_operation_id:r.operation_id,port_guid:r.portGuid};
  }
  if(mode==='console_closed') {
   if(r.phase!=='console_close_issued'||model!==r.graph||r.node.FLocked===true)fail('Console recovery owner changed');
   const panels=['ConsoleForm','MF;ConsoleForm'].flatMap(exact).filter(e=>e.checkVisibility({checkVisibilityCSS:true}));
   if(panels.some(e=>e!==r.console.panel))fail('Console replaced during port recovery');
   if(panels.length)return {pending:true};
   r.phase='reserved';r.consoleClosed=true;return {closed:true};
  }
  if(mode==='menu_issued'||mode==='console_close_issued') {
   const graph=r.graph.FDiagram.FmxGraph,drawings=exact(r.portTid).filter(e=>graph.container.contains(e));
   if(r.phase!=='reserved'||model!==r.graph||r.node.FLocked===true
    ||drawings.length!==1)fail('Port changed before menu gesture');
   const dom=drawings[0],box=dom.getBoundingClientRect(),gb=graph.container.getBoundingClientRect();
   if(!graph.container.contains(dom)||box.width<=0||box.height<=0)fail('Port drawing unavailable');
   if(!drawnAs(graph,r.port,dom)&&!besideBody(graph,r.node,r.port,dom)&&graph.getCellAt(box.x-gb.x+graph.container.scrollLeft+box.width/2,box.y-gb.y+graph.container.scrollTop+box.height/2)!==r.port.FCell)fail('Port native hit changed');
   // Hover may draw a transient SVG copy over a port. Use an observed point
   // directly; the following menu check must still bind the exact native port.
   const width=globalThis.innerWidth,height=globalThis.innerHeight;
   if(!Number.isFinite(width)||!Number.isFinite(height))fail('Port viewport unavailable');
   let point=null;
   for(const dy of [.5,.25,.75])for(const dx of [.5,.25,.75]){
    const x=box.x+box.width*dx,y=box.y+box.height*dy,hit=document.elementFromPoint(x,y);
    if(x>=0&&y>=0&&x<width&&y<height&&hit&&(hit===dom||dom.contains(hit)))point??={x,y};
   }
   if(mode==='console_close_issued'&&point)fail('Console no longer covers port before Close');
   if(!point){
    const hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
    const panel=hit?.closest?.('[data-tid="ConsoleForm"],[data-tid="MF;ConsoleForm"]');
    const panels=['ConsoleForm','MF;ConsoleForm'].flatMap(exact);
    if(panel&&panels.length===1&&panels[0]===panel&&!r.consoleClosed&&panel.checkVisibility({checkVisibilityCSS:true})){
     // Reuse the native split-grid/store binding used for execution inventory.
     // Only completed records belonging to this prepared graph permit Close.
     const base=panel.getAttribute('data-tid')+';ProgressForm;';
     const grids=['treepanel;tree','grd;tbl'].map(t=>exact(base+'trpProgress;'+t));
     if(grids.some(es=>es.length!==1||!panel.contains(es[0])))fail('Covering console grids unavailable');
     const views=grids.map(es=>globalThis.Ext?.getCmp?.(es[0].id)),store=views[0]?.getStore?.(),root=store?.getRoot?.()??store?.getRootNode?.();
     if(store?.$className!=='Ext.data.TreeStore'||store.isLoading?.()||!root?.isModel||!root.internalId
       ||root.data?.loaded!==true||root.data.loading||views.some((v,i)=>v?.el?.dom!==grids[i][0]||v.getStore?.()!==store))fail('Covering console native binding unavailable');
     const nodes=r.graph.FDiagram.FNodes.FCollection,seen=new Set();let owned=false;
     const walk=records=>{
      if(!Array.isArray(records))fail('Console process inventory unavailable');
      for(const record of records){
       if(seen.size>=2000||seen.has(record)||!record?.isModel||record.data?.loading||record.data?.Status!==3
         ||record.data.CanCancelProcess!==false)fail('Console process is unsettled');
       seen.add(record);
       if(record.data.ModelNode){
        if(nodes.filter(n=>n.data===record.data.ModelNode).length!==1)fail('Console belongs to another graph');
        owned=true;
       }
       walk(record.childNodes);
      }
     };walk(root.childNodes);
     if(!owned||[...document.querySelectorAll('.x-window,.x-menu')].some(e=>e!==panel&&e.checkVisibility({checkVisibilityCSS:true})))fail('Console recovery has a foreign owner or layer');
     const buttons=exact(panel.getAttribute('data-tid')+';btnClose'),close=buttons[0],native=close&&globalThis.Ext?.getCmp?.(close.id);
     if(buttons.length!==1||!panel.contains(close)||native?.el?.dom!==close||native.disabled===true
       ||!close.checkVisibility({checkVisibilityCSS:true})||close.getAttribute('aria-disabled')==='true'
       ||close.closest('.x-item-disabled,.x-btn-disabled'))fail('Console Close unavailable');
     const cb=close.getBoundingClientRect(),x=cb.x+cb.width/2,y=cb.y+cb.height/2,top=document.elementFromPoint(x,y);
     if(cb.width<=0||cb.height<=0||x<0||y<0||x>=width||y>=height||!(top===close||close.contains(top)))fail('Console Close is covered');
     if(r.console&&(r.console.panel!==panel||r.console.close!==close||r.console.native!==native
       ||r.console.store!==store||r.console.root!==root||views.some((v,i)=>v!==r.console.views[i])))fail('Console recovery identity changed');
     r.console??={panel,close,native,store,root,views};
     if(mode==='console_close_issued')r.phase='console_close_issued';
     return {console:true,point:{x,y},console_tid:panel.getAttribute('data-tid')};
    }
    if(mode==='console_close_issued')fail('Owned console disappeared before Close');
    // After the canvas was scrolled, a node can sit at its left edge with a port under
    // Loginom's main toolbar or the docked tree beside the canvas (live r03). Scroll only
    // this owned canvas past that docked panel, at most three times; the graph model is
    // unchanged and the port is hit-tested again. Tooltips, menus, windows and masks stay
    // with their own handling below.
    const bar=hit?.closest?.('[data-tid^="MF;cntMain;tlbMainToolbar"]');
    const toolbar=bar?.getAttribute?.('data-tid')?.startsWith('MF;cntMain;tlbMainToolbar')===true;
    const layer=hit?.closest?.('[data-tid="ttip"],[data-tid^="ttip-"],.x-tip,.x-menu,.x-window,[role="dialog"],.x-mask,.x-mask-msg');
    const docked=toolbar?bar:layer?null:hit?.closest?.('.x-panel,.x-toolbar,.x-tree-panel');
    if(mode==='menu_issued'&&docked&&!graph.container.contains(hit)&&docked.contains?.(graph.container)!==true
      &&(r.canvasScrolls??0)<3){
     const canvas=graph.container,edge=docked.getBoundingClientRect(),from=canvas.scrollLeft;
     const clear=Math.ceil(edge.x+edge.width+16-box.x),shift=Math.min(clear,from);
     if(box.x<edge.x+edge.width&&shift>0&&Number.isFinite(from)){
      canvas.scrollLeft=from-shift;
      r.canvasScrolls=(r.canvasScrolls??0)+1;
      return {toolbar:true,scroll:{from,to:canvas.scrollLeft}};
     }
    }
    // Loginom can leave its hover tip over a freshly observed port. Move only
    // to a hit-tested empty point in this graph, then recheck the same owner.
    const tooltip=hit?.closest?.('[data-tid="ttip"],[data-tid^="ttip-"]');
    const tooltipTid=tooltip?.getAttribute('data-tid');
    if(/^ttip(?:-\d+)?$/.test(tooltipTid??'')&&exact(tooltipTid).length===1
      &&tooltip.checkVisibility({checkVisibilityCSS:true})){
     for(const dy of [.5,.1,.9])for(const dx of [.5,.1,.9]){
      const x=Math.max(0,gb.x)+(Math.min(width,gb.x+gb.width)-Math.max(0,gb.x))*dx;
      const y=Math.max(0,gb.y)+(Math.min(height,gb.y+gb.height)-Math.max(0,gb.y))*dy;
      const background=document.elementFromPoint(x,y);
      if(x>=0&&y>=0&&x<width&&y<height&&x>=gb.x&&x<gb.x+gb.width&&y>=gb.y&&y<gb.y+gb.height
        &&background&&(background===graph.container||graph.container.contains(background))
        &&!graph.getCellAt(x-gb.x+graph.container.scrollLeft,y-gb.y+graph.container.scrollTop))
       return {tooltip:true,point:{x,y}};
     }
    }
    let detail='';
    // Failure-only DOM identity: a covered port remains a refusal. Never read
    // text/values or grant the covering layer an actionable UI reference.
    try{
     const hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
     const describe=e=>e?{tag:e.tagName?.toLowerCase().slice(0,16)??null,
      tid:e.getAttribute('data-tid')?.slice(0,64)??null,role:e.getAttribute('role')?.slice(0,24)??null,
      class:e.getAttribute('class')?.slice(0,64)??null}:null;
     const rect=b=>[b.x,b.y,b.width,b.height].map(n=>Math.round(n*1000)/1000);
     const diagnostic={port_tid:r.portTid.slice(0,96),port_box:rect(box),point:[box.x+box.width/2,box.y+box.height/2],
      covering:describe(hit),covering_box:hit?rect(hit.getBoundingClientRect()):null,
      anchor:describe(hit?.closest?.('[data-tid],[role="tooltip"],[role="dialog"],.x-tip,.x-window,.x-menu,.x-panel'))};
     // Escaped control characters can expand attributes sixfold. Keep the
     // complete diagnostic inside the existing 500-character error budget.
     for(let limit=32;JSON.stringify(diagnostic).length>400;limit=Math.floor(limit/2)){
      diagnostic.port_tid=diagnostic.port_tid.slice(0,limit);
      for(const e of [diagnostic.covering,diagnostic.anchor])if(e)
       for(const key of ['tag','tid','role','class'])if(typeof e[key]==='string')e[key]=e[key].slice(0,limit);
     }
     detail=': '+JSON.stringify(diagnostic);
    }catch{}
    fail('Port has no observed interaction point'+detail);
   }
   if(visibleMenus().length)fail('An existing context menu is open');
   r.portDom=dom;r.menuGraphRoot=graph.container;r.menu=model.FPortContextMenu;r.menuDom=r.menu?.el?.dom;
   r.phase='menu_issued';return {phase:r.phase,point};
  }
  if(mode==='menu'||mode==='open_issued') {
   const visible=e=>e.checkVisibility({checkVisibilityCSS:true});
   const menus=exact('mn').filter(visible),buttons=exact('mn;mniConfigurePort').filter(visible),menu=r.graph.FPortContextMenu;
   if(r.phase!=='menu_issued'||model!==r.graph||model.FCurrentPortMenu!==r.port||r.port.parent!==r.node
    ||menus.length!==1||menu?.el?.dom!==menus[0]||globalThis.Ext?.getCmp?.(menus[0].id)!==menu
    ||r.menu&&r.menu!==menu||r.menuDom&&r.menuDom!==menus[0]
    ||!menus[0].checkVisibility({checkVisibilityCSS:true})||buttons.length!==1||!menus[0].contains(buttons[0])
    ||!buttons[0].checkVisibility({checkVisibilityCSS:true})||buttons[0].closest('.x-item-disabled,.x-menu-item-disabled'))fail('Port menu owner changed');
   r.menu=menu;r.menuDom=menus[0];r.menuObserved=true;
   if(mode==='open_issued')r.phase='open_issued';return {phase:r.phase,port_guid:r.port.FGuid};
  }
  if(mode==='finish') {
   if(!['open_issued','deactivation_issued','verified'].includes(r.phase))fail('Port wizard was not opened by this operation');
   // The node and port can outlive a manually closed and reopened draft.
   if(task.reconcile_only&&(!r.wizard||!r.wizardRoot))fail('Original input wizard instance was not witnessed');
   const wizardTree=card.Controller.Node?.data?.node,portTree=wizardTree?.ParentNode,group=portTree?.ParentNode,nodeTree=group?.ParentNode;
   const roots=exact(b.workflow_ref.prefix+';WizrdMCF');
   // CollectionItem.FIndex is a lazy cache: SetCollection/Index can leave it
   // null until the Index getter materializes it. Read the exact owned slot
   // instead, without calling that getter or a data proxy.
   const collectionInput=input&&!control&&(variables||r.portIndex===0&&r.nativeIndex===0
    &&['bg-vendor-icon-exporttextfile','bg-vendor-icon-exportexcelfile','bg-vendor-icon-exportnative'].includes(r.node.FIconCls));
   const cachedWizardIndex=portTree?.FIndex;
   const portCollection=group?.FSubNodes,items=portCollection?.FItems;
   const wizardIndex=collectionInput?(Array.isArray(items)?items.indexOf(portTree):-1):cachedWizardIndex;
   const collectionOwned=collectionInput&&group===nodeTree?.FInputPortsRootNode&&portCollection?.FParentNode===group
    &&portTree?.FCollection===portCollection&&Array.isArray(items)&&items.length<=100
    &&items.filter(p=>p===portTree||p?.FModelNodePort===r.portData).length===1;
   const indexOwned=collectionInput
    ?collectionOwned&&Number.isInteger(wizardIndex)&&wizardIndex>=0&&wizardIndex<100&&items[wizardIndex]===portTree
    :wizardIndex===r.nativeIndex;
   if(!(wizardTree instanceof app.WizardTreeNode)||!(portTree instanceof app.ModelPortTreeNode)
    ||!(group instanceof (input?app.ModelInputPortsTreeNode:app.ModelOutputPortsTreeNode))||!(nodeTree instanceof (variables&&!input?app.ModelServiceNodeTreeNode:app.ModelNodeTreeNode))
    ||nodeTree.FGuid!==r.node_id||nodeTree.FModelNode!==r.node.data||portTree.FModelNodePort!==r.port.data
    ||!indexOwned||nodeTree.ParentNode!==r.workflow
    ||model?.constructor?.name!=='WizardModelComponentForm'||!(input||variables?model.FModelSocket:model.FModelEnginePort)||model.FModelNode
    ||roots.length!==1||model.FView?.el?.dom!==roots[0])fail('Opened port wizard owner differs: '+JSON.stringify({
     native_index:r.nativeIndex,wizard_index:Number.isInteger(wizardIndex)?wizardIndex:null,index_owned:indexOwned,
     cached_index:Number.isInteger(cachedWizardIndex)?cachedWizardIndex:null,collection_owned:collectionOwned,
     node:nodeTree?.FGuid===r.node_id&&nodeTree?.FModelNode===r.nodeData,port:portTree?.FModelNodePort===r.portData,
     workflow:nodeTree?.ParentNode===r.workflow,socket:!!(input||variables?model?.FModelSocket:model?.FModelEnginePort),model_node:!!model?.FModelNode,
     wizard:model?.constructor?.name==='WizardModelComponentForm',root:roots.length===1&&model?.FView?.el?.dom===roots[0]}));
   if(r.wizard&&(r.wizard!==model||r.wizardRoot&&r.wizardRoot!==roots[0]||r.enginePort!==(input||variables?model.FModelSocket:model.FModelEnginePort)
    ||r.portTree!==portTree||r.nodeTree!==nodeTree||r.phase==='verified'&&(r.wizardIndex??r.nativeIndex)!==wizardIndex
    ||r.portCollection!==(collectionInput?portCollection:undefined)))fail('Port wizard receipt became stale');
   r.wizard=model;r.enginePort=input||variables?model.FModelSocket:model.FModelEnginePort;r.portTree=portTree;r.nodeTree=nodeTree;
   r.wizardRoot=roots[0];
   if(collectionInput)r.portCollection=portCollection;
   r.wizardIndex=wizardIndex;r.phase='verified';
   return {phase:r.phase,verified:true,document_id:r.document_id,workflow_id:r.workflow_id,node_id:r.node_id,
    direction,port:r.portIndex,native_index:r.nativeIndex,wizard_index:wizardIndex,port_guid:r.port.FGuid,opening_operation_id:r.operation_id};
  }
  fail('Unknown port opening phase');
 },{task,mode});
 const settled=async(mode,deadline=task.deadline)=>{
  let busy;
  for(;;){
   remaining(deadline);
   const result=await inspect(mode);if(result?.reason!=='port_graph_busy')return result;
   if(!busy){busy={event:direction+'_port_graph_busy',mode,samples:0};trace.push(busy);}
   busy.samples++;await page.waitForTimeout(Math.min(100,remaining(deadline)));
  }
 };
 const finish=async()=>{while(remaining()>0){const result=await settled('finish');if(!result.pending)return result;await page.waitForTimeout(Math.min(100,remaining()));}};
 let menuPending=false;
 try {
  if(task.release_read){
   remaining();
   const graph=await readNode(page,task.binding);
   if(graph?.verified!==true||graph.surface!=='graph'||graph.locked!==false)throw Error('Original Import input is not on its quiet graph');
   remaining();
   return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:false,...await inspect('release_read')};
  }
  remaining();
  if(task.release_opening){
   const result=await settled('release_opening');
   return {status:'SUCCEEDED',...result,effect_possible:false,cleanup_complete:true,trace};
  }
  let existing=await inspect('lookup');
  // Cleanup may reconcile a completed opening failure, but must never open a
  // port or confirm deactivation. Reuse all native finish ownership checks.
  if(task.reconcile_only){
   if(existing&&['menu_issued','released'].includes(existing.phase)){
    const result=await settled('reconcile_menu');
    if(!result)throw Error('No stopped port menu to reconcile');
    return {status:'SUCCEEDED',...result,effect_possible:false,cleanup_complete:true,trace};
   }
   if(!existing||!['open_issued','deactivation_issued','verified'].includes(existing.phase))throw Error('No issued port opening to reconcile');
   const result=await finish();
   return {status:'SUCCEEDED',...result,surface:'wizard',effect_possible:false,cleanup_complete:true,trace};
  }
  if(existing?.phase==='reserved'){await inspect('release_reserved');existing=null;}
  if(existing?.phase==='released')throw Error('Port opening was released');
  if(existing){effect=existing.phase!=='reserved';const result=await finish();return {status:'SUCCEEDED',...result,effect_possible:false,cleanup_complete:true,replayed:true,trace};}
  const before=await readNode(page,task.binding);
  if(before?.verified!==true||before.surface!=='graph'||before.locked!==false)throw Error('Prepared unlocked graph required for port opening');
  const target=await settled('begin');trace.push({event:direction+'_port_reserved',...target});
  if(JSON.stringify(await readNode(page,task.binding))!==JSON.stringify(before))throw Error('Prepared node changed before port opening');
  let issued=await settled('menu_issued');
  if(issued.console){
   trace.push({event:direction+'_port_console_observed',console_tid:issued.console_tid});
   const close=await inspect('console_close_issued');
   remaining();effect=true;
   await page.mouse.click(close.point.x,close.point.y,{button:'left'});
   const until=Date.now()+Math.min(1000,remaining());
   while((await inspect('console_closed')).pending){
    if(Date.now()>=until)throw Error('Owned console did not close before port opening');
    await page.waitForTimeout(Math.min(100,until-Date.now(),remaining()));
   }
   effect=false;trace.push({event:direction+'_port_console_closed'});
   if(JSON.stringify(await readNode(page,task.binding))!==JSON.stringify(before))throw Error('Prepared node changed after console Close');
   issued=await settled('menu_issued');
  }
  while(issued.toolbar){
   trace.push({event:direction+'_port_toolbar_scrolled',scroll:issued.scroll});
   if(JSON.stringify(await readNode(page,task.binding))!==JSON.stringify(before))throw Error('Prepared node changed after canvas scroll');
   issued=await settled('menu_issued');
  }
  if(issued.tooltip){
   const until=Date.now()+Math.min(1000,remaining());
   trace.push({event:direction+'_port_tooltip_observed',point:issued.point});
   await page.mouse.move(issued.point.x,issued.point.y);
   while(issued.tooltip){
    if(Date.now()>=Math.min(until,task.deadline))throw Error('Loginom tooltip ttip still covers port after bounded hover recovery; no port gesture issued');
    issued=await settled('menu_issued');
    if(issued.tooltip)await page.waitForTimeout(Math.min(100,Math.max(1,until-Date.now()),remaining()));
   }
   trace.push({event:direction+'_port_tooltip_cleared'});
  }
  menuPending=direction==='input';effect=true;
  trace.push({event:direction+'_port_menu_issued'});
  // Leave part of the original deadline for native hide and readback.
  const menuDeadline=menuPending?task.deadline-Math.min(1000,Math.ceil(remaining()/4)):task.deadline;
  remaining(menuDeadline);
  await page.mouse.click(issued.point.x,issued.point.y,{button:'right'});
  await page.locator('[data-tid="mn;mniConfigurePort"]:visible').waitFor({state:'visible',timeout:remaining(menuDeadline)});
  trace.push({event:direction+'_port_menu_verified',...await settled('menu',menuDeadline)});
  await page.locator('[data-tid="mn;mniConfigurePort"]:visible').click({trial:true,timeout:remaining(menuDeadline)});
  trace.push({event:direction+'_port_open_issued',...await settled('open_issued',menuDeadline)});
  menuPending=false;
  await page.locator('[data-tid="mn;mniConfigurePort"]:visible').click({timeout:remaining()});
  trace.push({event:direction+'_port_open_returned'});
  let pendingObservation;
  while(remaining()>0) {
   const transition=await inspect('await_open');
   if(transition.pending){
    if(!pendingObservation){pendingObservation={event:direction+'_port_open_pending',samples:0,last:transition};trace.push(pendingObservation);}
    pendingObservation.samples++;pendingObservation.last=transition;
   }
   if(transition.wizard)break;
   if(transition.deactivation) {
    trace.push({event:direction+'_port_deactivation_question_verified',...transition});
    if(!/^msgbox(?:-\d+)?;tlb;yes$/.test(transition.yes_tid??''))throw Error('Port confirmation control changed: yes');
    const yes=page.locator('[data-tid='+JSON.stringify(transition.yes_tid)+']:visible');
    await yes.click({trial:true,timeout:remaining()});
    const issued=await inspect('deactivation_issued');
    trace.push({event:direction+'_port_deactivation_issued',...issued});
    await yes.click({timeout:remaining()});
    break;
   }
   await page.waitForTimeout(Math.min(100,remaining()));
  }
  await at(task.binding.workflow_ref.prefix+';WizrdMCF').waitFor({state:'visible',timeout:remaining()});
  const result=await finish();trace.push({event:direction+'_port_wizard_verified',...result});
  return {status:'SUCCEEDED',...result,effect_possible:true,cleanup_complete:true,replayed:false,trace};
 }catch(error){
  if(menuPending){
   try{
    const cleanup=await inspect('cleanup_menu');
    const closed=cleanup?.hide_issued?await inspect('verify_menu_closed'):cleanup;
    if(closed?.verified!==true)throw Error('Original port menu closure unconfirmed');
    trace.push({event:direction+'_port_menu_closed'});effect=false;
   }catch(cleanupError){
    // Report fixed reasons without copying exceptions from the native UI.
    const reason=['Port opening document changed','Port opening workflow changed','Retained port menu graph changed',
     'Retained port menu owner changed','Port menu no longer rests on its graph','Original port menu closure unconfirmed',
     'Native port menu hide failed','Original port menu was not observed','Original port opening graph is blocked']
     .find(reason=>String(cleanupError?.message??'').endsWith(reason))??'Port menu cleanup could not be verified';
    trace.push({event:direction+'_port_menu_cleanup_failed',reason});
   }
  }else if(!effect&&!task.reconcile_only&&!task.release_read&&!task.release_opening){
   try{await inspect('release_reserved');}catch{}
  }
  return {status:effect?'AMBIGUOUS':'NOT_APPLIED',verified:false,effect_possible:effect,cleanup_complete:!effect,
   error:String(error?.message??error).replace(/\n\s+at [\s\S]*$/,'').slice(0,500),trace};
 }
}
