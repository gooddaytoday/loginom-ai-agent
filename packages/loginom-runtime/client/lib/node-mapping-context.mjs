import {readPreparedNodeContext,validatePreparedNodeContext} from './node-context.mjs';

export function makeNodeMappingContextCode(binding, editor) {
  validatePreparedNodeContext(binding);
  if(editor!==undefined&&(!editor||Object.getPrototypeOf(editor)!==Object.prototype
    ||Object.getOwnPropertySymbols(editor).length!==0
    ||Object.values(Object.getOwnPropertyDescriptors(editor)).some(d=>!Object.hasOwn(d,'value'))
    ||Object.keys(editor).sort().join(',')!=='opening_operation_id,port_guid,record_id'
    ||!['opening_operation_id','record_id'].every(k=>typeof editor[k]==='string'&&editor[k].length>0&&editor[k].length<=256)
    ||typeof editor.port_guid!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(editor.port_guid)))
    throw Error('Exact owned input mapping editor binding required');
  return `async page=>(${readNodeMapping.toString()})(page,${JSON.stringify(binding)},${readPreparedNodeContext.toString()},${readMappingBrowser.toString()},${JSON.stringify(editor)})`;
}

export async function readNodeMapping(page,binding,readNode=readPreparedNodeContext,readBrowser=readMappingBrowser,editor) {
  const before=await readNode(page,binding);
  if(before.verified!==true||before.surface!=='wizard')return {verified:false,reason:'mapping_node_surface'};
  if(editor&&(!before.input_port||before.input_port.direction!=='input'||before.input_port.port!==0
    ||before.input_port.port_guid!==editor.port_guid||before.input_port.opening_operation_id!==editor.opening_operation_id))
    return {verified:false,reason:'mapping_editor_owner'};
  // Only the native, receipt-bound input owner selects the extra role set.
  const nodeType=before.input_port?.direction!=='input'?undefined
    :before.input_port.port===0&&before.input_port.node_icon_class==='bg-vendor-icon-javascript'?'programming.javascript'
    :before.input_port.port===0&&before.input_port.node_icon_class==='bg-vendor-icon-python'?'programming.python'
    :before.input_port.port===0&&before.input_port.node_icon_class==='bg-vendor-icon-assnrules'?'datamining.assn_rules'
    :before.input_port.node_icon_class==='bg-vendor-icon-ungroupdata'?['transform.ungroup_data#totals','transform.ungroup_data'][before.input_port.port]:undefined;
  const result=await page.evaluate(readBrowser,editor||nodeType?{prefix:binding.workflow_ref.prefix,editor,node_type:nodeType}:binding.workflow_ref.prefix);
  const after=await readNode(page,binding);
  if(JSON.stringify(before)!==JSON.stringify(after))return {verified:false,reason:'mapping_node_changed'};
  return {...result,node_context:after};
}

// Only local UI stores are read. No model loads, server requests or dataset APIs.
export function readMappingBrowser(request) {
  const prefix=typeof request==='string'?request:request.prefix,editor=typeof request==='string'?null:request.editor;
  // Ungroup retains usage 9 (share/weight) on its support input after Execute,
  // and usage 8 (order field) on both inputs. The native port receipt above
  // admits 9 only for that type and input 1, 8 for its inputs 0 and 1, in every
  // method; "8 only for seasonal" is enforced by supportedUngroupConfiguration
  // in ungroup-procedure.mjs, not here.
  const inputRolesByType={'datamining.assn_rules':[0,1,2,3,4,5,6,7,8,9],
    'transform.ungroup_data#totals':[0,1,2,3,4,5,6,7,8],'transform.ungroup_data':[0,1,2,3,4,5,6,7,8,9]};
  const inputRoles=Object.hasOwn(inputRolesByType,request?.node_type)?inputRolesByType[request.node_type]:[0,1,2,3,4,5,6,7];
  const fail=reason=>({verified:false,reason,source_identity_verified:false});
  const types={1:'boolean',2:'datetime',3:'real',4:'integer',5:'string',6:'variant'};
  const exact=tid=>[...document.querySelectorAll('[data-tid]')].filter(e=>e.getAttribute('data-tid')===tid);
  const wizard=exact(prefix+';WizrdMCF');
  const owned=name=>{const es=exact(prefix+';WizrdMCF;'+name);return es.length===1&&wizard.length===1&&wizard[0].contains(es[0]);};
  const factorWizard=owned('FactorAnalysisWizard')&&owned('DerivedDataSourceMappingEngineOutputPortWizard')
    &&owned('DerivedDataSourceMappingEngineOutputPortWizard-1')&&!exact(prefix+';WizrdMCF;DerivedDataSourceMappingEngineOutputPortWizard-2').length;
  const forms=['ColumnsMappingEngineOutputPortWizard','DerivedDataSourceOutputSocketWizard','DataSetOutputSocketWizard','TuneDataSourceMappingWizard','DerivedDataSourceMappingEngineOutputPortWizard',...(factorWizard?['DerivedDataSourceMappingEngineOutputPortWizard-1']:[])];
  const candidates=forms.flatMap(form=>exact(prefix+';WizrdMCF;'+form).filter(e=>e.checkVisibility({checkVisibilityCSS:true})).map(root=>({form,root})));
  if(candidates.length!==1)return fail('mapping_root');
  const {form,root}=candidates[0],input=form==='TuneDataSourceMappingWizard',grouped=['DerivedDataSourceOutputSocketWizard','DataSetOutputSocketWizard','DerivedDataSourceMappingEngineOutputPortWizard','DerivedDataSourceMappingEngineOutputPortWizard-1'].includes(form);
  const base=prefix+';WizrdMCF;'+form+';';
  // Only «Автоопределение столбцов: Все» defers the imported schema to execution;
  // its combo stays in the hidden format page of the same wizard.
  const modes=exact(prefix+';WizrdMCF;ImportTextFileParamsWizard;cbbAutoDetectColumnsMode;ValueControl');
  const modeInputs=modes.length===1&&wizard.length===1&&wizard[0].contains(modes[0])?[...modes[0].querySelectorAll('input:not([type="hidden"])')]:[];
  const importMapping=form==='ColumnsMappingEngineOutputPortWizard'&&exact(prefix+';WizrdMCF;ImportTextFileParamsWizard').length===1
    &&modeInputs.length===1&&modeInputs[0].value==='Все';
  // Output forms whose empty grid disables delete-all with a native mask: the data set socket and the
  // derived output of Variables to Table before «Get source columns» (B10 13/1, after D50).
  const emptyOutputForm=['DataSetOutputSocketWizard','DerivedDataSourceOutputSocketWizard'].includes(form);
  // A reopened, unexecuted package shows a linked input of any node the same way (D5b); outside a script
  // input Loginom's own disabled delete-all column has to confirm that the mapping is really empty.
  const emptyInput=input&&(['programming.javascript','programming.python'].includes(request?.node_type)
      ||globalThis.Ext?.getCmp?.(exact(base+'colTargetDelete')[0]?.id)?.disabled===true)
    &&['grdSourceColumns;tbl','grdTargetColumns;tbl'].every(key=>{
      const grids=exact(base+key),view=grids.length===1&&globalThis.Ext?.getCmp?.(grids[0].id),store=view?.getStore?.();
      return grids.length===1&&root.contains(grids[0])&&view?.el?.dom===grids[0]
        &&store?.$className==='Ext.data.Store'&&store.isLoading?.()===false&&store.getCount?.()===0
        &&store.getTotalCount?.()===0&&Array.isArray(store.getData?.()?.items)&&store.getData().items.length===0;
    });
  const masks=[...document.querySelectorAll('.x-mask,.x-mask-msg,.bg-mask-message')].filter(e=>e.checkVisibility({checkVisibilityCSS:true}));
  if(masks.some(e=>{
    // The empty output grid disables delete-all with an Ext control mask.
    // Other masks still block reading the cached mapping stores.
    const parent=e.parentElement,columnTid=base+'colTargetDelete',wizard=exact(prefix+';WizrdMCF');
    const model=globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab?.()?.Controller?.FController;
    const column=parent&&globalThis.Ext?.getCmp?.(parent.id);
    // A fixed host binding may read the original caches behind its own input
    // field editor. The global modal backdrop is not a loading/reconnect mask.
    if(input&&editor&&masks.length===1&&e.classList?.contains('x-mask')
      &&!e.classList.contains('x-mask-msg')&&!e.classList.contains('bg-mask-message')
      &&e.getAttribute('role')==='presentation'&&!e.textContent.trim()&&parent===document.body
      &&parent.getAttribute('data-tid')==='MF'&&wizard.length===1&&model?.FView?.el?.dom===wizard[0]
      &&wizard[0].contains(root)){
      const forms=exact('EditTuneColumnDefForm').filter(f=>f.checkVisibility({checkVisibilityCSS:true}));
      const grids=exact(base+'grdTargetColumns;tbl').filter(g=>root.contains(g));
      const component=forms.length===1&&globalThis.Ext?.getCmp?.(forms[0].id),native=component?.Controller;
      const records=Object.getOwnPropertyDescriptor(native??{},'Records')?.value;
      const nativeView=Object.getOwnPropertyDescriptor(native??{},'FView')?.value;
      const addMode=Object.getOwnPropertyDescriptor(native??{},'FAddMode')?.value;
      const manager=component?.zIndexManager,view=grids.length===1&&globalThis.Ext?.getCmp?.(grids[0].id),store=view?.getStore?.();
      const selected=grids.length===1?[...grids[0].querySelectorAll('table.x-grid-item-selected')]:[];
      const rowIndex=selected.length===1?selected[0].getAttribute('data-recordindex'):null;
      const index=typeof rowIndex==='string'&&/^(?:0|[1-9]\d*)$/.test(rowIndex)?Number(rowIndex):-1;
      if(forms.length===1&&forms[0].matches('.x-window')&&component?.el?.dom===forms[0]
        &&component.$className==='bg.wizards.columns.view.EditColumnDefForm'&&component.modal===true&&component.hidden===false
        &&native?.constructor?.name==='EditTuneColumnDefForm'&&nativeView?.el?.dom===forms[0]&&addMode===false
        &&manager===globalThis.Ext?.WindowManager&&manager?.front===component&&manager.mask?.dom===e
        &&Array.isArray(records)&&records.length===1&&records[0]?.isModel===true&&String(records[0].internalId)===editor.record_id
        &&view?.el?.dom===grids[0]&&store?.$className==='Ext.data.Store'&&!store.isLoading?.()
        &&Number.isSafeInteger(index)&&index>=0&&store.getAt?.(index)===records[0]
        &&selected[0].getAttribute('data-recordid')===editor.record_id&&selected[0].getAttribute('data-boundview')===grids[0].id)
        return false;
    }
    // «Автоопределение столбцов: Все» fixes the imported schema, so the same
    // native disabled delete-all column also appears in the text import's own
    // generic output mapping form. Other nodes keep the stricter admission.
    return !((emptyOutputForm||importMapping||emptyInput)&&e.classList?.contains('x-mask')
      &&!e.classList.contains('x-mask-msg')&&!e.classList.contains('bg-mask-message')
      &&e.getAttribute('role')!=='dialog'&&!e.textContent.trim()
      &&parent?.getAttribute('data-tid')===columnTid&&exact(columnTid).length===1&&root.contains(parent)
      &&wizard.length===1&&model?.FView?.el?.dom===wizard[0]&&wizard[0].contains(root)
      &&column?.el?.dom===parent&&column.disabled===true&&masks.filter(mask=>mask.parentElement===parent).length===1);
  }))return {...fail('mapping_mask'),form,import_pages:exact(prefix+';WizrdMCF;ImportTextFileParamsWizard').length,mask_detail:masks.slice(0,4).map(e=>{
    try{return {cls:String(e.className??'').slice(0,80),role:e.getAttribute('role'),parent_tid:e.parentElement?.getAttribute('data-tid')??null,
      parent_cls:String(e.parentElement?.className??'').slice(0,80),text:String(e.textContent??'').trim().slice(0,40)};}catch{return null;}})};
  const grids=['grdSourceColumns;tbl','grdTargetColumns;tbl'].map(s=>exact(base+s));
  if(grids.some(es=>es.length!==1||!root.contains(es[0])))return fail('mapping_grids');
  const elements=grids.map(es=>es[0]),views=elements.map(e=>globalThis.Ext?.getCmp?.(e.id));
  if(views.some((v,i)=>v?.el?.dom!==elements[i]))return fail('mapping_views');
  const stores=views.map(v=>v.getStore?.());
  if(stores[0]===stores[1])return fail('mapping_same_store');
  const inventories=[];
  for(const store of stores) {
    if(store?.$className!=='Ext.data.Store'||store.isBufferedStore||store.isLoading?.())return fail('mapping_store');
    const data=store.getData?.(),records=data?.items,source=data?.getSource?.()?.items;
    // After node reconfiguration Loginom's grouped target total can count only
    // active columns. Admit that observed form only with the complete unfiltered
    // cached source collection; every active/excluded record is validated below.
    const total=store.getTotalCount?.(),activeTotal=grouped&&store===stores[1]&&Array.isArray(records)&&Array.isArray(source)
      &&total===records.filter(r=>r?.data?.GroupField==='').length;
    const proxy=store.getProxy?.();
    // CollectionProxy keeps the last load's total after a local deletion. The
    // complete unfiltered cache and mutation-specific before/after proof remain
    // authoritative; remote/paged stores never receive this allowance.
    const localTotal=grouped&&store===stores[1]&&proxy?.$className==='bg.ext.CollectionProxy'
      &&store.currentPage===1&&store.getRemoteFilter?.()===false&&store.getRemoteSort?.()===false
      &&proxy.pendingOperations&&Object.keys(proxy.pendingOperations).length===0
      &&Array.isArray(source)&&Number.isSafeInteger(total)&&total>=0&&total<=1000;
    if(!Array.isArray(records)||records.length>1000||store.getCount?.()!==records.length||total!==records.length&&!activeTotal&&!localTotal
      ||source&&(!Array.isArray(source)||source.length!==records.length||new Set(source).size!==records.length||source.some(r=>!records.includes(r))))return fail('mapping_filtered_store');
    const ids=new Set(),names=new Set(),fieldIds=new Set(),groupIndices=new Map();
    for(const [i,r] of records.entries()) {
      const d=r?.data,id=String(r?.internalId??'');
      const group=grouped?d?.GroupField:'';
      if(grouped&&(group!==''&&(store!==stores[1]||group!=='Исключенные')))return fail('mapping_group');
      const index=grouped?(groupIndices.get(group)??0):i;
      if(!r?.isModel||!id||ids.has(id)||d?.Index!==index||!Number.isSafeInteger(d.ID)||d.ID<0
        ||fieldIds.has(d.ID)||typeof d.Name!=='string'||!d.Name||d.Name.length>=240||names.has(d.Name)
        ||typeof d.Required!=='boolean'||typeof d.DisplayName!=='string'||d.DisplayName.length>=240||!types[d.DataType]||d.Broken!==false)
        return fail('mapping_record');
      ids.add(id);names.add(d.Name);fieldIds.add(d.ID);
      groupIndices.set(group,index+1);
    }
    inventories.push(records);
  }
  const [sources,targets]=inventories,linked=new Set(),excludedSources=new Map(),excludedTargets=new Set(),absentSources=[];
  const describe=r=>({record_id:String(r.internalId),field_id:String(r.data.ID),index:r.data.Index,
    name:r.data.Name,label:r.data.DisplayName,type:types[r.data.DataType],required:r.data.Required});
  for(const target of targets) {
    if(input&&(!inputRoles.includes(target.data.UsageType)||typeof target.data.ReverseBroken!=='boolean'||target.data.ReverseBroken))return fail('mapping_input_usage');
    if(![0,1,2].includes(target.data.DataKind))return fail('mapping_target_kind');
    if(grouped&&typeof target.data.IsDerived!=='boolean')return fail('mapping_inherited');
    const source=target.data.ConnectedRecord;
    if(grouped&&target.data.GroupField==='Исключенные') {
      const matches=sources.filter(s=>s.data.Name===target.data.Name&&s.data.DataType===target.data.DataType);
      // A reopened, unexecuted Calculator fetches no source for its unused inputs. Their
      // excluded outputs keep the inventory but never prove a mapping (verified stays false).
      const absent=['DerivedDataSourceOutputSocketWizard','DerivedDataSourceMappingEngineOutputPortWizard'].includes(form)&&sources.length>0&&!sources.some(s=>s.data.Name===target.data.Name);
      if(source!=null||target.data.Required!==false||target.data.IsDerived!==false
        ||target.data.SourceDisplayName!==null||target.data.SourceDataType!==null||target.data.DataKind!==0
        ||(sources.length>0&&!absent&&(matches.length!==1||matches[0].data.Required!==false||matches[0].data.ConnectedRecord!=null)))
        return fail('mapping_excluded_source');
      excludedTargets.add(target);
      if(absent)absentSources.push(target.data.Name);
      if(matches.length===1)excludedSources.set(target,matches[0]);
      continue;
    }
    if(source==null)continue;
    // D47: Loginom added a twin for a retyped source and kept it after the type was restored, so two input fields name
    // the same source and the source answers only the twin. A stable native state, reported for a verified refusal.
    const twin=sources.includes(source)&&source.data.ConnectedRecord!==target&&targets.includes(source.data.ConnectedRecord)
     &&source.data.ConnectedRecord.data.ConnectedRecord===source?source.data.ConnectedRecord:null;
    if(twin)return {...fail('mapping_duplicate_source'),
     duplicates:[{name:target.data.Name,type:types[target.data.DataType],twin:twin.data.Name,source:source.data.Name}]};
    if(!sources.includes(source)||source.data.ConnectedRecord!==target||linked.has(source)
      ||target.data.SourceDisplayName!==source.data.DisplayName||target.data.SourceDataType!==source.data.DataType)
      return fail('mapping_connected_record');
    linked.add(source);
  }
  if(sources.some(s=>s.data.ConnectedRecord!=null&&(!targets.includes(s.data.ConnectedRecord)
    ||s.data.ConnectedRecord.data.ConnectedRecord!==s)))return fail('mapping_reverse_record');
  const linkModes=exact(base+'rbLinks');
  const links=(grouped||input)&&linkModes.length===1&&linkModes[0].classList.contains('x-form-cb-checked');
  let sourceSelection;
  if(links){
    const radio=globalThis.Ext?.getCmp?.(linkModes[0].id),table=exact(base+'rbTable');
    if(radio?.el?.dom!==linkModes[0]||radio.getValue?.()!==true||table.length!==1
      ||globalThis.Ext?.getCmp?.(table[0].id)?.getValue?.()!==false)return fail('mapping_links_mode');
    const selected=views[0].getSelectionModel?.()?.getSelection?.();
    if(!Array.isArray(selected)||selected.some(r=>!sources.includes(r))||new Set(selected).size!==selected.length)return fail('mapping_source_selection');
    const sourceRows=[...elements[0].querySelectorAll('table.x-grid-item')],seen=new Set();
    if(!sourceRows.length||sourceRows.length>200)return fail('mapping_source_render_bound');
    for(const row of sourceRows){
      const index=Number(row.getAttribute('data-recordindex')),source=sources[index];
      if(!Number.isSafeInteger(index)||!source||seen.has(index)||row.getAttribute('data-recordid')!==String(source.internalId)
        ||row.getAttribute('data-boundview')!==elements[0].id)return fail('mapping_source_render_identity');
      const cells=exact(base+'colSourceName_'+source.data.Name).filter(c=>row.contains(c));
      if(cells.length!==1||cells[0].textContent!==source.data.DisplayName
        ||row.classList.contains('x-grid-item-selected')!==selected.includes(source))return fail('mapping_source_render_value');
      seen.add(index);
    }
    sourceSelection={verified:true,record_ids:selected.map(r=>String(r.internalId))};
  }
  // An empty source cache can hide the source column after reconfiguration.
  // This proves configured targets only, never a complete source mapping.
  let pendingSource=null;
  if(form==='DataSetOutputSocketWizard'&&!links&&sources.length===0&&targets.length>0
    &&targets.every(t=>t.data.GroupField===''&&t.data.ConnectedRecord==null
      &&t.data.SourceDisplayName==null&&t.data.SourceDataType==null)){
    const header=views[1].headerCt??views[1].ownerGrid?.headerCt;
    const headerTid=base+'grdTargetColumns;headercontainer',headers=exact(headerTid);
    if(headers.length===1&&header?.el?.dom===headers[0]&&root.contains(headers[0])){
      const columns=header.getGridColumns?.();
      if(Array.isArray(columns)&&columns.length>0&&columns.length<=32){
        const candidates=columns.filter(c=>c.dataIndex==='SourceDisplayName');
        const sourceHeader=exact(base+'colSourceDisplayName');
        if(candidates.length===1&&sourceHeader.length===1){
          const column=candidates[0];
          if(column.itemId==='colSourceDisplayName'&&column.hidden===true&&column.el?.dom===sourceHeader[0]
            &&headers[0].contains(sourceHeader[0])&&!sourceHeader[0].checkVisibility({checkVisibilityCSS:true}))
            pendingSource={kind:'hidden_source_column',header_tid:headerTid,column_tid:base+'colSourceDisplayName',
              data_index:'SourceDisplayName',item_id:'colSourceDisplayName',hidden:true,visible:false,
              source_count:0,target_count:targets.length,native_header_verified:true};
        }
      }
    }
  }
  const rows=[...elements[1].querySelectorAll('table.x-grid-item')],rendered=new Set();
  // A cold code-generated output can have two fully empty cached stores.
  // Nonempty inventories still require rendered rows as an independent witness.
  // «Все» defines the imported schema only when the node executes: the text import's cached mapping is empty until then.
  if(!rows.length&&!((emptyOutputForm||importMapping||emptyInput)&&sources.length===0&&targets.length===0)||rows.length>200)return {...fail('mapping_render_bound'),form,counts:{sources:sources.length,targets:targets.length,rows:rows.length}};
  for(const row of rows) {
    const index=Number(row.getAttribute('data-recordindex')),target=targets[index];
    if(!Number.isSafeInteger(index)||index<0||!target||rendered.has(index)
      ||row.getAttribute('data-recordid')!==String(target.internalId)||row.getAttribute('data-boundview')!==elements[1].id)
      return fail('mapping_render_identity');
    for(const [key,value] of (links?[['colDisplayName_',target.data.DisplayName]]:[['colName_',target.data.Name],['colDisplayName_',target.data.DisplayName],
      ['colSourceDisplayName_',target.data.ConnectedRecord?.data.DisplayName??'']])) {
      const cells=exact(base+key+target.data.Name).filter(c=>row.contains(c));
      if(pendingSource&&key==='colSourceDisplayName_'){
        if(cells.length!==0)return fail('mapping_hidden_source_cell');
        continue;
      }
      // Ext renders an unconnected source cell as one NBSP. This is a
      // placeholder for a verified absent link, not whitespace in a label.
      const emptySource=key==='colSourceDisplayName_'&&target.data.ConnectedRecord==null
        &&value===''&&cells[0]?.textContent==='\u00a0';
      if(cells.length!==1||cells[0].textContent!==value&&!emptySource){
        // Failure-only local UI diagnostics. Hidden/missing columns remain a
        // refusal; neither these headers nor the cached targets admit a mapping.
        let headerDiagnostic={status:'unavailable'};
        try{
          const header=views[1].headerCt??views[1].ownerGrid?.headerCt;
          if(header?.el?.dom&&root.contains(header.el.dom)){
            const columns=header.getGridColumns?.();
            if(Array.isArray(columns)&&columns.length<=32)headerDiagnostic={status:'observed',
              header_tid:header.el.dom.getAttribute('data-tid'),columns:columns.map(column=>({
                data_index:typeof column.dataIndex==='string'?column.dataIndex.slice(0,128):null,
                item_id:typeof column.itemId==='string'?column.itemId.slice(0,128):null,
                hidden:typeof column.hidden==='boolean'?column.hidden:null,
                dom_present:!!column.el?.dom,dom_in_owner:!!column.el?.dom&&root.contains(column.el.dom),
                dom_tid:column.el?.dom&&root.contains(column.el.dom)?column.el.dom.getAttribute('data-tid')?.slice(0,256)??null:null,
                visible:column.el?.dom&&root.contains(column.el.dom)?column.el.dom.checkVisibility({checkVisibilityCSS:true}):null}))};
          }
        }catch{headerDiagnostic={status:'diagnostic_failed'};}
        return {...fail('mapping_render_value'),
          render_mismatch:{form,row_index:index,column:key,field_name:target.data.Name,expected:value,
            cell_count:cells.length,cells:cells.slice(0,2).map(cell=>({text:cell.textContent.slice(0,240),
              truncated:cell.textContent.length>240})),source_connected:target.data.ConnectedRecord!=null,
            source_count:sources.length,target_count:targets.length,headers:headerDiagnostic,
            cached_targets:targets.slice(0,32).map(t=>({...describe(t),data_kind:t.data.DataKind,
              connected:t.data.ConnectedRecord!=null,source_label:typeof t.data.SourceDisplayName==='string'?t.data.SourceDisplayName.slice(0,240):null})),
            cached_targets_truncated:targets.length>32,
            row_cell_tids:[...row.querySelectorAll('[data-tid]')].slice(0,32).map(cell=>cell.getAttribute('data-tid')?.slice(0,256)??null)}};
      }
    }
    rendered.add(index);
  }
  const buttons=exact(base+'btnAutoSyncThroughColumns'),button=buttons[0];
  const native=button&&globalThis.Ext?.getCmp?.(button.id);
  if(buttons.length!==1||!root.contains(button)||!button.checkVisibility({checkVisibilityCSS:true})||native?.el?.dom!==button
    ||typeof native.pressed!=='boolean'||native.pressed!==button.classList.contains('x-btn-pressed'))return fail('mapping_autosync');
  const produce=exact(base+'btnProduceType');
  const produceNative=produce.length===1&&globalThis.Ext?.getCmp?.(produce[0].id);
  const produceMode=produceNative?.el?.dom===produce[0]?{'bg-TBGDerivedProxyProduceType-dptSupplement':'supplement','bg-TBGDerivedProxyProduceType-dptReplace':'replace','bg-TBGDerivedProxyProduceType-dptDefault':'default'}[produceNative.iconCls]:null;
  return {...(produceMode?{produce_mode:produceMode}:{}),verified:pendingSource===null&&!absentSources.length,
    source_identity_verified:(sources.length>0||targets.length===0)&&!absentSources.length,inventory_complete:true,
    ...(pendingSource?{reason:'mapping_source_pending',configured_inventory_verified:true,source_pending:pendingSource}:{}),
    ...(absentSources.length?{reason:'mapping_excluded_source_absent',absent_excluded_sources:absentSources}:{}),
    ...(grouped||input?{mapping_wizard:form}:{}),
    ...(links?{source_selection:sourceSelection}:{}),
    state_source:'cached_mapping_stores',autosync:native.pressed,
    source_fields:sources.map(describe),target_fields:targets.map((t,i)=>({...describe(t),
      ...(input?{usage_type:t.data.UsageType,default_usage_type:t.data.DefaultUsageType,origin_type:t.data.OriginType,inherited:t.data.IsDerived}:{}),
      ...(grouped?{index:i,group_index:t.data.Index,excluded:excludedTargets.has(t),inherited:t.data.IsDerived,
        exclusion_source:excludedSources.has(t)?describe(excludedSources.get(t)):null}:{}),
      data_kind:{0:'Неопределенное',1:'Непрерывный',2:'Дискретный'}[t.data.DataKind],
      source:t.data.ConnectedRecord?describe(t.data.ConnectedRecord):null})),rendered_indices:[...rendered],
    settings_applied:false,package_saved:false};
}
