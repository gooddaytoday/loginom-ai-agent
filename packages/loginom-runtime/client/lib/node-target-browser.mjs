import { createHash } from 'node:crypto';
import { withBrowserReceipt, makeCapabilityCode } from './executor.mjs';
import { NODE_TYPES, NODE_POSITION_MIN } from './node-contracts.mjs';
import {activatePreparedWorkflow,needsPreparedWorkflowActivation} from './node-workflow-activation.mjs';
import {bindAddOnlyDrop,readAddOnlyDrop,settleAddOnlyDrop} from './node-add-only-window.mjs';
import {exportPaletteScroll} from './text-export-palette.mjs';
import {schemaRowCountEvent} from './schema-row-counts.mjs';
import {layoutPosition,nodeFootprint} from './node-layout.mjs';
import {readNodeGroup} from './node-group.mjs';
import {clientErrorNote} from './client-error-window.mjs';
import {nodePlacementViewport,nodePlacementPoint,nodePlacementPosition,nodePlacementGap,nodePlacementOverflow,revealNodePlacement,samePlacementGraph} from './node-placement.mjs';

// Read cached graph objects and rendered SVG only. Never dereference the data
// proxy or call Loginom server methods. GUID + prepared document/workflow is the
// identity; labels and native port indexes are rebound on every observation.
export async function readGraph(page, task) {
  // Reuse completed browser receipts, not captions alone, to recognize a
  // source renamed by our own wizard completion in this prepared workflow.
  const finishes=[...(page[Symbol.for('loginom-dock.operation-receipts.v1')]?.values()??[])]
    .filter(text=>/"wizard_(?:finish|execute)_graph_verified"/.test(text)).map(text=>JSON.parse(text)).filter(r=>r.state==='completed'&&r.outcome?.status==='SUCCEEDED'&&r.outcome.action_key==='ui.act'&&r.outcome.cleanup_complete===true)
    .map(r=>({context:r.outcome.output?.prepared_node_context,trace:r.outcome.trace}));
  return page.evaluate(({ request, types, origin, build, read_bindings=false, window_blocker_selector,
    track_link_guids=false, finishes, step_rebaseline=false, read_only=false, include_native_links=false, capture_input_for, snapshot_details=false, reopened, release_node }) => {
    const fail = message => { throw new Error(message); };
    const preparation = globalThis.__loginomDockPreparationV1;
    if (location.origin !== origin || globalThis.bg?.app?.Version !== build || preparation?.document !== document
      || preparation.id !== request.document_id) fail('Prepared graph document changed');
    const record = [...preparation.receipts.values()].find(r => r.workflowId === request.workflow_ref.workflow_id && r.phase === 'verified');
    const exact = value => document.querySelectorAll('[data-tid=' + JSON.stringify(value) + ']');
    const active = exact(request.workflow_ref.tab_tid);
    if (!record || active.length !== 1 || active[0] !== record.tab || !active[0].classList.contains('x-tab-active')) fail('Prepared workflow changed');
    const visible = e => e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0 && getComputedStyle(e).visibility !== 'hidden';
    const blocked = selector => [...document.querySelectorAll(selector)].some(visible);
    // An embedded wizard has its own breadcrumbs in the original tab.
    if (window_blocker_selector && blocked(window_blocker_selector)) fail('Graph is blocked by a native window');
    const crumbs = [...document.querySelectorAll('[data-tid^=' + JSON.stringify(request.workflow_ref.prefix + ';cnrNaviMode;b.s_') + ']')];
    const path=request.workflow_ref.navigation_path;
    if(path.some((c,i)=>c.tid!==crumbs[i]?.getAttribute('data-tid')||c.label!==crumbs[i]?.textContent.trim())
      ||crumbs.length!==path.length&&(!release_node||crumbs.length!==path.length+1))fail('Workflow navigation changed');
    if (blocked('[role="dialog"],.bg-mask-message,.x-mask-msg')) fail('Graph is blocked');
    const app = bg.app, card = app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab();
    let ancestor = card.Controller.Node?.data?.node, packageNode = null, workflowNode = null;
    for (let i=0;ancestor && i<32;i++,ancestor=ancestor.ParentNode) {
      if (!workflowNode && app.WorkFlowTreeNode && ancestor instanceof app.WorkFlowTreeNode) workflowNode=ancestor;
      if (ancestor instanceof app.PackageTreeNode) {packageNode=ancestor;break;}
    }
    if (packageNode !== record.packageNode) fail('Prepared package identity changed');
    if(reopened){
      const form=app.Application.FInstance.FMainForm, map=form.FMapTree, c=map?.FServerConnection;
      const file=packageNode?.PackageFileName;
      const path=typeof file==='string'&&file?'/'+file.replaceAll('\\','/').replace(/^\/+/, ''):null;
      if(!workflowNode||workflowNode!==card.Controller.Node?.data?.node||c?.Connected!==true||form.FReconnecting===true
        ||c!==record.openConnection||c.Session!==record.openServerSession||c.UserName!==reopened.account
        ||path!==reopened.path||map.PackageNodes?.Count!==1||packageNode.ReadOnly!==reopened.read_only
        ||[...document.querySelectorAll('.x-window,.bg-dialog,.x-message-box,[data-tid$=";WizrdMCF;btnClose"]')].some(e=>
          visible(e)&&!(e===record.openDialogElement&&record.openDialog?.hidden===true)))fail('Reopened workspace identity changed');
    }
    const model = card.Controller.FController, diagram = model.FDiagram, graph = diagram?.FmxGraph;
    const containers = exact(request.workflow_ref.prefix + ';ModelForm;cmpDiagram');
    if (!(model instanceof app.ModelForm) || containers.length !== 1 || graph?.container !== containers[0] || !visible(containers[0])) fail('Graph model/DOM binding unavailable');
    // Retain the cached UI tree identity for the later embedded node wizard.
    // Older hosts without this native class still support the graph driver,
    // but cannot enter a bound composite node configuration.
    if (record.nodeTargetWorkflowNode && record.nodeTargetWorkflowNode !== workflowNode) fail('Prepared workflow object changed');
    const collection = diagram.FNodes?.FCollection;
    if (!Array.isArray(collection) || collection.length > 200) fail('Graph node bound exceeded');
    if(crumbs.length!==path.length){
      // Release may inspect the original canvas with its own node still
      // selected. Bind the extra breadcrumb to the native active tree node.
      const crumb=crumbs.at(-1),component=globalThis.Ext?.getCmp?.(crumb.id);
      const selected=card.Controller.Node?.data?.node;
      const matches=collection.filter(node=>node.FGuid===release_node.node_id);
      if(!path.length||release_node.document_id!==preparation.id||release_node.workflow_id!==record.workflowId
        ||!workflowNode||workflowNode!==record.nodeTargetWorkflowNode
        ||!app.ModelNodeTreeNode||!(selected instanceof app.ModelNodeTreeNode)||selected.ParentNode!==workflowNode
        ||selected.FGuid!==release_node.node_id||matches.length!==1||!matches[0].data||matches[0].data!==selected.FModelNode
        ||component?.el?.dom!==crumb||component?._node?.data?.node!==selected
        ||!crumb.getAttribute('data-tid')?.startsWith(path.at(-1).tid+'>'))fail('Workflow navigation changed');
    }
    const nodeTypes=Object.values(types);
    if(read_only&&snapshot_details){
      const nativeLinks=diagram.FLinks?.FCollection;
      if(model.FCreateDraggedNodeStarted!==false||model.FDraggingOverGraph!==false||model.FDraggedNode
        ||!Array.isArray(nativeLinks)||nativeLinks.length>400)return null;
      const ports=new Map(),tablePorts=new Set();
      const nodes=collection.map(node=>{
        const nativeLabel=node.FLabel,geometry=node.FCell?.geometry;
        if(!node.FGuid||nativeLabel?.parent!==node||nativeLabel.FCell?.parent!==node.FCell
          ||typeof nativeLabel.FRawValue!=='string'||!Number.isFinite(geometry?.x)||!Number.isFinite(geometry?.y))
          fail('Native snapshot node identity unavailable');
        const descriptors=[], ordinals=new Map();
        const body=graph.view.getState(node.FCell)?.shape?.node;
        const tid=body&&containers[0].contains(body)?body.getAttribute('data-tid'):null;
        for(const group of node.FPorts??[])for(const port of group.FCollection??[]){
          if(port.parent!==node)continue;
          ports.set(port,node);
          if(!port.FGuid||port.FCell?.parent!==node.FCell||![0,1].includes(port.FType))continue;
          const direction=port.FType===0?'input':'output';
          const rendered=graph.view.getState(port.FCell)?.shape?.node;
          const portTid=rendered&&containers[0].contains(rendered)?rendered.getAttribute('data-tid'):null;
          const name=tid&&portTid?.startsWith(tid+';')?portTid.slice(tid.length+1):'';
          const kind=port.FSubType===3?'variables':port.FSubType===4?'control'
            :/^(Input|Output)_DataTree-/.test(name)?'tree':port.FSubType===1?'data':'service';
          if(kind==='data')tablePorts.add(port);
          const key=direction+'/'+kind,index=ordinals.get(key)??0;
          ordinals.set(key,index+1);
          descriptors.push({guid:port.FGuid,direction,kind,index,name});
          if(descriptors.length>100)fail('Graph port bound exceeded');
        }
        const boundary=diagram.FIsSubmodel===true&&(diagram.GenericInputNode===node?'input':diagram.GenericOutputNode===node?'output':null);
        const type=boundary==='output'?'control.supernode_output':nodeTypes.find(t=>t.type!=='control.supernode_output'&&t.icon_class===node.FIconCls)?.type??node.FIconCls;
        return {guid:node.FGuid,type,label:nativeLabel.FRawValue,position:{x:geometry.x,y:geometry.y},
          ports:descriptors,...(boundary?{boundary_role:boundary}:{})};
      });
      const verifiedExecutions=new Map();
      const links=nativeLinks.map(link=>{
        const {FSourcePort:output,FTargetPort:input}=link;
        const source=ports.get(output),target=ports.get(input);
        if(!source||!target||!output.FGuid||!input.FGuid)fail('Native snapshot link endpoints unavailable');
        const edge={source:source.FGuid,output:output.FGuid,target:target.FGuid,input:input.FGuid};
        if(!tablePorts.has(output)||!tablePorts.has(input))return edge;
        const receipt=preparation.schemaPortReceipts?.get(output);
        const connection=receipt?.launch?.outputs.get(link);
        if(!connection||receipt.workflow!==workflowNode||receipt.diagram!==diagram
          ||receipt.node!==source||receipt.nodeGuid!==source.FGuid||receipt.nodeCell!==source.FCell||receipt.nodeData!==source.data
          ||receipt.port_guid!==output.FGuid||receipt.portCell!==output.FCell||receipt.portData!==output.data
          ||connection.output!==output||connection.outputGuid!==output.FGuid
          ||connection.outputCell!==output.FCell||connection.outputData!==output.data
          ||connection.linkGuid!==link.FGuid||connection.linkCell!==link.FCell||connection.input!==input||connection.inputGuid!==input.FGuid
          ||connection.inputCell!==input.FCell||connection.inputData!==input.data||connection.owner!==target
          ||connection.ownerGuid!==target.FGuid||connection.ownerCell!==target.FCell||connection.ownerData!==target.data)return edge;
        if(!verifiedExecutions.has(receipt)){
          let current=false;
          try {
            if(preparation.schemaLaunches?.get(source.FGuid)===receipt.launch&&receipt.launch.current()){
              receipt.inspect({documentId:request.document_id,execution:receipt.execution,nodeData:source.data,schemaLaunch:receipt.launch},
                ok=>{if(!ok)fail('Execution receipt changed');},receipt.process);
              current=true;
            }
          }catch{}
          verifiedExecutions.set(receipt,current);
        }
        // A running or inactive output can still expose a newer process that invalidates its old receipt.
        if(!verifiedExecutions.get(receipt)||source.FStatus!==1||source.FRunning!==false||output.FStatus!==1)return edge;
        return {...edge,row_count_receipt:{
          execution_id:receipt.execution.execution_id,port_guid:receipt.port_guid,row_count:receipt.row_count,
          ...(receipt.execution_started_at!==undefined&&{execution_started_at:receipt.execution_started_at})}};
      });
      return {document:request.document_id,workflow:request.workflow_ref.workflow_id,nodes,links};
    }
    if (workflowNode && !read_only) {
      record.nodeTargetWorkflowNode=workflowNode;
      record.schemaDiagram=diagram;
    }
    const epochs=preparation.nodeTargetDomEpochs??{objects:new WeakMap(),next:0};
    if(!read_only)preparation.nodeTargetDomEpochs=epochs;
    const epoch=e=>{
      if(read_only)return epochs.objects.get(e)??0;
      if(!epochs.objects.has(e))epochs.objects.set(e,++epochs.next);
      return epochs.objects.get(e);
    };
    const domEpoch=epoch(containers[0]);
    const portIdentities=record.nodeTargetPortIdentities??new WeakMap();
    if(!read_only)record.nodeTargetPortIdentities=portIdentities;
    const stepPorts=[];
    const byTid = new Map(),variableByTid=new Map(),connectionPorts = new Map(),nativeBindings=[];
    const nativePorts=read_only&&include_native_links?new Map():null;
    const nodes = collection.map(n => {
      const dom = graph.view.getState(n.FCell)?.shape?.node, tid = dom?.getAttribute('data-tid');
      if (!tid || !containers[0].contains(dom) || !n.FGuid || !n.FCell?.geometry) fail('Node identity is not rendered');
      const labelElements = [...exact(tid + ';Label;Label')].filter(e=>containers[0].contains(e));
      // Loginom renders wrapping as <br> and spaces as &nbsp;. textContent
      // concatenates those lines; joining them would also corrupt long words
      // and literal whitespace. Read the original cached label of this GUID.
      const nativeLabel = n.FLabel;
      if (nativeLabel?.parent !== n || nativeLabel.FCell?.parent !== n.FCell
        || typeof nativeLabel.FRawValue !== 'string') fail('Cached node label identity unavailable');
      if (labelElements.length > 1 || (nativeLabel.FCell.visible === true
        && (labelElements.length !== 1 || graph.view.getState(nativeLabel.FCell)?.text?.node !== labelElements[0]
          || !containers[0].contains(labelElements[0]) || !visible(labelElements[0])))) fail('Node label is not bound to its rendered identity');
      const label = nativeLabel.FRawValue;
      const boundaryRole=diagram.FIsSubmodel===true&&(diagram.GenericInputNode===n?'input':diagram.GenericOutputNode===n?'output':null);
      const type=boundaryRole==='output'?'control.supernode_output':nodeTypes.find(t=>t.type!=='control.supernode_output'&&t.icon_class===n.FIconCls)?.type??n.FIconCls;
      if(boundaryRole&&(n.FIconCls!=='bg-vendor-icon-nullvendor'||!n.data
        ||(n.FPorts??[]).flatMap(g=>g.FCollection??[]).some(p=>p.parent!==n||p.FCell?.parent!==n.FCell||p.FType!==(boundaryRole==='input'?1:0))))fail('Submodel boundary identity changed');
      const inputs = [], outputs = [], allPorts=[],variableInputs=[],variableOutputs=[];
      for (const ports of n.FPorts ?? []) for (const p of ports.FCollection ?? []) {
        if(nativePorts&&p.parent===n&&p.FCell?.parent===n.FCell&&typeof p.FGuid==='string'&&p.FGuid)nativePorts.set(p,n.FGuid);
        const element = graph.view.getState(p.FCell)?.shape?.node;
        let ptid = element?.getAttribute('data-tid');
        let renderedPort=element;
        // Loginom 7.4.2 can expose a second SVG even on a newly created port,
        // retaining data-tid on the first element. Bind only a unique rendered
        // port whose live hit-test resolves to this exact native cell. Preserve
        // prior identity checks; never infer an index or repair the DOM.
        const previous=portIdentities.get(p);
        // Only the host's new-step read can rebind a manually renamed port.
        // Reuse the prior suffix and native identity, then prove the unique
        // current renderer hit just as for an ordinary alternate SVG.
        const renamedBetweenSteps=step_rebaseline&&previous&&previous.nodeTid!==tid
          &&/^(?:(?:Input|Output)_(?:Data(?:Tree)?|Var)-\d+|Input_ControlVar)$/.test(previous.tid.slice(previous.nodeTid.length+1));
        // Binning, regression, CrossTable, factor analysis, Replacement and Variables to Table can change captions after configuration,
        // leaving an alternate SVG without data-tid. Rebind only the same
        // native data port with its exact previous suffix; other types retain
        // the previous caption restriction and exact cached-TID lookup.
        const renamedBinning=['preprocessing.binning','preprocessing.coarse_classes'].includes(type) && previous && previous.nodeTid!==tid && p.FSubType===1;
        const renamedRegression=type==='datamining.lin_regression' && previous && previous.nodeTid!==tid && p.FSubType===1;
        const renamedCrossTable=type==='transform.cross_table' && previous && previous.nodeTid!==tid && p.FSubType===1;
        const renamedFactorAnalysis=type==='research.factor_analysis' && previous && previous.nodeTid!==tid && p.FSubType===1;
        // A bound Excel filename renames the node to its %Variable% caption.
        const renamedExcel=type==='imports.excel' && previous && previous.nodeTid!==tid && p.FSubType===1;
        const renamedReplacement=type==='transform.replace_columns' && previous && previous.nodeTid!==tid && p.FSubType===1;
        // Variables to Table captions itself «В столбцы: <variable> (+N)» once its variables are known (B10 13/1).
        const renamedVariablesTable=type==='variables.to_table' && previous && previous.nodeTid!==tid && p.FSubType===1;
        const renamedDataPort=renamedBinning || renamedRegression || renamedCrossTable || renamedFactorAnalysis || renamedExcel || renamedReplacement
          || renamedVariablesTable;
        // Its variables input is re-rendered under the same caption change.
        const renamedExcelVariable=type==='imports.excel' && previous && previous.nodeTid!==tid && p.FType===0 && p.FSubType===3;
        const renamedVariablePort=previous&&previous.nodeTid!==tid&&p.FType===1&&p.FSubType===3
          &&['bg-vendor-icon-calcvariables','bg-vendor-icon-datatovariables'].includes(n.FIconCls)
          &&finishes.some(({context,trace})=>context?.verified===true&&context.surface==='graph'
            &&context.document_id===request.document_id&&context.workflow_id===request.workflow_ref.workflow_id
            &&context.node_id===n.FGuid&&context.tid===tid
            &&trace?.some(e=>['wizard_finish_graph_verified','wizard_execute_graph_verified'].includes(e.event)
              &&e.previous_owner?.tid===request.workflow_ref.navigation_path.at(-1)?.tid+'>'+previous.nodeTid.slice((request.workflow_ref.prefix+';Graph;').length)
              &&e.node?.part==='body'&&e.node.node_label===tid.slice((request.workflow_ref.prefix+';Graph;').length)));
        // JavaScript's output AddPort is a service control, not a data port.
        // Its SVG may lack data-tid and it has no GUID; never grant it a port
        // identity or let it hide a previously bound data port or an edge.
        if(type==='programming.javascript' && p.FSubType===10 && p.FCell?.visible===true
          && p.FType===1 && p.FGuid==null && !previous && p.parent===n && p.FCell.parent===n.FCell
          && element && containers[0].contains(element) && (!ptid || ptid===tid+';Output_Add')
          && (p.FCell.edges==null || Array.isArray(p.FCell.edges) && p.FCell.edges.length===0)
          && (n.FPorts??[]).flatMap(group=>group.FCollection??[]).filter(port=>port.FType===1&&port.FSubType===10).length===1)continue;
        const variableRedraw=previous&&[3,4].includes(p.FSubType)&&(ptid!==previous.tid||[...exact(ptid)].filter(e=>containers[0].contains(e)).length!==1);
        let nativeRebound=false;
        if((!ptid||variableRedraw) && element && containers[0].contains(element) && visible(element)
          && p.FGuid && p.data && p.parent===n && p.FCell.parent===n.FCell
          && (!previous || (previous.graph===graph && previous.node===n && previous.cell===p.FCell
            && previous.guid===p.FGuid && previous.data===p.data && (previous.nodeTid===tid || renamedDataPort || renamedVariablePort || renamedExcelVariable || renamedBetweenSteps)
            && previous.type===p.FType && previous.subtype===p.FSubType))){
          const box=containers[0].getBoundingClientRect();
          const rendered=(previous&&!renamedDataPort&&!renamedVariablePort&&!renamedExcelVariable&&!renamedBetweenSteps?[...exact(previous.tid)]:[...containers[0].querySelectorAll('[data-tid]')]).filter(e=>{
            const candidate=e.getAttribute('data-tid');
            if(!containers[0].contains(e) || !visible(e) || !candidate?.startsWith(tid+';')
              || (!previous && !/^(Input|Output)_Data(?:Tree)?-\d+$/.test(candidate.slice(tid.length+1))
                /* D63: a variables port repainted without data-tid and with no bound identity: its own direction's Var suffix only. */
                && !(p.FSubType===3&&new RegExp('^'+(p.FType===1?'Output':'Input')+'_Var-\\d+$').test(candidate.slice(tid.length+1)))))return false;
            if(renamedBetweenSteps && (candidate.slice(tid.length+1)!==previous.tid.slice(previous.nodeTid.length+1)
              ||[...exact(candidate)].filter(e=>containers[0].contains(e)).length!==1))return false;
            if(renamedDataPort && (!/^(Input|Output)_Data-\d+$/.test(candidate.slice(tid.length+1)) || candidate.slice(tid.length+1)!==previous.tid.slice(previous.nodeTid.length+1)
              || p.FType!==(candidate.slice(tid.length+1).startsWith('Input_')?0:1)))return false;
            if(renamedVariablePort&&(!/^Output_Var-\d+$/.test(candidate.slice(tid.length+1))
              ||candidate.slice(tid.length+1)!==previous.tid.slice(previous.nodeTid.length+1)
              ||[...exact(candidate)].filter(e=>containers[0].contains(e)).length!==1))return false;
            if(renamedExcelVariable&&(!/^Input_Var-\d+$/.test(candidate.slice(tid.length+1))
              ||candidate.slice(tid.length+1)!==previous.tid.slice(previous.nodeTid.length+1)
              ||[...exact(candidate)].filter(e=>containers[0].contains(e)).length!==1))return false;
            if(!variableRedraw&&[...exact(candidate)].filter(e=>containers[0].contains(e)).length!==1)return false;
            const portBox=e.getBoundingClientRect();
            if(graph.getCellAt(portBox.x-box.x+containers[0].scrollLeft+portBox.width/2,
              portBox.y-box.y+containers[0].scrollTop+portBox.height/2)===p.FCell)return true;
            // Inside a submodel Loginom draws the graph 3 px away from its own coordinates, so at a small scale the hit misses a
            // port 6 px wide. Its place beside the body of the node is the same on the page and in the diagram, give or take the rounding.
            const own=graph.view.getState(p.FCell),owner=graph.view.getState(n.FCell),bodyBox=owner?.shape?.node?.getBoundingClientRect();
            return !!bodyBox&&[['x','width'],['y','height']].every(([at,size])=>{
              const centre=b=>b[at]+b[size]/2;return Math.abs(centre(portBox)-centre(bodyBox)-centre(own)+centre(owner))<=2;});
          });
          if(rendered.length===1){
            renderedPort=rendered[0];ptid=renderedPort.getAttribute('data-tid');nativeRebound=!!variableRedraw;
          }
        }
        if (p.FCell?.visible===true && (!ptid || !containers[0].contains(element))) fail('Visible port identity is not rendered: '+JSON.stringify({
          node_id:n.FGuid,port_id:p.FGuid??null,node_tid:tid,port_tid:ptid??null,
          element_present:!!element,element_in_graph:!!element&&containers[0].contains(element),
          previous_tid:previous?.tid??null,type:p.FType,subtype:p.FSubType}));
        if (!ptid || !containers[0].contains(element)) continue; // Hidden service ports are outside tabular phase.
        if(!ptid.startsWith(tid+';'))fail('Port identity belongs to another node');
        if(renderedPort.getAttribute('data-tid')===ptid && p.FGuid && p.data && p.parent===n && p.FCell.parent===n.FCell
          && (nativeRebound||[...exact(ptid)].filter(e=>containers[0].contains(e)).length===1)){
          const identity={graph,node:n,cell:p.FCell,guid:p.FGuid,data:p.data,nodeTid:tid,type:p.FType,subtype:p.FSubType,tid:ptid};
          if(!read_only){
            if(step_rebaseline)stepPorts.push([p,identity]);
            else portIdentities.set(p,identity);
          }
        }
        const suffix = ptid.slice(tid.length + 1), m = /^(Input|Output)_Data(Tree)?-(\d+)$/.exec(suffix);
        const variable=/^(Input|Output)_Var-(\d+)$/.exec(suffix),control=suffix==='Input_ControlVar';
        if([3,4].includes(p.FSubType)&&!variable&&!control)fail('Variable port native identity changed');
        if(variable||control){
          const direction=control?'Input':variable[1],kind=control?'control':'variables',nativeIndex=control?0:Number(variable[2]);
          if(!p.FGuid||!p.data||p.parent!==n||p.FCell.parent!==n.FCell
            ||p.FType!==(direction==='Input'?0:1)||p.FSubType!==(control?4:3)
            ||!nativeRebound&&[...exact(ptid)].filter(e=>containers[0].contains(e)).length!==1)fail('Variable port native identity changed');
          const descriptor={kind,port:0,port_guid:p.FGuid,native_index:nativeIndex};
          (direction==='Input'?variableInputs:variableOutputs).push(descriptor);
          variableByTid.set(ptid,{node:n.FGuid,direction,kind,port:p,descriptor});
        }
        if(type==='programming.javascript' && m && (p.FType!==(m[1]==='Input'?0:1) || p.FSubType!==1))fail('JavaScript data port has a foreign native type');
        if(m?.[2] && (!p.FGuid || !p.data || p.parent!==n || p.FCell.parent!==n.FCell
          || p.FType!==(m[1]==='Input'?0:1)))fail('Tree port native identity changed');
        allPorts.push(suffix);
        if (/^(Input|Output)_Connection-0$/.test(suffix) && p.parent===n && p.FCell.parent===n.FCell
          && [...exact(ptid)].filter(e=>containers[0].contains(e)).length===1)
          connectionPorts.set(ptid,{node:n,port:p});
        if (m) { (m[1] === 'Input' ? inputs : outputs).push(Number(m[3])); byTid.set(ptid, {node:n.FGuid,index:Number(m[3]),direction:m[1],kind:m[2]?'tree':'data',port:p}); }
      }
      inputs.sort((a,b)=>a-b);outputs.sort((a,b)=>a-b);
      for(const ports of [variableInputs,variableOutputs])for(const kind of ['variables','control']){
        const selected=ports.filter(p=>p.kind===kind).sort((a,b)=>a.native_index-b.native_index);
        if(new Set(selected.map(p=>p.native_index)).size!==selected.length||kind==='control'&&selected.length>1)fail('Ambiguous variable port indexes');
        selected.forEach((p,i)=>{p.port=i;});
      }
      const variablePorts=variableInputs.length||variableOutputs.length?{variable_inputs:variableInputs,variable_outputs:variableOutputs}:{};
      const kinds={};
      for(const [direction,indexes] of [['Input',inputs],['Output',outputs]]){
        const ports=[...byTid.values()].filter(p=>p.node===n.FGuid&&p.direction===direction);
        if(ports.some(p=>p.kind==='tree')){
          if(new Set(indexes).size!==indexes.length)fail('Ambiguous typed port indexes');
          kinds[direction.toLowerCase()+'_kinds']=indexes.map(index=>ports.find(p=>p.index===index).kind);
        }
      }
      nativeBindings.push({node_id:n.FGuid,label:tid.split(";Graph;")[1],inputs:[...inputs],outputs:[...outputs],...kinds,...variablePorts});
      for(const p of byTid.values())if(p.node===n.FGuid)p.index=(p.direction==='Input'?inputs:outputs).indexOf(p.index);
      return {ref:{document_id:request.document_id,workflow_id:request.workflow_ref.workflow_id,node_id:n.FGuid},type,label,...(boundaryRole?{boundary_role:boundaryRole}:{}),dom_epoch:epoch(dom),
        position:{x:n.FCell.geometry.x,y:n.FCell.geometry.y},inputs:inputs.map((_,i)=>i),outputs:outputs.map((_,i)=>i),...kinds,...variablePorts,
        other_ports:allPorts.filter(p=>! /^(Input|Output)_Data(?:Tree)?-\d+$/.test(p)).sort(),locked:n.FLocked===true};
    }).sort((a,b)=>a.ref.node_id.localeCompare(b.ref.node_id));
    const links=[],variable_links=[],foreign_links=[],foreignEnds=new Map(),rest_connection_links=[];
    const linkGuids=new Map();
    const nativeLinks=diagram.FLinks?.FCollection;
    const nativeInputs=capture_input_for&&Array.isArray(nativeLinks)&&nativeLinks.length<=400
      ?nativeLinks.filter(link=>link.FTargetPort?.parent?.FGuid===capture_input_for&&link.FTargetPort.FType===0&&link.FTargetPort.FSubType===1):[];
    let inputLink;
    if(track_link_guids&&Array.isArray(nativeLinks)&&nativeLinks.length<=400){
      for(const link of nativeLinks){
        const shape=link.FCell&&graph.view.getState(link.FCell)?.shape?.node;
        if(!shape||typeof link.FGuid!=='string'||!link.FGuid)continue;
        linkGuids.set(shape,linkGuids.has(shape)?null:link.FGuid);
      }
    }
    // The one native link this element draws names the nodes of a link whose type is unknown; captions prove nothing.
    const addForeign=(e,tid)=>{
      const drawn=Array.isArray(nativeLinks)?nativeLinks.filter(link=>link.FCell&&graph.view.getState(link.FCell)?.shape?.node===e):[];
      const [source,target]=drawn.length===1?[drawn[0].FSourcePort?.parent,drawn[0].FTargetPort?.parent]:[];
      foreignEnds.set(tid,!foreignEnds.has(tid)&&collection.includes(source)&&collection.includes(target)?{source:source.FGuid,target:target.FGuid}:null);
      foreign_links.push(tid);
    };
    // A '|' in a node caption is data (D12: «Замена (перем.): limit|Единственный»).
    // A link TID splits only where both ends are a known node caption and its own
    // port, and exactly one such split exists. '|'-free TIDs keep the plain form.
    const linkEnds=(body,known)=>{const parts=body.split('|');
      if(parts.length===4)return /^[^|]+\|Output_[^;|]+\|[^|]+\|Input_[^;|]+$/.test(body)?parts:null;
      const found=[];
      for(let i=body.indexOf('|Output_');i>0;i=body.indexOf('|Output_',i+1))for(let j=body.indexOf('|Input_',i+1);j>0;j=body.indexOf('|Input_',j+1)){
        const out=/^(Output_[^;|]+)\|(.+)$/.exec(body.slice(i+1,j)),input=body.slice(j+1);
        if(out&&/^Input_[^;|]+$/.test(input)&&known(body.slice(0,i),out[1])&&known(out[2],input))found.push([body.slice(0,i),out[1],out[2],input]);}
      return found.length===1?found[0]:null;};
    for(const e of containers[0].querySelectorAll('[data-tid]')) {
      const tid=e.getAttribute('data-tid'), parts=tid.split(';Graph;'); if(parts.length!==2)continue;
      const body=parts[1],prefix=parts[0]+';Graph;';
      const endpoints=linkEnds(body,(label,port)=>[byTid,variableByTid,connectionPorts].some(m=>m.has(prefix+label+';'+port)));
      if(!endpoints){if(body.split('|').length>4&&/\|Output_[^;|]+\|/.test(body)&&/\|Input_[^;|]+$/.test(body))addForeign(e,tid);continue;}
      const nativeIdentity=linkGuids.get(e)?{native_link_guid:linkGuids.get(e)}:{};
      const s=byTid.get(prefix+endpoints[0]+';'+endpoints[1]),t=byTid.get(prefix+endpoints[2]+';'+endpoints[3]);
      const vs=variableByTid.get(prefix+endpoints[0]+';'+endpoints[1]),vt=variableByTid.get(prefix+endpoints[2]+';'+endpoints[3]);
      if(vs||vt){
        if(!vs||!vt||vs.direction!=='Output'||vt.direction!=='Input'||vs.kind!=='variables')fail('Incompatible variable/table link');
        const edges=vs.port.FCell.edges?.filter(edge=>edge.source===vs.port.FCell&&edge.target===vt.port.FCell
          &&vt.port.FCell.edges?.includes(edge)&&graph.view.getState(edge)?.shape?.node===e);
        if(edges?.length!==1)fail('Variable link native reciprocity changed');
        variable_links.push({source:vs.node,output:vs.descriptor.port,target:vt.node,input:vt.descriptor.port,kind:vt.kind,
          source_port_guid:vs.port.FGuid,target_port_guid:vt.port.FGuid,...nativeIdentity});
      }else if(s&&t){
        if(s.kind!==t.kind)fail('Incompatible tree/table link');
        links.push({source:s.node,output:s.index,target:t.node,input:t.index,...nativeIdentity});
        if(t.node===capture_input_for&&s.kind==='data'&&nativeInputs.length===1){
          const [link]=nativeInputs,output=s.port,input=t.port,edge=link.FCell;
          if(link.FSourcePort===output&&link.FTargetPort===input&&output.FType===1&&output.FSubType===1
            &&output.parent?.FGuid===s.node&&output.FCell?.parent===output.parent.FCell
            &&input.parent?.FGuid===t.node&&input.FCell?.parent===input.parent.FCell
            &&edge?.source===output.FCell&&edge.target===input.FCell&&graph.view.getState(edge)?.shape?.node===e
            &&output.FCell.edges?.includes(edge)&&input.FCell.edges?.includes(edge)
            &&[link.FGuid,output.FGuid,input.FGuid].every(guid=>typeof guid==='string'&&guid))
            inputLink={nodeId:s.node,portGuid:output.FGuid,inputPortGuid:input.FGuid,linkGuid:link.FGuid};
        }
      }else {
        addForeign(e,tid);
        const source=connectionPorts.get(prefix+endpoints[0]+';'+endpoints[1]),target=connectionPorts.get(prefix+endpoints[2]+';'+endpoints[3]);
        if(endpoints[1]==='Output_Connection-0' && endpoints[3]==='Input_Connection-0'
          && (source?.node.FIconCls==='bg-vendor-icon-restclientconnection' && target?.node.FIconCls==='bg-vendor-icon-restclient'
            || source?.node.FIconCls==='bg-vendor-icon-wsdlclientconnection' && target?.node.FIconCls==='bg-vendor-icon-wsdlclient'
            || source?.node.FIconCls==='bg-vendor-icon-sqliteunidacdbconnection' && target?.node.FIconCls==='bg-vendor-icon-dbimport')
          && source.port.FCell.edges?.filter(edge=>edge.source===source.port.FCell && edge.target===target.port.FCell
            && graph.view.getState(edge)?.shape?.node===e).length===1)
          rest_connection_links.push({tid,source:source.node.FGuid,target:target.node.FGuid,output:'connection:0',input:'connection:0',...nativeIdentity});
      }
    }
    links.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));foreign_links.sort();
    // One entry per foreign link, in the same order: «Порядок выполнения» stays recognizable by its Output_Order tid.
    const foreign_link_ends=foreign_links.map(tid=>foreignEnds.get(tid));
    variable_links.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
    if(links.length+variable_links.length+foreign_links.length>400)fail('Graph link bound exceeded');
    rest_connection_links.sort((a,b)=>a.tid.localeCompare(b.tid));
    const nativeEndpoints=nativePorts&&Array.isArray(nativeLinks)&&nativeLinks.length<=400
      ?nativeLinks.map(({FSourcePort:output,FTargetPort:input})=>{
        const source=nativePorts.get(output),target=nativePorts.get(input);
        return source&&target?{source,output:output.FGuid,target,input:input.FGuid}:null;
      }):null;
    for(const [port,identity] of stepPorts)portIdentities.set(port,identity);
    return {complete:true,document_id:request.document_id,workflow_ref:request.workflow_ref,dom_epoch:domEpoch,nodes,links,foreign_links,...(foreign_links.length&&foreign_link_ends.every(Boolean)?{foreign_link_ends}:{}),...(variable_links.length?{variable_links}:{}),...(rest_connection_links.length?{rest_connection_links}:{}),...(read_bindings?{native_bindings:nativeBindings}:{}),
      ...(nativeEndpoints?.every(Boolean)?{native_links:nativeEndpoints}:{}),
      ...(inputLink&&links.filter(link=>link.target===capture_input_for).length===1?{input_link:inputLink}:{}),
      interaction_ready:model.FCreateDraggedNodeStarted===false && model.FDraggingOverGraph===false && !model.FDraggedNode};
  },{...task,finishes});
}

function nativeMovePositionMatches(actual,original,requested,{before,after}) {
  if(!before||JSON.stringify(before)!==JSON.stringify(after)||before.grid_enabled!==true||typeof before.scale_grid!=='boolean'
    ||![before.scale,before.grid_size,before.scroll?.x,before.scroll?.y,before.translate?.x,before.translate?.y].every(Number.isFinite)
    ||before.scale<=0||before.grid_size<=0)return false;
  // Loginom's native handler snaps screen deltas unless scaleGrid is set.
  const grid=before.grid_size,step=grid*(before.scale_grid?before.scale:1);
  return ['x','y'].every(axis=>{
    const expected=Math.round(original[axis]/grid)*grid
      +Math.round((Math.round(requested[axis]/grid)*grid-original[axis])*before.scale/step)*step/before.scale;
    return Math.abs(actual[axis]-expected)<0.1;
  });
}

// Fixed UI gestures used only through the enclosing graph phase. The complete
// pre-effect graph must still match immediately before the gesture.
// A visible point of one link: its middle and four more places first, then the whole curve from the target end, where no other
// link enters the port, with both edges of its clickable stroke. A point counts only when the page itself puts this link on top.
export function ownedLinkPoint(e){
  const covers=new Set(),own=q=>{
    const top=document.elementFromPoint(q.x,q.y);if(top&&(top===e||e.contains(top)))return true;
    const name=top?.closest?.('[data-tid]')?.getAttribute('data-tid')?.split(';Graph;')[1]?.split(';')[0];
    if(name)covers.add(name.includes('|')?'link '+name.split('|')[0]+' → '+name.split('|')[2]:name);
    return false;
  };
  for(const path of [e,...e.querySelectorAll('path')].filter(p=>typeof p.getTotalLength==='function')){
    const matrix=path.getScreenCTM();if(!matrix)continue;
    const length=path.getTotalLength(),at=fraction=>{const p=path.getPointAtLength(length*fraction),q=new DOMPoint(p.x,p.y).matrixTransform(matrix);return {x:q.x,y:q.y};};
    for(const fraction of [.5,.25,.75,.9,.1]){const q=at(fraction);if(own(q))return q;}
    const steps=Math.min(400,Math.ceil(length*Math.hypot(matrix.a,matrix.b)/4));
    for(let i=steps-1;i>0;i--){
      const q=at(i/steps),next=at((i+1)/steps),far=Math.hypot(next.x-q.x,next.y-q.y)||1;
      for(const side of [0,3,-3]){const beside={x:q.x-(next.y-q.y)/far*side,y:q.y+(next.x-q.x)/far*side};if(own(beside))return beside;}
    }
  }
  return {covered_by:[...covers].slice(0,4)};
}

export async function mutateGraph(page, task, read, scrollExport, readViewport, projectPosition, revealPosition, sameGraph=samePlacementGraph, overflow, gap, addOnlyWindow, matchesNativeMove=nativeMovePositionMatches, linkPoint=ownedLinkPoint) {
  const guardGraph=(expected,observed,message,options)=>{
    if(sameGraph(expected,observed,options))return;
    const error=Error(message);
    if(expected.document_id===observed.document_id&&expected.workflow_ref?.workflow_id===observed.workflow_ref?.workflow_id
      &&!sameGraph(expected,observed,{...options,contentOnly:true}))error.code='NODE_GRAPH_CONFLICT';
    throw error;
  };
  let effectPossible=false, deletionUnconfirmed=false, held=false, transient=false, outcome,placementRefusal,placementNavigation,placementNavigationUncertain=false,paletteScroll=null,paletteScrollUncertain=false,moveGeometry,deletion,collapseMessage;
  let gestureBefore=task.effect.before;
  let dropBinding,ownedWindowNodeId;
  let moveSnapsToOrigin=false;
  const addOnly=task.effect.kind==='create'&&task.effect.parameters.add_only===true;
  const remaining=()=>{if(page[Symbol.for('loginom-dock.node-target-cancel')]?.has(task.effect.id))throw new Error('Node target cancelled');const value=task.deadline-Date.now();if(value<=0)throw new Error('Graph deadline');return value;};
  const ensureContext=()=>page.evaluate(({request,epoch})=>{
    const p=globalThis.__loginomDockPreparationV1;
    const r=p&&[...p.receipts.values()].find(r=>r.workflowId===request.workflow_ref.workflow_id&&r.phase==='verified');
    const all=tid=>document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']');
    const tab=all(request.workflow_ref.tab_tid),root=all(request.workflow_ref.prefix+';ModelForm;cmpDiagram');
    if(p?.document!==document||p.id!==request.document_id||!r||tab.length!==1||tab[0]!==r.tab||!tab[0].classList.contains('x-tab-active')||root.length!==1||p.nodeTargetDomEpochs?.objects.get(root[0])!==epoch)throw new Error('Node target document/workflow/DOM epoch changed');
  },{request:task.request,epoch:task.effect.before.dom_epoch});
  const find=value=>{const selector='[data-tid='+JSON.stringify(value)+']';return value.startsWith(task.request.workflow_ref.prefix+';Graph;')?page.locator('[data-tid='+JSON.stringify(task.request.workflow_ref.prefix+';ModelForm;cmpDiagram')+']').locator(selector):page.locator(selector);};
  // Loginom numbers the shared MessageBox (msgbox-1) after its native error box took the plain tid; only a visible box counts.
  const questionLocator=()=>page.locator('[data-tid^="msgbox"][data-tid$=";cnt;cnt;cmp"]:visible');
  const questionPrefix=async()=>{const tid=await questionLocator().getAttribute('data-tid');if(!/^msgbox(?:-\d+)?;cnt;cnt;cmp$/.test(tid??''))throw new Error('Confirmation box identity unavailable');return tid.split(';')[0];};
  const wait=async(name,probe,reserve=0,ownedSettlement=false)=>{const end=ownedSettlement?task.deadline-reserve:Math.min(task.deadline-reserve,Date.now()+15000);while(remaining() && Date.now()<end){await ensureContext();const v=await probe();if(v)return v;await page.waitForTimeout(Math.max(0,Math.min(80,end-Date.now())));}throw new Error('Readiness timeout: '+name);};
  const targetTid=async ref=>page.evaluate(id=>{
    const d=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram;
    const matches=d.FNodes.FCollection.filter(n=>n.FGuid===id);if(matches.length!==1)throw new Error('Node disappeared');
    return d.FmxGraph.view.getState(matches[0].FCell)?.shape?.node?.getAttribute('data-tid');
  },ref.node_id);
  const point=async locator=>{
    remaining();await ensureContext();
    if(await locator.count()!==1 || !await locator.isVisible() || !await locator.isEnabled())throw new Error('Exact interactive target unavailable');
    const p=await locator.evaluate(e=>{const b=e.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2;
      const hit=document.elementFromPoint(x,y);if(x<0||y<0||x>=innerWidth||y>=innerHeight||!(hit===e||e.contains(hit)))throw new Error('Target is covered');return{x,y};});return p;
  };
  // The owned delete command for the current single selection: the visible toolbar button, or, when a
  // narrow window has moved that exact button into the toolbar overflow, the focused diagram's Delete key.
  const deleteCommandFor=modelTid=>{
    const remove=find(modelTid+';btnRemoveSelected'),canvas=find(modelTid+';cmpDiagram');
    const command=async()=>{
      if(await remove.count()!==1||!await remove.isEnabled())return null;
      if(await remove.isVisible()){
        try{await point(remove);return 'toolbar';}catch{return null;}
      }
      const hidden=await remove.evaluate((button,toolbarTid)=>{
        const toolbar=button.ownerDocument.querySelectorAll('[data-tid='+JSON.stringify(toolbarTid)+']');
        const box=button.getBoundingClientRect();
        return toolbar.length===1&&button.parentElement?.closest('[data-tid]')===toolbar[0]
          &&button.matches('a.x-btn.x-toolbar-item')&&!button.matches('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]')
          &&button.getAttribute('data-qtip')==='Удалить выбранное... (Delete)'&&box.width===0&&box.height===0;
      },modelTid+';tlbModel',{timeout:remaining()});
      if(!hidden)return null;
      // A node that has just run stays selected, so no click has brought the focus to its diagram.
      const focused=()=>canvas.evaluate(element=>element.ownerDocument.activeElement===element,undefined,{timeout:remaining()});
      if(!await focused())await canvas.focus({timeout:remaining()});
      return await focused()?'delete_key':null;
    };
    const issue=async(chosen,timeout)=>chosen==='delete_key'?canvas.press('Delete',{timeout}):remove.click({timeout});
    return {remove,canvas,command,issue};
  };
  // Selecting an object redraws the toolbar: a button can move into its overflow or go dead for a moment. Nothing is pressed yet,
  // so choose the command again, with every check of the selection, until it stays the same from before them to after them.
  const settledCommand=async(name,command,check,refusal)=>{
    for(let look=0;;look++){
      const chosen=await wait(name,command,1000),graph=await check(),current=await command();
      if(current===chosen)return {command:chosen,graph};
      if(look===19)throw new Error(refusal+' ('+chosen+' → '+(current??'unavailable')+')');
      await page.waitForTimeout(80);
    }
  };
  const drag=async(source,to,paletteTid)=>{
    let previous;
    // The accordion can keep scrolling after the selected palette row becomes visible.
    const from=paletteTid?await wait('stable_palette_row',async()=>{
      const next=await point(source);
      const stable=previous?.x===next.x&&previous.y===next.y;
      previous=next;
      return stable?next:null;
    }):await point(source);
    remaining();const current=await read(page,task);
    guardGraph(gestureBefore,current,'Graph or DOM epoch changed before drag',{allowOutputBoundaryRelayout:task.effect.kind==='move'});
    await page.mouse.move(from.x,from.y);
    if(paletteTid){
      placementNavigation.palette_source={tid:paletteTid,point:from};
      await ensureContext();
      if(!await source.evaluate((row,p)=>row.contains(document.elementFromPoint(p.x,p.y)),from))
        throw Error('Palette row moved before mouse down');
    }
    remaining();held=true;effectPossible=true;
    try{remaining();await page.mouse.down();for(let step=1;step<=24;step++){remaining();await ensureContext();await page.mouse.move(from.x+(to.x-from.x)*step/24,from.y+(to.y-from.y)*step/24);}}finally{await page.mouse.up();held=false;}};
  // Loginom reports trouble with a collapse in a message box that has only «ОК» and covers the whole window.
  const closeMessage=async(budget=remaining)=>{
    collapseMessage=(await questionLocator().textContent({timeout:budget()})).trim().replace(/\s+/g,' ').slice(0,400);
    const ok=find(await questionPrefix()+';tlb;ok'),end=Date.now()+Math.min(3000,budget());
    for(;;){try{await point(ok);break;}catch(error){if(Date.now()>=end)throw error;await page.waitForTimeout(80);}}
    await ok.click({timeout:budget()});
    while(await questionLocator().count()){if(Date.now()>=end)throw Error('Loginom message box did not close');await page.waitForTimeout(80);}
  };
  try {
    // It can open after the collapse was already settled.
    if(task.effect.parameters.after_collapse&&await questionLocator().count()===1)await closeMessage();
    const before=await read(page,task);
    guardGraph(task.effect.before,before,'Graph changed before gesture',{allowOutputBoundaryRelayout:false});
    if(!before.interaction_ready)throw Error('Graph interaction is not ready');
    const p=task.effect.parameters,kind=task.effect.kind;
    if(kind==='rename'||kind==='move'||kind==='reveal_control'||kind==='delete_node'){
      const node=before.nodes.find(n=>n.ref.node_id===p.ref.node_id);
      if(!node||node.locked)throw Error('Exact unlocked target node required');
      const canvas=find(task.request.workflow_ref.prefix+';ModelForm;cmpDiagram');
      // A move reveals its destination too: a drag beyond the visible canvas autoscrolls and lands elsewhere.
      placementNavigation=await revealPosition({page,root:canvas,nodeId:p.ref.node_id,position:node.position,prefix:task.request.workflow_ref.prefix,scrollNode:true,
        ...(kind==='move'?{destination:p.position}:{}),
        remaining,readViewport,project:projectPosition,guard:async()=>{remaining();await ensureContext();guardGraph(before,await read(page,task),'Graph changed during target navigation');}});
      if(!placementNavigation.fully_visible&&kind==='move'){
        const v=placementNavigation.view,suggested=placementNavigation.suggested_destination;
        placementRefusal={kind:'unreachable_move_destination',requested_position:p.position,...(suggested?{suggested_position:suggested}:{})};
        throw Error('Requested position ('+p.position.x+','+p.position.y+') and the target node do not fit the reachable canvas after bounded native zoom and scroll (scale '
          +(v.scale*100).toFixed(2)+'%, scroll '+v.scroll.x+','+v.scroll.y+'). '+(suggested?'Repeat with target.position='+JSON.stringify(suggested)
          :'Repeat with a nearer target.position')+' and a new operation_id; the node was not moved.');
      }
      if(!placementNavigation.fully_visible)throw Error('Target node and ports are not fully visible');
      gestureBefore=await read(page,task);
      guardGraph(before,gestureBefore,'Graph changed after target navigation');
    }
    if(kind==='create'){
      const title=task.types[p.type].title.replace(/\s/g,'_');
      const palette=task.request.workflow_ref.prefix+';ModelForm;colVendors_Компоненты>'+task.types[p.type].palette_group+'>'+title+';TreeText';
      const canvas=find(task.request.workflow_ref.prefix+';ModelForm;cmpDiagram');
      placementNavigation=await revealPosition({page,root:canvas,position:p.position,prefix:task.request.workflow_ref.prefix,scrollNode:true,
        remaining,readViewport,project:projectPosition,guard:async()=>{remaining();await ensureContext();guardGraph(before,await read(page,task),'Graph changed during placement navigation');}});
      gestureBefore=await read(page,task);
      guardGraph(before,gestureBefore,'Graph changed after placement navigation');
      placementNavigation.rebound_node_epochs=gestureBefore.nodes.filter(n=>before.nodes.find(b=>b.ref.node_id===n.ref.node_id)?.dom_epoch!==n.dom_epoch).map(n=>({node_id:n.ref.node_id,dom_epoch:n.dom_epoch}));
      const origin=await canvas.boundingBox();
      const reachable=await canvas.evaluate((e,{point,scale,prefix})=>{
        const b=e.getBoundingClientRect();let p=point,hit=document.elementFromPoint(p.x,p.y);
        // At minimum zoom Chromium can hit the collapsed workarea splitter
        // for a fractional point just inside the canvas (793.978 vs 794).
        // Use an actual event pixel only when it remains in the SAME model
        // grid cell and hits this canvas. Foreign windows never authorize it.
        const pixel={x:Math.floor(p.x),y:Math.floor(p.y)};
        if(hit?.closest?.('[data-tid]')?.getAttribute('data-tid')===prefix+';ModelForm;pnlWorkarea;bordersplitter-1'
          &&!hit.closest('[role="dialog"],.x-window,.x-mask,.x-mask-msg')&&Number.isFinite(scale)&&scale>0
          &&Math.abs(pixel.x-p.x)<4*scale&&Math.abs(pixel.y-p.y)<4*scale){
          const candidate=document.elementFromPoint(pixel.x,pixel.y);
          if(candidate&&(candidate===e||e.contains(candidate))&&!candidate.closest('[role="dialog"],.x-window,.x-mask,.x-mask-msg')){p=pixel;hit=candidate;}
        }
        return {reachable:p.x>=0&&p.y>=0&&p.x<innerWidth&&p.y<innerHeight&&p.x>=b.x&&p.x<b.right&&p.y>=b.y&&p.y<b.bottom&&!!hit&&(hit===e||e.contains(hit)),
          graph_rect:{x:b.x,y:b.y,width:b.width,height:b.height},viewport:{width:innerWidth,height:innerHeight},screen_point:p,hit_inside:!!hit&&(hit===e||e.contains(hit))};
      },{point:placementNavigation.point,scale:placementNavigation.view?.scale,prefix:task.request.workflow_ref.prefix});
      if(!reachable.reachable){
        placementRefusal={kind:'unreachable_drop_surface',requested_position:p.position,...reachable};
        const v=placementNavigation.view,q=reachable.screen_point,b=reachable.graph_rect;
        const outside=q.x<b.x||q.y<b.y||q.x>=Math.min(b.x+b.width,reachable.viewport.width)||q.y>=Math.min(b.y+b.height,reachable.viewport.height);
        let suggested=null;
        if(outside&&overflow&&gap){
          const occupied=await canvas.evaluate(e=>[...e.querySelectorAll('[data-tid*=";Graph;"]')].map(n=>n.getBoundingClientRect()).filter(r=>r.width>0&&r.height>0).map(r=>({left:r.left,right:r.right,top:r.top,bottom:r.bottom})));
          suggested=overflow(v,occupied,64,10000,0,p.position,point=>gap(v,point,occupied));
          if(suggested){
            const candidate=projectPosition(v,suggested);
            const hit=await canvas.evaluate((e,p)=>{const h=document.elementFromPoint(p.x,p.y);return !!h&&(h===e||e.contains(h))&&!h.closest('[role="dialog"],.x-window,.x-mask,.x-mask-msg');},candidate);
            if(!hit||JSON.stringify(await canvas.evaluate(readViewport))!==JSON.stringify(v))suggested=null;
          }
          await ensureContext();guardGraph(before,await read(page,task),'Graph changed during placement suggestion');
          if(suggested)placementRefusal.suggested_position=suggested;
        }
        throw new Error(outside
          ? 'Requested position ('+p.position.x+','+p.position.y+') is outside the reachable canvas after bounded native zoom and scroll (scale '+(v.scale*100).toFixed(2)+'%, scroll '+v.scroll.x+','+v.scroll.y+'). '+(suggested?'Repeat with target.position='+JSON.stringify(suggested)+' and a new operation_id; no node was created and existing nodes were not moved.':'No free reachable position was verified; enlarge the canvas; existing nodes were not moved.')
          : 'Requested drop surface is not reachable');
      }
      const target=reachable.screen_point;placementNavigation.point=target;
      if(p.type==='exports.text'){
        const args={owner_tid:task.request.workflow_ref.prefix+';ModelForm;pnlVendors;tree',item_tid:palette};
        const owner=find(args.owner_tid);if(await owner.count()!==1)throw Error('Export palette owner is ambiguous');
        const handle=await owner.elementHandle();
        try{
          const plan=await handle.evaluate(scrollExport,args);paletteScroll={before:plan,applied:false};
          if(!plan.visible){
            remaining();await ensureContext();
            guardGraph(gestureBefore,await read(page,task),'Graph changed before palette scroll',{allowOutputBoundaryRelayout:false});
            effectPossible=true;paletteScrollUncertain=true;
            const moved=await handle.evaluate(scrollExport,{...args,before:plan,apply:true});
            paletteScroll={before:plan,...moved};paletteScrollUncertain=false;
            if(!moved.applied||moved.after!==plan.to)throw Error('Export palette scroll not confirmed');
            await wait('export_palette_item_reachable',async()=>{try{await point(find(palette));return true;}catch{return false;}});
          }
        }finally{await handle.dispose();}
        const revealedGraph=await read(page,task);
        guardGraph(gestureBefore,revealedGraph,'Graph changed after palette reveal');
        gestureBefore=revealedGraph;
        const currentView=await canvas.evaluate(readViewport);
        if(currentView.scale!==placementNavigation.view.scale
          ||currentView.translate.x!==placementNavigation.view.translate.x||currentView.translate.y!==placementNavigation.view.translate.y
          ||currentView.scroll.x!==placementNavigation.view.scroll.x||currentView.scroll.y!==placementNavigation.view.scroll.y)
          throw Error('Export drop transform changed after palette reveal');
        const currentOrigin=await find(task.request.workflow_ref.prefix+';ModelForm;cmpDiagram').boundingBox();
        if(JSON.stringify(currentOrigin)!==JSON.stringify(origin)||!await find(task.request.workflow_ref.prefix+';ModelForm;cmpDiagram').evaluate((e,p)=>{const b=e.getBoundingClientRect(),hit=document.elementFromPoint(p.x,p.y);return p.x>=b.x&&p.x<b.right&&p.y>=b.y&&p.y<b.bottom&&p.x>=0&&p.y>=0&&p.x<innerWidth&&p.y<innerHeight&&!!hit&&(hit===e||e.contains(hit));},target))throw Error('Export drop changed after palette reveal');
      }
      if(addOnly)dropBinding=await page.evaluateHandle(addOnlyWindow.bind,task);
      await drag(find(palette),target,palette);
    }else if(kind==='rename'){
      const tid=await targetTid(p.ref);await point(find(tid+';Label;Label'));effectPossible=true;
      await find(tid+';Label;Label').dblclick({timeout:remaining()});transient=true;
      const editor=find(task.request.workflow_ref.prefix+';ModelForm;cmpDiagram').locator('textarea:visible');
      await editor.click({timeout:remaining()});await editor.press('ControlOrMeta+A',{timeout:remaining()});
      // Typed keys mark the native editor modified; text set without keys is not committed. While a new Submodel
      // is selected, the ModelForm's capture keydown listener consumes Space (and sometimes Enter) before the
      // editor: restore the exact text without key events and commit only that text.
      await page.keyboard.type(p.label,{delay:20});
      if(await editor.inputValue({timeout:remaining()})!==p.label)await editor.fill(p.label,{timeout:remaining()});
      if(await editor.inputValue({timeout:remaining()})!==p.label)throw Error('Label editor text differs from the requested label');
      await editor.press('Enter',{timeout:remaining()});
      // A consumed Enter leaves the same editor open: its focus loss commits (Loginom invokesStopCellEditing).
      if(!await editor.waitFor({state:'hidden',timeout:Math.min(1000,remaining())}).then(()=>true,()=>false)){
        if(await editor.inputValue({timeout:remaining()})!==p.label)throw Error('Label editor text changed before commit');
        await editor.blur({timeout:remaining()});
      }
      transient=false;
    }else if(kind==='move'){
      const tid=await targetTid(p.ref);
      // Positions are logical grid coordinates; preserve the initial pointer's
      // offset within the node while moving its top-left origin.
      const old=task.effect.before.nodes.find(n=>n.ref.node_id===p.ref.node_id).position;
      // Deselect via an observed empty canvas point. Selection controls are
      // sibling SVG objects and consume drags; they are not a node drag handle.
      const blank=await find(task.request.workflow_ref.prefix+';ModelForm;cmpDiagram').evaluate(e=>{
        const b=e.getBoundingClientRect();for(const dy of [16,80,160])for(const dx of [280,400,560]){
          const x=b.x+dx,y=b.y+dy,hit=document.elementFromPoint(x,y);
          if(x<b.right&&y<b.bottom&&hit&&e.contains(hit)&&!hit.closest('[data-tid*=";Graph;"]'))return{x,y};
        }throw new Error('No observed empty graph point');
      });
      effectPossible=true;await page.mouse.click(blank.x,blank.y);
      await wait('node_selection_controls_closed',()=>page.evaluate(()=>bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram.FmxGraph.getSelectionCells().length===0));
      const deselected=await read(page,task);
      guardGraph(gestureBefore,deselected,'Graph changed while deselecting');
      // Selection can redraw SVG. Rebind only drawing epochs after the full
      // native graph comparison; drag rechecks it even if another repaint lands.
      gestureBefore=deselected;
      const source=find(tid),from=await point(source);
      const geometry=()=>page.evaluate(()=>{
        const g=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram.FmxGraph;
        return {scale:g.view.scale,grid_size:g.gridSize,grid_enabled:g.gridEnabled,scale_grid:g.graphHandler?.scaleGrid,
          translate:{x:g.view.translate?.x,y:g.view.translate?.y},scroll:{x:g.container?.scrollLeft,y:g.container?.scrollTop}};
      });
      moveGeometry={before:await geometry()};
      const scale=moveGeometry.before.scale,grid=moveGeometry.before.grid_size;
      if(!Number.isFinite(scale)||scale<=0||!Number.isFinite(grid)||grid<=0)throw Error('Native move grid unavailable');
      await drag(source,{x:from.x+(Math.round(p.position.x/grid)*grid-old.x)*scale,y:from.y+(Math.round(p.position.y/grid)*grid-old.y)*scale});
      moveGeometry.after=await geometry();
      moveSnapsToOrigin=matchesNativeMove(old,old,p.position,moveGeometry);
    }else if(kind==='reveal_control'){
      const inspect=mode=>page.evaluate(({task,mode})=>{
        const b=task.request,a=bg.app,prep=globalThis.__loginomDockPreparationV1,card=a.Application.FInstance.FMainForm.Items.Workspace.getActiveTab(),m=card.Controller.FController;
        const exact=t=>[...document.querySelectorAll('[data-tid='+JSON.stringify(t)+']')],visible=e=>e.checkVisibility({checkVisibilityCSS:true});
        const r=[...prep.receipts.values()].find(r=>r.phase==='verified'&&r.workflowId===b.workflow_ref.workflow_id),d=m.FDiagram,g=d?.FmxGraph;
        if(!(m instanceof a.ModelForm)||card.Controller.Node.data.node!==r?.nodeTargetWorkflowNode||g?.container!==exact(b.workflow_ref.prefix+';ModelForm;cmpDiagram')[0])throw Error('Control reveal graph owner changed');
        const ns=d.FNodes.FCollection.filter(n=>n.FGuid===task.effect.parameters.ref.node_id),n=ns[0];
        if(ns.length!==1||n.FLocked)throw Error('Control reveal node unavailable');
        const ports=n.FPorts.flatMap(list=>list.FCollection).filter(p=>p.FType===0&&p.FSubType===4);
        if(ports.length!==1||!ports[0].FGuid||!ports[0].data||ports[0].parent!==n||ports[0].FCell.parent!==n.FCell||ports[0].FCell.visible===true)throw Error('Unique hidden native control port required');
        const point=e=>{const b=e.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2,hit=document.elementFromPoint(x,y);if(!visible(e)||x<0||y<0||x>=innerWidth||y>=innerHeight||!(hit===e||e.contains(hit)))throw Error('Control reveal target covered');return {x,y};};
        if(mode==='menu'){
          const roots=exact('mn').filter(visible),es=exact('mn;mniShowControlVariablesPort').filter(visible),selected=g.getSelectionCells();
          if(roots.length!==1||m.FNodeContextMenu?.el.dom!==roots[0]||Ext.getCmp(roots[0].id)!==m.FNodeContextMenu
            ||selected.length!==1||selected[0]!==n.FCell&&selected[0]!==n.FLabel.FCell||es.length!==1||!roots[0].contains(es[0])
            ||es[0].textContent!=='Показать порт управляющих переменных'||es[0].closest('.x-item-disabled,.x-menu-item-disabled'))throw Error('Owned Show Control Port command required');
          return point(es[0]);
        }
        const dom=g.view.getState(n.FCell)?.shape?.node,gb=g.container.getBoundingClientRect(),box=dom?.getBoundingClientRect();
        if(!dom||!g.container.contains(dom)||!visible(dom))throw Error('Control reveal body unavailable');
        for(const dx of [.5,.1,.9,.25,.75])for(const dy of [.5,.1,.9,.25,.75]){
          const x=box.x+box.width*dx,y=box.y+box.height*dy,hit=document.elementFromPoint(x,y),cell=g.getCellAt(x-gb.x+g.container.scrollLeft,y-gb.y+g.container.scrollTop);
          if(x>=0&&y>=0&&x<innerWidth&&y<innerHeight&&hit&&(hit===dom||dom.contains(hit))&&hit.closest('[data-tid]')===dom&&cell===n.FCell)return {x,y};
        }
        throw Error('Native control reveal body hit unavailable');
      },{task,mode});
      const tid=await targetTid(p.ref),label=find(tid+';Label;Label');await point(label);effectPossible=true;await label.click({timeout:remaining()});
      guardGraph(gestureBefore,await read(page,task),'Graph changed before control reveal');
      const body=await inspect('body');await ensureContext();await page.mouse.click(body.x,body.y,{button:'right'});transient=true;
      await find('mn;mniShowControlVariablesPort').waitFor({state:'visible',timeout:remaining()});
      const command=await inspect('menu');await ensureContext();await page.mouse.click(command.x,command.y);transient=false;
    }else if(kind==='add_variable_input'){
      const owner=before.nodes.filter(n=>n.ref.node_id===p.ref.node_id);
      if(owner.length!==1||owner[0].type!=='variables.column_union'||p.input!==2||owner[0].variable_inputs?.length!==2)throw Error('Only the third union variable input may be added');
      const tid=await targetTid(p.ref),add=find(tid+';Input_Add');await point(add);effectPossible=true;await add.click({timeout:remaining()});
      await wait('third_union_variable_input',async()=>{
        const graph=await read(page,task),node=graph.nodes.find(n=>n.ref.node_id===p.ref.node_id);
        return node?.variable_inputs?.length===3&&node.variable_inputs[2].kind==='variables'&&node.variable_inputs[2].port===2;
      });
    }else if(kind==='add_input'){
      const tid=await targetTid(p.ref);const add=find(tid+';Input_Add');await point(add);effectPossible=true;await add.click({timeout:remaining()});
      const ownLabel=before.nodes.find(n=>n.ref.node_id===p.ref.node_id)?.type==='transform.col_union_data';
      const choice=await wait('additional_table_input_or_type_menu',async()=>{
        if(ownLabel){
          // SVG copies/descendants are not allocated input ports. The complete
          // native reader retains GUID, cell and rendered-port ownership checks.
          const current=await read(page,task),owners=current.nodes.filter(n=>n.ref.node_id===p.ref.node_id);
          if(owners.length!==1||owners[0].type!=='transform.col_union_data')throw Error('ColUnion input owner changed');
          if(owners[0].inputs.length>p.input)return 'created';
        }else if(await find(task.request.workflow_ref.prefix+';ModelForm;cmpDiagram').locator('[data-tid^='+JSON.stringify(tid+';Input_Data-')+']').count()>p.input)return 'created';
        if(await find(tid+';Input_Add;Data').count()===1)return 'choose';
        return null;
      });
      if(choice==='choose'){
        // ColUnionData renders its menu text as a sibling SVG group over Data.
        // Bind that exact owned label rather than accepting a covering element.
        const data=find(tid+';Input_Add;Data'+(ownLabel?';Label':''));await point(data);await data.click({timeout:remaining()});
      }

    }else if(kind==='remove_link'){
      // Logical tabular indexes exclude service ports. REST input 0 is
      // rendered as Input_Data-2; resolve both ends with the same native reader
      // used by link creation before selecting the exact owned edge.
      const {native_bindings:bindings,...boundGraph}=await read(page,{...task,read_bindings:true});
      guardGraph(before,boundGraph,'Graph changed before owned link binding',{allowOutputBoundaryRelayout:false});
      const resolve=(id,direction,index)=>{
        const matches=bindings.filter(b=>b.node_id===id);
        if(p.edge.kind){
          const kind=direction==='outputs'?'variables':p.edge.kind,ports=matches.length===1?matches[0][direction==='outputs'?'variable_outputs':'variable_inputs']?.filter(p=>p.kind===kind&&p.port===index):[];
          if(ports?.length!==1)throw Error('Exact owned variable port disappeared');
          return {label:matches[0].label,index:ports[0].native_index,kind:kind==='control'?'control_var':'var'};
        }
        if(matches.length!==1||!Number.isInteger(matches[0][direction][index]))throw Error('Exact owned tabular port disappeared');
        const kind=matches[0][direction==='inputs'?'input_kinds':'output_kinds']?.[index]??'data';
        if(!['data','tree'].includes(kind))throw Error('Unknown owned port kind');
        return {label:matches[0].label,index:matches[0][direction][index],kind};
      };
      const service=p.edge.output==='connection:0'&&p.edge.input==='connection:0';
      const serviceEdges=service?(before.rest_connection_links??[]).filter(e=>JSON.stringify(e)===JSON.stringify(p.edge)):[];
      if(service&&(serviceEdges.length!==1||!before.foreign_links.includes(serviceEdges[0].tid)))throw Error('Exact owned REST service edge disappeared');
      const source=service?null:resolve(p.edge.source,'outputs',p.edge.output),target=service?null:resolve(p.edge.target,'inputs',p.edge.input);
      if(!service&&source.kind!==target.kind&&!(source.kind==='var'&&target.kind==='control_var'))throw Error('Incompatible owned link port kinds');
      const linkTid=service?serviceEdges[0].tid:task.request.workflow_ref.prefix+';Graph;'+source.label+'|Output_'+(source.kind==='var'?'Var-':source.kind==='tree'?'DataTree-':'Data-')+source.index+'|'+target.label+'|Input_'+(target.kind==='control_var'?'ControlVar':(target.kind==='var'?'Var-':target.kind==='tree'?'DataTree-':'Data-')+target.index);
      const nativeLinks=()=>page.evaluate(()=>{
        const links=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram.FLinks.FCollection;
        if(!Array.isArray(links)||links.length>400)throw Error('Bounded native link identities unavailable');
        return links.map(l=>{if(!l.FGuid||!l.FSourcePort?.FGuid||!l.FTargetPort?.FGuid)throw Error('Native link identity unavailable');
          return [l.FGuid,l.FSourcePort.parent.FGuid,l.FSourcePort.FGuid,l.FTargetPort.parent.FGuid,l.FTargetPort.FGuid];}).sort((a,b)=>a[0].localeCompare(b[0]));
      });
      const linkIdentities=await nativeLinks();
      const link=find(linkTid);
      if(await link.count()!==1)throw new Error('Owned link is not uniquely rendered');
      let hit=await link.evaluate(linkPoint);
      if(hit.covered_by&&!service){
        // Another link's navigation may have moved the view: reveal this link,
        // or only its target end when it is wider than the canvas, then retry.
        const canvas=find(task.request.workflow_ref.prefix+';ModelForm;cmpDiagram');
        const navigate=ids=>revealPosition({page,root:canvas,nodeId:ids.map(node_id=>({node_id,ports_only:true})),
          position:before.nodes.find(n=>n.ref.node_id===ids[0]).position,prefix:task.request.workflow_ref.prefix,scrollNode:true,
          remaining,readViewport,project:projectPosition,guard:async()=>{remaining();await ensureContext();guardGraph(before,await read(page,task),'Graph changed during link navigation');}});
        if(!(await navigate([p.edge.source,p.edge.target])).fully_visible)await navigate([p.edge.target]);
        hit=await link.evaluate(linkPoint);
      }
      if(hit.covered_by)throw new Error('Owned link has no reachable curve point'+(hit.covered_by.length?': it lies under '+hit.covered_by.map(name=>'«'+name+'»').join(', ')
        +'. Move one of these nodes aside (dock_node_apply on it with target.position), then repeat this request with a NEW operation_id':''));
      // Selection can fail to appear. Leave time to return its ambiguous receipt
      // before the enclosing transport deadline, without repeating the gesture.
      if(remaining()<=1000)throw new Error('Insufficient deadline for owned link selection');
      await ensureContext();effectPossible=true;deletionUnconfirmed=true;await page.mouse.click(hit.x,hit.y);
      const bend=find(linkTid+';TargetBend');
      await wait('owned_link_selection_visible',async()=>await bend.count()===1&&await bend.isVisible(),1000);
      const selected=await page.evaluate(()=>{const d=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram;
        return d.FmxGraph.getSelectionCells().map(c=>({edge:c.edge===true,tid:d.FmxGraph.view.getState(c)?.shape?.node?.getAttribute('data-tid')}));});
      if(selected.length!==1 || selected[0].edge!==true || selected[0].tid!==linkTid)throw new Error('Deletion selection includes another object');
      const owned=deleteCommandFor(task.request.workflow_ref.prefix+';ModelForm');
      const refusal='Owned link selection or graph changed before deletion: ';
      const {command,graph:selectedGraph}=await settledCommand('single_link_delete_toolbar_reachable',owned.command,async()=>{
        // A loading mask may appear after the owned selection click. Read only
        // until it clears; never replay selection or accept changed graph/GUIDs.
        const selectedGraph=await wait('owned_link_selection_graph_ready',async()=>{
          try{return await read(page,task);}catch(error){
            if(String(error.message).includes('Graph is blocked'))return null;
            throw error;
          }
        },1000);
        const stillSelected=await page.evaluate(tid=>{const d=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram;const cells=d.FmxGraph.getSelectionCells();return cells.length===1&&cells[0].edge===true&&d.FmxGraph.view.getState(cells[0])?.shape?.node?.getAttribute('data-tid')===tid;},linkTid);
        // Name every failed condition so a live refusal explains itself (D3a: four checks, one message).
        const failed=[];
        if(!stillSelected)failed.push('the owned link is no longer the single selection');
        if(!sameGraph(before,selectedGraph))failed.push('the observed graph changed');
        if(JSON.stringify(await nativeLinks())!==JSON.stringify(linkIdentities))failed.push('native link identities changed');
        if(failed.length)throw new Error(refusal+failed.join('; '));
        return selectedGraph;
      },refusal+'the delete command changed');
      // Selection redraws node bodies. Rebind only after the complete graph,
      // native link GUIDs and exact single-edge selection have been preserved.
      gestureBefore=selectedGraph;
      await owned.issue(command,remaining());transient='delete';
      const message=questionLocator();
      await message.waitFor({state:'visible',timeout:Math.min(15000,remaining())});
      if((await message.textContent()).trim()!=='Удалить выделенную связь?')throw new Error('Exact single-link confirmation unavailable');
      const box=await questionPrefix(),yes=find(box+';tlb;yes');
      await wait('single_link_confirmation_reachable',async()=>{try{await point(yes);return true;}catch{return false;}});
      if((await message.textContent()).trim()!=='Удалить выделенную связь?')throw new Error('Single-link confirmation changed');
      if(p.edge.native_link_guid){
        const exactSelected=await page.evaluate(({tid,guid})=>{
          const d=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram;
          const cells=d.FmxGraph.getSelectionCells();
          return cells.length===1&&d.FmxGraph.view.getState(cells[0])?.shape?.node?.getAttribute('data-tid')===tid
            &&d.FLinks.FCollection.some(link=>link.FGuid===guid&&link.FCell===cells[0]);
        },{tid:linkTid,guid:p.edge.native_link_guid});
        if(!exactSelected||JSON.stringify(await nativeLinks())!==JSON.stringify(linkIdentities))
          throw Error('Owned link identity changed before native confirmation');
      }
      // Only this answer deletes the link: what stopped earlier has asked at most.
      deletionUnconfirmed=false;await yes.click({timeout:remaining()});transient=false;
    }else if(kind==='delete_node'){
      // Reuse the exact node selection, or select it by an owned body pixel
      // (never its Setting/Launch controls) before the Delete-selected command.
      const selection=()=>page.evaluate(id=>{const d=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram;
        const ns=d.FNodes.FCollection.filter(n=>n.FGuid===id),cells=d.FmxGraph.getSelectionCells();
        return ns.length===1&&ns[0].FLocked!==true&&cells.length===1&&cells[0]===ns[0].FCell&&cells[0].edge!==true;},p.ref.node_id);
      // Every native edge of the node must be a link this reader verifies;
      // an unrecognized connection could vanish without a provable diff.
      const touches=e=>e.source===p.ref.node_id||e.target===p.ref.node_id;
      const known=[...before.links,...before.variable_links??[],...before.rest_connection_links??[]].filter(touches).length;
      const body=await page.evaluate(({id,known})=>{
        const d=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram,g=d.FmxGraph;
        const ns=d.FNodes.FCollection.filter(n=>n.FGuid===id);if(ns.length!==1||ns[0].FLocked)throw Error('Exact unlocked node to delete required');
        const edges=new Set([...(ns[0].FCell.edges??[]),...(ns[0].FPorts??[]).flatMap(list=>list.FCollection??[]).flatMap(port=>port.FCell?.edges??[])]);
        if(edges.size!==known)throw Error('Node to delete has a connection Dock cannot verify ('+edges.size+' native, '+known+' recognized); nothing was deleted');
        const n=ns[0],cells=g.getSelectionCells();
        if(cells.length===1&&cells[0]===n.FCell&&cells[0].edge!==true)return null;
        const dom=g.view.getState(n.FCell)?.shape?.node,gb=g.container.getBoundingClientRect(),box=dom?.getBoundingClientRect();
        if(!dom||!g.container.contains(dom)||!box?.width||!box.height)throw Error('Node body to delete unavailable');
        for(const dx of [.5,.25,.75,.1,.9])for(const dy of [.5,.25,.75,.1,.9]){
          const x=box.x+box.width*dx,y=box.y+box.height*dy,hit=document.elementFromPoint(x,y),cell=g.getCellAt(x-gb.x+g.container.scrollLeft,y-gb.y+g.container.scrollTop);
          if(x>=0&&y>=0&&x<innerWidth&&y<innerHeight&&hit&&(hit===dom||dom.contains(hit))&&hit.closest('[data-tid]')===dom&&cell===n.FCell)return {x,y};
        }
        throw Error('Native node body hit unavailable');
      },{id:p.ref.node_id,known});
      if(body){
        if(remaining()<=1000)throw new Error('Insufficient deadline for owned node selection');
        // Selection alone is not a graph effect; only the Delete command is.
        await ensureContext();await page.mouse.click(body.x,body.y);
      }
      await wait('owned_node_selection',selection,1000);
      const modelTid=task.request.workflow_ref.prefix+';ModelForm';
      const {command:deleteCommand,issue}=deleteCommandFor(modelTid);
      const refusal='Owned node selection, graph or Delete command changed before deletion';
      const {command,graph:selectedGraph}=await settledCommand('single_node_delete_toolbar_reachable',deleteCommand,async()=>{
        const selectedGraph=await wait('owned_node_selection_graph_ready',async()=>{
          try{return await read(page,task);}catch(error){if(String(error.message).includes('Graph is blocked'))return null;throw error;}
        },1000);
        if(!sameGraph(before,selectedGraph)||!await selection())throw new Error(refusal);
        return selectedGraph;
      },refusal);
      await ensureContext();const timeout=remaining();
      gestureBefore=selectedGraph;
      effectPossible=true;deletionUnconfirmed=true;transient='delete';
      await issue(command,timeout);
      const message=questionLocator();
      await message.waitFor({state:'visible',timeout:Math.min(15000,remaining())});
      const box=await questionPrefix();
      // Observed Loginom 7.4.2 single-node text only; any other dialog is cancelled.
      const text=(await message.textContent()).trim();
      if(text!=='Удалить выделенный узел?'||await message.count()!==1){
        const no=find(box+';tlb;no');await point(no);await no.click({timeout:remaining()});transient=false;
        await wait('foreign_confirmation_closed',async()=>await message.count()===0||!await message.isVisible());
        // Cancel is a proven non-dispatch only if the complete graph is unchanged.
        if(sameGraph(gestureBefore,await read(page,task)))effectPossible=false;
        throw new Error('Single node deletion confirmation unavailable: '+text.slice(0,200));
      }
      const yes=find(box+';tlb;yes');
      await wait('single_node_confirmation_reachable',async()=>{try{await point(yes);return true;}catch{return false;}});
      if((await message.textContent()).trim()!==text||!await selection())throw new Error('Single node confirmation or selection changed');
      deletion={confirmation_text:text.slice(0,200)};
      deletionUnconfirmed=false;await yes.click({timeout:remaining()});transient=false;
    }else if(kind==='group_nodes'||kind==='ungroup_node'){
      // One button: with several nodes selected it collapses them, with a submodel selected it expands it.
      const expand=kind==='ungroup_node',ids=expand?[p.ref.node_id]:p.refs.map(ref=>ref.node_id),title=expand?'Развернуть подмодель':'Свернуть узлы в подмодель',modelTid=task.request.workflow_ref.prefix+';ModelForm';
      const ends=[...before.links,...before.variable_links??[],...before.foreign_link_ends??[]];
      // The same guard as for deletion: a connection the reader does not know could be lost without a provable diff.
      await ensureContext();
      await page.evaluate(({ids,known})=>{
        const d=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram;
        const nodes=ids.map(id=>{const found=d.FNodes.FCollection.filter(n=>n.FGuid===id);if(found.length!==1||found[0].FLocked)throw Error('Exact unlocked nodes to select required');return found[0];});
        nodes.forEach((n,i)=>{
          const edges=new Set([...(n.FCell.edges??[]),...(n.FPorts??[]).flatMap(list=>list.FCollection??[]).flatMap(port=>port.FCell?.edges??[])]);
          if(edges.size!==known[i])throw Error('Node «'+n.FLabel?.FRawValue+'» has a connection Dock cannot verify ('+edges.size+' native, '+known[i]+' recognized)');
        });
        // Selecting is not a graph edit. The nodes may be off screen, where no click reaches them.
        d.SelectItems(nodes,[]);
      },{ids,known:ids.map(id=>ends.filter(e=>e.source===id||e.target===id).length)});
      // The same button collapses one node and expands a submodel, so the selection is exactly these nodes or nothing is pressed.
      const selection=()=>page.evaluate(ids=>{const d=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram;
        const cells=d.FmxGraph.getSelectionCells();
        return cells.length===ids.length&&ids.every(id=>d.FNodes.FCollection.some(n=>n.FGuid===id&&cells.includes(n.FCell)));},ids);
      await wait('owned_group_selection',selection,1000);
      const button=find(modelTid+';btnComposeExpandGenericModel'),more=find(modelTid+';tlbModel;b');
      const item=page.locator('[data-tid^='+JSON.stringify(modelTid+';tlbModel;b;mn;mn.i')+']:visible').filter({hasText:/^\s*Свернуть узлы в подмодель/});
      const command=async()=>{
        if(await button.count()!==1||!await button.evaluate((e,title)=>e.getAttribute('data-qtip')===title&&!e.matches('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]'),title))return null;
        const target=await button.isVisible()?button:more;
        try{await point(target);return target===button?'toolbar':'menu';}catch{return null;}
      };
      const refusal='Owned selection, graph or command changed before the press';
      const {command:chosen,graph:selectedGraph}=await settledCommand(expand?'expand_command_reachable':'collapse_command_reachable',command,async()=>{
        const selectedGraph=await wait('owned_group_selection_graph_ready',async()=>{
          try{return await read(page,task);}catch(error){if(String(error.message).includes('Graph is blocked'))return null;throw error;}
        },1000);
        if(!sameGraph(before,selectedGraph)||!await selection())throw Error(refusal);
        return selectedGraph;
      },refusal);
      gestureBefore=selectedGraph;
      if(chosen==='menu'){
        await more.click({timeout:remaining()});transient=true;
        await item.waitFor({state:'visible',timeout:Math.min(5000,remaining())});
        if(await item.count()!==1||await item.evaluate(e=>e.matches('.x-menu-item-disabled,[aria-disabled="true"]'))||!await selection())throw Error('The command is unavailable in the toolbar menu');
      }
      await ensureContext();const timeout=remaining();effectPossible=true;
      await (chosen==='menu'?item:button).click({timeout});transient=false;
      // Loginom draws the submodel first, removes the nodes next and shows its message box last, up to a second later. The other
      // way round the submodel goes first and its nodes are drawn one by one.
      const drawn=graph=>!graph.nodes.some(n=>ids.includes(n.ref.node_id))&&(!expand||p.nodes.every(id=>graph.nodes.some(n=>n.ref.node_id===id)));
      let seen;
      await wait(expand?'submodel_expanded':'nodes_collapsed',async()=>{
        if(await questionLocator().count()===1){await closeMessage();seen=undefined;return false;}
        let graph;try{graph=await read(page,task);}catch{seen=undefined;return false;}
        const state=graph.interaction_ready&&drawn(graph)?JSON.stringify(graph):undefined;
        if(state===undefined||state!==seen?.state){seen={state,at:Date.now()};return false;}
        return Date.now()-seen.at>=1500;
      });
    }else throw new Error('Graph primitive is not implemented: '+kind);
    await page.mouse.move(10,10);
    const settleJavascript=kind==='create' && p.type==='programming.javascript';
    const movingOutputBoundary=kind==='move'&&before.nodes.some(n=>n.ref.node_id===p.ref.node_id&&n.boundary_role==='output');
    const maskDeadline=Math.min(task.deadline,Date.now()+15000);
    let pendingNode;
    let after=addOnly?await addOnlyWindow.settle(page,dropBinding,{
      readSurface:addOnlyWindow.read,remaining,onOwnedWindow:id=>{ownedWindowNodeId=id;},readQuietGraph:async()=>{
        try{return await read(page,task);}
        catch(error){
          if(['Graph is blocked','Workflow navigation changed','Visible port identity is not rendered','Node identity is not rendered']
            .some(reason=>String(error.message).includes(reason)))return null;
          throw error;
        }
      },
    }):await wait('graph_effect_visible_and_drag_idle',async()=>{
      try{
        // The idle canvas can repaint before Loginom publishes the effect. A
        // completed drag can also round back to its original model position.
        const graph=await read(page,task);
        return graph.interaction_ready&&(!sameGraph(before,graph,{allowOutputBoundaryRelayout:!movingOutputBoundary})||moveSnapsToOrigin)?graph:null;
      }
      catch(error){
        if(!settleJavascript)return null;
        if(String(error.message).includes('Graph is blocked') && Date.now()<maskDeadline)return null;
        if(!['Visible port identity is not rendered','Node identity is not rendered'].some(message=>String(error.message).includes(message)))throw error;
        // One create already happened. Wait only for that native JavaScript's
        // body/port rendering, under the original deadline; never repeat the drag.
        const id=await page.evaluate(({before,icon})=>{
          const d=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram;
          const added=d.FNodes.FCollection.filter(n=>!before.some(id=>id===n.FGuid));
          if(added.length!==1 || !added[0].FGuid || added[0].FIconCls!==icon)throw Error('Created JavaScript rendering owner changed');
          return added[0].FGuid;
        },{before:before.nodes.map(n=>n.ref.node_id),icon:task.types[p.type].icon_class});
        if(pendingNode && pendingNode!==id)throw Error('Created JavaScript rendering owner changed');
        pendingNode=id;return null;
      }
    },0,settleJavascript);
    ownedWindowNodeId=undefined;
    if(kind==='create'){
      const created=after.nodes.filter(n=>!before.nodes.some(b=>b.ref.node_id===n.ref.node_id));
      if(created.length!==1)throw Error('Created node visibility owner is ambiguous');
      const baseline=after,node=created[0],canvas=find(task.request.workflow_ref.prefix+';ModelForm;cmpDiagram');
      if(node.type!==p.type){
        outcome={after,create_mismatch:{expected:p.type,actual:node.type}};
        throw Error('Created node type mismatch: expected '+p.type+', observed '+node.type);
      }
      if(settleJavascript && pendingNode && node.ref.node_id!==pendingNode)throw Error('Created JavaScript rendering owner changed');
      const visibility=await revealPosition({page,root:canvas,nodeId:node.ref.node_id,position:node.position,prefix:task.request.workflow_ref.prefix,
        remaining,readViewport,project:projectPosition,guard:async()=>{remaining();await ensureContext();guardGraph(baseline,await read(page,task),'Graph changed while revealing created node');}});
      placementNavigation.node_visibility=visibility;
      if(!visibility.fully_visible)throw Error('Created node and ports are not fully visible');
      after=await read(page,task);
      if(!sameGraph(baseline,after))throw Error('Created node graph changed after viewport navigation');
    }
    let dropLinkGuids;
    if(addOnly){
      const handle=await dropBinding.getProperty('createdLinkGuids');
      try{dropLinkGuids=await handle.jsonValue();}finally{await handle.dispose();}
    }
    outcome={status:'SUCCEEDED',effect_possible:true,after,...(collapseMessage?{message:collapseMessage}:{}),...(addOnly?{drop_link_guids:dropLinkGuids}:{})};
  }catch(error){if(error.placement_navigation_unverified){effectPossible=true;placementNavigationUncertain=true;}outcome={...outcome,status:effectPossible?'AMBIGUOUS':'NOT_APPLIED',effect_possible:effectPossible,...(effectPossible&&deletionUnconfirmed?{deletion_unconfirmed:true}:{}),error:String(error.message),...(!effectPossible&&error.code==='NODE_GRAPH_CONFLICT'?{error_code:error.code}:{}),...(placementRefusal?{placement_refusal:placementRefusal}:{})};}
  finally{try{if(held){await page.mouse.up();held=false;}if(transient==='delete'){const open=await questionLocator().count()===1?await questionPrefix():null,cancel=find((open??'msgbox')+';tlb;no');if(open&&await cancel.isVisible())await cancel.click({timeout:3000});}else if(transient){
    if(outcome.error_code==='NODE_GRAPH_CONFLICT')throw Error('Transient UI ownership is unconfirmed after a graph conflict');
    await page.keyboard.press('Escape');
  }
  if(['group_nodes','ungroup_node'].includes(task.effect.kind)&&effectPossible&&await questionLocator().count()===1){
    const end=Date.now()+4000;await closeMessage(()=>Math.max(1,end-Date.now()));
  }
  transient=false;outcome.cleanup_complete=true;}catch(error){outcome={...outcome,status:'AMBIGUOUS',cleanup_complete:false,cleanup_error:String(error.message)};}}
  if(dropBinding)await dropBinding.dispose().catch(()=>{});
  if(paletteScroll)outcome.palette_scroll=paletteScroll;
  if(placementNavigation)outcome.placement_navigation=placementNavigation;
  if(moveGeometry)outcome.move_geometry=moveGeometry;
  if(deletion)outcome.deletion=deletion;
  if(paletteScrollUncertain||placementNavigationUncertain)outcome.cleanup_complete=false;
  if(ownedWindowNodeId){
    if(outcome.cleanup_complete===true){
      outcome.add_only_window_pending=true;
      outcome.add_only_window_node_id=ownedWindowNodeId;
    }
    outcome.cleanup_complete=false;
  }
  return outcome;
}

// Read-only mask settling is shared by link navigation, hover preparation and the first look of the steps that follow the
// creation of a node. For these a dialog is a refusal at once: only a loading mask goes away by itself.
export async function observeLinkGraph(page,task,read,{maskOnly=false}={}) {
  for(let attempt=0;attempt<3;attempt++){
    try{return await read(page,task);}catch(error){
      if(attempt===2||!String(error.message).includes('Graph is blocked'))throw error;
      if(maskOnly&&await page.evaluate(()=>[...document.querySelectorAll('[role="dialog"]')].some(e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden')))throw error;
      const timeout=Math.min(15000,Math.max(1,task.deadline-Date.now()));
      await page.waitForFunction(selector=>![...document.querySelectorAll(selector)].some(e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden'),
        (maskOnly?'':'[role="dialog"],')+'.bg-mask-message,.x-mask-msg',{timeout}).catch(timedOut=>{throw maskOnly?error:timedOut;});
    }
  }
}

// Match link.create center-in-viewport and prepareLinkHover source hit-test.
// Full port footprints and the placement inset do not constrain this gesture.
async function linkPortGeometry(page,task) {
  return page.evaluate(({source_tid,target_tid,request})=>{
    const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
    const roots=exact(request.workflow_ref.prefix+';ModelForm;cmpDiagram');
    const rect=e=>{const b=e.getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:b.height};};
    const ports=[source_tid,target_tid].map(tid=>{
      // Match the primitive's owned-container selector, excluding outline copies.
      const matches=exact(tid).filter(e=>roots.length===1&&roots[0].contains(e)),e=matches[0];
      if(matches.length!==1)return null;
      const b=rect(e),x=b.x+b.width/2,y=b.y+b.height/2;
      const style=getComputedStyle(e),hit=document.elementFromPoint(x,y);
      return {rect:b,visible:b.width>0&&b.height>0&&style.visibility!=='hidden'&&style.display!=='none'
        &&x>=0&&y>=0&&x<=innerWidth&&y<=innerHeight,reachable:x<innerWidth&&y<innerHeight&&(hit===e||e.contains(hit))};
    });
    return {ready:ports.every(p=>p?.visible)&&ports[0].reachable,source_reachable:ports[0]?.reachable===true,
      scale:globalThis.bg?.app?.Application.FInstance.FMainForm.Items.Workspace.getActiveTab()?.Controller.FController.FDiagram.FmxGraph.view.scale,
      canvas:roots.length===1?rect(roots[0]):null,ports:ports.map(p=>p?.rect??null)};
  },task);
}

// A pair wider than the canvas at minimum zoom: keep the source hit-testable
// and scroll the held drag by the smallest delta that brings the target inside
// the canvas client box (scrollbars excluded), aiming 32px clear of its edges,
// within the native scroll range. A target at the content edge cannot get that
// clearance; 8px still keeps its centre inside. Null when impossible.
export function planLinkDragScroll(geometry,scroll){
  const source=geometry?.ports?.[0],target=geometry?.ports?.[1],box=scroll?.client;
  if(geometry?.source_reachable!==true||!source||!target||![box?.x,box?.y,box?.width,box?.height].every(Number.isFinite)
    ||![scroll?.left,scroll?.top,scroll?.max_left,scroll?.max_top].every(Number.isFinite))return null;
  const axis=(center,start,size,position,max)=>{
    // The bottom also hosts the console resize strip (LAB-736).
    const low=start+32,high=start+size-32;
    if(high<=low)return null;
    const wanted=Math.round(center<low?center-low:center>high?center-high:0);
    const delta=Math.min(Math.max(wanted,0-position),max-position),landed=center-delta;
    return landed>=start+8&&landed<=start+size-8?delta:null;
  };
  const x=axis(target.x+target.width/2,box.x,box.width,scroll.left,scroll.max_left);
  const y=axis(target.y+target.height/2,box.y,box.height,scroll.top,scroll.max_top);
  return x===null||y===null||x===0&&y===0?null:{x,y};
}

// Settle hover redraws before binding the drag epochs.
export async function prepareLinkHover(page,task,read,sameGraph,reveal,readViewport,project,observeGraph=observeLinkGraph,portGeometry=linkPortGeometry) {
  const observe=()=>observeGraph(page,task,read);
  const before=await observe();
  // The prior readBindings observation already permits node SVG replacement.
  // Preserve the same complete graph contract here, then bind fresh hover epochs.
  if(!sameGraph(task.effect.before,before)){
    // Failure-only bounded evidence; structural admission and no-gesture exit remain.
    const differences=[],pending=[{path:'$',expected:task.effect.before,observed:before}];
    let inspected=0;
    while(pending.length&&differences.length<32&&inspected++<512){
      const item=pending.pop();
      if(JSON.stringify(item.expected)===JSON.stringify(item.observed))continue;
      if(item.expected&&item.observed&&typeof item.expected==='object'&&typeof item.observed==='object'){
        const keys=[...new Set([...Object.keys(item.expected),...Object.keys(item.observed)])].slice(0,128);
        for(const key of keys.reverse())pending.push({path:(item.path+'.'+key).slice(0,240),expected:item.expected[key],observed:item.observed[key]});
      }else{
        const bounded=value=>value===undefined?'[undefined]':typeof value==='string'?value.slice(0,128):value===null||typeof value==='boolean'||typeof value==='number'?value:'[object]';
        differences.push({path:item.path,expected:bounded(item.expected),observed:bounded(item.observed)});
      }
    }
    throw Error('Graph changed before link hover: '+JSON.stringify({differences,truncated:pending.length>0}));
  }
  const root=page.locator('[data-tid='+JSON.stringify(task.request.workflow_ref.prefix+';ModelForm;cmpDiagram')+']');
  const source=root.locator('[data-tid='+JSON.stringify(task.source_tid)+']');
  if(await source.count()!==1)throw Error('Link hover source is not unique');
  const maskDeadline=Math.min(task.deadline,Date.now()+15000);
  let point,revealed=false;
  for(let attempt=0;attempt<10;attempt++){
    if(page[Symbol.for('loginom-dock.node-target-cancel')]?.has(task.effect.id))throw Error('Node target cancelled');
    point=await source.evaluate(async(e,{request,origin,build,deadline,sourceId,revealed})=>{
      const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
      const visible=e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden';
      let element=e;
      const point=()=>{const e=element,b=e.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2,hit=document.elementFromPoint(x,y);
        return {x,y,hit,reachable:b.width>0&&b.height>0&&x>=0&&y>=0&&x<innerWidth&&y<innerHeight&&(hit===e||e.contains(hit))};};
      const initial=point(),mask=initial.hit?.closest('.bg-mask-message');
      // Native Preview/graph refresh can mask ModelForm after readGraph has
      // returned. Wait read-only for this exact owner; never replay a gesture.
      if(!initial.reachable&&mask?.getAttribute('data-tid')===request.workflow_ref.prefix+';ModelForm'){
        const prep=globalThis.__loginomDockPreparationV1,app=globalThis.bg?.app;
        const receipt=prep&&[...prep.receipts.values()].find(r=>r.workflowId===request.workflow_ref.workflow_id&&r.phase==='verified');
        const card=app?.Application.FInstance.FMainForm.Items.Workspace.getActiveTab(),model=card?.Controller.FController;
        const contextChanged=()=>{
          if(location.origin!==origin||app?.Version!==build||globalThis.__loginomDockPreparationV1!==prep
            ||prep?.document!==document||prep.id!==request.document_id)return 'document';
          if(receipt?.phase!=='verified'||receipt.workflowId!==request.workflow_ref.workflow_id
            ||![...prep.receipts.values()].includes(receipt))return 'receipt';
          if(app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab()!==card||card.Controller.FController!==model
            ||!app.ModelForm||!(model instanceof app.ModelForm)
            ||!receipt.nodeTargetWorkflowNode||card.Controller.Node?.data?.node!==receipt.nodeTargetWorkflowNode)return 'owner';
          const tabs=exact(request.workflow_ref.tab_tid),roots=exact(request.workflow_ref.prefix+';ModelForm;cmpDiagram'),masks=exact(request.workflow_ref.prefix+';ModelForm');
          if(tabs.length!==1||tabs[0]!==receipt.tab||!tabs[0].isConnected||!tabs[0].classList.contains('x-tab-active'))return 'tab';
          if(masks.length!==1||model.FView?.el?.dom!==masks[0]||!visible(masks[0]))return 'model_form';
          if(roots.length!==1||model.FDiagram?.FmxGraph?.container!==roots[0]||!masks[0].contains(roots[0]))return 'graph';
          const sources=exact(e.getAttribute('data-tid')).filter(e=>roots[0].contains(e));
          if(sources.length!==1)return 'source';
          // Rebind only DOM drawings still owned by the same native controller,
          // workflow receipt and active tab. The full graph is checked before hover.
          element=sources[0];
          if([...document.querySelectorAll('[role="dialog"],.bg-mask-message,.x-mask-msg')].some(n=>visible(n)&&n!==masks[0]))return 'blocker';
          return null;
        };
        for(;;){
          const changed=contextChanged();
          // A browser-side exception is indistinguishable from transport loss.
          // These read-only refusals precede every hover/link gesture.
          if(changed)return {status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,
            error:'MODELFORM_MASK_CONTEXT_CHANGED: '+changed};
          if(Date.now()>=deadline)return {status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,
            error:'MODELFORM_MASK_TIMEOUT: owned graph mask did not clear before link hover'};
          if(!model.FView.el.dom.classList.contains('bg-mask-message'))break;
          await new Promise(resolve=>setTimeout(resolve,50));
        }
      }
      const current=point();
      if(current.reachable)return {x:current.x,y:current.y};
      // LAB-736: ConsoleForm's north resize strip can extend above the panel
      // and cover a port at the clipped bottom of the graph. Only this native,
      // nonmodal console permits guarded viewport navigation. Reveal the center
      // because the admitted link primitive uses it again to start its drag.
      const panels=['ConsoleForm','MF;ConsoleForm'].flatMap(exact),panel=panels[0];
      const component=panel&&globalThis.Ext?.getCmp?.(panel.id);
      const roots=exact(request.workflow_ref.prefix+';ModelForm;cmpDiagram');
      const diagram=globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab?.()?.Controller?.FController?.FDiagram;
      const graph=diagram?.FmxGraph,root=roots[0],sources=exact(e.getAttribute('data-tid')).filter(e=>root?.contains(e));
      if(Date.now()>=deadline||location.origin!==origin||bg?.app?.Version!==build
        ||panels.length!==1||!panel.classList.contains('x-panel-status')||component?.el?.dom!==panel||component.modal===true
        ||!current.hit?.matches('.x-resizable-handle.x-resizable-handle-north')||current.hit.parentElement!==panel
        ||roots.length!==1||graph?.container!==root||sources.length!==1||sources[0]!==element
        ||[...document.querySelectorAll('[role="dialog"],[aria-modal="true"],.bg-mask-message,.x-mask-msg,.x-menu,.x-tip')].some(visible))return null;
      const owners=diagram.FNodes?.FCollection?.filter(n=>n.FGuid===sourceId);
      if(owners?.length!==1)return null;
      const ports=(owners[0].FPorts??[]).flatMap(p=>p.FCollection??[]).filter(p=>p.parent===owners[0]
        &&p.FCell?.parent===owners[0].FCell&&p.FGuid&&p.data&&p.FType===1&&p.FSubType===1
        &&graph.view.getState(p.FCell)?.shape?.node===element);
      if(ports.length!==1)return null;
      const v=root.getBoundingClientRect();
      // The drawing above proves the port. Inside a submodel its centre is 3 px off in the diagram: a link or nothing is there.
      const hit=graph.getCellAt(current.x-v.x+root.scrollLeft,current.y-v.y+root.scrollTop);
      if(hit&&hit.edge!==true&&hit!==ports[0].FCell)return null;
      return revealed?null:{reveal:true};
    },{request:task.request,origin:task.origin,build:task.build,deadline:maskDeadline,sourceId:task.effect.parameters?.edge?.source,revealed});
    if(point?.status==='NOT_APPLIED')return point;
    if(point?.reveal){
      revealed=true;
      const remaining=()=>{
        if(page[Symbol.for('loginom-dock.node-target-cancel')]?.has(task.effect.id))throw Error('Node target cancelled');
        const ms=task.deadline-Date.now();if(ms<=0)throw Error('Link hover deadline elapsed');return ms;
      };
      const guard=async()=>{remaining();if(!sameGraph(before,await observe()))throw Error('Graph changed during link source reveal');};
      await guard();
      const node=before.nodes.find(n=>n.ref.node_id===task.effect.parameters.edge.source);
      const target=task.effect.parameters.edge.target;
      const navigation=await reveal({page,root,nodeId:target===undefined?node.ref.node_id:[node.ref.node_id,target].map(node_id=>({node_id,ports_only:true})),position:node.position,prefix:task.request.workflow_ref.prefix,
        scrollNode:true,remaining,guard,readViewport,project});
      // Precedes every hover/link gesture, like the read-only refusals above.
      if(target!==undefined){const geometry=await portGeometry(page,task);if(!geometry.ready)return {status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,
        reason:'link_ports_unreachable',error:'Link endpoint ports are unreachable: '+JSON.stringify({...geometry,zoom_steps:navigation.zoom_steps})};}
      await guard();point=null;
      continue;
    }
    if(point)break;
    await page.waitForTimeout(50);
  }
  if(!point){
    const refusal=Error('Link hover source is covered');
    // Failure-only DOM identities, never text/values or an actionable UI ref.
    // Keep this below node.apply's existing 1000-character error-message cap.
    try{
      const diagnostic=await page.evaluate(({sourceTid,rootTid})=>{
        const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
        const roots=exact(rootTid),drawn=exact(sourceTid),sources=drawn.filter(e=>roots[0]?.contains(e));
        if(roots.length!==1||sources.length!==1)return {source_identity_changed:true,source_tid:sourceTid.slice(0,96),
          root_matches:roots.length,source_matches:drawn.length,
          graph_source_matches:roots.length===1?sources.length:null};
        const e=sources[0],b=e.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2,hit=document.elementFromPoint(x,y);
        const describe=n=>n?{tag:n.tagName.toLowerCase().slice(0,24),tid:n.getAttribute('data-tid')?.slice(0,96)??null,
          role:n.getAttribute('role')?.slice(0,24)??null,class:n.getAttribute('class')?.slice(0,96)??null}:null;
        const diagnostic={source_tid:sourceTid.slice(0,208),point:[x,y],reachable:hit===e||e.contains(hit),testable:new URL(location.href).searchParams.get('testable')==='true',
          covering:describe(hit),anchor:describe(hit?.closest('[data-tid],[role="tooltip"],[role="dialog"],.x-tip,.x-menu,.x-panel,.bg-mask-message,.x-mask-msg')),ancestors:[]};
        for(let n=hit?.parentElement;n&&diagnostic.ancestors.length<6;n=n.parentElement)diagnostic.ancestors.push(describe(n));
        while(JSON.stringify(diagnostic).length>900&&diagnostic.ancestors.length){diagnostic.ancestors.pop();diagnostic.truncated=true;}
        // Attribute control characters can expand sixfold when JSON-escaped.
        for(let limit=48;JSON.stringify(diagnostic).length>900;limit=Math.floor(limit/2)){
          diagnostic.source_tid=diagnostic.source_tid.slice(0,limit);
          for(const node of [diagnostic.covering,diagnostic.anchor])if(node)
            for(const key of ['tid','role','class'])if(typeof node[key]==='string')node[key]=node[key].slice(0,limit);
          diagnostic.truncated=true;
        }
        return diagnostic;
      },{sourceTid:task.source_tid,rootTid:task.request.workflow_ref.prefix+';ModelForm;cmpDiagram'});
      refusal.message+=': '+JSON.stringify(diagnostic);
    }catch{
      // Best-effort diagnostics must never replace the original refusal.
    }
    throw refusal;
  }
  if(!sameGraph(before,await observe()))throw Error('Graph changed before link hover gesture');
  if(page[Symbol.for('loginom-dock.node-target-cancel')]?.has(task.effect.id))throw Error('Node target cancelled');
  if(Date.now()>=task.deadline)throw Error('Link hover deadline elapsed');
  await page.mouse.move(point.x,point.y);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const after=await observe();
  if(!sameGraph(before,after))throw Error('Graph changed during link hover');
  return after;
}

export function createNodeTargetBrowserAdapter({execute,origin,build,pinned,record=async()=>{},requireNoNativeWindow=false,answerClientError=async()=>null}) {
  if(build!=='7.4.2')throw new Error('Node target browser profile is verified only for Loginom 7.4.2');
  let request;
  const graphBlockers='[role="dialog"],.bg-mask-message,.x-mask-msg';
  const nativeWindowBlockers='[role="dialog"],.x-window,[role="alertdialog"],[aria-modal="true"],[data-tid$=";WizrdMCF"]';
  const task = extra => ({request,types:NODE_TYPES,origin,build,
    ...(requireNoNativeWindow?{window_blocker_selector:nativeWindowBlockers,track_link_guids:true}:{}),...extra});
  const readCode = t => `async page => (${readGraph.toString()})(page,${JSON.stringify(t)})`;
  const call = (code,deadline,replyMargin=0) => execute(code,{timeout:Math.max(1,deadline-Date.now())+replyMargin});
  const observeGraph=async(value,deadline,{readBindings=false,releaseNode}={})=>{
      request=value;
      const renderDeadline=Math.min(deadline,Date.now()+15000);
      let maskRefresh=0,clientErrorAsked=false;
      for(;;){
        try{return await call(readCode(task({read_bindings:readBindings,release_node:releaseNode})),deadline);}
        catch(error){
          const message=String(error.message);
          if(['Visible port identity is not rendered','Node identity is not rendered'].some(value=>message.includes(value))&&Date.now()<renderDeadline){
            // Restored mxGraph can publish a cached node/port one animation
            // frame before attaching its SVG. Re-read the complete graph. This is
            // a read-only observation retry; no gesture is repeated.
            // A background document may suspend frames entirely; it must not
            // keep this read pending beyond the enclosing observation budget.
            await call('async page => {await page.evaluate(()=>new Promise(resolve=>{const timer=setTimeout(resolve,100);requestAnimationFrame(()=>requestAnimationFrame(()=>{clearTimeout(timer);resolve();}));}));return true;}',deadline);
            await new Promise(resolve=>setTimeout(resolve,80));
            continue;
          }
          if(!clientErrorAsked&&message.includes('Graph is blocked')){
            clientErrorAsked=true;
            const answered=await answerClientError(deadline);
            if(answered?.status==='closed')continue;
            if(answered)throw Error(clientErrorNote(answered));
          }
          if(requireNoNativeWindow&&message.includes('Graph is blocked by a native window'))
            throw Object.assign(Error('Graph is blocked by a native window. Close it, wait for the graph to settle, then inspect the same operation.'),
              {code:'NODE_ADD_ONLY_GRAPH_BLOCKED'});
          if(maskRefresh++>=2 || !message.includes('Graph is blocked') || Date.now()>=deadline)throw error;
          // Observe only: a transient loading mask may arrive after the prior
          // graph receipt. Wait for its disappearance, then recheck the complete
          // original preparation identity; never retry a possible gesture.
          await call(`async page => {await page.waitForFunction(selector=>![...document.querySelectorAll(selector)].some(e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden'),${JSON.stringify(graphBlockers)},{timeout:${Math.max(1,Math.min(15000,deadline-Date.now()))}});return true;}`,deadline);
        }
      }
  };
  const workflowOptions=(value,ctx)=>({receipt_namespace:'node-workflow:'+value.document_id,receipt_id:ctx.receipt_id,
    operation_id:ctx.receipt_id,receipt_signature:createHash('sha256').update(JSON.stringify(value)).digest('hex')});
  // Bind the exact ports and bring both into one view; never drag. A pair
  // that cannot share the canvas even at minimum zoom is a refusal.
  const revealLink=async(effect,deadline,signal)=>{
    const graph=await observeGraph(request,deadline);
    signal?.throwIfAborted();if(Date.now()>=deadline)throw Error('Connect deadline elapsed');
    if(!samePlacementGraph(effect.before,graph))return {status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,reason:'connect_graph_changed'};
    const edge=effect.parameters.edge,source=graph.nodes.find(n=>n.ref.node_id===edge.source),target=graph.nodes.find(n=>n.ref.node_id===edge.target);
    if(!source||source.locked||!target||target.locked)throw Error('Exact unlocked link endpoints required');
    // Reuse the complete native graph reader, including its strictly verified
    // rendered-port cache fallback; a second SVG-only resolver loses that identity.
    const bindingGraph=await observeGraph(request,deadline,{readBindings:true});
    const {native_bindings:bindings,...observed}=bindingGraph;
    if(!samePlacementGraph(graph,observed))return {status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,reason:'connect_binding_graph_changed'};
    const resolve=(id,direction,index)=>{
      const matches=bindings.filter(b=>b.node_id===id);
      if(edge.kind){
        const kind=direction==='outputs'?'variables':edge.kind,ports=matches.length===1?matches[0][direction==='outputs'?'variable_outputs':'variable_inputs']?.filter(p=>p.kind===kind&&p.port===index):[];
        if(ports?.length!==1)throw Error('Exact variable port disappeared');
        return {label:matches[0].label,index:ports[0].native_index,kind:kind==='control'?'control_var':'var'};
      }
      if(matches.length!==1||!Number.isInteger(matches[0][direction][index]))throw Error('Exact tabular port disappeared');
      const kind=matches[0][direction==='inputs'?'input_kinds':'output_kinds']?.[index]??'data';
      if(!['data','tree'].includes(kind))throw Error('Unknown owned port kind');
      return {label:matches[0].label,index:matches[0][direction][index],kind};
    };
    const bound={source:resolve(edge.source,'outputs',edge.output),target:resolve(edge.target,'inputs',edge.input)};
    if(bound.source.kind!==bound.target.kind&&!(bound.source.kind==='var'&&bound.target.kind==='control_var'))throw Error('Incompatible source and target port kinds');
    signal?.throwIfAborted();if(Date.now()>=deadline)throw Error('Connect deadline elapsed');
    const hoverTask=task({effect,deadline,target_tid:request.workflow_ref.prefix+';Graph;'+bound.target.label+';Input_'+(bound.target.kind==='control_var'?'ControlVar':(bound.target.kind==='var'?'Var-':bound.target.kind==='tree'?'DataTree-':'Data-')+bound.target.index),source_tid:request.workflow_ref.prefix+';Graph;'+bound.source.label+';Output_'+(bound.source.kind==='var'?'Var-':bound.source.kind==='tree'?'DataTree-':'Data-')+bound.source.index});
    const navigation=await call(`async page=>{
      const t=${JSON.stringify(hoverTask)},remaining=()=>{
        if(page[Symbol.for('loginom-dock.node-target-cancel')]?.has(t.effect.id))throw Error('Node target cancelled');
        const value=t.deadline-Date.now();if(value<=0)throw Error('Connect deadline elapsed');return value;
      };
      const guard=async()=>{remaining();const graph=await (${observeLinkGraph.toString()})(page,t,${readGraph.toString()});remaining();if(!(${samePlacementGraph.toString()})(t.effect.before,graph))throw Error('Graph changed during link source navigation; next_step: dock_operation_inspect for the original node operation before retrying');};
      await guard();
      const geometry=await (${linkPortGeometry.toString()})(page,t);
      if(geometry.ready)return {zoom_steps:0};
      const navigation=await (${revealNodePlacement.toString()})({page,root:page.locator('[data-tid='+JSON.stringify(t.request.workflow_ref.prefix+';ModelForm;cmpDiagram')+']'),
        nodeId:${JSON.stringify([source.ref.node_id,target.ref.node_id].map(node_id=>({node_id,ports_only:true})))},position:${JSON.stringify(source.position)},prefix:t.request.workflow_ref.prefix,
        remaining,guard,readViewport:${nodePlacementViewport.toString()},project:${nodePlacementPoint.toString()}});
      await guard();const after=await (${linkPortGeometry.toString()})(page,t);
      if(after.ready)return navigation;
      // Minimum zoom cannot hold both ports. Reveal the source alone; the held
      // link drag then scrolls the canvas to the target (planned, bounded).
      const root=page.locator('[data-tid='+JSON.stringify(t.request.workflow_ref.prefix+';ModelForm;cmpDiagram')+']');
      await (${revealNodePlacement.toString()})({page,root,nodeId:${JSON.stringify([{node_id:source.ref.node_id,ports_only:true}])},
        position:${JSON.stringify(source.position)},prefix:t.request.workflow_ref.prefix,scrollNode:true,
        remaining,guard,readViewport:${nodePlacementViewport.toString()},project:${nodePlacementPoint.toString()}});
      await guard();const held=await (${linkPortGeometry.toString()})(page,t);
      const scroll=await root.evaluate(e=>{const b=e.getBoundingClientRect();return {left:e.scrollLeft,top:e.scrollTop,max_left:e.scrollWidth-e.clientWidth,
        max_top:e.scrollHeight-e.clientHeight,client:{x:b.x+e.clientLeft,y:b.y+e.clientTop,width:e.clientWidth,height:e.clientHeight}};});
      const drag_scroll=(${planLinkDragScroll.toString()})(held,scroll);
      if(!drag_scroll)return {unreachable:'Link endpoint ports are unreachable: '+JSON.stringify({...after,zoom_steps:navigation.zoom_steps,held_source:held.source_reachable,scroll})};
      return {...navigation,drag_scroll};
    }`,deadline);
    if(navigation?.unreachable)return {status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,reason:'link_ports_unreachable',error:navigation.unreachable};
    return {bound,hoverTask,dragScroll:navigation?.drag_scroll};
  };
  // Boxes of everything drawn on the canvas, in model coordinates: bodies, captions, ports and notes, but not links.
  // `except` leaves out the drawings of the node that is about to move.
  const canvasBoxes=(tid,except,deadline)=>call(`async page=>page.locator('[data-tid='+${JSON.stringify(JSON.stringify(tid))}+']').evaluate((e,except)=>{
    const view=(${nodePlacementViewport.toString()})(e),own=except&&bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram;
    const cell=own?.FNodes.FCollection.filter(n=>n.FGuid===except)[0]?.FCell,body=cell&&own.FmxGraph.view.getState(cell)?.shape?.node?.getAttribute('data-tid');
    if(except&&!body)return null;
    const model=(value,origin,scroll,shift)=>(value-origin+scroll)/view.scale-shift;
    return [...e.querySelectorAll('[data-tid*=";Graph;"]')].filter(n=>{const id=n.getAttribute('data-tid');return !id.includes('|')&&id!==body&&!id.startsWith(body+';');})
      .map(n=>n.getBoundingClientRect()).filter(b=>b.width>2&&b.height>2)
      .map(b=>({left:model(b.left,view.x,view.scroll.x,view.translate.x),right:model(b.right,view.x,view.scroll.x,view.translate.x),
        top:model(b.top,view.y,view.scroll.y,view.translate.y),bottom:model(b.bottom,view.y,view.scroll.y,view.translate.y)}));
  },${JSON.stringify(except??null)})`,deadline).catch(()=>null);
  // The place along the links for a new node, or for an existing one whose port another node covers.
  const layoutPlace=async(value,graph,tid,deadline,reserved=[],connection)=>{
    const moving=value.target.kind==='existing'?value.target.ref.node_id:undefined,others=graph.nodes.filter(n=>n.ref.node_id!==moving);
    // On an empty canvas the grid search below picks the first visible place.
    if(!others.length||others.some(n=>!Number.isFinite(n.position?.x)||!Number.isFinite(n.position?.y)))return null;
    const obstacles=await canvasBoxes(tid,moving,deadline);
    // Each node draws at least a body; fewer boxes mean an unmeasured canvas.
    if(!Array.isArray(obstacles)||obstacles.length<others.length)return null;
    const own=graph.nodes.find(n=>n.ref.node_id===moving),size=n=>nodeFootprint({type:n.type,label:n.label,inputs:(n.inputs?.length??0)+(n.variable_inputs?.length??0),
      outputs:(n.outputs?.length??0)+(n.variable_outputs?.length??0)});
    return layoutPosition({nodes:others.map(n=>({id:n.ref.node_id,...n.position,height:size(n).height,scenario:n.type==='variables.user'||n.boundary_role!==undefined})),
      links:[...graph.links,...graph.variable_links??[]].map(e=>[e.source,e.target]).filter(ids=>!ids.includes(moving)),
      sources:[...[...value.inputs,...value.variable_inputs??[]].map(i=>i.source.node_id),...connection?[connection]:[]],
      footprint:own?size(own):nodeFootprint({type:value.target.type,label:value.target.label}),
      obstacles:[...obstacles,...reserved.map(p=>({left:p.x-32,right:p.x+96,top:p.y-40,bottom:p.y+160}))],
      requested:own?undefined:value.target.position,min:NODE_POSITION_MIN});
  };
  return {
    async needsWorkflowActivation(value,ctx){
      ctx.signal?.throwIfAborted();
      return call(`async page=>(${needsPreparedWorkflowActivation.toString()})(page,${JSON.stringify({request:value,origin,build})})`,ctx.deadline);
    },
    async readWorkflowReceipt(value,ctx){
      return call(withBrowserReceipt('null',{...workflowOptions(value,ctx),receipt_read:true}),ctx.deadline);
    },
    async verifyWorkflow(value,ctx){
      ctx.signal?.throwIfAborted();
      return call(`async page => (${activatePreparedWorkflow.toString()})(page,${JSON.stringify({request:value,origin,build,deadline:ctx.deadline,observeOnly:true})})`,ctx.deadline);
    },
    async activateWorkflow(value,ctx){
      request=value;ctx.signal?.throwIfAborted();
      const options=workflowOptions(value,ctx);
      const code=withBrowserReceipt(`(${activatePreparedWorkflow.toString()})(page,${JSON.stringify(task({deadline:ctx.deadline,...(ctx.waitForActive===true?{waitForActive:true}:{})}))})`,options);
      try{return await call(code,ctx.deadline);}
      catch(error){
        // Reconcile a lost transport reply by reading the original receipt only.
        const inspected=await call(withBrowserReceipt('null',{...options,receipt_read:true}),Date.now()+15000);
        if(inspected.output?.state==='completed')return inspected.output.receipt;
        throw error;
      }
    },
    observe:observeGraph,
    // Native port GUIDs at both ends of every drawn link, or null when one of them is not bound.
    observeNativeLinks:async(value,deadline)=>(await call(readCode(task({request:value,read_only:true,include_native_links:true})),deadline)).native_links??null,
    noteSchemaSettingsChange(node,deadline){
      const event={kind:'settings',documentId:node.document_id,nodeId:node.node_id,origin,build};
      return call(`async page=>page.evaluate(${schemaRowCountEvent.toString()},${JSON.stringify(event)})`,deadline).catch(()=>false);
    },
    observeInputLink:(value,nodeId,deadline)=>call(readCode(task({request:value,read_only:true,capture_input_for:nodeId})),deadline),
    async choosePosition(value,graph,deadline,signal,reserved,connection){
      // Only new REST auto-placement and its private implicit encoder (the
      // reserved argument) use the larger footprint; other nodes keep policy.
      const clearance=value.target.kind==='new'&&!value.target.position&&(['integration.rest_request','integration.soap_request','imports.database'].includes(value.target.type)||reserved!==undefined);
      signal?.throwIfAborted();
      if(!samePlacementGraph(graph,await observeGraph(value,deadline),{allowOutputBoundaryRelayout:false}))
        throw Object.assign(Error('Graph changed before automatic placement'),{code:'NODE_PLACEMENT_GRAPH_CHANGED'});
      const tid=value.workflow_ref.prefix+';ModelForm;cmpDiagram';
      // Lay the node out along its links first (D74). The grid search below knows only the visible canvas and stays
      // for a canvas whose drawings cannot be measured or leave no such place.
      const laidOut=await layoutPlace(value,graph,tid,deadline,reserved,connection);
      if(laidOut)return laidOut;
      if(value.target.kind==='new'&&value.target.position)return structuredClone(value.target.position);
      return call(`async page=>page.locator('[data-tid='+${JSON.stringify(JSON.stringify(tid))}+']').evaluate(e=>{
        const b=e.getBoundingClientRect(),width=Math.min(b.right,innerWidth)-b.x,height=Math.min(b.bottom,innerHeight)-b.y;
        const view=(${nodePlacementViewport.toString()})(e);
        const occupied=[...e.querySelectorAll('[data-tid*=";Graph;"]')].map(n=>n.getBoundingClientRect()).filter(r=>r.width>0&&r.height>0);
        // The private REST encoder must not occupy the caller's explicit
        // future REST location. No synthetic node or public parameter is added.
        for(const position of ${JSON.stringify(reserved??[])}){
          const p=(${nodePlacementPoint.toString()})(view,position),s=view.scale;
          occupied.push({left:p.x-32*s,right:p.x+96*s,top:p.y-40*s,bottom:p.y+160*s});
        }
        // At minimum native zoom the coarse grid can miss the remaining gap
        // and choose an overflow row beyond the native scroll range (D28).
        // Preserve the previous coarse and automatic JS 40px passes first:
        // the additional 32px grid does not contain every 40px point.
        const grids=[[160,128]];
        if(${value.target.kind==='new'&&value.target.type==='programming.javascript'&&!value.target.position})grids.push([40,40]);
        grids.push([32,32]);
        let canvasReady=false;
        for(const [dx,dy] of grids)for(let y=80;y<height-80;y+=dy)for(let x=80;x<width-96;x+=dx){
          const position=(${nodePlacementPosition.toString()})(view,{x:b.x+x,y:b.y+y});
          if(position.x<${NODE_POSITION_MIN}||position.y<${NODE_POSITION_MIN}||position.x>10000||position.y>10000)continue;
          const screen=(${nodePlacementPoint.toString()})(view,position),px=screen.x,py=screen.y,hit=document.elementFromPoint(px,py);
          if(px<0||py<0||!hit||!(hit===e||e.contains(hit))||hit.closest?.('[role="dialog"],.x-window,.x-mask,.x-mask-msg'))continue;
          canvasReady=true;
          if(${clearance}?!(${nodePlacementGap.toString()})(view,screen,occupied):occupied.some(r=>px>r.left-72&&px<r.right+96&&py>r.top-56&&py<r.bottom+72))continue;
          return position;
        }
        const overflow=(${nodePlacementOverflow.toString()})(view,occupied,${NODE_POSITION_MIN},10000,${clearance?112:0});
        if(overflow){
          // Use the explicit-position refusal's bounded visible suggestion,
          // rather than handing creation an overflow row it cannot reach.
          const position=(${nodePlacementOverflow.toString()})(view,occupied,${NODE_POSITION_MIN},10000,0,overflow,point=>{
            if(!(${nodePlacementGap.toString()})(view,point,occupied))return false;
            const hit=document.elementFromPoint(point.x,point.y);
            return !!hit&&(hit===e||e.contains(hit))&&!hit.closest('[role="dialog"],.x-window,.x-mask,.x-mask-msg');
          });
          if(position)return position;
          // A full viewport can still have a free native row below it. The
          // journaled create procedure reveals and hit-tests this position
          // before dragging; never relax the drawing clearance or model bound.
          if(canvasReady&&(${nodePlacementGap.toString()})(view,(${nodePlacementPoint.toString()})(view,overflow),occupied))return overflow;
        }
        throw Error('target.position: no free visible canvas position or bounded model position; enlarge the canvas or supply an explicit position');
      })`,deadline);
    },
    async preflight(value,graph,deadline){
      if((value.inputs.length||value.variable_inputs?.length) && !pinned?.actions?.get('link.create'))throw new Error('Pinned link.create primitive is required');
      if(!graph.interaction_ready)throw new Error('Drag surface is not ready');
      if(value.target.kind==='new'){
        const title=NODE_TYPES[value.target.type].title.replace(/\s/g,'_');
        const tid=value.workflow_ref.prefix+';ModelForm;colVendors_Компоненты>'+NODE_TYPES[value.target.type].palette_group+'>'+title+';TreeText';
        const available=await call(`async page => page.locator('[data-tid='+${JSON.stringify(JSON.stringify(tid))}+']').evaluateAll(es=>es.length===1 && !!es[0].getBoundingClientRect().width && !es[0].closest('.x-item-disabled,.x-grid-row-disabled'))`,deadline);
        if(!available)throw new Error('Component unavailable in the observed platform/license or palette');
        // Palette rows below the viewport still have nonzero DOM bounds. Bring
        // this exact admitted component into view before capturing the drag.
        if(value.target.type!=='exports.text')await call(`async page => {const row=page.locator('[data-tid='+${JSON.stringify(JSON.stringify(tid))}+']');await row.scrollIntoViewIfNeeded({timeout:${Math.max(1,Math.min(15000,deadline-Date.now()))}});return row.evaluate(e=>{const b=e.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2,hit=document.elementFromPoint(x,y);if(x<0||y<0||x>=innerWidth||y>=innerHeight||!(hit===e||e.contains(hit)))throw Error('Palette row is covered after scrolling');return true;});}`,deadline);
      }
      if(value.target.kind==='existing' && graph.nodes.find(n=>n.ref.node_id===value.target.ref.node_id)?.locked)throw new Error('Node is locked');
      // Cycles are rejected against the full tabular graph before any creation.
      if(value.target.kind==='existing')for(const input of [...value.inputs,...value.variable_inputs??[]]){const seen=new Set(),queue=[value.target.ref.node_id];while(queue.length){const id=queue.pop();if(id===input.source.node_id)throw new Error('Requested link would create a cycle');if(seen.has(id))continue;seen.add(id);queue.push(...[...graph.links,...graph.variable_links??[]].filter(e=>e.source===id).map(e=>e.target));}}
    },
    // View navigation only, before a replacement deletes its old link.
    async probeLink(effect,deadline,signal){
      if(!pinned)return {reachable:true};
      const revealed=await revealLink(effect,deadline,signal);
      return revealed.status==='NOT_APPLIED'?{reachable:false,reason:revealed.reason,error:revealed.error??'Graph changed before link probe'}:{reachable:true};
    },
    positionMatches:(node,position,effect)=>{
      const geometry=effect?.receipt?.move_geometry;
      if(Math.abs(node.position.x-Math.round(position.x/8)*8)<0.1&&Math.abs(node.position.y-Math.round(position.y/8)*8)<0.1)return true;
      if(!geometry)return false;
      const original=effect.before.nodes.find(n=>n.ref.node_id===node.ref.node_id);
      if(effect.kind!=='move'||effect.receipt.status!=='SUCCEEDED'||effect.receipt.cleanup_complete!==true
        ||JSON.stringify(effect.parameters.ref)!==JSON.stringify(node.ref)||JSON.stringify(effect.parameters.position)!==JSON.stringify(position)
        ||!original)return false;
      return nativeMovePositionMatches(node.position,original.position,position,geometry);
    },
    async mutate(effect,deadline,signal){
      signal?.throwIfAborted();let cancellation;
      const cancel=()=>{cancellation=call(`async page=>{(page[Symbol.for('loginom-dock.node-target-cancel')]??=new Set()).add(${JSON.stringify(effect.id)});return true;}`,Math.max(deadline,Date.now()+3000));cancellation.catch(()=>{});};
      signal?.addEventListener('abort',cancel,{once:true});
      try{
      const t=task({effect,deadline});
      if(effect.kind==='connect' && pinned){
        // Reuse the admitted link primitive. It owns observed port rebinding,
        // graph-diff reconciliation, mouse cleanup and bounded validation.
        // A loading mask can arrive after any freshly created/renamed node,
        // not only Text Export. Re-observe read-only until that transient mask
        // clears before dispatching the single admitted link gesture.
        const revealed=await revealLink(effect,deadline,signal);
        if(revealed.status==='NOT_APPLIED')return revealed;
        const bound=revealed.bound,hoverTask=revealed.hoverTask,dragScroll=revealed.dragScroll;
        // A covered source is refused before any hover or drag; never strand it.
        const graph=await call(`async page=>(${prepareLinkHover.toString()})(page,${JSON.stringify(hoverTask)},${readGraph.toString()},${samePlacementGraph.toString()},${revealNodePlacement.toString()},${nodePlacementViewport.toString()},${nodePlacementPoint.toString()},${observeLinkGraph.toString()},${linkPortGeometry.toString()})`,deadline).catch(error=>{
          if(!String(error.message).includes('Link hover source is covered'))throw error;
          return {status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,reason:'link_source_covered',error:error.message};
        });
        if(graph?.status==='NOT_APPLIED')return graph;
        const legacy=bound=>({kind:'node',node_label:bound.label,workflow_ref:{tab_tid:request.workflow_ref.tab_tid,prefix:request.workflow_ref.prefix}});
        const params={source_node:legacy(bound.source),target_node:legacy(bound.target),
          source_port:{kind:bound.source.kind,index:bound.source.index},target_port:{kind:bound.target.kind,index:bound.target.index}};
        signal?.throwIfAborted();if(Date.now()>=deadline)throw Error('Connect deadline elapsed');
        const receipt=await call(makeCapabilityCode(pinned.actions.get('link.create'),pinned.selectors,params,{mode:'apply',operation_id:effect.id,expected_build:build,
          deadline_at:deadline,node_target_graph_reader:readGraph,node_target_context:{request,graph_baseline:graph,graph_probe:task(),dom_epoch:graph.dom_epoch,...(dragScroll?{drag_scroll:dragScroll}:{}),nodes:[{id:effect.parameters.edge.source,tid:bound.source.label,dom_epoch:graph.nodes.find(n=>n.ref.node_id===effect.parameters.edge.source).dom_epoch},{id:effect.parameters.edge.target,tid:bound.target.label,dom_epoch:graph.nodes.find(n=>n.ref.node_id===effect.parameters.edge.target).dom_epoch}]},node_target_cancellation_id:effect.id,receipt_namespace:'node-target:'+request.document_id,receipt_id:effect.id,
          receipt_signature:createHash('sha256').update(JSON.stringify(effect)).digest('hex')}),deadline);
        if(receipt.error?.message==='Validated link target is no longer ready'){
          try{
            const diagnostic=await call(`async page=>{const key=Symbol.for('loginom-dock.node-target-link-diagnostic'),value=page[key];delete page[key];return value?.operation_id===${JSON.stringify(effect.id)}?value:null;}`,deadline);
            if(diagnostic)await record({operation_id:effect.id,phase:'node_target_link_validation_refused',internal_provenance:'node_target_v1',diagnostic});
          }catch{/* Diagnostic failure must preserve the original receipt. */}
        }
        return receipt;
      }
      const options={receipt_namespace:'node-target:'+request.document_id,receipt_id:effect.id,
        operation_id:effect.id,receipt_signature:createHash('sha256').update(JSON.stringify(effect)).digest('hex')};
      // Allow cleanup and receipt delivery after the original create deadline.
      return await call(withBrowserReceipt(`(${mutateGraph.toString()})(page,${JSON.stringify(t)},${readGraph.toString()},${exportPaletteScroll.toString()},${nodePlacementViewport.toString()},${nodePlacementPoint.toString()},${revealNodePlacement.toString()},${samePlacementGraph.toString()},${nodePlacementOverflow.toString()},${nodePlacementGap.toString()},{bind:${bindAddOnlyDrop.toString()},read:${readAddOnlyDrop.toString()},settle:${settleAddOnlyDrop.toString()}},${nativeMovePositionMatches.toString()},${ownedLinkPoint.toString()})`,options),deadline,effect.kind==='create'?5000:0);
      }finally{signal?.removeEventListener('abort',cancel);if(cancellation){await cancellation;await call(`async page=>{page[Symbol.for('loginom-dock.node-target-cancel')]?.delete(${JSON.stringify(effect.id)});return true;}`,Date.now()+3000);}}
    },
    readNodeGroup:(node_id,deadline)=>call(`async page=>(${readNodeGroup.toString()})(page,${JSON.stringify({request,node_id,origin,build,budget:Math.max(1,Math.min(20000,deadline-Date.now()))})})`,deadline),
    async verifyAddOnlyCleanup(graph,deadline){
      const scoped={document_id:graph.document_id,workflow_ref:graph.workflow_ref};
      const probe=task({request:scoped,window_blocker_selector:nativeWindowBlockers});
      return call(`async page=>{
        const read=${readGraph.toString()},probe=${JSON.stringify(probe)},expected=${JSON.stringify(graph)};
        const first=await read(page,probe);
        if(!first.interaction_ready||JSON.stringify(first)!==JSON.stringify(expected))return false;
        await page.waitForTimeout(200);
        const second=await read(page,probe);
        return Date.now()<${deadline}&&JSON.stringify(second)===JSON.stringify(first);
      }`,deadline);
    },
    async reconcile(effect,graph,deadline){
      const options={receipt_namespace:'node-target:'+request.document_id,receipt_id:effect.id,
        operation_id:effect.id,receipt_signature:createHash('sha256').update(JSON.stringify({...effect,receipt:undefined})).digest('hex'),receipt_read:true};
      const value=await call(withBrowserReceipt('null',options),deadline);
      const receipt=value.output?.receipt;
      return {completed:value.output?.state==='completed',verified:value.output?.state==='completed' && ['SUCCEEDED','AMBIGUOUS'].includes(receipt?.status),
        cleanup_complete:receipt?.cleanup_complete===true,receipt};
    },
  };
}
