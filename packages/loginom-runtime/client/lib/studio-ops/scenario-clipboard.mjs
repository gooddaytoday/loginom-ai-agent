import {NODE_TYPES} from '../node-contracts.mjs';
import {samePlacementGraph} from '../node-placement.mjs';
import {readGraph} from '../node-target-browser.mjs';
import {scenarioCloneNodeOp} from './scenario-clone-node.mjs';

const id={type:'string',pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const limits={nodes:200,links:400};
const ids=(minItems,maxItems)=>({type:'array',items:id,minItems,maxItems,uniqueItems:true});
const identity={document_id:id,workflow_id:id,node_ids:ids(1,limits.nodes)};
const shape=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});

export const scenarioClipboardOp={
  tool:{
    name:'dock_scenario_clipboard',
    description:'Copy and paste one or more non-system nodes within the active writable scenario, preserving incoming and internal connections. Use document_id and workflow_id from dock_prepare and exact node_ids from dock_workspace_observe. Inspect the original operation_id if the outcome is uncertain.',
    inputSchema:shape({operation_id:id,...identity}),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
  },
  action:{action_key:'scenario.clipboard',revision:'1',capability:'scenario.clipboard',timeout_ms:60_000,
    output_schema:shape({...identity,pasted_node_ids:ids(1,limits.nodes),pasted_link_ids:ids(0,limits.links)})},
  enabled:scenarioCloneNodeOp.enabled,
  connectionGuard:'in-receipt',
  prepare(input,context) {
    if (new Set(input.node_ids).size!==input.node_ids.length) throw Error('Copy/Paste requires unique node IDs');
    return scenarioCloneNodeOp.prepare({...input,node_ids:[...input.node_ids].sort()},context);
  },
  browserCode:task=>`(${pasteNodes})(page,${JSON.stringify({...task,limits,types:NODE_TYPES})},${readGraph},${samePlacementGraph},${clipboardSurface})`,
  validateReceipt({parameters},{status,output}) {
    if (status!=='SUCCEEDED') return;
    if (output.document_id!==parameters.document_id || output.workflow_id!==parameters.workflow_id
      || JSON.stringify(output.node_ids)!==JSON.stringify(parameters.node_ids)
      || output.pasted_node_ids.length!==parameters.node_ids.length
      || new Set(output.pasted_node_ids).size!==output.pasted_node_ids.length
      || output.pasted_node_ids.some(id=>parameters.node_ids.includes(id))
      || new Set(output.pasted_link_ids).size!==output.pasted_link_ids.length)
      throw Error('Copy/Paste receipt does not match the requested nodes');
  },
  uncertainCode:'SCENARIO_PASTE_UNCONFIRMED',
  inspectInstruction:'Read the active scenario graph again and inspect this operation before attempting another Paste.',
};

async function pasteNodes(page,task,readGraph,sameGraph,inspectSurface) {
  const {parameters}=task, requested=new Set(parameters.node_ids);
  const nodeId=node=>node.ref.node_id;
  const key={action_key:'scenario.clipboard',action_revision:'1',operation_id:task.operationId};
  let pastePossible=false;
  const read=async()=>{
    for (;;) {
      const remaining=task.deadline-Date.now();
      if (remaining<=0) throw Error('The Copy/Paste verification deadline elapsed');
      try {
        const snapshot=await readGraph(page,task,inspectSurface);
        if (snapshot?.interaction_ready) {
          const {sourceSelected:surface,...graph}=snapshot;
          return {surface,graph};
        }
      } catch (error) {
        if (!pastePossible || !/Graph is blocked|Node identity is not rendered|Node label is not bound|Visible port identity is not rendered/.test(error.message))
          throw error;
      }
      await page.waitForTimeout(Math.min(80,remaining));
    }
  };
  // Match each target's type and native input wiring, including internal edges
  // whose source must be a pasted node, and external edges whose source stays fixed.
  const wiring=(nodes,links)=>{
    const types=new Map(nodes.map(node=>[nodeId(node),node.type]));
    return nodes.map(node=>{
      const incoming=links.filter(link=>link.target===nodeId(node)).map(link=>{
        const {source,output,input}=link;
        const from=types.has(source) ? ['copy',types.get(source)] : ['existing',source,output.guid];
        return JSON.stringify([from,output.kind,output.index,input.kind,input.index]);
      }).sort();
      return JSON.stringify([node.type,incoming]);
    }).sort();
  };
  try {
    const {graph:before,surface}=await read();
    const originals=new Map(before.nodes.map(node=>[nodeId(node),node]));
    const sources=parameters.node_ids.map(id=>originals.get(id));
    if (originals.size!==before.nodes.length || sources.some(node=>!node || node.boundary_role
      || node.type==='variables.user' || surface.systemIds.includes(nodeId(node))))
      throw Error('Select existing non-system nodes in the prepared graph');
    // An internal connection also targets a requested node. Count it once.
    const incoming=before.nativeLinks.filter(link=>requested.has(link.target));
    const visibleLinkCount=before.links.length+(before.variable_links?.length??0)+before.foreign_links.length;
    if (before.nodes.length+requested.size>task.limits.nodes
      || Math.max(visibleLinkCount,before.nativeLinks.length)+incoming.length>task.limits.links)
      throw Error('The graph has no room for the pasted nodes and their incoming connections');

    // Mark dispatch uncertain before crossing the browser boundary. Only an
    // explicit refusal from the guarded command proves Paste did not start.
    pastePossible=true;
    const dispatch=await page.evaluate(inspectSurface,{task,stamp:surface.stamp,command:'paste'});
    if (dispatch?.refused) {
      pastePossible=false;
      throw Error(dispatch.refused);
    }
    if (dispatch?.dispatched!==true) throw Error('The native Paste dispatch was not confirmed');

    const {graph:after,surface:afterSurface}=await read();
    const added=after.nodes.filter(node=>!originals.has(nodeId(node)));
    const addedIds=new Set(added.map(nodeId));
    if (added.length!==requested.size || addedIds.size!==added.length
      || JSON.stringify([...addedIds].sort())!==JSON.stringify(afterSurface.selectedIds))
      throw Error('Paste did not leave exactly the new nodes selected');
    const oldLinkIds=new Set(before.nativeLinks.map(link=>link.id));
    const newLinks=after.nativeLinks.filter(link=>!oldLinkIds.has(link.id));
    const newLinkIds=new Set(newLinks.map(link=>link.id));
    const newDrawings=new Set(newLinks.map(link=>link.tid).filter(Boolean));
    const oldNodes=after.nodes.filter(node=>originals.has(nodeId(node)));
    const oldDrawing=link=>!newLinkIds.has(link.native_link_guid);
    const preserved={...after,nodes:oldNodes,nativeLinks:after.nativeLinks.filter(link=>oldLinkIds.has(link.id)),
      links:after.links.filter(oldDrawing),foreign_links:after.foreign_links.filter(tid=>!newDrawings.has(tid))};
    for (const kind of ['variable_links','rest_connection_links']) {
      const links=after[kind]?.filter(oldDrawing);
      if (links?.length) preserved[kind]=links;
      else delete preserved[kind];
    }
    if (!sameGraph(before,preserved) || oldNodes.some(node=>node.position.x!==originals.get(nodeId(node)).position.x))
      throw Error('Paste changed an existing node, connection or annotation');
    if (newLinks.length!==incoming.length || newLinks.some(link=>!addedIds.has(link.target))
      || JSON.stringify(wiring(sources,incoming))!==JSON.stringify(wiring(added,newLinks)))
      throw Error('Pasted node types or incoming connections differ from the selected nodes');
    if (Date.now()>=task.deadline) throw Error('The Copy/Paste verification deadline elapsed');
    return {...key,status:'SUCCEEDED',phase:'verified',effect_possible:true,cleanup_complete:true,error:null,trace:[],
      output:{...parameters,pasted_node_ids:[...addedIds],pasted_link_ids:[...newLinkIds]}};
  } catch (error) {
    return {...key,status:pastePossible?'AMBIGUOUS':'NOT_APPLIED',phase:pastePossible?'unverified':'preconditions',
      effect_possible:pastePossible,cleanup_complete:!pastePossible,trace:[],output:{},
      error:{code:pastePossible?'SCENARIO_PASTE_UNCONFIRMED':'SCENARIO_PASTE_PREFLIGHT',message:String(error.message).slice(0,240)}};
  }
}

function clipboardSurface({task,command,stamp}) {
  const {request}=task, prep=globalThis.__loginomDockPreparationV1, app=globalThis.bg?.app;
  const receipt=prep?.receipts?.get(task.sourceOperation), owner=receipt?.stepSession;
  const workflow=receipt?.stepWorkflowNode??receipt?.nodeTargetWorkflowNode;
  const main=app?.Application?.FInstance?.FMainForm, conn=main?.FMapTree?.FServerConnection;
  const card=main?.Items?.Workspace?.getActiveTab(), model=card?.Controller?.FController;
  const activeWorkflow=card?.Controller?.Node?.data?.node;
  const prefix=request.workflow_ref.prefix;
  const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
  const [tab,...otherTabs]=exact(request.workflow_ref.tab_tid);
  const visible=e=>e?.isConnected && e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0
    && getComputedStyle(e).visibility!=='hidden';
  const refuse=message=>{
    if (command) return {refused:message};
    throw Error(message);
  };
  if (Date.now()>=task.deadline || location.origin!==task.origin || location.pathname!==task.pathname
    || app?.Version!==task.build || prep?.document!==document || prep.id!==request.document_id
    || prep.stepActivation || [...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced)
    || prep.connectionGuard?.get(task.sessionId)?.pending
    || receipt?.phase!=='verified' || receipt.workflowId!==request.workflow_ref.workflow_id
    || JSON.parse(receipt.request).session!==task.sessionId || !(workflow instanceof app.WorkFlowTreeNode)
    || activeWorkflow!==workflow || !owner || conn?.Connected!==true || !conn.Session || main.FReconnecting===true
    || owner.connection!==conn || owner.nativeSession!==conn.Session || owner.remote!==conn.FRemoteSession
    || owner.local!==conn.FSession || owner.account!==task.account || conn.UserName!==task.account
    || receipt.packageNode?.ReadOnly!==false || !tab || otherTabs.length || tab!==receipt.tab || !tab.classList.contains('x-tab-active'))
    return refuse('The original writable Studio workflow is unavailable');

  let pkg=activeWorkflow;
  for (let depth=0;pkg && !(pkg instanceof app.PackageTreeNode) && depth<32;depth++) pkg=pkg.ParentNode;
  if (pkg!==receipt.packageNode) return refuse('Prepared package identity changed');
  const file=pkg.PackageFileName;
  const path=typeof file==='string' && file ? '/'+file.replaceAll('\\','/').replace(/^\/+/, '') : null;
  if (path!==task.packagePath || path!==receipt.boundPackagePath) return refuse('Prepared package path changed');
  const navigation=[...document.querySelectorAll('[data-tid^='+JSON.stringify(prefix+';cnrNaviMode;b.s_')+']')];
  if (navigation.length!==request.workflow_ref.navigation_path.length || navigation.some((element,i)=>{
    const crumb=request.workflow_ref.navigation_path[i];
    return element.getAttribute('data-tid')!==crumb.tid || element.textContent.trim()!==crumb.label;
  })) return refuse('Workflow navigation changed');

  const diagram=model?.FDiagram, graph=diagram?.FmxGraph, form=model?.FView?.el?.dom;
  const [canvas,...otherCanvases]=exact(prefix+';ModelForm;cmpDiagram');
  if (!(model instanceof app.ModelForm) || !canvas || otherCanvases.length || canvas!==graph?.container
    || !form?.contains(canvas) || !visible(canvas)) return refuse('The active scenario canvas is unavailable');
  const windows='[role="dialog"],[role="alertdialog"],[aria-modal="true"],.x-window,.bg-dialog,.x-message-box,.x-mask,.x-mask-msg,.bg-mask-message';
  const blocked=[...document.querySelectorAll(windows)].some(element=>{
    if (!visible(element)) return false;
    const picker=element.closest('[data-tid="OpenDialogForm"]');
    return ![...prep.receipts.values()].some(r=>picker && r.openDialogElement===picker && r.openDialog?.hidden===true);
  });
  if (blocked || canvas.closest('.x-masked') || graph.isMouseDown || graph.cellEditor?.editingCell
    || model.FSynchronizeCount>0 || graph.model?.updateLevel>0
    || model.FCreateDraggedNodeStarted!==false || model.FDraggingOverGraph!==false || model.FDraggedNode)
    return command ? refuse('The scenario canvas is busy') : null;

  const nodes=diagram.FNodes?.FCollection, links=diagram.FLinks?.FCollection, notes=diagram.FAnnotation?.FCollection;
  if (!Array.isArray(nodes) || nodes.length>task.limits.nodes || !Array.isArray(links) || links.length>task.limits.links
    || !Array.isArray(notes)) return refuse('The native diagram inventory is unavailable or exceeds graph limits');
  const byCell=new Map(nodes.map(node=>[node.FCell,node]));
  const selectedIds=graph.getSelectionCells().map(cell=>byCell.get(cell)?.FGuid??null).sort();
  const systemIds=nodes.filter(node=>node===diagram.GenericInputNode || node===diagram.GenericOutputNode
    || node.FIconCls==='bg-vendor-icon-modelvariables' || globalThis.mx?.Graph?.IsSideNode?.(node)).map(node=>node.FGuid);
  const byId=new Map(nodes.map(node=>[node.FGuid,node]));
  const portIdentity=(port,direction)=>{
    const node=port?.parent;
    const orderPort=direction===0 ? node?.FOrderInputPort : node?.FOrderOutputPort;
    const index=port?.FPortIndex??(port===orderPort?0:node?.FPorts?.[direction]?.FCollection?.indexOf(port));
    if (!node || byId.get(node.FGuid)!==node || port.FType!==direction || port.FCell?.parent!==node.FCell
      || !Number.isInteger(port.FSubType) || !Number.isInteger(index) || index<0)
      throw Error('Native link port identity is unavailable');
    return {kind:port.FSubType,index,guid:port.FGuid??null};
  };
  const nativeLinks=links.map(link=>{
    const {FGuid:id,FSourcePort:from,FTargetPort:to,FCell}=link;
    const output=portIdentity(from,1), input=portIdentity(to,0);
    const shape=graph.view.getState(FCell)?.shape?.node;
    const drawing=canvas.contains(shape) ? shape : null;
    return {id,source:from.parent.FGuid,output,target:to.parent.FGuid,input,tid:drawing?.getAttribute('data-tid')??null,drawing};
  });
  if (nativeLinks.some(link=>typeof link.id!=='string' || !link.id)
    || new Set(nativeLinks.map(link=>link.id)).size!==nativeLinks.length) return refuse('Native link identities are unavailable');
  nativeLinks.sort((a,b)=>a.id.localeCompare(b.id));
  const annotations=notes.map(note=>{
    const {x,y,width,height}=note.FCell.geometry;
    return [note.FGuid,note.FRawValue,note.FStyleNum,x,y,width,height];
  }).sort();
  const inventory=JSON.stringify([
    nodes.map(node=>[node.FGuid,node.FIconCls,node.FLabel?.FRawValue,node.FCell?.geometry?.x,node.FCell?.geometry?.y]).sort(),
    nativeLinks.map(({drawing,...link})=>link),annotations,
  ]);
  if (!command) return ()=>({links:nativeLinks,annotations,sourceSelected:{stamp:inventory,selectedIds,systemIds}});
  if (inventory!==stamp) return refuse('The graph changed before Copy/Paste');
  const requested=task.parameters.node_ids;
  const selected=requested.map(id=>byId.get(id));
  if (selected.some(node=>!node || systemIds.includes(node.FGuid))) return refuse('A requested node is unavailable for Copy/Paste');

  const button=(name,method)=>{
    const component=model.Items?.[name];
    const [element,...others]=exact(prefix+';ModelForm;'+name);
    return element && !others.length && form.contains(element) && component?.el?.dom===element
      && component.scope===model && typeof component.handler==='function'
      && component.handler===app.ModelForm.prototype[method] ? component : null;
  };
  const copy=button('btnCopy','OnCopyClick'), paste=button('btnPaste','OnPaste');
  const clipboard=app.ModelNodesClipboard;
  if (!copy || !paste || !model.FWorkFlow || typeof clipboard?.GetBuffer!=='function'
    || typeof diagram.SelectItems!=='function' || typeof diagram.GetSelectedNodes!=='function'
    || typeof diagram.GetSelectedAnnotations!=='function') return refuse('Native Copy/Paste controls are unavailable');
  diagram.SelectItems(selected,[]);
  const actual=diagram.GetSelectedNodes();
  if (actual.length!==selected.length || actual.some(node=>!selected.includes(node))
    || graph.getSelectionCells().length!==selected.length || diagram.GetSelectedAnnotations().length || copy.disabled!==false)
    return refuse('Studio did not select the requested nodes for Copy');
  const data=actual.map(node=>node.GetData());
  copy.handler.call(model,copy);
  const buffer=clipboard.GetBuffer();
  if (buffer?.WorkFlow!==model.FWorkFlow || buffer.Cut || buffer.Annotations?.length!==0
    || buffer.Nodes?.length!==data.length || buffer.Nodes.some((item,i)=>!item || item!==data[i])
    || paste.disabled!==false || Date.now()>=task.deadline)
    return refuse('The native clipboard did not confirm the requested Copy');
  const accepted=paste.handler.call(model,paste);
  if (accepted===undefined && task.build==='7.4.2') return refuse('Studio refused the native Paste command');
  // The native handler resolves after CopyItems, ArrangeItems and selection.
  return Promise.resolve(accepted).then(()=>({dispatched:true}));
}
