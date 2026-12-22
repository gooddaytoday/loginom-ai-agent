export async function runCollaborationShare(page, task, runtime, _poll, evaluate, surface, receipt) {
  const step = (stage, extra={}) => evaluate(page,task,runtime,surface,{task,stage,...extra});
  let result = await step(task.verifyOnly?'verify':'open');
  if (result.point) {
    let clickFailed = false;
    try { await page.mouse.click(result.point.x,result.point.y); }
    catch { clickFailed=true; }
    result=await step('afterCopy',{clickFailed});
  }
  if (result.escape) {
    await page.keyboard.press('Escape');
    result=await step('afterEscape');
  }
  return receipt(task,{actionKey:task.actionKey,...result,output:{...result.output,package_saved:false}});
}

export async function shareSurface(rt,{task,stage,clickFailed},parse,patterns) {
  const {need,one,exact,inside,native,visible,text,classifyOverlays}=rt;
  const q=task.parameters;
  const prep=globalThis.__loginomDockPreparationV1;
  const source=prep?.receipts?.get(task.sourceOperation);
  const pkg=source?.packageNode, owner=source?.stepSession;
  const app=globalThis.bg?.app, main=app?.Application?.FInstance?.FMainForm;
  const workspace=main?.Items?.Workspace, store=main?.FMapStore;
  const path=()=>pkg?.PackageFileName?'/'+pkg.PackageFileName.replaceAll('\\','/').replace(/^\/+/, ''):null;
  const guard=()=>{
    need(Date.now()<task.deadline && prep===globalThis.__loginomDockPreparationV1
      && prep?.document===document && prep.id===task.documentId && prep.receipts.get(task.sourceOperation)===source
      && source?.phase==='verified' && source.packageNode===pkg && source.stepSession===owner
      && source.workflowId===task.workflowRef?.workflow_id
      && JSON.parse(source.request).session===task.sessionId && !prep.stepActivation
      && !prep.connectionGuard?.get(task.sessionId)?.pending
      && ![...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced)
      && location.origin===task.origin && location.pathname===task.pathname && globalThis.bg?.app===app
      && app?.Version===task.build && app.Application?.FInstance?.FMainForm===main
      && main.Items.Workspace===workspace && main.FReconnecting!==true && main.FMapStore===store
      && owner?.connection===main.FMapTree?.FServerConnection && owner.account===task.account
      && owner.connection.UserName===task.account && owner.connection.Connected===true
      && owner.nativeSession && owner.connection.Session===owner.nativeSession
      && owner.connection.FRemoteSession===owner.remote && owner.connection.FSession===owner.local
      && path()===task.packagePath
      && (source.boundPackagePath===undefined || path()===source.boundPackagePath),
    'SHARE_WORKSPACE_CHANGED');
  };
  const chain=(node)=>{
    const parents=[];
    for (;node && parents.length<40 && !parents.includes(node);node=node.ParentNode) parents.push(node);
    return parents;
  };
  const active=()=>{
    const card=workspace.getActiveTab(), record=card?.Controller?.Node;
    const tab=card?.tab?.el?.dom;
    const tid=tab?.getAttribute('data-tid');
    const suffix=tid?.match(/;tb(-\d+)?$/);
    need(suffix && visible(tab) && tab.classList.contains('x-tab-active'),'SHARE_ACTIVE_TAB_UNAVAILABLE');
    return {card,record,node:record?.data?.node,tid,prefix:'MF;TF'+(suffix[1]??'')};
  };
  const same=(a,b)=>a.card===b.card && a.node===b.node && a.tid===b.tid;
  const form=prefix=>one(exact(prefix+';ShareForm'));
  const button=prefix=>one(exact(prefix+';share'));
  const menu=prefix=>one([...exact('share;mn'),...exact(prefix+';share;mn')]);
  const unmaskedTab=(mask,prefix)=>{
    const tid=mask.getAttribute('data-tid');
    return mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)')
      && (tid===prefix || tid?.startsWith(prefix+';'))
      && native(mask)?.isMasked?.()===false;
  };
  const hasBlockingMask=(overlays,prefix)=>overlays.blockingMasks.some(mask=>{
    if (unmaskedTab(mask,prefix)) return false;
    return !(mask.matches('.x-mask:not(.x-mask-msg)') && !text(mask)
      && mask.parentElement!==document.body && mask.parentElement?.getAttribute('data-tid')!=='MF');
  });
  const clear=()=>{
    const {prefix}=active();
    const overlays=classifyOverlays({prep});
    return !overlays.dialogs.length && !overlays.menus.length
      && !hasBlockingMask(overlays,prefix) && !menu(prefix);
  };
  const ownedOnly=(overlays,panel,shareMenu,toast)=>{
    need(overlays.menus.every(item=>item===shareMenu)
      && overlays.dialogs.every(item=>item===toast || item===panel),'SHARE_UI_BLOCKED');
    if (panel && shareMenu) need(shareMenu.contains(panel),'SHARE_UI_BLOCKED');
  };
  const wait=async (check,code,ms=3500)=>{
    const until=Math.min(task.deadline,Date.now()+ms);
    do {
      guard();
      const value=check();
      if (value) return value;
      const remaining=until-Date.now();
      if (remaining<=0) break;
      await new Promise(resolve=>setTimeout(resolve,Math.min(30,remaining)));
    } while (Date.now()<until);
    throw Error(typeof code==='function'?code():code);
  };
  const maskTimeout=(prefix,code)=>()=>hasBlockingMask(classifyOverlays({prep}),prefix)?'SHARE_UI_BLOCKED':code;
  const call=async fn=>{
    let timer;
    try {
      return await Promise.race([
        Promise.resolve(fn()),
        new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('SHARE_UNCONFIRMED')),
          Math.max(0,Math.min(5000,task.deadline-Date.now())));}),
      ]);
    } finally { clearTimeout(timer); }
  };
  const part=(panel,name)=>inside(panel,'ShareForm;'+name)
    ?? inside(panel,panel.getAttribute('data-tid')+';'+name);
  const disabled=element=>Boolean(element.disabled || native(element)?.disabled
    || element.closest('.x-btn-disabled,.x-item-disabled,[aria-disabled="true"]'));
  const field=(panel,name)=>{
    const wrapper=part(panel,'txt'+name+'Url');
    return wrapper?.matches('input')?wrapper:wrapper && one(rt.all('input',wrapper));
  };
  const select=async original=>{
    let record=store?.GetNodeByRef(pkg);
    need(record?.data?.node===pkg,'SHARE_TARGET_NOT_FOUND');
    const names=async node=>[].concat(await call(()=>node.GetNodeName()));
    let unit=task.moduleId;
    if (task.moduleTarget && !unit) {
      const preparedWorkflow=source.nodeTargetWorkflowNode??source.stepWorkflowNode;
      for (const node of [original.node,preparedWorkflow]) {
        const child=chain(node).find(n=>n.ParentNode===pkg);
        unit=child && (await names(child)).find(name=>/^Unit[0-9]+$/.test(name));
        if (unit) break;
      }
    }
    need(!task.moduleTarget || unit,'SHARE_MODULE_REQUIRED');
    const segments=[task.moduleTarget?unit:null,task.targetSuffix].filter(Boolean);
    for (const segment of segments) {
      if (!record.isExpanded()) await call(()=>record.expandAsync());
      await wait(clear,'SHARE_UI_BLOCKED');
      const parent=record.data.node;
      const children=record.childNodes.filter(child=>child.data.node?.ParentNode===parent);
      const matched=await Promise.all(children.map(async child=>(await names(child.data.node)).includes(segment)));
      const child=one(children.filter((_,index)=>matched[index]));
      need(child,'SHARE_TARGET_NOT_FOUND');
      record=child;
    }
    guard();
    need(clear() && same(active(),original),'SHARE_WORKSPACE_CHANGED');
    return {record,targetPath:segments.join('/')};
  };

  let state=source?.collaborationShare;
  const finish=async (result,escaped=false)=>{
    guard();
    const current=active();
    if (state.target) need(same(current,state.target),'SHARE_WORKSPACE_CHANGED');
    const prefix=current.prefix;
    const panel=state.clicked && form(prefix);
    const shareMenu=state.clicked && menu(prefix);
    if (!escaped && (panel || shareMenu)) {
      ownedOnly(classifyOverlays({prep}),panel,shareMenu);
      button(prefix)?.click();
      if (form(prefix) || menu(prefix)) {
        state.pendingResult=result;
        return {escape:true};
      }
    }
    await wait(()=>!form(prefix) && !menu(prefix) && clear(),'SHARE_UI_BLOCKED');
    if (state.original && !same(active(),state.original)
      && (q.return_to_scenario || result.status!=='SUCCEEDED')) {
      const {card,record,node}=state.original;
      if (card.Controller?.Node?.data?.node===node && workspace.items?.contains?.(card))
        await call(()=>workspace.setActiveTab(card));
      else await call(()=>main.ShowNode(record));
      await wait(()=>same(active(),state.original) && clear(),'SHARE_RETURN_UNCONFIRMED');
    }
    state.final=active();
    if (result.status==='SUCCEEDED' && result.output.share_available) {
      result.output.returned_to_scenario=same(state.final,state.original);
    }
    state.pendingResult=null;
    state.result=result;
    return result;
  };
  const refusal=(code,cleanupComplete=true)=>({
    status:cleanupComplete?'NOT_APPLIED':'AMBIGUOUS',code,cleanupComplete,effectPossible:!cleanupComplete,
  });
  const success=output=>({status:'SUCCEEDED',output});
  try {
    guard();
    if (stage==='verify') {
      need(state?.id===task.operationId && state.result && same(active(),state.final)
        && clear() && !form(state.final.prefix),'SHARE_UNCONFIRMED');
      return state.result;
    }
    if (stage==='afterEscape') {
      need(state?.id===task.operationId && state.pendingResult,'SHARE_UNCONFIRMED');
      return await finish(state.pendingResult,true);
    }
    if (stage==='afterCopy') {
      need(state?.id===task.operationId && !state.result && same(active(),state.target),'SHARE_UNCONFIRMED');
      const panel=form(state.target.prefix);
      need(panel,'SHARE_COPY_PANEL_CLOSED');
      const overlays=classifyOverlays({prep});
      ownedOnly(overlays,panel,menu(state.target.prefix));
      need(!hasBlockingMask(overlays,state.target.prefix),'SHARE_UI_BLOCKED');
      if (clickFailed) throw Error('SHARE_COPY_UNCONFIRMED');
      let observed;
      let timer;
      try {
        observed=await Promise.race([navigator.clipboard.readText(),new Promise(resolve=>{timer=setTimeout(resolve,900);})]);
      } catch { /* Clipboard read permission is independent of the copy button. */ }
      finally { clearTimeout(timer); }
      if (typeof observed==='string' && observed!==state.copiedUrl) {
        return await finish({status:'FAILED',code:'SHARE_CLIPBOARD_MISMATCH',effectPossible:true});
      }
      return await finish(success({...state.output,copied_url:state.copiedUrl,panel_remained_open:true,
        clipboard_verified:observed===state.copiedUrl}));
    }

    const original=active();
    const packageActive=chain(original.node).includes(pkg);
    if (original.tid===task.workflowRef?.tab_tid &&
      chain(original.node).includes(source.nodeTargetWorkflowNode??source.stepWorkflowNode)) {
      rt.requireSession({writable:false,allowNested:true});
    }
    state=source.collaborationShare={id:task.operationId,original};
    need(typeof pkg?.ReadOnly==='boolean','SHARE_WORKSPACE_CHANGED');
    const package_ref={path:path(),persisted:path()!==null,read_only:pkg.ReadOnly};
    const share=button(original.prefix);
    if (q.command==='inspect_context') {
      const result=success({active_tab_tid:original.tid,package_ref:packageActive?package_ref:null,
        share_button_visible:!!share,share_button_disabled:share?disabled(share):null});
      Object.assign(state,{final:original,result});
      return result;
    }

    need(packageActive,'SHARE_PACKAGE_CONTEXT_REQUIRED');
    need(clear() && !form(original.prefix),'SHARE_UI_BLOCKED');
    if (package_ref.persisted && task.targetKind) {
      const {record,targetPath}=await select(original);
      state.targetPath=targetPath;
      if (record.data.node!==original.node) {
        state.navigationPending=true;
        await call(()=>main.ShowNode(record));
        state.navigationPending=false;
        state.navigated=true;
        await wait(()=>active().node===record.data.node && clear(),'SHARE_TARGET_NOT_FOUND');
      }
    }
    state.target=active();
    const {prefix}=state.target;
    const checkOpenContext=()=>{
      need(same(active(),state.target),'SHARE_WORKSPACE_CHANGED');
      need(clear() && !form(prefix),'SHARE_UI_BLOCKED');
    };
    const readyButton=()=>{
      const control=button(prefix);
      return control && rt.hitPoint(control)?control:null;
    };
    const openMenu=control=>{
      guard();
      checkOpenContext();
      state.clicked=true;
      control.click();
    };
    openMenu(await wait(()=>{
      checkOpenContext();
      return readyButton();
    },'SHARE_BUTTON_UNAVAILABLE',1000));
    // ExtJS can ignore clicks while a new tab initializes or just after closing the menu.
    const retryDelay=300;
    let retryAt=Date.now()+retryDelay;
    let retriesLeft=5;
    const retryOpen=(response)=>{
      if (response) retriesLeft=0;
      if (retriesLeft>0 && Date.now()>=retryAt && clear()) {
        const control=readyButton();
        if (!control) return;
        openMenu(control);
        retriesLeft--;
        retryAt=Date.now()+retryDelay;
      }
    };

    if (!package_ref.persisted) {
      const notice=await wait(()=>{
        need(same(active(),state.target),'SHARE_WORKSPACE_CHANGED');
        const panel=form(prefix);
        const overlays=classifyOverlays({prep});
        const toast=one(overlays.errorDialogs.filter(element=>{
          const tid=element.getAttribute('data-tid')??'';
          return /^toast(?:-\d+)?$/.test(tid) && native(element)?.$className==='Ext.window.Toast';
        }));
        const shareMenu=menu(prefix);
        ownedOnly(overlays,panel,shareMenu,toast);
        retryOpen(panel || shareMenu || toast);
        if (!toast) return null;
        const tid=toast.getAttribute('data-tid');
        const notice_heading=text(inside(toast,tid+';p.h;p.t'));
        const notice_text=text(inside(toast,tid+';cnt;cnt;MessagesView'))||text(inside(toast,tid+';cnt;cnt;cmp'));
        if (!notice_heading || !notice_text) return null;
        need(notice_heading==='Ошибка' && notice_text==='Текущий пакет не сохранён','SHARE_DRAFT_UNCONFIRMED');
        need(!panel || !field(panel,'Absolute')?.value && !field(panel,'Relative')?.value,'SHARE_DRAFT_UNCONFIRMED');
        const close=inside(toast,tid+';p.h;close');
        need(close && !disabled(close),'SHARE_DRAFT_UNCONFIRMED');
        close.click();
        return {notice_heading,notice_text};
      },maskTimeout(prefix,'SHARE_DRAFT_UNCONFIRMED'));
      const output={...notice,package_ref,share_available:false,saved:false,
        absolute_url:null,relative_url:null,has_relative_url:false};
      return await finish(q.command==='copy'?
        {...refusal('SHARE_DRAFT_UNSAVED'),output:{...output,package_saved:false}}:success(output));
    }

    let emptySince=null;
    let closingEmpty=false;
    const fields=await wait(()=>{
      need(same(active(),state.target),'SHARE_WORKSPACE_CHANGED');
      const overlays=classifyOverlays({prep});
      const panel=form(prefix);
      const shareMenu=menu(prefix);
      ownedOnly(overlays,panel,shareMenu);
      if (closingEmpty) {
        if (!panel && !shareMenu && clear()) {
          closingEmpty=false;
          emptySince=null;
          retryAt=Date.now()+retryDelay;
        }
        return null;
      }
      if (!panel && !shareMenu) {
        emptySince=null;
        retryOpen(false);
        return null;
      }
      if (hasBlockingMask(overlays,prefix)) {
        emptySince=null;
        return null;
      }
      const absolute=panel && field(panel,'Absolute'), relative=panel && field(panel,'Relative');
      if (absolute?.value && (!relative || relative.value)) return {panel,absolute,relative};
      if (absolute?.value || relative?.value) {
        emptySince=null;
        return null;
      }
      emptySince??=Date.now();
      // On a fresh tab, an opened Share menu can stay empty until it is reopened.
      if (retriesLeft>0 && Date.now()-emptySince>=350) {
        closingEmpty=true;
        const nativeMenu=native(shareMenu);
        if (typeof nativeMenu?.hide==='function') nativeMenu.hide();
        else button(prefix)?.click();
      }
      return null;
    },maskTimeout(prefix,'SHARE_FORM_UNAVAILABLE'));
    const {panel,absolute,relative}=fields;
    need(absolute.readOnly && (!relative || relative.readOnly),'SHARE_FIELDS_UNVERIFIED');
    const parsed=parse(absolute.value,task.origin,task.account,patterns);
    const personal=relative && parse(relative.value,task.origin,task.account,patterns);
    need(parsed?.package_path===package_ref.path
      && (!relative || personal?.package_path===package_ref.path && personal.target_path===parsed.target_path)
      && (!task.targetKind || (task.targetKind===parsed.target_kind && state.targetPath===parsed.target_path)),
    'SHARE_FIELDS_UNVERIFIED');
    const output={package_ref,share_available:true,saved:true,absolute_url:absolute.value,
      relative_url:relative?.value??null,has_relative_url:!!relative,inputs_readonly:true,
      target_kind:parsed.target_kind,target_path:parsed.target_path};

    if (q.command==='read') return await finish(success(output));
    if (q.link_kind==='relative' && !relative)
      return await finish({...refusal('SHARE_RELATIVE_URL_UNAVAILABLE'),output:{package_saved:false}});
    const relativeCopy=q.link_kind==='relative';
    const copy=part(panel,relativeCopy?'btnCopyRelativeUrl':'btnCopyAbsoluteUrl');
    const point=rt.hitPoint(copy);
    need(point,'SHARE_COPY_BUTTON_UNAVAILABLE');
    Object.assign(state,{output,copiedUrl:relativeCopy?relative.value:absolute.value,copyArmed:true});
    return {point};
  } catch (error) {
    const code=/^SHARE_[A-Z_]+$/.test(error?.message)?error.message:'SHARE_UNCONFIRMED';
    if (stage==='verify' || state?.id===task.operationId && state.navigationPending) return refusal(code,false);
    if (state?.id===task.operationId && (state.clicked || state.navigated)) {
      try {
        if (stage==='afterEscape') return refusal(code,false);
        return await finish(refusal(code,!state.copyArmed));
      } catch { return refusal(code,false); }
    }
    return refusal(code);
  }
}
