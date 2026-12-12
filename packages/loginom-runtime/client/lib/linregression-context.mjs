import {readPreparedNodeContext,validatePreparedNodeContext} from './node-context.mjs';

export function makeLinRegressionContextCode(binding) {
 validatePreparedNodeContext(binding);
 return `async page=>(${readLinRegressionContext.toString()})(page,${JSON.stringify(binding)},${readPreparedNodeContext.toString()},${readLinRegressionBrowser.toString()})`;
}

export async function readLinRegressionContext(page,binding,readNode=readPreparedNodeContext,readBrowser=readLinRegressionBrowser) {
 const before=await readNode(page,binding);
 if(!before.verified||before.surface!=='wizard'||before.input_port||before.output_port)return {verified:false,reason:'linregression_node_surface'};
 const result=await page.evaluate(readBrowser,binding.workflow_ref.prefix),after=await readNode(page,binding);
 if(JSON.stringify(before)!==JSON.stringify(after))return {verified:false,reason:'linregression_node_changed'};
 return {...result,node_context:after};
}

// Observe the complete local collection; never load a proxy or execute a
// conversion. Record IDs survive edits, whereas field names and DOM tids change.
// Input-source correspondence is a separate proof, not inferred from labels.
export function readLinRegressionBrowser(prefix) {
 const exactValue=tid=>{const es=[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')],c=es.length===1&&globalThis.Ext?.getCmp?.(es[0].id);return c?.el?.dom===es[0]&&typeof c.getValue==='function'?c:null;};
 const active=tid=>{const es=[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')],e=es[0],b=e?.getBoundingClientRect();return es.length===1&&e.checkVisibility({checkVisibilityCSS:true})&&b.width>0&&b.height>0&&b.x>=0&&b.y>=0&&b.x<innerWidth&&b.y<innerHeight;};
 for(const [kind,card,names] of [
  ['parameters','LinRegressionWizard',['pedAutoMethod','pedRegressionMethod','pedDenormalize','pedUseDetailedSettings','pedShowRefCoeffs']],
  ['details','LinRegressionWizard-1',['pedEpsilon','pedIntercept','pedPredictionIntervalLevel','pedLassoSetupMethod','pedLambdaLasso','pedRidgeSetupMethod','pedLambdaRidge','pedRegSelQuality','pedAddSignificance','pedRemoveSignificance']]
 ]){
  const base=prefix+';WizrdMCF;'+card;if(!active(base))continue;
  const values={},switches={},disabled={};
  for(const name of names){const c=exactValue(base+';'+name+';ValueControl');if(!c)return {verified:false,reason:'linregression_control'};values[name]=c.getValue();if(kind==='details'&&['pedRegSelQuality','pedAddSignificance','pedRemoveSignificance','pedRidgeSetupMethod','pedLambdaRidge','pedLassoSetupMethod','pedLambdaLasso'].includes(name)){if(typeof c.isDisabled!=='function')return {verified:false,reason:'linregression_disabled'};disabled[name]=c.isDisabled();}const es=[...document.querySelectorAll('[data-tid='+JSON.stringify(base+';'+name+';SwitchButton')+']')];if(es.length>1)return {verified:false,reason:'linregression_switch'};switches[name]=es.length===1&&globalThis.Ext?.getCmp?.(es[0].id)?.pressed===true;}
  if(kind==='parameters'&&(!Number.isInteger(values.pedRegressionMethod)||!['pedAutoMethod','pedDenormalize','pedUseDetailedSettings','pedShowRefCoeffs'].every(k=>typeof values[k]==='boolean')))return {verified:false,reason:'linregression_initializing'};
  if(kind==='details'&&(!(typeof values.pedEpsilon==='number'&&values.pedEpsilon>0)||typeof values.pedIntercept!=='boolean'))return {verified:false,reason:'linregression_initializing'};
  const selection=kind==='details'&&exactValue(base+';pedRegSelQuality;ValueControl'),store=selection?.getStore?.(),records=store?.getData?.()?.items;
  const selection_choices=Array.isArray(records)&&records.length===7&&!store.isLoading?.()?records.map(r=>({value:r.data?.[selection.valueField],label:r.data?.[selection.displayField]})):[];
  const options=name=>{const c=exactValue(base+';'+name+';ValueControl'),store=c?.getStore?.(),rs=store?.getData?.()?.items;return Array.isArray(rs)&&!store.isLoading?.()?rs.map(r=>({value:r.data?.[c.valueField],label:r.data?.[c.displayField]})):[];};
  return {verified:true,kind,values,switches,disabled,selection_choices,...(kind==='parameters'?{method_choices:options('pedRegressionMethod')}:{ridge_choices:options('pedRidgeSetupMethod'),lasso_choices:options('pedLassoSetupMethod')})};
 }
 const partitionBase=prefix+';WizrdMCF;LearnPartitionWizard';
 if(active(partitionBase)){
  const sizeValue=(role,suffix)=>{
   const base=partitionBase+';SizeGridForm;'+role+';FloatPropEdit'+suffix;
   for(const tid of [base+';PropContainer;ValueContainer;ValueControl',base+';ValueControl']){const c=exactValue(tid);if(c)return {c,tid};}
   return {c:null,tid:base+';PropContainer;ValueContainer;ValueControl'};
  };
  const values={};
  for(const [key,pair] of [['train',sizeValue('colRelativeSize','')],['test',sizeValue('colRelativeSize','-1')],['sampling',{c:exactValue(partitionBase+';pedSamplingMethod;ValueControl')}],['validation',{c:exactValue(partitionBase+';ValidationSettings;pedLearnValidationMethod;ValueControl')}]]){
   if(!pair.c||!Number.isFinite(pair.c.getValue()))return {verified:false,reason:'linregression_partition'};
   values[key]=pair.c.getValue();
  }
  const sizes=[];
  const sizeGridEl=[...document.querySelectorAll('[data-tid='+JSON.stringify(partitionBase+';SizeGridForm;grdDataSet')+']')][0]??null;
  const sizeGridItems=sizeGridEl?globalThis.Ext?.getCmp?.(sizeGridEl.id)?.getStore?.()?.getData?.()?.items:null;
  for(const index of [0,1]){
   const suffix=index?'-1':'',base=partitionBase+';SizeGridForm;';
   const abs=sizeValue('colAbsoluteSize',suffix),rel=sizeValue('colRelativeSize',suffix);
   const absolute_control_tid=abs.tid,absolute=abs.c,relative=rel.c;
   const rowId=Array.isArray(sizeGridItems)&&sizeGridItems[index]?String(sizeGridItems[index].internalId):null;
   const rowEl=rowId&&sizeGridEl?[...sizeGridEl.querySelectorAll('[data-recordid]')].find(e=>e.getAttribute('data-recordid')===rowId):null;
   const rowCells=rowEl?[...rowEl.querySelectorAll('[data-tid]')].filter(e=>(e.getAttribute('data-tid')??'').startsWith(base+'colSizeType_')&&e.querySelectorAll('img[role=button]').length===1):[];
   const cells=rowCells.length===1?rowCells:[...document.querySelectorAll('[data-tid='+JSON.stringify(base+'colSizeType_'+index)+']')].filter(e=>e.querySelectorAll('img[role=button]').length===1),icons=cells.length===1?cells[0].querySelectorAll('img[role=button]'):[];
   const identity=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')],icon=icons[0],icon_ref=identity?.document===document?identity.ids?.get(icon):null;
   if(!absolute||!relative||typeof absolute.isDisabled!=='function'||typeof relative.isDisabled!=='function'||absolute.isDisabled()===relative.isDisabled()
    ||!Number.isSafeInteger(absolute.getValue())||absolute.getValue()<0||icons.length!==1||typeof icon_ref!=='string'||identity.refs?.get(icon_ref)?.deref()!==icon)return {verified:false,reason:'linregression_partition_units'};
   for(const key of ['colAbsoluteSize','colRelativeSize']){
    const es=[...document.querySelectorAll('[data-tid='+JSON.stringify(base+key+';FloatPropEdit'+suffix+';SwitchButton')+']')];
    if(es.length!==1||globalThis.Ext?.getCmp?.(es[0].id)?.pressed!==false)return {verified:false,reason:'linregression_partition_binding'};
   }
   sizes.push({index,unit:absolute.isDisabled()?'percent':'rows',count:absolute.getValue(),absolute_control_tid,icon_ref});
  }
  let sequence=null;
  if(values.sampling===1){
   const es=[...document.querySelectorAll('[data-tid='+JSON.stringify(partitionBase+';SequenceMethodForm;grdSequence')+']')],grid=es.length===1&&globalThis.Ext?.getCmp?.(es[0].id),store=grid?.getStore?.(),records=store?.getData?.()?.items;
   if(grid?.el?.dom!==es[0]||store?.$className!=='Ext.data.Store'||store.isLoading?.()||store.isBufferedStore||!Array.isArray(records)||records.length!==3||store.getCount?.()!==3
    ||records.some((r,i)=>!r.isModel||r.data?.SequenceOrder!==i||![0,1,2].includes(r.data?.PartitionType)||r.data?.SizePath!==''))return {verified:false,reason:'linregression_partition_sequence'};
   sequence=records.map(r=>r.data.PartitionType);
   if(new Set(sequence).size!==3)return {verified:false,reason:'linregression_partition_sequence'};
  }
  return {verified:true,kind:'partition',values,sizes,sequence};
 }

 const normBase=prefix+';WizrdMCF;NormTuneWizard;',normRoots=[...document.querySelectorAll('[data-tid='+JSON.stringify(normBase.slice(0,-1))+']')];
 if(active(normBase.slice(0,-1))){
  const fail=reason=>({verified:false,reason}),exact=t=>[...document.querySelectorAll('[data-tid='+JSON.stringify(t)+']')];
  const component=t=>{const es=exact(t),c=es.length===1&&globalThis.Ext?.getCmp?.(es[0].id);return c?.el?.dom===es[0]?c:null;};
  const grid=component(normBase+'grdNormColumns;tbl'),store=grid?.getStore?.(),records=store?.getData?.()?.items;
  if(store?.$className!=='Ext.data.Store'||store.getProxy?.()?.$className!=='bg.ext.CollectionProxy'||store.isLoading?.()||store.isBufferedStore||!Array.isArray(records)||records.length>1000||store.getCount?.()!==records.length)return fail('linregression_norm_inventory');
  const selected=grid.getSelectionModel?.().getSelection?.();if(!Array.isArray(selected)||selected.some(r=>!records.includes(r)))return fail('linregression_norm_selection');
  const fields=[];for(const r of records){const d=r?.data;if(!r?.isModel||typeof d?.Name!=='string'||![3,4,5].includes(d.DataType)||![3,4].includes(d.UsageType)||!Number.isInteger(d.NormType)||typeof d.Importance!=='number'||typeof d.Irremovable!=='boolean')return fail('linregression_norm_record');
   fields.push({record_id:String(r.internalId),name:d.Name,label:d.DisplayName,type:{3:'real',4:'integer',5:'string'}[d.DataType],index:d.Index,norm_type:d.NormType,importance:d.Importance,irremovable:d.Irremovable});}
  if(new Set(fields.map(f=>f.name)).size!==fields.length||new Set(fields.map(f=>f.record_id)).size!==fields.length)return fail('linregression_norm_identity');
  const editorBase=prefix+';WizrdMCF;ColumnsEditForm',editors=exact(editorBase).filter(e=>e.checkVisibility({checkVisibilityCSS:true}));let editor=null;
  if(editors.length){const c=component(editorBase)?.Controller,rs=c?.FRecords,choice=component(editorBase+';cbxNormType');
   if(editors.length!==1||c?.FView?.el?.dom!==editors[0]||!Array.isArray(rs)||rs.length===0||rs.length!==selected.length||rs.some(r=>!records.includes(r)||!selected.includes(r))||!Number.isInteger(choice?.getValue?.()))return fail('linregression_norm_editor');
   editor={root_tid:editorBase,record_ids:rs.map(r=>String(r.internalId)),norm_type:choice.getValue()};
  }
  let indicator;
  if(!editor&&selected.length===1&&selected[0].data.DataType===5){
   const base=normBase+'NormSettingsForm;DiscreteNormParamsForm;',reference=component(base+'cbxReferenceType'),valuesGrid=component(base+'grdUniqueValues;tbl'),valuesStore=valuesGrid?.getStore?.(),values=valuesStore?.getData?.()?.items;
   if(!reference||!Number.isInteger(reference.getValue?.())||reference.isDisabled?.()!==false||valuesStore?.$className!=='Ext.data.Store'||valuesStore.getProxy?.()?.$className!=='Ext.data.proxy.Memory'||valuesStore.isLoading?.()||valuesStore.isBufferedStore||!Array.isArray(values)||values.length>1000||valuesStore.getCount?.()!==values.length||values.some(r=>!r.isModel||typeof r.data?.UniqueValue!=='string'||typeof r.data.Selected!=='boolean'||!Number.isSafeInteger(r.data.RefCount)||r.data.RefCount<0)||new Set(values.map(r=>r.data.UniqueValue)).size!==values.length)return fail('linregression_indicator_values');
   indicator={record_id:String(selected[0].internalId),field:selected[0].data.Name,reference_type:reference.getValue(),values:values.map((r,index)=>({index,value:r.data.UniqueValue,count:r.data.RefCount,selected:r.data.Selected}))};
  }
  const status=exact(normBase+'txtActivationPortStatus'),input=status.length===1?status[0].querySelector('input'):null;
  return {verified:true,kind:'normalization',inventory_complete:true,fields,selected:selected.map(r=>String(r.internalId)),editor,...(indicator?{indicator}:{}),source_status:typeof input?.value==='string'?input.value:null};
 }

 const fail=reason=>({verified:false,reason}),base=prefix+';WizrdMCF;TuneDataSourceInputPortWizard;';
 const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
 const roots=exact(base.slice(0,-1)),root=roots[0];
 if(roots.length!==1||!root.checkVisibility({checkVisibilityCSS:true}))return fail('linregression_root');
 if([...document.querySelectorAll('.x-mask,.x-mask-msg,.bg-mask-message')].some(e=>e.checkVisibility({checkVisibilityCSS:true})))return fail('linregression_mask');
 if(['EditTuneColumnDefForm',prefix+';WizrdMCF;EditTuneColumnDefForm'].some(t=>exact(t).some(e=>e.checkVisibility({checkVisibilityCSS:true}))))return fail('linregression_editor');
 const component=key=>{const es=exact(base+key),e=es[0],c=es.length===1&&globalThis.Ext?.getCmp?.(e.id);return c?.el?.dom===e&&root.contains(e)?c:null;};
 const grid=component('grdTargetColumns'),store=grid?.getStore?.(),proxy=store?.getProxy?.();
 const data=store?.getData?.(),records=data?.items,source=data?.getSource?.()?.items;
 if(store?.$className!=='Ext.data.Store'||store.isBufferedStore||store.isLoading?.()
  ||proxy?.$className!=='bg.ext.CollectionProxy'||!proxy.pendingOperations||Object.keys(proxy.pendingOperations).length
  ||store.currentPage!==1||store.getRemoteFilter?.()!==false||store.getRemoteSort?.()!==false
  ||!Array.isArray(records)||records.length>1000||store.getCount?.()!==records.length||store.getTotalCount?.()!==records.length
  ||source&&(!Array.isArray(source)||source.length!==records.length||new Set(source).size!==records.length||source.some(r=>!records.includes(r))))return fail('linregression_inventory');
 const selection=grid.getSelectionModel?.().getSelection?.();
 if(!Array.isArray(selection)||selection.some(r=>!records.includes(r)))return fail('linregression_selection');
 const types={1:'boolean',2:'datetime',3:'real',4:'integer',5:'string',6:'variant'},kinds={0:'Неопределенное',1:'Непрерывный',2:'Дискретный'};
 const ids=new Set(),fieldIds=new Set(),names=new Set(),fields=[];
 for(const [index,r] of records.entries()) {
  const d=r?.data,id=String(r?.internalId??'');
  if(!r?.isModel||!id||ids.has(id)||!Number.isSafeInteger(d?.ID)||d.ID<0||fieldIds.has(d.ID)||d.Index!==index
   ||typeof d.Name!=='string'||!d.Name||d.Name.length>128||names.has(d.Name.toLowerCase())
   ||typeof d.DisplayName!=='string'||d.DisplayName.length>256||!types[d.DataType]||!kinds[d.DataKind]
   ||![0,3,4].includes(d.UsageType)||d.GroupField!==''||d.Broken!==false||d.ReverseBroken!==false)return fail('linregression_record');
  ids.add(id);fieldIds.add(d.ID);names.add(d.Name.toLowerCase());
  fields.push({index,record_id:id,field_id:String(d.ID),name:d.Name,label:d.DisplayName,type:types[d.DataType],
   data_kind:kinds[d.DataKind],usage_type:d.UsageType,origin_type:d.OriginType,selected:selection.includes(r)});
 }
 return {verified:true,inventory_complete:true,state_source:'cached_linregression_role_store',fields,settings_applied:false,source_identity_verified:false};
}
