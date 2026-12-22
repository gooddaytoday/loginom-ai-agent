import {decodePortCell, readNativeVariableCells, readTreePortSource, variantCapability} from '../node-port-output.mjs';
import {readVariableRecords} from '../node-output-context.mjs';
import {budgetUserPreview, USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';

const id={type:'string',pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const kinds={enum:['table','variables','tree']};
const index={type:'integer',minimum:0,maximum:99};
const identity={document_id:id,workflow_id:id,node_id:id,port_kind:kinds,port_index:index};
const object=(properties,required=Object.keys(properties))=>({type:'object',additionalProperties:false,properties,required});
const actionKey='scenario.preview';
const portOutput=object({port:index,port_guid:id,port_kind:kinds,sample_complete:{type:'boolean'},
  row_count:{type:'integer',minimum:0},schema:{type:'array',items:{type:'object',additionalProperties:true}},
  sample:{type:'array',items:{type:'array',items:{type:'object',additionalProperties:true}}},
  sample_rows:{type:'integer',minimum:0,maximum:100},tree:{type:'object',additionalProperties:true},
  variable_count:{type:'integer',minimum:0},variables:{type:'array',items:{type:'object',additionalProperties:true}},
},['port','port_guid','port_kind','sample_complete']);
const cacheNote='Кэш Studio не отслеживает изменения внешнего файла на диске. Прочитаны активные данные Studio.';

export const scenarioPreviewOp={
  tool:{
    name:'dock_scenario_preview',
    description:'Read one active output of an existing node from Quick Preview, including manually executed nodes. Use prepared document/workflow IDs and the observed node ID, port kind and zero-based port index. Table view defaults to grid; view:"first_row" opens the record form. Set pin:true only on explicit request. Otherwise the temporary window closes. Inactive outputs refuse. Studio does not track external file changes in its cache.',
    inputSchema:object({operation_id:id,...identity,view:{enum:['grid','first_row']},pin:{type:'boolean'},
      sample_rows:{type:'integer',minimum:0,maximum:100}},['operation_id',...Object.keys(identity)]),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },
  action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:30_000,output_schema:object({
    ...identity,view:{enum:['grid','first_row','variables','tree']},pinned:{type:'boolean'},package_saved:{const:false},
    execution_started:{const:false},completeness:{enum:['complete','truncated']},ports:{type:'array',minItems:1,maxItems:1,items:portOutput},
    limitations:{type:'array',items:{type:'string'}},
  })},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,{studioWorkspace}) {
    const {metadata,loginomUrl}=studioWorkspace;
    const source=metadata.workspacePreparation,state=source?.state,ref=state?.workflow_ref;
    if(!metadata.workspaceReady||state?.status!=='READY'||state.document_id!==request.document_id
      ||ref?.workflow_id!==request.workflow_id||metadata.workflowRef?.workflow_id!==request.workflow_id||!state.loginom_account)
      throw Error('A matching prepared scenario is required');
    if(request.port_kind!=='table'&&(request.view!==undefined||request.sample_rows!==undefined)
      ||request.view==='first_row'&&request.sample_rows!==undefined)throw Error('Use view and sample_rows only for a table grid or view:first_row for the record form');
    const {operation_id,view=request.port_kind==='table'?'grid':request.port_kind,pin=false,sample_rows=20,...ids}=request;
    const parameters={...ids,view,pin};
    const {origin,pathname}=new URL(loginomUrl);
    const checkpoint={sourceOperation:source.operation_id,sessionId:metadata.sessionId,account:state.loginom_account,
      build:state.target.loginom_build,ref,origin,pathname};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters,sampleRows:sample_rows}};
  },
  browserCode:task=>`(async()=>{
    const USER_PREVIEW_WIRE_BUDGET=${USER_PREVIEW_WIRE_BUDGET};
    // The MCP VM has no structuredClone. Preview trees contain JSON data.
    const structuredClone=value=>JSON.parse(JSON.stringify(value));
    const inspect=async input=>{
      let failure;
      const need=(condition,reason,code='SCENARIO_PREVIEW_UNAVAILABLE')=>{
        if(!condition){failure={code,reason};throw failure;}
      };
      try{return await (${inspectPreview.toString()})(input,need);}
      catch(cause){if(!failure||cause!==failure)throw cause;return {failure};}
    };
    const binding=await page.evaluateHandle(()=>({}));
    try{
      return await (${previewScenarioPort.toString()})(page,${JSON.stringify(task)},inspect,binding,
        ${budgetUserPreview.toString()},USER_PREVIEW_WIRE_BUDGET,${JSON.stringify(cacheNote)},${JSON.stringify(actionKey)},
        ${JSON.stringify({decode:decodePortCell.toString(),variables:readVariableRecords.toString(),variableCells:readNativeVariableCells.toString(),tree:readTreePortSource.toString(),variant:variantCapability})});
    }finally{
      await binding.dispose().catch(()=>{});
    }
  })()`,
  validateReceipt(operation,outcome) {
    if(outcome.status==='SUCCEEDED'&&(
      Object.keys(identity).some(key=>outcome.output[key]!==operation.parameters[key])
      ||outcome.output.view!==operation.parameters.view||outcome.output.pinned!==operation.parameters.pin
      ||outcome.output.ports[0]?.port!==operation.parameters.port_index
      ||outcome.output.ports[0]?.port_kind!==operation.parameters.port_kind
      ||outcome.output.completeness!==(outcome.output.ports[0].sample_complete?'complete':'truncated')))
      throw Error('The active preview receipt differs from the admitted request');
  },
  uncertainCode:'SCENARIO_PREVIEW_UNCONFIRMED',
  inspectInstruction:'Inspect the original operation and Quick Preview before another action.',
};

async function previewScenarioPort(page,task,inspect,binding,budget,wireBudget,cacheNote,actionKey,readers) {
  const {pin,...ids}=task.parameters;
  let menuAttempted=false,openAttempted=false,clean=true,result,error,stage,failure,pending;
  const fail=(code,reason)=>{failure={code,reason};throw failure;};
  const phase=async mode=>{
    stage=mode;
    const value=await page.evaluate(inspect,{task,mode,readers,binding,wireBudget});
    if(value?.failure)fail(value.failure.code,value.failure.reason);
    pending=value?.pending;
    return pending?null:value;
  };
  const wait=async(mode,until)=>{
    stage=mode;
    pending=undefined;
    while(Date.now()<until){
      const value=await phase(mode);
      if(value!==null)return value;
      await page.waitForTimeout(80);
    }
    fail('SCENARIO_PREVIEW_TIMEOUT',pending??'deadline');
  };
  const receipt=(status,output={},error=null)=>({status,output,error,action_key:actionKey,action_revision:'1',
    operation_id:task.operationId,phase:status==='SUCCEEDED'?'verified':clean?'preconditions':'verification',
    effect_possible:!clean||status==='SUCCEEDED'&&pin,cleanup_complete:clean,trace:[]});
  try{
    const until=task.deadline-4000;
    const point=await wait('ready',until);
    await page.mouse.move(point.x,point.y);
    const target=await wait('port',until);
    menuAttempted=true;
    await page.mouse.click(target.x,target.y,{button:'right'});
    await wait('menu',until);
    openAttempted=true;
    if(!await phase('open'))fail('SCENARIO_PREVIEW_TIMEOUT',pending??'deadline');
    if(ids.view==='first_row'){
      const first=await wait('first_row',until);
      if(first==='form'){
        await page.keyboard.press('Alt+ArrowUp');
      }else if(first!==false){
        await page.mouse.click(first.x,first.y);
        if(!await phase('show_form'))fail('SCENARIO_PREVIEW_TIMEOUT',pending??'deadline');
        await wait('form',until);
      }
    }else if(ids.port_kind==='table'&&await wait('table_view',until)==='form'){
      await page.keyboard.press('Alt+1');
    }
    const port=await wait('read',until);
    await phase('confirm');
    stage='budget';
    result=receipt('SUCCEEDED',{...ids,pinned:pin,package_saved:false,execution_started:false,
      completeness:'truncated',ports:[port],limitations:[cacheNote]});
    const wireSize=()=>{
      result.output.completeness=port.sample_complete?'complete':'truncated';
      const reserve=2000,limit=wireBudget-reserve;
      // The envelope includes each value twice, at a minimum of one byte per UTF-16 code unit.
      let minimum=0;
      for(const node of port.tree?.instances??[]){
        if(typeof node.value!=='string')continue;
        minimum+=2*node.value.length;
        if(minimum>limit)return minimum+reserve;
      }
      const wire=JSON.stringify({
        content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result,
      });
      if(wire.length>limit)return wire.length+reserve;
      let bytes=0;
      for(const char of wire){
        const code=char.codePointAt(0);
        if(code<=0x7f)bytes+=1;
        else if(code<=0x7ff)bytes+=2;
        else if(code<=0xffff)bytes+=3;
        else bytes+=4;
        if(bytes>limit)return bytes+reserve;
      }
      return bytes+reserve;
    };
    // Keep the budget helper's legacy output.status outside the Dock receipt.
    budget({output:{ports:[port]},limitations:result.output.limitations},{wireSize,allowCompleteTreePreview:true});
    while(wireSize()>wireBudget&&port.variables?.length){
      port.variables.pop();
      port.sample_complete=false;
    }
    if(wireSize()>wireBudget)fail('SCENARIO_PREVIEW_BUDGET','response_budget');
    if(pin){
      await phase('pin');
      await wait('pinned',task.deadline-1000);
      return result;
    }
  }catch{
    const {code,reason}=failure??{code:'SCENARIO_PREVIEW_UNAVAILABLE',reason:'unexpected_error'};
    error={code,message:{
      SCENARIO_PORT_INACTIVE:'Узел не активирован или выход сейчас недоступен. Пересчёт не запускался.',
      SCENARIO_EXPORT_PREVIEW_FORBIDDEN:'Чтение узлов экспорта запрещено.',
      SCENARIO_PREVIEW_BUDGET:'Результат просмотра превышает лимит ответа.',
    }[code]??`Не удалось подтвердить чтение выбранного выхода в «Быстром просмотре». [${stage}/${reason}]`};
  }
  if(menuAttempted){
    clean=false;
    try{
      if(await phase('owned_menu')){
        await page.keyboard.press('Escape');
      }else if(openAttempted){
        await wait('close',task.deadline-1000);
      }
      await wait('closed',task.deadline);
      clean=error?.code!=='SCENARIO_PREVIEW_UNCONFIRMED';
    }catch{}
  }
  if(!clean)return receipt('AMBIGUOUS',{}, {code:'SCENARIO_PREVIEW_UNCONFIRMED',message:'Состояние «Быстрого просмотра» не подтверждено. Проверьте исходную операцию.'});
  return error?receipt('NOT_APPLIED',{},error):result;
}

async function inspectPreview({task,mode,readers,binding,wireBudget},need) {
  const {node_id,port_kind,port_index,view}=task.parameters;
  const {prefix}=task.ref;
  const app=globalThis.bg?.app, prep=globalThis.__loginomDockPreparationV1;
  const source=prep?.receipts?.get(task.sourceOperation),owned=source?.stepSession;
  const main=app?.Application?.FInstance?.FMainForm,conn=main?.FMapTree?.FServerConnection;
  const controller=main?.Items?.Workspace?.getActiveTab()?.Controller;
  const workflow=controller?.Node?.data?.node,model=controller?.FController;
  const graph=model?.FDiagram?.FmxGraph;
  const visible=element=>element?.checkVisibility({checkVisibilityCSS:true});
  const find=selector=>[...document.querySelectorAll(selector)].filter(visible);
  const exact=tid=>find('[data-tid='+JSON.stringify(tid)+']');
  const one=elements=>elements.length===1?elements[0]:null;
  const inside=(root,suffix)=>one(find('[data-tid$='+JSON.stringify(';'+suffix)+']').filter(el=>root?.contains(el)));
  const tab=one(exact(task.ref.tab_tid));
  const crumbs=find('[data-tid^='+JSON.stringify(prefix+';cnrNaviMode;b.s_')+']');
  need(Date.now()<task.deadline&&app?.Version===task.build&&location.origin===task.origin&&location.pathname===task.pathname
    &&prep?.document===document&&prep.id===task.parameters.document_id&&!prep.stepActivation
    &&!prep.connectionGuard?.get(task.sessionId)?.pending&&![...prep.receipts.values()].some(r=>r.restore?.pending||r.restore?.replaced)
    &&source?.phase==='verified'&&source.workflowId===task.ref.workflow_id&&JSON.parse(source.request).session===task.sessionId
    &&owned?.account===task.account&&conn?.Connected===true&&conn.UserName===task.account&&main.FReconnecting!==true
    &&owned.connection===conn&&conn.Session&&owned.nativeSession===conn.Session
    &&owned.remote===conn.FRemoteSession&&owned.local===conn.FSession,'session_mismatch');
  need(workflow&&workflow===(source.nodeTargetWorkflowNode??source.stepWorkflowNode)&&source.packageNode
    &&tab&&tab===source.tab&&tab.classList.contains('x-tab-active'),'workflow_mismatch');
  need(crumbs.length===task.ref.navigation_path.length&&crumbs.every((e,i)=>
    e.getAttribute('data-tid')===task.ref.navigation_path[i].tid&&e.textContent.trim()===task.ref.navigation_path[i].label),'navigation_mismatch');
  need(model instanceof app.ModelForm&&graph?.container&&graph.container===one(exact(prefix+';ModelForm;cmpDiagram')),'graph_mismatch');

  // Studio creates the manager and form lazily during the first preview.
  const manager=model.FPreviewManager,form=manager?.FPreviewForm;
  const nativeWindow=manager?.FPreviewWindow?.FView?.el?.dom;
  const windows=exact(prefix+';ModelForm;PreviewWindow'),window=one(windows);
  const windowVisible=el=>visible(el)&&Ext.getCmp(el.id)?.hidden!==true&&!el.classList.contains('x-hidden-offsets');
  const panel=one(exact(prefix+';ModelForm;pnlDown'));
  const formRoot=form?.FView?.el?.dom;
  const docked=()=>visible(panel)&&!Ext.getCmp(panel.id)?.collapsed&&!panel.classList.contains('x-collapsed')
    &&visible(formRoot)&&panel.contains(formRoot);
  const previewClosed=!windows.some(windowVisible)&&!windowVisible(nativeWindow)&&!docked();
  const menus=exact('mn'),menu=one(menus);
  const dialogs=find('.x-window,.bg-dialog,.x-message-box,[role="dialog"],.bg-mask-message,.x-mask-msg');
  need(!dialogs.some(el=>el!==window&&!window?.contains(el)),'dialog_open');
  const ownedMenu=port=>menu&&model.FPortContextMenu?.el?.dom===menu&&Ext.getCmp(menu.id)===model.FPortContextMenu
    &&model.FCurrentPortMenu===port;
  if(mode==='closed')return previewClosed&&!menus.length?true:null;
  const nodes=model.FDiagram.FNodes?.FCollection;
  need(Array.isArray(nodes)&&nodes.length<=200,'node_inventory');
  const node=one(nodes.filter(n=>n.FGuid===node_id));
  need(node?.data,'node_missing');
  need(!['bg-vendor-icon-exporttextfile','bg-vendor-icon-exportexcelfile','bg-vendor-icon-exportnative'].includes(node.FIconCls),
    'export_node','SCENARIO_EXPORT_PREVIEW_FORBIDDEN');
  const drawing=cell=>graph.view.getState(cell)?.shape?.node;
  const nodeCell=node.FCell;
  const body=drawing(nodeCell),tid=body?.getAttribute('data-tid');
  const portGuid=binding.guid;
  const resolving=mode==='ready';
  need(!portGuid||binding.graph===graph&&binding.node===node&&binding.nodeCell===nodeCell&&binding.nodeData===node.data
    &&binding.port.FCell===binding.portCell&&binding.port.data===binding.portData&&binding.port.FGuid===portGuid,
    'port_identity_mismatch');
  need(Array.isArray(node.FPorts)
    &&node.FPorts.length<=16&&node.FPorts.every(p=>Array.isArray(p.FCollection)&&p.FCollection.length<=100),'port_inventory');
  if(resolving){
    need((!body?.isConnected||graph.container.contains(body))&&(!tid||tid.startsWith(prefix+';Graph;')),'port_inventory');
    if(!body||!graph.container.contains(body))return {pending:'port_drawing_missing'};
  }
  const portSuffix=';Output_'+{table:'Data',variables:'Var',tree:'DataTree'}[port_kind]+'-'+port_index;
  const portTID=tid?tid+portSuffix:null;
  const ports=node.FPorts.flatMap(p=>p.FCollection);
  // Studio can remove the port's data-tid on selection or hover without changing its cell.
  const marked=resolving&&portTID?exact(portTID).filter(el=>graph.container.contains(el)):[];
  need(marked.length<=1,'port_tid_ambiguous');
  const graphCellAt=(x,y)=>{
    const box=graph.container.getBoundingClientRect();
    return graph.getCellAt(x-box.x+(graph.container.scrollLeft??0),y-box.y+(graph.container.scrollTop??0));
  };
  const marker=marked[0];
  const ownedOutput=p=>p.parent===node&&p.FCell?.parent===node.FCell&&p.FType===1;
  const matchesKind=p=>port_kind==='tree'?Number.isInteger(p.FSubType):p.FSubType===(port_kind==='table'?1:3);
  let matches=ports.filter(p=>resolving?marker&&drawing(p.FCell)===marker:p.FGuid===portGuid);
  if(resolving&&!matches.length){
    matches=ports.filter(p=>portTID&&!drawing(p.FCell)?.getAttribute('data-tid')
      &&model.FDiagram.TestIdentifier?.GetId?.(p.FCell)===portTID);
    if(!matches.length){
      const outputs=ports.filter(p=>ownedOutput(p)&&matchesKind(p)&&(port_kind!=='tree'||![1,3,10].includes(p.FSubType)));
      // Count all same-kind outputs so hidden or tagged siblings do not shift the ordinal.
      matches=outputs.some(p=>p.FPortIndex!==undefined)
        ?outputs.filter(p=>p.FPortIndex===port_index)
        :outputs.slice(port_index,port_index+1);
      if(matches.length===1){
        const shapeTid=drawing(matches[0].FCell)?.getAttribute('data-tid');
        if(shapeTid&&(portTID?shapeTid!==portTID:!shapeTid.endsWith(portSuffix)))matches=[];
      }
    }
    if(marker&&matches.length===1){
      // An old SVG tag must agree with the independently resolved native cell.
      const {x,y,width,height}=marker.getBoundingClientRect();
      if(width<=0||height<=0||graphCellAt(x+width/2,y+height/2)!==matches[0].FCell)matches=[];
    }
  }
  need(matches.length===1,matches.length?'port_tid_ambiguous':resolving?'port_tid_missing':'port_guid_missing');
  const [port]=matches;
  const portCell=port.FCell;
  need(port.data&&port.FGuid&&ownedOutput(port)&&matchesKind(port)
    &&(!portGuid||binding.port===port)
    &&(port.FPortIndex===undefined||port.FPortIndex===port_index),'port_identity_mismatch');
  if(!portGuid)Object.assign(binding,{graph,node,nodeCell,nodeData:node.data,port,portCell,portData:port.data,guid:port.FGuid});
  const ownsPreview=()=>model.FPreviewManager===manager&&manager?.FPreviewForm===form
    &&form?.FCurrentPreviewNode===node&&form.FCurrentPreviewPort===port;
  const ownsWindow=()=>windowVisible(window)&&window===nativeWindow&&window.contains(formRoot);
  const ownsSurface=()=>manager?.FPreviewVisible&&ownsPreview()&&(ownsWindow()||docked());
  const point=(element,hitReason,acceptHit=hit=>element.contains(hit),bounds)=>{
    need(visible(element)&&!element.matches(':disabled,[aria-disabled="true"],.x-btn-disabled,.x-menu-item-disabled'),'target_unavailable');
    const {x,y,width,height}=bounds??element.getBoundingClientRect(),px=x+width/2,py=y+height/2;
    need(px>=0&&py>=0&&px<innerWidth&&py<innerHeight&&acceptHit(document.elementFromPoint(px,py)),hitReason);
    return {x:px,y:py};
  };

  if(mode==='ready'||mode==='port'||mode==='confirm'){
    const confirming=mode==='confirm';
    if(confirming)need(ownsSurface(),'preview_owner_mismatch');
    else{
      need(previewClosed,'preview_already_open');
      need(!menus.length,'menu_already_open');
      need(!model.FCreateDraggedNodeStarted&&!model.FDraggingOverGraph&&!graph.isMouseDown,'graph_interaction');
    }
    need(!node.FRunning,'node_running','SCENARIO_PORT_INACTIVE');
    if(mode!=='port'){
      const nodeData=node.data,portData=port.data;
      let nodeStatus,socketStatus;
      (await bg.selectAsync(nodeData,n=>[n,n.Status]))(n=>{nodeStatus=n.Status;});
      (await bg.selectAsync(portData,p=>[p,bg.select(p.Socket,s=>[s,s.Status])]))(p=>{socketStatus=p.Socket?.Status;});
      need(node.data===nodeData&&port.data===portData&&!node.FRunning&&nodeStatus===4&&socketStatus===3,'output_inactive','SCENARIO_PORT_INACTIVE');
      need(node.FCell===nodeCell&&port.FCell===portCell&&ownedOutput(port),'port_identity_mismatch');
    }
    if(confirming){
      need(ownsSurface(),'preview_owner_mismatch');
      return true;
    }
    const drawn=drawing(portCell);
    need(!drawn?.isConnected||graph.container.contains(drawn),'port_identity_mismatch');
    if(!visible(drawn)||!graph.container.contains(drawn))return {pending:'port_drawing_missing'};
    const bounds=drawn.getBoundingClientRect();
    if(!(bounds.width>0&&bounds.height>0))return {pending:'port_drawing_missing'};
    const p=point(drawn,'svg_hit_test',hit=>drawn.contains(hit)||drawn.ownerSVGElement
      &&hit?.ownerSVGElement===drawn.ownerSVGElement&&graph.container.contains(hit),bounds);
    need(graphCellAt(p.x,p.y)===portCell,'graph_cell_mismatch');
    return p;
  }
  if(mode==='owned_menu')return !!ownedMenu(port);
  if(mode==='menu'||mode==='open'){
    need(menus.length<=1,'menu_ambiguous');
    if(!menu)return {pending:'menu_missing'};
    need(ownedMenu(port)&&!node.FRunning,'menu_owner_mismatch');
    need(previewClosed,'preview_already_open');
    const items=exact('mn;mniShowDataPreview');
    need(items.length<=1,'menu_item_ambiguous');
    const [item]=items;
    if(!item)return {pending:'menu_item_missing'};
    need(menu.contains(item)&&!item.closest('.x-item-disabled,.x-menu-item-disabled'),'menu_item_unavailable');
    if(mode==='open')item.click();
    return true;
  }
  if(mode==='close'){
    if(previewClosed)return true;
    need(ownsSurface(),'preview_owner_mismatch');
    const close=docked()?inside(formRoot,'PreviewForm;p.h;btnClose'):inside(window,'p.h;close');
    need(close,'close_control_missing');
    close.click();
    return true;
  }
  if(!manager?.FPreviewVisible||!ownsPreview())return {pending:'preview_owner_mismatch'};
  if(mode==='pinned')return docked()?true:{pending:'preview_not_docked'};
  if(!ownsSurface())return {pending:'preview_surface_missing'};
  need(!node.FRunning,'node_running');
  if(mode==='pin'){
    if(docked())return true;
    const button=inside(window,'btnDown');
    need(button&&!button.matches(':disabled,[aria-disabled="true"],.x-btn-disabled'),'pin_control_unavailable');
    button.click();
    return true;
  }
  const native=element=>{
    const cmp=element&&Ext.getCmp(element.id);
    return cmp?.el?.dom===element?cmp:null;
  };
  const dataGrid=inside(formRoot,{table:'grdDataTable',variables:'grdValuePreview',tree:'trpTreePreview'}[port_kind]);
  const decode=(0,eval)('('+readers.decode+')');
  const base={port:port_index,port_guid:port.FGuid,port_kind};

  if(port_kind==='table'){
    const dataset=inside(formRoot,'DataSetForm');
    const data=native(dataset)?.Controller,source=data?.FDataSource,table=data?.FDataTable;
    const rowCount=table?.FTotalRowCount;
    if(!data)return {pending:'dataset_form_missing'};
    if(!source||source!==table?.FDataSource||!Number.isSafeInteger(rowCount)||rowCount<0)return {pending:'dataset_not_ready'};
    need(data.FModelNode===node.data&&Object.values(form.FFormCache).includes(data),'dataset_form_mismatch');
    const recordForm=inside(formRoot,'grdDataForm');
    if(mode==='first_row'||mode==='table_view'){
      if(mode==='first_row'&&!rowCount)return false;
      if(recordForm){
        if(!formRoot.contains(document.activeElement))native(recordForm)?.focus?.();
        need(formRoot.contains(document.activeElement),'record_form_focus');
        return 'form';
      }
      if(!dataGrid)return null;
      if(mode==='table_view')return 'grid';
      if(!inside(formRoot,'btnForm'))return null;
      const first=find('[data-tid^='+JSON.stringify(dataset.getAttribute('data-tid')+';normalHeaderCt;')+']')
        .find(el=>dataGrid.contains(el)&&el.getAttribute('data-tid').endsWith('_0'));
      return first?point(first,'first_row_hit_test'):null;
    }
    if(mode==='show_form'){
      const button=inside(formRoot,'btnForm');
      need(button&&!button.matches(':disabled,[aria-disabled="true"],.x-btn-disabled'),'record_form_control_unavailable');
      button.click();
      return true;
    }
    if(mode==='form')return recordForm?true:null;
    if(mode==='read'&&!(view==='first_row'?recordForm||rowCount===0&&dataGrid:dataGrid))return null;
    const store=data.FColumnInfosStore,records=store?.getData?.()?.items;
    if(!Array.isArray(records)||!records.length||store.isLoading())return null;
    need(records.length===store.getCount()&&records.length<=1000,'column_count_mismatch');
    const schema=records.map((record,index)=>{
      const field=record.data,type={1:'boolean',2:'datetime',3:'real',4:'integer',5:'string',6:'variant'}[field?.DataType];
      need(record.isModel===true&&type&&typeof field.Name==='string'&&field.Name.length>0&&field.Name.length<=128
        &&typeof field.DisplayName==='string'&&field.DisplayName.length<=1024,'column_invalid');
      return {index,name:field.Name,label:field.DisplayName,type};
    });
    need(new Set(schema.map(c=>c.name.toLowerCase())).size===schema.length,'column_name_ambiguous');
    const awaitTask=async value=>typeof value?.continueWith==='function'
      ?new Promise((resolve,reject)=>value.continueWith(t=>{try{resolve(t.getAwaitedResult());}catch(e){reject(e);}})):await value;
    const stable=()=>need(ownsSurface()&&!node.FRunning&&data.FDataSource===source
      &&data.FDataTable===table&&table.FTotalRowCount===rowCount&&store.getData().items===records&&Date.now()<task.deadline-4000,'dataset_changed');
    const sample=[],limit=view==='first_row'?1:Math.min(task.sampleRows,Math.floor(1000/schema.length));
    const encoder=new TextEncoder();
    let bytes=0,textMayBeTruncated=false;
    for(let i=0;i<Math.min(limit,rowCount);i++){
      const row=[];
      for(const field of schema){
        stable();
        const raw=await awaitTask(source.AsVariant(i,field.index));
        stable();
        // Match the full-text reread guard in node-port-output: the cache cannot confirm completeness.
        if((field.type==='string'||field.type==='variant')&&typeof raw==='string'&&(raw.length>=5000||raw.endsWith('…'))){
          textMayBeTruncated=true;
          row.push({type:field.type,is_null:false,display_text:raw,representation:'cached_display_text',precision:'unverified',truncated:true});
          continue;
        }
        const value=decode(raw,field.type);
        need(value.limitations.length===0||field.type==='variant'&&typeof value.cell.display_text==='string','table_cell_unverified');
        row.push(value.cell);
      }
      bytes+=encoder.encode(JSON.stringify(row)).length;
      if(bytes>wireBudget)break;
      sample.push(row);
    }
    return {...base,row_count:rowCount,schema,sample,sample_rows:sample.length,
      sample_complete:!textMayBeTruncated&&sample.length===(view==='first_row'?Math.min(1,rowCount):rowCount)};
  }
  if(!dataGrid)return {pending:'preview_grid_missing'};
  if(port_kind==='variables'){
    const store=native(dataGrid)?.getStore?.(),variables=native(inside(formRoot,'VariablesForm'))?.Controller;
    if(!variables)return {pending:'variables_form_missing'};
    if(!store||store.isLoading()||store.complete!==true||!(store.loadCount>=1))return {pending:'variables_store_loading'};
    need(variables.FModelNode===node.data&&store===variables.FVariablesStore&&Object.values(form.FFormCache).includes(variables),'variables_form_mismatch');
    const read=(0,eval)('('+readers.variables+')');
    let result;
    if(store.getData().items.some(record=>record.data.DataType===6)){
      const metadata=read(store,'preview',decode,false,{metadataOnly:true});
      const records=store.getData().items.slice();
      const stable=()=>need(ownsSurface()&&!node.FRunning&&visible(dataGrid)&&!store.isLoading()
        &&store.getData().items.length===records.length&&records.every((r,i)=>r===store.getData().items[i])
        &&JSON.stringify(read(store,'preview',decode,false,{metadataOnly:true}))===JSON.stringify(metadata),'variables_changed');
      const readCells=(0,eval)('('+readers.variableCells+')');
      const cells=await readCells(port,metadata,{deadline:task.deadline-4000,stable},readers.variant);
      need(!cells.pending,'variable_read_pending','SCENARIO_PREVIEW_UNCONFIRMED');
      need(!cells.error,'variable_read_failed');
      result=read(store,'preview',decode,false,{variantCells:cells.cells});
    }else{
      result=read(store,'preview',decode);
    }
    return {...base,variables:result.variables,variable_count:result.count,sample_complete:true};
  }
  const store=native(dataGrid)?.getStore?.();
  if(!store||store.isLoading())return {pending:'tree_store_loading'};
  const proxies=[];
  let nativeReader;
  const track=proxy=>{need(proxy,'tree_proxy_missing');proxies.push(proxy);return proxy;};
  const live=()=>need(ownsSurface()&&visible(dataGrid)&&!node.FRunning&&Date.now()<task.deadline-4000,'tree_preview_changed');
  const call=async fn=>{live();const value=await fn();live();return value;};
  try{
    const output=await call(async()=>track(await port.data.get_Output()));
    const treeSource=await call(async()=>track(await output.QueryInterface(bg.IBGDataTree)));
    need(port.data.$S&&treeSource.$S===port.data.$S&&output.$S===treeSource.$S&&treeSource.$?.$I===bg.IBGDataTree.__riid,'tree_source_mismatch');
    const read=(0,eval)('('+readers.tree+')');
    const capability=readers.variant;
    const tree=await read(treeSource,call,track,decode,async reader=>{
      const getter=treeSource.GetReader;
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(Function.prototype.toString.call(getter))))).map(n=>n.toString(16).padStart(2,'0')).join('');
      need(hash===capability.treePins.get_reader&&reader.$S===treeSource.$S,'tree_reader_mismatch');
      const load=key=>(0,eval)('('+capability[key]+')'),nativeDecode=load('decode'),adapt=load('adapt');
      nativeReader=await load('read')(reader,{deadline:task.deadline-4000,treeValue:true,stable:live},nativeDecode,load('collect'),capability.pins,capability.treePins);
      return async(row,index)=>{
        const raw=await nativeReader.read(row,index);
        return adapt(raw,{type:'variant'},{dateProfile:'loginom-7.4.2-native-oadate',civilTime:raw.civilTime},nativeDecode);
      };
    },false,true);
    return {...base,tree,sample_complete:tree.complete};
  }finally{
    let released=!nativeReader?.unsettled;
    if(released)for(const proxy of proxies.reverse())try{await proxy.dispose();}catch{released=false;}
    need(released,'tree_release_unconfirmed','SCENARIO_PREVIEW_UNCONFIRMED');
  }
}
