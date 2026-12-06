import {readNodeTargetLinkValidation} from '../executor.mjs';
import {NODE_TYPES} from '../node-contracts.mjs';
import {samePlacementGraph} from '../node-placement.mjs';
import {readGraph} from '../node-target-browser.mjs';

const id = {type:'string', pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const identity = {document_id:id, workflow_id:id, source_node_id:id, target_node_id:id};
const input = {operation_id:id, ...identity};
const output = {...identity, output_port:{const:0}, input_port:{const:0}};
const objectShape = properties => ({type:'object', additionalProperties:false, properties, required:Object.keys(properties)});

export const scenarioLinkOp = {
  tool:{
    name:'dock_scenario_link',
    description:'Connect existing table output 0 to a free table input 0 in the active prepared scenario. Use document_id and workflow_id from dock_prepare and exact source_node_id and target_node_id from dock_workspace_observe. Use this for a link alone, including before configuration. Re-read the graph after the action. Inspect the original operation_id if the outcome is uncertain.',
    inputSchema:objectShape(input),
    annotations:{readOnlyHint:false, destructiveHint:false, idempotentHint:true, openWorldHint:false},
  },
  action:{action_key:'scenario.link', revision:'1', capability:'scenario.link', timeout_ms:30_000, output_schema:objectShape(output)},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,{studioWorkspace}) {
    const {metadata,loginomUrl} = studioWorkspace;
    const prepared = metadata.workspacePreparation;
    const state = prepared?.state;
    if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==request.document_id
      || state.workflow_ref?.workflow_id!==request.workflow_id || metadata.workflowRef?.workflow_id!==request.workflow_id
      || !state.loginom_account || state.package_ref?.read_only!==false)
      throw Error('The active writable workflow must match the identities from dock_prepare');
    if (request.source_node_id===request.target_node_id) throw Error('Use two distinct existing nodes');
    const {operation_id,...parameters} = request;
    const url = new URL(loginomUrl);
    const checkpoint = {sourceOperation:prepared.operation_id, sessionId:metadata.sessionId,
      account:state.loginom_account, origin:url.origin, pathname:url.pathname, build:state.target.loginom_build,
      request:{document_id:request.document_id, workflow_ref:state.workflow_ref}};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters}};
  },
  browserCode: task => `(${connectScenarioPorts.toString()})(page,${JSON.stringify(task)},${readGraph.toString()},${samePlacementGraph.toString()},${readNodeTargetLinkValidation.toString()},${inspectScenarioPorts.toString()},${JSON.stringify(NODE_TYPES)})`,
  validateReceipt(operation,outcome) {
    if (outcome.status==='SUCCEEDED' && Object.entries(operation.parameters).some(([key,value])=>outcome.output[key]!==value))
      throw Error('The verified link differs from the admitted endpoints');
  },
  uncertainCode:'SCENARIO_LINK_UNCONFIRMED',
  inspectInstruction:'Read the active scenario graph again and inspect the original operation before making another link change.',
};

async function connectScenarioPorts(page,task,readGraph,sameGraph,readValidation,inspectPorts,types) {
  let effectPossible=false, held=false, binding;
  const {source_node_id:source,target_node_id:target}=task.parameters;
  const remaining=()=>{
    const ms=task.deadline-Date.now();
    if (ms<=0) throw Error('The link verification deadline elapsed');
    return ms;
  };
  const read=async()=>{
    const snapshot=()=>readGraph(page,{...task,types,read_bindings:true,track_link_guids:true});
    try { return await snapshot(); } catch (error) {
      if (!String(error.message).includes('Graph is blocked')) throw error;
      // Studio can mask the diagram while committing the single link.
      // Wait for that readback without repeating the gesture.
      await page.waitForFunction(()=>![...document.querySelectorAll('[role="dialog"],.bg-mask-message,.x-mask-msg')]
        .some(e=>e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0 && getComputedStyle(e).visibility!=='hidden'),
      null,{timeout:remaining()});
      return snapshot();
    }
  };
  const result=(status,error=null)=>({
    status, action_key:'scenario.link', action_revision:'1', operation_id:task.operationId,
    phase:status==='SUCCEEDED'?'verified':effectPossible?'unverified':'preconditions',
    effect_possible:effectPossible, cleanup_complete:status!=='AMBIGUOUS', error, trace:[],
    output:status==='SUCCEEDED'?{...task.parameters,output_port:0,input_port:0}:{},
  });
  try {
    remaining();
    const before=await read();
    if (!before.interaction_ready) throw Error('The active diagram is busy');
    const endpoint=(id,ports)=>{
      const node=before.nodes.find(node=>node.ref.node_id===id);
      const binding=before.native_bindings.find(binding=>binding.node_id===id);
      const kinds=ports==='outputs'?'output_kinds':'input_kinds';
      if (!node || node.locked || binding?.[ports]?.[0]!==0 || (binding[kinds]?.[0]??'data')!=='data')
        throw Error('Both existing table ports 0 must be observable and unlocked');
      return {id,tid:binding.label};
    };
    const nodes=[endpoint(source,'outputs'),endpoint(target,'inputs')];
    const inspect=async(geometry,binding,drop)=>page.evaluate(inspectPorts,{task,nodes,geometry,binding,drop});
    const exact=({source:s,output,target:t,input})=>s===source && output===0 && t===target && input===0;
    const original=before.links.filter(exact);
    const current=await inspect(!original.length);
    if (original.length===1 && original[0].native_link_guid && current.incoming.length===1
      && current.incoming[0]===original[0].native_link_guid) return result('SUCCEEDED');
    if (original.length || current.incoming.length) throw Error('Table input 0 is already occupied');

    await page.mouse.move(current.source.x,current.source.y);
    const stable=await read();
    if (!sameGraph(before,stable)) throw Error('The diagram changed before the link gesture');
    binding=await page.evaluateHandle(inspectPorts,{task,nodes,geometry:true,capture:true});
    const points=await binding.evaluate(value=>value.ports);
    if (points.incoming.length || points.source.x!==current.source.x || points.source.y!==current.source.y)
      throw Error('The ports changed before the link gesture');
    const context={request:task.request,dom_epoch:stable.dom_epoch,nodes};
    const parameters={source_port:{kind:'data',index:0},target_port:{kind:'data',index:0}};
    remaining();
    effectPossible=true;
    held=true;
    await page.mouse.down();
    await binding.evaluate(value=>value.stopObservingPress?.());
    await inspect(false,binding);
    await page.mouse.move(points.target.x,points.target.y,{steps:16});
    let destination=points.target, moved=false;
    const waitForMask=async observed=>{
      if (!observed.masked) return false;
      await page.waitForTimeout(Math.min(50,remaining()));
      return true;
    };
    for (;;) {
      remaining();
      if (await waitForMask(await inspect(false,binding))) continue;
      let validation;
      try {
        validation=await readValidation(page,context,parameters);
      } catch (error) {
        if (await waitForMask(await inspect(false,binding))) continue;
        throw error;
      }
      if (validation.state==='rejected') throw Error('Studio rejected the table ports');
      if (validation.state==='pending') {
        await page.waitForTimeout(Math.min(50,remaining()));
        continue;
      }
      if (!validation.target_ready || validation.point.x!==destination.x || validation.point.y!==destination.y) {
        if (await waitForMask(await inspect(false,binding))) continue;
        if (moved) throw Error('The exact table target is not ready');
        destination=validation.point;
        await page.mouse.move(destination.x,destination.y);
        moved=true;
        continue;
      }
      // The form can be masked again between validation and release.
      if (!await waitForMask(await inspect(false,binding,destination))) break;
    }
    remaining();
    await page.mouse.up();
    held=false;

    for (;;) {
      remaining();
      // Recheck the graph and native identity together after any interrupted observation.
      const after=await read().catch(()=>null);
      if (after) {
        const added=after.links.filter(exact);
        if (!sameGraph(before,{...after,links:after.links.filter(link=>!exact(link))}))
          throw Error('An unrelated part of the diagram changed');
        remaining();
        const native=await inspect(false).catch(()=>null);
        if (added.length===1 && added[0].native_link_guid && native?.incoming.length===1 && native.incoming[0]===added[0].native_link_guid) {
          remaining();
          return result('SUCCEEDED');
        }
      }
      await page.waitForTimeout(Math.min(80,remaining()));
    }
  } catch (error) {
    if (held && binding) {
      try {
        const cancelled=await binding.evaluate(original=>{
          const {root,graph,diagram,source,handler,gesture}=original;
          if (!gesture) return false;
          const {delegation}=gesture;
          if (root.ownerDocument!==document || !root.isConnected || graph.container!==root
            || diagram.FmxGraph!==graph || graph.connectionHandler!==handler
            || diagram.FHandlers?.FConnectionHandler?.FDelegationHandler!==delegation
            || !graph.isMouseDown || !handler?.first || handler.previous?.cell!==source.cell
            || delegation.FMouseDown!==true || gesture.first!==handler.first
            || typeof handler.reset!=='function') return false;
          // Reset the bound drag without sending Escape to the focused window.
          handler.reset();
          if (handler.first) return false;
          graph.isMouseDown=false;
          delegation.FMouseDown=false;
          // Consume release events before they reach a dialog or the diagram.
          const events=['pointerup','mouseup','click'];
          const suppress=event=>{
            if (event.button!==0) return;
            event.preventDefault();
            event.stopImmediatePropagation();
          };
          for (const type of events) window.addEventListener(type,suppress,true);
          original.finishRelease=()=>{
            for (const type of events) window.removeEventListener(type,suppress,true);
          };
          return true;
        });
        if (cancelled) await page.mouse.up();
      } catch {
        // An interrupted cancellation still leaves the original receipt pending.
      } finally {
        await binding.evaluate(original=>original.finishRelease?.()).catch(()=>{});
      }
    }
    return result(effectPossible?'AMBIGUOUS':'NOT_APPLIED',{
      code:effectPossible?'SCENARIO_LINK_UNCONFIRMED':'SCENARIO_LINK_PREFLIGHT', message:String(error.message).slice(0,240),
    });
  } finally {
    if (binding) {
      await binding.evaluate(value=>value.stopObservingPress?.()).catch(()=>{});
      await binding.dispose().catch(()=>{});
    }
  }
}

function inspectScenarioPorts({task,nodes,geometry,capture,binding,drop}) {
  const {request}=task, prep=globalThis.__loginomDockPreparationV1, app=globalThis.bg?.app;
  const receipt=prep?.receipts?.get(task.sourceOperation), owner=receipt?.stepSession;
  const workflow=receipt?.stepWorkflowNode??receipt?.nodeTargetWorkflowNode;
  const main=app?.Application?.FInstance?.FMainForm, conn=main?.FMapTree?.FServerConnection;
  const tab=main?.Items?.Workspace?.getActiveTab(), model=tab?.Controller?.FController;
  const diagram=model?.FDiagram, graph=diagram?.FmxGraph;
  const prefix=request.workflow_ref.prefix;
  if (Date.now()>=task.deadline || location.origin!==task.origin || location.pathname!==task.pathname
    || app?.Version!==task.build || prep?.document!==document || prep.id!==request.document_id
    || prep.stepActivation || [...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced)
    || prep.connectionGuard?.get(task.sessionId)?.pending
    || receipt?.phase!=='verified' || receipt.workflowId!==request.workflow_ref.workflow_id
    || JSON.parse(receipt.request).session!==task.sessionId
    || !owner || conn?.Connected!==true || !conn.Session || main.FReconnecting===true
    || owner.connection!==conn || owner.nativeSession!==conn.Session || owner.remote!==conn.FRemoteSession
    || owner.local!==conn.FSession || owner.account!==task.account || conn.UserName!==task.account
    || receipt.packageNode?.ReadOnly!==false || !workflow || tab?.Controller?.Node?.data?.node!==workflow
    || !(model instanceof app.ModelForm) || graph?.container?.getAttribute('data-tid')!==prefix+';ModelForm;cmpDiagram')
    throw Error('The original writable Studio diagram is unavailable');
  const visible=e=>e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0 && getComputedStyle(e).visibility!=='hidden';
  const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
  const form=model.FView?.el?.dom;
  const handler=graph.connectionHandler;
  const delegation=diagram.FHandlers?.FConnectionHandler?.FDelegationHandler;
  if (binding) {
    const [activeTab,...otherTabs]=exact(request.workflow_ref.tab_tid);
    const [root,...otherRoots]=exact(prefix+';ModelForm;cmpDiagram');
    if (binding.prep!==prep || binding.receipt!==receipt || binding.owner!==owner || binding.workflow!==workflow
      || binding.tab!==tab || binding.model!==model
      || binding.diagram!==diagram || binding.graph!==graph || binding.form!==form || binding.root!==root
      || otherRoots.length || root!==graph.container || !root.isConnected
      || !activeTab || otherTabs.length || activeTab!==receipt.tab || !activeTab.isConnected || !activeTab.classList.contains('x-tab-active'))
      throw Error('The Studio diagram changed during the link gesture');
    if (!graph.isMouseDown || !handler?.first || handler.previous?.cell!==binding.source.cell || delegation?.FMouseDown!==true)
      throw Error('The native link gesture is no longer held');
    if (binding.handler!==handler || binding.gesture?.first!==handler.first || binding.gesture.delegation!==delegation)
      throw Error('The native link gesture changed');
  }
  const activeBlocker=e=>{
    if (!visible(e)) return false;
    // The superseded package-open receipt still owns the retained picker.
    const picker=e.closest('[data-tid="OpenDialogForm"]');
    const component=picker && globalThis.Ext?.getCmp?.(picker.id);
    return !(component?.$className==='bg.filedialog.view.OpenDialogForm' && component.el?.dom===picker && component.hidden===true
      && [...prep.receipts.values()].some(r=>r.openDialogElement===picker && r.openDialog===component));
  };
  const windowSelector='[role="dialog"],[role="alertdialog"],[aria-modal="true"],.x-window,.bg-dialog,.x-mask-msg,[data-tid$=";WizrdMCF"]';
  const blockers=[...document.querySelectorAll(windowSelector+',.bg-mask-message')].filter(activeBlocker);
  // Loginom marks the ModelForm element itself while refreshing its graph.
  if (binding && (binding.maskSeen || blockers.includes(form))) {
    const forms=exact(prefix+';ModelForm');
    if (forms.length!==1 || forms[0]!==form || !form.isConnected || !form.contains(graph.container))
      throw Error('The active ModelForm mask owner changed');
    if (blockers.length===1 && blockers[0]===form && form.classList.contains('bg-mask-message') && !form.matches(windowSelector)) {
      binding.maskSeen=true;
      return {masked:true};
    }
  }
  if (blockers.length)
    throw Error('Close the Studio dialog before linking table ports');
  const bind=(endpoint,kind,direction)=>{
    const tid=prefix+';Graph;'+endpoint.tid+';'+direction+'_Data-0';
    const owners=diagram.FNodes.FCollection.filter(node=>node.FGuid===endpoint.id);
    const node=owners[0];
    const drawings=[...graph.container.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
    const matches=owners.length===1 && node.FLocked!==true ? node.FPorts.flatMap(group=>group.FCollection).filter(port=>{
      if (port.parent!==node || port.FCell?.parent!==node.FCell || port.FType!==kind || port.FSubType!==1) return false;
      if (graph.view.getState(port.FCell)?.shape?.node===drawings[0]) return true;
      // Hover can replace a port's SVG. The complete graph reader verifies
      // the alternate drawing against the original native cell.
      const cached=receipt.nodeTargetPortIdentities?.get(port);
      return cached?.tid===tid && cached.graph===graph && cached.node===node && cached.cell===port.FCell
        && cached.guid===port.FGuid && cached.data===port.data;
    }) : [];
    if (matches.length!==1 || drawings.length!==1)
      throw Error(direction+' table port ownership is unconfirmed ('+owners.length+' nodes, '+matches.length+' ports, '+drawings.length+' drawings)');
    const port=matches[0];
    return {node,port,cell:port.FCell,guid:port.FGuid,data:port.data,drawing:drawings[0]};
  };
  const source=bind(nodes[0],1,'Output'), target=bind(nodes[1],0,'Input');
  const incoming=(target.cell.edges??[]).map(cell=>{
    const links=diagram.FLinks.FCollection.filter(link=>link.FCell===cell);
    if (links.length!==1 || !links[0].FGuid || cell.target!==target.cell) throw Error('The input link identity is unavailable');
    return cell.source===source.cell && source.cell.edges?.includes(cell) ? links[0].FGuid : null;
  });
  const point=({drawing},dragIcon)=>{
    const box=drawing.getBoundingClientRect(), x=box.x+box.width/2, y=box.y+box.height/2;
    let hit=document.elementFromPoint(x,y);
    // The verified drag's selected icon can sit directly over the bound input.
    if (hit && dragIcon?.contains(hit))
      hit=document.elementsFromPoint(x,y).find(element=>!dragIcon.contains(element));
    if (!visible(drawing) || !hit || !drawing.contains(hit)) throw Error('Both table ports must be visible and reachable');
    return {x,y};
  };
  if (binding) {
    const samePort=(original,current)=>original.node===current.node && original.port===current.port
      && original.cell===current.cell && original.guid===current.guid && original.data===current.data;
    if (!samePort(binding.source,source) || !samePort(binding.target,target) || incoming.length)
      throw Error('The table ports changed during the link gesture');
    if (drop) {
      if (handler.error!=null || handler.marker?.validState?.cell!==target.cell
        || diagram.FValidatedConnectionsCache?.FCache?.[source.cell.id]?.[target.cell.id]!==true)
        throw Error('The exact table target is not ready');
      const current=point(target,handler.currentState?.cell===target.cell?handler.selectedIcon?.node:null);
      if (current.x!==drop.x || current.y!==drop.y) throw Error('The exact table target is not ready');
    }
  }
  const ports={incoming,...(geometry?{source:point(source),target:point(target)}:{})};
  if (!capture) return ports;
  const original={prep,receipt,owner,workflow,tab,model,diagram,graph,form,root:graph.container,handler,source,target,ports};
  if (graph.isMouseDown || handler?.first || typeof handler?.mouseDown!=='function' || typeof handler.fireEvent!=='function')
    throw Error('The native connection handler cannot observe a new press');

  // START is also emitted by programmatic starts. Record it inside the native mouseDown that consumes the trusted port event.
  const {mouseDown,fireEvent}=handler;
  const ownMouseDown=Object.hasOwn(handler,'mouseDown'), ownFireEvent=Object.hasOwn(handler,'fireEvent');
  const currentDelegation=()=>diagram.FHandlers?.FConnectionHandler?.FDelegationHandler;
  let press, started, starts=0;
  function observeStart(event,...args) {
    if (this===handler && event?.getName?.()==='start') {
      starts++;
      original.gesture=undefined;
      if (press && starts===1 && this.first && event.getProperty('state')?.cell===source.cell) {
        started={press,first:this.first};
        const result=fireEvent.call(this,event,...args);
        // Studio creates the port delegation while handling START.
        started.delegation=currentDelegation();
        return result;
      }
    }
    return fireEvent.call(this,event,...args);
  }
  function observeMouseDown(sender,mouseEvent) {
    const event=mouseEvent?.getEvent?.();
    if (this!==handler || sender!==graph || this.first || !event?.isTrusted || mouseEvent.isConsumed()
      || !event.eventPhase || !['pointerdown','mousedown'].includes(event.type) || event.button!==0
      || !source.drawing.contains(event.target)) return mouseDown.call(this,sender,mouseEvent);
    press=event;
    try {
      const result=mouseDown.call(this,sender,mouseEvent);
      if (starts===1 && started?.press===event && this.first===started.first && mouseEvent.isConsumed()
        && started.delegation?.FMouseDown===true && currentDelegation()===started.delegation)
        original.gesture=started;
      return result;
    } finally { press=undefined; }
  }
  const timer=setTimeout(()=>original.stopObservingPress(),Math.max(0,task.deadline-Date.now()));
  original.stopObservingPress=()=>{
    clearTimeout(timer);
    if (handler.mouseDown===observeMouseDown) {
      if (ownMouseDown) handler.mouseDown=mouseDown;
      else delete handler.mouseDown;
    }
    if (handler.fireEvent===observeStart) {
      if (ownFireEvent) handler.fireEvent=fireEvent;
      else delete handler.fireEvent;
    }
  };
  try {
    handler.fireEvent=observeStart;
    handler.mouseDown=observeMouseDown;
  } catch (error) {
    original.stopObservingPress();
    throw error;
  }
  return original;
}
