import {createTextRedactor} from '../redact.mjs';

const id = {type:'string', pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const identity = {document_id:id, workflow_id:id};
const modes = ['activate_node','activate_from','activate_all','deactivate_node','deactivate_subnodes','deactivate_all',
  'cancel_process','read_error'];
const mode = {type:'string', enum:modes};
const processId = {type:'string', maxLength:128, pattern:'^[1-9][0-9]*(?:[.][1-9][0-9]*)*$'};
const errorRef = {type:'string', pattern:'^[0-9a-f]{16}$'};
const waitMs = {type:'integer',minimum:0,maximum:85_000};
const offset = {type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER};
const pageStart = {...offset,minimum:0};
const consolePageSize = 5, consoleLineLength = 320;
const shape = (properties,required=Object.keys(properties)) => ({type:'object',additionalProperties:false,properties,required});
const output = shape({...identity,mode,node_id:id,
  result:{type:'string',enum:['completed','failed','unchanged','cancelled','error_read','running','observed']},
  nodes:{type:'array',maxItems:200,items:shape({node_id:id,status:{type:'integer',minimum:0,maximum:4},running:{type:'boolean'}},
    ['node_id','status'])},
  process_node_id:id,
  process_id:processId,process_status:{type:'integer',enum:[3,4,5,6,7]},
  outcome:{type:'string',enum:['canceled','completed','failed']},
  exception_class:{type:'string',maxLength:200},diagnostic:{type:'string',maxLength:2600},
  next_error_offset:offset,error_ref:errorRef,
  console:shape({status:{type:'string',enum:['observed','unobserved']},
    rows:{type:'array',maxItems:consolePageSize,items:{type:'string',maxLength:consoleLineLength}},next_offset:offset},
  ['status','rows']),
},['document_id','workflow_id','mode','result','nodes']);

export const scenarioExecutionOp = {
  tool:{
    name:'dock_scenario_execution',
    description:'Run or deactivate scenario nodes, read their last activation error and console, or cancel an exact process in Studio. Continue console rows with console_offset from console.next_offset and a new operation_id. Use prepared document and workflow IDs and the observed node ID. Confirm external effects only after explicit user approval. Inspect the original operation_id if the outcome is uncertain.',
    inputSchema:shape({operation_id:id,...identity,mode,node_id:id,process_id:processId,confirm_external_effects:{type:'boolean'},
      wait_ms:waitMs,error_offset:pageStart,error_ref:errorRef,console_offset:pageStart},
      ['operation_id','document_id','workflow_id','mode']),
    annotations:{readOnlyHint:false, destructiveHint:true, idempotentHint:true, openWorldHint:true},
  },
  action:{action_key:'scenario.execution',revision:'1',capability:'scenario.execution',timeout_ms:90_000,output_schema:output},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,{studioWorkspace}) {
    const {metadata,loginomUrl}=studioWorkspace;
    const prepared=metadata.workspacePreparation,state=prepared?.state;
    if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==request.document_id
      || state.workflow_ref?.workflow_id!==request.workflow_id || metadata.workflowRef?.workflow_id!==request.workflow_id
      || !state.loginom_account || (request.mode!=='read_error' && state.package_ref?.read_only!==false))
      throw Error('The active workflow must match dock_prepare and be writable for execution changes');
    if (request.mode!=='cancel_process' && Boolean(request.node_id)===request.mode.endsWith('_all'))
      throw Error('Supply an observed node_id only for a node mode');
    if ((request.confirm_external_effects!==undefined || request.wait_ms!==undefined) && !request.mode.startsWith('activate_'))
      throw Error('External-effect confirmation and wait_ms are only valid for activation');
    if (Boolean(request.process_id)!==(request.mode==='cancel_process'))
      throw Error('Supply the exact node process number only for cancel_process');
    if (Boolean(request.error_offset)!==Boolean(request.error_ref)
      || (request.error_offset!==undefined && request.mode!=='read_error'))
      throw Error('Use error_offset and error_ref together to continue read_error');
    if (request.console_offset!==undefined && request.mode!=='read_error')
      throw Error('Use console_offset only with read_error');
    const {operation_id,...parameters}=request;
    const {origin,pathname}=new URL(loginomUrl);
    const checkpoint={sourceOperation:prepared.operation_id,sessionId:metadata.sessionId,
      account:state.loginom_account,origin,pathname,build:state.target.loginom_build,workflowRef:state.workflow_ref,
      packagePath:state.package_ref?.path??null};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters}};
  },
  browserCode:task=>`page.evaluate(task=> (${executeScenario.toString()})(task,(${createTextRedactor.toString()})().text,
    ${consolePageSize},${consoleLineLength}),
    ${JSON.stringify(task)})`,
  verifyCode:task=>`async page=>page.evaluate(({operationId,deadline})=>{
    const receipt=globalThis.__loginomDockPreparationV1?.scenarioExecutionReceipt;
    return receipt?.operationId===operationId ? receipt.verify(deadline) : null;
  },${JSON.stringify({operationId:task.operationId,deadline:task.deadline})})`,
  validateReceipt(operation,outcome) {
    if (outcome.status==='SUCCEEDED'){
      const {output}=outcome;
      const keys=['document_id','workflow_id','mode','node_id'];
      if (output.result!=='running' || operation.parameters.mode==='cancel_process') keys.push('process_id');
      if (keys.some(key=>output[key]!==operation.parameters[key]))
        throw Error('The verified execution differs from the admitted request');
    }
  },
  uncertainCode:'SCENARIO_EXECUTION_UNCONFIRMED',
  inspectInstruction:'Inspect the original operation, observe the same scenario, and recover with accept_observed_state when offered.',
};

async function executeScenario(task,redact,consolePageSize,consoleLineLength) {
  const {document_id,workflow_id,mode,node_id,process_id,confirm_external_effects,wait_ms=85_000,
    error_offset=0,error_ref,console_offset}=task.parameters;
  const ids={document_id,workflow_id,mode,...(node_id?{node_id}:{}),...(process_id?{process_id}:{})};
  let effect=false,refusal,deadline=task.deadline;
  const trace=[],restoreConsole=[];
  const redactText=raw=>redact(raw.replace(/\bBearer\s+(?:\[redacted\]|[^\s"'&,;)}\]]+)/gi,'[redacted]'))
    .replace(/(?<![\w-])(password|passwd|pwd|secret|token|api[_-]?key|authorization)(["']?[ \t]*[:=])(?![ \t]*%5Bredacted%5D)[ \t]*(?:\[redacted\]|\{(?:[^}\r\n]|\}\})*\}|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*')/gi,
      '$1$2 [redacted]')
    .replace(/(?<![\w-])(password|passwd|pwd)(["']?[ \t]*[:=])(?![ \t]*%5Bredacted%5D)[ \t]*(?!["'{]|\[redacted\])[^;"'\r\n]+(?=[ \t]*;)/gi,
      '$1$2 [redacted]')
    .replace(/(;[ \t]*)(password|passwd|pwd)(["']?[ \t]*[:=])(?![ \t]*%5Bredacted%5D)[ \t]*(?!["'{]|\[redacted\])[^;"'\r\n]+/gi,
      '$1$2$3 [redacted]')
    .replace(/(?<![\w-])(password|passwd|pwd|secret|token|api[_-]?key|authorization)(["']?[ \t]*[:=])(?![ \t]*%5Bredacted%5D)[ \t]*(?:\[redacted\]|(?:[^\s"'&,;)}\]]|&(?![\w.-]+=))+)/gi,
      '$1$2 [redacted]')
    .replace(/(["'])(?:file:\/\/|\/|[a-z]:[\\/]|\\\\)(?:(?!\1)[^\r\n])+\1/gi,'$1[redacted-path]$1')
    .replace(/(?<![\w./\\%-])(?:file:\/\/(?:\/[a-z]:)?|(?<!:)\/\/|\/(?!\/)|[a-z]:[\\/]|\\\\(?:\?\\[a-z]:)?)(?!\s)([^\r\n"'<>|\],;:]+)/gi,
      (_,tail)=>{
        // Only the final segment can have a filename followed by inline diagnostic text.
        const filename=tail.slice(Math.max(tail.lastIndexOf('/'),tail.lastIndexOf('\\'))+1);
        // Keep the conservative redaction for filenames containing Unicode line separators.
        let filenameEnd;
        if (!/[\u2028\u2029]/.test(filename)){
          for (const extension of filename.matchAll(/\.[\p{L}\d_-]+(?=[ \t]|\.(?=[ \t]|$)(?![ \t]+\([^()]*\)\.[\p{L}\d_-])|\)+(?=[ \t.]|$)|$)/gu)){
            filenameEnd=extension.index+extension[0].length;
            if (filename[filenameEnd]==='.') break;
          }
        }
        return '[redacted-path]'+(filenameEnd===undefined?tail.slice(tail.trimEnd().length):filename.slice(filenameEnd));
      });
  const restoreProcesses=(actions=restoreConsole)=>{
    for (const restore of actions.splice(0).reverse()){
      try { restore(); }
      catch { /* The console can disappear during workspace cleanup. */ }
    }
  };
  const result=(status,output={},error=null)=>({
    status,action_key:'scenario.execution',action_revision:'1',operation_id:task.operationId,
    phase:status==='SUCCEEDED'?'verified':effect?'unverified':'preconditions',
    effect_possible:effect,cleanup_complete:status!=='AMBIGUOUS',output,error,trace:[...trace],
  });
  const need=(condition,message)=>{
    if (!condition) {refusal=message;throw Error(message);}
  };
  const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
  const visible=e=>e?.isConnected && e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0
    && getComputedStyle(e).visibility==='visible';
  const blocked=()=>[...document.querySelectorAll(
    '[role="dialog"],[role="alertdialog"],.x-message-box,.bg-mask-message,.x-mask-msg,[data-tid$=";WizrdMCF"]',
  )].some(visible);
  const assertUnblocked=()=>need(!blocked(),'The scenario is blocked by a Studio window');
  const prep=globalThis.__loginomDockPreparationV1,app=globalThis.bg?.app;
  const receipt=prep?.receipts?.get(task.sourceOperation),owner=receipt?.stepSession;
  const main=app?.Application?.FInstance?.FMainForm,conn=main?.FMapTree?.FServerConnection;
  const card=main?.Items?.Workspace?.getActiveTab(),model=card?.Controller?.FController;
  const diagram=model?.FDiagram,workflow=model?.FWorkFlow;
  const assertContext=()=>{
    const tabs=exact(task.workflowRef.tab_tid),canvases=exact(task.workflowRef.prefix+';ModelForm;cmpDiagram');
    const crumbs=[...document.querySelectorAll('[data-tid^='+JSON.stringify(task.workflowRef.prefix+';cnrNaviMode;b.s_')+']')];
    let tree=card?.Controller?.Node?.data?.node,packageNode,workflowNode;
    for(let depth=0;tree && depth<32;tree=tree.ParentNode,depth++){
      if (!workflowNode && tree instanceof app.WorkFlowTreeNode) workflowNode=tree;
      if (tree instanceof app.PackageTreeNode) {packageNode=tree;break;}
    }
    const file=packageNode?.PackageFileName;
    const packagePath=typeof file==='string' && file?'/'+file.replaceAll('\\','/').replace(/^\/+/, ''):null;
    need(Date.now()<deadline && location.origin===task.origin && location.pathname===task.pathname
      && globalThis.bg?.app===app && app?.Version===task.build && globalThis.__loginomDockPreparationV1===prep
      && prep?.document===document && prep.id===document_id && prep.receipts.get(task.sourceOperation)===receipt
      && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending
      && ![...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced)
      && receipt?.phase==='verified' && receipt.workflowId===workflow_id && JSON.parse(receipt.request).session===task.sessionId
      && owner && conn?.Connected===true && conn.Session && !main.FReconnecting && main.FMapTree.FServerConnection===conn
      && owner.connection===conn && owner.nativeSession===conn.Session && owner.remote===conn.FRemoteSession
      && owner.local===conn.FSession && owner.account===task.account && conn.UserName===task.account
      && main.Items.Workspace.getActiveTab()===card && card.Controller.FController===model && model instanceof app.ModelForm
      && model.FWorkFlow===workflow && model.FDiagram===diagram && diagram.data===workflow
      && workflowNode && workflowNode===(receipt.stepWorkflowNode??receipt.nodeTargetWorkflowNode)
      && packageNode===receipt.packageNode && (mode==='read_error' || packageNode.ReadOnly===false)
      && packagePath===task.packagePath
      && tabs.length===1 && tabs[0]===receipt.tab && tabs[0].isConnected && tabs[0].classList.contains('x-tab-active')
      && canvases.length===1 && canvases[0]===diagram.FmxGraph.container && visible(canvases[0])
      && crumbs.length===task.workflowRef.navigation_path.length && crumbs.every((e,i)=>
        e.getAttribute('data-tid')===task.workflowRef.navigation_path[i].tid && e.textContent.trim()===task.workflowRef.navigation_path[i].label),
    'The original writable Studio diagram is unavailable');
  };
  const items=async (promise,limit)=>{
    const list=await promise,count=await list?.Count;
    need(Number.isInteger(count) && count>=0 && count<=limit,'Studio graph inventory is unavailable or exceeds its bound');
    return Promise.all(Array.from({length:count},(_,i)=>list.Items(i)));
  };
  const guid=async data=>{
    const value=await data?.Guid;
    const key=value==null?'':String(value);
    need(/^[A-Za-z0-9_.:-]{1,64}$/.test(key),'A native node has no usable identity');
    return key;
  };
  const inventory=async flow=>{
    const regular=await items(flow.Nodes,200);
    const service=await items(flow.ServiceNodes,200-regular.length);
    return {regular,all:[...regular,...service]};
  };
  const children=async data=>{
    const engine=await (await data.Component)?.Engine;
    const generic=typeof globalThis.safeCast==='function'
      ? await globalThis.safeCast(engine,bg.IBGModelGenericComponentEngine) : engine;
    const unit=await generic?.Model;
    need(unit,'The native submodel inventory is unavailable');
    return unit;
  };
  const nativeIcon=async data=>{
    const meta=await data.VendorMetadata;
    const vendor=await data.Vendor;
    const key=await meta?.IsDerivedVendor ? await meta.OriginalVendorGuid : await vendor?.Guid;
    return app.IconsRegistry?.GetVendorInfoIconCls({Guid:key},true);
  };
  const vendorKind=type=>String(type??'').toLowerCase().replace(/^bg-vendor-icon-/,'');
  const localVendors=new Set(['calcdata','calcvariables','modelvariables','datatovariables','variablestodata',
    'groupdata','filterdata','sorting','uniondata','coluniondata','reformcolumns','joindata','neuralnet']);
  const readStatuses=async entries=>{
    const statuses=await Promise.all(entries.map(async e=>({node_id:e.id,status:await e.data.Status})));
    need(statuses.every(e=>Number.isInteger(e.status) && e.status>=0 && e.status<=4),'A server node status is unavailable');
    return statuses;
  };
  const processNumber=value=>String(value).length<=128 && /^[1-9][0-9]*(?:[.][1-9][0-9]*)*$/.test(String(value));
  const paused=()=>new Promise(resolve=>setTimeout(resolve,100));
  try {
    assertContext();
    const canvasNodes=diagram.FNodes?.FCollection;
    need(Array.isArray(canvasNodes) && canvasNodes.length<=200,'The scenario node inventory is unavailable or exceeds 200 nodes');
    const entries=canvasNodes.map(view=>({view,id:view.FGuid,data:view.data,kind:vendorKind(view.FIconCls)}));
    const byId=new Map(entries.map(e=>[e.id,e]));
    need(byId.size===entries.length && entries.every(e=>e.data && typeof e.id==='string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(e.id)),
      'The scenario contains an ambiguous node identity');
    const target=byId.get(node_id);
    need(!node_id || target,'The selected graph node is unavailable');
    const assertGraph=()=>{
      assertContext();
      const current=diagram.FNodes?.FCollection;
      need(current?.length===entries.length && entries.every((e,i)=>e.view===current[i] && e.data===e.view.data
        && e.id===e.view.FGuid && e.kind===vendorKind(e.view.FIconCls)), 'The scenario node inventory changed');
    };
    let observe,completed,native;
    // The caller can only reconcile the latest admitted execution in this prepared document.
    const finish=output=>completed=result('SUCCEEDED',output);
    prep.scenarioExecutionReceipt={operationId:task.operationId,verify:async verificationDeadline=>{
      deadline=verificationDeadline;
      assertGraph();
      try { return completed??await observe?.(true); }
      finally { restoreProcesses(); }
    }};
    const bounded=async read=>{
      const remaining=deadline-Date.now();
      need(remaining>0,'The scenario observation deadline elapsed');
      let timer;
      try {
        return await Promise.race([read(),new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(Error('The scenario observation deadline elapsed')),remaining);
        })]);
      } finally {clearTimeout(timer);}
    };
    const start=call=>{
      effect=true;
      const attempt={settled:false,failed:false,error:null};
      native=attempt;
      attempt.done=(async()=>{
        try {await call();}
        catch (error) {attempt.failed=true;attempt.error=error;}
        finally {attempt.settled=true;}
      })();
    };
    const awaitNative=async ()=>{
      await bounded(()=>native.done);
      if (native.failed) throw native.error;
    };
    const idle=list=>list.every(e=>!e.view || e.view.FRunning===false);
    const assertDispatch=list=>{
      assertGraph();
      assertUnblocked();
      need(idle(list),'A node in the requested execution graph is already running');
    };
    const runningStatus=(status,row)=>status===1 || status===2 || (status===0
      && String(row?.ProgressBarCls??'').split(/\s+/).some(cls=>
        cls==='bg-progress-ptpsProcessing' || cls==='bg-progress-ptpsNotResponding'));
    const cancellable=row=>row?.CanCancelProcess===true && runningStatus(row.Status,row);
    const processRows=root=>{
      if (!Array.isArray(root?.childNodes)) return null;
      const rows=[...root.childNodes];
      for (const row of rows){
        if (rows.length>2000 || !row?.isModel || !Array.isArray(row.childNodes)) return null;
        rows.push(...row.childNodes);
      }
      return rows;
    };
    const processTree=()=>{
      const panel=main.FConsolePanel,form=panel?.Controller,progress=form?.FProgressForm;
      const store=progress?.FTreeStore,root=store?.getRoot?.();
      const rows=panel && form?.View===panel && store && progress.Items?.trpProgress?.getStore?.()===store
        && !store.isLoading?.() && !root?.data?.loading ? processRows(root) : null;
      return {panel,progress,store,root,rows};
    };
    const revealConsole=(hasContent,restore)=>{
      const panel=main.FConsolePanel;
      const panelBound=()=>main.FConsolePanel===panel;
      if (!restore.length && panel && panel.Controller?.View===panel){
        const collapsed=panel.collapsed;
        if (panel.isVisible?.()===false && typeof panel.show==='function' && typeof panel.hide==='function'){
          restore.push(()=>{if (panelBound()) panel.hide();});
          panel.show();
        }
        if (collapsed && typeof panel.expand==='function' && typeof panel.collapse==='function'){
          restore.push(()=>{if (panelBound()) panel.collapse(null,false);});
          if (panel.collapsed) panel.expand(false);
        }
      }
      const consoleTids=['ConsoleForm','MF;ConsoleForm'];
      if (!restore.length && (!panel || panel.isVisible?.()===false || panel.collapsed
        || !hasContent(panel) && !consoleTids.flatMap(exact).some(visible))){
        const buttons=exact('MF;cntMain;tlbMainToolbar;btnProgress').filter(visible);
        if (buttons.length===1 && typeof buttons[0].click==='function'){
          restore.push(()=>{
            const close=consoleTids.flatMap(tid=>exact(tid+';btnClose')).filter(visible);
            if (close.length===1) close[0].click();
          });
          buttons[0].click();
        }
      }
    };
    const revealProcesses=(matches,restore=restoreConsole)=>{
      if (blocked()) return processTree();
      revealConsole(panel=>panel.Controller?.FProgressForm,restore);
      const groups=processTree().rows?.filter(row=>!row.data?.ModelNode && row.data?.leaf!==true
        && matches(row.data) && row.isExpanded?.()===false && !row.data?.loading);
      for (const group of groups??[]) group.expand?.();
      return processTree();
    };
    const sameNode=(row,entry)=>{
      const remote=row.data?.ModelNode;
      return remote && (remote===entry.data || bg.ObjectEqualsCached?.(remote,entry.data)===true);
    };
    const consoleForm=panel=>panel?.Controller?.FConsoleForm??panel?.FConsoleForm;
    const consoleGrid=panel=>{
      const items=panel?.Controller?.Items,nested=consoleForm(panel);
      return items?.grdConsole??items?.trpConsole??nested?.Items?.grdConsole??nested?.Items?.trpConsole??nested?.FLogGrid;
    };
    const readConsole=async ()=>{
      const start=console_offset??0,until=Math.min(deadline-500,Date.now()+1500);
      const page=text=>{
        const messages=text.filter(value=>typeof value==='string' && value.trim());
        if (!messages.length) return null;
        const rows=messages.slice(start,start+consolePageSize).map(raw=>{
          const value=redactText(raw.replace(/[\u0000-\u0008\u000b-\u001f]/g,'')).trim();
          return value.length<=consoleLineLength?
            value:value.slice(0,consoleLineLength-1).replace(/[\uD800-\uDBFF]$/,'')+'…';
        });
        const next=start+rows.length;
        return {status:'observed',rows,...(messages.length>next?{next_offset:next}:{})};
      };
      do {
        assertGraph();
        if (blocked()){
          if (!restoreConsole.length || Date.now()>=until) break;
          await paused();
          continue;
        }
        revealConsole(panel=>consoleGrid(panel)??consoleForm(panel)??panel.Controller?.FProgressForm,restoreConsole);
        const panel=main.FConsolePanel,form=panel?.Controller;
        if (panel && form?.View===panel && !panel.collapsed && panel.isVisible?.()!==false){
          const grid=consoleGrid(panel);
          let tab=form.Items?.tabConsole??consoleForm(panel)?.View??grid;
          while (tab && tab!==panel && tab.ownerCt && typeof tab.ownerCt.getActiveTab!=='function')
            tab=tab.ownerCt;
          const tabs=tab===panel?null:tab?.ownerCt,previous=tabs?.getActiveTab?.();
          if (previous && previous!==tab && typeof tabs.setActiveTab==='function'){
            restoreConsole.push(()=>{
              if (main.FConsolePanel===panel && tabs.getActiveTab()===tab) tabs.setActiveTab(previous);
            });
            tabs.setActiveTab(tab);
          }
          const activeGrid=consoleGrid(panel);
          const store=activeGrid?.getStore?.()??activeGrid?.Store??consoleForm(panel)?.FLogStore;
          if (store && !store.isLoading?.()){
            const root=store.getRoot?.();
            const records=root ? !root.data?.loading && processRows(root) : store.getRange?.()??store.data?.items;
            if (Array.isArray(records)){
              const rows=page(records.filter(row=>sameNode(row,target)).map(record=>{
                const data=record?.data;
                return data?.Message??data?.message??data?.Text??data?.ErrorDetails??data?.text;
              }));
              if (rows) return rows;
            }
          }
          // Studio can expose the error on its native process record.
          const {root,rows}=processTree();
          if (rows && root.data?.loaded!==false){
            const pending=rows.filter(row=>!row.data?.ModelNode && row.data?.leaf!==true
              && (row.data?.loaded===false || row.data?.loading));
            if (!pending.length){
              const errors=page(rows.filter(row=>sameNode(row,target)).map(row=>row.data.ErrorDetails));
              if (errors) return errors;
            }
            for (const row of pending){
              if (!row.data.loading && row.isExpanded?.()===false
                && typeof row.expand==='function' && typeof row.collapse==='function'){
                restoreConsole.push(()=>{if (main.FConsolePanel===panel) row.collapse();});
                row.expand();
              }
            }
          }
        } else if (!restoreConsole.length) break;
        if (Date.now()>=until) break;
        await paused();
      } while (true);
      return {status:'unobserved',rows:[]};
    };
    const watch=(list,check,guard=assertGraph,observeRunning)=>{
      observe=async recovering=>{
        let previous;
        for(;;){
          const sample=await bounded(async()=>{
            assertGraph();
            const nodes=await readStatuses(list);
            await guard(recovering);
            const running=await observeRunning?.(recovering);
            const verdict=running??await check(nodes,recovering);
            assertGraph();
            return {nodes,verdict};
          });
          const {nodes,verdict}=sample;
          const key=verdict && JSON.stringify(sample);
          if (key && (verdict.result==='running' || key===previous)){
            const {runningIds,...output}=verdict;
            return finish({...ids,nodes:runningIds?nodes.map(node=>
              runningIds.includes(node.node_id)?{...node,running:true}:node):nodes,...output});
          }
          previous=key;
          await paused();
        }
      };
    };
    const deactivationTiming=bg.TBGNodeActivateMode?.namSynchronous,data=target?.data;
    if (mode==='read_error'){
      const errorNodes=await readStatuses([target]);
      assertDispatch([target]);
      need(errorNodes[0].status===3 && typeof data.GetLastActivateExceptionInfo==='function',
        'The node has no current server activation error');
      const ref=new Out(),time=new Out();
      const found=await data.GetLastActivateExceptionInfo(ref,time);
      const info=ref.value??ref.$;
      need(found && info,'The node has no current server activation error');
      const pending=[info],text=[];
      for (const e of pending){
        if (e!==info && e.ExceptionClass) text.push(e.ExceptionClass);
        for (const value of [e.Message,e.StackTrace]) if (typeof value==='string' && value) text.push(value);
        if (Array.isArray(e.InnerExceptions)) pending.push(...e.InnerExceptions);
      }
      const whole=redactText(text.join('\n'));
      need(whole.length>0 && error_offset<whole.length,'The current error has no diagnostic at that offset');
      const exceptionClass=redactText(String(info.ExceptionClass??''));
      let end=Math.min(error_offset+2600,whole.length);
      if (end<whole.length && /[\uD800-\uDBFF]/.test(whole[end-1])) end--;
      let continuation={};
      if (error_ref || end<whole.length){
        const bytes=new TextEncoder().encode(JSON.stringify([String(time.value??time.$),exceptionClass,whole]));
        let hash=0xcbf29ce484222325n;
        for (const byte of bytes) hash=BigInt.asUintN(64,(hash^BigInt(byte))*0x100000001b3n);
        const ref=hash.toString(16).padStart(16,'0');
        need(!error_ref || ref===error_ref,'The error changed between pages. Read it again from the beginning.');
        if (end<whole.length) continuation={next_error_offset:end,error_ref:ref};
      }
      let console;
      if (!error_offset || console_offset!==undefined){
        try { console=await readConsole(); }
        catch { console={status:'unobserved',rows:[]}; }
        finally { restoreProcesses(); }
      }
      need(await data.Status===3,'The node changed during the error read');
      assertGraph();
      need(idle([target]),'The node started running during the error read');
      return finish({...ids,result:'error_read',nodes:errorNodes,exception_class:exceptionClass.slice(0,200),
        diagnostic:whole.slice(error_offset,end),...continuation,...(console?{console}:{})});
    }

    if (mode==='cancel_process'){
      const relevant=row=>{
        const number=String(row?.id);
        return number===process_id || process_id.startsWith(number+'.') || number.startsWith(process_id+'.');
      };
      const until=Math.min(deadline-500,Date.now()+5000);
      let tree;
      do {
        assertGraph();
        tree=revealProcesses(relevant);
        if (tree.rows && !tree.rows.some(row=>!row.data?.ModelNode && relevant(row.data)
          && (row.data.loading || row.data.loaded===false))) break;
        if (Date.now()>=until) break;
        await paused();
      } while (true);
      const {panel,progress,store,root}=tree;
      const findProcess=()=>{
        assertGraph();
        const current=processTree(),rows=current.rows;
        need(rows && current.panel===panel && current.progress===progress && current.store===store && current.root===root,
          'The Process tree inventory is unavailable or changed');
        const matches=rows.filter(row=>String(row.data?.id)===process_id);
        need(matches.length===1,'The process number did not identify one loaded row');
        return matches[0];
      };
      const record=findProcess(),recordData=record.data,process=recordData.Process;
      const ownerOf=row=>{
        const owners=entries.filter(e=>sameNode(row,e));
        need(owners.length===1,'The process tree includes a node outside this scenario');
        return owners[0];
      };
      const cancellableTargets=()=>{
        need(findProcess()===record && record.data===recordData && recordData.Process===process
          && cancellable(recordData),'The exact process is no longer cancellable');
        if (recordData.ModelNode){
          const owner=ownerOf(record);
          need((!target || owner===target) && owner.view.FRunning===true,'The process is not running for the requested node');
          return [owner];
        }
        need(!target,'Choose a node process number when supplying node_id');
        const queue=[record],running=new Set();
        for (const row of queue){
          if (row.data.ModelNode){
            const owner=ownerOf(row);
            if (cancellable(row.data) && owner.view.FRunning===true) running.add(owner);
          } else {
            need(row.data.loaded===true,'Expand the requested process group before cancelling it');
            queue.push(...row.childNodes);
          }
        }
        need(running.size>0,'The selected group has no verified running nodes in this scenario');
        return [...running];
      };
      const touched=cancellableTargets();
      need(typeof process?.GetState==='function' && typeof progress.DoActionStop==='function','Native process cancellation is unavailable');
      const terminal=(state,nodes)=>{
        need(String(state?.Number)===process_id,'The native process changed');
        const status=state.Status;
        const outcome=status===4 || status===6?'canceled':
          status===5 || status===7 || (status===3 && nodes.some(e=>e.status===3))?'failed':
          status===3?'completed':null;
        return outcome && {result:outcome==='canceled'?'cancelled':outcome,outcome,process_status:status};
      };
      const before=await process.GetState();
      need(String(before?.Number)===process_id,'The native process changed');
      watch(touched,async (nodes,recovering)=>{
        const state=await process.GetState();
        const verdict=terminal(state,nodes);
        if (verdict && idle(touched)) return verdict;
        if (recovering && native?.settled && runningStatus(state.Status,recordData) && !idle(touched))
          return {result:'running',runningIds:touched.filter(e=>e.view.FRunning===true).map(e=>e.id)};
        return null;
      });
      if (runningStatus(before.Status,recordData)){
        try {
          const fresh=cancellableTargets();
          need(fresh.length===touched.length && fresh.every((e,i)=>e===touched[i]),'The active node processes changed');
        } catch (error) {
          if (!terminal(await bounded(()=>process.GetState()),[])) throw error;
          return await observe(false);
        }
        assertUnblocked();
        // Keep reading the exact native process if it finishes while the handler runs.
        start(()=>progress.DoActionStop(record));
      } else {
        need(terminal(before,[]),'The native process stopped or changed');
      }
      return await observe(false);
    }

    const readGraph=async()=>{
      const {regular,all}=await inventory(workflow);
      const regularIds=await Promise.all(regular.map(guid)),allIds=await Promise.all(all.map(guid));
      need(allIds.length===entries.length && new Set(allIds).size===entries.length && allIds.every(key=>byId.has(key)),
        'The server and canvas node inventories differ');
      const links=await items(workflow.Links,400);
      const serviceLinks=await items(workflow.ServiceLinks,400-links.length);
      const endpoint=async port=>guid(await (await (await port)?.Parent)?.ParentNode);
      const edges=await Promise.all([...links,...serviceLinks].map(async link=>
        Promise.all([endpoint(link.SourcePort),endpoint(link.TargetPort)])));
      need(edges.every(pair=>pair.every(key=>byId.has(key))), 'The execution graph has an unresolved or cross-workflow link');
      return {regularIds,edges,...(mode==='deactivate_subnodes'?{dataLinkCount:links.length}:{})};
    };
    const graph=await readGraph();
    const walk=(seeds,reverse)=>{
      const visited=new Set(seeds),pending=[...visited];
      for (const id of pending) for (const edge of graph.edges){
        const [from,to]=reverse?[edge[1],edge[0]]:edge;
        if (from===id && !visited.has(to)) {visited.add(to);pending.push(to);}
      }
      return visited;
    };
    const assertUnchanged=async ()=>{
      need(JSON.stringify(await readGraph())===JSON.stringify(graph),'The server execution graph changed before dispatch');
      assertGraph();
    };
    const verifyGraph=recovering=>recovering?assertUnchanged():assertGraph();

    if (mode==='deactivate_subnodes'){
      need(target.kind==='modelgeneric','The selected node is not a submodel');
      const ancestors=walk([node_id],true);
      const consumers=new Set(graph.edges.slice(0,graph.dataLinkCount)
        .filter(([from,to])=>from===node_id && !ancestors.has(to)).map(([,to])=>to));
      const unit=await children(data),flow=await unit.WorkFlow,connections=await unit.Connections;
      const {all}=await inventory(flow);
      const inner=await Promise.all(all.map(async data=>({data,id:await guid(data)})));
      const active=new Set((await readStatuses(inner)).filter(e=>e.status===4).map(e=>e.node_id));
      const outerBefore=new Map((await readStatuses(entries)).map(e=>[e.node_id,e.status]));
      need(typeof connections?.DeactivateAllAsync==='function' && typeof flow?.DeactivateAllAsync==='function',
        'The submodel deactivation command is unavailable');
      watch(inner,async (nodes,recovering)=>{
        if (!native?.settled || !idle(entries)) return null;
        if (!recovering && native.failed) throw native.error;
        const outerAfter=await readStatuses(entries);
        await assertUnchanged();
        const shellDeactivated=outerBefore.get(node_id)===4 && outerAfter.find(e=>e.node_id===node_id).status===2;
        const outerConfirmed=outerAfter.every(e=>{
          const before=outerBefore.get(e.node_id);
          return e.status===before || (shellDeactivated && before===4 && e.status===2
            && (e.node_id===node_id || consumers.has(e.node_id)));
        });
        if (!native.failed && outerConfirmed && workflowIssued && nodes.every(e=>!active.has(e.node_id) || e.status===2))
          return {result:'completed'};
        return recovering?{result:'observed'}:null;
      },async recovering=>{
        assertGraph();
        if (recovering){
          const current=await inventory(await (await children(data)).WorkFlow);
          need(JSON.stringify(await Promise.all(current.all.map(guid)))===JSON.stringify(inner.map(e=>e.id)),
            'The original subnode inventory changed');
        }
      });
      let workflowIssued=false;
      await assertUnchanged();
      assertDispatch(entries);
      // The subnode menu scopes both commands to this submodel.
      start(()=>connections.DeactivateAllAsync());
      await awaitNative();
      await assertUnchanged();
      assertDispatch(entries);
      workflowIssued=true;
      start(()=>flow.DeactivateAllAsync());
      return await observe(false);
    }

    if (mode==='deactivate_node' || mode==='deactivate_all'){
      const all=mode==='deactivate_all',affected=all?entries:[...walk([node_id],false)].map(key=>byId.get(key));
      const ancestors=all?[]:[...walk([node_id],true)].filter(key=>key!==node_id).map(key=>byId.get(key));
      const observed=[...new Set([...affected,...ancestors])];
      const before=await readStatuses(observed);
      const prior=new Map(before.map(e=>[e.node_id,e.status]));
      assertDispatch(observed);
      if (all ? before.every(e=>e.status!==4) : prior.get(node_id)!==4)
        return finish({...ids,result:'unchanged',nodes:before});
      need(all ? typeof workflow.DeactivateAllAsync==='function' :
        Number.isInteger(deactivationTiming) && typeof data.Deactivate==='function' && await data.Locked===false,
      'The native deactivation command is unavailable');
      await assertUnchanged();
      need(JSON.stringify(await readStatuses(observed))===JSON.stringify(before),'The server activation states changed before dispatch');
      assertDispatch(observed);
      const mustDeactivate=all?before.filter(e=>e.status===4).map(e=>e.node_id):[node_id];
      watch(observed,(nodes,recovering)=>{
        if (!idle(observed) || (!recovering && !native?.settled)) return null;
        const state=new Map(nodes.map(e=>[e.node_id,e.status]));
        if (ancestors.every(e=>state.get(e.id)===prior.get(e.id)) && mustDeactivate.every(key=>state.get(key)===2))
          return {result:'completed'};
        return recovering && native?.settled?{result:'observed'}:null;
      },verifyGraph);
      // The canvas command targets FWorkFlow only, keeping module connections intact.
      start(()=>all?workflow.DeactivateAllAsync():data.Deactivate(deactivationTiming));
      return await observe(false);
    }
    const goals=mode==='activate_all'?graph.regularIds:mode==='activate_from'?[...walk([node_id],false)]:[node_id];
    const affected=mode==='activate_all'?entries:[...walk(goals,true)].map(key=>byId.get(key));
    const before=await readStatuses(affected);
    const prior=new Map(before.map(e=>[e.node_id,e.status]));
    const reactivating=mode==='activate_from' && prior.get(node_id)===4;
    const restarts=new Set(reactivating?goals:[]);
    const candidates=affected.filter(e=>[2,3].includes(prior.get(e.id)) || restarts.has(e.id));
    assertDispatch(affected);
    if (target) need(prior.get(node_id)>=2,'The selected node cannot be activated');
    if (!candidates.length || (mode==='activate_node' && prior.get(node_id)===4))
      return finish({...ids,result:'unchanged',nodes:before});

    const riskPlan=async ()=>{
      const risky=new Map(),manifest=[];
      let remaining=200-entries.length;
      const scan=async ({data,id,kind,view},depth,regular)=>{
        const derived=await (await data.VendorMetadata)?.IsDerivedVendor;
        manifest.push([depth,id,kind,derived]);
        if (kind==='modelgeneric' && !derived){
          need(depth<16,'The submodel graph exceeds the supported depth');
          const unit=await children(data);
          const {all,regular}=await inventory(await unit.WorkFlow);
          remaining-=all.length;
          need(remaining>=0,'The combined node inventory exceeds 200 nodes');
          for (const child of all) await scan({data:child,id:await guid(child),kind:vendorKind(await nativeIcon(child))},
            depth+1,regular.includes(child));
        } else if (derived || !(localVendors.has(kind) || (!regular && kind==='nullvendor'))){
          const global=depth?await data.GlobalNodeID:null;
          const key=global && /^[A-Za-z0-9_.:-]{1,64}$/.test(String(global))?String(global):id;
          const label=risky.size<6?view?.FLabel?.FRawValue??await data.DisplayName:null;
          risky.set(key,label);
        }
      };
      for (const e of candidates) await scan(e,0,graph.regularIds.includes(e.id));
      return {manifest,risky};
    };
    const {manifest,risky}=await riskPlan();
    if (risky.size && confirm_external_effects!==true)
      return result('NOT_APPLIED',{...ids,risky_node_ids:[...risky.keys()],
        risky_node_preview:[...risky].slice(0,6).map(([id,label])=>({node_id:id,label:String(label??'').slice(0,64)}))},{
        code:'EXTERNAL_EFFECTS_CONFIRMATION_REQUIRED',
        message:'Confirm the listed nodes and start a new operation with confirm_external_effects: true only after explicit user approval.',
      });

    const execute=bg.TBGProcessingMode?.pmExecute,activationTiming=bg.TBGNodeActivateMode?.namAsynchronous;
    const command=mode==='activate_all'?workflow.ActivateAll:mode==='activate_from'?workflow.ActivateFrom:data.Activate;
    need(Number.isInteger(activationTiming) && Number.isInteger(execute) && typeof command==='function'
      && (!reactivating || Number.isInteger(deactivationTiming) && typeof data.DeactivateNode==='function'),
    'Native Studio execution is unavailable');
    if (data) need(await data.Locked===false,'The selected node cannot be activated');
    const verifyRiskPlan=async ()=>{
      const fresh=await riskPlan();
      need(JSON.stringify(fresh.manifest)===JSON.stringify(manifest)
        && JSON.stringify([...fresh.risky.keys()])===JSON.stringify([...risky.keys()]),
      'The execution components changed before launch');
    };
    await assertUnchanged();
    await verifyRiskPlan();
    need(JSON.stringify(await readStatuses(affected))===JSON.stringify(before),'The server activation states changed before launch');
    assertDispatch(affected);
    let activationIssued=false,waitUntil,processUntil;
    const priorErrors=new Set(before.filter(e=>e.status===3).map(e=>e.node_id));
    const activeNodes=()=>affected.filter(e=>e.view.FRunning===true);
    const activeTree=restore=>revealProcesses(row=>processNumber(row?.id) && runningStatus(row.Status,row),restore);
    const processTargets=(tree,running)=>{
      if (typeof tree.progress?.DoActionStop!=='function') return [];
      const rows=tree.rows??[],matches=[];
      for (const row of rows){
        const record=row.data,number=String(record?.id),process=record?.Process;
        if (!cancellable(record) || typeof process?.GetState!=='function'
          || !processNumber(number)
          || rows.some(other=>other!==row && String(other.data?.id)===number)) continue;
        const owners=running.filter(e=>sameNode(row,e));
        if (owners.length===1) matches.push({row,record,number,process,node:owners[0]});
      }
      return matches;
    };
    const launches=prep.scenarioRunningLaunches??=new Map();
    const observeRunning=recovering=>{
      if (!activationIssued || (!recovering && Date.now()<waitUntil)) return null;
      const running=activeNodes();
      if (!running.length) return null;
      const tree=activeTree(),rows=tree.rows??[],targets=processTargets(tree,running);
      if (!recovering && targets.length!==1 && Date.now()<processUntil) return null;
      if (!targets.length) trace.push({event:'running_process_row_unavailable',
        panel_found:!!tree.panel,progress_found:!!tree.progress,row_count:rows.length,
        group_count:rows.filter(row=>!row.data?.ModelNode).length,
        running_statuses:[...new Set(rows.filter(row=>runningStatus(row.data?.Status,row.data)).map(row=>row.data.Status))].sort()});
      // Releasing the Dock operation makes exact in-session cancellation possible.
      // Keep native ownership separately so other operations cannot overwrite it.
      if (!launches.has(task.operationId)) launches.set(task.operationId,{
        packageNode:receipt.packageNode,sessionId:task.sessionId,connection:conn,serverSession:owner.nativeSession,
        isRunning:()=>activeNodes().length>0,
        async stop(canStop){
          const canRead=()=>canStop() && !main.FReconnecting && conn.FRemoteSession===owner.remote && conn.FSession===owner.local;
          const restore=[],attempted=new Set();
          try {
            while (canRead()){
              const pending=activeNodes().filter(node=>!attempted.has(node));
              if (!pending.length) break;
              const tree=activeTree(restore),fresh=processTargets(tree,pending);
              for (const {row,record,number,process,node} of fresh){
                const known=targets.filter(t=>t.node===node);
                // A late row must uniquely identify the node. Never substitute a different native process for a known one.
                if (known.length ? !known.some(t=>t.number===number && t.process===process)
                  : fresh.filter(t=>t.node===node).length!==1) continue;
                const bound=()=>{
                  if (!canRead() || row.data!==record || record.Process!==process || node.view.FRunning!==true
                    || node.view.data!==node.data || !sameNode(row,node) || String(record.id)!==number || !cancellable(record))
                    return false;
                  const current=processTree();
                  if (current.panel!==tree.panel || current.progress!==tree.progress || current.store!==tree.store
                    || current.root!==tree.root) return false;
                  const matches=current.rows?.filter(candidate=>String(candidate.data?.id)===number)??[];
                  return matches.length===1 && matches[0]===row;
                };
                if (!bound()) continue;
                attempted.add(node);
                try {
                  const state=await process.GetState();
                  if (String(state?.Number)===number && runningStatus(state.Status,record) && bound())
                    await tree.progress.DoActionStop(row);
                } catch { /* Cleanup checks the actual idle state after Stop. */ }
              }
              if (activeNodes().every(node=>attempted.has(node))) break;
              await paused();
            }
          } finally { restoreProcesses(restore); }
        },
      });
      return {result:'running',runningIds:running.map(e=>e.id),...(targets.length===1?
        {process_id:targets[0].number,process_node_id:targets[0].node.id}:{})};
    };
    watch(affected,(nodes,recovering)=>{
      if (activationIssued) {
        // An async launch can acknowledge before Studio clears a previous activation error.
        for (const e of nodes) if (e.status!==3 || byId.get(e.node_id).view.FRunning===true) priorErrors.delete(e.node_id);
      }
      if (native?.settled && idle(affected)){
        if (activationIssued){
          const failed=nodes.some(e=>e.status===3 && !priorErrors.has(e.node_id) &&
            (restarts.has(e.node_id) || native.failed || prior.get(e.node_id)!==4));
          const complete=nodes.every(e=>!goals.includes(e.node_id) || e.status===4 || (mode==='activate_all' && e.status<2));
          if (failed) return {result:'failed'};
          if (complete && !native.failed) return {result:'completed'};
        }
        if (recovering) return {result:'observed'};
      }
      need(recovering || Date.now()<processUntil,'The activation could not be verified in the wait window');
      return null;
    },verifyGraph,observeRunning);
    if (reactivating){
      start(()=>data.DeactivateNode(deactivationTiming));
      await awaitNative();
      await bounded(async()=>{
        await assertUnchanged();
        await verifyRiskPlan();
        const current=await readStatuses(affected);
        need(current.every(e=>restarts.has(e.node_id) || e.status===prior.get(e.node_id)) &&
          current.find(e=>e.node_id===node_id)?.status===2,'The branch did not settle with its dependencies unchanged');
        for (const e of current) if (e.status!==3) priorErrors.delete(e.node_id);
      });
      assertDispatch(affected);
    }
    for (const [id,launch] of launches) if (!launch.isRunning()) launches.delete(id);
    activationIssued=true;
    waitUntil=Math.min(deadline-1000,Date.now()+wait_ms);
    processUntil=Math.min(deadline-500,waitUntil+5000);
    start(()=>mode==='activate_from'?command.call(workflow,data,execute,activationTiming):
      command.call(target?data:workflow,execute,activationTiming));
    return await observe(false);
  } catch {
    return result(effect?'AMBIGUOUS':'NOT_APPLIED',{}, {
      code:effect?'SCENARIO_EXECUTION_UNCONFIRMED':'SCENARIO_EXECUTION_PREFLIGHT',
      message:effect?'Inspect the original operation and observe the scenario before accepting the observed state.':
        refusal??'The original scenario or node preconditions could not be verified.',
    });
  } finally { restoreProcesses(); }
}
