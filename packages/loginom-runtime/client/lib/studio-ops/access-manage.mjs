import {isDeepStrictEqual} from 'node:util';
import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario, makeStudioBrowserCode,
  makeStudioVerifyCode, makeStudioReceipt,
} from './shared-browser.mjs';
import {accessManageInStudio} from './access-manage-browser.mjs';

const id = STUDIO_ID_SCHEMA;
const text = {type:'string',minLength:1,maxLength:240};
const value = {type:'string',maxLength:4096};
const bool = {type:'boolean'};
const visibility = {enum:['private','internal','public']};
const base = {operation_id:id,document_id:id,workflow_id:id};
const moduleSelector = {
  module_id:{type:'string',pattern:'^(?:Unit[0-9]+|\\{?[0-9a-fA-F-]{36}\\}?)$',
    description:'Module Unit ID or GUID (mutually exclusive with module_label).'},
  module_label:text,
};
const linkSelector = {
  name:{...text,description:'Reference name (mutually exclusive with hint_path).'},
  hint_path:value,
};
const deletion = {confirm_delete:{const:true,description:'Required for module_delete and reference_delete.'}};
const properties = {locale:text,use_base_package_file_storage:bool};
const types = {enum:['node','connection','component']};
const criteria = {enum:['label','name','guid']};
const actionSpecs = {
  module_list:{},
  module_create:{},
  module_set_visibility:{xor:['module_id','module_label'],required:['visibility']},
  module_rename:{xor:['module_id','module_label'],required:['new_label']},
  module_delete:{xor:['module_id','module_label'],required:['confirm_delete']},
  reference_list:{},
  reference_add:{xor:['package_path','open_package_name']},
  reference_set_version:{xor:['name','hint_path'],required:['version_mask']},
  reference_delete:{xor:['name','hint_path'],required:['confirm_delete']},
  find_object:{required:['object_type','search_by','query']},
  package_properties_read:{},
  package_properties_set:{optional:['locale','use_base_package_file_storage']},
};
const actions = Object.keys(actionSpecs);
const packageActions = new Set([
  'module_list','module_create','reference_list','reference_add','reference_set_version',
  'reference_delete','find_object','package_properties_read','package_properties_set',
]);
const reads = new Set(['module_list','reference_list','find_object','package_properties_read']);
const moduleResult = studioObjectSchema({
  module_id:id,guid:id,label:text,visibility,is_active:bool,available_actions:{type:'array',items:text},
});
const linkResult = studioObjectSchema({name:text,hint_path:value,version_mask:value});
const workflowRef = studioObjectSchema({
  workflow_id:id,prefix:text,tab_tid:text,navigation_path:{type:'array',items:studioObjectSchema({tid:value,label:value})},
});
const propertyResult = {
  version:value,locale:{oneOf:[value,{const:null}]},use_base_package_file_storage:bool,
  disabled:studioObjectSchema({version:bool,locale:bool,use_base_package_file_storage:bool}),
};
const actionKey = 'access.manage';

export const accessManageOp = {
  tool:{name:'dock_access_manage',
    description:'List and manage modules and package references, find objects in Studio navigation, and read or set package properties. Use the prepared document and workflow IDs. Omit the workflow ID for package actions after deleting the last module. Changes are in memory. See references/studio/access-modifiers.md.',
    inputSchema:studioObjectSchema({
      ...base,action:{enum:actions},...moduleSelector,
      visibility:{enum:[...visibility.enum,'protected','published']},
      new_label:text,...deletion,
      package_path:{...value,minLength:1,description:'Package path for reference_add (mutually exclusive with open_package_name).'},
      open_package_name:text,...linkSelector,version_mask:value,
      object_type:types,search_by:criteria,query:text,...properties,
    },['operation_id','document_id','action']),
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:false}},
  action:{action_key:actionKey,capability:actionKey,revision:'1',timeout_ms:30_000,
    output_schema:studioObjectSchema({document_id:id,workflow_id:id,action:{enum:actions},
      applied:bool,package_saved:{const:false},modules:{type:'array',items:moduleResult},module:moduleResult,
      references:{type:'array',items:linkResult},reference:linkResult,module_id:id,label:value,visibility,deleted:bool,
      remaining_modules:{type:'integer',minimum:0},active_scenario_removed:bool,confirmation_text:value,workflow_ref:workflowRef,
      object_type:types,effective_search_by:criteria,found:bool,navigation_tid:value,...propertyResult},
    ['document_id','action','applied','package_saved'])},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,context) {
    if (!Object.hasOwn(actionSpecs,request.action))
      throw Error(`Unknown action: ${request.action}`);
    const spec=actionSpecs[request.action];
    const allowed=new Set([
      'operation_id','document_id','workflow_id','action',
      ...(spec.xor??[]),...(spec.required??[]),...(spec.optional??[]),
    ]);
    const unexpected=Object.keys(request).filter(key=>request[key]!==undefined && !allowed.has(key));
    if (unexpected.length)
      throw Error(`Unexpected parameter(s) for ${request.action}: ${unexpected.join(', ')}`);
    if (spec.xor && spec.xor.filter(key=>request[key]!==undefined).length!==1)
      throw Error(`Provide exactly one of: ${spec.xor.join(', ')}`);
    for (const key of spec.required??[]) {
      if (request[key]===undefined) throw Error(`Missing required parameter: ${key}`);
      if (key==='confirm_delete' && request[key]!==true) throw Error('confirm_delete must be true');
    }
    if (request.action==='module_set_visibility' && !visibility.enum.includes(request.visibility))
      throw Error('ACCESS_MODULE_VISIBILITY_UNSUPPORTED');
    if (request.action==='package_properties_set' && request.locale===undefined && request.use_base_package_file_storage===undefined)
      throw Error('ACCESS_PACKAGE_PROPERTIES_REQUIRED');
    const writable=!reads.has(request.action);
    const {metadata,loginomUrl}=context.studioWorkspace;
    const source=metadata.workspacePreparation;
    const state=source?.state;
    const extraTask={writable,actionKey};
    if (request.workflow_id!==undefined) return prepareStudioScenario(request,context,{writable,extraTask});
    if (metadata.workflowRef===null && state?.workflow_ref===null && packageActions.has(request.action)
      && metadata.workspaceReady && state.status==='READY'
      && state.document_id===request.document_id && state.package_tab && state.loginom_account
      && state.target?.loginom_build==='7.4.2' && (!writable || state.package_ref?.read_only===false)) {
      const {operation_id: _operationId,...parameters}=request;
      const {origin,pathname}=new URL(loginomUrl);
      const checkpoint={sourceOperation:source.operation_id,documentId:state.document_id,workflowRef:null,
        packageTab:state.package_tab,sessionId:metadata.sessionId,account:state.loginom_account,
        build:state.target.loginom_build,packagePath:state.package_ref?.path??null,origin,pathname};
      return {parameters,checkpoint,browserTask:{...checkpoint,parameters,...extraTask}};
    }
    throw Error(writable ? 'A matching writable prepared Studio scenario is required'
      : 'A matching prepared Studio scenario is required');
  },
  browserCode:task=>makeAccessCode(task,accessManageInStudio),
  verifyCode:task=>makeAccessCode(task,accessManageInStudio,true),
  matchesPublished(previous,prepared) {
    const outcome=previous.outcome;
    const ref=outcome?.output?.workflow_ref;
    return outcome?.status==='SUCCEEDED' && outcome.output?.action==='module_rename' && Boolean(ref)
      && isDeepStrictEqual(prepared.parameters,previous.parameters)
      && isDeepStrictEqual(
        {...prepared.checkpoint,workflowRef:null},
        {...previous.checkpoint,workflowRef:null},
      )
      && isDeepStrictEqual(prepared.checkpoint.workflowRef,ref);
  },
  validateReceipt({parameters,checkpoint},result) {
    if (result.status!=='SUCCEEDED') return;
    const out=result.output, ref=out.workflow_ref;
    const source=checkpoint.workflowRef??checkpoint.packageTab;
    if (out.action!==parameters.action || out.document_id!==parameters.document_id
      || out.workflow_id!==parameters.workflow_id || out.applied!==result.effect_possible
      || reads.has(out.action) && out.applied
      || ref && (ref.prefix!==source.prefix || ref.tab_tid!==source.tab_tid))
      throw Error('Access management receipt differs from the admitted request');
  },
  async publish(operation,{output},{metadata,remember,save}) {
    const next=output.workflow_ref;
    if (!next && !output.active_scenario_removed) return;
    const previous=metadata.workspacePreparation;
    if (previous?.operation_id!==operation.checkpoint.sourceOperation
      || previous.state.document_id!==output.document_id || metadata.workflowRef?.workflow_id!==output.workflow_id)
      throw Error('The prepared access management source changed');
    const switched=!next || next.workflow_id!==output.workflow_id;
    const state={...previous.state,workflow_ref:next??null};
    if (!next) {
      const {prefix,tab_tid,navigation_path}=previous.state.workflow_ref;
      state.package_tab={prefix,tab_tid,navigation_path:navigation_path.slice(0,3)};
    } else {
      delete state.package_tab;
    }
    const identity=previous.identity ? JSON.parse(previous.identity) : null;
    if (identity?.intent==='existing_workflow') identity.workflow_ref=next?{document_id:state.document_id,...next}:null;
    if (switched) state.operation_id=operation.id;
    if (switched && identity) identity.operation_id=operation.id;
    metadata.workspacePreparation={...previous,operation_id:state.operation_id??previous.operation_id,state,
      ...(identity?{identity:JSON.stringify(identity)}:{})};
    metadata.workflowRef=next??null;
    try { if (typeof save==='function') await save(); }
    catch (error) { metadata.workspacePreparation=previous; metadata.workflowRef=previous.state.workflow_ref; throw error; }
    remember?.({...state,previous_workflow_ref:previous.state.workflow_ref});
  },
  uncertainCode:'ACCESS_MANAGE_UNCONFIRMED',
  inspectInstruction:'Inspect the original access management receipt and the current Studio view before making more changes.',
};

export function makeAccessCode(task,operate,verifyOnly=false) {
  const args=[makeStudioReceipt,accessSession,operate];
  return verifyOnly ? makeStudioVerifyCode(runAccess,task,...args) : makeStudioBrowserCode(runAccess,task,...args);
}

async function runAccess(page,task,runtime,_poll,_evaluate,makeReceipt,session,operate) {
  const actionKey=task.actionKey;
  try {
    // Pause browser-side validation only while Playwright delivers a native context click.
    const key=JSON.stringify(task.operationId);
    let response=await page.evaluate(`(() => {
      let sendPoint;
      const pointReady=new Promise(resolve=>{sendPoint=resolve;});
      const result=Promise.resolve().then(()=>(${session})((${runtime})(${JSON.stringify(task)}),${JSON.stringify(task)},${operate},
        (entry,point)=>new Promise(resolve=>{
          entry.pointer={resume:resolve,result};
          sendPoint({point});
        })));
      return Promise.race([result,pointReady]);
    })()`);
    if (response.point) {
      let clicked=false;
      try {
        await page.mouse.click(response.point.x,response.point.y,{button:'right'});
        clicked=true;
      } catch {}
      response=await page.evaluate(`(() => {
        const entry=globalThis.__loginomDockPreparationV1.accessManagement.get(${key});
        const {resume,result}=entry.pointer;
        delete entry.pointer;
        resume(${clicked});
        return result;
      })()`);
    }
    return makeReceipt(task,{actionKey,...response});
  } catch {
    return makeReceipt(task,{actionKey,status:'AMBIGUOUS',effectPossible:task.writable,cleanupComplete:false,
      code:'ACCESS_MANAGE_UNCONFIRMED'});
  }
}

async function accessSession(ui,task,operate,requestPointer) {
  const {writable,parameters,operationId}=task;
  const prep=globalThis.__loginomDockPreparationV1;
  const entries=prep?.accessManagement??new Map();
  const old=entries.get(operationId);
  let entry=old, context=old?.context;
  const finish=(status,details={})=>({status,...details});
  const refuse=code=>{throw Error(code);};
  const active=()=>context.controller.Node?.data?.node;
  const guard=(routes=entry.routes)=>{
    const {app,prepare,owner,main,conn,pkg,card,tab,controller}=context;
    const path=pkg.PackageFileName ? '/'+pkg.PackageFileName.replaceAll('\\','/').replace(/^\/+/, '') : null;
    if (Date.now()>=task.deadline || location.origin!==task.origin || location.pathname!==task.pathname
      || globalThis.__loginomDockPreparationV1!==prep || prep.document!==document || prep.stepActivation
      || prep.receipts.get(task.sourceOperation)!==prepare || prepare.stepSession!==owner
      || prep.connectionGuard?.get(task.sessionId)?.pending
      || [...prep.receipts.values()].some(r=>r.restore?.pending || r.restore?.replaced)
      || app.Version!==task.build || main.FMapTree.FServerConnection!==conn || conn.Connected!==true
      || main.FReconnecting===true || conn.Session!==owner.nativeSession || conn.FRemoteSession!==owner.remote
      || conn.FSession!==owner.local || conn.UserName!==task.account || (writable && pkg.ReadOnly!==false)
      || path!==task.packagePath || main.Items.Workspace.getActiveTab()!==card || card.Controller!==controller
      || card.tab.el.dom!==tab || !ui.visible(tab) || !tab.classList.contains('x-tab-active')
      || !routes.has(active())) refuse('ACCESS_WORKSPACE_CHANGED');
  };
  const wait=async (check,label,ms=3800)=>{
    const limit=Math.min(Date.now()+ms,task.deadline-150);
    do {
      guard();
      const result=await check();
      if (result!==null && result!==undefined && result!==false) return result;
      await new Promise(resolve=>setTimeout(resolve,35));
    } while (Date.now()<limit);
    refuse(label);
  };
  const readStoreRows=(store,{maxItems=200}={})=>{
    const result=ui.readCompleteStoreRows(store,{maxItems});
    // Studio fills these client-side lists without ever issuing a store load.
    if (result.reason!=='store_not_loaded' || store.isLoaded?.()!==false
      || store.loadCount!==0 || store.isLoading?.()!==false) return result;
    const collection=store.getData?.(), items=collection?.items;
    const count=store.getCount?.(), total=store.getTotalCount?.();
    if (!Array.isArray(items) || items.length!==count || !(total>=0 && total<=count) || count>maxItems)
      return result;
    const source=collection.getSource?.();
    if (source) {
      if (!Array.isArray(source.items) || source.items.length!==count) return result;
      const remaining=new Set(source.items);
      if (!items.every(record=>remaining.delete(record)) || remaining.size) return result;
    } else if (store.isFiltered?.()===true) return result;
    return {complete:true,reason:null,items:[...items]};
  };
  const matching=(name,root)=>{
    const floating=/^(?:msgbox|mn)(?:;|$)/.test(name);
    return ui.one(ui.all('[data-tid]',root).filter(el=>{
      const tid=el.getAttribute('data-tid');
      if (floating) return tid?.replace(/^(msgbox|mn)-\d+(?=;|$)/,'$1')===name;
      return tid===name || tid?.endsWith(';'+name);
    }),name);
  };
  const popup=name=>{
    entry.expectedDialogs.add(name);
    const el=matching(name)??(name==='msgbox'
      ? (matching('msgbox;cnt;cnt;cmp')??matching('msgbox;cnt;cnt')??matching('msgbox;p.h')??matching('msgbox;p.h;p.t'))
        ?.closest('.x-window,.x-message-box,[role="dialog"]')
      : null);
    if (el) entry.dialogs.add(el);
    return el;
  };
  const ready=(modal=null,menu=null)=>{
    const overlay=ui.classifyOverlays({prep,expectedModal:modal});
    const owns=root=>[...entry.dialogs].some(el=>el===root || el.contains(root) || root.contains(el));
    const view=context.controller.FController?.FView?.el?.dom;
    const masked=overlay.blockingMasks.some(el=>{
      const backdrop=el.matches('.x-mask:not(.x-mask-msg):not(.bg-mask-message)') && !ui.text(el);
      const dimmed=modal && !modal.contains(el) && view?.contains(el)
        && el.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)');
      return !backdrop && !dimmed;
    });
    return !masked && (modal ? overlay.foreignDialogs.every(owns) : !overlay.dialogs.length)
      && overlay.menus.every(el=>el===menu || menu?.contains(el));
  };
  const unavailable=(el,cmp=ui.native(el))=>!ui.visible(el) || el.disabled===true
    || cmp?.isDisabled?.()===true || cmp?.disabled===true
    || Boolean(el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]'));
  const click=(el,{modal=null,menu=null,effect=false}={})=>{
    guard();
    if (unavailable(el) || !ready(modal,menu))
      refuse('ACCESS_CONTROL_UNAVAILABLE');
    if (effect) entry.effect=true;
    el.click();
  };
  const press=(root,name,options)=>click(matching(name,root),options);
  const contextMenu=async (target,name)=>{
    const point=await wait(()=>{
      if (!ui.visible(target) || !ready()) return null;
      const box=target.getBoundingClientRect();
      const x=box.x+box.width/2, y=box.y+box.height/2;
      return target.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
    },'ACCESS_CONTEXT_TARGET_UNAVAILABLE');
    if (!await requestPointer(entry,point)) refuse('ACCESS_CONTEXT_CLICK_FAILED');
    const control=await wait(()=>matching(name),'ACCESS_CONTEXT_MENU_UNAVAILABLE');
    const root=matching('mn');
    const menu=root?.matches('.x-menu,[role="menu"]') && root.contains(control)
      ? root : control.closest('.x-menu,[role="menu"]');
    entry.menu=menu;
    return {control,menu};
  };
  const navigate=async node=>{
    guard();
    if (active()===node) return;
    const navigationReady=()=>ready() && ![...entry.dialogs].some(ui.visible);
    await wait(navigationReady,'ACCESS_NAVIGATION_BLOCKED');
    const record=await wait(()=>{
      const current=context.controller.FMapStore?.GetNodeByRef(node);
      return current?.data?.node===node && navigationReady() ? current : null;
    },'ACCESS_NAVIGATION_UNAVAILABLE');
    entry.routes.add(node);
    await context.controller.DoShowNode(record);
    await wait(()=>active()===node,'ACCESS_NAVIGATION_UNCONFIRMED');
  };
  const canvas=()=>context.controller.FController instanceof context.app.ModelForm
    && context.controller.FController.FDiagram?.FmxGraph?.container===matching(context.prefix+';ModelForm;cmpDiagram')
    && Boolean(matching(context.prefix+';ModelForm;cmpDiagram'));
  const close=async (dialog,button='btnCancel')=>{
    if (!ui.visible(dialog)) return;
    click(typeof button==='string' ? matching(button,dialog) : button,{modal:dialog});
    await wait(()=>!ui.visible(dialog),'ACCESS_DIALOG_OPEN');
  };
  const restore=async()=>{
    guard();
    if (ui.visible(entry.menu)) {
      ui.native(entry.menu)?.hide?.();
      await wait(()=>!ui.visible(entry.menu),'ACCESS_NAVIGATION_BLOCKED');
    }
    // Keep nested prompts in DOM order, including expected windows that were not yet tracked.
    const windows=ui.classifyOverlays({prep}).dialogs.filter(dialog=>entry.dialogs.has(dialog)
      || (entry.expectedDialogs.has('msgbox')
        && ui.all('[data-tid]',dialog).some(el=>/^msgbox(?:-\d+)?;/.test(el.getAttribute('data-tid')??'')))
      || entry.expectedDialogs.has(dialog.getAttribute('data-tid')?.split(';').at(-1)));
    const dialogs=new Set([...entry.dialogs].filter(dialog=>ui.visible(dialog) && !windows.includes(dialog)));
    for (const dialog of windows) {
      dialogs.add(dialog);
      entry.dialogs.add(dialog);
    }
    for (const dialog of [...dialogs].reverse()) {
      if (!ui.visible(dialog)) continue;
      const button=await wait(()=>{
        if (!ui.visible(dialog)) return true;
        const dismiss=['btnCancel','msgbox;tlb;cancel','msgbox;tlb;no','msgbox;tlb;ok']
          .map(name=>matching(name,dialog)).find(Boolean)??ui.one(ui.all('.x-tool-close',dialog));
        return dismiss && ready(dialog) && !unavailable(dismiss) ? dismiss : null;
      },'ACCESS_DIALOG_OPEN');
      if (button!==true) await close(dialog,button);
    }
    if (entry.restoreView) {
      guard();
      await entry.restoreView({click,wait});
      delete entry.restoreView;
    }
    await wait(()=>ready(),'ACCESS_NAVIGATION_BLOCKED');
    await navigate(entry.returnTo);
    return await wait(()=>ready() && (entry.returnTo===context.pkg || canvas()),'ACCESS_SCENARIO_NOT_READY');
  };
  const output={document_id:parameters.document_id,
    ...(parameters.workflow_id===undefined ? {} : {workflow_id:parameters.workflow_id}),
    ...(parameters.change ? {kind:parameters.change.kind} : {action:parameters.action})};
  try {
    if (task.verifyOnly) {
      if (!entry || !context) return finish('AMBIGUOUS',{code:'ACCESS_CHECKPOINT_UNAVAILABLE',cleanupComplete:false});
      guard();
      if (entry.result && active()===entry.returnTo && (entry.returnTo===context.pkg || canvas()) && ready()
        && ![...entry.dialogs].some(ui.visible)) return entry.result;
      if (!entry.effect && await restore()) return finish('NOT_APPLIED',{code:'ACCESS_NOT_APPLIED'});
      return finish('AMBIGUOUS',{code:'ACCESS_UNCONFIRMED',effectPossible:entry.effect,cleanupComplete:false});
    }
    if (entry) refuse('ACCESS_CHECKPOINT_UNAVAILABLE');
    if (task.workflowRef===null) {
      const app=globalThis.bg?.app;
      const main=app?.Application?.FInstance?.FMainForm;
      const conn=main?.FMapTree?.FServerConnection;
      const prepare=prep?.receipts?.get(task.sourceOperation);
      const owner=prepare?.stepSession;
      const pkg=prepare?.packageNode;
      const card=main?.Items?.Workspace?.getActiveTab?.();
      const controller=card?.Controller;
      const {prefix,tab_tid}=task.packageTab;
      const tab=ui.one(ui.exact(tab_tid),'active package tab');
      if (prep?.id!==task.documentId || prepare?.phase!=='verified' || prepare.workflowId!==null
        || !owner || !conn?.Session || owner.connection!==conn || owner.account!==task.account
        || JSON.parse(prepare.request??'null')?.session!==task.sessionId || !pkg || !controller
        || !tab || tab!==prepare.tab || (prepare.boundPackagePath!==undefined && prepare.boundPackagePath!==task.packagePath))
        refuse('ACCESS_WORKSPACE_CHANGED');
      context={prep,app,prepare,owner,main,conn,pkg,card,tab,controller,prefix,workflow:null};
      const routes=new Set([pkg]);
      guard(routes);
      entry={context,routes,returnTo:pkg,dialogs:new Set(),expectedDialogs:new Set(),effect:false};
    } else {
      context=ui.requireSession({writable});
      entry={context,routes:new Set([context.workflow]),returnTo:context.workflow,dialogs:new Set(),
        expectedDialogs:new Set(),effect:false};
    }
    if ((context.workflow && !canvas()) || !ready()) return finish('NOT_APPLIED',{code:'ACCESS_WORKSPACE_BUSY'});
    prep.accessManagement=entries;
    if (entries.size>=128) entries.delete(entries.keys().next().value);
    entries.set(operationId,entry);
    const fields=await operate({ui,task,context,entry,active,guard,wait,matching,popup,ready,click,press,navigate,close,canvas,refuse,unavailable,readStoreRows,contextMenu});
    if (!await restore()) refuse('ACCESS_SCENARIO_NOT_READY');
    entry.result=finish('SUCCEEDED',{output:{...output,applied:entry.effect,...fields},effectPossible:entry.effect});
    return entry.result;
  } catch (error) {
    let clean=!entry;
    try { if (entry && context) clean=await restore(); } catch {}
    const effectPossible=entry?.effect===true;
    const code=/^(?:ACCESS|DERIVED)_[A-Z_]+$/.test(error.message) ? error.message : 'ACCESS_UNCONFIRMED';
    const result=finish(!effectPossible && clean ? 'NOT_APPLIED' : 'AMBIGUOUS',{code,effectPossible,cleanupComplete:clean});
    if (entry && clean && !effectPossible) entry.result=result;
    return result;
  }
}
