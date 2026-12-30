// A declared UI phase, never part of the read-only graph observer.
export async function needsPreparedWorkflowActivation(page,task){
 return page.evaluate(({request,origin,build})=>{
  const p=globalThis.__loginomDockPreparationV1;
  if(location.origin!==origin||globalThis.bg?.app?.Version!==build||p?.document!==document||p.id!==request.document_id)return false;
  const r=[...p.receipts.values()].find(r=>r.workflowId===request.workflow_ref.workflow_id&&r.phase==='verified');
  const tabs=document.querySelectorAll('[data-tid='+JSON.stringify(request.workflow_ref.tab_tid)+']');
  return !!(r&&tabs.length===1&&tabs[0]===r.tab&&r.tab.isConnected===true&&!r.tab.classList.contains('x-tab-active'));
 },task);
}

export async function activatePreparedWorkflow(page, task) {
  let effectPossible=false, cleanup=true;
  const trace=[];
  const remaining=()=>{const n=task.deadline-Date.now();if(n<=0)throw Error('Workflow activation deadline');return n;};
  const inspect=()=>page.evaluate(({request,origin,build})=>{
    const p=globalThis.__loginomDockPreparationV1;
    if(location.origin!==origin||globalThis.bg?.app?.Version!==build||p?.document!==document||p.id!==request.document_id)
      throw Error('Prepared workflow document changed');
    const records=[...p.receipts.values()].filter(r=>r.phase==='verified'&&r.workflowId===request.workflow_ref.workflow_id);
    const r=records[0];
    if(!r||records.some(v=>v.tab!==r.tab||v.packageNode!==r.packageNode)||!r.packageNode)throw Error('Prepared workflow receipt changed');
    const exact=tid=>document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']');
    const tabs=exact(request.workflow_ref.tab_tid);
    const visible=e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden';
    if(tabs.length!==1||tabs[0]!==r.tab||!r.tab.isConnected||!visible(r.tab))throw Error('Prepared workflow tab changed');
    if([...document.querySelectorAll('[role="dialog"]')].some(visible))throw Error('Workflow activation blocked by a dialog');
    if([...document.querySelectorAll('.bg-mask-message,.x-mask-msg')].some(visible))throw Error('Workflow activation blocked: Loginom is still loading');
    const crumbs=[...document.querySelectorAll('[data-tid^='+JSON.stringify(request.workflow_ref.prefix+';cnrNaviMode;b.s_')+']')]
      .map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent.trim()}));
    const expected=request.workflow_ref.navigation_path;
    if(crumbs.length!==expected.length||crumbs.some((c,i)=>c.tid!==expected[i].tid||c.label!==expected[i].label))
      throw Error('Prepared workflow navigation changed');
    return {document_id:p.id,workflow_ref:request.workflow_ref,tab_tid:request.workflow_ref.tab_tid,
      active:r.tab.classList.contains('x-tab-active')};
  },task);
  // Loginom redraws the scenario under its own loading mask after a wizard has closed. It goes away by itself.
  const settled=async()=>{
    const until=Math.min(task.deadline,Date.now()+15000);
    for(;;)try{return await inspect();}
    catch(error){if(!String(error.message).includes('Loginom is still loading')||Date.now()>=until)throw error;await page.waitForTimeout(150);}
  };
  try{
    remaining();const before=await settled();trace.push({event:'prepared_workflow_observed',...before});
    if(!before.active){
      if(task.observeOnly===true)throw Error('Prepared workflow is no longer active');
      remaining();const tab=page.locator('[data-tid='+JSON.stringify(task.request.workflow_ref.tab_tid)+']');
      await tab.click({trial:true,timeout:remaining()});
      const checked=await inspect();
      if(JSON.stringify(checked)!==JSON.stringify(before))throw Error('Workflow changed before activation');
      effectPossible=true;cleanup=false;
      await tab.click({timeout:remaining()});cleanup=true;
      trace.push({event:'prepared_workflow_clicked',tab_tid:before.tab_tid});
      if(task.waitForActive===true)await page.waitForFunction(tid=>{
        const tabs=document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']');
        return tabs.length===1&&tabs[0].isConnected&&tabs[0].classList.contains('x-tab-active');
      },before.tab_tid,{timeout:remaining()});
    }
    remaining();const after=await settled();
    if(!after.active)throw Error('Prepared workflow did not become active');
    trace.push({event:'prepared_workflow_active',...after});
    return {status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:effectPossible,
      document_id:after.document_id,workflow_ref:after.workflow_ref,trace};
  }catch(error){
    if(!cleanup){try{await page.mouse.up();cleanup=true;}catch{}}
    return {status:effectPossible?'AMBIGUOUS':'NOT_APPLIED',verified:false,cleanup_complete:cleanup,
      effect_possible:effectPossible,error:String(error.message).slice(0,500),trace};
  }
}
