// Reuse Table navigation and its output/card binding, then operate on the bound BrowseView.
export async function layoutSurface(rt,state,navigate,plan,edit,previewSample,buttons,formatKeys,isExportWarning) {
  const {step,arg,task,view}=state, q=task.parameters;
  const {requireSession,visible,all,exact,one,native,hitPoint,classifyOverlays,readCompleteStoreRows,need,text}=rt;
  const scenarioRequired={refusal:'VISUALIZER_SCENARIO_REQUIRED'};
  let session;
  try { session=requireSession({allowNested:true}); }
  catch (error) {
    if (step!=='target') throw error;
    return classifyOverlays().hasBlockingOverlay?null:scenarioRequired;
  }
  const {prepare,app,model,active,workflow,prefix}=session;
  const tag=el=>el?.getAttribute('data-tid')??'';
  const isViews=model?.constructor?.name==='ViewsForm';
  const scenarioBreadcrumb=()=>{
    const viewsRoot=model?.FView?.el?.dom;
    // requireSession already checked the active node's ParentNode chain.
    if (!isViews || active===workflow || !visible(viewsRoot) || tag(viewsRoot)!==prefix+';ViewsForm') return null;
    const base=model.FViewDescList?.[model.FActiveViewGuid]?.BaseView;
    const tableRoot=base?.constructor?.name==='BrowseView'?base.FView?.el?.dom:null;
    const overlay=classifyOverlays();
    if (overlay.foreignDialogs.length || overlay.menus.length || overlay.blockingMasks.some(el=>
      el!==tableRoot || !viewsRoot.contains(el) || !el.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)')))
      return null;
    const tid=task.workflowRef.navigation_path?.at(-1)?.tid;
    const el=tid?one(exact(tid)):null;
    return native(el)?._node?.data?.node===workflow?hitPoint(el):null;
  };
  if (step==='remember') {
    if (arg.cleanup_complete) prepare.tableLayoutProof={id:task.operationId,result:arg};
    return true;
  }
  if (step==='recover') {
    const proof=prepare.tableLayoutProof;
    need(proof?.id===task.operationId && !classifyOverlays().hasBlockingOverlay,'Table layout proof unavailable');
    const result=proof.result;
    if (result.output.returned_to_scenario || result.status==='NOT_APPLIED')
      need(await navigate(rt,{...state,step:'stable_graph'}),'Table scenario changed');
    else if (result.status==='SUCCEEDED') {
      const current=await navigate(rt,{...state,step:'target'});
      need(current?.view===result.output.view_guid && current?.port===result.output.port_guid,'Table card changed');
    }
    return result;
  }
  // Studio switches the active model asynchronously after launching Views.
  if (['inventory','card'].includes(step) && !isViews) return null;
  if (['select_node','launch'].includes(step) && model?.constructor?.name!=='ModelForm') return null;
  if (step==='breadcrumb') return (isViews?await navigate(rt,state):null)??scenarioBreadcrumb();
  if (step==='target') {
    const found=await navigate(rt,state);
    if (found) return found;
    if (scenarioBreadcrumb()) return {return_to_graph:true};
    const onGraph=active===workflow && model instanceof app.ModelForm;
    return onGraph || classifyOverlays().hasBlockingOverlay?null:scenarioRequired;
  }
  if (['stable_graph','select_node','launch','inventory','card'].includes(step))
    return navigate(rt,state);
  if (!await navigate(rt,{...state,step:'preflight'})) return null;
  const base=model.FViewDescList?.[view]?.BaseView;
  const root=base.FView.el.dom;
  const ends=(tag,suffix)=>tag===suffix || tag.endsWith(';'+suffix);
  const component=(scope,id,parent='')=>native(one(all('[data-tid]',scope)
    .filter(el=>ends(tag(el),parent?parent+';'+id:id)),id));
  const usable=cmp=>cmp && !cmp.disabled && !cmp.isDisabled?.();
  const point=cmp=>usable(cmp)?hitPoint(cmp.el?.dom):null;
  const isDisabledControlMask=(el,expectedModal)=>{
    if (!expectedModal?.contains(el) || !el.matches('.x-mask:not(.x-mask-msg)') || text(el)) return false;
    for (let cur=el.parentElement;cur && cur!==expectedModal;cur=cur.parentElement) {
      if (cur.matches?.('.x-item-disabled')) return true;
    }
    return false;
  };
  const clean=(expectedModal=null,allowWarning=false)=>{
    const o=classifyOverlays({expectedModal,ownedWizard:root});
    return !o.foreignDialogs.length && !o.menus.length
      && o.errorDialogs.every(el=>allowWarning && el===expectedModal && !el.matches('.bg-notify-msg-color-error'))
      && o.blockingMasks.every(el=>
        (el===root && el.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'))
        || isDisabledControlMask(el,expectedModal));
  };
  const columns=store=>{
    const checked=readCompleteStoreRows(store,{maxItems:10000});
    if (checked.complete) return checked.items;
    // Local editor stores can be initialized with data rather than loaded through a proxy.
    if (checked.reason!=='store_not_loaded') return null;
    const records=store?.getRange?.(), source=store?.getData?.().getSource?.();
    return Array.isArray(records) && records.length<=10000 && records.length===store.getCount()
      && (store.getTotalCount?.()??records.length)<=records.length && (!source || records.length===source.items?.length)
      ?records:null;
  };
  const snapshot=(records,sort=true)=>{
    const rows=records.map(({data:d})=>({
      name:d.Name,label:d.DisplayName??d.Name,data_type:d.DataType,visible:d.InGrid===true,pinned:d.Locked===true,
      order_index:d.Index,source_index:d.SourceColumnIndex,width:d.Width>0?d.Width:null,auto_width:!(d.Width>0),
      use_custom_format:Boolean(d.DisplayFormat),display_format:d.DisplayFormat||null,
    }));
    return sort?rows.sort((a,b)=>a.order_index-b.order_index):rows;
  };
  const formatDialog=()=>one(classifyOverlays().dialogs.filter(el=>/(?:^|;)ModalWindow_BrowseFormat(?:-\d+)?$/.test(tag(el))));
  const toolbar=id=>component(root,id);
  if (step==='export_open') {
    const button=toolbar('btnExport');
    if (!clean() || !usable(button)) return null;
    button.showMenu();
    return true;
  }
  if (step==='export_menu') {
    const button=toolbar('btnExport'), menu=button?.getMenu?.()??button?.menu;
    const o=classifyOverlays();
    if (o.foreignDialogs.length || o.blockingMasks.length || o.menus.length!==1 || o.menus[0]!==menu?.el?.dom) return null;
    return point(component(menu.el.dom,arg==='xlsx'?'mn.ch':'mn.ch-1'));
  }
  if (step==='export_warning') {
    const o=classifyOverlays();
    if (!o.dialogs.length) return null;
    const dialog=o.dialogs[0];
    const yes=component(dialog,'msgbox;tlb;yes'), no=component(dialog,'msgbox;tlb;no');
    if (o.dialogs.length!==1 || tag(dialog)!=='msgbox' || !yes || !no || !clean(dialog,true) || !isExportWarning(text(dialog)))
      return {refusal:'TABLE_LAYOUT_UNCONFIRMED'};
    const cmp=arg?yes:no;
    if (!point(cmp)) return null;
    cmp.el.dom.click();
    return {handled:true};
  }
  if (step==='export_warning_closed') return clean();
  if (step==='export_done') {
    if (!clean()) return null;
    const toast=classifyOverlays().infoToasts.find(el=>ends(tag(el),'BrowseView;toast') || tag(el)==='toast');
    if (!toast) return true;
    const close=one(all('[data-tid]',toast).filter(el=>ends(tag(el),'toast;p.h;close')));
    if (hitPoint(close)) close.click();
    return null;
  }
  if (step==='format_open') return clean()?point(toolbar('btnDataGridFormat')):null;
  const dlg=formatDialog();
  if (step==='cancel' || step==='apply') {
    if (dlg && clean(dlg)) return point(component(dlg,step==='apply'?'btnApply':'btnCancel'));
    return null;
  }
  if (step==='format_closed') return !dlg && clean();
  if (step==='draft') {
    if (!dlg || !clean(dlg)) return null;
    const ctrl=native(dlg)?.Controller?.FModalWindowContent;
    const grid=component(dlg,'grdFields'), store=grid?.getStore?.();
    const records=columns(store);
    if (!ctrl?.FFormatPanelController || !records) return null;
    const cmp=(id,parent)=>component(dlg,id,parent);
    const selection=grid.getSelectionModel();
    const invalid=()=>{throw Error('TABLE_FORMAT_INVALID');};
    const select=record=>{
      selection.select(record,false);
      if (selection.getSelection()[0]!==record || selection.getSelection().length!==1) invalid();
    };
    const set=(field,value)=>{
      if (!usable(field) || typeof field.setValue!=='function') invalid();
      field.setValue(value);
      if (field.getValue?.()!==value) invalid();
    };
    const resetFormat=record=>{
      const panel=ctrl.FFormatPanelController;
      if (typeof panel.GridUpdateContext==='function') {
        panel.GridUpdateContext(()=>{
          store.beginUpdate();
          try { record.set('DisplayFormat',''); }
          finally { store.endUpdate(); }
        });
      } else {
        record.set('DisplayFormat','');
      }
      ctrl.UpdateDisabledResetFormats?.();
    };
    const run=async(handler,...args)=>{
      need(typeof ctrl[handler]==='function','Format command unavailable');
      await ctrl[handler](...args);
    };
    try {
      if (arg.restore) await run('RestoreFieldOrderHandler');
      if (arg.rows && !arg.restore) {
        const getOrder=()=>store.getRange().map(rec=>rec.data.Name);
        for (const [index,row] of arg.rows.entries()) {
          let current=getOrder().indexOf(row.name);
          need(current>=index,'Format order changed');
          const record=records.find(rec=>rec.data.Name===row.name);
          while (current>index) {
            select(record);
            await run('MoveSelectedRecords',[record],-1);
            need(getOrder().indexOf(row.name)===--current,'Format move unconfirmed');
          }
        }
      }
      if (arg.rows?.every(row=>row.visible) && records.some(rec=>!rec.data.InGrid)) await run('ShowAllFieldsHandler');
      for (const row of arg.rows??[]) {
        const rec=records.find(rec=>rec.data.Name===row.name);
        if (rec.data.InGrid!==row.visible) {
          const field=grid.getView();
          // colInAll is the Format dialog's own visibility action.
          if (!field.getNode(rec) && grid.ensureVisible) {
            await new Promise((resolve,reject)=>{
              const timer=setTimeout(resolve,1000);
              try {
                grid.ensureVisible(rec,{callback:()=>{clearTimeout(timer);resolve();}});
              } catch (error) {
                clearTimeout(timer);
                reject(error);
              }
            });
          }
          const icon=field.getNode(rec)?.querySelectorAll('td[data-columnid="colInAll"]')[0]
            ?.querySelectorAll('.x-action-col-icon')[0];
          need(rt.visible(icon),'Format visibility control unavailable');
          icon.click();
          need(rec.data.InGrid===row.visible,'Format visibility change unconfirmed');
        }
      }
      if (arg.options?.reset_all_widths) await run('ResetWidthsHandler');
      if (arg.options?.reset_all_formats) await run('ResetFormatsHandler');
      const resets={
        ...(arg.options?.reset_all_widths && {width:null,auto_width:true}),
        ...(arg.options?.reset_all_formats && {display_format:null,use_custom_format:false}),
      };
      const edits=new Map();
      const samples=[];
      for (const patch of arg.options?.columns??[]) {
        const record=records.find(rec=>rec.data.Name===patch.column);
        const edited=edit({cmp,record,select,set,resetFormat},patch,formatKeys);
        const sample=await previewSample({cmp,panel:ctrl.FFormatPanelController,record,set},patch,edited);
        edits.set(patch.column,edited.expected);
        if (sample.sampleValue!==undefined || sample.sampleResult!==undefined) {
          samples.push({column:patch.column,
            ...(sample.sampleValue!==undefined?{sample_value:sample.sampleValue}:{}),
            ...(sample.sampleResult!==undefined?{sample_result:sample.sampleResult}:{})});
        }
      }
      // Format flushes the active controls to the store on selection change or Apply.
      const staged=snapshot(store.getRange(),false).map(row=>({...row,...resets,...edits.get(row.name)}));
      const draft=[...staged.filter(row=>row.pinned),...staged.filter(row=>!row.pinned)]
        .map((row,order_index)=>({...row,order_index}));
      const verify=Object.fromEntries(draft.map(row=>{
        const edited=edits.get(row.name)??{};
        return [row.name,{
          width:Boolean(arg.options?.reset_all_widths || Object.hasOwn(edited,'width')),
          format:Boolean(arg.options?.reset_all_formats || Object.hasOwn(edited,'display_format')),
        }];
      }));
      return {samples,draft,verify};
    } catch (error) {
      if (error.message==='TABLE_FORMAT_INVALID') return {refusal:error.message};
      throw error;
    }
  }
  if (!clean()) return null;
  const records=columns(base.ViewColumnsStore);
  if (!records) return null;
  const rows=snapshot(records);
  const flags=Object.fromEntries(Object.entries(buttons).map(([key,id])=>[key,toolbar(id)?.pressed]));
  if (Object.values(flags).some(value=>typeof value!=='boolean')
    || new Set(rows.map(row=>row.name)).size!==rows.length) return null;
  if (step==='state') return {rows,flags,plan:plan(rows,flags,q,formatKeys)};
  if (step==='flag') return point(toolbar(buttons[arg]));
  if (step==='pin') {
    const grid=base.Items.grdData;
    const part=arg.pinned?grid.normalGrid:grid.lockedGrid;
    const hdr=part?.headerCt;
    const col=hdr?.getGridColumns?.().find(col=>col.dataIndex===arg.name && rt.visible(col.el?.dom));
    if (!col) return null;
    hdr.showMenuBy(null,col.el.dom,col);
    const menu=hdr.getMenu(), item=menu.getComponent(arg.pinned?'lockItem':'unlockItem');
    const target=point(item);
    if (!target) {
      menu.hide();
      return {refusal:'TABLE_LAYOUT_INVALID'};
    }
    return target;
  }
}

export async function runTableLayout(page,task,runtime,poll,evaluate,surface,receipt,download,signature) {
  const q=task.parameters;
  let port,view,opened=false,editor=false,changed=false,returned=false,stage='target',browserTask=task;
  const step=(name,arg)=>{
    stage=name;
    return evaluate(page,browserTask,runtime,surface,{task:browserTask,step:name,arg,port,view});
  };
  const wait=(fn,cleanup=false)=>poll(page,browserTask.deadline-(cleanup?0:5000),fn,{label:'Table '+stage});
  const get=(name,arg,cleanup=false)=>wait(()=>step(name,arg),cleanup);
  const mark=()=>{changed=true;};
  const click=async(name,arg,mutates=false,cleanup=false)=>{
    const point=await get(name,arg,cleanup);
    if (point.refusal) throw Error(point.refusal);
    if (mutates) mark();
    await page.mouse.click(point.x,point.y,point.clickCount?{clickCount:point.clickCount}:undefined);
  };
  const back=async()=>{
    if (!await step('stable_graph')) await click('breadcrumb',null,false,true);
    await get('stable_graph',null,true);
    returned=true;
  };
  const outcome=(status,output={},code=null,cleanupComplete=true)=>receipt(task,{
    actionKey:task.actionKey,status,output,effectPossible:changed,cleanupComplete,code,
    phase:status==='SUCCEEDED' && q.action==='export'?'downloaded':null,
    message:code?code+' (stage='+stage+')':null,
  });
  const fmt=async(arg,apply=true)=>{
    editor=true;
    await click('format_open');
    const result=await get('draft',arg);
    if (result.refusal) throw Error(result.refusal);
    if (!apply) {
      await click('cancel');
      await get('format_closed');
      editor=false;
      return result;
    }
    await click('apply',null,true);
    await get('format_closed');
    editor=false;
    await wait(async()=>{
      const state=await step('state');
      if (state?.rows.length!==result.draft.length) return false;
      const pinned=new Set(state.rows.filter(row=>row.pinned).map(row=>row.name));
      const draftRows=[...result.draft.filter(row=>pinned.has(row.name)),...result.draft.filter(row=>!pinned.has(row.name))];
      return draftRows.every((draft,index)=>{
        const row=state.rows[index];
        const check=result.verify?.[draft.name];
        return row.name===draft.name && row.visible===draft.visible
          && (!check?.width || row.auto_width===draft.auto_width && row.width===draft.width)
          && (!check?.format || row.use_custom_format===draft.use_custom_format && row.display_format===draft.display_format);
      });
    });
    return result;
  };
  const sameRow=(a,b)=>a && b
    && ['name','visible','pinned','order_index','width','auto_width','use_custom_format','display_format']
      .every(key=>a[key]===b[key]);
  const sameState=(a,b)=>a.rows.length===b.rows.length && a.rows.every((row,index)=>sameRow(row,b.rows[index]))
    && Object.keys(a.flags).every(key=>a.flags[key]===b.flags[key]);
  if (task.verifyOnly) return step('recover');
  try {
    const findTarget=()=>poll(page,Math.min(task.deadline-5000,Date.now()+5000),()=>step('target'),{label:'Table target'})
      .catch(error=>{
        if (error.message==='Timed out waiting for Table target') return null;
        throw error;
      });
    let target=await findTarget();
    if (target?.return_to_graph) {
      await click('breadcrumb');
      await get('stable_graph');
      target=await findTarget();
    }
    if (!target || target.return_to_graph || target.refusal==='VISUALIZER_SCENARIO_REQUIRED')
      return outcome('NOT_APPLIED',{},'VISUALIZER_SCENARIO_REQUIRED');
    if (target.refusal) throw Error(target.refusal);
    ({port,view}=target);
    if (!view) {
      const selection=await get('select_node');
      if (selection.hover) await page.mouse.move(selection.hover.x,selection.hover.y);
      if (selection.point) await page.mouse.click(selection.point.x,selection.point.y);
      opened=true;
      await click('launch');
      const {matches}=await get('inventory');
      if (!q.view_guid && matches.length>1) throw Error('VISUALIZER_CARD_REQUIRED');
      view=q.view_guid??matches[0];
      if (!matches.includes(view)) throw Error('VISUALIZER_CARD_NOT_FOUND');
      await click('card');
    }
    opened=true;
    const before=await get('state');
    if (before.plan.refusal) throw Error(before.plan.refusal);
    let result,samples=[],previewDraft;
    const apply=q.apply!==false;
    if (q.action==='columns') {
      const {rows,flags}=before.plan;
      if (!apply) {
        previewDraft=(await fmt({rows,restore:q.columns.restore_order===true},false)).draft;
      } else {
        const previous=new Map(before.rows.map(row=>[row.name,row]));
        const pinChanges=rows.filter(row=>previous.get(row.name).pinned!==row.pinned);
        if (pinChanges.length) {
          const desired=new Map(rows.map(row=>[row.name,row]));
          const shown=before.rows.map(row=>{
            const next=desired.get(row.name);
            return {...row,visible:row.visible || next.visible || row.pinned && !next.pinned};
          });
          if (shown.some((row,i)=>row.visible!==before.rows[i].visible)) await fmt({rows:shown});
        }
        // Unpin first, then pin while an unpinned visible column still exists.
        for (const pinned of [false,true]) {
          for (const row of pinChanges.filter(row=>row.pinned===pinned)) {
            await click('pin',row,true);
            await wait(async()=>(await step('state'))?.rows.find(column=>column.name===row.name)?.pinned===pinned);
          }
        }
        const current=pinChanges.length?await get('state'):before;
        if (rows.some((row,i)=>row.name!==current.rows[i]?.name || row.visible!==current.rows[i].visible))
          await fmt({rows,restore:q.columns.restore_order===true});
        // A numbering button may be disabled until its counterpart is enabled.
        for (const value of [true,false]) {
          for (const flag of Object.keys(flags).filter(key=>flags[key]===value && before.flags[key]!==value)) {
            await click('flag',flag,true);
            await wait(async()=>(await step('state'))?.flags[flag]===value);
          }
        }
        await wait(async()=>{
          const state=await step('state');
          return state && rows.every((row,i)=>Object.entries(row).every(([key,value])=>state.rows[i]?.[key]===value));
        });
      }
    }
    if (q.action==='format') {
      const formatResult=await fmt({options:q.format,restore:q.format.restore_order},apply);
      samples=formatResult.samples;
      if (!apply) previewDraft=formatResult.draft;
    }
    if (q.action==='export') {
      await get('export_open');
      result={export:await download(page,task,step,wait,signature)};
    } else {
      const live=await get('state');
      if (!apply && !sameState(before,live)) {
        mark();
        throw Error(task.uncertain);
      }
      const rows=previewDraft??live.rows;
      const sampleValues=new Map(samples.map(({column,...sample})=>[column,sample]));
      result={flags:live.flags,columns:rows.map(({source_index,...row})=>sampleValues.has(row.name)
        ?{...row,...sampleValues.get(row.name)}:row),columns_total:rows.length,columns_truncated:false,
        ...(q.action==='columns' || q.action==='format'?{applied:apply}:{})};
    }
    if (q.return_to_scenario) await back();
    const output={document_id:q.document_id,workflow_id:q.workflow_id,node_id:q.node_id,output_port:q.output_port,
      port_guid:port,view_guid:view,returned_to_scenario:returned,...result};
    let answer=outcome('SUCCEEDED',output);
    const bytes=text=>encodeURIComponent(text).replace(/%[\dA-F]{2}/g,'x').length;
    const size=value=>{
      const json=JSON.stringify(value);
      return bytes(json)+bytes(JSON.stringify({result:json}));
    };
    const requiredSamples=new Set((q.action==='format'?q.format.columns??[]:[])
      .filter(patch=>patch.sample_value!==undefined).map(patch=>patch.column));
    if (size(answer)>task.budget && output.columns?.length) {
      const rows=output.columns;
      const other=rows.filter(row=>!requiredSamples.has(row.name));
      const pick=count=>{
        const kept=new Set(other.slice(0,count).map(row=>row.name));
        return rows.filter(row=>requiredSamples.has(row.name) || kept.has(row.name));
      };
      output.columns_truncated=true;
      output.columns=pick(0);
      if (requiredSamples.size && (!other.length || size(outcome('SUCCEEDED',output))>task.budget))
        throw Error(task.uncertain);
      let low=0, high=other.length-1;
      while (low<high) {
        const middle=Math.ceil((low+high)/2);
        output.columns=pick(middle);
        if (size(outcome('SUCCEEDED',output))<=task.budget) low=middle;
        else high=middle-1;
      }
      output.columns=pick(low);
      answer=outcome('SUCCEEDED',output);
    }
    await step('remember',answer);
    return answer;
  } catch (error) {
    const failedStage=stage;
    // Both polling and the browser-side session check need the cleanup deadline.
    browserTask={...task,deadline:Math.max(task.deadline,Date.now()+5000)};
    let clean=true;
    try {
      if (editor) {
        if (!await step('format_closed')) await click('cancel',null,false,true);
        await get('format_closed',null,true);
      }
      if (opened) await back();
    } catch {
      clean=false;
    }
    stage=failedStage;
    const code=/^(?:VISUALIZER_|TABLE_)[A-Z_]+$/.test(error.message)?error.message:task.uncertain;
    const answer=outcome(changed || !clean?'AMBIGUOUS':'NOT_APPLIED',{},code,clean);
    if (clean) await step('remember',answer);
    return answer;
  }
}
