import {readPreparedNodeContext,validatePreparedNodeContext} from './node-context.mjs';

export function makeNodeProcessContextCode(binding,{errorToast=false,existingOutput=false}={}) {
  validatePreparedNodeContext(binding);
  return `async page=>{const readNode=${readPreparedNodeContext.toString()};return (${readNodeProcesses.toString()})(page,${JSON.stringify(binding)},readNode,${errorToast===true},${existingOutput===true})}`;
}

export async function readNodeProcesses(page,binding,readNode=readPreparedNodeContext,errorToast=false,existingOutput=false) {
  const before=await readNode(page,binding);
  if(!before.verified)return {verified:false,reason:'node_context'};
  const result=await page.evaluate(({nodeId,errorToast,existingOutput})=>{
    const fail=reason=>({verified:false,reason});
    const exact=tid=>document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']');
    const panels=['ConsoleForm','MF;ConsoleForm'].flatMap(tid=>[...exact(tid)]);
    if(panels.length!==1)return fail('console_panel');
    const base=panels[0].getAttribute('data-tid')+';ProgressForm;';
    const body=exact(base+'trpProgress;treepanel;tree'),right=exact(base+'trpProgress;grd;tbl');
    if(body.length!==1||right.length!==1||!panels[0].contains(body[0])||!panels[0].contains(right[0]))return fail('console_grids');
    const view=globalThis.Ext?.getCmp?.(body[0].id),rightView=globalThis.Ext?.getCmp?.(right[0].id);
    if(view?.el?.dom!==body[0]||rightView?.el?.dom!==right[0])return fail('console_binding');
    const store=view.getStore?.();
    if(store?.$className!=='Ext.data.TreeStore'||rightView.getStore?.()!==store||store.isLoading?.())return fail('console_store');
    const root=store.getRoot?.()??store.getRootNode?.();
    if(!root?.isModel||!String(root.internalId??'')||!Array.isArray(root.childNodes)||root.childNodes.length>1000||root.data?.loading || root.data?.loaded!==true)return fail('process_root');
    const menu=exact('mnContextMenu;mniShowCompletedProcesses');
    if(menu.length!==1)return fail('completed_filter_unobserved');
    const checked=menu[0].classList.contains('x-menu-item-checked'),unchecked=menu[0].classList.contains('x-menu-item-unchecked');
    if(checked===unchecked)return fail('completed_filter_ambiguous');
    const visible=e=>e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0 && getComputedStyle(e).visibility!=='hidden' && getComputedStyle(e).display!=='none';
    const consoleVisible=visible(body[0])&&visible(right[0]);
    // Existing-output and error-toast proofs may inspect the bound hidden cache.
    // A visible mask is transient and never authorizes cached evidence or gestures.
    if([...document.querySelectorAll('.x-mask-msg,.bg-mask-message')].some(visible)||!existingOutput&&!consoleVisible&&!errorToast)return fail('console_not_ready');
    const nativeRows=[...body[0].querySelectorAll('table.x-grid-item')],nativeRight=[...right[0].querySelectorAll('table.x-grid-item')];
    if(nativeRows.length>200||nativeRight.length>200)return fail('render_bound');
    const processes=[],seen=new Set();let visited=0;
    const nodes=globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab?.()
      ?.Controller?.FController?.FDiagram?.FNodes?.FCollection;
    const owners=typeof nodeId==='string'&&Array.isArray(nodes)&&nodes.length<=200?nodes.filter(n=>n.FGuid===nodeId):[];
    const owner=owners.length===1&&owners[0].data&&nodes.filter(n=>n.data===owners[0].data).length===1?owners[0]:null;
    const rowIds=rows=>rows.map(r=>r.getAttribute('data-recordid'));
    // D52: Loginom's buffered split grid can keep a duplicated painted record for
    // minutes. Such a read proves no row or execution, but its cached filter state
    // and history let a pre-launch filter refresh rebuild the list and verify it.
    const duplicated=[nativeRows,nativeRight].some(rows=>rowIds(rows).some(id=>!id)||new Set(rowIds(rows)).size!==rows.length);
    const walk=(nodes,parent)=>{
      for(const n of nodes) {
        if(++visited>2000||!n.isModel||seen.has(n))throw Error('tree_bound');seen.add(n);
        const d=n.data,id=String(d?.id??''),record=String(n.internalId??'');
        if(!/^[1-9][0-9]*(?:\.[1-9][0-9]*)*$/.test(id)||!record||d.loading)throw Error('process_identity');
        if(parent===null?id.includes('.'):id.slice(0,id.lastIndexOf('.'))!==parent)throw Error('process_parent');
        const rows=nativeRows.filter(r=>r.getAttribute('data-recordid')===record),rs=nativeRight.filter(r=>r.getAttribute('data-recordid')===record);
        let rendered=false,path=null,selected=false,expander_tid=null,expanded=null;
        if(rows.length===1&&rs.length===1) {
          const cells=[...rows[0].querySelectorAll('td[data-tid]')],progress=[...rs[0].querySelectorAll('td[data-tid]')].filter(e=>e.getAttribute('data-tid')?.startsWith(base+'colProgress_'));
          const ids=cells.filter(e=>e.getAttribute('data-tid')?.startsWith(base+'colId_'));
          const texts=cells.filter(e=>e.getAttribute('data-tid')?.startsWith(base+'colProcess_'));
          if(ids.length===1&&texts.length===1&&progress.length===1&&ids[0].textContent.trim()===id
            && rows[0].getAttribute('data-boundview')===body[0].id&&rs[0].getAttribute('data-boundview')===right[0].id) {
            path=texts[0].getAttribute('data-tid');selected=rows[0].classList.contains('x-grid-item-selected');
            const expanders=texts[0].querySelectorAll('.x-tree-expander');
            if(expanders.length===1){expander_tid=expanders[0].getAttribute('data-tid');expanded=typeof d.expanded==='boolean'?d.expanded:null;}
            rendered=consoleVisible&&(d.Status!==3||progress[0].classList.contains('bg-progress-ptpsCompleted'));
          }
        }
        const state=d.Status===3?'completed':'pending_or_failed';
        const details=typeof d.ErrorDetails==='string'?d.ErrorDetails:null;
        const error=details===null||details.trim().length>0;
        const omitted=details!==null&&details.length>4096;
        // ProgressForm's cached ProgressBarCls is the source of the rendered
        // progress cell class. Do not guess other numeric enum ordinals.
        const states={ptpsNotStarted:'not_started',ptpsProcessing:'running',ptpsNotResponding:'not_responding',
          ptpsCompleted:'completed',ptpsExplicitCanceled:'cancelled',ptpsError:'failed',
          ptpsParentCanceled:'parent_cancelled',ptpsParentError:'parent_failed'};
        const tokens=typeof d.ProgressBarCls==='string'?d.ProgressBarCls.trim().split(/\s+/):[];
        const recognized=tokens.filter(t=>t.startsWith('bg-progress-ptps'));
        const detailed=recognized.length===1?states[recognized[0].slice('bg-progress-'.length)]:null;
        const terminal=['completed','cancelled','failed','parent_cancelled','parent_failed'].includes(detailed);
        const statusValid=!!detailed&&typeof d.CanCancelProcess==='boolean'
          &&(detailed==='completed')===(d.Status===3)&&!(terminal&&d.CanCancelProcess);
        const progress_state=statusValid?{verified:true,state:detailed,terminal,can_cancel:d.CanCancelProcess,
          source:'native_progress_record'}:{verified:false};
        processes.push({process_id:id,record_id:record,parent_id:parent,state,error,
          ...(error&&details!==null?(omitted?{error_details:'[сообщение слишком длинное]',error_details_omitted:true}
            :{error_details:details}):{}),rendered,selected,process_tid:path,
          expander_tid,expanded,children_loaded:d.loaded===true,caption:typeof d.text==='string'?d.text.slice(0,240):null,progress_state,
          ...(owner&&d.ModelNode===owner.data?{owner:{verified:true,node_id:nodeId,source:'native_process_model_identity'}}:{})});
        if(Array.isArray(n.childNodes)&&n.childNodes.length)walk(n.childNodes,id);
      }
    };
    try{walk(root.childNodes,null);}catch(e){return fail(duplicated?'duplicate_rendered_record':e.message);}
    if(new Set(processes.map(p=>p.process_id)).size!==processes.length||new Set(processes.map(p=>p.record_id)).size!==processes.length)
      return fail(duplicated?'duplicate_rendered_record':'duplicate_process');
    // Loginom 7.4.2, live 29.12: hiding the console drops its subscription to the processes. Shown again, it still has the old list, then
    // subscribes and queues a new reading, 0.2 s and more later. Once that has ended, the list holds every process the server had by then.
    // Each report of a calculation under way queues one more, and the list may never rest, so a reading that has ended is remembered
    // with the subscription and the filter it began with; until the next one ends, rows are only added. A reading that broke off leaves
    // rows marked Deleted, or no sign at all but the lost connection. The console met first may have been read before anyone listened:
    // it has been if it rests, except the very first one of a session, subscribed before it is shown (FRefreshGrid comes with a reading).
    const main=globalThis.bg?.app?.Application?.FInstance?.FMainForm;
    const form=globalThis.Ext?.getCmp?.(panels[0].id)?.Controller?.FProgressForm,key=Symbol.for('loginom-dock.process-list.v1');
    let list={};
    if(form?.FTreeStore===store&&typeof store.updating==='number'&&typeof store.addListener==='function') {
      const online=()=>main?.FReconnecting!==true&&main?.FMapTree?.FServerConnection?.Connected!==false;
      const begin=()=>online()?{subscription:form.FProgressTrackerCookie,completed:form.FShowCompletedProcesses}:null;
      if(!store[key]) {
        const rests=store.updating===0&&typeof form.FRefreshGrid==='boolean'&&Object.getOwnPropertySymbols(form).every(lock=>form[lock]?.FQueue?.IsEmpty!==false);
        const seen={read:rests?begin():null,begun:store.updating>0?begin():null};Object.defineProperty(store,key,{value:seen});
        store.addListener('beginupdate',()=>{seen.begun=begin();});
        store.addListener('endupdate',()=>{
          if(online()&&seen.begun?.subscription===form.FProgressTrackerCookie&&!(store.getRoot?.()??root).childNodes.some(n=>n.data?.Deleted===true))seen.read=seen.begun;
        });
      }
      const {read}=store[key];
      list={list_current:!!form.FProgressTrackerCookie&&read?.subscription===form.FProgressTrackerCookie&&read.completed===checked};
    }
    const native=existingOutput&&owner?{native_state:{active:owner.FStatus===1,running:owner.FRunning,locked:owner.FLocked===true}}:{};
    if(duplicated)return {...fail('duplicate_rendered_record'),show_completed:checked,...list,...native,
      native_history:processes.map(({process_id,parent_id,caption,state,error,progress_state})=>({process_id,parent_id,caption,state,error,progress_state}))};
    return {verified:true,inventory_complete:true,root_id:String(root.internalId),show_completed:checked,
      filter_source:'cached_native_menu_check_state',processes,execution_freshness_verified:false,
      ...list,...native,...(existingOutput?{console_visible:consoleVisible}:{})};
  },{nodeId:before.surface==='graph'?before.node_id:null,errorToast,existingOutput});
  const after=await readNode(page,binding);
  if(JSON.stringify(before)!==JSON.stringify(after))return {verified:false,reason:'node_context_changed'};
  return {...result,node_context:after};
}
