import test from 'node:test';
import assert from 'node:assert/strict';
import {databaseConnectionCapability} from '../lib/imports-database-connection.mjs';

const origin='https://app.loginom.ai',build='7.4.2',prefix='MF;TF-1',document_id='doc';
const form=prefix+';ConnectionsViewWizard',wizard=prefix+';WizardModelConnectionForm';
const titlePrefix=form+';cntTile;ListView;headercontainer;title_';
const graphTid=prefix+';ModelForm;cmpDiagram',moduleTid='module',tabTid='tab';
const entryPrefix=prefix+';ListViewForm;cntTile;ListView;headercontainer;title_';
const crumbPrefix=prefix+';cnrNaviMode;b.s_';
const flow={workflow_id:'flow',tab_tid:tabTid,prefix,navigation_path:[{tid:moduleTid,label:'Модуль1'},{tid:'flow',label:'Сценарий'}]};
const connection={name:'/own/probe.db',database_path:'/own/probe.db'};
const graph={complete:true,interaction_ready:true,document_id,workflow_ref:flow,nodes:[],links:[],foreign_links:[]};
const testTitle='Тестирование соединения',passed='Тестирование соединения прошло успешно';
const missing=path=>'Файл "'+path+'" не найден';

// box: tid of the shared MessageBox (the native error box takes the other one); 'msgbox-1' after an earlier native error box.
async function runConnection(t,fault,deadlineMs=1000,box='msgbox') {
 const calls=[],elements=[],components=new Map();
 // D4: the second import of one SQLite file reuses its active saved connection
 // and drags it onto the graph again. Each browser reply costs time while the
 // palette accordion slides open (sliding) or Loginom drops nothing (ignored).
 const reuse=fault?.startsWith('reuse')||fault?.startsWith('requery');
 const drag=['palette slide','drop ignored','links cross the free space'].includes(fault)||reuse,sliding=fault==='palette slide';
 const reference=fault?.startsWith('other reference')||reuse;
 const existing=['direct close','deactivation','silent deactivation','deactivation wrong label','other reference, saved file','another file','created if missing'].includes(fault)||drag;
 const activation=fault==='silent deactivation'||drag;
 const differentSelection=fault==='selection instance differs'||fault==='selection module differs';
 let surface='graph',visibleDialog=null,selection=[],readsSincePick=0,picked,activeWizard;
 let clock=Date.now();
 t.mock.method(Date,'now',()=>clock);
 function element(tid,text='',screen='all',action) {
  const x=elements.length*16+12;
  const e={tid,id:'el-'+elements.length,textContent:text,innerText:text,screen,action,isConnected:true,
   getAttribute:key=>key==='data-tid'?tid:null,checkVisibility:()=>screen==='all'||screen===surface,
   getBoundingClientRect:()=>({x:x-5,y:15,left:x-5,right:x+5,top:15,bottom:25,width:10,height:10}),
   closest:()=>null,contains:()=>false};
  elements.push(e);
  return e;
 }
 const doc={documentElement:{},elementFromPoint:(x,y)=>x>=2000?canvas:elements.find(e=>x===e.getBoundingClientRect().left+5&&(!e.rows||y>=e.getBoundingClientRect().top&&y<e.getBoundingClientRect().bottom)),
  querySelectorAll:selector=>{
   if(selector==='.x-window'||selector==='.x-window:visible'||selector.includes('x-mask:visible'))return visibleDialog?[visibleDialog.el.dom]:[];
   if(selector.includes('] [data-tid='))return doc.querySelectorAll(selector.slice(selector.indexOf('] [data-tid=')+2)).filter(e=>!e.map);
   const terms=[...selector.matchAll(/\[data-tid([\^$]?)=("(?:[^"\\]|\\.)*")\]/g)];
   if(!terms.length)return [];
   return elements.filter(e=>e.checkVisibility()&&terms.every(([,mode,value])=>{
    const key=JSON.parse(value);
    return mode==='^'?e.tid.startsWith(key):mode==='$'?e.tid.endsWith(key):e.tid===key;
   }));
  }};
 const packageNode={},module={ParentNode:packageNode},workflow={ParentNode:module};
 const listNode=module.FConnectionsNode={ParentNode:module};
 const active={Controller:{Node:{data:{node:workflow}},FController:{}}};
 const tab=element(tabTid);tab.classList={contains:s=>s==='x-tab-active'};
 const prepare={document:doc,id:document_id,receipts:new Map([['prepare',{phase:'verified',workflowId:'flow',nodeTargetWorkflowNode:workflow,packageNode,tab}]])};
 const change=(screen,node,controller={})=>{surface=screen;Object.assign(active.Controller,{Node:{data:{node}},FController:controller});};
 const ext={getCmp:id=>components.get(id)};
 function dialog(id,buttons) {
  const root=element(id);const message=element(id+';message','',id);
  const controls=Object.fromEntries(Object.entries(buttons).map(([key,label])=>{
   const e=element(id+';tlb;'+key,label,id),control={el:{dom:e},disabled:false};
   components.set(e.id,control);
   return [key,control];
  }));
  root.contains=e=>e===message||Object.values(controls).some(c=>c.el.dom===e);
  const native={el:{dom:root},msg:{el:{dom:message}},msgButtons:controls,cfg:{}};
  components.set(root.id,native);
  return native;
 }
 const prompt=dialog(box,{yes:'Да',no:'Да, больше не спрашивать',cancel:'Нет',ok:'OK'});
 const errorBox=dialog(box==='msgbox'?'msgbox-1':'msgbox',{ok:'OK'});
 ext.Msg=prompt;
 function show(native,title,message,body=message,button='ok',after=()=>{},fresh=true) {
  if(fresh)native.cfg={title};
  const root=native.el.dom,msg=native.msg.el.dom,control=native.msgButtons[button].el.dom;
  msg.textContent=message;
  root.innerText=body;
  control.action=()=>{visibleDialog=null;after();};
  visibleDialog=native;
 }
 for(const native of [prompt,errorBox]){
  for(const el of [native.el.dom,native.msg.el.dom,...Object.values(native.msgButtons).map(c=>c.el.dom)]){
   el.checkVisibility=()=>visibleDialog===native&&(el.tid!==box+';tlb;ok'||prompt.cfg.title===testTitle);
  }
 }
 const listRoot=element(form,'','list');
 listRoot.querySelectorAll=selector=>doc.querySelectorAll(selector).filter(e=>e.tid.startsWith(form+';'));
 const makeRecord=(mod,id,label,path,active=false)=>({data:{Data:{__ObjectId:{Module:mod,Instance:id}},
  Title:label,ConnectionPath:path,ConnectionStatus:active?1:0,IconCls:'bg-vendor-icon-sqliteunidacdbconnection',Deletable:true}});
 const prior=makeRecord(fault==='selection module differs'?'other':'module',fault==='selection module differs'?2:1,
  existing?connection.name:'SQLite',fault==='another file'?'/own/other.db':existing?connection.database_path:'',activation);
 if(fault==='silent deactivation')prior.data.ConnectionStatus=undefined;
 const added=makeRecord('module',2,'SQLite','');
 let records=[prior];
 const listView={getRecords:predicate=>records.map(r=>r.data).filter(predicate)};
 class ConnectionsViewWizard {
  FView={el:{dom:listRoot}};
  ListView=listView;
  Store={getRange:()=>records,isLoading:()=>false};
  FCustomItems={};
 }
 const list=new ConnectionsViewWizard();
 class ListViewForm {FView={el:{dom:moduleRoot}};}
 const moduleRoot=element(prefix+';ListViewForm','','module');
 const goList=()=>change('list',listNode,list);
 const goModule=()=>{calls.push('module');change('module',module,new ListViewForm());};
 const connectionsEntry=element(entryPrefix+'1','Подключения','module',goList);
 const workflowEntry=element(entryPrefix+'2','Сценарий','module',()=>{calls.push('return to graph');change('graph',workflow,drag?modelForm:{});});
 const itemPrefix=prefix+';ModelForm;pnlConnections;headercontainer;text_Root>Текущий_модуль';
 let expanded=false,slideStart=0,pointer=null,pressed=null,latency=sliding?20:0;
 const shown=e=>{e.checkVisibility=()=>surface==='graph'&&expanded;return e;};
 shown(element(itemPrefix+';TreeText','Текущий модуль','graph'));
 // The saved row slides 200 px up over 300 ms after the header click.
 const row=shown(element(itemPrefix+'>'+connection.name+';TreeText',connection.name,'graph'));row.rows=true;
 const rowX=row.getBoundingClientRect().left;
 row.getBoundingClientRect=()=>{const dt=clock-slideStart,top=sliding&&dt<300?436-dt*200/300:236;
  return {left:rowX,right:rowX+10,top,bottom:top+18,width:10,height:18};};
 element(prefix+';ModelForm;pnlConnectionsContainer;p.h;p.t','','graph',()=>{calls.push('open palette');expanded=true;slideStart=clock;});
 element(prefix+';ModelForm;pnlVendorsContainer;p.h;p.t','','graph',()=>{calls.push('restore components');expanded=false;});
 const canvasRect={x:2000,y:0,left:2000,top:0,right:4000,bottom:480,width:2000,height:480};
 const canvas=element(graphTid,'','graph');
 Object.assign(canvas,{getBoundingClientRect:()=>canvasRect,scrollLeft:0,scrollTop:0,querySelectorAll:()=>[],contains:e=>e===canvas});
 const diagram={FNodes:{FCollection:[]},FmxGraph:{container:canvas,view:{scale:1,translate:{x:0,y:0},
  getState:cell=>({shape:{node:{getAttribute:()=>cell.tid}}})}}};
 class ModelForm {FDiagram=diagram;}
 const modelForm=new ModelForm();
 const mouse={move:async(x,y)=>{pointer={x,y};},down:async()=>{pressed=doc.elementFromPoint(pointer.x,pointer.y);calls.push(pressed===row?'press row':'press empty tree');},
  up:async()=>{if(pressed===row&&pointer.x>=2000&&fault!=='drop ignored'){calls.push('drop reference');
   diagram.FNodes.FCollection.push({FGuid:reuse?'dropped':'reference',FCell:{geometry:{y:214}},FPorts:[{FCollection:[{FCell:{tid:prefix+';Graph;↶probe;Output_Connection-0'}}]}]});}pressed=null;}};
 moduleRoot.contains=e=>[connectionsEntry,workflowEntry].includes(e);
 // An import already linked to another saved connection of the module.
 if(reference){
  const tid=prefix+';Graph;↶old',body=element(tid,'','graph');body.closest=selector=>selector==='[data-tid]'?body:null;
  if(fault==='requery, map opened'){const copy=element(tid,'','graph');copy.map=true;}
  class ConnectionTreeNode {ParentNode=listNode;FConnectionNode={__ObjectId:{Module:'module',Instance:reuse&&fault!=='reuse, foreign reference'?1:9}};}
  element(tid+';ReferenceInfo','','graph',()=>{calls.push('open reference');change('list',new ConnectionTreeNode(),list);});
  diagram.FNodes.FCollection.push({FGuid:'reference',FIconCls:'bg-vendor-icon-sqliteunidacdbconnection',FCell:{tid,geometry:{y:64}}});
  active.Controller.FController=modelForm;
 }
 element(moduleTid,'Модуль1','all',goModule);
 element(form+';cntTile;ListView;tbl','','list');
 const pick=record=>{
  calls.push('pick '+record.data.Data.__ObjectId.Module+':'+record.data.Data.__ObjectId.Instance);
  picked=record;selection=[record];readsSincePick=0;
  if(fault==='inventory changes before delete'&&calls.includes('close wizard'))prior.data.ConnectionPath='/own/changed.db';
 };
 element(titlePrefix+'1','Метка:'+prior.data.Title,'list',()=>pick(prior));
 const item=element(titlePrefix+'2','Метка:SQLite','absent',()=>pick(added));
 item.checkVisibility=()=>surface==='list'&&records.includes(added);
 const foreign=element(titlePrefix+'3','Метка:Другой','absent');
 foreign.checkVisibility=()=>surface==='list'&&fault==='rendered tile list changes'&&calls.includes('close wizard');
 element(form+';pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных>SQLite;TreeText','SQLite','list',()=>{
  calls.push('add');records.push(added);
 });
 const inputs=new Map();
 for(const name of ['fldLabel','pedDatabasePath;ValueControl']){
  const e=element(wizard+';fields;'+name,'','wizard');
  const native={el:{dom:e},value:'',lastValue:''};
  inputs.set(e.id,native);components.set(e.id,native);
 }
 for(const flag of ['pedInMemoryDB','pedCreateDBIfNotExists','pedUseEncryption','pedLoginPrompt']){
  const e=element(wizard+';fields;'+flag+';ValueControl','','wizard');
  e.classList={contains:()=>fault==='created if missing'&&flag==='pedCreateDBIfNotExists'};
 }
 const nodeCrumb=element(crumbPrefix+'SQLite',existing?connection.name:'SQLite','list');
 const wizardCrumb=element(crumbPrefix+'Настройка','Настройка','list');
 const treeNodes=new Map();
 const prepareWizard=record=>{
  const node=treeNodes.get(record)??{ParentNode:listNode,FConnectionNode:record.data.Data};treeNodes.set(record,node);
  const wizardNode={ParentNode:node};
  components.set(nodeCrumb.id,{el:{dom:nodeCrumb},_node:{data:{node}}});
  components.set(wizardCrumb.id,{el:{dom:wizardCrumb},_node:{data:{node:wizardNode}}});
  activeWizard=()=>{
   for(const [id,input] of inputs)input.value=input.lastValue=elements.find(e=>e.id===id).tid.endsWith(';fldLabel')?record.data.Title:record.data.ConnectionPath;
   change('wizard',wizardNode,{FModelNode:record.data.Data});
  };
 };
 element(form+';tbrActions;btnConfigConnection','','list',()=>{
  const record=fault==='wizard owns another record'||differentSelection?prior:picked;
  prepareWizard(record);
  if(fault==='deactivation wrong label')prompt.msgButtons.yes.el.dom.textContent='Продолжить';
  if(fault==='deactivation'||fault==='deactivation wrong label'||drag&&record.data.ConnectionStatus===1){
   show(prompt,'Loginom '+build,'Настройка узла приведет к его деактивации',
    'Loginom '+build+' Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел? Да Да, больше не спрашивать Нет','yes',
    ()=>{calls.push('consent to deactivation');record.data.ConnectionStatus=0;activeWizard();});
  }else{
   if(fault==='silent deactivation')record.data.ConnectionStatus=0;
   activeWizard();
  }
 });
 element(wizard+';fields;btnTestConnection','','wizard',()=>{
  calls.push('test connection');
  const dismiss=()=>calls.push('dismiss test result');
  if(fault==='foreign test dialog'){
   show(prompt,'Восстановление сессии','Обнаружен разрыв связи.',undefined,'ok',dismiss);
  }else if(fault==='exact success'||fault==='decorated success'||drag){
   const text=fault!=='decorated success'?passed:'Ошибка: '+passed+' не подтверждено';
   show(prompt,testTitle,text,text,'ok',dismiss);
  }else{
   const reason=fault==='generic error'?'База данных повреждена':missing(fault==='wrong missing path'?'/own/other.db':connection.database_path);
   show(errorBox,'Loginom '+build,testTitle,'Loginom '+build+'\n'+testTitle+'\n'+reason+'\nТехнические подробности\nOK','ok',dismiss);
  }
 });
 element(wizard+';btnClose','','wizard',()=>{
  calls.push('close wizard');
  const closed=()=>{
   if(fault==='restored settings differ')picked.data.ConnectionPath='/own/changed.db';
   goList();
   if(fault==='stale deletion dialog')prompt.cfg={title:'Удаление подключения'};
  };
  if(fault==='direct close'||fault==='silent deactivation')closed();
  else {
   prompt.msgButtons.yes.el.dom.textContent='Да';
   show(prompt,'Подтвердить','Вы действительно хотите закрыть мастер настройки?',undefined,'yes',
    ()=>{calls.push('confirm wizard close');closed();});
  }
 });
 element(wizard+';btnDone','','wizard',()=>{calls.push('commit settings');if(!drag)throw Error('fixture ends at verified connection test');goList();});
 const deleteButton=element(form+';tbrActions;btnDeleteConnection','','list',()=>{
  calls.push('open deletion');
  prompt.msgButtons.yes.el.dom.textContent='Удалить';
  show(prompt,fault==='wrong deletion title'?'Чужая операция':'Удаление подключения',
   'Действительно удалить подключение SQLite?',undefined,'yes',
   ()=>{calls.push('confirm deletion');records=records.filter(r=>!selection.includes(r));selection=[];},fault!=='stale deletion dialog');
 });
 const nativeDelete={el:{dom:deleteButton},disabled:false};
 components.set(deleteButton.id,nativeDelete);list.FCustomItems.btnDeleteConnection=nativeDelete;
 const bg={app:{Version:build,Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>active}}}}}},
  wizards:{connection:{ConnectionStatus:{Untested:0,Connected:1,Tested:2,Error:3}}},
  ext:{errormessage:{ErrorMsg:{FInstance:{FMessageBox:errorBox}}},GetStoreSource:store=>store,
   GetSelectedGridRecords:()=>differentSelection&&picked===added&&!calls.includes('close wizard')&&++readsSincePick===1?[prior]:selection}};
 const globals={document:doc,location:{origin},innerWidth:4096,innerHeight:480,__loginomDockPreparationV1:prepare,bg,Ext:ext};
 for(const [key,value] of Object.entries(globals)){
  const saved=Object.getOwnPropertyDescriptor(globalThis,key);
  Object.defineProperty(globalThis,key,{configurable:true,value});
  t.after(()=>{if(saved)Object.defineProperty(globalThis,key,saved);else delete globalThis[key];});
 }
 const handle=value=>({
  value,dispose:async()=>{},evaluate:async fn=>fn(value),getProperty:async key=>handle(value[key]),
  asElement:()=>value?{click:async()=>value.action(),dispose:async()=>{}}:null,
 });
 const unwrap=value=>{
  if(value?.evaluate&&value?.dispose)return value.value;
  if(!value||typeof value!=='object'||Array.isArray(value))return value;
  return Object.fromEntries(Object.entries(value).map(([key,v])=>[key,v?.evaluate&&v?.dispose?v.value:v]));
 };
 const locator=(selector,input=false)=>{
  const find=()=>doc.querySelectorAll(selector);
  const control=()=>inputs.get(find()[0]?.id);
  return {
   count:async()=>find().length,isVisible:async()=>find().length===1,
   evaluate:async(fn,arg)=>{clock+=latency;return fn(find()[0],arg);},evaluateAll:async(fn,arg)=>fn(find(),arg),
   nth:i=>({evaluate:async(fn,arg)=>fn(find()[i],arg)}),
   locator:()=>locator(selector,true),inputValue:async()=>control().value,
   fill:async value=>{assert.ok(input);calls.push('fill');control().value=value;},press:async()=>{control().lastValue=control().value;},
  };
 };
 const click=async x=>doc.elementFromPoint(x).action();
 const page={evaluate:async(fn,args)=>{clock+=latency;return fn(unwrap(args));},evaluateHandle:async(fn,args)=>handle(fn(unwrap(args))),locator,
  mouse:{click,dblclick:click,...mouse},waitForTimeout:async ms=>{clock+=ms;}};
 const started=clock;
 const ref=node_id=>({document_id,workflow_id:'flow',node_id});
 if(fault==='links cross the free space'){const link={getAttribute:()=>prefix+';Graph;a|Output_Data-0|b|Input_Data-0',getBoundingClientRect:()=>({left:2000,right:4000,top:0,bottom:480,width:2000,height:480})};canvas.querySelectorAll=()=>[link];}
 const scenario={...graph,...(reference?{nodes:[{ref:ref('import'),type:'imports.database',locked:false},{ref:ref('reference'),type:'bg-vendor-icon-sqliteunidacdbconnection',label:reuse?'↶'+connection.name:'↶old',locked:false}],
   rest_connection_links:[{source:'reference',output:'connection:0',target:'import',input:'connection:0'}]}
  :fault==='full scenario'?{nodes:Array.from({length:50},(_,i)=>({ref:ref('n'+i),type:'transform.calculator',locked:false}))}:{})};
 const result=await databaseConnectionCapability(page,{deadline:Date.now()+deadlineMs,document_id,workflow_ref:flow,origin,build,connection,...(reference&&!fault.startsWith('reuse')?{existing_target:ref('import')}:{}),
  ...(fault==='reuse, remembered'?{known_references:[{node_id:'reference',source:{Module:'module',Instance:1}}]}:{})},
  async()=>{assert.equal(surface,'graph');assert.equal(visibleDialog,null);
   return fault==='other reference, scenario changed'&&calls.includes('return to graph')?{...scenario,foreign_links:['new']}:scenario;});
 return {result,calls,dialog:visibleDialog,records,surface,elapsed:clock-started};
}

test('the missing-file path removes only the new tile, then checks the original graph',async t=>{
 const {result,calls,records}=await runConnection(t);
 assert.equal(result.cleanup_complete,true,result.error);
 assert.equal(result.pre_target_checkpoint.connection_test_refused.tile_removed,true);
 assert.deepEqual(records.map(r=>r.data.Data.__ObjectId.Instance),[1]);
 assert.deepEqual(calls.slice(-7),['close wizard','confirm wizard close','pick module:2','open deletion','confirm deletion','module','return to graph']);
});

test('an unchanged existing SQLite connection closes directly without pressing a confirmation',async t=>{
 const {result,calls}=await runConnection(t,'direct close');
 assert.equal(result.cleanup_complete,true,result.error);
 assert.equal(result.pre_target_checkpoint.connection_test_refused.tile_created,false);
 assert.ok(calls.includes('close wizard'));
 for(const gesture of ['fill','confirm wizard close','open deletion'])assert.ok(!calls.includes(gesture));
});

for(const box of ['msgbox','msgbox-1'])
for(const fault of ['deactivation','silent deactivation'])test('a possibly deactivated existing connection keeps cleanup unconfirmed for '+fault+(box==='msgbox'?'':' ('+box+' question)'),async t=>{
 const {result,calls}=await runConnection(t,fault,1000,box);
 assert.equal(result.cleanup_complete,false);
 assert.equal(result.pre_target_checkpoint,undefined);
 assert.match(result.error,/may have been deactivated.*activity.*unconfirmed/i);
 assert.ok(calls.includes('return to graph'));
 assert.equal(calls.includes('consent to deactivation'),fault==='deactivation');
});

for(const [fault,message] of [
 ['generic error',/База данных повреждена/],['wrong missing path',/other\.db/],['decorated success',/не подтверждено/],
])test('a file that fails the connection test leaves no window and no new connection: '+fault,async t=>{
 const {result,calls,dialog,records,surface}=await runConnection(t,fault);
 assert.equal(dialog,null);assert.equal(surface,'graph');
 assert.equal(result.cleanup_complete,true,result.error);
 assert.match(result.error,message);
 assert.equal(result.pre_target_checkpoint.connection_test_refused.tile_removed,true);
 assert.deepEqual(records.map(r=>r.data.Data.__ObjectId.Instance),[1]);
 assert.ok(!calls.includes('commit settings'));
});

// Live 2026-12-27: an existing import was given another file. The step had already added a blank connection and opened its
// settings when it saw that, so the window stayed open and every release, change and save of the conversation was refused.
for(const fault of ['other reference','other reference, saved file'])test('an import linked to another connection is refused before anything is added or opened: '+fault,async t=>{
 const {result,calls,records,surface}=await runConnection(t,fault);
 assert.equal(surface,'graph');assert.equal(records.length,1);
 assert.equal(result.cleanup_complete,true,result.error);
 assert.equal(result.pre_target_checkpoint?.unchanged,true,result.error);
 assert.match(result.error,/requested connection differs from the existing import reference.*target \{kind:"new",type:"imports\.database"\}.*replace_existing:true.*dock_node_delete/);
 assert.deepEqual(calls.filter(c=>!c.startsWith('pick ')),['open reference','module','module','return to graph']);
});
test('a scenario that changed meanwhile keeps the refusal unconfirmed',async t=>{
 const {result}=await runConnection(t,'other reference, scenario changed');
 assert.equal(result.cleanup_complete,false);assert.equal(result.pre_target_checkpoint,undefined);
});
for(const [fault,message] of [['another file',/points to another file/],['created if missing',/only a plain file SQLite connection/]])
test('unsuitable settings of a saved connection are closed unchanged: '+fault,async t=>{
 const {result,calls,records,surface}=await runConnection(t,fault);
 assert.equal(surface,'graph');assert.match(result.error,message);
 assert.equal(result.cleanup_complete,true,result.error);
 assert.equal(result.pre_target_checkpoint.connection_test_refused.tile_created,false);
 assert.equal(records.length,1);
 for(const gesture of ['fill','test connection','open deletion'])assert.ok(!calls.includes(gesture));
});
test('a full scenario is refused before the first click',async t=>{
 const {result,calls}=await runConnection(t,'full scenario');
 assert.deepEqual([result.effect_possible,result.cleanup_complete,calls],[false,true,[]]);
 assert.match(result.error,/up to 49 nodes.*dock_node_group/);
});

// D48b: a numbered question still needs its own exact Yes label inside the one verified dialog.
for(const box of ['msgbox','msgbox-1'])test('a deactivation question with a foreign Yes label is not confirmed ('+box+')',async t=>{
 const {result,calls}=await runConnection(t,'deactivation wrong label',1000,box);
 assert.equal(calls.includes('consent to deactivation'),false);
 assert.equal(result.cleanup_complete,false);
 assert.match(result.error,/Connection confirmation controls differ/);
});

test('the exact native SQLite success text admits the settings commit',async t=>{
 const {result,calls,dialog}=await runConnection(t,'exact success');
 assert.equal(dialog,null);
 assert.match(result.error,/fixture ends at verified connection test/);
 assert.deepEqual(calls.slice(-3),['test connection','dismiss test result','commit settings']);
});

test('an unrelated native window remains open',async t=>{
 const {result,calls,dialog}=await runConnection(t,'foreign test dialog');
 assert.equal(result.cleanup_complete,false);
 assert.match(result.error,/test result owner or message differs/);
 assert.equal(dialog.cfg.title,'Восстановление сессии');
 assert.ok(!calls.includes('dismiss test result'));
});

for(const fault of ['selection instance differs','selection module differs','inventory changes before delete'])test('unproved addition is retained for '+fault,async t=>{
 const {result,calls,records}=await runConnection(t,fault);
 assert.equal(result.cleanup_complete,true,result.error);
 assert.equal(result.pre_target_checkpoint.connection_test_refused.tile_removed,false);
 assert.ok(!calls.includes('open deletion'));
 assert.equal(records.length,2);
});

for(const [fault,message,opens] of [
 ['wizard owns another record',/exact selected connection owner/,false],
 ['restored settings differ',/discarded connection settings/,false],
 ['rendered tile list changes',/connection inventory changed during refusal/,false],
 ['wrong deletion title',/deletion confirmation or connection owner/,true],
 ['stale deletion dialog',/deletion confirmation or connection owner/,true],
])test('missing-file cleanup remains unconfirmed for '+fault,async t=>{
 const {result,calls}=await runConnection(t,fault);
 assert.equal(result.cleanup_complete,false);
 assert.match(result.error,message);
 assert.equal(result.pre_target_checkpoint,undefined);
 assert.equal(calls.includes('open deletion'),opens);
 assert.ok(!calls.includes('confirm deletion'));
});

// D4 (lab-2 П1, diag-d2d4 shots): the second «База данных» on the same file
// clicked the closed Connections header and read its row mid-slide; by the
// press the row had moved, the drag started on the empty tree and the step
// waited for a reference until the 600 s operation deadline.
test('a saved connection is dragged only after its palette row stops sliding',async t=>{
 const {result,calls}=await runConnection(t,'palette slide',600000);
 assert.equal(result.verified,true,result.error);
 assert.equal(result.connection.reference_node_id,'reference');
 assert.deepEqual(calls.filter(c=>/^(press|drop|open palette|restore)/.test(c)),['open palette','press row','drop reference','restore components']);
});

test('a drop that adds no reference is refused within its own bound, not at the operation deadline',async t=>{
 const {result,calls,elapsed}=await runConnection(t,'drop ignored',600000);
 assert.equal(result.verified,false);
 assert.match(result.error,/connection reference did not appear after the drag/);
 // The active connection was never opened, so nothing had to be put back.
 assert.equal(result.cleanup_complete,true);assert.deepEqual(result.pre_target_checkpoint.connection,{name:connection.name,database_path:connection.database_path});
 assert.ok(elapsed<60000,'refused after '+elapsed+' ms');
 assert.deepEqual(calls.filter(c=>/^(press|drop|restore)/.test(c)),['press row','restore components']);
});

// Live 2026-12-27: six imports of one file put six references on the canvas, zoomed it out until the next one had no visible
// place, and each opened the settings of the active connection, which deactivated it with every import made before.
for(const [fault,opened] of [['reuse, remembered',false],['reuse, not remembered',true]])
test('a new import takes the active connection and the reference that are already there: '+fault,async t=>{
 const {result,calls,records}=await runConnection(t,fault,600000);
 assert.equal(result.verified,true,result.error);
 assert.equal(result.connection.reference_node_id,'reference');assert.equal(result.connection.connection_test,'active');
 assert.deepEqual(result.connection.source,{Module:'module',Instance:1});
 assert.equal(calls.includes('open reference'),opened);assert.equal(calls.at(-1),'return to graph');
 assert.equal(records[0].data.ConnectionStatus,1);
 for(const gesture of ['consent to deactivation','test connection','open palette','drop reference'])assert.ok(!calls.includes(gesture),gesture);
});
test('a reference with the same caption that stands for another connection is not taken',async t=>{
 const {result,calls}=await runConnection(t,'reuse, foreign reference',600000);
 assert.equal(result.verified,true,result.error);assert.equal(result.connection.reference_node_id,'dropped');assert.ok(calls.includes('drop reference'));
});
// Run 04b: zooming out had opened the scenario map, and its hidden copy of the reference made it «ambiguous» from then on.
for(const fault of ['requery','requery, map opened'])test('the query of an existing import can be changed: '+fault,async t=>{
 const {result,calls,records}=await runConnection(t,fault,600000);
 assert.equal(result.verified,true,result.error);assert.equal(result.connection.reference_node_id,'reference');
 assert.equal(records[0].data.ConnectionStatus,1);assert.ok(!calls.includes('drop reference'));
});
test('links across the canvas do not hide its free places',async t=>{
 const {result,calls}=await runConnection(t,'links cross the free space',600000);
 assert.equal(result.verified,true,result.error);assert.ok(calls.includes('drop reference'));
});
