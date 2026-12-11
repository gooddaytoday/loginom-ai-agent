const id = {type:'string', pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const identity = {document_id:id, workflow_id:id};
const modes = ['activate_node','activate_from','activate_all','deactivate_node','deactivate_subnodes','deactivate_all',
  'cancel_process','read_error'];
const mode = {type:'string', enum:modes};
const processId = {type:'string', maxLength:128, pattern:'^[1-9][0-9]*(?:[.][1-9][0-9]*)*$'};
const errorRef = {type:'string', pattern:'^[0-9a-f]{64}$'};
const offset = {type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER};
const shape = (properties,required=Object.keys(properties)) => ({type:'object',additionalProperties:false,properties,required});
const output = shape({...identity,mode,node_id:id,
  result:{type:'string',enum:['completed','failed','unchanged','cancelled','error_read']},
  nodes:{type:'array',maxItems:200,items:shape({node_id:id,status:{type:'integer',minimum:0,maximum:4}})},
  process_id:processId,process_status:{type:'integer',enum:[4]},
  exception_class:{type:'string',maxLength:200},diagnostic:{type:'string',maxLength:2600},
  next_error_offset:offset,error_ref:errorRef,
},['document_id','workflow_id','mode','result','nodes']);

export const scenarioExecutionOp = {
  tool:{
    name:'dock_scenario_execution',
    description:'Run or deactivate existing scenario nodes and inspect or cancel an exact process in Studio. Use prepared document and workflow IDs and the observed node ID. Confirm external effects only after explicit user approval. Inspect the original operation_id if the outcome is uncertain.',
    inputSchema:shape({operation_id:id,...identity,mode,node_id:id,process_id:processId,confirm_external_effects:{type:'boolean'},
      error_offset:offset,error_ref:errorRef},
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
    if (request.confirm_external_effects!==undefined && !request.mode.startsWith('activate_'))
      throw Error('External-effect confirmation is only valid for activation');
    if (Boolean(request.process_id)!==(request.mode==='cancel_process'))
      throw Error('Supply the exact node process number only for cancel_process');
    if (Boolean(request.error_offset)!==Boolean(request.error_ref)
      || (request.error_ref && request.mode!=='read_error'))
      throw Error('Use error_offset and error_ref together to continue read_error');
    const {operation_id,...parameters}=request;
    const {origin,pathname}=new URL(loginomUrl);
    const checkpoint={sourceOperation:prepared.operation_id,sessionId:metadata.sessionId,
      account:state.loginom_account,origin,pathname,build:state.target.loginom_build,workflow:state.workflow_ref,
      packagePath:state.package_ref?.path??null};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters}};
  },
  browserCode:task=>`page.evaluate(${executeScenario.toString()},${JSON.stringify(task)})`,
  validateReceipt(operation,outcome) {
    if (outcome.status==='SUCCEEDED' && ['document_id','workflow_id','mode','node_id','process_id'].some(key=>
      outcome.output[key]!==operation.parameters[key]))
      throw Error('The verified execution differs from the admitted request');
  },
  uncertainCode:'SCENARIO_EXECUTION_UNCONFIRMED',
  inspectInstruction:'Read the active scenario and Processes and inspect the original operation before acting again.',
};

async function executeScenario(task) {
  const {document_id,workflow_id,mode,node_id,process_id,confirm_external_effects,error_offset=0,error_ref}=task.parameters;
  const ids={document_id,workflow_id,mode,...(node_id?{node_id}:{}),...(process_id?{process_id}:{})};
  let effect=false,refusal;
  const result=(status,output={},error=null)=>({
    status,action_key:'scenario.execution',action_revision:'1',operation_id:task.operationId,
    phase:status==='SUCCEEDED'?'verified':effect?'unverified':'preconditions',
    effect_possible:effect,cleanup_complete:status!=='AMBIGUOUS',output,error,trace:[],
  });
  const need=(condition,message)=>{
    if (!condition) {refusal=message;throw Error(message);}
  };
  const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
  const visible=e=>e?.isConnected && e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0
    && getComputedStyle(e).visibility==='visible';
  const assertUnblocked=()=>need(![...document.querySelectorAll(
    '[role="dialog"],[role="alertdialog"],.x-message-box,.bg-mask-message,.x-mask-msg,[data-tid$=";WizrdMCF"]',
  )].some(visible),'The scenario is blocked by a Studio window');
  const prep=globalThis.__loginomDockPreparationV1,app=globalThis.bg?.app;
  const receipt=prep?.receipts?.get(task.sourceOperation),owner=receipt?.stepSession;
  const main=app?.Application?.FInstance?.FMainForm,conn=main?.FMapTree?.FServerConnection;
  const card=main?.Items?.Workspace?.getActiveTab(),model=card?.Controller?.FController;
  const diagram=model?.FDiagram,workflow=model?.FWorkFlow;
  const assertContext=()=>{
    const tabs=exact(task.workflow.tab_tid),canvases=exact(task.workflow.prefix+';ModelForm;cmpDiagram');
    const crumbs=[...document.querySelectorAll('[data-tid^='+JSON.stringify(task.workflow.prefix+';cnrNaviMode;b.s_')+']')];
    let tree=card?.Controller?.Node?.data?.node,packageNode,workflowNode;
    for(let depth=0;tree && depth<32;tree=tree.ParentNode,depth++){
      if (!workflowNode && tree instanceof app.WorkFlowTreeNode) workflowNode=tree;
      if (tree instanceof app.PackageTreeNode) {packageNode=tree;break;}
    }
    const file=packageNode?.PackageFileName;
    const packagePath=typeof file==='string' && file?'/'+file.replaceAll('\\','/').replace(/^\/+/, ''):null;
    need(Date.now()<task.deadline && location.origin===task.origin && location.pathname===task.pathname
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
      && crumbs.length===task.workflow.navigation_path.length && crumbs.every((e,i)=>
        e.getAttribute('data-tid')===task.workflow.navigation_path[i].tid && e.textContent.trim()===task.workflow.navigation_path[i].label),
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
  const riskyVendor=/^(?:exports[.]|integration[.]rest|.*(?:export|publish|dbwrite|writedb)|restclient(?!connection$)|sqlscript$|wsdlclient$|execcmd$|execnode$|loop$|referencenode$)/;
  const readStatuses=async entries=>{
    const statuses=await Promise.all(entries.map(async e=>({node_id:e.id,status:await e.data.Status})));
    need(statuses.every(e=>Number.isInteger(e.status) && e.status>=0 && e.status<=4),'A server node status is unavailable');
    return statuses;
  };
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
    const idle=list=>list.every(e=>!e.view || e.view.FRunning===false);
    const assertDispatch=list=>{
      assertGraph();
      assertUnblocked();
      need(idle(list),'A node in the requested execution graph is already running');
    };
    const settle=async (list,check,guard=assertGraph,extra={})=>{
      let previous;
      for(;;){
        const nodes=await readStatuses(list);
        await guard();
        const verdict=idle(list)?await check(nodes):null;
        const key=verdict && JSON.stringify(nodes);
        if (key && key===previous) {
          assertGraph();
          return result('SUCCEEDED',{...ids,result:verdict,nodes,...extra});
        }
        previous=key;
        await paused();
      }
    };
    const timing=bg.TBGNodeActivateMode?.namSynchronous,data=target?.data;
    if (mode==='read_error'){
      const errorNodes=await readStatuses([target]);
      assertDispatch([target]);
      need(errorNodes[0].status===3 && typeof data.GetLastActivateExceptionInfo==='function',
        'The node has no current server activation error');
      // Reading the native error directly leaves the Processes filter and dialogs untouched.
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
      const whole=text.join('\n');
      need(whole.length>0 && error_offset<whole.length,'The current error has no diagnostic at that offset');
      const exceptionClass=String(info.ExceptionClass??'');
      let end=Math.min(error_offset+2600,whole.length);
      if (end<whole.length && /[\uD800-\uDBFF]/.test(whole[end-1])) end--;
      let continuation={};
      if (error_ref || end<whole.length){
        const bytes=new TextEncoder().encode(JSON.stringify([String(time.value??time.$),exceptionClass,whole]));
        const digest=await crypto.subtle.digest('SHA-256',bytes);
        const ref=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
        need(!error_ref || ref===error_ref,'The error changed between pages. Read it again from the beginning.');
        if (end<whole.length) continuation={next_error_offset:end,error_ref:ref};
      }
      need(await data.Status===3,'The node changed during the error read');
      assertGraph();
      need(idle([target]),'The node started running during the error read');
      return result('SUCCEEDED',{...ids,result:'error_read',nodes:errorNodes,exception_class:exceptionClass.slice(0,200),
        diagnostic:whole.slice(error_offset,end),...continuation});
    }

    if (mode==='cancel_process'){
      const panel=main.FConsolePanel,consoleForm=panel?.Controller,progress=consoleForm?.FProgressForm;
      const store=progress?.FTreeStore,root=store?.getRoot?.();
      const findProcess=()=>{
        assertGraph();
        need(main.FConsolePanel===panel && panel?.isVisible?.(true) && consoleForm?.View===panel && panel.Controller===consoleForm
          && consoleForm.FProgressForm===progress && progress?.Items?.trpProgress?.getStore?.()===store
          && progress.FTreeStore===store && !store?.isLoading?.() && store?.getRoot?.()===root && Array.isArray(root?.childNodes),
        'Open the Processes panel and expand the exact running node process');
        const list=[...root.childNodes],matches=[];
        for (const row of list){
          need(list.length<=2000 && row?.isModel && Array.isArray(row.childNodes),'The Process tree inventory is unavailable');
          if (String(row.data?.id)===process_id) matches.push(row);
          list.push(...row.childNodes);
        }
        need(matches.length===1,'The process number did not identify one loaded row');
        return matches[0];
      };
      const record=findProcess(),recordData=record.data,process=recordData.Process;
      const runningStatus=status=>status===1 || status===2;
      const ownerOf=row=>{
        const remote=row.data.ModelNode;
        const owners=entries.filter(e=>remote===e.data || bg.ObjectEqualsCached?.(remote,e.data)===true);
        need(owners.length===1,'The process tree includes a node outside this scenario');
        return owners[0];
      };
      const cancellableTargets=()=>{
        need(findProcess()===record && record.data===recordData && recordData.Process===process
          && runningStatus(recordData.Status) && recordData.CanCancelProcess===true,'The exact process is no longer cancellable');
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
            if (runningStatus(row.data.Status) && owner.view.FRunning===true) running.add(owner);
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
      const before=await process.GetState();
      need(String(before?.Number)===process_id && runningStatus(before.Status),'The native process stopped or changed');
      const fresh=cancellableTargets();
      need(fresh.length===touched.length && fresh.every((e,i)=>e===touched[i]),'The active node processes changed');
      assertUnblocked();
      effect=true;
      // This is the shared handler for mniCancel and the stop icon on one process row.
      await progress.DoActionStop(record);
      return await settle(touched,async nodes=>{
        const state=await process.GetState();
        need(String(state?.Number)===process_id,'The native process changed');
        return state.Status===4 && nodes.every(e=>e.status===2)?'cancelled':null;
      },assertGraph,{process_status:4});
    }

    if (mode==='deactivate_subnodes'){
      need(target.kind==='modelgeneric','The selected node is not a submodel');
      const unit=await children(data),flow=await unit.WorkFlow,connections=await unit.Connections;
      const {all}=await inventory(flow);
      const inner=await Promise.all(all.map(async data=>({data,id:await guid(data)})));
      const active=new Set((await readStatuses(inner)).filter(e=>e.status===4).map(e=>e.node_id));
      const outer=JSON.stringify(await readStatuses(entries));
      need(typeof connections?.DeactivateAllAsync==='function' && typeof flow?.DeactivateAllAsync==='function',
        'The submodel deactivation command is unavailable');
      assertDispatch(entries);
      effect=true;
      // The subnode menu scopes both commands to this submodel.
      await connections.DeactivateAllAsync();
      assertDispatch(entries);
      await flow.DeactivateAllAsync();
      return await settle(inner,nodes=>nodes.every(e=>!active.has(e.node_id) || e.status===2)?'completed':null,async ()=>{
        assertGraph();
        need(JSON.stringify(await readStatuses(entries))===outer,'The outer scenario changed during subnode deactivation');
      });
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
      return {regularIds,edges};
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
    if (mode==='deactivate_node' || mode==='deactivate_all'){
      const all=mode==='deactivate_all',affected=all?entries:[...walk([node_id],false)].map(key=>byId.get(key));
      const ancestors=all?[]:[...walk([node_id],true)].filter(key=>key!==node_id).map(key=>byId.get(key));
      const observed=[...new Set([...affected,...ancestors])];
      const before=await readStatuses(observed);
      const prior=new Map(before.map(e=>[e.node_id,e.status]));
      assertDispatch(observed);
      if (all ? before.every(e=>e.status!==4) : prior.get(node_id)!==4)
        return result('SUCCEEDED',{...ids,result:'unchanged',nodes:before});
      need(all ? typeof workflow.DeactivateAllAsync==='function' :
        Number.isInteger(timing) && typeof data.Deactivate==='function' && await data.Locked===false,
      'The native deactivation command is unavailable');
      await assertUnchanged();
      need(JSON.stringify(await readStatuses(observed))===JSON.stringify(before),'The server activation states changed before dispatch');
      assertDispatch(observed);
      effect=true;
      // The canvas command targets FWorkFlow only, keeping module connections intact.
      if (all) await workflow.DeactivateAllAsync();
      else await data.Deactivate(timing);
      const mustDeactivate=all?before.filter(e=>e.status===4).map(e=>e.node_id):[node_id];
      return await settle(observed,nodes=>{
        const state=new Map(nodes.map(e=>[e.node_id,e.status]));
        need(ancestors.every(e=>state.get(e.id)===prior.get(e.id)),'An ancestor changed during deactivation');
        return mustDeactivate.every(key=>state.get(key)===2)?'completed':null;
      });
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
      return result('SUCCEEDED',{...ids,result:'unchanged',nodes:before});

    const riskPlan=async ()=>{
      const risky=new Map(),manifest=[];
      let remaining=200-entries.length;
      const scan=async ({data,id,kind,view},depth,regular)=>{
        manifest.push([depth,id,kind]);
        if (kind==='modelgeneric'){
          need(depth<16,'The submodel graph exceeds the supported depth');
          const unit=await children(data);
          const {all,regular}=await inventory(await unit.WorkFlow);
          remaining-=all.length;
          need(remaining>=0,'The combined node inventory exceeds 200 nodes');
          for (const child of all) await scan({data:child,id:await guid(child),kind:vendorKind(await nativeIcon(child))},
            depth+1,regular.includes(child));
        } else if (riskyVendor.test(kind) || (regular && (!kind || kind==='nullvendor'))){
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

    const execute=bg.TBGProcessingMode?.pmExecute;
    const command=mode==='activate_all'?workflow.ActivateAll:mode==='activate_from'?workflow.ActivateFrom:data.Activate;
    need(Number.isInteger(timing) && Number.isInteger(execute) && typeof command==='function'
      && (!reactivating || typeof data.DeactivateNode==='function'),'Native Studio execution is unavailable');
    if (data) need(await data.Locked===false,'The selected node cannot be activated');
    const verifyRiskPlan=async ()=>{
      if (manifest.some(([depth])=>depth>0) || candidates.some(e=>e.kind==='modelgeneric')){
        const fresh=await riskPlan();
        need(JSON.stringify(fresh.manifest)===JSON.stringify(manifest)
          && JSON.stringify([...fresh.risky.keys()])===JSON.stringify([...risky.keys()]),
        'The nested execution graph changed before launch');
      }
    };
    await assertUnchanged();
    await verifyRiskPlan();
    need(JSON.stringify(await readStatuses(affected))===JSON.stringify(before),'The server activation states changed before launch');
    assertDispatch(affected);
    effect=true;
    if (reactivating){
      await data.DeactivateNode(timing);
      await assertUnchanged();
      await verifyRiskPlan();
      const current=await readStatuses(affected);
      need(current.every(e=>restarts.has(e.node_id) || e.status===prior.get(e.node_id)) &&
        current.find(e=>e.node_id===node_id)?.status===2,'The branch did not settle with its dependencies unchanged');
      assertDispatch(affected);
    }
    let launchError=false;
    try {
      if (mode==='activate_from') await command.call(workflow,data,execute,timing);
      else await command.call(target?data:workflow,execute,timing);
    } catch {launchError=true;}
    return await settle(affected,nodes=>{
      const failed=nodes.some(e=>e.status===3 && (restarts.has(e.node_id) ||
        (launchError?prior.get(e.node_id)!==3:prior.get(e.node_id)!==4)));
      const complete=nodes.every(e=>!goals.includes(e.node_id) || e.status===4 || (mode==='activate_all' && e.status<2));
      if (launchError && !failed) return null;
      return failed?'failed':complete?'completed':null;
    });
  } catch {
    return result(effect?'AMBIGUOUS':'NOT_APPLIED',{}, {
      code:effect?'SCENARIO_EXECUTION_UNCONFIRMED':'SCENARIO_EXECUTION_PREFLIGHT',
      message:effect?'Inspect the original scenario and Processes before any further execution.':
        refusal??'The original scenario or node preconditions could not be verified.',
    });
  }
}
