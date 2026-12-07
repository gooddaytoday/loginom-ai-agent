import { isDeepStrictEqual } from 'node:util';
import {readPreparedNodeContext} from './node-context.mjs';
import {readPackageState} from './package-state.mjs';
import {createRedactor} from './redact.mjs';

export const packageReadOnlyAdvice = 'The saved package is read-only and the lock owner is unverified. Ask the user for permission to use Save As with a new name before proceeding.';

export const editedDraftAdvice = 'Ask the user to save or discard their changes in the open Loginom wizard. Wait for the user to finish, then call dock_operation_inspect for the same operation_id.';

export function verifyRetainedDraft(request) {
  const reportCheck=typeof request==='object';
  const key=reportCheck?request.key:request;
  const draft=globalThis.__loginomDockPreparationV1?.retainedDraft;
  if(draft?.key!==key)return false;
  const result=draft.verify(false,reportCheck);
  if(result===true)return true;
  return reportCheck?(result||'snapshot_unavailable'):'RETAINED_DRAFT_CHANGED';
}

export function verifyRetainedStep(ticket) {
  const step=globalThis.__loginomDockPreparationV1?.retainedStep;
  return !!step&&step.ticket===ticket&&step.verify();
}

// A settled preparation can attest the current contents of the same native
// scenario in one read. Historical snapshots remain with their operations.
async function captureWorkspaceStep(page, options) {
  return page.evaluate(async ({origin, pathname, expectedBuild, sessionId, workflowRef, replayId, prepareId,
    inspectState, operationId, intent, packagePath, reserveActivation, continuation, captureDraft, requiredPackagePath, fromFilesTab, deadline})=>{
    const state=globalThis.__loginomDockPreparationV1,app=globalThis.bg?.app;
    const refused=reason=>({status:'NOT_READY',reason});
    if(location.origin!==origin||location.pathname!==pathname||app?.Version!==expectedBuild
      ||state?.document!==document||workflowRef&&state.id!==workflowRef.document_id) return refused('WORKFLOW_LOST');
    if(captureDraft){
      state.retainedDraft?.dispose?.();
      delete state.retainedDraft;
      // Remember the opening even if its controls cannot be safely sampled.
      if(continuation.node.surface==='wizard')state.retainedDraft={key:continuation.observed.key,verify:()=>false};
    }
    if([...state.receipts.values()].some(r=>r.restore?.pending||r.restore?.replaced))return refused('NATIVE_MESSAGE_BOX_BLOCKED');
    const activation=state.stepActivation;
    const request=JSON.stringify({session:sessionId,intent,packagePath,workflowRef});
    if(activation&&(activation.operationId!==operationId||activation.request!==request))return refused('OPERATION_CONFLICT');
    const replay=replayId&&state.receipts.get(replayId);
    const workflowId=replayId?replay?.workflowId:workflowRef.workflow_id;
    const records=[...state.receipts.values()].filter(r=>r.phase==='verified'&&r.workflowId===workflowId);
    const source=records[0];
    const samePath=(a,b)=>a?.length===b?.length&&a?.every((part,i)=>part.tid===b[i].tid&&part.label===b[i].label);
    if(!source||replayId&&!records.includes(replay))return refused('WORKFLOW_LOST');
    if(!replayId&&!samePath(source.crumbs,workflowRef.navigation_path))return refused('WORKFLOW_CHANGED');
    const owner=source.nodeTargetWorkflowNode??source.stepWorkflowNode;
    const session=source.stepSession;
    if(requiredPackagePath){
      const file=source.packageNode?.PackageFileName;
      if(typeof file!=='string'||'/'+file.replaceAll('\\','/').replace(/^\/+/, '')!==requiredPackagePath)
        return refused('WORKFLOW_CHANGED');
    }
    const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
    const tabTid=source.tab?.getAttribute('data-tid'),tabSuffix=tabTid?.match(/^MF;cntMain;cntWorkspace;Workspace;t\.br;tb(-\d+)?$/);
    if(!tabSuffix||workflowRef&&workflowRef.tab_tid!==tabTid)return refused('WORKFLOW_CHANGED');
    // Older hosts may not expose the native workflow or graph classes. Their
    // original exact-path preparation and node guards remain the authority.
    if(!owner||!session)return {status:'UNAVAILABLE'};
    const tabEntries=exact(tabTid);
    if(tabEntries.length!==1||tabEntries[0]!==source.tab)return refused('WORKFLOW_LOST');
    const active=source.tab.classList.contains('x-tab-active');
    const prefix='MF;TF'+(tabSuffix[1]??'');
    if(workflowRef&&workflowRef.prefix!==prefix)return refused('WORKFLOW_CHANGED');
    const main=app.Application?.FInstance?.FMainForm,connection=main?.FMapTree?.FServerConnection;
    if(!connection||connection.Connected!==true||main.FReconnecting===true
      ||session.connection!==connection||session.nativeSession!==connection.Session
      ||session.remote!==connection.FRemoteSession||session.local!==connection.FSession||session.account!==connection.UserName)
      return refused('WORKFLOW_CHANGED');
    if(records.some(r=>JSON.parse(r.request).session!==sessionId||r.tab!==source.tab||r.packageNode!==source.packageNode
      ||(r.nodeTargetWorkflowNode??r.stepWorkflowNode)!==owner))return refused('WORKFLOW_CHANGED');
    const visible=e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden';
    const activeBlocker=e=>{
      if(!visible(e))return false;
      const picker=e.closest?.('[data-tid="OpenDialogForm"]')??e;
      if(picker.getAttribute('data-tid')!=='OpenDialogForm')return true;
      const component=globalThis.Ext?.getCmp?.(picker.id);
      return !(component?.$className==='bg.filedialog.view.OpenDialogForm'
        &&component.el?.dom===picker&&component.hidden===true
        &&[...state.receipts.values()].some(r=>r.openDialogElement===picker&&r.openDialog===component));
    };
    const blockers=[...document.querySelectorAll('[role="dialog"],.x-window,.bg-dialog,.x-message-box,.bg-mask-message,.x-mask-msg,.x-form-invalid-under')].filter(activeBlocker);
    if(blockers.length&&!continuation){
      if(activation&&blockers.some(e=>!e.matches('.bg-mask-message,.x-mask-msg')))return refused('NATIVE_MESSAGE_BOX_BLOCKED');
      return operationId&&!activation?refused('UI_BLOCKED'):{status:'UNAVAILABLE'};
    }
    const tabs=[...document.querySelectorAll('[data-tid^="MF;cntMain;cntWorkspace;Workspace;t.br;tb"]')]
      .filter(t=>/^MF;cntMain;cntWorkspace;Workspace;t\.br;tb(?:-\d+)?$/.test(t.getAttribute('data-tid')));
    if(activation&&(activation.tab!==source.tab||activation.owner!==owner||activation.packageNode!==source.packageNode
      ||activation.preserved.some(item=>!tabs.includes(item.tab)||!item.graph.isConnected||item.graph.innerHTML!==item.html)))
      return refused('FOREIGN_WORKFLOW_CHANGED');
    if(fromFilesTab){
      const workspace=main.Items?.Workspace,card=workspace?.getActiveTab?.();
      const selected=tabs.filter(tab=>tab.classList.contains('x-tab-active'));
      const filesTabs=exact(fromFilesTab),filesPrefix='MF;TF'+(fromFilesTab.match(/;tb(-\d+)?$/)?.[1]??'');
      const files=exact(filesPrefix+';FileStorageForm'),form=card?.Controller?.FController;
      const sender=form?.FFileSenderManager,input=form?.FFileInput;
      if(active||selected.length!==1||filesTabs.length!==1||selected[0]!==filesTabs[0]||card?.tab?.el?.dom!==selected[0]
        ||files.length!==1||!visible(files[0])||form?.constructor?.name!=='FileStorageForm'||form.FView?.el?.dom!==files[0]
        ||sender?.constructor?.name!=='FileSenderManager'||sender.FActiveLoadersCount!==0||sender.FLastConflictResult!==undefined
        ||Object.keys(sender.FCurrentUploadFilePaths??{}).length||input?.isConnected!==true||input.files?.length!==0
        ||sender.CurrentDirectory===packagePath.slice(0,packagePath.lastIndexOf('/')+1))return refused('WORKFLOW_CHANGED');
      const cards=workspace.items?.items?.filter?.(item=>item.tab?.el?.dom===source.tab);
      if(cards?.length!==1||cards[0].Controller?.Node?.data?.node!==owner)return refused('WORKFLOW_CHANGED');
      const target=source.tab,box=target.getBoundingClientRect();
      const hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
      if(!target.isConnected||!visible(target)||!(hit===target||hit&&target.contains(hit))
        ||target.closest?.('[disabled],[aria-disabled="true"],.x-item-disabled,.x-tab-disabled'))return refused('UI_BLOCKED');
      if(Date.now()>=deadline)return refused('DEADLINE');
      // Check Files and the exact native tab in the same browser task as the click.
      target.click();
      return {status:'ACTIVATED',source_active:target.classList.contains('x-tab-active')||workspace.getActiveTab()?.tab?.el?.dom===target};
    }
    if(!active){
      if(continuation)return {status:'UNAVAILABLE'};
      if(reserveActivation){
        if(activation)return refused('OPERATION_CONFLICT');
        // Capture a fresh baseline immediately before the one activation.
        // Recovery can verify this reservation but can never click again.
        const preserved=tabs.flatMap(tab=>{
          const suffix=tab.getAttribute('data-tid').match(/;tb(-\d+)?$/)?.[1]??'';
          const graphs=exact('MF;TF'+suffix+';ModelForm;cmpDiagram');
          return graphs.length===1?[{tab,graph:graphs[0],html:graphs[0].innerHTML}]:[];
        });
        state.stepActivation={operationId,request,tab:source.tab,owner,packageNode:source.packageNode,preserved};
      }
      return {status:'INACTIVE',tab_tid:tabTid};
    }
    const card=main.Items?.Workspace?.getActiveTab?.(),model=card?.Controller?.FController;
    const graph=exact(prefix+';ModelForm;cmpDiagram');
    const graphVisible=model instanceof app.ModelForm&&graph.length===1&&visible(graph[0])
      &&model.FDiagram?.FmxGraph?.container===graph[0];
    if(!graphVisible&&!continuation)return {status:'UNAVAILABLE'};
    const activeNode=card.Controller.Node?.data?.node;
    let packageNode,workflowNode;
    for(let node=activeNode,depth=0;node&&depth<32;node=node.ParentNode,depth++){
      if(!workflowNode&&node instanceof app.WorkFlowTreeNode)workflowNode=node;
      if(node instanceof app.PackageTreeNode){packageNode=node;break;}
    }
    if(workflowNode!==owner||packageNode!==source.packageNode)return refused('WORKFLOW_CHANGED');
    const elements=[...document.querySelectorAll('[data-tid^='+JSON.stringify(prefix+';cnrNaviMode;b.s_')+']')];
    const crumbs=elements.map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent.trim()}));
    if(crumbs.length<3||crumbs.length>32||crumbs.some(c=>c.tid.length>2048||c.label.length>240))
      return refused('WORKFLOW_CHANGED');
    let surface,verifySurface;
    if(continuation){
      // Only a settled gesture of this operation can identify a retained window.
      const {node,observed}=continuation,ui=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
      const portOpening=observed.portOpening;
      if(!samePath(source.crumbs,crumbs.slice(0,source.crumbs.length))||ui?.document!==document)return {status:'UNAVAILABLE'};
      const root=node.surface==='graph'?graph[0]:model?.FView?.el?.dom;
      if(!root?.isConnected||!visible(root))return {status:'UNAVAILABLE'};
      if(portOpening){
        // A newly opened port has a native receipt before it has an observation ID.
        const receipts=portOpening.direction==='input'?state.inputPortOpenReceipts:state.outputPortOpenReceipts;
        const opening=receipts?.get(portOpening.id);
        if(opening?.phase!=='verified'||opening.wizard!==model||opening.wizardRoot!==root
          ||opening.workflow!==owner||opening.packageNode!==packageNode)return {status:'UNAVAILABLE'};
      }else if(ui.epoch!==observed.document||ui.ids.get(source.tab)!==observed.tab
        ||node.surface==='wizard'&&ui.ids.get(root)!==observed.wizard)return {status:'UNAVAILABLE'};
      if(node.surface!=='graph'&&root.getAttribute('data-tid')!==node.tid)return {status:'UNAVAILABLE'};
      const windows=blockers.filter(e=>e.matches('[role="dialog"],.x-window,.bg-dialog,.x-message-box'));
      const dialogs=windows.filter(e=>!windows.some(parent=>parent!==e&&parent.contains(e)));
      const dialogRefs=dialogs.map(e=>ui.ids.get(e));
      if(dialogRefs.length!==observed.dialogs.length||dialogRefs.some(ref=>!observed.dialogs.includes(ref))
        ||blockers.some(e=>!windows.includes(e)&&!observed.modalMasks.includes(ui.ids.get(e))))
        return {status:'UNAVAILABLE'};
      const detail=observed.detail&&ui.refs?.get(observed.detail)?.deref();
      if((observed.detail&&(!detail?.isConnected||!visible(detail)||!root.contains(detail)&&!dialogs.some(d=>d.contains(detail))))
        ||node.surface==='views'&&!detail)return {status:'UNAVAILABLE'};
      // Input properties and editor documents can change without a DOM mutation.
      // Keep the draft and the native controller in this page, returning only a ticket.
      const roots=[root,...dialogs], modelNode=model.FModelNode, proxy=packageNode.Package;
      const diagram=model.FDiagram, view=model.FView, enginePort=model.FModelEnginePort, socket=model.FModelSocket;
      const file=packageNode.PackageFileName, nodeGuid=activeNode?.FGuid;
      const watchWizard=captureDraft&&node.surface==='wizard';
      const editors='.CodeMirror,.monaco-editor,.ace_editor';
      const autoSync='[data-tid$=";btnAutoSyncThroughColumns"]';
      const fieldSelector='input:not([type="hidden"]),textarea,select,[contenteditable],.x-form-checkbox,.x-form-radio,'+editors
        +(node.surface==='wizard'?',.x-grid-row,.x-grid-checkcolumn,'+autoSync:'');
      const draft=()=>{
        const fields=[...new Set(roots.flatMap(root=>[...root.querySelectorAll(fieldSelector)]))].filter(field=>{
          if(!watchWizard)return visible(field);
          // A hidden page can contain an edit after the visible page returns to its original state.
          const editor=field.closest(editors);
          return !editor||editor===field;
        });
        if(fields.length>512)return null;
        const values=[];let size=0;
        for(const field of fields){
          if(field.matches('.monaco-editor,.ace_editor')||field.matches('input[type="file"],input[type="password"]'))return null;
          let value;
          // Loginom Ext check state lives on the owner, not in input.value or .checked.
          if(field.matches('.x-form-checkbox,.x-form-radio'))value=JSON.stringify(['ext',!!field.closest('.x-form-cb-checked')]);
          else if(field.matches('.x-grid-checkcolumn'))value=JSON.stringify(field.classList.contains('x-grid-checkcolumn-checked'));
          else if(field.matches(autoSync))value=JSON.stringify(field.classList.contains('x-btn-pressed'));
          else if(field.matches('.CodeMirror')){
            const editor=field.CodeMirror,doc=editor?.getDoc?.();
            if(editor?.getWrapperElement?.()!==field||!doc||typeof doc.getLine!=='function')return null;
            const first=doc.firstLine?.(), last=doc.lastLine?.(), count=last-first+1;
            if(!Number.isSafeInteger(first)||!Number.isSafeInteger(last)||first<0||count<1||count>512
              ||doc.lineCount?.()!==count)return null;
            const lines=[];
            for(let i=first;i<=last;i++){
              const line=doc.getLine(i);
              if(typeof line!=='string'||(size+=line.length)>65536)return null;
              lines.push(line);
            }
            value=JSON.stringify(lines);
          }else if(field.matches('select')){
            if(field.options.length>512)return null;
            value=JSON.stringify([...field.options].flatMap((option,index)=>option.selected?[index,option.value]:[]));
          }else if(field.matches('input,textarea')){
            if(field.value.length>65536)return null;
            value=JSON.stringify([field.value,field.checked,field.indeterminate]);
          }else value=field.textContent;
          if((size+=value.length)>65536)return null;
          values.push(value);
        }
        return {fields,values,visibleFields:watchWizard?fields.filter(visible):fields,
          focus:fields.includes(document.activeElement)?document.activeElement:null};
      };
      const original=draft();
      if(!original)return !captureDraft&&node.surface==='wizard'?refused('RETAINED_DRAFT_CHANGED'):{status:'UNAVAILABLE'};
      ui.captureMutations(ui.observer.takeRecords());
      surface={node,crumbs,document:ui.epoch,revision:ui.revision,dialogs:dialogRefs,detail:observed.detail};
      const revision=ui.revision;
      const originalValues=new Map(original.fields.map((field,i)=>[field,original.values[i]]));
      const sameFields=(a,b)=>a.length===b.length&&a.every((field,i)=>field===b[i]);
      let wizardChanged;
      verifySurface=(exactWindow=true,reportCheck=false)=>{
        if(location.origin!==origin||location.pathname!==pathname||app.Version!==expectedBuild
          ||state!==globalThis.__loginomDockPreparationV1||state.document!==document
          ||ui!==globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')]
          ||main.FReconnecting===true||main.FMapTree?.FServerConnection!==connection||connection.Connected!==true
          ||connection.Session!==session.nativeSession||connection.FRemoteSession!==session.remote
          ||connection.FSession!==session.local||connection.UserName!==session.account
          ||main.Items.Workspace.getActiveTab()!==card||card.Controller.FController!==model
          ||card.Controller.Node?.data?.node!==activeNode||activeNode?.FGuid!==nodeGuid||model.FModelNode!==modelNode
          ||model.FModelEnginePort!==enginePort||model.FModelSocket!==socket||!source.tab.classList.contains('x-tab-active')
          ||(node.surface==='graph'
            ?model.FDiagram!==diagram||diagram?.FmxGraph?.container!==root
            :model.FView!==view||view?.el?.dom!==root)
          ||packageNode.Package!==proxy||packageNode.PackageFileName!==file||packageNode.HasRunningNodes?.()!==false
          ||!roots.every(e=>e.isConnected&&visible(e))||detail&&(!detail.isConnected||!visible(detail)))return reportCheck?'window_identity':false;
        const change=wizardChanged?.();
        if(change)return reportCheck?change:'RETAINED_DRAFT_CHANGED';
        ui.captureMutations(ui.observer.takeRecords());
        const live=draft();
        // Native inputs can change without a mutation. Compare values only
        // for the original controls in the same owned window.
        if(live?.fields.some((field,i)=>originalValues.has(field)&&originalValues.get(field)!==live.values[i]))
          return reportCheck?'field_values':'RETAINED_DRAFT_CHANGED';
        const same=!!live&&(!exactWindow||ui.revision===revision&&live.focus===original.focus)
          &&sameFields(live.fields,original.fields)
          &&(!watchWizard||sameFields(live.visibleFields,original.visibleFields));
        return same||(reportCheck?'field_inventory':false);
      };
      if(captureDraft){
        const opening={key:observed.key,verify:verifySurface};
        if(watchWizard){
          // A rebuilt page can remove the controls carrying an edit before the next snapshot.
          let changed;
          const parent=root.parentElement,events=new AbortController();
          const markChanged=check=>{changed??=check;opening.dispose();};
          const containsField=node=>node.nodeType===1
            &&(originalValues.has(node)||node.matches(fieldSelector)||node.querySelector(fieldSelector));
          const inspectMutations=records=>{
            if(records.some(record=>{
              const moved=[...record.addedNodes,...record.removedNodes];
              return record.target===parent?moved.includes(root):moved.some(containsField);
            }))markChanged('wizard_structure');
          };
          const observer=new MutationObserver(inspectMutations);
          opening.dispose=()=>{observer.disconnect();events.abort();};
          observer.observe(root,{subtree:true,childList:true});
          if(parent)observer.observe(parent,{childList:true});
          for(const event of ['beforeinput','input','change'])
            root.addEventListener(event,()=>markChanged('wizard_input_event'),{capture:true,signal:events.signal});
          wizardChanged=()=>{inspectMutations(observer.takeRecords());return changed;};
        }
        state.retainedDraft=opening;
        return {status:'READY'};
      }
    }else if(!samePath(source.crumbs,crumbs)){
      if(requiredPackagePath)return refused('WORKFLOW_CHANGED');
      if(activeNode!==owner)return {status:'UNAVAILABLE'};
      const last=elements.at(-1),component=globalThis.Ext?.getCmp?.(last.id);
      if(exact(crumbs.at(-1).tid).length!==1||component?.el?.dom!==last||component?._node?.data?.node!==owner)
        return refused('WORKFLOW_CHANGED');
    }else if(prepareId&&!activation){
      // A new explicit preparation with the existing path still uses the
      // ordinary reservation and verification path.
      return {status:'UNAVAILABLE'};
    }
    if(prepareId){
      // The operation ID was free at lookup, before the asynchronous tab
      // gesture. Do not overwrite a receipt that appeared before verification.
      if(state.receipts.has(prepareId))return refused('OPERATION_CONFLICT');
      state.receipts.set(prepareId,{request,
        phase:'verified',stepRefresh:true,workflowId,tab:source.tab,packageNode,nodeTargetWorkflowNode:source.nodeTargetWorkflowNode,
        stepWorkflowNode:owner,crumbs,stepSession:session,
        navigationParentWorkflow:source.navigationParentWorkflow,navigationParentReceipt:source.navigationParentReceipt});
    }
    if(prepareId||replayId)for(const record of records)record.crumbs=crumbs;
    if(activation)delete state.stepActivation;
    let modified=null;
    const file=packageNode.PackageFileName;
    if(inspectState){
      const proxy=packageNode.Package;
      if(!proxy||packageNode.HasRunningNodes?.()!==false)return {status:'UNAVAILABLE'};
      if(typeof connection.Session?.IsPackageModified==='function'){
        try {
          const value=await connection.Session.IsPackageModified(proxy);
          if(typeof value==='boolean')modified=value;
        } catch { /* Dirty state is unavailable even if the live graph can be read. */ }
      }
      if(state.document!==document||state!==globalThis.__loginomDockPreparationV1||main.FReconnecting===true
        ||main.FMapTree?.FServerConnection!==connection||connection.Connected!==true
        ||connection.Session!==session.nativeSession||main.Items.Workspace.getActiveTab()!==card
        ||packageNode.Package!==proxy||packageNode.PackageFileName!==file||packageNode.HasRunningNodes?.()!==false)
        return refused('WORKFLOW_CHANGED');
      if(surface){
        const key=continuation.observed.key,previous=state.retainedStep,opening=state.retainedDraft;
        const hasOpening=opening?.key===key;
        const openingState=hasOpening&&opening.verify(false);
        const previousState=previous?.key===key&&previous.verify();
        const currentState=verifySurface();
        if(hasOpening&&openingState!==true||[previousState,currentState].includes('RETAINED_DRAFT_CHANGED'))
          return refused('RETAINED_DRAFT_CHANGED');
        if(openingState!==true||currentState!==true)return refused('WORKFLOW_CHANGED');
        if(previousState!==true){
          state.retainedStepSequence=(state.retainedStepSequence??0)+1;
          state.retainedStep={key,ticket:surface.document+':'+state.retainedStepSequence,verify:verifySurface};
        }
        surface.ticket=state.retainedStep.ticket;
      }
    }
    const path=typeof file==='string'&&file?'/'+file.replaceAll('\\','/').replace(/^\/+/, ''):null;
    return {status:'READY',document_id:state.id,loginom_account:connection.UserName,...(inspectState?{modified}:{}),refresh_ports:!!source.nodeTargetPortIdentities,
      ...(surface?{surface}:{}),workflow_ref:{tab_tid:tabTid,prefix,navigation_path:surface?source.crumbs:crumbs,workflow_id:workflowId},
      package_ref:{path,name:packageNode.PackageName??null,persisted:path!==null,
        ...(typeof packageNode.ReadOnly==='boolean'?{read_only:packageNode.ReadOnly}:{})}};
  },options);
}

// Fixed local lifecycle code. Catalogs never supply executable bootstrap code.
const captureStep = captureWorkspaceStep;
const observePackageSaves = readPackageState;

async function prepareWorkspace(page, options) {
  const deadline = Date.now() + options.timeoutMs;
  let phase = 'page', createdDraft = false, effectPossible = options.recoverOnly === true, target = null;
  let stage = phase;
  const trace = [];
  let authenticated = false, entryReadiness;
  const remaining = () => {
    const now = Date.now();
    if (now >= deadline) throw new Error('DEADLINE');
    return deadline - now;
  };
  const tid = value => page.locator(`[data-tid=${JSON.stringify(value)}]`);
  const wait = async (name, probe) => {
    phase = stage = name;
    while (remaining()) {
      const value = await probe();
      remaining();
      if(value?.pending===true) {
        const sample={condition:name,satisfied:false,blocking_windows:value.blocking_windows};
        if(trace.at(-1)?.condition===name&&trace.at(-1)?.satisfied===false)trace[trace.length-1]=sample;
        else trace.push(sample);
      } else if (value) { trace.push({ condition: name, satisfied: true,
        ...(value.blocking_windows?{blocking_windows:value.blocking_windows}:{}) }); return value; }
      await page.waitForTimeout(Math.min(100, remaining()));
    }
  };
  // What this call did to the restore prompt, independent of the last
  // verify sample: a deadline after the reservation must not lose it.
  let connectionRestore = null, packageGesture = false, restorePressed = null;
  let verifiedCopySource;
  // Each refusal says exactly what the runtime did to the restore prompt.
  const restoreRefusal = reason => {
    const replaced=reason==='session_replaced'||reason==='restore_unresolved';
    const done={attempted:'The runtime has already pressed (or tried to press) "Восстановить" for this prompt and will not press it again; the original session is not confirmed. ',
      awaiting_original_attempt:'The runtime pressed "Восстановить" once; Loginom has not finished reconnecting the original session. Do not press it again. ',
      gesture_unconfirmed:'The runtime tried to press "Восстановить" once, but the click was not confirmed; it will not press it again for this prompt. ',
      session_replaced:'Loginom reconnected with a different native session or account, so this preparation cannot be confirmed and its operation_id can no longer be reconciled. ',
      restore_unresolved:'Another preparation on this Loginom page pressed "Восстановить" and its restore is still pending or reconnected to a different native session; the runtime did not press anything for this preparation. ',
      bind_only:'The runtime did not press "Восстановить": binding an already open package never answers the restore prompt. ',
      owner_unbound:'The runtime did not press "Восстановить": the native session is not the one this preparation started on. ',
      state_unproven:'The runtime did not press "Восстановить": the disconnected state is not proven. ',
      dialog:'The runtime did not press "Восстановить": the prompt changed or could not be verified at the moment of the click. '}[reason]
      ??'The runtime did not press "Восстановить" ('+reason+'). ';
    return {connection_restore:reason,
      message:'Loginom lost its server connection ("Восстановление сессии"). '+done
        +(replaced?'Ask the user to reload the Loginom page, then call dock_prepare with a NEW operation_id. '
          :'Ask the user to restore the Loginom session, then call dock_prepare with the SAME operation_id to reconcile. ')
        +(packageGesture?(replaced?'The earlier package gesture may have taken effect in the lost session. ':'The package gesture may have taken effect; do not repeat it. ')
          :options.intent==='existing_workflow'?'':'No package gesture was made by this preparation. ')
        +'Do not dismiss the dialog.',
      next_step:replaced?{tool:'dock_prepare',new_operation_id_required:true,after:'loginom_page_reloaded'}
        :{tool:'dock_prepare',same_operation_id:true,after:'loginom_session_restored'}};
  };
  const result = (status, reason, extra = {}) => ({ status, reason, phase, target,
    authenticated, created_draft: createdDraft, effect_possible: effectPossible,
    operation_id: options.operationId, session_id: options.sessionId, trace,
    ...(reason==='DEADLINE'&&entryReadiness&&['workspace_entry_ready','storage_workspace_ready'].includes(phase)
      ?{entry_readiness:entryReadiness}:{}),
    ...(status!=='READY'&&connectionRestore?restoreRefusal(connectionRestore):{}), ...extra });
  const missingPackage = proof => result('NOT_READY','PACKAGE_OPEN_REJECTED',{
    ...proof, authenticated:true, effect_possible:false, package_absence_verified:true, package_path:options.packagePath,
    message:'The saved package does not exist. For a new task call dock_prepare with intent new_draft, a NEW operation_id and no package_path. Keep this same package path/name as the final Save destination. Do not stop the task or retry Open for this future Save path.',
    next_step:{tool:'dock_prepare',intent:'new_draft',new_operation_id_required:true,omit_package_path:true,save_path:options.packagePath},
  });
  // Cached Loginom getters, plus a read-only existence check before Open.
  // Never execute or mutate a package through native methods here.
  const inspect = async (mode, parameters) => {
    if (mode !== 'observe' && mode !== 'verify') stage = mode;
    const value = await inspectPage(mode,parameters);
    if (mode === 'observe' && typeof value?.ready === 'boolean') {
      entryReadiness={blocked:value.blocked,hard_blocked:value.hard_blocked,ready:value.ready,home_ready:value.home_ready===true,
        files_ready:value.files_ready,files_active:value.files_active,files_directory_matches:value.files_directory_matches};
    }
    // Each verify sample reports the current restore state; a settled restore
    // leaves no stale diagnostic on a later unrelated refusal.
    if (mode === 'verify') connectionRestore = value?.connection_restore ?? null;
    else if (value?.connection_restore) connectionRestore = value.connection_restore;
    return value;
  };
  const waitForCopyControl = async mode => {
    const controlDeadline=mode==='open_submit'?Math.min(deadline,Date.now()+3000):deadline;
    for(;;){
      // Only Open can have been dispatched when its browser reply is lost.
      if(mode==='open_submit')effectPossible=packageGesture=true;
      const observed=await inspect(mode,{controlDeadline});
      if(!observed.waiting)return observed;
      if(mode==='open_submit')effectPossible=packageGesture=false;
      await page.waitForTimeout(Math.max(0,Math.min(100,controlDeadline-Date.now())));
    }
  };
  let connectionLost = false;
  let watchingRequestFailures = false;
  const requestFailed = request => {
    if (['fetch','xhr'].includes(request.resourceType()) && request.url().startsWith(options.origin + '/')
        && /^net::ERR_(?:CONNECTION_(?:REFUSED|RESET|CLOSED|ABORTED)|EMPTY_RESPONSE|INCOMPLETE_CHUNKED_ENCODING|INTERNET_DISCONNECTED|NETWORK_CHANGED)$/
          .test(request.failure()?.errorText)) connectionLost = true;
  };
  const inspectPage = async (mode, parameters) => page.evaluate(async ({
    mode, options, deadline, connectionLost, verifiedCopySource, firstEntryObservation, controlDeadline=deadline,
  }) => {
    const key = '__loginomDockPreparationV1';
    let state = globalThis[key];
    if (!state || state.document !== document) state = globalThis[key] = {
      document, id: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`, receipts: new Map(),
    };
    // Match workspace-ui: only this preparation's exact native-hidden picker
    // is inactive. Offscreen geometry alone never waives an active dialog.
    const inactivePicker = e => {
      if(e?.getAttribute('data-tid')!=='OpenDialogForm')return false;
      const component=globalThis.Ext?.getCmp?.(e.id);
      return state.document===document && component?.$className==='bg.filedialog.view.OpenDialogForm'
        && component.el?.dom===e && [...state.receipts.values()].some(r=>r.openDialogElement===e&&r.openDialog===component)
        && component.hidden===true;
    };
    const visible = e => !!e && !!e.getBoundingClientRect().width && !!e.getBoundingClientRect().height
      && getComputedStyle(e).visibility !== 'hidden' && !inactivePicker(e.closest?.('[data-tid="OpenDialogForm"]')??e);
    const allTabs = [...document.querySelectorAll('[data-tid^="MF;cntMain;cntWorkspace;Workspace;t.br;tb"]')];
    const tabs = allTabs.filter(e => /^MF;cntMain;cntWorkspace;Workspace;t\.br;tb(?:-\d+)?$/.test(e.getAttribute('data-tid')));
    const active = tabs.filter(e => e.classList.contains('x-tab-active'));
    const tab = active.length === 1 ? active[0] : null;
    const tabTid = tab?.getAttribute('data-tid');
    const suffix = tabTid?.match(/;tb(-\d+)?$/)?.[1] ?? '';
    const prefix = tab ? 'MF;TF' + suffix : null;
    const exact = name => [...document.querySelectorAll('[data-tid='+JSON.stringify(name)+']')];
    const graph = prefix && exact(prefix+';ModelForm;cmpDiagram');
    const workarea = prefix && exact(prefix+';ModelForm;pnlWorkarea');
    const home = prefix && exact(prefix+';HomePage;btnCreateUnsavedPackage');
    const crumbs = prefix ? [...document.querySelectorAll('[data-tid^='+JSON.stringify(prefix+';cnrNaviMode;b.s_')+']')]
      .map(e=>({tid:e.getAttribute('data-tid'),label:(e.textContent??'').trim()})) : [];
    const blockers = [...document.querySelectorAll('[role="dialog"],.x-window,.bg-dialog,.x-message-box,.bg-mask-message,.x-mask-msg,.x-form-invalid-under')].filter(visible);
    const blockingWindows=blockers.length?{
      viewport:{width:innerWidth,height:innerHeight,scroll_x:globalThis.scrollX??null,scroll_y:globalThis.scrollY??null},
      windows:blockers.slice(0,12).map(e=>{
        const c=globalThis.Ext?.getCmp?.(e.id),style=getComputedStyle(e),box=e.getBoundingClientRect();
        const short=v=>typeof v==='string'?v.slice(0,512):null;
        // Read only the exact native MessageBox's rendered text, never form
        // values or arbitrary window text. These diagnostics grant no gesture.
        const messageBox=c?.$className==='Ext.window.MessageBox'&&c.el?.dom===e;
        const read=(element,limit)=>{
          if(!element||!e.contains(element)||!visible(element))return {text:null,truncated:false};
          const parts=[],walker=document.createTreeWalker(element,4);
          let node,count=0,length=0;
          while(count++<512&&(node=walker.nextNode())&&length<8192){
            let safe=true;
            for(let parent=node.parentElement,depth=0;parent&&depth<64;parent=parent.parentElement,depth++){
              if(parent.matches('input,textarea,select,script,style,[contenteditable="true"]')
                ||/password|passwd|secret|token|credential|authorization|api[_ -]?key|парол|секрет|токен/i.test(
                  ['name','id','data-tid','autocomplete','aria-label'].map(k=>parent.getAttribute(k)??'').join(' ')))safe=false;
              if(parent===e)break;
            }
            if(safe&&visible(node.parentElement)){
              const value=(node.textContent??'').slice(0,8192-length);parts.push(value);length+=value.length;
            }
          }
          const raw=parts.join(' ').replace(/\s+/g,' ').trim();
          // Conservatively omit the field when it contains credential syntax;
          // the caller's session redactor also removes configured secret values.
          const text=/(?:password|passwd|api[_ -]?key|token|secret|пароль|токен|секретный ключ)["']?\s*[:=]|\b(?:Bearer|Basic)\s+\S+|\b(?:sk-|gh[pousr]_|glpat-)[\w-]{12,}|https?:\/\/[^\s/]*@|[?&#](?:key|auth|token|password|secret|api_key)=/i.test(raw)?'[redacted]':raw;
          return {text:text.slice(0,limit),truncated:raw.length>limit||count>512||length>=8192};
        };
        const title=messageBox?read(c.header?.titleCmp?.textEl?.dom??e.querySelector('.x-title-text'),240):null;
        const text=messageBox?read(c.body?.dom??c.msg?.el?.dom??e.querySelector('.x-window-text,.x-message-box-text,.bg-error-messages'),2048):null;
        const buttons=messageBox?[...e.querySelectorAll('button,[role="button"],.x-btn')].filter(visible):[];
        return {tid:short(e.getAttribute('data-tid')),class_name:short(e.getAttribute('class')),
          bounding_box:{x:box.x,y:box.y,width:box.width,height:box.height},
          style:Object.fromEntries(['display','visibility','opacity','position','top','left','transform'].map(k=>[k,short(style[k])])),
          native_owner:{class_name:short(c?.$className),exact_dom:c?.el?.dom===e,hidden:typeof c?.hidden==='boolean'?c.hidden:null,
            prepared_picker:[...state.receipts.values()].some(r=>r.openDialogElement===e&&r.openDialog===c)},
          ...(messageBox?{message_box:{title:title.text,title_truncated:title.truncated,text:text.text,text_truncated:text.truncated,
            buttons:buttons.slice(0,8).map(b=>{const label=read(b,120);return {tid:short(b.getAttribute('data-tid')),label:label.text,label_truncated:label.truncated};}),
            buttons_truncated:buttons.length>8}}:{})};
      })}:null;
    const unsaved = blockers.some(e => /сохранить изменения в пакете/i.test(e.textContent??''));
    const hardBlocked = blockers.some(e=>!e.matches('.bg-mask-message,.x-mask-msg'));
    const openErrors = [...document.querySelectorAll('.bg-error-messages')].filter(visible);
    const app = globalThis.bg?.app;
    const mainForm=app?.Application?.FInstance?.FMainForm,serverConnection=mainForm?.FMapTree?.FServerConnection;
    if(options.storageBinding && (state.id!==options.storageBinding.document_id
      ||location.origin!==options.storageBinding.origin||app?.Version!==options.storageBinding.loginom_build
      ||app?.Application?.FInstance?.FMainForm?.FMapTree?.FServerConnection?.UserName!==options.storageBinding.loginom_account))
      return {error:'STORAGE_IDENTITY_CHANGED'};
    const card=mainForm?.Items?.Workspace?.getActiveTab?.(),form=card?.Controller?.FController;
    const files=prefix&&exact(prefix+';FileStorageForm'),sender=form?.FFileSenderManager,input=form?.FFileInput;
    const filesActive=files?.length===1&&visible(files[0])
      &&form?.constructor?.name==='FileStorageForm'&&form.FView?.el?.dom===files[0];
    const nativeSender=filesActive&&sender?.constructor?.name==='FileSenderManager';
    const filesDirectoryMatches=nativeSender&&options.intent==='open_package'
      &&sender.CurrentDirectory===options.packagePath.slice(0,options.packagePath.lastIndexOf('/')+1);
    const filesIdle=nativeSender&&sender.FActiveLoadersCount===0&&sender.FLastConflictResult===undefined
      &&!Object.keys(sender.FCurrentUploadFilePaths??{}).length&&input?.isConnected===true&&input.files?.length===0;
    const filesReady=filesIdle&&(options.identityOnly||filesDirectoryMatches);
    let node = card?.Controller?.Node?.data?.node;
    let packageNode = null, workflowNode = null;
    const activeNode=node;
    const seen = new Set();
    for (let depth=0; node && depth<32 && !seen.has(node); depth++) {
      seen.add(node);
      if (!workflowNode&&app.WorkFlowTreeNode&&node instanceof app.WorkFlowTreeNode) workflowNode=node;
      if (app.PackageTreeNode && node instanceof app.PackageTreeNode) { packageNode=node; break; }
      node=node.ParentNode;
    }
    const savedPath=file=>typeof file==='string'&&file?'/'+file.replaceAll('\\','/').replace(/^\/+/, ''):null;
    const path=savedPath(packageNode?.PackageFileName);
    const ready = !!tab && graph?.length===1 && visible(graph[0]) && workarea?.length===1 && visible(workarea[0])
      && !!packageNode && crumbs.length>2 && crumbs.length<=32 && blockers.length===0;
    // A pressed restore binds the whole page: until it settles on its own
    // operation, or a reload starts a new document, no other operation may
    // take the current (possibly replaced) native session as its baseline.
    // This holds for a replay or verification of an earlier operation too:
    // only the operation that pressed "Восстановить" may settle it. Storage
    // identity never settles a restore, so it is refused for that operation too.
    const restoreUnresolved=[...state.receipts].some(([id,r])=>(mode==='identity'||id!==options.operationId)&&(r?.restore?.pending||r?.restore?.replaced));
    if(['identity','reserve','lookup','verify','restore_reserve'].includes(mode)&&restoreUnresolved){
      const own=state.receipts.get(options.operationId);
      return {error:'NATIVE_MESSAGE_BOX_BLOCKED',connection_restore:'restore_unresolved',...(own?{package_gesture:own.packageGesture===true}:{})};
    }
    if(mode==='identity')return {document_id:state.id,blocked:blockers.length>0,
      loginom_account:app?.Application?.FInstance?.FMainForm?.FMapTree?.FServerConnection?.UserName??null};
    const request = JSON.stringify({session:options.sessionId,intent:options.intent,packagePath:options.packagePath,workflowRef:options.workflowRef});
    const knownWorkflow = options.intent==='existing_workflow' ? [...state.receipts.values()].find(r=>r.workflowId===options.workflowRef.workflow_id && r.tab && r.phase==='verified')
      : options.bindOpenOnly ? [...state.receipts.values()].find(r=>r.phase==='verified'&&r.tab===tab&&r.packageNode===packageNode
        &&JSON.stringify(r.crumbs)===JSON.stringify(crumbs)&&(!options.workflowRef||r.workflowId===options.workflowRef.workflow_id
          &&r.nodeTargetWorkflowNode===workflowNode&&JSON.parse(r.request).session===options.sessionId)) : null;
    const receipt = state.receipts.get(options.operationId);
    if(options.recoveryAccount&&(location.origin!==options.origin||location.pathname!==options.pathname
      ||app?.Version!==options.expectedBuild||serverConnection?.Connected!==true||mainForm.FReconnecting===true
      ||serverConnection.UserName!==options.recoveryAccount||!serverConnection.Session
      ||receipt&&(receipt.openConnection!==serverConnection||receipt.openServerSession!==serverConnection.Session)
      ||mode==='reserve'&&mainForm.FMapTree.PackageNodes?.Count!==0
        &&!(mainForm.FMapTree.PackageNodes?.Count===1&&ready&&path===options.packagePath)))return {error:'RELOAD_IDENTITY_UNVERIFIED'};
    if (receipt && receipt.request !== request) return {error:'OPERATION_CONFLICT'};
    // The package and tab are stable before the graph and its navigation are ready.
    if(mode==='observe'&&firstEntryObservation&&tab&&path!==null&&path===options.copySourcePath){
      state.activeCopySource={operationId:options.operationId,request,deadline,path,tab,packageNode,
        ref:{document_id:state.id,tab_tid:tabTid}};
    }
    const observed=state.activeCopySource;
    const activeCopySource=observed?.operationId===options.operationId&&observed.request===request
      &&observed.deadline===deadline&&observed.path===options.copySourcePath;
    if(mode==='observe'&&activeCopySource){
      if(tab&&tab!==observed.tab||packageNode&&packageNode!==observed.packageNode||path!==null&&path!==observed.path
        ||ready&&card?.tab?.el?.dom!==tab)
        return {error:'WORKFLOW_CHANGED'};
      if(ready&&!observed.source){
        observed.ref.navigation_path=crumbs;
        observed.source={tab,packageNode,stepWorkflowNode:workflowNode,stepSession:{connection:serverConnection,
          nativeSession:serverConnection?.Session,remote:serverConnection?.FRemoteSession,local:serverConnection?.FSession,
          account:serverConnection?.UserName}};
      }
    }
    if(mode==='reserve'&&verifiedCopySource==='active'&&(!activeCopySource||!observed.source))
      return {error:'WORKFLOW_LOST'};
    const reservationSource=verifiedCopySource==='active'?observed
      : verifiedCopySource&&{ref:verifiedCopySource,path:options.copySourcePath};
    const copySource=receipt?.copySource??(mode==='reserve'?reservationSource:null);
    const toolbarTid='MF;cntMain;tlbMainToolbar;btnPackagesMenu',menuTid='MF;MainMenuForm',pickerTid='OpenDialogForm';
    const binding=tid=>{
      const entries=exact(tid),element=entries.length===1?entries[0]:null;
      const component=element?.isConnected&&globalThis.Ext?.getCmp?.(element.id);
      return component?.el?.dom===element&&element?{element,component}:null;
    };
    const sameBinding=(expected,current)=>current&&expected?.element===current.element&&expected.component===current.component;
    const trackOpening=opening=>{
      if(typeof opening.component.on==='function'){
        try {
          opening.component.on('hide',()=>{opening.closed=true;},undefined,{single:true});
          opening.tracksHide=true;
        } catch { /* The same opening cannot be proved on a later retry. */ }
      }
      return opening;
    };
    const sameOpening=(expected,current)=>sameBinding(expected,current)&&expected.tracksHide&&!expected.closed;
    const pickerShown=picker=>picker?.component.$className==='bg.filedialog.view.OpenDialogForm'&&picker.component.hidden===false;
    // Keep observing the one dispatched opener even if its browser reply is lost.
    const openCopySurface=(record,key,tid,shown,button)=>{
      const competingControls='[data-tid='+JSON.stringify(toolbarTid)+'],[data-tid$=";btnOpenPackage"]';
      const competingOpen=event=>{
        if(!event.isTrusted)return;
        if(event.type==='click'&&event.target?.closest?.(competingControls)
          ||event.type==='keydown'&&(event.key==='Escape'||(event.ctrlKey||event.metaKey)&&event.key?.toLowerCase()==='o')){
          record.copyOpeningDeadline=null;
          stop();
        }
      };
      const stop=()=>{
        observing=false;
        observer.disconnect();
        clearTimeout(timer);
        document.removeEventListener('click',competingOpen,true);
        document.removeEventListener('keydown',competingOpen,true);
      };
      let observing=true;
      const capture=()=>{
        if(!observing)return;
        if(Date.now()>=deadline){stop();return;}
        const opening=binding(tid);
        if(!shown(opening))return;
        record[key]=trackOpening(opening);
        stop();
      };
      const observer=new MutationObserver(capture);
      observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['class','style','hidden','data-tid']});
      record.copyOpeningDeadline=deadline;
      const timer=setTimeout(stop,Math.max(0,deadline-Date.now()));
      document.addEventListener('click',competingOpen,true);
      document.addEventListener('keydown',competingOpen,true);
      button.click();
      capture();
    };
    const clickable=(tid,root)=>{
      const entries=exact(tid),button=entries.length===1?entries[0]:null;
      if(!button?.isConnected||root&&!root.contains(button)||!visible(button)
        ||button.closest('[disabled],[aria-disabled="true"],.x-item-disabled,.x-btn-disabled'))return null;
      const box=button.getBoundingClientRect(),hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
      return hit===button||hit&&button.contains(hit)?button:null;
    };
    const pickerField=element=>{
      const fields=exact(pickerTid+';edtFileName');
      const inputs=fields.length===1&&element.contains(fields[0])?fields[0].querySelectorAll('input'):[];
      return inputs.length===1?inputs[0]:null;
    };
    const picker=copySource||mode==='open_dialog'?binding(pickerTid):null;
    const menu=copySource&&['effect','copy_menu','copy_recover'].includes(mode)?binding(menuTid):null;
    const pickerActive=pickerShown(picker);
    const beforeOpen=receipt?.phase==='reserved'&&!receipt.packageGesture&&!receipt.openSubmitted;
    const dismiss=(component,method)=>{
      try { component[method]?.(); } catch { /* Cleanup cannot change the original refusal. */ }
    };
    const closeCopyPicker=()=>{
      if(!beforeOpen||!pickerActive||!sameOpening(receipt.copyPicker,picker))return;
      receipt.openDialogElement=picker.element;
      receipt.openDialog=picker.component;
      dismiss(picker.component,'close');
    };
    const refuseCopyOpen=reason=>{
      if(!beforeOpen)return {error:reason};
      const awaitingSurface=mode==='effect'&&receipt.copyMenuRequested&&!visible(menu?.element)
        ||mode==='open_dialog'&&receipt.copyPickerRequested&&!pickerActive;
      if(awaitingSurface){
        receipt.copyRefusal??={reason,until:Math.min(controlDeadline,Date.now()+3000)};
        if(Date.now()<receipt.copyRefusal.until)return {waiting:true};
      }
      if(mode==='effect'&&sameOpening(receipt.copyMenu,menu)&&visible(menu.element))dismiss(menu.component,'hide');
      if(mode==='open_dialog'||mode==='open_submit')closeCopyPicker();
      return {error:reason};
    };
    if(mode==='copy_cancel'){
      closeCopyPicker();
      return {bound:true};
    }
    if(mode==='copy_recover'){
      if(!beforeOpen||!copySource||copySource.path!==options.copySourcePath)return {error:'OPERATION_CONFLICT'};
      // Once the picker was requested the menu may have been reopened by the user.
      const recoverPicker=receipt.copyPickerRequested===true;
      const tid=recoverPicker?pickerTid:menuTid;
      const opening=recoverPicker?receipt.copyPicker:receipt.copyMenu;
      const active=recoverPicker&&pickerActive||exact(tid).some(visible);
      if(!active&&opening)return {bound:true};
      if(Date.now()>=deadline)return {error:'DEADLINE'};
      if(!active){
        // A retry can give the original observer less time, but cannot extend its deadline.
        if(receipt.copyOpeningDeadline===null)return {error:'UI_BLOCKED'};
        if(Date.now()>=(receipt.copyOpeningDeadline??deadline))return {error:'DEADLINE'};
        return {waiting:true};
      }
      if(!opening?.tracksHide||!sameBinding(opening,recoverPicker?picker:menu)||opening.closed&&!opening.dismissed)
        return {error:'UI_BLOCKED'};
      if(!opening.dismissed){
        opening.dismissed=true;
        if(recoverPicker)closeCopyPicker();
        else dismiss(menu.component,'hide');
      }
      return {waiting:true};
    }
    if(copySource&&['reserve','copy_menu','effect','open_dialog','copy_fill','open_submit'].includes(mode)){
      if((mode==='effect'||mode==='open_dialog')&&receipt.copyRefusal)return refuseCopyOpen(receipt.copyRefusal.reason);
      const ref=copySource.ref;
      const source=copySource.source??[...state.receipts.values()].find(r=>r.phase==='verified'&&r.workflowId===ref.workflow_id);
      const sourceTabs=exact(ref.tab_tid);
      if(state.id!==ref.document_id||!source||sourceTabs.length!==1||sourceTabs[0]!==source.tab)
        return refuseCopyOpen('WORKFLOW_LOST');
      const session=source.stepSession;
      if(tab!==source.tab||card?.tab?.el?.dom!==tab||packageNode!==source.packageNode||path!==copySource.path
        ||workflowNode!==(source.nodeTargetWorkflowNode??source.stepWorkflowNode)
        ||JSON.stringify(crumbs)!==JSON.stringify(ref.navigation_path)
        ||serverConnection?.Connected!==true||mainForm.FReconnecting===true||!session?.nativeSession||session.connection!==serverConnection
        ||session.nativeSession!==serverConnection.Session||session.account!==serverConnection.UserName
        ||session.remote!==serverConnection.FRemoteSession||session.local!==serverConnection.FSession)
        return refuseCopyOpen('WORKFLOW_CHANGED');
    }
    if(mode==='lookup'&&state.stepActivation){
      const activation=state.stepActivation;
      if(activation.operationId!==options.operationId||activation.request!==request)return {error:'OPERATION_CONFLICT'};
      return {exists:!!receipt,step_activation:true,package_gesture:receipt?.packageGesture===true};
    }
    if (mode==='reserve' && receipt?.preserved.some(item=>!tabs.includes(item.tab)
        || !item.graph.isConnected || item.graph.innerHTML!==item.html)) return {error:'FOREIGN_WORKFLOW_CHANGED'};
    if (mode==='reserve' && !receipt) {
      const preserved = tabs.map(t => {
        const ending=t.getAttribute('data-tid').match(/;tb(-\d+)?$/)?.[1]??'';
        const diagrams=exact('MF;TF'+ending+';ModelForm;cmpDiagram');
        return diagrams.length===1 ? {tab:t,graph:diagrams[0],html:diagrams[0].innerHTML} : null;
      }).filter(Boolean);
      state.receipts.set(options.operationId,{request,before:tabs,preserved,phase:'reserved',
        packageInventoryBefore:app?.Application?.FInstance?.FMainForm?.FMapTree?.PackageNodes?.Count,
        openConnection:app?.Application?.FInstance?.FMainForm?.FMapTree?.FServerConnection,
        openServerSession:app?.Application?.FInstance?.FMainForm?.FMapTree?.FServerConnection?.Session,
        openAccount:app?.Application?.FInstance?.FMainForm?.FMapTree?.FServerConnection?.UserName,
        // Session-restore baseline of this gesture: the connected, settled
        // native session it started on. A restore must keep exactly these.
        openConnected:serverConnection?.Connected===true&&mainForm?.FReconnecting!==true,
        openRemoteSession:serverConnection?.FRemoteSession,openLocalSession:serverConnection?.FSession});
    }
    const current = state.receipts.get(options.operationId);
    if(mode==='reserve'&&copySource){
      current.copySource=copySource;
      if(copySource===observed)delete state.activeCopySource;
      return {guarded_open:true};
    }
    if(mode==='copy_menu'){
      if(Date.now()>=deadline)return {error:'DEADLINE'};
      if(!copySource||!beforeOpen||hardBlocked||exact(menuTid).some(visible))return {error:'UI_BLOCKED'};
      if(blockers.length)return {waiting:true};
      const button=clickable(toolbarTid);
      if(!button)return {waiting:true};
      current.copyRefusal=null;
      current.copyMenuRequested=true;
      current.copyPickerRequested=false;
      current.copyPicker=null;
      current.copyMenu=null;
      openCopySurface(current,'copyMenu',menuTid,opening=>visible(opening?.element),button);
      return {bound:true};
    }
    if(mode==='effect'&&copySource){
      if(Date.now()>=deadline)return refuseCopyOpen('DEADLINE');
      const foreignBlockers=blockers.filter(e=>e!==menu?.element&&!menu?.element.contains(e));
      if(!beforeOpen||!current.copyMenuRequested||current.copyPickerRequested
        ||current.copyMenu?.closed||current.copyMenu&&menu&&!sameOpening(current.copyMenu,menu)
        ||foreignBlockers.some(e=>!e.matches('.bg-mask-message,.x-mask-msg'))||pickerActive)
        return refuseCopyOpen('UI_BLOCKED');
      if(foreignBlockers.length||!sameOpening(current.copyMenu,menu))return {waiting:true};
      const button=clickable(menuTid+';btnOpenPackage',menu.element);
      if(!button)return {waiting:true};
      current.copyPickerRequested=true;
      openCopySurface(current,'copyPicker',pickerTid,pickerShown,button);
      return {bound:true};
    }
    const baselineKept=()=>!!current&&current.openConnected===true&&!!current.openRemoteSession&&!!current.openLocalSession
      &&!!current.openServerSession&&typeof current.openAccount==='string'&&current.openAccount.length>0&&!!serverConnection
      &&serverConnection===current.openConnection&&serverConnection.Session===current.openServerSession
      &&serverConnection.FRemoteSession===current.openRemoteSession
      &&serverConnection.FSession===current.openLocalSession&&serverConnection.UserName===current.openAccount;
    // A pressed restore settles only once, on this operation's own baseline.
    const settleRestore=()=>{
      const restore=current?.restore;
      if(!restore)return null;
      if(restore.replaced)return 'replaced';
      if(!restore.pending)return null;
      if(serverConnection?.Connected!==true||mainForm.FReconnecting!==false)return 'waiting';
      restore.pending=false;
      if(!baselineKept()){restore.replaced=true;return 'replaced';}
      return 'settled';
    };
    // Loginom 7.4.2 "Восстановление сессии" after a lost server connection:
    // the only non-mask window, owned by Ext.Msg itself, with exact text.
    const restorePrompt=()=>{
      const msg=globalThis.Ext?.Msg;
      const prompts=(blockingWindows?.windows??[]).map((w,i)=>[w,blockers[i]])
        .filter(([w])=>!/(?:^|\s)(?:bg-mask-message|x-mask-msg)(?:\s|$)/.test(w.class_name??''));
      if(prompts.length!==1||blockers.length>12)return null;
      const [w,element]=prompts[0],box=w.message_box;
      if(!box||!msg||w.native_owner.class_name!=='Ext.window.MessageBox'||w.native_owner.exact_dom!==true
        ||globalThis.Ext.getCmp?.(element.id)!==msg||msg.el?.dom!==element
        ||box.title!=='Восстановление сессии'||box.text!=='Обнаружен разрыв связи. Восстановить сессию?'
        ||box.title_truncated||box.text_truncated||box.buttons_truncated
        ||JSON.stringify(box.buttons.map(b=>[b.tid,b.label,b.label_truncated]))!==JSON.stringify([['msgbox;tlb;yes','Восстановить',false],['msgbox;tlb;no','Закрыть',false]]))return null;
      return {element,prompt:msg.cfg};
    };
    // One gesture per Ext.Msg configuration across preparations and the
    // per-call connection guard, including a pending or lost click.
    const restoreRefused=prompt=>!baselineKept()?'owner_unbound'
      :serverConnection.Connected!==false||!prompt||typeof prompt!=='object'?'state_unproven'
      :current.restore?.pending||[...state.receipts.values()].some(r=>r.restore?.prompt===prompt)
        ||[state.connectionGuard,state.downloadConnectionGuard].some(m=>typeof m?.values==='function'&&[...m.values()].some(a=>a?.prompt===prompt))?'attempted':null;
    if(mode==='restore_reserve'){
      // Reserve immediately before the click, on the prompt verify observed.
      if(options.bindOpenOnly)return {error:'NATIVE_MESSAGE_BOX_BLOCKED',connection_restore:'bind_only'};
      const match=restorePrompt(),yes=exact('msgbox;tlb;yes');
      if(!current||!match||match.prompt!==current.restoreCandidate||yes.length!==1||!match.element.contains(yes[0])||!visible(yes[0]))
        return {error:'NATIVE_MESSAGE_BOX_BLOCKED',connection_restore:'dialog'};
      const refused=restoreRefused(match.prompt);
      if(refused)return {error:'NATIVE_MESSAGE_BOX_BLOCKED',connection_restore:refused};
      current.restore={prompt:match.prompt,pending:true};
      return {reserved:true};
    }
    if(mode==='restore_settle'){
      const settled=settleRestore();
      // Only a proven baseline change is session_replaced; a lost receipt
      // (for example a reload after the click) is an unconfirmed attempt.
      return settled==='settled'?{restored:true}:{error:'NATIVE_MESSAGE_BOX_BLOCKED',
        connection_restore:settled==='waiting'?'awaiting_original_attempt':settled==='replaced'?'session_replaced':'attempted'};
    }
    if(mode==='open_dialog') {
      if(copySource){
        if(Date.now()>=deadline)return refuseCopyOpen('DEADLINE');
        if(!beforeOpen||!current.copyPickerRequested||current.copyPicker?.closed
          ||current.copyPicker&&picker&&!sameOpening(current.copyPicker,picker))
          return refuseCopyOpen('UI_BLOCKED');
        if(!pickerActive||!sameOpening(current.copyPicker,picker)||!visible(pickerField(picker.element)))return {waiting:true};
      }
      if(!current||picker?.component.$className!=='bg.filedialog.view.OpenDialogForm')return {error:'UI_BLOCKED'};
      current.openDialogElement=picker.element;current.openDialog=picker.component;
      return {bound:true};
    }
    if(mode==='copy_fill'){
      if(!beforeOpen||!pickerActive||!sameOpening(current.copyPicker,picker))return {error:'UI_BLOCKED'};
      if(Date.now()>=deadline)return {error:'DEADLINE'};
      const field=pickerField(picker.element);
      if(!visible(field)||field.disabled||field.readOnly)return {waiting:true};
      const stillOwnsField=()=>{
        const opening=binding(pickerTid);
        return pickerShown(opening)&&sameOpening(current.copyPicker,opening)&&pickerField(opening.element)===field;
      };
      // Playwright's locator can resolve to a reopened picker after an awaited check.
      field.focus();
      if(document.activeElement!==field||!stillOwnsField())return {error:'UI_BLOCKED'};
      field.value=options.packagePath;
      field.dispatchEvent(new Event('input',{bubbles:true}));
      if(!stillOwnsField())return {error:'UI_BLOCKED'};
      field.dispatchEvent(new Event('change',{bubbles:true}));
      if(!stillOwnsField())return {error:'UI_BLOCKED'};
      field.blur();
      return {bound:true};
    }
    if(mode==='open_submit') {
      const element=current?.openDialogElement,component=element&&globalThis.Ext?.getCmp?.(element.id);
      if(!element?.isConnected||component!==current.openDialog||component.$className!=='bg.filedialog.view.OpenDialogForm'||component.el?.dom!==element
        ||component.hidden!==false)return {error:'UI_BLOCKED'};
      if(copySource){
        if(current.phase!=='reserved'||current.openSubmitted)
          return {error:'OPERATION_CONFLICT',package_gesture:current.packageGesture===true};
        if(!sameOpening(current.copyPicker,picker))return {error:'UI_BLOCKED'};
        if(Date.now()>=deadline)return refuseCopyOpen('DEADLINE');
        if(Date.now()>=controlDeadline||pickerField(element)?.value!==options.packagePath)return refuseCopyOpen('UI_BLOCKED');
      }
      if(!copySource&&Date.now()>=deadline)return {error:'UI_BLOCKED'};
      const button=copySource?clickable(pickerTid+';btnOpen',element):null;
      if(copySource&&!button)return {waiting:true};
      // Edit recovery needs a newly loaded package, with no other instance at this path.
      const inventory=mainForm.FMapTree?.PackageNodes;
      if(pickerField(element)?.value===options.packagePath && Number.isSafeInteger(inventory?.Count)
          && inventory.Count>=0 && inventory.Count<=256 && typeof inventory.Items==='function') {
        const packages=Array.from({length:inventory.Count},(_,i)=>inventory.Items(i));
        if(!packages.some(node=>savedPath(node?.PackageFileName)===options.packagePath)) current.openPackagesBefore=packages;
      }
      if(copySource){
        current.phase='effect_possible';
        current.packageGesture=true;
      }
      current.openSubmitted=true;
      current.openErrorBefore=globalThis.bg?.ext?.errormessage?.ErrorMsg?.FInstance?.FErrorMessageInfo??null;
      current.openErrorAbsent=openErrors.length===0;
      // The exact source and picker are still current in the browser task that clicks Open.
      button?.click();
      return {bound:true};
    }
    const map=app?.Application?.FInstance?.FMainForm?.FMapTree, connection=map?.FServerConnection;
    const absenceStillBound = proof => {
      const currentTabs=[...document.querySelectorAll('[data-tid^="MF;cntMain;cntWorkspace;Workspace;t.br;tb"]')]
        .filter(e=>/^MF;cntMain;cntWorkspace;Workspace;t\.br;tb(?:-\d+)?$/.test(e.getAttribute('data-tid')));
      return proof && state.document===document && globalThis.bg?.app===app
        && app.Application.FInstance.FMainForm.FMapTree===map && map?.PackageNodes?.Count===0
        && map.FServerConnection===proof.connection && connection?.Connected===true && connection.Session===proof.session
        && typeof proof.account==='string' && proof.account.length>0 && connection.UserName===proof.account
        && currentTabs.length===proof.tabs.length && currentTabs.every((t,i)=>t===proof.tabs[i])
        && currentTabs.filter(t=>t.classList.contains('x-tab-active'))[0]===proof.tab
        && [...document.querySelectorAll('[role="dialog"],.x-window,.bg-dialog,.x-message-box,.bg-mask-message,.x-mask-msg,.x-form-invalid-under')].every(e=>!visible(e))
        && home?.length===1 && exact(prefix+';HomePage;btnCreateUnsavedPackage')[0]===home[0] && visible(home[0]) && Date.now()<deadline;
    };
    if (mode==='check_missing_package') {
      // A read-only server existence check is limited to an empty, authenticated
      // home workspace. Never infer absence from a filtered/virtualized file list.
      const proof={connection,session:connection?.Session,account:connection?.UserName,tab,tabs:[...tabs]};
      if (absenceStillBound(proof) && typeof proof.session?.get_FileStorage==='function') {
        const storage=await proof.session.get_FileStorage();
        if (!absenceStillBound(proof)) return {error:'WORKSPACE_CHANGED'};
        if (typeof storage?.FileExists==='function') {
          const readExists=async()=>({exists:await storage.FileExists(options.packagePath)});
          let timer;
          const expired=new Promise(resolve=>{
            timer=setTimeout(()=>resolve({error:'DEADLINE'}),Math.max(0,deadline-Date.now()));
          });
          let checked;
          try {
            checked=await Promise.race([expired,readExists().catch(error=>{
              // A lost read reply can be retried only in the same authenticated Home.
              if (!absenceStillBound(proof)) throw error;
              return readExists();
            })]);
          } finally {
            clearTimeout(timer);
          }
          if (checked.error) return checked;
          if (!absenceStillBound(proof)) return {error:'WORKSPACE_CHANGED'};
          if (checked.exists===false) {current.missing=proof;current.phase='missing_package';return {missing:true,document_id:state.id,loginom_account:proof.account};}
        }
      }
    }
    if (mode==='effect'&&!copySource) {
      current.phase='effect_possible';
      if(options.intent!=='existing_workflow')current.packageGesture=true;
      if(options.intent==='new_draft') {
        current.draftSubmitted=true;
        current.openErrorBefore=globalThis.bg?.ext?.errormessage?.ErrorMsg?.FInstance?.FErrorMessageInfo??null;
        current.openErrorAbsent=openErrors.length===0;
      }
    }
    if (mode==='lookup') {
      if (!receipt) return {exists:false,document_id:state.id};
      if (receipt.phase==='missing_package') return absenceStillBound(receipt.missing)
        ? {missing:true,document_id:state.id,loginom_account:receipt.missing.account} : {error:'WORKSPACE_CHANGED'};
      if (receipt.tab) {
        if (!tabs.includes(receipt.tab)) return {error:'WORKFLOW_LOST'};
        return {exists:true,tab_tid:receipt.tab.getAttribute('data-tid'),phase:receipt.phase,
          step_refresh:receipt.stepRefresh===true,package_gesture:receipt.packageGesture===true};
      }
      return {exists:true,phase:receipt.phase,package_gesture:receipt.packageGesture===true,
        copy_cleanup:beforeOpen&&!!copySource&&receipt.copyMenuRequested===true};
    }
    if (mode==='verify') {
      // A restore whose reconnect outlived its wait settles on later calls.
      const settled=settleRestore();
      if(settled==='replaced')return {error:'NATIVE_MESSAGE_BOX_BLOCKED',connection_restore:'session_replaced',blocking_windows:blockingWindows};
      if (options.intent==='existing_workflow' && (!knownWorkflow || packageNode!==knownWorkflow.packageNode || tab!==knownWorkflow.tab
          || state.id!==options.workflowRef.document_id || tabTid!==options.workflowRef.tab_tid
          || crumbs.length!==options.workflowRef.navigation_path.length
          || crumbs.some((crumb,i)=>crumb.tid!==options.workflowRef.navigation_path[i].tid || crumb.label!==options.workflowRef.navigation_path[i].label))) return {error:'WORKFLOW_CHANGED'};
      if (['open_package','new_draft'].includes(options.intent) && openErrors.length) {
        // Bind only the native error newly reported by this preparation.
        // It proves neither no effect nor permission to repeat the gesture.
        const instance=globalThis.bg?.ext?.errormessage?.ErrorMsg?.FInstance;
        const message=instance?.FMessageBox,root=message?.el?.dom,messages=instance?.FMessages;
        if((options.intent==='new_draft'?current?.draftSubmitted:current?.openSubmitted)===true&&current.openErrorAbsent===true&&!current.openError
          &&openErrors.length===1&&openErrors[0]===messages?.el?.dom&&root?.contains(openErrors[0])
          &&/^msgbox(?:-\d+)?$/.test(root.getAttribute('data-tid')??'')
          &&globalThis.Ext?.getCmp?.(root.id)===message&&instance.FErrorMessageInfo
          &&instance.FErrorMessageInfo!==current.openErrorBefore
          &&(openErrors[0].textContent??'').trim()==="Cannot read properties of undefined (reading 'TestableCellRenderer')")
          current.openError={instance,message,root,messages,info:instance.FErrorMessageInfo,element:openErrors[0]};
        return {error:options.intent==='new_draft'?'NATIVE_MESSAGE_BOX_BLOCKED':'PACKAGE_OPEN_REJECTED',renderer_error:!!current?.openError,blocking_windows:blockingWindows};
      }
      // Only the exact first prompt over this operation's own native session
      // may receive one restore gesture; masks are its backdrop.
      const match=restorePrompt();
      if(match){
        // Bind-only adopts an already open package and never answers the prompt.
        if(options.bindOpenOnly||options.recoveryAccount)return {error:'NATIVE_MESSAGE_BOX_BLOCKED',connection_restore:'bind_only',blocking_windows:blockingWindows};
        const refused=restoreRefused(match.prompt);
        if(refused)return {error:'NATIVE_MESSAGE_BOX_BLOCKED',connection_restore:refused,blocking_windows:blockingWindows};
        current.restoreCandidate=match.prompt;
        return {session_restore:true,blocking_windows:blockingWindows};
      }
      // Buttonless native progress windows may settle on their own.
      if(blockingWindows?.windows.some(w=>w.message_box?.buttons.length>0))return {error:'NATIVE_MESSAGE_BOX_BLOCKED',
        ...(settled==='waiting'?{connection_restore:'attempted'}:{}),blocking_windows:blockingWindows};
      if(settled==='waiting')return {pending:true,connection_restore:'awaiting_original_attempt',blocking_windows:blockingWindows};
      // Replacing an unprepared browser can only discard the interrupted Open.
      if(connectionLost && !ready && current?.openSubmitted && current.packageInventoryBefore===0
          && mainForm?.FMapTree?.PackageNodes?.Count===0 && serverConnection?.UserName===current.openAccount
          && typeof current.openAccount==='string' && current.openAccount.length>0)
        return {error:'LOGINOM_DISCONNECTED'};
      if (!ready) return blockingWindows?{pending:true,blocking_windows:blockingWindows}:null;
      if(options.saveOperationId!==null){
        const saved=state.savedWorkspaceBinding,ref=options.workflowRef,diagram=form?.FDiagram;
        // Check the Save owner at bind time. Later turns read their own graph.
        if(!knownWorkflow||saved?.operationId!==options.saveOperationId||state.id!==ref.document_id
          ||location.origin!==options.origin||location.pathname!==options.pathname||app?.Version!==options.expectedBuild
          ||path!==options.packagePath||saved.path!==path||tabTid!==ref.tab_tid||prefix!==ref.prefix||exact(tabTid).length!==1
          ||saved.tab!==tab||saved.packageNode!==packageNode||saved.workflowNode!==workflowNode
          ||JSON.stringify(crumbs)!==JSON.stringify(ref.navigation_path)
          ||serverConnection?.Connected!==true||mainForm.FReconnecting===true||saved.connection!==serverConnection
          ||!saved.serverSession||saved.serverSession!==serverConnection.Session||saved.account!==serverConnection.UserName
          ||!(form instanceof app.ModelForm)||diagram?.FmxGraph?.container!==graph[0]||!Array.isArray(diagram.FNodes?.FCollection))
          return {error:'WORKFLOW_CHANGED'};
        const nativeNodes=diagram.FNodes.FCollection.map(n=>[n.FGuid,n.FIconCls]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])));
        if(JSON.stringify(nativeNodes)!==JSON.stringify(saved.nativeNodes))return {error:'WORKFLOW_CHANGED'};
      }
      if (current?.tab && (tab!==current.tab || packageNode!==current.packageNode
          || JSON.stringify(crumbs)!==JSON.stringify(current.crumbs))) return {error:'WORKFLOW_CHANGED'};
      if (!current?.tab && options.intent==='new_draft') {
        const added=tabs.filter(t=>!current?.before.includes(t));
        if (added.length!==1 || added[0]!==tab) return null;
      }
      const preserved=(current?.preserved??[]).map(item=>({tab_tid:item.tab.getAttribute('data-tid'),
        graph_unchanged:tabs.includes(item.tab) && item.graph.isConnected && item.graph.innerHTML===item.html}));
      if (preserved.some(item=>!item.graph_unchanged)) return {error:'FOREIGN_WORKFLOW_CHANGED'};
      if (options.intent==='new_draft' && path) return {error:'EXPECTED_UNSAVED_DRAFT'};
      if (options.intent==='open_package' && path!==options.packagePath) return null;
      if (!current) return {error:'RECEIPT_MISSING'};
      if(!current.tab && current.openSubmitted && current.openPackagesBefore && !current.openPackagesBefore.includes(packageNode)
          && !current.before.includes(tab)
          && card?.tab?.el?.dom===tab && path && serverConnection?.Connected===true && mainForm.FReconnecting!==true
          && current.openConnection===serverConnection && current.openServerSession===serverConnection.Session) {
        current.freshOpenProxy=packageNode.Package;
      }
      delete current.openPackagesBefore;
      current.tab=tab;current.packageNode=packageNode;current.crumbs=crumbs;current.phase='verified';
      if(knownWorkflow){
        current.nodeTargetWorkflowNode=knownWorkflow.nodeTargetWorkflowNode;
        current.navigationParentWorkflow=knownWorkflow.navigationParentWorkflow;
        current.navigationParentReceipt=knownWorkflow.navigationParentReceipt;
      }
      if(workflowNode&&workflowNode===activeNode&&(!current.nodeTargetWorkflowNode||current.nodeTargetWorkflowNode===workflowNode)
        &&app.ModelForm&&form instanceof app.ModelForm&&form.FDiagram?.FmxGraph?.container===graph[0]
        &&serverConnection?.Connected===true&&serverConnection.Session&&serverConnection.UserName){
        current.stepWorkflowNode=workflowNode;
        current.stepSession??={connection:serverConnection,nativeSession:serverConnection.Session,
          remote:serverConnection.FRemoteSession,local:serverConnection.FSession,account:serverConnection.UserName};
        // A replacement may detach the original node before the first poll.
        // Keep its proxy for ownership checks, without confirming a filename.
        const bindings=state.packageStateBindings??=new WeakMap();
        if(!bindings.has(packageNode))try {
          const nodes=mainForm.FMapTree.PackageNodes,count=nodes?.Count,proxy=packageNode.Package;
          if(proxy&&Number.isSafeInteger(count)&&count>0&&typeof nodes.Items==='function'){
            const inventory=Array.from({length:count},(_,index)=>nodes.Items(index));
            if(inventory.includes(packageNode))
              bindings.set(packageNode,{proxy,inventory});
          }
        } catch { /* Missing optional path evidence does not invalidate the workflow. */ }
      }
      current.workflowId ??= knownWorkflow?.workflowId ?? state.id+'-'+(state.sequence=(state.sequence??0)+1);
      return {document_id:state.id,loginom_account:app?.Application?.FInstance?.FMainForm?.FMapTree?.FServerConnection?.UserName ?? null,
        workflow_ref:{tab_tid:tabTid,prefix,navigation_path:crumbs,workflow_id:current.workflowId},
        package_ref:{path,name:packageNode.PackageName??null,persisted:path!==null,
          ...(typeof packageNode.ReadOnly==='boolean'?{read_only:packageNode.ReadOnly}:{})},preserved_workflows:preserved,
        ownership_verified:options.intent==='new_draft',target_verified:true,
        ...(current.stepSession?{native_step_owner:true}:{}),
        interaction_readiness:'driver_verification_required',
        window:{width:innerWidth,height:innerHeight,outer_width:outerWidth,outer_height:outerHeight,
          available_width:screen.availWidth,available_height:screen.availHeight}};
    }
    // Delivery can leave Files at the upload directory. A same-session receipt
    // identifies the source independently of which tab is now active.
    let copySourceWorkflow;
    if(mode==='observe'&&options.copySourcePath&&filesIdle&&!filesDirectoryMatches&&!blockers.length){
      let source;
      for(const saved of state.receipts.values()){
        if(saved.phase!=='verified'||!tabs.includes(saved.tab)||JSON.parse(saved.request).session!==options.sessionId
          ||savedPath(saved.packageNode?.PackageFileName)!==options.copySourcePath)continue;
        // Independent preparations of one native workflow can have different IDs.
        if(source&&(source.tab!==saved.tab||source.packageNode!==saved.packageNode
          ||(source.nodeTargetWorkflowNode??source.stepWorkflowNode)!==(saved.nodeTargetWorkflowNode??saved.stepWorkflowNode))){
          source=null;
          break;
        }
        source=saved;
      }
      if(source){
        const tabTid=source.tab.getAttribute('data-tid');
        copySourceWorkflow={document_id:state.id,workflow_id:source.workflowId,tab_tid:tabTid,
          prefix:'MF;TF'+(tabTid.match(/;tb(-\d+)?$/)?.[1]??''),navigation_path:source.crumbs};
      }
    }
    return {document_id:state.id,requested_tab_present:!!knownWorkflow && tabs.includes(knownWorkflow.tab) && knownWorkflow.tab.getAttribute('data-tid')===options.workflowRef?.tab_tid,blocked:blockers.length>0,hard_blocked:hardBlocked,unsaved,ready,files_ready:filesReady,home_ready:home?.length===1 && visible(home[0]),package_path:path,tab_tid:tabTid,
      files_active:filesActive,files_directory_matches:filesDirectoryMatches,copy_source_workflow:copySourceWorkflow,
      active_copy_source:activeCopySource,
      ...(blockingWindows?{blocking_windows:blockingWindows}:{})};
  }, {mode, options, deadline, connectionLost, verifiedCopySource,...parameters});
  try {
    const current = page.url() === 'about:blank' ? null : await page.evaluate(() => ({origin:location.origin,pathname:location.pathname}));
    if (page.url() !== 'about:blank' && (current.origin !== options.origin || current.pathname !== options.pathname)) {
      return result('NOT_READY','FOREIGN_PAGE');
    }
    if (page.url()==='about:blank') {
      if (options.recoverOnly || options.bindOpenOnly) return result('NOT_READY','DOCUMENT_LOST');
      stage = 'navigate';
      await page.goto(options.url,{waitUntil:'domcontentloaded',timeout:remaining()});
    }
    const build=await wait('ui_build',()=>page.evaluate(()=>globalThis.bg?.app?.Version??null));
    target={profile_id:options.profileId,loginom_build:build,platform:options.platform,browser:'chromium'};
    if (build!==options.expectedBuild) return result('INCOMPATIBLE','UI_BUILD_MISMATCH');
    const avatar=tid('MF;cntMain;tlbMainToolbar;btnAvatar'), login=tid('LoginForm;Login;edtUsername');
    await wait('login_or_workspace',async()=>await avatar.isVisible() || await login.isVisible());
    if (!(await avatar.isVisible())) {
      if (!options.allowTestLogin || options.identityOnly) return result('LOGIN_REQUIRED','AUTHENTICATION_REQUIRED');
      stage = 'login';
      await login.locator('input').fill(options.testLoginUser,{timeout:remaining()});
      await tid('LoginForm;Login;edtPassword').locator('input').fill('',{timeout:remaining()});
      await tid('LoginForm;Login;btnLogin').click({timeout:remaining()});
      const authenticated=await wait('login_result',async()=>await avatar.isVisible() ? 'authenticated'
        : await page.locator('.x-form-invalid-under:visible').count() ? 'rejected' : null);
      if (authenticated==='rejected') return result('LOGIN_REQUIRED','LOGIN_REJECTED');
    }
    authenticated=true;
    if(options.identityOnly){
      // The avatar precedes the initial Home tab. Navigating to Files before
      // that tab exists makes Loginom dereference a null NodeIndex.
      const entry=await wait('storage_workspace_ready',async()=>{
        const state=await inspect('observe');
        return state.hard_blocked || !state.blocked&&(state.ready||state.home_ready||state.files_ready) ? state : null;
      });
      if(entry.hard_blocked)return result('NOT_READY','STORAGE_IDENTITY_UNAVAILABLE');
      const binding=await inspect('identity');
      if(binding.error)return result('NOT_READY',binding.error,{authenticated:true});
      if(binding.blocked||typeof binding.loginom_account!=='string'||!binding.loginom_account.trim())
        return result('NOT_READY','STORAGE_IDENTITY_UNAVAILABLE');
      return result('BOUND',null,{document_id:binding.document_id,loginom_account:binding.loginom_account,target_verified:true});
    }
    const old=await inspect('lookup');
    packageGesture=old.package_gesture===true;
    if (old.error) return result('NOT_READY',old.error,{authenticated:true});
    if (old.missing) return missingPackage(old);
    if(old.copy_cleanup){
      const cleanup=await waitForCopyControl('copy_recover');
      if(cleanup.error!=='OPERATION_CONFLICT')effectPossible=false;
      if(cleanup.error||options.recoverOnly)
        return result('NOT_READY',cleanup.error??'PREVIOUS_ATTEMPT_NOT_COMPLETED',{authenticated:true});
    }
    // A confirmed pre-open refusal may continue without replacing its original receipt.
    if (old.phase==='reserved' && (options.intent!=='open_package' || options.recoverOnly&&!options.recoveryAccount))
      return result('NOT_READY','PREVIOUS_ATTEMPT_NOT_COMPLETED',{authenticated:true});
    if (options.bindOpenOnly && old.exists) return result('NOT_READY','OPERATION_CONFLICT',{authenticated:true});
    if(!options.recoveryAccount&&(old.step_activation||(options.refreshVerified||old.step_refresh)&&old.phase==='verified'
      ||!options.recoverOnly&&!old.exists&&options.intent==='existing_workflow')){
      const step={...options,replayId:old.exists?options.operationId:null,prepareId:old.exists?null:options.operationId};
      if(old.step_activation)effectPossible=true;
      stage = 'capture_workflow';
      let refreshed=await captureStep(page,{...step,reserveActivation:!old.step_activation});
      if(refreshed.status==='INACTIVE'&&!old.step_activation){
        effectPossible=true;
        stage = 'activate_workflow';
        await tid(refreshed.tab_tid).click({timeout:remaining()});
      }
      if(refreshed.status==='INACTIVE'||old.step_activation&&refreshed.status==='UNAVAILABLE'){
        refreshed=await wait('exact_workflow_ready',async()=>{
          const state=await captureStep(page,step);
          return ['READY','NOT_READY'].includes(state.status)?state:null;
        });
      }
      remaining();
      if(refreshed.status==='READY'){
        const {status,refresh_ports,...proof}=refreshed;
        phase='exact_workflow_ready';
        createdDraft=options.intent==='new_draft';
        return result(status,null,{...proof,replayed:old.exists,target_verified:true,ownership_verified:createdDraft,native_step_owner:true,
          interaction_readiness:'driver_verification_required',preserved_workflows:[]});
      }
      if(refreshed.status==='NOT_READY'){
        // A blocked refresh has no new effect, but a replay still needs the
        // original receipt to avoid creating or opening a package again.
        if(refreshed.reason==='UI_BLOCKED'&&!options.recoverOnly)effectPossible=false;
        return result('NOT_READY',refreshed.reason);
      }
    }
    if(options.recoveryAccount&&options.recoverOnly){
      // The interrupted Open keeps its reservation. Re-read only; even a
      // reserved or missing gesture receipt cannot authorize another Open.
      if(!old.exists)return result('NOT_READY','RECEIPT_LOST',{authenticated:true});
      effectPossible=packageGesture;
    } else if (old.exists && old.phase!=='reserved') {
      stage = 'activate_workflow';
      if (old.tab_tid) await tid(old.tab_tid).click({timeout:remaining()});
      effectPossible=true;
    } else {
      if (options.recoverOnly) return result('NOT_READY','RECEIPT_LOST',{authenticated:true});
      let returningToSource;
      let firstEntryObservation=true;
      const before=await wait('workspace_entry_ready',async()=>{
        const state=await inspect('observe',{firstEntryObservation});
        firstEntryObservation=false;
        if(state.error||state.hard_blocked)return state;
        const selectedSource=returningToSource&&state.tab_tid===returningToSource.workflowRef.tab_tid;
        if(selectedSource)returningToSource.sourceSeen=true;
        const selectionChanged=returningToSource&&state.tab_tid&&!selectedSource
          &&(returningToSource.sourceSeen||state.tab_tid!==returningToSource.filesTab);
        if(state.blocked&&!selectionChanged)return null;
        if(state.active_copy_source){
          if(!state.ready)return null;
          verifiedCopySource='active';
          return state;
        }
        const workflowRef=returningToSource?.workflowRef??state.copy_source_workflow;
        if(workflowRef){
          const source=await captureStep(page,{...options,workflowRef,requiredPackagePath:options.copySourcePath,
            fromFilesTab:returningToSource?null:state.tab_tid,deadline});
          if(selectionChanged&&source.reason!=='WORKFLOW_LOST')return {error:'WORKFLOW_CHANGED'};
          if(source.status==='NOT_READY')return {error:source.reason};
          if(source.status==='ACTIVATED'){
            returningToSource={workflowRef,filesTab:state.tab_tid,sourceSeen:source.source_active};
            return null;
          }
          if(source.status!=='READY'||state.tab_tid!==workflowRef.tab_tid)return null;
          verifiedCopySource=workflowRef;
        }
        return state.ready||state.home_ready||state.files_ready
          ||options.intent==='existing_workflow'&&state.requested_tab_present ? state : null;
      });
      if(before.error)return result('NOT_READY',before.error,{authenticated:true});
      if (before.blocked) return result('NOT_READY',before.unsaved?'UNSAVED_CHANGES':'UI_BLOCKED',{authenticated:true});
      if(options.intent==='existing_workflow' && (before.document_id!==options.workflowRef.document_id || !before.requested_tab_present)) return result('NOT_READY','WORKFLOW_LOST',{authenticated:true});
      // Bind-only adopts the exact package already active; it never opens one.
      if(options.bindOpenOnly && !(before.ready && before.package_path===options.packagePath)) return result('NOT_READY','PACKAGE_NOT_ACTIVE',{authenticated:true});
      const reserved=await inspect('reserve');
      if (reserved.error) return result('NOT_READY',reserved.error,{authenticated:true});
      if (options.intent==='open_package' && before.home_ready) {
        const checked=await inspect('check_missing_package');
        remaining();
        if (checked.error) return result('NOT_READY',checked.error);
        if (checked.missing) return missingPackage(checked);
      }
      if (options.intent==='existing_workflow') {
        const effect=await inspect('effect');if(effect.error)return result('NOT_READY',effect.error,{authenticated:true});effectPossible=true;
        stage = 'activate_workflow';
        await tid(options.workflowRef.tab_tid).click({timeout:remaining()});
      } else if (!(options.intent==='open_package' && before.ready && before.package_path===options.packagePath)) {
      // Home-page and menu are the two pinned E2E entry points. Do not reuse the active workflow.
      stage = 'packages_menu_click';
      if(reserved.guarded_open){
        const menu=await waitForCopyControl('copy_menu');
        if(menu.error)return result('NOT_READY',menu.error);
      }else await tid('MF;cntMain;tlbMainToolbar;btnPackagesMenu').click({timeout:remaining()});
      const button=tid('MF;MainMenuForm;'+(options.intent==='new_draft'?'btnCreateUnsavedPackage':'btnOpenPackage'));
      phase='package_menu_ready';
      if(!reserved.guarded_open)await wait('package_menu_ready',()=>button.isVisible());
      const effect=await (reserved.guarded_open?waitForCopyControl('effect'):inspect('effect'));
      if(effect.error)return result('NOT_READY',effect.error,{authenticated:true});
      if(!reserved.guarded_open)effectPossible=packageGesture=true;
      stage = 'package_menu_action';
      if(!reserved.guarded_open)await button.click({timeout:remaining()});
      if (options.intent==='new_draft') createdDraft=true;
      else {
        const field=tid('OpenDialogForm;edtFileName').locator('input');
        phase='open_package_dialog';
        if(!reserved.guarded_open)await wait('open_package_dialog',()=>field.isVisible());
        const picker=await (reserved.guarded_open?waitForCopyControl('open_dialog'):inspect('open_dialog'));
        if(picker.error)return result('NOT_READY',picker.error);
        stage = 'package_filename_fill';
        try {
          if(reserved.guarded_open){
            const filled=await waitForCopyControl('copy_fill');
            if(filled.error){
              await inspectPage('copy_cancel').catch(()=>null);
              return result('NOT_READY',filled.error);
            }
          }else await field.fill(options.packagePath,{timeout:remaining()});
        } catch(error) {
          if(reserved.guarded_open)await inspectPage('copy_cancel').catch(()=>null);
          throw error;
        }
        if (options.recoverInterruptedRead) {
          page.on('requestfailed', requestFailed);
          watchingRequestFailures = true;
        }
        const submitted=await (reserved.guarded_open?waitForCopyControl('open_submit'):inspect('open_submit'));
        if(submitted.error){
          if(reserved.guarded_open)effectPossible=packageGesture=submitted.package_gesture===true;
          return result('NOT_READY',submitted.error);
        }
        if(!reserved.guarded_open){
          stage = 'package_open_click';
          await tid('OpenDialogForm;btnOpen').click({timeout:remaining()});
        }
      }
      }
    }
    // One native restore gesture, then the same exact workflow verification.
    // The package gesture is never repeated; its effect stays effect_possible.
    const restoreSession=async observed=>{
      const failed=reason=>{if(restorePressed)restorePressed=reason;
        return {error:'NATIVE_MESSAGE_BOX_BLOCKED',connection_restore:reason,blocking_windows:observed.blocking_windows};};
      const yes=tid('msgbox;tlb;yes');
      try{
        if(await yes.count()!==1||!await yes.isVisible()||(await yes.innerText()).trim()!=='Восстановить')return failed('dialog');
      }catch(error){if(error.message==='DEADLINE')throw error;return failed('dialog');}
      // The reservation rechecks the exact prompt; a refusal leaves no gesture.
      remaining();
      const reserved=await inspect('restore_reserve');
      if(reserved?.reserved!==true)return failed(reserved?.connection_restore??'dialog');
      restorePressed='gesture_unconfirmed';
      try{await yes.click({timeout:Math.min(3000,remaining())});}
      catch(error){if(error.message==='DEADLINE')throw error;return failed('gesture_unconfirmed');}
      restorePressed='awaiting_original_attempt';
      try{await page.waitForFunction(()=>{const f=globalThis.bg?.app?.Application?.FInstance?.FMainForm;
        return f?.FMapTree?.FServerConnection?.Connected===true&&f.FReconnecting===false;},null,{timeout:Math.min(10000,remaining())});}
      catch(error){if(error.message==='DEADLINE')throw error;return failed('awaiting_original_attempt');}
      const settled=await inspect('restore_settle');
      if(settled?.restored!==true)return failed(settled?.connection_restore??'attempted');
      restorePressed=null;
      trace.push({condition:'connection_restored',satisfied:true});
      return {pending:true,blocking_windows:observed.blocking_windows};
    };
    const verified=await wait('exact_workflow_ready',async()=>{
      const observed=await inspect('verify');
      return observed?.session_restore===true?await restoreSession(observed):observed;
    });
    if (verified.connection_restore) connectionRestore = verified.connection_restore;
    if (verified.error) return result('NOT_READY',verified.error,{authenticated:true,
      ...(verified.connection_restore?{}
      :verified.error==='NATIVE_MESSAGE_BOX_BLOCKED'?{message:'Loginom is blocked by a native MessageBox. Report its title, text and buttons from trace.blocking_windows to the user. Preparation is unconfirmed; do not repeat the package gesture or dismiss an unknown dialog.'}:{}),
      ...(verified.error==='PACKAGE_OPEN_REJECTED' ? {message:(verified.renderer_error
        ? 'Loginom could not render the opened package (TestableCellRenderer). '
        : 'Loginom reported an error while opening the saved package. ')
        +'The package may already be open; do not repeat Open. Reconcile the SAME operation_id and close the owned package/session before trying a new preparation.'} : {})});
    // Start observing saves before the first status poll. This read only
    // registers the observer in the verified page and never confirms a path.
    if (verified.native_step_owner && Date.now() < deadline)
      await page.evaluate(observePackageSaves, {
        origin:options.origin,build:options.expectedBuild,documentId:verified.document_id,
        operationId:options.operationId,account:verified.loginom_account,sessionId:options.sessionId,
        trackCopyPath:true,observeSavesOnly:true,
      }).catch(() => null);
    createdDraft=options.intent==='new_draft';
    return result('READY',null,{authenticated:true,...verified,replayed:old.exists===true});
  } catch (error) {
    if (restorePressed) connectionRestore = restorePressed;
    const message = typeof error?.message === 'string' ? error.message : typeof error === 'string' ? error : '';
    const extra = {created_draft:createdDraft,verification_required:effectPossible};
    if (message === 'DEADLINE') return result('NOT_READY','DEADLINE',extra);
    if (options.captureFailure) {
      let code = error?.code;
      if (code === undefined) code = typeof error?.name === 'string' ? error.name : 'Error';
      // JSON serialization converts non-finite numbers to null.
      extra.preparation_error = {stage, message,
        code:typeof code === 'string' || Number.isFinite(code) ? code : '[redacted]'};
    }
    return result('NOT_READY','PREPARATION_INTERRUPTED',extra);
  } finally {
    if (watchingRequestFailures) page.off('requestfailed', requestFailed);
  }
}

export function redactPreparationError(error, redactor = createRedactor()) {
  const owner = {preparation_error:error};
  return redactor.redact(owner,{preparationErrorOwner:owner}).preparation_error;
}

// Explicit preparation is the only place that changes the graph scope. A lost
// gesture reply retains its browser receipt; recovery observes, never clicks.
async function navigatePreparedGraph(page, options) {
  const deadline=Date.now()+options.timeoutMs;
  const trace=[];
  let effectPossible=options.recoverOnly===true;
  const remaining=()=>{const ms=deadline-Date.now();if(ms<=0)throw Error('DEADLINE');return ms;};
  const inspect=mode=>page.evaluate(({options,mode,deadline})=>{
    const fail=message=>{throw Error(message);};
    const p=globalThis.__loginomDockPreparationV1,app=globalThis.bg?.app,ref=options.workflowRef;
    if(location.origin!==options.origin||app?.Version!==options.expectedBuild||p?.document!==document||p.id!==ref.document_id)fail('Prepared graph document changed');
    const request=JSON.stringify({session:options.sessionId,ref,navigation:options.graphNavigation});
    const existing=p.receipts.get(options.operationId);
    if(existing&&existing.request!==request)fail('OPERATION_CONFLICT');
    // As in dock_prepare's reserve: a new operation never starts over another
    // operation's pending or replaced session restore; only a reload clears it.
    // A replay of a completed navigation is refused as well.
    if([...p.receipts].some(([id,r])=>id!==options.operationId&&(r?.restore?.pending||r?.restore?.replaced)))fail('SESSION_RESTORE_UNRESOLVED');
    if(existing&&mode==='lookup')return {exists:true,phase:existing.phase,effect_possible:existing.navigationStarted===true};
    const source=existing?.navigationSource??[...p.receipts.values()].find(r=>r.phase==='verified'&&r.workflowId===ref.workflow_id);
    if(!source?.packageNode||!source.tab)fail('Prepared workflow changed');
    if(JSON.stringify(source.crumbs)!==JSON.stringify(ref.navigation_path))fail('Prepared workflow reference changed');
    const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
    const visible=e=>e.isConnected!==false&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden';
    const tabs=exact(ref.tab_tid);
    if(tabs.length!==1||tabs[0]!==source.tab||!source.tab.classList.contains('x-tab-active'))fail('Prepared workflow tab changed');
    const blockers=[...document.querySelectorAll('[role="dialog"],.bg-mask-message,.x-mask-msg')].filter(visible);
    if(blockers.length){
      if(mode==='settle'&&existing?.navigationStarted&&blockers.every(e=>e.matches('.bg-mask-message,.x-mask-msg'))&&Date.now()<deadline)return {pending:true};
      fail('Graph is blocked');
    }
    const card=app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab(),model=card.Controller.FController;
    const roots=exact(ref.prefix+';ModelForm;cmpDiagram'),graph=model?.FDiagram?.FmxGraph;
    if(!(model instanceof app.ModelForm)||roots.length!==1||graph?.container!==roots[0]||!visible(roots[0]))fail('Graph model/DOM binding unavailable');
    const ancestors=[];let workflow,packageNode;
    for(let n=card.Controller.Node?.data?.node;n&&ancestors.length<32&&!ancestors.includes(n);n=n.ParentNode){
      ancestors.push(n);
      if(!workflow&&app.WorkFlowTreeNode&&n instanceof app.WorkFlowTreeNode)workflow=n;
      if(n instanceof app.PackageTreeNode){packageNode=n;break;}
    }
    if(!workflow||packageNode!==source.packageNode)fail('Prepared package/workflow identity changed');
    const crumbs=[...document.querySelectorAll('[data-tid^='+JSON.stringify(ref.prefix+';cnrNaviMode;b.s_')+']')].map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent.trim()}));
    const samePath=JSON.stringify(crumbs)===JSON.stringify(ref.navigation_path);
    if(mode==='replay'){
      if(existing?.phase!=='verified'||existing.nodeTargetWorkflowNode!==workflow||JSON.stringify(existing.crumbs)!==JSON.stringify(crumbs))fail('Navigation receipt is no longer current');
      return existing.navigationResult;
    }
    if(mode==='settle'||mode==='return_dispatch'){
      if(!existing?.navigationStarted)fail('Navigation receipt missing');
      if(workflow===source.nodeTargetWorkflowNode){
        if(Date.now()>=deadline)fail('DEADLINE');
        return {pending:true};
      }
      const direction=options.graphNavigation.direction;
      if(direction==='enter'&&!ancestors.includes(source.nodeTargetWorkflowNode)
        ||direction==='leave'&&workflow!==source.navigationParentWorkflow)fail('Navigation reached a foreign workflow');
      if(direction==='enter'&&!ancestors.some(n=>n.FGuid===existing.navigationOwnerGuid&&n.FModelNode===existing.navigationOwnerData))fail('Navigation entered a different submodel');
      if(direction==='enter'&&source.navigationParentWorkflow===workflow)fail('Navigation direction changed');
      // Leave may select the composite's node card. Finish at the attested
      // parent scenario before binding a new workflow ref to its breadcrumbs.
      const parent=source.navigationParentReceipt?.crumbs;
      if(direction==='leave'&&parent?.length&&JSON.stringify(crumbs)!==JSON.stringify(parent)){
        const owner=ancestors.find(n=>n.FGuid===source.navigationOwnerGuid&&n.FModelNode===source.navigationOwnerData),targets=exact(parent.at(-1).tid);
        if(crumbs.length!==parent.length+1||!parent.every((c,i)=>c.tid===crumbs[i].tid&&c.label===crumbs[i].label)
          ||!owner||owner.ParentNode!==workflow||targets.length!==1||!visible(targets[0])||targets[0].querySelectorAll('.maptree-icon-workflow').length!==1)fail('Parent workflow return binding changed');
        if(mode==='return_dispatch'){if(existing.navigationReturnStarted)fail('Parent workflow return already dispatched');existing.navigationReturnStarted=true;}
        return {pending:true,...(!existing.navigationReturnStarted||mode==='return_dispatch'?{return_tid:parent.at(-1).tid}:{})};
      }
      if(mode==='return_dispatch')fail('Parent workflow return changed before gesture');
      if(!crumbs.length||crumbs.length>32||samePath)fail('Navigation breadcrumbs did not change or exceeded the bound');
      // Invalidate every receipt for the departed scope, including an earlier
      // prepare of that same workflow. Returning always receives a fresh ID.
      for(const r of p.receipts.values())if(r!==existing&&r.workflowId===source.workflowId)r.phase='superseded';
      existing.phase='verified';existing.workflowId=p.id+'-'+(p.sequence=(p.sequence??0)+1);
      existing.tab=source.tab;existing.packageNode=packageNode;existing.crumbs=crumbs;existing.nodeTargetWorkflowNode=workflow;
      existing.stepSession=source.stepSession;
      existing.navigationParentWorkflow=direction==='enter'?source.nodeTargetWorkflowNode:source.navigationParentReceipt?.navigationParentWorkflow;
      existing.navigationParentReceipt=direction==='enter'?source:source.navigationParentReceipt?.navigationParentReceipt;
      const path=typeof packageNode.PackageFileName==='string'&&packageNode.PackageFileName?'/'+packageNode.PackageFileName.replaceAll('\\','/').replace(/^\/+/, ''):null;
      existing.navigationResult={document_id:p.id,loginom_account:app.Application.FInstance.FMainForm.FMapTree?.FServerConnection?.UserName??null,
        workflow_ref:{workflow_id:existing.workflowId,tab_tid:ref.tab_tid,prefix:ref.prefix,navigation_path:crumbs},
        package_ref:{path,name:packageNode.PackageName??null,persisted:path!==null,
        ...(typeof packageNode.ReadOnly==='boolean'?{read_only:packageNode.ReadOnly}:{})},target_verified:true,ownership_verified:false,preserved_workflows:[]};
      return existing.navigationResult;
    }
    if(source.phase!=='verified'||!samePath||source.nodeTargetWorkflowNode&&source.nodeTargetWorkflowNode!==workflow)fail('Prepared workflow navigation changed');
    const direction=options.graphNavigation.direction,nodes=model.FDiagram.FNodes?.FCollection;
    if(!Array.isArray(nodes)||nodes.length>200)fail('Graph node bound exceeded');
    let controlTid,owner=null,nativeControl=null;
    if(direction==='enter'){
      const matches=nodes.filter(n=>n.FGuid===options.graphNavigation.node_ref.node_id);owner=matches[0];
      const body=owner&&graph.view.getState(owner.FCell)?.shape?.node,tid=body?.getAttribute('data-tid');
      if(matches.length!==1||owner.FIconCls!=='bg-vendor-icon-modelgeneric'||!tid||!roots[0].contains(body))fail('Submodel node identity changed');
      controlTid=tid+';GenericEnterLabel;Label';
      nativeControl=owner.FEnterLabel;
      if(nativeControl?.parent!==owner||nativeControl.FCell?.parent!==owner.FCell)fail('Submodel entry label owner changed');
      if(mode==='lookup')return {exists:false};
      if(mode==='selection'){
        const entry=exact(controlTid),rendered=graph.view.getState(nativeControl.FCell)?.text?.node;
        if(entry.length===1&&entry[0]===rendered&&visible(entry[0]))return {};
        // Live fresh Supernodes have no rendered entry until selected. Bind
        // the native selection overlay, never an arbitrary covering element.
        if(entry.length||nativeControl.FCell.visible!==false||rendered)fail('Graph navigation control unavailable');
        const selection=owner.FControls,element=selection&&graph.view.getState(selection.FCell)?.shape?.node;
        const selectionTid=tid+';NodesControls',matches=exact(selectionTid);
        if(selection?.parent!==owner||selection.FCell?.parent!==owner.FCell||matches.length!==1
          ||matches[0]!==element||!roots[0].contains(element)||!visible(element))fail('Submodel selection control unavailable');
        return {control_tid:selectionTid};
      }
    }else{
      if(!source.navigationParentWorkflow)fail('Prepared graph has no bound parent');
      controlTid=ref.prefix+';Graph;LeaveSubmodelLabel;Label';
    }
    const controls=exact(controlTid);
    if(controls.length!==1||!visible(controls[0]))fail('Graph navigation control unavailable');
    if(direction==='enter'&&graph.view.getState(nativeControl.FCell)?.text?.node!==controls[0])fail('Submodel entry label DOM changed');
    if(Date.now()>=deadline)fail('DEADLINE');
    if(mode==='reserve'){
      // A reserved receipt never reached dispatch, so the same request may
      // reserve again. dispatch stays the single gate before any gesture.
      if(existing&&existing.phase!=='reserved')fail('OPERATION_CONFLICT');
      source.nodeTargetWorkflowNode=workflow;
      p.receipts.set(options.operationId,{request,phase:'reserved',navigationSource:source,navigationOwner:owner,navigationOwnerGuid:owner?.FGuid,navigationOwnerData:owner?.data,navigationControl:nativeControl??controls[0],navigationGraph:graph});
    }
    if(mode==='dispatch'){
      // Hover redraws GenericEnterLabel's DOM. The unchanged native label and
      // its freshly bound rendered text remain the authority after trial.
      if(existing?.phase!=='reserved'||existing.navigationOwner!==owner||existing.navigationControl!==(nativeControl??controls[0])||existing.navigationGraph!==graph)fail('Navigation owner changed before gesture');
      existing.navigationStarted=true;existing.phase='effect_possible';
    }
    return {control_tid:controlTid,exists:false};
  },{options,mode,deadline});
  const result=(status,reason,extra={})=>({status,reason,phase:'graph_navigation',target:{profile_id:options.profileId,loginom_build:options.expectedBuild,platform:options.platform,browser:'chromium'},
    authenticated:true,created_draft:false,effect_possible:effectPossible,operation_id:options.operationId,session_id:options.sessionId,trace,...extra});
  try{
    remaining();const old=await inspect('lookup');effectPossible=old.effect_possible===true;
    if(old.exists&&old.phase==='verified')return result('READY',null,{...await inspect('replay'),replayed:true});
    // A retry only observes the original gesture under this call's deadline.
    if(!old.exists||old.phase==='reserved'&&!options.recoverOnly){
      if(options.recoverOnly)throw Error('RECEIPT_LOST');
      if(options.graphNavigation.direction==='enter'){
        const selection=await inspect('selection');
        if(selection.control_tid){
          const control=page.locator('[data-tid='+JSON.stringify(selection.control_tid)+']');
          await control.click({trial:true,timeout:remaining()});remaining();
          const fresh=await inspect('selection');
          if(fresh.control_tid){
            if(fresh.control_tid!==selection.control_tid)throw Error('Submodel selection changed before gesture');
            await control.click({timeout:remaining()});remaining();
            trace.push({event:'graph_navigation_owner_selected',control_tid:selection.control_tid});
          }
        }
      }
      const before=await inspect('reserve');trace.push({event:'graph_navigation_prepared',direction:options.graphNavigation.direction,control_tid:before.control_tid});
      const control=page.locator('[data-tid='+JSON.stringify(before.control_tid)+']');
      await control.click({trial:true,timeout:remaining()});remaining();
      try{await inspect('dispatch');}
      catch(error){
        effectPossible=true;
        try{effectPossible=(await inspect('lookup')).effect_possible===true;}catch{}
        throw error;
      }
      effectPossible=true;await control.click({timeout:remaining()});
      trace.push({event:'graph_navigation_clicked',control_tid:before.control_tid});
    }else if(old.phase==='reserved')throw Error('Navigation was reserved; no gesture is replayed');
    while(remaining()){
      const state=await inspect('settle');
      if(!state.pending){trace.push({event:'graph_navigation_verified',workflow_ref:state.workflow_ref});return result('READY',null,state);}
      if(state.return_tid){
        if(options.recoverOnly)throw Error('Parent workflow return has not been dispatched');
        const control=page.locator('[data-tid='+JSON.stringify(state.return_tid)+']');await control.click({trial:true,timeout:remaining()});remaining();
        const fresh=await inspect('return_dispatch');if(fresh.return_tid!==state.return_tid)throw Error('Parent workflow return control changed');
        await control.click({timeout:remaining()});trace.push({event:'graph_navigation_parent_returned',control_tid:state.return_tid});
      }
      await page.waitForTimeout(Math.min(100,remaining()));
    }
  }catch(error){
    // Playwright prefixes errors thrown inside page.evaluate ("page.evaluate: Error: ...").
    if(/\bSESSION_RESTORE_UNRESOLVED\b/.test(String(error?.message??'')))return result('NOT_READY','NATIVE_MESSAGE_BOX_BLOCKED',{connection_restore:'restore_unresolved',
      message:'Loginom lost its server connection ("Восстановление сессии"). Another preparation on this Loginom page pressed "Восстановить" and its restore is still pending or reconnected to a different native session; '
        +(effectPossible?'the earlier navigation gesture of this operation may have taken effect in the lost session. ':'the runtime made no gesture for this navigation. ')
        +'Ask the user to reload the Loginom page, then call dock_prepare with a NEW operation_id. Do not dismiss the dialog.',
      next_step:{tool:'dock_prepare',new_operation_id_required:true,after:'loginom_page_reloaded'},verification_required:effectPossible});
    return result('NOT_READY',String(error.message).slice(0,500),{verification_required:effectPossible});
  }
}

function workspacePrepareOptions({ loginomUrl, compatibility, allowTestLogin = false, testLoginUser = null, platform = process.platform, sessionId = "standalone", operationId = "prepare", intent = "new_draft", packagePath = null, workflowRef = null, graphNavigation = null, timeoutMs = 120000, recoverOnly = false, refreshVerified = false, identityOnly = false, storageBinding = null, bindOpenOnly = false, recoveryAccount = null, saveOperationId = null, captureFailure = false, recoverInterruptedRead = false, copySourcePath = null }) {
  const url = new URL(loginomUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash
      || [...url.searchParams.keys()].some(key => /token|password|secret|auth|api.?key/i.test(key))) {
    throw new Error('Workspace preparation requires a credential-free Loginom URL');
  }
  if (allowTestLogin && (typeof testLoginUser !== 'string' || !testLoginUser.trim() || testLoginUser.length>200 || /[\x00-\x1f\x7f]/.test(testLoginUser))) throw new Error('Test login requires an explicit Loginom account');
  if (!['new_draft', 'open_package', 'existing_workflow'].includes(intent)) throw new Error('Unknown preparation intent');
  for (const value of [sessionId, operationId]) if (typeof value !== 'string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(value)) throw new Error('Invalid preparation identity');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new Error('Invalid preparation deadline');
  if (intent === 'open_package' && (typeof packagePath !== 'string' || !/^\/[^\\\x00-\x1f]+\.lgp$/i.test(packagePath)
      || packagePath.split('/').some(part => part === '..' || part === '.') || packagePath.includes('//'))) throw new Error('An exact absolute package path is required');
  if (intent !== 'open_package' && packagePath !== null) throw new Error('A new draft cannot specify a stored package');
  if (bindOpenOnly !== false && (bindOpenOnly !== true || intent !== 'open_package' || allowTestLogin || recoverOnly || identityOnly))
    throw new Error('Bind-only preparation requires an exact open_package binding without login or recovery');
  if(recoveryAccount!==null&&(typeof recoveryAccount!=='string'||!recoveryAccount.trim()
    ||intent!=='open_package'||allowTestLogin||identityOnly||bindOpenOnly))
    throw new Error('Reload requires an authenticated account and an exact saved package');
  if(saveOperationId!==null&&(!bindOpenOnly||typeof saveOperationId!=='string'||!/^[a-zA-Z0-9_.:-]{1,128}$/.test(saveOperationId)))
    throw new Error('Save rebinding requires a verified Save operation and bind-only preparation');
  if (intent === 'existing_workflow' || saveOperationId!==null) {
    if (!workflowRef || Object.keys(workflowRef).some(k=>!['document_id','tab_tid','prefix','navigation_path','workflow_id'].includes(k))
        || typeof workflowRef.workflow_id !== 'string' || !workflowRef.workflow_id || workflowRef.workflow_id.length>160
        || typeof workflowRef.document_id !== 'string' || !workflowRef.document_id || workflowRef.document_id.length>128
        || !/^MF;cntMain;cntWorkspace;Workspace;t\.br;tb(?:-\d+)?$/.test(workflowRef.tab_tid??'')
        || workflowRef.prefix !== 'MF;TF'+(workflowRef.tab_tid.match(/;tb(-\d+)?$/)?.[1]??'')
        || !Array.isArray(workflowRef.navigation_path) || !workflowRef.navigation_path.length || workflowRef.navigation_path.length>32
        || workflowRef.navigation_path.some(p=>!p || typeof p.tid!=='string' || p.tid.length>2048 || typeof p.label!=='string' || p.label.length>240)) throw new Error('An exact document-bound workflow reference is required');
  } else if (workflowRef !== null) throw new Error('Workflow reference requires existing_workflow intent');
  if(graphNavigation!==null){
    const n=graphNavigation,r=n?.node_ref;
    if(intent!=='existing_workflow'||identityOnly||bindOpenOnly||!n||!['enter','leave'].includes(n.direction)
      ||Object.keys(n).some(k=>!['direction','node_ref'].includes(k))
      ||n.direction==='leave'&&r!==undefined
      ||n.direction==='enter'&&(!r||Object.keys(r).some(k=>!['document_id','workflow_id','node_id'].includes(k))
        ||r.document_id!==workflowRef.document_id||r.workflow_id!==workflowRef.workflow_id||typeof r.node_id!=='string'||!r.node_id||r.node_id.length>160))throw Error('Graph navigation requires an exact scoped node ref for enter, or leave without a node ref');
  }
  if (!compatibility?.loginom_build) throw new Error('An exact Loginom build pin is required');
  const options = { url: url.href, origin: url.origin, pathname: url.pathname,
    sessionId, operationId, intent, packagePath, workflowRef, graphNavigation, timeoutMs, recoverOnly, refreshVerified, identityOnly, storageBinding, bindOpenOnly, recoveryAccount, saveOperationId, captureFailure, copySourcePath,
    expectedBuild: compatibility?.loginom_build ?? null, profileId: compatibility?.profile_id,
    recoverInterruptedRead: recoverInterruptedRead && intent === 'open_package' && !recoveryAccount && !identityOnly && !bindOpenOnly,
    platform: ({ darwin: 'macos', linux: 'linux', win32: 'windows' })[platform] ?? platform,
    allowTestLogin: allowTestLogin === true, testLoginUser: allowTestLogin ? testLoginUser : null };
  if (compatibility?.platform !== options.platform || compatibility?.browser !== 'chromium') {
    throw new Error('The pinned Loginom compatibility profile does not support this platform/browser');
  }
  return options;
}

export function makeWorkspacePrepareCode(input) {
  const options = workspacePrepareOptions(input);
  const implementation=options.graphNavigation?`(${navigatePreparedGraph.toString()})`
    :`((captureStep, observePackageSaves) => (${prepareWorkspace.toString()}))(${captureWorkspaceStep.toString()}, ${readPackageState.toString()})`;
  return `async (page) => ${implementation}(page, ${JSON.stringify(options)})`;
}

export function prepareSavedWorkspace(page, input) {
  return prepareWorkspace(page, workspacePrepareOptions({ ...input, intent: 'open_package' }));
}

// Capture only evidence from the exact browser action receipt. Values and DOM
// objects stay in the application page and never enter that receipt.
function retainedWindowEvidence(receipt,key) {
  const output=receipt?.output,node=output?.prepared_node_context;
  if(receipt?.action_key!=='ui.act'||receipt.cleanup_complete!==true||node?.verified!==true||node.locked===true
    ||!output.dom_epoch?.document||!output.active_tab_ref||!Array.isArray(output.ui?.dialogs)
    ||!Array.isArray(output.ui?.masks)||output.ui.truncated?.dialogs||output.ui.truncated?.masks)return;
  return {node,observed:{key,document:output.dom_epoch.document,tab:output.active_tab_ref,wizard:output.wizard?.root_ref,
    dialogs:output.ui.dialogs.map(d=>d.ref),modalMasks:output.ui.masks.filter(m=>m.kind==='modal_background').map(m=>m.ref),
    detail:output.observation_root?.ref}};
}

export function retainedDraftCaptureCode() {
  return `async (page,options,receipt,key)=>{
    const direction=receipt?.action_key==='node.input_port.open.internal'?'input'
      :receipt?.action_key==='node.output_port.open.internal'?'output':null;
    const evidence=direction?null:(${retainedWindowEvidence.toString()})(receipt,key);
    if(direction){
      if(receipt.status!=='SUCCEEDED'&&!(direction==='input'&&receipt.status==='AMBIGUOUS'))return;
    }else if(!evidence)return;
    const node=await (${readPreparedNodeContext.toString()})(page,options.binding);
    if(direction){
      if(node?.verified!==true||node.surface!=='wizard'||node[direction+'_port']?.opening_operation_id!==receipt.operation_id)return;
    }else if(JSON.stringify(node)!==JSON.stringify(evidence.node))return;
    await (${captureWorkspaceStep.toString()})(page,{...options,workflowRef:{...options.binding.workflow_ref,document_id:options.binding.document_id},
      captureDraft:true,continuation:direction?{node,observed:{key,dialogs:[],modalMasks:[],
        portOpening:{direction,id:receipt.operation_id}}}:evidence});
  }`;
}

export function makeWorkspaceStepCode({loginomUrl,build,sessionId,workflowRef,readGraph,types,inspectState=false,includeNativeLinks=false,snapshotDetails=false,continuation}) {
  const url=new URL(loginomUrl);
  const options={origin:url.origin,pathname:url.pathname,expectedBuild:build,sessionId,workflowRef,inspectState,includeNativeLinks,snapshotDetails};
  const icons=Object.values(types).map(({type,icon_class})=>({type,icon_class}));
  return `async page=>{
    const options=${JSON.stringify(options)};
    const capture=${captureWorkspaceStep.toString()},read=${readGraph.toString()};
    const continuation=${JSON.stringify(continuation)};
    let state=await capture(page,options);
    if(state.status!=='READY'&&continuation&&options.inspectState){
      const {binding,reference}=continuation;
      const entry=page[Symbol.for('loginom-dock.operation-receipts.v1')]?.get(reference.key);
      const receipt=entry?.outcome;
      const evidence=entry?.state==='completed'&&entry.signature===reference.signature&&receipt?.operation_id===reference.id
        &&(${retainedWindowEvidence.toString()})(receipt,reference.key);
      if(evidence){
        const readNode=${continuation?readPreparedNodeContext.toString():'undefined'};
        const sameNode=node=>JSON.stringify(node)===JSON.stringify(evidence.node);
        if(sameNode(await readNode(page,binding))){
          const window=await capture(page,{...options,continuation:evidence});
          if(window.reason==='RETAINED_DRAFT_CHANGED'||window.surface&&sameNode(await readNode(page,binding)))state=window;
        }
      }
    }
    if(state.status==='READY'&&!state.surface&&(state.refresh_ports||options.inspectState||options.snapshotDetails)){
      const graph=await read(page,{request:{document_id:state.document_id,workflow_ref:state.workflow_ref},
        types:${JSON.stringify(icons)},origin:options.origin,build:options.expectedBuild,step_rebaseline:!options.snapshotDetails,
        read_only:options.inspectState||options.snapshotDetails,include_native_links:options.includeNativeLinks,
        snapshot_details:options.snapshotDetails,
        window_blocker_selector:options.snapshotDetails?'.x-window,.bg-dialog,.x-message-box,[data-tid$=";WizrdMCF;btnClose"]':undefined});
      if(options.snapshotDetails&&graph)state.snapshot={...graph,name:state.package_ref.name,
        navigation_path:state.workflow_ref.navigation_path.map(crumb=>crumb.label)};
      if(options.inspectState)state.graph=graph;
    }
    return {status:'SUCCEEDED',phase:'observed',action_key:'workspace.step',action_revision:'1',
      effect_possible:false,error:null,trace:[],output:state};
  }`;
}

export function makeWorkspaceEditBindingCode({loginomUrl, sessionId, prepared, requireClean = false}) {
  const {origin, pathname} = new URL(loginomUrl);
  const {document_id, loginom_account, operation_id, workflow_ref, package_ref, target} = prepared;
  const options = {origin, pathname, sessionId, requireClean, documentId:document_id, account:loginom_account,
    operationId:operation_id, workflowId:workflow_ref.workflow_id, tabTid:workflow_ref.tab_tid,
    path:package_ref.path, build:target.loginom_build};
  return `async page=>({status:'SUCCEEDED',phase:'observed',action_key:'workspace.edit_binding',action_revision:'1',
    effect_possible:false,error:null,trace:[],output:await page.evaluate(${readWorkspaceEditBinding.toString()},${JSON.stringify(options)})})`;
}

async function readWorkspaceEditBinding({origin, pathname, sessionId, requireClean, documentId, account, operationId, workflowId, tabTid, path, build}) {
  const snapshot = () => {
    const state = globalThis.__loginomDockPreparationV1, app = globalThis.bg?.app;
    const main = app?.Application?.FInstance?.FMainForm, connection = main?.FMapTree?.FServerConnection;
    const session = connection?.Session;
    if(location.origin!==origin || location.pathname!==pathname || app?.Version!==build
        || state?.document!==document || state.id!==documentId || main?.FReconnecting===true
        || connection?.Connected!==true || connection.UserName!==account || !session) return;
    const tabs = document.querySelectorAll('[data-tid='+JSON.stringify(tabTid)+']');
    if(tabs.length!==1) return;
    const tab = tabs[0], workspace = main.Items?.Workspace, active = workspace?.getActiveTab?.();
    const card = active?.tab?.el?.dom===tab ? active : workspace?.items?.items?.find(card=>card.tab?.el?.dom===tab);
    let node = card?.Controller?.Node?.data?.node;
    for(let depth=0; node && !(node instanceof app.PackageTreeNode) && depth<32; depth++) node=node.ParentNode;
    if(!(node instanceof app.PackageTreeNode) || !node.Package || node.ReadOnly===true
        || typeof node.PackageFileName!=='string' || '/'+node.PackageFileName.replaceAll('\\','/').replace(/^\/+/, '')!==path) return;
    const matches = receipt => receipt?.phase==='verified' && receipt.workflowId===workflowId
      && receipt.tab===tab && receipt.packageNode===node && JSON.parse(receipt.request).session===sessionId
      && (receipt.stepSession?.connection ?? receipt.openConnection)===connection
      && (receipt.stepSession?.nativeSession ?? receipt.openServerSession)===session
      && (receipt.stepSession ? receipt.stepSession.remote : receipt.openRemoteSession)===connection.FRemoteSession
      && (receipt.stepSession ? receipt.stepSession.local : receipt.openLocalSession)===connection.FSession;
    if(![...state.receipts.values()].some(matches)) return;
    const proxy = node.Package, bindings = state.editBindings ??= new WeakMap();
    let binding = bindings.get(tab);
    if(!binding || binding.node!==node || binding.proxy!==proxy || binding.session!==session || binding.connection!==connection
        || binding.remote!==connection.FRemoteSession || binding.local!==connection.FSession) {
      state.editSequence=(state.editSequence??0)+1;
      binding = {id:state.editSequence,node,proxy,session,connection,remote:connection.FRemoteSession,local:connection.FSession};
      bindings.set(tab,binding);
    }
    const opening = state.receipts.get(operationId);
    return {binding, fresh:matches(opening) && opening.freshOpenProxy===proxy};
  };
  const observed = snapshot();
  if(!observed) return null;
  const {binding, fresh} = observed;
  if(requireClean && (await binding.session.IsPackageModified(binding.proxy)!==false || snapshot()?.binding!==binding)) return null;
  return {id:binding.id, fresh};
}

export function parseWorkspacePreparation(response, onNativeStepOwner) {
  if (response?.isError) throw new Error('Loginom workspace preparation failed');
  for (const block of response?.content ?? []) {
    if (block.type !== 'text') continue;
    const match = block.text.match(/^### Result\n([\s\S]*?)(?:\n### |$)/);
    let value;
    try { value = JSON.parse(match?.[1] ?? block.text); } catch { continue; }
    if (!['READY', 'BOUND', 'LOGIN_REQUIRED', 'INCOMPATIBLE', 'NOT_READY'].includes(value?.status)
        || (value.target !== null && typeof value.target?.loginom_build !== 'string')
        || typeof value.authenticated !== 'boolean' || typeof value.created_draft !== 'boolean') continue;
    if (value.status === 'READY' && (!value.authenticated || !value.target?.loginom_build || !value.document_id
        || value.target_verified !== true || !value.workflow_ref?.tab_tid || !value.workflow_ref?.prefix || !value.workflow_ref?.workflow_id
        || !Array.isArray(value.workflow_ref?.navigation_path) || !value.package_ref)) continue;
    if(value.status==='BOUND'&&(!value.authenticated||!value.document_id||!value.loginom_account||value.target_verified!==true))continue;
    if(value.status==='READY'&&value.native_step_owner===true)onNativeStepOwner?.(value.document_id);
    delete value.native_step_owner;
    return value;
  }
  throw new Error('Workspace preparation returned no verified state; repeat the same preparation operation to reconcile its receipt');
}

export function requirePreparedWorkspace(metadata) {
  if (!metadata.skillRevision || metadata.workspaceReady !== true || !metadata.targetIdentity?.loginom_build) {
    throw new Error('NOT_READY: call dock_prepare and complete Loginom workspace preparation first');
  }
}

// Called inside the same browser gate as actions. Readiness is not published to
// another action until evidence and the session manifest have both been saved.
export async function prepareWorkspaceSession({ metadata, assertAllowed, prepare, assertTarget, record, save, request = null, signal, redactor }) {
  assertAllowed();
  if (metadata.workspaceReady === true && !request) {
    throw new Error('Workspace is already prepared. Use dock_workspace_observe for the current UI and dock_action_describe to reread input_artifacts. Preparation has not changed the workspace.');
  }
  let afterRefusedNavigation = false;
  const identity = request ? JSON.stringify(request) : null;
  const wasReady=metadata.workspaceReady===true;
  let previous = metadata.workspacePreparation;
  const held = previous && JSON.parse(previous.identity ?? 'null');
  if (previous && previous.identity !== identity && (!request || !isDeepStrictEqual(held, JSON.parse(identity)))) {
    // A verified no-effect refusal permits a new explicit package; a proven
    // missing package also permits a new draft. Uncertain attempts keep their ID.
    const missingWithoutEffect = previous.state?.reason === 'PACKAGE_OPEN_REJECTED'
      && previous.state.package_absence_verified === true
      && held?.intent === 'open_package'
      && previous.state.package_path === held.package_path;
    // A pressed restore click is not a package gesture, but its operation
    // stays unresolved until that same operation reconciles it.
    const restorePressed = ['attempted', 'awaiting_original_attempt', 'gesture_unconfirmed'].includes(previous.state?.connection_restore);
    const replaceRefusal = previous.effect_possible === false && !restorePressed
      && previous.state?.status === 'NOT_READY' && (previous.state.reason === 'WORKFLOW_LOST' || missingWithoutEffect || request?.intent === 'open_package')
      && previous.state.effect_possible === false && previous.state.created_draft === false
      && previous.state.authenticated === true;
    // The page proved that Loginom replaced the native session this attempt
    // started on; that operation can never be reconciled, so a NEW ID may start.
    // A refusal behind another operation's unresolved restore made no gesture
    // and likewise needs a reloaded page and a NEW ID.
    const sessionReplaced = previous.state?.status === 'NOT_READY' && previous.state.reason === 'NATIVE_MESSAGE_BOX_BLOCKED'
      && previous.state.authenticated === true && (previous.state.connection_restore === 'session_replaced'
        || previous.state.connection_restore === 'restore_unresolved' && previous.state.effect_possible === false
          && previous.state.created_draft === false && previous.effect_possible === false);
    // A Submodel navigation refused before any gesture left the page on its
    // prepared workflow (LAB-2054). A NEW ID may prepare the same document.
    const navigationExit = previous.effect_possible === false && !restorePressed
      && previous.state?.status === 'NOT_READY' && previous.state.phase === 'graph_navigation'
      && previous.state.effect_possible === false && previous.state.created_draft === false
      && previous.state.authenticated === true && previous.state.verification_required === false
      && Array.isArray(previous.state.trace) && previous.state.trace.length === 0
      && held?.intent === 'existing_workflow' && !!held.graph_navigation && typeof held.workflow_ref?.document_id === 'string';
    const refusedNavigation = navigationExit && request?.intent === 'existing_workflow'
      && request.workflow_ref?.document_id === held.workflow_ref.document_id;
    if (previous.operation_id === request?.operation_id
        || !replaceRefusal && !sessionReplaced && !refusedNavigation && (metadata.workspaceReady !== true || previous.state?.status !== 'READY')) {
      throw new Error('Preparation operation conflict: reconcile the existing request first. ' + (navigationExit
        ? 'The held operation_id ' + previous.operation_id + ' was a Submodel navigation refused before any gesture; call dock_prepare with a NEW operation_id, '
          + 'intent existing_workflow and the workflow_ref of the same document it was given, without graph_navigation.'
        : 'Repeat dock_prepare with operation_id ' + previous.operation_id + ' and exactly its original parameters.'));
    }
    afterRefusedNavigation = refusedNavigation && !replaceRefusal && !sessionReplaced
      && !(metadata.workspaceReady === true && previous.state?.status === 'READY');
    previous = null;
  }
  // The earlier verified receipt remains a refresh anchor after a read-only
  // refusal or a lost reply. The browser still verifies it or reconciles its
  // recorded activation before accepting the new state.
  const refreshVerified=previous?.refreshVerified===true||wasReady&&previous?.state?.status==='READY';
  metadata.workspaceReady = false;
  try {
    if (request) {
      metadata.workspacePreparation = { identity: previous?.identity ?? identity, operation_id: request.operation_id, attempted: true,
        effect_possible: true, ...(refreshVerified?{refreshVerified:true}:{}) };
      await save();
    }
    // Browser receipts keep the original serialized request. Send the original
    // key order on replay so those receipts can still bind the exact operation.
    const {preparation_error, ...state} = await prepare({ recoverOnly: previous?.effect_possible === true, refreshVerified,
      request: request && previous ? held : request });
    if (request) metadata.workspacePreparation = { ...metadata.workspacePreparation, effect_possible: state.effect_possible, state };
    // The refused navigation's owned-draft cleanup carries to its exit (LAB-2054).
    if (request && afterRefusedNavigation) metadata.workspacePreparation.after_refused_navigation = true;
    if (signal?.aborted) {
      state.status = 'NOT_READY'; state.reason = 'CANCELLED';
      state.verification_required = state.effect_possible;
    }
    if (state.status === 'READY') {
      assertTarget(state.target);
      metadata.targetIdentity = state.target;
      metadata.workflowRef = state.workflow_ref;
    } else {
      metadata.targetIdentity = null;
      metadata.workflowRef = null;
    }
    await record({ event: 'workspace_prepared', state,
      ...(preparation_error ? {preparation_error:redactPreparationError(preparation_error, redactor)} : {}) });
    metadata.workspaceReady = state.status === 'READY';
    await save();
    return state;
  } catch (error) {
    metadata.workspaceReady = false;
    metadata.targetIdentity = null;
    metadata.workflowRef = null;
    throw error;
  }
}

export const workspaceObserveTool = {
  name: 'dock_workspace_observe',
  description: 'Read a compact page of the prepared Loginom workspace. Before preparation, scope bootstrap reads only application/build/login/blocker state without navigation, login, draft creation or capture activation. For an active wizard, prefer scope wizard: it discovers and reads the unique current wizard in one request, preserving global blockers and context. If no unique wizard is observed it returns roots with an explicit selection trace, without guessing. Modal dialogs and dropdown portals still require their own observed root. Otherwise choose all (default), palette, graph or dialogs. wizard.grouping.available_fields lists bounded selectable input fields even before any keys or measures are chosen; only delivered ui.elements with grouping_field.role=available authorize selection. The observed move buttons assign the selected field to Group or Measures. Empty summary rows may reuse a field tid and are never actionable. This metadata does not prove complete source schema or applied settings. wizard metadata reports the visible title, recognized current stage and lifecycle button states; input_mapping may be a normal step before a node-specific page. In verified Loginom 7.4.2, the Calculator node wizard goes from calculator directly to done; its input and output mappings are separate port configuration wizards opened from the observed graph port context menu. Do not infer that Next opens input_mapping or output_mapping. Verify the actual visible stage; node expressions and port mappings require separate finish/reopen readback. wizard.import_source reports observed text import source_path, connection, encoding, rows_to_skip and first_line_as_title; it does not prove source bytes or applied settings. wizard.import_column_editor binds an open type/data_kind editor to its selected column. To open its choices, click the delivered picker_ref once; input_ref is the value field and clicking it does not open the list. Observe the resulting boundlist, using scope roots if it floats outside the wizard. select_wizard_option may be offered for delivered options and verifies the closed editor plus settled type and data_kind. Changing type can also change data_kind. wizard.settings exposes bounded draft values for observed text import format fields, preserving whitespace and the literal null marker; missing or ambiguous fields remain unobserved/ambiguous. wizard.import_columns reports up to eight rendered import column definitions with name, label, type, data_kind, used and cell_refs, bound by native column index; missing or ambiguous cells remain unobserved_or_ambiguous. definition_coverage can report complete_configured_columns only when all bounded native headers/cells fit visibly between unique first/last headers with contiguous indexes and no open editor or horizontal overflow. It covers the configured fields in that wizard, not source-file schema or execution results; otherwise it reports partial. complete and settings_applied remain false. For a newly configured import, the observed Определить типы данных control recalculates types and data kinds; use it after format setup and before manual type corrections, then obtain fresh settled column and result-preview observations. It replaces existing type/kind choices, so preserve deliberate existing choices when editing an established import. The preview can retain old conversions before that recalculation. Check the resulting definitions before configuring downstream expressions. These metadata refs do not grant undelivered actions. Writable field records may offer set_wizard_field with exact draft readback. It does not prove node ownership, applied settings or execution. Graph controls may include graph_node with node_label and part body/label/settings, bound to the current visible node. graph_identity binds their observed native_prefix to the unique diagram container of the active workflow; the native prefix can differ after Loginom reuses a tab. Read the whole observed cmpDiagram region to establish this binding. Roots discovery and a smaller descendant read leave graph_identity unobserved and do not issue graph actions. Prefer the body for node selection: a label click alone does not prove selection. If settings is not observed, click the delivered body ref once, observe again, then use open_wizard on the delivered settings ref when offered. It confirms the original tab, workflow breadcrumb path and node label after one click, recorded as wizard_open_verified; a confirmation dialog or wrong node remains unconfirmed. Otherwise inspect the missing navigation context before using the E2E settings click. wizard.owner_context alone has opening_verified=false and does not replace that action receipt. On the done page, completion reports the displayed label and label mode; finish_wizard is offered only when these are ready. It clicks Done once and confirms the expected graph node and workflow. wizard_finish_graph_verified requires reopening and settings readback; it does not prove package save. Anonymous Graph;Vertex records are SVG geometry, not named node selectors. These metadata do not grant undelivered refs or prove selection; double-click is not the settings contract. Optionally supply root_ref plus its observation_id to limit detailed UI elements/cells to an already delivered element and its descendants. Detailed traversal is limited to the root; global context and blockers use fixed native queries. Graph completeness is not established by a root read. Use scope roots to discover regions in an oversized document without detailed traversal. If a new broad read exceeds the scan budget, the response instead delivers roots (page.scope and observation_kind are roots, with observation_scope_fallback in the trace). This is region discovery, not a graph or dialog completeness claim: read a delivered region with root_ref and observation_id before acting. Cursor and explicit-root reads never silently change their scope. With scope roots, optional storage_name finds rendered file-storage name candidates using a fixed native query, without walking the table. Missing candidates do not prove file absence; formatted IDs may collide, so read and verify the actual candidate before acting. Region refs have no gestures: first read one using root_ref and observation_id, then act on its delivered controls. Discovery is not proof that blockers are absent. Continue with cursor=page.next_cursor alone; pages share observation_id and revision. If the workspace changes, start a new observation. Only delivered UI refs can be used. visible means rendered, not necessarily reachable: prefer interaction.state=point_observed for gestures. outside_viewport and point_not_observed indicate that no interaction point was seen; read other pages to find a reachable target, especially after scroll. Truncation and full_dom_complete=false mean this is not proof of the whole workspace. Recognized Preview/Table cells expose data_cell view/field/row identity, bounded untrimmed display_text and observed null_marker_present; data_column records expose declared UI types. Missing/ambiguous headers suppress cell text. These describe rendered data only: they do not establish execution identity, full row coverage or numeric precision. Calculator editor records distinguish bounded rendered_lines from document.text: full_text_verified=true requires a complete read of the bound CodeMirror document; rendered_lines alone never establish it. selected_expression identifies the selected field. Only a writable expression-mode document offers replace_expression; generic editor gestures remain unavailable. Neither document text nor syntax_validity=unverified proves syntax validity or saved settings. interaction.covering identifies up to three layers found over a point_not_observed target, using only tag/test identity/role (sensitive layers are redacted). These are diagnostic identities, not actionable refs: inspect the current UI or discover regions to resolve the covering layer before retrying. Read-only.',
  inputSchema: { type: 'object', properties: {
    scope: { type: 'string', enum: ['bootstrap', 'all', 'palette', 'graph', 'dialogs', 'roots', 'wizard'] },
    cursor: { type: 'string', minLength: 1, maxLength: 128 },
    storage_name: {type:'string',minLength:1,maxLength:200},
    root_ref: {type:'string',minLength:1,maxLength:128},
    observation_id: {type:'string',minLength:1,maxLength:128},
  }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};

function bootstrapWorkspace(page, expected) {
  return (async () => {
    if (page.isClosed?.()) throw new Error('Bootstrap page is closed');
    const url = page.url();
    if (typeof url !== 'string' || !url) throw new Error('Bootstrap page URL is unavailable');
    // URL belongs to the browser realm, not the unsafe VM executing this helper.
    const origin = url === 'about:blank' ? null : await page.evaluate(url => {
      try {
        const parsed = new URL(url);
        return ['http:', 'https:'].includes(parsed.protocol) ? parsed.origin : null;
      } catch { return null; }
    }, url);
    let output = { bootstrap: true, target_state: url === 'about:blank' ? 'not_open' : 'indeterminate', origin, authenticated: null,
      login_required: null, compatible_build: null, observation_only: true };
    if (origin === expected.origin) {
      output = await page.evaluate(({ expectedBuild, expectedOrigin }) => {
        if (location.origin !== expectedOrigin) return { bootstrap: true, target_state: 'indeterminate',
          origin: location.origin, authenticated: null, login_required: null, compatible_build: null, observation_only: true };
        const started = Date.now(), walker = document.createTreeWalker(document.documentElement, 1);
        let visited = 0, element, exhausted = false, avatar = false, login = false, dialogs = 0, masks = 0;
        const visible = element => {
          const box = element.getBoundingClientRect();
          if (!(box.width > 0 && box.height > 0)) return false;
          let depth = 0;
          for (let parent = element; parent; parent = parent.parentElement) {
            if (++depth > 64 || Date.now() - started > 75) return false;
            const style = getComputedStyle(parent);
            if (parent.hasAttribute('hidden') || style.display === 'none' || ['hidden','collapse'].includes(style.visibility) || style.opacity === '0') return false;
          }
          return true;
        };
        while (visited < 4000 && Date.now() - started <= 75) {
          element = walker.nextNode();
          if (!element) { exhausted = true; break; }
          visited++;
          const tid = element.getAttribute('data-tid');
          const isAvatar = tid === 'MF;cntMain;tlbMainToolbar;btnAvatar';
          const isLogin = tid === 'LoginForm;Login;edtUsername';
          const isDialog = element.matches('[role="dialog"],.x-window,.bg-dialog');
          const isMask = element.matches('.bg-mask-message,.x-mask-msg');
          if (!(isAvatar || isLogin || isDialog || isMask) || !visible(element)) continue;
          avatar ||= isAvatar; login ||= isLogin; dialogs += Number(isDialog); masks += Number(isMask);
        }
        const build = globalThis.bg?.app?.Version ?? null, compatible = build === expectedBuild;
        return { bootstrap: true, origin: location.origin, loginom_build: typeof build === 'string' ? build.slice(0,128) : null,
          target_state: !compatible ? 'incompatible_or_loading' : !exhausted ? 'indeterminate'
            : login && !avatar ? 'login_required' : dialogs || masks ? 'blocked' : avatar ? 'ready_for_prepare' : 'indeterminate',
          authenticated: avatar && !login ? true : login && !avatar ? false : null,
          login_required: login && !avatar ? true : avatar && !login ? false : null,
          compatible_build: compatible, blockers: { visible_dialogs: dialogs, visible_masks: masks },
          scan: { visited_elements: visited, complete: exhausted, max_elements: 4000, max_ms: 75 },
          observation_only: true };
      }, { expectedBuild: expected.build, expectedOrigin: expected.origin });
    }
    return { status: 'SUCCEEDED', action_key: 'workspace.observe', action_revision: '1', operation_id: null,
      phase: 'observed', effect_possible: false, cleanup_complete: true, error: null, trace: [], output };
  })();
}

export function makeWorkspaceBootstrapCode({ origin, build }) {
  if (typeof origin !== 'string' || new URL(origin).origin !== origin || typeof build !== 'string' || !build) throw new Error('Bootstrap requires a pinned origin and build');
  return `async (page) => (${bootstrapWorkspace.toString()})(page, ${JSON.stringify({ origin, build })})`;
}
