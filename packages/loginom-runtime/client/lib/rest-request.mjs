import {readPreparedNodeContext} from './node-context.mjs';
import {readNodeTargetLinkValidation} from './executor.mjs';
export const makeRestRequestCode=t=>`async page=>(${restRequestCapability.toString()})(page,${JSON.stringify(t)},${readPreparedNodeContext.toString()})`;
export const makeRestLinkCode=t=>`async page=>(${restLinkCapability.toString()})(page,${JSON.stringify(t)},${readNodeTargetLinkValidation.toString()})`;

export async function restLinkCapability(page,t,readValidation){
 let effect=false,held=false;
 try{
  const need=(v,m)=>{if(!v)throw Error('REST link: '+m);};
  const request={document_id:t.document_id,workflow_ref:t.workflow_ref};
  const nodes=await page.evaluate(t=>{
   const d=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram;
   return [t.connection.reference_node_id,t.node.node_id].map(id=>{
    const ns=d.FNodes.FCollection.filter(n=>n.FGuid===id);if(ns.length!==1)throw Error('REST link node changed');
    const tid=d.FmxGraph.view.getState(ns[0].FCell)?.shape?.node?.getAttribute('data-tid');if(!tid)throw Error('REST link node is not rendered');
    return {id,tid:tid.split(';Graph;')[1]};
   });
  },t);
  const context={request,dom_epoch:t.dom_epoch,nodes};
  const sourceTid=t.workflow_ref.prefix+';Graph;'+nodes[0].tid+';Output_Connection-0',targetTid=t.workflow_ref.prefix+';Graph;'+nodes[1].tid+';Input_Connection-0';
  const scheme=page.locator('[data-tid='+JSON.stringify(t.workflow_ref.prefix+';ModelForm;cmpDiagram')+']'),find=tid=>scheme.locator('[data-tid='+JSON.stringify(tid)+']');
  const edgeTid=t.workflow_ref.prefix+';Graph;'+nodes[0].tid+'|Output_Connection-0|'+nodes[1].tid+'|Input_Connection-0';
  need(await scheme.locator('[data-tid*="|Input_Connection-0"]').evaluateAll((es,p)=>es.every(e=>!e.getAttribute('data-tid').endsWith(p.suffix)||e.getAttribute('data-tid')===p.tid),{tid:edgeTid,suffix:'|'+nodes[1].tid+'|Input_Connection-0'}),'connection input is occupied');
  if(await find(edgeTid).count()===1)return {verified:true,cleanup_complete:true,effect_possible:false,node_context:{...t.node,verified:true}};
  const parameters={source_port:{kind:'connection',index:0},target_port:{kind:'connection',index:0}};
  // Read both owned ports again after a transient blocker before starting the drag.
  const reachabilityDeadline=Math.min(t.deadline,Date.now()+500);
  const readPoints=()=>readValidation(page,context,parameters,true);
  let points=await readPoints();
  while((!points.source||!points.target)&&Date.now()<reachabilityDeadline){
   await page.waitForTimeout(Math.min(50,reachabilityDeadline-Date.now()));
   if(Date.now()>=t.deadline)break;
   points=await readPoints();
  }
  const {source,target,blocked_ports}=points;
  if(!source||!target)return {verified:false,cleanup_complete:true,effect_possible:false,error:'REST link port is covered',blocked_ports};
  need(Date.now()<t.deadline,'deadline elapsed');await page.mouse.move(source.x,source.y);effect=true;held=true;await page.mouse.down();await page.mouse.move(target.x,target.y,{steps:16});
  let validation;
  do{need(Date.now()<t.deadline,'validation deadline elapsed');validation=await readValidation(page,context,parameters);need(validation.state!=='rejected','native compatibility rejected the ports');if(validation.state==='pending')await page.waitForTimeout(Math.min(50,t.deadline-Date.now()));}while(validation.state==='pending');
  const before=validation;
  // As with data links (#1154), another move at the ready center clears mxGraph's marker.
  if(!validation.target_ready||validation.point.x!==target.x||validation.point.y!==target.y)
   await page.mouse.move(validation.point.x,validation.point.y);
  validation=await readValidation(page,context,parameters);
  if(validation.state!=='ready'||!validation.target_ready){
   const root=await page.evaluate(prefix=>{const expected=prefix+';ModelForm;cmpDiagram',graph=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram.FmxGraph;
    return {expected,actual:graph.container?.getAttribute('data-tid'),count:document.querySelectorAll('[data-tid='+JSON.stringify(expected)+']').length,connected:graph.container?.isConnected};
   },t.workflow_ref.prefix).catch(()=>({observed:false}));
   need(false,'native target marker is not ready; '+JSON.stringify({root,drag_target:target,before,after:validation}));
  }
  await page.mouse.up();held=false;
  while(await find(edgeTid).count()!==1){need(Date.now()<t.deadline,'connection edge did not settle');await page.waitForTimeout(Math.min(80,t.deadline-Date.now()));}
  need(await page.evaluate(t=>{const d=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram,g=d.FmxGraph;
   const port=(id,tid)=>d.FNodes.FCollection.filter(n=>n.FGuid===id).flatMap(n=>n.FPorts.flatMap(p=>p.FCollection)).filter(p=>g.view.getState(p.FCell)?.shape?.node?.getAttribute('data-tid')===tid);
   const s=port(t.connection.reference_node_id,t.sourceTid),p=port(t.node.node_id,t.targetTid);
   return s.length===1&&p.length===1&&s[0].FCell.edges?.filter(e=>e.source===s[0].FCell&&e.target===p[0].FCell&&g.view.getState(e)?.shape?.node?.getAttribute('data-tid')===t.edgeTid).length===1;
  },{...t,edgeTid,sourceTid,targetTid}),'native connection edge is unavailable');
  return {verified:true,cleanup_complete:true,effect_possible:true,node_context:{...t.node,verified:true}};
 }catch(error){return {verified:false,cleanup_complete:!effect,effect_possible:effect,error:String(error.message).slice(0,1000)};}
 finally{if(held)await page.mouse.up();}
}

export async function restRequestCapability(page,t,readContext){
 const need=(v,m)=>{if(!v)throw Error('REST request: '+m);};
 const remaining=()=>{const ms=t.deadline-Date.now();need(ms>0,'operation deadline exceeded');return ms;};
 const binding={document_id:t.document_id,workflow_ref:t.workflow_ref,node:t.node},root=t.workflow_ref.prefix+';WizrdMCF',defaultBase=root+';RESTRequestWizard;ParamLinks;';
 const find=tid=>page.locator('[data-tid='+JSON.stringify(tid)+']');
 let effect=false,step='owned wizard',control=root;
 try{
  const guard=async()=>{remaining();const b=await readContext(page,binding);need(b.verified&&b.surface==='wizard'&&b.node_id===t.node.node_id,'owned node wizard changed');need(await page.evaluate(t=>location.origin===t.origin&&bg.app.Version===t.build,t),'target changed');return b;};
  const wait=async(label,read)=>{
   step=label;const deadline=Math.min(t.deadline,Date.now()+30000);
   while(Date.now()<deadline){await guard();const v=await read();if(Date.now()>=deadline)break;if(v)return v;await page.waitForTimeout(Math.min(80,deadline-Date.now()));}
   throw Object.assign(Error('REST request: '+label+' timed out (30000 ms maximum); control '+control),{code:'REST_CONFIGURE_STEP_TIMEOUT'});
  };
  const quiet=()=>wait('wizard loading',()=>page.locator('.x-mask:visible,.x-mask-msg:visible,.bg-mask-message:visible,.x-window:visible').evaluateAll((blockers,root)=>blockers.every(mask=>{
   // Ext masks disabled column headers too; this particular overlay is not loading.
   // Fail closed unless both the current wizard and the native column own this DOM.
   try{
    if(!mask.matches('.x-mask')||mask.matches('.x-mask-msg,.bg-mask-message,.x-window'))return false;
    const exact=tid=>document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']'),roots=exact(root),
     columns=exact(root+';TuneDataSourceInputPortWizard;colTargetDelete'),owner=mask.parentElement,
     c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController,
     column=owner&&Ext.getCmp(owner.id);
    return roots.length===1&&columns.length===1&&columns[0]===owner&&
     c.FView.el.dom===roots[0]&&roots[0].contains(owner)&&c.FCardLayout.getActiveItem().el.dom.contains(owner)&&
     column?.el?.dom===owner&&column.getXType()==='actioncolumn'&&column.disabled===true;
   }catch{return false;}
  }),root));
  const point=async tid=>{control=tid;const count=await find(tid).count();if(count!==1)throw Object.assign(Error('REST request: control is ambiguous: '+tid+'; count='+count),{code:'REST_CONFIGURE_CONTROL_AMBIGUOUS'});return find(tid).evaluate(e=>{const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y);if(r.width<=0||r.height<=0||!hit||!(hit===e||e.contains(hit))||e.closest('.x-item-disabled,.x-btn-disabled'))throw Error('REST control is not reachable');return{x,y};});};
  const click=async tid=>{control=tid;await quiet();await guard();const p=await point(tid);effect=true;await page.mouse.click(p.x,p.y);};
  const title=()=>find(root+';cardWizardPanel;p.h;p.t').innerText({timeout:5000});
  const panel=()=>page.evaluate(()=>bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FCardLayout.getActiveItem().id);
  const advance=async()=>{const before=await panel();await click(root+';btnNext');await wait('wizard page transition',async()=>{
   const error=find(root+';btnError');if(await error.count()===1&&await error.isVisible())throw Error((await error.getAttribute('data-qtip'))??'Loginom refused this wizard page');
   return await panel()!==before;
  });await quiet();};
  let inputPages=0;
  // With no URL parameters, POST/PUT/PATCH renders only MessageBody and hides
  // ParamLinks. The owned page caption identifies the request step in both modes.
  while((await title()).trim()!=='Настройка запроса'){
   need(inputPages++<3,'input wizard page bound exceeded');
   need((await title()).trim()==='Настройка входных столбцов','unexpected page before request');await advance();
  }
  const read=async(replacing=false)=>{
   await guard();return page.evaluate(({root,base,replacing})=>{
    const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController,w=c.FWizardItems.map(w=>w.FWizard).find(w=>w.constructor.name==='RESTRequestWizard');
    // POST/PUT/PATCH owns MessageBody. Bind its ParamLinks child through that
    // native controller and the unique DOM of its own view.
    const v=bg.TBGHTTPVerb,method=Object.entries({GET:v.httpGET,POST:v.httpPOST,PUT:v.httpPUT,DELETE:v.httpDELETE,PATCH:v.httpPATCH}).find(([,value])=>value===w?.FVerb)?.[0];
    const body=['POST','PUT','PATCH'].includes(method),p=body?w.FRequestConfig?.FParamLinks:w?.FRequestConfig;
    const exact=tid=>document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']');
    const tid=body?p?.FView?.el?.dom?.getAttribute('data-tid'):base.slice(0,-1);
    if(!p||typeof tid!=='string'||!tid.startsWith(root+';RESTRequestWizard;')||!tid.endsWith(';ParamLinks')||exact(root).length!==1||c.FView.el.dom!==exact(root)[0]||exact(tid).length!==1||p.FView.el.dom!==exact(tid)[0]||!c.FCardLayout.getActiveItem().el.dom.contains(p.FView.el.dom)
     ||p.FItems.grdFields.getStore()!==p.FColumnsStore||p.FItems.grdParams.getStore()!==p.FGrdParamStore||p.FColumnsStore.loading||p.FGrdParamStore.loading||p.FRequestParamLinks.loading||p.FRequestParamLinks.complete!==true)throw Error('Native REST binding inventories are unavailable');
    const columnRows=p.FColumnsStore.getRange(),parameterRows=p.FParamStore.getRange();
    if(body&&(!w.FColumns?.Store||w.FColumns.Store.loading||w.FRequestConfig.FColumns!==w.FColumns))throw Error('Native REST body columns are unavailable');
    // Body selection filters that column out of ParamLinks. Read the owned
    // source inventory so reconfiguring the same saved body remains valid.
    const columns=(body?w.FColumns.Store.getRange():columnRows).map(r=>({name:r.data.Name,type:r.data.DataType,index:r.data.Index}));
    const parameters=parameterRows.map(r=>({name:r.data.Name,type:r.data.DataType}));
    // AutoLink changes the rendered draft; FRequestParamLinks still contains
    // the saved bindings until the wizard commits its page.
    const grid=p.FItems.pnlLinkGrid,draw=grid?.FLinkDrawContainer;
    if(!draw||draw.FOwner!==grid||!draw.FLinks||typeof draw.FLinks!=='object')throw Error('Native REST draft links are unavailable');
    const pairs=Object.values(draw.FLinks);
    if(pairs.length>32)throw Error('REST binding inventory exceeds bound');
    const links=pairs.map(pair=>{
     if(!Array.isArray(pair)||pair.length!==2)throw Error('REST draft link records differ from the bound inventories');
     // A binding of a parameter or a column that is gone: only a request with its own list may take it away.
     if(!columnRows.includes(pair[0])||!parameterRows.includes(pair[1])){
      if(!replacing)throw Error('REST draft link records differ from the bound inventories');
      return {name:pair[1]?.data?.Name??null,field:pair[0]?.data?.Name??null,lost:true};
     }
     return {name:pair[1].data.Name,field:pair[0].data.Name};
    });
    if(columns.length>1000||parameters.length>32||links.length>32)throw Error('REST binding inventory exceeds bound');
    return {method,columns,parameters,links,binding_tid:tid};
   },{root,base:defaultBase,replacing});
  };
  // «Удалить все связи» asks first. Only that exact question is answered, and only for the bindings about to be drawn again.
  const dropLinks=async base=>{
   await click(base+'btnLinksDel');
   const asked=await wait('old query bindings question',async()=>{
    const texts=await page.locator('.x-window:visible').evaluateAll(es=>es.map(e=>String(e.innerText??'').replace(/\s+/g,' ').trim()));
    if(texts.length){need(texts.length===1&&texts[0]==='Удаление Удалить все связи? Удалить Нет','unexpected question over the request page: '+texts.join(' | ').slice(0,200));return 'question';}
    return (await read(true)).links.length===0?'removed':null;
   });
   if(asked!=='question')return;
   const yes=await page.locator('[data-tid^="msgbox"][data-tid$=";tlb;yes"]').evaluateAll(es=>es.filter(e=>e.getBoundingClientRect().width>0).map(e=>e.getAttribute('data-tid')));
   need(yes.length===1,'the delete button of the bindings question is ambiguous');
   await guard();const p=await point(yes[0]);await page.mouse.click(p.x,p.y);
   await wait('old query bindings removed',async()=>await page.locator('.x-window:visible').count()===0&&(await read(true)).links.length===0);
  };
  let current=await read(Array.isArray(t.query_parameters));
  const base=current.binding_tid+';';
  const method=current.method;
  need(method,'unsupported native HTTP method');
  need(!t.connection?.method||method===t.connection.method,'native method differs from requested connection');
  const bodyMethod=['POST','PUT','PATCH'].includes(method);
  let body_field;
  const sameLinks=(a,b)=>JSON.stringify([...a].sort((a,b)=>String(a.name).localeCompare(String(b.name))))===JSON.stringify([...b].sort((a,b)=>String(a.name).localeCompare(String(b.name))));
  if(t.query_parameters){
   // Without parameters Loginom can hide the bindings: then those of the earlier list go away with it.
   if(!t.query_parameters.length&&current.links.every(l=>l.lost)&&!await find(base+'btnLinksDel').isVisible())current={...current,links:[]};
   // The old bindings go first: Loginom does not offer a bound column as the request body.
   if(current.links.length&&!sameLinks(current.links,t.query_parameters)){await dropLinks(base);current=await read();}
  }
  if(bodyMethod){
   const tid=root+';RESTRequestWizard;MessageBody;edtMessageBodyColumn';
   need(t.body_field===undefined||current.columns.some(c=>c.name===t.body_field&&c.type===5),'body_field requires an observed string input field');
   await quiet();await guard();await point(tid);
   const value=()=>find(tid).locator('input').inputValue();
   // The encoder leaves only the saved body raw: another column would be sent unencoded, or the body encoded.
   need(!t.encoded_input||t.body_field===undefined||await value()===t.body_field,'the generated query encoder was prepared for the saved body_field');
   if(t.body_field!==undefined&&await value()!==t.body_field){
    await click(tid+';trg_picker');
    await wait('request body options',async()=>await find(tid+';boundlist;'+t.body_field).count()===1);
    await click(tid+';boundlist;'+t.body_field);
    await wait('request body binding',async()=>await value()===t.body_field);
   }
   body_field=await value();
   need(t.body_field===undefined||body_field===t.body_field,'request body readback differs');
  }else need(t.body_field===undefined,'GET/DELETE does not support a body');
  if(t.query_parameters){
   need(JSON.stringify(current.parameters.map(p=>p.name))===JSON.stringify(t.query_parameters.map(p=>p.name))&&current.parameters.every(p=>p.type===5),'query parameter definitions differ');
   need(t.query_parameters.every(q=>current.columns.some(c=>c.name===q.field&&c.type===5)),'each query parameter requires an existing string input field');
   if(!sameLinks(current.links,t.query_parameters)){
    if(t.query_parameters.every(q=>q.name===q.field))await click(base+'btnAutoLink');
    else for(const q of t.query_parameters){
     const columns=current.columns.filter(c=>c.name===q.field);
     need(columns.length===1&&Number.isSafeInteger(columns[0].index)&&columns[0].index>=0,'input field index is ambiguous');
     // Field cells use the native column Index; record IDs are field names.
     await quiet();await guard();const source=await point(base+'colColumnName_'+columns[0].index),target=await point(base+'colParam_'+q.name);effect=true;
     await page.mouse.move(source.x,source.y);await page.mouse.down();try{await page.mouse.move(target.x,target.y,{steps:12});}finally{await page.mouse.up();}
    }
    control=base+'pnlLinkGrid';current=await wait('requested query bindings',async()=>{const r=await read();return sameLinks(r.links,t.query_parameters)?r:null;});
   }
  }
  const configuration={verified:true,node_context:{...t.node,verified:true},method,...(body_field!==undefined?{body_field}:{}),query_parameters:current.links,input_fields:current.columns.map(c=>({name:c.name,type:c.type===5?'string':'unsupported'}))};
  await advance();
  const allowed=['Настройка пользовательских заголовков','Дополнительные параметры','Настройка выходных столбцов'];
  for(let i=0;i<6;i++){
   const caption=(await title()).trim();if(caption==='Описание узла'){
    need(t.headers===undefined||configuration.headers,'custom headers page was not reached');
    return {verified:true,cleanup_complete:true,effect_possible:effect,configuration,node_context:{...t.node,verified:true}};
   }
   need(allowed.includes(caption),'unexpected REST wizard page: '+caption);
   if(caption==='Настройка пользовательских заголовков'&&t.headers!==undefined){
    const headers=root+';RESTCustomHeadersWizard',grid=headers+';grdCustomHeaders;tbl';
    const readHeaders=async()=>{
     await guard();return find(grid).evaluate((table,{root,headers})=>{
      const exact=tid=>document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']'),c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;
      if(exact(root).length!==1||c.FView.el.dom!==exact(root)[0]||!c.FCardLayout.getActiveItem().el.dom.contains(table)||exact(headers+';grdCustomHeaders;tbl').length!==1)throw Error('Owned REST header grid changed');
      const cells=key=>[...table.querySelectorAll('[data-tid^='+JSON.stringify(headers+';'+key+';StringPropEdit')+'][data-tid$=";PropContainer;ValueContainer;ValueControl"]')];
      const names=cells('colName'),values=cells('colHeaderValue'),deletes=[...table.querySelectorAll('[data-tid^='+JSON.stringify(headers+';colDelete_')+']')];
      if(names.length>32||names.length!==values.length||names.length!==deletes.length)throw Error('REST literal header inventory is unavailable');
      const field=(e,visible=true)=>{const input=e.querySelector('input'),field=Ext.getCmp(e.id);
       if(!input||field?.el?.dom!==e||field.inputEl?.dom!==input||visible&&(input.disabled||input.readOnly||!e.getBoundingClientRect().width)||typeof field.getValue()!=='string')throw Error('REST header literal field unavailable');
       return {tid:e.getAttribute('data-tid'),value:field.getValue()};};
      return names.map((e,i)=>{
       const literal=field(values[i],false),base=literal.tid.slice(0,-';PropContainer;ValueContainer;ValueControl'.length);
       const switches=exact(base+';SwitchButton'),sw=switches.length===1&&Ext.getCmp(switches[0].id);
       if(sw?.el?.dom!==switches[0]||typeof sw.pressed!=='boolean')throw Error('REST header mode switch is unavailable');
       const vs=exact(base+';PropContainer;VariableContainer;VariableControl');
       if(sw.pressed&&vs.length!==1)throw Error('REST header variable control is ambiguous');
       const value=sw.pressed?{tid:vs[0].getAttribute('data-tid'),variable_mode:true}:field(values[i]);
       return {name:field(e),value,base,delete_tid:deletes[i].getAttribute('data-tid')};
      });
     },{root,headers});
    };
    let rows=await readHeaders();
    if(JSON.stringify(rows.map(r=>r.name.value))!==JSON.stringify(t.headers.map(h=>h.name))){
     while(rows.length){
      const count=rows.length;await click(rows[0].delete_tid);
      rows=await wait('header removed',async()=>{const r=await readHeaders();return r.length===count-1?r:null;});
     }
     for(const h of t.headers){
      const count=(await readHeaders()).length;await click(headers+';btnAddHeader');
      rows=await wait('header added',async()=>{const r=await readHeaders();return r.length===count+1?r:null;});
      const row=rows.at(-1);await quiet();await guard();await point(row.name.tid);effect=true;
      await find(row.name.tid).locator('input').fill(h.name,{timeout:remaining()});await find(row.name.tid).locator('input').press('Tab',{timeout:remaining()});
      await wait('header name committed',async()=>(await readHeaders()).at(-1)?.name.value===h.name);
     }
    }
    rows=await readHeaders();
    const readVariable=async row=>{
     await guard();return find(row.base+';PropContainer;VariableContainer;VariableControl').evaluate((e,{root})=>{
      const c=Ext.getCmp(e.id),store=c?.getStore?.(),records=store?.getData?.()?.items,owner=document.querySelectorAll('[data-tid='+JSON.stringify(root)+']');
      if(owner.length!==1||!owner[0].contains(e)||c?.el?.dom!==e||store?.isLoading?.()||!Array.isArray(records)||records.length>128)throw Error('REST header variable inventory unavailable');
      const variables=records.map(r=>{
       const v=r.get?.(r.getFields?.()[2]?.getName?.());
       if(!v||typeof v.DisplayName!=='string'||!Number.isSafeInteger(v.Index)||typeof v.IsNull!=='boolean')throw Error('REST header variable identity unavailable');
       const option=c.getPicker?.()?.getNode?.(r),tid=option?.getAttribute('data-tid');
       return {name:v.DisplayName,index:v.Index,type:v.DataType,is_null:v.IsNull,value:v.Value,selected:r.data.field1===c.getValue(),...(tid?{option_tid:tid}:{})};
      });
      return variables;
     },{root});
    };
    for(let index=0;index<t.headers.length;index++){
     let row=(await readHeaders())[index];const h=t.headers[index];
     if(typeof h.value==='object'){
      const fields=t.header_variables?.fields?.filter(f=>f.name===h.value.variable);
      need(t.header_variables?.kind==='variables'&&t.header_variables.port===0&&fields?.length===1,'header variable mapping is unavailable');
      const f=fields[0];
      need(f.type===5&&f.source?.type===5&&Number.isSafeInteger(f.id)&&Number.isSafeInteger(f.source.id),'header variable must have a connected string source');
      if(!row.value.variable_mode){await click(row.base+';SwitchButton');row=await wait('header variable mode',async()=>{const r=(await readHeaders())[index];return r?.value.variable_mode?r:null;});}
      const select=vs=>{const matches=vs.filter(v=>v.name===f.name&&v.index===f.index);need(matches.length===1,'header variable name/index differs');const v=matches[0];
       need(v.type===5&&!v.is_null&&typeof v.value==='string'&&v.value.length<=2048&&!/[\x00-\x1f\x7f]/.test(v.value),'header variable requires a bounded non-NULL string without control characters; execute its source, then retry the SAME REST with a NEW operation_id');return v;};
      let v=select(await readVariable(row));
      if(!v.selected){
       await click(row.value.tid+';trg_picker');
       v=await wait('header variable option',async()=>{const v=select(await readVariable(row));return v.option_tid?v:null;});
       need(v.option_tid.startsWith(row.value.tid+';boundlist;'),'header variable choice belongs to another picker');await click(v.option_tid);
       await find(row.value.tid).locator('input').press('Tab',{timeout:remaining()});
      }
      await wait('header variable committed',async()=>select(await readVariable(row)).selected);
      continue;
     }
     if(row.value.variable_mode){await click(row.base+';SwitchButton');row=await wait('header literal mode',async()=>{const r=(await readHeaders())[index];return r&&!r.value.variable_mode?r:null;});}
     if(row.value.value===h.value)continue;
     await quiet();await guard();await point(row.value.tid);effect=true;
     await find(row.value.tid).locator('input').fill(h.value,{timeout:remaining()});await find(row.value.tid).locator('input').press('Tab',{timeout:remaining()});
     await wait('header value committed',async()=>(await readHeaders())[index]?.value.value===h.value);
    }
    const observed=[];
    for(const row of await readHeaders()){
     const selected=row.value.variable_mode?(await readVariable(row)).filter(v=>v.selected):[];
     need(!row.value.variable_mode||selected.length===1,'header variable selection is ambiguous');
     observed.push({name:row.name.value,value:row.value.variable_mode?{variable:selected[0].name}:row.value.value});
    }
    need(observed.length===t.headers.length&&observed.every((h,i)=>h.name===t.headers[i].name&&JSON.stringify(h.value)===JSON.stringify(t.headers[i].value)),'custom header readback differs');
    configuration.headers=observed;
   }
   if(caption==='Дополнительные параметры'){
    const advanced=root+';AdditionalParamsWizard',flag=advanced+';pedUseResponseStub;ValueControl',file=advanced+';pedResponseStub;ValueControl';
    const descriptions=advanced+';pedProduceErrorDescs;ValueControl';
    const readFields=async keys=>{
     await guard();
     control=advanced+';'+keys[0]+';ValueControl';
     return page.evaluate(({advanced,keys})=>{
      const exact=tid=>document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']');
      const roots=exact(advanced),controller=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;
      if(roots.length!==1)throw Error('REST additional parameters page count: '+roots.length);
      if(controller.FCardLayout.getActiveItem().el.dom!==roots[0])throw Error('REST additional parameters page is not active');
      return keys.map(key=>{
       const matches=exact(advanced+';'+key+';ValueControl');
       if(matches.length!==1)throw Error('REST '+key+' control count: '+matches.length);
       const element=matches[0],field=Ext.getCmp(element.id);
       if(!roots[0].contains(element))throw Error('REST '+key+' is outside the active page');
       if(field?.el?.dom!==element)throw Error('REST '+key+' Ext component does not own the control');
       const xtype=field.getXType(),picker=key==='pedResponseStub';
       if(picker?xtype!=='pickerfield':!['checkbox','checkboxfield'].includes(xtype))throw Error('REST '+key+' unexpected xtype: '+xtype);
       if(!field.inputEl?.dom)throw Error('REST '+key+' input is unavailable');
       const value=field.getValue();
       if(typeof value!==(picker?'string':'boolean'))throw Error('REST '+key+' unexpected value type: '+typeof value);
       return value;
      });
     },{advanced,keys});
    };
    step='read additional parameters';
    const readDescriptions=async()=>(await readFields(['pedProduceErrorDescs']))[0];
    let observedDescriptions=await readDescriptions();
    if(t.produce_error_descriptions!==undefined&&observedDescriptions!==t.produce_error_descriptions){
     await click(descriptions+';DisplayEl');
     await wait('error descriptions readback',async()=>(await readDescriptions())===t.produce_error_descriptions);
     observedDescriptions=await readDescriptions();
    }
    configuration.produce_error_descriptions=observedDescriptions;
    const readSimulation=async()=>{
     const [enabled,file_path]=await readFields(['pedUseResponseStub','pedResponseStub']);
     return {enabled,file_path};
    };
    let observed=await readSimulation();
    if(t.simulation){
     if(t.simulation.enabled&&t.simulation.file_path!==observed.file_path){
      // Enable the native picker before editing its file path.
      if(!observed.enabled){await click(flag+';DisplayEl');observed=await wait('simulation enabled',async()=>{const s=await readSimulation();return s.enabled?s:null;});}
      await quiet();await guard();await point(file);effect=true;
      const input=find(file).locator('input');await input.fill(t.simulation.file_path,{timeout:remaining()});await input.press('Tab',{timeout:remaining()});
     }
     observed=await readSimulation();
     if(observed.enabled!==t.simulation.enabled)await click(flag+';DisplayEl');
     observed=await wait('simulation readback',async()=>{const s=await readSimulation();return s.enabled===t.simulation.enabled&&(!s.enabled||s.file_path===t.simulation.file_path)?s:null;});
    }
    configuration.simulation=observed;
   }
   if(caption==='Дополнительные параметры'&&t.new_node===true){
    const advanced=root+';AdditionalParamsWizard';
    const readDefaults=async()=>{await guard();return page.evaluate(({advanced})=>{
     const exact=tid=>document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']'),roots=exact(advanced),
      c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;
     if(roots.length!==1||c.FCardLayout.getActiveItem().el.dom!==roots[0])throw Error('Owned REST additional parameters page changed');
     return Object.fromEntries(['pedTimeout','pedFailedRequestRepeat'].map(key=>{
      const es=exact(advanced+';'+key+';ValueControl'),e=es[0],field=e&&Ext.getCmp(e.id);
      if(es.length!==1||!roots[0].contains(e)||field?.el?.dom!==e||field.getXType()!=='numberfield'
       ||!field.inputEl?.dom||field.inputEl.dom.readOnly||field.inputEl.dom.disabled)throw Error('REST default field binding unavailable');
      return [key,field.getValue()];
     }));
    },{advanced});};
    await quiet();await readDefaults();
    // A body stall after HTTP 200 reaches the native overall timeout without
    // another timeout interval; leave retry settings at their native value.
    const tid=advanced+';pedTimeout;ValueControl';await quiet();await guard();await point(tid);
    const input=find(tid).locator('input');effect=true;await input.fill('30',{timeout:remaining()});await input.press('Tab',{timeout:remaining()});
    const observed=await wait('REST timeout defaults readback',async()=>{const r=await readDefaults();return r.pedTimeout===30?r:null;});
    // Private configure evidence; the public parameter/readback contracts stay fixed.
    configuration.request_defaults={timeout_seconds:observed.pedTimeout,retries:observed.pedFailedRequestRepeat};
   }
   await advance();
  }
  throw Error('REST wizard page bound exceeded');
 }catch(error){
  const failure={code:error.code??'REST_CONFIGURE_REJECTED',step,control};
  try{failure.wizard=await page.evaluate(root=>{
   const visible=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).visibility!=='hidden';};
   const es=[...document.querySelectorAll('[data-tid='+JSON.stringify(root+';cardWizardPanel;p.h;p.t')+']')];
   return {caption:es.length===1?es[0].textContent.trim().slice(0,200):null,
    masks:[...document.querySelectorAll('.x-mask,.x-mask-msg,.bg-mask-message')].filter(visible).length,
    dialogs:[...document.querySelectorAll('.x-window')].filter(visible).length};
  },root);}catch{failure.wizard={unavailable:true};}
  // An open list hides the Close button of the wizard: put it away without a choice.
  if(await page.locator('[data-tid$=";boundlist"]:visible').count().catch(()=>0)&&control.endsWith(';trg_picker'))
   await find(control.slice(0,-';trg_picker'.length)).locator('input').press('Escape',{timeout:3000}).catch(()=>{});
  // A question left over the page would keep the wizard from being closed: it is declined, never confirmed.
  try{
   const {question,decline}=await page.locator('.x-window:visible').evaluateAll(es=>{
    const buttons=es.length===1?[...es[0].querySelectorAll('[data-tid^="msgbox"]')].map(e=>e.getAttribute('data-tid')):[];
    return {question:es.length===1?String(es[0].innerText??'').replace(/\s+/g,' ').trim().slice(0,300):null,decline:['cancel','no','ok'].map(key=>buttons.filter(tid=>tid.endsWith(';tlb;'+key))).find(found=>found.length===1)?.[0]??null};
   });
   if(question)failure.question=question;
   if(decline){const p=await find(decline).evaluate(e=>{const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};});await page.mouse.click(p.x,p.y);failure.question_declined=true;}
  }catch{}
  return {verified:false,cleanup_complete:!effect,effect_possible:effect,failure,error:(String(error.message)+'; '+JSON.stringify(failure)).slice(0,1000)};
 }
}
