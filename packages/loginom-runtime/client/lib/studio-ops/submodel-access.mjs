import {isDeepStrictEqual} from 'node:util';
import {studioBrowserRuntime} from './shared-browser.mjs';

const id = {type:'string', pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const identity = {document_id:id, workflow_id:id, node_id:id};
const modifiers = {
  private:['mvPrivate','rdoPrivate',null],
  protected:['mvProtected','rdoPrivateEx','visibility_private_ex.svg'],
  internal:['mvInternal','rdoInternal','visibility_internal.svg'],
  public:['mvPublic','rdoPublic','visibility_public.svg'],
  published:['mvPublished','rdoPublished','visibility_published.svg'],
};
const modifier = {enum:Object.keys(modifiers)};
const wizards = {execute:'ExecNodeComponentWizard', reference:'ReferenceNodeComponentWizard'};
const wizardType = {enum:Object.keys(wizards)};
const kind = {enum:['read','visibility','list_targets',...Object.keys(wizards)]};
const target_path = {type:'array', minItems:1, maxItems:24, items:{type:'string',minLength:1,maxLength:240}};
const portCount = {type:'integer', minimum:0};
const shape = (properties, required=Object.keys(properties)) => ({type:'object', additionalProperties:false, properties, required});
const string = {type:'string'};
const nullable = schema=>({oneOf:[schema,{const:null}]});
const guid = {type:'string',pattern:'^\\{[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}\\}$'};
const accessFields = {modifier:nullable(modifier),name:string,name_editable:{type:'boolean'},guid:nullable(guid),
  visibility_icon:nullable(string),is_derived_instance:{type:'boolean'},supports_visibility:{type:'boolean'}};
const targets = {type:'array',maxItems:200,items:shape({
  path:{type:'array',minItems:1,items:string},text:string,selectable:{const:true},
})};
const {node_id,...scenarioIdentity} = identity;
const actionKey = 'scenario.submodel.access';
const allowsName = modifier=>modifier==='public' || modifier==='published';

export const submodelAccessOp = {
  tool:{
    name:'dock_submodel_access',
    description:'Read one node or the active canvas, change an access modifier, list visible wizard targets, or configure Execute Node / Reference Node. Use name only with public or published. For list_targets pass wizard=execute or reference and optional text_filter and description_filter. For execute or reference, give target_path as exact tree labels excluding the hidden root. Save and execution are separate operations.',
    inputSchema:shape({operation_id:id,...identity,kind,modifier,name:string,target_path,wizard:wizardType,
      text_filter:string,description_filter:string},['operation_id',...Object.keys(scenarioIdentity),'kind']),
    annotations:{readOnlyHint:false, destructiveHint:false, idempotentHint:true, openWorldHint:false},
  },
  action:{action_key:actionKey, revision:'1', capability:actionKey, timeout_ms:30_000,
    output_schema:shape({...identity,kind,...accessFields,target_path,ports:shape({inputs:portCount,outputs:portCount}),
      nodes:{type:'array',items:shape({node_id,label:string,...accessFields})},
      previous_modifier:modifier,previous_name:string,vendor_id:guid,wizard:wizardType,targets,
      package_saved:{const:false}},[...Object.keys(scenarioIdentity),'kind','package_saved'])},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,{studioWorkspace}) {
    const read=request.kind==='read';
    const visibility=request.kind==='visibility';
    const list=request.kind==='list_targets';
    if (visibility && request.name!==undefined && !allowsName(request.modifier))
      throw Error('ACCESS_NAME_NOT_ALLOWED_FOR_LOCAL_MODIFIER: name requires public or published.');
    const valid=read || list ? request.modifier===undefined && request.target_path===undefined && (read || request.node_id && request.wizard)
      : request.node_id && (visibility ? request.modifier && request.target_path===undefined
        : request.modifier===undefined && request.target_path?.every(label=>label.trim()===label && !/[\x00-\x1f]/.test(label)));
    if (!valid || !visibility && request.name!==undefined
      || !list && [request.wizard,request.text_filter,request.description_filter].some(value=>value!==undefined))
      throw Error('Use modifier for visibility, wizard for list_targets, or an exact target_path for execute or reference.');
    const {metadata,loginomUrl}=studioWorkspace;
    const source=metadata.workspacePreparation;
    const state=source?.state;
    if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==request.document_id
      || state.workflow_ref?.workflow_id!==request.workflow_id || metadata.workflowRef?.workflow_id!==request.workflow_id
      || (!read && state.package_ref?.read_only!==false) || !state.loginom_account)
      throw Error(read?'Use the active scenario and identities from dock_prepare.'
        :'Use the active writable scenario and identities from dock_prepare.');
    const {operation_id,...parameters}=request;
    const {origin,pathname}=new URL(loginomUrl);
    const checkpoint={sourceOperation:source.operation_id, sessionId:metadata.sessionId, account:state.loginom_account,
      origin, pathname, build:state.target.loginom_build, workflowRef:state.workflow_ref};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters,actionKey,modifiers,wizards}};
  },
  browserCode:task=>`(${runSubmodelAccess.toString()})(page,${JSON.stringify(task)},${accessStep.toString()},${studioBrowserRuntime.toString()})`,
  verifyCode(task) {
    return `async page=>${this.browserCode({...task,verifyOnly:true})}`;
  },
  validateReceipt({parameters},outcome) {
    if (outcome.status==='SUCCEEDED') {
      if (parameters.kind==='read') {
        const {document_id,workflow_id,node_id,kind,nodes,...fields}=outcome.output;
        if (!isDeepStrictEqual({document_id,workflow_id,node_id,kind},{node_id:undefined,...parameters})
          || (node_id===undefined ? !Array.isArray(nodes)
            : nodes!==undefined || !Object.keys(accessFields).every(key=>Object.hasOwn(fields,key))))
          throw Error('Submodel access receipt differs from the request');
        return;
      }
      const {package_saved,ports,vendor_id,...actual}=outcome.output;
      if (parameters.kind==='visibility') {
        const {name,name_editable,guid,visibility_icon,previous_modifier,previous_name,...matched}=actual;
        const {name:requestedName,...expected}=parameters;
        const keepsName=parameters.modifier==='published' || parameters.modifier==='public' && allowsName(previous_modifier);
        const wanted=requestedName??(keepsName?previous_name:'');
        if (isDeepStrictEqual(matched,expected) && ports===undefined && vendor_id===undefined && guid && previous_modifier
          && typeof previous_name==='string' && name_editable===allowsName(parameters.modifier)
          && visibility_icon===modifiers[parameters.modifier][2]
          && (parameters.modifier==='published' && !wanted ? Boolean(name) : name===wanted)) return;
      } else if (parameters.kind==='list_targets') {
        const {targets,...matched}=actual;
        const {text_filter,description_filter,...expected}=parameters;
        if (isDeepStrictEqual(matched,expected) && ports===undefined && vendor_id===undefined && Array.isArray(targets)) return;
      } else if (isDeepStrictEqual(actual,parameters) && ports && (parameters.kind==='execute'
        || vendor_id===undefined && ports.inputs===0)) return;
      throw Error('Submodel access receipt differs from the request');
    }
  },
  uncertainCode:'SUBMODEL_ACCESS_UNCONFIRMED',
  inspectInstruction:'Inspect the operation, observe the original scenario tab and use accept_observed_state to verify the result.',
};

// Internal entry for node.apply. Bind its scoped request to the same verified
// preparation and the same Studio session used by the existing wizard.
export function makeScopedExecNodeSetupCode(binding,{base_ref,origin,build,operation_id,deadline}) {
  const request={binding,base_ref,origin,build,operation_id,deadline,actionKey,modifiers,wizards};
  return `async page=>{
    const task=await page.evaluate(${scopedExecNodeTask.toString()},${JSON.stringify(request)});
    return (${runSubmodelAccess.toString()})(page,task,${accessStep.toString()},${studioBrowserRuntime.toString()});
  }`;
}

function scopedExecNodeTask(task) {
  const {binding,base_ref,operation_id}=task, prep=globalThis.__loginomDockPreparationV1;
  const records=[...(prep?.receipts??[])].filter(([,r])=>r.phase==='verified'&&r.workflowId===binding.workflow_ref.workflow_id);
  const [sourceOperation,source]=records.find(([,r])=>r.nodeTargetWorkflowNode)??[];
  if(location.origin!==task.origin||prep?.document!==document||prep.id!==binding.document_id||!source?.stepSession
    ||records.some(([,r])=>r.tab!==source.tab||r.packageNode!==source.packageNode)
    ||base_ref.document_id!==binding.document_id||base_ref.workflow_id!==binding.workflow_ref.workflow_id)
    throw Error('ExecNode: prepared local workflow required');
  return {...task,sourceOperation,operationId:operation_id,sessionId:JSON.parse(source.request).session,
    account:source.stepSession.account,pathname:location.pathname,workflowRef:binding.workflow_ref,
    parameters:{...binding.node,kind:'execute',base_ref}};
}

async function runSubmodelAccess(page,task,accessStep,studioBrowserRuntime) {
  const {kind,text_filter,description_filter,...parameters}=task.parameters;
  let opened=kind!=='read' && task.verifyOnly, changed=false, ports, stage, pickReason, refusal, observed;
  const visibility=kind==='visibility';
  const inspect=(step,deadline=task.deadline)=>{
    stage=step;
    return page.evaluate(`(${accessStep.toString()})(${JSON.stringify({task,step,deadline})},${studioBrowserRuntime.toString()})`);
  };
  const preflightDeadline=task.deadline-2000;
  const timeoutMessage='Studio did not confirm the requested state or cleanup in time.';
  const wait=async (step,deadline=task.deadline)=>{
    while (Date.now()<deadline) {
      const result=await inspect(step,deadline);
      if (result?.pending) pickReason=result.pending;
      else if (result) return result;
      await page.waitForTimeout(80);
    }
    throw Error(timeoutMessage);
  };
  const receipt=(status,error=null,cleanupComplete=status!=='AMBIGUOUS')=>({
    status, action_key:task.actionKey, action_revision:'1', operation_id:task.operationId,
    phase:status==='SUCCEEDED'?'verified':opened?'verification':'preconditions',
    effect_possible:status==='AMBIGUOUS' || status==='SUCCEEDED' && changed,
    cleanup_complete:cleanupComplete, error, trace:[],
    output:status==='SUCCEEDED'?{...parameters,kind,...observed,...(ports?{ports}:{}),package_saved:false}:{},
  });
  try {
    if (kind==='read') {
      const read=await inspect('read');
      if (read.error) return receipt('NOT_APPLIED',read.error);
      observed=read;
      return receipt('SUCCEEDED');
    }
    if (!task.verifyOnly) {
      const start=await inspect('start');
      if (start.error) return receipt('NOT_APPLIED',start.error);
      if (start.noChange) {
        observed=(await wait('proof')).observed;
        return receipt('SUCCEEDED');
      }
      let point;
      try {
        point=await wait('point',preflightDeadline);
      } catch (error) {
        try {
          await wait('restore');
        } catch (restoreError) {
          return receipt('AMBIGUOUS',{code:'SUBMODEL_ACCESS_UNCONFIRMED',message:String(restoreError.message).slice(0,240)});
        }
        return receipt('NOT_APPLIED',{code:'SUBMODEL_ACCESS_PREFLIGHT',message:String(error.message).slice(0,240)});
      }
      opened=true;
      stage='menu';
      await page.mouse.click(point.x,point.y,{button:'right'});
      const menu=await wait('menu',preflightDeadline);
      refusal=menu.error;
      if (refusal) throw Error('Studio refused to open the node setup.');
      if (visibility) {
        const applied=await wait('visibility',preflightDeadline);
        refusal=applied.error??(await wait('visibility_result',preflightDeadline)).error;
      } else {
        const picked=await wait('pick',preflightDeadline);
        refusal=picked.error;
        if (!refusal && kind==='list_targets') await wait('dismiss',preflightDeadline);
        if (!refusal && kind!=='list_targets') {
          const advance=await wait('apply',preflightDeadline);
          if (advance?.error) refusal=advance.error;
          else if (advance.next) refusal=(await wait('done',preflightDeadline)).error;
        }
      }
      if (refusal) throw Error('Studio refused the requested change.');
    } else {
      await wait('dismiss');
    }
    await wait('restore',visibility?task.deadline-1000:task.deadline);
    if (await inspect('declined')) {
      opened=false;
      return receipt('NOT_APPLIED',{code:'SUBMODEL_ACCESS_PREFLIGHT',message:'The node setup dialog was closed without changes.'});
    }
    const proof=await wait('proof');
    changed=proof.changed;
    ports=proof.ports;
    observed=proof.observed;
    return receipt('SUCCEEDED');
  } catch (error) {
    const failedStep=stage;
    const timedOut=error?.message===timeoutMessage;
    const pickTag=timedOut?pickReason??'pick_wizard_missing':
      String(error?.message??'').match(/\[(pick_(?:session_binding|workflow_binding|unexpected_dialog|wizard_root|wizard_owner|wizard_replaced|wizard_binding|tree_filtered|target_changed|control_unavailable))\]/)?.[1]
      ?? 'pick_native_read_failed';
    const message=refusal?.message??((timedOut?timeoutMessage+' Step '+failedStep+'.':
      'Studio submodel access failed at the '+failedStep+' step.')+(failedStep==='pick'?' '+pickTag+'.':'')).slice(0,240);
    let cleanupComplete=!opened;
    if (opened && !task.verifyOnly) {
      try {
        const wizardSelection=!visibility && (['menu','pick','apply','dismiss'].includes(failedStep) || kind==='list_targets');
        // The browser call has 5 seconds of transport headroom beyond the action deadline.
        const deadline=wizardSelection || refusal?Math.min(Date.now()+5000,task.deadline+4000):task.deadline;
        const affected=await inspect('affected',deadline);
        if (!affected || visibility || failedStep==='pick' || refusal) {
          await wait('dismiss',deadline);
          await wait('restore',deadline);
          cleanupComplete=true;
          if (!affected || visibility && refusal && await inspect('unchanged',deadline)) opened=false;
        }
      } catch {
        // Keep the operation pending when dismissal or viewport cleanup is unconfirmed.
      }
    }
    return receipt(opened?'AMBIGUOUS':'NOT_APPLIED',{code:opened?'SUBMODEL_ACCESS_UNCONFIRMED':refusal?.code??'SUBMODEL_ACCESS_PREFLIGHT',
      message},cleanupComplete);
  }
}

async function accessStep({task,step,deadline},studioBrowserRuntime) {
  const b=globalThis.bg, app=b?.app, prep=globalThis.__loginomDockPreparationV1, ref=task.workflowRef;
  const {kind,modifier,target_path,base_ref}=task.parameters;
  const listing=kind==='list_targets';
  const wizardKind=listing?task.parameters.wizard:kind;
  const source=prep?.receipts?.get(task.sourceOperation), owner=source?.stepSession;
  const main=app?.Application?.FInstance?.FMainForm, conn=main?.FMapTree?.FServerConnection;
  const card=main?.Items?.Workspace?.getActiveTab(), controller=card?.Controller, model=controller?.FController;
  const {visible,isInfoToast,isHiddenOwnedOpenDialog}=studioBrowserRuntime(task);
  const find=selector=>[...document.querySelectorAll(selector)].filter(visible);
  const byTid=tid=>find('[data-tid='+JSON.stringify(tid)+']');
  const one=xs=>xs.length===1?xs[0]:null;
  const require=(condition,message,pickTag)=>{
    if (!condition) throw Error(step==='pick' && pickTag?'['+pickTag+']':message);
  };
  const tab=one(byTid(ref.tab_tid));
  require(Date.now()<deadline && location.origin===task.origin && location.pathname===task.pathname
    && app?.Version===task.build && prep?.document===document && prep.id===task.parameters.document_id
    && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending
    && ![...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced)
    && source?.phase==='verified' && source.workflowId===ref.workflow_id && JSON.parse(source.request).session===task.sessionId
    && owner && conn?.Connected===true && conn.Session && !main.FReconnecting
    && owner.connection===conn && owner.nativeSession===conn.Session && owner.local===conn.FSession
    && owner.remote===conn.FRemoteSession && owner.account===task.account && conn.UserName===task.account
    && (kind==='read' || source.packageNode?.ReadOnly===false) && tab && tab===source.tab && tab.classList.contains('x-tab-active'),
    'The original writable Studio session or tab changed.','pick_session_binding');

  const records=kind==='read'?null:(prep.submodelAccessReceipts??=new Map());
  let record=records?.get(task.operationId);
  const workflow=source.nodeTargetWorkflowNode??source.stepWorkflowNode;
  let ancestor=controller?.Node?.data?.node;
  const trail=[];
  for (let depth=0;ancestor && depth<32;depth++,ancestor=ancestor.ParentNode) trail.push(ancestor);
  require(workflow && trail.includes(workflow) && trail.includes(source.packageNode), 'The native workflow changed.','pick_workflow_binding');
  const mod=task.modifiers[modifier];
  const desired=mod && b.TBGMemberVisibility?.[mod[0]];
  if (mod) require(Number.isInteger(desired), 'Studio has no matching local access modifier.');
  const diagram=model?.FDiagram, graph=diagram?.FmxGraph;
  const canvas=one(byTid(ref.prefix+';ModelForm;cmpDiagram'));
  const component=e=>e && globalThis.Ext?.getCmp(e.id);
  const sameProxy=(a,c)=>a===c || a!=null && c!=null && b.ObjectEqualsCached?.(a,c)===true;
  const wizardTid=ref.prefix+';WizrdMCF';
  const wizardRoots=byTid(wizardTid);
  require(wizardRoots.length<2, 'The open wizard could not be identified.','pick_wizard_root');
  const [wizardRoot]=wizardRoots;
  const ownedWizard=wizardRoot && !mod && record?.source===source && record.openRequested
    && model?.constructor?.name==='WizardModelComponentForm' && model.FView?.el?.dom===wizardRoot;
  const dialogSelector='[role="dialog"],[role="alertdialog"],.x-window,.bg-dialog,.x-message-box';
  const dialogs=find(dialogSelector).filter(e=>!isInfoToast(e) && !isHiddenOwnedOpenDialog(e,prep));
  const menus=find('[data-tid="mn"],[data-tid^="mn-"]')
    .filter(e=>/^mn(?:-\d+)?$/.test(e.getAttribute('data-tid')??''));
  const popup=mod && record?.openRequested && one(dialogs.filter(e=>{
    const native=component(e), dialog=native?.Controller;
    return native?.el?.dom===e && dialog?.Items?.RadioGroup && sameProxy(dialog.FNode,record.nodeData)
      && (/(?:^|;)(?:frm)?SelectVisibilityForm$/.test(e.getAttribute('data-tid')??'')
        || dialog.constructor?.name==='SelectVisibilityForm');
  }));
  const buttonIn=(dialog,tid)=>{
    if (!tid.startsWith('msgbox;')) return one(byTid(tid).filter(e=>dialog.contains(e)));
    const suffix=tid.slice('msgbox'.length);
    return one(find('[data-tid$='+JSON.stringify(suffix)+']').filter(e=>dialog.contains(e)
      && /^msgbox(?:-\d+)?$/.test(e.getAttribute('data-tid')?.slice(0,-suffix.length)??'')));
  };
  const closePrompt=record?.closeRequestedAt!==undefined && one(dialogs.filter(e=>
    e.innerText?.replace(/\s+/g,' ').includes('Вы действительно хотите закрыть мастер настройки?')
    && buttonIn(e,'msgbox;tlb;yes')?.innerText?.trim()==='Да'));
  const deactivationPrompt=!mod && record?.openRequested && one(dialogs.filter(e=>{
    const text=(e.innerText??'').replace(/\s+/g,' ').trim();
    return text.includes('Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел?')
      && buttonIn(e,'msgbox;tlb;yes')?.innerText?.trim()==='Да'
      && buttonIn(e,'msgbox;tlb;cancel')?.innerText?.trim()==='Нет';
  }));
  const validationMessages=[
    [/Не задано имя опубликованного узла/,'ACCESS_PUBLISHED_NAME_REQUIRED'],
    [/не является правильным идентификатором/,'ACCESS_INVALID_IDENTIFIER'],
    [/Элемент с именем .* уже существует/,'ACCESS_NAME_DUPLICATE_IN_SCOPE'],
    [/Пакет уже содержит опубликованный узел с именем/,'ACCESS_PUBLISHED_NAME_DUPLICATE'],
  ];
  const checkingExecuteRefusal=ownedWizard && kind==='execute' && record.nextAt && !record.advanced;
  const errorBox=checkingExecuteRefusal && b.ext?.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
  const errorRoot=errorBox?.el?.dom;
  const wizardError=checkingExecuteRefusal&&one(byTid(wizardTid+';btnError').filter(e=>wizardRoot.contains(e)))?.getAttribute('data-qtip')?.trim();
  const rejection=(popup && record.modified || checkingExecuteRefusal) && one(dialogs.flatMap(dialog=>{
    const button=buttonIn(dialog,'msgbox;tlb;ok');
    const message=['msgbox;cnt;cnt;cmp','msgbox;cnt;cnt;txt','msgbox;cnt;cnt;MessagesView','msgbox;cnt;cnt']
      .map(tid=>buttonIn(dialog,tid)?.textContent?.trim()).find(Boolean);
    if (checkingExecuteRefusal) {
      const native=dialog===errorRoot;
      const title=buttonIn(dialog,'msgbox;p.h;p.t')?.textContent?.trim()
        || (native && (errorBox.cfg?.title ?? errorBox.title ?? dialog.querySelector?.('.x-title-text')?.textContent?.trim()));
      const rawText=(dialog.innerText??dialog.textContent??'').replace(/\s+/g,' ').trim();
      const forbiddenTitle=/Переход запрещ[её]н/i;
      if (forbiddenTitle.test(title??'') || native && forbiddenTitle.test(rawText)) {
        const forbiddenMessage=/Выполнение компонента .+ не разрешено[.!]?/;
        const match=(wizardError||message)?.replace(/\s+/g,' ').match(forbiddenMessage) ?? rawText.match(forbiddenMessage);
        const detail=base_ref?(wizardError||message||rawText):match?.[0];
        if (detail) {
          let ok=button;
          if (!ok && native) {
            const nativeOk=(errorBox.getButton?.('ok')??errorBox.msgButtons?.ok)?.el?.dom;
            ok=visible(nativeOk) && dialog.contains(nativeOk) ? nativeOk
              : one([...dialog.querySelectorAll('.x-btn,button,[role="button"]')].filter(e=>
                visible(e) && /^(?:OK|ОК)$/i.test((e.innerText??e.textContent??'').trim())))
                ?? dialog.querySelector?.('.x-tool-close');
          }
          return ok?[{dialog,button:ok,error:{code:'SUBMODEL_EXEC_FORBIDDEN',message:detail.slice(0,240)}}]:[];
        }
      }
    }
    const code=popup && message && validationMessages.find(([pattern])=>pattern.test(message))?.[1];
    return button && code?[{dialog,button,error:{code,message}}]:[];
  }));
  require(dialogs.every(e=>e===popup || e===closePrompt || e===deactivationPrompt || e===rejection?.dialog || ownedWizard && e===wizardRoot),
    step==='point'?'The native node shape is obscured.':'An unrelated Studio dialog is open.','pick_unexpected_dialog');

  const enabled=e=>visible(e) && !e.closest(':disabled,[aria-disabled="true"],.x-item-disabled,.x-btn-disabled');
  const click=e=>{
    require(enabled(e),
      'The bound Studio control is unavailable.','pick_control_unavailable');
    e.click();
    return true;
  };
  const view=()=>[graph.view.scale,graph.view.translate.x,graph.view.translate.y,canvas.scrollLeft,canvas.scrollTop];
  const sameView=expected=>view().every((value,i)=>value===expected[i]);
  if (step==='affected') return record?.modified===true || record?.deactivationConfirmed===true;
  if (step==='declined') return record?.deactivationDeclined===true && record.modified!==true;
  if (deactivationPrompt) {
    if (!record.deactivationConfirmed && !record.modified && !record.deactivationDeclined) {
      if (step==='pick') {
        if (listing) return {error:{code:'SUBMODEL_LIST_REQUIRES_DEACTIVATION',
          message:'Listing targets would require deactivating the node.'}};
        const yes=buttonIn(deactivationPrompt,'msgbox;tlb;yes');
        if (enabled(yes)) {
          record.deactivationConfirmed=true;
          click(yes);
        }
      } else if (step==='dismiss') {
        const cancel=buttonIn(deactivationPrompt,'msgbox;tlb;cancel');
        if (enabled(cancel)) {
          record.deactivationDeclined=true;
          click(cancel);
        }
      }
    }
    return null;
  }

  const isWizardRootMask=e=>ownedWizard && e===wizardRoot
    && e.matches?.('.bg-mask-message:not(.x-mask):not(.x-mask-msg)');
  const masked=()=>find('.bg-mask-message,.x-mask-msg')
    .some(e=>!((closePrompt || rejection) && isWizardRootMask(e)));
  if (rejection) {
    if (step==='visibility_result') return {error:rejection.error};
    if (step==='done' && rejection.error.code==='SUBMODEL_EXEC_FORBIDDEN') {
      record.modified=false;
      return {error:rejection.error};
    }
    if (step==='dismiss' && (!checkingExecuteRefusal || !masked())
      && Date.now()-(record.messageDismissedAt??-Infinity)>=1200 && enabled(rejection.button)) {
      record.messageDismissedAt=Date.now();
      click(rejection.button);
    }
    if (step!=='affected') return null;
  }
  const pickPending=reason=>step==='pick'?{pending:reason}:null;
  if (wizardRoot) {
    require(ownedWizard, 'The open wizard does not belong to this operation.','pick_wizard_owner');
    require(!record.wizard || record.wizard===model && record.wizardRoot===wizardRoot, 'The original node wizard was replaced.','pick_wizard_replaced');
    record.wizard=model;
    record.wizardRoot=wizardRoot;
  }
  if (step==='dismiss' && closePrompt) {
    const yes=buttonIn(closePrompt,'msgbox;tlb;yes');
    if (!masked() && Date.now()-(record.closeConfirmedAt??-Infinity)>=1200 && enabled(yes)) {
      record.closeConfirmedAt=Date.now();
      click(yes);
    }
    return null;
  }
  if (wizardRoot) {
    const button=name=>one(byTid(wizardTid+';'+name).filter(e=>wizardRoot.contains(e)));
    if (step==='dismiss') {
      if (record.filters && !record.filtersRestored) {
        record.filtersRestored=true;
        for (const {field,original} of record.filters) field.setValue(original);
      }
      const close=button('btnClose');
      if (!masked() && Date.now()-(record.closeRequestedAt??-Infinity)>=1200 && enabled(close)) {
        record.closeRequestedAt=Date.now();
        click(close);
      }
      return null;
    }
    // Applying changes additionally requires the native node proxies to agree.
    require(sameProxy(model.FModelNode,record.nodeData)
      && trail.some(n=>n.FGuid===task.parameters.node_id && sameProxy(n.FModelNode,record.nodeData)),
      'The open wizard is not bound to the requested native node.','pick_wizard_binding');
    if (masked() || closePrompt) return pickPending('pick_tree_loading');
    const wizard=one(model.FWizardItems?.FItems?.map(item=>item.FWizard)
      .filter(w=>w?.constructor?.name===task.wizards[wizardKind])??[]);
    const pane=one(byTid(wizardTid+';'+task.wizards[wizardKind]+';pnlNodesTree').filter(e=>wizardRoot.contains(e)));
    if (step==='done') {
      if (wizard && !pane && !visible(wizard.Items.pnlNodesTree?.el?.dom)) {
        record.advanced=true;
        const done=button('btnDone');
        if (enabled(done)) return click(done);
      }
      if (base_ref && pane && wizardError && !record.advanced) {
        record.modified=false;
        return {error:{code:'SUBMODEL_EXEC_FORBIDDEN',message:wizardError.slice(0,240)}};
      }
      if (pane && !record.advanced && Date.now()-record.nextAt>=2500) {
        record.modified=false;
        return {error:{code:'SUBMODEL_TARGET_UNAVAILABLE',message:'The wizard stayed on target selection after Next.'}};
      }
      return null;
    }
    if (step!=='pick' && step!=='apply') return null;
    if (!wizard) return {error:{code:'SUBMODEL_WIZARD_TYPE_MISMATCH',message:'The node does not have the requested configuration wizard. Step pick. pick_wizard_type.'}};
    if (!pane) return pickPending('pick_tree_loading');
    const panel=component(pane)??wizard.Items?.pnlNodesTree;
    const isTree=cmp=>typeof cmp?.getStore==='function' && typeof cmp.getView==='function';
    const grid=panel?.el?.dom===pane && (isTree(panel)?panel:
      one((panel.query?.('treepanel')??[]).filter(cmp=>isTree(cmp) && visible(cmp.el?.dom) && pane.contains(cmp.el.dom))));
    if (!grid) return pickPending('pick_tree_binding');
    const store=grid.getStore(), root=store?.getRoot?.();
    if (!root || store.isLoading?.()
      || wizard.FTreeViewPrepared===false && !root.childNodes?.length) return pickPending('pick_tree_loading');
    const children=row=>Array.isArray(row.childNodes)?row.childNodes:[];
    const wrapper=one(children(root));
    let row=wrapper && (wrapper.data?.hidden===true || wrapper.data?.root===true
      || sameProxy(wrapper.data?.node,source.packageNode)) ? wrapper : root;
    const branchReady=row=>{
      if (row.isLoading?.()) return false;
      const expanded=row.isExpanded?.(), loaded=row.isLoaded?.(), rows=children(row);
      const requestedAt=record.expanded?.get(row);
      if (requestedAt!==undefined) {
        return expanded===true || (rows.length===0 && Date.now()-requestedAt>=1500);
      }
      if (expanded===false && (loaded===false || rows.length)) {
        (record.expanded??=new Map()).set(row,Date.now());
        if (typeof grid.expandNode==='function') grid.expandNode(row);
        else row.expand?.(false);
        return false;
      }
      return loaded!==false;
    };
    const targetFor=row=>wizardKind==='execute'?row.data.vendor??row.data.target:row.data.modelNode;
    if (listing) {
      const filterFields=[['txtTextFilter',task.parameters.text_filter],['txtDescriptionFilter',task.parameters.description_filter]];
      if (!record.filters) {
        const controls=filterFields.map(([name,value])=>{
          const element=one(find('[data-tid$='+JSON.stringify(';'+name)+']').filter(e=>wizardRoot.contains(e)));
          const field=component(element)??wizard.Items?.[name];
          return {field,original:field?.getValue?.(),value:value??''};
        });
        if (controls.some(({field,original})=>!field?.setValue || typeof original!=='string')) return pickPending('pick_tree_loading');
        record.filters=controls.filter(({original,value})=>original!==value);
        for (const {field,value} of record.filters) field.setValue(value);
        // ExtJS applies the search after the field has already accepted the text.
        record.filtersReadyAt=Date.now()+(record.filters.length?500:0);
      }
      if (Date.now()<record.filtersReadyAt || record.filters.some(({field,value})=>field.getValue()!==value))
        return pickPending('pick_tree_loading');
      const targets=[];
      const collect=(parent,path)=>{
        if (!branchReady(parent)) return false;
        for (const child of children(parent)) {
          if (child.get?.('visible')===false || child.data?.visible===false) continue;
          const text=(child.data?.DisplayName??child.data?.text)?.trim();
          if (!text) continue;
          const pathToChild=[...path,text];
          if (targetFor(child) && typeof child.data.checked==='boolean' && child.data.disabled!==true)
            targets.push({path:pathToChild,text,selectable:true});
          if (targets.length===200) return true;
          if (child.isLeaf?.()!==true && (children(child).length || child.isLoaded?.()===false)
            && !collect(child,pathToChild)) return false;
          if (targets.length===200) return true;
        }
        return true;
      };
      if (!collect(row,[])) return pickPending('pick_tree_loading');
      record.targets=targets;
      return true;
    }
    // Studio 7.4.2 reports a filtered store even with its two empty search filters.
    const filters=store.getFilters?.()?.items;
    const filtered=Array.isArray(filters) && filters.length ? filters.some(filter=>{
      if ((filter?.getDisabled?.() ?? filter?._disabled)===true) return false;
      const property=filter?.getProperty?.() ?? filter?._property;
      const name=property || filter?.getId?.() || filter?._id;
      const value=filter?.getValue?.() ?? filter?._value;
      return (name!=='text' && name!=='description') || (value!=null && value!=='');
    }) : store.isFiltered?.();
    const searchEntered=[...wizardRoot.querySelectorAll('input')].some(input=>
      (input.type==='text' || input.type==='search') && visible(input) && input.value.trim().length>0);
    require(!filtered && !searchEntered, 'Clear the wizard tree filter before configuring the node.','pick_tree_filtered');
    if (base_ref) {
      if (!record.base) return {error:{code:'SUBMODEL_BASE_UNVERIFIED',message:'The scoped local Calculator was not bound.'}};
      if (step==='apply') {
        row=record.baseRow;
        require(row&&await b.ObjectEquals(targetFor(row),record.base)===true,'The selected native Calculator changed.','pick_target_changed');
      } else {
        if (!branchReady(row)) return pickPending('pick_tree_loading');
        const local=one(children(row).filter(r=>r.data?.text==='Узлы в текущем модуле'
          ||r.data?.DisplayName==='Узлы в текущем модуле'));
        if(!local||!branchReady(local))return pickPending('pick_tree_loading');
        const candidates=children(local).filter(r=>!r.data?.vendor&&r.data?.disabled!==true
          &&typeof r.data?.checked==='boolean'&&targetFor(r));
        require(candidates.length<=200,'The local Calculator inventory exceeds its bound.');
        const matches=[];
        for(const candidate of candidates)
          if(await b.ObjectEquals(targetFor(candidate),record.base)===true)matches.push(candidate);
        row=one(matches);
        if(!row)return {error:{code:'SUBMODEL_TARGET_NOT_VISIBLE',message:'The scoped Calculator is absent or ambiguous in the local wizard branch.'}};
        record.baseRow=row;
      }
      const own=wizard.Items?.chkSaveOwnConfguration;
      if(own?.getValue?.()!==false)return {error:{code:'SUBMODEL_UNSUPPORTED_CONFIGURATION',
        message:'Save own configuration must be disabled.'}};
    }
    for (const label of target_path??[]) {
      if (!branchReady(row)) return pickPending('pick_tree_loading');
      const matches=children(row).filter(child=>[child?.data?.text,child?.data?.DisplayName]
        .some(value=>typeof value==='string' && value.trim()===label));
      if (matches.length!==1) return {error:{
        code:matches.length?'SUBMODEL_TARGET_AMBIGUOUS':'SUBMODEL_TARGET_NOT_VISIBLE',
        message:matches.length?'The path names more than one row in the wizard tree. Step pick. pick_target_ambiguous.':kind==='execute'
          ? 'Target absent from ExecNodeComponentWizard. A parent-module node needs an available derived component. Step pick. pick_target_not_visible.'
          : 'Target absent from ReferenceNodeComponentWizard. Check the path and access of the target and enclosing submodels. Step pick. pick_target_not_visible.',
      }};
      [row]=matches;
    }
    const vendor=kind==='execute'?row.data.vendor:null;
    const target=targetFor(row);
    if (!target || typeof row.data.checked!=='boolean') return {error:{code:'SUBMODEL_TARGET_NOT_SELECTABLE',
      message:'The exact wizard row exists but is not a selectable target. Step pick. pick_target_not_selectable.'}};
    if (step==='pick') {
      const view=grid.getView(), rowDom=view.getNode(row);
      if (!rowDom) {
        grid.ensureVisible(row,{select:false,focus:false});
        return pickPending('pick_row_pending');
      }
      if (!grid.el.dom.contains(rowDom) || view.getRecord(rowDom)!==row) return pickPending('pick_row_binding');
      const tagged=[...rowDom.querySelectorAll('[data-tid$=";TreeCheckbox"]')].filter(visible);
      const checkbox=one(tagged.length?tagged:[...rowDom.querySelectorAll('.x-tree-checkbox')].filter(visible));
      if (!enabled(checkbox)) return pickPending('pick_checkbox_missing');
      if (record.checkboxClicked) require(sameProxy(target,record.target), 'The selected target changed.','pick_target_changed');
      record.target=target;
      record.vendor=Boolean(vendor);
      if (row.data.checked) return true;
      if (!record.checkboxClicked) {
        record.checkboxClicked=true;
        click(checkbox);
      }
      return pickPending('pick_checked_not_updated');
    }
    require(sameProxy(target,record.target), 'The selected target changed.');
    const checked=grid.getChecked();
    if (checked.length!==1 || checked[0]!==row || row.data.checked!==true) return null;
    const next=button('btnNext'), done=button('btnDone');
    const control=enabled(next)?next:done;
    if (!enabled(control)) return null;
    record.modified=true;
    if (control===next) record.nextAt=Date.now();
    click(control);
    return {next:control===next};
  }

  if (step==='pick' || step==='apply' || step==='done') return pickPending('pick_wizard_missing');
  if (step==='dismiss' && !mod && record?.openRequested && !record.wizard && !record.deactivationDeclined) {
    // A setup click can open the wizard after its evaluation has already failed.
    record.dismissAfter??=Date.now()+1000;
    if (Date.now()<record.dismissAfter) return null;
  }

  if (!(model instanceof app.ModelForm) || !canvas || canvas!==graph?.container) {
    if (record && !mod) return null;
    throw Error('The native graph is unavailable.');
  }
  const crumbs=[...document.querySelectorAll('[data-tid^='+JSON.stringify(ref.prefix+';cnrNaviMode;b.s_')+']')];
  const originalNavigation=crumbs.length===ref.navigation_path.length && ref.navigation_path.every((item,i)=>
    crumbs[i].getAttribute('data-tid')===item.tid && crumbs[i].textContent.trim()===item.label);
  const nodes=diagram.FNodes.FCollection;
  const node=one(nodes.filter(n=>n.FGuid===task.parameters.node_id));
  const dataFor=n=>n.GetData?.()??n.data;
  const normalizeGuid=value=>{
    const bare=typeof value==='string'?value.replace(/^\{(.*)\}$/,'$1'):'';
    return /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(bare)?'{'+bare.toUpperCase()+'}':null;
  };
  const isNodeType=(node,name)=>{
    const type=globalThis.mx?.node?.[name];
    return typeof type==='function'?node instanceof type:node.constructor?.name===name;
  };
  const supportsVisibility=n=>!['VariablesNode','SideNode','GenericInputNode','GenericOutputNode'].some(name=>isNodeType(n,name));
  const snapshot=async n=>{
    const data=dataFor(n);
    const supported=supportsVisibility(n);
    const level=await data?.Visibility;
    const currentModifier=Number.isInteger(level)
      ? Object.keys(task.modifiers).find(name=>level===b.TBGMemberVisibility?.[task.modifiers[name][0]])??null : null;
    const label=String(n.FLabel?.FRawValue??await data?.DisplayName??'');
    const shape=graph.view.getState(n.FCell)?.shape?.node;
    const tid=shape?.getAttribute('data-tid');
    const iconEl=Array.isArray(n.FCell?.children)
      ? one(n.FCell.children.map(child=>graph.view.getState(child)?.shape?.node)
        .filter(el=>visible(el) && canvas.contains(el) && el.getAttribute('data-tid')?.endsWith(';NodeVisibilityIcon')))
      : one(tid ? byTid(tid+';NodeVisibilityIcon').filter(el=>canvas.contains(el)) : []);
    const icon=iconEl?.querySelector('image');
    const href=icon?.getAttribute('href')??icon?.getAttribute('xlink:href')??icon?.href?.baseVal;
    const derived=isNodeType(n,'GenericInheritedNode') || (isNodeType(n,'InheritedNode')
      && !isNodeType(n,'ExecuteNode') && !isNodeType(n,'LoopNode'));
    return {node_id:n.FGuid,label,modifier:currentModifier,name:await data?.Name??'',
      name_editable:supported && (currentModifier==='public' || currentModifier==='published'),
      guid:normalizeGuid(await data?.Guid),visibility_icon:href?.split('/').at(-1)??null,
      is_derived_instance:derived,supports_visibility:supported};
  };
  if (step==='read') {
    require(originalNavigation && !wizardRoot,'The scenario navigation changed.');
    if (!task.parameters.node_id) return {nodes:await Promise.all(nodes.map(snapshot))};
    if (!node) return {error:{code:'SUBMODEL_NODE_NOT_FOUND',message:'The requested node is absent from the active scenario.'}};
    const {label,...fields}=await snapshot(node);
    return fields;
  }
  if (step==='start' && mod && node && !supportsVisibility(node))
    return {error:{code:'SUBMODEL_ACCESS_UNSUPPORTED_NODE',message:'This system boundary node has no access modifier command.'}};
  const data=node && dataFor(node);
  const editable=data && !node.FLocked && !node.FRunning && !graph.cellEditor?.editingCell;
  if (!mod && record?.openRequested && (step==='dismiss' || step==='restore') && (!originalNavigation || !editable)) return null;
  require(originalNavigation, 'The scenario navigation changed.');
  if (listing && data && (step==='start' || step==='menu')) {
    const {mnsActive,mnsVendorMalfunction}=b.TBGModelNodeStatus??{};
    let status, locked;
    try {
      status=await data.Status;
      locked=await data.Locked;
    } catch {
      status=undefined;
    }
    // Setup can deactivate the node or refresh its vendor without a confirmation prompt.
    if (!Number.isInteger(status) || !Number.isInteger(mnsActive) || !Number.isInteger(mnsVendorMalfunction)
      || status===mnsActive || status===mnsVendorMalfunction || locked===true)
      return {error:{code:'SUBMODEL_LIST_TARGETS_ACTIVE_NODE',message:'The node status or lock prevents safely listing targets.'}};
  }
  require(editable, 'The requested editable node is unavailable.');
  if (step==='start') {
    require(!record && !dialogs.length && !menus.length
      && !find('.bg-mask-message,.x-mask-msg,[data-tid$=";WizrdMCF"]').length, 'The graph is blocked.');
    const previous=mod?await snapshot(node):null;
    const base=base_ref&&one(nodes.filter(n=>n.FGuid===base_ref.node_id));
    if(base_ref&&(!isNodeType(node,'ExecuteNode')||!base||base.FIconCls!=='bg-vendor-icon-calcdata'||base.FLocked||base.FRunning||!dataFor(base)
      ||base_ref.document_id!==task.parameters.document_id||base_ref.workflow_id!==task.parameters.workflow_id))
      return {error:{code:'SUBMODEL_BASE_UNSUPPORTED',message:'Choose an available Calculator from the current workflow.'}};
    if (mod) require(previous.modifier && previous.guid, 'The native access modifier or GUID could not be read.');
    if (modifier==='published' && task.parameters.name==='')
      return {error:{code:'ACCESS_PUBLISHED_NAME_REQUIRED',message:'Не задано имя опубликованного узла'}};
    const keepsName=modifier==='published' || modifier==='public' && previous.name_editable;
    const wantedName=task.parameters.name??(keepsName?previous.name:'');
    const autoName=modifier==='published' && !wantedName;
    record={source,nodeData:data,...(base?{base:dataFor(base)}:{}),viewport:view(),modified:false,previous,wantedName,autoName};
    records.set(task.operationId,record);
    return {noChange:previous?.modifier===modifier && Boolean(mod) && !autoName && previous.name===wantedName};
  }
  require(record?.source===source && sameProxy(record.nodeData,data), 'The original node could not be rebound.');
  if (step==='visibility_result') return !popup && !masked();
  if (step==='unchanged') {
    const current=await snapshot(node);
    return current.modifier===record.previous.modifier && current.name===record.previous.name && current.guid===record.previous.guid;
  }

  if (step==='point') {
    require(!dialogs.length && !menus.length && !masked(), 'The native node shape is obscured.');
    const body=graph.view.getState(node.FCell)?.shape?.node;
    require(visible(body) && canvas.contains(body), 'The native node shape is unavailable.');
    const clearSelection=()=>{
      if (typeof graph.clearSelection==='function') graph.clearSelection();
      else diagram.SelectItems([],[]);
      return null;
    };
    if (graph.getSelectionCells().includes(node.FCell)) return clearSelection();
    const controls=node.FControls;
    const controlsValid=controls?.parent===node && controls.FCell?.parent===node.FCell;
    const controlsEl=controlsValid ? graph.view.getState(controls.FCell)?.shape?.node : null;
    const blockedHit=dialogSelector+',.x-menu,.bg-mask-message,.x-mask,.x-mask-msg';
    const controlHit='[data-tid$=";NodesControls"],'
      +'[data-tid$=";Launch"],[data-tid$=";Setting"],[data-tid$=";GenericEnterLabel"]';
    const box=body.getBoundingClientRect(), bounds=canvas.getBoundingClientRect();
    const left=Math.max(0,bounds.left), right=Math.min(innerWidth,bounds.right);
    const top=Math.max(0,bounds.top), bottom=Math.min(innerHeight,bounds.bottom);
    for (const [dx,dy] of [[.5,.5],[.25,.5],[.75,.5],[.5,.25],[.5,.75]]) {
      const x=box.left+box.width*dx, y=box.top+box.height*dy;
      if (!(x>left && x<right && y>top && y<bottom)) continue;
      const hit=document.elementFromPoint(x,y);
      if (!hit || !canvas.contains(hit) || hit.closest(blockedHit)) continue;
      const cellAt=body.ownerSVGElement && hit.ownerSVGElement===body.ownerSVGElement
        ? graph.getCellAt(x-bounds.left+canvas.scrollLeft,y-bounds.top+canvas.scrollTop) : null;
      if (controlsEl?.contains(hit) || controlsValid && cellAt===controls.FCell) return clearSelection();
      if (!hit.closest(controlHit) && (body.contains(hit) || cellAt===node.FCell)) return {x,y};
    }
    const x=(box.left+box.right)/2, y=(box.top+box.bottom)/2;
    const outsideX=x<=left || x>=right, outsideY=y<=top || y>=bottom;
    if (outsideX || outsideY) {
      const {scrollLeft,scrollTop}=canvas;
      if (outsideX) canvas.scrollLeft=scrollLeft+x-(left+right)/2;
      if (outsideY) canvas.scrollTop=scrollTop+y-(top+bottom)/2;
      require((!outsideX || canvas.scrollLeft!==scrollLeft) && (!outsideY || canvas.scrollTop!==scrollTop),
        'The native node shape is outside the scrollable canvas.');
      return null;
    }
    throw Error('The native node shape is obscured.');
  }
  if (step==='menu') {
    if (!menus.length) return null;
    const menu=one(menus);
    require(!popup && menu && model.FNodeContextMenu?.el?.dom===menu,
      'The context menu does not belong to the requested node.');
    if (model.GetOneSelectedNode(false)!==node) return null;
    const menuTid=menu.getAttribute('data-tid');
    const item=menuTid && one(byTid(menuTid+';'+(mod?'mniNodeVisiblity':'mniSetupNode'))
      .filter(e=>menu.contains(e)));
    require(item, 'The requested node menu item is unavailable.');
    record.openRequested=true;
    return click(item);
  }
  if (popup) {
    const dialog=component(popup).Controller;
    require(!record.dialog || record.dialog===popup, 'The access modifier dialog was replaced.');
    record.dialog=popup;
    const control=tid=>one(find('[data-tid$='+JSON.stringify(';'+tid)+']').filter(e=>popup.contains(e)));
    if (step==='visibility') {
      if (masked()) return null;
      const guidField=control('edtGUID');
      if (!guidField) return null;
      const readOnly=component(guidField)?.readOnly??guidField.readOnly??guidField.querySelector('input')?.readOnly;
      if (readOnly!==true) return {error:{code:'SUBMODEL_GUID_NOT_READ_ONLY',message:'The access modifier dialog has an editable GUID field.'}};
      const wrapper=control(mod[1]);
      const radio=component(wrapper)??dialog.Items[mod[1]];
      const selected=typeof radio?.getRawValue==='function'?radio.getRawValue()===true
        : radio?.getValue?.()===true || radio?.inputEl?.dom?.checked===true;
      if (!selected) {
        const radioTarget=radio?.inputEl?.dom ?? wrapper?.querySelector?.('[data-tid$=";InputEl"],input') ?? wrapper;
        if (!record.radioClicked && enabled(wrapper) && !radio?.isDisabled?.() && enabled(radioTarget)) {
          record.radioClicked=true;
          click(radioTarget);
        }
        return null;
      }
      const editor=control('edtName'), field=component(editor), input=editor?.querySelector('input');
      const named=modifier==='public' || modifier==='published';
      const value=field?.getRawValue?.()??field?.getValue?.();
      if (!input || field?.isDisabled?.()!==!named || input.value!==value) return null;
      // Studio can initialize the name asynchronously after the radio click.
      if (record.nameReady!==value) {
        record.nameReady=value;
        return null;
      }
      if (record.autoName && !value || !named && value!=='') return null;
      if (named && !record.autoName && value!==record.wantedName) {
        field.setValue(record.wantedName);
        for (const event of ['input','change','blur']) input.dispatchEvent(new Event(event,{bubbles:true}));
        return null;
      }
      const apply=control('btnApply');
      if (!enabled(apply)) return null;
      record.modified=true;
      return click(apply);
    }
    if (step==='dismiss' && !masked() && !record.dialogCancelRequested) {
      const cancel=control('btnCancel');
      if (enabled(cancel)) {
        record.dialogCancelRequested=true;
        click(cancel);
      }
    }
    return null;
  }
  if (step==='dismiss' && menus.length) {
    const menu=one(menus), native=model.FNodeContextMenu;
    require(menu && native?.el?.dom===menu, 'The context menu does not belong to the requested graph.');
    if (!record.menuDismissRequested) {
      record.menuDismissRequested=true;
      native.hide();
    }
    return null;
  }
  if (step==='dismiss') return !menus.length && !dialogs.length && !masked() && !find('[data-tid$=";WizrdMCF"]').length;
  if (step==='proof') {
    if (menus.length || masked()) return null;
    if (listing) return record.targets?{changed:false,observed:{targets:record.targets}}:null;
    if (mod) {
      const {modifier:actual,name,guid,visibility_icon,name_editable}=await snapshot(node);
      if (actual!==modifier || guid!==record.previous.guid || visibility_icon!==mod[2]
        || (record.autoName ? !name : name!==record.wantedName)) return null;
      return {changed:record.modified,observed:{name,guid,visibility_icon,name_editable,
        previous_modifier:record.previous.modifier,previous_name:record.previous.name}};
    }
    if (!record.modified || !record.target) return null;
    const lookup=async (proxy,type)=>await cast(proxy,type);
    const component=await data.Component;
    let inputs=0, outputs, vendorId;
    if (kind==='execute') {
      const exec=await lookup(component,b.IBGExecNodeComponent);
      const vendor=await exec.ReferencedVendor;
      if (!vendor) return null;
      if (record.vendor) {
        if (!sameProxy(vendor,record.target)) return null;
        const derived=await lookup(vendor,b.IBGDerivedModelComponentVendor);
        const countSockets=async defs=>{
          const count=await defs.Count;
          if (!Number.isInteger(count) || count<0 || typeof defs.Items!=='function') return count;
          let sockets=0;
          for (let i=0;i<count;i++) {
            const name=await (await defs.Items(i)).Name;
            if (name!=='ControlVariables' && name!=='BaseNode') sockets++;
          }
          return sockets;
        };
        inputs=await countSockets(await derived.InputSocketDefs);
        outputs=await countSockets(await derived.OutputSocketDefs);
      } else {
        const derived=await lookup(vendor,b.IBGDerivedModelComponentVendor);
        const baseComponent=await derived.BaseComponent;
        const targetComponent=await record.target.Component;
        if (baseComponent==null || targetComponent==null) return null;
        if (await b.ObjectEquals(baseComponent,targetComponent)!==true) return null;
        inputs=await (await record.target.InputPorts).Count;
        outputs=await (await record.target.OutputPorts).Count;
      }
      const inputPorts=await data.InputPorts, outputPorts=await data.OutputPorts;
      if ((inputPorts && await inputPorts.Count!==inputs)
        || (outputPorts && await outputPorts.Count!==outputs)) return null;
      try {
        vendorId=normalizeGuid(await vendor.Guid ?? await vendor.VendorGuid);
        if (!vendorId) {
          const unit=model.FModelUnit;
          const vendorItem=await unit?.GetReferringVendorItem?.(vendor)
            ?? (!record.vendor?await unit?.FindReferringVendor?.(record.target):null);
          vendorId=normalizeGuid(await vendorItem?.VendorGuid);
        }
      } catch {
        // A missing vendor ID does not invalidate the verified target and ports.
      }
    } else {
      const engine=await lookup(await component.Engine,b.IBGReferenceNodeComponentEngine);
      if (!sameProxy(await engine.ReferencedNode,record.target)) return null;
      outputs=await (await record.target.OutputPorts).Count;
    }
    const ports=node.FPorts.flatMap(group=>group.FCollection)
      .filter(port=>!(port.FType===0 && port.FSubType===4) && port.FSubType!==10);
    if (!Number.isInteger(inputs) || !Number.isInteger(outputs)
      || ports.filter(p=>p.FType===0).length!==inputs || ports.filter(p=>p.FType===1).length!==outputs) return null;
    if(base_ref&&(!vendorId||ports.filter(p=>p.FType===0&&p.FSubType===1).length!==1
      ||ports.filter(p=>p.FType===1&&p.FSubType===1).length!==1))return null;
    return {changed:true,ports:{inputs,outputs},observed:vendorId?{vendor_id:vendorId}:undefined};
  }
  if (step==='restore') {
    if (menus.length || dialogs.length || masked() || find('[data-tid$=";WizrdMCF"]').length) return null;
    if (!sameView(record.viewport)) {
      const [scale,x,y,left,top]=record.viewport;
      if (graph.view.scale!==scale || graph.view.translate.x!==x || graph.view.translate.y!==y) graph.view.scaleAndTranslate(scale,x,y);
      canvas.scrollLeft=left;
      canvas.scrollTop=top;
    }
    return sameView(record.viewport);
  }
  return null;
}
