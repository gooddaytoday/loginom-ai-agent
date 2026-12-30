import {readPreparedNodeContext} from './node-context.mjs';

const modes={
 all:'Один запрос на весь набор данных',
 row:'Один запрос в каждой строке входного набора',
 field:'Идентификатор запроса - поле входного набора',
};

export function dataToXmlContextCode(binding,wizard,origin,build){
 const args={binding,rootTid:wizard.root_tid,rootRef:wizard.root_ref,stage:wizard.stage,origin,build,modes};
 return `async page=>{
  const before=await (${readPreparedNodeContext.toString()})(page,${JSON.stringify(binding)});
  if(before?.verified!==true||before.surface!=='wizard'||before.input_port||before.output_port)
   throw Error('DataToXml wizard owner is unavailable');
  const value=await page.evaluate(${readDataToXmlContext.toString()},${JSON.stringify(args)});
  const after=await (${readPreparedNodeContext.toString()})(page,${JSON.stringify(binding)});
  if(JSON.stringify(before)!==JSON.stringify(after))throw Error('DataToXml wizard owner changed during observation');
  return value;
 }`;
}

function readDataToXmlContext({rootTid,rootRef,stage,origin,build,modes}){
 const need=(ok,message)=>{if(!ok)throw Error('DataToXml: '+message);};
 need(location.origin===origin&&globalThis.bg?.app?.Version===build,'wizard origin or build changed');
 const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
 const visible=e=>e?.isConnected&&e.checkVisibility({checkVisibilityCSS:true})&&e.getBoundingClientRect().width>0;
 const tid=e=>e?.getAttribute('data-tid');
 const label=e=>e?.textContent?.trim()??'';
 const cmp=e=>{
  const c=e?.id&&globalThis.Ext?.getCmp(e.id);
  return c?.el?.dom===e?c:null;
 };
 const [wizard,...duplicate]=exact(rootTid).filter(visible);
 const identity=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
 need(wizard&&!duplicate.length&&identity?.document===document&&identity.ids.get(wizard)===rootRef,'wizard root incarnation changed');
 const mapping=stage==='data_to_xml_mapping';
 const prefix=rootTid+(mapping?';DataToXmlRequestWizard;':';DataToXmlParamsWizard;');
 const controls=[...wizard.querySelectorAll('[id][data-tid]')].filter(e=>tid(e)?.startsWith(prefix));
 need(controls.length<=5000,'wizard inventory exceeds bound');
 const components=controls.map(cmp).filter(Boolean);
 const listed=store=>{
  const rows=store?.getData?.()?.items;
  return Array.isArray(rows)&&rows.length<=256&&!store.isLoading?.()&&store.getCount?.()===rows.length
   &&(store.getTotalCount?.()===undefined||store.getTotalCount()===rows.length)?rows:null;
 };
 const modeOf=text=>Object.keys(modes).find(key=>modes[key]===text)??null;
 const dataText=(record,keys)=>{
  const values=[...new Set(keys.map(key=>record?.get?.(key)).filter(v=>typeof v==='string'))];
  return values.length===1&&values[0].length<=1024?values[0]:null;
 };
 const fieldName=record=>dataText(record,['Name','name','ColumnName']);
 const fieldLabel=record=>dataText(record,['DisplayName','Label','label']);
 const typeOf=record=>{
  const numeric=record?.get?.('DataType');
  if(typeof numeric==='number')return {1:'boolean',2:'datetime',3:'real',4:'integer',5:'string'}[numeric]??null;
  const name=String(numeric??record?.get?.('Type')??'').replace(/^xsd?:/,'');
  return {string:'string',boolean:'boolean',date:'datetime',dateTime:'datetime',int:'integer',integer:'integer',
   long:'integer',short:'integer',decimal:'real',double:'real',float:'real'}[name]??null;
 };
 const details=(record,display)=>{
  if(!record)return null;
  const rendered=record.get?.(display);
  const qualified=typeof rendered==='string'?/^\{([^{}]*)\}([^\s{}]+)$/.exec(rendered):null;
  return {label:typeof rendered==='string'?rendered:null,
   name:dataText(record,['Name','name','LocalName','localName'])??qualified?.[2]??null,
   namespace:dataText(record,['NamespaceURI','namespaceURI','Namespace','TargetNamespace','targetNamespace'])??qualified?.[1]??null,
   field:fieldName(record),mode:modeOf(rendered)};
 };
 const combo=(component)=>{
  if(!component?.isComboBox)return null;
  const owner=component.el.dom,ownerTid=tid(owner),picker=component.picker;
  const selected=component.getSelection?.(),rows=listed(component.getStore?.());
  const options=[];
  if(picker?.pickerField===component&&visible(picker.el?.dom)&&tid(picker.el.dom)===ownerTid+';boundlist'&&rows)
   for(const record of rows){
    const row=picker.getNode?.(record),key=tid(row);
    if(visible(row)&&picker.el.dom.contains(row)&&picker.getRecord?.(row)===record&&key?.startsWith(ownerTid+';boundlist;'))
     options.push({...details(record,component.displayField),tid:key});
   }
  return {tid:ownerTid,selected:details(selected,component.displayField),options};
 };
 const at=(suffix)=>components.filter(c=>tid(c.el.dom)===prefix+suffix&&visible(c.el.dom));
 const one=values=>values.length===1?values[0]:null;
 if(!mapping){
  const field=one(components.filter(c=>c.isComboBox&&visible(c.el.dom)
   &&['pedDocIDColumn','pedDocIDColumn;ValueControl'].includes(tid(c.el.dom).slice(prefix.length))));
  const mode=one(components.filter(c=>c.isComboBox&&visible(c.el.dom)&&c!==field
   &&new Set(listed(c.getStore?.())?.map(r=>modeOf(r.get?.(c.displayField)))).size===3
   &&listed(c.getStore?.())?.every(r=>modeOf(r.get?.(c.displayField)))));
  const radios=components.filter(c=>c.isRadio&&modeOf(c.boxLabel)&&visible(c.el.dom))
   .map(c=>({tid:tid(c.el.dom),mode:modeOf(c.boxLabel),selected:c.getValue?.()===true}));
  const selector=combo(mode),selected=one(radios.filter(r=>r.selected));
  need(!!selector!==!!radios.length&&(!radios.length||new Set(radios.map(r=>r.mode)).size===3&&radios.length===3&&selected),
   'native XML grouping selector is unavailable or ambiguous');
  return {controls:{mode:selector,field:combo(field)},radios,mode:selector?.selected?.mode??selected?.mode};
 }
 const root=combo(one(at('cbxRootElement')));
 const connection=exact(prefix+'btnConnect').filter(e=>wizard.contains(e)&&visible(e));
 need(root&&connection.length===1,'native XSD root or connection indicator unavailable');
 const incomplete={controls:{root},connection_present:!!label(connection[0])&&label(connection[0])!=='Не подключено',
  collapsed:[],fields:[],leaves:[],complete:false};
 if(!root.selected)return incomplete;
 const grids=components.filter(c=>visible(c.el.dom)&&typeof c.getView==='function'&&typeof c.getStore==='function');
 const tree=one(grids.filter(c=>c.isTree||c.getStore().isTreeStore));
 const source=one(grids.filter(c=>c!==tree&&!c.isTree&&!c.getStore().isTreeStore
  &&listed(c.getStore())?.every(rec=>fieldName(rec)&&fieldLabel(rec))));
 need(tree&&source,'unique native XML tree and source grid required');
 const rowFor=(grid,record)=>{
  const view=grid.getView(),row=view?.getNode(record);
  return visible(row)&&grid.el.dom.contains(row)&&view.getRecord?.(row)===record?row:null;
 };
 const rowControl=(row,record,pattern)=>{
  const element=one([...row?.querySelectorAll('[data-tid]')??[]].filter(e=>visible(e)&&pattern.test(tid(e))));
  return {tid:tid(element),ref:identity.ids.get(element),record_ref:identity.ids.get(record)};
 };
 const fields=listed(source.getStore()).map(r=>({name:fieldName(r),label:fieldLabel(r),type:typeOf(r),
  ...rowControl(rowFor(source,r),r,/;colDisplay(?:Name|Text)_[^;]+$/)}));
 need(new Set(fields.map(f=>f.name)).size===fields.length,'duplicate technical input fields');
 const columns=tree.getVisibleColumnManager?.()?.getColumns?.()??[];
 const linked=one(columns.filter(c=>c.text==='Связанные поля'));
 const treeRoot=tree.getStore().getRoot?.();
 need(treeRoot&&linked?.id&&typeof linked.dataIndex==='string','native XSD path tree or linked-field column unavailable');
 const leaves=[],collapsed=[],pending=[{r:treeRoot,path:[]}],seen=new Set();
 const invisibleRoot=tree.rootVisible===false;
 let allObserved=true;
 while(pending.length){
  const {r,path}=pending.pop();
  need(seen.size<256&&!seen.has(r)&&path.length<=32,'XSD tree exceeds bounds');
  seen.add(r);
  const text=r.get('text');
  const step=r.get('IsAttribute')===true&&typeof text==='string'&&!text.startsWith('@')?'@'+text:text;
  const own=r===treeRoot&&invisibleRoot?path:[...path,step];
  need(own.every(part=>typeof part==='string'&&part.length>0&&part.length<=200),'unavailable native XML path');
  const row=rowFor(tree,r);
  if(r.isLeaf?.()===true){
   const cell=one([...row?.querySelectorAll('[data-columnid]')??[]].filter(c=>c.getAttribute('data-columnid')===linked.id));
   const observed=label(cell);
   const fieldsForCell=fields.filter(f=>f.label===observed||f.name===observed);
   allObserved&&=!!cell&&(!observed||fieldsForCell.length===1);
   leaves.push({path:own,label:own.at(-1),type:typeOf(r),field:fieldsForCell[0]?.name??null,...rowControl(row,r,/;TreeText$/)});
   continue;
  }
  if(!(r===treeRoot&&invisibleRoot)&&r.isExpanded?.()!==true){
   collapsed.push({path:own,...rowControl(row,r,/;TreeExpander$/)});
   continue;
  }
  need(Array.isArray(r.childNodes)&&r.childNodes.length<=256&&pending.length+r.childNodes.length<=256,'invalid XSD tree children');
  pending.push(...[...r.childNodes].reverse().map(child=>({r:child,path:own})));
 }
 need(new Set(leaves.map(l=>JSON.stringify(l.path))).size===leaves.length,'ambiguous qualified XSD paths');
 return {...incomplete,collapsed,fields,leaves,complete:!collapsed.length&&leaves.length>0&&allObserved};
}
