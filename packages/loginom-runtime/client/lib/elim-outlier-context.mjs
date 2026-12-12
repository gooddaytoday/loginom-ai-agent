import {readPreparedNodeContext,validatePreparedNodeContext} from './node-context.mjs';
export function makeElimOutlierContextCode(binding){validatePreparedNodeContext(binding);return `async page=>(${readElimOutlierContext.toString()})(page,${JSON.stringify(binding)},${readPreparedNodeContext.toString()},${readElimOutlierBrowser.toString()})`;}
export async function readElimOutlierContext(page,binding,readNode=readPreparedNodeContext,readBrowser=readElimOutlierBrowser){
 const before=await readNode(page,binding);
 if(!before.verified||before.surface!=='wizard'||before.input_port||before.output_port)return {verified:false,reason:'elim_outlier_surface'};
 // The active wizard can switch between evaluations even when its TID stays the same.
 const result=await readNode(page,binding,`(b,inspect)=>{
  const {nodeContext,model,root}=inspect(b,true);
  if(nodeContext?.surface!=='wizard'||nodeContext.input_port||nodeContext.output_port)return {verified:false,reason:'elim_outlier_surface'};
  return (${readBrowser.toString()})(b.workflow_ref.prefix,model,root);
 }`);
 const after=await readNode(page,binding);
 if(JSON.stringify(before)!==JSON.stringify(after))return {verified:false,reason:'elim_outlier_owner_changed'};
 return {...result,node_context:after};
}
// Only the owned local field collection and rendered controls are read. No
// engine/proxy getters, learned statistics or native mutations are invoked.
export function readElimOutlierBrowser(prefix,wizard,wizardRoot){
 const fail=reason=>({verified:false,reason}),base=prefix+';WizrdMCF;ElimOutlierWizard;';
 const exact=t=>[...document.querySelectorAll('[data-tid='+JSON.stringify(t)+']')];
 const wizardView=globalThis.Ext?.getCmp?.(wizardRoot?.id);
 if(!wizardView||wizardView.el?.dom!==wizardRoot||wizardView.Controller!==wizard||wizard?.FView!==wizardView)return fail('elim_outlier_binding_owner');
 const roots=exact(base.slice(0,-1));if(roots.length!==1||!roots[0].checkVisibility({checkVisibilityCSS:true}))return fail('elim_outlier_root');
 if(!wizardRoot.contains(roots[0]))return fail('elim_outlier_binding_owner');
 const cmp=k=>{const es=exact(base+k);if(es.length!==1||!roots[0].contains(es[0]))return null;const c=globalThis.Ext?.getCmp?.(es[0].id);return c?.el?.dom===es[0]?c:null;};
 const grid=cmp('grdColumnsSettings'),store=grid?.getStore?.(),data=store?.getData?.(),rs=data?.items,source=data?.getSource?.()?.items;
 if(store?.$className!=='Ext.data.Store'||store.isBufferedStore||store.isLoading?.()||store.getProxy?.()?.$className!=='bg.ext.CollectionProxy'
  ||!Array.isArray(rs)||rs.length>1000||store.getCount?.()!==rs.length||source&&(source.length!==rs.length||source.some(r=>!rs.includes(r))))return fail('elim_outlier_inventory');
 const types={1:'boolean',2:'datetime',3:'real',4:'integer',5:'string',6:'variant'},kinds={1:'Непрерывный',2:'Дискретный'},fields=[],names=new Set(),ids=new Set();
 for(const [index,r] of rs.entries()){
  const d=r?.data,id=String(r?.internalId??'');
  if(!r?.isModel||!id||ids.has(id)||typeof d?.Name!=='string'||!d.Name||names.has(d.Name)||typeof d.DisplayName!=='string'||!types[d.DataType]||!kinds[d.DataKind]||typeof d.ChkUsable!=='boolean')return fail('elim_outlier_field');
  names.add(d.Name);ids.add(id);fields.push({index,record_id:id,name:d.Name,label:d.DisplayName,type:types[d.DataType],data_kind:kinds[d.DataKind],used:d.ChkUsable});
 }
 const selection=grid.getSelectionModel?.().getSelection?.();
 if(!Array.isArray(selection)||selection.length>1||selection.length===1&&!rs.includes(selection[0]))return fail('elim_outlier_selection');
 // Selection changes before PrepareViewAfterColumnSelect finishes saving the
 // previous field and initializing its editors. Next is ignored while the
 // shared native wizard queue is busy, even without a visible mask.
 const view=globalThis.Ext?.getCmp?.(roots[0].id),controller=view?.GetController?.();
 // Native wizard moves the page out of the vendor FView; Studio exposes its
 // controller on the rendered page through GetController().
 if(view?.el?.dom!==roots[0]||controller?.constructor?.name!=='ElimOutlierWizard'||controller.FColumnsStore!==store
  ||controller.FWizardForm!==wizard||controller.FWizardForm?.FView!==wizardView)return fail('elim_outlier_binding_owner');
 const queues=Object.getOwnPropertySymbols(wizardView).filter(s=>s.description==='LockQueue');
 if(queues.length!==1||wizardView[queues[0]]?.IsEmpty!==true
  ||(selection[0]??null)!==(controller.FCurrentRecord??null)
  ||selection[0]&&(selection[0].data.ChkUsable?!Array.isArray(controller.FColumnPropEditors)||!controller.FColumnPropEditors.length:controller.FColumnPropEditors!==null))return fail('elim_outlier_binding_pending');
 // A newly opened native page has no selected row. The complete inventory
 // authorizes selecting a field, never inferring that field's parameters.
 const selected=selection.length===1?fields[rs.indexOf(selection[0])]:null,values={},switches={};
 for(const key of ['pedDetectOSko','pedDetectESko','pedDetectOKvartil','pedDetectEKvartil','pedActionOut','pedActionExtr','pedOrderedSample','pedUseQuality']){
  const c=cmp(key+';ValueControl');if(!c||typeof c.getValue!=='function')return fail('elim_outlier_control:'+key);
  values[key]=c.getValue();const es=exact(base+key+';SwitchButton');
  if(es.length>1||es.length===1&&typeof cmp(key+';SwitchButton')?.pressed!=='boolean')return fail('elim_outlier_switch');
  switches[key]=es.length===1&&cmp(key+';SwitchButton').pressed;
 }
 const radios=['pedModeOE;ValueControl;radiofield','pedModeOE;ValueControl;radiofield-1'].map(k=>cmp(k)?.getValue?.());
 if(selected?.used&&(!radios.every(v=>typeof v==='boolean')||radios[0]===radios[1]
  ||!['pedDetectOSko','pedDetectESko','pedDetectOKvartil','pedDetectEKvartil'].every(k=>Number.isFinite(values[k])&&values[k]>=0)
  ||!['pedActionOut','pedActionExtr'].every(k=>Number.isInteger(values[k])&&values[k]>=1&&values[k]<=7)))return fail('elim_outlier_selected_settings');
 if(typeof values.pedOrderedSample!=='boolean'||typeof values.pedUseQuality!=='boolean')return fail('elim_outlier_global_settings');
 const constants={};
 for(const [key,action,name] of [['pedSettedValueOut','pedActionOut','outlier_constant'],['pedSettedValueExtr','pedActionExtr','extreme_constant']]){
  if(!selected?.used||values[action]!==6)continue;
  const c=cmp(key+';ValueContainer;num');
  if(!c||typeof c.getValue!=='function')return fail('elim_outlier_control:'+key);
  const value=c.getValue();if(!Number.isFinite(value))return fail('elim_outlier_constant:'+key);
  values[key]=value;constants[name]=value;
  const es=exact(base+key+';SwitchButton');
  if(es.length>1||es.length===1&&typeof cmp(key+';SwitchButton')?.pressed!=='boolean')return fail('elim_outlier_switch');
  switches[key]=es.length===1&&cmp(key+';SwitchButton').pressed;
 }
 const method=radios[0]?'sd':'iqr';
 return {verified:true,binding_ready:true,inventory_complete:true,state_source:'cached_elim_outlier_store',fields,selected,values,switches,
  ordered:values.pedOrderedSample,quality:values.pedUseQuality,
  settings:selected?.used?{method,outlier_factor:values[method==='sd'?'pedDetectOSko':'pedDetectOKvartil'],extreme_factor:values[method==='sd'?'pedDetectESko':'pedDetectEKvartil'],outlier_policy:({1:'keep',2:'delete',3:'mean',4:'median',5:'most_probable',6:'constant',7:'limit'})[values.pedActionOut],extreme_policy:({1:'keep',2:'delete',3:'mean',4:'median',5:'most_probable',6:'constant',7:'limit'})[values.pedActionExtr],...constants}:null,
  settings_applied:false};
}
