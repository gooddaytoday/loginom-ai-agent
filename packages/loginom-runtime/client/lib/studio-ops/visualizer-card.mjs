import {previewWireSize,USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';

const actionKey = 'visualizer.card';
const columnUnavailableCode = 'VISUALIZER_COLUMN_UNAVAILABLE';
const qualityUnavailableCode = 'VISUALIZER_QUALITY_UNAVAILABLE';
const tableUnavailableCode = 'VISUALIZER_TABLE_UNAVAILABLE';
const pageOutOfRangeCode = 'VISUALIZER_PAGE_OUT_OF_RANGE';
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
    description:'Open or add a Table, Statistics or Data Quality card on an active prepared Studio node output. Use its graph port suffix, e.g. Output_Data-0. Pass view_guid to select an existing card. Table accepts sort and a 1-based page (default 1). Data Quality runs Calculate. Set return_to_scenario to return to the prepared scenario after reading. Inspect the original operation_id if the outcome is uncertain.',
    inputSchema:shape({operation_id:id,...identity,view_guid:guid,sort,
      page:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER,default:1},
      return_to_scenario:{type:'boolean',default:false}},['operation_id',...Object.keys(identity)]),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },
  action:{action_key:actionKey, revision:'1', capability:actionKey, timeout_ms:60_000,
    output_schema:shape({...identity,port_guid:guid,view_guid:guid,created:{type:'boolean'},table,sort,statistics,quality,
      returned_to_scenario:{const:true}},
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
    if (request.page!==undefined && request.kind!=='table') throw Error('Paging requires a Table');
    const {operation_id,...parameters}=request;
    const {origin,pathname}=new URL(loginomUrl);
    const checkpoint={source:source.operation_id, sessionId:metadata.sessionId, account:state.loginom_account,
      origin,pathname,build:state.target.loginom_build, workflow:state.workflow_ref};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters,actionKey}};
  },
  browserCode:task=>`(${runVisualizer.toString()})(page,${JSON.stringify(task)},${visualizerSession.toString()},${JSON.stringify(columnUnavailableCode)},${JSON.stringify(qualityUnavailableCode)},${JSON.stringify(tableUnavailableCode)},${JSON.stringify(pageOutOfRangeCode)})`,
  validateReceipt({parameters},outcome) {
    if (outcome.status!=='SUCCEEDED' && outcome.status!=='FAILED') return;
    const {output}=outcome;
    const sortFailed=Object.hasOwn(output,'sort_error'), qualityFailed=Object.hasOwn(output,'quality_error');
    const tableFailed=Object.hasOwn(output,'table_error');
    const failures=Number(sortFailed)+Number(qualityFailed)+Number(tableFailed);
    const guidPattern=/^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/;
    if (Object.keys(identity).some(key=>output[key]!==parameters[key])
      || typeof output.port_guid!=='string' || !guidPattern.test(output.port_guid)
      || typeof output.view_guid!=='string' || !guidPattern.test(output.view_guid)
      || (parameters.view_guid!==undefined && (output.view_guid!==parameters.view_guid || output.created))
      || (output.returned_to_scenario===true)!==(parameters.return_to_scenario===true)
      || previewWireSize(outcome)+Buffer.byteLength(JSON.stringify(outcome))+1000>USER_PREVIEW_WIRE_BUDGET)
      throw Error('Visualizer receipt differs from the admitted request');
    if (outcome.status==='SUCCEEDED') {
      if (failures!==0 || outcome.phase!=='verified'
        || ['table','statistics','quality'].some(key=>Object.hasOwn(output,key)!==(key===parameters.kind))
        || output.sort?.column!==parameters.sort?.column || output.sort?.direction!==parameters.sort?.direction)
        throw Error('Visualizer receipt differs from the admitted request');
      return;
    }
    const failureDetail=output.sort_error ?? output.quality_error ?? output.table_error;
    const allowedCodes=sortFailed?[columnUnavailableCode]:qualityFailed?[qualityUnavailableCode]:[tableUnavailableCode,pageOutOfRangeCode];
    const phase=output.created?'card_created':'snapshot_unavailable';
    if (failures!==1 || !outcome.cleanup_complete || !outcome.effect_possible
      || outcome.phase!==phase || (!output.created && !(tableFailed && parameters.sort))
      || (sortFailed && !parameters.sort) || (qualityFailed && parameters.kind!=='quality')
      || (tableFailed && parameters.kind!=='table')
      || ['table','statistics','quality','sort'].some(key=>Object.hasOwn(output,key))
      || !allowedCodes.includes(failureDetail?.code)
      || outcome.error?.code!==failureDetail.code || outcome.error?.message!==failureDetail.message)
      throw Error('Visualizer receipt differs from the admitted request');
  },
  uncertainCode:'VISUALIZER_UNCONFIRMED',
  inspectInstruction:'Inspect the original operation and the node’s visualizer cards before making another change.',
};

async function runVisualizer(page,task,createSession,columnUnavailableCode,qualityUnavailableCode,tableUnavailableCode,pageOutOfRangeCode) {
  const {parameters}=task;
  const {sort,page:requestedPage=1,return_to_scenario:returnToScenario,...card}=parameters;
  let session, effect=false, created=false, cardOpened=false, viewGuid, portGuid, stageName='start';
  let deadline=task.deadline, failure='verification_failed', returning=false, returned=false;
  const receipt=(status,error=null,snapshot={})=>({
    status, action_key:task.actionKey, action_revision:'1', operation_id:task.operationId,
    phase:status==='SUCCEEDED'?'verified':
      status==='FAILED'?(created?'card_created':'snapshot_unavailable'):
      status==='AMBIGUOUS'?'unverified':'preconditions',
    effect_possible:effect,cleanup_complete:status!=='AMBIGUOUS',error,trace:[],
    output:(status==='SUCCEEDED' || status==='FAILED')?{...card,port_guid:portGuid,view_guid:viewGuid,created,...snapshot,
      ...(returnToScenario && returned?{returned_to_scenario:true}:{}),
      ...(status==='SUCCEEDED' && sort?{sort}:{})}:{},
  });
  const remaining=()=>{
    const ms=deadline-Date.now();
    if (ms<=0) {
      failure='timeout';
      throw Error(failure);
    }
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
    // mxGraph can redraw Visualizers between capture and validation.
    const attempts=stage==='visualizers'?2:1;
    for (let attempt=0;attempt<attempts;attempt++) {
      await wait(stage,arg);
      const control=await session.evaluateHandle((s,input)=>s.step(input),{stage,arg,handle:true});
      try {
        const element=control.asElement();
        if (element && !atPoint) await element[method]({trial:true,timeout:remaining()});
        const current=element && await session.evaluate((s,input)=>s.step(input),{stage,arg,expected:element});
        if (!current) continue;
        const timeout=remaining();
        effect ||= mutates;
        if (atPoint) await page.mouse.click(current.x,current.y);
        else await element[method]({timeout});
        return;
      } finally { await control.dispose(); }
    }
    failure='control_changed';
    throw Error(failure);
  };
  const returnToGraph=async()=>{
    returning=true;
    deadline=task.deadline;
    if (!await read('scenario_return')) {
      await gesture('scenario',viewGuid);
      await wait('scenario_return');
    }
    returned=true;
  };
  const rejectPage=async pageCount=>{
    const error={code:pageOutOfRangeCode,message:`Page ${requestedPage} is outside the Table's range (1–${pageCount}).`};
    await returnToGraph();
    return effect?receipt('FAILED',error,{table_error:error}):receipt('NOT_APPLIED',error);
  };
  try {
    session=await page.evaluateHandle(createSession,task);
    const surface=await read('start');
    if (surface==='views') await gesture('scenario');
    const port=await wait('port');
    if (port.refusal) return receipt('NOT_APPLIED',{code:port.refusal,message:port.message});
    portGuid=port.guid;
    let selection=await wait('node',true);
    if (selection.hover) {
      remaining();
      await page.mouse.move(selection.point.x,selection.point.y);
      selection=await wait('node');
    }
    if (selection.point) {
      remaining();
      await page.mouse.click(selection.point.x,selection.point.y);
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
    // Reserve time within the original deadline for a verified return to the scenario.
    if (parameters.kind!=='statistics' || returnToScenario) deadline-=4000;
    await gesture('card',viewGuid,{method:'dblclick'});
    cardOpened=true;
    const initial=await wait('active',viewGuid);
    let paging=parameters.kind==='table'?await wait('page_state',viewGuid):null;
    if (paging && requestedPage>paging.pageCount) return await rejectPage(paging.pageCount);
    if (sort) {
      const sorting=await wait('sort_state',viewGuid);
      if (!sorting.found) {
        const error={code:columnUnavailableCode,message:'Use the exact Table field name or a unique column label.'};
        if (returnToScenario) await returnToGraph();
        return created?receipt('FAILED',error,{sort_error:error}):receipt('NOT_APPLIED',error);
      }
      if (!sorting.applied) {
        effect=true;
        await read('sort',viewGuid);
        await wait('sort_snapshot',viewGuid);
        paging=await wait('page_state',viewGuid);
        if (requestedPage>paging.pageCount) return await rejectPage(paging.pageCount);
      }
    }
    if (parameters.kind==='quality') {
      if (initial.calculated) await read('quality_reset',viewGuid);
      await gesture('calculate',viewGuid,{atPoint:true});
    }
    if (paging && paging.pageIndex!==requestedPage-1) await read('page',viewGuid);
    const snapshot=await wait('snapshot',viewGuid);
    effect ||= parameters.kind==='quality';
    if (returnToScenario) await returnToGraph();
    return receipt('SUCCEEDED',null,snapshot);
  } catch {
    const failedStage=stageName==='sort_snapshot'?'snapshot':stageName;
    let diagnosticMessage;
    const qualityOpened=cardOpened && parameters.kind==='quality';
    const tableOpened=cardOpened && parameters.kind==='table';
    if (!returning && (qualityOpened || tableOpened)) {
      deadline=task.deadline;
      const {reason,card:details}=(await session.evaluate(s=>s.diagnostics).catch(()=>null))??{};
      diagnosticMessage=[`stage=${failedStage}`,`reason=${reason??failure}`,
        ...Object.entries(details??{}).map(([key,value])=>`${key}=${value}`)].join(' ');
      try {
        await returnToGraph();
        const error={code:qualityOpened?qualityUnavailableCode:tableUnavailableCode,message:diagnosticMessage};
        if (qualityOpened) return created?receipt('FAILED',error,{quality_error:error}):receipt('NOT_APPLIED',error);
        // A confirmed card can be retained when its preview fails. A thrown
        // sort dispatch still has an unknown outcome and needs inspection.
        if (failedStage!=='sort') return effect?receipt('FAILED',error,{table_error:error}):receipt('NOT_APPLIED',error);
      } catch {}
    }
    // A native incompatibility message is the only modal this operation owns.
    // Unknown dialogs and unconfirmed card creation retain the original receipt.
    if (session && effect && Date.now()<task.deadline) {
      try {
        if (await read('add_error')) await gesture('add_error');
      } catch {}
    }
    const uncertain=effect || qualityOpened || (returning && !returned);
    const {reason,selected=false,visCount=0,visPoint=false}=(!uncertain && session
      ? await session.evaluate(s=>s.diagnostics).catch(()=>null):null)??{};
    return receipt(uncertain?'AMBIGUOUS':'NOT_APPLIED',{code:uncertain?'VISUALIZER_UNCONFIRMED':'VISUALIZER_PREFLIGHT',
      message:diagnosticMessage??(uncertain?('Studio visualizer step '+failedStage+' was unconfirmed. Inspect the original operation before another change.')
        :('Could not verify Studio visualizer step '+failedStage
          +`. reason=${reason??failure} selected=${selected} vis_count=${visCount} vis_point=${visPoint}.`))});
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
  const diagnostics={reason:null,selected:false,visCount:0,visPoint:false};
  const flag=value=>value===undefined?'unset':!!value;
  const nonnegative=value=>Number.isSafeInteger(value) && value>=0?value:null;
  const unready=reason=>{
    diagnostics.reason=reason;
    return null;
  };
  const require=(ok,reason)=>{
    if (!ok) {
      diagnostics.reason=reason;
      throw Error(reason);
    }
  };
  function hitPoint(element,accepts,ys=[0.5,0.25,0.75]) {
    if (!element?.isConnected || getComputedStyle(element).visibility==='hidden') return null;
    const box=element.getBoundingClientRect();
    if (box.width<=0 || box.height<=0) return null;
    for (const dy of ys) for (const dx of [0.5,0.25,0.75]) {
      const x=box.x+box.width*dx, y=box.y+box.height*dy;
      if (x<0 || y<0 || x>=innerWidth || y>=innerHeight) continue;
      const hit=document.elementFromPoint(x,y);
      if (hit && accepts(hit,x,y)) return {x,y};
    }
    return null;
  }
  const interactiveSelector='button,a,input,select,textarea,[role="button"],[role="menuitem"]';
  const graphPoint=(element,ys)=>hitPoint(element,hit=>{
    const interactive=hit.closest(interactiveSelector);
    return element.contains(hit) && hit.closest('[data-tid]')===element && (!interactive || interactive===element);
  },ys);
  let graphBinding, graphNode, nodeData, nodeCell, nodeTid, port, viewsForm, portPanel, openedCard;
  let addAttempted=false, calcDispatched=false, recalculating=false, sortBefore, pageBefore, lastQuality;

  function surface() {
    const conn=main?.FMapTree?.FServerConnection, controller=tab?.Controller;
    require(Date.now()<task.deadline,'timeout');
    require(location.origin===task.origin && location.pathname===task.pathname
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
      && workflow,'owner_changed');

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
            'owner_changed');
          const root=model.FView?.el?.dom;
          return matches(root,viewTid)?{kind:'views',model,root}:null;
        }
      }
    }
    return null;
  }

  async function requireActive(model,socket=port.socket) {
    require(await active(nodeData,socket) && !graphNode.FRunning,'port_changed');
    require(surface()?.model===model,'owner_changed');
    require(!dialogs().length,'dialog_open');
  }

  const component=element=>{
    const cmp=element?.id && globalThis.Ext?.getCmp?.(element.id);
    return cmp?.el?.dom===element?cmp:null;
  };
  function qualityComponent(base,root,name) {
    const item=base.Items?.[name];
    if (item?.el?.dom && root.contains(item.el.dom)) return item;
    const elements=root.querySelectorAll('[data-tid$=";'+name+'"]');
    return elements.length===1?component(elements[0]):null;
  }
  const masked=()=>[...document.querySelectorAll('.x-mask-msg,.bg-mask-message')].some(visible);

  function tableState(base,root) {
    const grids=['grdData;grd;tbl','grdData;grd-1;tbl'].map(suffix=>
      [...root.querySelectorAll('[data-tid='+JSON.stringify(tag(root)+';'+suffix)+']')]);
    const hasNativeGrids=grids.some(elements=>elements.length);
    const [locked,normal]=grids.map(elements=>elements.length===1 && visible(elements[0])?component(elements[0]):null);
    const grid=base.Items?.grdData;
    const store=base.FBrowseViewDataSourceController?.FDataStore;
    const proxy=base.FBrowseViewDataProxyController;
    const columns=(hasNativeGrids?normal:grid?.normalGrid)?.headerCt?.getGridColumns?.();
    const names=base.FBrowseViewColumnsController?.FColumnNames;
    const loading=store?.isLoading?.();
    Object.assign(diagnostics.card,{has_grid:hasNativeGrids || !!grid,has_store:!!store,loading:flag(loading),
      view_invalid:flag(proxy?.FViewDataInvalid),req_prepare:flag(proxy?.FRequiredPrepareViewData),
      total_count:nonnegative(store?.totalCount),row_count:nonnegative(proxy?.FTotalRowCount)});
    if (sortBefore?.store===store && (loading || proxy?.FRequiredPrepareViewData || proxy?.FViewDataInvalid))
      sortBefore.refreshing=true;
    if (store?.$className!=='Ext.data.BufferedStore'
      || (hasNativeGrids?locked?.getStore?.()!==store || normal?.getStore?.()!==store:grid?.getStore?.()!==store))
      return unready('grid_store_binding');
    if (masked()) return unready('table_masked');
    if (loading || proxy?.FRequiredPrepareViewData!==false || proxy.FViewDataInvalid!==false)
      return unready('table_pending');
    if (!Array.isArray(names) || columns?.length!==names.length || columns.some((c,i)=>c.dataIndex!==names[i]))
      return unready('table_columns');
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
    const records=firstRecords(state);
    if (!records) return unready('rows_unavailable');
    // Page-relative indexes can also match the previous page while its rows are still cached.
    if (pageBefore?.store===store && records.length && records.every((record,index)=>record===pageBefore.records[index])
      && !(Number.isSafeInteger(pageBefore.loadCount) && store.loadCount>pageBefore.loadCount)) return unready('page_refresh');
    if (sortBefore) {
      if (store!==sortBefore.store) return unready('store_changed');
      const loaded=Number.isSafeInteger(sortBefore.loadCount) && store.loadCount>sortBefore.loadCount;
      const refreshed=loaded || sortBefore.refreshing || records.some((record,index)=>record!==sortBefore.records[index]
        || record.data[sortColumn.dataIndex]?.ValueText!==sortBefore.values[index]);
      if (!refreshed) return unready('sort_refresh');
    }
    const rowCount=proxy.FTotalRowCount, rowOffset=proxy.FPageIndex*proxy.FPageSize;
    if (![rowCount,rowOffset,store.totalCount].every(n=>Number.isSafeInteger(n)&&n>=0)
      || store.totalCount!==Math.min(proxy.FPageSize,Math.max(0,rowCount-rowOffset))) return unready('row_count');
    const rows=records.map(record=>indexes.map(column=>clip(record.data[column.dataIndex]?.ValueText)));
    const preview=boundPreview({columns:indexes.map(c=>({name:clip(c.dataIndex),label:clip(columnLabel(c))})),
      rows,row_count:rowCount,column_count:columns.length,row_offset:rowOffset},'rows');
    return {...preview,truncated:rowCount>rows.length || columns.length>indexes.length
      || records.some(record=>indexes.some(c=>record.data[c.dataIndex]?.ValueText?.length>96))};
  }

  function firstRecords({store,proxy}) {
    const count=Math.min(8,store.totalCount), cache=store.data;
    const offset=proxy.FPageIndex*proxy.FPageSize;
    const size=cache?._pageSize;
    if (nonnegative(count)===null || nonnegative(offset)===null) return null;
    const records=Array.from({length:count},(_,index)=>{
      const page=Number.isSafeInteger(size) && size>0?cache.map?.[String(Math.floor(index/size)+1)]?.value:null;
      return page?.[index%size]??store.getAt?.(index);
    });
    const firstIndex=records[0]?.data?.$RowIndex===0?0:offset;
    const complete=records.every((record,index)=>record?.isModel===true && record.data?.$RowIndex===firstIndex+index);
    diagnostics.card.has_records=complete && records.length>0;
    return complete?records:null;
  }

  function statisticsSnapshot(base,root) {
    const store=base.FStatisticsStore;
    const fields=store?.getData()?.items;
    if (base.FRowCount==null || !visible(base.Items?.lblRowCount?.el?.dom)
      || !Array.isArray(fields) || store.isLoading() || fields.some(r=>!Array.isArray(r.data.Statuses))) return null;
    const indicators=bg.TBGStatViewIndicatorType??{};
    const stat=(data,key)=>data.Statuses[indicators['svit'+key]]===0
      ? scalar(data[key]) ?? (data.DataType===bg.TBGDataType.dtInteger && data[key]!=null?clip(bg.IntToString(data[key])):null)
      : null;
    const uniqueKeys=['UniqueCount','DistinctCount','Uniques','UniqueValuesCount'];
    const sources=uniqueKeys.map(key=>({key,index:indicators['svit'+key]}));
    const parseCount=value=>{
      if (typeof value==='number') return nonnegative(value);
      if (typeof value==='bigint') return value>=0n?clip(String(value)):null;
      const formatted=typeof value==='string'?value.trim():'';
      if (!/^(?:\d+|\d{1,3}(?:[ \u00a0\u202f\u2009]\d{3})+)$/.test(formatted)) return null;
      const digits=formatted.replace(/\s/g,'');
      return nonnegative(Number(digits))??clip(digits);
    };
    const grid=base.Items?.grdStatisticsInColumns;
    const headers=grid?.getVisibleColumnManager?.()?.getColumns?.()??grid?.headerCt?.getGridColumns?.()??[];
    const uniqueColumns=headers.filter(column=>visible(column.el?.dom) && root.contains(column.el.dom)
      && (uniqueKeys.some(key=>column.dataIndex===key || column.dataIndex==='svit'+key)
        || /^(?:уникальные значения|(?:количество |кол-во )?уникальных значений|unique (?:values|count)|distinct count)$/i
          .test(columnLabel(column))));
    const uniqueColumn=uniqueColumns.length===1?uniqueColumns[0]:null;
    const uniqueCount=record=>{
      const {data}=record;
      const statuses=sources.map(({index})=>data.Statuses[index]).filter(status=>status!=null);
      if (statuses.length && !statuses.includes(0)) return null;
      for (const {key,index} of sources) {
        const status=data.Statuses[index];
        if (status!=null && status!==0) continue;
        const value=parseCount(data[key])??(status===0?parseCount(data.Strings?.[index]):null);
        if (value!==null) return value;
      }
      if (!uniqueColumn || !visible(grid.el?.dom) || !root.contains(grid.el.dom)) return null;
      const gridStore=grid.getStore?.();
      const row=gridStore===store?record:gridStore?.getData?.()?.items?.find(item=>item.data?.Statistics===record);
      if (!row) return null;
      const cell=grid.getView?.()?.getCell?.(row,uniqueColumn,true)
        ??grid.normalGrid?.getView?.()?.getCell?.(row,uniqueColumn,true);
      const element=cell?.dom??cell;
      return visible(element) && grid.el.dom.contains(element)?parseCount(element.textContent):null;
    };
    return boundPreview({row_count:scalar(base.FRowCount)??clip(bg.IntToString(base.FRowCount)),field_count:fields.length,
      fields:fields.slice(0,12).map(record=>{
        const {data}=record;
        return {name:clip(data.Name),label:clip(data.DisplayName),min:stat(data,'Min'),max:stat(data,'Max'),
          mean:stat(data,'Mean'),null_count:stat(data,'NullCount'),unique_count:uniqueCount(record)};
      })},'fields');
  }

  function qualitySnapshot(base,store) {
    if (base.FCalculating) return unready('calculating');
    if (!calcDispatched || base.FReadyFlag===false || (recalculating && base.FReadyFlag!==true))
      return unready('calculation_pending');
    if (!store || store.isLoading?.() || store.updating>0) return unready('quality_store');
    const keys={columns:'dsqColCount',rows:'dsqRowCount',full_columns:'dsqFullColumns',
      full_records:'dsqFullRecords',useful_columns:'dsqUsefulColumns',rpv:'dsqIndexRPV'};
    const entries=Object.entries(keys), items=store.getData?.()?.items??[];
    const enums=entries.map(([,key])=>bg.TBGDataSetQuality?.[key]);
    const identities=items.map(({data})=>{
      const value=data?.ParamId??data?.Metric??data?.Type??data?.Id??data?.ID;
      return value==null?-1:entries.findIndex(([,key],index)=>value===key || String(value)===String(enums[index]??key));
    });
    const nativeOrder=items.length===entries.length && identities.every((identity,index)=>identity===-1 || identity===index);
    const metrics=Object.fromEntries(entries.map(([field],index)=>{
      const key=enums[index];
      const byId=key==null?null:store.getById?.(key);
      const position=identities.indexOf(index);
      const byIdIdentity=identities[items.indexOf(byId)]??-1;
      const data=((position>=0 && position===identities.lastIndexOf(index)?items[position]:null)
        ??(byIdIdentity===-1 || byIdIdentity===index?byId:null)
        ??(nativeOrder?items[index]:null))?.data;
      const progress=data?.ProgressValue;
      const value=scalar(progress?.Text??(typeof progress==='string'?progress:null)??data?.ValueText??data?.DisplayValue);
      return [field,typeof value==='string' && (!value.trim() || value.trim()==='Не вычислено')?null:value];
    }));
    diagnostics.card.metric_count=Object.values(metrics).filter(value=>value!==null).length;
    return diagnostics.card.metric_count===entries.length?metrics:unready('metrics_pending');
  }

  async function step({stage,arg,handle,expected}) {
    const previousQuality=lastQuality;
    lastQuality=null;
    diagnostics.reason=null;
    if (request.kind==='table') diagnostics.card={has_grid:false,has_store:false,loading:'unset',
      view_invalid:'unset',req_prepare:'unset',applied:false,sorter_count:0,total_count:null,row_count:null,has_records:false};
    if (request.kind==='quality') diagnostics.card={has_btn:false,has_store:false,ready_flag:'unset',calculating:false,metric_count:0};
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
    require(!openDialogs.length,'dialog_open');
    if (stage==='start') {
      require(s,'owner_changed');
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
    if (stage==='scenario_return') return s?.kind==='graph' && !masked()?true:null;
    if (['port','node','visualizers'].includes(stage)) {
      if (s?.kind!=='graph') return null;
      const diagram=s.model.FDiagram, graph=diagram.FmxGraph;
      const natives=diagram.FNodes?.FCollection?.filter(n=>n.FGuid===request.node_id);
      require(natives?.length===1 && (!graphNode || graphNode===natives[0]),'owner_changed');
      const node=natives[0];
      if (stage!=='port') {
        require(s.model===graphBinding.model && diagram===graphBinding.diagram && graph===graphBinding.graph
          && s.root===graphBinding.root && node===graphNode && node.data===nodeData && node.FCell===nodeCell,'owner_changed');
        if (stage==='visualizers' && expected) {
          await requireActive(s.model,(await port.data.Socket)??null);
          const current=diagram.FNodes.FCollection.filter(n=>n.FGuid===request.node_id);
          const outputDrawing=graph.view.getState(port.cell)?.shape?.node;
          require(s.model.FDiagram===diagram && diagram.FmxGraph===graph && graph.container===s.root
            && current.length===1 && current[0]===node && node.data===nodeData && node.FCell===nodeCell,'owner_changed');
          require(node.FPorts.some(list=>list.FCollection.includes(port.native)) && port.native.parent===node
            && port.native.FGuid===port.guid && port.native.data===port.data
            && port.native.FCell===port.cell && port.cell.parent===nodeCell
            && (outputDrawing?.isConnected && s.root.contains(outputDrawing)
              || diagram.TestIdentifier?.GetId(port.cell)===nodeTid+';'+request.output_port),
          'port_changed');
        }
        const selected=graph.getSelectionCells(), nodeSelected=selected.length===1 && selected[0]===nodeCell;
        const drawing=graph.view.getState(nodeCell)?.shape?.node;
        const tagged=[...s.root.querySelectorAll('[data-tid]')];
        const drawingBound=drawing?.isConnected && tag(drawing)===nodeTid && s.root.contains(drawing)
          && tagged.filter(e=>tag(e)===nodeTid).length===1;
        const tid=nodeTid+';Visualizers';
        const controls=tagged.filter(e=>tag(e)===tid);
        const [element]=controls;
        const overlayCell=(hit,x,y)=>{
          const owner=hit.closest('[data-tid]');
          if (hit===s.root || !s.root.contains(hit) || (owner && owner!==s.root && owner!==drawing)
            || hit.closest(interactiveSelector)) return null;
          const box=s.root.getBoundingClientRect();
          return graph.getCellAt?.(x-box.x+s.root.scrollLeft,y-box.y+s.root.scrollTop)??null;
        };
        const launchPoint=drawingBound && nodeSelected && controls.length===1?(graphPoint(element)??hitPoint(element,(hit,x,y)=>{
          const cell=overlayCell(hit,x,y);
          return cell?.parent===nodeCell && diagram.TestIdentifier?.GetId(cell)===tid;
        })):null;
        diagnostics.selected=nodeSelected;
        diagnostics.visCount=controls.length;
        diagnostics.visPoint=!!launchPoint;
        if (controls.length>1) diagnostics.reason='control_changed';
        else if (nodeSelected && controls.length===1 && !launchPoint) diagnostics.reason='hit_test';
        if (stage==='visualizers') return control(element,null,launchPoint);
        if (launchPoint) return {point:null};
        if (!drawingBound) return null;
        const ys=[0.25,0.35,0.5,0.75];
        const point=graphPoint(drawing,ys);
        if (point) return {point};
        const hover=arg && nodeSelected && hitPoint(drawing,(hit,x,y)=>overlayCell(hit,x,y)===nodeCell,ys);
        return hover?{point:hover,hover:true}:null;
      }
      const drawing=graph.view.getState(node.FCell)?.shape?.node;
      const tid=tag(drawing);
      const tagged=[...s.root.querySelectorAll('[data-tid]')];
      require(tid?.startsWith(prefix+';Graph;') && visible(drawing) && s.root.contains(drawing)
        && tagged.filter(e=>tag(e)===tid).length===1,'owner_changed');
      const variable=request.output_port.startsWith('Output_Var-');
      const outputTid=tid+';'+request.output_port;
      const targets=tagged.filter(e=>tag(e)===outputTid);
      const sockets=node.FPorts.flatMap(list=>list.FCollection).filter(p=>{
        if (p.parent!==node || p.FCell.parent!==node.FCell || p.FType!==1) return false;
        if (variable && p.FSubType===3 && diagram.TestIdentifier?.GetId(p.FCell)===outputTid) return true;
        const shape=graph.view.getState(p.FCell)?.shape?.node;
        return visible(shape) && s.root.contains(shape) && (targets.length===1 && targets[0]===shape
          || targets.length===0 && !tag(shape) && diagram.TestIdentifier?.GetId(p.FCell)===outputTid);
      });
      require(sockets.length===1 && guid(sockets[0].FGuid) && (!variable || sockets[0].FSubType===3),
        'port_changed');
      const refusal=(refusal,message)=>({refusal,message});
      if (variable)
        return refusal('VISUALIZER_VARIABLE_PORT','Studio hides variable outputs in ViewsForm.');
      if (request.output_port.startsWith('Output_DataTree-'))
        return refusal('VISUALIZER_TREE_PORT','Studio 7.4.2 cannot add this visualizer to a data-tree output. Use Quick Preview (Быстрый просмотр).');
      const candidate=sockets[0], socket=await candidate.data.Socket;
      if (!await active(node.data,socket) || node.FRunning || surface()?.model!==s.model)
        return refusal('VISUALIZER_INACTIVE','The node and output must already be active. Activate them explicitly if appropriate.');
      graphBinding={model:s.model,diagram,graph,root:s.root};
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
    if (viewsForm) require(viewsForm===model && portPanel===panel.Panel,'port_changed');
    viewsForm=model;
    portPanel=panel.Panel;
    const inventory=Object.entries(model.FViewDescList??{});
    require(inventory.length<=100 && inventory.every(([id])=>guid(id)),'inventory_changed');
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
        'inventory_changed');
      const tree=model.Items?.pnlVendors, selected=tree?.getSelectionModel().getSelection();
      if (selected?.length!==1 || selected[0].data.text!==caption || !selected[0].data.vendor) return null;
      const targets=[...portPanel.el.dom.querySelectorAll('[data-tid]')].filter(e=>cardTid(tag(e),'ViewerAddCard'));
      if (targets.length!==1) return null;
      if (expected) {
        await requireActive(model);
        require(tree.getSelectionModel().getSelection()[0]===selected[0]
          && Object.keys(model.FViewDescList).length===arg.length
          && Object.keys(model.FViewDescList).every(id=>arg.includes(id)),'inventory_changed');
      }
      return control(targets[0],()=>{addAttempted=true;});
    }
    if (stage==='added') {
      const added=inventory.filter(([id])=>!arg.includes(id));
      require(added.length<=1 && arg.every(id=>Object.hasOwn(model.FViewDescList,id)),'inventory_changed');
      if (!added.length) return null;
      require(cards.some(([id])=>id===added[0][0]),'inventory_changed');
      return added[0][0];
    }
    require(view,'card_changed');
    if (stage==='card') {
      const element=view.ViewerCard?.FView?.el?.dom;
      if (expected) {
        await requireActive(model);
        require(model.FViewDescList[arg]===view,'card_changed');
      }
      return portPanel.el.dom.contains(element) && cardTid(tag(element),'ViewerCard')
        ?control(element,()=>{openedCard=view;}):null;
    }

    const base=view.BaseView, root=base?.FView?.el?.dom;
    if (model.FActiveViewGuid!==arg || base?.constructor?.name!==viewType || !s.root.contains(root)
      || !cardTid(tag(root),viewType) || !matches(root,tag(root),s.root) || base.FStatus!==4) return unready('card_not_ready');
    let qualityButton, qualityStore;
    if (request.kind==='quality') {
      qualityButton=qualityComponent(base,root,'btnCalculateQualityStatistics');
      const grid=qualityComponent(base,root,'grdDataSetQuality')??base.Items?.grdDataSetQuality;
      const gridStore=grid?.getStore?.();
      qualityStore=base.FDataSetQualityStore??gridStore;
      if (gridStore && gridStore!==qualityStore) qualityStore=null;
      Object.assign(diagnostics.card,{has_btn:!!qualityButton,has_store:!!qualityStore,
        ready_flag:flag(base.FReadyFlag),calculating:!!base.FCalculating});
    }
    if (stage==='active') {
      if (request.kind==='quality' && base.FCalculating) return unready('calculating');
      return {calculated:base.FReadyFlag===true};
    }
    if (stage==='quality_reset' || (stage==='calculate' && expected)) {
      await requireActive(model);
      require(request.kind==='quality' && model.FActiveViewGuid===arg && model.FViewDescList[arg]===view
        && view===openedCard && view.BaseView===base && base.FView?.el?.dom===root
        && matches(root,tag(root),s.root) && base.FStatus===4,'card_changed');
    }
    if (stage==='quality_reset') {
      require(base.FReadyFlag===true && !base.FCalculating,'quality_changed');
      // Studio hides Calculate after a completed run. Clear the view’s ready flag,
      // as its overview selection handler does, to let the same button calculate again.
      base.SetReadyFlag(false);
      recalculating=true;
      return true;
    }
    if (stage==='calculate') {
      require(!calcDispatched && request.kind==='quality','quality_changed');
      const button=qualityButton;
      const wrapper=button?.el?.dom;
      if (base.FCalculating || base.FReadyFlag) return unready('calculation_pending');
      if (!visible(wrapper) || button.isDisabled?.() || button.disabled===true
        || (button.getItemId?.()!=='btnCalculateQualityStatistics'
          && !tag(wrapper)?.endsWith(';btnCalculateQualityStatistics'))) return unready('button_unavailable');
      const inner=button.btnEl?.dom, target=inner?.isConnected && wrapper.contains(inner)?inner:wrapper;
      const accepts=hit=>{
        if (!wrapper.contains(hit) || (!target.contains(hit) && !hit.contains(target))) return false;
        const interactive=hit.closest(interactiveSelector);
        return !interactive || interactive===wrapper || interactive===target;
      };
      const point=(target===wrapper?hitPoint(wrapper,hit=>hit!==wrapper && accepts(hit)):null)
        ??hitPoint(target,accepts);
      return point?control(target,()=>{calcDispatched=true;},point):unready('button_occluded');
    }
    if (request.kind==='quality') {
      const quality=qualitySnapshot(base,qualityStore);
      const signature=quality && JSON.stringify(quality);
      const stable=signature && previousQuality?.store===qualityStore && previousQuality.signature===signature;
      lastQuality=quality?{store:qualityStore,signature}:null;
      return stable?{quality}:quality?unready('metrics_settling'):null;
    }
    if (request.kind==='statistics') {
      const statistics=statisticsSnapshot(base,root);
      return statistics?{statistics}:null;
    }
    if (stage==='sort' || stage==='page') {
      await requireActive(model);
      require(model.FActiveViewGuid===arg && model.FViewDescList[arg]===openedCard && openedCard===view
        && view.BaseView===base && matches(root,tag(root),s.root),'card_changed');
    }
    const table=tableState(base,root);
    if (!table) {
      require(stage!=='sort' && stage!=='page','table_changed');
      return null;
    }
    const requestedIndex=(request.page??1)-1;
    if (stage==='page_state' || stage==='page') {
      const {proxy}=table;
      const pageIndex=nonnegative(proxy.FPageIndex), pageSize=nonnegative(proxy.FPageSize);
      const rowCount=nonnegative(proxy.FTotalRowCount);
      if (pageIndex===null || !pageSize || rowCount===null) {
        require(stage!=='page','table_changed');
        return unready('page_count');
      }
      const pageCount=Math.max(1,Math.ceil(rowCount/pageSize));
      if (stage==='page_state') return {pageIndex,pageCount};
      require(requestedIndex<pageCount,'page_out_of_range');
      if (pageIndex!==requestedIndex) {
        const pager=base.FBrowseViewPagingPanel;
        require(pager?.Owner===base && typeof pager.SetPageIndex==='function','paging_unavailable');
        const {store}=table, records=firstRecords(table);
        if (records?.length) pageBefore={store,loadCount:store.loadCount,records};
        pager.SetPageIndex(requestedIndex);
      }
      return true;
    }
    const sortColumn=request.sort && sortTarget(table.columns,request.sort.column);
    const direction=request.sort?.direction.toUpperCase();
    const order=request.sort && table.store.getSorters().getRange().filter(value=>
      !bg.ext.IsInitialOrderSorter(value) && !bg.ext.IsStubSorterConfig(value));
    const sorter=order?.length===1?order[0]:null;
    const property=sorter?.getProperty();
    const applied=sortColumn && property!=null && (property===sortColumn.getSortParam?.() || property===sortColumn.dataIndex)
      && String(sorter.getDirection()).toUpperCase()===direction;
    Object.assign(diagnostics.card,{applied:!!applied,sorter_count:order?.length??0});
    if (stage==='sort_state') {
      if (!sortColumn?.isSortable()) return {found:false};
      return firstRecords(table)?{found:true,applied:!!applied}:unready('rows_unavailable');
    }
    if (stage==='sort') {
      require(sortColumn?.isSortable() && !applied,'table_changed');
      const records=firstRecords(table);
      require(records,'table_changed');
      sortBefore={store:table.store,loadCount:table.store.loadCount,records,
        values:records.map(record=>record.data[sortColumn.dataIndex]?.ValueText)};
      const column=bg.ext.grid?.column;
      if (typeof column?.Sort==='function') column.Sort(sortColumn,direction,false);
      else {
        require(typeof sortColumn.sort==='function','sort_unavailable');
        sortColumn.sort(direction);
      }
      return true;
    }
    if (request.sort && !applied) return unready('sort_pending');
    if (stage==='snapshot' && table.proxy.FPageIndex!==requestedIndex) return unready('page_pending');
    const preview=tableSnapshot(table,sortColumn);
    if (preview && stage==='sort_snapshot') sortBefore=undefined;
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
  return {step,diagnostics};
}
