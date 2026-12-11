import {previewWireSize,USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';

const actionKey = 'visualizer.card';
const columnUnavailableCode = 'VISUALIZER_COLUMN_UNAVAILABLE';
const qualityUnavailableCode = 'VISUALIZER_QUALITY_UNAVAILABLE';
const id = {type:'string', pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const guid = {type:'string', pattern:'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$'};
const kind = {enum:['table','statistics','quality']};
const text = {type:'string', minLength:1, maxLength:200};
const cell = {oneOf:[{type:'string',maxLength:96},{type:'number'},{const:null}]};
const count = {type:'integer', minimum:0};
const outputPort = {type:'string', pattern:'^Output_(?:Data|DataTree|Var)-[0-9]{1,2}$'};
const shape = (properties, required=Object.keys(properties)) => ({type:'object', properties, required, additionalProperties:false});
const array = (items, maxItems) => ({type:'array', items, maxItems});
const identity = {document_id:id, workflow_id:id, node_id:id, output_port:outputPort, kind};
const sort = shape({column:text, direction:{enum:['asc','desc']}});
const table = shape({
  columns:array(shape({name:cell,label:cell}),6), rows:array(array(cell,6),8),
  row_count:count, column_count:count, row_offset:count, truncated:{type:'boolean'},
});
const statistics = shape({
  row_count:cell, field_count:count, fields:array(shape({
    name:cell,label:cell,min:cell,max:cell,mean:cell,null_count:cell,unique_count:cell,
  }),12),
});
const quality = shape({columns:cell,rows:cell,full_columns:cell,full_records:cell,useful_columns:cell,rpv:cell});

export const visualizerCardOp = {
  tool:{
    name:'dock_visualizer_card',
    description:'Open or add a Table, Statistics or Data Quality card on an active prepared Studio node output. Use its graph port suffix, e.g. Output_Data-0. Pass view_guid to select a specific existing card. Table optionally accepts a column and sort direction. Returns a bounded preview from the card. Data Quality runs its Calculate command. Inspect the original operation_id if the outcome is uncertain.',
    inputSchema:shape({operation_id:id,...identity,view_guid:guid,sort},['operation_id',...Object.keys(identity)]),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },
  action:{action_key:actionKey, revision:'1', capability:actionKey, timeout_ms:60_000,
    output_schema:shape({...identity,port_guid:guid,view_guid:guid,created:{type:'boolean'},table,sort,statistics,quality,
      sort_error:shape({code:{const:columnUnavailableCode},message:text}),
      quality_error:shape({code:{const:qualityUnavailableCode},message:text})},
      [...Object.keys(identity),'port_guid','view_guid','created'])},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,{studioWorkspace}) {
    const {metadata,loginomUrl}=studioWorkspace;
    const source=metadata.workspacePreparation;
    const state=source?.state;
    if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==request.document_id
      || state.workflow_ref?.workflow_id!==request.workflow_id || metadata.workflowRef?.workflow_id!==request.workflow_id
      || !state.loginom_account || state.package_ref?.read_only!==false || state.target?.loginom_build!=='7.4.2')
      throw Error('Use the active writable Studio 7.4.2 scenario from dock_prepare');
    if (request.sort && (request.kind!=='table' || !request.sort.column.trim()))
      throw Error('Sorting requires a Table and a nonblank column name');
    const {operation_id,...parameters}=request;
    const {origin,pathname}=new URL(loginomUrl);
    const checkpoint={source:source.operation_id, sessionId:metadata.sessionId, account:state.loginom_account,
      origin,pathname,build:state.target.loginom_build, workflow:state.workflow_ref};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters,actionKey}};
  },
  browserCode:task=>`(${runVisualizer.toString()})(page,${JSON.stringify(task)},${visualizerSession.toString()},${JSON.stringify(columnUnavailableCode)},${JSON.stringify(qualityUnavailableCode)})`,
  validateReceipt({parameters},outcome) {
    if (outcome.status!=='SUCCEEDED') return;
    const {output}=outcome;
    const sortFailed=Object.hasOwn(output,'sort_error'), qualityFailed=Object.hasOwn(output,'quality_error');
    const onlyCardCreated=sortFailed || qualityFailed;
    const expectedSort=onlyCardCreated?undefined:parameters.sort;
    if (Object.keys(identity).some(key=>output[key]!==parameters[key])
      || (parameters.view_guid!==undefined && (output.view_guid!==parameters.view_guid || output.created))
      || outcome.phase!==(onlyCardCreated?'card_created':'verified')
      || (onlyCardCreated && (!output.created || !outcome.effect_possible))
      || (sortFailed && !parameters.sort) || (qualityFailed && parameters.kind!=='quality')
      || ['table','statistics','quality'].some(key=>Object.hasOwn(output,key)!==(!onlyCardCreated && key===parameters.kind))
      || output.sort?.column!==expectedSort?.column || output.sort?.direction!==expectedSort?.direction
      || previewWireSize(outcome)+Buffer.byteLength(JSON.stringify(outcome))+1000>USER_PREVIEW_WIRE_BUDGET)
      throw Error('Visualizer receipt differs from the admitted request');
  },
  uncertainCode:'VISUALIZER_UNCONFIRMED',
  inspectInstruction:'Inspect the original operation and the node’s visualizer cards before making another change.',
};

async function runVisualizer(page,task,createSession,columnUnavailableCode,qualityUnavailableCode) {
  const {parameters}=task;
  const {sort,...card}=parameters;
  let session, effect=false, created=false, qualityOpened=false, viewGuid, portGuid, stageName='start';
  let deadline=task.deadline;
  const receipt=(status,error=null,snapshot={})=>({
    status, action_key:task.actionKey, action_revision:'1', operation_id:task.operationId,
    phase:status==='SUCCEEDED'?(snapshot.sort_error || snapshot.quality_error?'card_created':'verified'):
      status==='AMBIGUOUS'?'unverified':'preconditions',
    effect_possible:effect,cleanup_complete:status!=='AMBIGUOUS',error,trace:[],
    output:status==='SUCCEEDED'?{...card,port_guid:portGuid,view_guid:viewGuid,created,...snapshot,
      ...(sort && !snapshot.sort_error?{sort}:{})}:{},
  });
  const remaining=()=>{
    const ms=deadline-Date.now();
    if (ms<=0) throw Error('Visualizer deadline elapsed');
    return ms;
  };
  const read=(stage,arg)=>{
    stageName=stage;
    return session.evaluate((s,input)=>s.step(input),{stage,arg});
  };
  const wait=async(stage,arg)=>{
    for (;;) {
      remaining();
      const value=await read(stage,arg);
      if (value!==null) return value;
      await page.waitForTimeout(Math.min(80,remaining()));
    }
  };
  const gesture=async(stage,arg,{method='click',mutates=false,atPoint=false}={})=>{
    await wait(stage,arg);
    const control=await session.evaluateHandle((s,input)=>s.step(input),{stage,arg,handle:true});
    try {
      const element=control.asElement();
      if (!element) throw Error('Visualizer control disappeared');
      if (!atPoint) await element[method]({trial:true,timeout:remaining()});
      const current=await session.evaluate((s,input)=>s.step(input),{stage,arg,expected:element});
      if (!current) throw Error('Visualizer control changed');
      const timeout=remaining();
      effect ||= mutates;
      if (atPoint) await page.mouse.click(current.x,current.y);
      else await element[method]({timeout});
    } finally { await control.dispose(); }
  };
  try {
    session=await page.evaluateHandle(createSession,task);
    const surface=await read('start');
    if (surface==='views') await gesture('scenario');
    const port=await wait('port');
    if (port.refusal) return receipt('NOT_APPLIED',{code:port.refusal,message:port.message});
    portGuid=port.guid;
    if (!await read('visualizers')) {
      const {point,selected}=await wait('node');
      if (point) {
        remaining();
        if (selected) await page.mouse.move(point.x,point.y);
        else await page.mouse.click(point.x,point.y);
      }
    }
    await gesture('visualizers',undefined,{atPoint:true});
    const views=await wait('views');
    if (parameters.view_guid && !views.matches.includes(parameters.view_guid))
      return receipt('NOT_APPLIED',{code:'VISUALIZER_CARD_NOT_FOUND',message:'The requested card is not on this output.'});
    if (!parameters.view_guid && views.matches.length>1)
      return receipt('NOT_APPLIED',{code:'VISUALIZER_CARD_REQUIRED',message:'Several cards match. Choose one by view_guid: '+views.matches.slice(0,8).join(', ')});
    viewGuid=parameters.view_guid??views.matches[0];
    if (!viewGuid) {
      await gesture('vendor');
      await gesture('add',views.all,{mutates:true});
      viewGuid=await wait('added',views.all);
      created=true;
    }
    // Keep time to return to the prepared scenario if QualityView cannot finish.
    if (parameters.kind==='quality') deadline-=4000;
    await gesture('card',viewGuid,{method:'dblclick'});
    qualityOpened=parameters.kind==='quality';
    const initial=await wait('active',viewGuid);
    if (sort) {
      const sorting=await wait('sort_state',viewGuid);
      if (!sorting.found) {
        const error={code:columnUnavailableCode,message:'Use the exact Table field name or a unique column label.'};
        return created?receipt('SUCCEEDED',null,{sort_error:error}):receipt('NOT_APPLIED',error);
      }
      if (!sorting.applied) {
        effect=true;
        await read('sort',viewGuid);
      }
    }
    if (parameters.kind==='quality') {
      if (initial.calculated) await read('quality_reset',viewGuid);
      await gesture('calculate',viewGuid,{atPoint:true});
    }
    const snapshot=await wait('snapshot',viewGuid);
    effect ||= qualityOpened;
    return receipt('SUCCEEDED',null,snapshot);
  } catch {
    const failedStage=stageName;
    if (qualityOpened) {
      deadline=task.deadline;
      try {
        await gesture('scenario',viewGuid);
        await wait('scenario_return');
        const error={code:qualityUnavailableCode,message:'Quality statistics were unavailable. Studio returned to the scenario.'};
        return created?receipt('SUCCEEDED',null,{quality_error:error}):receipt('NOT_APPLIED',error);
      } catch {}
    }
    // A native incompatibility message is the only modal this operation owns.
    // Unknown dialogs and unconfirmed card creation retain the original receipt.
    if (session && effect && Date.now()<task.deadline) {
      try {
        if (await read('add_error')) await gesture('add_error');
      } catch {}
    }
    const uncertain=effect || qualityOpened;
    return receipt(uncertain?'AMBIGUOUS':'NOT_APPLIED',{code:uncertain?'VISUALIZER_UNCONFIRMED':'VISUALIZER_PREFLIGHT',
      message:uncertain?('Studio visualizer step '+failedStage+' was unconfirmed. Inspect the original operation before another change.')
        :('Could not verify Studio visualizer step '+failedStage+'.')});
  } finally { await session?.dispose().catch(()=>{}); }
}

function visualizerSession(task) {
  const request=task.parameters;
  const descriptions={
    table:['BrowseView','Таблица'],statistics:['StatView','Статистика'],quality:['QualityView','Качество данных'],
  };
  const [viewType,caption]=descriptions[request.kind];
  const prefix=task.workflow.prefix;
  const viewTid=prefix+';ViewsForm';
  const graphTid=prefix+';ModelForm;cmpDiagram';
  const guid=value=>typeof value==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
  const bg=globalThis.bg, app=bg?.app;
  const prep=globalThis.__loginomDockPreparationV1;
  const receipt=prep?.receipts?.get(task.source);
  const workflow=receipt?.stepWorkflowNode??receipt?.nodeTargetWorkflowNode;
  const owner=receipt?.stepSession;
  const main=app?.Application?.FInstance?.FMainForm;
  const tab=main?.Items?.Workspace?.getActiveTab();
  const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
  const tag=element=>element?.getAttribute('data-tid');
  const visible=element=>element?.isConnected && element.checkVisibility({checkVisibilityCSS:true});
  const dialogs=()=>[...document.querySelectorAll('[role="dialog"],[role="alertdialog"],.x-window')].filter(e=>{
    if (!visible(e)) return false;
    const box=e.getBoundingClientRect();
    return box.bottom>0 && box.right>0 && box.top<innerHeight && box.left<innerWidth;
  });
  const bound=(element,tid,root)=>element?.isConnected && tag(element)===tid && (!root || root.contains(element))
    && exact(tid).filter(e=>!root || root.contains(e)).length===1;
  const matches=(element,tid,root)=>visible(element) && bound(element,tid,root);
  const require=(ok,message)=>{if (!ok) throw Error(message);};
  function hitPoint(element,accepts) {
    if (!element?.isConnected || getComputedStyle(element).visibility==='hidden') return null;
    const box=element.getBoundingClientRect();
    if (box.width<=0 || box.height<=0) return null;
    for (const dy of [0.5,0.25,0.75]) for (const dx of [0.5,0.25,0.75]) {
      const x=box.x+box.width*dx, y=box.y+box.height*dy;
      if (x<0 || y<0 || x>=innerWidth || y>=innerHeight) continue;
      const hit=document.elementFromPoint(x,y);
      if (hit && accepts(hit)) return {x,y};
    }
    return null;
  }
  const interactiveSelector='button,a,input,select,textarea,[role="button"],[role="menuitem"]';
  const graphPoint=element=>hitPoint(element,hit=>{
    const interactive=hit.closest(interactiveSelector);
    return element.contains(hit) && hit.closest('[data-tid]')===element && (!interactive || interactive===element);
  });
  let graphNode, nodeData, nodeCell, nodeTid, port, viewsForm, portPanel, openedCard;
  let addAttempted=false, calcDispatched=false, sortedRecords;

  function surface() {
    const conn=main?.FMapTree?.FServerConnection, controller=tab?.Controller;
    require(Date.now()<task.deadline && location.origin===task.origin && location.pathname===task.pathname
      && app?.Version===task.build && prep?.document===document && prep.id===request.document_id
      && prep.receipts.get(task.source)===receipt && receipt?.phase==='verified'
      && receipt.workflowId===request.workflow_id && JSON.parse(receipt.request).session===task.sessionId
      && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending
      && ![...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced)
      && conn?.Connected===true && !!conn.Session && main.FReconnecting!==true && owner?.connection===conn
      && owner.nativeSession===conn.Session && owner.remote===conn.FRemoteSession && owner.local===conn.FSession
      && owner.account===task.account && conn.UserName===task.account && receipt.packageNode?.ReadOnly===false
      && main.Items.Workspace.getActiveTab()===tab
      && matches(receipt.tab,task.workflow.tab_tid) && receipt.tab.classList.contains('x-tab-active')
      && workflow, 'Prepared Studio workflow is unavailable');

    const current=controller.Node?.data?.node, model=controller.FController;
    if (model instanceof app.ModelForm && current===workflow) {
      const root=model.FDiagram?.FmxGraph?.container;
      return matches(root,graphTid)?{kind:'graph',model,root}:null;
    }
    if (model?.constructor?.name==='ViewsForm') {
      let parent=current;
      for (let depth=0;parent && parent!==workflow && depth<8;depth++,parent=parent.ParentNode) {
        if (parent.ParentNode===workflow && parent.FGuid===request.node_id && parent.FModelNode===model.FModelNode) {
          require((!nodeData || nodeData===model.FModelNode) && (!viewsForm || viewsForm===model),
            'Node visualizer owner changed');
          const root=model.FView?.el?.dom;
          return matches(root,viewTid)?{kind:'views',model,root}:null;
        }
      }
    }
    return null;
  }

  async function requireActive(model,socket=port.socket) {
    require(await active(nodeData,socket) && !graphNode.FRunning && surface()?.model===model
      && dialogs().length===0,'The original node and output must still be active');
  }

  function tableState(base) {
    const grid=base.Items?.grdData;
    const store=base.FBrowseViewDataSourceController?.FDataStore;
    const proxy=base.FBrowseViewDataProxyController;
    const columns=grid?.normalGrid?.headerCt?.getGridColumns?.();
    const names=base.FBrowseViewColumnsController?.FColumnNames;
    if (store?.$className!=='Ext.data.BufferedStore' || grid?.getStore()!==store || store.isLoading()
      || proxy?.FRequiredPrepareViewData!==false || proxy.FViewDataInvalid!==false
      || !Array.isArray(names) || columns?.length!==names.length || columns.some((c,i)=>c.dataIndex!==names[i]))
      return null;
    return {columns,store,proxy};
  }

  function boundPreview(preview,key) {
    const bytes=new TextEncoder();
    const entries=preview[key];
    // Leave room for the duplicated MCP text and structured receipt envelopes.
    while (entries.length>1 && bytes.encode(JSON.stringify(preview)).length>18_000) entries.pop();
    return preview;
  }

  const clip=value=>typeof value==='string'?value.slice(0,96):null;
  const scalar=value=>Number.isFinite(value)?value:typeof value==='bigint'?clip(String(value)):
    typeof value==='string'?clip(value):null;
  function tableSnapshot(state,sortColumn) {
    const {columns,store,proxy}=state;
    const indexes=columns.slice(0,6);
    if (sortColumn && !indexes.includes(sortColumn)) indexes[5]=sortColumn;
    const records=firstRecords(store);
    if (!records || (sortedRecords?.length && records.some(record=>sortedRecords.includes(record)))) return null;
    const rowCount=proxy.FTotalRowCount, rowOffset=proxy.FPageIndex*proxy.FPageSize;
    if (![rowCount,rowOffset,store.totalCount].every(n=>Number.isSafeInteger(n)&&n>=0)
      || store.totalCount!==Math.min(proxy.FPageSize,Math.max(0,rowCount-rowOffset))) return null;
    const rows=records.map(record=>indexes.map(column=>clip(record.data[column.dataIndex]?.ValueText)));
    const preview=boundPreview({columns:indexes.map(c=>({name:clip(c.dataIndex),label:clip(columnLabel(c))})),
      rows,row_count:rowCount,column_count:columns.length,row_offset:rowOffset},'rows');
    return {...preview,truncated:rowCount>rows.length || columns.length>indexes.length
      || records.some(record=>indexes.some(c=>record.data[c.dataIndex]?.ValueText?.length>96))};
  }

  function firstRecords(store) {
    const count=Math.min(8,store.totalCount), cache=store.data;
    const size=cache?._pageSize;
    if (!Number.isSafeInteger(count) || count<0 || !Number.isSafeInteger(size) || size<1) return null;
    const records=Array.from({length:count},(_,index)=>cache.map?.[Math.floor(index/size)+1]?.value?.[index%size]);
    return records.every((record,index)=>record?.isModel===true && record.data?.$RowIndex===index)?records:null;
  }

  function statisticsSnapshot(base) {
    const store=base.FStatisticsStore;
    const fields=store?.getData().items;
    if (base.FRowCount==null || !visible(base.Items?.lblRowCount?.el?.dom)
      || !Array.isArray(fields) || store.isLoading() || fields.some(r=>!Array.isArray(r.data.Statuses))) return null;
    const indicators=bg.TBGStatViewIndicatorType;
    const stat=(data,key)=>data.Statuses[indicators['svit'+key]]===0
      ? scalar(data[key]) ?? (data.DataType===bg.TBGDataType.dtInteger && data[key]!=null?clip(bg.IntToString(data[key])):null)
      : null;
    return boundPreview({row_count:scalar(base.FRowCount)??clip(bg.IntToString(base.FRowCount)),field_count:fields.length,
      fields:fields.slice(0,12).map(({data})=>({name:clip(data.Name),label:clip(data.DisplayName),min:stat(data,'Min'),
        max:stat(data,'Max'),mean:stat(data,'Mean'),null_count:stat(data,'NullCount'),unique_count:stat(data,'UniqueCount')}))},'fields');
  }

  function qualitySnapshot(base) {
    const store=base.FDataSetQualityStore;
    const items=base.Items;
    if (!calcDispatched || base.FReadyFlag!==true || base.FCalculating!==false
      || !store || store!==items.grdDataSetQuality?.getStore() || store.isLoading?.()
      || base.FColumnsStatsStore?.isLoading?.()) return null;
    const keys={columns:'dsqColCount',rows:'dsqRowCount',full_columns:'dsqFullColumns',
      full_records:'dsqFullRecords',useful_columns:'dsqUsefulColumns',rpv:'dsqIndexRPV'};
    const metrics=Object.fromEntries(Object.entries(keys).map(([field,key])=>[
      field,clip(store.getById(bg.TBGDataSetQuality[key])?.data?.ProgressValue?.Text),
    ]));
    for (const key of Object.keys(metrics)) if (metrics[key]==='Не вычислено') metrics[key]=null;
    return metrics.columns && metrics.rows?metrics:null;
  }

  async function step({stage,arg,handle,expected}) {
    const s=surface();
    const control=(element,onClick,point)=>{
      if (point===null || (point===undefined && !visible(element))) return null;
      if (handle) return element;
      if (expected) {
        if (expected!==element) return false;
        onClick?.();
      }
      return point??true;
    };
    const openDialogs=dialogs();
    if (stage==='add_error') {
      const [modal]=openDialogs;
      if (!s || s.model!==viewsForm || !addAttempted || openDialogs.length!==1
        || !modal.classList.contains('x-message-box') || !modal.textContent.includes('Выбран несовместимый с портом визуализатор'))
        return null;
      const buttons=[...modal.querySelectorAll('[role="button"],button')].filter(e=>visible(e)&&/^(OK|ОК)$/.test(e.textContent.trim()));
      return buttons.length===1?control(buttons[0]):null;
    }
    require(!openDialogs.length,'A Studio dialog is open');
    if (stage==='start') {
      require(s,'Open the prepared scenario or the requested node’s visualizers');
      return s.kind;
    }
    if (stage==='scenario') {
      if (s?.kind!=='views') return null;
      if (arg && (s.model!==viewsForm || s.model.FActiveViewGuid!==arg
        || s.model.FViewDescList?.[arg]!==openedCard)) return null;
      const crumb=task.workflow.navigation_path.at(-1), [element]=crumb?exact(crumb.tid):[];
      const cmp=element&&globalThis.Ext?.getCmp(element.id);
      return cmp?._node?.data?.node===workflow && cmp.el?.dom===element && matches(element,crumb.tid)?control(element):null;
    }
    if (stage==='scenario_return') return s?.kind==='graph'?true:null;
    if (['port','node','visualizers'].includes(stage)) {
      if (s?.kind!=='graph') return null;
      const diagram=s.model.FDiagram, graph=diagram.FmxGraph;
      const natives=diagram.FNodes?.FCollection?.filter(n=>n.FGuid===request.node_id);
      require(natives?.length===1 && (!graphNode || graphNode===natives[0]),'Requested graph node unavailable');
      const node=natives[0];
      if (stage!=='port') {
        require(node===graphNode && node.data===nodeData && node.FCell===nodeCell,'Graph node owner changed');
        if (stage==='visualizers' && expected) {
          await requireActive(s.model,(await port.data.Socket)??null);
          const current=diagram.FNodes.FCollection.filter(n=>n.FGuid===request.node_id);
          require(s.model.FDiagram===diagram && diagram.FmxGraph===graph && graph.container===s.root
            && current.length===1 && current[0]===node && node.data===nodeData && node.FCell===nodeCell
            && node.FPorts.some(list=>list.FCollection.includes(port.native)) && port.native.parent===node
            && port.native.FGuid===port.guid && port.native.data===port.data
            && port.native.FCell===port.cell && port.cell.parent===nodeCell
            && bound(graph.view.getState(port.cell)?.shape?.node,nodeTid+';'+request.output_port,s.root),
          'Graph output changed before opening Visualizers');
        }
        const selected=graph.getSelectionCells(), nodeSelected=selected.length===1 && selected[0]===nodeCell;
        const drawing=graph.view.getState(nodeCell)?.shape?.node;
        if (stage==='visualizers') {
          if (!nodeSelected || !bound(drawing,nodeTid,s.root)) return null;
          const tid=nodeTid+';Visualizers';
          const [element]=s.root.querySelectorAll('[data-tid='+JSON.stringify(tid)+']');
          return bound(element,tid,s.root)?control(element,null,graphPoint(element)):null;
        }
        const point=bound(drawing,nodeTid,s.root)?graphPoint(drawing):null;
        return nodeSelected || point?{point,selected:nodeSelected}:null;
      }
      const drawing=graph.view.getState(node.FCell)?.shape?.node;
      const tid=tag(drawing);
      require(tid?.startsWith(prefix+';Graph;') && s.root.contains(drawing) && matches(drawing,tid,s.root),'Node drawing unavailable');
      const variable=request.output_port.startsWith('Output_Var-');
      const outputTid=tid+';'+request.output_port;
      const sockets=node.FPorts.flatMap(list=>list.FCollection).filter(p=>{
        if (p.parent!==node || p.FCell.parent!==node.FCell || p.FType!==1) return false;
        // A variable port may retain its native identifier during an SVG redraw.
        if (variable && p.FSubType===3 && diagram.TestIdentifier?.GetId(p.FCell)===outputTid) return true;
        return matches(graph.view.getState(p.FCell)?.shape?.node,outputTid,s.root);
      });
      require(sockets.length===1 && guid(sockets[0].FGuid) && (!variable || sockets[0].FSubType===3),
        'Requested output port unavailable');
      const refusal=(refusal,message)=>({refusal,message});
      if (variable)
        return refusal('VISUALIZER_VARIABLE_PORT','Studio hides variable outputs in ViewsForm.');
      if (request.output_port.startsWith('Output_DataTree-'))
        return refusal('VISUALIZER_TREE_PORT','Studio 7.4.2 cannot add this visualizer to a data-tree output. Use Quick Preview (Быстрый просмотр).');
      const candidate=sockets[0], socket=await candidate.data.Socket;
      if (!await active(node.data,socket) || node.FRunning || surface()?.model!==s.model)
        return refusal('VISUALIZER_INACTIVE','The node and output must already be active. Activate them explicitly if appropriate.');
      graphNode=node;
      nodeData=node.data;
      nodeCell=node.FCell;
      nodeTid=tid;
      port={guid:candidate.FGuid,socket,native:candidate,data:candidate.data,cell:candidate.FCell};
      return {guid:port.guid};
    }

    if (s?.kind!=='views' || !port) return null;
    const model=s.model;
    const panel=model.FPortList?.[port.guid];
    if (panel?.Type!==0 || !bound(panel.Panel?.el?.dom,viewTid+';cntPorts;'+port.guid,s.root))
      return null;
    if (viewsForm) require(viewsForm===model && portPanel===panel.Panel,'Output panel changed');
    viewsForm=model;
    portPanel=panel.Panel;
    const inventory=Object.entries(model.FViewDescList??{});
    require(inventory.length<=100 && inventory.every(([id])=>guid(id)),'Visualizer inventory unavailable');
    const cards=inventory.filter(([,d])=>d.PortPanel===portPanel && d.Vendor?.constructor?.name===viewType+'Vendor');
    const view=cards.find(([id])=>id===arg)?.[1];
    if (stage==='views') {
      // The context menu is installed after the native card inventory has finished loading.
      if (!model.FCardsContextMenu || !visible(model.Items?.pnlVendors?.el?.dom)) return null;
      return {all:inventory.map(([id])=>id),matches:cards.map(([id])=>id)};
    }
    if (stage==='vendor') {
      const tid=viewTid+';colVendors_Визуализаторы>Табличное_представление>'+caption.replaceAll(' ','_')+';TreeText';
      const [element]=exact(tid);
      return matches(element,tid,s.root) && s.root.contains(element)?control(element):null;
    }
    if (stage==='add') {
      require(!addAttempted && inventory.length===arg.length && inventory.every(([id])=>arg.includes(id)),
        'Card inventory changed before Add');
      const tree=model.Items?.pnlVendors, selected=tree?.getSelectionModel().getSelection();
      if (selected?.length!==1 || selected[0].data.text!==caption || !selected[0].data.vendor) return null;
      const targets=[...portPanel.el.dom.querySelectorAll('[data-tid]')].filter(e=>cardTid(tag(e),'ViewerAddCard'));
      if (targets.length!==1) return null;
      if (expected) {
        await requireActive(model);
        require(tree.getSelectionModel().getSelection()[0]===selected[0]
          && Object.keys(model.FViewDescList).length===arg.length
          && Object.keys(model.FViewDescList).every(id=>arg.includes(id)),'Visualizer selection changed before Add');
      }
      return control(targets[0],()=>{addAttempted=true;});
    }
    if (stage==='added') {
      const added=inventory.filter(([id])=>!arg.includes(id));
      require(added.length<=1 && arg.every(id=>Object.hasOwn(model.FViewDescList,id)),'Unexpected card inventory after Add');
      if (!added.length) return null;
      require(cards.some(([id])=>id===added[0][0]),'Added card belongs to a different output or vendor');
      return added[0][0];
    }
    require(view,'Requested visualizer card changed');
    if (stage==='card') {
      const element=view.ViewerCard?.FView?.el?.dom;
      if (expected) {
        await requireActive(model);
        require(model.FViewDescList[arg]===view,'Card changed before opening');
      }
      return portPanel.el.dom.contains(element) && cardTid(tag(element),'ViewerCard')
        ?control(element,()=>{openedCard=view;}):null;
    }

    const base=view.BaseView, root=base?.FView?.el?.dom;
    if (model.FActiveViewGuid!==arg || base?.constructor?.name!==viewType || !s.root.contains(root)
      || !cardTid(tag(root),viewType) || !matches(root,tag(root),s.root) || base.FStatus!==4) return null;
    if (stage==='active') {
      if (request.kind==='quality' && (base.FCalculating===true || typeof base.FReadyFlag!=='boolean')) return null;
      return {calculated:base.FReadyFlag===true};
    }
    if (stage==='quality_reset' || (stage==='calculate' && expected)) {
      await requireActive(model);
      require(request.kind==='quality' && model.FActiveViewGuid===arg && model.FViewDescList[arg]===view
        && view===openedCard && view.BaseView===base && base.FView?.el?.dom===root
        && matches(root,tag(root),s.root) && base.FStatus===4,'Quality card changed');
    }
    if (stage==='quality_reset') {
      require(base.FReadyFlag===true && base.FCalculating!==true,'Quality summary changed');
      // Studio hides Calculate after a completed run. Clear the view’s ready flag,
      // as its overview selection handler does, to let the same button calculate again.
      base.SetReadyFlag(false);
      return true;
    }
    if (stage==='calculate') {
      require(!calcDispatched && request.kind==='quality','Quality calculation already dispatched');
      const button=base.Items?.btnCalculateQualityStatistics;
      const wrapper=button?.el?.dom;
      if (base.FCalculating===true || base.FReadyFlag!==false || !wrapper || !root.contains(wrapper)
        || button.getItemId()!=='btnCalculateQualityStatistics' || button.isDisabled()) return null;
      const inner=button.btnEl?.dom, target=inner?.isConnected && wrapper.contains(inner)?inner:wrapper;
      const point=hitPoint(target,hit=>{
        if (!wrapper.contains(hit) || (!target.contains(hit) && !hit.contains(target))) return false;
        const interactive=hit.closest(interactiveSelector);
        return !interactive || interactive===wrapper || interactive===target;
      });
      return control(target,()=>{calcDispatched=true;},point);
    }
    if (request.kind==='quality') {
      const quality=qualitySnapshot(base);
      return quality?{quality}:null;
    }
    if (request.kind==='statistics') {
      const statistics=statisticsSnapshot(base);
      return statistics?{statistics}:null;
    }
    if (stage==='sort') {
      await requireActive(model);
      require(model.FActiveViewGuid===arg && model.FViewDescList[arg]===view,'Table changed before sorting');
    }
    const table=tableState(base);
    if (!table) {
      require(stage!=='sort','Table data changed before sorting');
      return null;
    }
    const sortColumn=request.sort && sortTarget(table.columns,request.sort.column);
    const direction=request.sort?.direction.toUpperCase();
    const order=request.sort && table.store.getSorters().getRange().filter(value=>
      !bg.ext.IsInitialOrderSorter(value) && !bg.ext.IsStubSorterConfig(value));
    const applied=sortColumn && order.length===1 && order[0].getProperty()===sortColumn.getSortParam() && order[0].getDirection()===direction;
    if (stage==='sort_state') {
      if (!sortColumn?.isSortable()) return {found:false};
      return firstRecords(table.store)?{found:true,applied:!!applied}:null;
    }
    if (stage==='sort') {
      require(sortColumn?.isSortable() && !applied,'Table sort target changed');
      sortedRecords=firstRecords(table.store);
      require(sortedRecords,'Table data was not ready before sorting');
      bg.ext.grid.column.Sort(sortColumn,direction,false);
      return true;
    }
    if (request.sort && !applied) return null;
    const preview=tableSnapshot(table,sortColumn);
    return preview?{table:preview}:null;
  }

  function cardTid(tid,name) {
    const base=viewTid+';'+name;
    return tid?.startsWith(base) && /^(?:-[0-9]+)?$/.test(tid.slice(base.length));
  }
  async function active(node,socket) {
    const [nodeStatus,portStatus]=await Promise.all([node.Status,socket?.Status]);
    return nodeStatus===4 && portStatus===3;
  }
  function columnLabel(column) {
    return (column.el?.dom?.textContent??column.text??'').trim();
  }
  function sortTarget(columns,field) {
    const names=columns.filter(column=>column.dataIndex===field);
    const matches=names.length?names:columns.filter(column=>columnLabel(column)===field);
    return matches.length===1?matches[0]:null;
  }
  return {step};
}
