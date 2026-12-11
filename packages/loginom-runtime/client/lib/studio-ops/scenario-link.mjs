import {readNodeTargetLinkValidation} from '../executor.mjs';
import {NODE_TYPES} from '../node-contracts.mjs';
import {samePlacementGraph} from '../node-placement.mjs';
import {readGraph} from '../node-target-browser.mjs';

const id = {type:'string', pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const identity = {document_id:id, workflow_id:id, source_node_id:id, target_node_id:id};
const input = {operation_id:id, ...identity};
const portIndex = {type:'integer', minimum:0, maximum:Number.MAX_SAFE_INTEGER};
const ports = {output_port:portIndex, input_port:portIndex};
const output = {...identity, ...ports};
const objectShape = properties => ({type:'object', additionalProperties:false, properties, required:Object.keys(properties)});
const portAddedCode = 'SCENARIO_LINK_INPUT_ADDED';
const portAddedOutput = {...output,code:{const:portAddedCode},port_added:{const:true},link_created:{const:false}};

export const scenarioLinkOp = {
  tool:{
    name:'dock_scenario_link',
    description:'Connect table ports in the prepared scenario. Use exact node IDs and zero-based logical output_port and input_port from the graph (default 0). The target input must be free. Set add_input:true with the next input_port to allow one Input_Add click. A port_added receipt with link_created:false confirms only the new port. Re-read the graph after the action and inspect the original operation_id if the outcome is uncertain.',
    inputSchema:{...objectShape(input), properties:{...input,...ports,add_input:{type:'boolean'}}},
    annotations:{readOnlyHint:false, destructiveHint:false, idempotentHint:true, openWorldHint:false},
  },
  action:{action_key:'scenario.link', revision:'1', capability:'scenario.link', timeout_ms:30_000,
    output_schema:{oneOf:[objectShape(output),objectShape(portAddedOutput)]}},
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
    if (request.add_input && request.input_port===undefined) throw Error('Specify the next logical input_port to allow Input_Add');
    const {operation_id,output_port=0,input_port=0,add_input=false,...ids} = request;
    const parameters = {...ids,output_port,input_port,add_input};
    const url = new URL(loginomUrl);
    const checkpoint = {sourceOperation:prepared.operation_id, sessionId:metadata.sessionId,
      account:state.loginom_account, origin:url.origin, pathname:url.pathname, build:state.target.loginom_build,
      request:{document_id:request.document_id, workflow_ref:state.workflow_ref}};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters}};
  },
  browserCode: task => `(${connectScenarioPorts.toString()})(page,${JSON.stringify(task)},${readGraph.toString()},${samePlacementGraph.toString()},${readNodeTargetLinkValidation.toString()},${inspectScenarioPorts.toString()},${JSON.stringify(NODE_TYPES)},${JSON.stringify(portAddedCode)})`,
  validateReceipt(operation,outcome) {
    if (outcome.status!=='SUCCEEDED') return;
    const {add_input,...expected}=operation.parameters;
    if (Object.entries(expected).some(([key,value])=>outcome.output[key]!==value))
      throw Error('The verified link differs from the admitted endpoints');
    if (outcome.output.code===portAddedCode && (!add_input || !outcome.effect_possible || outcome.phase!=='port_added'))
      throw Error('The added input differs from the admitted operation');
  },
  uncertainCode:'SCENARIO_LINK_UNCONFIRMED',
  inspectInstruction:'Read the active scenario graph again and inspect the original operation before making another link change.',
};

async function connectScenarioPorts(page,task,readGraph,sameGraph,readValidation,inspectPorts,types,portAddedCode) {
  let effectPossible=false, held=false, binding, viewport, before, nodes;
  let inputAdded=false, dropStarted=false, rejected=false;
  const {add_input,...output}=task.parameters;
  const {source_node_id:source,target_node_id:target,output_port,input_port}=output;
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
  const result=(status,error=null,portOnly=false)=>({
    status, action_key:'scenario.link', action_revision:'1', operation_id:task.operationId,
    phase:status==='SUCCEEDED' && !portOnly?'verified':inputAdded?'port_added':effectPossible?'unverified':rejected?'rejected':'preconditions',
    effect_possible:effectPossible, cleanup_complete:status!=='AMBIGUOUS', error, trace:[],
    output:status==='SUCCEEDED'?(portOnly?{...output,code:portAddedCode,port_added:true,link_created:false}:output)
      :inputAdded?{input_port,port_added:true}:{},
  });
  const endpoint=(snapshot,id,ports,index)=>{
    const node=snapshot.nodes.find(node=>node.ref.node_id===id);
    const binding=snapshot.native_bindings.find(binding=>binding.node_id===id);
    const kinds=ports==='outputs'?'output_kinds':'input_kinds';
    const nativeIndex=binding?.[ports]?.[index];
    if (!node || node.locked || !Number.isInteger(nativeIndex) || (binding[kinds]?.[index]??'data')!=='data')
      throw Error('Both selected table ports must be observable and unlocked');
    return {id,tid:binding.label,index:nativeIndex};
  };
  const nodesFor=snapshot=>[endpoint(snapshot,source,'outputs',output_port),endpoint(snapshot,target,'inputs',input_port)];
  const inspect=async(options={})=>page.evaluate(inspectPorts,{task,nodes,...options});
  const finish=async outcome=>{
    if (!viewport) return outcome;
    try {
      if (!await viewport.evaluate(original=>original.restore())) throw Error('The original viewport could not be restored');
      return outcome;
    } catch {
      return {...result('AMBIGUOUS',{code:'SCENARIO_LINK_VIEW_UNCONFIRMED',message:'The original viewport could not be restored'}),
        output:outcome.phase==='verified'?{...outcome.output,link_created:true,...(inputAdded?{port_added:true}:{})}:outcome.output};
    } finally {
      await viewport.dispose().catch(()=>{});
    }
  };
  const revealPorts=async(adding=false)=>{
    const points=await inspect({geometry:true,adding});
    if (points.target && (adding || points.source)) return points;
    viewport??=await page.evaluateHandle(inspectPorts,{task,captureViewport:true});
    const revealed=await inspect({geometry:true,adding,binding:viewport,reveal:true});
    if (!revealed.target || (!adding && !revealed.source)) throw Error('Both table ports must be visible and reachable');
    return revealed;
  };
  const exact=({source:s,output,target:t,input})=>s===source && output===output_port && t===target && input===input_port;
  try {
    remaining();
    before=await read();
    if (!before.interaction_ready) throw Error('The active diagram is busy');
    const original=before.links.filter(exact);
    if (!original.length) {
      if (before.links.length+before.foreign_links.length+(before.variable_links?.length??0)>=400)
        throw Error('The active diagram has reached the 400-link limit');
      if (before.links.some(link=>link.target===target && link.input===input_port))
        throw Error('The selected table input is already occupied');
      const downstream=new Set([target]);
      for (const id of downstream) for (const link of before.links) if (link.source===id) downstream.add(link.target);
      if (downstream.has(source)) throw Error('The selected ports would create a cycle');
    }

    const targetBinding=before.native_bindings.find(node=>node.node_id===target);
    if (add_input && input_port===targetBinding?.inputs?.length) {
      const targetNode=before.nodes.find(node=>node.ref.node_id===target);
      if (!targetNode?.other_ports?.includes('Input_Add') || !targetBinding.inputs.length
        || targetBinding.input_kinds?.some(kind=>kind!=='data'))
        throw Error('The selected node has no observable table Input_Add');
      nodes=[endpoint(before,source,'outputs',output_port),{id:target,tid:targetBinding.label}];
      await revealPorts(true);
      if (!sameGraph(before,await read())) throw Error('The diagram changed before Input_Add');
      const {target:plus}=await inspect({geometry:true,adding:true,checkAdd:true});
      if (!plus) throw Error('Input_Add is not reachable');
      remaining();
      effectPossible=true;
      await page.mouse.click(plus.x,plus.y);
      for (;;) {
        remaining();
        const after=await read();
        const grown=after.native_bindings.find(node=>node.node_id===target);
        if (grown?.inputs.length===input_port+1) {
          const grownNode=after.nodes.find(node=>node.ref.node_id===target);
          const byIndex=(a,b)=>a.localeCompare(b,'en',{numeric:true});
          const previousPorts=targetNode.other_ports.toSorted(byIndex);
          const currentPorts=[...new Set([...grownNode.other_ports,'Input_Add'])].sort(byIndex);
          // Input_Add can move numbered service inputs one slot while retaining their native identities.
          const shiftedPorts=new Map();
          for (const [i,port] of previousPorts.entries()) {
            const numberedInput=/^(Input_\w+-)(\d+)$/.exec(port);
            if (!numberedInput) continue;
            const shifted=numberedInput[1]+(Number(numberedInput[2])+1);
            if (currentPorts[i]===shifted) shiftedPorts.set(shifted,port);
          }
          const restoreVariableIndexes=node=>node.variable_inputs?{variable_inputs:node.variable_inputs.map(port=>
            port.kind==='variables' && shiftedPorts.has('Input_Var-'+port.native_index)
              ?{...port,native_index:port.native_index-1}:port)}:{};
          const trimmed={...after,nodes:after.nodes.map(node=>node.ref.node_id===target?{...node,inputs:node.inputs.slice(0,-1),
            other_ports:currentPorts.map(port=>shiftedPorts.get(port)??port).sort(),...restoreVariableIndexes(node)}:node),
            native_bindings:after.native_bindings.map(node=>node.node_id===target?{...node,inputs:node.inputs.slice(0,-1),...restoreVariableIndexes(node)}:node)};
          if (!sameGraph(before,trimmed)) throw Error('The diagram changed beyond the requested added input');
          const endpoints=nodesFor(after);
          const added=await inspect({nodes:endpoints});
          inputAdded=true;
          if (added.incoming.length) throw Error('The added table input is already occupied');
          before=after;
          break;
        }
        if (!sameGraph(before,after)) throw Error('The diagram changed while observing Input_Add');
        await page.waitForTimeout(Math.min(50,remaining()));
      }
    }

    nodes=nodesFor(before);
    const existing=await inspect();
    if (original.length===1 && original[0].native_link_guid && existing.incoming.length===1
      && existing.incoming[0]===original[0].native_link_guid) return result('SUCCEEDED');
    if (original.length || existing.incoming.length) throw Error('The selected table input is already occupied');

    const current=await revealPorts();
    await page.mouse.move(current.source.x,current.source.y);
    const stable=await read();
    if (!sameGraph(before,stable)) throw Error('The diagram changed before the link gesture');
    binding=await page.evaluateHandle(inspectPorts,{task,nodes,geometry:true,capture:true});
    const points=await binding.evaluate(value=>value.ports);
    if (points.incoming.length || !points.target || points.source?.x!==current.source.x || points.source.y!==current.source.y)
      throw Error('The ports changed before the link gesture');
    const context={request:task.request,dom_epoch:stable.dom_epoch,nodes};
    const parameters={source_port:{kind:'data',index:nodes[0].index},target_port:{kind:'data',index:nodes[1].index}};
    remaining();
    effectPossible=true;
    held=true;
    await page.mouse.down();
    await binding.evaluate(value=>value.stopObservingPress?.());
    await inspect({binding});
    await page.mouse.move(points.target.x,points.target.y,{steps:16});
    let destination=points.target, moved=false;
    const waitForMask=async observed=>{
      if (!observed.masked) return false;
      await page.waitForTimeout(Math.min(50,remaining()));
      return true;
    };
    for (;;) {
      remaining();
      if (await waitForMask(await inspect({binding}))) continue;
      let validation;
      try {
        validation=await readValidation(page,context,parameters);
      } catch (error) {
        if (await waitForMask(await inspect({binding}))) continue;
        throw error;
      }
      if (validation.state==='rejected') {
        rejected=true;
        throw Error('Studio rejected the table ports');
      }
      if (validation.state==='pending') {
        await page.waitForTimeout(Math.min(50,remaining()));
        continue;
      }
      if (!validation.target_ready || validation.point.x!==destination.x || validation.point.y!==destination.y) {
        if (await waitForMask(await inspect({binding}))) continue;
        if (moved) throw Error('The exact table target is not ready');
        destination=validation.point;
        await page.mouse.move(destination.x,destination.y);
        moved=true;
        continue;
      }
      // The form can be masked again between validation and release.
      if (!await waitForMask(await inspect({binding,drop:destination}))) break;
    }
    remaining();
    dropStarted=true;
    await page.mouse.up();
    held=false;

    for (;;) {
      remaining();
      // Recheck the graph and native identity together after any interrupted observation.
      const after=await read().catch(()=>null);
      if (after) {
        const added=after.links.filter(exact);
        const preserved={...after,links:after.links.filter(link=>!exact(link))};
        const targetBefore=before.nodes.find(node=>node.ref.node_id===target);
        // Auto-labelled Join changes its title when the second input is connected.
        if (added.length===1 && targetBefore.type==='transform.join_data' && input_port===1) {
          preserved.nodes=after.nodes.map(node=>node.ref.node_id===target?{...node,label:targetBefore.label}:node);
          preserved.native_bindings=after.native_bindings.map(node=>node.node_id===target?{...node,label:nodes[1].tid}:node);
        }
        if (!sameGraph(before,preserved))
          throw Error('An unrelated part of the diagram changed');
        remaining();
        const native=await inspect({nodes:nodesFor(after)}).catch(()=>null);
        if (added.length===1 && added[0].native_link_guid && native?.incoming.length===1 && native.incoming[0]===added[0].native_link_guid) {
          remaining();
          return await finish(result('SUCCEEDED'));
        }
      }
      await page.waitForTimeout(Math.min(80,remaining()));
    }
  } catch (error) {
    if (held && binding) {
      let released=false;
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
        if (cancelled) {
          await page.mouse.up();
          released=true;
        }
      } catch {
        // An interrupted cancellation still leaves the original receipt pending.
      } finally {
        await binding.evaluate(original=>original.finishRelease?.()).then(()=>{if (released) held=false;}).catch(()=>{});
      }
    }
    const message=String(error.message).slice(0,200);
    const noDrop=!held && !dropStarted && (rejected || inputAdded);
    const unchanged=noDrop && await read().then(async after=>
      sameGraph(before,after) && !(await inspect({nodes:nodesFor(after)})).incoming.length).catch(()=>false);
    if (inputAdded && unchanged) return await finish(result('SUCCEEDED',null,true));
    if (rejected && unchanged) effectPossible=false;
    return await finish(result(effectPossible?'AMBIGUOUS':'NOT_APPLIED',{
      code:effectPossible?'SCENARIO_LINK_UNCONFIRMED':rejected?'SCENARIO_LINK_REJECTED':'SCENARIO_LINK_PREFLIGHT',message,
    }));
  } finally {
    if (binding) {
      await binding.evaluate(value=>value.stopObservingPress?.()).catch(()=>{});
      await binding.dispose().catch(()=>{});
    }
  }
}

function inspectScenarioPorts({task,nodes,geometry,capture,binding,drop,captureViewport,reveal,adding,checkAdd}) {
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
  if ((capture || checkAdd || drop) && diagram.FLinks.FCollection.length>=400)
    throw Error('The active diagram has reached the 400-link limit');
  if (binding && !reveal) {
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
  if (binding && !reveal && (binding.maskSeen || blockers.includes(form))) {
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
  if (captureViewport) {
    const root=graph.container, view=graph.view, {scale,translate}=view;
    const scroll={x:root.scrollLeft,y:root.scrollTop};
    if (![scale,translate?.x,translate?.y,scroll.x,scroll.y].every(Number.isFinite) || scale<=0)
      throw Error('The original viewport is unavailable');
    const translation={x:translate.x,y:translate.y};
    const original={root,graph,view,changed:false};
    original.restore=()=>{
      if (!original.changed) return true;
      if (root.ownerDocument!==document || main.Items.Workspace.getActiveTab()!==tab || tab.Controller?.Node?.data?.node!==workflow
        || tab.Controller.FController!==model || model.FDiagram!==diagram || diagram.FmxGraph!==graph
        || graph.container!==root || graph.view!==view || !root.isConnected || graph.isMouseDown) return false;
      if (view.scale!==scale || view.translate.x!==translation.x || view.translate.y!==translation.y) {
        if (typeof view.scaleAndTranslate==='function') view.scaleAndTranslate(scale,translation.x,translation.y);
        else view.setScale(scale);
      }
      root.scrollLeft=scroll.x;
      root.scrollTop=scroll.y;
      return view.scale===scale && view.translate.x===translation.x && view.translate.y===translation.y
        && root.scrollLeft===scroll.x && root.scrollTop===scroll.y;
    };
    return original;
  }
  const bind=(endpoint,kind,direction,add=false)=>{
    const tid=prefix+';Graph;'+endpoint.tid+';'+(add?'Input_Add':direction+'_Data-'+endpoint.index);
    const owners=diagram.FNodes.FCollection.filter(node=>node.FGuid===endpoint.id);
    const node=owners[0];
    const drawings=[...graph.container.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
    const matches=owners.length===1 && node.FLocked!==true ? node.FPorts.flatMap(group=>group.FCollection).filter(port=>{
      if (port.parent!==node || port.FCell?.parent!==node.FCell || port.FType!==kind || port.FSubType!==(add?10:1)
        || (!add && (!port.FGuid || !port.data))) return false;
      if (graph.view.getState(port.FCell)?.shape?.node===drawings[0]) return true;
      // Hover can replace a port's SVG. The complete graph reader verifies
      // the alternate drawing against the original native cell.
      const cached=receipt.nodeTargetPortIdentities?.get(port);
      return !add && cached?.tid===tid && cached.graph===graph && cached.node===node && cached.cell===port.FCell
        && cached.guid===port.FGuid && cached.data===port.data;
    }) : [];
    if (matches.length!==1 || drawings.length!==1)
      throw Error(direction+' table port ownership is unconfirmed ('+owners.length+' nodes, '+matches.length+' ports, '+drawings.length+' drawings)');
    const port=matches[0];
    return {node,port,cell:port.FCell,guid:port.FGuid,data:port.data,drawing:drawings[0]};
  };
  const endpoints=()=>[bind(nodes[0],1,'Output'),bind(nodes[1],0,'Input',adding)];
  if (reveal) {
    const root=graph.container, view=graph.view;
    if (binding?.root!==root || binding.graph!==graph || binding.view!==view || graph.isMouseDown || handler?.first)
      throw Error('The viewport changed before revealing the ports');
    const canvas=root.getBoundingClientRect();
    const left=Math.max(canvas.x,0)+3, top=Math.max(canvas.y,0)+3;
    const right=Math.min(canvas.x+canvas.width,innerWidth)-3, bottom=Math.min(canvas.y+canvas.height,innerHeight)-3;
    const bounds=()=>{
      const [source,target]=endpoints();
      const boxes=(adding?[target]:[source,target]).map(({drawing})=>drawing.getBoundingClientRect());
      return {x1:Math.min(...boxes.map(b=>b.x)),x2:Math.max(...boxes.map(b=>b.x+b.width)),
        y1:Math.min(...boxes.map(b=>b.y)),y2:Math.max(...boxes.map(b=>b.y+b.height))};
    };
    let {x1,x2,y1,y2}=bounds();
    const minScale=0.3855432894295314;
    if ((x2-x1>right-left || y2-y1>bottom-top) && view.scale>minScale) {
      binding.changed=true;
      view.setScale(minScale);
      ({x1,x2,y1,y2}=bounds());
    }
    const x=x1<left?x1-left:Math.max(0,x2-right);
    const y=y1<top?y1-top:Math.max(0,y2-bottom);
    if (x || y) {
      binding.changed=true;
      root.scrollLeft+=x;
      root.scrollTop+=y;
    }
  }
  const [source,target]=endpoints();
  if (checkAdd && (graph.isMouseDown || handler?.first)) throw Error('The diagram is busy before Input_Add');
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
    return visible(drawing) && hit && drawing.contains(hit)?{x,y}:null;
  };
  if (binding && !reveal) {
    const samePort=(original,current)=>original.node===current.node && original.port===current.port
      && original.cell===current.cell && original.guid===current.guid && original.data===current.data;
    if (!samePort(binding.source,source) || !samePort(binding.target,target) || incoming.length)
      throw Error('The table ports changed during the link gesture');
    if (drop) {
      if (handler.error!=null || handler.marker?.validState?.cell!==target.cell
        || diagram.FValidatedConnectionsCache?.FCache?.[source.cell.id]?.[target.cell.id]!==true)
        throw Error('The exact table target is not ready');
      const current=point(target,handler.currentState?.cell===target.cell?handler.selectedIcon?.node:null);
      if (!current) throw Error('Both table ports must be visible and reachable');
      if (current.x!==drop.x || current.y!==drop.y) throw Error('The exact table target is not ready');
    }
  }
  const ports={incoming,...(geometry?{source:adding?null:point(source),target:point(target)}:{})};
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
