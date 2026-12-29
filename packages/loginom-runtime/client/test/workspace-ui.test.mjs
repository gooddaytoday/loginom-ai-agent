import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExecutionJournal } from '../lib/execution-journal.mjs';
import { createObservationPages } from '../lib/observation-pages.mjs';
import { makeWorkspaceUiCode, validateUiAction, validateNodeUiAction, workspaceUiCapability, makeBlockingWindowDiagnosticCode } from '../lib/workspace-ui.mjs';
import { assertActionOutcome } from '../lib/action-catalog.mjs';
import { NODE_TYPES } from '../lib/node-contracts.mjs';
import { createNodeProcedure } from '../lib/node-procedure.mjs';
import { readImportDefinitionPages } from '../lib/import-definition-pages.mjs';

import {Page,Element,Document,build,origin,clone,fixtureClock,scriptGraphFixture} from './support/workspace-ui-fixture.mjs';

test('private quiet graph observation refuses only visible port menus even outside the scanned root',async()=>{
 const page=new Page(),menu=page.add('div','mn');
 const tid='MF;TF-1;ModelForm;cmpDiagram';
 page.add('button',tid,'Graph');
 const observed=await page.observe();
 const ref=observed.ui.elements.find(element=>element.tid===tid).ref;
 const node={verified:true,surface:'graph',locked:false,document_id:'doc',workflow_id:'wf',node_id:'node'};
 const primitive=vm.runInContext('('+workspaceUiCapability.toString()+')',page.context);
 const read=options=>primitive(page,{mode:'observe',expected_build:build,expected_origin:origin,kind:'workspace-ui',
  prepared_node_context:{node,workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},root_ref:ref,...options},async()=>node);
 assert.equal((await read({})).status,'SUCCEEDED');
 assert.equal((await read({quiet_graph_observation:true})).error?.code,'UI_PORT_MENU_VISIBLE');
 menu.attrs.hidden='';
 assert.equal((await read({quiet_graph_observation:true})).status,'SUCCEEDED');
 delete menu.attrs.hidden;menu.attrs['data-tid']='different-menu';
 assert.equal((await read({quiet_graph_observation:true})).status,'SUCCEEDED');
 menu.attrs.class='x-menu';
 assert.equal((await read({quiet_graph_observation:true})).error?.code,'UI_PORT_MENU_VISIBLE');
 menu.attrs.hidden='';
 assert.equal((await read({quiet_graph_observation:true})).status,'SUCCEEDED');
});

test('error toast template is private and requires the native error class, component and message structure',async()=>{
 for(const fault of [null,'info','native','messages','oversized']) {
  const page=new Page(),toast=page.add('div','toast');toast.attrs.class='x-window bg-notify-msg-color-'+(fault==='info'?'info':'error');
  const heading=page.add('div','toast;p.h;p.t','Ошибка',undefined,toast);heading.attrs.class='x-title-text';
  page.add('div','toast;cnt;cnt;cmp','Прогноз Y:',undefined,toast);
  const messages=page.add('div','toast;cnt;cnt;MessagesView','',undefined,toast);messages.attrs.class='bg-error-messages';
  const list=page.add('ul',null,'',undefined,messages);list.attrs.class='bg-error-list';
  const text='Native error '+ 'x'.repeat(fault==='oversized'?4096:1100);
  const item=page.add('li',null,text,undefined,list);item.attrs.class='bg-error-item';
  if(fault==='messages'){const second=page.add('li',null,'Second',undefined,list);second.attrs.class='bg-error-item';}
  const close=page.add('div','toast;p.h;close','',undefined,toast),icon=page.add('img',null,'',undefined,close);icon.attrs.class='x-tool-close';
  page.context.Ext={getCmp:()=>({el:{dom:fault==='native'?{}:toast},title:'Ошибка',iconCls:'bg-icon-info-negative'})};
  page.evaluate=async(fn,arg)=>vm.runInContext('('+fn.toString()+')',page.context)(arg);
  const normal=await page.execute({mode:'observe',expected_build:build,expected_origin:origin});
  assert.equal(normal.output.ui.dialogs[0].error_toast,undefined);
  if(fault!=='info')assert.doesNotMatch(normal.output.ui.dialogs[0].text,/Native error/);
  const observed=await vm.runInContext('('+makeWorkspaceUiCode({mode:'observe',node_error_toast_observation:true,expected_build:build,expected_origin:origin})+')',page.context)(page);
  assert.equal(observed.status,'SUCCEEDED');
  if(fault){
   assert.equal(observed.output.ui.dialogs[0].error_toast,undefined);
   const failed={info:'error_class',native:'native_element',messages:'error_item_unique',oversized:'message_bounded'}[fault];
   assert.ok(observed.output.ui.dialogs[0].error_toast_diagnostic.failed_conditions.includes(failed));
  }
  else {
   assert.deepEqual(clone(observed.output.ui.dialogs[0].error_toast),{kind:'error',caption:'Прогноз Y:',message:text});
   assert.ok(observed.output.ui.elements.find(e=>e.tid==='toast;p.h;close').allowed_actions.includes('click'));
  }
 }
});

test('private download observation preserves toast text and classes outside the file root',async()=>{
 const page=new Page(),root=page.add('button','MF;TF-1;FileStorageForm;pnlFileStorage;tbl','Files');
 const toast=page.add('div','toast','Скачивание файлов Отменить все');
 toast.attrs.class='x-window bg-notify-msg-color-info';toast.attrs.role='dialog';
 const roots=await page.observe(),ref=roots.ui.elements.find(e=>e.tid===root.attrs['data-tid']).ref;
 const options={mode:'observe',root_ref:ref,expected_build:build,expected_origin:origin};
 // Playwright serializes callbacks into another realm; do not retain closures.
 page.evaluate=async(fn,arg)=>vm.runInContext('('+fn.toString()+')',page.context)(arg);
 const ordinary=await page.execute(options);
 assert.equal(ordinary.output.ui.dialogs[0].text,'[outside selected root]');
 assert.equal(ordinary.output.ui.dialogs[0].class_name,undefined);
 const observed=await vm.runInContext('('+makeWorkspaceUiCode(options,{downloadToastObservation:true})+')',page.context)(page);
 assert.equal(observed.status,'SUCCEEDED');
 assert.equal(observed.output.ui.dialogs[0].ref,ordinary.output.ui.dialogs[0].ref);
 assert.equal(observed.output.ui.dialogs[0].text,'Скачивание файлов Отменить все');
 assert.equal(observed.output.ui.dialogs[0].class_name,'x-window bg-notify-msg-color-info');
 toast.remove();toast.ownText='';
 assert.equal(observed.output.ui.dialogs[0].text,'Скачивание файлов Отменить все');
});

test('Excel opening waits only for its native spreadsheet LoadMask message',async()=>{
 for(const fault of [null,'foreign_target','foreign_mask','dialog','wrong_mask','wrong_message','wrong_component','detached_target','outside_preview','duplicate_preview','changed_node','changed_stage','expired']) {
  const clock=fixtureClock(),page=new Page({clock:clock.Date}),base='MF;TF-1;',panel=page.add('div',base+'NavigationBar;NavigationPanel');
  let path='',waits=0,maskRoot,preview,grid;
  for(const label of ['Сервер','Пакеты','Package1','Модуль1','Сценарий']) {
   path+=(path?'>':'')+label;
   const crumb=page.add('a',base+'cnrNaviMode;b.s_'+path,label,undefined,panel);
   if(label==='Сценарий')page.add('span',null,'',undefined,crumb).attrs.class='maptree-icon-workflow';
  }
  const graph=page.add('div',base+'ModelForm;cmpDiagram'),body=page.add('g',base+'Graph;Excel','',undefined,graph);
  page.add('span',base+'Graph;Excel;Label;Label','Excel',undefined,body);
  page.add('g',base+'Graph;Excel;Setting','',{x:500,y:300,width:30,height:30},graph);
  const binding=async()=>({verified:true,document_id:'doc',workflow_id:'workflow',
   node_id:fault==='changed_node'&&waits?'foreign':'node',surface:page.events.includes('click')?'wizard':'graph',
   tid:base+(page.events.includes('click')?'WizrdMCF':'Graph;Excel'),...(!page.events.includes('click')?{locked:false}:{})});
  page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,kind:'workspace-ui',opening_timeout_ms:2000,
    prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},...options},binding));
  const snapshot=await page.observe(),button=snapshot.ui.elements.find(e=>e.wizard_open),click=page.mouse.click;
  page.mouse.click=async(...args)=>{await click(...args);graph.remove();
   const wizard=page.add('div',base+'WizrdMCF');
   page.add('input',base+'WizrdMCF;ImportExcelFilePreviewWizard;edtFileName','',undefined,wizard);
   const tid=base+'WizrdMCF;ImportExcelFilePreviewWizard;frmSpreadSheetsPreview';
   preview=page.add('div',tid,'',undefined,fault==='outside_preview'?page.document.body:wizard);
   if(fault==='duplicate_preview')page.add('div',tid,'',undefined,wizard);
   grid=page.add('div',tid+';frmPreviewExcelFile;grdSheet','',undefined,preview);grid.attrs.class='bg-excel-spreadsheet';grid.id='excel-grid';
   maskRoot=page.add('div',null,'');maskRoot.attrs.class='x-mask';maskRoot.id='excel-mask';
   const message=page.add('div',null,'Загрузка...',undefined,maskRoot);message.attrs.class='x-mask-msg';
   const target={el:{dom:fault==='foreign_target'?page.document.body:grid}},mask={
    $className:fault==='wrong_component'?'Ext.Component':'Ext.LoadMask',isLoadMask:true,target,ownerCt:target,
    el:{dom:fault==='wrong_mask'?page.document.body:maskRoot},msgWrapEl:{dom:fault==='wrong_message'?maskRoot:message}};
   page.context.Ext={getCmp:id=>id==='excel-mask'?mask:id==='excel-grid'?target:null};
   const node=page.add('a',base+'cnrNaviMode;b.s_'+path+'>Excel','Excel',undefined,panel);
   page.add('span',null,'',undefined,node).attrs.class='bg-vendor-icon-importexcel';
   const last=page.add('a',base+'cnrNaviMode;b.s_'+path+'>Excel>Настройка','Настройка',undefined,panel);
   page.add('span',null,'',undefined,last).attrs.class='maptree-icon-wizard';
   if(fault==='detached_target')grid.remove();
  };
  page.waitForTimeout=async ms=>{clock.advance(ms);waits++;
   if(fault==='foreign_mask'&&waits===1)page.add('div','foreign-mask','Loading').attrs.class='x-mask-msg';
   if(fault==='dialog'&&waits===1)page.add('div','foreign-dialog','Other').attrs.class='x-window';
   if(fault==='changed_stage'&&waits===1){
    page.document.querySelectorAll('[data-tid="'+base+'WizrdMCF;ImportExcelFilePreviewWizard;edtFileName"]')[0].remove();
    page.add('button',base+'WizrdMCF;CalcDataWizard;btnAddExpr','',undefined,preview);
   }
   if(fault!=='expired'&&waits===3)maskRoot.remove();
  };
  const result=await page.act({verb:'begin_wizard',ref:button.ref},snapshot);
  assert.equal(result.status,fault?'AMBIGUOUS':'SUCCEEDED',String(fault)+JSON.stringify(result.error));
  assert.equal(page.events.filter(e=>e==='click').length,1,fault);
  if(!fault){assert.equal(waits,3);assert.equal(result.trace.find(e=>e.event==='ui_mask_wait_started').masks[0].import_preview_owner_ref,result.output.wizard.root_ref);}
  if(fault==='expired')assert.equal(result.error.code,'UI_DEADLINE_EXCEEDED');
  if(['foreign_target','wrong_mask','wrong_message','wrong_component','detached_target','outside_preview','duplicate_preview'].includes(fault))assert.equal(waits,0,fault);
 }
});

function tabBarFixture(options) {
  const page=new Page(options),base='MF;cntMain;cntWorkspace;Workspace;t.br';
  const bar=page.add('div',base,'',{x:10,y:5,width:400,height:30});
  page.tab.remove();bar.append(page.tab);
  const target=page.add('a',base+';tb-2','Черновик',{x:140,y:5,width:100,height:20},bar);
  const close=page.add('span',null,'',{x:230,y:5,width:10,height:20},target);close.attrs.class='x-tab-close-btn';
  return {page,base,bar,target};
}

test('tab bar discovery issues only a region then a fresh narrow tab click reports the observed new workspace',async()=>{
  const {page,base,target}=tabBarFixture({ clock: fixtureClock().Date });
  for(let i=0;i<6500;i++)page.add('div',null,'background');
  const roots=await page.execute({mode:'observe',discover_roots:true});
  const region=roots.output.ui.elements.find(e=>e.tid===base);
  assert.ok(region);assert.deepEqual(region.allowed_actions,[]);
  assert.equal(roots.output.ui.elements.some(e=>e.tid===base+';tb-2'),false);
  const raw=await page.execute({mode:'observe',root_ref:region.ref});
  assert.equal(raw.status,'SUCCEEDED');assert.ok(raw.output.scan.detail_elements<10);
  const snapshot=raw.output,pager=createObservationPages(),issued=pager.retain(raw);
  const tab=issued.output.ui.elements.find(e=>e.tid===base+';tb-2');
  assert.ok(tab.allowed_actions.includes('click'));
  assert.doesNotThrow(()=>pager.assertIssued(issued.output.observation_id,{verb:'click',ref:tab.ref}));
  assert.equal(issued.output.ui.elements.some(e=>e.signature?.tag==='span'),false);
  const click=page.mouse.click;page.mouse.click=async(...args)=>{
    await click(...args);page.tab.attrs.class='';target.attrs.class='x-tab-active';
  };
  const result=await page.act({verb:'click',ref:tab.ref},snapshot);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(page.events.filter(e=>e==='click').length,1);
  assert.equal(result.output.workflow_ref.prefix,'MF;TF-2');
  assert.equal(result.output.active_identity,'Черновик');
});

// D28 live B13 №2 (ses_d840565b7ffeDIabAaR4utPoS1, events 1359–1361): the observation read the active scenario tab as
// «Сценарий Закрыть эту вкладку» while its close tool was shown, the gesture check read «Сценарий»; begin_wizard refused
// WIZARD_CONTEXT_CHANGED «Wizard settings or package changed; observe again» and the source switch ended AMBIGUOUS.
test('D28 the active tab identity ignores its transient close tool caption',async()=>{
 const {page,target}=tabBarFixture();
 page.tab.attrs.class='';target.attrs.class='x-tab-active';
 const close=target.children.find(e=>e.attrs.class==='x-tab-close-btn');close.ownText='Закрыть эту вкладку';
 const shown=(await page.execute({mode:'observe'})).output.active_identity;
 close.style.display='none';
 const hidden=(await page.execute({mode:'observe'})).output.active_identity;
 assert.equal(shown,'Черновик');assert.equal(hidden,'Черновик');
});

test('tab navigation retains fresh context mask and dangerous-anchor guards',async()=>{
  for(const mode of ['changed_context','changed_epoch','mask','dialog','href','hidden','replacement']) {
    const {page,base,target}=tabBarFixture();
    if(mode==='href')target.attrs.href='https://outside.test';
    if(mode==='hidden')target.style.visibility='hidden';
    if(mode==='mask')page.add('div','mask','Loading',{x:0,y:0,width:500,height:50}).attrs.class='x-mask-msg';
    if(mode==='dialog') {
      page.add('div','msgbox','Confirm',{x:20,y:60,width:300,height:100}).attrs.class='x-window';
      const mask=page.add('div',null,'',{x:0,y:0,width:500,height:50});mask.attrs.class='bg-mask-message';mask.attrs['bg-mask-text']='';
    }
    const roots=await page.execute({mode:'observe',discover_roots:true});
    const region=roots.output.ui.elements.find(e=>e.tid===base);
    const raw=await page.execute({mode:'observe',root_ref:region.ref});
    const tab=raw.output.ui.elements.find(e=>e.tid===base+';tb-2');
    if(['href','hidden'].includes(mode)) {
      assert.ok(!tab || !tab.allowed_actions.includes('click'),mode);continue;
    }
    if(mode==='changed_context'){page.tab.attrs.class='';target.attrs.class='x-tab-active';}
    if(mode==='changed_epoch')page.mutationObserver.pending.push({type:'attributes',target,attributeName:'title'});
    if(mode==='replacement'){
      const parent=target.parentElement;target.remove();page.add('a',base+';tb-2','Черновик',target.box,parent);
    }
    const result=await page.act({verb:'click',ref:tab.ref},raw.output);
    assert.notEqual(result.status,'SUCCEEDED',mode);
    assert.equal(page.events.filter(e=>e==='click').length,0,mode);
  }
});

function calculatorManifestFixture(count=1) {
  const page=new Page();page.context.innerWidth=1000;page.context.innerHeight=800;
  const base='MF;TF-1;WizrdMCF;',box={x:30,y:100,width:334,height:238},wizard=page.add('div',base.slice(0,-1),'',box);
  page.add('button',base+'CalcDataWizard;btnAddExpr','',undefined,wizard);
  const replace=page.add('button',base+'CalcDataWizard;btnReplaceField','Заменять поле',undefined,wizard);
  const grid=page.add('div',base+'CalcDataWizard;grdExpressions;tbl','',box,wizard);grid.attrs.id='expression-grid';
  Object.assign(grid,{clientWidth:334,scrollWidth:334,clientHeight:238,scrollHeight:238,scrollTop:0,scrollLeft:0});
  const container=page.add('div',null,'',{...box,height:24*count},grid);container.attrs.class='x-grid-item-container';
  const records=[];
  for(let index=0;index<count;index++) {
    const name=index?'Extra'+index:'Amount',rb={x:30,y:100+24*index,width:334,height:24};
    const row=page.add('table',null,'',rb,container);row.attrs={class:'x-grid-item'+(index?'':' x-grid-item-selected'),'data-recordindex':String(index),'data-boundview':'expression-grid'};
    const body=page.add('tbody',null,'',rb,row),tr=page.add('tr',null,'',rb,body);tr.attrs.class='x-grid-row';
    const cell=page.add('td',base+'CalcDataWizard;colExpressionName_'+name,name,{...rb,width:167},tr);
    const icon=page.add('div',null,'',{x:30,y:rb.y,width:16,height:16},cell);icon.attrs.class='bg-TBGDataType-dtFloat bg-grid-icon';
    const label=page.add('td',base+'CalcDataWizard;colExpressionDisplayName_'+name,'Стоимость',{...rb,x:197,width:167},tr);
    const replaced=page.add('td',base+'CalcDataWizard;colExprReplaced_'+name,'',{...rb,x:364,width:0},tr);
    records.push({row,tr,cell,icon,label,replaced});
  }
  return {page,base,wizard,grid,container,records,replace};
}

test('calculator manifest proves bounded definition count while keeping label name text and mapping claims distinct',async()=>{
  const {page,records,replace}=calculatorManifestFixture(2);
  let full=await page.observe(),manifest=full.wizard.calculator_expressions;
  assert.equal(manifest.status,'rendered_expression_definitions');
  assert.equal(manifest.definition_coverage.status,'complete_configured_rows');assert.equal(manifest.definition_coverage.count,2);
  assert.deepEqual(manifest.fields.map(f=>[f.name,f.label,f.type]),[['Amount','Стоимость','real'],['Extra1','Стоимость','real']]);
  assert.equal(manifest.complete,false);assert.equal(manifest.expression_texts_verified,false);assert.equal(manifest.source_identity_verified,false);
  assert.equal(manifest.selected_replacement.value,false);assert.equal(manifest.selected_replacement.row_ref,manifest.fields[0].row_ref);
  replace.attrs.class='x-btn-pressed';
  assert.equal((await page.observe()).wizard.calculator_expressions.selected_replacement.value,true);
  records[0].row.attrs.class='x-grid-item';records[1].row.attrs.class='x-grid-item x-grid-item-selected';
  const next=(await page.observe()).wizard.calculator_expressions;
  assert.equal(next.selected_replacement.row_ref,next.fields[1].row_ref);
  const roots=await page.execute({mode:'observe',discover_roots:true});
  assert.equal(roots.output.wizard.calculator_expressions.definition_coverage.status,'partial');
  const narrow=await page.execute({mode:'observe',root_ref:manifest.definition_coverage.grid_ref});
  assert.equal(narrow.output.wizard.calculator_expressions.definition_coverage.count,2);
  const cellRead=await page.execute({mode:'observe',root_ref:manifest.fields[0].name_ref});
  assert.equal(cellRead.output.wizard.calculator_expressions.definition_coverage.status,'partial');
});

test('calculator complete definitions reject hidden rows gaps clipping duplicates editor and source ambiguity',async()=>{
  for(const mode of ['hidden','gap','offset','overflow','spacer','duplicate_name','wrong_key','duplicate_label','ambiguous_type','missing_type','editor','mask','foreign_view','clipped','sensitive','extra_tr','extra_row','too_many']) {
    const {page,base,wizard,grid,container,records:r}=calculatorManifestFixture(mode==='too_many'?9:2);
    if(mode==='hidden')r[1].row.style.visibility='hidden';
    if(mode==='gap')r[1].row.attrs['data-recordindex']='2';
    if(mode==='offset')container.box.y++;
    if(mode==='overflow')grid.scrollHeight=500;
    if(mode==='spacer')page.add('div',null,'',grid.box,grid);
    if(mode==='duplicate_name'){r[1].cell.ownText='Amount';r[1].cell.attrs['data-tid']=r[0].cell.attrs['data-tid'];}
    if(mode==='wrong_key')r[0].cell.attrs['data-tid']=base+'CalcDataWizard;colExpressionName_Wrong';
    if(mode==='duplicate_label')page.add('td',r[0].label.attrs['data-tid'],'Other',r[0].label.box,r[0].tr);
    if(mode==='ambiguous_type')r[0].icon.attrs.class+=' bg-TBGDataType-dtInteger';
    if(mode==='missing_type')r[0].icon.remove();
    if(mode==='editor')page.add('div',base+'ExprDataEditForm','',undefined,wizard);
    if(mode==='mask')page.add('div','mask','Loading').attrs.class='x-mask-msg';
    if(mode==='foreign_view')r[1].row.attrs['data-boundview']='foreign';
    if(mode==='clipped')r[1].label.box.width=200;
    if(mode==='sensitive')page.add('span','password','secret',undefined,r[1].label);
    if(mode==='extra_tr')page.add('tr',null,'',r[1].row.box,r[1].row);
    if(mode==='extra_row')page.add('div',null,'',r[1].row.box,container);
    const manifest=(await page.observe()).wizard.calculator_expressions;
    assert.equal(manifest.definition_coverage.status,'partial',mode);assert.deepEqual(manifest.fields,[],mode);assert.equal(manifest.complete,false,mode);
    assert.ok(!JSON.stringify(manifest).includes('secret'),mode);
  }
});

test('calculator option readback uses exact Ext owners and never native checked or hidden replacement cells',async()=>{
  for(const mode of ['unchecked','checked','missing','duplicate','foreign','hidden','selected_ambiguous']) {
    const {page,base,wizard,records,replace}=calculatorManifestFixture(2);
    const dialog=page.add('div',base+'ExprDataEditForm');
    for(const name of ['chbIntermediate','chbCached']) {
      const owner=page.add('div',base+'ExprDataEditForm;'+name,'',undefined,mode==='foreign'?wizard:dialog);
      if(mode==='checked')owner.attrs.class='x-form-cb-checked';
      const input=page.add('input',base+'ExprDataEditForm;'+name+';InputEl','',undefined,owner);input.attrs.class='x-form-checkbox';input.attrs.type='button';input.checked=mode!=='checked';
      const display=page.add('span',base+'ExprDataEditForm;'+name+';DisplayEl','',undefined,owner);display.attrs.class='x-form-checkbox';
      if(mode==='hidden')owner.style.visibility='hidden';
      if(mode==='missing')display.remove();
      if(mode==='duplicate')page.add('div',base+'ExprDataEditForm;'+name,'',undefined,dialog);
    }
    if(mode==='selected_ambiguous')records[1].row.attrs.class+=' x-grid-item-selected';
    if(mode==='missing')replace.remove();
    const snapshot=await page.observe(),options=snapshot.wizard.expression_parameters.options;
    for(const name of ['intermediate','cached']) {
      if(['unchecked','checked','selected_ambiguous'].includes(mode)) {
        assert.equal(options[name].status,'observed',mode);assert.equal(options[name].value,mode==='checked',mode);
        assert.equal(options[name].applied_verified,false);
      } else assert.equal(options[name].status,'unobserved',mode);
    }
    if(['missing','selected_ambiguous'].includes(mode))assert.equal(snapshot.wizard.calculator_expressions.selected_replacement.status,'unobserved');
    const narrow=await page.execute({mode:'observe',root_ref:snapshot.wizard.expression_parameters.root_ref});
    assert.deepEqual(narrow.output.wizard.expression_parameters.options,options);
  }
});

test('fixed observation remains available during masks and login, bounds evidence, and never reads password controls', async () => {
  const page = new Page(); page.avatar.remove();
  const password = page.add('input', 'LoginForm;Login;edtPassword'); password.attrs.type = 'password';
  Object.defineProperty(password, 'value', { get() { throw new Error('Password value must never be read'); } });
  page.add('div', null, 'Вычисление', { x: 20, y: 200, width: 100, height: 20 }).attrs.class = 'bg-mask-message';
  page.add('div', null, 'Не удалось прочитать файл', { x: 20, y: 250, width: 200, height: 20 }).attrs.role = 'alert';
  const snapshot = await page.observe();
  assert.equal(snapshot.authenticated, false);
  assert.equal(snapshot.ui.masks[0].text, 'Вычисление');
  assert.equal(snapshot.ui.messages[0].text, 'Не удалось прочитать файл');
  assert.ok(!snapshot.ui.elements.some(element => element.tid?.includes('Password')));
  for (let index = 0; index < 250; index++) page.add('button', `button-${index}`, String(index));
  const bounded = await page.observe(); assert.equal(bounded.ui.elements.length, 240); assert.equal(bounded.ui.truncated.elements, true);
});

test('observation supplies real graph references, visible editor settings, dialogs and table text', async () => {
  const page = new Page();
  page.add('div', 'MF;TF-1;Graph;Источник', '', { x: 200, y: 100, width: 100, height: 50 });
  page.add('span', 'MF;TF-1;Graph;Источник;Label;Label', 'Источник', { x: 200, y: 100, width: 80, height: 20 });
  page.add('div', 'MF;TF-1;Graph;Источник;Output_Data-0', '', { x: 290, y: 120, width: 10, height: 10 });
  page.add('div', 'MF;TF-1;Graph;Источник|Output_Data-0|Приёмник|Input_Data-0');
  const dialog = page.add('div', 'Dialog', '', { x: 400, y: 100, width: 300, height: 300 }); dialog.attrs.role = 'dialog'; dialog.attrs['aria-label'] = 'Настройка';
  const field = page.add('textarea', null, '', { x: 450, y: 150, width: 150, height: 80 }, dialog); field.value = 'a;b\n1;2';
  const table = page.add('table', null, '', { x: 20, y: 450, width: 200, height: 100 });
  page.add('td', null, '42', { x: 20, y: 450, width: 100, height: 20 }, table);
  const snapshot = await page.observe();
  assert.equal(snapshot.nodes[0].node_ref.node_label, 'Источник'); assert.equal(snapshot.nodes[0].ports.length, 1);
  assert.equal(snapshot.links.length, 1); assert.equal(snapshot.ui.dialogs[0].title, 'Настройка');
  const observedField = snapshot.ui.elements.find(element => element.kind === 'field');
  assert.equal(observedField.value, 'a;b\n1;2'); assert.deepEqual(observedField.identity, { anchor_tid: 'Dialog', path: [0] });
  assert.equal(snapshot.ui.table_cells[0].text, '42');
});

test('a graph-only observation omits table cells and keeps the graph',async()=>{
  for(const omit of [false,true]){
    const page = new Page();
    page.add('div', 'MF;TF-1;Graph;Источник', '', { x: 200, y: 100, width: 100, height: 50 });
    page.add('span', 'MF;TF-1;Graph;Источник;Label;Label', 'Источник', { x: 200, y: 100, width: 80, height: 20 });
    page.add('div', 'MF;TF-1;Graph;Источник;Output_Data-0', '', { x: 290, y: 120, width: 10, height: 10 });
    const table = page.add('table', null, '', { x: 20, y: 450, width: 200, height: 100 });
    for(let i=0;i<30;i++)page.add('td', null, String(i), { x: 20, y: 450+i, width: 100, height: 1 }, table);
    const outcome = await page.execute({ mode: 'observe', ...(omit?{omit_table_cells:true}:{}) });
    assert.equal(outcome.status, 'SUCCEEDED');
    assert.equal(outcome.output.nodes[0].node_ref.node_label, 'Источник');assert.equal(outcome.output.nodes[0].ports.length, 1);
    assert.equal(outcome.output.ui.table_cells.length, omit?0:30);
    // A weaker device needs more time for the same graph; other reads keep 500 ms.
    assert.equal(outcome.output.scan.max_ms, omit?2000:500);assert.equal(outcome.output.scan.max_elements, omit?15000:6000);
  }
});

test('a wizard too large to read is closed by its own button, read as a region of its own',async()=>{
  const page = new Page(),c=wizardStepFixture(page);
  page.add('button',c.base+';btnClose','',{x:500,y:80,width:26,height:26},c.form);
  for(let i=0;i<300;i++)page.add('table', null, 'Field'+i, undefined, c.form);
  for(let i=0;i<6000;i++)page.add('span', null, '', undefined, c.form);
  const execute=options=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1'}},...options},
   async()=>({verified:true,document_id:'doc',workflow_id:'wf',node_id:'node',surface:'wizard',tid:c.base}));
  const regions=(await execute({mode:'observe',discover_roots:true})).output,ref=tid=>regions.ui.elements.find(e=>e.tid===tid)?.ref;
  assert.equal((await execute({mode:'observe',root_ref:regions.wizard.root_ref})).error.code,'UI_SCAN_LIMIT');
  const {output}=await execute({mode:'observe',root_ref:ref(c.base+';btnClose')});
  assert.equal(output.wizard.status,'observed');assert.equal(output.wizard.root_ref,regions.wizard.root_ref);
  const close=output.ui.elements.find(e=>e.tid===c.base+';btnClose');
  assert.ok(close.allowed_actions.includes('click'));
  const closed=await execute({mode:'act',snapshot:output,action:{verb:'click',ref:close.ref}});
  assert.equal(closed.status,'SUCCEEDED',JSON.stringify(closed.error));assert.deepEqual(page.events,['click']);
});

test('the regions name an open window before the rows of long lists',async()=>{
  // Every row of a Loginom list is a table of its own, and a window stands after them in the page. Live, 272 fields: the
  // editor of a new calculator expression was cut off, and the step had no control to fill.
  const page = new Page(),wizard=page.add('div','MF;TF-1;WizrdMCF');
  for(let i=0;i<300;i++)page.add('table', null, 'Field'+i, undefined, wizard);
  const editor=page.add('div','MF;TF-1;WizrdMCF;ExprDataEditForm');editor.attrs.class='x-window';
  const {ui} = (await page.execute({ mode: 'observe', discover_roots: true })).output;
  assert.equal(ui.elements.length, 240);
  assert.deepEqual(ui.elements.slice(0,2).map(e=>e.tid), ['MF;TF-1;WizrdMCF','MF;TF-1;WizrdMCF;ExprDataEditForm']);
});

test('a graph-only observation does not walk the data of a hidden wide preview',async()=>{
  const page = new Page(),base='MF;TF-1;ModelForm;PreviewWindow;PreviewForm;DataSetForm';
  page.add('div', 'MF;TF-1;Graph;Источник', '', { x: 200, y: 100, width: 100, height: 50 });
  page.add('span', 'MF;TF-1;Graph;Источник;Label;Label', 'Источник', { x: 200, y: 100, width: 80, height: 20 });
  const preview=page.add('div', base);preview.style.display='none';
  for(const part of ['grdDataTable','normalHeaderCt']){const grid=page.add('div', base+';'+part, '', undefined, preview);for(let i=0;i<8000;i++)page.add('span', null, '', undefined, grid);}
  const outcome = await page.execute({ mode: 'observe', omit_table_cells:true });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome.error));
  assert.equal(outcome.output.nodes[0].node_ref.node_label, 'Источник');
  assert.ok(outcome.output.scan.visited_elements<100);
});

test('storage table observation inventories headers once while preserving per-table redaction',async()=>{
  const clock=fixtureClock(),page=new Page({clock:clock.Date});
  const root=page.add('button','MF;TF-1;FileStorageForm;pnlFileStorage;tbl','Files');
  for(const [label,value] of [['Filename','result.csv'],['Password','private-value']]) {
    const table=page.add('table',null,'',undefined,root);
    page.add('th',null,label,undefined,table);
    for(let i=0;i<80;i++)page.add('td',null,value,undefined,table).cellIndex=0;
  }
  let headerTests=0;
  for(const cell of root.descendants().filter(e=>['TD','TH'].includes(e.tagName))) {
    const matches=cell.matches.bind(cell);
    cell.matches=selector=>{
      if(selector==='th,[role="columnheader"]'){headerTests++;clock.advance(1);}
      return matches(selector);
    };
  }
  const result=await page.execute({mode:'observe'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.scan.max_ms,500);
  assert.equal(headerTests,162);
  assert.equal(result.output.ui.table_cells.length,120);
  assert.equal(result.output.ui.table_cells[1].text,'result.csv');
  assert.equal(result.output.ui.table_cells[82].text,'[REDACTED]');
  assert.deepEqual(page.events,[]);
});

function deleteConfirmation(page, { id = 'msgbox-1', y = 340, z = 19000 } = {}) {
  const dialog = page.add('div', null, 'Удалить выделенную связь?', { x: 460, y, width: 280, height: 140 });
  dialog.attrs.class = 'x-window x-message-box'; dialog.style.zIndex = String(z);
  const yes = page.add('a', id + ';tlb;yes', 'Удалить', { x: 500, y: y + 90, width: 90, height: 25 }, dialog);
  const no = page.add('a', id + ';tlb;no', 'Нет', { x: 610, y: y + 90, width: 70, height: 25 }, dialog);
  return { dialog, yes, no };
}

test('native message-box anchor buttons are actionable inside a foreground dialog above its masked workspace', async () => {
  const page = new Page();
  page.add('span', 'MF;TF-1;Graph;Источник;Label;Label', 'Источник');
  page.add('span', 'MF;TF-1;Graph;Приёмник;Label;Label', 'Приёмник');
  page.add('g', 'MF;TF-1;Graph;Источник;Output_Data-0');
  page.add('g', 'MF;TF-1;Graph;Приёмник;Input_Data-0');
  const edge = page.add('g', 'MF;TF-1;Graph;Источник|Output_Data-0|Приёмник|Input_Data-0');
  const background = page.add('div', null, 'Компоненты Импорт Текстовый файл Калькулятор', { x: 40, y: 70, width: 900, height: 700 });
  background.attrs.class = 'bg-mask-message'; background.attrs['bg-mask-text'] = '';
  const { dialog, yes } = deleteConfirmation(page);
  const snapshot = await page.observe(), buttons = snapshot.ui.elements.filter(element => element.scope === 'dialog');
  assert.deepEqual(buttons.map(element => element.label), ['Удалить', 'Нет']);
  assert.ok(buttons.every(element => element.signature.dialog_ref === snapshot.ui.dialogs[0].ref && element.allowed_actions.includes('click')));
  assert.equal(snapshot.ui.truncated.elements, false);
  assert.equal(snapshot.ui.masks[0].kind, 'modal_background'); assert.equal(snapshot.ui.masks[0].text, '');
  const click = page.mouse.click;
  page.mouse.click = async (...args) => { await click(...args); if (page.document.activeElement === yes) { edge.remove(); dialog.remove(); background.remove(); } };
  const result = await page.act({ verb: 'click', ref: buttons[0].ref }, snapshot);
  assert.equal(result.status, 'SUCCEEDED'); assert.equal(page.clickedPoints.length, 1);
  assert.deepEqual(result.output.links, []); assert.equal(result.output.nodes.length, 2);
  assert.deepEqual(result.output.nodes.map(node => node.ports.length), [1, 1]);
  assert.deepEqual(result.output.ui.dialogs, []); assert.deepEqual(result.output.ui.masks, []);
});

test('a modal background never permits workspace controls or controls of a lower dialog', async () => {
  const page = new Page(); const button = page.add('button', 'Actions;btnRun', 'Выполнить');
  const mask = page.add('div', null, 'Компоненты', { x: 40, y: 70, width: 900, height: 700 }); mask.attrs.class = 'bg-mask-message'; mask.attrs['bg-mask-text'] = '';
  const lower = deleteConfirmation(page), top = deleteConfirmation(page, { id: 'msgbox-2', y: 510, z: 20000 });
  const snapshot = await page.observe();
  for (const tid of [button.getAttribute('data-tid'), lower.yes.getAttribute('data-tid')]) {
    const target = snapshot.ui.elements.find(element => element.tid === tid);
    for (const verb of ['click','right_click']) {
      const result = await page.act({ verb, ref: target.ref }, snapshot);
      assert.equal(result.status, 'NOT_APPLIED'); assert.equal(result.error.code, 'UI_MASKED');
    }
  }
  assert.deepEqual(page.clickedPoints, []);
  const allowed = snapshot.ui.elements.find(element => element.tid === top.no.getAttribute('data-tid'));
  const result = await page.act({ verb: 'click', ref: allowed.ref }, snapshot);
  assert.equal(result.status, 'SUCCEEDED'); assert.equal(page.document.activeElement, top.no);
});

test('dialog, ancestor and painted external masks all prevent confirmation', async () => {
  for (const blocking of ['dialog_mask', 'ancestor_mask', 'external_mask', 'point_overlay']) {
    const page = new Page();
    const background = page.add('div', null, 'Компоненты', { x: 40, y: 70, width: 900, height: 700 }); background.attrs.class = 'bg-mask-message'; background.attrs['bg-mask-text'] = '';
    const { dialog, yes } = deleteConfirmation(page);
    const overlay = page.add('div', null, 'Ожидание', { ...yes.box }, blocking === 'dialog_mask' ? dialog : page.document.body);
    if (blocking !== 'point_overlay') { overlay.attrs.class = 'bg-mask-message'; overlay.attrs['bg-mask-text'] = 'Загрузка'; }
    if (blocking === 'ancestor_mask') { dialog.remove(); overlay.append(dialog); }
    const snapshot = await page.observe(), button = snapshot.ui.elements.find(element => element.tid === yes.getAttribute('data-tid'));
    const result = await page.act({ verb: 'click', ref: button.ref }, snapshot);
    assert.equal(result.status, 'NOT_APPLIED', blocking);
    assert.equal(result.error.code, ['dialog_mask', 'ancestor_mask'].includes(blocking) ? 'UI_MASKED' : 'UI_REFERENCE_OBSCURED', blocking);
    assert.deepEqual(page.clickedPoints, [], blocking);
  }
});

test('background loading text is preserved without blocking the exposed foreground dialog', async () => {
  for (const maskKind of ['loginom', 'ext']) {
    const page = new Page();
    const mask = page.add('div', null, maskKind === 'ext' ? 'Загрузка данных' : 'Компоненты Импорт', { x: 40, y: 70, width: 900, height: 700 });
    mask.attrs.class = maskKind === 'ext' ? 'x-mask-msg' : 'bg-mask-message';
    if (maskKind === 'loginom') mask.attrs['bg-mask-text'] = 'Загрузка данных';
    const { yes } = deleteConfirmation(page);
    const snapshot = await page.observe(), button = snapshot.ui.elements.find(element => element.tid === yes.getAttribute('data-tid'));
    assert.equal(snapshot.ui.masks[0].kind, 'modal_background'); assert.equal(snapshot.ui.masks[0].text, 'Загрузка данных');
    const result = await page.act({ verb: 'click', ref: button.ref }, snapshot);
    assert.equal(result.status, 'SUCCEEDED'); assert.equal(page.clickedPoints.length, 1); assert.equal(page.document.activeElement, yes);
  }
});

test('message-box discovery does not exempt anchors with navigation or script hrefs', async () => {
  for (const href of ['#', 'javascript:void(0)', 'https://external.test']) {
    const page = new Page(), { yes } = deleteConfirmation(page); yes.attrs.href = href;
    const snapshot = await page.observe(), button = snapshot.ui.elements.find(element => element.tid === yes.getAttribute('data-tid'));
    assert.ok(button); assert.deepEqual(button.allowed_actions, []);
    assert.throws(() => validateUiAction({ verb: 'click', ref: button.ref }, snapshot), /does not support/);
  }
});

test('opaque editor reference performs real keyboard input and leaves commit to a separate observed action', async () => {
  const page = new Page(), editor = page.add('textarea', null); editor.value = 'Старое имя';
  const snapshot = await page.observe(), field = snapshot.ui.elements.find(element => element.kind === 'field');
  const applied = await page.act({ verb: 'fill', ref: field.ref, text: 'Исправленное имя' }, snapshot);
  assert.equal(applied.status, 'SUCCEEDED'); assert.equal(applied.cleanup_complete, true);
  assert.equal(applied.output.gesture_applied, true); assert.equal(applied.output.verification_required, true);
  assert.equal(editor.value, 'Исправленное имя'); assert.equal(page.committed, undefined);
  assert.deepEqual(page.events, ['click', 'ControlOrMeta+A', 'keyboard_type']);
  const committed = await page.act({ verb: 'press', ref: field.ref, key: 'Enter' }, applied.output);
  assert.equal(committed.status, 'SUCCEEDED'); assert.equal(page.committed, 'Исправленное имя');
});

test('a checked draft changed while resolving the target refuses Escape before sending a key', async()=>{
  const page=new Page(), editor=page.add('textarea','Settings;Editor','',{x:40,y:200,width:120,height:25});
  const other=page.add('input','Settings;Condition','',{x:40,y:240,width:120,height:25});
  other.value='17';
  const snapshot=await page.observe(), ref=snapshot.ui.elements.find(e=>e.tid==='Settings;Editor').ref;
  const original=other.value;
  page[Symbol.for('loginom-dock.retained-step-gesture.v1')]=async()=>other.value===original;
  page.beforeHandleGeometry=()=>{other.value='42';};
  const result=await page.act({verb:'press',ref,key:'Escape'},snapshot);
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.code,'RETAINED_STEP_CHANGED');
  assert.equal(result.effect_possible,false);
  assert.deepEqual(page.events,[]);
  assert.equal(other.value,'42');
});

test('active graph editors and graph controls survive the cap, while inactive workflows are excluded', async () => {
  const page = new Page();
  for (let index = 0; index < 250; index++) page.add('button', `MF;TF-1;ModelForm;btnComponent-${index}`, String(index));
  const graph = page.add('div', 'MF;TF-1;ModelForm;cmpDiagram', '', { x: 300, y: 300, width: 500, height: 300 });
  page.add('textarea', null, '', { x: 350, y: 350, width: 100, height: 20 }, graph);
  page.add('span', 'MF;TF-1;Graph;Исправить;Label;Label', 'Исправить', { x: 350, y: 400, width: 100, height: 20 }, graph);
  page.add('button', 'MF;TF-2;ModelForm;btnOther', 'Неактивный сценарий');
  const snapshot = await page.observe();
  assert.equal(snapshot.ui.elements[0].scope, 'graph_editor');
  assert.deepEqual(snapshot.ui.elements[0].identity, { anchor_tid: 'MF;TF-1;ModelForm;cmpDiagram', path: [0] });
  assert.ok(snapshot.ui.elements.some(element => element.tid?.includes(';Graph;Исправить;Label;Label')));
  assert.ok(!snapshot.ui.elements.some(element => element.tid?.startsWith('MF;TF-2;')));
  assert.equal(snapshot.ui.truncated.elements, true);
});

test('same-looking replacement, changed value, and duplicate IDs cannot retarget an observed reference', async () => {
  for (const change of ['replacement', 'value', 'duplicate']) {
    const page = new Page(), field = page.add('input', 'Parameters;edtValue'); field.value = 'old';
    const snapshot = await page.observe(), ref = snapshot.ui.elements.find(element => element.tid === 'Parameters;edtValue').ref;
    if (change === 'replacement') { field.remove(); const replacement = page.add('input', 'Parameters;edtValue'); replacement.value = 'old'; }
    if (change === 'value') field.value = 'external change';
    if (change === 'duplicate') page.add('input', 'Parameters;edtValue');
    const outcome = await page.act({ verb: 'fill', ref, text: 'new' }, snapshot);
    assert.equal(outcome.status, 'NOT_APPLIED', change); assert.equal(outcome.error.code, 'UI_REFERENCE_STALE', change);
    assert.deepEqual(page.events, [], change); assert.equal(outcome.effect_possible, false);
  }
});

test('stable SVG DOM geometry dispatches the checked point even when Playwright reports a different box', async () => {
  for (const verb of ['click', 'double_click']) {
    const page = new Page();
    const shape = page.add('g', 'MF;TF-1;Graph;Узел', '', { x: 620, y: 372, width: 56, height: 76 });
    page.playwrightBox = { x: 620, y: 372, width: 56, height: 56 };
    const snapshot = await page.observe(), element = snapshot.ui.elements.find(item => item.tid === shape.getAttribute('data-tid'));
    const result = await page.act({ verb, ref: element.ref }, snapshot);
    assert.equal(result.status, 'SUCCEEDED'); assert.equal(page.playwrightBoxReads, 0);
    assert.deepEqual(page.clickedPoints, [{ x: 648, y: 410, clickCount: verb === 'click' ? 1 : 2 }]);
    assert.equal(page.document.activeElement, shape);
  }
});

test('graph body clicks use the observed point and recheck it before dispatch', async () => {
  // L491-r5b cold:68: centre (1212.5,540) is covered; the reader sees
  // (1212.5,557.75) on the same owned 38x71 body below its hover controls.
  for (const mode of ['center', 'lower', 'covered']) {
    const page = new Page(), tid = 'MF;TF-1;Graph;CSV_echo_address';
    page.context.innerWidth = 1280; page.context.innerHeight = 800;
    page.viewportSize = () => ({ width: 1280, height: 800 });
    const graph = page.add('div', 'MF;TF-1;ModelForm;cmpDiagram', '', { x: 48, y: 100, width: 1232, height: 700 });
    const body = page.add('g', tid, '', { x: 1193.5, y: 504.5, width: 38, height: 71 }, graph);
    page.add('span', tid + ';Label;Label', 'CSV echo address', { x: 1160, y: 480, width: 110, height: 20 }, graph);
    const overlay = page.add('g', tid + ';NodesControls', '', { x: 1193.5, y: 504.5, width: 38, height: mode === 'center' ? 0 : 50 }, graph);
    const snapshot = await page.observe(), element = snapshot.ui.elements.find(e => e.tid === tid);
    assert.equal(element.graph_node.part, 'body');
    assert.equal(element.interaction.state, 'point_observed');
    assert.deepEqual(element.interaction.point, { x: 1212.5, y: mode === 'center' ? 540 : 557.75 });
    if (mode === 'covered') page.beforeHandleGeometry = target => { if (target === body) overlay.box.height = 71; };
    const result = await page.act({ verb: 'click', ref: element.ref }, snapshot);
    assert.equal(result.status, mode === 'covered' ? 'NOT_APPLIED' : 'SUCCEEDED', mode + ': ' + JSON.stringify(result.error));
    assert.deepEqual(page.clickedPoints, mode === 'covered' ? [] : [{ ...element.interaction.point, clickCount: 1 }]);
    if (mode === 'covered') {
      assert.equal(result.error.code, 'UI_REFERENCE_OBSCURED');
      assert.equal(result.effect_possible, false);
      assert.equal(result.cleanup_complete, true);
    }
  }
});

test('partly clipped graph visualizers use their observed painted point and refuse a newly covered point', async () => {
  for (const covered of [false, true]) {
    const page = new Page();
    page.context.innerWidth = 1000; page.context.innerHeight = 800;
    const graph = page.add('div', 'MF;TF-1;ModelForm;cmpDiagram', '', { x: 0, y: 0, width: 1000, height: 790 });
    Object.assign(graph, { clientWidth: 1000, clientHeight: 790, scrollHeight: 846, scrollTop: 0, style: { overflowY: 'auto' } });
    const body = page.add('g', 'MF;TF-1;Graph;Узел', '', { x: 450, y: 700, width: 80, height: 80 }, graph);
    page.add('span', 'MF;TF-1;Graph;Узел;Label;Label', 'Узел', undefined, body);
    const control = page.add('g', 'MF;TF-1;Graph;Узел;Visualizers', '', { x: 500, y: 786, width: 24, height: 24 }, graph);
    const toolbar = page.add('div', 'BottomToolbar', '', { x: 0, y: 790, width: 1000, height: 10 });
    const snapshot = await page.observe(), element = snapshot.ui.elements.find(item => item.tid === control.getAttribute('data-tid'));
    assert.equal(element.interaction.state, 'point_observed');
    assert.ok(element.interaction.point.y < 790);
    if (covered) page.beforeHandleGeometry = () => { toolbar.box.y = 780; toolbar.box.height = 20; };
    const result = await page.act({ verb: 'click', ref: element.ref }, snapshot);
    assert.equal(result.status, covered ? 'NOT_APPLIED' : 'SUCCEEDED', JSON.stringify(result.error));
    if (covered) { assert.equal(result.error.code, 'UI_REFERENCE_OBSCURED'); assert.equal(result.effect_possible, false); }
    assert.deepEqual(page.clickedPoints, covered ? [] : [{ ...element.interaction.point, clickCount: 1 }]);
  }
});

// LAB-656 main :3241/:3262: the port centre is x=1274, beyond the graph,
// while the fresh observation proves a painted point at x=1272.5.
for(const direction of ['Input','Output'])for(const cover of ['gutter','covered','dialog'])test('minimum-scale graph port '+direction+' uses its observed point: '+cover,async()=>{
 const page=new Page(),tid='MF;TF-1;Graph;Finance';
 page.context.innerWidth=1280;page.context.innerHeight=800;page.viewportSize=()=>({width:1280,height:800});
 const graph=page.add('div','MF;TF-1;ModelForm;cmpDiagram','',{x:324,y:100,width:950,height:694});
 const body=page.add('g',tid,'',{x:1249,y:752,width:22,height:29},graph);
 page.add('span',tid+';Label;Label','Finance',undefined,body);
 const port=page.add('g',tid+';'+direction+'_Data-0','',{x:1271,y:762,width:6,height:9},graph);
 const gutter=page.add('div',null,'',{x:1274,y:730,width:6,height:64});gutter.attrs.role='presentation';
 const snapshot=await page.observe(),e=snapshot.ui.elements.find(e=>e.tid===port.attrs['data-tid']);
 assert.equal(e.kind,'port');assert.equal(e.scope,'graph');
 assert.deepEqual(e.interaction.point,{x:1272.5,y:766.5});
 if(cover!=='gutter')page.beforeHandleGeometry=target=>{if(target===port){gutter.box.x=1270;gutter.box.width=10;if(cover==='dialog')gutter.attrs.role='dialog';}};
 const result=await page.act({verb:'click',ref:e.ref},snapshot);
 assert.equal(result.status,cover==='gutter'?'SUCCEEDED':'NOT_APPLIED',JSON.stringify(result.error));
 assert.deepEqual(page.clickedPoints,cover==='gutter'?[{...e.interaction.point,clickCount:1}]:[]);
 if(cover!=='gutter'){assert.equal(result.error.code,'UI_REFERENCE_OBSCURED');assert.equal(result.effect_possible,false);assert.equal(result.cleanup_complete,true);}
});

test('a DOM geometry change during preflight is rejected before any checked-point click', async () => {
  const page = new Page(), shape = page.add('g', 'MF;TF-1;Graph;Узел');
  const snapshot = await page.observe(), element = snapshot.ui.elements.find(item => item.tid === shape.getAttribute('data-tid'));
  page.beforeHandleGeometry = target => { target.box.x += 4; };
  const result = await page.act({ verb: 'click', ref: element.ref }, snapshot);
  assert.equal(result.status, 'NOT_APPLIED'); assert.equal(result.error.code, 'UI_REFERENCE_STALE');
  assert.equal(result.effect_possible, false); assert.deepEqual(page.clickedPoints, []);
});

function bentSvgLink(page, { matrix = { a: 1, b: 0, c: 0, d: 1, e: 100, f: 100 }, box = { x: 100, y: 100, width: 200, height: 100 } } = {}) {
  const link = page.add('g', 'MF;TF-1;Graph;Источник|Output_Data-0|Приёмник|Input_Data-0', '', box);
  const path = page.add('path', null, '', box, link);
  path.getTotalLength = () => 300;
  path.getPointAtLength = length => length <= 100 ? { x: 0, y: length } : { x: length - 100, y: 100 };
  path.getScreenCTM = () => matrix;
  page.document.elementFromPoint = (x, y) => {
    const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
    const local = { x: (matrix.d * (x - matrix.e) - matrix.c * (y - matrix.f)) / determinant,
      y: (-matrix.b * (x - matrix.e) + matrix.a * (y - matrix.f)) / determinant };
    const painted = (Math.abs(local.x) <= 1 && local.y >= 0 && local.y <= 100)
      || (Math.abs(local.y - 100) <= 1 && local.x >= 0 && local.x <= 200);
    return painted ? path : page.document.body;
  };
  return { link, path };
}

test('bent SVG link is clicked once on its actual painted geometry instead of empty bounding-box center', async () => {
  const page = new Page(); const { link, path } = bentSvgLink(page);
  assert.equal(page.document.elementFromPoint(200, 150), page.document.body);
  const snapshot = await page.observe(), element = snapshot.ui.elements.find(item => item.tid === link.getAttribute('data-tid'));
  const result = await page.act({ verb: 'click', ref: element.ref }, snapshot);
  assert.equal(result.status, 'SUCCEEDED'); assert.deepEqual(page.clickedPoints, [{ x: 150, y: 200, clickCount: 1 }]);
  assert.equal(page.document.activeElement, path);
  assert.ok(result.trace.some(event => event.event === 'ui_link_hit_point' && event.source === 'svg_geometry' && event.candidates_checked === 2));
});

test('SVG path points use their actual screen transform and already-valid center remains the first choice', async () => {
  const page = new Page();
  const { link, path } = bentSvgLink(page, { matrix: { a: 0, b: 2, c: -2, d: 0, e: 500, f: 100 }, box: { x: 300, y: 100, width: 200, height: 400 } });
  let snapshot = await page.observe(), element = snapshot.ui.elements.find(item => item.tid === link.getAttribute('data-tid'));
  const transformed = await page.act({ verb: 'click', ref: element.ref }, snapshot);
  assert.equal(transformed.status, 'SUCCEEDED'); assert.deepEqual(page.clickedPoints, [{ x: 300, y: 200, clickCount: 1 }]);
  page.document.elementFromPoint = () => path;
  path.getTotalLength = () => { throw new Error('No path sampling needed for a valid center'); };
  snapshot = await page.observe(); element = snapshot.ui.elements.find(item => item.tid === link.getAttribute('data-tid'));
  const centered = await page.act({ verb: 'click', ref: element.ref }, snapshot);
  assert.equal(centered.status, 'SUCCEEDED'); assert.deepEqual(page.clickedPoints.at(-1), { x: 400, y: 300, clickCount: 1 });
  assert.ok(centered.trace.some(event => event.event === 'ui_link_hit_point' && event.source === 'box_center' && event.candidates_checked === 1));
});

test('malformed SVG geometry and an actually covered link never become blind click retries', async () => {
  for (const failure of ['length', 'point', 'matrix', 'throw', 'covered', 'no_painted_point']) {
    const page = new Page(); const { link, path } = bentSvgLink(page);
    if (failure === 'length') path.getTotalLength = () => NaN;
    if (failure === 'point') path.getPointAtLength = () => ({ x: Infinity, y: 100 });
    if (failure === 'matrix') path.getScreenCTM = () => null;
    if (failure === 'throw') path.getPointAtLength = () => { throw new Error('Detached geometry'); };
    if (failure === 'covered') { const overlay = page.add('div', null, 'Overlay', { ...link.box }); page.document.elementFromPoint = () => overlay; }
    if (failure === 'no_painted_point') page.document.elementFromPoint = () => page.document.body;
    const snapshot = await page.observe(), element = snapshot.ui.elements.find(item => item.tid === link.getAttribute('data-tid'));
    const result = await page.act({ verb: 'click', ref: element.ref }, snapshot);
    assert.equal(result.status, 'NOT_APPLIED', failure); assert.equal(result.error.code, 'UI_REFERENCE_OBSCURED', failure);
    assert.equal(result.effect_possible, false, failure); assert.deepEqual(page.clickedPoints, [], failure);
  }
});

test('only exact graph-link identities admit painted zero-height SVG strokes', async () => {
  const page = new Page();
  const link = page.add('g', 'MF;TF-1;Graph;Источник|Output_Data-0|Приёмник|Input_Data-0', '', { x: 100, y: 100, width: 200, height: 0 });
  const stroke = page.add('path', null, '', { ...link.box }, link);
  page.document.elementFromPoint = (x, y) => x >= 100 && x <= 300 && Math.abs(y - 100) <= 1 ? stroke : page.document.body;
  page.add('button', 'Actions;btnEmpty', '', { ...link.box });
  page.add('g', link.getAttribute('data-tid') + ';SourceBend', '', { ...link.box });
  const snapshot = await page.observe(), element = snapshot.ui.elements.find(item => item.tid === link.getAttribute('data-tid'));
  assert.ok(element); assert.ok(!snapshot.ui.elements.some(item => item.tid === 'Actions;btnEmpty' || item.tid?.endsWith(';SourceBend')));
  const result = await page.act({ verb: 'click', ref: element.ref }, snapshot);
  assert.equal(result.status, 'SUCCEEDED'); assert.deepEqual(page.clickedPoints, [{ x: 200, y: 100, clickCount: 1 }]);
  link.style.visibility = 'hidden';
  const hidden = await page.observe(); assert.ok(!hidden.ui.elements.some(item => item.ref === element.ref));
});

test('an uncertain checked-point click releases the mouse and does not claim a completed gesture', async () => {
  const page = new Page(); page.failClick = true;
  const button = page.add('button', 'Controls;btnExecute', 'Выполнить');
  const snapshot = await page.observe(), element = snapshot.ui.elements.find(item => item.tid === button.getAttribute('data-tid'));
  const result = await page.act({ verb: 'click', ref: element.ref }, snapshot);
  assert.equal(result.status, 'AMBIGUOUS'); assert.equal(result.cleanup_complete, true);
  assert.equal(page.mouseHeld, false); assert.equal(page.events.filter(event => event === 'mouse_up').length, 1);
  assert.equal(result.output.gesture_applied, undefined);
});

test('UI actions reject changed context, masks, new dialogs, hidden and covered controls before mutation', async () => {
  for (const change of ['origin', 'build', 'workflow', 'mask', 'dialog', 'hidden', 'covered']) {
    const page = new Page(), button = page.add('button', 'Actions;btnRun', 'Выполнить');
    const snapshot = await page.observe(), ref = snapshot.ui.elements.find(element => element.tid === 'Actions;btnRun').ref;
    if (change === 'origin') page.location.origin = 'https://other.test';
    if (change === 'build') page.app.Version = 'different';
    if (change === 'workflow') page.tab.attrs['data-tid'] = 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-2';
    if (change === 'mask') page.add('div', null, 'Ожидание').attrs.class = 'bg-mask-message';
    if (change === 'dialog') page.add('div', null, 'Предупреждение').attrs.role = 'dialog';
    if (change === 'hidden') button.style.display = 'none';
    if (change === 'covered') page.add('div', null, 'Overlay', { ...button.box });
    const outcome = await page.act({ verb: 'click', ref }, snapshot);
    assert.equal(outcome.status, 'NOT_APPLIED', change); assert.deepEqual(page.events, [], change);
  }
});

test('drag emits actual bounded mouse gestures and releases the mouse after a failure', async () => {
  for (const failure of [false, true]) {
    const page = new Page(); page.failDrag = failure;
    page.add('div', 'MF;TF-1;Graph;Источник;Output_Data-0', '', { x: 100, y: 100, width: 10, height: 10 });
    page.add('div', 'MF;TF-1;Graph;Приёмник;Input_Data-2', '', { x: 300, y: 100, width: 10, height: 10 });
    const snapshot = await page.observe(), ports = snapshot.ui.elements.filter(element => element.kind === 'port');
    const outcome = await page.act({ verb: 'drag', source_ref: ports[0].ref, target_ref: ports[1].ref }, snapshot);
    assert.equal(outcome.status, failure ? 'AMBIGUOUS' : 'SUCCEEDED'); assert.equal(outcome.cleanup_complete, true);
    assert.equal(page.mouseHeld, false); assert.equal(page.events.filter(event => event === 'mouse_up').length, 1);
    assert.ok(outcome.trace.some(event => event.event === 'cleanup_completed' && event.resource === 'mouse'));
    assert.ok(!JSON.stringify(outcome).includes('thismustnotleak'));
  }
});

test('unconfirmed mouse release is explicitly recorded and never reported as completed cleanup', async () => {
  const page = new Page(); page.failDrag = true; page.failRelease = true;
  page.add('div', 'MF;TF-1;Graph;A;Output_Data-0', '', { x: 100, y: 100, width: 10, height: 10 });
  page.add('div', 'MF;TF-1;Graph;B;Input_Data-0', '', { x: 300, y: 100, width: 10, height: 10 });
  const snapshot = await page.observe(), ports = snapshot.ui.elements.filter(element => element.kind === 'port');
  const outcome = await page.act({ verb: 'drag', source_ref: ports[0].ref, target_ref: ports[1].ref }, snapshot);
  assert.equal(outcome.status, 'AMBIGUOUS'); assert.equal(outcome.cleanup_complete, false); assert.equal(outcome.error.code, 'UI_CLEANUP_FAILED');
});

test('failure output observes the graph after finally mouse-up, including effects caused by release', async () => {
  const page = new Page(); page.failDrag = true;
  page.add('div', 'MF;TF-1;Graph;A;Output_Data-0', '', { x: 100, y: 100, width: 10, height: 10 });
  page.add('div', 'MF;TF-1;Graph;B;Input_Data-0', '', { x: 300, y: 100, width: 10, height: 10 });
  const originalUp = page.mouse.up;
  page.mouse.up = async () => { await originalUp(); page.add('span', 'MF;TF-1;Graph;Последствие;Label;Label', 'Последствие'); };
  const snapshot = await page.observe(), ports = snapshot.ui.elements.filter(element => element.kind === 'port');
  const outcome = await page.act({ verb: 'drag', source_ref: ports[0].ref, target_ref: ports[1].ref }, snapshot);
  assert.equal(outcome.status, 'AMBIGUOUS'); assert.equal(outcome.cleanup_complete, true);
  assert.deepEqual(outcome.output.nodes.map(node => node.node_ref.node_label), ['Последствие']);
  assert.equal(outcome.output.verification_required, true);
});

for(const renderLabel of [true,false])test('graph observation lists a manually added native node with '+(renderLabel?'a visible':'a hidden')+' caption',async()=>{
 const {page,tid:source,node:sourceNode,port:sourcePort,model}=scriptGraphFixture('First','bg-vendor-icon-calcdata');
 sourceNode.FGuid='42e7502e-9fbb-4bff-8188-2e907fed167c';
 const before=await page.observe();
 assert.deepEqual(before.nodes.map(n=>n.node_ref.node_label),['First']);
 const tid='MF;TF-1;Graph;Manual_Node',link=source+'|Output_Data-0|Manual_Node|Input_Data-0';
 const box={x:620,y:300,width:90,height:55},body=page.add('g',tid,'',box);
 const label=page.add('g',tid+';Label;Label','Manual Node');
 if(!renderLabel)label.attrs.hidden='';
 const {byTid}=page.graphModels.get(body.parentElement),node=byTid.get(tid);
 node.FGuid='f4e7502e-9fbb-4bff-8188-2e907fed167c';
 node.FIconCls='bg-vendor-icon-calcdata';
 node.FLabel.FRawValue='Manual Node';
 node.FCell.geometry={x:box.x,y:box.y};
 const linkShape=page.add('g',link);
 model.FDiagram.FLinks.FCollection.at(-1).FSourcePort=sourcePort;
 if(!renderLabel)linkShape.attrs.hidden='';
 const snapshot=await page.observe();
 const observed=snapshot.nodes.find(n=>n.node_id===node.FGuid);
 assert.ok(observed,'native node missing from the model-facing inventory');
 assert.equal(observed.node_ref.node_label,'Manual_Node');
 assert.equal(observed.label_text,'Manual Node');
 assert.equal(observed.type,'transform.calculator');
 assert.deepEqual(observed.bounding_box,box);
 assert.ok(snapshot.links.includes(link));
});

test('model graph inventory reports a native node without a renderer or action refs',async()=>{
 const {page,body,model,node:rendered}=scriptGraphFixture('Calc_1','bg-vendor-icon-calcdata');
 rendered.FGuid='f4e7502e-9fbb-4bff-8188-2e907fed167c';
 rendered.FLabel.FRawValue='Calc_1';
 const diagram=model.FDiagram;
 Object.assign(diagram.FmxGraph.view,{scale:2,translate:{x:5,y:10}});
 const node={FGuid:'42e7502e-9fbb-4bff-8188-2e907fed167c',FIconCls:'bg-vendor-icon-calcdata',
  FCell:{geometry:{x:500,y:60,width:50,height:30}},FPorts:[]};
 node.FLabel={parent:node,FCell:{parent:node.FCell},FRawValue:'Calc 1'};
 diagram.FNodes.FCollection.push(node);
 const snapshot=await page.observe(),observed=snapshot.nodes.find(n=>n.node_id===node.FGuid);
 assert.equal(snapshot.nodes.find(n=>n.node_id===rendered.FGuid).node_ref.node_label,'Calc_1');
 assert.equal(observed.node_ref.node_label,undefined);
 assert.equal(observed.label_text,'Calc 1');
 assert.equal(observed.type,'transform.calculator');
 assert.deepEqual(observed.bounding_box,{x:1010,y:190,width:100,height:60});
 assert.deepEqual(observed.ports,[]);
 assert.ok(!snapshot.ui.elements.some(e=>e.signature?.native_graph?.node_id===node.FGuid));
 assert.equal(body.parentElement,diagram.FmxGraph.container);
});

test('native Calculator graph captions containing code names remain clickable', async () => {
  for (const label of ['Калькулятор_JavaScript', 'JavaScript', 'Калькулятор_python', 'Калькулятор_script', 'Калькулятор_codeeditor']) {
    const {page,tid} = scriptGraphFixture(label, 'bg-vendor-icon-calcdata');
    page.context.innerWidth = 1000; page.context.innerHeight = 800;
    for (const suffix of ['', ';Label;Label']) {
      const snapshot = await page.observe(), target = snapshot.ui.elements.find(e => e.tid === tid + suffix);
      assert.equal(target.signature.native_graph.status, 'non_script');
      assert.equal(target.interaction.state, 'point_observed');
      assert.ok(target.allowed_actions.includes('click'), label + suffix);
      assert.equal((await page.act({verb:'click',ref:target.ref}, snapshot)).status, 'SUCCEEDED');
    }
  }
});

test('graph caption exemption retains native script, editor and control identity guards', async () => {
  for (const mode of ['script', 'unconfirmed', 'name', 'id', 'monaco-editor', 'CodeMirror', 'ace_editor']) {
    const {page,tid,body,node,states} = scriptGraphFixture('Калькулятор_JavaScript', 'bg-vendor-icon-calcdata');
    if (mode === 'script') node.FIconCls = 'bg-vendor-icon-javascript';
    if (mode === 'unconfirmed') states.delete(node.FCell);
    if (['name', 'id'].includes(mode)) body.attrs[mode] = 'javascript-editor';
    if (['monaco-editor', 'CodeMirror', 'ace_editor'].includes(mode)) body.attrs.class = mode;
    const snapshot = await page.observe(), target = snapshot.ui.elements.find(e => e.tid === tid);
    assert.deepEqual(target.allowed_actions, [], mode);
  }
  const page = new Page(), editor = page.add('textarea', 'JavaScript;CodeEditor');
  editor.value = 'return 1;';
  const snapshot = await page.observe();
  assert.deepEqual(snapshot.ui.elements.find(e => e.tid === 'JavaScript;CodeEditor').allowed_actions, []);
});

test('navigation links, URL/file/password fields and code editors are not actionable and model selectors are rejected', async () => {
  const page = new Page();
  const anchor = page.add('a', null, 'External'); anchor.attrs.href = 'https://external.test';
  page.add('button', 'Link;btnOpen', 'Открыть', undefined, anchor);
  for (const type of ['url', 'file', 'password']) { const input = page.add('input', `Field-${type}`); input.attrs.type = type; }
  const code = page.add('textarea', 'Editor;python'); code.value = 'not executed';
  const snapshot = await page.observe();
  for (const element of snapshot.ui.elements.filter(element => /Link;|Field-|python/.test(element.tid ?? ''))) assert.deepEqual(element.allowed_actions, []);
  assert.throws(() => validateUiAction({ verb: 'click', ref: 'ui-1', selector: 'body' }), /fields/);
  assert.throws(() => validateUiAction({ verb: 'press', ref: 'ui-1', key: 'ControlOrMeta+V' }), /Unsupported UI key/);
  assert.throws(() => validateUiAction({ verb: 'fill', ref: 'ui-1', text: 'x'.repeat(2049) }), /2048/);
  assert.throws(() => validateUiAction({ verb: 'click', ref: '[data-tid="foo"]' }), /opaque/);
  assert.throws(() => validateUiAction({ verb: 'click', ref: 'ui-missing' }, snapshot), /absent/);
});

test('palette spans provide observed references for enumeration without raw selectors', async () => {
  const page = new Page();
  const expander = page.add('span', 'MF;TF-1;ModelForm;colVendors_Компоненты>Импорт;TreeExpander', '', { x: 30, y: 50, width: 20, height: 20 });
  page.add('span', 'MF;TF-1;ModelForm;colVendors_Компоненты>Импорт>Текстовый_файл;TreeText', 'Текстовый файл');
  const snapshot = await page.observe();
  const target = snapshot.ui.elements.find(item => item.tid === expander.getAttribute('data-tid'));
  assert.ok(target?.allowed_actions.includes('click'));
  assert.ok(snapshot.ui.elements.some(item => item.label === 'Текстовый файл'));
  assert.equal((await page.act({ verb: 'click', ref: target.ref }, snapshot)).status, 'SUCCEEDED');
  expander.remove();
  assert.equal((await page.act({ verb: 'click', ref: target.ref }, snapshot)).status, 'NOT_APPLIED');
});

test('right click uses the checked ref and releases the right button after a lost reply', async () => {
  for (const failure of [false, true]) {
    const page = new Page();
    page.add('button', 'Node;btnMenu', 'Menu');
    const snapshot = await page.observe();
    const target = snapshot.ui.elements.find(e => e.tid === 'Node;btnMenu');
    validateUiAction({verb:'right_click',ref:target.ref},snapshot);
    page.failClick = failure;
    const outcome = await page.act({verb:'right_click',ref:target.ref},snapshot);
    assert.equal(page.clickedButton,'right');
    assert.equal(page.clickedPoints.length,1);
    assert.equal(outcome.status,failure ? 'AMBIGUOUS' : 'SUCCEEDED');
    assert.equal(outcome.cleanup_complete,true);
    if (failure) assert.equal(page.releasedButton,'right');
    else assert.ok(outcome.trace.some(e=>e.event==='ui_gesture_applied' && e.verb==='right_click'));
  }
  assert.throws(()=>validateUiAction({verb:'right_click',ref:'ui-one',x:100}), /fields/);
});

test('initial region discovery avoids a large document and only admits later detailed reads', async () => {
  const page=new Page({ clock: fixtureClock().Date });
  const form=page.add('div','Form;Main','',{x:30,y:100,width:300,height:100});form.attrs.role='form';form.attrs['aria-label']='Import settings';
  page.add('input','Form;edtInside','',{x:35,y:110,width:100,height:25},form);
  const background=page.add('div','Background');
  for(let i=0;i<6500;i++) page.add('div',null,'',{x:600,y:500,width:1,height:1},background);
  let visits=0;const original=page.document.createTreeWalker.bind(page.document);
  page.document.createTreeWalker=(node,kind)=>{visits++;return original(node,kind);};
  const discovered=await page.execute({mode:'observe',discover_roots:true});
  assert.equal(discovered.status,'SUCCEEDED');assert.equal(visits,0);
  assert.equal(discovered.output.observation_kind,'roots');
  const root=discovered.output.ui.elements.find(e=>e.tid==='Form;Main');
  assert.ok(root);assert.deepEqual(root.allowed_actions,[]);
  assert.equal(discovered.output.ui.truncated.masks,true);
  assert.throws(()=>validateUiAction({verb:'click',ref:root.ref},discovered.output),/does not support/);
  const detail=await page.execute({mode:'observe',root_ref:root.ref});
  assert.equal(detail.status,'SUCCEEDED');assert.ok(detail.output.ui.elements.some(e=>e.tid==='Form;edtInside'));
});

test('global toolbar is discoverable and readable above a large workspace', async () => {
  const page=new Page({ clock: fixtureClock().Date });
  const toolbar=page.add('div','MF;cntMain;tlbMainToolbar');
  page.add('button','MF;cntMain;tlbMainToolbar;btnFilestorage','Файлы',undefined,toolbar);
  for(let i=0;i<6500;i++) page.add('div',null,'background');
  let visits=0;const walker=page.document.createTreeWalker.bind(page.document);
  page.document.createTreeWalker=(root,kind)=>{if(kind===1)visits++;return walker(root,kind);};
  const discovery=await page.execute({mode:'observe',discover_roots:true});
  assert.equal(discovery.status,'SUCCEEDED');assert.equal(visits,0);
  const root=discovery.output.ui.elements.find(e=>e.tid==='MF;cntMain;tlbMainToolbar');
  assert.ok(root);assert.deepEqual(root.allowed_actions,[]);
  const detail=await page.execute({mode:'observe',root_ref:root.ref});
  assert.equal(detail.status,'SUCCEEDED');assert.equal(visits,1);
  const button=detail.output.ui.elements.find(e=>e.tid.endsWith(';btnFilestorage'));
  assert.ok(button.ref.startsWith('ui-'));assert.ok(button.allowed_actions.includes('click'));
  assert.ok(detail.output.scan.detail_elements<10);
});

test('package menu remains discoverable above a large workflow', async () => {
  const page=new Page({ clock: fixtureClock().Date });
  const menu=page.add('div','MF;MainMenuForm');
  page.add('button','MF;MainMenuForm;btnClosePackage','Закрыть пакет',undefined,menu);
  for(let i=0;i<6500;i++) page.add('div',null,'background');
  const discovery=await page.execute({mode:'observe',discover_roots:true});
  assert.equal(discovery.status,'SUCCEEDED');
  const root=discovery.output.ui.elements.find(e=>e.tid==='MF;MainMenuForm');
  assert.ok(root);assert.deepEqual(root.allowed_actions,[]);
  const detail=await page.execute({mode:'observe',root_ref:root.ref});
  assert.equal(detail.status,'SUCCEEDED');
  const close=detail.output.ui.elements.find(e=>e.tid==='MF;MainMenuForm;btnClosePackage');
  assert.ok(close.allowed_actions.includes('click'));
});

test('selected root traverses only its small subtree while a large background and global blocker remain outside', async () => {
  const page=new Page({ clock: fixtureClock().Date }),root=page.add('div','Form;btnSection','Section',{x:30,y:100,width:300,height:100});
  page.add('input','Form;edtInside','',{x:35,y:110,width:100,height:25},root);
  const initial=await page.observe(),ref=initial.ui.elements.find(e=>e.tid==='Form;btnSection').ref;
  const large=page.add('div','Background');
  for(let i=0;i<6500;i++) page.add('div',null,'',{x:600,y:500,width:1,height:1},large);
  assert.equal((await page.execute({mode:'observe'})).error.code,'UI_SCAN_LIMIT');
  let elementVisits=0;const original=page.document.createTreeWalker.bind(page.document);
  page.document.createTreeWalker=(node,kind)=>{
    const walker=original(node,kind);
    return {nextNode:()=>{const value=walker.nextNode();if(kind===1 && value) elementVisits++;return value;}};
  };
  const narrow=await page.execute({mode:'observe',root_ref:ref});
  assert.equal(narrow.status,'SUCCEEDED');assert.equal(elementVisits,1);
  assert.equal(narrow.output.scan.detail_elements,2);
  assert.equal(narrow.output.observation_root.global_scan,false);
  assert.equal(narrow.output.authenticated,true);assert.deepEqual(narrow.output.workflow_ref,initial.workflow_ref);
  assert.equal(narrow.output.ui.truncated.nodes,true);
  const mask=page.add('div',null,'Busy',{x:0,y:0,width:1000,height:800},large);mask.attrs.class='bg-mask-message';
  const blocked=await page.execute({mode:'observe',root_ref:ref});
  assert.equal(blocked.output.ui.masks.length,1);
  const target=blocked.output.ui.elements.find(e=>e.tid==='Form;edtInside');
  assert.equal((await page.act({verb:'fill',ref:target.ref,text:'x'},blocked.output)).error.code,'UI_MASKED');
  mask.remove();
  page.add('input','Form;edtInside','',{x:650,y:550,width:100,height:25},large);
  const duplicate=await page.execute({mode:'observe',root_ref:ref});
  const ambiguous=duplicate.output.ui.elements.find(e=>e.tid==='Form;edtInside');
  const denied=await page.act({verb:'fill',ref:ambiguous.ref,text:'x'},duplicate.output);
  assert.equal(denied.error.code,'UI_REFERENCE_STALE');
  assert.equal(denied.effect_possible,false);
});

test('root detail preserves global masks and rejects a detached root', async () => {
  const page=new Page(),root=page.add('div','Form;btnSection','Section',{x:30,y:100,width:300,height:100});
  const inside=page.add('input','Form;edtInside','',{x:35,y:110,width:100,height:25},root);
  page.add('input','Other;edtOutside','',{x:400,y:110,width:100,height:25});
  const initial=await page.observe(),ref=initial.ui.elements.find(e=>e.tid==='Form;btnSection').ref;
  const result=await page.execute({mode:'observe',root_ref:ref});
  assert.equal(result.status,'SUCCEEDED');
  assert.equal(result.output.authenticated,true);assert.deepEqual(result.output.workflow_ref,initial.workflow_ref);
  assert.equal(result.output.observation_root.ref,ref);
  assert.ok(result.output.ui.elements.some(e=>e.tid==='Form;edtInside'));
  assert.ok(!result.output.ui.elements.some(e=>e.tid==='Other;edtOutside'));
  assert.equal(result.output.ui.truncated.elements,true);
  const mask=page.add('div',null,'Busy',{x:0,y:0,width:1000,height:800});mask.attrs.class='bg-mask-message';
  const blocked=await page.execute({mode:'observe',root_ref:ref});
  assert.equal(blocked.output.ui.masks.length,1);
  const target=blocked.output.ui.elements.find(e=>e.tid===inside.getAttribute('data-tid'));
  assert.equal((await page.act({verb:'fill',ref:target.ref,text:'x'},blocked.output)).error.code,'UI_MASKED');
  root.remove();
  assert.equal((await page.execute({mode:'observe',root_ref:ref})).error.code,'UI_ROOT_STALE');
});

test('field observation labels bounded prefixes and never admits a gesture against an unseen suffix', async () => {
  const page=new Page();const field=page.add('textarea','Form;edtLong');
  field.value='x'.repeat(2048);
  const initial=await page.observe();const target=initial.ui.elements.find(e=>e.tid==='Form;edtLong');
  assert.equal(target.value_truncated,false);assert.equal(target.value_length_utf16,2048);
  assert.ok(target.allowed_actions.includes('fill'));
  field.value+='hidden suffix';
  const snapshot=await page.observe(),long=snapshot.ui.elements.find(e=>e.tid==='Form;edtLong');
  assert.equal(long.value.length,2048);assert.equal(long.value_truncated,true);
  assert.equal(long.value_length_utf16,2061);assert.deepEqual(long.allowed_actions,[]);
  assert.ok(!JSON.stringify(snapshot).includes('hidden suffix'));
  assert.equal((await page.act({verb:'fill',ref:target.ref,text:'replacement'},initial)).status,'NOT_APPLIED');
  assert.deepEqual(page.clickedPoints,[]);assert.equal(field.value.length,2061);
});

test('DOM epoch rejects ABA before any gesture and consumes pending mutation records', async () => {
  const page = new Page(); page.add('button','Safe;btnAction','Action');
  const before = await page.observe();
  const target = before.ui.elements.find(e=>e.tid==='Safe;btnAction');
  // The DOM has returned to A, but the browser queued the A→B and B→A records.
  page.mutationObserver.pending.push({},{});
  const outcome=await page.act({verb:'click',ref:target.ref},before);
  assert.equal(outcome.status,'NOT_APPLIED');assert.equal(outcome.error.code,'UI_EPOCH_CHANGED');
  assert.equal(outcome.effect_possible,false);assert.deepEqual(page.clickedPoints,[]);
  assert.equal(page.mutationObserver.pending.length,0);
  const fresh=await page.observe();assert.equal(fresh.dom_epoch.revision,2);
  assert.equal((await page.act({verb:'click',ref:target.ref},fresh)).status,'SUCCEEDED');
  page.mutationObserver.callback([{}]);
  assert.equal((await page.observe()).dom_epoch.revision,3);
});

test('context menu wrapper keeps its E2E identity alongside the anonymous ARIA child', async () => {
  const page = new Page();
  const wrapper = page.add('div','mn;mniSetupNode','',{x:30,y:100,width:200,height:25});
  const inner = page.add('a',null,'Настроить узел...',wrapper.box,wrapper);
  inner.attrs.role = 'menuitem';
  const snapshot = await page.observe();
  const target = snapshot.ui.elements.find(e=>e.tid==='mn;mniSetupNode');
  assert.ok(target?.allowed_actions.includes('click'));
  assert.equal(snapshot.ui.elements[0].tid,'mn;mniSetupNode');
  assert.equal((await page.act({verb:'click',ref:target.ref},snapshot)).status,'SUCCEEDED');
  wrapper.remove();
  assert.equal((await page.act({verb:'click',ref:target.ref},snapshot)).status,'NOT_APPLIED');
});

test('Union detached automatic menu is discoverable and its exact wrapper can be clicked',async()=>{
 const page=new Page(),menu=page.add('div','mnUnionGrid','',{x:30,y:100,width:220,height:60});
 const wrapper=page.add('div','mnUnionGrid;mniLinksAuto','',{x:30,y:100,width:220,height:25},menu);
 const inner=page.add('a',null,'Автоматически связать все поля',wrapper.box,wrapper);inner.attrs.role='menuitem';
 const roots=await page.execute({mode:'observe',discover_roots:true}),root=roots.output.ui.elements.find(e=>e.tid==='mnUnionGrid');
 assert.ok(root?.ref,'detached menu root must be discoverable');
 const detail=await page.execute({mode:'observe',root_ref:root.ref});
 const target=detail.output.ui.elements.find(e=>e.tid==='mnUnionGrid;mniLinksAuto');assert.ok(target?.allowed_actions.includes('click'));
 assert.equal((await page.act({verb:'click',ref:target.ref},detail.output)).status,'SUCCEEDED');
});

test('node settings affordance without button role is observable and guarded', async () => {
  const page = new Page();
  const settings = page.add('g', 'MF;TF-1;Graph;Текстовый_файл;Setting', '', {x:30,y:50,width:20,height:20});
  page.add('g', 'MF;TF-1;Graph;Текстовый_файл;UnknownDecoration', '');
  const snapshot = await page.observe();
  const target = snapshot.ui.elements.find(item => item.tid === settings.getAttribute('data-tid'));
  assert.ok(target?.allowed_actions.includes('click'));
  assert.ok(!snapshot.ui.elements.some(item => item.tid?.endsWith(';UnknownDecoration')));
  assert.equal((await page.act({verb:'click',ref:target.ref},snapshot)).status,'SUCCEEDED');
  settings.remove();
  assert.equal((await page.act({verb:'click',ref:target.ref},snapshot)).status,'NOT_APPLIED');
});

test('oversized DOM stops observation and rejects a gesture before input without an empty graph claim', async () => {
  const page=new Page();page.add('button','Safe;btnAction','Action');
  const snapshot=await page.observe();
  assert.equal(snapshot.scan.complete,true);
  const ref=snapshot.ui.elements.find(item=>item.tid==='Safe;btnAction').ref;
  let visits=0;
  const original=page.document.createTreeWalker.bind(page.document);
  page.document.createTreeWalker=(root,kind)=>kind===1 ? {nextNode:()=>{visits++;return page.document.body;}} : original(root,kind);
  const observed=await page.execute({mode:'observe'});
  assert.equal(observed.error.code,'UI_SCAN_LIMIT');assert.equal(visits,6001);
  assert.equal(observed.output.scan.complete,false);assert.equal(observed.output.nodes,undefined);
  assert.equal(observed.output.ui,undefined);
  const acted=await page.act({verb:'click',ref},snapshot);
  assert.equal(acted.status,'NOT_APPLIED');assert.equal(acted.effect_possible,false);
  assert.equal(acted.error.code,'UI_SCAN_LIMIT');assert.deepEqual(page.events,[]);
});

for (const [scope, kind] of [['full DOM', 'traversal'], ['selected root', 'elements']]) {
  test('scan limit receipt reports collect for an oversized '+scope, async () => {
    const page=new Page(),root=page.add('button','Form;btnSection','Section');
    const initial=await page.observe(),ref=initial.ui.elements.find(e=>e.tid==='Form;btnSection').ref;
    for(let i=0;i<6001;i++)page.add('span',null,'',undefined,root);
    const result=await page.execute({mode:'observe',root_ref:scope==='selected root'?ref:undefined});
    assert.equal(result.error.code,'UI_SCAN_LIMIT');
    assert.ok(result.error.message.includes('limit: '+kind+', stage: collect'),result.error.message);
  });
}

test('scroll clamps to its observed owner, rejects old state and does not scroll its parent', async () => {
  const page=new Page();page.waitForTimeout=async ms=>{page.clock.advance(ms);};
  page.context.innerWidth=1000;page.context.innerHeight=800;
  const outer=page.add('div','Outer','',{x:10,y:60,width:500,height:500});
  const inner=page.add('div','Inner','',{x:20,y:80,width:300,height:300},outer);
  for (const [el,height] of [[outer,2000],[inner,1000]]) Object.assign(el,{scrollTop:0,scrollHeight:height,clientHeight:300,style:{overflowY:'auto'}});
  page.add('button','Inner;btnRow','Row',undefined,inner);
  const initial=await page.observe(),target=initial.ui.elements.find(e=>e.tid==='Inner;btnRow');
  assert.ok(target.allowed_actions.includes('scroll'));
  const result=await page.act({verb:'scroll',ref:target.ref,delta_y:1000},initial);
  assert.equal(result.status,'SUCCEEDED');assert.equal(inner.scrollTop,700);assert.equal(outer.scrollTop,0);
  assert.ok(result.trace.some(e=>e.event==='ui_scroll_applied' && e.from===0 && e.to===700));
  const stale=await page.act({verb:'click',ref:target.ref},initial);
  assert.equal(stale.status,'NOT_APPLIED');assert.equal(stale.error.code,'UI_REFERENCE_STALE');
  const boundary=await page.act({verb:'scroll',ref:target.ref,delta_y:100},result.output);
  assert.equal(boundary.status,'NOT_APPLIED');assert.equal(boundary.effect_possible,false);assert.equal(outer.scrollTop,0);
  for (const delta of [0,1001,-1001,1.5,'100']) assert.throws(()=>validateUiAction({verb:'scroll',ref:target.ref,delta_y:delta}),/delta_y/);
});

test('virtualized row replacement after scrolling issues a new incarnation', async () => {
  const page=new Page(),owner=page.add('div','Rows','',{x:20,y:80,width:300,height:300});
  page.context.innerWidth=1000;page.context.innerHeight=800;
  Object.assign(owner,{scrollTop:0,scrollHeight:1000,clientHeight:300,style:{overflowY:'auto'}});
  const row=page.add('button','Rows;btnItem','Old row',undefined,owner);
  const snapshot=await page.observe(),ref=snapshot.ui.elements.find(e=>e.tid==='Rows;btnItem').ref;
  page.waitForTimeout=async ms=>{page.clock.advance(ms);row.remove();page.add('button','Rows;btnItem','New row',undefined,owner);};
  const result=await page.act({verb:'scroll',ref,delta_y:200},snapshot);
  assert.equal(result.status,'SUCCEEDED');
  const next=result.output.ui.elements.find(e=>e.tid==='Rows;btnItem');
  assert.notEqual(next.ref,ref);assert.equal(next.label,'New row');
  assert.equal((await page.act({verb:'click',ref},snapshot)).status,'NOT_APPLIED');
});

test('observation distinguishes rendered offscreen and covered targets from reachable targets',async()=>{
  const page=new Page();page.context.innerWidth=1000;page.context.innerHeight=800;
  page.add('button','Hit;btnVisible','Visible',{x:30,y:100,width:100,height:25});
  page.add('button','Hit;btnOffscreen','Offscreen',{x:30,y:1200,width:100,height:25});
  page.add('button','Hit;btnCovered','Covered',{x:300,y:100,width:100,height:25});
  page.add('div','Overlay','',{x:295,y:95,width:110,height:35});
  const s=await page.observe();
  const state=tid=>s.ui.elements.find(e=>e.tid===tid).interaction.state;
  assert.equal(state('Hit;btnVisible'),'point_observed');
  assert.equal(state('Hit;btnOffscreen'),'outside_viewport');
  assert.equal(state('Hit;btnCovered'),'point_not_observed');
});

test('set_checked reads back native state and does not toggle an already satisfied request',async()=>{
  const page=new Page();page.waitForTimeout=async ms=>{page.clock.advance(ms);};
  const input=page.add('input','Wizard;Flag');input.attrs.type='checkbox';input.checked=false;
  const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);input.checked=!input.checked;};
  const before=await page.observe(),ref=before.ui.elements.find(e=>e.tid==='Wizard;Flag').ref;
  const first=await page.act({verb:'set_checked',ref,checked:true},before);
  assert.equal(first.status,'SUCCEEDED');assert.equal(input.checked,true);
  assert.ok(first.trace.some(t=>t.event==='ui_state_verified' && t.checked===true));
  const count=page.events.length;
  const again=await page.act({verb:'set_checked',ref,checked:true},first.output);
  assert.equal(again.status,'SUCCEEDED');assert.equal(again.effect_possible,false);
  assert.equal(again.output.gesture_applied,false);assert.equal(page.events.length,count);
  assert.ok(!again.trace.some(t=>t.event==='ui_gesture_applied'));
  assert.throws(()=>validateUiAction({verb:'set_checked',ref,checked:'true'}),/boolean/);
});

test('unconfirmed checkbox change stays ambiguous instead of blindly retrying a toggle',async()=>{
  const page=new Page();page.waitForTimeout=async ms=>{page.clock.advance(ms);};
  const input=page.add('input','Wizard;Flag');input.attrs.type='checkbox';input.checked=false;
  const s=await page.observe(),ref=s.ui.elements.find(e=>e.tid==='Wizard;Flag').ref;
  const r=await page.act({verb:'set_checked',ref,checked:true},s);
  assert.equal(r.status,'AMBIGUOUS');assert.equal(r.error.code,'UI_STATE_NOT_CONFIRMED');
  assert.equal(page.events.filter(e=>e==='click').length,1);
});

test('Loginom Ext DisplayEl state is read from its exact checked owner and radio cannot be unchecked',async()=>{
  const page=new Page();page.waitForTimeout=async ms=>{page.clock.advance(ms);};
  const owner=page.add('div','Wizard;Option','',{x:20,y:90,width:150,height:50});
  const display=page.add('span','Wizard;Option;DisplayEl','',{x:30,y:100,width:20,height:20},owner);
  display.attrs.class='x-form-radio';display.classList.contains=name=>display.attrs.class.split(' ').includes(name);
  owner.classList.contains=name=>(owner.attrs.class??'').split(' ').includes(name);
  const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);owner.attrs.class='x-form-cb-checked';};
  const s=await page.observe(),target=s.ui.elements.find(e=>e.tid==='Wizard;Option;DisplayEl');
  assert.equal(target.check_state.source,'loginom_ext');assert.equal(target.check_state.checked,false);
  assert.throws(()=>validateUiAction({verb:'set_checked',ref:target.ref,checked:false},s),/radio/);
  assert.equal((await page.act({verb:'set_checked',ref:target.ref,checked:true},s)).status,'SUCCEEDED');
});

// Live 2026-12-24: after its field is changed a binning wizard keeps the settings panel of the earlier field, hidden, with the same tids.
test('a control of the binning panel in sight is read past its hidden twin',async()=>{
  const page=new Page();page.waitForTimeout=async ms=>{page.clock.advance(ms);};
  const root=page.add('div','MF;TF-1;WizrdMCF','',{x:0,y:0,width:1000,height:700}),wizard=page.add('div','MF;TF-1;WizrdMCF;MethodSettingsWizard-1','',{x:0,y:0,width:1000,height:700},root);
  page.add('div','MF;TF-1;WizrdMCF;MethodSettingsWizard-1;grdColumns','',{x:10,y:520,width:400,height:100},wizard);
  const panel=(shown,y)=>{
    const frame=page.add('div','MethodSettingFrame','',{x:10,y,width:400,height:200},wizard);if(!shown)frame.style.display='none';
    const flag=page.add('div','MethodSettingFrame;chkRoundingLevel','',{x:20,y:y+10,width:200,height:30},frame);flag.attrs.class=shown?'x-form-cb-checked':'';flag.classList.contains=name=>flag.attrs.class.split(' ').includes(name);
    const display=page.add('span','MethodSettingFrame;chkRoundingLevel;DisplayEl','',{x:20,y:y+10,width:20,height:20},flag);display.attrs.class='x-form-checkbox';display.classList.contains=name=>display.attrs.class.split(' ').includes(name);
    const box=page.add('div','MethodSettingFrame;cbbCountBins;ValueControl','',{x:20,y:y+50,width:200,height:30},frame);
    return page.add('input',null,'',{x:22,y:y+52,width:150,height:24},box);
  };
  panel(false,300);panel(true,60);
  const s=await page.observe(),flags=s.ui.elements.filter(e=>e.tid==='MethodSettingFrame;chkRoundingLevel;DisplayEl'),inputs=s.ui.elements.filter(e=>e.binning_input);
  assert.equal(s.wizard.stage,'binning');
  assert.equal(flags.length,1);assert.equal(flags[0].check_state?.checked,true);assert.ok(flags[0].allowed_actions.includes('set_checked'));
  assert.deepEqual(inputs.map(e=>[e.binning_input,e.tid]),[['MethodSettingFrame;cbbCountBins;ValueControl',null]]);
  assert.notEqual(inputs[0].identity.anchor_tid,'MethodSettingFrame;cbbCountBins;ValueControl');
});

test('file storage directory uses active complete breadcrumbs and never proves file absence', async () => {
  const page=new Page();
  page.add('div','MF;TF-1;FileStorageForm;pnlFileStorage;tbl');
  const bar=page.add('div','MF;TF-1;NavigationBar;NavigationPanel');
  const labels=[];
  for (const [index,text] of ['Файлы','user','data','Приёмка 1'].entries()) {
    const button=page.add('div',`MF;TF-1;cnrNaviMode;b.s-${index}`,'',undefined,bar);
    const label=page.add('span',null,text,undefined,button);
    label.attrs.class='x-btn-inner-default-toolbar-small';labels.push(label);
  }
  let output=await page.observe();
  assert.equal(output.file_storage.directory,'/user/data/Приёмка 1');
  assert.equal(output.file_storage.listing_complete,false);
  const duplicate=page.add('div','MF;TF-1;Other;NavigationBar;NavigationPanel');
  assert.equal((await page.observe()).file_storage.status,'unobserved');duplicate.remove();
  labels[1].style.display='none';
  assert.equal((await page.observe()).file_storage.directory,null);labels[1].style.display='';
  for (const bad of ['../data','data/other',' data','x'.repeat(201)]) {
    labels[1].ownText=bad;assert.equal((await page.observe()).file_storage.status,'unobserved');
  }
  labels[1].ownText='data';bar.attrs['data-tid']='MF;TF-2;NavigationBar;NavigationPanel';
  assert.equal((await page.observe()).file_storage.directory,null);
});

test('narrow file rows retain exact active breadcrumb context without issuing navigation controls',async()=>{
  const page=new Page(),table=page.add('div','MF;TF-1;FileStorageForm;pnlFileStorage;tbl');
  const row=page.add('table',null,'',undefined,table);
  page.add('td','MF;TF-1;FileStorageForm;colName_sample_csv','sample.csv',undefined,row);
  const bar=page.add('div','MF;TF-1;NavigationBar;NavigationPanel');
  const labels=[];
  for(const [i,text] of ['Файлы','test'].entries()) {
    const button=page.add('div','MF;TF-1;cnrNaviMode;b.s_'+i,'',undefined,bar);
    const label=page.add('span',null,text,undefined,button);label.attrs.class='x-btn-inner-default-toolbar-small';labels.push(label);
  }
  const roots=await page.execute({mode:'observe',discover_roots:true});
  const root=roots.output.ui.elements.find(e=>e.identity?.anchor_tid===table.getAttribute('data-tid') && e.identity.path.length);
  assert.ok(root);
  const read=()=>page.execute({mode:'observe',root_ref:root.ref});
  let narrow=await read();assert.equal(narrow.output.file_storage.directory,'/test');
  assert.ok(narrow.output.ui.elements.every(e=>!e.tid?.includes('cnrNaviMode')));
  labels[1].ownText='another';assert.equal((await read()).output.file_storage.directory,'/another');
  labels[1].style.display='none';assert.equal((await read()).output.file_storage.status,'unobserved');
  labels[1].style.display='';labels[1].ownText='../test';assert.equal((await read()).output.file_storage.status,'unobserved');
  bar.attrs['data-tid']='MF;TF-2;NavigationBar;NavigationPanel';assert.equal((await read()).output.file_storage.status,'unobserved');
});

test('file storage name cells expose E2E targets without requiring a button role', async () => {
  const page=new Page();
  const row=page.add('td','MF;TF-1;FileStorageForm;colName_user','user');
  const observed=await page.observe();
  const target=observed.ui.elements.find(e=>e.tid===row.getAttribute('data-tid'));
  assert.ok(target.allowed_actions.includes('double_click'));
  assert.deepEqual(target.identity,{anchor_tid:row.getAttribute('data-tid'),path:[]});
  row.remove();
  page.add('td','MF;TF-1;FileStorageForm;colName_user','user');
  const result=await page.execute({mode:'act',snapshot:observed,action:{verb:'double_click',ref:target.ref}});
  assert.notEqual(result.status,'SUCCEEDED');assert.deepEqual(page.events,[]);
});

function scriptNamedStorageFixture(name='javascript-native-input-real.csv') {
  const page=new Page(),prefix='MF;TF-1;FileStorageForm;',table=page.add('div',prefix+'pnlFileStorage;tbl','',{x:0,y:80,width:900,height:400});
  const row=page.add('table',null,'',{x:20,y:100,width:800,height:25},table);row.attrs.class='x-grid-item';
  const cell=page.add('td',prefix+'colName_'+name.replace(/\s/g,'_').replace(/,/g,''),name,{x:30,y:100,width:500,height:25},row);
  return {page,table,row,cell,prefix};
}

test('storage filename code tokens are data, not editor identity: native-input-probe-01 regression',async()=>{
  for(const name of ['javascript-native-input-real.csv','javascript-x.csv','python-script.csv','codeeditor-source.tsv','a'.repeat(90)+'.csv','sales.csv']){
    const {page,cell}=scriptNamedStorageFixture(name),snapshot=await page.observe();
    const target=snapshot.ui.elements.find(e=>e.tid===cell.getAttribute('data-tid'));
    assert.equal(target.label,name);assert.ok(target.allowed_actions.includes('double_click'),name);
    const result=await page.act({verb:'double_click',ref:target.ref},snapshot);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));assert.equal(page.events.filter(e=>e==='double_click').length,1);
  }
});

for(const stage of ['controls','data_views'])for(const fault of ['transient','persistent','before','work','elements','traversal','other_stage','directory','owner','position','extent','expired'])test('file-list scroll retries only its timed '+stage+' read without replay: '+fault,async()=>{
 const {page,table,cell}=scriptNamedStorageFixture('anchor.csv'),clock=fixtureClock();page.context.Date=clock.Date;
 page.context.innerWidth=1000;page.context.innerHeight=800;page.waitForTimeout=async ms=>{clock.advance(ms);};
 Object.assign(table,{scrollTop:0,scrollHeight:2400,clientHeight:400});table.style.overflowY='auto';
 const bar=page.add('div','MF;TF-1;NavigationBar;NavigationPanel');let folder;
 for(const [i,text] of ['Файлы','user'].entries()){
  const button=page.add('div','MF;TF-1;cnrNaviMode;b.s_Сервер>Файлы'+(i?'>user':''),'',undefined,bar);
  const label=page.add('span',null,text,undefined,button);label.attrs.class='x-btn-inner-default-toolbar-small';if(i)folder=label;
 }
 const roots=await page.execute({mode:'observe',discover_roots:true});
 const root=roots.output.ui.elements.find(e=>e.tid===table.attrs['data-tid']);
 const before=await page.execute({mode:'observe',root_ref:root.ref});
 const target=before.output.ui.elements.find(e=>e.tid===cell.attrs['data-tid']);
 assert.ok(target.allowed_actions.includes('scroll'),JSON.stringify(target));assert.equal(before.output.file_storage.directory,'/user',JSON.stringify(before.output.file_storage));
 const evaluate=page.evaluate.bind(page);let failures=0;
 page.evaluate=async(fn,arg)=>{
  if(arg&&Object.hasOwn(arg,'discoverRoots')){
   if((fault==='before'&&table.scrollTop===0)||(table.scrollTop===1000&&(failures===0||fault==='persistent'))){
    failures++;if(fault==='expired')clock.advance(16000);
    return {ui_read_failure:{code:'UI_SCAN_LIMIT',limit_kind:['work','elements','traversal'].includes(fault)?fault:'time',scan_stage:fault==='other_stage'?'collect':stage}};
   }
   if(failures){if(fault==='directory')folder.ownText='foreign';if(fault==='owner')table.style.overflowY='hidden';if(fault==='position')table.scrollTop=999;if(fault==='extent')table.scrollHeight=2401;}
  }
  return evaluate(fn,arg);
 };
 const result=await page.act({verb:'scroll',ref:target.ref,delta_y:1000},before.output);
 const retry=['transient','persistent','directory','owner','position','extent'].includes(fault);
 assert.equal(result.status,['transient','extent'].includes(fault)?'SUCCEEDED':fault==='before'?'NOT_APPLIED':'AMBIGUOUS',JSON.stringify(result.error));
 assert.equal(result.trace.filter(e=>e.event==='ui_scroll_applied').length,fault==='before'?0:1);
 assert.equal(result.trace.filter(e=>e.event==='ui_scan_read_retried').length,retry?1:0);
 assert.equal(result.effect_possible,fault!=='before');assert.equal(result.cleanup_complete,true);
 assert.equal(failures,fault==='persistent'?2:1);
 if(['directory','owner','position'].includes(fault)){
  assert.equal(result.error.code,'UI_SCROLL_NOT_CONFIRMED');
  assert.equal(result.error.message,'File-list context or scroll owner changed after its completed scroll');
 }
 if(fault==='expired')assert.equal(result.error.code,'UI_DEADLINE_EXCEEDED');
 // A refused read must name the limit kind and stage it actually hit.
 if(['persistent','before','work','elements','traversal','other_stage'].includes(fault)){
  assert.equal(result.error.code,'UI_SCAN_LIMIT');
  const kind=['work','elements','traversal'].includes(fault)?fault:'time',scanStage=fault==='other_stage'?'collect':stage;
  assert.match(result.error.message,new RegExp('limit: '+kind+', stage: '+scanStage));
  assert.deepEqual(result.trace.filter(e=>e.event==='ui_scan_limit').map(e=>[e.limit_kind,e.scan_stage]),Array(failures).fill([kind,scanStage]));
 }
});

// LAB-1164 grouping-median :1673: a 1092-element Files region scrolled 4000->5000
// exhausted 500 ms in both the controls read and its single retry. The fake DOM
// has no layout engine: after the gesture, charge each native layout/style read
// (getComputedStyle, scroll extents, getBoundingClientRect, hit test) a fixed cost.
function storageScrollCostFixture(){
 const clock=fixtureClock(),page=new Page({clock:clock.Date}),prefix='MF;TF-1;FileStorageForm;';
 page.context.innerWidth=1280;page.context.innerHeight=800;page.waitForTimeout=async ms=>{clock.advance(ms);};
 let parent=page.document.body;
 for(let i=0;i<24;i++)parent=page.add('div',null,'',{x:0,y:0,width:1280,height:800},parent);
 const table=page.add('div',prefix+'pnlFileStorage;tbl','',{x:0,y:80,width:1100,height:600},parent);
 Object.assign(table,{scrollTop:4000,scrollHeight:10913,clientHeight:600,scrollWidth:1100,clientWidth:1100});table.style.overflowY='auto';
 const items=page.add('div',null,'',{x:0,y:80,width:1100,height:600},table);
 for(let r=0;r<48;r++){
  const y=80+r*23,row=page.add('table',null,'',{x:0,y,width:1100,height:23},items);row.attrs.class='x-grid-item';
  const tr=page.add('tr',null,'',{x:0,y,width:1100,height:23},page.add('tbody',null,'',{x:0,y,width:1100,height:23},row));
  for(const [c,col] of ['Name','Size','Date','Type','Owner'].entries()){
   const td=page.add('td',prefix+(c?'col'+col+'_'+r:'colName_file-'+r+'.csv'),c?'':'file-'+r+'.csv',{x:c*220,y,width:220,height:23},tr);
   // Ellipsis cells overflow horizontally without being scroll owners.
   const inner=page.add('div',null,'',{x:c*220,y,width:220,height:23},td);inner.attrs.class='x-grid-cell-inner';
   Object.assign(inner,{scrollWidth:260,clientWidth:220});inner.style.overflowX='hidden';
   page.add('span',null,c?'27':'',{x:c*220,y,width:20,height:20},inner);page.add('span',null,'',{x:c*220+20,y,width:20,height:20},inner);
  }
 }
 const bar=page.add('div','MF;TF-1;NavigationBar;NavigationPanel');
 for(const [i,text] of ['Файлы','user'].entries()){
  const button=page.add('div','MF;TF-1;cnrNaviMode;b.s_Сервер>Файлы'+(i?'>user':''),'',undefined,bar);
  page.add('span',null,text,undefined,button).attrs.class='x-btn-inner-default-toolbar-small';
 }
 const cost={reads:0,charging:false,extra:0};
 const read=owner=>{if(cost.charging){cost.reads++;clock.advance(0.12+(owner?cost.extra:0));if(owner)cost.extra=0;}};
 const style=page.context.getComputedStyle;page.context.getComputedStyle=e=>{read();return style(e);};
 const hit=page.document.elementFromPoint.bind(page.document);page.document.elementFromPoint=(x,y)=>{read();return hit(x,y);};
 for(const e of page.document.all()){
  const box=e.getBoundingClientRect.bind(e);e.getBoundingClientRect=()=>{read();return box();};
  for(const k of ['scrollHeight','clientHeight','scrollWidth','clientWidth']){let v=e[k];Object.defineProperty(e,k,{get(){read(e===table&&k==='scrollHeight');return v;},set(n){v=n;},configurable:true});}
 }
 return {page,table,clock,cost,prefix};
}

test('Files scroll from a pre-gesture snapshot is not replayed',async()=>{
 const {page,table,prefix}=storageScrollCostFixture();
 const roots=await page.execute({mode:'observe',discover_roots:true});
 const root=roots.output.ui.elements.find(e=>e.tid===table.attrs['data-tid']);
 const before=await page.execute({mode:'observe',root_ref:root.ref});
 const target=before.output.ui.elements.find(e=>e.tid===prefix+'colName_file-10.csv');
 assert.ok(target.allowed_actions.includes('scroll'));assert.equal(target.scroll.top,4000);
 const result=await page.act({verb:'scroll',ref:target.ref,delta_y:1000},before.output);
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));assert.equal(table.scrollTop,5000);
 const replay=await page.act({verb:'scroll',ref:target.ref,delta_y:1000},before.output);
 assert.notEqual(replay.status,'SUCCEEDED');assert.equal(replay.effect_possible,false);
 assert.equal(replay.trace.filter(e=>e.event==='ui_scroll_applied').length,0);assert.equal(table.scrollTop,5000);
});

// LAB-1188 Chromium profile (Files after reopen, 5277 document elements): the
// global guard query, 568 selector parts over the whole document, took 114 of
// 306 ms per read. A selector engine checks every part against each element it
// is asked about, so count part checks per element.
test('Files read checks the global guard list on candidates, not on every document element',async()=>{
 const {page,table,prefix}=storageScrollCostFixture();
 const other=page.add('div',null,'',{x:0,y:0,width:0,height:0});other.style.display='none';
 for(let i=0;i<4200;i++)page.add('div','Other;n'+i,'',{x:0,y:0,width:0,height:0},other);
 // A prefilter candidate inside a wizard root that no guard part names.
 const wizard=page.add('div','MF;TF-1;WizrdMCF','',{x:1150,y:100,width:100,height:100});
 const stray=page.add('button','MF;TF-1;WizrdMCF;btnNotGuard','Stray',{x:1160,y:110,width:50,height:20},wizard);
 const roots=await page.execute({mode:'observe',discover_roots:true});
 const root=roots.output.ui.elements.find(e=>e.tid===table.attrs['data-tid']);
 const tids=roots.output.ui.elements.map(e=>e.tid);
 assert.ok(tids.includes(wizard.attrs['data-tid']));assert.ok(!tids.includes(stray.attrs['data-tid']));
 const match=Element.prototype.matches;let checks=0,guardParts=0;
 Element.prototype.matches=function(selector){const parts=selector.split(',').length;checks+=parts;guardParts=Math.max(guardParts,parts);return match.call(this,selector);};
 let read;
 try{read=await page.execute({mode:'observe',root_ref:root.ref});}finally{Element.prototype.matches=match;}
 assert.equal(read.status,'SUCCEEDED');assert.ok(guardParts>=500,String(guardParts));
 assert.ok(read.output.scan.visited_elements>=1092);assert.equal(read.output.file_storage.directory,'/user');
 assert.equal(read.output.ui.elements.filter(e=>e.tid?.startsWith(prefix+'colName_')).length,48);
 assert.ok(!read.output.ui.elements.some(e=>e.tid===stray.attrs['data-tid']));
 assert.ok(checks<page.document.all().length*guardParts/4,JSON.stringify({checks,elements:page.document.all().length,guardParts}));
});

test('storage filename exception preserves code-editor, link, secret and active-row guards',async()=>{
  for(const mode of ['name','id','editor','href','secret','foreign','detached_row','wrong_label','wrong_tag','editable','duplicate']){
    const f=scriptNamedStorageFixture(),{page,cell,table,row}=f;
    if(mode==='name')cell.attrs.name='javascript-editor';
    if(mode==='id')cell.attrs.id='script-editor';
    if(mode==='editor')row.attrs.class+=' CodeMirror';
    if(mode==='href'){cell.tagName='A';cell.attrs.href='javascript:void(0)';}
    if(mode==='secret')cell.attrs.name='private_key';
    if(mode==='foreign'){page.tab.attrs['data-tid']='MF;cntMain;cntWorkspace;Workspace;t.br;tb-2';}
    if(mode==='detached_row')row.attrs.class='other';
    if(mode==='wrong_label')cell.ownText='sales.csv';
    if(mode==='wrong_tag')cell.tagName='INPUT';
    if(mode==='editable')cell.attrs.contenteditable='true';
    if(mode==='duplicate')page.add('div',table.getAttribute('data-tid'));
    const snapshot=await page.observe(),target=snapshot.ui.elements.find(e=>e.tid===cell.getAttribute('data-tid'));
    assert.ok(!target?.allowed_actions.includes('double_click'),mode);assert.equal(page.events.length,0);
  }
});

test('denied script control exposes bounded reference checks and never a gesture',async()=>{
  const {page,cell}=scriptNamedStorageFixture();cell.attrs.id='javascript-editor';
  const snapshot=await page.observe(),target=snapshot.ui.elements.find(e=>e.tid===cell.getAttribute('data-tid'));
  // The private discovery downloader calls the serialized capability directly,
  // after its own exact-file admission, rather than validateUiAction's builder.
  const result=clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
    {mode:'act',expected_build:build,expected_origin:origin,operation_id:'denied-download',snapshot,action:{verb:'double_click',ref:target.ref}}));
  assert.equal(result.error.code,'UI_REFERENCE_STALE');assert.equal(result.effect_possible,false);
  assert.deepEqual(result.trace.find(e=>e.event==='ui_reference_precondition_refused').checks,
    {present:true,identity_matches:true,signature_matches:true,action_allowed:false});
  assert.equal(page.events.filter(e=>e==='double_click').length,0);
});

test('storage filename download action retains fresh identity, DOM epoch and hit-test refusal',async()=>{
  for(const mode of ['replacement','epoch','covered','geometry']){
    const {page,cell,row}=scriptNamedStorageFixture(),snapshot=await page.observe();
    const target=snapshot.ui.elements.find(e=>e.tid===cell.getAttribute('data-tid'));assert.ok(target.allowed_actions.includes('double_click'));
    if(mode==='replacement'){cell.remove();row.append(new Element('td',cell.attrs,cell.ownText,cell.box));}
    if(mode==='epoch')page.mutationObserver.pending.push({type:'attributes',target:cell,attributeName:'class'});
    if(mode==='covered')page.document.elementFromPoint=()=>page.document.body;
    if(mode==='geometry')page.beforeHandleGeometry=element=>{if(element===cell)element.box={...element.box,width:element.box.width+10};};
    const result=await page.act({verb:'double_click',ref:target.ref},snapshot);
    assert.equal(result.status,'NOT_APPLIED',mode);assert.equal(result.effect_possible,false,mode);assert.equal(page.events.filter(e=>e==='double_click').length,0,mode);
  }
});

test('observation error codes cross a serialized browser boundary without exception text', async () => {
  for (const [code,expected] of [['UI_SCAN_LIMIT','UI_SCAN_LIMIT'],[undefined,'UI_OBSERVATION_FAILED']]) {
    const page=new Page(),evaluate=page.evaluate.bind(page);
    page.evaluate=async (...args)=>{try{return clone(await evaluate(...args));}catch(error){throw new Error(error.message);}};
    page.document.createTreeWalker=()=>{const error=new Error('private-page-value');error.code=code;throw error;};
    const result=await page.execute({mode:'observe'});
    assert.equal(result.status,'NOT_APPLIED');assert.equal(result.error.code,expected);
    assert.equal(JSON.stringify(result).includes('private-page-value'),false);
    if (code) assert.equal(result.output.scan.complete,false);
  }
});

test('navigation root reads the directory without traversing a large storage table', async () => {
  const page=new Page({ clock: fixtureClock().Date }),table=page.add('div','MF;TF-1;FileStorageForm;pnlFileStorage;tbl');
  for(let i=0;i<6500;i++) page.add('div',null,'row',undefined,table);
  const bar=page.add('div','MF;TF-1;NavigationBar;NavigationPanel');
  for(const [i,text] of ['Файлы','user','data'].entries()) {
    const button=page.add('div',`MF;TF-1;cnrNaviMode;b.s-${i}`,'',undefined,bar);
    page.add('span',null,text,undefined,button).attrs.class='x-btn-inner-default-toolbar-small';
  }
  // Emulate the fixed native queries; JavaScript detail walks remain real.
  page.document.querySelectorAll=selector=>selector.includes('[role="grid"]')?[bar,table]:[page.avatar,page.tab,table];
  let walkedTable=false;const walker=page.document.createTreeWalker.bind(page.document);
  page.document.createTreeWalker=(element,kind)=>{if(element===table)walkedTable=true;return walker(element,kind);};
  const roots=await page.execute({mode:'observe',discover_roots:true});
  const ref=roots.output.ui.elements.find(e=>e.tid===bar.getAttribute('data-tid')).ref;
  const detail=await page.execute({mode:'observe',root_ref:ref});
  assert.equal(detail.status,'SUCCEEDED');assert.equal(detail.output.file_storage.directory,'/user/data');
  assert.equal(detail.output.file_storage.listing_complete,false);assert.equal(walkedTable,false);
});

test('virtual storage table shares ancestor checks only within each fresh read', async () => {
  const page=new Page({clock:fixtureClock().Date}),tid='MF;TF-1;FileStorageForm;pnlFileStorage;tbl';
  const table=page.add('div',tid),rows=[];
  for(let i=0;i<40;i++) {
    const row=page.add('table',null,'',undefined,table);rows.push(row);
    for(let j=0;j<6;j++)page.add('td',j===0?'MF;TF-1;FileStorageForm;colName_file'+i:null,'file'+i,undefined,row);
  }
  const roots=await page.execute({mode:'observe',discover_roots:true});
  const ref=roots.output.ui.elements.find(e=>e.tid===tid).ref;
  const computed=page.context.getComputedStyle;let tableStyles=0;
  page.context.getComputedStyle=element=>{if(element===table)tableStyles++;return computed(element);};
  const read=()=>page.execute({mode:'observe',root_ref:ref});
  let result=await read();
  assert.equal(result.status,'SUCCEEDED');assert.equal(result.output.ui.table_cells.length,120);
  assert.ok(tableStyles<=3,'shared table ancestor was recomputed '+tableStyles+' times');
  tableStyles=0;rows[0].style.visibility='hidden';rows[1].attrs['aria-label']='credential';
  result=await read();assert.equal(result.status,'SUCCEEDED');
  assert.equal(result.output.ui.elements.some(e=>e.tid?.endsWith('colName_file0')||e.tid?.endsWith('colName_file1')),false);
  assert.ok(!result.output.ui.table_cells.some(c=>c.text==='file0'||c.text==='file1'));
  assert.ok(tableStyles>0&&tableStyles<=3,'fresh read must recompute ancestor visibility');
  table.style.visibility='hidden';
  assert.equal((await read()).error.code,'UI_ROOT_STALE');
});

test('storage-name discovery uses escaped fixed lookup and no table traversal', async () => {
  const page=new Page({ clock: fixtureClock().Date }),name='data, " ]';
  const cell=page.add('td','MF;TF-1;FileStorageForm;colName_data_"_]','data, " ]');
  for(let i=0;i<6500;i++) page.add('div',null,'background');
  let lookup='',walks=0;const walker=page.document.createTreeWalker.bind(page.document);
  page.document.createTreeWalker=(element,kind)=>{if(kind===1)walks++;return walker(element,kind);};
  page.document.querySelectorAll=selector=>{
    if(selector.startsWith('[data-tid$="\\')) {lookup=selector;return [cell];}
    return [page.avatar,page.tab];
  };
  const result=await page.execute({mode:'observe',discover_roots:true,storage_name:name});
  assert.equal(result.status,'SUCCEEDED');assert.equal(walks,0);
  assert.equal(result.output.observation_filter.storage_name,name);
  assert.deepEqual(result.output.ui.elements[0].allowed_actions,[]);
  assert.equal(lookup.replace(/\\([a-f0-9]+) /g,(_,hex)=>String.fromCodePoint(parseInt(hex,16))),
    '[data-tid$=";FileStorageForm;colName_data_"_]"]');
  const ref=result.output.ui.elements[0].ref;
  const detail=await page.execute({mode:'observe',root_ref:ref});
  assert.equal(detail.status,'SUCCEEDED');assert.equal(walks,1);
  assert.equal(detail.output.ui.elements[0].label,name);
});

test('nested breadcrumb button parts are one segment and incomplete paths explain refusal', async () => {
  const page=new Page();page.add('div','MF;TF-1;FileStorageForm;pnlFileStorage;tbl');
  const bar=page.add('div','MF;TF-1;NavigationBar;NavigationPanel');
  const outer=page.add('div','MF;TF-1;cnrNaviMode;b.s-1','',undefined,bar);
  const inner=page.add('span','MF;TF-1;cnrNaviMode;b.s-1;inner','',undefined,outer);
  const label=page.add('span',null,'user',undefined,inner);label.attrs.class='x-btn-inner-default-toolbar-small';
  const root=page.add('div','MF;TF-1;cnrNaviMode;b.s-0','',undefined,bar);
  const rootLabel=page.add('span',null,'Файлы',undefined,root);rootLabel.attrs.class='x-btn-inner-default-toolbar-small';
  bar.children=[root,outer];
  assert.equal((await page.observe()).file_storage.directory,'/user');
  label.remove();const failed=(await page.observe()).file_storage;
  assert.equal(failed.reason,'navigation_segments_incomplete');
  assert.deepEqual(failed.segment_counts,{buttons:2,labels:1});
});

test('empty navigation decorations are skipped without accepting an empty directory', async () => {
  const page=new Page();page.add('div','MF;TF-1;FileStorageForm;pnlFileStorage;tbl');
  const bar=page.add('div','MF;TF-1;NavigationBar;NavigationPanel');
  const labels=[];
  for(const [i,text] of ['', 'Файлы', 'user', 'data', ''].entries()) {
    const button=page.add('div',`MF;TF-1;cnrNaviMode;b.s-${i}`,'',undefined,bar);
    const label=page.add('span',null,text,undefined,button);label.attrs.class='x-btn-inner-default-toolbar-small';
    if(!text) label.style.display='none';labels.push(label);
  }
  assert.equal((await page.observe()).file_storage.directory,'/user/data');
  for(const label of labels)label.ownText='';
  assert.equal((await page.observe()).file_storage.status,'unobserved');
});

test('Files breadcrumb keeps trailing segments moved into the toolbar overflow',async()=>{
  // At 648 px Loginom hides a long personal folder crumb in the toolbar
  // overflow (LAB-3742): its button is display:none, its caption stays native.
  const page=new Page();page.add('div','MF;TF-1;FileStorageForm;pnlFileStorage;tbl');
  const bar=page.add('div','MF;TF-1;NavigationBar;NavigationPanel');
  const long='analyst-with-a-very-long-personal-folder-name-0123456',buttons=[],labels=[];
  for(const [i,text] of ['', 'Файлы', long, 'data'].entries()) {
    const button=page.add('div',`MF;TF-1;cnrNaviMode;b.s-${i}`,'',undefined,bar);
    const label=page.add('span',null,text,undefined,button);label.attrs.class='x-btn-inner-default-toolbar-small';
    if(!text) label.style.display='none';buttons.push(button);labels.push(label);
  }
  buttons[2].style.display=buttons[3].style.display='none';
  const observed=(await page.observe()).file_storage;
  assert.equal(observed.status,'observed');assert.equal(observed.directory,'/'+long+'/data');
  assert.equal(observed.source,'visible_breadcrumbs');
  assert.equal(observed.overflow_segments,2);
  // Only a trailing run of overflowed buttons counts; any other hiding refuses.
  buttons[3].style.display='';
  assert.equal((await page.observe()).file_storage.reason,'navigation_segment_hidden');
  buttons[2].style.display='';labels[3].style.visibility='hidden';
  assert.equal((await page.observe()).file_storage.reason,'navigation_segment_hidden');
  labels[3].style.visibility='';buttons[3].style.display='none';buttons[3].style.opacity='0';
  assert.equal((await page.observe()).file_storage.reason,'navigation_segment_hidden');
  buttons[3].style.opacity='';buttons[3].attrs.hidden='';
  assert.equal((await page.observe()).file_storage.reason,'navigation_segment_hidden');
});

test('wizard context exposes the current step and lifecycle states on a narrow read',async()=>{
  const page=new Page({ clock: fixtureClock().Date }),base='MF;TF-1;WizrdMCF';
  const form=page.add('div',base);
  const title=page.add('div',base+';cardWizardPanel;p.h;p.t','Сопоставление входных полей',undefined,form);
  page.add('button',base+';TuneDataSourceInputPortWizard;btnAddMappingColumn','',undefined,form);
  const hidden=page.add('button',base+';CalcDataWizard;btnAddExpr','',undefined,form);hidden.style.display='none';
  const next=page.add('button',base+';btnNext','Далее',undefined,form);next.attrs.disabled='';next.disabled=true;
  const input=page.add('input',base+';edtSmall','',undefined,form);
  const first=await page.observe(),ref=first.ui.elements.find(e=>e.tid===input.getAttribute('data-tid')).ref;
  assert.equal(first.wizard.stage,'input_mapping');assert.equal(first.wizard.controls.btnNext.enabled,false);
  for(let i=0;i<6500;i++)page.add('div',null,'background');
  const narrow=await page.execute({mode:'observe',root_ref:ref});
  assert.equal(narrow.status,'SUCCEEDED');assert.deepEqual(narrow.output.wizard,first.wizard);
  assert.equal(narrow.output.scan.detail_elements,1);
  const roots=await page.execute({mode:'observe',discover_roots:true});
  assert.equal(roots.output.wizard.title,title.ownText);assert.equal(roots.output.wizard.stage,'input_mapping');
  // A transition is observed, not inferred from the previous requested action.
  hidden.style.display='';
  const mixed=await page.execute({mode:'observe',root_ref:ref});
  assert.equal(mixed.output.wizard.stage,null);assert.equal(mixed.output.wizard.stage_status,'ambiguous');
});

test('cold export input card treats its grid and Add button as one stage without accepting conflicting markers',async()=>{
  for(const fault of ['none','duplicate_grid','duplicate_add','foreign_card','other_stage','hidden_other_stage']) {
    const page=new Page({clock:fixtureClock().Date}),base='MF;TF-1;WizrdMCF',form=page.add('div',base);
    const grid=';TuneDataSourceInputPortWizard;grdTargetColumns',add=';TuneDataSourceInputPortWizard;btnAddMappingColumn';
    page.add('div',base+';cardWizardPanel;p.h;p.t','Настройка входных столбцов',undefined,form);
    page.add('div',base+grid,'',undefined,form);page.add('button',base+add,'',undefined,form);
    if(fault==='duplicate_grid')page.add('div',base+grid,'',undefined,form);
    if(fault==='duplicate_add')page.add('button',base+add,'',undefined,form);
    if(fault==='foreign_card')page.add('button',base+';TuneDataSourceMappingWizard;btnAddMappingColumn','',undefined,form);
    if(fault==='other_stage'||fault==='hidden_other_stage') {
      const other=page.add('input',base+';ExportTextFileParamsWizard;edtFileName','',undefined,form);
      if(fault==='hidden_other_stage')other.style.display='none';
    }
    const expected=['none','hidden_other_stage'].includes(fault)?'input_mapping':null;
    const full=await page.observe();assert.equal(full.wizard.stage,expected,fault);
    assert.equal(full.wizard.stage_status,expected?'observed':'ambiguous',fault);
    const ref=full.wizard.root_ref;
    const narrow=await page.execute({mode:'observe',root_ref:ref});
    assert.equal(narrow.output.wizard.stage,expected,fault);
    const roots=await page.execute({mode:'observe',discover_roots:true});
    assert.equal(roots.output.wizard.stage,expected,fault);
  }
});

test('wizard metadata excludes hidden and inactive forms and redacts sensitive title children',async()=>{
  const page=new Page(),base='MF;TF-1;WizrdMCF';
  const inactive=page.add('div','MF;TF-2;WizrdMCF');
  page.add('div','MF;TF-2;WizrdMCF;cardWizardPanel;p.h;p.t','Wrong title',undefined,inactive);
  assert.equal((await page.observe()).wizard.status,'absent');
  const form=page.add('div',base),title=page.add('div',base+';cardWizardPanel;p.h;p.t','Visible title',undefined,form);
  page.add('span','secret-token','never expose',undefined,title);
  const output=await page.observe();assert.equal(output.wizard.title,'Visible title');
  assert.equal(output.wizard.stage_status,'unrecognized');
  assert.ok(!JSON.stringify(output.wizard).includes('never expose'));
  page.add('div',base);assert.equal((await page.observe()).wizard.status,'ambiguous');
});


test('output-column mapping is distinguished from input mapping and the done step',async()=>{
  const page=new Page(),base='MF;TF-1;WizrdMCF',form=page.add('div',base);
  page.add('div',base+';cardWizardPanel;p.h;p.t','Настройка соответствия между столбцами',undefined,form);
  page.add('button',base+';ColumnsMappingEngineOutputPortWizard;btnAddMappingColumn','',undefined,form);
  const output=await page.observe();
  assert.equal(output.wizard.stage,'output_mapping');assert.equal(output.wizard.stage_status,'observed');
  const roots=await page.execute({mode:'observe',discover_roots:true});
  assert.deepEqual(roots.output.wizard,output.wizard);
});

test('data table observations preserve field types, row identity, empty strings and null markers',async()=>{
  for(const suffix of ['ModelForm;PreviewWindow;PreviewForm;DataSetForm','ViewsForm;BrowseView']) {
    const page=new Page(),base='MF;TF-1;'+suffix,view=page.add('div',base);
    const header=(key,type)=>{const h=page.add('div',base+';normalHeaderCt;'+key,key,undefined,view);h.attrs.class='x-column-header bg-TBGDataType-'+type+'-before';return h;};
    header('Comment','dtString');header('Amount','dtFloat');
    const cell=(key,row,text,isNull=false)=>{
      const td=page.add('td',base+';normalHeaderCt;'+key+'_'+row,'',undefined,view);
      if(isNull)td.attrs.class='bg-cell-null-value';
      const inner=page.add('div',null,text,undefined,td);inner.attrs.class='x-grid-cell-inner';return inner;
    };
    cell('Comment',0,'');cell('Comment',1,'<null>',true);cell('Comment',2,'  spaced; value  ');cell('Amount',0,'37.50');
    const output=await page.observe(),columns=output.ui.table_cells.filter(c=>c.data_column).map(c=>c.data_column);
    assert.deepEqual(columns.map(c=>[c.column_key,c.declared_type]),[['Comment','string'],['Amount','real']]);
    const values=output.ui.table_cells.filter(c=>c.data_cell).map(c=>c.data_cell);
    assert.deepEqual(values.map(c=>[c.column_key,c.row_index,c.display_text,c.null_marker_present]),[
      ['Comment',0,'',false],['Comment',1,'<null>',true],['Comment',2,'  spaced; value  ',false],['Amount',0,'37.50',false]]);
    assert.ok(values.every(c=>c.header_observed && c.text_complete && c.view_key===base));
    const roots=await page.execute({mode:'observe',discover_roots:true});
    assert.ok(roots.output.ui.elements.some(e=>e.tid===base));
  }
});

test('indexed Table discovery and scoped cells exclude the offscreen first view and malformed suffixes',async()=>{
  const page=new Page(),base='MF;TF-1;ViewsForm;BrowseView';
  const addView=(suffix,text,box)=>{
    const tid=base+suffix,view=page.add('div',tid,'',box);
    const head=page.add('div',tid+';normalHeaderCt;Amount','Amount',box,view);
    head.attrs.class='x-column-header bg-TBGDataType-dtFloat-before';
    page.add('td',tid+';normalHeaderCt;Amount_0',text,box,view);
    return view;
  };
  const oldView=addView('','stale',{x:48,y:-9929,width:2,height:2});
  oldView.style.visibility='hidden';
  addView('-1','52.004',{x:48,y:71,width:500,height:300});
  for(const suffix of ['-x','-01','-0','-1;Nested'])addView(suffix,'foreign',{x:48,y:71,width:500,height:300});
  const roots=await page.execute({mode:'observe',discover_roots:true});
  assert.equal(roots.status,'SUCCEEDED');
  const views=roots.output.ui.elements.filter(e=>e.tid?.startsWith(base));
  assert.deepEqual(views.map(e=>e.tid),[base+'-1']);
  const read=await page.execute({mode:'observe',root_ref:views[0].ref});
  assert.equal(read.status,'SUCCEEDED');
  const cells=read.output.ui.table_cells.filter(c=>c.data_cell).map(c=>c.data_cell);
  assert.equal(cells.length,1);
  assert.equal(cells[0].view_key,base+'-1');
  assert.equal(cells[0].display_text,'52.004');
  assert.equal(cells[0].header_observed,true);
  const global=await page.observe();
  assert.deepEqual(global.ui.table_cells.filter(c=>c.data_cell).map(c=>c.data_cell.view_key),[base+'-1']);
});

test('table evidence refuses missing or ambiguous headers, marks truncation and redacts sensitive columns',async()=>{
  const page=new Page(),base='MF;TF-1;ViewsForm;BrowseView',view=page.add('div',base);
  const head=page.add('div',base+';normalHeaderCt;Field','Field',undefined,view);head.attrs.class='x-column-header bg-TBGDataType-dtString-before';
  const cell=page.add('td',base+';normalHeaderCt;Field_0','x'.repeat(2100),undefined,view);
  let data=(await page.observe()).ui.table_cells.find(c=>c.data_cell).data_cell;
  assert.equal(data.display_text.length,2048);assert.equal(data.text_complete,false);
  head.ownText='Пароль';cell.ownText='do-not-export';
  const redacted=await page.observe();data=redacted.ui.table_cells.find(c=>c.data_cell).data_cell;
  assert.equal(data.display_text,null);assert.equal(data.redacted,true);assert.ok(!JSON.stringify(redacted.ui.table_cells).includes('do-not-export'));
  head.ownText='Field';const duplicate=page.add('div',base+';normalHeaderCt;Field','Other',undefined,view);duplicate.attrs.class='x-column-header';
  data=(await page.observe()).ui.table_cells.find(c=>c.data_cell).data_cell;
  assert.equal(data.header_observed,false);assert.equal(data.display_text,null);
  duplicate.remove();head.remove();data=(await page.observe()).ui.table_cells.find(c=>c.data_cell).data_cell;
  assert.equal(data.header_observed,false);assert.equal(data.text_complete,false);
});

test('calculator editor reports rendered lines and syntax mode without granting generic gestures',async()=>{
  const page=new Page(),base='MF;TF-1;WizrdMCF;CalcDataWizard;';
  const button=page.add('button',base+'btnCalcMode');
  const icon=page.add('span',null,'',undefined,button);icon.attrs.class='bg-TBGCalcMode-cmExpression';
  const editor=page.add('div',base+'cmpExpression');
  page.add('pre',null,' Quantity * UnitPrice ',undefined,editor);
  page.add('textarea',null,'',undefined,editor);
  const output=await page.observe(),record=output.ui.elements.find(e=>e.tid===base+'cmpExpression');
  assert.equal(record.calculator_editor.mode,'expression');
  assert.deepEqual(record.calculator_editor.rendered_lines,[' Quantity * UnitPrice ']);
  assert.equal(record.calculator_editor.full_text_verified,false);
  assert.equal(record.calculator_editor.syntax_validity,'unverified');
  assert.deepEqual(record.allowed_actions,[]);
  assert.deepEqual(output.ui.elements.find(e=>e.signature.tag==='textarea').allowed_actions,[]);
  icon.attrs.class='bg-TBGCalcMode-cmJavaScript';
  const narrow=await page.execute({mode:'observe',root_ref:record.ref});
  assert.equal(narrow.output.ui.elements.find(e=>e.tid===base+'cmpExpression').calculator_editor.mode,'javascript');
});

test('calculator rendering bounds and redaction never become a complete formula',async()=>{
  const page=new Page(),base='MF;TF-1;WizrdMCF;CalcDataWizard;';
  const editor=page.add('div',base+'cmpExpression');
  const line=page.add('pre',null,'x'.repeat(3000),undefined,editor);
  const read=async()=>(await page.observe()).ui.elements.find(e=>e.tid===base+'cmpExpression').calculator_editor;
  let result=await read();assert.equal(result.rendered_lines[0].length,2048);
  assert.equal(result.rendering_truncated,true);assert.equal(result.mode,null);
  line.ownText='';
  const secret=page.add('span',null,'secret-value',undefined,line);secret.attrs['data-tid']='password';
  result=await read();assert.equal(result.redacted,true);assert.deepEqual(result.rendered_lines,[]);
  assert.equal(result.full_text_verified,false);
});

test('calculator mode rejects conflicting icons and ignores inactive editor context',async()=>{
  const page=new Page(),base='MF;TF-1;WizrdMCF;CalcDataWizard;';
  const button=page.add('button',base+'btnCalcMode');
  for(const mode of ['Expression','JavaScript']){
    const icon=page.add('span',null,'',undefined,button);icon.attrs.class='bg-TBGCalcMode-cm'+mode;
  }
  page.add('div',base+'cmpExpression');
  page.add('div','MF;TF-2;WizrdMCF;CalcDataWizard;cmpExpression');
  const records=(await page.observe()).ui.elements.filter(e=>e.calculator_editor);
  assert.equal(records.length,1);assert.equal(records[0].calculator_editor.mode,null);
  assert.equal(records[0].calculator_editor.mode_status,'ambiguous');
});

test('calculator rendering caps line count and excludes hidden lines',async()=>{
  const page=new Page(),base='MF;TF-1;WizrdMCF;CalcDataWizard;';
  const editor=page.add('div',base+'cmpExpression');
  const hidden=page.add('pre',null,'hidden',undefined,editor);hidden.style.display='none';
  for(let i=0;i<40;i++)page.add('pre',null,String(i),undefined,editor);
  const result=(await page.observe()).ui.elements.find(e=>e.tid===base+'cmpExpression').calculator_editor;
  assert.equal(result.rendered_lines.length,32);assert.equal(result.rendered_lines[0],'0');
  assert.equal(result.rendered_lines[31],'31');assert.equal(result.rendering_truncated,true);
});

function calculatorDocument(page,text='original') {
  const base='MF;TF-1;WizrdMCF;CalcDataWizard;';
  const button=page.add('button',base+'btnCalcMode');
  const icon=page.add('span',null,'',undefined,button);icon.attrs.class='bg-TBGCalcMode-cmExpression';
  const row=page.add('table',null);row.attrs.class='x-grid-item-selected';
  const field=page.add('td',base+'colExpressionName_Amount','Amount',undefined,row);
  const editor=page.add('div',base+'cmpExpression');
  const wrapper=page.add('div',null,'',undefined,editor);wrapper.attrs.class='CodeMirror';
  const input=page.add('textarea',null,'',undefined,wrapper);
  const state={text,readOnly:false};
  const doc={firstLine:()=>0,lastLine:()=>state.text.split('\n').length-1,
    lineCount:()=>state.text.split('\n').length,getLine:i=>state.text.split('\n')[i]};
  wrapper.CodeMirror={getDoc:()=>doc,getInputField:()=>input,getWrapperElement:()=>wrapper,getOption:()=>state.readOnly};
  return {base,editor,wrapper,input,icon,row,field,state,doc};
}

test('Calculator document read distinguishes empty, multiline and offscreen text from rendering',async()=>{
  const page=new Page(),c=calculatorDocument(page,'first\n\n last ');
  page.add('pre',null,'visible prefix',undefined,c.wrapper);
  const read=async()=>(await page.observe()).ui.elements.find(e=>e.tid===c.base+'cmpExpression');
  let record=await read();assert.equal(record.calculator_editor.document.text,'first\n\n last ');
  assert.equal(record.calculator_editor.document.full_text_verified,true);
  assert.equal(record.calculator_editor.selected_expression.tid,c.field.getAttribute('data-tid'));
  assert.deepEqual(record.allowed_actions,['replace_expression']);
  c.state.text='';record=await read();assert.equal(record.calculator_editor.document.text,'');
  assert.equal(record.calculator_editor.document.full_text_verified,true);
  c.state.text='x'.repeat(2049);record=await read();assert.deepEqual(record.allowed_actions,[]);
  assert.equal(record.calculator_editor.document.full_text_verified,false);
});

test('Calculator replacement requires selected field, a known language and writable owned document',async()=>{
  const page=new Page(),c=calculatorDocument(page);
  const read=async()=>(await page.observe()).ui.elements.find(e=>e.tid===c.base+'cmpExpression');
  c.row.attrs.class='';assert.deepEqual((await read()).allowed_actions,[]);
  c.row.attrs.class='x-grid-item-selected';c.state.readOnly=true;assert.deepEqual((await read()).allowed_actions,[]);
  c.state.readOnly=false;c.icon.attrs.class='bg-TBGCalcMode-cmJavaScript';assert.deepEqual((await read()).allowed_actions,['replace_expression']);
  c.icon.attrs.class='';assert.deepEqual((await read()).allowed_actions,[]);
  c.icon.attrs.class='bg-TBGCalcMode-cmExpression';c.wrapper.CodeMirror.getWrapperElement=()=>c.editor;
  assert.deepEqual((await read()).allowed_actions,[]);
  assert.throws(()=>validateUiAction({verb:'replace_expression',ref:'ui-1',text:'a\rb'}),/LF/);
});

function calculatorKeyboard(page,c,{corrupt=false,loseFocus=false}={}) {
  page.keyboard.press=async key=>{
    page.events.push(key);
    if(key==='ControlOrMeta+A')page.selectedAll=true;
    if(key==='Backspace' && page.selectedAll){c.state.text='';page.selectedAll=false;}
    if(loseFocus && key==='ControlOrMeta+A')page.document.activeElement=page.document.body;
  };
  page.keyboard.type=async text=>{page.events.push('keyboard_type');c.state.text+=corrupt?'wrong':text;};
  page.keyboard.insertText=async text=>{page.events.push('keyboard_insert_text');c.state.text+=corrupt?'wrong':text;};
}

test('Calculator replacement inserts literal quotes brackets and parentheses without an auto-close suffix',async()=>{
  for(const text of ['RegExMatchedSubExp(Concat("args[^}]*",Chr(34),"Code",Chr(34),"[[:space:]]*:[[:space:]]*",Chr(34),"([^",Chr(34),"]*)"),Response,1)',
    'Round(Revenue / Products, 2)']) {
    const page=new Page(),c=calculatorDocument(page);calculatorKeyboard(page,c);
    // The observed CodeMirror auto-close keymap leaves this suffix when the
    // regex formula is typed character by character. Literal input avoids it.
    page.keyboard.type=async value=>{page.events.push('keyboard_type');c.state.text+=value+(value.includes('[')?'"))':'');};
    const snapshot=await page.observe(),record=snapshot.ui.elements.find(e=>e.tid===c.base+'cmpExpression');
    const result=await page.act({verb:'replace_expression',ref:record.ref,text},snapshot);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    assert.equal(c.state.text,text);
    assert.equal(result.output.ui.elements.find(e=>e.ref===record.ref).calculator_editor.document.text,text);
    assert.equal(page.events.filter(e=>e==='keyboard_insert_text').length,1);
    assert.equal(page.events.filter(e=>e==='keyboard_type').length,0);
    assert.equal(page.events.filter(e=>e==='Backspace').length,1);
    assert.ok(result.trace.some(e=>e.event==='expression_text_verified' && e.settings_applied===false));
  }
});

test('typed Calculator replacement confirms exact multiline and empty document via keyboard',async()=>{
  for(const text of ['Quantity * UnitPrice','a\n\n b','']) {
    const page=new Page(),c=calculatorDocument(page);calculatorKeyboard(page,c);
    const snapshot=await page.observe(),record=snapshot.ui.elements.find(e=>e.tid===c.base+'cmpExpression');
    const result=await page.act({verb:'replace_expression',ref:record.ref,text},snapshot);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));assert.equal(c.state.text,text);
    assert.ok(result.trace.some(e=>e.event==='expression_text_verified' && e.settings_applied===false));
    assert.equal(result.output.verification_required,true);
  }
});

test('typed Calculator replacement refuses changed original document before keyboard input',async()=>{
  const page=new Page(),c=calculatorDocument(page);calculatorKeyboard(page,c);
  const snapshot=await page.observe(),record=snapshot.ui.elements.find(e=>e.tid===c.base+'cmpExpression');
  c.state.text='changed without DOM mutation';
  const result=await page.act({verb:'replace_expression',ref:record.ref,text:'new'},snapshot);
  assert.equal(result.status,'NOT_APPLIED');assert.equal(page.events.length,0);
});

test('typed Calculator replacement preserves uncertainty on focus loss or mismatching readback',async()=>{
  for(const options of [{loseFocus:true},{corrupt:true}]) {
    const page=new Page(),c=calculatorDocument(page);calculatorKeyboard(page,c,options);
    const snapshot=await page.observe(),record=snapshot.ui.elements.find(e=>e.tid===c.base+'cmpExpression');
    const result=await page.act({verb:'replace_expression',ref:record.ref,text:'new'},snapshot);
    assert.equal(result.status,'AMBIGUOUS');
    assert.equal(result.error.code,options.loseFocus?'EXPRESSION_FOCUS_CHANGED':'EXPRESSION_TEXT_NOT_CONFIRMED');
    if(options.loseFocus)assert.equal(c.state.text,'original');
    assert.ok(!result.trace.some(e=>e.event==='expression_text_verified'));
  }
});

test('Calculator field switch during focus acquisition prevents clearing either expression',async()=>{
  const page=new Page(),c=calculatorDocument(page);calculatorKeyboard(page,c);
  const snapshot=await page.observe(),record=snapshot.ui.elements.find(e=>e.tid===c.base+'cmpExpression');
  const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);c.row.attrs.class='';};
  const result=await page.act({verb:'replace_expression',ref:record.ref,text:'new'},snapshot);
  assert.equal(result.status,'AMBIGUOUS');assert.equal(c.state.text,'original');
  assert.ok(!page.events.includes('Backspace'));
});

test('root discovery delivers the current wizard ahead of many earlier tables',async()=>{
  const page=new Page();
  for(let i=0;i<80;i++)page.add('table',null);
  const form=page.add('div','MF;TF-1;WizrdMCF');
  page.add('input','MF;TF-1;WizrdMCF;ImportTextFileParamsWizard;edtValueNull','',undefined,form);
  const result=await page.execute({mode:'observe',discover_roots:true});
  assert.equal(result.status,'SUCCEEDED');assert.equal(result.output.ui.elements[0].tid,'MF;TF-1;WizrdMCF');
  assert.deepEqual(result.output.ui.elements[0].allowed_actions,[]);
  const read=await page.execute({mode:'observe',root_ref:result.output.ui.elements[0].ref});
  assert.equal(read.output.scan.detail_elements,2);
  assert.ok(read.output.ui.elements.some(e=>e.tid.endsWith('edtValueNull')));
});

test('Calculator lifecycle and expression controls are delivered before operator palettes',async()=>{
  const page=new Page(),form=page.add('div','MF;TF-1;WizrdMCF'),base='MF;TF-1;WizrdMCF;';
  for(let i=0;i<70;i++)page.add('button',base+'CalcDataWizard;btnOperator'+i,'operator '+i,undefined,form);
  const next=page.add('button',base+'btnNext','Далее',undefined,form);
  const edit=page.add('button',base+'CalcDataWizard;btnExprEdit','',undefined,form);
  const row=page.add('td',base+'CalcDataWizard;colExpressionName_Amount','Amount',undefined,form);
  const raw=await page.execute({mode:'observe'}),pages=createObservationPages(),first=pages.retain(raw);
  for(const target of [next,edit,row]) {
    const record=first.output.ui.elements.find(e=>e.tid===target.getAttribute('data-tid'));
    assert.ok(record,'essential control was not delivered');assert.ok(record.allowed_actions.includes('click'));
    assert.doesNotThrow(()=>pages.assertIssued(first.output.observation_id,{ref:record.ref}));
  }
  assert.ok(first.output.page.next_cursor,'operator palette remains available on later pages');
});

test('text import draft settings preserve exact null marker and reject ambiguous editors',async()=>{
  const page=new Page(),base='MF;TF-1;WizrdMCF',form=page.add('div',base);
  page.add('div',base+';ImportTextFileParamsWizard;edtValueNull','',undefined,form);
  const owner=page.add('div',base+';ImportTextFileParamsWizard;edtValueNull;ValueControl','',undefined,form);
  const input=page.add('input',null,'',undefined,owner);input.value='\\N';
  let settings=(await page.observe()).wizard.settings;
  assert.equal(settings.applied_verified,false);assert.equal(settings.fields.null_marker.value,'\\N');
  assert.equal(settings.fields.null_marker.value_length_utf16,2);assert.equal(settings.fields.delimiter.status,'unobserved');
  input.value='x'.repeat(257);settings=(await page.observe()).wizard.settings;
  assert.equal(settings.fields.null_marker.truncated,true);assert.equal(settings.fields.null_marker.value.length,256);
  page.add('input',null,'',undefined,owner);settings=(await page.observe()).wizard.settings;
  assert.equal(settings.fields.null_marker.status,'ambiguous');assert.equal(settings.fields.null_marker.value,undefined);
});

test('import settings preserve blank and whitespace values and exclude hidden or password inputs',async()=>{
  const page=new Page(),base='MF;TF-1;WizrdMCF',form=page.add('div',base);
  page.add('div',base+';ImportTextFileParamsWizard;edtValueNull','',undefined,form);
  const owner=page.add('div',base+';ImportTextFileParamsWizard;edtDelimiterChar;ValueControl','',undefined,form);
  const input=page.add('input',null,'',undefined,owner);
  assert.equal((await page.observe()).wizard.settings.fields.delimiter.value,'');
  input.value='\t ';input.readOnly=true;
  let field=(await page.observe()).wizard.settings.fields.delimiter;
  assert.equal(field.value,'\t ');assert.equal(field.read_only,true);
  input.disabled=true;field=(await page.observe()).wizard.settings.fields.delimiter;
  assert.equal(field.enabled,false);
  input.attrs.type='password';field=(await page.observe()).wizard.settings.fields.delimiter;
  assert.equal(field.status,'unobserved');assert.equal(field.value,undefined);
  input.attrs.type='text';input.style.display='none';
  assert.equal((await page.observe()).wizard.settings.fields.delimiter.status,'unobserved');
});

test('import wizard exposes detection mode and analysis rows only when natively observed',async()=>{
  const page=new Page(),base='MF;TF-1;WizrdMCF',form=page.add('div',base),p=base+';ImportTextFileParamsWizard;';
  page.add('div',p+'edtValueNull','',undefined,form);
  const nullOwner=page.add('div',p+'edtValueNull;ValueControl','',undefined,form);page.add('input',null,'',undefined,nullOwner).value='NULL';
  let fields=(await page.observe()).wizard.settings.fields;
  assert.equal(Object.hasOwn(fields,'auto_detect_columns'),false);assert.equal(Object.hasOwn(fields,'analysis_rows'),false);
  const mode=page.add('div',p+'cbbAutoDetectColumnsMode;ValueControl','',undefined,form),modeInput=page.add('input',null,'',undefined,mode);modeInput.value='Только новые';modeInput.readOnly=true;
  const rows=page.add('div',p+'ColumnDefsTuning;seReadRowCount','',undefined,form),rowsInput=page.add('input',null,'',undefined,rows);rowsInput.value='25';
  const snapshot=await page.observe();fields=snapshot.wizard.settings.fields;
  assert.equal(fields.auto_detect_columns.value,'Только новые');assert.equal(fields.auto_detect_columns.status,'observed');
  assert.equal(fields.analysis_rows.value,'25');assert.equal(fields.analysis_rows.enabled,true);
  assert.ok(snapshot.ui.elements.some(e=>e.wizard_field?.name==='analysis_rows'&&e.allowed_actions.includes('set_wizard_field')));
  assert.ok(!snapshot.ui.elements.some(e=>e.wizard_field?.name==='auto_detect_columns'));
  rowsInput.value='many';fields=(await page.observe()).wizard.settings.fields;assert.equal(Object.hasOwn(fields,'analysis_rows'),false);
});

function importFormatField(page) {
  page.waitForTimeout=async ms=>{page.clock.advance(ms);};
  page.context.innerWidth=1000;page.context.innerHeight=800;
  const base='MF;TF-1;WizrdMCF',form=page.add('div',base);
  page.add('div',base+';ImportTextFileParamsWizard;edtValueNull','',undefined,form);
  const owner=page.add('div',base+';ImportTextFileParamsWizard;edtValueNull;ValueControl','',undefined,form);
  const input=page.add('input',null,'',undefined,owner);input.value='old';
  return {form,owner,input};
}

async function importFormatBatchFixture() {
  const page=new Page(), {form,input}=importFormatField(page);
  const box={x:250,y:100,width:100,height:25};
  const owner=page.add('div',form.getAttribute('data-tid')+';ImportTextFileParamsWizard;edtDelimiterChar;ValueControl','',box,form);
  const delimiter=page.add('input',null,'',box,owner);
  delimiter.value=',';
  const node={verified:true,surface:'wizard',document_id:'doc',workflow_id:'wf',node_id:'node',tid:form.getAttribute('data-tid')};
  const primitive=vm.runInContext('('+workspaceUiCapability.toString()+')',page.context);
  const run=options=>primitive(page,{expected_build:build,expected_origin:origin,kind:'workspace-ui',
    prepared_node_context:{node,workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},...options},async()=>structuredClone(node));
  const snapshot=(await run({mode:'observe'})).output;
  const field=(name,text)=>({ref:snapshot.wizard.settings.fields[name].input_ref,text});
  const action={verb:'set_wizard_fields',fields:[field('delimiter',';'),field('null_marker','\\N')]};
  const act=()=>run({mode:'act',snapshot,action});
  return {page,form,input,delimiter,act,node,snapshot,action,run};
}

test('the private validator binds batch fields, order and values to the observed page',async()=>{
  const {snapshot,action,node}=await importFormatBatchFixture();
  snapshot.wizard.owner_context={status:'observed'};
  assert.doesNotThrow(()=>validateNodeUiAction(action,snapshot,node));
  assert.throws(()=>validateUiAction(action,snapshot),/Unsupported/);
  assert.throws(()=>validateNodeUiAction(action,snapshot),/prepared owner/);
  for(const change of [
    a=>a.fields.reverse(),
    a=>a.fields[1]=a.fields[0],
    a=>a.fields[1].text='NULL',
    a=>a.fields[1].text='x'.repeat(257),
    a=>a.fields[1].ref='ui-foreign',
    (_,s)=>s.wizard.settings.fields.null_marker.owner_ref='ui-foreign',
    (_,s)=>s.wizard.settings.fields.null_marker.truncated=true,
    (_,s)=>s.wizard.owner_context.status='unknown',
    (_,s)=>s.prepared_node_context.surface='graph'
  ]){
    const changedAction=clone(action),changedSnapshot=clone(snapshot);
    change(changedAction,changedSnapshot);
    assert.throws(()=>validateNodeUiAction(changedAction,changedSnapshot,node));
  }
});

test('an owned import page verifies each individual format edit',async()=>{
  const {page,delimiter,input,run,snapshot}=await importFormatBatchFixture();
  const writes=[];
  page.onPress=(key,element)=>{if(key==='Tab')writes.push(element);};
  const setField=(snapshot,name,text)=>run({mode:'act',snapshot,
    action:{verb:'set_wizard_field',ref:snapshot.wizard.settings.fields[name].input_ref,text}});
  const first=await setField(snapshot,'delimiter',';');
  assert.equal(first.status,'SUCCEEDED',JSON.stringify(first.error));
  assert.equal(first.output.wizard.settings.fields.delimiter.value,';');
  assert.equal(first.output.wizard.settings.fields.null_marker.value,'old');
  assert.deepEqual(writes,[delimiter]);
  const result=await setField(first.output,'null_marker','\\N');
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.deepEqual(writes,[delimiter,input]);
  assert.equal(result.output.wizard.settings.fields.delimiter.value,';');
  assert.equal(result.output.wizard.settings.fields.null_marker.value,'\\N');
  for(const receipt of [first,result])
    assert.ok(receipt.trace.some(e=>e.event==='wizard_draft_value_verified'&&e.settings_applied===false));
});

for(const name of ['delimiter','null_marker'])test('an owned import page refuses final readback mismatch for '+name,async()=>{
  const {page,input,delimiter,act}=await importFormatBatchFixture();
  page.onPress=(key,element)=>{if(key==='Tab'&&element===input)(name==='delimiter'?delimiter:input).value='wrong';};
  const result=await act();
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.error.code,'WIZARD_FIELD_NOT_CONFIRMED');
  assert.match(result.error.message,new RegExp(name));
  assert.equal(page.events.filter(e=>e==='click').length,2);
  assert.ok(!result.trace.some(e=>e.event==='wizard_fields_verified'));
});

test('an owned import page confirms the delimiter before touching the next field',async()=>{
  const {page,input,delimiter,act}=await importFormatBatchFixture();
  page.onPress=(key,element)=>{if(key==='Tab'&&element===delimiter)delimiter.value='wrong';};
  const result=await act();
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.error.code,'WIZARD_FIELD_NOT_CONFIRMED');
  assert.match(result.error.message,/delimiter/);
  assert.equal(input.value,'old');
  assert.equal(page.events.filter(e=>e==='click').length,1);
});

test('an owned import page preserves a pending field changed by the application',async()=>{
  const {page,input,delimiter,act}=await importFormatBatchFixture();
  page.onPress=(key,element)=>{if(key==='Tab'&&element===delimiter)input.value='app choice';};
  const result=await act();
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.error.code,'WIZARD_CONTEXT_CHANGED');
  assert.equal(input.value,'app choice');
  assert.equal(page.events.filter(e=>e==='click').length,1);
});

test('an owned import page refuses a different signature for the next input',async()=>{
  const {page,input,delimiter,act}=await importFormatBatchFixture();
  page.onPress=(key,element)=>{if(key==='Tab'&&element===delimiter)input.attrs.name='foreign-input-signature';};
  const result=await act();
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.error.code,'UI_REFERENCE_STALE');
  assert.equal(input.value,'old');
  assert.equal(page.events.filter(e=>e==='click').length,1);
});

test('an owned import page rechecks native ownership after select all on the second field',async()=>{
  const {page,input,act,node}=await importFormatBatchFixture();
  page.onPress=(key,element)=>{if(key==='ControlOrMeta+A'&&element===input)node.node_id='foreign';};
  const result=await act();
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.error.code,'WIZARD_FIELD_CHANGED');
  assert.equal(input.value,'old');
  assert.equal(page.events.filter(e=>e==='keyboard_type').length,1);
});

for(const field of ['delimiter','null_marker'])test('an owned import page waits for consecutive quiet epochs after '+field,async()=>{
  const {page,input,delimiter,act}=await importFormatBatchFixture();
  const target=field==='delimiter'?delimiter:input;
  let waits=0,settling=false,waitsBeforeNext;
  page.onPress=(key,element)=>{
    if(key==='Tab'&&element===target){settling=true;target.value='transient';}
    if(key==='ControlOrMeta+A'&&element===input)waitsBeforeNext=waits;
  };
  page.waitForTimeout=async ms=>{
    page.clock.advance(ms);
    if(settling&&++waits===2){
      target.value=field==='delimiter'?';':'\\N';
      page.mutationObserver.pending.push({type:'attributes',attributeName:'class',target});
    }
  };
  const result=await act();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  if(field==='delimiter')assert.equal(waitsBeforeNext,4);
  else assert.equal(waits,4);
  assert.equal(result.trace.filter(e=>e.event==='wizard_fields_verified').length,1);
});

test('an owned import page stops before the next write when its native owner changes',async()=>{
  const {page,input,delimiter,act,node}=await importFormatBatchFixture();
  page.onPress=(key,element)=>{if(key==='Tab'&&element===delimiter)node.node_id='foreign';};
  const result=await act();
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.error.code,'WIZARD_CONTEXT_CHANGED');
  assert.equal(input.value,'old');
  assert.equal(page.events.filter(e=>e==='keyboard_type').length,1);
});

test('an owned import page rechecks a repainted next field without replaying a completed write',async()=>{
  const {page,input,delimiter,act}=await importFormatBatchFixture();
  let checks=0;
  page.beforeHandleGeometry=element=>{
    if(element===input&&++checks===2)
      page.mutationObserver.pending.push({type:'attributes',attributeName:'class',target:element});
  };
  const writes=[];
  page.onPress=(key,element)=>{if(key==='Tab')writes.push(element);};
  const result=await act();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.deepEqual(writes,[delimiter,input]);
  assert.equal(result.trace.filter(e=>e.event==='wizard_field_preflight_refreshed').length,1);
});

test('typed wizard field replacement confirms exact draft values without claiming apply',async()=>{
  for(const text of ['\\N','', '\t ']) {
    const page=new Page(),c=importFormatField(page),snapshot=await page.observe();
    const field=snapshot.ui.elements.find(e=>e.wizard_field?.name==='null_marker');
    assert.ok(field.allowed_actions.includes('set_wizard_field'));
    const result=await page.act({verb:'set_wizard_field',ref:field.ref,text},snapshot);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));assert.equal(c.input.value,text);
    assert.ok(result.trace.some(e=>e.event==='wizard_draft_value_verified' && e.settings_applied===false));
    assert.equal(result.output.wizard.settings.applied_verified,false);
  }
});

test('typed wizard field rejects stale values and invalid text before input',async()=>{
  const page=new Page(),c=importFormatField(page),snapshot=await page.observe();
  const field=snapshot.ui.elements.find(e=>e.wizard_field);
  c.input.value='externally changed';
  const result=await page.act({verb:'set_wizard_field',ref:field.ref,text:'new'},snapshot);
  assert.equal(result.status,'NOT_APPLIED');assert.deepEqual(page.events,[]);
  for(const text of ['x'.repeat(257),'a\nb','a\rb'])
    assert.throws(()=>validateUiAction({verb:'set_wizard_field',ref:field.ref,text}),/256/);
});

test('wizard replacement retains uncertainty on focus loss, ownership change and corrupt readback',async()=>{
  for(const mode of ['focus','owner','corrupt']) {
    const page=new Page(),c=importFormatField(page),snapshot=await page.observe();
    const field=snapshot.ui.elements.find(e=>e.wizard_field);
    const click=page.mouse.click;
    page.mouse.click=async(...args)=>{await click(...args);
      if(mode==='focus')page.document.activeElement=page.document.body;
      if(mode==='owner')c.form.attrs['data-tid']='MF;TF-1;PreviousWizard';
    };
    if(mode==='corrupt')page.keyboard.type=async()=>{c.input.value='wrong';};
    const result=await page.act({verb:'set_wizard_field',ref:field.ref,text:'new'},snapshot);
    assert.equal(result.status,'AMBIGUOUS',mode);
    assert.ok(!result.trace.some(e=>e.event==='wizard_draft_value_verified'));
    if(mode!=='corrupt')assert.equal(c.input.value,'old');
  }
});

test('satisfied wizard field issues no keyboard or click and read-only editor denies typed set',async()=>{
  const page=new Page(),c=importFormatField(page),snapshot=await page.observe();
  const field=snapshot.ui.elements.find(e=>e.wizard_field);
  const result=await page.act({verb:'set_wizard_field',ref:field.ref,text:'old'},snapshot);
  assert.equal(result.status,'SUCCEEDED');assert.equal(result.output.gesture_applied,false);
  assert.deepEqual(page.events,[]);
  c.input.readOnly=true;assert.ok(!(await page.observe()).ui.elements.some(e=>e.wizard_field));
});

function showWizardMessage(page,wizard) {
  const oldClass=wizard.attrs.class??'';
  wizard.attrs.class=oldClass+' bg-mask-message';
  wizard.attrs['bg-mask-text']='Fixture mask text';
  const dialog=page.add('div','msgbox','Fixture dialog text',{x:515,y:331,width:250,height:138});
  dialog.attrs.class='x-window x-message-box';
  const clearMask=()=>{
    wizard.attrs.class=oldClass;
    delete wizard.attrs['bg-mask-text'];
  };
  return {dialog,clearMask,close(){dialog.remove();clearMask();}};
}

async function assertWizardRefusalJournal(t, outcome) {
  const directory=await mkdtemp(join(tmpdir(),'wizard-refusal-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const record=createExecutionJournal({directory,metadata:{}});
  await record({phase:'node_step_completed',outcome});
  const saved=await readFile(join(directory,'execution-events.jsonl'),'utf8');
  assert.doesNotMatch(saved,/Fixture (?:dialog|mask) (?:title|text)/);
  const receipt=JSON.parse(saved).outcome;
  assert.equal(receipt.status,'AMBIGUOUS');
  assert.ok(receipt.output.wizard.root_ref);
  assert.equal(receipt.output.prepared_node_context.node_id,'node');
  assert.equal(receipt.output.ui.dialogs.length,1);
  assert.ok(receipt.output.ui.dialogs[0].ref);
  const refused=receipt.trace.find(e=>e.event==='wizard_readback_refused');
  assert.ok(refused.elapsed_ms>0&&refused.reads>1);
  assert.equal(refused.mask_present,true);
  assert.equal(refused.dialog_present,true);
}

test('import format batch budgets each post-write dialog separately within the operation deadline',async t=>{
  for(const deadline of [30000,23500])await t.test(String(deadline),async()=>{
    const {page,form,delimiter,input,snapshot,action,run}=await importFormatBatchFixture();
    const writes=[],closed=[];
    let popup,closeAt;
    page.onPress=(key,element)=>{
      if(key!=='Tab')return;
      writes.push(element);
      popup=showWizardMessage(page,form);
      closeAt=page.clock.Date.now()+12000;
    };
    page.waitForTimeout=async ms=>{
      page.clock.advance(ms);
      if(popup&&page.clock.Date.now()>=closeAt){
        popup.close();closed.push(page.clock.Date.now());popup=null;
      }
    };
    const result=await run({mode:'act',snapshot,action,settlement_timeout_ms:30000,deadline});
    assert.deepEqual(writes,[delimiter,input]);
    if(deadline===30000){
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
      assert.equal(closed.length,2);
      assert.equal(result.output.wizard.settings.fields.delimiter.value,';');
      assert.equal(result.output.wizard.settings.fields.null_marker.value,'\\N');
    }else{
      assert.equal(result.status,'AMBIGUOUS');
      assert.equal(closed.length,1);
      assert.equal(page.clock.Date.now(),deadline);
    }
  });
});

function wizardStepFixture(page,direction='next') {
  const base='MF;TF-1;WizrdMCF',form=page.add('div',base);
  const marker=page.add('div',base+';ImportTextFileParamsWizard;edtValueNull','',undefined,form);
  const button=page.add('button',base+(direction==='next'?';btnNext':';btnPrev'),'Step',undefined,form);
  const advance=()=>{marker.remove();page.add('div',base+';TuneDataSourceInputPortWizard;btnAddMappingColumn','',undefined,form);};
  return {base,form,marker,button,advance};
}

test('replacement type portal exposes only items owned by the selected field and split button',async()=>{
 for(const foreign of [false,true])for(const type of ['Int','Boolean']){
  const page=new Page(),c=wizardStepFixture(page),base=c.base+';ReplaceColumnsWizard;';
  page.context.innerWidth=1000;page.context.innerHeight=800;
  c.marker.attrs['data-tid']=base+'grdDataList;tbl';
  const grid=page.add('div',base+'grdDataList','',undefined,c.form);grid.id='replace-input';
  const button=page.add('a',base+'btnTypeChange','Изменить тип замены',undefined,c.form);button.id='replace-type';
  const menu=page.add('div',base+'btnTypeChange;mn','',{x:200,y:150,width:200,height:160});menu.id='replace-menu';
  const item=page.add('div',base+'itmTypeChange'+type,'Целый',{x:220,y:180,width:160,height:24},menu);item.id='replace-integer';item.attrs.role='menuitemcheckbox';
  const selected={isModel:true,internalId:'field',data:{Name:'Code',ReplaceMode:1}},nativeMenu={el:{dom:foreign?{}:menu}};
  const components={
   'replace-input':{el:{dom:grid},getSelectionModel:()=>({getSelection:()=>[selected]}),getStore:()=>({getData:()=>({items:[selected]})})},
   'replace-type':{el:{dom:button},menu:nativeMenu},
   'replace-integer':{el:{dom:item},ownerCt:nativeMenu},
  };
  page.context.Ext={getCmp:id=>components[id]};
  const roots=(await page.execute({mode:'observe',discover_roots:true})).output;
  const root=roots.ui.elements.find(e=>e.tid===base+'btnTypeChange;mn');assert.ok(root);
  const observed=(await page.execute({mode:'observe',root_ref:root.ref})).output;
  const control=observed.ui.elements.find(e=>e.tid===base+'itmTypeChange'+type);
  if(foreign)assert.equal(control?.replacement_field,undefined);
  else{assert.equal(control?.replacement_field?.field_key,'Code');assert.ok(control.allowed_actions.includes('click'),JSON.stringify(control));}
 }
});

for(const mode of ['owned','hidden','foreign','transient'])
test('Python Next reports only a stable error from the owned wizard: '+mode,async()=>{
 const page=new Page(),c=wizardStepFixture(page);
 c.marker.attrs['data-tid']=c.base+';PythonCodeWizard;cmpCodeCM';
 const snapshot=await page.observe(),button=snapshot.ui.elements.find(e=>e.wizard_step);
 let error,waits=0;
 const click=page.mouse.click;
 page.mouse.click=async(...args)=>{
  await click(...args);
  error=page.add('button',c.base+';btnError','Подробнее',undefined,mode==='foreign'?undefined:c.form);
  error.attrs['data-qtip']='Исполняемый файл python3 не найден';
  if(mode==='hidden')error.style.display='none';
 };
 page.waitForTimeout=async ms=>{
  page.clock.advance(ms);waits++;
  if(mode==='transient'&&waits===1){error.remove();c.marker.remove();page.add('div',c.base+';DoneWizard;edtDisplayName','',undefined,c.form);}
 };
 const result=await page.act({verb:'wizard_step',ref:button.ref,expected_stage:'done'},snapshot);
 assert.equal(page.events.filter(e=>e==='click').length,1);
 if(mode==='owned'){
  assert.equal(result.error.code,'WIZARD_PYTHON_VALIDATION_FAILED');
  assert.equal(result.error.message,'Исполняемый файл python3 не найден');
  assert.equal(waits,1);
 }else if(mode==='transient')assert.equal(result.status,'SUCCEEDED');
 else assert.equal(result.error.code,'WIZARD_STEP_NOT_CONFIRMED');
});

test('the calculator page does not walk its list of incoming fields',async()=>{
 // Live, 272 fields: every one is drawn, 7 elements each, and the names are read from the list's own store.
 const page=new Page(),c=wizardStepFixture(page);c.marker.attrs['data-tid']=c.base+';CalcDataWizard;btnAddExpr';
 const list=page.add('div',c.base+';CalcDataWizard;grdFields;tbl','',undefined,c.form);
 for(let i=0;i<6500;i++)page.add('span',null,'',undefined,list);
 const {output,error}=await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
  {expected_build:build,expected_origin:origin,mode:'observe',prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1'}}},
  async()=>({verified:true,document_id:'doc',workflow_id:'wf',node_id:'node',surface:'wizard',tid:c.base}));
 assert.equal(error,null);assert.equal(output.wizard.stage,'calculator');
 assert.ok(output.ui.elements.some(e=>e.tid===c.base+';CalcDataWizard;btnAddExpr'));
 assert.ok(output.scan.visited_elements<100);
});

test('calculator Preview rejects a native formula error before Next or Done',async()=>{
 const page=new Page(),c=wizardStepFixture(page);
 c.marker.attrs['data-tid']=c.base+';CalcDataWizard;btnAddExpr';
 page.add('button',c.base+';CalcDataWizard;btnPreview','Предпросмотр',{x:20,y:20,width:90,height:24},c.form);
 const execute=options=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
  {expected_build:build,expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1'}},...options},
  async()=>({verified:true,document_id:'doc',workflow_id:'wf',node_id:'node',surface:'wizard',tid:c.base}));
 const snapshot=(await execute({mode:'observe'})).output,button=snapshot.ui.elements.find(e=>e.tid.endsWith(';btnPreview'));
 const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);
  page.add('button',c.base+';btnError','Error',undefined,c.form).attrs['data-qtip']='Ошибка в выражении Revenue: неожиданное завершение выражения';};
 page.waitForTimeout=async ms=>page.clock.advance(ms);
 const result=await execute({mode:'act',snapshot,action:{verb:'click',ref:button.ref}});
 assert.equal(result.error?.code,'WIZARD_CALCULATOR_VALIDATION_FAILED');
 assert.match(result.error.message,/Revenue/);
 assert.ok(result.trace.some(e=>e.event==='wizard_calculator_validation_failed'));
 assert.equal(page.events.filter(e=>e==='click').length,1);
 assert.equal(result.output.wizard.stage,'calculator');
});

test('calculator Preview accepts only its native modal and closes with an observed ref',async()=>{
 // long_owned_loading: Loginom computes a heavy preview under its busy mask on the wizard longer than 60 reads.
 // regex_warnings (sp1 №8): an uncompilable regex pattern warns on every preview row, far beyond 4096 characters;
 // many_warnings: long data warnings on 300 rows are not formula errors.
 // wide: run 09a, a formula over 24 fields. The preview draws each of them in every row, beyond the scan budget.
 for(const fault of ['none','wide','heavy','owned_loading','long_owned_loading','foreign_loading','console_error','regex_warnings','many_warnings','foreign_form','foreign_owner','loading','incomplete']) {
  const page=new Page(),c=wizardStepFixture(page);c.marker.attrs['data-tid']=c.base+';CalcDataWizard';c.marker.id='calc-page';
  page.add('button',c.base+';CalcDataWizard;btnAddExpr','',undefined,c.marker);
  page.add('button',c.base+';CalcDataWizard;btnPreview','Предпросмотр',{x:20,y:20,width:90,height:24},c.marker);
  const model={},view={el:{dom:c.marker}},components={'calc-page':view};
  class CalcDataWizard{};
  const controller=Object.assign(new CalcDataWizard(),{FWizardForm:model});
  model.FWizardItems={FItems:[{FPages:[view],FWizard:controller}]};
  page.app.Application={FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:model}})}}}}};
  page.context.Ext={getCmp:id=>components[id]};
  page.context.bg.TBGCodeConsoleMessageType={cmtWarning:1,cmtError:2};
  const execute=options=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1'}},...options},
   async()=>({verified:true,document_id:'doc',workflow_id:'wf',node_id:'node',surface:'wizard',tid:c.base}));
  const snapshot=(await execute({mode:'observe'})).output,button=snapshot.ui.elements.find(e=>e.tid.endsWith(';btnPreview'));
  let popup,loading=false,loadingMessage;const evaluate=page.evaluate.bind(page);
  page.evaluate=async(fn,args)=>{
   if(fault==='heavy'&&popup&&args&&Object.hasOwn(args,'discoverRoots')&&!args.discoverRoots
    &&args.rootRef!==page.context[Symbol.for('loginom-dock.workspace-ui.identity.v1')]?.ids.get(popup))
    return {ui_read_failure:{code:'UI_SCAN_LIMIT',limit_kind:'time',scan_stage:'controls'}};
   return evaluate(fn,args);
  };
  const showPreview=()=>{
   popup=page.add('div',c.base+';CalcPreviewForm','',{x:100,y:100,width:600,height:400});popup.id='preview';popup.attrs.class='x-window';
   page.add('div',c.base+';CalcPreviewForm;p.h;close','',{x:650,y:110,width:30,height:30},popup).attrs.class='x-tool';
   if(fault==='wide'){
    for(const name of ['grdPreview','grdVars','CodeConsole']){
     const grid=page.add('div',c.base+';CalcPreviewForm;'+name,'',{x:110,y:140,width:580,height:150},popup);
     for(let i=0;i<25*270;i++)page.add('td',null,'7',undefined,grid);
    }
   }
   const warn=Text=>({isModel:true,data:{Text,MessageType:1}});
   const records=fault==='console_error'?[{isModel:true,data:{Text:'Revenue: неверный аргумент',MessageType:2}}]
    :fault==='regex_warnings'?Array.from({length:120},(_,i)=>warn(`Ошибка вычисления выражения "Флаг ${i%3}", строка ${Math.floor(i/3)} входного набора (Regular expression compile error at offset 3: unrecognized character after (? or (?- ${'x'.repeat(300)})`))
    :fault==='many_warnings'?Array.from({length:300},(_,i)=>warn(`Ошибка вычисления выражения "Дата", строка ${i} входного набора (Неверный формат даты ${'x'.repeat(300)})`)):[];
   const previewView={el:{dom:popup}},store={isLoading:()=>fault==='loading',getData:()=>({items:records}),getCount:()=>fault==='incomplete'?1:records.length};
   const form={FView:previewView,FCodeConsole:{FConsoleStore:store}};previewView.Controller=form;
   controller.FPreviewForm=form;components.preview=previewView;
   if(fault==='foreign_form')previewView.Controller={};
   if(fault==='foreign_owner')controller.FWizardForm={};
  };
  const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);
   if(popup){popup.remove();return;}
   if(['owned_loading','long_owned_loading','foreign_loading'].includes(fault)){
    loading=true;c.form.attrs.class='bg-mask-message';
    // The stand observed one busy mask on the wizard root for the whole heavy computation.
    if(fault==='long_owned_loading')return;
    loadingMessage=page.add('div',null,'Loading',undefined,fault==='owned_loading'?c.form:undefined);loadingMessage.attrs.class='x-mask-msg';return;
   }
   showPreview();
  };
  let waits=0;
  page.waitForTimeout=async ms=>{page.clock.advance(ms);
   if(loading&&(fault!=='long_owned_loading'||++waits>=80)){loading=false;c.form.attrs.class='';loadingMessage?.remove();showPreview();}
  };
  const result=await execute({mode:'act',snapshot,action:{verb:'click',ref:button.ref},
   // The node procedure passes the operation deadline to a click in an observed wizard.
   ...(fault==='long_owned_loading'&&{deadline:page.context.Date.now()+600000,settlement_timeout_ms:600000})});
  const settles=['none','wide','heavy','owned_loading','long_owned_loading','many_warnings'].includes(fault);
  assert.equal(result.status,settles?'SUCCEEDED':'AMBIGUOUS',fault+JSON.stringify(result.error));
  assert.equal(page.events.filter(e=>e==='click').length,1);
  if(fault==='wide')assert.ok(result.output.scan.omitted_regions.includes('preview_data_cells')&&result.output.scan.visited_elements<200);
  if(fault==='console_error') {
   assert.equal(result.error.code,'WIZARD_CALCULATOR_VALIDATION_FAILED');
   assert.equal(result.output.wizard.calculator_validation.source,'loginom_calculator_preview_console');
  }
  if(fault==='regex_warnings') {
   assert.equal(result.error.code,'WIZARD_CALCULATOR_VALIDATION_FAILED');
   const message=result.output.wizard.calculator_validation.message;
   assert.deepEqual(message.split('\n').map(line=>/"(Флаг \d)"/.exec(line)?.[1]),['Флаг 0','Флаг 1','Флаг 2']);
   assert.ok(message.length<=4096&&message.includes('Regular expression compile error'));
  }
  if(!settles)continue;
  const close=result.output.ui.elements.find(e=>e.tid.endsWith(';CalcPreviewForm;p.h;close'));
  const closed=await execute({mode:'act',snapshot:result.output,action:{verb:'click',ref:close.ref}});
  assert.equal(closed.status,'SUCCEEDED',JSON.stringify(closed.error));
  assert.equal(closed.output.wizard.calculator_preview.status,'absent');
 }
});

test('LAB-2775 calculator Preview preserves the live parse error and omits the modal text from the journal',async t=>{
 for(const tid of ['msgbox','msgbox-1','msgbox-12']) for(const fault of ['none','foreign_message','other_field','changed_owner']) {
  const page=new Page(),c=wizardStepFixture(page);c.marker.attrs['data-tid']=c.base+';CalcDataWizard;btnAddExpr';
  page.add('button',c.base+';CalcDataWizard;btnPreview','Предпросмотр',{x:20,y:20,width:90,height:24},c.form);
  // Journal C: native preview reports the malformed quoted id expression.
  const message='Loginom '+build+' Настройка прервана 1. Ошибка разбора выражения "id" 1.1. Некорректный символ "\\ " Технические подробности OK';
  const components={};page.context.Ext={getCmp:id=>components[id]};let dialog;
  const execute=options=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1'}},...options},
   async()=>({verified:true,document_id:'doc',workflow_id:'wf',node_id:'node',surface:'wizard',tid:c.base}));
  const snapshot=(await execute({mode:'observe'})).output;
  snapshot.node_calculator={verified:true,expressions:[{name:fault==='other_field'?'Other':'id',
   formula:String.raw`Val(RegExMatchedSubExp("\"id\":([0-9]+)", Values, 1))`}]};
  const button=snapshot.ui.elements.find(e=>e.tid.endsWith(';btnPreview')),click=page.mouse.click;
  page.mouse.click=async(...args)=>{await click(...args);
   if(dialog){dialog.remove();return;}
   dialog=page.add('div',tid,'',{x:300,y:200,width:400,height:200});dialog.attrs.class='x-window x-message-box';dialog.id='error-box';dialog.innerText=message;
   page.add('h1',null,'Loginom '+build,undefined,dialog).attrs.role='heading';
   page.add('div',null,message,undefined,dialog);
   page.add('a',tid+';tlb;ok','OK',{x:450,y:350,width:60,height:30},dialog);
   const box={el:{dom:dialog}};components['error-box']=fault==='changed_owner'?{}:box;
   page.context.bg.ext={errormessage:{ErrorMsg:{FInstance:{FMessageBox:fault==='foreign_message'?{}:box}}}};
  };
  page.waitForTimeout=async ms=>page.clock.advance(ms);
  const result=await execute({mode:'act',snapshot,action:{verb:'click',ref:button.ref}});
  assert.equal(result.error.code,fault==='none'?'WIZARD_CALCULATOR_VALIDATION_FAILED':'WIZARD_CALCULATOR_PREVIEW_NOT_CONFIRMED',fault+JSON.stringify(result.error));
  assert.equal(page.events.filter(e=>e==='click').length,fault==='none'?2:1);
  if(fault==='none') {
   assert.equal(result.output.wizard.calculator_validation.field_name,'id');
   assert.equal(result.output.wizard.calculator_validation.message,message);
   assert.equal(result.output.ui.dialogs.length,0);
   if(tid==='msgbox') {
    assert.equal(result.error.message,message);
    assert.equal(result.trace.filter(entry=>entry.message===message).length,2);
    const directory=await mkdtemp(join(tmpdir(),'calculator-refusal-journal-'));
    t.after(()=>rm(directory,{recursive:true,force:true}));
    await createExecutionJournal({directory,metadata:{}})({phase:'node_step_completed',outcome:result});
    const json=await readFile(join(directory,'execution-events.jsonl'),'utf8');
    const saved=JSON.parse(json).outcome;
    assert.equal(saved.status,'AMBIGUOUS');
    assert.equal(saved.error.code,'WIZARD_CALCULATOR_VALIDATION_FAILED');
    assert.equal(saved.output.wizard.calculator_validation.field_name,'id');
    assert.ok(saved.trace.some(entry=>entry.event==='wizard_calculator_preview_error_dismissed'));
    assert.doesNotMatch(json,/Ошибка разбора выражения|Технические подробности/);
   }
  }
 }
});

// Hunt run 03b, 2026-12-27: the message box was still repainting when the step checked the document before OK. The box stayed
// open, the step had no result and the person was asked to close it by hand.
for(const fault of ['repaints','hint','never_settles','other_text','other_box'])test('Preview parse-error msgbox is looked at again while it repaints: '+fault,async()=>{
 const page=new Page(),c=wizardStepFixture(page);c.marker.attrs['data-tid']=c.base+';CalcDataWizard;btnAddExpr';
 page.add('button',c.base+';CalcDataWizard;btnPreview','Предпросмотр',{x:20,y:20,width:90,height:24},c.form);
 const message='Loginom '+build+' Настройка прервана 1. Ошибка разбора выражения "id" 1.1. Неизвестная функция Технические подробности OK';
 const components={};page.context.Ext={getCmp:id=>components[id]};let dialog,ok,looks=0,hint;
 const execute=options=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
  {expected_build:build,expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1'}},...options},
  async()=>({verified:true,document_id:'doc',workflow_id:'wf',node_id:'node',surface:'wizard',tid:c.base}));
 const snapshot=(await execute({mode:'observe'})).output;snapshot.node_calculator={verified:true,expressions:[{name:'id',formula:'UpperCase(X)'}]};
 const button=snapshot.ui.elements.find(e=>e.tid.endsWith(';btnPreview')),click=page.mouse.click;
 const show=text=>{
  dialog=page.add('div','msgbox','',{x:300,y:200,width:400,height:200});dialog.attrs.class='x-window x-message-box';dialog.id='error-box';dialog.innerText=text;
  page.add('h1',null,'Loginom '+build,undefined,dialog).attrs.role='heading';page.add('div',null,text,undefined,dialog);
  ok=page.add('a','msgbox;tlb;ok','OK',{x:450,y:350,width:60,height:30},dialog);
  const box={el:{dom:dialog}};components['error-box']=box;page.context.bg.ext={errormessage:{ErrorMsg:{FInstance:{FMessageBox:box}}}};
 };
 page.mouse.click=async(...args)=>{await click(...args);if(dialog)dialog.remove();else{show(message);if(fault==='hint')hint=page.add('div','ttip','',{...ok.box});}};
 page.beforeHandleGeometry=element=>{
  if(element!==ok)return;
  looks++;
  if(fault==='repaints'&&looks<=3||fault==='never_settles')page.mutationObserver.pending.push({});
  if(fault==='other_text')dialog.innerText=message.replace('"id"','"other"');
  if(fault==='other_box'){dialog.remove();show(message);}
  if(fault==='hint'&&looks===2)hint.remove();
 };
 page.waitForTimeout=async ms=>page.clock.advance(ms);
 const result=await execute({mode:'act',snapshot,action:{verb:'click',ref:button.ref}}),clicks=page.events.filter(e=>e==='click').length;
 if(['repaints','hint'].includes(fault)){
  assert.equal(result.error.code,'WIZARD_CALCULATOR_VALIDATION_FAILED',JSON.stringify(result.error));assert.equal(result.error.message,message);
  assert.equal(clicks,2);assert.equal(result.output.ui.dialogs.length,0);
 }else{
  assert.equal(result.status,'AMBIGUOUS');assert.equal(clicks,1);assert.equal(result.output.ui.dialogs.length,1);
  assert.notEqual(result.error.code,'WIZARD_CALCULATOR_VALIDATION_FAILED');if(fault==='never_settles'){assert.equal(result.error.code,'UI_EPOCH_CHANGED');assert.equal(looks,10);}
 }
});

test('observed Preview parse-error msgbox is read and dismissed before a typed refusal',async()=>{
 for(const tid of ['msgbox','msgbox-1','msgbox-12']) for(const fault of ['none','display_label','ambiguous_label','foreign_message','other_field','changed_owner']) {
  const page=new Page(),c=wizardStepFixture(page);c.marker.attrs['data-tid']=c.base+';CalcDataWizard;btnAddExpr';
  page.add('button',c.base+';CalcDataWizard;btnPreview','Предпросмотр',{x:20,y:20,width:90,height:24},c.form);
  const usesLabel=['display_label','ambiguous_label'].includes(fault);
  const label='Стандартная ошибка доли A';
  const message='Loginom '+build+' Настройка прервана 1. Ошибка разбора выражения "'+(usesLabel?label:'id')+'" 1.1. Неправильно расставлены скобки Технические подробности OK';
  const components={};page.context.Ext={getCmp:id=>components[id]};let dialog;
  const execute=options=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1'}},...options},
   async()=>({verified:true,document_id:'doc',workflow_id:'wf',node_id:'node',surface:'wizard',tid:c.base}));
  const snapshot=(await execute({mode:'observe'})).output;
  snapshot.node_calculator={verified:true,expressions:[{name:usesLabel?'se_A':fault==='other_field'?'Other':'id',label,
   formula:'Sqrt(1/2'},...(fault==='ambiguous_label'?[{name:'se_B',label,formula:'Sqrt(1/3)'}]:[])]};
  const button=snapshot.ui.elements.find(e=>e.tid.endsWith(';btnPreview')),click=page.mouse.click;
  page.mouse.click=async(...args)=>{await click(...args);
   if(dialog){dialog.remove();return;}
   dialog=page.add('div',tid,'',{x:300,y:200,width:400,height:200});dialog.attrs.class='x-window x-message-box';dialog.id='error-box';dialog.innerText=message;
   page.add('h1',null,'Loginom '+build,undefined,dialog).attrs.role='heading';
   page.add('div',null,message,undefined,dialog);
   page.add('a',tid+';tlb;ok','OK',{x:450,y:350,width:60,height:30},dialog);
   const box={el:{dom:dialog}};components['error-box']=fault==='changed_owner'?{}:box;
   page.context.bg.ext={errormessage:{ErrorMsg:{FInstance:{FMessageBox:fault==='foreign_message'?{}:box}}}};
  };
  page.waitForTimeout=async ms=>page.clock.advance(ms);
  const result=await execute({mode:'act',snapshot,action:{verb:'click',ref:button.ref}});
  const owned=['none','display_label'].includes(fault);
  assert.equal(result.error.code,owned?'WIZARD_CALCULATOR_VALIDATION_FAILED':'WIZARD_CALCULATOR_PREVIEW_NOT_CONFIRMED',fault+JSON.stringify(result.error));
  assert.equal(page.events.filter(e=>e==='click').length,owned?2:1);
  if(owned) {
   assert.equal(result.output.wizard.calculator_validation.field_name,usesLabel?'se_A':'id');
   assert.equal(result.output.wizard.calculator_validation.message,message);
   assert.equal(result.output.ui.dialogs.length,0);
  }
 }
});

test('wizard step clicks once and verifies only the requested stage in the same form',async()=>{
  for(const direction of ['next','previous']) {
    const page=new Page(),c=wizardStepFixture(page,direction),snapshot=await page.observe();
    page.waitForTimeout=async ms=>{page.clock.advance(ms);};
    const button=snapshot.ui.elements.find(e=>e.wizard_step);
    assert.equal(button.wizard_step.direction,direction);
    const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);c.advance();};
    const result=await page.act({verb:'wizard_step',ref:button.ref,expected_stage:'input_mapping'},snapshot);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    assert.equal(page.events.filter(e=>e==='click').length,1);
    assert.ok(result.trace.some(e=>e.event==='wizard_step_verified' && e.to_stage==='input_mapping' && e.settings_applied===false));
    assert.equal(result.output.verification_required,true);
  }
});

// Hunt run 09a, 27.12.2026: after the last long measure Loginom showed its whole text in a hint, and the hint lay over the middle
// of «Далее». The observation proved another point of the button, so the button counted as free, and the step kept trying the middle.
for(const covered of ['middle','late','whole'])test('a wizard step presses its button at the observed visible point under a hint: '+covered,async()=>{
  const page=new Page(),c=wizardStepFixture(page);Object.assign(page.context,{innerWidth:1000,innerHeight:800});
  c.button.box={x:600,y:300,width:120,height:140};
  const hint=page.add('div',null,'Методы агрегации для Средняя цена товара по всем складам за месяц:Сумма',{x:300,y:covered==='whole'?300:350,width:420,height:covered==='whole'?140:30});
  const snapshot=await page.observe(),button=snapshot.ui.elements.find(e=>e.wizard_step);
  if(covered==='whole')assert.equal(button.interaction.state,'point_not_observed');
  else assert.deepEqual(clone(button.interaction),{state:'point_observed',point:{x:660,y:335}});
  if(covered==='late')page.beforeHandleGeometry=element=>{if(element===c.button)Object.assign(hint.box,{y:300,height:140});};
  page.waitForTimeout=async ms=>{page.clock.advance(ms);};
  const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);c.advance();};
  const result=covered==='whole'?null:await page.act({verb:'wizard_step',ref:button.ref,expected_stage:'input_mapping'},snapshot);
  if(covered==='middle'){
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    assert.deepEqual(page.clickedPoints,[{x:660,y:335,clickCount:1}]);
  }else{
    if(result){assert.equal(result.status,'NOT_APPLIED');assert.equal(result.error.code,'UI_REFERENCE_OBSCURED');assert.equal(result.effect_possible,false);}
    assert.deepEqual(page.clickedPoints,[]);
  }
});

test('beside its middle a control is pressed only on itself, never on another control inside it',async()=>{
  for(const inner of ['icon','own text']) {
    const page=new Page(),c=wizardStepFixture(page);Object.assign(page.context,{innerWidth:1000,innerHeight:800});
    const row=page.add('div',c.base+';btnRow','Выручка',{x:300,y:300,width:200,height:40},c.form);
    page.add(inner==='icon'?'img':'span',null,'',{x:330,y:300,width:40,height:40},row);
    page.add('div',null,'',{x:371,y:300,width:200,height:40});
    const snapshot=await page.observe(),element=snapshot.ui.elements.find(e=>e.tid===row.attrs['data-tid']);
    assert.deepEqual(clone(element.interaction),{state:'point_observed',point:{x:350,y:320}});
    const result=await page.act({verb:'click',ref:element.ref},snapshot);
    assert.equal(result.status,inner==='icon'?'NOT_APPLIED':'SUCCEEDED',JSON.stringify(result.error));
    assert.deepEqual(page.clickedPoints,inner==='icon'?[]:[{x:350,y:320,clickCount:1}]);
  }
});

test('supported transforms accept only owned conditional destinations after one click',async()=>{
 for(const marker of [';CalcDataWizard;btnAddExpr',';GroupDataWizard;grdUsedFields;tbl',';SortingWizard;SortingColumnCollection;grdSorting;tbl',';ReplaceColumnsWizard;grdDataList;tbl',';ReformColumnsWizard;grdTargetColumns;tbl'])for(const destination of ['done','output_mapping','input_mapping']) {
  const page=new Page(),c=wizardStepFixture(page);c.marker.attrs['data-tid']=c.base+marker;
  const snapshot=await page.observe(),button=snapshot.ui.elements.find(e=>e.wizard_step);
  page.waitForTimeout=async ms=>{page.clock.advance(ms);};const click=page.mouse.click;
  page.mouse.click=async(...args)=>{await click(...args);c.marker.remove();page.add('div',c.base+(destination==='done'?';DoneWizard;edtDisplayName':destination==='output_mapping'?';DerivedDataSourceMappingEngineOutputPortWizard;btnAddMappingColumn':';TuneDataSourceInputPortWizard;btnAddMappingColumn'),'',undefined,c.form);};
  const result=await page.act({verb:'wizard_step',ref:button.ref,expected_stage:['output_mapping','done']},snapshot);
  assert.equal(result.status,destination==='input_mapping'?'AMBIGUOUS':'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(page.events.filter(e=>e==='click').length,1);
 }
 const page=new Page();wizardStepFixture(page);const s=await page.observe(),b=s.ui.elements.find(e=>e.wizard_step);
 assert.throws(()=>validateUiAction({verb:'wizard_step',ref:b.ref,expected_stage:['output_mapping','done']},s),/supported transform/);
});

test('JSON tree conditional Next reaches only its owned tree output mapping or done',async()=>{
 for(const destination of ['done','tree_output_mapping','input_mapping']){
  const page=new Page(),c=wizardStepFixture(page);c.marker.attrs['data-tid']=c.base+';JSONToTreeWizard;pedSourceColumn';
  const snapshot=await page.observe(),button=snapshot.ui.elements.find(e=>e.wizard_step);
  assert.equal(snapshot.wizard.stage,'json_tree');
  page.waitForTimeout=async ms=>page.clock.advance(ms);const click=page.mouse.click;
  page.mouse.click=async(...args)=>{await click(...args);c.marker.remove();
   const marker=destination==='done'?';DoneWizard;edtDisplayName':destination==='tree_output_mapping'?';DataTreeNodesMappingEngineOutputPortWizard':';TuneDataSourceInputPortWizard;btnAddMappingColumn';
   page.add('div',c.base+marker,'',undefined,c.form);
  };
  const result=await page.act({verb:'wizard_step',ref:button.ref,expected_stage:['tree_output_mapping','done']},snapshot);
  assert.equal(result.status,destination==='input_mapping'?'AMBIGUOUS':'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(page.events.filter(e=>e==='click').length,1);
 }
 const page=new Page(),c=wizardStepFixture(page);c.marker.attrs['data-tid']=c.base+';CalcDataWizard;btnAddExpr';
 const snapshot=await page.observe(),button=snapshot.ui.elements.find(e=>e.wizard_step);
 assert.throws(()=>validateUiAction({verb:'wizard_step',ref:button.ref,expected_stage:['tree_output_mapping','done']},snapshot),/JSON tree/);
});

test('wizard transition waits through a transient mask without repeating its click',async()=>{
  const page=new Page(),c=wizardStepFixture(page),snapshot=await page.observe();
  const button=snapshot.ui.elements.find(e=>e.wizard_step);let mask,waits=0;
  const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);c.advance();
    mask=page.add('div',null,'Processing');mask.attrs.class='bg-mask-message';};
  page.waitForTimeout=async ms=>{page.clock.advance(ms);waits++;mask.remove();};
  const result=await page.act({verb:'wizard_step',ref:button.ref,expected_stage:'input_mapping'},snapshot);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));assert.equal(waits,4);
  assert.equal(page.events.filter(e=>e==='click').length,1);
});

test('D74 bound wizard step waits for its own mask within the gesture and operation deadlines',async()=>{
 for(const fault of [null,'foreign_mask','foreign_node','gesture_expired','operation_expired']) {
  const page=new Page(),c=wizardStepFixture(page);let waits=0;
  const reader=async()=>({verified:true,document_id:'doc',workflow_id:'wf',node_id:fault==='foreign_node'&&waits?'other':'node',surface:'wizard',tid:c.base});
  const execute=options=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1'}},...options},reader);
  const snapshot=(await execute({mode:'observe'})).output,button=snapshot.ui.elements.find(e=>e.wizard_step),click=page.mouse.click;
  page.mouse.click=async(...a)=>{await click(...a);c.advance();c.form.attrs.class='bg-mask-message';};
  page.waitForTimeout=async ms=>{page.clock.advance(ms);waits++;
   if(!fault&&waits===64)c.form.attrs.class='';
   if(fault==='foreign_mask'&&waits===1)page.add('div','foreign-mask','Loading').attrs.class='x-mask-msg';
  };
  const r=await execute({mode:'act',opening_timeout_ms:fault==='operation_expired'?10000:120000,
   action:{verb:'wizard_step',ref:button.ref,expected_stage:'input_mapping'},snapshot});
  assert.equal(r.status,fault?'AMBIGUOUS':'SUCCEEDED',fault+JSON.stringify(r.error));
  assert.equal(page.events.filter(e=>e==='click').length,1);
  if(!fault)assert.ok(r.trace.some(e=>e.event==='ui_mask_wait_finished'&&e.elapsed_ms===16000));
  if(fault==='gesture_expired')assert.equal(r.error.code,'WIZARD_STEP_NOT_CONFIRMED');
  if(fault==='operation_expired')assert.equal(r.error.code,'UI_DEADLINE_EXCEEDED');
 }
});

test('D74 configure waits for a late owned mask then requires a fresh pre-gesture observation',async()=>{
 const page=new Page(),c=wizardStepFixture(page);let waits=0,late=false;
 const reader=async()=>({verified:true,document_id:'doc',workflow_id:'wf',node_id:'node',surface:'wizard',tid:c.base});
 const execute=options=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
  {expected_build:build,expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1'}},...options},reader);
 const snapshot=(await execute({mode:'observe'})).output,button=snapshot.ui.elements.find(e=>e.wizard_step);
 const hit=page.document.elementFromPoint.bind(page.document);
 page.document.elementFromPoint=(x,y)=>{if(late){c.form.attrs.class='bg-mask-message';late=false;return c.form;}return hit(x,y);};
 const evaluate=page.evaluate.bind(page);page.evaluate=async(fn,arg)=>{const out=await evaluate(fn,arg);if(arg?.discoverRoots===false&&!page.events.includes('click'))late=true;return out;};
 page.waitForTimeout=async ms=>{page.clock.advance(ms);if(++waits===100)c.form.attrs.class='';};
 const r=await execute({mode:'act',settlement_timeout_ms:120000,action:{verb:'click',ref:button.ref},snapshot});
 assert.equal(r.status,'NOT_APPLIED');assert.equal(r.error.code,'UI_EPOCH_CHANGED',JSON.stringify(r.error));
 assert.equal(r.effect_possible,false);assert.equal(page.events.filter(e=>e==='click').length,0);
 assert.ok(r.trace.some(e=>e.event==='ui_mask_wait_finished'&&e.elapsed_ms>=25000));
});

test('wizard step waits for delayed layout epochs and bounds a continuously changing destination',async()=>{
  for(const mode of ['delayed','continuous','replaced']) {
    const page=new Page(),c=wizardStepFixture(page),snapshot=await page.observe();
    const button=snapshot.ui.elements.find(e=>e.wizard_step);let waits=0;
    const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);c.advance();};
    page.waitForTimeout=async ms=>{page.clock.advance(ms);
      waits++;
      if(mode==='continuous' || mode==='delayed' && waits<=2)page.mutationObserver.callback([{}]);
      if(mode==='replaced' && waits===1){c.form.remove();wizardStepFixture(page).advance();}
    };
    const result=await page.act({verb:'wizard_step',ref:button.ref,expected_stage:'input_mapping'},snapshot);
    assert.equal(result.status,mode==='delayed'?'SUCCEEDED':'AMBIGUOUS',JSON.stringify(result.error));
    assert.equal(page.events.filter(e=>e==='click').length,1);
    if(mode==='delayed'){
      assert.equal(waits,5);assert.ok(result.trace.some(e=>e.event==='wizard_step_settled' && e.quiet_samples===3));
      assert.equal(result.output.dom_epoch.revision,snapshot.dom_epoch.revision+2);
    } else {
      assert.equal(result.error.code,mode==='continuous'?'WIZARD_STEP_NOT_SETTLED':'WIZARD_STEP_NOT_CONFIRMED');
      assert.ok(waits<=12);assert.ok(!result.trace.some(e=>e.event==='wizard_step_verified'));
    }
  }
});

test('wizard step never confirms an unchanged stage, a closed form or its replacement',async()=>{
  for(const mode of ['unchanged','closed','replacement']) {
    const page=new Page(),c=wizardStepFixture(page),snapshot=await page.observe();
    const button=snapshot.ui.elements.find(e=>e.wizard_step);let waits=0;
    const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);
      if(mode==='closed')c.form.remove();
      if(mode==='replacement'){c.form.remove();const replacement=wizardStepFixture(page);replacement.advance();}
    };
    page.waitForTimeout=async ms=>{page.clock.advance(ms);waits++;};
    const result=await page.act({verb:'wizard_step',ref:button.ref,expected_stage:'input_mapping'},snapshot);
    assert.equal(result.status,'AMBIGUOUS',mode);assert.equal(result.error.code,'WIZARD_STEP_NOT_CONFIRMED');
    assert.equal(page.events.filter(e=>e==='click').length,1);assert.ok(waits<=24);
    assert.ok(!result.trace.some(e=>e.event==='wizard_step_verified'));
  }
});

test('wizard destination is verified after its post-gesture modal clears',async()=>{
  const page=new Page(),c=wizardStepFixture(page),snapshot=await page.observe();
  const button=snapshot.ui.elements.find(e=>e.wizard_step);
  let popup,elapsed=0;
  const click=page.mouse.click;
  page.mouse.click=async(...args)=>{await click(...args);c.advance();popup=showWizardMessage(page,c.form);};
  page.waitForTimeout=async ms=>{page.clock.advance(ms);elapsed+=ms;if(elapsed>=5000)popup.close();};
  const result=await page.act({verb:'wizard_step',ref:button.ref,expected_stage:'input_mapping'},snapshot);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.wizard.stage,'input_mapping');
  assert.ok(result.trace.some(e=>e.event==='wizard_step_settled'&&e.quiet_samples===3));
  assert.deepEqual(page.events,['click']);
});

test('wizard step does not persist the text of a blocking post-gesture dialog',async t=>{
  const page=new Page(),c=wizardStepFixture(page);
  const node={verified:true,surface:'wizard',document_id:'doc',workflow_id:'wf',node_id:'node',tid:c.base};
  const binding={node,workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}};
  const primitive=vm.runInContext('('+workspaceUiCapability.toString()+')',page.context);
  const run=options=>primitive(page,{expected_build:build,expected_origin:origin,prepared_node_context:binding,...options},
    async()=>structuredClone(node));
  const snapshot=(await run({mode:'observe'})).output;
  const button=snapshot.ui.elements.find(e=>e.wizard_step);
  const click=page.mouse.click;
  page.mouse.click=async(...args)=>{
    await click(...args);c.advance();
    const {dialog}=showWizardMessage(page,c.form);
    dialog.attrs['aria-label']='Fixture dialog title';
  };
  page.waitForTimeout=async ms=>page.clock.advance(ms);
  const result=await run({mode:'act',snapshot,settlement_timeout_ms:30000,
    action:{verb:'wizard_step',ref:button.ref,expected_stage:'input_mapping'}});
  assert.equal(result.error?.code,'WIZARD_STEP_NOT_CONFIRMED');
  assert.deepEqual(page.events,['click']);
  await assertWizardRefusalJournal(t,result);
});

test('wizard step rejects unsupported destinations and changed original form before input',async()=>{
  const page=new Page(),c=wizardStepFixture(page),snapshot=await page.observe();
  const button=snapshot.ui.elements.find(e=>e.wizard_step);
  assert.throws(()=>validateUiAction({verb:'wizard_step',ref:button.ref,expected_stage:'arbitrary'}),/recognized/);
  assert.throws(()=>validateUiAction({verb:'wizard_step',ref:button.ref,expected_stage:'text_import_format'},snapshot),/different/);
  c.advance();
  const result=await page.act({verb:'wizard_step',ref:button.ref,expected_stage:'input_mapping'},snapshot);
  assert.equal(result.status,'NOT_APPLIED');assert.deepEqual(page.events,[]);
});

function importCombo(page) {
  const c=importFormatField(page),ownerTid=c.owner.getAttribute('data-tid');
  const picker=page.add('div',ownerTid+';trg_picker','▼',undefined,c.owner);
  const list=page.add('div',ownerTid+';boundlist','',{x:200,y:200,width:160,height:60});
  const option=page.add('div',ownerTid+';boundlist;NULL','NULL',{x:205,y:205,width:140,height:20},list);
  return {...c,picker,list,option};
}

test('wizard combo option is bound to its field and confirms the displayed selection',async()=>{
  const page=new Page(),c=importCombo(page),snapshot=await page.observe();
  const option=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option');
  assert.equal(option.wizard_combo.field.name,'null_marker');
  const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);c.input.value='NULL';c.list.remove();};
  const result=await page.act({verb:'select_wizard_option',ref:option.ref},snapshot);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.ok(result.trace.some(e=>e.event==='wizard_option_verified' && e.settings_applied===false));
  assert.deepEqual(page.events,['click']);
});

test('export header waits for delayed readback after one click and refuses a replacement field',async()=>{
 for(const fault of ['none','wrong_value','replaced_input','transient_modal']){
  const page=new Page(),wizard=page.add('div','MF;TF-1;WizrdMCF'),base='MF;TF-1;WizrdMCF;ExportTextFilePreviewWizard;';
  const switches=new Map(),inputs={};let headerOwner;
  for(const [key,value] of [['edtDelimiterChar','Запятая'],['edtCodePage','UTF-8 (65001)'],['edtLineEnding','Unix (LF)'],['edtCaptionType','Метки полей']]){
   const wrapper=page.add('div',base+key,'',undefined,wizard);
   const owner=page.add('div',base+key+';ValueControl','',undefined,wrapper),input=page.add('input',null,'',undefined,owner);input.value=value;inputs[key]=input;
   const sw=page.add('div',base+key+';SwitchButton','',undefined,wizard);sw.id='switch-'+key;switches.set(sw.id,{pressed:false});
   if(key==='edtCaptionType')headerOwner=owner;
  }
  page.context.Ext={getCmp:id=>switches.get(id)};
  const ownerTid=headerOwner.getAttribute('data-tid'),list=page.add('div',ownerTid+';boundlist','',{x:200,y:200,width:180,height:60});
  page.add('div',ownerTid+';boundlist;Имена_полей','Имена полей',{x:205,y:205,width:170,height:20},list);
  const snapshot=await page.observe(),option=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option');
  assert.equal(snapshot.wizard.stage,'text_export_format');assert.equal(option.wizard_combo.field.name,'header');
  let popup,elapsed=0;
  const click=page.mouse.click;page.mouse.click=async(...args)=>{
   await click(...args);list.remove();
   if(fault==='transient_modal'){inputs.edtCaptionType.value='Имена полей';popup=showWizardMessage(page,wizard);}
  };
  let waits=0;page.waitForTimeout=async ms=>{page.clock.advance(ms);elapsed+=ms;
   if(popup&&elapsed>=5000)popup.close();
   if(++waits===1){
   if(fault==='replaced_input'){inputs.edtCaptionType.remove();page.add('input',null,'',undefined,headerOwner).value='Имена полей';}
   else if(fault==='none')inputs.edtCaptionType.value='Имена полей';
  }};
  const result=await page.act({verb:'select_wizard_option',ref:option.ref},snapshot);
  assert.equal(result.status,['none','transient_modal'].includes(fault)?'SUCCEEDED':'AMBIGUOUS',JSON.stringify(result.error));
  assert.equal(page.events.filter(e=>e==='click').length,1);assert.ok(waits>0);
 }
});

test('wizard combo binding survives a narrow floating list read without scanning background',async()=>{
  const page=new Page(),c=importCombo(page),snapshot=await page.observe();
  const listRef=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option').wizard_combo.list_ref;
  const result=await page.execute({mode:'observe',root_ref:listRef});
  assert.equal(result.status,'SUCCEEDED');
  assert.ok(result.output.ui.elements.some(e=>e.allowed_actions.includes('select_wizard_option')));
  assert.equal(result.output.wizard.settings.fields.null_marker.value,'old');
  const option=result.output.ui.elements.find(e=>e.wizard_combo?.kind==='option');
  const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);c.input.value='NULL';c.list.remove();};
  const selected=await page.act({verb:'select_wizard_option',ref:option.ref},result.output);
  assert.equal(selected.status,'SUCCEEDED',JSON.stringify(selected.error));
});

test('wizard option refuses a moved or disabled owner and does not confirm a different input',async()=>{
  for(const mode of ['disabled','reparent','wrong-value','replaced-input']) {
    const page=new Page(),c=importCombo(page),snapshot=await page.observe();
    const option=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option');
    if(mode==='disabled')c.input.disabled=true;
    if(mode==='reparent')page.document.body.append(c.option); // loses exact list containment
    const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);
      if(mode==='replaced-input'){c.input.remove();page.add('input',null,'',undefined,c.owner).value='NULL';}
    };
    const result=await page.act({verb:'select_wizard_option',ref:option.ref},snapshot);
    assert.equal(result.status,['disabled','reparent'].includes(mode)?'NOT_APPLIED':'AMBIGUOUS',mode);
    assert.ok(!result.trace.some(e=>e.event==='wizard_option_verified'));
  }
});

test('wizard field enforces observed native maxlength before typing a dropdown label',async()=>{
  const page=new Page(),c=importFormatField(page);c.input.attrs.maxlength='1';
  const snapshot=await page.observe(),field=snapshot.ui.elements.find(e=>e.wizard_field);
  assert.equal(field.wizard_field.max_length_utf16,1);
  assert.throws(()=>validateUiAction({verb:'set_wizard_field',ref:field.ref,text:'Точка с запятой'},snapshot),/native input limit/);
  assert.doesNotThrow(()=>validateUiAction({verb:'set_wizard_field',ref:field.ref,text:';'},snapshot));
  assert.deepEqual(page.events,[]);
});


test('root discovery delivers the owned floating import list ahead of background tables',async()=>{
  const page=new Page();for(let i=0;i<80;i++)page.add('table','Background;Table'+i);
  const c=importCombo(page),out=await page.execute({mode:'observe',discover_roots:true});
  assert.equal(out.status,'SUCCEEDED');
  assert.equal(out.output.ui.elements[0].tid,c.form.getAttribute('data-tid'));
  assert.equal(out.output.ui.elements[1].tid,c.list.getAttribute('data-tid'));
});


test('mutation diagnostics distinguish cursor styles without ignoring any epoch change',async()=>{
  const page=new Page(),button=page.add('button','Safe;btnAction','Act');
  const before=await page.observe(),target=before.ui.elements.find(e=>e.tid==='Safe;btnAction');
  const cursor=new Element('div',{class:'CodeMirror-cursor'});
  page.mutationObserver.pending.push({type:'attributes',attributeName:'style',target:cursor},
    {type:'attributes',attributeName:'style',target:button},{type:'characterData'},
    {type:'attributes',attributeName:'value'},{type:'childList'});
  const result=await page.act({verb:'click',ref:target.ref},before);
  assert.equal(result.status,'NOT_APPLIED');assert.equal(result.error.code,'UI_EPOCH_CHANGED');
  assert.equal(result.output.dom_epoch.revision,5);
  assert.deepEqual(result.output.scan.mutation_counts,{cursor_style:1,other_style:1,attributes:1,child_list:1,text:1,other:0,unclassified:0,ignored_cursor_blink:0});
  assert.deepEqual(page.events,[]);
});

test('mutation classification caps work while epoch counts every record',async()=>{
  const page=new Page();await page.observe();
  const records=Array.from({length:500},()=>({type:'childList'}));
  page.mutationObserver.callback(records);
  const after=await page.observe();
  assert.equal(after.dom_epoch.revision,500);
  assert.equal(after.scan.mutation_counts.child_list,128);
  assert.equal(after.scan.mutation_counts.unclassified,372);
});


test('owned Calculator cursor visibility blinking does not stale an unrelated checked control',async()=>{
  const page=new Page(),c=calculatorDocument(page);
  const cursor=page.add('div',null,'',{x:0,y:0,width:0,height:0},c.wrapper);cursor.attrs.class='CodeMirror-cursors';
  const button=page.add('button','Safe;btnAction','Act',{x:800,y:700,width:50,height:20});
  const before=await page.observe(),target=before.ui.elements.find(e=>e.tid==='Safe;btnAction');
  cursor.attrs.style='';
  page.mutationObserver.pending.push({type:'attributes',attributeName:'style',target:cursor,oldValue:''},
    {type:'attributes',attributeName:'style',target:cursor,oldValue:'visibility: hidden;'});
  const result=await page.act({verb:'click',ref:target.ref},before);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.dom_epoch.revision,before.dom_epoch.revision);
  assert.equal(result.output.scan.mutation_counts.ignored_cursor_blink,2);
  assert.deepEqual(page.events,['click']);
});

test('LAB-862 variables calculator Next tolerates only cursor visibility and settles its owned Done page',async()=>{
 for(const fault of [null,'geometry-aba','individual','unowned','content','foreign','wrapper','changing-done']) {
  const page=new Page(),c=wizardStepFixture(page),editor=calculatorDocument(page,'NULL');
  c.button.box={x:800,y:700,width:50,height:20};
  c.marker.attrs['data-tid']=c.base+';CalcVariablesWizard;btnAddExpr';
  editor.editor.attrs['data-tid']=c.base+';CalcVariablesWizard;cmpExpression';
  const cursor=page.add('div',null,'',{x:0,y:0,width:0,height:0},fault==='unowned'?page.document.body:editor.wrapper);
  cursor.attrs.class=fault==='individual'?'CodeMirror-cursor':'CodeMirror-cursors';cursor.attrs.style='';
  if(fault==='wrapper')editor.wrapper.CodeMirror.getWrapperElement=()=>editor.editor;
  const snapshot=await page.observe(),next=snapshot.ui.elements.find(e=>e.wizard_step);
  assert.equal(snapshot.wizard.stage,'variables_calculator');
  // LAB-862 r1:63/65, 68/70, 73/75: only cursor_style advances by one.
  page.mutationObserver.pending.push({type:fault==='content'?'childList':'attributes',attributeName:'style',target:cursor,oldValue:'visibility: hidden;'});
  if(fault==='geometry-aba')page.mutationObserver.pending.push({type:'attributes',attributeName:'style',target:cursor,oldValue:'left: 100px;'});
  if(fault==='foreign')page.mutationObserver.pending.push({type:'attributes',attributeName:'title',target:c.form});
  const click=page.mouse.click;let waits=0;
  page.mouse.click=async(...args)=>{await click(...args);c.marker.remove();editor.editor.remove();
   page.add('div',c.base+';DoneWizard;edtDisplayName','',undefined,c.form);
   page.mutationObserver.callback([{type:'childList',target:c.form}]);};
  page.waitForTimeout=async ms=>{page.clock.advance(ms);waits++;
   if(waits<=2||fault==='changing-done')page.mutationObserver.callback([{type:'attributes',attributeName:'style',target:c.form}]);};
  const result=await page.act({verb:'wizard_step',ref:next.ref,expected_stage:'done'},snapshot);
  if(fault&&fault!=='changing-done') {
   assert.equal(result.status,'NOT_APPLIED',fault);assert.equal(result.error.code,'UI_EPOCH_CHANGED',fault);
   assert.deepEqual(page.events,[]);continue;
  }
  if(fault!=='changing-done')assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(page.events.filter(e=>e==='click').length,1);
  if(fault==='changing-done'){assert.equal(result.error.code,'WIZARD_STEP_NOT_SETTLED');continue;}
  assert.equal(result.output.wizard.stage,'done');assert.equal(waits,5);
  assert.equal(result.output.scan.mutation_counts.ignored_cursor_blink,1);
  assert.ok(result.trace.some(e=>e.event==='wizard_step_settled'&&e.quiet_samples===3));
 }
});

test('cursor exemption rejects geometry ABA, individual cursor styles and unowned containers',async()=>{
  for(const mode of ['geometry-aba','individual','unowned','content']) {
    const page=new Page(),c=calculatorDocument(page);
    const cursor=page.add('div',null,'',undefined,mode==='unowned'?page.document.body:c.wrapper);
    cursor.attrs.class=mode==='individual'?'CodeMirror-cursor':'CodeMirror-cursors';cursor.attrs.style='';
    const before=await page.observe();
    const records=[{type:mode==='content'?'childList':'attributes',attributeName:'style',target:cursor,oldValue:'visibility: hidden;'}];
    if(mode==='geometry-aba')records.push({type:'attributes',attributeName:'style',target:cursor,oldValue:'left: 100px;'});
    page.mutationObserver.callback(records);
    assert.ok((await page.observe()).dom_epoch.revision>before.dom_epoch.revision,mode);
  }
});


test('covered control reports only bounded blocker identities, without text or new refs',async()=>{
  const page=new Page();page.context.innerWidth=1000;page.context.innerHeight=800;
  const button=page.add('button','Safe;btnAction','Act');
  const overlay=page.add('div','Overlay;Panel','private unrelated content',button.box);
  const input=page.add('input',null,'',button.box,overlay);input.value='private value';
  const snapshot=await page.observe(),record=snapshot.ui.elements.find(e=>e.tid==='Safe;btnAction');
  assert.equal(record.interaction.state,'point_not_observed');
  assert.deepEqual(record.interaction.covering,[{tag:'input',tid:null,anchor_tid:'Overlay;Panel',role:null}]);
  assert.ok(!JSON.stringify(record.interaction).includes('private'));
  input.attrs.type='password';
  const redacted=(await page.observe()).ui.elements.find(e=>e.tid==='Safe;btnAction').interaction;
  assert.deepEqual(redacted.covering,[{redacted:true}]);
  overlay.remove();assert.equal((await page.observe()).ui.elements.find(e=>e.tid==='Safe;btnAction').interaction.state,'point_observed');
});


test('navigation trees expose named roots and guarded text/expander actions',async()=>{
  for(const prefix of ['MF','MF;TF-1']) {
    const page=new Page();
    for(let i=0;i<80;i++)page.add('table',null);
    const tree=page.add('div',prefix+';MapTreeForm;tree');
    const base=prefix+';MapTreeForm;colNavigation_Сервер>Пакеты>Package1';
    const label=page.add('span',base+';TreeText','Package1',{x:30,y:50,width:80,height:20},tree);
    page.add('img',base+';TreeExpander','',{x:10,y:50,width:20,height:20},tree);
    page.add('span',base+';NotAnAction','',undefined,tree);
    const roots=await page.execute({mode:'observe',discover_roots:true});
    assert.equal(roots.output.ui.elements[0].tid,prefix+';MapTreeForm;tree');
    assert.deepEqual(roots.output.ui.elements[0].allowed_actions,[]);
    const read=await page.execute({mode:'observe',root_ref:roots.output.ui.elements[0].ref});
    const snapshot=read.output,target=snapshot.ui.elements.find(e=>e.tid===base+';TreeText');
    assert.equal(target.label,'Package1');
    assert.ok(target.allowed_actions.includes('click'));
    assert.ok(snapshot.ui.elements.find(e=>e.tid===base+';TreeExpander').allowed_actions.includes('click'));
    assert.ok(!snapshot.ui.elements.some(e=>e.tid===base+';NotAnAction'));
    assert.equal((await page.act({verb:'click',ref:target.ref},snapshot)).status,'SUCCEEDED');
    label.remove();
    assert.equal((await page.act({verb:'click',ref:target.ref},snapshot)).status,'NOT_APPLIED');
  }
});

test('completed generic click rediscovers regions when its observed root closes',async()=>{
  for(const when of ['after','before','lost_reply']) {
    const page=new Page(),tree=page.add('div','MF;MapTreeForm;tree');
    page.add('span','MF;MapTreeForm;colNavigation_Сервер>Пакеты;TreeText','Пакеты',undefined,tree);
    const roots=await page.execute({mode:'observe',discover_roots:true});
    const root=roots.output.ui.elements.find(e=>e.tid==='MF;MapTreeForm;tree');
    const read=await page.execute({mode:'observe',root_ref:root.ref});
    const target=read.output.ui.elements.find(e=>e.label==='Пакеты');
    const click=page.mouse.click;
    page.mouse.click=async(...args)=>{await click(...args);tree.remove();if(when==='lost_reply')throw new Error('lost reply');};
    if(when==='before')tree.remove();
    const result=await page.act({verb:'click',ref:target.ref},read.output);
    assert.equal(result.status,when==='after'?'SUCCEEDED':when==='before'?'NOT_APPLIED':'AMBIGUOUS');
    assert.equal(page.clickedPoints.length,when==='before'?0:1);
    if(when==='after') {
      assert.equal(result.output.observation_kind,'roots');
      assert.equal(result.output.verification_required,true);
      assert.ok(result.output.ui.elements.every(e=>e.allowed_actions.length===0));
      assert.ok(result.trace.some(e=>e.event==='ui_root_closed_after_gesture'));
    }
  }
});

test('prepared graph control ranking bounds repeated DOM reads and refreshes uniqueness per observation',async()=>{
  const page=new Page({clock:fixtureClock().Date}),prefix='MF;TF-1;Graph;';
  const bodies=[];
  for(let i=0;i<8;i++){
    const label=i===0?'Партии; batches.csv':'Узел_'+i,tid=prefix+label;
    bodies.push(page.add('g',tid));
    page.add('span',tid+';Label;Label',label);
    page.add('g',tid+';Input_Data-0');page.add('g',tid+';Output_Data-0');
  }
  const reads=new Map();
  for(const element of page.document.all()){
    const get=element.getAttribute.bind(element);
    element.getAttribute=name=>{if(name==='data-tid')reads.set(element,(reads.get(element)??0)+1);return get(name);};
  }
  // Isolate the synchronous DOM reader; native context admission has its own suite.
  const observe=()=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
    {mode:'observe',expected_build:build,expected_origin:origin,
      prepared_node_context:{node:{node_id:'node-0'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}}},
    async()=>({verified:true,surface:'graph'}));
  const first=await observe();assert.equal(first.status,'SUCCEEDED');
  assert.equal(first.output.ui.elements.filter(e=>e.graph_node?.part==='body').length,8);
  assert.ok(Math.max(...reads.values())<200,'ranking must not rescan every graph element for every control');
  const tid=bodies[0].attrs['data-tid'];
  page.add('g',tid,'',undefined,bodies[0].parentElement);
  const second=await observe();assert.equal(second.status,'SUCCEEDED');
  assert.equal(second.output.ui.elements.some(e=>e.tid===tid&&e.graph_node),false);
});

test('graph paging retains identified node controls without anonymous SVG vertices',async()=>{
  const page=new Page();
  for(let i=0;i<70;i++)page.add('g','MF;TF-1;Graph;Vertex');
  for(const name of ['Источник','Расчёт','Итог']) {
    const body=page.add('g','MF;TF-1;Graph;'+name);
    page.add('span','MF;TF-1;Graph;'+name+';Label;Label',name,undefined,body);
  }
  page.add('g','MF;TF-1;Graph;Источник;Setting');
  const raw=await page.execute({mode:'observe'}),snapshot=raw.output,pages=createObservationPages();
  const first=pages.retain(raw,'graph');
  for(const name of ['Источник','Расчёт','Итог']) {
    const label=first.output.ui.elements.find(e=>e.graph_node?.node_label===name && e.graph_node.part==='label');
    assert.ok(label?.allowed_actions.includes('click'));
    assert.doesNotThrow(()=>pages.assertIssued(first.output.observation_id,{ref:label.ref}));
  }
  assert.equal(first.output.ui.elements[0].graph_node.part,'settings');
  assert.equal(first.output.ui.elements[1].graph_node.part,'body');
  assert.equal(snapshot.ui.elements.some(e=>e.tid==='MF;TF-1;Graph;Vertex'),false);
});

test('Calculator parameter dialog is read outside the wizard subtree with bounded ambiguity-safe fields',async()=>{
  const page=new Page(),wizard=page.add('div','MF;TF-1;WizrdMCF');
  page.add('button','MF;TF-1;WizrdMCF;CalcDataWizard;btnAddExpr','',undefined,wizard);
  const base='MF;TF-1;WizrdMCF;ExprDataEditForm',dialog=page.add('div',base);
  dialog.attrs.class='x-window';
  const inputs=[];
  for(const [key,value] of [['edtName','Amount'],['edtDisplayName','AmountAmount'],['cbxDataType','Вещественный']]) {
    const owner=page.add('div',base+';'+key,'',undefined,dialog),input=page.add('input',null,'',undefined,owner);input.value=value;inputs.push(input);
  }
  const roots=await page.execute({mode:'observe',discover_roots:true});
  const root=roots.output.ui.elements.find(e=>e.tid==='MF;TF-1;WizrdMCF');
  const read=await page.execute({mode:'observe',root_ref:root.ref});
  const params=read.output.wizard.expression_parameters;
  assert.equal(params.applied_verified,false);assert.equal(params.fields.name.value,'Amount');
  assert.equal(params.fields.label.value,'AmountAmount');assert.equal(params.fields.type_label.value,'Вещественный');
  inputs[1].value='x'.repeat(257);
  assert.equal((await page.observe()).wizard.expression_parameters.fields.label.truncated,true);
  inputs[0].attrs.type='password';
  assert.equal((await page.observe()).wizard.expression_parameters.fields.name.status,'unobserved');
  page.add('input',null,'',undefined,inputs[2].parentElement);
  assert.equal((await page.observe()).wizard.expression_parameters.fields.type_label.status,'ambiguous');
});

test('typed Calculator parameter editing binds dialog, selected row and exact draft values',async()=>{
  for(const variation of ['label','linked_name','wrong_label','selection_changed','type_changed','focus_lost']) {
    const page=new Page(),wizard=page.add('div','MF;TF-1;WizrdMCF');
    page.add('button','MF;TF-1;WizrdMCF;CalcDataWizard;btnAddExpr','',undefined,wizard);
    const row=page.add('table',null,'',undefined,wizard);row.attrs.class='x-grid-item-selected';
    const selected=page.add('td','MF;TF-1;WizrdMCF;CalcDataWizard;colExpressionName_Expr1','Expr1',undefined,row);
    const base='MF;TF-1;WizrdMCF;ExprDataEditForm',dialog=page.add('div',base);dialog.attrs.class='x-window';
    const inputs={};
    for(const [key,value] of [['edtName','Expr1'],['edtDisplayName','Expr1'],['cbxDataType','Вещественный']]) {
      const owner=page.add('div',base+';'+key,'',undefined,dialog),input=page.add('input',null,'',undefined,owner);input.value=value;input.box={x:300,y:200+Object.keys(inputs).length*40,width:100,height:25};inputs[key]=input;
    }
    const snapshot=await page.observe(),name=variation==='linked_name'?'name':'label';
    const target=snapshot.ui.elements.find(e=>e.wizard_field?.scope==='expression_parameter' && e.wizard_field.name===name);
    assert.ok(target);assert.ok(!snapshot.ui.elements.find(e=>e.ref===snapshot.wizard.expression_parameters.fields.type_label.input_ref).allowed_actions.includes('set_wizard_field'));
    const type=page.keyboard.type;
    page.onPress=(key)=>{if(key==='Tab' && variation==='linked_name')inputs.edtDisplayName.value=inputs.edtName.value;};
    page.keyboard.type=async(...args)=>{await type(...args);
      if(variation==='focus_lost')page.document.activeElement=page.document.body;
      if(variation==='wrong_label')inputs.edtDisplayName.value='AmountAmount';
      if(variation==='selection_changed')selected.attrs['data-tid']='MF;TF-1;WizrdMCF;CalcDataWizard;colExpressionName_Expr2';
      if(variation==='type_changed')inputs.cbxDataType.value='Целый';
    };
    const outcome=await page.act({verb:'set_wizard_field',ref:target.ref,text:'Amount'},snapshot);
    assert.equal(outcome.status,['label','linked_name'].includes(variation)?'SUCCEEDED':'AMBIGUOUS',variation+JSON.stringify(outcome.error));
    if(outcome.status==='SUCCEEDED') {
      assert.equal(outcome.output.wizard.expression_parameters.fields[name].value,'Amount');
      assert.equal(outcome.output.wizard.expression_parameters.applied_verified,false);
      assert.ok(outcome.trace.some(e=>e.event==='wizard_draft_value_verified' && e.scope==='expression_parameter'));
    }
  }
});

test('Calculator Apply confirms Token metadata without exposing sensitive controls or table values',async()=>{
  const {page,base,records}=calculatorManifestFixture(),r=records[0];
  page.waitForTimeout=async ms=>{page.clock.advance(ms);};
  const dialog=page.add('div',base+'ExprDataEditForm');dialog.attrs.class='x-window';
  for(const [key,value] of [['edtName','Token'],['edtDisplayName','Token'],['cbxDataType','Строковый']]) {
    const owner=page.add('div',base+'ExprDataEditForm;'+key,'',undefined,dialog);
    page.add('input',null,'',undefined,owner).value=value;
  }
  const button=page.add('button',base+'ExprDataEditForm;btnApply','Изменить',{x:600,y:400,width:90,height:25},dialog);
  const roots=await page.execute({mode:'observe',discover_roots:true});
  const root=roots.output.ui.elements.find(e=>e.tid===base+'ExprDataEditForm');
  const read=await page.execute({mode:'observe',root_ref:root.ref});
  const target=read.output.ui.elements.find(e=>e.tid===button.getAttribute('data-tid'));
  const click=page.mouse.click;
  page.mouse.click=async(...args)=>{await click(...args);dialog.remove();
    r.cell.attrs['data-tid']=base+'CalcDataWizard;colExpressionName_Token';r.cell.ownText='Token';
    r.label.attrs['data-tid']=base+'CalcDataWizard;colExpressionDisplayName_Token';r.label.ownText='Token';
    r.icon.attrs.class='bg-TBGDataType-dtString';
  };
  const outcome=await page.act({verb:'apply_expression_parameters',ref:target.ref},read.output);
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome.error));
  assert.deepEqual(Object.fromEntries(['name','label','type_label'].map(k=>[k,outcome.output.wizard.expression_selection[k]])),
    {name:'Token',label:'Token',type_label:'Строковый'});
  assert.equal(outcome.output.wizard.calculator_expressions.fields[0].name,'Token');
  assert.equal(outcome.output.wizard.calculator_expressions.settings_applied,false);
  assert.equal(page.clickedPoints.length,1);
  assert.ok(outcome.trace.some(e=>e.event==='expression_parameters_row_verified'&&e.node_settings_applied===false));
});

test('Calculator metadata exception retains secret attributes, editor, grid and active-tab guards',async()=>{
  for(const mode of ['valid','name','id','aria','autocomplete','ancestor','child','editable','input','link','foreign_grid','foreign_view','foreign_tab','duplicate','wrong_key','wrong_tag']) {
    const {page,base,records,grid}=calculatorManifestFixture(),r=records[0];
    r.cell.attrs['data-tid']=base+'CalcDataWizard;colExpressionName_Token';r.cell.ownText='Token';
    r.label.attrs['data-tid']=base+'CalcDataWizard;colExpressionDisplayName_Token';r.label.ownText='Token';
    if(['name','id','aria','autocomplete'].includes(mode))r.cell.attrs[mode==='aria'?'aria-label':mode]='secret';
    if(mode==='ancestor')r.row.attrs.name='password';
    if(mode==='child')page.add('span','secret','never-expose',undefined,r.cell);
    if(mode==='editable')r.cell.attrs.contenteditable='true';
    if(mode==='input')page.add('input',null,'',undefined,r.cell).attrs.type='password';
    if(mode==='link')page.add('a',null,'',undefined,r.cell).attrs.href='https://outside.test';
    if(mode==='foreign_grid')grid.attrs['data-tid']=base+'Foreign;tbl';
    if(mode==='foreign_view')r.row.attrs['data-boundview']='other';
    if(mode==='foreign_tab')page.tab.attrs.class='';
    if(mode==='duplicate')page.add('td',r.cell.attrs['data-tid'],'Token',undefined,r.tr);
    if(mode==='wrong_key')r.cell.ownText='Other';
    if(mode==='wrong_tag')r.cell.tagName='INPUT';
    const observed=await page.observe();
    assert.equal(observed.wizard.expression_selection?.status??'unobserved',mode==='valid'?'observed':'unobserved',mode);
    assert.equal(observed.wizard.calculator_expressions?.status??'unobserved',mode==='valid'?'rendered_expression_definitions':'unobserved',mode);
    assert.ok(!JSON.stringify(observed).includes('never-expose'),mode);
  }
});

test('expression apply checks the resulting selected row after its separate dialog closes',async()=>{
  for(const variation of ['success','delayed_mask','transient_modal','wrong_name','wrong_label','wrong_type','still_open','lost_reply','cancel_success','cancel_changed','cancel_replaced_row']) {
    const page=new Page(),wizard=page.add('div','MF;TF-1;WizrdMCF'),base='MF;TF-1;WizrdMCF;';
    page.add('button',base+'CalcDataWizard;btnAddExpr','',undefined,wizard);
    const row=page.add('table',null,'',undefined,wizard);row.attrs.class='x-grid-item-selected';
    const name=page.add('td',base+'CalcDataWizard;colExpressionName_Expr1','Expr1',undefined,row);
    const label=page.add('td',base+'CalcDataWizard;colExpressionDisplayName_Expr1','Expr1',undefined,row);
    const icon=page.add('div',null,'',undefined,name);icon.attrs.class='bg-TBGDataType-dtFloat';
    const dialog=page.add('div',base+'ExprDataEditForm');dialog.attrs.class='x-window';
    for(const [key,value] of [['edtName','Amount'],['edtDisplayName','Сумма'],['cbxDataType','Вещественный']]) {
      const owner=page.add('div',base+'ExprDataEditForm;'+key,'',undefined,dialog),input=page.add('input',null,'',undefined,owner);input.value=value;
    }
    const cancelling=variation.startsWith('cancel_'),verb=cancelling?'cancel_expression_parameters':'apply_expression_parameters';
    const button=page.add('button',base+'ExprDataEditForm;'+(cancelling?'btnCancel':'btnApply'),'Изменить',{x:600,y:400,width:90,height:25},dialog);
    const roots=await page.execute({mode:'observe',discover_roots:true});
    const root=roots.output.ui.elements.find(e=>e.tid===base+'ExprDataEditForm');
    const read=await page.execute({mode:'observe',root_ref:root.ref});
    const target=read.output.ui.elements.find(e=>e.tid===button.getAttribute('data-tid'));
    assert.ok(target.allowed_actions.includes(verb));
    const click=page.mouse.click;
    page.mouse.click=async(...args)=>{await click(...args);if(variation==='still_open')return;
      dialog.remove();
      if(cancelling){
        if(variation==='cancel_changed')label.ownText='Incorrect';
        if(variation==='cancel_replaced_row'){const replacement=page.add('table',null,'',undefined,wizard);replacement.attrs.class='x-grid-item-selected';name.remove();label.remove();replacement.append(name,label);row.remove();}
        return;
      }
      name.attrs['data-tid']=base+'CalcDataWizard;colExpressionName_Amount';name.ownText=variation==='wrong_name'?'Other':'Amount';
      label.attrs['data-tid']=base+'CalcDataWizard;colExpressionDisplayName_Amount';label.ownText=variation==='wrong_label'?'Other':'Сумма';
      if(variation==='wrong_type')icon.attrs.class='bg-TBGDataType-dtInteger';
      if(variation==='delayed_mask'){const mask=page.add('div',null,'Загрузка');mask.attrs.class='x-mask-msg';page.waitForTimeout=async ms=>{page.clock.advance(ms);mask.remove();};}
      if(variation==='transient_modal'){
        const popup=showWizardMessage(page,wizard);
        let elapsed=0;
        page.waitForTimeout=async ms=>{page.clock.advance(ms);elapsed+=ms;if(elapsed>=5000)popup.close();};
      }
      if(variation==='lost_reply')throw new Error('reply lost');
    };
    const outcome=await page.act({verb,ref:target.ref},read.output);
    assert.equal(outcome.status,['success','delayed_mask','transient_modal','cancel_success'].includes(variation)?'SUCCEEDED':'AMBIGUOUS',variation+JSON.stringify(outcome.error));
    assert.equal(page.clickedPoints.length,1);
    if(variation==='cancel_success')assert.ok(outcome.trace.some(e=>e.event==='expression_parameters_cancel_verified'));
    if(variation==='success')assert.ok(outcome.trace.some(e=>e.event==='expression_parameters_row_verified' && e.node_settings_applied===false));
  }
});


test('Calculator type selection reads the original form after closing a narrow list and rejects collateral changes',async()=>{
  for(const variation of ['success','background_mask','busy_mask','wrong_type','name_changed','selection_changed','replaced_input']) {
    const page=new Page(),wizard=page.add('div','MF;TF-1;WizrdMCF');
    page.add('button','MF;TF-1;WizrdMCF;CalcDataWizard;btnAddExpr','',undefined,wizard);
    const row=page.add('table',null,'',undefined,wizard);row.attrs.class='x-grid-item-selected';
    page.add('td','MF;TF-1;WizrdMCF;CalcDataWizard;colExpressionName_Expr1','Expr1',undefined,row);
    const base='MF;TF-1;WizrdMCF;ExprDataEditForm',dialog=page.add('div',base);dialog.attrs.class='x-window';
    const inputs={};let typeOwner;
    for(const [key,value] of [['edtName','Expr1'],['edtDisplayName','Expr1'],['cbxDataType','Вещественный']]) {
      const owner=page.add('div',base+';'+key,'',undefined,dialog),input=page.add('input',null,'',undefined,owner);
      input.value=value;input.box={x:300,y:200+Object.keys(inputs).length*40,width:100,height:25};inputs[key]=input;
      if(key==='cbxDataType')typeOwner=owner;
    }
    if(variation==='background_mask'){wizard.attrs.class='bg-mask-message';wizard.attrs['bg-mask-text']='Загрузка';}
    if(variation==='busy_mask')dialog.attrs.class='x-window bg-mask-message';
    const list=page.add('div',base+';cbxDataType;boundlist','',{x:500,y:300,width:150,height:60});
    page.add('div',base+';cbxDataType;boundlist;Целый','    Целый',{x:510,y:310,width:130,height:20},list);
    const snapshot=await page.observe(),initial=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option');
    assert.ok(initial);
    const narrow=await page.execute({mode:'observe',root_ref:initial.wizard_combo.list_ref});
    const option=narrow.output.ui.elements.find(e=>e.wizard_combo?.kind==='option');
    const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);list.remove();
      inputs.cbxDataType.value=variation==='wrong_type'?'Строковый':'Целый';
      if(variation==='name_changed')inputs.edtName.value='Other';
      if(variation==='selection_changed')row.attrs.class='';
      if(variation==='replaced_input'){inputs.cbxDataType.remove();page.add('input',null,'',undefined,typeOwner).value='Целый';}
    };
    const result=await page.act({verb:'select_wizard_option',ref:option.ref},narrow.output);
    assert.equal(result.status,['success','background_mask'].includes(variation)?'SUCCEEDED':variation==='busy_mask'?'NOT_APPLIED':'AMBIGUOUS',variation+JSON.stringify(result.error));
    if(variation==='busy_mask')assert.equal(result.error.code,'UI_MASKED');
    else if(!['success','background_mask'].includes(variation))assert.equal(result.error.code,'WIZARD_OPTION_NOT_CONFIRMED');
    assert.equal(page.events.filter(e=>e==='click').length,variation==='busy_mask'?0:1);
  }
});

test('wizard owner context uses bounded active-tab breadcrumbs and survives narrow wizard reads',async()=>{
  for(const mode of ['valid','duplicate','broken_chain','wrong_tab','no_wizard_icon','no_vendor_icon','port_owner','too_many','long_path']) {
    const page=new Page(),wizard=page.add('div','MF;TF-1;WizrdMCF');
    page.add('button','MF;TF-1;WizrdMCF;CalcDataWizard;btnAddExpr','',undefined,wizard);
    const tab=mode==='wrong_tab'?'MF;TF-2':'MF;TF-1';
    const panel=page.add('div',tab+';NavigationBar;NavigationPanel');
    const labels=['Сервер','Пакеты','Package1','Модуль1','Сценарий','Сумма','Настройка'];let path='';
    for(const [index,label] of labels.entries()) {
      path+=(index?'>':'')+(mode==='long_path'?'x'.repeat(220):label);
      const tid=tab+';cnrNaviMode;b.s_'+(mode==='broken_chain' && index===3?'Other':path);
      const crumb=page.add('a',tid,label,undefined,panel);
      if(index===4 && mode!=='port_owner')page.add('span',null,'',undefined,crumb).attrs.class='maptree-icon-workflow';
      if(index===5 && mode!=='no_vendor_icon')page.add('span',null,'',undefined,crumb).attrs.class='bg-vendor-icon-calcdata';
      if(index===6 && mode!=='no_wizard_icon')page.add('span',null,'',undefined,crumb).attrs.class='maptree-icon-wizard';
      if(index===5 && mode==='duplicate')page.add('a',tid,label,undefined,panel);
    }
    if(mode==='too_many')for(let i=0;i<33;i++)page.add('a',tab+';cnrNaviMode;b.s_extra'+i,'Extra',undefined,panel);
    const full=await page.observe();
    const wizardRef=full.wizard.root_ref;
    const narrow=await page.execute({mode:'observe',root_ref:wizardRef});
    assert.equal(narrow.status,'SUCCEEDED',mode);
    assert.deepEqual(narrow.output.wizard.owner_context,full.wizard.owner_context,mode);
    const context=narrow.output.wizard.owner_context;
    assert.equal(context.opening_verified,false);
    if(mode==='valid'){assert.equal(context.status,'observed');assert.equal(context.node.label,'Сумма');assert.equal(context.path.length,7);}
    else assert.notEqual(context.status,'observed',mode);
  }
});

test('typed wizard opening verifies node and workflow path after one settings click',async()=>{
  for(const mode of ['bound_begin_overflow_node','bound_begin_overflow_node_unbound','bound_begin_overflow_node_foreign','bound_begin_overflow_node_hidden','bound_begin_overflow_node_opacity','bound_begin_overflow_node_wrong_caption','bound_begin_overflow_node_no_icon','bound_begin_overflow','bound_begin_overflow_unbound','bound_begin_overflow_foreign','bound_begin_overflow_hidden','bound_begin_overflow_opacity','bound_begin_overflow_wrong_caption','bound_begin_overflow_no_icon','bound_begin_overflow_input_port','bound_begin_busy_import_preview','bound_begin_busy_import_preview_only','bound_begin_busy_import_preview_unbound','bound_begin_busy_import_preview_outside','bound_begin_busy_import_preview_duplicate','bound_begin_busy_import_preview_foreign','bound_begin_busy_import_preview_expired','bound_begin_busy_import_preview_wrong_owner','bound_begin_busy_import_preview_changed_stage','bound_begin_pending_long','bound_begin_busy_long','bound_begin_busy_expired','bound_begin_busy_foreign','bound_begin_busy_dialog','bound_begin_busy_wrong_owner','bound_begin_suffix','bound_begin_pending','bound_begin_lock','bound_begin_foreign','bound_begin_churn','success','clipped_settings','clipped_settings_covered','formatted_name','same_label_wrong_key','renamed_tab','replaced_tab','wrong_node','wrong_workflow','dialog','lost_reply',
    'stale_region','stale_origin','stale_document','stale_tab','stale_wrong_owner','stale_exhausted']) {
    const clock=fixtureClock(),page=new Page({clock:clock.Date}),base='MF;TF-1;',panel=page.add('div',base+'NavigationBar;NavigationPanel');
    let path='';
    for(const label of ['Сервер','Пакеты','Package1','Модуль1','Сценарий']) {
      path+=(path?'>':'')+label;
      const crumb=page.add('a',base+'cnrNaviMode;b.s_'+path,label,undefined,panel);
      if(label==='Сценарий')page.add('span',null,'',undefined,crumb).attrs.class='maptree-icon-workflow';
    }
    const nodeKey=mode==='bound_begin_suffix'?'Сумма@1':mode==='formatted_name'?'Quantity_Сумма_по_Region':'Сумма';
    const nodeLabel=mode==='formatted_name'?'Quantity, Сумма по Region':'Сумма';
    const graph=page.add('div',base+'ModelForm;cmpDiagram');
    const body=page.add('g',base+'Graph;'+nodeKey,'',undefined,graph);
    page.add('span',base+'Graph;'+nodeKey+';Label;Label',nodeLabel,undefined,body);
    page.add('g',base+'Graph;'+nodeKey+';Setting','',mode.startsWith('clipped_settings')?{x:500,y:86,width:24,height:24}:{x:500,y:300,width:30,height:30},graph);
    let pending=false,detached=null,waits=0,loading,preview;
    if(mode.startsWith('bound_begin_')) {
      let post=0;
      const reader=async()=>{const clicked=page.events.includes('click');if(clicked)post++;
        if(clicked&&(mode==='bound_begin_pending'&&post<=90||mode==='bound_begin_pending_long'&&post<=1300))return {verified:false,surface_pending:true};
        const graph=!clicked||mode==='bound_begin_churn'||post<=2;
        return {verified:true,document_id:'doc',workflow_id:'workflow',node_id:['bound_begin_foreign','bound_begin_overflow_foreign','bound_begin_overflow_node_foreign'].includes(mode)&&post>=2||['bound_begin_busy_wrong_owner','bound_begin_busy_import_preview_wrong_owner'].includes(mode)&&waits>=2?'foreign':'node',
          surface:graph?'graph':'wizard',tid:base+(graph?'Graph;'+nodeKey:'WizrdMCF'),...(graph?{locked:clicked&&post%2===0}:mode==='bound_begin_overflow_input_port'?{input_port:{direction:'input',port:0,native_index:0,port_guid:'input',opening_operation_id:'input-open'}}:{})};};
      page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
        {expected_build:build,expected_origin:origin,kind:'workspace-ui',...(mode.startsWith('bound_begin_busy_')||mode==='bound_begin_pending_long'?{opening_timeout_ms:120000}:{}),...(mode.endsWith('_unbound')?{}:{prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}}}),...options},reader));
    }
    if(mode.startsWith('clipped_settings')){page.context.innerWidth=1000;page.context.innerHeight=800;Object.assign(graph,{box:{x:0,y:103,width:1000,height:600},clientWidth:1000,clientHeight:600,scrollHeight:724,scrollTop:120,style:{overflowY:'auto'}});page.add('div','GraphTopToolbar','',{x:0,y:0,width:1000,height:103});}
    const snapshot=await page.observe(),button=snapshot.ui.elements.find(e=>e.wizard_open);
    assert.ok(button);
    const transition=()=>{graph.remove();
      const tab=page.document.querySelectorAll('.x-tab-active')[0];
      if(mode==='renamed_tab')tab.ownText='Настройка';
      if(mode==='replaced_tab'){const tid=tab.getAttribute('data-tid');tab.remove();page.add('div',tid,'Настройка').attrs.class='x-tab-active';}
      const wizard=mode.includes('import_preview')||mode.startsWith('bound_begin_overflow_node')?importSourceFixture(page).form:page.add('div',base+'WizrdMCF');
      if(mode.startsWith('bound_begin_busy_')){loading=wizard;wizard.attrs.class='bg-mask-message';}
      if(mode.includes('import_preview')){
        preview=page.add('div',base+'WizrdMCF;ImportTextFilePreviewWizard;pnlPreview','',undefined,mode.endsWith('_outside')?page.document.body:wizard);
        preview.attrs.class='bg-mask-message';preview.attrs['bg-mask-text']='Подготовка предпросмотра';
        if(mode.endsWith('_duplicate'))page.add('div',preview.attrs['data-tid'],'',undefined,wizard);
        if(mode.endsWith('_only'))wizard.attrs.class='';
      }
      if(!mode.includes('import_preview')&&!mode.startsWith('bound_begin_overflow_node'))page.add('button',base+'WizrdMCF;CalcDataWizard;btnAddExpr','',undefined,wizard);
      if(mode==='wrong_workflow')path=path.replace('Модуль1','Модуль2');
      const name=mode==='bound_begin_suffix'?'Сумма-3':['wrong_node','same_label_wrong_key','stale_wrong_owner'].includes(mode)?'Другой':nodeKey;
      const node=page.add('a',base+'cnrNaviMode;b.s_'+path+'>'+name,mode==='wrong_node'?'Другой':nodeLabel,undefined,panel);
      page.add('span',null,'',undefined,node).attrs.class=mode.startsWith('bound_begin_overflow_node')?'bg-vendor-icon-importtextfile':'bg-vendor-icon-calcdata';
      const last=page.add('a',base+'cnrNaviMode;b.s_'+path+'>'+name+'>Настройка','Настройка',undefined,panel);
      page.add('span',null,'',undefined,last).attrs.class='maptree-icon-wizard';
      if(mode.startsWith('bound_begin_overflow')){
        last.style.display='none';
        if(mode.startsWith('bound_begin_overflow_node')) {
          node.style.display='none';
          if(mode.endsWith('_hidden'))node.attrs.hidden='';
          if(mode.endsWith('_opacity'))node.style.opacity='0';
          if(mode.endsWith('_wrong_caption'))node.ownText='Other';
          if(mode.endsWith('_no_icon'))node.children[0].remove();
        }
        if(mode.endsWith('_hidden'))last.attrs.hidden='';
        if(mode.endsWith('_opacity'))last.style.opacity='0';
        if(mode.endsWith('_wrong_caption'))last.ownText='Other';
        if(mode.endsWith('_no_icon'))last.children[0].remove();
      }
      if(mode==='dialog')page.add('div','msgbox','Подтвердить').attrs.class='x-window';
      if(mode==='lost_reply')throw new Error('reply lost');
    };
    const click=page.mouse.click;page.mouse.click=async(...args)=>{
      await click(...args);
      if(mode.startsWith('stale_'))pending=true;else transition();
    };
    const evaluate=page.evaluate.bind(page);
    page.evaluate=async(fn,arg)=>{
      const output=await evaluate(fn,arg);
      if(arg?.discoverRoots && page.events.includes('click')) {
        // Complete the real DOM transition after discovery returned the old
        // region, before its separate detailed read starts.
        if(pending){pending=false;transition();}
        else if(mode==='stale_exhausted') {
          detached=page.document.querySelectorAll('[data-tid="'+base+'WizrdMCF"]')[0];detached.remove();
        }
      }
      return output;
    };
    page.waitForTimeout=async ms=>{
      waits++;clock.advance(ms+(loading?2500:0));
      if(mode==='bound_begin_busy_long'&&waits===30)loading.attrs.class='';
      if(mode.includes('import_preview')&&!mode.endsWith('_expired')){
        if(waits===1)loading.attrs.class='';
        if(mode.endsWith('_foreign')&&waits===2)page.add('div','foreign-mask','Loading').attrs.class='x-mask-msg';
        if(mode.endsWith('_changed_stage')&&waits===2){
          page.document.querySelectorAll('[data-tid="'+base+'WizrdMCF;ImportTextFilePreviewWizard;edtFileName"]')[0].remove();
          page.add('button',base+'WizrdMCF;CalcDataWizard;btnAddExpr','',undefined,loading);
        }
        if(waits===3)preview.attrs.class='';
      }
      if(mode==='bound_begin_busy_foreign'&&waits===2){loading.attrs.class='';page.add('div','foreign-mask','Loading').attrs.class='x-mask-msg';}
      if(mode==='bound_begin_busy_dialog'&&waits===2)page.add('div','foreign-dialog','Other').attrs.class='x-window';
      if(detached){page.document.body.append(detached);detached=null;}
      if(mode==='stale_origin')page.location.origin='https://other.invalid';
      if(mode==='stale_tab'){page.tab.remove();page.add('div','MF;cntMain;cntWorkspace;Workspace;t.br;tb-2','Настройка').attrs.class='x-tab-active';}
      if(mode==='stale_document')vm.runInContext('delete globalThis[Symbol.for("loginom-dock.workspace-ui.identity.v1")]',page.context);
    };
    if(mode==='clipped_settings_covered')page.document.querySelectorAll('[data-tid="GraphTopToolbar"]')[0].box.height=115;
    const result=await page.act({verb:mode.startsWith('bound_begin_')?'begin_wizard':'open_wizard',ref:button.ref},snapshot);
    const success=['bound_begin_overflow_node','bound_begin_overflow','bound_begin_busy_import_preview','bound_begin_busy_import_preview_only','bound_begin_pending_long','bound_begin_busy_long','bound_begin_suffix','bound_begin_pending','bound_begin_lock','success','clipped_settings','formatted_name','renamed_tab','stale_region'].includes(mode);
    assert.equal(result.status,success?'SUCCEEDED':mode==='clipped_settings_covered'?'NOT_APPLIED':'AMBIGUOUS',mode+JSON.stringify(result.error));
    assert.equal(page.events.filter(e=>e==='click').length,mode==='clipped_settings_covered'?0:1);
    assert.equal(result.trace.some(e=>e.event==='wizard_open_verified'),success);
    if(mode==='bound_begin_busy_long')assert.ok(result.trace.find(e=>e.event==='ui_mask_wait_finished').elapsed_ms>60000);
    if(mode==='bound_begin_busy_expired')assert.equal(result.error.code,'UI_DEADLINE_EXCEEDED');
    if(['bound_begin_busy_import_preview','bound_begin_busy_import_preview_only'].includes(mode)){
      assert.equal(waits,3,mode);assert.equal(result.trace.find(e=>e.event==='ui_mask_wait_finished').mask_present,false);
      const masks=result.trace.find(e=>e.event==='ui_mask_wait_started').masks;
      assert.equal(masks.length,mode.endsWith('_only')?1:2);
      assert.equal(masks.at(-1).target_tid,base+'WizrdMCF;ImportTextFilePreviewWizard;pnlPreview');
      assert.equal(masks.at(-1).import_preview_owner_ref,result.output.wizard.root_ref);
    }
    if(mode==='bound_begin_busy_import_preview_expired')assert.equal(result.error.code,'UI_DEADLINE_EXCEEDED');
    if(['bound_begin_busy_import_preview_unbound','bound_begin_busy_import_preview_outside','bound_begin_busy_import_preview_duplicate'].includes(mode))assert.equal(waits,0,mode);
    if(['bound_begin_busy_import_preview_foreign','bound_begin_busy_import_preview_wrong_owner','bound_begin_busy_import_preview_changed_stage'].includes(mode))assert.equal(waits,2,mode);
    if(['bound_begin_busy_dialog','bound_begin_busy_wrong_owner'].includes(mode))assert.equal(waits,2,mode+JSON.stringify({error:result.error,trace:result.trace}));
    if(mode==='bound_begin_pending_long')assert.equal(result.trace.filter(e=>e.event==='node_surface_wait').length,1300);
    if(mode==='bound_begin_pending')assert.equal(result.trace.filter(e=>e.event==='node_surface_wait').length,90);
    if(mode==='bound_begin_lock')assert.equal(result.trace.filter(e=>e.event==='node_graph_lock_rediscovery').length,1);
    if(mode==='bound_begin_foreign')assert.equal(result.trace.filter(e=>e.event==='node_graph_lock_rediscovery').length,0);
    if(mode==='bound_begin_churn')assert.equal(result.trace.filter(e=>e.event==='node_graph_lock_rediscovery').length,2);
    if(mode.startsWith('stale_')) {
      assert.equal(result.trace.filter(e=>e.event==='wizard_region_rediscovery').length,mode==='stale_exhausted'?3:1,mode);
      assert.equal(waits,mode==='stale_exhausted'?3:1,mode);
      if(mode==='stale_exhausted')assert.equal(result.error.code,'UI_ROOT_STALE');
    }
  }
});

test('prepared wizard opening retries one refused sample and preserves native owner guards',async()=>{
 for(const fault of [null,'node','owner','path','absent','loading','loading_foreign','loading_dialog','loading_owner','loading_node','loading_expired']) {
  const clock=fixtureClock(),page=new Page({clock:clock.Date}),base='MF;TF-1;',panel=page.add('div',base+'NavigationBar;NavigationPanel');
  const loading=fault?.startsWith('loading');let mask,secondary,waits=0;
  page.waitForTimeout=async ms=>{
   clock.advance(ms);waits++;
   if(loading&&fault!=='loading_expired'&&waits===3)mask.attrs.class='';
   if(fault==='loading_foreign'&&waits===1)page.add('div','foreign-mask','Loading').attrs.class='x-mask-msg';
   if(fault==='loading_dialog'&&waits===1)page.add('div','foreign-dialog','Other').attrs.class='x-window';
   if(fault==='loading_owner'&&waits===1){
    const crumb=page.document.querySelectorAll('[data-tid="'+base+'cnrNaviMode;b.s_'+path+'>REST"]')[0];
    crumb.attrs['data-tid']=base+'cnrNaviMode;b.s_'+path+'>Other';
   }
  };
  let path='';
  for(const label of ['Сервер','Пакеты','Package1','Модуль1','Сценарий']) {
   path+=(path?'>':'')+label;
   const crumb=page.add('a',base+'cnrNaviMode;b.s_'+path,label,undefined,panel);
   if(label==='Сценарий')page.add('span',null,'',undefined,crumb).attrs.class='maptree-icon-workflow';
  }
  const graph=page.add('div',base+'ModelForm;cmpDiagram'),body=page.add('g',base+'Graph;REST','',undefined,graph);
  page.add('span',base+'Graph;REST;Label;Label','REST',undefined,body);
  page.add('g',base+'Graph;REST;Setting','',{x:500,y:300,width:30,height:30},graph);
  let reads=0;
  const binding=async()=>({verified:true,document_id:'doc',workflow_id:'workflow',
   node_id:fault==='node'&&reads>=26||fault==='loading_node'&&waits>=1?'foreign':'node',surface:page.events.includes('click')?'wizard':'graph',
   tid:base+(page.events.includes('click')?'WizrdMCF':'Graph;REST'),...(!page.events.includes('click')?{locked:false}:{})});
  page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,kind:'workspace-ui',prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},...options},binding));
  const snapshot=await page.observe(),button=snapshot.ui.elements.find(e=>e.wizard_open),click=page.mouse.click;
  page.mouse.click=async(...args)=>{await click(...args);graph.remove();
   const wizard=page.add('div',base+'WizrdMCF');page.add('button',base+'WizrdMCF;RESTRequestWizard;btnHelp','',undefined,wizard);
   if(loading){
    mask=wizard;mask.attrs.class='bg-mask-message';
    page.add('table',base+'WizrdMCF;JoinDataWizard;grdSourceColumns;tbl','',undefined,wizard);
    secondary=page.add('div',null,'Загрузка...',undefined,wizard);secondary.attrs.class='x-mask-msg';
   }
   const ownerPath=fault==='path'?path.replace('Модуль1','Модуль2'):path,owner=fault==='owner'?'Other':'REST';
   const node=page.add('a',base+'cnrNaviMode;b.s_'+ownerPath+'>'+owner,owner,undefined,panel);
   page.add('span',null,'',undefined,node).attrs.class='bg-vendor-icon-restclient';
   const last=page.add('a',base+'cnrNaviMode;b.s_'+ownerPath+'>'+owner+'>Настройка','Настройка',undefined,panel);
   page.add('span',null,'',undefined,last).attrs.class='maptree-icon-wizard';
  };
  const evaluate=page.evaluate.bind(page);
  page.evaluate=async(fn,arg)=>{const out=await evaluate(fn,arg);
   if(arg?.discoverRoots===false&&page.events.includes('click')) {
    reads++;
    // The native controller has switched while the rendered wizard read is
    // still absent. Exhaust the existing bounded observations before retry.
    if(!loading&&(reads<=25||fault==='absent'))out.wizard={status:'absent'};
    // mas2: the first sample includes an unbound grid loading message. The
    // confirmation reread sees only the exact wizard mask, still loading.
    if(loading&&reads===1)secondary.remove();
   }
   return out;
  };
  const result=await page.act({verb:'begin_wizard',ref:button.ref},snapshot);
  assert.equal(result.status,!fault||fault==='loading'?'SUCCEEDED':'AMBIGUOUS',fault+JSON.stringify({error:result.error,trace:result.trace}));
  const retry=result.trace.filter(e=>e.event==='wizard_open_confirmation_read_retried');
  if(!loading){assert.equal(retry.length,1,fault+JSON.stringify(result.error));assert.equal(retry[0].initial_observation.wizard.status,'absent');}
  else assert.ok(retry.length<=1,fault+JSON.stringify(result.error));
  assert.equal(page.events.filter(e=>e==='click').length,1);
  if(loading){
   const masks=result.trace.find(e=>e.event==='ui_mask_wait_started').masks;
   assert.equal(masks.length,2);assert.equal(masks[1].target_tid,null);
  }
  if(fault&&fault!=='loading')assert.equal(result.error.code,
   fault==='node'?'PREPARED_NODE_CONTEXT_CHANGED':fault==='loading_expired'?'UI_DEADLINE_EXCEEDED':fault==='loading_dialog'?'WIZARD_CONTEXT_CHANGED':'WIZARD_OPEN_NOT_CONFIRMED',fault);
 }
});

test('LGD saved wizard opening waits for owned rendering and refuses changed owners',async t=>{
 for(const type of ['import','export'])for(const fault of [null,'owner','dialog','foreign','expired','unbound','preview','preview_only','preview_late','preview_expired','preview_owner','preview_foreign','preview_dialog','preview_outside','preview_duplicate','preview_unbound']) {
  const preview=fault?.startsWith('preview');if(type==='export'&&preview)continue;
  const clock=fixtureClock(),page=new Page({clock:clock.Date}),base='MF;TF-1;';
  const panel=page.add('div',base+'NavigationBar;NavigationPanel');let path='';
  for(const label of ['Сервер','Пакеты','Package1','Модуль1','Сценарий']){
   path+=(path?'>':'')+label;const c=page.add('a',base+'cnrNaviMode;b.s_'+path,label,undefined,panel);
   if(label==='Сценарий')page.add('span',null,'',undefined,c).attrs.class='maptree-icon-workflow';
  }
  const graph=page.add('div',base+'ModelForm;cmpDiagram'),body=page.add('g',base+'Graph;LGD','',undefined,graph);
  page.add('span',base+'Graph;LGD;Label;Label','LGD',undefined,body);
  page.add('g',base+'Graph;LGD;Setting','',{x:500,y:300,width:30,height:30},graph);
  let waits=0,wizard,mask,previewMask;
  const addPreview=()=>{previewMask=page.add('div',base+'WizrdMCF;ImportNativePreviewWizard;frmPreview','',undefined,fault==='preview_outside'?page.document.body:wizard);
   previewMask.attrs.class='bg-mask-message';previewMask.attrs['bg-mask-text']='Подготовка предпросмотра';
   if(fault==='preview_duplicate')page.add('div',previewMask.attrs['data-tid'],'',undefined,wizard);};
  const binding=async()=>({verified:true,document_id:'doc',workflow_id:'workflow',node_id:(fault==='owner'||fault==='preview_owner')&&waits>=1?'other':'node',
   surface:page.events.includes('click')?'wizard':'graph',tid:base+(page.events.includes('click')?'WizrdMCF':'Graph;LGD')});
  page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,kind:'workspace-ui',opening_timeout_ms:20000,
    ...(['unbound','preview_unbound'].includes(fault)?{}:{prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}}}),...options},binding));
  const snapshot=await page.observe(),button=snapshot.ui.elements.find(e=>e.wizard_open),click=page.mouse.click;
  page.mouse.click=async(...args)=>{await click(...args);graph.remove();wizard=page.add('div',base+'WizrdMCF');
   page.add('input',base+'WizrdMCF;'+(type==='import'?'ImportNativePreviewWizard':'ExportNativeParamsWizard')+';edtFileName','',undefined,wizard);
   const node=page.add('a',base+'cnrNaviMode;b.s_'+path+'>LGD','LGD',undefined,panel);
   page.add('span',null,'',undefined,node).attrs.class='bg-vendor-icon-'+(type==='import'?'importnative':'exportnative');
   const last=page.add('a',base+'cnrNaviMode;b.s_'+path+'>LGD>Настройка','Настройка',undefined,panel);
   page.add('span',null,'',undefined,last).attrs.class='maptree-icon-wizard';
   if(preview){if(fault!=='preview_only')wizard.attrs.class='bg-mask-message';if(fault!=='preview_late')addPreview();}
   if(fault==='expired'){wizard.attrs.class='bg-mask-message';mask=page.add('div',null,'Загрузка...',undefined,wizard);mask.attrs.class='x-mask-msg';}
  };
  const evaluate=page.evaluate.bind(page);
  page.evaluate=async(fn,arg)=>{const out=await evaluate(fn,arg);
   if(!preview&&arg?.discoverRoots===false&&page.events.includes('click')&&waits<30&&out.wizard)out.wizard.owner_context={status:'unobserved'};
   return out;
  };
  page.waitForTimeout=async ms=>{clock.advance(ms);waits++;
   if((fault==='dialog'||fault==='preview_dialog')&&waits===1)page.add('div','foreign-dialog','Other').attrs.class='x-window';
   if((fault==='foreign'||fault==='preview_foreign')&&waits===1)page.add('div','foreign-mask','Loading').attrs.class='x-mask-msg';
   if(preview&&waits===2){wizard.attrs.class='';if(fault==='preview_late')addPreview();}
   if(preview&&fault!=='preview_expired'&&waits===60)previewMask.attrs.class='';
  };
  const result=await page.act({verb:'begin_wizard',ref:button.ref},snapshot);
  const success=!fault||['preview','preview_only','preview_late'].includes(fault);
  assert.equal(result.status,success?'SUCCEEDED':'AMBIGUOUS',type+':'+fault+JSON.stringify(result.error));
  assert.equal(page.events.filter(e=>e==='click').length,1);
  if(!fault){assert.equal(waits,30);assert.ok(result.trace.some(e=>e.event==='wizard_open_verified'));}
  if(preview&&success){
   assert.equal(waits,60);const started=result.trace.find(e=>e.event==='lgd_wizard_open_wait_started'),finished=result.trace.find(e=>e.event==='lgd_wizard_open_wait_finished');
   assert.equal(started.initial_observation.wizard.owner_context.status,'observed');
   assert.equal(started.initial_observation.wizard.owner_context.opening_verified,false);
   assert.equal(finished.mask_present,false);assert.equal(finished.waited_samples,60);assert.equal(finished.owner_confirmed,true);
   if(fault!=='preview_late')assert.equal(started.initial_observation.ui.masks.find(m=>m.target_tid?.endsWith(';frmPreview')).import_preview_owner_ref,started.initial_observation.wizard.root_ref);
   t.diagnostic(JSON.stringify({case:fault,initial_owner:'observed',opening_verified:false,waited_samples:finished.waited_samples,finished_at_ms:finished.at_ms,mask_present:finished.mask_present}));
  }
  if(['expired','preview_expired'].includes(fault))assert.equal(result.error.code,'UI_DEADLINE_EXCEEDED');
 }
});

test('D74 input mapping opening waits for its contained loading message to settle',async()=>{
 for(const fault of [null,'outside','dialog','owner','expired','no_root_mask','wrong_stage']) {
  const clock=fixtureClock(),page=new Page({clock:clock.Date}),base='MF;TF-1;';
  const panel=page.add('div',base+'NavigationBar;NavigationPanel');let path='';
  for(const label of ['Сервер','Пакеты','Package1','Модуль1','Сценарий']) {
   path+=(path?'>':'')+label;
   const crumb=page.add('a',base+'cnrNaviMode;b.s_'+path,label,undefined,panel);
   if(label==='Сценарий')page.add('span',null,'',undefined,crumb).attrs.class='maptree-icon-workflow';
  }
  const graph=page.add('div',base+'ModelForm;cmpDiagram'),body=page.add('g',base+'Graph;Export','',undefined,graph);
  page.add('span',base+'Graph;Export;Label;Label','Export',undefined,body);
  page.add('g',base+'Graph;Export;Setting','',{x:500,y:300,width:30,height:30},graph);
  let wizard,mask,waits=0;
  const binding=async()=>({verified:true,document_id:'doc',workflow_id:'workflow',node_id:fault==='owner'&&waits?'foreign':'node',
   surface:page.events.includes('click')?'wizard':'graph',tid:base+(page.events.includes('click')?'WizrdMCF':'Graph;Export')});
  page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,kind:'workspace-ui',opening_timeout_ms:120000,
    prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},...options},binding));
  const snapshot=await page.observe(),button=snapshot.ui.elements.find(e=>e.wizard_open),click=page.mouse.click;
  page.mouse.click=async(...args)=>{await click(...args);graph.remove();
   wizard=page.add('div',base+'WizrdMCF');wizard.attrs.class=fault==='no_root_mask'?'':'bg-mask-message';
   page.add('div',base+'WizrdMCF;TuneDataSourceInputPortWizard;grdTargetColumns','',undefined,wizard);
   if(fault==='wrong_stage')page.add('button',base+'WizrdMCF;CalcDataWizard;btnAddExpr','',undefined,wizard);
   mask=page.add('div',null,'Загрузка...',undefined,fault==='outside'?page.document.body:wizard);mask.attrs.class='x-mask-msg';
   const node=page.add('a',base+'cnrNaviMode;b.s_'+path+'>Export','Export',undefined,panel);
   page.add('span',null,'',undefined,node).attrs.class='bg-vendor-icon-exporttextfile';
   const last=page.add('a',base+'cnrNaviMode;b.s_'+path+'>Export>Настройка','Настройка',undefined,panel);
   page.add('span',null,'',undefined,last).attrs.class='maptree-icon-wizard';
  };
  page.waitForTimeout=async ms=>{
   clock.advance(ms+2500);waits++;
   if(fault==='dialog'&&waits===1)page.add('div','foreign-dialog','Other').attrs.class='x-window';
   // The grid message flickers while the native wizard remains busy. It lacks
   // data-tid in the observed cold failure; text alone cannot identify it.
   if(!fault){mask.style.display=waits%2?'none':'';if(waits===30){mask.remove();wizard.attrs.class='';}}
  };
  const result=await page.act({verb:'begin_wizard',ref:button.ref},snapshot);
  assert.equal(result.status,fault?'AMBIGUOUS':'SUCCEEDED',fault+JSON.stringify(result.error));
  assert.equal(page.events.filter(e=>e==='click').length,1);
  if(!fault){assert.equal(waits,30);assert.ok(result.trace.find(e=>e.event==='ui_mask_wait_finished').elapsed_ms>60000);}
  if(fault==='expired')assert.equal(result.error.code,'UI_DEADLINE_EXCEEDED');
  if(['outside','no_root_mask','wrong_stage'].includes(fault))assert.equal(waits,0,fault);
 }
});

test('D63 bound Export Execute observes a long toast within its original budget without replay',async()=>{
 for(const fault of ['none','permanent','document','workflow','node','tab','package','dialog','lost_reply','unbound']) {
  const clock=fixtureClock(),page=new Page({clock:clock.Date}),base='MF;TF-1;';
  const panel=page.add('div',base+'NavigationBar;NavigationPanel');
  let path='',toast,graph,waits=0;const crumbs=[];
  for(const label of ['Сервер','Пакеты','Package1','Модуль1','Сценарий','Export','Настройка']) {
   path+=(path?'>':'')+label;const c=page.add('a',base+'cnrNaviMode;b.s_'+path,label,undefined,panel);crumbs.push(c);
   if(label==='Сценарий')page.add('span',null,'',undefined,c).attrs.class='maptree-icon-workflow';
   if(label==='Export')page.add('span',null,'',undefined,c).attrs.class='bg-vendor-icon-exporttextfile';
   if(label==='Настройка')page.add('span',null,'',undefined,c).attrs.class='maptree-icon-wizard';
  }
  const wizard=page.add('div',base+'WizrdMCF');
  for(const [key,value] of [['edtDisplayName','Export'],['cbxNodeTitleMode','Пользовательская метка']]) {
   const owner=page.add('div',base+'WizrdMCF;DoneWizard;'+key,'',undefined,wizard);
   page.add('input',null,'',undefined,owner).value=value;
  }
  page.add('button',base+'WizrdMCF;btnExecute','Execute',{x:500,y:300,width:100,height:30},wizard);
  const binding={node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}};
  page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,...(fault==='unbound'?{}:{prepared_node_context:binding,settlement_timeout_ms:20000}),...options},
   // The native prepared-context reader refuses these identities rather than
   // returning a verified binding for a foreign document/workflow/GUID.
   async()=>graph&&waits>=2&&['document','workflow','node'].includes(fault)?{verified:false,reason:fault}:
    {verified:true,document_id:'doc',workflow_id:'flow',node_id:'node',
     surface:graph?'graph':'wizard',tid:base+(graph?'Graph;Export':'WizrdMCF')}));
  const snapshot=await page.observe(),button=snapshot.ui.elements.find(e=>e.wizard_finish);
  assert.ok(button,fault);
  const click=page.mouse.click;page.mouse.click=async(...args)=>{
   await click(...args);wizard.remove();crumbs.at(-1).remove();crumbs.at(-2).remove();
   graph=page.add('div',base+'ModelForm;cmpDiagram');
   const node=page.add('g',base+'Graph;Export','',undefined,graph);
   page.add('span',base+'Graph;Export;Label;Label','Export',undefined,node);
   toast=page.add('div','toast','Finished',{x:950,y:606.296875,width:300,height:184});toast.attrs.role='dialog';
   if(fault==='lost_reply')throw Error('Lost Execute reply');
  };
  page.waitForTimeout=async ms=>{
   // LAB-151 J:714: 50 reads take 14.207s. Include 180ms of read cost,
   // so the same toast remains beyond the old count and local 15s limit.
   clock.advance(ms+180);waits++;
   if(fault!=='permanent'&&waits===60)toast.remove();
   if(fault==='tab'&&waits===2)page.tab.attrs['data-tid']='MF;cntMain;cntWorkspace;Workspace;t.br;tb-2';
   if(fault==='package'&&waits===2)crumbs[2].ownText='Foreign';
   if(fault==='dialog'&&waits===2)toast.attrs['data-tid']='foreign';
  };
  const result=await page.act({verb:'execute_wizard',ref:button.ref},snapshot);
  assert.equal(result.status,fault==='none'?'SUCCEEDED':'AMBIGUOUS',fault+JSON.stringify(result.error));
  assert.equal(page.events.filter(e=>e==='click').length,1,fault);
  assert.equal(result.effect_possible,true,fault);
  const proof=result.trace.find(e=>e.event==='wizard_execute_graph_verified');
  assert.equal(!!proof,fault==='none',fault);
  if(proof){assert.equal(proof.execution_completed,false);assert.ok(result.trace.filter(e=>e.event==='wizard_toast_wait').length>50);}
  if(fault==='permanent')assert.equal(result.error.code,'UI_DEADLINE_EXCEEDED');
  if(fault==='unbound')assert.equal(result.trace.filter(e=>e.event==='wizard_toast_wait').length,50);
 }
});

test('wizard cancellation confirms the original graph after one exact affirmative click',async()=>{
 for(const mode of ['success','wrong_question','wrong_node','still_open','bound_unlock','bound_churn','bound_relock',
  'bound_document_id','bound_workflow_id','bound_node_id','bound_tid','bound_navigation_node']) {
  const page=new Page(),base='MF;TF-1;',panel=page.add('div',base+'NavigationBar;NavigationPanel');
  let path='';const crumbs=[];
  for(const label of ['Сервер','Пакеты','Package1','Модуль1','Сценарий','Old','Настройка']) {
   path+=(path?'>':'')+label;const crumb=page.add('a',base+'cnrNaviMode;b.s_'+path,label,undefined,panel);crumbs.push(crumb);
   if(label==='Сценарий')page.add('span',null,'',undefined,crumb).attrs.class='maptree-icon-workflow';
   if(label==='Old')page.add('span',null,'',undefined,crumb).attrs.class='bg-vendor-icon-calcdata';
   if(label==='Настройка')page.add('span',null,'',undefined,crumb).attrs.class='maptree-icon-wizard';
  }
  const wizard=page.add('div',base+'WizrdMCF');
  page.add('input',base+'WizrdMCF;DoneWizard;edtDisplayName','',undefined,wizard).value='Draft rename';
  page.add('button',base+'WizrdMCF;btnDone','Done',undefined,wizard);
  const dialog=page.add('div',null,'',{x:400,y:200,width:400,height:150});dialog.attrs.class='x-window';
  page.add('h1',null,'Подтвердить',undefined,dialog).attrs.role='heading';
  page.add('span',null,mode==='wrong_question'?'Удалить пакет?':'Вы действительно хотите закрыть мастер настройки?',undefined,dialog);
  page.add('button','msgbox;tlb;yes','Да',{x:600,y:300,width:50,height:30},dialog);
  page.add('button','msgbox;tlb;no','Нет',{x:670,y:300,width:50,height:30},dialog);
  if(mode.startsWith('bound_')) {
   let graphReads=0;
   const reader=async()=>{
    const graph=page.events.includes('click');if(graph)graphReads++;
    const binding={verified:true,document_id:'doc',workflow_id:'workflow',node_id:'node',
     surface:graph?'graph':'wizard',tid:base+(graph?'Graph;Old':'WizrdMCF'),
     ...(graph?{locked:mode==='bound_churn'?graphReads%2===1:mode==='bound_relock'?graphReads>1:graphReads===1}:{})};
    if(graphReads>1&&!['bound_unlock','bound_churn','bound_relock'].includes(mode))
     binding[mode.slice(6)]=mode==='bound_navigation_node'?{tid:'foreign',label:'Foreign'}:'foreign';
    return binding;
   };
   page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
    {expected_build:build,expected_origin:origin,kind:'workspace-ui',
     prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},...options},reader));
  }
  const snapshot=await page.observe(),button=snapshot.ui.elements.find(e=>e.allowed_actions.includes('confirm_wizard_close'));
  if(mode==='wrong_question'){assert.equal(button,undefined);continue;}
  assert.ok(button);
  const click=page.mouse.click;page.mouse.click=async(...args)=>{
   await click(...args);dialog.remove();if(mode==='still_open')return;
   wizard.remove();crumbs.at(-1).remove();crumbs.at(-2).remove();
   const graph=page.add('div',base+'ModelForm;cmpDiagram'),name=mode==='wrong_node'?'Other':'Old';
   const node=page.add('g',base+'Graph;'+name,'',undefined,graph);page.add('span',base+'Graph;'+name+';Label;Label',name,undefined,node);
  };
  const result=await page.act({verb:'confirm_wizard_close',ref:button.ref},snapshot);
  const success=['success','bound_unlock'].includes(mode);
  assert.equal(result.status,success?'SUCCEEDED':'AMBIGUOUS',mode+JSON.stringify(result.error));
  assert.equal(page.events.filter(e=>e==='click').length,1);
  assert.equal(result.trace.some(e=>e.event==='wizard_cancel_graph_verified'),success);
  if(mode==='bound_unlock')assert.equal(result.output.prepared_node_context.locked,false);
  if(mode.startsWith('bound_')&&!success)assert.equal(result.error.code,'PREPARED_NODE_CONTEXT_CHANGED',mode);
  if(mode.startsWith('bound_'))assert.equal(result.trace.filter(e=>e.event==='node_graph_lock_rediscovery').length,
   mode==='bound_unlock'?1:mode==='bound_churn'?2:0,mode);
 }
});

for(const completion of ['done','execute'])test('wizard '+completion+' waits for the expected graph node without claiming execution completion',async()=>{
  for(const mode of ['bound_rename','bound_rename_export','bound_rename_multiline','bound_rename_multiline_wrong_text','bound_rename_multiline_user_label','bound_rename_document_id','bound_rename_workflow_id','bound_rename_node_id','bound_rename_navigation_node','bound_rename_wrong_tid','bound_rename_user_label','bound_rename_unbound','success','bound_surface','bound_multiline','bound_multiline_wrong_text','bound_foreign','bound_graph_unlock','bound_graph_lock_churn','wrapped_label','wrapped_filename','wrapped_grouping','different_key','comma_collision','duplicate_label','duplicate_body','actual_space','wrong_label','dialog','still_open','lost_reply','empty_label','stale_region','late_body','late_epoch','epoch_churn','late_mask','late_tab','late_duplicate']) {
    const expected=mode.startsWith('bound_rename_multiline')?'cols: Category; rows: Region; cells: Amount':mode.startsWith('bound_rename')?'data.csv':mode.startsWith('bound_multiline')?'Дубликаты: out: Value, Amount; in: Key (+1)':mode==='wrapped_filename'?'sales 2026.csv':mode==='wrapped_grouping'?'Quantity, Revenue, Id по Region':mode==='comma_collision'?'A, B':mode==='empty_label'?'':'Сумма';
    const page=new Page(),base='MF;TF-1;',panel=page.add('div',base+'NavigationBar;NavigationPanel');
    let path='';const breadcrumbs=[];
    for(const label of ['Сервер','Пакеты','Package1','Модуль1','Сценарий','Old','Настройка']) {
      path+=(path?'>':'')+label;
      const crumb=page.add('a',base+'cnrNaviMode;b.s_'+path,label,undefined,panel);breadcrumbs.push(crumb);
      if(label==='Сценарий')page.add('span',null,'',undefined,crumb).attrs.class='maptree-icon-workflow';
      if(label==='Old')page.add('span',null,'',undefined,crumb).attrs.class=mode==='bound_rename_export'?'bg-vendor-icon-exporttextfile':'bg-vendor-icon-calcdata';
      if(label==='Настройка')page.add('span',null,'',undefined,crumb).attrs.class='maptree-icon-wizard';
    }
    const wizard=page.add('div',base+'WizrdMCF');
    for(const [key,value] of [['edtDisplayName',expected],['cbxNodeTitleMode',['bound_rename_user_label','bound_rename_multiline_user_label'].includes(mode)?'Пользовательская метка':'Автоматическая метка']]) {
      const owner=page.add('div',base+'WizrdMCF;DoneWizard;'+key,'',undefined,wizard);
      page.add('input',null,'',undefined,owner).value=value;
    }
    page.add('button',base+'WizrdMCF;'+(completion==='done'?'btnDone':'btnExecute'),'Finish',{x:500,y:300,width:100,height:30},wizard);
    if(mode.startsWith('bound_')) {
      let postClickReads=0;
      const readNode=async()=>{const graph=page.events.includes('click')&&++postClickReads>1;
        const value={verified:true,document_id:'doc',workflow_id:'workflow',node_id:graph&&mode==='bound_foreign'?'foreign':'node',
          surface:graph?'graph':'wizard',tid:base+(graph?'Graph;'+(mode.startsWith('bound_rename')?(postClickReads<4?'Old':mode==='bound_rename_wrong_tid'?'Other.csv':mode.startsWith('bound_rename_multiline')?'cols:_Category;__rows:_Region;__cells:_Amount':'data.csv'):mode.startsWith('bound_multiline')?'Дубликаты:__out:_Value_Amount;_in:_Key_(+1)':'Сумма'):'WizrdMCF'),
          ...(graph&&['bound_graph_unlock','bound_graph_lock_churn'].includes(mode)?{locked:mode==='bound_graph_unlock'?postClickReads<4:postClickReads%2===1}:{})};
        if(graph&&postClickReads>=4&&['bound_rename_document_id','bound_rename_workflow_id','bound_rename_node_id','bound_rename_navigation_node'].includes(mode))
          value[mode.slice('bound_rename_'.length)]='foreign';
        return value;};
      page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
        {expected_build:build,expected_origin:origin,kind:'workspace-ui',prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},...options,
         ...(mode==='bound_rename_export'&&options.mode==='act'?{settlement_timeout_ms:15000}:{})},readNode));
    }
    const snapshot=await page.observe(),button=snapshot.ui.elements.find(e=>e.wizard_finish);
    if(mode==='empty_label'){assert.equal(button,undefined);continue;}
    assert.ok(button);
    let pending=false,finishedNode,finishedLabel,finishedGraph,toast;
    const transition=()=>{
      if(mode==='still_open')return;
      wizard.remove();breadcrumbs.at(-1).remove();breadcrumbs.at(-2).remove();
      const graph=page.add('div',base+'ModelForm;cmpDiagram'),name=mode.startsWith('bound_rename_multiline')?'cols:_Category;__rows:_Region;__cells:_Amount':mode.startsWith('bound_multiline')?'Дубликаты:__out:_Value_Amount;_in:_Key_(+1)':mode==='wrong_label' || mode==='different_key'?'Other':mode==='actual_space'?'Сум_ма':expected.replace(/\s/g,'_').replace(/,/g,'');
      const node=page.add('g',base+'Graph;'+name,'',undefined,graph);
      const wrapped=['wrapped_label','actual_space','wrapped_filename','wrapped_grouping'].includes(mode);
      const label=page.add('span',base+'Graph;'+name+';Label;Label',wrapped?'':mode==='bound_rename_multiline_wrong_text'?'cols: Other':mode==='bound_multiline_wrong_text'?'Дубликаты: Other':mode==='wrong_label'?'Other':mode==='comma_collision'?'A B':expected,undefined,node);
      finishedNode=node;finishedLabel=label;finishedGraph=graph;
      if(['wrapped_label','actual_space'].includes(mode)){page.add('span',null,mode==='actual_space'?'Сум ':'Сум',undefined,label);page.add('br',null,'',undefined,label);page.add('span',null,'ма',undefined,label);}
      if(mode==='wrapped_filename' || mode==='wrapped_grouping') {
        page.add('span',null,mode==='wrapped_filename'?'sales':'Quantity,\u00a0Revenue,',undefined,label);
        page.add('br',null,'',undefined,label);
        page.add('span',null,mode==='wrapped_filename'?'2026.csv':'Id\u00a0по\u00a0Region',undefined,label);
      }
      if(mode==='duplicate_label')page.add('span',base+'Graph;'+name+';Label;Label',expected,undefined,node);
      if(mode==='duplicate_body')page.add('g',base+'Graph;'+name,'',undefined,graph);
      if(mode==='dialog')page.add('div','msgbox','Подтвердить').attrs.class='x-window';
      if(mode==='bound_rename_export'){toast=page.add('div','toast','Notification');toast.attrs.class='x-window';}
      if(mode==='lost_reply')throw new Error('Lost reply');
    };
    const click=page.mouse.click;page.mouse.click=async(...args)=>{
      await click(...args);if(mode==='stale_region')pending=true;else transition();
    };
    const evaluate=page.evaluate.bind(page);
    page.evaluate=async(fn,arg)=>{
      const output=await evaluate(fn,arg);
      if(arg?.discoverRoots && pending){pending=false;transition();}
      return output;
    };
    let waits=0;
    page.waitForTimeout=async ms=>{page.clock.advance(ms);
      waits++;
      if(waits===55)toast?.remove();
      if(mode==='late_body' && waits===2) {
        finishedNode.remove();finishedNode=page.add('g',base+'Graph;Сумма','',undefined,finishedGraph);
        finishedLabel=page.add('span',base+'Graph;Сумма;Label;Label','Сумма',undefined,finishedNode);
      }
      if(mode==='epoch_churn' || mode==='late_epoch' && waits===2)
        page.mutationObserver.pending.push({type:'attributes',target:finishedNode,attributeName:'style'});
      if(mode==='late_mask' && waits===2)page.add('div','late-mask','Загрузка').attrs.class='x-mask-msg';
      if(mode==='late_tab' && waits===2)page.tab.attrs['data-tid']='MF;cntMain;cntWorkspace;Workspace;t.br;tb-2';
      if(mode==='late_duplicate' && waits===2)page.add('span',base+'Graph;Сумма;Label;Label','Сумма',undefined,finishedNode);
    };
    if(mode==='bound_rename_unbound')delete snapshot.prepared_node_context;
    const result=await page.act({verb:completion==='done'?'finish_wizard':'execute_wizard',ref:button.ref},snapshot);
    const success=['bound_rename','bound_rename_export','bound_rename_multiline','success','bound_surface','bound_multiline','bound_graph_unlock','wrapped_label','wrapped_filename','wrapped_grouping','stale_region','late_body','late_epoch'].includes(mode);
    assert.equal(result.status,success?'SUCCEEDED':'AMBIGUOUS',mode+JSON.stringify(result.error));
    assert.equal(page.events.filter(e=>e==='click').length,1);
    if(completion==='execute' && success) {
      const proof=result.trace.find(e=>e.event==='wizard_execute_graph_verified');
      assert.equal(proof.launch_gesture_verified,true);assert.equal(proof.execution_completed,false);
      assert.equal(result.trace.some(e=>e.event==='wizard_finish_graph_verified'),false);
    }
    assert.equal(result.trace.some(e=>e.event===(completion==='done'?'wizard_finish_graph_verified':'wizard_execute_graph_verified') && e.reopen_required && !e.settings_readback_verified),success);
    assert.equal(result.trace.some(e=>e.event===(completion==='done'?'wizard_finish_settled':'wizard_execute_settled') && e.quiet_samples===3),success);
    if(['late_body','late_epoch'].includes(mode))assert.equal(waits,5,mode);
    if(mode==='late_body') {
      const settled=result.trace.find(e=>e.event===(completion==='done'?'wizard_finish_settled':'wizard_execute_settled'));
      const finalNode=result.output.ui.elements.find(e=>e.graph_node?.part==='body');
      assert.equal(settled.node_ref,finalNode.ref);
      assert.equal(result.output.ui.elements.find(e=>e.ref===finalNode.ref).tid,finishedNode.attrs['data-tid']);
    }
    if(mode==='epoch_churn'){assert.equal(waits,12);assert.equal(result.error.code,'WIZARD_FINISH_NOT_SETTLED');}
    if(mode==='bound_rename'){assert.equal(result.output.prepared_node_context.tid,base+'Graph;data.csv');assert.equal(result.trace.filter(e=>e.event==='wizard_finish_label_rediscovery').length,1);}
    if(mode==='bound_graph_unlock')assert.equal(result.trace.filter(e=>e.event==='node_graph_lock_rediscovery').length,1);
    if(mode==='bound_graph_lock_churn'){assert.equal(result.error.code,'PREPARED_NODE_CONTEXT_CHANGED');assert.equal(result.trace.filter(e=>e.event==='node_graph_lock_rediscovery').length,2);}
    if(mode==='stale_region')assert.equal(result.trace.filter(e=>e.event==='wizard_region_rediscovery').length,1);
  }
});

// Gate C bh-w401 turn 3: once both inputs are linked, Loginom shows a new Join
// as «Левое» on the graph while the navigator keeps «Слияние». Done first
// repaints «Левое», then the automatic label from the completion page.
for(const completion of ['done','execute'])test('wizard '+completion+' accepts the automatic Join caption painted before its completion label',async()=>{
  const modes={
    join:{navigator:'Слияние',icon:'bg-vendor-icon-joindata',before:'Левое'},
    non_join:{navigator:'Слияние',icon:'bg-vendor-icon-calcdata',before:'Левое'},
    renamed_owner:{navigator:'Orders',icon:'bg-vendor-icon-joindata',before:'Левое'},
    foreign_node:{navigator:'Слияние',icon:'bg-vendor-icon-joindata',before:'Левое'},
    // A literal alias covers only the new Join's caption; an existing Join
    // with another automatic caption still needs its navigator caption.
    existing_caption:{navigator:'Слияние',icon:'bg-vendor-icon-joindata',before:'Полное_customer_id'},
    // Each condition of the alias holds alone: the navigator key, its label and one vendor icon token.
    dup_suffix:{navigator:'Слияние',key:'Слияние_1',icon:'bg-vendor-icon-joindata',before:'Левое'},
    label_only_renamed:{navigator:'Orders',key:'Слияние',icon:'bg-vendor-icon-joindata',before:'Левое'},
    two_tokens:{navigator:'Слияние',icon:'bg-vendor-icon-joindata bg-vendor-icon-joindata-16',before:'Левое',ownerIcon:null},
  };
  for(const [mode,c] of Object.entries(modes)) {
    const expected='Внутреннее, customer_id',after='Внутреннее_customer_id';
    const page=new Page(),base='MF;TF-1;',panel=page.add('div',base+'NavigationBar;NavigationPanel');
    let path='';const breadcrumbs=[];
    for(const label of ['Сервер','Пакеты','Package1','Модуль1','Сценарий',c.navigator,'Настройка']) {
      path+=(path?'>':'')+(label===c.navigator?c.key??label:label);
      const crumb=page.add('a',base+'cnrNaviMode;b.s_'+path,label,undefined,panel);breadcrumbs.push(crumb);
      if(label==='Сценарий')page.add('span',null,'',undefined,crumb).attrs.class='maptree-icon-workflow';
      if(label===c.navigator)page.add('span',null,'',undefined,crumb).attrs.class=c.icon;
      if(label==='Настройка')page.add('span',null,'',undefined,crumb).attrs.class='maptree-icon-wizard';
    }
    const wizard=page.add('div',base+'WizrdMCF');
    for(const [key,value] of [['edtDisplayName',expected],['cbxNodeTitleMode','Автоматическая метка']]) {
      const owner=page.add('div',base+'WizrdMCF;DoneWizard;'+key,'',undefined,wizard);
      page.add('input',null,'',undefined,owner).value=value;
    }
    page.add('button',base+'WizrdMCF;'+(completion==='done'?'btnDone':'btnExecute'),'Finish',{x:500,y:300,width:100,height:30},wizard);
    let postClickReads=0;
    const readNode=async()=>{const graph=page.events.includes('click')&&++postClickReads>1;
      return {verified:true,document_id:'doc',workflow_id:'workflow',node_id:graph&&postClickReads>=4&&mode==='foreign_node'?'foreign':'node',
        surface:graph?'graph':'wizard',tid:base+(graph?'Graph;'+(postClickReads<4?c.before:after):'WizrdMCF')};};
    page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
      {expected_build:build,expected_origin:origin,kind:'workspace-ui',join_design_title:NODE_TYPES['transform.join_data'].title,
        prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},...options},readNode));
    const snapshot=await page.observe(),button=snapshot.ui.elements.find(e=>e.wizard_finish);
    assert.ok(button,mode);
    const click=page.mouse.click;page.mouse.click=async(...args)=>{
      await click(...args);
      wizard.remove();breadcrumbs.at(-1).remove();breadcrumbs.at(-2).remove();
      const graph=page.add('div',base+'ModelForm;cmpDiagram'),node=page.add('g',base+'Graph;'+after,'',undefined,graph);
      page.add('span',base+'Graph;'+after+';Label;Label',expected,undefined,node);
    };
    page.waitForTimeout=async ms=>{page.clock.advance(ms);};
    const result=await page.act({verb:completion==='done'?'finish_wizard':'execute_wizard',ref:button.ref},snapshot);
    const success=mode==='join';
    assert.equal(result.status,success?'SUCCEEDED':'AMBIGUOUS',mode+JSON.stringify(result.error));
    assert.equal(page.events.filter(e=>e==='click').length,1,mode);
    assert.equal(result.trace.filter(e=>e.event==='wizard_finish_label_rediscovery').length,success?1:0,mode);
    assert.equal(result.trace.some(e=>e.event===(completion==='done'?'wizard_finish_graph_verified':'wizard_execute_graph_verified')),success,mode);
    if(success)assert.equal(result.output.prepared_node_context.tid,base+'Graph;'+after);
    else assert.equal(result.error.code,'PREPARED_NODE_CONTEXT_CHANGED',mode);
    assert.equal(button.wizard_finish.owner.node.icon,'ownerIcon' in c?c.ownerIcon:c.icon,mode);
  }
});

test('date/time exposes untagged native checkbox images only for the exact cached row and flag',async()=>{
 for(const mode of ['valid','record_changed','flag_changed','duplicate_image','foreign_store']){
  const page=new Page(),base='MF;TF-1;WizrdMCF;DateReformWizard;';
  page.context.innerWidth=1000;page.context.innerHeight=800;
  const form=page.add('div','MF;TF-1;WizrdMCF','',{x:10,y:80,width:1000,height:600});
  const root=page.add('div',base.slice(0,-1),'',{x:20,y:90,width:900,height:500},form);
  const grid=page.add('div',base+'grdDataFormat;tbl','',{x:30,y:100,width:800,height:400},root);grid.attrs.id='date-grid';grid.id='date-grid';
  const row=page.add('table',null,'',{x:35,y:120,width:700,height:30},grid);Object.assign(row.attrs,{class:'x-grid-item','data-recordindex':'0','data-recordid':mode==='record_changed'?'other':'r0','data-boundview':'date-grid'});
  const cell=page.add('td',base+'colDoDateTimeFirst_0','',{x:160,y:120,width:100,height:30},row);
  const image=page.add('img',null,'',{x:200,y:125,width:16,height:16},cell);image.attrs.class='x-grid-checkcolumn';
  if(mode==='duplicate_image'){const second=page.add('img',null,'',{x:220,y:125,width:16,height:16},cell);second.attrs.class='x-grid-checkcolumn';}
  const record={isModel:true,internalId:'r0',data:{Func:0,ISO8601:false,DoDateTimeFirst:mode==='flag_changed',DoDateTimeLast:false,DoNumber:false,DoString:false}};
  page.context.Ext={getCmp:id=>id==='date-grid'?{el:{dom:grid},getStore:()=>({$className:mode==='foreign_store'?'Other':'Ext.data.Store',isLoading:()=>false,getData:()=>({items:[record]})})}:undefined};
  const s=await page.observe(),flags=s.ui.elements.filter(e=>e.date_time_cell?.role==='flag');
  assert.equal(flags.length,mode==='valid'?1:0,mode+JSON.stringify({wizard:s.wizard,elements:s.ui.elements.map(e=>({tid:e.tid,role:e.date_time_cell}))}));
  if(mode==='valid'){assert.equal(flags[0].date_time_cell.record_id,'r0');assert.equal(flags[0].date_time_cell.checked,false);assert.ok(flags[0].allowed_actions.includes('click'),JSON.stringify(flags[0]));assert.equal(flags[0].identity.anchor_tid,base+'colDoDateTimeFirst_0');}
 }
});

test('date orphan delete cells require the date wizard, exact cached row and an unbound optional output',async()=>{
 for(const mode of ['valid','linked','required','record_changed','other_wizard']){
  const page=new Page(),base='MF;TF-1;WizrdMCF;DerivedDataSourceMappingEngineOutputPortWizard;';
  page.context.innerWidth=1000;page.context.innerHeight=800;
  const form=page.add('div','MF;TF-1;WizrdMCF','',{x:10,y:80,width:900,height:600});
  if(mode!=='other_wizard'){const date=page.add('div','MF;TF-1;WizrdMCF;DateReformWizard','',{x:10,y:80,width:900,height:500},form);date.style.display='none';}
  const root=page.add('div',base.slice(0,-1),'',{x:20,y:90,width:850,height:500},form);
  page.add('button',base+'btnAddMappingColumn','',{x:30,y:90,width:20,height:20},root);
  const grid=page.add('div',base+'grdTargetColumns;tbl','',{x:30,y:100,width:800,height:400},root);grid.attrs.id='orphan-grid';grid.id='orphan-grid';
  const row=page.add('table',null,'',{x:35,y:120,width:700,height:30},grid);Object.assign(row.attrs,{class:'x-grid-item','data-recordindex':'0','data-recordid':mode==='record_changed'?'other':'r0','data-boundview':'orphan-grid'});
  const cell=page.add('td',base+'colTargetDelete_RenamedYear','',{x:650,y:120,width:30,height:30},row);
  const icon=page.add('img',null,'',{x:655,y:125,width:16,height:16},cell);icon.attrs.role='button';icon.attrs.class='x-action-col-icon';
  const record={isModel:true,internalId:'r0',data:{Name:'RenamedYear',Required:mode==='required',ConnectedRecord:mode==='linked'?{}:null}};
  page.context.Ext={getCmp:id=>id==='orphan-grid'?{el:{dom:grid},getStore:()=>({$className:'Ext.data.Store',isLoading:()=>false,getData:()=>({items:[record]})})}:undefined};
  const state=await page.observe(),cells=state.ui.elements.filter(e=>e.date_time_cell?.role==='output_delete');
  assert.equal(cells.length,mode==='valid'?1:0,mode+JSON.stringify({wizard:state.wizard,elements:state.ui.elements.map(e=>({tid:e.tid,date:e.date_time_cell}))}));
  if(mode==='valid'){assert.equal(cells[0].date_time_cell.record_id,'r0');assert.ok(cells[0].allowed_actions.includes('click'));}
 }
});

function groupingFixture() {
  const page=new Page(),base='MF;TF-1;WizrdMCF;GroupDataWizard;';
  page.context.innerWidth=1000;page.context.innerHeight=800;
  const box={x:30,y:100,width:500,height:300},wizard=page.add('div','MF;TF-1;WizrdMCF','',box);
  const grid=page.add('div',base+'grdUsedFields;tbl','',box,wizard);grid.attrs.id='group-grid';
  const spacer=page.add('div',null,'',box,grid);spacer.style.display='none';
  const container=page.add('div',null,'',box,grid);container.attrs.class='x-grid-item-container';
  const records=[];
  for(const [index,[key,type,text,header,summary]] of [
    ['Region','dtString','Region','6',0],['Quantity','dtInteger','Quantity (Сумма)','7',null],
    ['Revenue','dtFloat','Revenue (Сумма)',null,null],['Id','dtInteger','Id (Количество)',null,1]].entries()) {
    const rowBox={x:30,y:100+index*70,width:500,height:70};
    const row=page.add('table',null,'',rowBox,container);row.attrs={class:'x-grid-item','data-recordindex':String(index),'data-boundview':'group-grid'};
    const body=page.add('tbody',null,'',rowBox,row);let groupHeader;
    if(header) {
      const tr=page.add('tr',null,'',rowBox,body);
      groupHeader=page.add('div',base+'grdUsedFields;tbl;GroupHeader;'+header,header==='6'?'Группа':'Показатели',rowBox,tr);
      groupHeader.attrs.class='x-grid-group-hd x-grid-group-hd-not-collapsible';groupHeader.attrs['data-groupname']=header;
    }
    const tr=page.add('tr',null,'',rowBox,body);tr.attrs.class='x-grid-row';
    const cell=page.add('td',base+'colUsedFields_'+key,text,rowBox,tr);
    const icon=page.add('div',null,'',rowBox,cell);icon.attrs.class='bg-TBGDataType-'+type+' bg-grid-icon';
    page.add('td',base+'colUsedFieldsDelete_'+key,'',rowBox,tr);
    let summaryRow;
    if(summary!==null) {
      summaryRow=page.add('tr',null,'',rowBox,body);summaryRow.attrs.class='x-grid-row-summary';
      page.add('td',base+'colUsedFields;SummaryRow-'+summary,'\u00a0',rowBox,summaryRow);
      page.add('td',base+'colUsedFieldsDelete;SummaryRow-'+summary,'\u00a0',rowBox,summaryRow);
    }
    records.push({row,body,tr,cell,icon,groupHeader,summaryRow});
  }
  return {page,base,wizard,grid,container,records};
}

test('grouping rendered readback binds sections and SUM COUNT without claiming coverage or output types',async()=>{
  const {page}=groupingFixture(),full=await page.observe();
  const result=full.wizard.grouping;
  assert.equal(result.status,'rendered_grouping_rows',JSON.stringify(result));
  assert.deepEqual(result.keys.map(f=>[f.field_key,f.input_type]),[['Region','string']]);
  assert.deepEqual(result.measures.map(f=>[f.field_key,f.input_type,f.aggregations]),[
    ['Quantity','integer',['sum']],['Revenue','real',['sum']],['Id','integer',['count']]]);
  assert.equal(result.measures[0].section_ref,result.measures[2].section_ref);
  assert.notEqual(result.keys[0].section_ref,result.measures[0].section_ref);
  assert.equal(result.complete,false);assert.equal(result.source_identity_verified,false);
  assert.equal(result.aggregation_settings_verified,false);assert.equal(result.definition_coverage.status,'partial');
  const roots=await page.execute({mode:'observe',discover_roots:true});
  assert.equal(roots.output.wizard.grouping.status,'unobserved');
  const narrow=await page.execute({mode:'observe',root_ref:result.grid_ref});
  assert.deepEqual(narrow.output.wizard.grouping,result);
  const cell=await page.execute({mode:'observe',root_ref:result.measures[0].cell_ref});
  assert.equal(cell.output.wizard.grouping.status,'unobserved');
});

test('grouping readback rejects ambiguous stale or incomplete rendered section structures',async()=>{
  for(const mode of ['index_gap','reordered','missing_header','wrong_header','duplicate_header','missing_summary','wrong_summary',
    'early_summary','extra_row','clipped','duplicate_cell','unknown_aggregate','multiple_aggregates','missing_type','ambiguous_type','editor','foreign_boundview','hidden_row']) {
    const {page,base,wizard,container,records:r}=groupingFixture();
    if(mode==='index_gap')r[2].row.attrs['data-recordindex']='3';
    if(mode==='reordered')container.children=[r[1].row,r[0].row,r[2].row,r[3].row];
    if(mode==='missing_header')r[1].groupHeader.remove();
    if(mode==='wrong_header')r[1].groupHeader.ownText='Группа';
    if(mode==='duplicate_header')page.add('div',r[1].groupHeader.attrs['data-tid'],'Показатели',r[1].row.box,r[1].tr).attrs.class='x-grid-group-hd';
    if(mode==='missing_summary')r[0].summaryRow.remove();
    if(mode==='wrong_summary')r[0].summaryRow.children[0].attrs['data-tid']=base+'colUsedFields;SummaryRow-1';
    if(mode==='early_summary')r[0].body.children.reverse();
    if(mode==='extra_row')page.add('tr',null,'',r[1].row.box,r[1].body);
    if(mode==='clipped')r[3].row.box.y=700;
    if(mode==='duplicate_cell')page.add('td',r[2].cell.attrs['data-tid'],'',r[2].row.box,r[2].tr);
    if(mode==='unknown_aggregate')r[1].cell.ownText='Quantity (Среднее)';
    if(mode==='multiple_aggregates')r[1].cell.ownText='Quantity (Сумма, Количество)';
    if(mode==='missing_type')r[1].icon.remove();
    if(mode==='ambiguous_type')r[1].icon.attrs.class+=' bg-TBGDataType-dtFloat';
    if(mode==='editor')page.add('div','MF;TF-1;WizrdMCF;FactorEditDialog','',r[1].row.box,wizard);
    if(mode==='foreign_boundview')r[1].row.attrs['data-boundview']='foreign-grid';
    if(mode==='hidden_row')r[1].row.style.visibility='hidden';
    const result=(await page.observe()).wizard.grouping;
    assert.equal(result.status,'unobserved',mode);assert.deepEqual(result.keys,[],mode);assert.deepEqual(result.measures,[],mode);
    assert.equal(result.complete,false,mode);
  }
});

test('grouping allows the observed 1/64px right border but rejects actual clipping and viewport overflow',async()=>{
  for(const [extra,viewport,expected] of [[1/64,1000,'rendered_grouping_rows'],[1/32,1000,'unobserved'],[1,1000,'unobserved'],[1/64,530,'unobserved']]) {
    const {page,records}=groupingFixture();
    records[0].row.box={...records[0].row.box,width:500+extra};
    page.context.innerWidth=viewport;
    assert.equal((await page.observe()).wizard.grouping.status,expected,JSON.stringify({extra,viewport}));
  }
});

test('output port mapping is recognized narrowly and conflicting visible variants stay ambiguous',async()=>{
  for(const conflict of [false,true]) {
    const page=new Page(),form=page.add('div','MF;TF-1;WizrdMCF');
    page.add('button','MF;TF-1;WizrdMCF;DerivedDataSourceOutputSocketWizard;btnAddMappingColumn','',undefined,form);
    if(conflict)page.add('button','MF;TF-1;WizrdMCF;ColumnsMappingEngineOutputPortWizard;btnAddMappingColumn','',undefined,form);
    const full=await page.observe();
    const narrow=await page.execute({mode:'observe',root_ref:full.wizard.root_ref});
    assert.equal(narrow.output.wizard.stage,conflict?null:'output_mapping');
    assert.equal(narrow.output.wizard.stage_status,conflict?'ambiguous':'observed');
  }
});

// D38b lab-3 probe (headers-d38.xlsx, header_rows 4): Loginom labels the field «2026|Итог  двойной   пробел»; the rendered
// definition was read as «2026|Итог двойной пробел», differed from the native mapping and the Excel import ended AMBIGUOUS
// «Derived output definition differs». The label cell's DOM text keeps the native whitespace; only the screen collapses it.
test('D38b an output column label keeps its native repeated whitespace',async()=>{
 const page=new Page(),base='MF;TF-1;WizrdMCF;',form=page.add('div',base.slice(0,-1));
 page.add('button',base+'DerivedDataSourceOutputSocketWizard;btnAddMappingColumn','',undefined,form);
 const stem=base+'DerivedDataSourceOutputSocketWizard;',table=page.add('table',null,'',undefined,form),row=page.add('tr',null,'',undefined,table);
 page.add('td',stem+'colName_Total','Total',undefined,row);
 const label=page.add('td',stem+'colDisplayName_Total','2026|Итог  двойной   пробел',undefined,row);
 page.add('span',null,'',undefined,label).attrs.class='bg-TBGDataType-dtFloat';
 const full=await page.observe(),narrow=await page.execute({mode:'observe',root_ref:full.wizard.root_ref});
 assert.equal(narrow.status,'SUCCEEDED');
 assert.equal(narrow.output.wizard.output_columns.fields[0].label,'2026|Итог  двойной   пробел');
 assert.equal(narrow.output.wizard.output_columns.fields[0].name,'Total');
});

test('output columns bind names labels and types to real rows, excluding summary duplicates',async()=>{
  for(const mode of ['valid','duplicate','wrong_row','unknown_type','long_name']) {
    const page=new Page(),base='MF;TF-1;WizrdMCF;',form=page.add('div',base.slice(0,-1));
    page.add('button',base+'DerivedDataSourceOutputSocketWizard;btnAddMappingColumn','',undefined,form);
    const stem=base+'DerivedDataSourceOutputSocketWizard;',table=page.add('table',null,'',undefined,form);
    const row=page.add('tr',null,'',undefined,table);
    page.add('td',stem+'colName_QuantitySum',mode==='long_name'?'x'.repeat(250):'QuantitySum',undefined,row);
    const labelRow=mode==='wrong_row'?page.add('table',null,'',undefined,form):row;
    const label=page.add('td',stem+'colDisplayName_QuantitySum','Quantity|Сумма',undefined,labelRow);
    page.add('span',null,'',undefined,label).attrs.class=mode==='unknown_type'?'unknown':'bg-TBGDataType-dtInteger';
    const summary=page.add('tr',null,'',undefined,table);summary.attrs.class=mode==='duplicate'?'':'x-grid-row-summary';
    page.add('td',stem+'colName_QuantitySum','',undefined,summary);
    page.add('td',stem+'colDisplayName_QuantitySum','',undefined,summary);
    const full=await page.observe(),narrow=await page.execute({mode:'observe',root_ref:full.wizard.root_ref});
    assert.equal(narrow.status,'SUCCEEDED');
    assert.deepEqual(narrow.output.wizard.output_columns,full.wizard.output_columns);
    const columns=narrow.output.wizard.output_columns;
    assert.equal(columns.complete,false);assert.equal(columns.settings_applied,false);
    if(mode==='valid'){assert.equal(columns.fields.length,1);assert.equal(columns.fields[0].type,'integer');assert.equal(columns.fields[0].name,'QuantitySum');}
    else assert.ok(columns.fields.every(f=>f.status!=='observed'),mode);
  }
});

function outputColumnEditorFixture(){
  const page=new Page(),base='MF;TF-1;WizrdMCF;',form=page.add('div',base.slice(0,-1));
  page.add('button',base+'DerivedDataSourceOutputSocketWizard;btnAddMappingColumn','',undefined,form);
  const table=page.add('table',null,'',undefined,form);table.attrs.class='x-grid-item-selected';
  page.add('td',base+'DerivedDataSourceOutputSocketWizard;colName_Quantity','Quantity',undefined,table);
  const label=page.add('td',base+'DerivedDataSourceOutputSocketWizard;colDisplayName_Quantity','Quantity|Сумма',undefined,table);
  page.add('span',null,'',undefined,label).attrs.class='bg-TBGDataType-dtInteger';
  const dialog=page.add('div',base+'EditColumnDefForm');dialog.attrs.class='x-window';const inputs={};
  for(const [key,value] of [['edtName','Quantity'],['edtDisplayName','Quantity|Сумма'],['cbxDataType','Целый'],['cbxDataKind','Непрерывный'],['cbxUsageType','Не задано']]) {
    const owner=page.add('div',base+'EditColumnDefForm;'+key,'',undefined,dialog),input=page.add('input',null,'',undefined,owner);
    input.value=value;input.box={x:300,y:200+Object.keys(inputs).length*40,width:120,height:25};inputs[key]=input;
  }
  return {page,base,form,table,dialog,inputs};
}

async function observeOutputColumnBatch({page,base},label='Sum'){
  const full=await page.observe(),root_ref=full.wizard.column_parameters.root_ref;
  const node={verified:true,surface:'wizard',document_id:'doc',workflow_id:'wf',node_id:'node',tid:base.slice(0,-1)};
  const binding={node:structuredClone(node),workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}};
  const primitive=vm.runInContext('('+workspaceUiCapability.toString()+')',page.context);
  const run=options=>primitive(page,{expected_build:build,expected_origin:origin,prepared_node_context:binding,...options},
    async()=>structuredClone(node));
  const snapshot=(await run({mode:'observe',root_ref})).output;
  const action={verb:'set_wizard_fields',fields:Object.entries({name:'QuantitySum',label}).map(([name,text])=>({
    ref:snapshot.wizard.column_parameters.fields[name].input_ref,text}))};
  validateNodeUiAction(action,snapshot,binding);
  return {node,snapshot,act:()=>run({mode:'act',snapshot,action})};
}

// Hunt run 02a, 2026-12-27: a hint over the middle of the name input. The observation proved another visible point of the
// same input, but the step tried only the middle and stopped the node for good.
for(const covered of ['middle','late','whole'])test('an output batch clicks the observed visible point of a partly covered input: '+covered,async()=>{
  const editor=outputColumnEditorFixture(),{page,inputs}=editor;
  Object.assign(page.context,{innerWidth:1000,innerHeight:800});
  const hint=page.add('div',null,'',{...inputs.edtName.box,x:inputs.edtName.box.x+50,width:150});
  if(covered==='whole')hint.box.x=inputs.edtName.box.x;
  const {snapshot,act}=await observeOutputColumnBatch(editor);
  const input=snapshot.ui.elements.find(e=>e.ref===snapshot.wizard.column_parameters.fields.name.input_ref);
  if(covered==='whole')assert.equal(input.interaction.state,'point_not_observed');
  else assert.deepEqual(clone(input.interaction),{state:'point_observed',point:{x:330,y:212.5}});
  if(covered==='late')page.beforeHandleGeometry=element=>{if(element===inputs.edtName)hint.box.x=inputs.edtName.box.x;};
  const result=await act();
  if(covered==='middle'){
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    assert.deepEqual(page.clickedPoints[0],{x:330,y:212.5,clickCount:1});
    assert.deepEqual([inputs.edtName.value,inputs.edtDisplayName.value],['QuantitySum','Sum']);
  }else{
    assert.equal(result.status,'NOT_APPLIED');assert.equal(result.error.code,'UI_REFERENCE_OBSCURED');
    assert.equal(result.effect_possible,false);assert.deepEqual(page.clickedPoints,[]);
  }
});

test('W1 rejects an output batch when the native owner changes on Tab after the name',async()=>{
  const editor=outputColumnEditorFixture(),{page,inputs}=editor;
  const {node,act}=await observeOutputColumnBatch(editor);
  page.onPress=(key,element)=>{if(key==='Tab'&&element===inputs.edtName)node.node_id='foreign';};

  const result=await act();
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.error.code,'WIZARD_CONTEXT_CHANGED');
  assert.equal(result.effect_possible,true);
  assert.equal(inputs.edtName.value,'QuantitySum');
  assert.equal(inputs.edtDisplayName.value,'Quantity|Сумма');
  assert.equal(page.events.filter(event=>event==='click').length,1);
  assert.equal(page.events.filter(event=>event==='keyboard_type').length,1);
});

test('W13 refuses a different output batch owner between observation and action in the same DOM epoch',async()=>{
  const editor=outputColumnEditorFixture(),{page,inputs}=editor;
  const {node,snapshot,act}=await observeOutputColumnBatch(editor);
  node.node_id='foreign';

  const result=await act();
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.code,'WIZARD_CONTEXT_CHANGED');
  assert.equal(result.effect_possible,false);
  assert.deepEqual(clone(result.output.dom_epoch),clone(snapshot.dom_epoch));
  assert.equal(result.output.prepared_node_context.node_id,'foreign');
  assert.deepEqual(page.events,[]);
  assert.equal(inputs.edtName.value,'Quantity');
  assert.equal(inputs.edtDisplayName.value,'Quantity|Сумма');
});

test('R5 preserves an unlinked output label the application changed to the new name',async()=>{
  const editor=outputColumnEditorFixture(),{page,inputs}=editor;
  const {act}=await observeOutputColumnBatch(editor);
  page.onPress=(key,element)=>{
    if(key==='Tab'&&element===inputs.edtName)inputs.edtDisplayName.value=inputs.edtName.value;
  };

  const result=await act();
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.error.code,'WIZARD_CONTEXT_CHANGED');
  assert.equal(inputs.edtName.value,'QuantitySum');
  assert.equal(inputs.edtDisplayName.value,'QuantitySum');
  assert.equal(page.events.filter(event=>event==='click').length,1);
  assert.equal(page.events.filter(event=>event==='keyboard_type').length,1);
});

test('output column typed editing preserves the selected row and all other parameters',async()=>{
  for(const mode of ['name','label','linked_name','linked_wrong','unlinked_changed','type_changed','selection_changed','missing_type',
    'combo','combo_kind_changed','combo_busy','batch_linked','batch_linked_satisfied','batch_unlinked_changed','batch_linked_signature_changed']) {
    const editor=outputColumnEditorFixture(),{page,base,form,table,dialog,inputs}=editor;
    if(mode.startsWith('combo')) {
      const stem=base+'EditColumnDefForm;cbxDataType;';
      const list=page.add('div',stem+'boundlist','',{x:600,y:300,width:140,height:40});
      page.add('div',stem+'boundlist;Вещественный','Вещественный',{x:605,y:305,width:130,height:25},list);
      if(mode==='combo_busy')dialog.attrs.class='x-window bg-mask-message';
      else {form.attrs.class='bg-mask-message';form.attrs['bg-mask-text']='Загрузка';}
      const snapshot=await page.observe(),first=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option');
      assert.ok(first);
      const read=await page.execute({mode:'observe',root_ref:first.wizard_combo.list_ref});
      const option=read.output.ui.elements.find(e=>e.wizard_combo?.kind==='option');
      const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);list.remove();inputs.cbxDataType.value='Вещественный';
        if(mode==='combo_kind_changed')inputs.cbxDataKind.value='Дискретный';};
      const result=await page.act({verb:'select_wizard_option',ref:option.ref},read.output);
      assert.equal(result.status,['combo','combo_enable_kind'].includes(mode)?'SUCCEEDED':mode==='combo_busy'?'NOT_APPLIED':'AMBIGUOUS',mode+JSON.stringify(result.error));
      assert.equal(page.events.filter(e=>e==='click').length,mode==='combo_busy'?0:1);
      continue;
    }
    if(mode.startsWith('linked_')||mode.startsWith('batch_linked'))inputs.edtDisplayName.value='Quantity';
    if(mode==='missing_type')inputs.cbxDataType.remove();
    if(mode.startsWith('batch_')){
      const {act}=await observeOutputColumnBatch(editor,mode==='batch_linked_satisfied'?'QuantitySum':'Sum');
      page.onPress=(key,element)=>{
        if(key!=='Tab'||element!==inputs.edtName)return;
        inputs.edtDisplayName.value=mode==='batch_unlinked_changed'?'App choice':'QuantitySum';
        if(mode==='batch_linked_signature_changed')inputs.edtDisplayName.attrs.name='foreign-signature';
      };
      const result=await act();
      const verified=['batch_linked','batch_linked_satisfied'].includes(mode);
      assert.equal(result.status,verified?'SUCCEEDED':'AMBIGUOUS',mode+JSON.stringify(result.error));
      assert.equal(page.events.filter(e=>e==='keyboard_type').length,mode==='batch_linked'?2:1);
      assert.equal(inputs.edtDisplayName.value,mode==='batch_linked'?'Sum':mode==='batch_unlinked_changed'?'App choice':'QuantitySum');
      continue;
    }
    const full=await page.observe(),root_ref=full.wizard.column_parameters.root_ref;
    const read=await page.execute({mode:'observe',root_ref});
    const target=read.output.ui.elements.find(e=>e.wizard_field?.scope==='output_column' && e.wizard_field.name===(mode==='label'?'label':'name'));
    if(mode==='missing_type'){assert.equal(target,undefined);continue;}
    assert.ok(target);
    page.onPress=key=>{if(key==='Tab'){if(mode==='type_changed')inputs.cbxDataType.value='Вещественный';if(mode==='selection_changed')table.attrs.class='';if(mode==='linked_name'||mode==='unlinked_changed')inputs.edtDisplayName.value='QuantitySum';if(mode==='linked_wrong')inputs.edtDisplayName.value='Wrong';}};
    const result=await page.act({verb:'set_wizard_field',ref:target.ref,text:'QuantitySum'},read.output);
    assert.equal(result.status,['name','label','linked_name'].includes(mode)?'SUCCEEDED':'AMBIGUOUS',mode+JSON.stringify(result.error));
    if(['name','label','linked_name'].includes(mode))assert.ok(result.trace.some(e=>e.event==='wizard_draft_value_verified' && e.scope==='output_column' && e.settings_applied===false));
  }
});

test('input and output editors apply and cancel verify all row properties after one click',async()=>{
  for(const direction of ['input','output'])for(const mode of ['apply','cancel','wrong_type','wrong_kind','cancel_replaced','lost_reply','busy_delayed','busy_long','busy_permanent','busy_foreign_tab','busy_foreign_dialog']) {
    const clock=fixtureClock(),page=new Page({clock:clock.Date}),base='MF;TF-1;WizrdMCF;',form=page.add('div',base.slice(0,-1));
    const editor=direction==='input'?'EditTuneColumnDefForm':'EditColumnDefForm',usageColumn=direction==='input'?'colUsageType_':'colDefaultUsageType_';
    const stem=base+(direction==='input'?'TuneDataSourceMappingWizard;':'DerivedDataSourceOutputSocketWizard;');page.add('button',stem+'btnAddMappingColumn','',undefined,form);
    let table;
    const createRow=(name='Quantity',type='Integer',kind='Непрерывный')=>{
      table=page.add('table',null,'',undefined,form);table.attrs.class='x-grid-item-selected';
      page.add('td',stem+'colName_'+name,name,undefined,table);
      const label=page.add('td',stem+'colDisplayName_'+name,'Sum',undefined,table);page.add('span',null,'',undefined,label).attrs.class='bg-TBGDataType-dt'+type;
      page.add('td',stem+'colDataKind_'+name,kind,undefined,table);page.add('td',stem+usageColumn+name,'Не задано',undefined,table);
    };createRow();
    const dialog=page.add('div',base+editor);dialog.attrs.class='x-window';
    for(const [key,value] of [['edtName','QuantitySum'],['edtDisplayName','Sum'],['cbxDataType','Целый'],['cbxDataKind','Непрерывный'],['cbxUsageType','Не задано']]) {
      const owner=page.add('div',base+editor+';'+key,'',undefined,dialog);page.add('input',null,'',undefined,owner).value=value;
    }
    const cancel=mode.startsWith('cancel'),verb=cancel?'cancel_output_column':'apply_output_column';
    page.add('button',base+editor+';'+(cancel?'btnCancel':'btnApply'),'Close',{x:600,y:400,width:80,height:25},dialog);
    if(mode==='busy_long')page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
      {expected_build:build,expected_origin:origin,settlement_timeout_ms:120000,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},...options},
      async()=>({verified:true,node_id:'node',surface:'wizard',tid:'MF;TF-1;WizrdMCF'})));
    const full=await page.observe(),read=await page.execute({mode:'observe',root_ref:full.wizard.column_parameters.root_ref});
    const target=read.output.ui.elements.find(e=>e.column_close);assert.ok(target);
    let waits=0,mask;
    page.waitForTimeout=async ms=>{clock.advance(ms+(mode==='busy_long'?5000:0));waits++;if(['busy_delayed','busy_long'].includes(mode)&&waits===20)mask.remove();if(mode==='busy_foreign_tab'&&waits===2)page.tab.attrs['data-tid']='foreign-tab';if(mode==='busy_foreign_dialog'&&waits===2)page.add('div','foreign-dialog','Other').attrs.class='x-window';};
    const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);dialog.remove();
      if(mode!=='cancel'){table.remove();createRow(cancel?'Quantity':'QuantitySum',mode==='wrong_type'?'Float':'Integer',mode==='wrong_kind'?'Дискретный':'Непрерывный');}
      if(mode.startsWith('busy_')){mask=page.add('div','column-loading','Загрузка');mask.attrs.class='x-mask-msg';}
      if(mode==='lost_reply')throw new Error('Lost reply');
    };
    const result=await page.act({verb,ref:target.ref},read.output);
    assert.equal(result.status,['apply','cancel','busy_delayed'].includes(mode)?'SUCCEEDED':'AMBIGUOUS',mode+JSON.stringify(result.error));
    if(mode==='busy_permanent')assert.equal(result.error.code,'UI_DEADLINE_EXCEEDED');
    if(['busy_foreign_tab','busy_foreign_dialog'].includes(mode))assert.equal(waits,2);
    if(mode==='busy_long'){
      assert.equal(result.error.code,'OUTPUT_COLUMN_NOT_CONFIRMED');
      assert.ok(waits<20);
    }
    assert.equal(page.events.filter(e=>e==='click').length,1);
  }
});

test('output-port context binds distinct node and port breadcrumbs and rejects wrong ownership',async()=>{
  for(const mode of ['valid','socket','input_port','wrong_folder','missing_workflow','duplicate','overflow_bound','overflow_unbound']) {
    const page=new Page(),base='MF;TF-1;',wizard=page.add('div',base+'WizrdMCF');
    page.add('button',base+(mode==='socket'?'WizrdMCF;DataSetOutputSocketWizard;grdTargetColumns;tbl':'WizrdMCF;DerivedDataSourceOutputSocketWizard;btnAddMappingColumn'),'',undefined,wizard);
    const panel=page.add('div',base+'NavigationBar;NavigationPanel');let path='';
    const items=[['Package','maptree-icon-package'],['Workflow',mode==='missing_workflow'?'':'maptree-icon-workflow'],['Group','bg-vendor-icon-groupdata'],
      ['Outputs',mode==='wrong_folder'?'maptree-icon-modelinputports':'maptree-icon-modeloutputports'],
      ['Result',mode==='input_port'?'bg-vendor-icon-inputdatasourcesocketdef':mode==='socket'?'bg-vendor-icon-datasetoutputsocketdef':'bg-vendor-icon-deriveddatasourceoutputsocketdef'],[mode.startsWith('overflow')?'Настройка':'Settings','maptree-icon-wizard']];
    for(const [label,icon] of items){path+=(path?'>':'')+label;const tid=base+'cnrNaviMode;b.s_'+path;
      const crumb=page.add('a',tid,label,undefined,panel);page.add('span',null,'',undefined,crumb).attrs.class=icon;
      if(mode.startsWith('overflow')&&label==='Настройка')crumb.style.display='none';
      if(mode==='duplicate' && label==='Result')page.add('a',tid,label,undefined,panel);
    }
    if(mode==='overflow_bound')page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
      {expected_build:build,expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},...options},
      async()=>({verified:true,surface:'wizard',node_id:'node',output_port:{direction:'output',port:0}})));
    const full=await page.observe(),narrow=await page.execute({mode:'observe',root_ref:full.wizard.root_ref});
    const context=narrow.output.wizard.port_context;
    assert.deepEqual(context,full.wizard.port_context);assert.notEqual(narrow.output.wizard.owner_context.status,'observed');
    assert.equal(context.opening_verified,false);
    if(['valid','socket','overflow_bound'].includes(mode)){assert.equal(context.status,'observed');assert.equal(context.node.label,'Group');assert.equal(context.port.label,'Result');assert.equal(context.kind,'output_data');}
    else assert.notEqual(context.status,'observed',mode);
  }
});

test('node and socket output mapping read source cells without inventing source identity',async()=>{
  for(const formName of ['ColumnsMappingEngineOutputPortWizard','DerivedDataSourceOutputSocketWizard','DerivedDataSourceMappingEngineOutputPortWizard']) {
    for(const mode of ['mapped','unmapped','missing','blank','duplicate','wrong_row','contradiction','unknown_type','long_label']) {
      const page=new Page(),base='MF;TF-1;WizrdMCF;',form=page.add('div',base.slice(0,-1)),stem=base+formName+';';
      page.add('button',stem+'btnAddMappingColumn','',undefined,form);
      const row=page.add('table',null,'',undefined,form);
      const name=page.add('td',stem+'colName_Total','Total',undefined,row);
      const label=page.add('td',stem+'colDisplayName_Total','Total',undefined,row);
      page.add('span',null,'',undefined,label).attrs.class='bg-TBGDataType-dtFloat';
      if(mode!=='missing') {
        const parent=mode==='wrong_row'?page.add('table',null,'',undefined,form):row;
        const source=page.add('td',stem+'colSourceDisplayName_Total',['unmapped','blank'].includes(mode)?'':mode==='long_label'?'x'.repeat(250):'Quantity|Сумма',undefined,parent);
        if(['unmapped','contradiction'].includes(mode))page.add('div',null,'',undefined,source).attrs.class='bg-cell-null-value';
        if(!['unmapped','blank'].includes(mode))page.add('span',null,'',undefined,source).attrs.class=mode==='unknown_type'?'bg-TBGDataType-dtUnknown':'bg-TBGDataType-dtFloat';
        if(mode==='duplicate')page.add('td',stem+'colSourceDisplayName_Total','Other',undefined,row);
        const summary=page.add('tr',null,'',undefined,row);summary.attrs.class='x-grid-row-summary';
        page.add('td',stem+'colSourceDisplayName_Total','Summary',undefined,summary);
      }
      const full=await page.observe(),narrow=await page.execute({mode:'observe',root_ref:full.wizard.output_columns.fields[0].name_ref});
      assert.equal(full.wizard.stage,'output_mapping');
      assert.deepEqual(narrow.output.wizard.output_columns,full.wizard.output_columns);
      const source=full.wizard.output_columns.fields[0].source;
      assert.equal(source.status,mode==='mapped'?'rendered_source':mode==='unmapped'?'unmapped':['missing','wrong_row'].includes(mode)?'unobserved':'ambiguous',mode);
      assert.equal(source.identity_verified,false);
      if(mode==='mapped'){assert.equal(source.label,'Quantity|Сумма');assert.equal(source.type,'real');}
    }
  }
});

test('field parameters read row types caching and exclusion separately from port mapping',async()=>{
  for(const mode of ['valid','excluded','missing_check','duplicate_check','missing_cache','conflict']) {
    const page=new Page(),base='MF;TF-1;WizrdMCF;',form=page.add('div',base.slice(0,-1)),stem=base+'ReformColumnsWizard;';
    page.add('div',stem+'grdTargetColumns;tbl','',undefined,form);
    if(mode==='conflict')page.add('button',base+'DerivedDataSourceOutputSocketWizard;btnAddMappingColumn','',undefined,form);
    const row=page.add('table',null,'',undefined,form);
    page.add('td',stem+'colName_QuantitySum','QuantitySum',undefined,row);
    const label=page.add('td',stem+'colDisplayName_QuantitySum','QuantitySum',undefined,row);
    page.add('span',null,'',undefined,label).attrs.class='bg-TBGDataType-dtInteger';
    page.add('td',stem+'colDataKind_QuantitySum','Непрерывный',undefined,row);
    page.add('td',stem+'colDefaultUsageType_QuantitySum','Не задано',undefined,row);
    if(mode!=='missing_cache')page.add('td',stem+'colCachingMethod_QuantitySum','Отключено',undefined,row);
    const excluded=page.add('td',stem+'colExcluded_QuantitySum','',undefined,row);
    if(mode!=='missing_check')page.add('img',null,'',undefined,excluded).attrs.class='x-grid-checkcolumn'+(mode==='excluded'?' x-grid-checkcolumn-checked':'');
    if(mode==='duplicate_check')page.add('img',null,'',undefined,excluded).attrs.class='x-grid-checkcolumn';
    const full=await page.observe();
    if(mode==='conflict'){assert.equal(full.wizard.stage,null);assert.equal(full.wizard.reform_columns,undefined);continue;}
    assert.equal(full.wizard.stage,'field_parameters');assert.equal(full.wizard.output_columns,undefined);
    const columns=full.wizard.reform_columns,field=columns.fields[0];
    assert.equal(field.type,'integer');assert.equal(field.caching,mode==='missing_cache'?null:'Отключено');
    assert.equal(field.excluded,['missing_check','duplicate_check'].includes(mode)?null:mode==='excluded');
    assert.equal(field.source,undefined);assert.equal(columns.complete,false);assert.equal(columns.settings_applied,false);
    const narrow=await page.execute({mode:'observe',root_ref:field.name_ref});
    assert.deepEqual(narrow.output.wizard.reform_columns,columns);
  }
});

test('reform editor reads seven native parameters including disabled cache and owner checkbox state',async()=>{
  for(const mode of ['global','global_duplicate','global_impostor','global_foreign_wizard','valid','checked','missing_display','duplicate_display','duplicate_form','long_name','combo','combo_enable_kind','combo_wrong_kind','combo_excluded','combo_cache','cache_picker','combo_busy','combo_lost']) {
    const page=new Page(),base='MF;TF-1;WizrdMCF;',form=page.add('div',base.slice(0,-1)),stem=base+'ReformColumnsWizard;';
    page.add('div',stem+'grdTargetColumns;tbl','',undefined,form);
    const row=page.add('table',null,'',undefined,form);row.attrs.class='x-grid-item-selected';
    page.add('td',stem+'colName_QuantitySum','QuantitySum',undefined,row);
    const label=page.add('td',stem+'colDisplayName_QuantitySum','QuantitySum',undefined,row);
    page.add('span',null,'',undefined,label).attrs.class='bg-TBGDataType-dtInteger';
    const dialogBase=mode.startsWith('global')?'':base;
    const dialog=page.add('div',dialogBase+'EditReformColumnDefForm');dialog.attrs.class=mode==='global_impostor'?'':'x-window';
    if(mode==='global_foreign_wizard')page.add('div','MF;TF-2;WizrdMCF');
    const root=dialogBase+'EditReformColumnDefForm;',inputs={};
    for(const [key,value] of [['edtName',mode==='long_name'?'x'.repeat(257):'QuantitySum'],['edtDisplayName','QuantitySum'],['cbxDataType','Целый'],['cbxDataKind','Непрерывный'],['cbxUsageType','Не задано'],['cntMain;cbxCachingMethod','Отключено']]) {
      const owner=page.add('div',root+key,'',undefined,dialog),input=page.add('input',null,'',undefined,owner);input.value=value;inputs[key]=input;
      if(key.endsWith('cbxCachingMethod'))input.disabled=mode!=='cache_picker';
    }
    const owner=page.add('div',root+'cntMain;chbExcluded','',undefined,dialog);owner.attrs.class=mode==='checked'?'x-form-cb-checked':'';
    const hidden=page.add('input',null,'',undefined,owner);hidden.checked=false;
    if(mode!=='missing_display')page.add('span',root+'cntMain;chbExcluded;DisplayEl','',undefined,owner).attrs.class='x-form-checkbox';
    if(mode==='duplicate_display')page.add('span',root+'cntMain;chbExcluded;DisplayEl','',undefined,owner).attrs.class='x-form-checkbox';
    if(mode==='duplicate_form' || mode==='global_duplicate')page.add('div',base+'EditReformColumnDefForm');
    if(mode==='combo_enable_kind'){inputs.cbxDataType.value='Строковый';inputs.cbxDataKind.disabled=true;}
    if(mode==='cache_picker'){
      page.add('div',root+'cntMain;cbxCachingMethod;trg_picker','',undefined,dialog);
      const full=await page.observe();
      assert.ok(full.ui.elements.some(e=>e.wizard_combo?.field?.name==='caching'&&e.wizard_combo.kind==='picker'));continue;
    }
    if(mode.startsWith('combo')) {
      const list=page.add('div',root+'cbxDataType;boundlist','',{x:600,y:300,width:140,height:40});
      page.add('div',root+'cbxDataType;boundlist;Вещественный','Вещественный',{x:605,y:305,width:130,height:25},list);
      form.attrs.class='bg-mask-message';form.attrs['bg-mask-text']='Загрузка';
      if(mode==='combo_busy')dialog.attrs.class='x-window bg-mask-message';
      const full=await page.observe(),first=full.ui.elements.find(e=>e.wizard_combo?.kind==='option');assert.ok(first);
      const read=await page.execute({mode:'observe',root_ref:first.wizard_combo.list_ref});
      const option=read.output.ui.elements.find(e=>e.wizard_combo?.kind==='option');assert.ok(option);
      const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);list.remove();
        inputs.cbxDataType.value='Вещественный';
        if(mode==='combo_enable_kind')inputs.cbxDataKind.disabled=false;
        if(mode==='combo_wrong_kind')inputs.cbxDataKind.value='Дискретный';
        if(mode==='combo_excluded')owner.attrs.class='x-form-cb-checked';
        if(mode==='combo_cache')inputs['cntMain;cbxCachingMethod'].value='При активации';
        if(mode==='combo_lost')throw new Error('lost reply');
      };
      const result=await page.act({verb:'select_wizard_option',ref:option.ref},read.output);
      assert.equal(result.status,['combo','combo_enable_kind'].includes(mode)?'SUCCEEDED':mode==='combo_busy'?'NOT_APPLIED':'AMBIGUOUS',mode+JSON.stringify(result.error));
      assert.equal(page.events.filter(e=>e==='click').length,mode==='combo_busy'?0:1);continue;
    }
    const full=await page.observe(),params=full.wizard.reform_parameters;
    if(['duplicate_form','global_duplicate','global_impostor','global_foreign_wizard'].includes(mode)){assert.equal(params.status,'ambiguous');assert.equal(params.fields,undefined);continue;}
    assert.equal(params.selected_column.name,'QuantitySum');assert.equal(Object.keys(params.fields).length,7);
    assert.equal(params.fields.caching.enabled,false);assert.equal(params.fields.caching.value,'Отключено');
    assert.equal(params.fields.name.truncated,mode==='long_name');
    assert.equal(params.fields.excluded.status,mode==='missing_display'?'unobserved':mode==='duplicate_display'?'ambiguous':'observed');
    if(['valid','checked'].includes(mode))assert.equal(params.fields.excluded.value,mode==='checked');
    const narrow=await page.execute({mode:'observe',root_ref:params.root_ref});
    assert.deepEqual(narrow.output.wizard.reform_parameters,params);
    assert.equal(params.applied_verified,false);
  }
});

test('reform editor close verifies caching exclusion and original row after one click',async()=>{
  for(const mode of ['global_apply','global_cancel','apply','cancel','wrong_type','wrong_kind','cancel_replaced','lost_reply','wrong_cache','wrong_excluded']) {
    const page=new Page(),base='MF;TF-1;WizrdMCF;',form=page.add('div',base.slice(0,-1));
    const stem=base+'ReformColumnsWizard;';page.add('button',stem+'grdTargetColumns;tbl','',undefined,form);
    let table;
    const createRow=(name='Quantity',type='Integer',kind='Непрерывный')=>{
      table=page.add('table',null,'',undefined,form);table.attrs.class='x-grid-item-selected';
      page.add('td',stem+'colName_'+name,name,undefined,table);
      const label=page.add('td',stem+'colDisplayName_'+name,'Sum',undefined,table);page.add('span',null,'',undefined,label).attrs.class='bg-TBGDataType-dt'+type;
      page.add('td',stem+'colDataKind_'+name,kind,undefined,table);page.add('td',stem+'colDefaultUsageType_'+name,'Не задано',undefined,table);
      page.add('td',stem+'colCachingMethod_'+name,'Отключено',undefined,table);
      const excluded=page.add('td',stem+'colExcluded_'+name,'',undefined,table);page.add('img',null,'',undefined,excluded).attrs.class='x-grid-checkcolumn';
    };createRow();
    const dialogBase=mode.startsWith('global')?'':base;
    const dialog=page.add('div',dialogBase+'EditReformColumnDefForm');dialog.attrs.class='x-window';
    for(const [key,value] of [['edtName','QuantitySum'],['edtDisplayName','Sum'],['cbxDataType','Целый'],['cbxDataKind','Непрерывный'],['cbxUsageType','Не задано'],['cntMain;cbxCachingMethod','Отключено']]) {
      const owner=page.add('div',dialogBase+'EditReformColumnDefForm;'+key,'',undefined,dialog);page.add('input',null,'',undefined,owner).value=value;
    }
    const excluded=page.add('div',dialogBase+'EditReformColumnDefForm;cntMain;chbExcluded','',undefined,dialog);
    page.add('span',dialogBase+'EditReformColumnDefForm;cntMain;chbExcluded;DisplayEl','',undefined,excluded).attrs.class='x-form-checkbox';
    const cancel=(mode.startsWith('cancel') || mode==='global_cancel'),verb=cancel?'cancel_reform_column':'apply_reform_column';
    page.add('button',dialogBase+'EditReformColumnDefForm;'+(cancel?'btnCancel':'btnApply'),'Close',{x:600,y:400,width:80,height:25},dialog);
    const full=await page.observe(),read=await page.execute({mode:'observe',root_ref:full.wizard.reform_parameters.root_ref});
    const target=read.output.ui.elements.find(e=>e.column_close);assert.ok(target);
    const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);dialog.remove();
      if(mode!=='cancel' && mode!=='global_cancel'){table.remove();createRow(cancel?'Quantity':'QuantitySum',mode==='wrong_type'?'Float':'Integer',mode==='wrong_kind'?'Дискретный':'Непрерывный');}
      if(mode==='wrong_cache')table.querySelectorAll('[data-tid="'+stem+'colCachingMethod_QuantitySum"]')[0].ownText='При активации';
      if(mode==='wrong_excluded')table.querySelectorAll('.x-grid-checkcolumn')[0].attrs.class+=' x-grid-checkcolumn-checked';
      if(mode==='lost_reply')throw new Error('Lost reply');
    };
    const result=await page.act({verb,ref:target.ref},read.output);
    assert.equal(result.status,['apply','cancel','global_apply','global_cancel'].includes(mode)?'SUCCEEDED':'AMBIGUOUS',mode+JSON.stringify(result.error));
    assert.equal(page.events.filter(e=>e==='click').length,1);
  }
});

test('storage row selection reads folder type from its own visible unique cell', async () => {
  const page=new Page(),row=page.add('table',null);
  row.attrs.class='x-grid-item';
  const cell=row.append(new Element('td',{'data-tid':'MF;TF-1;FileStorageForm;colName_test'},'test'));
  const type=row.append(new Element('td',{'data-tid':'MF;TF-1;FileStorageForm;colFileType_test'},'Папка'));
  const read=async()=> (await page.observe()).ui.elements.find(e=>e.tid===cell.getAttribute('data-tid')).storage_entry;
  const before=await read();assert.equal(before.kind,'folder');assert.equal(before.selected,false);assert.ok(before.row_ref);
  row.attrs.class+=' x-grid-item-selected';
  assert.deepEqual(await read(),{...before,selected:true});
  type.style.display='none';assert.equal((await read()).kind,'unknown');type.style.display='';
  const duplicate=row.append(new Element('td',type.attrs,'Папка'));
  assert.equal((await read()).kind,'unknown');duplicate.remove();
  type.ownText='Текстовый файл';assert.equal((await read()).kind,'unknown');
});

test('storage byte identity uses the same cached native file record regardless of rendered size',async()=>{
  for(const mode of ['valid','loading','foreign_grid','foreign_view','foreign_row','foreign_record','wrong_store',
    'buffered','wrong_count','folder','wrong_name','wrong_path','wrong_id','fractional','negative','overflow','duplicate_grid']) {
    const page=new Page(),base='MF;TF-1;FileStorageForm;',name='wide.csv';
    const grid=page.add('div',base+'pnlFileStorage');grid.attrs.id='file-grid';grid.id='file-grid';
    const view=page.add('div',null,'',undefined,grid),row=page.add('table',null,'',undefined,view);row.attrs.class='x-grid-item';
    const cell=page.add('td',base+'colName_'+name,name,undefined,row);
    page.add('td',base+'colFileType_'+name,'Текстовый файл',undefined,row);
    const size=page.add('td',base+'colSize_'+name,'1,702',undefined,row);
    const record={isModel:true,data:{id:'/worker/'+name,FileName:name,FilePath:'/worker/'+name,Type:0,Size:1702,Time:'2026-10-28T00:00:00.000Z'}};
    const data=record.data;
    if(mode==='folder')data.Type=1;
    if(mode==='wrong_name')data.FileName='other.csv';
    if(mode==='wrong_path')data.FilePath=data.id='/worker/other.csv';
    if(mode==='wrong_id')data.id='/foreign/'+name;
    if(mode==='fractional')data.Size=1702.5;
    if(mode==='negative')data.Size=-1;
    if(mode==='overflow')data.Size=Number.MAX_SAFE_INTEGER+1;
    if(mode==='duplicate_grid')page.add('div',base+'pnlFileStorage');
    const store={$className:mode==='wrong_store'?'Other':'bg.filedialog.FileStore',isBufferedStore:mode==='buffered',
      isLoading:()=>mode==='loading',getCount:()=>mode==='wrong_count'?2:1,getRange:()=>mode==='foreign_record'?[]:[record]};
    const nativeView={el:{dom:mode==='foreign_view'?page.document.body:view},
      getRecord:()=>record,getNode:()=>mode==='foreign_row'?cell:row};
    page.context.Ext={getCmp:id=>id==='file-grid'?{el:{dom:mode==='foreign_grid'?view:grid},getStore:()=>store,getView:()=>nativeView}:undefined};
    const read=async()=> (await page.observe()).ui.elements.find(e=>e.tid===cell.getAttribute('data-tid')).storage_entry;
    const entry=await read();
    assert.equal(entry.bytes,mode==='valid'?1702:undefined,mode);
    assert.equal(entry.kind,mode==='valid'?'file':'unknown',mode);
    if(mode==='valid') {
      assert.equal(entry.bytes_source,'native_file_store');
      assert.equal(entry.path,'/worker/'+name);assert.equal(entry.mtime,'2026-10-28T00:00:00.000Z');
      for(const bytes of [0,900,1023,1024,1025,1536,1937,3072,1048576,2148532259,4296015909]) {
        data.Size=bytes;size.ownText='rounded KiB';assert.equal((await read()).bytes,bytes);
      }
      delete page.context.Ext;size.ownText='1702';assert.equal((await read()).bytes,undefined);
    }
  }
});

test('narrow storage name reads retain sibling type without issuing sibling controls', async () => {
  const page=new Page(),row=page.add('table',null);row.attrs.class='x-grid-item';
  const cell=row.append(new Element('td',{'data-tid':'MF;TF-1;FileStorageForm;colName_test'},'test'));
  const type=row.append(new Element('td',{'data-tid':'MF;TF-1;FileStorageForm;colFileType_test'},'Папка'));
  const full=await page.observe(),ref=full.ui.elements.find(e=>e.tid===cell.getAttribute('data-tid')).ref;
  const read=async()=> (await page.execute({mode:'observe',root_ref:ref})).output;
  const narrow=await read(),entry=narrow.ui.elements.find(e=>e.ref===ref);
  assert.equal(entry.storage_entry.kind,'folder');
  assert.equal(narrow.ui.elements.some(e=>e.tid===type.getAttribute('data-tid')),false);
  row.attrs.class+=' x-grid-item-selected';
  assert.equal((await read()).ui.elements.find(e=>e.ref===ref).storage_entry.selected,true);
  for(const mode of ['hidden','duplicate','other_type','other_row']) {
    let extra;
    type.style.display=mode==='hidden'?'none':'';type.ownText=mode==='other_type'?'Текстовый файл':'Папка';
    if(mode==='duplicate')extra=row.append(new Element('td',type.attrs,'Папка'));
    if(mode==='other_row'){type.remove();const foreign=page.add('table',null);foreign.attrs.class='x-grid-item';foreign.append(type);}
    assert.equal((await read()).ui.elements.find(e=>e.ref===ref).storage_entry.kind,'unknown',mode);
    extra?.remove();
  }
});

test('D74 bound Import field waits for its preview in the original deadline without retyping',async()=>{
 for(const fault of [null,'delayed_value','wrong_value','expired','foreign','foreign_mask','dialog']) {
  const page=new Page(),c=importFormatField(page);let waits=0;
  page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,settlement_timeout_ms:10000,
    prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},...options},
   async()=>({verified:true,document_id:'doc',workflow_id:'flow',node_id:fault==='foreign'&&waits?'other':'node',surface:'wizard',tid:'MF;TF-1;WizrdMCF'})));
  const snapshot=await page.observe(),field=snapshot.ui.elements.find(e=>e.wizard_field?.name==='null_marker');
  page.waitForTimeout=async ms=>{page.clock.advance(ms);waits++;
   // Preview recomputation changes its epoch after blur, even between masks.
   if(waits<60||fault==='expired')page.mutationObserver.callback([{}]);
   if(['delayed_value','wrong_value'].includes(fault))c.input.value=waits<60||fault==='wrong_value'?'old':'.';
   if(waits===1&&fault==='foreign_mask')page.add('div','foreign-mask','Loading').attrs.class='x-mask-msg';
   if(waits===1&&fault==='dialog')page.add('div','foreign-dialog','Other').attrs.class='x-window';
  };
  const result=await page.act({verb:'set_wizard_field',ref:field.ref,text:'.'},snapshot);
  const succeeds=fault===null||fault==='delayed_value';
  assert.equal(result.status,succeeds?'SUCCEEDED':'AMBIGUOUS',fault+JSON.stringify(result.error));
  assert.equal(page.events.filter(e=>e==='keyboard_type').length,1);
  assert.equal(page.events.filter(e=>e==='Tab').length,1);
  if(succeeds){assert.ok(waits>=60);assert.ok(result.trace.some(e=>e.event==='import_format_input_settled'));}
  if(['expired','wrong_value'].includes(fault))assert.equal(result.error.code,'UI_DEADLINE_EXCEEDED');
 }
});

test('import input completion waits through delayed preview masks and never repeats typing',async()=>{
  for(const mode of ['refresh','late_refresh','transient_modal','stuck','replacement','reverted','lost_tab_reply']) {
    const page=new Page(),c=importFormatField(page),snapshot=await page.observe();
    const field=snapshot.ui.elements.find(e=>e.wizard_field?.name==='null_marker');
    let mask,popup,waits=0,elapsed=0;
    const block=()=>{mask=page.add('div',null,'Обновление');mask.attrs.class='x-mask-msg';};
    page.onPress=key=>{if(key==='Tab') {
      if(mode==='lost_tab_reply')throw new Error('lost completion reply');
      if(mode==='transient_modal')popup=showWizardMessage(page,c.form);
      else if(mode!=='late_refresh')block();
    }};
    page.waitForTimeout=async ms=>{page.clock.advance(ms);
      waits++;elapsed+=ms;
      if(popup&&elapsed>=5000)popup.close();
      if(mode==='late_refresh' && waits===1)block();
      if(mode==='replacement')c.form.attrs['data-tid']='MF;TF-1;OtherWizard';
      if(mode==='reverted')c.input.value='old';
      if(mode!=='stuck' && waits===3)mask?.remove();
    };
    const result=await page.act({verb:'set_wizard_field',ref:field.ref,text:'\\N'},snapshot);
    assert.equal(result.status,['refresh','late_refresh','transient_modal'].includes(mode)?'SUCCEEDED':'AMBIGUOUS',mode+JSON.stringify(result.error));
    assert.equal(page.events.filter(e=>e==='keyboard_type').length,1,mode);
    assert.equal(page.events.filter(e=>e==='Tab').length,1,mode);
    if(result.status==='SUCCEEDED') {
      assert.ok(waits>=5,mode);
      assert.ok(result.trace.some(e=>e.event==='import_format_input_settled'));
      assert.equal(result.output.wizard.settings.applied_verified,false);
    } else assert.ok(!result.trace.some(e=>e.event==='wizard_draft_value_verified'),mode);
  }
});

function importColumnFixture(page,form,index,name='Quantity',type='Целый') {
  const prefix='MF;TF-1;WizrdMCF;ImportTextFileParamsWizard;ColumnDefsTuning;grdSettings;grd-1;normalHeaderCt;'+index;
  const box={x:250+index*80,y:250,width:70,height:20};
  page.add('div',prefix,name,box,form);
  const cells=[name,name,type,'Непрерывный',''].map((v,i)=>page.add('td',prefix+'_'+i,v,{...box,y:280+i*25},form));
  const check=cells[4].append(new Element('img',{class:'x-grid-checkcolumn x-grid-checkcolumn-checked'},'',box));
  return {cells,check,prefix};
}

test('import column readback binds five properties to the same column index',async()=>{
  const page=new Page(),c=importFormatField(page),col=importColumnFixture(page,c.form,0);
  const second=importColumnFixture(page,c.form,1,'UnitPrice','Вещественный');
  const read=async()=> (await page.observe()).wizard.import_columns;
  const initial=await read();
  const roots=await page.execute({mode:'observe',discover_roots:true});
  assert.deepEqual(roots.output.wizard.import_columns,initial);
  assert.equal(initial.complete,false);assert.equal(initial.settings_applied,false);
  assert.deepEqual(initial.fields.map(e=>[e.name,e.type,e.used]),[['Quantity','integer',true],['UnitPrice','real',true]]);
  col.check.attrs.class='x-grid-checkcolumn';assert.equal((await read()).fields[0].used,false);
  col.check.style.display='none';assert.equal((await read()).fields[0].status,'unobserved_or_ambiguous');col.check.style.display='';
  second.cells[2].style.display='none';assert.equal((await read()).fields[1].status,'unobserved_or_ambiguous');second.cells[2].style.display='';
  page.add('td',second.prefix+'_2','Строковый',second.cells[2].box,c.form);
  assert.equal((await read()).fields[1].status,'unobserved_or_ambiguous');
  for(let i=2;i<9;i++)importColumnFixture(page,c.form,i,'Field'+i);
  const bounded=await read();assert.equal(bounded.fields.length,8);assert.equal(bounded.truncated,true);
});

test('format edit exposes recomputed column types without claiming schema acceptance',async()=>{
  const page=new Page(),c=importFormatField(page),col=importColumnFixture(page,c.form,0,'Quantity','Строковый');
  const snapshot=await page.observe(),field=snapshot.ui.elements.find(e=>e.wizard_field?.name==='null_marker');
  page.onPress=key=>{if(key==='Tab')col.cells[2].ownText='Целый';};
  const result=await page.act({verb:'set_wizard_field',ref:field.ref,text:'\\N'},snapshot);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.wizard.import_columns.fields[0].type,'integer');
  assert.equal(result.output.wizard.import_columns.settings_applied,false);
  assert.equal(result.output.wizard.import_columns.complete,false);
});

test('import floating editor binds selected type/kind and rejects ambiguous selection',async()=>{
  for(const suffix of ['celleditor','celleditor-1']) {
    const page=new Page(),c=importFormatField(page),col=importColumnFixture(page,c.form,2);
    col.cells[2].attrs.class='x-grid-cell-selected';col.cells[2].ownText='';
    const hidden=col.cells[2].append(new Element('div',{},'Целый',col.cells[2].box));hidden.style.visibility='hidden';
    const tid='MF;TF-1;WizrdMCF;ImportTextFileParamsWizard;ColumnDefsTuning;grdSettings;grd-1;tbl;'+suffix+';cbx';
    const owner=page.add('div',tid,'',col.cells[2].box,c.form);
    const input=owner.append(new Element('input',{},'',col.cells[2].box));input.value='Строковый';
    const initial=await page.observe();
    assert.equal(initial.wizard.import_columns.fields[0].status,'unobserved_or_ambiguous');
    const editor=initial.wizard.import_column_editor;
    assert.equal(editor.status,'observed');assert.equal(editor.index,2);assert.equal(editor.name,'Quantity');
    assert.equal(editor.property,'type');assert.equal(editor.canonical_value,'string');assert.equal(editor.settings_applied,false);
    const roots=await page.execute({mode:'observe',discover_roots:true});
    assert.deepEqual(roots.output.wizard.import_column_editor,editor);
    col.cells[3].attrs.class='x-grid-cell-selected';
    assert.equal((await page.observe()).wizard.import_column_editor.status,'unobserved_or_ambiguous');
    col.cells[2].attrs.class='';input.value='Дискретный';
    assert.equal((await page.observe()).wizard.import_column_editor.property,'data_kind');
    input.value='unknown';assert.equal((await page.observe()).wizard.import_column_editor.status,'unobserved_or_ambiguous');
    input.value='Непрерывный';input.style.display='none';
    assert.equal((await page.observe()).wizard.import_column_editor.status,'unobserved_or_ambiguous');
    owner.remove();assert.equal((await page.observe()).wizard.import_column_editor,undefined);
  }
});


function importChoiceFixture(page, property='type') {
  const c=importFormatField(page),col=importColumnFixture(page,c.form,2);
  const row=property==='type'?2:3;
  col.cells[row].attrs.class='x-grid-cell-selected';col.cells[row].ownText='';
  const hidden=col.cells[row].append(new Element('div',{},row===2?'Целый':'Непрерывный',col.cells[row].box));
  hidden.style.visibility='hidden';
  const tid='MF;TF-1;WizrdMCF;ImportTextFileParamsWizard;ColumnDefsTuning;grdSettings;grd-1;tbl;celleditor-1;cbx';
  const owner=page.add('div',tid,'',col.cells[row].box,c.form);
  const input=owner.append(new Element('input',{},'',col.cells[row].box));input.value=row===2?'Целый':'Непрерывный';
  const list=page.add('div',tid+';boundlist','',{x:700,y:400,width:160,height:90});
  const label=row===2?'Строковый':'Дискретный';
  const option=page.add('div',tid+';boundlist;'+label,label,{x:705,y:405,width:140,height:25},list);
  return {...c,...col,owner,input,list,option,row,label,hidden};
}

test('import column choices bind unique cells and expose only supported labels',async()=>{
  for(const mode of ['valid','duplicate_header','duplicate_cell','duplicate_editor','duplicate_selected','unknown_option','hidden_used']) {
    const page=new Page(),c=importChoiceFixture(page);
    if(mode==='duplicate_header')page.add('div',c.prefix,'Quantity',c.cells[0].box,c.form);
    if(mode==='duplicate_cell')page.add('td',c.prefix+'_2','Целый',c.cells[2].box,c.form);
    if(mode==='duplicate_editor')page.add('div',c.owner.attrs['data-tid'],'',c.owner.box,c.form);
    if(mode==='duplicate_selected')c.cells[3].attrs.class='x-grid-cell-selected';
    if(mode==='unknown_option'){c.option.ownText='Other';c.option.attrs['data-tid']=c.owner.attrs['data-tid']+';boundlist;Other';}
    if(mode==='hidden_used')c.check.style.display='none';
    const read=await page.observe(),option=read.ui.elements.find(e=>e.wizard_combo?.kind==='option');
    assert.equal(!!option,mode==='valid',mode);
    if(option){assert.equal(option.wizard_combo.field.scope,'import_column');assert.ok(option.allowed_actions.includes('select_wizard_option'));}
  }
});

test('import column choice closes editor and settles both type and kind without replay',async()=>{
  for(const mode of ['type','kind','late_kind','late_mask','stuck','replacement','header_replaced','label_changed','used_changed','wrong_type','kind_changes_type','context','editor_reopened','lost_reply']) {
    const page=new Page(),c=importChoiceFixture(page,mode==='kind'||mode==='kind_changes_type'?'data_kind':'type');
    const snapshot=await page.observe(),option=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option');assert.ok(option);
    let waits=0,mask;
    const click=page.mouse.click;
    page.mouse.click=async(...args)=>{
      await click(...args);c.owner.remove();c.list.remove();c.hidden.remove();c.cells[c.row].ownText=c.label;
      if(mode==='type')c.cells[3].ownText='Дискретный';
      if(mode==='wrong_type')c.cells[2].ownText='Целый';
      if(mode==='kind_changes_type')c.cells[2].ownText='Строковый';
      if(mode==='replacement'){c.cells[2].remove();page.add('td',c.prefix+'_2',c.label,c.cells[2].box,c.form);}
      if(mode==='header_replaced'){const h=c.form.querySelector('[data-tid="'+c.prefix+'"]');h.remove();page.add('div',c.prefix,'Quantity',c.cells[0].box,c.form);}
      if(mode==='label_changed')c.cells[1].ownText='Changed';
      if(mode==='used_changed')c.check.attrs.class='x-grid-checkcolumn';
      if(mode==='context')page.app.Version='changed';
      if(mode==='editor_reopened')c.form.append(c.owner);
      if(mode==='lost_reply')throw new Error('lost reply');
    };
    page.waitForTimeout=async ms=>{page.clock.advance(ms);
      waits++;
      if(mode==='late_kind' && waits===3)c.cells[3].ownText='Дискретный';
      if(['late_mask','stuck'].includes(mode) && waits===1){mask=page.add('div',null,'Loading');mask.attrs.class='x-mask-msg';}
      if(mode==='late_mask' && waits===4){mask.remove();c.cells[3].ownText='Дискретный';}
    };
    const result=await page.act({verb:'select_wizard_option',ref:option.ref},snapshot);
    const success=['type','kind','late_kind','late_mask'].includes(mode);
    assert.equal(result.status,success?'SUCCEEDED':'AMBIGUOUS',mode+JSON.stringify(result.error));
    assert.equal(page.events.filter(e=>e==='click').length,1,mode);
    assert.equal(result.trace.some(e=>e.event==='import_column_option_verified'),success,mode);
    if(success){
      const column=result.output.wizard.import_columns.fields[0];
      assert.equal(column.type,mode==='kind'?'integer':'string');assert.equal(column.data_kind,'Дискретный');
      assert.equal(result.output.wizard.import_columns.settings_applied,false);assert.ok(waits>=5);
      if(mode==='late_kind')assert.ok(waits>=8);
    }
  }
});

test('import column readback settles a post-selection modal without repeating the gesture',async t=>{
  for (const mode of ['transient','transient_busy_mask','transient_nested_message','unrelated_message','persistent','persistent_scoped','persistent_busy_mask','late_clean_read','changed_owner','wrong_value','replacement_dialog'])
  await t.test(mode,async t=>{
    const page=new Page(),c=importChoiceFixture(page);
    if(['persistent_busy_mask','persistent_scoped','late_clean_read'].includes(mode)){
      const node={verified:true,surface:'wizard',document_id:'doc',workflow_id:'wf',node_id:'node',tid:'MF;TF-1;WizrdMCF'};
      const binding={node,workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}};
      const primitive=vm.runInContext('('+workspaceUiCapability.toString()+')',page.context);
      page.execute=async options=>clone(await primitive(page,{
        expected_build:build,expected_origin:origin,prepared_node_context:binding,...options,
        ...(options.mode==='act'?{settlement_timeout_ms:30000}:{}),
      },async()=>structuredClone(node)));
    }
    c.input.value='Строковый';
    c.option.ownText='Вещественный';
    c.option.attrs['data-tid']=c.owner.attrs['data-tid']+';boundlist;Вещественный';
    const snapshot=await page.observe(), option=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option');
    assert.equal(option?.wizard_combo.label,'Вещественный');
    assert.equal(snapshot.wizard.import_column_editor.canonical_value,'string');
    let popup, postGesture, waited=0;
    const click=page.mouse.click;
    page.mouse.click=async(...args)=>{
      await click(...args);
      c.owner.remove();c.list.remove();c.hidden.remove();
      c.cells[2].ownText=mode==='wrong_value'?'Строковый':'Вещественный';
      c.cells[3].ownText='Дискретный';
      popup=showWizardMessage(page,c.form);
      popup.dialog.attrs['aria-label']='Fixture dialog title';
      if(['transient_nested_message','unrelated_message'].includes(mode)){
        popup.dialog.attrs.class='x-window';
        page.add('div',null,'Fixture dialog text',undefined,mode==='transient_nested_message'?popup.dialog:undefined).attrs.class='bg-message';
      }
      postGesture=await page.observe();
    };
    if(mode==='late_clean_read'){
      const evaluate=page.evaluate.bind(page);
      page.evaluate=async(fn,arg)=>{
        if(arg?.preparedNodeWizard && waited===19750 && page.clock.Date.now()===19750){
          page.clock.advance(500);
          popup.close();
        }
        return evaluate(fn,arg);
      };
    }
    page.waitForTimeout=async ms=>{
      page.clock.advance(ms);waited+=ms;
      if(waited===1250 && mode.endsWith('_busy_mask'))popup.dialog.remove();
      if(waited===1250 && mode==='changed_owner')page.app.Version='another/build';
      if(waited===1250 && mode==='replacement_dialog'){
        popup.dialog.remove();
        page.add('div','msgbox-1','Replacement',{x:515,y:331,width:250,height:138}).attrs.class='x-window x-message-box';
      }
      if(waited>=5000 && mode.startsWith('transient'))popup.close();
    };
    const result=await page.act({verb:'select_wizard_option',ref:option.ref},snapshot);
    assert.deepEqual(postGesture.ui.masks.map(m=>[m.kind,m.ref]),[['modal_background',snapshot.wizard.root_ref]]);
    assert.equal(postGesture.ui.dialogs.length,1);
    assert.equal(postGesture.ui.messages.some(m=>m.ref===postGesture.ui.dialogs[0].ref),
      !['transient_nested_message','unrelated_message'].includes(mode));
    assert.equal(postGesture.wizard.import_column_editor,undefined);
    assert.equal(postGesture.wizard.import_columns.fields[0].type,mode==='wrong_value'?'string':'real');
    const succeeds=mode.startsWith('transient');
    assert.equal(result.status,succeeds?'SUCCEEDED':'AMBIGUOUS',JSON.stringify(result.error));
    assert.deepEqual(page.events,['click']);
    if(succeeds) {
      assert.equal(result.output.wizard.import_columns.fields[0].type,'real');
      assert.equal(result.output.wizard.import_columns.fields[0].data_kind,'Дискретный');
      assert.equal(result.output.ui.dialogs.length,0);
      assert.equal(result.output.ui.masks.length,0);
    } else {
      assert.equal(result.error.code,mode==='changed_owner'?'WIZARD_CONTEXT_CHANGED':'WIZARD_OPTION_NOT_CONFIRMED');
      const refused=result.trace.find(e=>e.event==='wizard_readback_refused');
      assert.ok(refused.reads>=1&&refused.elapsed_ms>=0);
      assert.equal(refused.mask_present,true);
      assert.equal(refused.dialog_present,mode!=='persistent_busy_mask');
      assert.deepEqual(Object.keys(refused).sort(),['at_ms','dialog_present','elapsed_ms','event','mask_present','reads']);
      if(mode==='wrong_value')assert.equal(waited,0);
      if(mode==='replacement_dialog')assert.equal(waited,1250);
      if(mode==='persistent')assert.equal(waited,15000);
      if(mode==='persistent_busy_mask')assert.equal(waited,20000);
      if(mode==='late_clean_read'){
        assert.equal(waited,19750);
        assert.equal(page.clock.Date.now(),20250);
      }
      if(mode==='unrelated_message')assert.equal(waited,0);
      if(mode==='persistent_scoped')await assertWizardRefusalJournal(t,result);
    }
  });
});

test('LAB-2760 import column readback uses one budget starting at dispatch',async t=>{
  for(const {mode,maskMs,dialogMs,replyMs=0,succeeds} of [
    {mode:'mask then dialog within budget',maskMs:8000,dialogMs:8000,succeeds:true},
    {mode:'mask then dialog exceeds budget',maskMs:12000,dialogMs:12000,succeeds:false},
    {mode:'dialog alone exceeds budget',maskMs:0,dialogMs:21000,succeeds:false},
    {mode:'the click reply consumes the same budget',maskMs:0,dialogMs:21000,replyMs:2000,succeeds:false},
  ])await t.test(mode,async()=>{
    const page=new Page(),c=importChoiceFixture(page);
    const node={verified:true,surface:'wizard',document_id:'doc',workflow_id:'wf',node_id:'node',tid:'MF;TF-1;WizrdMCF'};
    const binding={node,workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}};
    const primitive=vm.runInContext('('+workspaceUiCapability.toString()+')',page.context);
    page.execute=async options=>clone(await primitive(page,{
      expected_build:build,expected_origin:origin,prepared_node_context:binding,...options,
      ...(options.mode==='act'?{settlement_timeout_ms:30000}:{}),
    },async()=>structuredClone(node)));
    c.input.value='Строковый';
    c.option.ownText='Вещественный';
    c.option.attrs['data-tid']=c.owner.attrs['data-tid']+';boundlist;Вещественный';
    const snapshot=await page.observe(),option=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option');
    let gestureAt,popup,dialogClosed=false;
    const click=page.mouse.click;
    page.mouse.click=async(...args)=>{
      gestureAt=page.clock.Date.now();
      await click(...args);
      c.owner.remove();c.list.remove();c.hidden.remove();
      c.cells[2].ownText='Вещественный';c.cells[3].ownText='Дискретный';
      if(maskMs)c.form.attrs.class='bg-mask-message';
      else popup=showWizardMessage(page,c.form);
      page.clock.advance(replyMs);
    };
    page.waitForTimeout=async ms=>{
      page.clock.advance(ms);
      const elapsed=page.clock.Date.now()-gestureAt;
      if(!popup&&elapsed>=maskMs){
        delete c.form.attrs.class;
        popup=showWizardMessage(page,c.form);
      }
      if(popup&&!dialogClosed&&elapsed>=maskMs+dialogMs){popup.close();dialogClosed=true;}
    };
    const result=await page.act({verb:'select_wizard_option',ref:option.ref},snapshot);
    assert.deepEqual(page.events,['click']);
    assert.equal(result.status,succeeds?'SUCCEEDED':'AMBIGUOUS',JSON.stringify(result.error));
    if(succeeds){
      assert.equal(dialogClosed,true);
      assert.equal(result.output.wizard.import_columns.fields[0].type,'real');
    }else{
      assert.equal(result.error.code,'WIZARD_OPTION_NOT_CONFIRMED');
      assert.equal(page.clock.Date.now()-gestureAt,20000);
      assert.equal(dialogClosed,false);
    }
  });
});

test('LAB-2760 lost click reply cannot journal dialog text after the applied gesture',async t=>{
  const page=new Page(),c=importChoiceFixture(page);
  const snapshot=await page.observe(),option=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option');
  const click=page.mouse.click;
  page.mouse.click=async(...args)=>{
    await click(...args);
    c.owner.remove();c.list.remove();c.hidden.remove();
    c.cells[2].ownText=c.label;
    const {dialog}=showWizardMessage(page,c.form);
    dialog.attrs['aria-label']='Fixture dialog title';
    throw Error('Fixture lost click reply');
  };
  const result=await page.act({verb:'select_wizard_option',ref:option.ref},snapshot);
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.error.code,'UI_BROWSER_CALL_FAILED');
  assert.equal(result.effect_possible,true);
  assert.equal(page.events.filter(event=>event==='click').length,1);
  assert.equal(result.output.ui.dialogs[0].title,'Fixture dialog title');
  const directory=await mkdtemp(join(tmpdir(),'wizard-lost-click-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  await createExecutionJournal({directory,metadata:{}})({phase:'node_step_completed',outcome:result});
  const saved=await readFile(join(directory,'execution-events.jsonl'),'utf8');
  assert.doesNotMatch(saved,/Fixture (?:dialog|mask) (?:title|text)/);
});

test('Variant checkbox reappearing after a column editor preserves legacy format guards',async()=>{
 for(const mode of ['reappears','unchanged','changed_variant','changed_format']){
  const page=new Page(),c=importChoiceFixture(page,'data_kind');
  const tid='MF;TF-1;WizrdMCF;ImportTextFileParamsWizard;edtVariantAsGeneralType;ValueControl';
  const owner=page.add('div',tid,'',undefined,c.form);
  page.add('div',tid+';DisplayEl','',undefined,owner).attrs.class='x-form-checkbox';
  if(['reappears','changed_format'].includes(mode))owner.style.display='none';
  const snapshot=await page.observe(),option=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option');
  assert.equal(snapshot.wizard.settings.fields.variant_as_general_type?.status,
   ['reappears','changed_format'].includes(mode)?undefined:'observed');
  const click=page.mouse.click;
  page.mouse.click=async(...args)=>{
   await click(...args);c.owner.remove();c.list.remove();c.hidden.remove();c.cells[c.row].ownText=c.label;
   owner.style.display='';
   if(mode==='changed_variant')owner.attrs.class='x-form-cb-checked';
   if(mode==='changed_format')c.form.querySelector('[data-tid="MF;TF-1;WizrdMCF;ImportTextFileParamsWizard;edtValueNull;ValueControl"]').querySelector('input').value='changed';
  };
  const result=await page.act({verb:'select_wizard_option',ref:option.ref},snapshot);
  assert.equal(result.status,['reappears','unchanged'].includes(mode)?'SUCCEEDED':'AMBIGUOUS',mode+JSON.stringify(result.error));
  assert.equal(page.events.filter(e=>e==='click').length,1,mode);
 }
});

test('closed import type and kind cells are delivered as actionable observed controls',async()=>{
  const page=new Page(),c=importFormatField(page);importColumnFixture(page,c.form,2);
  const snapshot=await page.observe(),column=snapshot.wizard.import_columns.fields[0];
  for(const property of ['type','data_kind']) {
    const control=snapshot.ui.elements.find(e=>e.ref===column.cell_refs[property]);
    assert.ok(control);assert.ok(control.allowed_actions.includes('click'));
  }
});


test('import option rejects changed editor input or selection before any click',async()=>{
  for(const mode of ['input_replaced','selection_changed','editor_replaced']) {
    const page=new Page(),c=importChoiceFixture(page),snapshot=await page.observe();
    const option=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option');
    if(mode==='input_replaced'){c.input.remove();c.owner.append(new Element('input',{},'',c.input.box)).value='Целый';}
    if(mode==='selection_changed')c.cells[3].attrs.class='x-grid-cell-selected';
    if(mode==='editor_replaced'){
      c.owner.remove();const owner=page.add('div',c.owner.attrs['data-tid'],'',c.owner.box,c.form);
      owner.append(new Element('input',{},'',c.input.box)).value='Целый';
    }
    const result=await page.act({verb:'select_wizard_option',ref:option.ref},snapshot);
    assert.equal(result.status,'NOT_APPLIED',mode);assert.equal(page.events.filter(e=>e==='click').length,0);
  }
});

function importSourceFixture(page) {
  const base='MF;TF-1;WizrdMCF;ImportTextFilePreviewWizard;';
  const form=page.add('div','MF;TF-1;WizrdMCF'),inputs={},owners={};
  for(const [name,key,value] of [['source_path','edtFileName','/test/source.csv'],['connection','edtConnection','Локальное'],
    ['encoding','edtCodePage','UTF-8 (65001)'],['rows_to_skip','edtRowsToSkip','0']]) {
    const property=page.add('div',base+key,'',undefined,form);
    const owner=name==='connection'?property:page.add('div',base+key+';ValueControl','',undefined,property);
    const input=owner.append(new Element('input'));input.value=value;input.readOnly=name==='connection';
    if(name!=='connection')property.append(new Element('input')).value='unrelated variable';
    inputs[name]=input;owners[name]=owner;
  }
  const header=page.add('div',base+'edtFirstLineAsTitle;ValueControl','',undefined,form);header.attrs.class='x-form-cb-checked';
  const native=header.append(new Element('input'));native.checked=false;
  const display=page.add('span',base+'edtFirstLineAsTitle;ValueControl;DisplayEl','',undefined,header);display.attrs.class='x-form-checkbox';
  return {base,form,inputs,owners,header,native,display};
}

test('text import observes native local storage when Loginom hides its connection row',async()=>{
  for(const mode of ['local','external','unverified','duplicate']) {
    const page=new Page(),c=importSourceFixture(page);
    const row=page.add('div',c.base+'cntConnection','',undefined,c.form);
    row.id='connection-row';
    row.style={display:'none'};
    c.owners.connection.remove();
    row.append(c.owners.connection);
    if(mode==='external')c.inputs.connection.value='FTP';
    if(mode==='duplicate')page.add('div',c.base+'edtConnection','',undefined,row);
    page.context.bg.app.IsFileConnectionHidden=true;
    page.context.Ext={getCmp:id=>id===row.id?{hidden:mode!=='unverified',el:{dom:row}}:null};

    const snapshot=await page.observe();
    const field=snapshot.wizard.import_source.fields.connection;
    if(mode!=='local'){
      assert.notEqual(field.status,'observed',mode);
      continue;
    }
    assert.equal(field.status,'observed');
    assert.equal(field.value,'Локальное');
    assert.equal(field.enabled,false);
    assert.equal(field.input_ref,undefined);
  }
});

test('source code page selection verifies the original field after one native choice',async()=>{
  for(const mode of ['applied','delayed','unchanged','replaced']) {
    const page=new Page(),c=importSourceFixture(page),owner=c.owners.encoding;
    const tid=owner.attrs['data-tid'],label='Кириллическая (1251)';
    page.add('div',tid+';trg_picker','',{x:500,y:200,width:20,height:20},owner);
    const list=page.add('div',tid+';boundlist','',{x:700,y:400,width:180,height:90});
    page.add('div',tid+';boundlist;Кириллическая_(1251)',label,{x:705,y:405,width:170,height:25},list);
    const snapshot=await page.observe();
    const option=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option');
    assert.equal(option?.wizard_combo.field.scope,'import_source');
    const click=page.mouse.click;let waits=0;
    page.mouse.click=async(...args)=>{
      await click(...args);list.remove();
      if(mode==='applied')c.inputs.encoding.value=label;
      if(mode==='replaced'){
        c.inputs.encoding.remove();owner.append(new Element('input')).value=label;
      }
    };
    page.waitForTimeout=async ms=>{page.clock.advance(ms);if(++waits===3 && mode==='delayed')c.inputs.encoding.value=label;};
    const result=await page.act({verb:'select_wizard_option',ref:option.ref},snapshot);
    const success=['applied','delayed'].includes(mode);
    assert.equal(result.status,success?'SUCCEEDED':'AMBIGUOUS',mode+JSON.stringify(result.error));
    assert.equal(page.events.filter(e=>e==='click').length,1,mode);
    assert.equal(result.trace.some(e=>e.event==='wizard_option_verified'),success,mode);
  }
});

test('import source reads exact controls and Ext checkbox equally in full roots and narrow views',async()=>{
  const page=new Page(),c=importSourceFixture(page);
  const snapshot=await page.observe(),source=snapshot.wizard.import_source;
  assert.equal(snapshot.wizard.stage,'text_import_file');assert.ok(source);
  assert.deepEqual(Object.fromEntries(Object.entries(source.fields).map(([k,v])=>[k,v.value])),{
    source_path:'/test/source.csv',connection:'Локальное',encoding:'UTF-8 (65001)',rows_to_skip:'0',file_info:undefined,max_threads:undefined,first_line_as_title:true,parallel_processing:undefined});
  assert.equal(source.fields.connection.read_only,true);assert.equal(c.native.checked,false);
  for(const options of [{discover_roots:true},{root_ref:snapshot.wizard.root_ref}]) {
    const read=await page.execute({mode:'observe',...options});assert.deepEqual(read.output.wizard.import_source,source);
  }
  assert.equal(source.settings_applied,false);assert.equal(source.file_bytes_verified,false);assert.equal(source.schema_complete,false);
  assert.ok(!snapshot.ui.elements.some(e=>e.wizard_field?.scope==='import_source' || e.wizard_combo?.field?.scope==='import_source'));
  c.header.attrs.class='';assert.equal((await page.observe()).wizard.import_source.fields.first_line_as_title.value,false);
});

test('file list source observes the native filename combo and parallel checkbox',async()=>{
  const page=new Page(),c=importSourceFixture(page);
  const info=page.add('div',c.base+'cbbFileInfoColumnsType;ValueControl','',undefined,c.form);
  info.append(new Element('input')).value='Имя файла';
  const parallel=page.add('div',c.base+'chkParallelProcessing;ValueControl','',undefined,c.form);
  const display=page.add('span',c.base+'chkParallelProcessing;ValueControl;DisplayEl','',undefined,parallel);display.attrs.class='x-form-checkbox';
  c.inputs.source_path.value='/test/feb.csv｜/test/jan.csv';
  const snapshot=await page.observe(),fields=snapshot.wizard.import_source.fields;
  assert.equal(fields.file_info.value,'Имя файла');assert.equal(fields.parallel_processing.value,false);
  assert.equal(fields.source_path.value,'/test/feb.csv｜/test/jan.csv');
  assert.equal(fields.parallel_processing.display_ref,snapshot.ui.elements.find(e=>e.tid===display.attrs['data-tid']).ref);
});

test('text import threads use owned native combo options in full and narrow observations',async()=>{
 const page=new Page(),c=importSourceFixture(page),tid=c.base+'cbbMaxThreadCount;ValueControl';
 const owner=page.add('div',tid,'',undefined,c.form),input=owner.append(new Element('input'));input.value='Автоопределение';
 page.add('div',tid+';trg_picker','',{x:500,y:200,width:20,height:20},owner);
 const list=page.add('div',tid+';boundlist','',{x:700,y:400,width:180,height:90});
 page.add('div',tid+';boundlist;2','2',{x:705,y:405,width:170,height:25},list);
 const full=await page.observe();
 assert.equal(full.wizard.import_source.fields.max_threads?.value,'Автоопределение');
 const narrow=await page.execute({mode:'observe',root_ref:full.wizard.root_ref});
 assert.deepEqual(narrow.output.wizard.import_source,full.wizard.import_source);
 const option=full.ui.elements.find(e=>e.wizard_combo?.field.name==='max_threads'&&e.wizard_combo.kind==='option');
 assert.ok(option);
 const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);input.value='2';list.remove();};
 const result=await page.act({verb:'select_wizard_option',ref:option.ref},full);
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.equal(page.events.filter(e=>e==='click').length,1);
 assert.equal((await page.observe()).wizard.import_source.fields.max_threads.value,'2');
 input.disabled=true;
 const disabled=await page.observe();
 assert.equal(disabled.wizard.import_source.fields.max_threads.value,'2');
 assert.equal(disabled.wizard.import_source.fields.max_threads.enabled,false);
 assert.ok(!disabled.ui.elements.some(e=>e.wizard_combo?.field.name==='max_threads'));
});

test('import source fails closed for duplicate hidden missing controls and redacts URL values',async()=>{
  for(const mode of ['duplicate_owner','duplicate_input','hidden_input','missing_input','hidden_owner','long','url','duplicate_header','duplicate_display','hidden_display']) {
    const page=new Page(),c=importSourceFixture(page);
    if(mode==='duplicate_owner')page.add('div',c.owners.source_path.attrs['data-tid'],'',undefined,c.form);
    if(mode==='duplicate_input')c.owners.source_path.append(new Element('input')).value='other';
    if(mode==='hidden_input')c.inputs.source_path.style.display='none';
    if(mode==='missing_input')c.inputs.source_path.remove();
    if(mode==='hidden_owner')c.owners.source_path.style.display='none';
    if(mode==='long')c.inputs.source_path.value='/test/'+'x'.repeat(2048);
    if(mode==='url')c.inputs.source_path.value='https://name:credential@example.test/input.csv?token=hidden';
    if(mode==='duplicate_header')page.add('div',c.header.attrs['data-tid'],'',undefined,c.form);
    if(mode==='duplicate_display')page.add('span',c.display.attrs['data-tid'],'',undefined,c.header).attrs.class='x-form-checkbox';
    if(mode==='hidden_display')c.display.style.display='none';
    const snapshot=await page.observe(),source=snapshot.wizard.import_source;
    const field=['duplicate_header','duplicate_display','hidden_display'].includes(mode)?source.fields.first_line_as_title:source.fields.source_path;
    if(mode==='long'){assert.equal(field.truncated,true);assert.equal(field.value.length,2048);}
    else if(mode==='url'){assert.equal(field.status,'redacted');assert.equal(field.value,undefined);assert.ok(!JSON.stringify(source).includes('credential'));}
    else assert.equal(field.status,mode.startsWith('duplicate')?'ambiguous':'unobserved',mode);
    const roots=await page.execute({mode:'observe',discover_roots:true});assert.deepEqual(roots.output.wizard.import_source,source,mode);
  }
});


test('import type controls are delivered before format inputs in compact observation',async()=>{
  const page=new Page(),c=importFormatField(page);
  for(let i=0;i<5;i++)importColumnFixture(page,c.form,i,['Id','Region','Quantity','UnitPrice','Comment'][i]);
  for(let i=0;i<40;i++)page.add('input','MF;TF-1;WizrdMCF;ImportTextFileParamsWizard;extra'+i,'',{x:10,y:100,width:30,height:15},c.form);
  const raw=await page.execute({mode:'observe'}),ref=raw.output.wizard.import_columns.fields[3].cell_refs.type;
  const pager=createObservationPages(),first=pager.retain(raw);
  assert.ok(first.output.ui.elements.some(e=>e.ref===ref && e.allowed_actions.includes('click')));
  assert.doesNotThrow(()=>pager.assertIssued(first.output.observation_id,{verb:'click',ref}));
  const unused=first.output.wizard.import_columns.fields[3].cell_refs.name;
  assert.throws(()=>pager.assertIssued(first.output.observation_id,{verb:'click',ref:unused}),/not been delivered/);
});

test('import editor exposes only a unique enabled owned picker with equivalent roots readback',async()=>{
  for(const mode of ['valid','hidden','duplicate','foreign','disabled','sensitive']) {
    const page=new Page(),c=importChoiceFixture(page);c.list.remove();
    const picker=page.add('div',c.owner.attrs['data-tid']+';trg_picker','',
      {x:600,y:320,width:20,height:20},mode==='foreign'?c.form:c.owner);
    if(mode==='hidden')picker.style.display='none';
    if(mode==='disabled')picker.disabled=true;
    if(mode==='sensitive')picker.attrs['aria-label']='password';
    if(mode==='duplicate')page.add('div',picker.attrs['data-tid'],'',picker.box,c.owner);
    const raw=await page.execute({mode:'observe'}),editor=raw.output.wizard.import_column_editor;
    assert.equal(editor.picker_status,mode==='valid'?'observed':mode==='duplicate'?'ambiguous':'unobserved',mode);
    const controls=raw.output.ui.elements.filter(e=>e.wizard_combo?.kind==='picker');
    if(mode==='valid'){
      assert.equal(controls.length,1);assert.equal(controls[0].ref,editor.picker_ref);
      assert.equal(controls[0].label,'Открыть список: Тип данных');assert.ok(controls[0].allowed_actions.includes('click'));
    }else {assert.equal(editor.picker_ref,undefined);assert.equal(controls.length,0,mode);}
    const roots=await page.execute({mode:'observe',discover_roots:true});
    assert.deepEqual(roots.output.wizard.import_column_editor,editor,mode);
  }
});

test('import picker leads compact page and is issued only through its delivered control',async()=>{
  const page=new Page(),c=importChoiceFixture(page,'data_kind');c.list.remove();
  for(let i=0;i<8;i++)if(i!==2)importColumnFixture(page,c.form,i,'Field'+i);
  for(let i=0;i<40;i++)page.add('input','MF;TF-1;WizrdMCF;ImportTextFileParamsWizard;extra'+i,'',undefined,c.form);
  page.add('div',c.owner.attrs['data-tid']+';trg_picker','',{x:600,y:340,width:20,height:20},c.owner);
  const raw=await page.execute({mode:'observe'}),ref=raw.output.wizard.import_column_editor.picker_ref;
  const pager=createObservationPages(),first=pager.retain(raw);
  assert.equal(first.output.ui.elements[0].ref,ref);
  assert.equal(first.output.ui.elements[0].label,'Открыть список: Вид данных');
  assert.doesNotThrow(()=>pager.assertIssued(first.output.observation_id,{verb:'click',ref}));
  const roots=await page.execute({mode:'observe',discover_roots:true}),rootPage=pager.retain(roots);
  assert.equal(rootPage.output.wizard.import_column_editor.picker_ref,ref);
  assert.throws(()=>pager.assertIssued(rootPage.output.observation_id,{verb:'click',ref}),/not been delivered/);
});

function importCoverageFixture(page, count=3) {
  const c=importFormatField(page),base='MF;TF-1;WizrdMCF;ImportTextFileParamsWizard;ColumnDefsTuning;grdSettings;grd-1';
  const grid=page.add('div',base,'',{x:100,y:200,width:600,height:180},c.form);
  const header=page.add('div',base+';normalHeaderCt','',{x:100,y:200,width:600,height:25},grid);
  const body=page.add('div',base+';tbl','',{x:100,y:225,width:600,height:155},grid);
  grid.clientWidth=grid.scrollWidth=header.clientWidth=header.scrollWidth=body.clientWidth=body.scrollWidth=600;
  const cols=[];
  for(let index=0;index<count;index++) {
    const col=importColumnFixture(page,c.form,index,'Field'+index),h=c.form.querySelector('[data-tid="'+col.prefix+'"]');
    h.remove();header.append(h);h.box={x:100+index*135,y:200,width:135,height:25};
    h.attrs.class='x-column-header'+(index===0?' x-column-header-first':'')+(index===count-1?' x-column-header-last':'');
    col.cells.forEach((cell,row)=>{cell.remove();body.append(cell);cell.box={x:100+index*135,y:225+row*25,width:135,height:25};col.check.box=cell.box;});
    cols.push({...col,header:h});
  }
  return {...c,base,grid,header,body,cols};
}

test('import header vertical gutter preserves only fully visible field coverage',async()=>{
 for(const mode of ['valid','clipped_header','clipped_cell','horizontal_overflow','not_vertical_gutter','scrolled','mismatched_body','unmeasured_client']) {
  const page=new Page(),c=importCoverageFixture(page,5);
  for(const e of [c.grid,c.header,c.body]){e.box.width=719;e.clientWidth=e.scrollWidth=719;}
  for(const e of [c.header,c.body]){e.clientWidth=704;e.clientLeft=0;e.offsetWidth=719;}
  c.body.scrollWidth=704;c.header.scrollLeft=0;c.header.style.overflowY='scroll';
  if(mode==='clipped_header')c.cols[4].header.box.x=680;
  if(mode==='clipped_cell')c.cols[4].cells[3].box.x=680;
  if(mode==='horizontal_overflow')c.header.scrollWidth=720;
  if(mode==='not_vertical_gutter')c.header.style.overflowY='hidden';
  if(mode==='scrolled')c.header.scrollLeft=1;
  if(mode==='mismatched_body')c.body.clientWidth=703;
  if(mode==='unmeasured_client')delete c.header.offsetWidth;
  const raw=await page.execute({mode:'observe'}),coverage=raw.output.wizard.import_columns.definition_coverage;
  assert.equal(coverage.status,mode==='valid'?'complete_configured_columns':'partial',mode);
  for(const scope of [{discover_roots:true},{root_ref:raw.output.wizard.root_ref}]){
   const scoped=await page.execute({mode:'observe',...scope});
   assert.deepEqual(scoped.output.wizard.import_columns.definition_coverage,coverage,mode);
  }
 }
});

test('configured import definition coverage requires the entire owned bounded grid',async()=>{
  for(const mode of ['valid','missing_bounds','hidden_extra','gap','overflow','duplicate','foreign_owner','editor','clipped_header','clipped_cell','missing_last','hidden_cell','duplicate_cell','sensitive_header','unknown_header','too_many']) {
    const page=new Page(),c=importCoverageFixture(page);
    if(mode==='missing_bounds')delete c.body.clientWidth;
    if(mode==='hidden_extra'){const h=page.add('div',c.base+';normalHeaderCt;3','',c.cols[0].header.box,c.header);h.attrs.class='x-column-header';h.style.display='none';}
    if(mode==='gap')c.cols[1].header.attrs['data-tid']=c.base+';normalHeaderCt;4';
    if(mode==='overflow')c.header.scrollWidth=601;
    if(mode==='duplicate')page.add('div',c.cols[0].header.attrs['data-tid'],'',c.cols[0].header.box,c.header).attrs.class='x-column-header';
    if(mode==='foreign_owner'){c.cols[0].header.remove();c.form.append(c.cols[0].header);}
    if(mode==='editor')page.add('div',c.base+';tbl;celleditor;cbx','',c.cols[0].header.box,c.form);
    if(mode==='clipped_header')c.cols[2].header.box.x=950;
    if(mode==='clipped_cell')c.cols[2].cells[4].box.x=800;
    if(mode==='missing_last')c.cols[2].header.attrs.class='x-column-header';
    if(mode==='hidden_cell')c.cols[0].cells[1].style.display='none';
    if(mode==='duplicate_cell')page.add('td',c.cols[0].prefix+'_1','Field0',c.cols[0].cells[1].box,c.body);
    if(mode==='sensitive_header')c.cols[0].header.attrs['aria-label']='secret';
    if(mode==='unknown_header')page.add('div',null,'',c.cols[0].header.box,c.header).attrs.class='x-column-header';
    if(mode==='too_many')for(let i=3;i<9;i++)page.add('div',c.base+';normalHeaderCt;'+i,'',c.cols[0].header.box,c.header).attrs.class='x-column-header';
    const raw=await page.execute({mode:'observe'}),columns=raw.output.wizard.import_columns;
    assert.equal(columns.definition_coverage.status,mode==='valid'?'complete_configured_columns':'partial',mode);
    assert.equal(columns.complete,false);assert.equal(columns.definition_coverage.source_schema_verified,false);
    if(mode==='valid'){
      assert.equal(columns.definition_coverage.count,3);assert.ok(columns.definition_coverage.container_ref);
      assert.equal(columns.definition_coverage.first_header_ref,columns.fields[0].header_ref);
      assert.equal(columns.definition_coverage.last_header_ref,columns.fields[2].header_ref);
    }
    for(const scope of [{discover_roots:true},{root_ref:raw.output.wizard.root_ref}]) {
      const narrow=await page.execute({mode:'observe',...scope});
      assert.deepEqual(narrow.output.wizard.import_columns.definition_coverage,columns.definition_coverage,mode);
    }
  }
});

function mappingCoverageFixture(page,count=2) {
  page.context.innerWidth=1000;page.context.innerHeight=800;
  const form=page.add('div','MF;TF-1;WizrdMCF'),base='MF;TF-1;WizrdMCF;ColumnsMappingEngineOutputPortWizard;';
  page.add('button',base+'btnAddMappingColumn','',undefined,form);
  const body=page.add('div',base+'grdTargetColumns;tbl','',{x:100,y:200,width:600,height:400},form);body.attrs.id='bound-grid';
  body.clientWidth=body.scrollWidth=600;body.clientHeight=body.scrollHeight=400;body.scrollLeft=body.scrollTop=0;
  body.scrollHeight=Math.max(body.clientHeight,count*25);
  const container=page.add('div',null,'',{x:100,y:200,width:500,height:count*25},body);container.attrs.class='x-grid-item-container';
  const filter=page.add('div',base+'TargetFilter','',undefined,form),input=filter.append(new Element('input'));input.value='';
  const tableMode=page.add('div',base+'rbTable','',undefined,form);tableMode.attrs.class='x-form-cb-checked';
  const linksMode=page.add('div',base+'rbLinks','',undefined,form);
  const auto=page.add('button',base+'btnAutoSyncThroughColumns','',undefined,form);auto.attrs.class='x-btn-pressed';
  const rows=[];
  for(let index=0;index<count;index++) {
    const row=page.add('table',null,'',{x:100,y:200+index*25,width:500,height:25},container);
    Object.assign(row.attrs,{class:'x-grid-item','data-recordindex':String(index),'data-boundview':'bound-grid'});
    for(const [j,prefix] of ['colName_','colDisplayName_','colSourceDisplayName_','colDataKind_','colDefaultUsageType_'].entries()) {
      const cell=page.add('td',base+prefix+'Field'+index,j===3?'Непрерывный':j===4?'Не задано':'Field'+index,{x:100+j*100,y:row.box.y,width:100,height:25},row);
      if(j===1 || j===2)page.add('span',null,'',cell.box,cell).attrs.class='bg-TBGDataType-dtInteger';
    }
    rows.push(row);
  }
  return {form,base,body,container,filter,input,tableMode,linksMode,auto,rows};
}

const d51Ports=[
  ['Import','output','ColumnsMappingEngineOutputPortWizard','importtextfile',0,0],
  ['JoinLeft','input','TuneDataSourceMappingWizard','joindata',0,0],
  ['JoinRight','input','TuneDataSourceMappingWizard','joindata',1,1],
  ['JoinOutput','output','DerivedDataSourceOutputSocketWizard','joindata',0,0],
  ['Export','input','TuneDataSourceMappingWizard','exporttextfile',0,1],
];
const d51Inline=[
  ['InlineImport','output','ColumnsMappingEngineOutputPortWizard','importtextfile',0,0,true],
  ['InlineJoin','output','DerivedDataSourceOutputSocketWizard','joindata',0,0,true],
  ['InlineExport','input','TuneDataSourceMappingWizard','exporttextfile',0,1,true],
];
function d51MetadataFixture(role,name='Password') {
  const [node,direction,family,icon,index,native_index]=role,page=new Page(),f=mappingCoverageFixture(page,3);
  for(const e of [f.form,...f.form.descendants()])if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid']
    .replace('ColumnsMappingEngineOutputPortWizard',family).replace('colDefaultUsageType_',direction==='input'?'colUsageType_':'colDefaultUsageType_');
  f.base=f.base.replace('ColumnsMappingEngineOutputPortWizard',family);
  for(const cell of f.rows[0].children) {
    cell.attrs['data-tid']=cell.attrs['data-tid'].replace(/Field0$/,name);
    if(cell.ownText==='Field0')cell.ownText=name;
  }
  const port={direction,port:index,native_index,port_guid:'d51-port',opening_operation_id:'d51-open',node_icon_class:'bg-vendor-icon-'+icon};
  const binding={node:{node_id:'d51-node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}};
  let panel,nodeCrumb,iconElement;
  if(role[6]) {
    panel=page.add('div','MF;TF-1;NavigationBar;NavigationPanel');let tid='MF;TF-1;cnrNaviMode;b.s_';
    for(const label of ['Сервер','Пакеты','Case','Модуль1','Сценарий']) {
      tid+=(binding.workflow_ref.navigation_path.length?'>':'')+label;
      page.add('a',tid,label,undefined,panel);binding.workflow_ref.navigation_path.push({tid,label});
    }
    nodeCrumb=page.add('a',tid+'>Owned','Owned',undefined,panel);
    iconElement=page.add('span',null,'',undefined,nodeCrumb);iconElement.attrs.class='bg-vendor-icon-'+icon;
    page.add('a',tid+'>Owned>Настройка','Настройка',undefined,panel);
  }
  const native={verified:true,surface:'wizard',...(role[6]?{}:{[direction+'_port']:port})};
  const read=(options={})=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
    {expected_build:build,expected_origin:origin,prepared_node_context:binding,mode:'observe',...options},
    async()=>native);
  return {page,...f,port,binding,read,node,family,panel,nodeCrumb,iconElement,native};
}

test('D51 owned Import Join Export definitions keep sensitive-looking column names on complete pages',async()=>{
  for(const role of [...d51Ports,...d51Inline])for(const name of ['Password','Secret','ApiKey','Token','Key']) {
    const f=d51MetadataFixture(role,name),r=await f.read({output_column_page:{offset:0,limit:8}});
    assert.equal(r.status,'SUCCEEDED',JSON.stringify(r.error));
    const c=r.output.wizard.output_columns,message=role[0]+':'+name;
    assert.equal(c?.page?.status,'complete_definition_page',message);
    assert.deepEqual(Array.from(c.fields,x=>x.name),[name,'Field1','Field2'],message);
    assert.equal(c.page.returned,3);assert.equal(c.page.total_columns,3);
    assert.equal(c.settings_applied,false);assert.deepEqual(f.page.events,[]);
    if(role[6])for(const scope of [{root_ref:r.output.wizard.root_ref},{discover_roots:true}]) {
      const narrow=await f.read({...scope,output_column_page:{offset:0,limit:8}});
      assert.equal(narrow.output.wizard.output_columns?.page?.status,'complete_definition_page',message);
    }
  }
});

test('D51 metadata never exposes dataset values secret inputs or REST credentials in snapshots',async()=>{
  for(const role of [...d51Ports,...d51Inline])for(const index of [0,1,2,3,4])for(const mode of ['name','id','aria','autocomplete','child','input','editable','link']) {
    const f=d51MetadataFixture(role),cell=f.rows[0].children[index];
    cell.ownText='PRIVATE_VALUE_SENTINEL';
    if(['name','id','aria','autocomplete'].includes(mode))cell.attrs[mode==='aria'?'aria-label':mode]='secret';
    if(mode==='child')f.page.add('span','secret','PRIVATE_CHILD_SENTINEL',undefined,cell);
    if(mode==='input'){const e=f.page.add('input',null,'',undefined,cell);e.attrs.type='password';e.value='PRIVATE_INPUT_SENTINEL';}
    if(mode==='editable')cell.attrs.contenteditable='true';
    if(mode==='link')f.page.add('a',null,'',undefined,cell).attrs.href='https://outside.test/?token=PRIVATE_URL_SENTINEL';
    f.page.add('td','MF;TF-1;ViewsForm;BrowseView;grdData;grd-1;tbl;col_Password','PRIVATE_DATASET_SENTINEL');
    f.page.add('td',f.base+'colValue_Password','PRIVATE_NON_METADATA_SENTINEL',undefined,f.rows[0]);
    const password=f.page.add('input','Connection;Password');password.attrs.type='password';password.value='PRIVATE_CONNECTION_SENTINEL';
    const url=f.page.add('input','RestService;TokenUrl');url.value='https://outside.test/?token=PRIVATE_REST_URL_SENTINEL';
    f.page.add('td','RestService;Headers;colValue_ApiKey','PRIVATE_HEADER_SENTINEL');
    for(const options of [{},{output_column_page:{offset:0,limit:8}}]) {
      const r=await f.read(options);assert.equal(r.status,'SUCCEEDED',JSON.stringify(r.error));
      assert.ok(!/PRIVATE_[A-Z_]+SENTINEL/.test(JSON.stringify(r)),role[0]+':'+index+':'+mode);
      assert.notEqual(r.output.wizard.output_columns?.page?.status,'complete_definition_page');
    }
    assert.deepEqual(f.page.events,[]);
  }
});

test('D51 definitions require exact owned family port native index and complete row identities',async()=>{
  for(const role of d51Ports)for(const mode of ['unbound','icon','direction','port','native_index','guid','opening','workflow','tab','grid','view','duplicate','key','tag','family','ancestor','missing']) {
    const f=d51MetadataFixture(role),cell=f.rows[0].children[0];
    if(mode==='icon')f.port.node_icon_class='bg-vendor-icon-groupdata';
    if(mode==='direction')f.port.direction=role[1]==='input'?'output':'input';
    if(mode==='port')f.port.port=2;
    if(mode==='native_index')f.port.native_index=role[5]===0?1:0;
    if(mode==='guid')delete f.port.port_guid;
    if(mode==='opening')delete f.port.opening_operation_id;
    if(mode==='workflow')f.binding.workflow_ref.prefix='MF;TF-2';
    if(mode==='tab')f.page.tab.attrs.class='';
    if(mode==='grid')f.body.attrs['data-tid']=f.base+'foreign;tbl';
    if(mode==='view')f.rows[0].attrs['data-boundview']='foreign';
    if(mode==='duplicate')f.page.add('td',cell.attrs['data-tid'],'Password',cell.box,f.rows[0]);
    if(mode==='key')cell.ownText='OtherName';
    if(mode==='tag')cell.tagName='INPUT';
    if(mode==='ancestor')f.rows[0].attrs.name='password';
    if(mode==='missing')f.rows[0].children[3].remove();
    if(mode==='family')for(const e of [f.form,...f.form.descendants()])if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid'].replace(f.family,'DataSetOutputSocketWizard');
    const options=mode==='unbound'?{prepared_node_context:undefined}:{};
    const r=await f.read(options);assert.equal(r.status,'SUCCEEDED',JSON.stringify(r.error));
    assert.ok(!r.output.wizard.output_columns?.fields?.some(x=>x.name==='Password'),role[0]+':'+mode);
    const p=await f.read({...options,output_column_page:{offset:0,limit:8}});
    assert.notEqual(p.output.wizard.output_columns?.page?.status,'complete_definition_page',role[0]+':'+mode);
    assert.deepEqual(f.page.events,[]);
  }
});

test('D51 inline definitions require the native node wizard and exact unique typed breadcrumb',async()=>{
  for(const role of d51Inline)for(const mode of ['unbound','surface','tab','panel','duplicate_panel','path','node','settings','icon','duplicate_icon','family','missing','ancestor']) {
    const f=d51MetadataFixture(role);
    if(mode==='surface')f.native.surface='graph';
    if(mode==='tab')f.page.tab.attrs.class='';
    if(mode==='panel')f.panel.style.display='none';
    if(mode==='duplicate_panel')f.page.add('div','MF;TF-1;NavigationBar;NavigationPanel');
    if(mode==='path')f.binding.workflow_ref.navigation_path[0].label='Foreign';
    if(mode==='node')f.nodeCrumb.attrs['data-tid']+='>Foreign';
    if(mode==='settings')f.panel.children.at(-1).ownText='Other';
    if(mode==='icon')f.iconElement.attrs.class='bg-vendor-icon-groupdata';
    if(mode==='duplicate_icon')f.page.add('span',null,'',undefined,f.nodeCrumb).attrs.class=f.iconElement.attrs.class;
    if(mode==='family')for(const e of [f.form,...f.form.descendants()])if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid'].replace(f.family,'DataSetOutputSocketWizard');
    if(mode==='missing')f.rows[0].children[3].remove();
    if(mode==='ancestor')f.rows[0].attrs.name='password';
    const r=await f.read({...(mode==='unbound'?{prepared_node_context:undefined}:{}),output_column_page:{offset:0,limit:8}});
    assert.equal(r.status,'SUCCEEDED',JSON.stringify(r.error));
    assert.notEqual(r.output.wizard.output_columns?.page?.status,'complete_definition_page',role[0]+':'+mode);
    assert.deepEqual(f.page.events,[]);
  }
});

function calculatorOutputMetadataFixture(name='Token',family='ColumnsMappingEngineOutputPortWizard') {
  // An ordinary neighbour keeps a partially redacted page observable, as in
  // the live Calculator output, rather than removing output_columns entirely.
  const page=new Page(),c=mappingCoverageFixture(page,2),row=c.rows[0];
  if(family!=='ColumnsMappingEngineOutputPortWizard') {
    for(const e of [c.form,...c.form.descendants()])if(e.attrs['data-tid'])
      e.attrs['data-tid']=e.attrs['data-tid'].replace('ColumnsMappingEngineOutputPortWizard',family);
    c.base=c.base.replace('ColumnsMappingEngineOutputPortWizard',family);
  }
  for(const cell of row.children) {
    cell.attrs['data-tid']=cell.attrs['data-tid'].replace(/Field0$/,name);
    if(cell.ownText==='Field0')cell.ownText=name;
  }
  // Source is definition metadata; actual dataset cells remain outside it.
  row.children[2].ownText='Items';
  page.add('td','MF;TF-1;ViewsForm;BrowseView;grdData;grd-1;tbl;col_Token','PRIVATE_DATA_VALUE');
  const port={direction:'output',port:0,native_index:0,port_guid:'output-guid',
    opening_operation_id:'calculator:output',node_icon_class:'bg-vendor-icon-calcdata'};
  const binding={node:{node_id:'calculator-guid'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}};
  const read=(options={})=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
    {expected_build:build,expected_origin:origin,prepared_node_context:binding,mode:'observe',...options},
    async()=>({verified:true,surface:'wizard',output_port:port}));
  return {page,...c,row,port,binding,read};
}

function sortingInputMetadataFixture(last='Quantity') {
  const page=new Page(),c=mappingCoverageFixture(page,5),names=['Token','OrderID','Items','Code',last];
  for(const e of [c.form,...c.form.descendants()])if(e.attrs['data-tid'])
    e.attrs['data-tid']=e.attrs['data-tid'].replace('ColumnsMappingEngineOutputPortWizard','TuneDataSourceMappingWizard').replace('colDefaultUsageType_','colUsageType_');
  c.base=c.base.replace('ColumnsMappingEngineOutputPortWizard','TuneDataSourceMappingWizard');
  for(const [i,row] of c.rows.entries())for(const cell of row.children) {
    cell.attrs['data-tid']=cell.attrs['data-tid'].replace('Field'+i,names[i]);
    if(cell.ownText==='Field'+i)cell.ownText=names[i];
  }
  page.add('td','MF;TF-1;ViewsForm;BrowseView;grdData;grd-1;tbl;col_Token','PRIVATE_DATA_VALUE');
  const port={direction:'input',port:0,native_index:0,port_guid:'sorting-input-guid',
    opening_operation_id:'sort-codes:input',node_icon_class:'bg-vendor-icon-sorting'};
  const binding={node:{node_id:'sorting-guid'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}};
  const read=(options={})=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
    {expected_build:build,expected_origin:origin,prepared_node_context:binding,mode:'observe',...options},
    async()=>({verified:true,surface:'wizard',input_port:port}));
  return {page,...c,port,binding,read,names};
}

test('Sorting input definition reads all five rendered fields including Token from both D42 traces',async()=>{
  for(const last of ['Quantity','Units']) {
    const f=sortingInputMetadataFixture(last),r=await f.read({output_column_page:{offset:0,limit:8}});
    assert.equal(r.status,'SUCCEEDED',JSON.stringify(r.error));
    const c=r.output.wizard.output_columns;
    assert.equal(c.page.status,'complete_definition_page');assert.equal(c.page.total_columns,5);
    assert.equal(c.page.returned,5);assert.equal(c.page.next_offset,null);
    assert.deepEqual(Array.from(c.fields,x=>x.name),f.names);assert.ok(c.fields.every(x=>x.status==='observed'));
    assert.ok(!JSON.stringify(r).includes('PRIVATE_DATA_VALUE'));assert.deepEqual(f.page.events,[]);
  }
});

test('Sorting input definition retains secret, native owner and complete page guards for Token',async()=>{
  for(const mode of ['name','id','aria','autocomplete','ancestor','child','editable','input','link','duplicate','foreign_row','wrong_tag','missing',
    'unbound','foreign_node','wrong_direction','wrong_port','wrong_native_index','missing_guid','missing_opening','foreign_workflow','foreign_grid','foreign_view','foreign_tab','wrong_key','foreign_page']) {
    const f=sortingInputMetadataFixture(),row=f.rows[0],cell=row.children[0];
    if(['name','id','aria','autocomplete'].includes(mode))cell.attrs[mode==='aria'?'aria-label':mode]='secret';
    if(mode==='ancestor')row.attrs.name='password';
    if(mode==='child')f.page.add('span','secret','PRIVATE_CHILD',undefined,cell);
    if(mode==='editable')cell.attrs.contenteditable='true';
    if(mode==='input')f.page.add('input',null,'',undefined,cell).attrs.type='password';
    if(mode==='link')f.page.add('a',null,'',undefined,cell).attrs.href='https://outside.test';
    if(mode==='duplicate')f.page.add('td',cell.attrs['data-tid'],'Token',cell.box,row);
    if(mode==='foreign_row'){cell.remove();f.page.add('table',null,'',row.box,f.container).append(cell);}
    if(mode==='wrong_tag')cell.tagName='INPUT';
    if(mode==='missing')cell.remove();
    if(mode==='foreign_node')f.port.node_icon_class='bg-vendor-icon-calcdata';
    if(mode==='wrong_direction')f.port.direction='output';
    if(mode==='wrong_port')f.port.port=1;
    if(mode==='wrong_native_index')f.port.native_index=1;
    if(mode==='missing_guid')delete f.port.port_guid;
    if(mode==='missing_opening')delete f.port.opening_operation_id;
    if(mode==='foreign_workflow')f.binding.workflow_ref.prefix='MF;TF-2';
    if(mode==='foreign_grid')f.body.attrs['data-tid']=f.base+'Foreign;tbl';
    if(mode==='foreign_view')row.attrs['data-boundview']='other';
    if(mode==='foreign_tab')f.page.tab.attrs.class='';
    if(mode==='wrong_key')cell.ownText='Other';
    if(mode==='foreign_page')for(const e of [f.form,...f.form.descendants()])if(e.attrs['data-tid'])
      e.attrs['data-tid']=e.attrs['data-tid'].replace('TuneDataSourceMappingWizard','ColumnsMappingEngineOutputPortWizard');
    const r=await f.read({output_column_page:{offset:0,limit:8},...(mode==='unbound'?{prepared_node_context:undefined}:{})});
    assert.equal(r.status,'SUCCEEDED',mode+JSON.stringify(r.error));
    assert.notEqual(r.output.wizard.output_columns?.page?.status,'complete_definition_page',mode);
    assert.ok(!JSON.stringify(r).includes('PRIVATE_CHILD'),mode);assert.ok(!JSON.stringify(r).includes('PRIVATE_DATA_VALUE'),mode);
    assert.deepEqual(f.page.events,[],mode);
  }
});

test('Sorting input definition never exempts secret cells or incomplete rendered rows',async()=>{
  for(const index of [0,1,2,3,4])for(const mode of ['name','id','aria','autocomplete','child','editable','input','link','duplicate','foreign_row','wrong_tag','missing']) {
    const f=sortingInputMetadataFixture(),row=f.rows[0],cell=row.children[index];
    if(['name','id','aria','autocomplete'].includes(mode))cell.attrs[mode==='aria'?'aria-label':mode]='secret';
    if(mode==='child')f.page.add('span','secret','PRIVATE_CHILD',undefined,cell);
    if(mode==='editable')cell.attrs.contenteditable='true';
    if(mode==='input')f.page.add('input',null,'',undefined,cell).attrs.type='password';
    if(mode==='link')f.page.add('a',null,'',undefined,cell).attrs.href='https://outside.test';
    if(mode==='duplicate')f.page.add('td',cell.attrs['data-tid'],'PRIVATE_CHILD',cell.box,row);
    if(mode==='foreign_row'){cell.remove();f.page.add('table',null,'',row.box,f.container).append(cell);}
    if(mode==='wrong_tag')cell.tagName='INPUT';
    if(mode==='missing')cell.remove();
    const r=await f.read({output_column_page:{offset:0,limit:8}}),message=index+':'+mode;
    assert.equal(r.status,'SUCCEEDED',message+JSON.stringify(r.error));
    assert.notEqual(r.output.wizard.output_columns?.page?.status,'complete_definition_page',message);
    assert.ok(!JSON.stringify(r).includes('PRIVATE_CHILD'),message);assert.ok(!JSON.stringify(r).includes('PRIVATE_DATA_VALUE'),message);
    assert.deepEqual(f.page.events,[],message);
  }
  for(const mode of ['record_index','row_gap','clipped_cell','missing_neighbor','duplicate_neighbor']) {
    const f=sortingInputMetadataFixture();
    if(mode==='record_index')f.rows[0].attrs['data-recordindex']='9';
    if(mode==='row_gap')f.rows[1].box.y+=2;
    if(mode==='clipped_cell')f.rows[0].children[4].box.width+=2;
    if(mode==='missing_neighbor')f.rows[1].remove();
    if(mode==='duplicate_neighbor')f.page.add('td',f.rows[1].children[0].attrs['data-tid'],'OrderID',f.rows[1].children[0].box,f.rows[1]);
    const r=await f.read({output_column_page:{offset:0,limit:8}});
    assert.notEqual(r.output.wizard.output_columns?.page?.status,'complete_definition_page',mode);assert.deepEqual(f.page.events,[],mode);
  }
});

function sortingOutputMetadataFixture(last='Quantity') {
  const f=sortingInputMetadataFixture(last);
  for(const e of [f.form,...f.form.descendants()])if(e.attrs['data-tid'])
    e.attrs['data-tid']=e.attrs['data-tid'].replace('TuneDataSourceMappingWizard','DerivedDataSourceOutputSocketWizard').replace('colUsageType_','colDefaultUsageType_');
  f.base=f.base.replace('TuneDataSourceMappingWizard','DerivedDataSourceOutputSocketWizard');
  f.port.direction='output';f.port.opening_operation_id='sort-codes:output';
  f.read=(options={})=>vm.runInContext('('+workspaceUiCapability.toString()+')',f.page.context)(f.page,
    {expected_build:build,expected_origin:origin,prepared_node_context:f.binding,mode:'observe',...options},
    async()=>({verified:true,surface:'wizard',output_port:f.port}));
  return f;
}
test('Sorting output definition reads Token after the verified input page',async()=>{
  const f=sortingOutputMetadataFixture(),r=await f.read({output_column_page:{offset:0,limit:8}});
  assert.equal(r.output.wizard.output_columns?.page?.status,'complete_definition_page');
  assert.equal(r.output.wizard.output_columns.page.total_columns,5);
  assert.deepEqual(Array.from(r.output.wizard.output_columns.fields,x=>x.name),f.names);
  assert.deepEqual(f.page.events,[]);assert.ok(!JSON.stringify(r).includes('PRIVATE_DATA_VALUE'));
});
test('Sorting output metadata requires its exact owned output0 and secret-free definition cells',async()=>{
  for(const mode of ['unbound','foreign_node','direction','port','index','guid','opening','family','secret']) {
    const f=sortingOutputMetadataFixture();
    if(mode==='foreign_node')f.port.node_icon_class='bg-vendor-icon-groupdata';
    if(mode==='direction')f.port.direction='input';
    if(mode==='port')f.port.port=1;
    if(mode==='index')f.port.native_index=1;
    if(mode==='guid')delete f.port.port_guid;
    if(mode==='opening')delete f.port.opening_operation_id;
    if(mode==='family')for(const e of [f.form,...f.form.descendants()])if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid'].replace('DerivedDataSourceOutputSocketWizard','ColumnsMappingEngineOutputPortWizard');
    if(mode==='secret')f.rows[0].children[4].attrs['aria-label']='secret';
    const r=await f.read({output_column_page:{offset:0,limit:8},...(mode==='unbound'?{prepared_node_context:undefined}:{})});
    assert.notEqual(r.output.wizard.output_columns?.page?.status,'complete_definition_page',mode);assert.deepEqual(f.page.events,[],mode);
  }
});

test('Calculator output definition completes Token metadata without exposing dataset values',async()=>{
  for(const family of ['ColumnsMappingEngineOutputPortWizard','DerivedDataSourceOutputSocketWizard'])for(const name of ['OrdinaryName','Token']) {
    const f=calculatorOutputMetadataFixture(name,family),result=await f.read({output_column_page:{offset:0,limit:8}});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    const columns=result.output.wizard.output_columns;
    assert.equal(columns?.page?.status,'complete_definition_page',family+':'+name);
    assert.equal(columns.fields[0]?.name,name);
    assert.equal(columns.fields[0]?.label,name);
    assert.equal(columns.settings_applied,false);assert.equal(columns.complete,false);
    assert.equal(columns.fields[0].data_kind,'Непрерывный');
    assert.equal(columns.fields[0].usage,'Не задано');
    assert.equal(columns.fields[0].source.status,'rendered_source');
    assert.equal(columns.fields[0].source.label,'Items');
    assert.ok(!JSON.stringify(result).includes('PRIVATE_DATA_VALUE'));
    assert.deepEqual(f.page.events,[]);
  }
});

test('Calculator output metadata exception requires the native Calculator output and retains all secret guards',async()=>{
  for(const family of ['ColumnsMappingEngineOutputPortWizard','DerivedDataSourceOutputSocketWizard'])for(const mode of ['name','id','aria','autocomplete','ancestor','child','editable','input','link',
    'foreign_grid','foreign_view','foreign_tab','duplicate','wrong_key','wrong_tag',
    'unbound','foreign_node','input_port','wrong_port','wrong_native_index','missing_guid','missing_opening','foreign_workflow','foreign_page']) {
    const f=calculatorOutputMetadataFixture('Token',family),name=f.row.children[0],label=f.row.children[1];
    if(['name','id','aria','autocomplete'].includes(mode))name.attrs[mode==='aria'?'aria-label':mode]='secret';
    if(mode==='ancestor')f.row.attrs.name='password';
    if(mode==='child')f.page.add('span','secret','PRIVATE_CHILD',undefined,name);
    if(mode==='editable')name.attrs.contenteditable='true';
    if(mode==='input')f.page.add('input',null,'',undefined,name).attrs.type='password';
    if(mode==='link')f.page.add('a',null,'',undefined,name).attrs.href='https://outside.test';
    if(mode==='foreign_grid')f.body.attrs['data-tid']=f.base+'Foreign;tbl';
    if(mode==='foreign_view')f.row.attrs['data-boundview']='other';
    if(mode==='foreign_tab')f.page.tab.attrs.class='';
    if(mode==='duplicate')f.page.add('td',name.attrs['data-tid'],'Token',undefined,f.row);
    if(mode==='wrong_key')name.ownText='Other';
    if(mode==='wrong_tag')name.tagName='INPUT';
    if(mode==='foreign_node')f.port.node_icon_class='bg-vendor-icon-groupdata';
    if(mode==='input_port')f.port.direction='input';
    if(mode==='wrong_port')f.port.port=1;
    if(mode==='wrong_native_index')f.port.native_index=1;
    if(mode==='missing_guid')delete f.port.port_guid;
    if(mode==='missing_opening')delete f.port.opening_operation_id;
    if(mode==='foreign_workflow')f.binding.workflow_ref.prefix='MF;TF-2';
    if(mode==='foreign_page')for(const e of [f.form,...f.form.descendants()])if(e.attrs['data-tid'])
      e.attrs['data-tid']=e.attrs['data-tid'].replace(family,'TuneDataSourceMappingWizard');
    const result=await f.read(mode==='unbound'?{prepared_node_context:undefined}:{});
    assert.equal(result.status,'SUCCEEDED',mode+JSON.stringify(result.error));
    assert.ok(!result.output.wizard.output_columns?.fields?.some(f=>f.name==='Token'),mode);
    assert.ok(!JSON.stringify(result).includes('PRIVATE_DATA_VALUE'),mode);
    assert.ok(!JSON.stringify(result).includes('PRIVATE_CHILD'),mode);
    const paged=await f.read({...(mode==='unbound'?{prepared_node_context:undefined}:{}),output_column_page:{offset:0,limit:8}});
    assert.notEqual(paged.output.wizard.output_columns?.page?.status,'complete_definition_page',mode);
    assert.deepEqual(f.page.events,[],mode);
  }
});

test('Calculator output metadata retains secret and row identity guards for all three added definition cells',async()=>{
  for(const family of ['ColumnsMappingEngineOutputPortWizard','DerivedDataSourceOutputSocketWizard'])for(const index of [2,3,4])for(const mode of ['name','id','aria','autocomplete','child','editable','input','link','duplicate','foreign_row','wrong_tag','missing']) {
    const f=calculatorOutputMetadataFixture('Token',family),cell=f.row.children[index];
    cell.ownText='PRIVATE_EXCLUDED';
    if(['name','id','aria','autocomplete'].includes(mode))cell.attrs[mode==='aria'?'aria-label':mode]='secret';
    if(mode==='child')f.page.add('span','secret','PRIVATE_CHILD',undefined,cell);
    if(mode==='editable')cell.attrs.contenteditable='true';
    if(mode==='input')f.page.add('input',null,'',undefined,cell).attrs.type='password';
    if(mode==='link')f.page.add('a',null,'',undefined,cell).attrs.href='https://outside.test';
    if(mode==='duplicate')f.page.add('td',cell.attrs['data-tid'],'PRIVATE_EXCLUDED',cell.box,f.row);
    if(mode==='foreign_row'){cell.remove();f.page.add('table',null,'',f.row.box,f.container).append(cell);}
    if(mode==='wrong_tag')cell.tagName='INPUT';
    if(mode==='missing')cell.remove();
    const result=await f.read({output_column_page:{offset:0,limit:8}}),message=index+':'+mode;
    assert.equal(result.status,'SUCCEEDED',message+JSON.stringify(result.error));
    assert.notEqual(result.output.wizard.output_columns?.page?.status,'complete_definition_page',message);
    assert.ok(!JSON.stringify(result).includes('PRIVATE_EXCLUDED'),message);
    assert.ok(!JSON.stringify(result).includes('PRIVATE_CHILD'),message);
    assert.ok(!JSON.stringify(result).includes('PRIVATE_DATA_VALUE'),message);
    assert.deepEqual(f.page.events,[],message);
  }
});

test('observed Calculator derived output TD layout keeps null source and the delete control protected',async()=>{
  // LAB-113 token-output-snapshot.json: same record205, five metadata TDs,
  // nested x-grid-cell-inner DIVs and a separate non-metadata delete column.
  const f=calculatorOutputMetadataFixture('Token','DerivedDataSourceOutputSocketWizard');
  f.body.attrs.id='tableview-1644';
  for(const row of f.rows)row.attrs['data-boundview']='tableview-1644';
  f.row.attrs['data-recordid']='205';
  const cells=[...f.row.children],tbody=f.page.add('tbody',null,'',f.row.box,f.row);
  const tr=f.page.add('tr',null,'',f.row.box,tbody);tr.attrs.class='bg-gridrow-bold x-grid-row';
  for(const cell of cells){cell.remove();tr.append(cell);cell.attrs.tabindex='-1';cell.ownText='';
    for(const child of [...cell.children])child.remove();
  }
  for(const [cell,text,icon] of [[cells[0],'Token'],[cells[1],'Token','bg-TBGDataType-dtString bg-grid-icon'],
    [cells[2],''],[cells[3],'Дискретный','bg-TBGDataKind-dkDiscrete bg-grid-icon'],
    [cells[4],'Не задано','bg-TBGUsageType-utUnspecified bg-grid-icon']]) {
    f.page.add('div',null,text,cell.box,cell).attrs.class='x-grid-cell-inner'+(cell===cells[2]?' bg-cell-null-value':'');
    if(icon)f.page.add('div',null,'',cell.box,cell).attrs.class=icon;
  }
  const deleted=f.page.add('td',f.base+'colTargetDelete_Token','PRIVATE_DELETE_CONTROL',f.row.box,tr);
  f.page.add('img',null,'',deleted.box,deleted).attrs.role='button';
  const result=await f.read({output_column_page:{offset:0,limit:8}}),columns=result.output.wizard.output_columns;
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(columns.page.status,'complete_definition_page');
  assert.equal(columns.fields[0].name,'Token');assert.equal(columns.fields[0].type,'string');
  assert.equal(columns.fields[0].source.status,'unmapped');
  assert.equal(columns.fields[0].data_kind,'Дискретный');
  assert.ok(!JSON.stringify(result).includes('PRIVATE_DELETE_CONTROL'));
  assert.ok(!JSON.stringify(result).includes('PRIVATE_DATA_VALUE'));
  assert.deepEqual(f.page.events,[]);
});

test('configured mapping coverage rejects clipped filtered virtualized or unmatched rows',async()=>{
  for(const mode of ['valid','hidden_extra','gap','overflow','spacer','filter','mode','duplicate','offset','unmatched','wrong_boundview','clipped_cell','editor','mask','container_gap','body_extra','missing_dimensions','column_editor','horizontal_offset']) {
    const page=new Page(),c=mappingCoverageFixture(page);
    if(mode==='hidden_extra'){const row=page.add('table',null,'',c.rows[0].box,c.container);row.attrs.class='x-grid-item';row.style.display='none';}
    if(mode==='gap')c.rows[1].attrs['data-recordindex']='2';
    if(mode==='overflow')c.body.scrollHeight=401;
    if(mode==='spacer')page.add('div',null,'',{x:100,y:200,width:10,height:10},c.container);
    if(mode==='filter')c.input.value='Field';
    if(mode==='mode')c.linksMode.attrs.class='x-form-cb-checked';
    if(mode==='duplicate')c.rows[1].attrs['data-recordindex']='0';
    if(mode==='offset')c.body.scrollTop=1;
    if(mode==='unmatched')c.rows[1].children[0].remove();
    if(mode==='wrong_boundview')c.rows[1].attrs['data-boundview']='other';
    if(mode==='clipped_cell')c.rows[0].children[0].box.x=50;
    if(mode==='editor')page.add('div',c.base+'grdTargetColumns;tbl;celleditor;cbx','',undefined,c.form);
    if(mode==='mask')page.add('div',null,'Loading').attrs.class='x-mask-msg';
    if(mode==='container_gap')c.container.box.height=55;
    if(mode==='body_extra')page.add('div',null,'Extra',{x:100,y:260,width:100,height:20},c.body);
    if(mode==='missing_dimensions')delete c.body.clientHeight;
    if(mode==='column_editor')page.add('div','MF;TF-1;WizrdMCF;EditColumnDefForm','',undefined,c.form);
    if(mode==='horizontal_offset')c.container.box.x=101;
    const raw=await page.execute({mode:'observe'}),cols=raw.output.wizard.output_columns;
    assert.equal(cols.definition_coverage.status,mode==='valid'?'complete_configured_rows':'partial',mode);
    assert.equal(cols.complete,false);assert.equal(cols.definition_coverage.source_identity_verified,false);
    assert.equal(cols.auto_sync.value,true);
    if(mode==='valid'){assert.equal(cols.definition_coverage.count,2);assert.equal(cols.definition_coverage.first_row_ref,cols.fields[0].row_ref);}
    for(const options of [{discover_roots:true},{root_ref:raw.output.wizard.root_ref}]) {
      const read=await page.execute({mode:'observe',...options});
      assert.deepEqual(read.output.wizard.output_columns,cols,mode);
    }
  }
});

test('relocated native graph namespace belongs to the active diagram instead of its old tab',async()=>{
  for(const mode of ['valid','foreign','multiple_namespaces','duplicate_container','hidden_container','foreign_container_owner']) {
    const page=new Page();page.tab.attrs['data-tid']='MF;cntMain;cntWorkspace;Workspace;t.br;tb-4';
    const graph=page.add('div','MF;TF-4;ModelForm;cmpDiagram','',{x:0,y:50,width:900,height:650});
    const body=page.add('div','MF;TF-1;Graph;source-key','',{x:200,y:100,width:100,height:50},graph);
    page.add('span','MF;TF-1;Graph;source-key;Label;Label','Source',{x:200,y:100,width:80,height:20},body);
    page.add('button','MF;TF-1;Graph;source-key;Setting','',{x:280,y:100,width:20,height:20},body);
    page.add('div','MF;TF-1;Graph;source-key;Output_Data-0','',{x:285,y:140,width:10,height:10},body);
    page.add('g','MF;TF-1;Graph;source-key|Output_Data-0|target|Input_Data-0','',{x:300,y:140,width:100,height:1},graph);
    if(mode==='foreign'){
      const foreign=page.add('div','MF;TF-1;Graph;foreign','',undefined,page.document.body);
      page.add('span','MF;TF-1;Graph;foreign;Label;Label','Foreign',undefined,foreign);
    }
    if(mode==='multiple_namespaces')page.add('span','MF;TF-4;Graph;other;Label;Label','Other',undefined,graph);
    if(mode==='duplicate_container')page.add('div','MF;TF-4;ModelForm;cmpDiagram');
    if(mode==='hidden_container')graph.style.display='none';
    if(mode==='foreign_container_owner'){const other=page.add('div','MF;TF-5;ModelForm');graph.remove();other.append(graph);}
    const raw=await page.execute({mode:'observe'}),snapshot=raw.output,valid=['valid','foreign'].includes(mode);
    assert.equal(snapshot.workflow_ref.prefix,'MF;TF-4');
    assert.equal(snapshot.graph_identity.status,valid?'observed':['multiple_namespaces','duplicate_container'].includes(mode)?'ambiguous':'unobserved',mode);
    if(valid){
      assert.equal(snapshot.graph_identity.native_prefix,'MF;TF-1;Graph;');
      assert.deepEqual(snapshot.nodes.map(n=>n.node_ref.node_label),['source-key']);assert.equal(snapshot.nodes[0].ports.length,1);
      assert.equal(snapshot.links.length,1);assert.ok(snapshot.ui.elements.some(e=>e.graph_node?.part==='settings'));
      assert.ok(!snapshot.ui.elements.some(e=>e.tid?.includes(';Graph;foreign')));
      const narrow=await page.execute({mode:'observe',root_ref:snapshot.graph_identity.container_ref});
      assert.deepEqual(narrow.output.graph_identity,snapshot.graph_identity);assert.deepEqual(narrow.output.nodes,snapshot.nodes);
    }else {assert.equal(snapshot.nodes.length,0);assert.equal(snapshot.links.length,0);assert.ok(!snapshot.ui.elements.some(e=>e.scope==='graph'));}
    const roots=await page.execute({mode:'observe',discover_roots:true});
    assert.equal(roots.output.graph_identity.status,mode==='duplicate_container'?'ambiguous':'unobserved');
    assert.ok(!roots.output.ui.elements.some(e=>e.scope==='graph'));
  }
});


test('graph clicks bind the issued canvas even when a hidden outline keeps duplicate SVG tids',async()=>{
 const page=new Page(),tid='MF;TF-1;Graph;Owned';
 const body=page.add('g',tid,'',{x:200,y:200,width:60,height:60});
 const initial=await page.observe();
 const clone=page.add('g',tid,'',{x:0,y:0,width:0,height:0},page.document.body);clone.style.display='none';
 const snapshot=(await page.execute({mode:'observe',root_ref:initial.graph_identity.container_ref})).output;
 const control=snapshot.ui.elements.find(e=>e.tid===tid);
 assert.ok(control?.allowed_actions.includes('click'));assert.equal(control.identity.anchor_tid,tid);
 const result=await page.act({verb:'click',ref:control.ref},snapshot);
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 const duplicate=page.add('g',tid,'',{x:300,y:200,width:60,height:60},body.parentElement);
 const refused=await page.execute({mode:'act',operation_id:'negative-outline',action:{verb:'click',ref:control.ref},snapshot});
 assert.notEqual(refused.status,'SUCCEEDED');duplicate.remove();
});

test('grouping small used-field coverage requires explicit complete geometry and closed sections',async()=>{
  for(const mode of ['complete','missing_bounds','overflow','translated','hidden_payload','extra','filter','clipped','bad_section']) {
    const {page,grid,container,records}=groupingFixture();
    for(const e of [grid,container])Object.assign(e,{scrollTop:0,scrollLeft:0,clientHeight:300,scrollHeight:300,clientWidth:500,scrollWidth:500});
    container.style.transform='none';
    const sentinel=grid.children[0];sentinel.attrs.role='presentation';sentinel.style.width='1px';sentinel.style.height='1px';
    if(mode==='missing_bounds')delete grid.scrollHeight;
    if(mode==='overflow')grid.scrollHeight=301;
    if(mode==='translated')container.style.transform='matrix(1, 0, 0, 1, 0, 50)';
    if(mode==='hidden_payload')page.add('div',null,'hidden',undefined,sentinel);
    if(mode==='extra')page.add('div',null,'',undefined,grid).style.display='none';
    if(mode==='filter')page.add('input',null,'',undefined,grid).style.display='none';
    if(mode==='clipped')records[3].row.box.y=700;
    if(mode==='bad_section')records[1].groupHeader.ownText='Группа';
    const g=(await page.observe()).wizard.grouping;
    assert.equal(g.definition_coverage.status,mode==='complete'?'complete_rendered_used_fields':'partial',mode);
    assert.equal(g.complete,false);assert.equal(g.source_identity_verified,false);
    assert.equal(g.settings_applied,false);assert.equal(g.aggregation_settings_verified,false);
    if(mode==='complete')assert.deepEqual(g.definition_coverage.sections.map(s=>[s.role,s.row_count]),[['group',1],['measure',3]]);
  }
});

test('factor dialog reads exact Ext owner states and only rendered selected-field association',async()=>{
  for(const mode of ['count','sum','missing','extra','duplicate','hidden','wrong_icon','foreign_dialog','no_selection','two_selected','hidden_input_false','native_summary','nonblank_summary','foreign_summary','hidden_summary']) {
    const {page,wizard,records,grid}=groupingFixture(),tid='MF;TF-1;WizrdMCF;FactorEditDialog';
    const dialog=page.add('div',mode==='foreign_dialog'?'MF;TF-2;WizrdMCF;FactorEditDialog':tid,'',{x:100,y:100,width:500,height:500});
    const group=page.add('div',tid+';grpFactors','',{x:110,y:110,width:450,height:400},dialog);
    const defs=[['gdSum','Сумма'],['gdCount','Количество'],['gdMin','Минимум'],['gdMax','Максимум'],['gdAvg','Среднее'],['gdMedian','Медиана'],['gdMode','Мода'],['gdStdDev','Стандартное откл.'],['gdUniqueCount','Кол-во уникальных'],['gdNullCount','Кол-во пропусков'],['gdFirst','Первый'],['gdLast','Последний'],['gdOnly','Единственный'],['gdConcat','Список']];
    const owners=[];
    for(const [index,[iconName,label]] of defs.entries()) {
      const base=tid+';grpFactors;chb'+(index?'-'+index:''),box={x:110,y:110+index*25,width:400,height:20};
      const owner=page.add('div',base,'',box,group);owner.attrs.class='x-form-type-checkbox'+(index===(mode==='sum'?0:1)?' x-form-cb-checked':'');
      const input=page.add('input',base+';InputEl','',box,owner);input.attrs.role='checkbox';input.checked=false;input.style.display='none';
      page.add('span',base+';DisplayEl','',box,owner);
      const l=page.add('label',null,label,box,owner);l.attrs.class='x-form-cb-label';
      const icon=page.add('div',null,'',box,l);icon.attrs.class='bg-TBGGroupDataFunction-'+iconName;
      owners.push({owner,icon});
    }
    if(mode!=='no_selection')records[3].row.attrs.class+=' x-grid-item-selected';
    if(mode==='two_selected')records[2].row.attrs.class+=' x-grid-item-selected';
    if(mode==='missing')owners[13].owner.remove();
    if(mode==='extra')page.add('div',tid+';grpFactors;chb-14','',undefined,group).attrs.class='x-form-type-checkbox';
    if(mode==='duplicate')page.add('div',tid+';grpFactors;chb-1','',undefined,group).attrs.class='x-form-type-checkbox';
    if(mode==='hidden')owners[3].owner.style.display='none';
    if(mode==='wrong_icon')owners[3].icon.attrs.class='bg-TBGGroupDataFunction-gdSum';
    if(mode.endsWith('_summary')) {
      const summary=records[3].summaryRow.children[0];summary.attrs['data-tid']=records[3].cell.attrs['data-tid'];
      if(mode==='nonblank_summary')summary.ownText='other';
      if(mode==='foreign_summary'){summary.remove();records[2].summaryRow=page.add('tr',null,'',summary.box,records[2].body);records[2].summaryRow.attrs.class='x-grid-row-summary';records[2].summaryRow.append(summary);}
      if(mode==='hidden_summary')summary.style.display='none';
    }
    const f=(await page.observe()).wizard.factor_editor,success=['count','sum','hidden_input_false','native_summary'].includes(mode);
    assert.equal(f.status,success?'rendered_factor_options':'unobserved',mode);
    assert.equal(f.opening_verified,false);assert.equal(f.settings_applied,false);assert.equal(f.source_identity_verified,false);
    if(success){const narrow=await page.execute({mode:'observe',root_ref:f.dialog_ref});assert.equal(narrow.output.wizard.factor_editor.status,'rendered_factor_options','portal dialog scoped read');assert.equal(narrow.output.wizard.factor_editor.selected_field.field_key,'Id');assert.equal(f.options.length,14);assert.deepEqual(f.options.filter(o=>o.checked).map(o=>o.aggregation),[mode==='sum'?'sum':'count']);assert.equal(f.selected_field.field_key,'Id');assert.equal(f.selected_field.opening_verified,false);}
  }
});

function candidateTableFixture(kind='format', suffix='-1') {
  const page=new Page();page.context.innerWidth=1400;page.context.innerHeight=1000;
  const viewKey='MF;TF-1;ViewsForm;BrowseView'+suffix;
  const view=page.add('div',viewKey,'',{x:10,y:50,width:1300,height:900});
  const name=kind==='format'?'BrowseFormat':'BrowseFilter';
  const modal=page.add('div',viewKey+';ModalWindow_'+name,'',{x:100,y:150,width:1000,height:700},view);
  modal.attrs.role='dialog';
  const base=modal.getAttribute('data-tid')+';'+name+';';
  const grid=page.add('div',base+(kind==='format'?'grdFields;tbl':'tbl'),'',{x:120,y:300,width:420,height:320},modal);
  Object.assign(grid,{clientWidth:420,clientHeight:320,scrollWidth:420,scrollHeight:320,scrollLeft:0,scrollTop:0});grid.attrs.id='view-table';
  const container=page.add('div',null,'',{x:120,y:300,width:420,height:kind==='format'?48:0},grid);container.attrs.class='x-grid-item-container';container.style.transform='none';
  const input=(key,value='')=>{const owner=page.add('div',base+key,'',{x:600,y:250,width:100,height:24},modal);const el=page.add('input',null,'',{x:600,y:250,width:100,height:24},owner);el.attrs.type='text';el.value=value;return el;};
  const check=(key,value)=>{const owner=page.add('div',base+key,'',{x:600,y:250,width:100,height:24},modal);owner.attrs.class=value?'x-form-cb-checked':'';
    const el=page.add('span',base+key+';DisplayEl','',{x:600,y:250,width:15,height:15},owner);el.attrs.class='x-form-checkbox';return {owner,el};};
  const rows=[];
  if(kind==='format') {
    for(const [i,key,type] of [[0,'Region','String'],[1,'Amount','Float']]) {
      const row=page.add('table',null,'',{x:120,y:300+i*24,width:420,height:24},container);
      row.attrs={class:'x-grid-item'+(i===1?' x-grid-item-selected':''),'data-boundview':'view-table','data-recordindex':String(i)};rows.push(row);
      page.add('td',base+'colSourceColumnIndex_'+key,String(i),{x:120,y:300+i*24,width:40,height:24},row);
      const label=page.add('td',base+'colDisplayName_'+key,key,{x:160,y:300+i*24,width:300,height:24},row);
      const icon=page.add('span',null,'',{x:160,y:300+i*24,width:12,height:12},label);icon.attrs.class='bg-TBGDataType-dt'+type;
      const cell=page.add('td',base+'colInAll_'+key,'',{x:460,y:300+i*24,width:50,height:24},row);
      const eye=page.add('img',null,'',{x:460,y:300+i*24,width:12,height:12},cell);eye.attrs.class='bg-icon-visible';
    }
    input('txtColumnsFilterField');check('BrowseFormatPanel;cntFormat;cnt-1;chb',true);check('BrowseFormatPanel;cbFormatStr',true);
    check('BrowseFormatPanel;cbThousand',false);check('BrowseFormatPanel;cbScientific',false);
    input('BrowseFormatPanel;edtDecimalDigit');input('BrowseFormatPanel;edtCurrency');input('BrowseFormatPanel;edtFormatStr','0.00');
  } else check('chkEnableFilter',true);
  return {page,view,viewKey,modal,base,grid,container,rows};
}

test('candidate Table format reads full small list including invisible field and selected Ext numeric settings',async()=>{
  const f=candidateTableFixture();f.rows[0].querySelectorAll('.bg-icon-visible')[0].attrs.class='bg-icon-invisible';
  const raw=await f.page.execute({mode:'observe'}),s=raw.output.table_settings;
  const delivered=createObservationPages().retain(raw).output.table_settings;assert.deepEqual(delivered,s);
  assert.equal(s.status,'observed');assert.equal(s.view_key,f.viewKey);assert.equal(s.format.fieldlist_complete,true);
  assert.deepEqual(s.format.fields.map(x=>[x.name_key,x.source_index,x.type,x.visible]),[['Region',0,'string',false],['Amount',1,'real',true]]);
  assert.equal(s.format.selected_numeric.formatting.value,true);assert.equal(s.format.selected_numeric.custom.value,true);
  assert.equal(s.format.selected_numeric.format_string.value,'0.00');assert.equal(s.format.selected_numeric.losslessness_verified,false);
  assert.equal(s.settings_applied,false);assert.equal(s.result_complete,false);assert.equal(s.execution_verified,false);
});

test('candidate Table format refuses hidden extra rows, filtered lists, duplicate selections and clipping',async()=>{
  for(const mode of ['hidden_extra','filter','selection','clip','foreign','other_dialog','other_view','hidden_grid_payload','translated']) {
    const f=candidateTableFixture();
    if(mode==='hidden_extra'){const extra=f.page.add('table',null,'',{x:120,y:348,width:420,height:24},f.container);extra.attrs.class='x-grid-item';extra.style.display='none';}
    if(mode==='hidden_grid_payload'){const extra=f.page.add('div',null,'',f.grid.box,f.grid);extra.style.display='none';f.page.add('span',null,'predicate',f.grid.box,extra);}
    if(mode==='translated')f.container.style.transform='translateY(24px)';
    if(mode==='filter')f.modal.querySelectorAll('input')[0].value='Amount';
    if(mode==='selection')f.rows[0].attrs.class+=' x-grid-item-selected';
    if(mode==='clip')f.grid.box.x=1300;
    if(mode==='foreign')f.view.attrs['data-tid']='MF;TF-2;ViewsForm;BrowseView-1';
    if(mode==='other_dialog'){const other=f.page.add('div','OtherDialog','',{x:200,y:200,width:200,height:100});other.attrs.role='dialog';}
    if(mode==='other_view')f.page.add('div','MF;TF-1;ViewsForm;BrowseView','',{x:10,y:50,width:1300,height:900});
    const s=(await f.page.observe()).table_settings;
    if(mode==='selection'){assert.equal(s.format.fieldlist_complete,true);assert.equal(s.format.selected_numeric,undefined);}
    else assert.notEqual(s.format?.fieldlist_complete,true,mode);
  }
});

test('candidate Table filter proves only complete empty predicates while enabled remains true',async()=>{
  const f=candidateTableFixture('filter');let s=(await f.page.observe()).table_settings;
  assert.equal(s.filter.enabled.value,true);assert.equal(s.filter.predicates_complete,true);assert.equal(s.filter.predicate_coverage,'complete_empty');
  assert.equal(s.filter.effective_filter_verified,false);assert.equal(s.settings_applied,false);
  const hidden=f.page.add('table',null,'',{x:120,y:300,width:420,height:24},f.container);hidden.attrs.class='x-grid-item';hidden.style.display='none';
  s=(await f.page.observe()).table_settings;assert.equal(s.filter.predicates_complete,false);
});

test('Table settings observe clipped frames only while the checkbox and grid remain in the viewport',async()=>{
  for(const kind of ['filter','format'])for(const overflow of [1,40]) {
    const f=candidateTableFixture(kind);
    f.page.context.innerWidth=1280;f.page.context.innerHeight=665;
    f.page.viewportSize=()=>({width:1280,height:665});
    f.view.box={x:10,y:50,width:1260,height:615+overflow};
    f.modal.box={x:100,y:150,width:1000,height:515+overflow};
    const s=await f.page.observe();
    assert.equal(s.table_settings.status,'observed',kind+' overflow '+overflow);
    const setting=kind==='filter'?s.table_settings.filter.enabled:s.table_settings.format.selected_numeric.formatting;
    assert.equal(setting.status,'observed');
    assert.equal(kind==='filter'?s.table_settings.filter.predicates_complete:s.table_settings.format.fieldlist_complete,true);
    const checkbox=s.ui.elements.find(e=>e.ref===setting.display_ref);
    if(kind==='filter')assert.equal(checkbox.interaction.state,'point_observed');
    assert.ok(checkbox.allowed_actions.includes('set_checked'));
  }
});

test('Table settings refuse offscreen frames and checkbox state without authorizing an offscreen click',async()=>{
  for(const target of ['view','modal','checkbox']) {
    const f=candidateTableFixture('filter');
    f.page.context.innerHeight=665;
    f.page.viewportSize=()=>({width:1400,height:665});
    f.view.box.height=615;f.modal.box.height=515;
    if(target==='checkbox')f.modal.querySelector('[data-tid$=";DisplayEl"]').box.y=700;
    else f[target].box.y=700;
    const s=await f.page.observe();
    if(target!=='checkbox')assert.equal(s.table_settings.status,'unobserved',target);
    else {
      assert.equal(s.table_settings.filter.enabled.status,'unobserved');
      const checkbox=s.ui.elements.find(e=>e.tid===f.base+'chkEnableFilter;DisplayEl');
      assert.equal(checkbox.interaction.state,'outside_viewport');
      const result=await f.page.act({verb:'set_checked',ref:checkbox.ref,checked:false},s);
      assert.equal(result.status,'NOT_APPLIED');
      assert.deepEqual(f.page.events,[]);
    }
  }
});

test('Table read preparation disables filtering and applies through clipped dialog frames',async()=>{
  const {prepareTableRead}=await import('../lib/node-output-procedure.mjs');
  for(const overflow of [1,40]) {
    const f=candidateTableFixture('filter'),table={table_tid:f.viewKey,view_guid:'view',port_guid:'port'};
    f.page.waitForTimeout=async ms=>{f.page.clock.advance(ms);};
    f.page.context.innerWidth=1280;f.page.context.innerHeight=665;
    f.page.viewportSize=()=>({width:1280,height:665});
    f.view.box={x:10,y:50,width:1260,height:615+overflow};
    f.modal.box={x:100,y:150,width:1000,height:515+overflow};
    const apply=f.page.add('button',f.viewKey+';ModalWindow_BrowseFilter;btnApply','Применить',
      {x:900,y:630,width:100,height:24},f.modal);
    const checkbox=f.modal.querySelector('[data-tid$=";DisplayEl"]'),click=f.page.mouse.click;
    f.page.mouse.click=async(...args)=>{
      await click(...args);
      if(f.page.document.activeElement===checkbox)checkbox.parentElement.attrs.class='';
      if(f.page.document.activeElement===apply)f.modal.remove();
    };
    let opened=false;
    const channel={observe:async options=>{
      const s=opened?await f.page.observe():{ui:{elements:[
        ...['nulls','data_types'].map(kind=>({view_toggle:{kind,pressed:true}})),
        {tid:f.viewKey+';btnDataGridFilter'}]}};
      if(opened&&!f.modal.isConnected)s.node_outputs={tables:[{...table,active:true}]};
      assert.equal(options.ready(s),true,options.condition);return s;
    },perform:async options=>{
      const s=options.initialObservation;
      assert.equal(options.ready(s),true,options.condition);
      const result=await f.page.act(options.resolve(s),s);
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    }};
    const proof=await prepareTableRead(channel,table,{openFilter:async()=>{opened=true;}});
    assert.equal(proof.filter_enabled,false);assert.equal(proof.settings_applied,true);
    assert.equal(f.modal.isConnected,false);assert.deepEqual(f.page.events,['click','click']);
  }
});

test('grouping cells are native issued controls only after exact grid row and section binding',async()=>{
  for(const mode of ['valid','duplicate','foreign_grid','wrong_section','hidden','disabled','covered']) {
    const {page,records,base,wizard}=groupingFixture();
    for(const record of records) {record.cell.box={...record.cell.box,width:450};record.icon.box={...record.icon.box,width:450};record.tr.children[1].box={...record.tr.children[1].box,x:490,width:20};}
    if(mode==='duplicate')page.add('td',base+'colUsedFields_Revenue','Revenue',records[2].cell.box,wizard);
    if(mode==='foreign_grid')records[2].row.attrs['data-boundview']='foreign';
    if(mode==='wrong_section')records[1].groupHeader.ownText='Группа';
    if(mode==='hidden')records[2].cell.style.display='none';
    if(mode==='disabled')records[2].cell.attrs['aria-disabled']='true';
    if(mode==='covered')page.add('div','cover','',records[2].cell.box);
    const snapshot=await page.observe();
    const fields=snapshot.ui.elements.filter(e=>e.grouping_field);
    if(['duplicate','foreign_grid','wrong_section','hidden'].includes(mode)){assert.equal(fields.length,0,mode);continue;}
    assert.equal(fields.length,4,mode);
    const revenue=fields.find(e=>e.grouping_field.field_key==='Revenue');
    assert.equal(revenue.ref,snapshot.wizard.grouping.measures[1].cell_ref);
    assert.equal(revenue.grouping_field.grid_ref,snapshot.wizard.grouping.grid_ref);
    assert.deepEqual(revenue.allowed_actions,mode==='valid'?['click','double_click','press']:[],mode);
    assert.equal(revenue.grouping_field.role,'measure');
  }
});



test('Table portal modal root gets exact global view owner without expanding scope',async()=>{
  for(const kind of ['format','filter']) {
    const f=candidateTableFixture(kind);
    f.modal.remove();f.page.document.body.append(f.modal);
    const initial=await f.page.observe();
    const modalRef=initial.ui.dialogs.find(d=>d.identity.anchor_tid===f.modal.getAttribute('data-tid')).ref;
    const observed=(await f.page.execute({mode:'observe',root_ref:modalRef})).output;
    assert.equal(observed.table_settings.status,'observed',kind);
    assert.equal(observed.table_settings.view_key,f.viewKey);
    assert.equal(kind==='format'?observed.table_settings.format.fieldlist_complete:observed.table_settings.filter.predicates_complete,true,kind);
    assert.equal(observed.table_settings.settings_applied,false);
    assert.equal(observed.table_settings.result_complete,false);
    const viewRef=initial.table_settings.view_ref;
    const scoped=(await f.page.execute({mode:'observe',root_ref:viewRef})).output;
    assert.equal(scoped.table_settings.status,'unobserved','portal body is outside requested view subtree');
    assert.equal(scoped.ui.table_cells.length,0,'global owner guard cannot read external modal body');
  }
});

test('Table portal global owner rejects foreign duplicate hidden and descendant impostors',async()=>{
  for(const mode of ['foreign','duplicate','hidden','impostor']) {
    const f=candidateTableFixture();f.modal.remove();f.page.document.body.append(f.modal);
    const initial=await f.page.observe(),ref=initial.ui.dialogs.find(d=>d.identity.anchor_tid===f.modal.getAttribute('data-tid')).ref;
    if(mode==='foreign')f.view.attrs['data-tid']='MF;TF-2;ViewsForm;BrowseView-1';
    if(mode==='duplicate')f.page.add('div',f.viewKey,'',f.view.box);
    if(mode==='hidden')f.view.style.visibility='hidden';
    if(mode==='impostor')f.view.attrs['data-tid']=f.viewKey+';child';
    const observed=(await f.page.execute({mode:'observe',root_ref:ref})).output;
    assert.equal(observed.table_settings.status,'unobserved',mode);
    assert.equal(observed.table_settings.result_complete,false,mode);
  }
});


test('Table schema remains complete when nonselected native eye is opacity zero',async()=>{
 const f=candidateTableFixture();
 const eye=f.rows[0].querySelectorAll('.bg-icon-visible')[0];eye.attrs.class+=' bg-hidable-gridicon';eye.style.opacity='0';
 const raw=await f.page.execute({mode:'observe'}),format=raw.output.table_settings.format;
 assert.equal(format.fieldlist_complete,true);assert.equal(format.visibility_complete,false);
 assert.equal(format.fields[0].name_key,'Region');assert.equal(format.fields[0].source_index,0);assert.equal(format.fields[0].type,'string');
 assert.equal(format.fields[0].visible,null);assert.equal(format.fields[0].visibility_status,'unobserved');
 assert.ok(format.fields[0].visibility_cell_ref);assert.equal(format.fields[0].visibility_icon_ref,undefined);
 assert.equal(format.fields[1].visible,true);assert.equal(format.fields[1].visibility_status,'observed');assert.ok(format.fields[1].visibility_icon_ref);
 assert.equal(format.selected_numeric.name_key,'Amount');assert.equal(format.selected_numeric.format_string.value,'0.00');
 assert.deepEqual(createObservationPages().retain(raw).output.table_settings,raw.output.table_settings);
 assert.equal(raw.output.table_settings.result_complete,false);assert.equal(raw.output.table_settings.settings_applied,false);
});

test('Table malformed missing duplicate or hidden eye never establishes visibility completeness',async()=>{
 for(const mode of ['missing','duplicate','both','hidden','parent_hidden','unknown','clipped_eye','painted_invisible']) {
  const f=candidateTableFixture(),eye=f.rows[0].querySelectorAll('.bg-icon-visible')[0],cell=eye.parentElement;
  if(mode==='missing')eye.remove();
  if(mode==='duplicate'){const extra=f.page.add('img',null,'',eye.box,cell);extra.attrs.class='bg-icon-visible';}
  if(mode==='both')eye.attrs.class+=' bg-icon-invisible';
  if(mode==='hidden')eye.style.visibility='hidden';
  if(mode==='parent_hidden')cell.style.opacity='0';
  if(mode==='unknown')eye.attrs.class='unknown-eye';
  if(mode==='clipped_eye')eye.box.x=1500;
  if(mode==='painted_invisible')eye.attrs.class='bg-icon-invisible';
  const format=(await f.page.observe()).table_settings.format;
  if(mode==='parent_hidden'){assert.equal(format.fieldlist_complete,false);assert.equal(format.visibility_complete,false);continue;}
  assert.equal(format.fieldlist_complete,true,mode);
  assert.equal(format.visibility_complete,mode==='painted_invisible',mode);
  assert.equal(format.fields[0].visible,mode==='painted_invisible'?false:null,mode);
  assert.equal(format.fields[0].visibility_status,mode==='painted_invisible'?'observed':'unobserved',mode);
 }
});

test('Files discovery leads with the actual listing and issues folder controls only after its scoped read',async()=>{
 const page=new Page(),prefix='MF;TF-1;FileStorageForm;';
 const tree=page.add('div',prefix+'MapTreeForm;tree');
 for(let i=0;i<40;i++)page.add('table',null,'navigation '+i,undefined,tree);
 const listing=page.add('div',prefix+'pnlFileStorage;tbl');
 const row=page.add('table',null,'',undefined,listing);row.attrs.class='x-grid-item';
 const cell=page.add('td',prefix+'colName_test','test',undefined,row);
 page.add('td',prefix+'colFileType_test','Папка',undefined,row);
 const foreign=page.add('div','MF;TF-2;FileStorageForm;pnlFileStorage;tbl');
 const roots=await page.execute({mode:'observe',discover_roots:true});
 assert.equal(roots.output.ui.elements[0].tid,listing.getAttribute('data-tid'));
 assert.deepEqual(roots.output.ui.elements[0].allowed_actions,[]);
 assert.equal(roots.output.ui.elements.some(e=>e.tid===foreign.getAttribute('data-tid')),false);
 assert.equal(roots.output.ui.elements.some(e=>e.tid===cell.getAttribute('data-tid')),false);
 const read=await page.execute({mode:'observe',root_ref:roots.output.ui.elements[0].ref});
 const pager=createObservationPages(),issued=pager.retain(read);
 const folder=issued.output.ui.elements.find(e=>e.tid===cell.getAttribute('data-tid'));
 assert.equal(folder.storage_entry.kind,'folder');assert.ok(folder.allowed_actions.includes('double_click'));
 assert.doesNotThrow(()=>pager.assertIssued(issued.output.observation_id,{ref:folder.ref}));
 listing.style.display='none';
 const hidden=await page.execute({mode:'observe',discover_roots:true});
 assert.equal(hidden.output.ui.elements.some(e=>e.tid===listing.getAttribute('data-tid')),false);
});



test('Table labels are issued native controls with exact typed owner signature and restricted actions',async()=>{
 const f=candidateTableFixture();const snapshot=await f.page.observe();
 const field=snapshot.table_settings.format.fields[1],control=snapshot.ui.elements.find(e=>e.ref===field.label_ref);
 assert.ok(control);assert.deepEqual(control.allowed_actions,['click','press']);
 assert.equal(control.table_field.name_key,'Amount');assert.equal(control.table_field.type,'real');assert.equal(control.table_field.source_index,1);
 assert.equal(control.table_field.view_key,f.viewKey);assert.deepEqual(control.signature.table_field,control.table_field);
 const result=await f.page.act({verb:'click',ref:control.ref},snapshot);assert.equal(result.status,'SUCCEEDED');
 assert.equal(f.page.events.filter(e=>e==='click').length,1);
 assert.equal(result.output.table_settings.settings_applied,false);
});

test('Table label issuance fails closed for identity/schema changes and obscured cells',async()=>{
 for(const mode of ['disabled','covered','duplicate','foreign','type_change','index_change']) {
  const f=candidateTableFixture(),before=await f.page.observe();
  const field=before.table_settings.format.fields[1],label=f.rows[1].querySelectorAll('[data-tid]')[1];
  if(mode==='disabled')label.attrs['aria-disabled']='true';
  if(mode==='covered')f.page.add('div','cover','',label.box);
  if(mode==='duplicate')f.page.add('td',label.getAttribute('data-tid'),'Amount',label.box,f.modal);
  if(mode==='foreign')f.view.attrs['data-tid']='MF;TF-2;ViewsForm;BrowseView-1';
  if(mode==='type_change')label.querySelectorAll('.bg-TBGDataType-dtFloat')[0].attrs.class='bg-TBGDataType-dtInteger';
  if(mode==='index_change')f.rows[1].querySelectorAll('[data-tid]')[0].ownText='0';
  const after=await f.page.observe(),control=after.ui.elements.find(e=>e.ref===field.label_ref);
  if(['disabled','covered'].includes(mode))assert.deepEqual(control.allowed_actions,[],mode);
  if(['duplicate','foreign','index_change'].includes(mode))assert.equal(control,undefined,mode);
  const result=await f.page.act({verb:'click',ref:field.label_ref},before);
  assert.notEqual(result.status,'SUCCEEDED',mode);assert.equal(f.page.events.includes('click'),false,mode);
 }
});


test('Table parent formatting uses exact painted Ext InputEl for zero-size inline DisplayEl',async()=>{
 for(const mode of ['checked','unchecked','duplicate_input','duplicate_display','hidden_input','wrong_type','foreign_input','hidden_display']) {
  const f=candidateTableFixture(),tid=f.base+'BrowseFormatPanel;cntFormat;cnt-1;chb';
  const owner=f.modal.querySelector('[data-tid="'+tid+'"]'),display=f.modal.querySelector('[data-tid="'+tid+';DisplayEl"]');
  display.box.width=0;display.box.height=0;display.style.display='inline';
  owner.attrs.class=mode==='unchecked'?'':'x-form-cb-checked';
  const input=f.page.add('input',tid+';InputEl','',{x:600,y:250,width:18,height:18},mode==='foreign_input'?f.modal:owner);
  input.attrs.class='x-form-checkbox';input.attrs.type=mode==='wrong_type'?'checkbox':'button';input.attrs.role='checkbox';input.checked=mode==='unchecked';
  if(mode==='duplicate_input'){const duplicate=f.page.add('input',tid+';InputEl','',input.box,owner);duplicate.attrs={...input.attrs};}
  if(mode==='duplicate_display')f.page.add('span',tid+';DisplayEl','',display.box,owner);
  if(mode==='hidden_input')input.style.opacity='0';
  if(mode==='hidden_display')display.style.visibility='hidden';
  const formatting=(await f.page.observe()).table_settings.format.selected_numeric.formatting;
  if(['checked','unchecked'].includes(mode)){assert.equal(formatting.status,'observed',mode);assert.equal(formatting.value,mode==='checked',mode);assert.ok(formatting.input_ref);assert.equal(formatting.display_ref,undefined);assert.equal(formatting.state_source,'loginom_ext');}
  else assert.equal(formatting.status,'unobserved',mode);
 }
});


// Private candidate fixture reconstructed from the root-owned live DOM probe.
async function inputMappingLiveFixture(duplicateLabels=false,clock) {
  const {mappingLiveLayout}=await import('./mapping-layout.fixture.mjs');
  const live=structuredClone(mappingLiveLayout),page=new Page({clock});
  if(duplicateLabels){const {duplicateTypeIcons}=await import('./mapping-duplicate-icons.fixture.mjs');
    for(const side of ['source','target'])for(const grid of live[side])for(const container of grid.children)for(const table of container.children)for(const row of table.rows)for(const cell of row.cells){
      const observed=duplicateTypeIcons.find(x=>x.tid===cell.tid);if(observed){cell.text=observed.label;cell.observedIcon=observed.icons[0];}
    }}
  page.context.innerWidth=1440;page.context.innerHeight=1000;
  page.tab.attrs['data-tid']='MF;cntMain;cntWorkspace;Workspace;t.br;tb-5';
  page.viewportSize=()=>({width:1440,height:1000});
  const nodes=new Map();
  const add=(n,parent,text='')=>{
    const e=page.add(n.tag.toLowerCase(),n.tid,text,n.rect,parent);e.style={...n.style};
    e.attrs.class=n.classes??'';if(n.id)e.attrs.id=n.id;
    if(n.tid)nodes.set(n.tid,e);
    const v=n.scroll??{};Object.assign(e,{scrollLeft:v.left,scrollTop:v.top,scrollWidth:v.width,scrollHeight:v.height,clientWidth:v.clientWidth,clientHeight:v.clientHeight});
    return e;
  };
  const owner=add(live.owner,page.document.body),base=live.owner.tid+';TuneDataSourceMappingWizard;';
  page.add('button',base+'btnAddMappingColumn','Добавить',{x:800,y:240,width:20,height:20},owner);
  for(const c of live.controls.filter(c=>['rbLinks','rbTable','SourceFilter','TargetFilter'].includes(c.name)))for(const n of c.matches){
    const control=add(n,owner);for(const p of n.parts.filter(p=>p.tid!==n.tid)){
      const e=add(p,control);if(p.value!==null)e.value=p.value;if(p.disabled!==null)e.disabled=p.disabled;
    }
  }
  for(const side of ['source','target'])for(const g of live[side]){
    const grid=add(g,owner);
    for(const c of g.children){const container=add(c,grid);
      for(const r of c.children){const table=add(r,container);table.attrs['data-recordindex']=r.recordindex;table.attrs['data-boundview']=r.boundview;
        for(const tr of r.rows){const row=add(tr,table);
          for(const c of tr.cells){const cell=add(c,row,c.text);const icon=/bg-TBGDataType-dt\w+/.exec(c.html)?.[0];
            if(icon){const e=page.add('div',null,'',c.observedIcon?.rect??{x:c.rect.x,y:c.rect.y,width:16,height:16},cell);e.attrs.class=icon;if(c.observedIcon)e.style={display:c.observedIcon.display,visibility:c.observedIcon.visibility,opacity:c.observedIcon.opacity};}
          }
        }
      }
    }
  }
  const pathNodes=[];
  for(const d of live.draws){const draw=add(d,owner);for(const s of d.svgs){const svg=add(s,draw);for(const p of s.paths){
    const path=add(p,svg);path.attrs.d=p.d;path.getScreenCTM=()=>p.screenCTM;pathNodes.push(path);
  }}}
  return {page,owner,base,nodes,pathNodes};
}

test('private input mapping full capability reads live permutation with opaque references only',async()=>{
  const {page,owner,base}=await inputMappingLiveFixture();
  const r=await page.observe();assert.equal(r.wizard.stage,'input_mapping');
  const m=r.wizard.input_mapping;assert.equal(m.status,'rendered_mapping_links',JSON.stringify(m));
  assert.deepEqual(m.links.map(x=>[x.source_key,x.target_key]),[['Quantity','Quantity'],['UnitPrice','UnitPrice'],['Id','Id'],['Region','Region'],['Comment','Comment']]);
  assert.ok(m.links.every(x=>x.path_ref&&x.source_ref&&x.target_ref&&!x.path_index&&!x.source_cell_tid));
  assert.ok(m.source_rows.every(x=>x.cell_ref&&!x.cell_tid&&!x.rect));
  assert.equal(m.source_identity_verified,false);assert.equal(m.settings_applied,false);assert.equal(m.complete,false);
  const roots=await page.execute({mode:'observe',discover_roots:true});
  assert.equal(roots.output.wizard.input_mapping.status,'unobserved');
  const root=roots.output.ui.elements.find(e=>e.tid===base.replace(/TuneDataSourceMappingWizard;$/,'').slice(0,-1));
  assert.ok(root);const scoped=await page.execute({mode:'observe',root_ref:root.ref});
  assert.equal(scoped.output.wizard.input_mapping.status,'rendered_mapping_links');assert.deepEqual(page.events,[]);
});

test('private input mapping rejects stale context, partial roots and malformed live structures',async()=>{
  for(const mode of ['foreign_tab','filtered','bad_matrix','missing_row','duplicate_path','same_label','narrow_root','sensitive','hidden_svg','too_many_paths']){
    const f=await inputMappingLiveFixture(),{page,nodes,base,pathNodes}=f;
    if(mode==='foreign_tab')page.tab.attrs['data-tid']='MF;cntMain;cntWorkspace;Workspace;t.br;tb-3';
    if(mode==='filtered')nodes.get(base+'SourceFilter').querySelectorAll('input')[0].value='Id';
    if(mode==='bad_matrix')pathNodes[0].getScreenCTM=()=>({a:1,b:0,c:0,d:1,e:695,f:209});
    if(mode==='hidden_svg')pathNodes[0].parentElement.style.opacity='0';
    if(mode==='too_many_paths')for(let i=0;i<25;i++){const p=pathNodes[0],copy=page.add('path',null,'',p.box,p.parentElement);copy.attrs.d=p.attrs.d;copy.style={...p.style};copy.getScreenCTM=p.getScreenCTM;}
    if(mode==='missing_row')nodes.get(base+'colSourceName_Quantity').closest('table').remove();
    if(mode==='duplicate_path'){const p=pathNodes[0],copy=page.add('path',null,'',p.box,p.parentElement);copy.attrs.d=p.attrs.d;copy.style={...p.style};copy.getScreenCTM=p.getScreenCTM;}
    if(mode==='same_label')for(const [tid,n] of nodes)if(/colSourceName_|colDisplayName_/.test(tid))n.ownText='Same';
    if(mode==='sensitive')nodes.get(base+'SourceFilter').querySelectorAll('input')[0].attrs.type='password';
    let r=await page.observe();
    if(mode==='foreign_tab'){assert.notEqual(r.wizard.status,'observed');continue;}
    if(mode==='same_label'){assert.equal(r.wizard.input_mapping.status,'rendered_mapping_links');continue;}
    if(mode==='narrow_root'){
      const ref=r.wizard.input_mapping.source_rows[0].cell_ref;
      r=(await page.execute({mode:'observe',root_ref:ref})).output;
    }
    assert.equal(r.wizard.input_mapping.status,'unobserved',mode);
  }
});

test('root observed Region and Comment duplicate display labels preserve distinct rendered links',async()=>{
  // Root changed only these labels in the upstream output and reopened the
  // Calculator input mapper. Exact keys and both side labels were read back in
  // duplicate-labels-mapping-native.txt; geometry uses the preceding live probe.
  const {page,nodes,base}=await inputMappingLiveFixture(true);
  const result=await page.observe(),m=result.wizard.input_mapping;
  assert.equal(m.status,'rendered_mapping_links');
  for(const rows of [m.source_rows,m.target_rows]){
    assert.deepEqual(rows.filter(r=>r.label==='Общая метка').map(r=>r.key),['Region','Comment']);
  }
  const region=m.links.find(x=>x.source_key==='Region'),comment=m.links.find(x=>x.source_key==='Comment');
  assert.equal(region.target_key,'Region');assert.equal(comment.target_key,'Comment');
  assert.notEqual(region.source_ref,comment.source_ref);assert.notEqual(region.target_ref,comment.target_ref);
  assert.equal(m.source_identity_verified,false);assert.equal(m.settings_applied,false);
  assert.ok([...m.source_rows,...m.target_rows].every(r=>r.type_verified===true));
  const icon=nodes.get(base+'colSourceName_Region').children[0];icon.box={...icon.box,x:700};
  assert.equal((await page.observe()).wizard.input_mapping.source_rows.find(r=>r.key==='Region').type_verified,false);
  // Equal labels cannot compensate for loss of one independently identified row.
  nodes.get(base+'colSourceName_Comment').attrs['data-tid']=base+'colSourceName_Region';
  assert.equal((await page.observe()).wizard.input_mapping.status,'unobserved');
});

async function inputPortContextFixture(mode='valid') {
  const {inputPortBreadcrumbs}=await import('./input-port-breadcrumbs.fixture.mjs');
  const page=new Page();page.context.innerWidth=1440;page.context.innerHeight=1000;
  page.tab.attrs['data-tid']='MF;cntMain;cntWorkspace;Workspace;t.br;tb-5';
  const base='MF;TF-5;',wizard=page.add('div',base+'WizrdMCF','',{x:48,y:71,width:1392,height:929});
  const marker=page.add('button',base+'WizrdMCF;'+(mode==='wrong_wizard'?'TuneDataSourceInputPortWizard':'TuneDataSourceMappingWizard')+';btnAddMappingColumn','',undefined,wizard);
  const panel=page.add('div',base+'NavigationBar;NavigationPanel','',{x:48,y:35,width:1392,height:36});
  const crumbs=inputPortBreadcrumbs.map((n,index)=>{
    const crumb=page.add('a',n.tid,n.label,n.rect,panel);
    const icon={4:'maptree-icon-workflow',5:'bg-vendor-icon-calcdata',8:'maptree-icon-wizard'}[index];
    if(icon)page.add('span',null,'',{x:n.rect.x+1,y:n.rect.y+1,width:16,height:16},crumb).attrs.class=icon;
    return crumb;
  });
  if(mode==='hidden')crumbs[7].style.visibility='hidden';
  if(mode==='duplicate')page.add('a',crumbs[7].attrs['data-tid'],crumbs[7].ownText,crumbs[7].box,panel);
  if(mode==='duplicate_panel')page.add('div',base+'NavigationBar;NavigationPanel','',panel.box);
  if(mode==='foreign')crumbs[7].attrs['data-tid']=crumbs[7].attrs['data-tid'].replace('TF-5','TF-3');
  if(mode==='wrong_folder')crumbs[6].ownText='Выходные порты';
  if(mode==='caption_number')crumbs[7].ownText='Входной источник данных 2';
  if(mode==='broken_chain')crumbs[3].attrs['data-tid']+='>Skipped';
  if(mode==='clipped')crumbs[8].box={...crumbs[8].box,x:1400};
  if(mode==='missing_icon')crumbs[4].children[0].remove();
  if(mode==='hidden_icon')crumbs[4].children[0].style.visibility='hidden';
  if(mode==='foreign_tab')page.tab.attrs['data-tid']='MF;cntMain;cntWorkspace;Workspace;t.br;tb-2';
  if(mode==='bounded')for(let i=0;i<33;i++)page.add('a',base+'cnrNaviMode;b.s_Extra'+i,'Extra',crumbs[0].box,panel);
  return {page,wizard,marker,panel,crumbs};
}

test('input port context observes exact node path and display caption without port identity claims',async()=>{
  const {page}=await inputPortContextFixture();const full=await page.observe(),c=full.wizard.input_port_context;
  assert.equal(c.status,'observed');assert.equal(c.node.label,'Revenue');assert.equal(c.direction,'input');
  assert.equal(c.port_display_label,'Входной источник данных');assert.equal(c.port_key,null);assert.equal(c.port_index,null);
  assert.equal(c.source_identity_verified,false);assert.equal(c.opening_verified,false);
  assert.equal(c.node_path.length,6);assert.equal(c.port_path.length,8);assert.equal(c.path.length,9);
  const narrow=await page.execute({mode:'observe',root_ref:full.wizard.root_ref});
  assert.deepEqual(narrow.output.wizard.input_port_context,c);assert.deepEqual(page.events,[]);
});

test('input port overflow caption requires native binding and the exact hidden caption',async()=>{
 for(const mode of ['bound','unbound','wrong_caption','missing_icon','port_bound','port_unbound','port_wrong_caption']) {
  const {page,crumbs}=await inputPortContextFixture();crumbs[8].style.display='none';
  if(mode.startsWith('port_'))crumbs[7].style.display='none';
  if(mode==='port_wrong_caption')crumbs[7].ownText='Other';
  if(mode==='wrong_caption')crumbs[8].ownText='Other';
  if(mode==='missing_icon')crumbs[8].children[0].remove();
  if(!mode.endsWith('unbound'))page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,...(mode==='late_loading_long'?{settlement_timeout_ms:120000}:{}),prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-5',navigation_path:[]}},...options},
   async()=>({verified:true,surface:'wizard',node_id:'node',input_port:{direction:'input',port:0}})));
  const full=await page.observe(),narrow=await page.execute({mode:'observe',root_ref:full.wizard.root_ref});
  assert.deepEqual(narrow.output.wizard.input_port_context,full.wizard.input_port_context);
  assert.equal(full.wizard.input_port_context.status==='observed',['bound','port_bound'].includes(mode),mode);
 }
});

async function joinInputPortOverflowFixture(mode='valid',port=1,vendor='join') {
  const caption=vendor==='ungroup'?(port===0?'Разгруппируемые данные':'Данные для расчета долей'):['group','sorting','crosstable','calculator','reform','filter','javascript','clustering','linregression','partition','sampling','smoothing','binning','duplicates','date_time','python','autocorrelation'].includes(vendor)?'Входной источник данных':port===0?'Главная таблица':(vendor==='union'||vendor==='enrich'&&port>1)?'Присоединяемая таблица '+(mode==='union_wrong_number'?port-1:port):'Присоединяемая таблица';
  const {page,panel,crumbs}=await inputPortContextFixture();
  // Loginom 7.4.2 native diagnostic: 1280x800, input1 and Настройка hidden
  // by breadcrumb overflow; node/input/wizard icons remain in the same DOM.
  page.context.innerWidth=1280;page.context.innerHeight=800;
  panel.box={x:182,y:35,width:1054,height:36};
  const rects=[[182,47],[229,94.875],[324,118.859375],[443,101.984375],[545,110.03125],[656,251.734375],[908,142.53125]];
  for(const [i,c] of crumbs.entries()) {
    c.attrs['data-tid']=c.attrs['data-tid'].replaceAll('Root_diagnostic_20260906_1753','JoinDiagnostic')
      .replaceAll('Revenue','Общая_выручка_к_каждому_товару').replaceAll('Входной_источник_данных',caption.replaceAll(' ','_'));
    c.ownText=i===2?'JoinDiagnostic':i===5?'Общая выручка к каждому товару':i===7?' '+caption:c.ownText;
    c.box=i<7?{x:rects[i][0],y:41,width:rects[i][1],height:24}:{x:0,y:0,width:0,height:0};
    if(i>=7)c.style.display='none';
    for(const icon of c.children)icon.box={x:c.box.x+1,y:c.box.y+1,width:16,height:16};
  }
  const nodeIcon={ungroup:'bg-vendor-icon-ungroupdata',clustering:'bg-vendor-icon-clusterization',linregression:'bg-vendor-icon-linregression',javascript:'bg-vendor-icon-javascript',calculator:'bg-vendor-icon-calcdata',crosstable:'bg-vendor-icon-crosstab',sorting:'bg-vendor-icon-sorting',enrich:'bg-vendor-icon-enrichdata',union:'bg-vendor-icon-uniondata',group:'bg-vendor-icon-groupdata',join:'bg-vendor-icon-joindata',reform:'bg-vendor-icon-reformcolumns',filter:'bg-vendor-icon-filterdata',partition:'bg-vendor-icon-partition',sampling:'bg-vendor-icon-sampling',
    // D20b: palette icons of node-contracts.mjs for single-input types outside the former overflow allowlist.
    smoothing:'bg-vendor-icon-smoothing',binning:'bg-vendor-icon-binning',duplicates:'bg-vendor-icon-duplicates',date_time:'bg-vendor-icon-datereform',python:'bg-vendor-icon-python',autocorrelation:'bg-vendor-icon-autocorrelation'}[vendor];
  crumbs[5].children[0].attrs.class=nodeIcon;
  page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[7]).attrs.class='bg-vendor-icon-tunedatasourcesocketdef';
  if(mode==='wrong_icon')crumbs[5].children[0].attrs.class=vendor==='calculator'?'bg-vendor-icon-groupdata':'bg-vendor-icon-calcdata';
  if(mode==='wrong_caption')for(const c of crumbs.slice(7)) {
    c.attrs['data-tid']=c.attrs['data-tid'].replace(caption.replaceAll(' ','_'),caption.replaceAll(' ','_')+'_2');
    if(c===crumbs[7])c.ownText=caption+' 2';
  }
  if(mode==='foreign_path')crumbs[7].attrs['data-tid']=crumbs[7].attrs['data-tid'].replace('TF-5','TF-3');
  if(mode==='hidden_ancestor')panel.style.display='none';
  if(mode==='missing_wizard_icon')crumbs[8].children[0].remove();
  const binding={verified:true,surface:'wizard',document_id:'doc',workflow_id:'flow',node_id:'node',
    input_port:{direction:'input',port:mode==='wrong_port'?1-port:mode==='unknown_port'?2:port,native_index:mode==='wrong_native_index'?1-port:port,port_guid:'input-'+port,opening_operation_id:'join-open-'+port,node_icon_class:nodeIcon}};
  if(mode==='missing_native_icon')delete binding.input_port.node_icon_class;
  if(mode==='missing_guid')delete binding.input_port.port_guid;
  if(mode==='missing_opening')delete binding.input_port.opening_operation_id;
  if(mode==='wrong_native_icon')binding.input_port.node_icon_class='bg-vendor-icon-unknown';
  if(mode.startsWith('d52_')||vendor==='javascript')binding.navigation_node={tid:crumbs[5].attrs['data-tid'],label:crumbs[5].textContent.trim()};
  if(mode==='d52_foreign_node')binding.node_id='foreign';
  if(mode==='d52_foreign_path')binding.navigation_node.tid+='-foreign';
  if(mode==='d52_foreign_label')binding.navigation_node.label+=' foreign';
  if(mode==='d52_no_navigation')delete binding.navigation_node;
  if(mode==='d52_no_opening')delete binding.input_port.opening_operation_id;
  if(mode==='d52_no_guid')delete binding.input_port.port_guid;
  if(mode==='d52_other_port')binding.input_port.port=1;
  if(mode==='d52_other_index')binding.input_port.native_index=1;
  let reads=0;
  if(mode!=='unbound')page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
    {expected_build:build,expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-5',navigation_path:[]}},...options},async()=>{
      const next=structuredClone(binding);reads++;
      if(mode==='unverified_owner')return {verified:false,reason:'node'};
      if(mode==='missing_native_port')delete next.input_port;
      if(reads>1&&mode.startsWith('changed_')) {
        const key=mode.slice(8);
        if(key in next.input_port)next.input_port[key]=key==='native_index'?1-port:'foreign';
        else next[key]='foreign';
      }
      return next;
    }));
  return {page,binding};
}

test('JavaScript input0 overflow preserves the owned typed close confirmation',async()=>{
 for(const mode of ['valid','wrong_folder','wrong_folder_icon','wrong_caption','wrong_port','wrong_native_index','wrong_icon','missing_native_icon','wrong_native_icon','missing_native_port','unverified_owner','unbound','foreign_path','hidden_ancestor']) {
  const {page}=await joinInputPortOverflowFixture(mode,0,'javascript');
  const crumbs=page.document.querySelectorAll('[data-tid^="MF;TF-5;cnrNaviMode;b.s_"]');
  crumbs[6].style.display='none';crumbs[6].box={x:0,y:0,width:0,height:0};
  page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[6]).attrs.class='maptree-icon-modelinputports';
  if(mode==='wrong_folder')crumbs[6].ownText='Выходные порты';
  if(mode==='wrong_folder_icon')crumbs[6].children.at(-1).attrs.class='maptree-icon-modeloutputports';
  const dialog=page.add('div',null,'',{x:400,y:200,width:400,height:150});dialog.attrs.class='x-window';
  page.add('h1',null,'Подтвердить',undefined,dialog).attrs.role='heading';
  page.add('span',null,'Вы действительно хотите закрыть мастер настройки?',undefined,dialog);
  page.add('button','msgbox;tlb;yes','Да',{x:600,y:300,width:50,height:30},dialog);
  page.add('button','msgbox;tlb;no','Нет',{x:670,y:300,width:50,height:30},dialog);
  const close=await page.execute({mode:'observe'}),snapshot=close.output;
  const yes=snapshot.ui?.elements?.find(e=>e.tid==='msgbox;tlb;yes');
  const accepted=mode==='valid';
  assert.equal(yes?.allowed_actions.includes('confirm_wizard_close')===true,accepted,mode);
  if(accepted)assert.doesNotThrow(()=>validateUiAction({verb:'confirm_wizard_close',ref:yes.ref},snapshot));
  else if(yes)assert.throws(()=>validateUiAction({verb:'confirm_wizard_close',ref:yes.ref},snapshot),/UI reference/);
  assert.deepEqual(page.events,[]);
 }
});

test('D47b owned JS input0 keeps context when the node caption itself overflows',async()=>{
 for(const mode of ['valid','wrong_port','wrong_native_index','missing_native_icon','wrong_native_icon','missing_native_port','unverified_owner','unbound','foreign_path','hidden_ancestor','missing_guid','missing_opening','hidden_visibility','hidden_attribute','zero_opacity','duplicate_icon','secret_node']) {
  const {page}=await joinInputPortOverflowFixture(mode,0,'javascript');
  const wizard=page.document.querySelectorAll('[data-tid="MF;TF-5;WizrdMCF"]')[0];
  page.add('div','MF;TF-5;WizrdMCF;TuneDataSourceMappingWizard;rbTable','',undefined,wizard).attrs.class='x-form-cb-checked';
  page.add('div','MF;TF-5;WizrdMCF;TuneDataSourceMappingWizard;rbLinks','',undefined,wizard);
  const crumbs=page.document.querySelectorAll('[data-tid^="MF;TF-5;cnrNaviMode;b.s_"]');
  for(const i of [5,6]){crumbs[i].style.display='none';crumbs[i].box={x:0,y:0,width:0,height:0};for(const icon of crumbs[i].children)icon.box={x:0,y:0,width:0,height:0};}
  page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[6]).attrs.class='maptree-icon-modelinputports';
  if(mode==='hidden_visibility')crumbs[5].style.visibility='hidden';
  if(mode==='hidden_attribute')crumbs[5].attrs.hidden='';
  if(mode==='zero_opacity')crumbs[5].style.opacity='0';
  if(mode==='duplicate_icon')page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[5]).attrs.class='bg-vendor-icon-javascript';
  if(mode==='secret_node')crumbs[5].attrs['aria-label']='password';
  const observed=await page.execute({mode:'observe'});
  if(observed.status!=='SUCCEEDED'){assert.equal(mode==='valid',false,mode);continue;}
  const full=observed.output;
  assert.equal(full.wizard.input_port_context?.status==='observed',mode==='valid',mode);
  if(mode==='valid'){
   const narrow=await page.execute({mode:'observe',root_ref:full.wizard.root_ref});
   assert.deepEqual(narrow.output.wizard.input_port_context,full.wizard.input_port_context);
   assert.equal(full.ui.elements.some(e=>e.tid===crumbs[5].attrs['data-tid']&&e.allowed_actions.length>0),false);
  }
  assert.deepEqual(page.events,[]);
 }
});

test('D44 Join input0/input1 keep typed close when the input folder also overflows',async()=>{
 for(const port of [0,1])for(const mode of ['valid','wrong_folder','wrong_folder_icon','wrong_caption','wrong_port','wrong_native_index','wrong_icon','missing_native_icon','wrong_native_icon','missing_native_port','unverified_owner','unbound','foreign_path','hidden_ancestor']) {
  const {page}=await joinInputPortOverflowFixture(mode,port);
  const crumbs=page.document.querySelectorAll('[data-tid^="MF;TF-5;cnrNaviMode;b.s_"]');
  crumbs[6].style.display='none';crumbs[6].box={x:0,y:0,width:0,height:0};
  page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[6]).attrs.class='maptree-icon-modelinputports';
  if(mode==='wrong_folder')crumbs[6].ownText='Выходные порты';
  if(mode==='wrong_folder_icon')crumbs[6].children.at(-1).attrs.class='maptree-icon-modeloutputports';
  const dialog=page.add('div',null,'',{x:400,y:200,width:400,height:150});dialog.attrs.class='x-window';
  page.add('h1',null,'Подтвердить',undefined,dialog).attrs.role='heading';
  page.add('span',null,'Вы действительно хотите закрыть мастер настройки?',undefined,dialog);
  page.add('button','msgbox;tlb;yes','Да',{x:600,y:300,width:50,height:30},dialog);
  page.add('button','msgbox;tlb;no','Нет',{x:670,y:300,width:50,height:30},dialog);
  const result=await page.execute({mode:'observe'}),snapshot=result.output;
  const yes=snapshot?.ui?.elements?.find(e=>e.tid==='msgbox;tlb;yes');
  assert.equal(yes?.allowed_actions.includes('confirm_wizard_close')===true,mode==='valid',port+':'+mode);
  if(mode==='valid')assert.doesNotThrow(()=>validateUiAction({verb:'confirm_wizard_close',ref:yes.ref},snapshot));
  else if(yes)assert.throws(()=>validateUiAction({verb:'confirm_wizard_close',ref:yes.ref},snapshot),/UI reference/);
  assert.deepEqual(page.events,[]);
 }
});

test('owned Join input observes its actual hidden joined-table breadcrumb',async()=>{
  const {page}=await joinInputPortOverflowFixture();
  const full=await page.observe(),narrow=await page.execute({mode:'observe',root_ref:full.wizard.root_ref});
  assert.equal(full.wizard.input_port_context.status,'observed');
  assert.equal(full.wizard.input_port_context.port_display_label,'Присоединяемая таблица');
  assert.deepEqual(narrow.output.wizard.input_port_context,full.wizard.input_port_context);
  assert.equal(full.wizard.input_port_context.opening_verified,false);
  assert.deepEqual(page.events,[]);
});

test('owned Union input observes its numbered hidden appended-table breadcrumb',async()=>{
  // Loginom 7.4.2 live: a long Union label pushes 'Присоединяемая таблица 2' and
  // 'Настройка' into the breadcrumb overflow while input2 is bound natively.
  const {page}=await joinInputPortOverflowFixture('valid',2,'union');
  const full=await page.observe(),narrow=await page.execute({mode:'observe',root_ref:full.wizard.root_ref});
  assert.equal(full.wizard.input_port_context.status,'observed');
  assert.equal(full.wizard.input_port_context.port_display_label,'Присоединяемая таблица 2');
  assert.deepEqual(narrow.output.wizard.input_port_context,full.wizard.input_port_context);
});

test('owned Enrich input observes its numbered hidden appended-table breadcrumb',async()=>{
  // Loginom 7.4.2 live: a long Enrich label pushes 'Присоединяемая таблица 2' and
  // 'Настройка' into the breadcrumb overflow while input2 is bound natively.
  const {page}=await joinInputPortOverflowFixture('valid',2,'enrich');
  const full=await page.observe(),narrow=await page.execute({mode:'observe',root_ref:full.wizard.root_ref});
  assert.equal(full.wizard.input_port_context.status,'observed');
  assert.equal(full.wizard.input_port_context.port_display_label,'Присоединяемая таблица 2');
  assert.deepEqual(narrow.output.wizard.input_port_context,full.wizard.input_port_context);
});

test('owned Union and Grouping inputs keep their exact hidden input folder and captions',async()=>{
 for(const vendor of ['union','group'])for(const port of (vendor==='union'?[0,1,2]:[0]))for(const mode of ['valid','unnumbered','wrong_folder','wrong_folder_icon','wrong_caption','wrong_port','wrong_icon','missing_native_port','unverified_owner','unbound','foreign_path','hidden_ancestor']) {
  const {page}=await joinInputPortOverflowFixture(mode,port,vendor);
  const crumbs=page.document.querySelectorAll('[data-tid^="MF;TF-5;cnrNaviMode;b.s_"]');
  const accepted=mode==='valid'||mode==='unnumbered'&&port===1;
  if(mode==='unnumbered')for(const [i,c] of crumbs.entries())if(i>=7){
   c.attrs['data-tid']=c.attrs['data-tid'].replace((port===0?'Главная таблица':'Присоединяемая таблица '+port).replaceAll(' ','_'),'Присоединяемая_таблица');
   if(i===7)c.ownText='Присоединяемая таблица';
  }
  crumbs[6].style.display='none';crumbs[6].box={x:0,y:0,width:0,height:0};
  page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[6]).attrs.class='maptree-icon-modelinputports';
  if(mode==='wrong_folder')crumbs[6].ownText='Выходные порты';
  if(mode==='wrong_folder_icon')crumbs[6].children.at(-1).attrs.class='maptree-icon-modeloutputports';
  const observed=await page.execute({mode:'observe'});
  if(observed.status!=='SUCCEEDED'){assert.equal(accepted,false);assert.deepEqual(page.events,[]);continue;}
  const full=observed.output,narrow=await page.execute({mode:'observe',root_ref:full.wizard.root_ref});
  assert.equal(full.wizard.input_port_context.status==='observed',accepted,port+':'+mode);
  assert.deepEqual(narrow.output.wizard.input_port_context,full.wizard.input_port_context);
  const dialog=page.add('div',null,'',{x:400,y:200,width:400,height:150});dialog.attrs.class='x-window';
  page.add('h1',null,'Подтвердить',undefined,dialog).attrs.role='heading';
  page.add('span',null,'Вы действительно хотите закрыть мастер настройки?',undefined,dialog);
  page.add('button','msgbox;tlb;yes','Да',{x:600,y:300,width:50,height:30},dialog);
  page.add('button','msgbox;tlb;no','Нет',{x:670,y:300,width:50,height:30},dialog);
  const close=await page.execute({mode:'observe'});
  assert.equal(close.output.ui?.elements?.some(e=>e.allowed_actions.includes('confirm_wizard_close'))===true,accepted,port+':'+mode);
  assert.deepEqual(page.events,[]);
 }
});

// D20 (Beta reconciliation): an unchanged execute of a reopened «Разбиение на множества» under a longer saved package
// path hid «Входные порты» like this; Done never offered finish_wizard and node.apply stopped AMBIGUOUS on
// «Node procedure readiness timeout: calculator done available». D20b: every single-input type is bound by the icon
// of its own natively opened node, not by a list of known types; a foreign icon (wrong_icon, wrong_native_icon) is refused.
test('tabular input0 keeps Done and close bound to the native node icon when its input folder overflows',async()=>{
 for(const vendor of ['group','sorting','crosstable','calculator','reform','filter','clustering','linregression','partition','sampling',
  'smoothing','binning','duplicates','date_time','python','autocorrelation'])for(const mode of ['valid','wrong_folder','wrong_folder_icon','wrong_caption','wrong_port','unknown_port','wrong_native_index','wrong_icon','missing_native_icon','wrong_native_icon','missing_native_port','unverified_owner','unbound','foreign_path','hidden_ancestor']) {
  const {page}=await joinInputPortOverflowFixture(mode,0,vendor);
  const crumbs=page.document.querySelectorAll('[data-tid^="MF;TF-5;cnrNaviMode;b.s_"]');
  crumbs[6].style.display='none';crumbs[6].box={x:0,y:0,width:0,height:0};
  page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[6]).attrs.class='maptree-icon-modelinputports';
  if(mode==='wrong_folder')crumbs[6].ownText='Выходные порты';
  if(mode==='wrong_folder_icon')crumbs[6].children.at(-1).attrs.class='maptree-icon-modeloutputports';
  const wizard=page.document.querySelectorAll('[data-tid="MF;TF-5;WizrdMCF"]')[0];
  const c=mappingCoverageFixture(page,4);page.context.innerWidth=1280;
  for(const child of [...c.form.children]) {
   if(child.attrs['data-tid']?.endsWith(';btnAddMappingColumn')){child.remove();continue;}
   for(const e of [child,...child.descendants()])if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid']
    .replace('MF;TF-1;','MF;TF-5;').replace('ColumnsMappingEngineOutputPortWizard','TuneDataSourceMappingWizard')
    .replace('colDefaultUsageType_','colUsageType_');
   wizard.append(child);
  }
  c.form.remove();page.add('button','MF;TF-5;WizrdMCF;btnDone','Готово',{x:1208,y:380,width:64,height:64},wizard);
  const r=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
  assert.equal(r.output.ui?.elements?.some(e=>e.tid==='MF;TF-5;WizrdMCF;btnDone'&&e.allowed_actions.includes('finish_wizard'))===true,mode==='valid',vendor+':'+mode);
  if(r.status!=='SUCCEEDED')continue;
  assert.equal(r.output.wizard.input_port_context.status==='observed',mode==='valid',vendor+':'+mode);
  const dialog=page.add('div',null,'',{x:400,y:200,width:400,height:150});dialog.attrs.class='x-window';
  page.add('h1',null,'Подтвердить',undefined,dialog).attrs.role='heading';
  page.add('span',null,'Вы действительно хотите закрыть мастер настройки?',undefined,dialog);
  page.add('button','msgbox;tlb;yes','Да',{x:600,y:300,width:50,height:30},dialog);
  page.add('button','msgbox;tlb;no','Нет',{x:670,y:300,width:50,height:30},dialog);
  const close=await page.execute({mode:'observe'});
  assert.equal(close.output.ui?.elements?.some(e=>e.allowed_actions.includes('confirm_wizard_close'))===true,mode==='valid',vendor+':'+mode);
  assert.deepEqual(page.events,[]);
 }
});

test('D52b long saved path keeps input0 Done only with exact native opening and ancestor context',async()=>{
 // LAB-415 D2/execution-events.jsonl:842: Group input0 remains native-bound
 // after the long Save, but owner context and finish_wizard are absent.
 // The journal has no ancestor rectangles: exercise each early overflow slot.
 for(const hidden of [0,1,2,3,4])for(const fault of ['none','unbound','d52_no_navigation','d52_foreign_path','d52_no_guid','d52_no_opening','d52_other_port','d52_other_index','wrong_native_icon','path','label','duplicate','visibility','opacity','attribute','clipped','workflow_icon','panel','mode']) {
  const {page,binding}=await joinInputPortOverflowFixture(fault==='unbound'||fault.startsWith('d52_')?fault:'d52_valid',0,'group');
  if(fault==='wrong_native_icon')binding.input_port.node_icon_class='bg-vendor-icon-unknown';
  const crumbs=page.document.querySelectorAll('[data-tid^="MF;TF-5;cnrNaviMode;b.s_"]');
  const name='d2_d52long2_Проверка_длинного_пути_пакета_кластеризации_и_повторной_настройки_входного_порта_после_сох';
  for(const [i,c] of crumbs.entries()){
   c.attrs['data-tid']=c.attrs['data-tid'].replaceAll('JoinDiagnostic',name).replaceAll('Общая_выручка_к_каждому_товару','Число_точек_в_группе');
   if(i===2)c.ownText=name;if(i===5)c.ownText='Число точек в группе';
  }
  if(binding.navigation_node)binding.navigation_node={tid:crumbs[5].attrs['data-tid']+(fault==='d52_foreign_path'?'-foreign':''),label:crumbs[5].textContent.trim()};
  const path=crumbs.slice(0,5).map(c=>({tid:c.attrs['data-tid'],label:c.textContent.trim()}));
  for(const i of [hidden,5,6]){crumbs[i].style.display='none';crumbs[i].box={x:0,y:0,width:0,height:0};for(const icon of crumbs[i].children)icon.box={x:0,y:0,width:0,height:0};}
  page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[6]).attrs.class='maptree-icon-modelinputports';
  const wizard=page.document.querySelectorAll('[data-tid="MF;TF-5;WizrdMCF"]')[0],c=mappingCoverageFixture(page,5);page.context.innerWidth=1280;
  for(const child of [...c.form.children]){
   if(child.attrs['data-tid']?.endsWith(';btnAddMappingColumn')){child.remove();continue;}
   for(const e of [child,...child.descendants()])if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid'].replace('MF;TF-1;','MF;TF-5;').replace('ColumnsMappingEngineOutputPortWizard','TuneDataSourceMappingWizard').replace('colDefaultUsageType_','colUsageType_');
   wizard.append(child);
  }
  c.form.remove();page.add('button','MF;TF-5;WizrdMCF;btnDone','Готово',{x:1208,y:380,width:64,height:64},wizard);
  if(fault==='path')path[hidden].tid+='-foreign';
  if(fault==='label')crumbs[hidden].ownText+=' foreign';
  if(fault==='duplicate')page.add('a',crumbs[hidden].attrs['data-tid'],crumbs[hidden].ownText,crumbs[hidden].box,crumbs[hidden].parentElement);
  if(fault==='visibility')crumbs[hidden].style.visibility='hidden';
  if(fault==='opacity')crumbs[hidden].style.opacity='0';
  if(fault==='attribute')crumbs[hidden].attrs.hidden='';
  if(fault==='clipped'){crumbs[hidden].style.display='block';crumbs[hidden].box={x:1300,y:41,width:100,height:24};}
  if(fault==='workflow_icon')crumbs[4].children[0].attrs.class='maptree-icon-modelinputports';
  if(fault==='panel')crumbs[0].parentElement.style.display='none';
  if(fault==='mode')c.tableMode.attrs.class='';
  const r=await page.execute({mode:'observe',...(fault==='unbound'?{}:{prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-5',navigation_path:path}}}),output_column_page:{offset:0,limit:8}});
  const allowed=r.output?.ui?.elements?.some(e=>e.tid==='MF;TF-5;WizrdMCF;btnDone'&&e.allowed_actions.includes('finish_wizard'))===true;
  assert.equal(allowed,fault==='none',hidden+':'+fault);
  if(fault==='none'){
   assert.equal(r.output.wizard.input_port_context.status,'observed');
   assert.deepEqual(clone(r.output.wizard.input_port_context.node_path.slice(0,5).map(({tid,label})=>({tid,label}))),path);
   assert.ok(r.output.ui.elements.filter(e=>crumbs.some(c=>c.attrs['data-tid']===e.tid)&&!e.visible).every(e=>e.allowed_actions.length===0));
  }
  assert.deepEqual(page.events,[]);
 }
});

test('D52 hidden tabular node requires exact native opening and known mode',async()=>{
 for(const vendor of ['group','clustering','linregression'])for(const mode of ['d52_valid','d52_foreign_node','d52_foreign_path','d52_no_opening','d52_no_guid','d52_other_port','d52_other_index','d52_unknown_mode','d52_both_modes','d52_missing_chain']) {
  const {page}=await joinInputPortOverflowFixture(mode,0,vendor);
  const crumbs=page.document.querySelectorAll('[data-tid^="MF;TF-5;cnrNaviMode;b.s_"]');
  crumbs[6].style.display='none';crumbs[6].box={x:0,y:0,width:0,height:0};
  page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[6]).attrs.class='maptree-icon-modelinputports';
  if(mode==='wrong_folder')crumbs[6].ownText='Выходные порты';
  if(mode==='wrong_folder_icon')crumbs[6].children.at(-1).attrs.class='maptree-icon-modeloutputports';
  const wizard=page.document.querySelectorAll('[data-tid="MF;TF-5;WizrdMCF"]')[0];
  const c=mappingCoverageFixture(page,4);page.context.innerWidth=1280;
  for(const child of [...c.form.children]) {
   if(child.attrs['data-tid']?.endsWith(';btnAddMappingColumn')){child.remove();continue;}
   for(const e of [child,...child.descendants()])if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid']
    .replace('MF;TF-1;','MF;TF-5;').replace('ColumnsMappingEngineOutputPortWizard','TuneDataSourceMappingWizard')
    .replace('colDefaultUsageType_','colUsageType_');
   wizard.append(child);
  }
  c.form.remove();page.add('button','MF;TF-5;WizrdMCF;btnDone','Готово',{x:1208,y:380,width:64,height:64},wizard);
  crumbs[5].style.display='none';crumbs[5].box={x:0,y:0,width:0,height:0};
  if(mode==='d52_unknown_mode')c.tableMode.attrs.class='';
  if(mode==='d52_both_modes')c.linksMode.attrs.class='x-form-cb-checked';
  if(mode==='d52_missing_chain')crumbs[6].remove();
  const r=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
  assert.equal(r.output.ui?.elements?.some(e=>e.tid==='MF;TF-5;WizrdMCF;btnDone'&&e.allowed_actions.includes('finish_wizard'))===true,mode==='d52_valid',mode);
  if(r.status!=='SUCCEEDED')continue;
  assert.equal(r.output.wizard.input_port_context.status==='observed',mode==='d52_valid',mode);
  const dialog=page.add('div',null,'',{x:400,y:200,width:400,height:150});dialog.attrs.class='x-window';
  page.add('h1',null,'Подтвердить',undefined,dialog).attrs.role='heading';
  page.add('span',null,'Вы действительно хотите закрыть мастер настройки?',undefined,dialog);
  page.add('button','msgbox;tlb;yes','Да',{x:600,y:300,width:50,height:30},dialog);
  page.add('button','msgbox;tlb;no','Нет',{x:670,y:300,width:50,height:30},dialog);
  const close=await page.execute({mode:'observe'});
  assert.equal(close.output.ui?.elements?.some(e=>e.allowed_actions.includes('confirm_wizard_close'))===true,mode==='d52_valid',mode);
  assert.deepEqual(page.events,[]);
 }
});


async function calculatorNodeOverflowFixture() {
  const {page,binding}=await joinInputPortOverflowFixture('valid',0,'calculator');
  const crumbs=page.document.querySelectorAll('[data-tid^="MF;TF-5;cnrNaviMode;b.s_"]');
  const name='b3657cf2824ae7d0ba40e53c603a5ccf52a9abd04beb7a866eab38e857b771a5_0_Пакет_для_доработки__74';
  const rects=[[182,47],[229,94.875],[324,660.078125],[985,101.984375],[1087,110.03125]];
  for(const [i,c] of crumbs.entries()) {
    c.attrs['data-tid']=c.attrs['data-tid'].replaceAll('JoinDiagnostic',name).replaceAll('Общая_выручка_к_каждому_товару','amount_double');
    if(i===2)c.ownText=name;if(i===5)c.ownText='amount_double';
    c.box=i<5?{x:rects[i][0],y:41,width:rects[i][1],height:24}:{x:0,y:0,width:0,height:0};
    if(i>=5)c.style.display='none';
    for(const icon of c.children)icon.box={x:c.box.x+1,y:c.box.y+1,width:16,height:16};
  }
  page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[6]).attrs.class='maptree-icon-modelinputports';
  binding.navigation_node={tid:crumbs[5].attrs['data-tid'],label:crumbs[5].textContent.trim()};
  class ModelNodeTreeNode{};
  const nodeTree=Object.assign(new ModelNodeTreeNode(),{FGuid:'node'}),component={el:{dom:crumbs[5]},_node:{data:{node:nodeTree}}};
  crumbs[5].id='overflow-node';
  Object.assign(page.app,{ModelNodeTreeNode,Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{Node:{data:{node:{ParentNode:{ParentNode:{ParentNode:nodeTree}}}}}}})}}}}}});
  page.context.Ext={getCmp:id=>id===crumbs[5].id?component:null};
  const wizard=page.document.querySelectorAll('[data-tid="MF;TF-5;WizrdMCF"]')[0],c=mappingCoverageFixture(page,4);page.context.innerWidth=1280;
  for(const child of [...c.form.children]) {
    if(child.attrs['data-tid']?.endsWith(';btnAddMappingColumn')){child.remove();continue;}
    for(const e of [child,...child.descendants()])if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid'].replace('MF;TF-1;','MF;TF-5;').replace('ColumnsMappingEngineOutputPortWizard','TuneDataSourceMappingWizard').replace('colDefaultUsageType_','colUsageType_');
    wizard.append(child);
  }
  c.form.remove();page.add('button','MF;TF-5;WizrdMCF;btnDone','Готово',{x:1208,y:380,width:64,height:64},wizard);
  return {page,crumbs,nodeTree,component,wizard,binding};
}

test('LAB-1760 input Done retains the native ColUnion third port and hidden Collapse owner',async()=>{
 // LAB-1693 guide-c5-2:2443 and guide-reg-vars:1123: input2 and Settings
 // overflow at 1280x800. LAB-1714 C2/collapse-null-ignore:1446 also hides
 // the input folder after the long saved node caption.
 for(const vendor of ['colunion','collapse'])for(const fault of ['none','native_index','icon','guid','opening','caption','unverified',...(vendor==='collapse'?['owner']:[])]) {
  const {page,crumbs,binding}=await calculatorNodeOverflowFixture();
  const port=vendor==='colunion'?2:0,icon=vendor==='colunion'?'bg-vendor-icon-coluniondata':'bg-vendor-icon-columnflipping';
  const caption=vendor==='colunion'?'Присоединяемая таблица 2':'Входной источник данных';
  for(const c of crumbs.slice(7))c.attrs['data-tid']=c.attrs['data-tid'].replace('Входной_источник_данных',caption.replaceAll(' ','_'));
  crumbs[7].ownText=caption;crumbs[5].children[0].attrs.class=icon;
  Object.assign(binding.input_port,{port,native_index:port,node_icon_class:icon});
  if(vendor==='colunion') {
   // The captured node and input folder are visible; only the port and Settings overflow.
   for(const [i,x,width] of [[5,656,251],[6,908,142]]){
    crumbs[i].style.display='';crumbs[i].box={x,y:41,width,height:24};
    for(const icon of crumbs[i].children)icon.box={x:x+1,y:42,width:16,height:16};
   }
  }
  if(fault==='native_index')binding.input_port.native_index=3;
  if(fault==='icon')crumbs[5].children[0].attrs.class='bg-vendor-icon-unknown';
  if(fault==='guid')delete binding.input_port.port_guid;
  if(fault==='opening')delete binding.input_port.opening_operation_id;
  if(fault==='caption')crumbs[7].ownText='Присоединяемая таблица 1';
  if(fault==='owner')binding.navigation_node.label+=' foreign';
  if(fault==='unverified')binding.verified=false;
  const r=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
  const done=r.output?.ui?.elements?.find(e=>e.tid==='MF;TF-5;WizrdMCF;btnDone');
  assert.equal(done?.allowed_actions.includes('finish_wizard')===true,fault==='none',vendor+':'+fault);
  if(fault==='none')assert.equal(r.output.wizard.input_port_context.status,'observed');
  assert.deepEqual(page.events,[]);
 }
});

test('D52b opened native node wizard retains its complete long workflow ancestry',async()=>{
 // l443f-d52b2:840: native Group wizard opens, but its owner_context is lost.
 for(const hidden of [0,1,2,3,4])for(const fault of ['none','visible_label','path','native','binding','component','visibility','opacity','duplicate','panel']){
  const {page,crumbs,wizard,binding,nodeTree,component}=await calculatorNodeOverflowFixture();
  delete binding.input_port;
  const guid='d6677c45-99d0-46f2-889c-be24a51bff13',name='l443f_d52b2_Проверка_длинного_пути_пакета_кластеризации_и_повторной_настройки_входного_порта_после_сох';
  for(const c of crumbs)c.attrs['data-tid']=c.attrs['data-tid'].replace(crumbs[2].ownText,name).replaceAll('amount_double','Число_точек_в_группах');
  crumbs[2].ownText=name;crumbs[5].ownText='Число точек в группах';binding.node_id=guid;nodeTree.FGuid=guid;
  for(const c of crumbs.slice(6))c.remove();
  for(const c of [...wizard.children])c.remove();
  page.add('div','MF;TF-5;WizrdMCF;GroupDataWizard;grdUsedFields;tbl','',undefined,wizard);
  const settings=page.add('a',crumbs[5].attrs['data-tid']+'>Настройка','Настройка',{x:1190,y:41,width:85,height:24},crumbs[5].parentElement);
  page.add('span',null,'',{x:1191,y:42,width:16,height:16},settings).attrs.class='maptree-icon-wizard';
  crumbs[5].children[0].attrs.class='bg-vendor-icon-groupdata';
  const path=crumbs.slice(0,5).map(c=>({tid:c.attrs['data-tid'],label:c.textContent.trim()}));
  crumbs[hidden].style.display='none';crumbs[hidden].box={x:0,y:0,width:0,height:0};
  if(fault==='visible_label')crumbs[(hidden+1)%5].ownText+=' foreign';
  if(fault==='path')path[hidden].tid+='-foreign';
  if(fault==='native')nodeTree.FGuid='foreign';
  if(fault==='binding')binding.node_id='foreign';
  if(fault==='component')component.el.dom={};
  if(fault==='visibility')crumbs[hidden].style.visibility='hidden';
  if(fault==='opacity')crumbs[hidden].style.opacity='0';
  if(fault==='duplicate')page.add('a',crumbs[hidden].attrs['data-tid'],crumbs[hidden].ownText,crumbs[hidden].box,crumbs[hidden].parentElement);
  if(fault==='panel')crumbs[0].parentElement.style.display='none';
  const r=await page.execute({mode:'observe',prepared_node_context:{node:{node_id:guid},workflow_ref:{prefix:'MF;TF-5',navigation_path:path}}});
  assert.equal(r.output.wizard.stage,'grouping');
  assert.equal(r.output.wizard.owner_context.status==='observed',fault==='none',hidden+':'+fault);
  if(fault==='none')assert.deepEqual(r.output.wizard.owner_context.path.slice(0,5).map(({tid,label})=>({tid,label})),path);
  assert.deepEqual(page.events,[]);
 }
});

test('Calculator input Done keeps the exact native node hidden by the admitted package breadcrumb',async()=>{
  const {page}=await calculatorNodeOverflowFixture(),r=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
  assert.equal(r.output.wizard.input_port_context.status,'observed');
  assert.ok(r.output.ui.elements.find(e=>e.tid==='MF;TF-5;WizrdMCF;btnDone').allowed_actions.includes('finish_wizard'));
  assert.deepEqual(page.events,[]);
});

test('D84 calculator token caption is metadata only for the exact native breadcrumb owner',async()=>{
 for(const fault of ['none','guid','dom','missing_opening','foreign_navigation','secret_attribute','editable','link']) {
  const {page,crumbs,nodeTree,component,binding}=await calculatorNodeOverflowFixture();
  for(const c of crumbs)c.attrs['data-tid']=c.attrs['data-tid'].replace('amount_double','Точные_токены_товаров');
  crumbs[5].ownText='Точные токены товаров';
  binding.navigation_node={tid:crumbs[5].attrs['data-tid'],label:crumbs[5].textContent.trim()};
  if(fault==='guid')nodeTree.FGuid='foreign';
  if(fault==='dom')component.el.dom={};
  if(fault==='missing_opening')delete binding.input_port.opening_operation_id;
  if(fault==='foreign_navigation')binding.navigation_node.label+=' foreign';
  if(fault==='secret_attribute')crumbs[5].attrs['aria-label']='password';
  if(fault==='editable')crumbs[5].attrs.contenteditable='true';
  if(fault==='link')crumbs[5].attrs.href='https://example.test/';
  const navigation_path=crumbs.slice(0,5).map(c=>({tid:c.attrs['data-tid'],label:c.textContent.trim()}));
  const r=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8},prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-5',navigation_path}}});
  assert.equal(r.output.wizard.input_port_context.status==='observed',fault==='none',fault);
  assert.equal(r.output.ui.elements.some(e=>e.allowed_actions.includes('finish_wizard')),fault==='none',fault);
  assert.deepEqual(page.events,[]);
 }
});

test('D84 Calculator token caption retains the native default output socket owner',async()=>{
 for(const caption of ['Выходной набор данных','Результат'])for(const fault of ['none','guid','dom','missing_opening','secret_attribute']) {
  const {page,crumbs,nodeTree,component,wizard,binding}=await calculatorNodeOverflowFixture();
  for(const e of page.document.all())if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid']
   .replace('amount_double','Полные_токены_и_индикаторы_корзин')
   .replace('Входные_порты','Выходные_порты').replace('Входной_источник_данных',caption.replaceAll(' ','_'))
   .replace('TuneDataSourceMappingWizard','DerivedDataSourceOutputSocketWizard').replace('colUsageType_','colDefaultUsageType_');
  crumbs[5].ownText='Полные токены и индикаторы корзин';crumbs[6].ownText='Выходные порты';crumbs[7].ownText=caption;
  crumbs[6].children.at(-1).attrs.class='maptree-icon-modeloutputports';
  crumbs[7].children.at(-1).attrs.class='bg-vendor-icon-deriveddatasourceoutputsocketdef';
  binding.output_port={...binding.input_port,direction:'output'};delete binding.input_port;
  if(fault==='guid')nodeTree.FGuid='foreign';
  if(fault==='dom')component.el.dom={};
  if(fault==='missing_opening')delete binding.output_port.opening_operation_id;
  if(fault==='secret_attribute')crumbs[5].attrs['aria-label']='password';
  const navigation_path=crumbs.slice(0,5).map(c=>({tid:c.attrs['data-tid'],label:c.textContent.trim()}));
  const r=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8},prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-5',navigation_path}}});
  assert.equal(r.output.wizard.port_context.status==='observed',fault==='none',caption+':'+fault);
  assert.equal(r.output.ui.elements.some(e=>e.allowed_actions.includes('finish_wizard')),fault==='none',caption+':'+fault);
  assert.deepEqual(page.events,[]);
 }
});

// The opened wizard of any node type. Every caption is a parameter, so the same wizard with ordinary captions is the
// oracle: a credential word in a name may change nothing but that name.
async function captionedWizard({surface,icon='calcdata',port=0,native=port,portName,names={},submodel=false,fault}) {
  const {page,crumbs:rendered,nodeTree,component,wizard,binding}=await calculatorNodeOverflowFixture(),crumbs=[...rendered];
  const tids=e=>[e,...e.descendants()].filter(x=>x.attrs['data-tid']),text=s=>s.replaceAll(' ','_');
  const swap=(elements,from,to)=>{for(const e of elements)e.attrs['data-tid']=e.attrs['data-tid'].replace(from,to);};
  if(surface==='output') {
    swap(tids(wizard),'TuneDataSourceMappingWizard','DerivedDataSourceOutputSocketWizard');swap(tids(wizard),'colUsageType_','colDefaultUsageType_');
    swap(crumbs,'Входные_порты','Выходные_порты');crumbs[6].ownText='Выходные порты';
    crumbs[6].children.at(-1).attrs.class='maptree-icon-modeloutputports';crumbs[7].children.at(-1).attrs.class='bg-vendor-icon-deriveddatasourceoutputsocketdef';
    binding.output_port={...binding.input_port,direction:'output'};delete binding.input_port;delete binding.navigation_node;
  }
  if(surface==='settings') {
    for(const e of [...wizard.children])e.remove();
    page.add('button','MF;TF-5;WizrdMCF;CalcDataWizard;btnAddExpr','',undefined,wizard);
    for(const c of crumbs.splice(7))c.remove();crumbs[6].attrs['data-tid']=crumbs[5].attrs['data-tid']+'>Настройка';crumbs[6].ownText='Настройка';
    for(const e of [...crumbs[6].children])e.remove();page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[6]).attrs.class='maptree-icon-wizard';
    page.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab=()=>({Controller:{Node:{data:{node:{ParentNode:nodeTree}}}}});
    delete binding.input_port;delete binding.navigation_node;
  }
  const opened=binding.input_port??binding.output_port,vendor='bg-vendor-icon-'+icon;
  crumbs[5].children[0].attrs.class=vendor;if(opened)Object.assign(opened,{port,native_index:native,node_icon_class:vendor});
  const [,,oldPackage,,,oldNode]=crumbs.map(c=>c.ownText.trim()),{pack='Обычный пакет',module='Модуль1',node='Итог',inner='Расчёт'}=names;
  swap(crumbs,oldPackage,text(pack));swap(crumbs,'>Модуль1','>'+text(module));swap(crumbs,'>'+oldNode,'>'+text(node));
  crumbs[2].ownText=pack;crumbs[3].ownText=module;crumbs[5].ownText=node;
  if(opened&&portName){swap(crumbs,text(crumbs[7].ownText.trim()),text(portName));crumbs[7].ownText=portName;}
  let depth=5;
  if(submodel) {
    const flow=crumbs[4].attrs['data-tid'],box={x:0,y:0,width:0,height:0};depth=7;
    swap(crumbs.slice(5),flow,flow+'>'+text(inner)+'>Сценарий');
    const own=[['>'+text(inner),inner,'bg-vendor-icon-supernode'],['>'+text(inner)+'>Сценарий','Сценарий','maptree-icon-workflow']].map(([key,label,cls],i)=>{
      const c=page.add('a',flow+key,label,{x:1200+i*10,y:41,width:9,height:24},crumbs[0].parentElement);
      page.add('span',null,'',{x:1201+i*10,y:42,width:5,height:16},c).attrs.class=cls;return c;});
    const later=crumbs.slice(5);for(const c of later){const {box:b,style}=c,parent=c.parentElement;c.remove();parent.append(c);Object.assign(c,{box:b,style});}
    crumbs.splice(5,0,...own);
  }
  const owner=crumbs[depth];
  if(binding.navigation_node)binding.navigation_node={tid:owner.attrs['data-tid'],label:owner.textContent.trim()};
  if(fault==='guid')nodeTree.FGuid='foreign';
  if(fault==='dom')component.el.dom={};
  if(fault==='component')page.context.Ext=null;
  if(fault==='missing_opening')delete opened.opening_operation_id;
  if(fault==='secret_attribute')owner.attrs['aria-label']='password';
  if(fault==='editable')owner.attrs.contenteditable='true';
  if(fault==='link')owner.attrs.href='https://example.test/';
  if(fault==='other_caption')owner.ownText='Другой узел';
  if(fault==='duplicate')page.add('a',owner.attrs['data-tid'],owner.ownText,owner.box,owner.parentElement);
  const path=crumbs.slice(0,depth).map(c=>({tid:c.attrs['data-tid'],label:c.textContent.trim()}));
  if(fault==='foreign_path')path[2].label+=' foreign';
  const observe=async()=>{
    const r=clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
      {expected_build:build,expected_origin:origin,mode:'observe',prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-5',navigation_path:path}},
        ...(surface==='settings'?{}:{output_column_page:{offset:0,limit:8}})},async()=>structuredClone(binding)));
    assert.equal(r.status,'SUCCEEDED');assert.deepEqual(page.events,[]);return r.output;
  };
  const context=o=>o.wizard[surface==='input'?'input_port_context':surface==='output'?'port_context':'owner_context'];
  // The snapshot with every caption replaced by its role.
  const neutral=o=>{
    let s=JSON.stringify(o).replace(/\b(ui-)?0-[a-z0-9]+(-\d+)?\b/g,'ref');
    for(const [role,name] of Object.entries({pack,module,node,inner}))s=s.replaceAll(text(name),role).replaceAll(name,role);
    return JSON.parse(s);
  };
  return {page,crumbs,wizard,observe,context,neutral};
}

const wizardTypes=[...new Set(Object.values(NODE_TYPES).map(t=>t.icon_class.replace('bg-vendor-icon-','')))];
const wizardCases=[['input','calcdata'],['input','filterdata'],['input','restclient',{native:2,portName:'Источник данных запроса'}],
  ['input','exporttextfile',{native:1}],['output','filterdata',{port:1}],['output','calcdata',{portName:'Токены продаж'}],
  ...wizardTypes.flatMap(icon=>[['output',icon],['settings',icon]])];
test('a credential word in the node or port caption changes nothing in the opened wizard of any registered type',async()=>{
  for(const [surface,icon,options={}] of wizardCases) {
    const plain=await captionedWizard({surface,icon,...options}),expected=await plain.observe(),label=surface+':'+icon;
    const named=await captionedWizard({surface,icon,...options,names:{node:'Пароль и токен доступа'}});
    assert.equal(plain.context(expected).status,'observed',label);
    assert.deepEqual(named.neutral(await named.observe()),plain.neutral(expected),label);
  }
});

test('a credential word in the package, module or submodel name does not hide the breadcrumb of the opened wizard',async()=>{
  for(const surface of ['input','output','settings'])for(const submodel of [false,true]) {
    const plain=await captionedWizard({surface,submodel}),expected=await plain.observe();
    assert.equal(plain.context(expected).status,'observed');
    for(const role of ['pack','module',...(submodel?['inner']:[])]) {
      const named=await captionedWizard({surface,submodel,names:{[role]:'Секреты и токены'}});
      assert.deepEqual(named.neutral(await named.observe()),plain.neutral(expected),surface+':'+submodel+':'+role);
    }
  }
});

test('a breadcrumb with a credential word stays hidden unless it names the opened node',async()=>{
  for(const surface of ['input','output','settings'])
   for(const fault of ['guid','dom','component','other_caption','foreign_path','secret_attribute','editable','link','duplicate',...(surface==='settings'?[]:['missing_opening'])]) {
    const wizard=await captionedWizard({surface,names:{node:'Пароль клиента'},fault}),snapshot=await wizard.observe(),label=surface+':'+fault;
    assert.notEqual(wizard.context(snapshot).status,'observed',label);
    assert.ok(!snapshot.ui.elements.some(e=>e.allowed_actions.includes('finish_wizard')),label);
    // prepared_node_context is the native reader's own answer, not page text.
    if(fault==='secret_attribute')assert.ok(!snapshot.ui.elements.some(e=>e.tid===wizard.crumbs[5].attrs['data-tid']),label);
    else assert.doesNotMatch(JSON.stringify({...snapshot,prepared_node_context:null}),/Пароль[ _]клиента/,label);
  }
});

test('the wizard of a node named after a password still hides every secret field and every foreign caption',async()=>{
  const read=async(surface,node)=>{
    const {page,crumbs,wizard,observe,neutral}=await captionedWizard({surface,names:{node}}),box={x:300,y:300,width:100,height:20};
    const field=(tid,value,attrs={})=>{const e=page.add('input',tid,'',box,wizard);Object.assign(e.attrs,attrs);e.value=value;return e;};
    const base='MF;TF-5;WizrdMCF;ConnectionWizard;';
    field(base+'edtHost','SHOWN_HOST');
    field(base+'edtLabelled','HIDDEN_LABELLED',{'aria-label':'Пароль'});
    field(base+'edtNative','HIDDEN_NATIVE',{type:'password'});
    field(base+'edtPassword','HIDDEN_TID');field(base+'edtToken','HIDDEN_TOKEN');
    field(base+'edtNamed','HIDDEN_NAME',{name:'api_key'});field(base+'edtCode','HIDDEN_CODE',{autocomplete:'one-time-code'});
    const row=page.add('div',base+'Пароль','',box,wizard);page.add('span',null,'HIDDEN_TEXT',box,row);
    // Breadcrumb-like names that are not a step of this path: outside the panel, and another node inside it.
    const path=crumbs[4].attrs['data-tid'];
    page.add('a',path+'>Чужой_токен','Чужой токен',box,wizard);
    page.add('a',path+'>Другой_пароль','Другой пароль',{x:0,y:0,width:0,height:0},crumbs[0].parentElement).style.display='none';
    return neutral(await observe());
  };
  for(const surface of ['input','output','settings']) {
    const expected=await read(surface,'Итог'),actual=await read(surface,'Пароль клиента');
    assert.match(JSON.stringify(actual),/SHOWN_HOST/);
    assert.doesNotMatch(JSON.stringify(actual),/HIDDEN_|Чужой[ _]токен|Другой[ _]пароль/);
    assert.deepEqual(actual,expected,surface);
  }
});

const credentialCaptions=['Точные токены Bread и Milk','Получение токена','Пароль клиента','Секрет','client secret','credential check','authorization','API key'];
test('a graph caption with a credential word hides nothing of its exact native node, whatever its type',async()=>{
 for(const caption of credentialCaptions)for(const fault of ['none','icon','other_prepared','unbound',
  ...(caption==='Получение токена'?['no_guid','repeated_guid','foreign_dom','secret_attribute','duplicate']:[])]) {
  const page=new Page(),tid='MF;TF-1;Graph;'+caption.replaceAll(' ','_');
  const body=page.add('g',tid,'',{x:100,y:200,width:150,height:80});
  page.add('span',tid+';Label;Label',caption,{x:110,y:220,width:120,height:30},body);
  page.add('g',tid+';Input_Data-0','',{x:90,y:220,width:10,height:10},body);
  const f=page.graphModels.get(body.parentElement),owner=f.byTid.get(tid),nodes=f.model.FDiagram.FNodes.FCollection;
  owner.FGuid='node';owner.FIconCls='bg-vendor-icon-calcdata';
  if(fault==='icon')owner.FIconCls='bg-vendor-icon-restclient';
  // The prepared node is another one: this one can still be its source.
  if(fault==='other_prepared')owner.FGuid='source';
  if(fault==='no_guid')owner.FGuid=null;
  if(fault==='repeated_guid')nodes.push({...owner,FCell:{}});
  if(fault==='foreign_dom')f.states.set(owner.FCell,{shape:{node:page.document.body}});
  if(fault==='secret_attribute')body.attrs['aria-label']='password';
  if(fault==='duplicate')page.add('g',tid,'',body.box,body.parentElement);
  const visible=['none','icon','other_prepared','unbound'].includes(fault);
  const result=await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,mode:'observe',...(fault==='unbound'?{}:{prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}}})},
   async()=>({verified:true,node_id:'node',surface:'graph',tid:fault==='other_prepared'?'MF;TF-1;Graph;Other':tid}));
  assert.equal(result.status,'SUCCEEDED',fault);
  assert.equal(result.output.ui.elements.some(e=>e.tid===tid&&e.graph_node?.part==='body'),visible,caption+':'+fault);
  for(const part of [';Label;Label',';Input_Data-0'])
   assert.equal(result.output.ui.elements.some(e=>e.tid===tid+part),visible,caption+':'+fault+part);
  assert.deepEqual(page.events,[]);
 }
});

// Hunt run 09a, 27.12.2026: a press on the output of a node at the right edge made Loginom draw the diagram anew, and the name of
// the port stayed with another drawing. The step waited 15 s for the port to accept a press, the next one refused the source.
for(const place of ['its own','the next port','two drawings','the drawing of another port'])test('a port redrawn without its name keeps its gestures by its place beside the node: '+place,async()=>{
 const f=scriptGraphFixture('Sum','bg-vendor-icon-calcdata'),{page}=f,at=(box,shift=0)=>({x:box.x-40,y:box.y-25+shift,width:box.width,height:box.height});
 const blank=page.add('g',null,'',{x:0,y:0,width:15,height:20},f.body.parentElement);
 f.states.set(f.node.FCell,{shape:{node:f.body},...at(f.body.box)});
 f.states.set(f.port.FCell,{shape:{node:blank},...at(f.output.box,place==='the next port'?22:0)});
 if(place==='two drawings')page.add('g',f.tid+';Output_Data-1','',f.output.box,f.body.parentElement);
 // The fixture adds a native port for every drawing with a port name: only the first one is a port of the node.
 f.node.FPorts[1].FCollection.splice(1);
 if(place==='the drawing of another port'){
  const own=f.port,hidden={parent:f.node,FCell:{parent:f.node.FCell},data:{},FType:1,FSubType:1,FGuid:'port-hidden'};
  f.node.FPorts[1].FCollection.push(hidden);f.states.set(hidden.FCell,f.states.get(own.FCell));f.states.set(own.FCell,{shape:{node:f.output},...at(f.output.box)});
 }
 const s=await page.observe(),port=s.ui.elements.find(e=>e.tid===f.tid+';Output_Data-0');
 if(['its own','the drawing of another port'].includes(place)){
  assert.equal(port.signature.native_graph.status,'non_script');
  assert.ok(['click','press'].every(verb=>port.allowed_actions.includes(verb)),JSON.stringify(port));
 }else{
  assert.equal(port.signature.native_graph.status,'unconfirmed');assert.deepEqual(clone(port.allowed_actions),[]);
 }
});

// Hunt 27.12: the component palette covers the left part of a scrolled diagram with elements that have no data-tid of their
// own or above them, and a tooltip can look the same. Only the place tells them apart: beyond the diagram or over it.
test('a covered part of a graph node tells whether it is beyond the visible diagram',async()=>{
 const f=scriptGraphFixture('Sum','bg-vendor-icon-calcdata'),{page}=f,canvas=f.body.parentElement;canvas.box={x:90,y:60,width:200,height:300};Object.assign(page.context,{innerWidth:1000,innerHeight:800});
 page.add('div',null,'',{x:0,y:0,width:90,height:400});page.add('div',null,'',{x:215,y:105,width:40,height:30});
 const s=await page.observe(),part=name=>s.ui.elements.find(e=>e.tid===f.tid+name).interaction;
 assert.equal(part(';Input_Data-0').state,'point_not_observed');assert.equal(part(';Input_Data-0').beyond_diagram,true);
 assert.equal(part(';Output_Data-0').state,'point_not_observed');assert.equal(part(';Output_Data-0').beyond_diagram,undefined);
 assert.equal(part('').state,'point_observed');assert.equal(part('').beyond_diagram,undefined);
});

test('the model reads a node caption with a credential word, never a password field beside it',async()=>{
 const {page,tid,node}=scriptGraphFixture('Пароль_клиента','bg-vendor-icon-restclient');
 node.FGuid='f4e7502e-9fbb-4bff-8188-2e907fed167c';node.FLabel.FRawValue='Пароль клиента';
 const secret='fixture-field-value';
 for(const [key,type] of [['MF;TF-1;WizrdMCF;ConnectionWizard;edtPassword','text'],['MF;TF-1;WizrdMCF;ConnectionWizard;edtApi_key','text'],
  ['MF;TF-1;WizrdMCF;ConnectionWizard;edtValue','password']]){
  const input=page.add('input',key);input.attrs.type=type;input.value=secret;
 }
 const snapshot=await page.observe(),observed=snapshot.nodes.find(n=>n.node_id===node.FGuid);
 assert.equal(observed.node_ref.node_label,'Пароль_клиента');assert.equal(observed.label_text,'Пароль клиента');
 assert.ok(snapshot.ui.elements.some(e=>e.tid===tid));
 assert.deepEqual(snapshot.ui.elements.filter(e=>/;edt/.test(e.tid??'')&&e.allowed_actions.length),[]);
 assert.equal(snapshot.ui.elements.some(e=>/edtPassword|edtApi_key/.test(e.tid??'')),false);
 assert.equal(JSON.stringify(snapshot).includes(secret),false);
});

test('hidden Calculator node refuses foreign native identity, DOM and CSS owners',async()=>{
  for(const fault of ['guid','tree','dom','component','hidden','visibility','opacity','sensitive','icon_css','unknown_mode','both_modes','foreign_path','foreign_label','missing_navigation','missing_guid','missing_opening']) {
    const {page,crumbs,nodeTree,component,binding}=await calculatorNodeOverflowFixture();
    if(fault==='guid')nodeTree.FGuid='foreign';if(fault==='tree')component._node.data.node={FGuid:'node'};
    if(fault==='dom')component.el.dom={};if(fault==='component')page.context.Ext=null;
    if(fault==='hidden')crumbs[5].attrs.hidden='';if(fault==='visibility')crumbs[5].style.visibility='hidden';
    if(fault==='opacity')crumbs[5].style.opacity='0';if(fault==='sensitive')crumbs[5].attrs['aria-label']='api-key';
    if(fault==='icon_css')crumbs[5].children[0].style.visibility='hidden';
    if(fault==='unknown_mode')page.document.querySelectorAll('[data-tid="MF;TF-5;WizrdMCF;TuneDataSourceMappingWizard;rbTable"]')[0].attrs.class='';
    if(fault==='both_modes')page.document.querySelectorAll('[data-tid="MF;TF-5;WizrdMCF;TuneDataSourceMappingWizard;rbLinks"]')[0].attrs.class='x-form-cb-checked';
    if(fault==='foreign_path')binding.navigation_node.tid+='-foreign';
    if(fault==='foreign_label')binding.navigation_node.label+=' foreign';
    if(fault==='missing_navigation')delete binding.navigation_node;
    if(fault==='missing_guid')delete binding.input_port.port_guid;
    if(fault==='missing_opening')delete binding.input_port.opening_operation_id;
    const r=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
    assert.notEqual(r.output.wizard.input_port_context.status,'observed',fault);
    assert.ok(!r.output.ui.elements.some(e=>e.allowed_actions.includes('finish_wizard')),fault);assert.deepEqual(page.events,[]);
  }
});

test('Calculator main wizard keeps its exact overflow node and Settings owner',async()=>{
  const {page,crumbs,wizard,nodeTree}=await calculatorNodeOverflowFixture();
  for(const e of [...wizard.children])e.remove();
  page.add('button','MF;TF-5;WizrdMCF;CalcDataWizard;btnAddExpr','',undefined,wizard);
  crumbs[6].attrs['data-tid']=crumbs[5].attrs['data-tid']+'>Настройка';crumbs[6].ownText='Настройка';
  for(const e of [...crumbs[6].children])e.remove();page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[6]).attrs.class='maptree-icon-wizard';
  crumbs[7].remove();crumbs[8].remove();
  page.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab=()=>({Controller:{Node:{data:{node:{ParentNode:nodeTree}}}}});
  page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,{expected_build:build,expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-5',navigation_path:[]}},...options},async()=>({verified:true,surface:'wizard',node_id:'node'})));
  const r=await page.execute({mode:'observe'});assert.equal(r.output.wizard.stage,'calculator');
  assert.equal(r.output.wizard.owner_context.status,'observed');assert.equal(r.output.wizard.owner_context.node.label,'amount_double');assert.deepEqual(page.events,[]);
});

test('Calculator output Done keeps its exact overflow node and output folder owner',async()=>{
  const {page,crumbs,wizard}=await calculatorNodeOverflowFixture();
  for(const e of [wizard,...wizard.descendants()])if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid'].replace('TuneDataSourceMappingWizard','ColumnsMappingEngineOutputPortWizard').replace('colUsageType_','colDefaultUsageType_');
  for(const c of crumbs.slice(6))c.attrs['data-tid']=c.attrs['data-tid'].replace('Входные_порты','Выходные_порты').replace('Входной_источник_данных','Результат');
  crumbs[6].ownText='Выходные порты';crumbs[6].children.at(-1).attrs.class='maptree-icon-modeloutputports';
  crumbs[7].ownText='Результат';crumbs[7].children[0].attrs.class='bg-vendor-icon-deriveddatasourceoutputsocketdef';
  const port={direction:'output',port:0,native_index:0,port_guid:'output',opening_operation_id:'output-open',node_icon_class:'bg-vendor-icon-calcdata'};
  page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,{expected_build:build,expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-5',navigation_path:[]}},...options},async()=>({verified:true,surface:'wizard',node_id:'node',output_port:port})));
  const r=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
  assert.equal(r.output.wizard.port_context.status,'observed');assert.equal(r.output.wizard.port_context.node.label,'amount_double');
  assert.ok(r.output.ui.elements.find(e=>e.tid==='MF;TF-5;WizrdMCF;btnDone').allowed_actions.includes('finish_wizard'));assert.deepEqual(page.events,[]);
});

test('D52b output0 retains long saved ancestry through Done only with a verified native owner',async()=>{
 // l443h-d52b2/execution-events.jsonl:1066-1069,1335: Group output0 is
 // native verified, but overflow loses port_context and calculator Done times out.
 for(const hidden of [0,1,2,3,4])for(const fault of ['none','visible_label','path','unverified','foreign_node','visibility','opacity','duplicate','panel']) {
  const {page,crumbs,wizard,nodeTree}=await calculatorNodeOverflowFixture();
  const name='l443h_d52b2_Проверка_длинного_пути_пакета_кластеризации_и_повторной_настройки_входного_порта_после_сох';
  const old=crumbs[2].ownText;
  for(const c of crumbs)c.attrs['data-tid']=c.attrs['data-tid'].replace(old,name).replaceAll('amount_double','Число_точек_по_группам');
  crumbs[2].ownText=name;crumbs[5].ownText='Число точек по группам';crumbs[5].children[0].attrs.class='bg-vendor-icon-groupdata';
  for(const e of [wizard,...wizard.descendants()])if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid'].replace('TuneDataSourceMappingWizard','DerivedDataSourceOutputSocketWizard').replace('colUsageType_','colDefaultUsageType_');
  for(const c of crumbs.slice(6))c.attrs['data-tid']=c.attrs['data-tid'].replace('Входные_порты','Выходные_порты').replace('Входной_источник_данных','Результат');
  crumbs[6].ownText='Выходные порты';crumbs[6].children.at(-1).attrs.class='maptree-icon-modeloutputports';
  crumbs[7].ownText='Результат';crumbs[7].children[0].attrs.class='bg-vendor-icon-deriveddatasourceoutputsocketdef';
  const path=crumbs.slice(0,5).map(c=>({tid:c.attrs['data-tid'],label:c.textContent.trim()}));
  crumbs[hidden].style.display='none';crumbs[hidden].box={x:0,y:0,width:0,height:0};
  if(fault==='visible_label')crumbs[(hidden+1)%5].ownText+=' foreign';
  if(fault==='path')path[hidden].tid+='-foreign';
  if(fault==='foreign_node')nodeTree.FGuid='foreign';
  if(fault==='visibility')crumbs[hidden].style.visibility='hidden';
  if(fault==='opacity')crumbs[hidden].style.opacity='0';
  if(fault==='duplicate')page.add('a',crumbs[hidden].attrs['data-tid'],crumbs[hidden].ownText,crumbs[hidden].box,crumbs[hidden].parentElement);
  if(fault==='panel')crumbs[0].parentElement.style.display='none';
  const port={direction:'output',port:0,native_index:0,port_guid:'output0',opening_operation_id:'count-points:output0',node_icon_class:'bg-vendor-icon-groupdata'};
  page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-5',navigation_path:path}},...options},
   async()=>({verified:fault!=='unverified',surface:'wizard',node_id:'node',output_port:port})));
  const r=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
  const done=r.output?.ui?.elements?.find(e=>e.tid==='MF;TF-5;WizrdMCF;btnDone');
  assert.equal(done?.allowed_actions.includes('finish_wizard')===true,fault==='none',hidden+':'+fault);
  if(fault==='none') {
   assert.equal(r.output.wizard.port_context.status,'observed');
   assert.deepEqual(r.output.wizard.port_context.path.slice(0,5).map(({tid,label})=>({tid,label})),path);
   const narrow=await page.execute({mode:'observe',root_ref:r.output.wizard.root_ref,output_column_page:{offset:0,limit:8}});
   assert.deepEqual(narrow.output.wizard.port_context,r.output.wizard.port_context);
  }
  assert.deepEqual(page.events,[]);
 }
});

test('three-input Union offers Done and owned close only with its exact numbered overflow owner',async()=>{
 for(const port of [1,2])for(const mode of ['valid','union_wrong_number','wrong_icon','missing_native_port','unverified_owner']) {
  const {page}=await joinInputPortOverflowFixture(mode,port,'union');
  const wizard=page.document.querySelectorAll('[data-tid="MF;TF-5;WizrdMCF"]')[0];
  const c=mappingCoverageFixture(page,4);page.context.innerWidth=1280;
  for(const child of [...c.form.children]) {
   if(child.attrs['data-tid']?.endsWith(';btnAddMappingColumn')){child.remove();continue;}
   for(const e of [child,...child.descendants()])if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid']
    .replace('MF;TF-1;','MF;TF-5;').replace('ColumnsMappingEngineOutputPortWizard','TuneDataSourceMappingWizard')
    .replace('colDefaultUsageType_','colUsageType_');
   wizard.append(child);
  }
  c.form.remove();page.add('button','MF;TF-5;WizrdMCF;btnDone','Готово',{x:1208,y:380,width:64,height:64},wizard);
  const r=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
  const done=r.output.ui?.elements?.find(e=>e.tid==='MF;TF-5;WizrdMCF;btnDone');
  assert.equal(done?.allowed_actions.includes('finish_wizard')===true,mode==='valid',port+':'+mode+JSON.stringify({error:r.error,wizard:r.output.wizard}));
  if(mode==='valid')assert.equal(r.output.wizard.output_columns.page.status,'complete_definition_page');
  const dialog=page.add('div',null,'',{x:400,y:200,width:400,height:150});dialog.attrs.class='x-window';
  page.add('h1',null,'Подтвердить',undefined,dialog).attrs.role='heading';
  page.add('span',null,'Вы действительно хотите закрыть мастер настройки?',undefined,dialog);
  page.add('button','msgbox;tlb;yes','Да',{x:600,y:300,width:50,height:30},dialog);
  page.add('button','msgbox;tlb;no','Нет',{x:670,y:300,width:50,height:30},dialog);
  const close=await page.execute({mode:'observe'});
  assert.equal(close.output.ui?.elements?.some(e=>e.allowed_actions.includes('confirm_wizard_close'))===true,mode==='valid',port+':'+mode);
  assert.deepEqual(page.events,[]);
 }
});

// A Join numbered caption remains refused by the 'wrong_caption' Join case.
for(const [name,mode] of [['a number other than the native port','union_wrong_number'],['a foreign node icon','wrong_icon']])
  test('hidden numbered Union caption is refused for '+name,async()=>{
    const {page}=await joinInputPortOverflowFixture(mode,2,'union');
    assert.notEqual((await page.observe()).wizard.input_port_context.status,'observed');
  });

test('owned Join input observes its known main-table caption when overflow hides it',async()=>{
  // The same native Join exposed Главная таблица with verified input0/GUID/opening;
  // hidden geometry comes from the captured input1 overflow, not a claimed input0 live failure.
  const {page}=await joinInputPortOverflowFixture('valid',0);
  const full=await page.observe(),narrow=await page.execute({mode:'observe',root_ref:full.wizard.root_ref});
  assert.equal(full.wizard.input_port_context.status,'observed');
  assert.equal(full.wizard.input_port_context.port_display_label,'Главная таблица');
  assert.deepEqual(narrow.output.wizard.input_port_context,full.wizard.input_port_context);
  assert.deepEqual(page.events,[]);
});

test('owned Ungroup input overflow preserves the native caption and typed close proof',async()=>{
 // shares-built-1:525 proves the native port GUID, :532 loses the typed close
 // gesture with input_port_context unobserved. Captions: native Unit.xml:7-8.
 for(const port of [0,1])for(const mode of ['valid','wrong_port','wrong_native_index','wrong_icon','wrong_caption','foreign_path','missing_guid','missing_opening']){
  const {page}=await joinInputPortOverflowFixture(mode,port,'ungroup');
  const full=await page.observe();
  assert.equal(full.wizard.input_port_context.status==='observed',mode==='valid',port+':'+mode);
  const dialog=page.add('div',null,'',{x:400,y:200,width:400,height:150});dialog.attrs.class='x-window';
  page.add('h1',null,'Подтвердить',undefined,dialog).attrs.role='heading';
  page.add('span',null,'Вы действительно хотите закрыть мастер настройки?',undefined,dialog);
  page.add('button','msgbox;tlb;yes','Да',{x:600,y:300,width:50,height:30},dialog);
  page.add('button','msgbox;tlb;no','Нет',{x:670,y:300,width:50,height:30},dialog);
  const closed=await page.observe(),yes=closed.ui.elements.find(e=>e.tid==='msgbox;tlb;yes');
  assert.equal(yes?.allowed_actions.includes('confirm_wizard_close')===true,mode==='valid',port+':'+mode);
  assert.deepEqual(page.events,[]);
 }
});

test('hidden Join caption cannot replace native identity, opening or visible ancestor evidence',async()=>{
  for(const port of [0,1])for(const mode of ['unbound','unverified_owner','missing_native_port','wrong_port','unknown_port','wrong_icon','wrong_caption','foreign_path',
    'hidden_ancestor','missing_wizard_icon','changed_document_id','changed_workflow_id','changed_node_id','changed_port_guid','changed_native_index','changed_opening_operation_id']) {
    const {page}=await joinInputPortOverflowFixture(mode,port),result=await page.execute({mode:'observe'});
    if(mode==='unverified_owner'||mode.startsWith('changed_'))assert.equal(result.error?.code,'PREPARED_NODE_CONTEXT_CHANGED',mode);
    else assert.notEqual(result.output.wizard.input_port_context?.status,'observed',mode);
    assert.deepEqual(page.events,[],mode);
  }
});

async function exportInputPortOverflowFixture() {
  const {exportInputPortOverflow}=await import('./export-input-port-overflow.fixture.mjs');
  const {page,wizard,panel,crumbs}=await inputPortContextFixture();
  page.context.innerWidth=exportInputPortOverflow.viewport.width;page.context.innerHeight=exportInputPortOverflow.viewport.height;
  panel.box=exportInputPortOverflow.panel;
  for(const [i,crumb] of crumbs.entries()) {
    const captured=exportInputPortOverflow.crumbs[i];
    crumb.attrs['data-tid']=captured.tid;crumb.ownText=captured.label;crumb.box=captured.rect;
    if(!captured.visible)crumb.style.display='none';
    for(const icon of crumb.children)icon.box={x:crumb.box.x+6,y:crumb.box.y+3,width:18,height:18};
  }
  // Model the external native cache; execute the real prepared-context reader.
  class PackageTreeNode{};class WorkFlowTreeNode{};class ModelNodeTreeNode{};
  class ModelInputPortsTreeNode{};class ModelPortTreeNode{};class WizardTreeNode{};class WizardModelComponentForm{};
  const packageNode=new PackageTreeNode(),workflow=Object.assign(new WorkFlowTreeNode(),{ParentNode:packageNode});
  const nodeTree=Object.assign(new ModelNodeTreeNode(),{ParentNode:workflow,FGuid:'export-node',FModelNode:{}});
  const group=Object.assign(new ModelInputPortsTreeNode(),{ParentNode:nodeTree});
  const portTree=Object.assign(new ModelPortTreeNode(),{ParentNode:group,FIndex:1,FModelNodePort:{}});
  const wizardTree=Object.assign(new WizardTreeNode(),{ParentNode:portTree});
  const model=Object.assign(new WizardModelComponentForm(),{FModelSocket:{},FView:{el:{dom:wizard}}});
  const node={FGuid:nodeTree.FGuid,data:nodeTree.FModelNode},port={FGuid:'export-input',parent:node,data:portTree.FModelNodePort,FPortIndex:1};
  const opening={phase:'verified',direction:'input',document_id:'doc',workflow_id:'flow',node_id:node.FGuid,
    wizard:model,nodeTree,portTree,workflow,packageNode,node,port,nodeData:node.data,portData:port.data,portGuid:port.FGuid,
    nativeIndex:1,portIndex:0,enginePort:model.FModelSocket,operation_id:'export-open'};
  const preparation={document:page.document,id:'doc',receipts:new Map([['prepare',{
    phase:'verified',workflowId:'flow',tab:page.tab,packageNode,nodeTargetWorkflowNode:workflow}]]),
    inputPortOpenReceipts:new Map([['export-open',opening]])};
  page.context.__loginomDockPreparationV1=preparation;
  Object.assign(page.app,{PackageTreeNode,WorkFlowTreeNode,ModelNodeTreeNode,ModelInputPortsTreeNode,ModelPortTreeNode,WizardTreeNode,
    Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{Node:{data:{node:wizardTree}},FController:model}})}}}}}});
  const binding={document_id:'doc',node:{document_id:'doc',workflow_id:'flow',node_id:node.FGuid},
    workflow_ref:{workflow_id:'flow',prefix:'MF;TF-5',tab_tid:page.tab.getAttribute('data-tid'),
      navigation_path:crumbs.slice(0,5).map(c=>({tid:c.getAttribute('data-tid'),label:c.textContent.trim()}))}};
  return {page,crumbs,panel,opening,preparation,binding,expectedPort:exportInputPortOverflow.inputPort};
}

test('native-owned export keeps its hidden node breadcrumb through input, settings and done',async()=>{
  for(const stage of ['input_mapping','text_export_params','text_export_format','done'])for(const mode of ['valid','unbound','hidden_workflow','wrong_icon','sensitive','duplicate','wrong_path','hidden_attribute','invisible','transparent','wrong_caption','missing_opening','foreign_node']) {
    const settings=stage!=='input_mapping';
    const {page,binding,crumbs,panel,opening,preparation}=await exportInputPortOverflowFixture();
    opening.node.FIconCls='bg-vendor-icon-exporttextfile';
    crumbs[5].children[0].attrs.class=mode==='wrong_icon'?'bg-vendor-icon-calcdata':'bg-vendor-icon-exporttextfile';
    for(const c of crumbs.slice(5)) {
      c.attrs['data-tid']=c.attrs['data-tid'].replace('Exportsort','Выгрузка_с_русскими_заголовками');
      c.style.display='none';c.box={x:0,y:0,width:0,height:0};
      for(const icon of c.children)icon.box={x:0,y:0,width:0,height:0};
    }
    crumbs[5].ownText='Выгрузка с русскими заголовками';
    page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[6]).attrs.class='maptree-icon-modelinputports';
    if(settings) {
      const wizard=opening.wizard.FView.el.dom;
      page.document.querySelectorAll('[data-tid$=";TuneDataSourceMappingWizard;btnAddMappingColumn"]')[0].remove();
      const marker={text_export_params:'ExportTextFileParamsWizard;edtFileName',text_export_format:'ExportTextFilePreviewWizard;edtCodePage',done:'DoneWizard;edtDisplayName'}[stage];
      const field=page.add('input','MF;TF-5;WizrdMCF;'+marker,'',undefined,wizard);
      if(stage==='done') {
        field.value=crumbs[5].ownText;
        page.add('input','MF;TF-5;WizrdMCF;DoneWizard;cbxNodeTitleMode','',undefined,wizard).value='Пользовательская метка';
        page.add('button','MF;TF-5;WizrdMCF;btnExecute','Выполнить',undefined,wizard);
      }
      opening.wizard.FModelNode=opening.nodeTree.FModelNode;
      page.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.Node.data.node.ParentNode=opening.nodeTree;
      // The fixture returns a new card wrapper, retaining the same tree object.
      crumbs[8].attrs['data-tid']=crumbs[5].attrs['data-tid']+'>Настройка';
      crumbs[6].remove();crumbs[7].remove();
    }
    if(mode==='hidden_workflow')crumbs[4].style.display='none';
    if(mode==='hidden_attribute')crumbs[5].attrs.hidden='';
    if(mode==='invisible')crumbs[5].style.visibility='hidden';
    if(mode==='transparent')crumbs[5].style.opacity='0';
    if(mode==='wrong_caption')crumbs[5].ownText='Другой экспорт';
    if(mode==='missing_opening') {
      if(settings)opening.wizard.FModelNode={};
      else preparation.inputPortOpenReceipts.clear();
    }
    if(mode==='foreign_node') {
      if(settings)opening.nodeTree.FGuid='foreign';
      else opening.node.FGuid='foreign';
    }
    if(mode==='sensitive')crumbs[5].attrs['aria-label']='password';
    if(mode==='wrong_path')crumbs[5].attrs['data-tid']=crumbs[5].attrs['data-tid'].replace('>Сценарий>','>Other>');
    if(mode==='duplicate')page.add('a',crumbs[5].attrs['data-tid'],crumbs[5].ownText,crumbs[5].box,panel).style.display='none';
    const result=await page.execute({mode:'observe',...(mode==='unbound'?{}:{prepared_node_context:binding})});
    if(['missing_opening','foreign_node'].includes(mode)) {
      assert.equal(result.error?.code,'PREPARED_NODE_CONTEXT_CHANGED',stage+':'+mode);continue;
    }
    const context=settings?result.output?.wizard?.owner_context:result.output?.wizard?.input_port_context;
    assert.equal(result.output.wizard.stage,stage,stage+':'+mode);
    assert.equal(context?.status==='observed',['valid','hidden_workflow'].includes(mode),stage+':'+mode);
    if(['valid','hidden_workflow'].includes(mode))assert.equal(context.node.label,'Выгрузка с русскими заголовками');
    if(stage==='done')assert.equal(result.output.ui.elements.some(e=>e.allowed_actions.includes('execute_wizard')),['valid','hidden_workflow'].includes(mode),stage+':'+mode);
    assert.deepEqual(page.events,[]);
  }
});

for(const [icon,wizardIndex] of [['exporttextfile',0],['exportexcelfile',1],['exportnative',1]])
test(icon+' input0/native0 retains guarded Done with overflowing ancestry',async()=>{
 for(const fault of ['valid','node','port','workflow','opening','index','icon','caption','folder','duplicate','sensitive','hidden']) {
  const {page,binding,crumbs,panel,opening,preparation}=await exportInputPortOverflowFixture();
  opening.nativeIndex=opening.port.FPortIndex=0;
  opening.wizardIndex=wizardIndex;
  opening.portTree.FIndex=null;
  opening.node.FIconCls='bg-vendor-icon-'+icon;
  crumbs[5].children[0].attrs.class=opening.node.FIconCls;
  const group=opening.portTree.ParentNode,wizardTree=page.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.Node.data.node;
  const collection={FParentNode:group,FItems:wizardIndex===0?[opening.portTree]:[{FModelNodePort:{}},opening.portTree]};
  group.FSubNodes=opening.portCollection=collection;opening.portTree.FCollection=collection;
  opening.nodeTree.FInputPortsRootNode=group;
  const components=new Map(crumbs.slice(5).map((e,i)=>{
   e.id='export-ancestry-'+i;e.attrs.id=e.id;
   return [e.id,{el:{dom:e},_node:{data:{node:[opening.nodeTree,group,opening.portTree,wizardTree][i]}}}];
  }));
  page.context.Ext={getCmp:id=>components.get(id)};
  const wizard=opening.wizard.FView.el.dom;
  page.document.querySelectorAll('[data-tid="MF;TF-5;WizrdMCF;TuneDataSourceMappingWizard;btnAddMappingColumn"]')[0].remove();
  const definition=mappingCoverageFixture(page);
  for(const e of page.document.all())if(e.attrs['data-tid']?.startsWith(definition.base))
   e.attrs['data-tid']=e.attrs['data-tid'].replace(definition.base,'MF;TF-5;WizrdMCF;TuneDataSourceMappingWizard;').replace('colDefaultUsageType_','colUsageType_');
  for(const e of [...definition.form.children]){e.remove();wizard.append(e);}
  definition.form.remove();
  page.context.innerWidth=1280;page.context.innerHeight=800;
  page.add('button','MF;TF-5;WizrdMCF;btnDone','Готово',undefined,wizard);
  for(const i of [5,6]){
   crumbs[i].style.display='none';crumbs[i].box={x:0,y:0,width:0,height:0};
   for(const icon of crumbs[i].children)icon.box={x:0,y:0,width:0,height:0};
  }
  page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[6]).attrs.class='maptree-icon-modelinputports';
  if(fault==='node')opening.node.FGuid='foreign';
  if(fault==='port')opening.port.FGuid='foreign';
  if(fault==='workflow')opening.workflow={};
  if(fault==='opening')preparation.inputPortOpenReceipts.clear();
  if(fault==='index')opening.port.FPortIndex=1;
  if(fault==='icon')crumbs[5].children[0].attrs.class='bg-vendor-icon-calcdata';
  if(fault==='caption')crumbs[7].ownText='Other source';
  if(fault==='folder')crumbs[6].ownText='Выходные порты';
  if(fault==='duplicate')page.add('a',crumbs[5].getAttribute('data-tid'),crumbs[5].ownText,crumbs[5].box,panel);
  if(fault==='sensitive')crumbs[5].attrs['aria-label']='password';
  if(fault==='hidden')panel.style.display='none';
  const result=await page.execute({mode:'observe',prepared_node_context:binding});
  assert.equal(result.output?.wizard?.input_port_context?.status==='observed',fault==='valid',fault);
  assert.equal(result.output?.ui?.elements.some(e=>e.allowed_actions.includes('finish_wizard'))??false,fault==='valid',fault);
  if(fault==='valid')assert.equal(result.output.prepared_node_context.input_port.wizard_index,wizardIndex);
  assert.deepEqual(page.events,[]);
 }
});

test('owned text export input observes its actual hidden data-source caption',async()=>{
  const {page,binding,expectedPort}=await exportInputPortOverflowFixture();
  const full=await page.execute({mode:'observe',prepared_node_context:binding});
  assert.equal(full.status,'SUCCEEDED',JSON.stringify(full.error));
  assert.equal(full.output.wizard.input_port_context.status,'observed');
  assert.equal(full.output.wizard.input_port_context.port_display_label,'Источник данных');
  assert.deepEqual(full.output.prepared_node_context.input_port,{...expectedPort,wizard_index:expectedPort.native_index});
  const narrow=await page.execute({mode:'observe',root_ref:full.output.wizard.root_ref,prepared_node_context:binding});
  assert.deepEqual(narrow.output.wizard.input_port_context,full.output.wizard.input_port_context);
  assert.equal(narrow.output.wizard.input_port_context.opening_verified,false);
  assert.deepEqual(page.events,[]);
});

test('text export input0 retains its hidden folder only with native input1 ownership',async()=>{
  for(const mode of ['valid','wrong_folder','wrong_icon','wrong_type','wrong_index','wrong_port','unbound','hidden_panel']) {
    const {page,binding,crumbs,panel,opening}=await exportInputPortOverflowFixture();
    crumbs[5].children[0].attrs.class=mode==='wrong_type'?'bg-vendor-icon-calcdata':'bg-vendor-icon-exporttextfile';
    crumbs[6].style.display='none';crumbs[6].box={x:0,y:0,width:0,height:0};
    page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[6]).attrs.class=mode==='wrong_icon'?'maptree-icon-modeloutputports':'maptree-icon-modelinputports';
    if(mode==='wrong_folder')crumbs[6].ownText='Выходные порты';
    if(mode==='wrong_index')opening.nativeIndex=0;
    if(mode==='wrong_port')opening.portIndex=1;
    if(mode==='hidden_panel')panel.style.display='none';
    const result=await page.execute({mode:'observe',...(mode==='unbound'?{}:{prepared_node_context:binding})});
    assert.equal(result.output?.wizard?.input_port_context?.status==='observed',mode==='valid',mode);
    assert.deepEqual(page.events,[],mode);
  }
});

test('hidden export input caption cannot replace native ownership or exact breadcrumb evidence',async()=>{
  for(const mode of ['unbound','missing_opening','duplicate_opening','foreign_node','foreign_port','foreign_workflow','foreign_engine',
    'wrong_port','wrong_caption','foreign_path','duplicate_crumb','duplicate_panel','hidden_panel','missing_icon','sensitive']) {
    const {page,binding,crumbs,panel,opening,preparation}=await exportInputPortOverflowFixture();
    if(mode==='missing_opening')preparation.inputPortOpenReceipts.clear();
    if(mode==='duplicate_opening')preparation.inputPortOpenReceipts.set('other',{...opening});
    if(mode==='foreign_node')opening.node.FGuid='foreign';
    if(mode==='foreign_port')opening.port.FGuid='foreign';
    if(mode==='foreign_workflow')opening.workflow={};
    if(mode==='foreign_engine')opening.enginePort={};
    if(mode==='wrong_port')opening.portIndex=1;
    if(mode==='wrong_caption')for(const crumb of crumbs.slice(7)) {
      crumb.attrs['data-tid']=crumb.attrs['data-tid'].replace('Источник_данных','Источник_данных_2');
      if(crumb===crumbs[7])crumb.ownText='Источник данных 2';
    }
    if(mode==='foreign_path')crumbs[7].attrs['data-tid']=crumbs[7].attrs['data-tid'].replace('TF-5','TF-3');
    if(mode==='duplicate_crumb')page.add('a',crumbs[7].getAttribute('data-tid'),crumbs[7].ownText,crumbs[7].box,panel);
    if(mode==='duplicate_panel')page.add('div',panel.getAttribute('data-tid'),'',panel.box);
    if(mode==='hidden_panel')panel.style.display='none';
    if(mode==='missing_icon')crumbs[8].children[0].remove();
    if(mode==='sensitive')crumbs[7].attrs['aria-label']='password';
    const result=await page.execute({mode:'observe',...(mode==='unbound'?{}:{prepared_node_context:binding})});
    if(['missing_opening','duplicate_opening','foreign_node','foreign_port','foreign_workflow','foreign_engine'].includes(mode))
      assert.equal(result.error?.code,'PREPARED_NODE_CONTEXT_CHANGED',mode);
    else assert.notEqual(result.output.wizard.input_port_context?.status,'observed',mode);
    assert.deepEqual(page.events,[],mode);
  }
});

async function restInputPortOverflowFixture() {
  // Request-data caption: Loginom Help, REST request / Input ports.
  // Overflow geometry comes from the existing export fixture, not a REST DOM capture.
  const fixture=await exportInputPortOverflowFixture();
  for(const [i,crumb] of fixture.crumbs.entries()) {
    crumb.attrs['data-tid']=crumb.attrs['data-tid'].replaceAll('Источник_данных','Источник_данных_запроса');
    if(i===7)crumb.ownText='Источник данных запроса';
  }
  fixture.crumbs[5].children[0].attrs.class='bg-vendor-icon-restclient';
  // REST's table input is logical input0 but native input2, after the
  // connection and variables. LAB-88/0352 confirmed that opening binding.
  fixture.opening.nativeIndex=2;fixture.opening.portTree.FIndex=2;fixture.opening.port.FPortIndex=2;
  return fixture;
}

test('D47b native REST input0/index2 keeps hidden node and folder context',async()=>{
 for(const mode of ['valid','missing_opening','foreign_port','wrong_port','wrong_native_index','wrong_icon','wrong_caption','foreign_path','hidden_panel','hidden_workflow','missing_icon','hidden_visibility','hidden_attribute','zero_opacity','secret_node','duplicate_icon','wrong_folder']){
  const {page,binding,crumbs,panel,opening,preparation}=await restInputPortOverflowFixture();
  opening.node.FIconCls='bg-vendor-icon-restclient';
  for(const i of [5,6]){crumbs[i].style.display='none';crumbs[i].box={x:0,y:0,width:0,height:0};for(const icon of crumbs[i].children)icon.box={x:0,y:0,width:0,height:0};}
  page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[6]).attrs.class='maptree-icon-modelinputports';
  if(mode==='missing_opening')preparation.inputPortOpenReceipts.clear();
  if(mode==='foreign_port')opening.port.FGuid='foreign';
  if(mode==='wrong_port')opening.portIndex=1;
  if(mode==='wrong_native_index'){opening.nativeIndex=1;opening.portTree.FIndex=1;opening.port.FPortIndex=1;}
  if(mode==='wrong_icon')crumbs[5].children[0].attrs.class='bg-vendor-icon-calcdata';
  if(mode==='wrong_caption')crumbs[7].ownText='Источник данных запроса 2';
  if(mode==='foreign_path')crumbs[7].attrs['data-tid']=crumbs[7].attrs['data-tid'].replace('TF-5','TF-3');
  if(mode==='hidden_panel')panel.style.display='none';
  if(mode==='hidden_workflow')crumbs[4].style.display='none';
  if(mode==='missing_icon')crumbs[8].children[0].remove();
  if(mode==='hidden_visibility')crumbs[5].style.visibility='hidden';
  if(mode==='hidden_attribute')crumbs[5].attrs.hidden='';
  if(mode==='zero_opacity')crumbs[5].style.opacity='0';
  if(mode==='secret_node')crumbs[5].attrs['aria-label']='password';
  if(mode==='duplicate_icon')page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[5]).attrs.class='bg-vendor-icon-restclient';
  if(mode==='wrong_folder')crumbs[6].ownText='Выходные порты';
  const result=await page.execute({mode:'observe',prepared_node_context:binding});
  if(result.status==='SUCCEEDED')assert.equal(result.output.wizard.input_port_context?.status==='observed',['valid','hidden_workflow'].includes(mode),mode);
  else assert.ok(!['valid','hidden_workflow'].includes(mode),mode);
  assert.deepEqual(page.events,[]);
 }
});

test('owned REST input recognizes its request-data caption in breadcrumb overflow',async()=>{
  const {page,binding}=await restInputPortOverflowFixture();
  const full=await page.execute({mode:'observe',prepared_node_context:binding});
  assert.equal(full.status,'SUCCEEDED',JSON.stringify(full.error));
  assert.equal(full.output.prepared_node_context.input_port.native_index,2);
  assert.equal(full.output.wizard.input_port_context.status,'observed');
  assert.equal(full.output.wizard.input_port_context.port_display_label,'Источник данных запроса');
  const narrow=await page.execute({mode:'observe',root_ref:full.output.wizard.root_ref,prepared_node_context:binding});
  assert.deepEqual(narrow.output.wizard.input_port_context,full.output.wizard.input_port_context);
  assert.deepEqual(page.events,[]);
});

test('REST overflow caption preserves exact input, icon, opening and navigation guards',async()=>{
  for(const mode of ['unbound','missing_opening','foreign_port','wrong_port','wrong_native_index','wrong_icon','wrong_caption','foreign_path','hidden_panel','missing_icon']) {
    const {page,binding,crumbs,panel,opening,preparation}=await restInputPortOverflowFixture();
    if(mode==='missing_opening')preparation.inputPortOpenReceipts.clear();
    if(mode==='foreign_port')opening.port.FGuid='foreign';
    if(mode==='wrong_port')opening.portIndex=1;
    if(mode==='wrong_native_index'){opening.nativeIndex=1;opening.portTree.FIndex=1;opening.port.FPortIndex=1;}
    if(mode==='wrong_icon')crumbs[5].children[0].attrs.class='bg-vendor-icon-calcdata';
    if(mode==='wrong_caption')for(const crumb of crumbs.slice(7)) {
      crumb.attrs['data-tid']=crumb.attrs['data-tid'].replace('Источник_данных_запроса','Источник_данных_запроса_2');
      if(crumb===crumbs[7])crumb.ownText='Источник данных запроса 2';
    }
    if(mode==='foreign_path')crumbs[7].attrs['data-tid']=crumbs[7].attrs['data-tid'].replace('TF-5','TF-3');
    if(mode==='hidden_panel')panel.style.display='none';
    if(mode==='missing_icon')crumbs[8].children[0].remove();
    const result=await page.execute({mode:'observe',...(mode==='unbound'?{}:{prepared_node_context:binding})});
    if(['missing_opening','foreign_port'].includes(mode))assert.equal(result.error?.code,'PREPARED_NODE_CONTEXT_CHANGED',mode);
    else assert.notEqual(result.output.wizard.input_port_context?.status,'observed',mode);
    assert.deepEqual(page.events,[],mode);
  }
});

test('input port context rejects foreign duplicated hidden and incomplete breadcrumb evidence',async()=>{
  for(const mode of ['wrong_wizard','hidden','duplicate','duplicate_panel','foreign','wrong_folder','caption_number','broken_chain','clipped','missing_icon','hidden_icon','foreign_tab','bounded']){
    const {page}=await inputPortContextFixture(mode),r=await page.observe();assert.notEqual(r.wizard.input_port_context?.status,'observed',mode);
  }
});

test('native process console joins bounded grids and keeps ownership and execution unverified',async()=>{
  const {readFileSync}=await import('node:fs');
  const source=JSON.parse(readFileSync(new URL('./fixtures/process-console-run15.json',import.meta.url),'utf8'));
  for(const mode of ['complete','sensitive_caption','hidden','overflow','record','unknown_state','duplicate','hidden_filter','foreign_bound','two_selected','unknown_menu']) {
    const page=new Page();page.context.innerWidth=1440;page.context.innerHeight=1000;
    const panel=page.add('div','ConsoleForm','',{x:48,y:397,width:1392,height:603});
    const grids=[];
    for(const g of source.grids) {
      const grid=page.add('div',g.attributes['data-tid'],'',g.rect,panel);grid.attrs.id=g.attributes.id;
      Object.assign(grid,{scrollTop:g.scroll.top,scrollLeft:g.scroll.left,clientWidth:g.scroll.clientWidth,clientHeight:g.scroll.clientHeight,scrollWidth:g.scroll.scrollWidth,scrollHeight:g.scroll.scrollHeight});
      const container=page.add('div',null,'',g.containers[0].rect,grid);container.attrs.class='x-grid-item-container';container.style.transform='none';
      for(const r of g.rows) {
        const row=page.add('table',null,'',r.rect,container);Object.assign(row.attrs,r.attributes,{class:'x-grid-item'});
        for(const c of r.cells){const cell=page.add('td',mode==='sensitive_caption'?c.attributes['data-tid'].replace('Root>','Root>Точные_токены_'):c.attributes['data-tid'],c.text,c.rect,row);cell.attrs.class=c.classes;}
      }
      grids.push({grid,container});
    }
    const portal=page.add('div','mnContextMenu','',{x:180,y:480,width:330,height:90});
    const showNode=page.add('div','mnContextMenu;mniShowNodeToProcess','Показать узел',{x:200,y:540,width:300,height:24},portal);
    grids[0].container.children.at(-1).attrs.class+=' x-grid-item-selected';
    const menu=page.add('div','mnContextMenu;mniShowCompletedProcesses','Отображать завершенные процессы',{x:200,y:500,width:300,height:24},portal);menu.attrs.class='x-menu-item-checked';
    if(mode==='two_selected')grids[0].container.children[0].attrs.class+=' x-grid-item-selected';
    if(mode==='unknown_menu')showNode.attrs['data-tid']='mnContextMenu;unknown';
    if(mode==='hidden')panel.style.display='none';
    if(mode==='overflow')grids[0].grid.scrollHeight++;
    if(mode==='record')grids[1].container.children[0].attrs['data-recordid']='foreign';
    if(mode==='foreign_bound')grids[1].container.children[0].attrs['data-boundview']='foreign';
    if(mode==='unknown_state')grids[1].container.children[0].children[1].attrs.class='bg-progress-ptpsUnknown';
    if(mode==='duplicate')page.add('td',grids[1].container.children[0].children[0].attrs['data-tid'],'100',undefined,panel);
    if(mode==='hidden_filter')menu.style.visibility='hidden';
    const native=await page.observe(),r=native.process_console;
    if(['hidden','overflow','record','foreign_bound','duplicate'].includes(mode)){assert.equal(r.status,'unobserved',mode);continue;}
    assert.equal(r.status,'rendered_process_inventory',mode);if(mode==='complete')assert.doesNotThrow(()=>createObservationPages().retain({status:'SUCCEEDED',operation_id:'process-read',output:native}));assert.equal(r.rows.length,19);assert.equal(r.top_groups.length,15);
    assert.equal(r.top_level_complete,mode!=='hidden_filter');const scoped=await page.execute({mode:'observe',root_ref:r.panel_ref});assert.equal(scoped.output.process_console.status,'rendered_process_inventory');assert.equal(scoped.output.process_console.top_level_complete,mode!=='hidden_filter');assert.equal(r.details_complete,false);assert.equal(r.execution_verified,false);assert.equal(r.owner_verified,false);
    assert.equal(r.rows[0].rendered_state,mode==='unknown_state'?'unknown':'completed');
    if(mode==='two_selected')assert.equal(native.ui.elements.filter(e=>e.process_menu).length,0);
    if(mode==='unknown_menu'){const roots=await page.execute({mode:'observe',discover_roots:true});assert.equal(roots.output.ui.elements.some(e=>e.tid==='mnContextMenu'),false);}
    if(mode==='complete') {
      const control=native.ui.elements.find(e=>e.process_row?.record_id===r.rows.at(-1).record_id);assert.ok(control);assert.deepEqual(control.allowed_actions,['click','right_click','press']);assert.equal(control.signature.process_row.path,r.rows.at(-1).path);
      const roots=await page.execute({mode:'observe',discover_roots:true});const menuRoot=roots.output.ui.elements.find(e=>e.tid==='mnContextMenu');assert.ok(menuRoot);
      const read=await page.execute({mode:'observe',root_ref:menuRoot.ref});const item=read.output.ui.elements.find(e=>e.tid==='mnContextMenu;mniShowNodeToProcess');assert.ok(item?.process_menu);assert.equal(item.process_menu.process.record_id,r.rows.at(-1).record_id);assert.equal(item.process_menu.opening_verified,false);assert.deepEqual(item.allowed_actions,['click','press','show_process_node']);
    }
  }
});

let lostBox='msgbox';
function lostLinksPrompt(page,mode='lost_links') {
  const prompt=page.add('div',null,'',{x:410,y:331,width:459,height:138});prompt.attrs.class='x-window';
  page.add('h1',null,mode==='lost_links_title'?'Другой вопрос':'Loginom '+build,undefined,prompt).attrs.role='heading';
  page.add('span',null,mode==='lost_links_text'?'Удалить выбранные поля?':'Обнаружены связи с несуществующими объектами. Вы хотите удалить все потерянные связи и продолжить?',undefined,prompt);
  for(const [name,label,x] of [['yes','Удалить и продолжить',480],['no','Не удалять и продолжить',620],['cancel','Отмена',780]]){
    const button=page.add('button',lostBox+';tlb;'+name,mode==='lost_links_button'&&name==='yes'?'Продолжить':label,{x,y:430,width:120,height:28},prompt);
    if(mode==='lost_links_disabled'&&name==='yes')button.disabled=true;
    if(mode==='lost_links_duplicate'&&name==='yes')page.add('button',lostBox+';tlb;yes',label,button.box,prompt);
  }
  return prompt;
}

for(const box of ['msgbox','msgbox-1'])test('saved Join Next preserves links only for its exact owned question, with no repeated gesture'+(box==='msgbox'?'':' [numbered '+box+', D48b]'),async()=>{lostBox=box;try{
 for(const fault of ['none','delayed','no-private-read','other-question','foreign-node','foreign-owner','busy','lost-reply','repeat','epoch']){
  const clock=fixtureClock(),page=new Page({clock:clock.Date}),c=wizardStepFixture(page);
  c.form.box={x:48,y:71,width:1232,height:729};c.button.box={x:1208,y:380,width:64,height:64};
  page.app.Version='7.4.2';
  page.context.innerWidth=1280;page.context.innerHeight=800;page.viewportSize=()=>({width:1280,height:800});
  c.marker.attrs['data-tid']=c.base+';TuneDataSourceInputPortWizard;btnAddMappingColumn';
  const panel=page.add('div','MF;TF-1;NavigationBar;NavigationPanel','',{x:48,y:35,width:1232,height:36});let path='';
  for(const [label,icon] of [['Сервер',''],['Пакеты',''],['Package1',''],['Модуль1',''],['Сценарий','maptree-icon-workflow'],['Join','bg-vendor-icon-joindata'],['Настройка','maptree-icon-wizard']]){
   path+=(path?'>':'')+label;const crumb=page.add('a','MF;TF-1;cnrNaviMode;b.s_'+path,label,{x:50+panel.children.length*100,y:40,width:90,height:22},panel);
   if(icon)page.add('span',null,'',undefined,crumb).attrs.class=icon;
  }
  let prompt,clicks=0,pendingPrompt=false;
  const native=async()=>({verified:true,document_id:'doc',workflow_id:'wf',node_id:fault==='foreign-node'&&prompt?'other':'node',surface:'wizard',tid:c.base});
  const execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:'7.4.2',expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},...options},native));
  const snapshot=(await execute({mode:'observe'})).output;
  assert.equal(snapshot.wizard.owner_context.status,'observed');
  const next=snapshot.ui.elements.find(e=>e.wizard_step);
  const showPrompt=()=>{prompt=lostLinksPrompt(page,fault==='other-question'?'lost_links_text':'lost_links');
    prompt.children[0].ownText='Loginom 7.4.2';
    c.form.attrs.class='bg-mask-message';
    if(fault==='foreign-owner')panel.children.at(-2).ownText='Other';
    if(fault==='busy')page.add('div',null,'Loading').attrs.class='x-mask-msg';
  };
  const click=page.mouse.click;page.mouse.click=async(...args)=>{
   await click(...args);clicks++;
   if(clicks===1){if(fault==='delayed')pendingPrompt=true;else showPrompt();}
   else{
    const no=page.document.querySelectorAll('[data-tid="'+lostBox+';tlb;no"]')[0];
    assert.ok(args[0]>=no.box.x&&args[0]<=no.box.x+no.box.width,'must answer No, never delete links');
    if(fault==='lost-reply')throw Error('Lost No reply');
    if(fault==='repeat')return;
    prompt.remove();c.form.attrs.class='';c.marker.remove();page.add('div',c.base+';JoinDataWizard;grdSourceColumns;tbl','',undefined,c.form);
   }
  };
  page.waitForTimeout=async ms=>{clock.advance(ms);if(pendingPrompt){pendingPrompt=false;showPrompt();}};
  if(fault==='epoch'){
   const evaluate=page.evaluate.bind(page);page.evaluate=(fn,arg)=>{
    if(prompt&&fn.toString().includes('state.captureMutations(state.observer.takeRecords());')&&fn.toString().includes('return {document:state.epoch'))
     page.mutationObserver.pending.push({type:'attributes',target:prompt,attributeName:'class'});
    return evaluate(fn,arg);
   };
  }
  const result=await execute({mode:'act',operation_id:'saved-next',snapshot,action:{verb:'wizard_step',ref:next.ref,expected_stage:'join'},
   ...(fault==='no-private-read'?{}:{preserve_join_mapping:true})});
  assert.equal(result.status,['none','delayed'].includes(fault)?'SUCCEEDED':'AMBIGUOUS',fault+JSON.stringify(result.error));
  assert.equal(clicks,['none','delayed','lost-reply','repeat'].includes(fault)?2:1,fault);
  if(['none','delayed'].includes(fault))assert.equal(result.output.wizard.stage,'join');
  assert.equal(result.trace.filter(e=>e.event==='saved_join_mapping_preserved').length,['none','delayed','repeat'].includes(fault)?1:0,fault);
 }
}finally{lostBox='msgbox';}});
for(const box of ['msgbox','msgbox-1'])test('LAB-2775 union Next answers only the exact owned lost-links question, with a new budget for Yes'+(box==='msgbox'?'':' [numbered '+box+', D48b]'),async()=>{lostBox=box;try{
 for(const fault of ['none','delayed','no-policy','other-question','foreign-node','foreign-owner','port','busy','lost-reply','repeat','epoch','own-budget','operation-deadline','yes-deadline']){
  const timed=['own-budget','operation-deadline','yes-deadline'].includes(fault);
  const clock=fixtureClock(),page=new Page({clock:clock.Date}),c=wizardStepFixture(page);
  c.form.box={x:48,y:71,width:1232,height:729};c.button.box={x:1208,y:380,width:64,height:64};
  page.app.Version='7.4.2';page.context.innerWidth=1280;page.context.innerHeight=800;page.viewportSize=()=>({width:1280,height:800});
  c.marker.attrs['data-tid']=c.base+';DerivedVariablesMappingEngineOutputPortWizard;btnAutoSyncThroughColumns';
  const panel=page.add('div','MF;TF-1;NavigationBar;NavigationPanel','',{x:48,y:35,width:1232,height:36});let path='';
  for(const [label,icon] of [['Сервер',''],['Пакеты',''],['Package1',''],['Модуль1',''],['Сценарий','maptree-icon-workflow'],['Union','bg-vendor-icon-unionvariables'],['Настройка','maptree-icon-wizard']]){
   path+=(path?'>':'')+label;const crumb=page.add('a','MF;TF-1;cnrNaviMode;b.s_'+path,label,{x:50+panel.children.length*100,y:40,width:90,height:22},panel);if(icon)page.add('span',null,'',undefined,crumb).attrs.class=icon;
  }
  let prompt,clicks=0,pendingPrompt=false;
  const native=async()=>({verified:true,document_id:'doc',workflow_id:'wf',node_id:fault==='foreign-node'&&prompt?'other':'node',surface:'wizard',tid:c.base,...(fault==='port'?{input_port:{port:0}}:{})});
  const execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:'7.4.2',expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},...options},native));
  const snapshot=(await execute({mode:'observe'})).output,next=snapshot.ui.elements.find(e=>e.wizard_step);
  const showPrompt=()=>{prompt=lostLinksPrompt(page,fault==='other-question'?'lost_links_text':'lost_links');prompt.children[0].ownText='Loginom 7.4.2';c.form.attrs.class='bg-mask-message';
   if(fault==='foreign-owner')panel.children.at(-2).ownText='Other';if(fault==='busy')page.add('div',null,'Loading').attrs.class='x-mask-msg';};
  const click=page.mouse.click;page.mouse.click=async(...args)=>{
   await click(...args);clicks++;
   if(clicks===1){
    if(timed)clock.advance(19000);
    if(fault==='delayed')pendingPrompt=true;else showPrompt();
   }
   else{const yes=page.document.querySelectorAll('[data-tid="'+lostBox+';tlb;yes"]')[0];assert.ok(args[0]>=yes.box.x&&args[0]<=yes.box.x+yes.box.width,'authorized answer must be Yes');
    if(fault==='lost-reply')throw Error('Lost Yes reply');if(fault==='repeat')return;
    if(timed)clock.advance(fault==='yes-deadline'?21000:2000);
    prompt.remove();c.form.attrs.class='';c.marker.remove();page.add('div',c.base+';DoneWizard;edtDisplayName','',undefined,c.form);}
  };
  page.waitForTimeout=async ms=>{clock.advance(ms);if(pendingPrompt){pendingPrompt=false;showPrompt();}};
  if(fault==='epoch'){const evaluate=page.evaluate.bind(page);page.evaluate=(fn,arg)=>{if(prompt&&fn.toString().includes('state.captureMutations(state.observer.takeRecords());')&&fn.toString().includes('return {document:state.epoch'))page.mutationObserver.pending.push({type:'attributes',target:prompt,attributeName:'class'});return evaluate(fn,arg);};}
  const result=await execute({mode:'act',operation_id:'union-next',snapshot,action:{verb:'wizard_step',ref:next.ref,expected_stage:'done'},
   ...(timed?{opening_timeout_ms:fault==='operation-deadline'?20000:fault==='yes-deadline'?45000:30000}:{}),
   ...(fault==='no-policy'?{}:{variables_union_input_change:true})});
  const success=['none','delayed','own-budget'].includes(fault);
  assert.equal(result.status,success?'SUCCEEDED':'AMBIGUOUS',fault+JSON.stringify(result.error));
  if(success)assert.equal(result.output.wizard.stage,'done',fault);
  if(timed)assert.ok(clock.Date.now()>=21000,fault);
  if(fault==='operation-deadline')assert.equal(result.error.code,'UI_DEADLINE_EXCEEDED');
  if(fault==='yes-deadline')assert.equal(result.error.code,'WIZARD_STEP_NOT_CONFIRMED');
  assert.equal(clicks,timed||['none','delayed','lost-reply','repeat'].includes(fault)?2:1,fault);
  assert.equal(result.trace.filter(e=>e.event==='wizard_lost_links_deleted').length,timed||['none','delayed','repeat'].includes(fault)?1:0,fault);
 }
}finally{lostBox='msgbox';}});
test('union continues the observed unmapped-variable warning with one fresh Next after its only Yes',async()=>{
 for(const fault of ['none','no-policy','warning-without-yes','other-warning','missing-error','wrong-next-tip','foreign-owner','foreign-node','changed-epoch','second-question','still-warning','lost-next-reply']){
  const clock=fixtureClock(),page=new Page({clock:clock.Date}),c=wizardStepFixture(page);
  c.form.box={x:48,y:71,width:1232,height:729};c.button.box={x:1208,y:380,width:64,height:64};
  page.app.Version='7.4.2';page.context.innerWidth=1280;page.context.innerHeight=800;page.viewportSize=()=>({width:1280,height:800});
  c.marker.attrs['data-tid']=c.base+';DerivedVariablesMappingEngineOutputPortWizard;btnAutoSyncThroughColumns';
  const panel=page.add('div','MF;TF-1;NavigationBar;NavigationPanel','',{x:48,y:35,width:1232,height:36});let path='';
  for(const [label,icon] of [['Сервер',''],['Пакеты',''],['Package1',''],['Модуль1',''],['Сценарий','maptree-icon-workflow'],['Union','bg-vendor-icon-unionvariables'],['Настройка','maptree-icon-wizard']]){
   path+=(path?'>':'')+label;const crumb=page.add('a','MF;TF-1;cnrNaviMode;b.s_'+path,label,{x:50+panel.children.length*100,y:40,width:90,height:22},panel);if(icon)page.add('span',null,'',undefined,crumb).attrs.class=icon;
  }
  let prompt,clicks=0,answered=false,error;
  const native=async()=>({verified:true,document_id:'doc',workflow_id:'wf',node_id:fault==='foreign-node'&&answered?'other':'node',surface:'wizard',tid:c.base});
  const execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:'7.4.2',expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},...options},native));
  const snapshot=(await execute({mode:'observe'})).output,next=snapshot.ui.elements.find(e=>e.wizard_step);
  page.context.Ext={getCmp:id=>{const element=page.document.all().find(e=>e.id===id);return element?{el:{dom:element}}:undefined;}};
  c.button.id='union-native-next';c.form.checkVisibility=()=>true;c.button.checkVisibility=()=>true;
  const showWarning=()=>{
    if(fault!=='missing-error'){error=page.add('button',c.base+';btnError','',{x:52,y:71,width:66,height:64},c.form);error.id='union-native-error';
     error.checkVisibility=()=>true;error.attrs['data-qtip']=fault==='other-warning'?'Не удалось соединиться с сервером':'1. Выходной переменной amount не сопоставлена входная переменная\n2. Выходной переменной Ноль не сопоставлена входная переменная';}
    c.button.attrs['data-qtip']=fault==='wrong-next-tip'?'Далее':'Всё равно далее';
    if(fault==='foreign-owner')panel.children.at(-2).ownText='Other';
  };
  const click=page.mouse.click;page.mouse.click=async(...args)=>{
   await click(...args);clicks++;
   if(clicks===1){
    if(fault==='warning-without-yes'){showWarning();return;}
    prompt=lostLinksPrompt(page);prompt.children[0].ownText='Loginom 7.4.2';c.form.attrs.class='bg-mask-message';
   }else if(clicks===2&&fault!=='warning-without-yes'){
    const yes=page.document.querySelectorAll('[data-tid="'+lostBox+';tlb;yes"]')[0];assert.ok(args[0]>=yes.box.x&&args[0]<=yes.box.x+yes.box.width);
    answered=true;prompt.remove();c.form.attrs.class='';showWarning();
   }else{
    assert.ok(args[0]>=c.button.box.x&&args[0]<=c.button.box.x+c.button.box.width,'repeat only the same native Next');
    if(fault==='lost-next-reply')throw Error('Lost second Next reply');
    if(fault==='second-question'){prompt=lostLinksPrompt(page);prompt.children[0].ownText='Loginom 7.4.2';c.form.attrs.class='bg-mask-message';return;}
    if(fault==='still-warning')return;
    c.marker.remove();error?.remove();page.add('div',c.base+';DoneWizard;edtDisplayName','',undefined,c.form);
   }
  };
  page.waitForTimeout=async ms=>clock.advance(ms);
  if(fault==='changed-epoch'){const evaluate=page.evaluate.bind(page);page.evaluate=(fn,arg)=>{if(answered&&fn.toString().includes('state.captureMutations(state.observer.takeRecords());')&&fn.toString().includes('return {document:state.epoch'))page.mutationObserver.pending.push({type:'attributes',target:c.form,attributeName:'class'});return evaluate(fn,arg);};}
  const result=await execute({mode:'act',operation_id:'union-warning-next',snapshot,action:{verb:'wizard_step',ref:next.ref,expected_stage:'done'},...(fault==='no-policy'?{}:{variables_union_input_change:true})});
  const repeated=['none','second-question','still-warning','lost-next-reply'].includes(fault);
  assert.equal(result.status,fault==='none'?'SUCCEEDED':'AMBIGUOUS',fault+JSON.stringify(result.error));
  assert.equal(clicks,repeated?3:['no-policy','warning-without-yes'].includes(fault)?1:2,fault);
  assert.equal(result.trace.filter(e=>e.event==='wizard_lost_links_deleted').length,['no-policy','warning-without-yes'].includes(fault)?0:1,fault);
  assert.equal(result.trace.filter(e=>e.event==='variables_union_next_repeated_after_lost_links').length,repeated&&fault!=='lost-next-reply'?1:0,fault);
 }
});
async function inputPortFinishFixture(mode='valid') {
  const clock=fixtureClock(),f=await inputMappingLiveFixture(false,clock.Date),{page,owner,base,nodes}=f;
  const joinCaption=mode.startsWith('join_caption');
  const joinIcon=mode==='join_caption_other_component'?'bg-vendor-icon-calcdata':'bg-vendor-icon-joindata';
  const {inputPortBreadcrumbs}=await import('./input-port-breadcrumbs.fixture.mjs');
  const panel=page.add('div','MF;TF-5;NavigationBar;NavigationPanel','',{x:48,y:35,width:1392,height:36});
  const crumbs=inputPortBreadcrumbs.map((n,i)=>{
    const multiline=mode==='multiline';
    const tid=joinCaption?n.tid.replace('Revenue','Слияние'):multiline?n.tid.replace('Revenue','Duplicates:__in:_Key_Sub'):n.tid;
    const caption=joinCaption?n.label.replace('Revenue','Слияние'):multiline&&i===5?'Duplicates: in: Key, Sub':n.label;
    const crumb=page.add('a',tid,caption,n.rect,panel),icon={4:'maptree-icon-workflow',5:joinCaption?joinIcon:'bg-vendor-icon-calcdata',8:'maptree-icon-wizard'}[i];
    if(icon)page.add('span',null,'',{x:n.rect.x+1,y:n.rect.y+1,width:16,height:16},crumb).attrs.class=icon;return crumb;
  });
  const done=page.add('button','MF;TF-5;WizrdMCF;btnDone','Готово',{x:1300,y:950,width:100,height:25},owner);
  if(mode==='missing_context')crumbs[7].remove();
  if(mode==='missing_mapping')nodes.get(base+'colSourceName_Region').remove();
  if(mode==='duplicate_done')page.add('button',done.attrs['data-tid'],'Готово',done.box,owner);
  let graph,node,label,toast,loading,prompt,waits=0;
  const click=page.mouse.click;page.mouse.click=async(...args)=>{
    await click(...args);if(mode==='still_open')return;
    if(mode.startsWith('lost_links')){
      if(!prompt){
        prompt=lostLinksPrompt(page,mode);
        if(mode==='lost_links_workflow')crumbs[4].ownText='Другой сценарий';
        if(mode==='lost_links_mask')page.add('div',null,'Загрузка').attrs.class='x-mask-msg';
        return;
      }
      if(mode==='lost_links_lost_reply')throw Error('Lost confirmation reply');
      if(mode==='lost_links_repeat')return;
      prompt.remove();
    }
    owner.remove();for(const c of crumbs.slice(5))c.remove();
    if(mode==='wrong_workflow'||mode==='join_caption_foreign_workflow')crumbs[4].ownText='Другой сценарий';
    graph=page.add('div','MF;TF-5;ModelForm;cmpDiagram','',{x:48,y:71,width:1392,height:929});
    const key=joinCaption?'Левое':mode==='wrong_node'?'Other':mode==='multiline'?'Duplicates:__in:_Key_Sub':mode.startsWith('suffix')?'Revenue@1':'Revenue';node=page.add('g','MF;TF-5;Graph;'+key,'',{x:100,y:200,width:150,height:80},graph);
    label=page.add('span','MF;TF-5;Graph;'+key+';Label;Label',mode==='multiline'?'Duplicates:in: Key, Sub':key,{x:110,y:220,width:120,height:30},node);
    if(mode==='join_caption_other_text')label.ownText='Правое';
    if(mode.startsWith('suffix')){label.ownText='Revenue';const other=page.add('g','MF;TF-5;Graph;Revenue','',{x:300,y:200,width:150,height:80},graph);page.add('span','MF;TF-5;Graph;Revenue;Label;Label','Revenue',{x:310,y:220,width:120,height:30},other);}
    if(mode.startsWith('ellipsis'))label.ownText=mode==='ellipsis_wrong_text'?'Other…':'Reve…';
    if(mode==='duplicate_node')page.add('g','MF;TF-5;Graph;'+key,'',node.box,graph);
    if(['toast','foreign_toast','permanent_toast'].includes(mode)){toast=page.add('div',mode==='foreign_toast'?'foreign':'toast','Сохранено',{x:1000,y:800,width:300,height:75});toast.attrs.role='dialog';}
    if(mode==='mask')page.add('div','mask','Загрузка').attrs.class='x-mask-msg';
  };
  page.waitForTimeout=async ms=>{clock.advance(ms+(mode==='late_loading_long'?5000:0));waits++;if(mode==='toast'&&waits===3)toast.remove();
    if(mode.startsWith('late_loading')&&waits===2){loading=page.add('div','late-loading','Загрузка');loading.attrs.class='x-mask-msg';}
    if(mode.startsWith('late_loading')&&mode!=='late_loading_permanent'&&waits===(mode==='late_loading_long'?10:4))loading.remove();
    if(mode==='late_loading_foreign_workflow'&&waits===3)crumbs[4].ownText='Другой сценарий';
    if(mode==='late_body'&&waits===2){node.remove();node=page.add('g','MF;TF-5;Graph;Revenue','',{x:100,y:200,width:150,height:80},graph);label=page.add('span','MF;TF-5;Graph;Revenue;Label;Label','Revenue',{x:110,y:220,width:120,height:30},node);}
    if(mode==='churn')page.mutationObserver.pending.push({type:'attributes',target:node,attributeName:'style'});
    if(mode==='late_tab'&&waits===2)page.tab.attrs['data-tid']='MF;cntMain;cntWorkspace;Workspace;t.br;tb-2';
  };
  if((mode.startsWith('ellipsis')&&mode!=='ellipsis_unbound')||mode.startsWith('suffix')||mode.startsWith('late_loading')||mode.startsWith('lost_links_native'))page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
    {expected_build:build,expected_origin:origin,...(mode==='late_loading_long'?{settlement_timeout_ms:120000}:{}),prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-5',navigation_path:[]}},...options},
    async()=>({verified:true,node_id:mode==='suffix_wrong_id'||mode==='late_loading_foreign_node'&&waits>=3||mode==='lost_links_native_foreign'&&prompt?'other':'node',surface:graph?'graph':'wizard',tid:graph?(mode==='ellipsis_wrong_body'?'foreign':node.attrs['data-tid']):'MF;TF-5;WizrdMCF',...(!graph?{input_port:{direction:'input',port:0}}:{})})));
  if(joinCaption)page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
    {expected_build:build,expected_origin:origin,join_design_title:NODE_TYPES['transform.join_data'].title,
      prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-5',navigation_path:[]}},...options},
    async()=>({verified:true,document_id:'doc',workflow_id:'flow',node_id:graph&&mode==='join_caption_foreign_node'?'foreign':'node',
      surface:graph?'graph':'wizard',tid:graph?node.attrs['data-tid']:'MF;TF-5;WizrdMCF',
      ...(graph?{}:{input_port:{direction:'input',port:0,native_index:0,port_guid:'input-0',opening_operation_id:'open-input',node_icon_class:joinIcon},
        navigation_node:{tid:crumbs[5].attrs['data-tid'],label:'Слияние'}})})));
  return {...f,done,crumbs,waits:()=>waits};
}

test('D52b2/b3 native graph keeps the long workflow path before opening input0',async()=>{
 // l427f-d52b2:903 and l427f-d52b3:949 precede the input0 opening.
 // Native graph/node are verified; the journal does not include crumb geometry.
 for(const run of ['d52b2','d52b3'])for(const hidden of [0,1,2,3,4])for(const fault of ['none','visible_label','path','duplicate','visibility','opacity','attribute','icon','panel','native','node','unbound']){
  const page=new Page({clock:fixtureClock().Date}),prefix='MF;TF-1';
  const guid=run==='d52b2'?'9f9356ac-f499-4b3d-b4f0-512d723ff69a':'d2eba62e-ff33-4092-bb77-93dffba4109d';
  const label=run==='d52b2'?'Количество точек в группе':'Число точек по группам';
  const panel=page.add('div',prefix+';NavigationBar;NavigationPanel','',{x:0,y:30,width:1000,height:40});
  const labels=['Сервер','Пакеты','l427f_'+run+'_Проверка_длинного_пути_пакета_кластеризации_и_повторной_настройки_входного_порта_после_сох','Модуль1','Сценарий'];
  const crumbs=labels.map((label,i)=>page.add('a',prefix+';cnrNaviMode;b.s_'+labels.slice(0,i+1).join('>'),label,{x:10+i*100,y:40,width:90,height:20},panel));
  const icon=page.add('span',null,'',{x:415,y:41,width:16,height:16},crumbs[4]);icon.attrs.class='maptree-icon-workflow';
  const path=crumbs.map(c=>({tid:c.attrs['data-tid'],label:c.textContent.trim()}));
  crumbs[hidden].style.display='none';crumbs[hidden].box={x:0,y:0,width:0,height:0};
  const body=page.add('g',prefix+';Graph;'+label.replaceAll(' ','_'),'',{x:100,y:200,width:60,height:60});
  page.add('span',body.attrs['data-tid']+';Label;Label',label,{x:90,y:170,width:100,height:20},body);
  page.add('g',body.attrs['data-tid']+';Setting','',{x:130,y:205,width:20,height:20},body.parentElement);
  const model=page.graphModels.get(body.parentElement),native=model.byTid.get(body.attrs['data-tid']);native.FGuid=guid;native.FIconCls='bg-vendor-icon-groupdata';
  if(fault==='visible_label')crumbs[(hidden+1)%5].ownText+=' foreign';
  if(fault==='path')path[hidden].tid+='-foreign';
  if(fault==='duplicate')page.add('a',crumbs[hidden].attrs['data-tid'],crumbs[hidden].ownText,crumbs[hidden].box,panel);
  if(fault==='visibility')crumbs[hidden].style.visibility='hidden';
  if(fault==='opacity')crumbs[hidden].style.opacity='0';
  if(fault==='attribute')crumbs[hidden].attrs.hidden='';
  if(fault==='icon'){crumbs[4].style.display='none';crumbs[4].box={x:0,y:0,width:0,height:0};icon.style.visibility='hidden';}
  if(fault==='panel')panel.style.display='none';
  if(fault==='native')model.model.FDiagram.FmxGraph.container={};
  const options={expected_build:build,expected_origin:origin,mode:'observe',...(fault==='unbound'?{}:{prepared_node_context:{node:{node_id:guid},workflow_ref:{prefix,navigation_path:path}}})};
  const result=clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,options,
   async()=>({verified:true,document_id:'doc',workflow_id:'flow',node_id:fault==='node'?'foreign':guid,surface:'graph',tid:body.attrs['data-tid']})));
  const accepted=fault==='none';
  assert.equal(result.output.workflow_navigation?.status==='observed',accepted,run+':'+hidden+':'+fault);
  assert.equal(JSON.stringify(result.output.navigation_context?.path)===JSON.stringify(path),accepted,run+':'+hidden+':'+fault);
  if(fault!=='unbound')assert.equal(result.output.ui.elements.find(e=>e.tid===body.attrs['data-tid']+';Setting')?.allowed_actions.includes('begin_wizard')===true,accepted,run+':'+hidden+':'+fault);
  if(accepted){
   assert.ok(result.output.ui.elements.find(e=>e.tid===body.attrs['data-tid']+';Setting').allowed_actions.includes('open_wizard'),JSON.stringify(result.output.ui.elements.find(e=>e.tid===body.attrs['data-tid']+';Setting')));
   assert.ok(result.output.ui.elements.filter(e=>e.tid===crumbs[hidden].attrs['data-tid']).every(e=>!e.allowed_actions.length));
   const narrow=clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,{...options,root_ref:result.output.graph_identity.container_ref},
    async()=>({verified:true,document_id:'doc',workflow_id:'flow',node_id:guid,surface:'graph',tid:body.attrs['data-tid']})));
   assert.deepEqual(narrow.output.navigation_context.path,path);
  }
  assert.deepEqual(page.events,[]);
 }
});

test('D52b input0 Done retains its exact hidden workflow ancestor through one native graph return',async()=>{
 for(const fault of ['none','node','workflow','visibility','icon','guid','opening']){
  const {page,owner,crumbs}=await inputPortFinishFixture();
  const path=crumbs.slice(0,5).map(c=>({tid:c.attrs['data-tid'],label:c.textContent.trim()}));
  crumbs[4].style.display='none';crumbs[4].box={x:0,y:0,width:0,height:0};crumbs[4].children[0].box={x:0,y:0,width:0,height:0};
  page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-5',navigation_path:path}},...options},
   async()=>({verified:true,document_id:'doc',workflow_id:'flow',node_id:!owner.isConnected&&fault==='node'?'foreign':'node',surface:owner.isConnected?'wizard':'graph',tid:owner.isConnected?'MF;TF-5;WizrdMCF':'MF;TF-5;Graph;Revenue',
    ...(owner.isConnected?{input_port:{direction:'input',port:0,native_index:0,port_guid:fault==='guid'?'':'input-0',opening_operation_id:fault==='opening'?'':'open-input',node_icon_class:'bg-vendor-icon-calcdata'},navigation_node:{tid:crumbs[5].attrs['data-tid'],label:crumbs[5].textContent.trim()}}:{})})));
  const snapshot=await page.observe(),done=snapshot.ui.elements.find(e=>e.wizard_finish?.mode==='input_port');
  if(['guid','opening'].includes(fault)){assert.equal(done,undefined,fault);continue;}
  assert.ok(done,fault);
  const click=page.mouse.click;page.mouse.click=async(...args)=>{
   await click(...args);
   if(fault==='workflow')crumbs[4].ownText='Другой сценарий';
   if(fault==='visibility')crumbs[4].style.visibility='hidden';
   if(fault==='icon')crumbs[4].children[0].style.visibility='hidden';
  };
  const r=await page.act({verb:'finish_wizard',ref:done.ref},snapshot);
  assert.equal(r.status,fault==='none'?'SUCCEEDED':'AMBIGUOUS',fault+JSON.stringify(r.error));
  assert.equal(page.events.filter(e=>e==='click').length,1,fault);
  assert.equal(r.trace.some(e=>e.event==='input_port_finish_verified'),fault==='none',fault);
 }
});

test('typed input-port finish is offered only with full mapping and exact owner evidence',async()=>{
  for(const mode of ['valid','missing_context','missing_mapping','duplicate_done']){
    const {page}=await inputPortFinishFixture(mode),r=await page.observe();
    const done=r.ui.elements.filter(e=>e.wizard_finish?.mode==='input_port');
    if(mode==='valid'){
      assert.equal(done.length,1);assert.ok(done[0].allowed_actions.includes('finish_wizard'));
      assert.deepEqual(Object.keys(done[0].wizard_finish).sort(),['mode','node_ref','port_ref','root_ref']);
      assert.ok(JSON.stringify(done[0].wizard_finish).length<256);
    } else assert.equal(done.length,0,mode);
  }
});

test('typed input-port finish uses one gesture and quiet exact graph return without applied claims',async()=>{
  for(const mode of ['valid','multiline','late_body','wrong_node','wrong_workflow','still_open','mask','duplicate_node','churn','late_tab','ellipsis_bound','ellipsis_unbound','ellipsis_wrong_body','ellipsis_wrong_text','suffix_bound','suffix_wrong_id']){
    const {page,waits}=await inputPortFinishFixture(mode),snapshot=await page.observe();
    const done=snapshot.ui.elements.find(e=>e.wizard_finish?.mode==='input_port');assert.ok(done,mode);
    const result=await page.act({verb:'finish_wizard',ref:done.ref},snapshot),success=['valid','multiline','late_body','ellipsis_bound','suffix_bound'].includes(mode);
    assert.equal(result.status,success?'SUCCEEDED':'AMBIGUOUS',mode+JSON.stringify(result.error));
    assert.equal(page.events.filter(e=>e==='click').length,1,mode);
    const event=result.trace.find(e=>e.event==='input_port_finish_verified');assert.equal(!!event,success,mode);
    assert.ok(!result.trace.some(e=>e.event==='wizard_finish_graph_verified'));
    if(success){assert.equal(event.wizard_root_ref,snapshot.wizard.root_ref);assert.equal(event.control_ref,done.ref);
      assert.deepEqual(event.port_path,snapshot.wizard.input_port_context.port_path);
      assert.equal(event.reopen_required,true);assert.equal(event.settings_applied,false);assert.equal(event.source_identity_verified,false);
      assert.equal(result.trace.find(e=>e.event==='input_port_finish_settled').quiet_samples,3);
    }
    if(mode==='late_body')assert.equal(waits(),5);if(mode==='churn')assert.equal(waits(),12);
  }
});

for(const fault of ['none','foreign node','foreign workflow','other component','other title']){
  test('LAB-2082 opens the bound Join wizard from its automatic graph caption: '+fault,async()=>{
    const icon=fault==='other component'?'bg-vendor-icon-calcdata':'bg-vendor-icon-joindata';
    const {page,tid,body,node}=scriptGraphFixture('Левое',icon),prefix='MF;TF-1';
    node.FGuid='node';
    const panel=page.add('div',prefix+';NavigationBar;NavigationPanel');
    const crumbs=['Сервер','Пакеты','Package1','Модуль1','Сценарий'];
    const breadcrumb=prefix+';cnrNaviMode;b.s_';
    crumbs.forEach((label,i)=>{
      const element=page.add('a',breadcrumb+crumbs.slice(0,i+1).join('>'),label,undefined,panel);
      if(i===4)page.add('span',null,'',undefined,element).attrs.class='maptree-icon-workflow';
    });
    let opened=false;
    const binding=async()=>({verified:true,document_id:'doc',workflow_id:'flow',node_id:opened&&fault==='foreign node'?'foreign':'node',
      surface:opened?'wizard':'graph',tid:opened?prefix+';WizrdMCF':tid,...(opened?{}:{locked:false})});
    page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
      {expected_build:build,expected_origin:origin,join_design_title:NODE_TYPES['transform.join_data'].title,
        prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix,navigation_path:[]}},...options},binding));
    const snapshot=await page.observe();
    const settings=snapshot.ui.elements.find(element=>element.wizard_open);
    assert.ok(settings);
    const click=page.mouse.click;
    page.mouse.click=async(...args)=>{
      await click(...args);
      opened=true;
      body.parentElement.remove();
      const wizard=page.add('div',prefix+';WizrdMCF');
      page.add('table',prefix+';WizrdMCF;JoinDataWizard;grdSourceColumns;tbl','',undefined,wizard);
      const name=fault==='other title'?'Другой':'Слияние';
      const path=crumbs.join('>').replace('Модуль1',fault==='foreign workflow'?'Модуль2':'Модуль1');
      const owner=page.add('a',breadcrumb+path+'>'+name,name,undefined,panel);
      page.add('span',null,'',undefined,owner).attrs.class='bg-vendor-icon-joindata';
      const last=page.add('a',breadcrumb+path+'>'+name+'>Настройка','Настройка',undefined,panel);
      page.add('span',null,'',undefined,last).attrs.class='maptree-icon-wizard';
    };
    const result=await page.act({verb:'begin_wizard',ref:settings.ref},snapshot);
    assert.equal(page.events.filter(event=>event==='click').length,1);
    assert.equal(result.status,fault==='none'?'SUCCEEDED':'AMBIGUOUS',JSON.stringify(result.error));
    assert.equal(result.trace.some(event=>event.event==='wizard_open_verified'),fault==='none');
  });
}

for(const mode of ['join_caption','join_caption_foreign_node','join_caption_foreign_workflow','join_caption_other_component','join_caption_other_text']){
  test('LAB-2082 input Done uses the bound Join graph caption: '+mode,async()=>{
    const {page}=await inputPortFinishFixture(mode),snapshot=await page.observe();
    const done=snapshot.ui.elements.find(e=>e.wizard_finish?.mode==='input_port');
    assert.ok(done,mode);
    const result=await page.act({verb:'finish_wizard',ref:done.ref},snapshot);
    assert.equal(page.events.filter(event=>event==='click').length,1);
    assert.equal(result.status,mode==='join_caption'?'SUCCEEDED':'AMBIGUOUS',JSON.stringify(result.error));
    assert.equal(result.trace.some(event=>event.event==='input_port_finish_verified'),mode==='join_caption');
  });
}

for(const box of ['msgbox','msgbox-1'])test('input-port Done confirms the exact lost-links question once and retains all refusal cases'+(box==='msgbox'?'':' [numbered '+box+', D48b]'),async()=>{lostBox=box;try{
  for(const mode of ['lost_links','lost_links_native','lost_links_text','lost_links_title','lost_links_button','lost_links_disabled','lost_links_duplicate','lost_links_workflow','lost_links_mask','lost_links_native_foreign','lost_links_repeat','lost_links_lost_reply']){
    const {page}=await inputPortFinishFixture(mode),snapshot=await page.observe();
    const done=snapshot.ui.elements.find(e=>e.wizard_finish?.mode==='input_port');assert.ok(done,mode);
    const result=await page.act({verb:'finish_wizard',ref:done.ref},snapshot),success=['lost_links','lost_links_native'].includes(mode);
    assert.equal(result.status,success?'SUCCEEDED':'AMBIGUOUS',mode+JSON.stringify(result.error));
    assert.equal(page.events.filter(e=>e==='click').length,success||['lost_links_repeat','lost_links_lost_reply'].includes(mode)?2:1,mode);
    assert.equal(result.trace.filter(e=>e.event==='wizard_lost_links_deleted').length,success||mode==='lost_links_repeat'?1:0,mode);
    if(success)assert.ok(result.trace.some(e=>e.event==='input_port_finish_verified'));
  }
}finally{lostBox='msgbox';}});
// Live 2026-12-24: the question of a REST input came up before its buttons answered, and Done was reported as a changed workspace.
for(const late of [3,Infinity])test('input-port Done waits for the buttons of its lost-links question: '+(late===3?'they come':'they never come'),async()=>{
  const {page}=await inputPortFinishFixture('lost_links'),snapshot=await page.observe();
  const done=snapshot.ui.elements.find(e=>e.wizard_finish?.mode==='input_port'),yes=()=>page.document.all().find(e=>e.attrs['data-tid']==='msgbox;tlb;yes');
  const click=page.mouse.click,wait=page.waitForTimeout;let asked=false,reads=0;
  page.mouse.click=async(...args)=>{await click(...args);if(!asked&&yes()){asked=true;yes().disabled=true;}};
  page.waitForTimeout=async ms=>{await wait(ms);if(asked&&++reads===late)yes().disabled=false;};
  const result=await page.act({verb:'finish_wizard',ref:done.ref},snapshot),waited=result.trace.filter(e=>e.event==='wizard_question_wait').length;
  assert.equal(result.status,late===3?'SUCCEEDED':'AMBIGUOUS',JSON.stringify(result.error));
  if(late===3){assert.equal(waited,3);assert.equal(result.trace.filter(e=>e.event==='wizard_lost_links_deleted').length,1);}
  else{assert.equal(waited,30);assert.equal(result.error.code,'WIZARD_CONTEXT_CHANGED');}
});
test('ordinary input Done click never confirms a lost-links question',async()=>{
  const {page}=await inputPortFinishFixture('lost_links'),snapshot=await page.observe();
  const done=snapshot.ui.elements.find(e=>e.wizard_finish?.mode==='input_port');
  const result=await page.act({verb:'click',ref:done.ref},snapshot);
  assert.equal(page.events.filter(e=>e==='click').length,1);
  assert.ok(!result.trace.some(e=>e.event==='wizard_lost_links_deleted'));
});
test('lost-links confirmation refuses a mutation after its final checked target',async()=>{
  const {page}=await inputPortFinishFixture('lost_links'),snapshot=await page.observe();
  const done=snapshot.ui.elements.find(e=>e.wizard_finish?.mode==='input_port'),evaluate=page.evaluate.bind(page);
  page.evaluate=(fn,arg)=>{
    const yes=page.document.querySelectorAll('[data-tid="msgbox;tlb;yes"]')[0];
    if(yes&&fn.toString().includes('state.captureMutations(state.observer.takeRecords());')&&fn.toString().includes('return {document:state.epoch')){
      yes.ownText='Другой ответ';page.mutationObserver.pending.push({type:'childList',target:yes});
    }
    return evaluate(fn,arg);
  };
  const result=await page.act({verb:'finish_wizard',ref:done.ref},snapshot);
  assert.equal(result.status,'AMBIGUOUS');assert.equal(result.error.code,'UI_EPOCH_CHANGED');
  assert.equal(page.events.filter(e=>e==='click').length,1);
});
// Live r03 (7.4.2): the exact question was shown and owned, but an unrelated
// mutation moved the epoch about 150 ms after Done, before the answer.
test('lost-links confirmation re-verifies the same question after an unrelated mutation',async()=>{
  for(const moves of [1,3,4]){
    const {page}=await inputPortFinishFixture('lost_links'),snapshot=await page.observe();
    const done=snapshot.ui.elements.find(e=>e.wizard_finish?.mode==='input_port'),evaluate=page.evaluate.bind(page);
    let injected=0;
    page.evaluate=(fn,arg)=>{
      const yes=page.document.querySelectorAll('[data-tid="msgbox;tlb;yes"]')[0];
      if(yes&&injected<moves&&fn.toString().includes('state.captureMutations(state.observer.takeRecords());')&&fn.toString().includes('return {document:state.epoch')){
        injected++;page.mutationObserver.pending.push({type:'childList',target:page.document.body});
      }
      return evaluate(fn,arg);
    };
    const result=await page.act({verb:'finish_wizard',ref:done.ref},snapshot),settled=moves<=3;
    assert.equal(result.status,settled?'SUCCEEDED':'AMBIGUOUS',moves+JSON.stringify(result.error));
    if(!settled)assert.equal(result.error.code,'UI_EPOCH_CHANGED');
    assert.equal(page.events.filter(e=>e==='click').length,settled?2:1,String(moves));
    assert.equal(result.trace.filter(e=>e.event==='wizard_lost_links_deleted').length,settled?1:0,String(moves));
    assert.equal(result.trace.filter(e=>e.event==='wizard_lost_links_reverified').length,Math.min(moves,3),String(moves));
  }
});
test('input-port finish retries a timed graph read once without repeating Done',async()=>{
 for(const persistent of [false,true]) {
  const {page}=await inputPortFinishFixture('ellipsis'),snapshot=await page.observe();
  const done=snapshot.ui.elements.find(e=>e.wizard_finish?.mode==='input_port');
  let elapsed=0,armed=false,first=false,failures=0;
  const Clock=page.context.Date;
  page.context.Date=class extends Clock {static now(){return Clock.now()+elapsed;}};
  const click=page.mouse.click,evaluate=page.evaluate.bind(page),query=page.document.querySelectorAll.bind(page.document);
  page.mouse.click=async(...args)=>{await click(...args);armed=true;};
  page.evaluate=(fn,arg)=>{if(arg&&Object.hasOwn(arg,'discoverRoots'))first=true;return evaluate(fn,arg);};
  page.document.querySelectorAll=selector=>{
   if(first){first=false;if(armed&&(persistent||failures===0)){elapsed+=600;failures++;}}
   return query(selector);
  };
  const result=await page.act({verb:'finish_wizard',ref:done.ref},snapshot);
  assert.equal(result.status,persistent?'AMBIGUOUS':'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.trace.filter(e=>e.event==='ui_scan_read_retried').length,1);
  assert.equal(page.events.filter(e=>e==='click').length,1);
  assert.equal(failures,persistent?2:1);
  if(persistent)assert.equal(result.error.code,'UI_SCAN_LIMIT');
 }
});

test('input-port completion waits through late loading without repeating Done or accepting a changed owner',async()=>{
  for(const mode of ['late_loading','late_loading_long','late_loading_permanent','late_loading_foreign_node','late_loading_foreign_workflow']){
    const {page,waits}=await inputPortFinishFixture(mode),snapshot=await page.observe();
    const done=snapshot.ui.elements.find(e=>e.wizard_finish?.mode==='input_port');
    const result=await page.act({verb:'finish_wizard',ref:done.ref},snapshot);
    assert.equal(result.status,['late_loading','late_loading_long'].includes(mode)?'SUCCEEDED':'AMBIGUOUS',mode+JSON.stringify(result.error));
    assert.equal(page.events.filter(e=>e==='click').length,1);
    if(mode==='late_loading')assert.equal(result.trace.find(e=>e.event==='input_port_finish_settled').quiet_samples,3);
    if(mode==='late_loading_permanent')assert.equal(result.error.code,'UI_DEADLINE_EXCEEDED');
    if(mode==='late_loading_long')assert.ok(result.trace.at(-1).at_ms>45000);
  }
});

test('input-port finish minimal metadata is delivered on the unchanged 12000-byte pager',async()=>{
  const {page}=await inputPortFinishFixture(),raw=await page.execute({mode:'observe'}),pager=createObservationPages();
  const issued=pager.retain(raw),button=issued.output.ui.elements.find(e=>e.wizard_finish?.mode==='input_port');
  assert.ok(button);assert.ok(Buffer.byteLength(JSON.stringify(issued.output))<=12000);
  pager.assertIssued(issued.output.observation_id,{verb:'finish_wizard',ref:button.ref});
});

async function nodeOverviewContextFixture(mode='valid') {
  const {inputPortBreadcrumbs}=await import('./input-port-breadcrumbs.fixture.mjs');
  const page=new Page();page.context.innerWidth=1440;page.context.innerHeight=1000;
  page.tab.attrs['data-tid']='MF;cntMain;cntWorkspace;Workspace;t.br;tb-5';
  const base='MF;TF-5;',panel=page.add('div',base+'NavigationBar;NavigationPanel','',{x:48,y:35,width:1392,height:36});
  const crumbs=inputPortBreadcrumbs.slice(0,6).map((n,index)=>{
    const last=index===5,crumb=page.add('a',last?n.tid.replace(/Revenue$/,'Изменение'):n.tid,last?'Изменение':n.label,last?{x:774,y:41,width:117.45,height:24}:n.rect,panel);
    const icon={4:'maptree-icon-workflow',5:'bg-vendor-icon-reformcolumns'}[index];
    if(icon)page.add('span',null,'',{x:crumb.box.x+6,y:44,width:18,height:18},crumb).attrs.class=icon;
    return crumb;
  });
  if(mode==='hidden')crumbs[5].style.visibility='hidden';
  if(mode==='extra')page.add('a',crumbs[5].attrs['data-tid']+'>Extra','Extra',crumbs[5].box,panel);
  if(mode==='duplicate')page.add('a',crumbs[5].attrs['data-tid'],'Изменение',crumbs[5].box,panel);
  if(mode==='duplicate_panel')page.add('div',base+'NavigationBar;NavigationPanel','',panel.box);
  if(mode==='foreign')crumbs[5].attrs['data-tid']=crumbs[5].attrs['data-tid'].replace('TF-5','TF-3');
  if(mode==='broken_chain')crumbs[3].attrs['data-tid']+='>Skipped';
  if(mode==='clipped')crumbs[5].box={...crumbs[5].box,x:1400};
  if(mode==='missing_icon')crumbs[4].children[0].remove();
  if(mode==='hidden_icon')crumbs[5].children[0].style.visibility='hidden';
  if(mode==='outside_icon')crumbs[5].children[0].box.x=1200;
  if(mode==='foreign_tab')page.tab.attrs['data-tid']='MF;cntMain;cntWorkspace;Workspace;t.br;tb-2';
  if(mode==='wizard')page.add('div',base+'WizrdMCF','', {x:48,y:71,width:1000,height:800});
  if(mode==='bounded')for(let i=0;i<33;i++)page.add('a',base+'cnrNaviMode;b.s_Extra'+i,'Extra',crumbs[0].box,panel);
  return {page,panel};
}
test('node overview reads six owned visible breadcrumbs without claiming ShowNode ownership',async()=>{
  const {page}=await nodeOverviewContextFixture(),r=await page.observe();
  assert.equal(r.node_context.status,'observed');assert.equal(r.node_context.kind,'node');assert.equal(r.node_context.path.length,6);
  assert.equal(r.node_context.node.label,'Изменение');assert.equal(r.node_context.opening_verified,false);
  assert.equal(r.navigation_context.status,'unobserved');
  const scoped=(await page.execute({mode:'observe',root_ref:r.node_context.panel_ref})).output;
  assert.deepEqual(scoped.node_context,r.node_context);assert.deepEqual(page.events,[]);
  const raw=await page.execute({mode:'observe'});assert.deepEqual(createObservationPages().retain(raw).output.node_context,r.node_context);
});
test('node overview rejects incomplete foreign clipped and unowned icon breadcrumbs',async()=>{
  for(const mode of ['hidden','extra','duplicate','duplicate_panel','foreign','broken_chain','clipped','missing_icon','hidden_icon','outside_icon','foreign_tab','wizard','bounded']) {
    const {page}=await nodeOverviewContextFixture(mode);assert.notEqual((await page.observe()).node_context.status,'observed',mode);
  }
});
test('D47b native JS overview does not become a false workflow when its caption overflows',async()=>{
 for(const mode of ['bound','unbound','foreign_tid','foreign_label','foreign_icon','hidden','hidden_attribute','zero_opacity','secret','duplicate_icon','duplicate_panel']) {
  const {page,panel}=await nodeOverviewContextFixture(mode==='duplicate_panel'?mode:'valid');
  const crumb=panel.children.at(-1),caption='URL query encoding '+('a'.repeat(32)),key=caption.replaceAll(' ','_');
  crumb.attrs['data-tid']=crumb.attrs['data-tid'].replace(/Изменение$/,key);crumb.ownText=caption;
  crumb.style.display='none';crumb.box={x:0,y:0,width:0,height:0};
  crumb.children[0].attrs.class=mode==='foreign_icon'?'bg-vendor-icon-reformcolumns':'bg-vendor-icon-javascript';
  crumb.children[0].box={x:0,y:0,width:0,height:0};
  if(mode==='hidden')crumb.style.visibility='hidden';
  if(mode==='hidden_attribute')crumb.attrs.hidden='';
  if(mode==='zero_opacity')crumb.style.opacity='0';
  if(mode==='secret')crumb.attrs['aria-label']='password';
  if(mode==='duplicate_icon')page.add('span',null,'',{x:0,y:0,width:0,height:0},crumb).attrs.class='bg-vendor-icon-javascript';
  const workflowPath=panel.children.slice(0,5).map(e=>({tid:e.attrs['data-tid'],label:e.ownText.trim()}));
  const binding={node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-5',navigation_path:workflowPath}};
  const reader=async()=>({verified:true,document_id:'doc',workflow_id:'wf',node_id:'node',surface:'graph',tid:'MF;TF-5;Graph;'+key,
   ...(mode==='unbound'?{}:{navigation_node:{tid:mode==='foreign_tid'?crumb.attrs['data-tid']+'-foreign':crumb.attrs['data-tid'],label:mode==='foreign_label'?'Foreign':caption}})});
  const result=await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,{mode:'observe',expected_build:build,expected_origin:origin,prepared_node_context:binding},reader);
  assert.equal(result.output.node_context?.status==='observed',mode==='bound',mode);
  if(mode!=='unbound')assert.notEqual(result.output.navigation_context.status,'observed',mode+' must not claim workflow');
  if(mode==='bound'){
   assert.equal(result.output.node_context.node.label,caption);
   assert.equal(result.output.node_context.path.length,6);
   assert.ok(result.output.workflow_navigation.control_ref);
   assert.equal(result.output.ui.elements.some(e=>e.tid===crumb.attrs['data-tid']&&e.allowed_actions.length>0),false);
  }
  assert.deepEqual(page.events,[]);
 }
});

test('prepared node overview binds a multiline automatic key without trusting collapsed label text',async()=>{
 for(const mode of ['bound','unbound','foreign_key']) {
  const {page,panel}=await nodeOverviewContextFixture(),crumb=panel.children.at(-1);
  const key='Дубликаты:__out:_Value_Amount;_in:_Key_(+1)';
  crumb.attrs['data-tid']=crumb.attrs['data-tid'].replace(/Изменение$/,key);
  crumb.ownText='Дубликаты: out: Value, Amount; in: Key (+1)';
  const binding={node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-5',navigation_path:[]}};
  const reader=async()=>({verified:true,document_id:'doc',workflow_id:'wf',node_id:'node',surface:'graph',tid:'MF;TF-5;Graph;'+(mode==='foreign_key'?'Other':key)});
  const result=await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {mode:'observe',expected_build:build,expected_origin:origin,...(mode==='unbound'?{}:{prepared_node_context:binding})},reader);
  assert.equal(result.output.node_context.status==='observed',mode==='bound',mode);
 }
});

function smallTableCoverageFixture() {
 const page=new Page(),key='MF;TF-1;ViewsForm;BrowseView';page.context.innerWidth=1000;page.context.innerHeight=800;
 const view=page.add('div',key,'',{x:10,y:50,width:950,height:700});
 const nulls=page.add('button',key+';btnDataGridShowNulls','',{x:30,y:60,width:30,height:20},view);nulls.attrs.class='x-btn-pressed';
 const grids=[],containers=[],rows=[];
 for(let side=0;side<2;side++) {
  const x=20+side*100,width=side?800:90,id='table-view-'+side;
  const g=page.add('div',key+';grdData;grd'+(side?'-1':'')+';tbl','',{x,y:100,width,height:500},view);
  g.attrs.id=id;Object.assign(g,{scrollTop:0,scrollLeft:0,clientWidth:width,scrollWidth:width,clientHeight:500,scrollHeight:500});
  const c=page.add('div',null,'',{x,y:100,width,height:120},g);c.attrs.class='x-grid-item-container';c.style.transform='matrix(1, 0, 0, 1, 0, 0)';
  const rs=[];for(let i=0;i<6;i++){const row=page.add('table',null,'',{x,y:100+i*20,width,height:20},c);Object.assign(row.attrs,{class:'x-grid-item','data-recordindex':String(i),'data-recordid':'record-'+i,'data-boundview':id});rs.push(row);}
  grids.push(g);containers.push(c);rows.push(rs);
 }
 return {page,key,view,nulls,grids,containers,rows};
}
test('Table row inventory rejects hidden or virtualized remainder and mismatched grids',async()=>{
 for(const mode of ['valid','overflow','translated','missing','duplicate','mismatch','clipped','extra','no_null','foreign_view']){
  const f=smallTableCoverageFixture();
  if(mode==='overflow')f.grids[1].scrollHeight=501;
  if(mode==='translated')f.containers[1].style.transform='matrix(1, 0, 0, 1, 0, 20)';
  if(mode==='missing')f.rows[1][5].remove();
  if(mode==='duplicate')f.rows[1][5].attrs['data-recordid']='record-4';
  if(mode==='mismatch')f.rows[1][5].attrs['data-recordid']='foreign';
  if(mode==='clipped')f.rows[1][5].box.y=799;
  if(mode==='extra')f.page.add('div',null,'',undefined,f.containers[1]);
  if(mode==='no_null')f.nulls.attrs.class='';
  if(mode==='foreign_view')f.view.attrs['data-tid']='MF;TF-2;ViewsForm;BrowseView';
  const c=(await f.page.observe()).table_coverage;
  assert.equal(!!c.rendered_rows,['valid','no_null'].includes(mode),mode);
  assert.equal(c.complete_result_verified,false);
  if(mode==='valid'){assert.equal(c.rendered_rows.count,6);assert.equal(c.null_display.enabled,true);assert.equal(c.rendered_rows.source_total_verified,false);}
  if(mode==='no_null')assert.equal(c.null_display.enabled,false);
 }
});
test('disabled Ext menu cannot issue gestures including its inner menuitem',async()=>{
 const {page}=smallTableCoverageFixture(),menu=page.add('div','mnContextData','',{x:50,y:200,width:300,height:200});
 for(const [i,n] of ['btnFirstPage','btnPrevPage','btnNextPage','btnLastPage'].entries()){
  const item=page.add('div','mnContextData;'+n,'',{x:60,y:210+i*30,width:200,height:25},menu);item.attrs.class='x-menu-item-disabled';
  const inner=page.add('a',null,n,{x:60,y:210+i*30,width:200,height:25},item);inner.attrs.role='menuitem';
 }
 const s=await page.observe();assert.equal(s.table_coverage.pagination.controls.length,4);
 assert.ok(s.table_coverage.pagination.controls.every(c=>c.enabled===false));
 for(const e of s.ui.elements.filter(e=>e.tid?.startsWith('mnContextData;')||e.role==='menuitem')){assert.equal(e.enabled,false);assert.deepEqual(e.allowed_actions,[]);}
});
test('Table row range is exact, scoped and never itself a source total',async()=>{
 for(const mode of ['valid','malformed','duplicate','foreign']){
  const {page,key}=smallTableCoverageFixture();const mk=key+';ModalWindow_BrowseGoToLine';
  const modal=page.add('div',mk,'',{x:100,y:200,width:300,height:200});modal.attrs.class='x-window';
  const tid=(mode==='foreign'?'MF;TF-2;ViewsForm;BrowseView;ModalWindow_BrowseGoToLine':mk)+';BrowseGoToLine;lblRowsRange';
  const label=page.add('div',tid,mode==='malformed'?'Номер строки (1 - 6): extra':'Номер строки (1 - 6):',{x:110,y:220,width:250,height:30},modal);
  if(mode==='duplicate')page.add('div',tid,label.ownText,label.box,modal);
  const c=(await page.observe()).table_coverage;
  assert.equal(!!c.row_range,mode==='valid',mode);if(mode==='valid'){assert.equal(c.row_range.last,6);assert.equal(c.row_range.source_total_verified,false);}
 }
});
test('menu becoming disabled after observation refuses action before gesture',async()=>{
 const {page}=smallTableCoverageFixture();
 const menu=page.add('div','mnContextData','',{x:50,y:200,width:300,height:200});
 const item=page.add('div','mnContextData;btnNextPage','Следующая страница',{x:60,y:210,width:200,height:25},menu);
 const before=await page.observe(),control=before.ui.elements.find(e=>e.tid==='mnContextData;btnNextPage');
 assert.ok(control.allowed_actions.includes('click'));item.attrs.class='x-menu-item-disabled';
 const out=await page.act({verb:'click',ref:control.ref},before);
 assert.equal(out.status,'NOT_APPLIED');assert.equal(out.effect_possible,false);assert.deepEqual(page.events,[]);
});
test('native Table coverage survives actual pager and independent journal comparison',async()=>{
 const {page}=smallTableCoverageFixture(),raw=await page.execute({mode:'observe'});
 const delivered=createObservationPages().retain(clone(raw)),{spawnSync}=await import('node:child_process');
 assert.deepEqual(delivered.output.table_coverage,raw.output.table_coverage);
 assert.deepEqual(delivered.output.geometry,raw.output.geometry);
 const script="import sys,json,copy;from rename_effect import journal_equal;r,d=json.load(sys.stdin);d['output'].pop('operation',None);assert journal_equal(r,d);d['output']['table_coverage']['rendered_rows']['count']=7;assert not journal_equal(r,d)";
 const {mkdtempSync,writeFileSync,openSync,closeSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const directory=mkdtempSync(join(tmpdir(),'loginom-journal-test-'));
 try {
  const path=join(directory,'input.json');
  writeFileSync(path,JSON.stringify([raw,delivered]),{mode:0o600,flag:'wx'});
  // A finite file supplies EOF independently of the parent/child pipe lifecycle.
  const input=openSync(path,'r');
  try {
   const check=spawnSync('python3',['-B','-c',script],{cwd:new URL('../../tools/loginom-acceptance/',import.meta.url),
    stdio:[input,'pipe','pipe'],encoding:'utf8',timeout:10000,killSignal:'SIGKILL'});
   assert.equal(check.error,undefined,check.error?.message);
   assert.equal(check.status,0,check.stderr);
  } finally {closeSync(input);}
 } finally {rmSync(directory,{recursive:true,force:true});}
});


test('native Upload button and descendants cannot bypass artifact transfer through generic gestures',async()=>{
  const page=new Page();
  const upload=page.add('a','MF;TF-1;FileStorageForm;btnUpload','Загрузить');
  const inner=page.add('span','upload-label','Загрузить',{x:35,y:105,width:60,height:15},upload);
  const ordinary=page.add('button','MF;TF-1;FileStorageForm;btnCreateDirectory','Создать каталог',{x:200,y:100,width:130,height:25});
  const observed=await page.observe();
  for(const tid of [upload.getAttribute('data-tid'),inner.getAttribute('data-tid')]){
    const element=observed.ui.elements.find(e=>e.tid===tid);
    if(!element)continue;
    assert.deepEqual(clone(element.allowed_actions),[]);
    for(const action of [{verb:'click',ref:element.ref},{verb:'press',ref:element.ref,key:'Enter'}]){
      assert.throws(()=>validateUiAction(action,observed));
      await assert.rejects(()=>page.act(action,observed),/does not support this action/);
    }
  }
  assert.ok(observed.ui.elements.find(e=>e.tid===ordinary.getAttribute('data-tid')).allowed_actions.includes('click'));
  assert.equal(page.events.filter(e=>e==='click'||e==='key:Enter').length,0);
});

test('empty graph decorations do not masquerade as nodes while a real Vertex node remains actionable',async()=>{
  const page=new Page(),tid='MF;TF-1;Graph;Vertex';
  page.add('g',tid,'',{x:30,y:120,width:40,height:40});
  page.add('g',tid,'',{x:90,y:120,width:40,height:40});
  let snapshot=await page.observe();
  assert.equal(snapshot.graph_identity.status,'observed');
  assert.deepEqual(clone(snapshot.nodes),[]);
  assert.equal(snapshot.ui.elements.some(e=>e.tid===tid),false);
  const real=new Page();real.add('g',tid,'',{x:30,y:120,width:40,height:40});
  real.add('text',tid+';Label;Label','Vertex',{x:30,y:165,width:60,height:20});
  snapshot=await real.observe();
  assert.equal(snapshot.nodes.length,1);
  const body=snapshot.ui.elements.find(e=>e.tid===tid);
  assert.equal(body.graph_node.part,'body');assert.ok(body.allowed_actions.includes('click'));
});

test('reform coverage binds complete visible configured fields and rejects missing remainder evidence',async()=>{
  for(const mode of ['valid','filtered','overflow','clipped','hidden_extra','gap','wrong_view','missing_check','duplicate_check','missing_cache','editor','mask','extra_container','offset','selected_excluded']) {
    const page=new Page(),c=mappingCoverageFixture(page),old=c.base;
    c.base=old.replace('ColumnsMappingEngineOutputPortWizard','ReformColumnsWizard');
    for(const e of page.document.all())if(e.attrs['data-tid']?.startsWith(old))e.attrs['data-tid']=e.attrs['data-tid'].replace(old,c.base);
    page.document.querySelectorAll('[data-tid="'+c.base+'btnAddMappingColumn"]')[0].remove();
    c.tableMode.remove();c.linksMode.remove();c.auto.remove();c.container.box.width=600;
    for(const [i,row] of c.rows.entries()){
      row.box.width=600;
      const source=row.children[2];source.attrs['data-tid']=c.base+'colCachingMethod_Field'+i;source.ownText='Отключено';source.children=[];
      const cell=page.add('td',c.base+'colExcluded_Field'+i,'',{x:600,y:row.box.y,width:100,height:25},row);
      page.add('img',null,'',cell.box,cell).attrs.class='x-grid-checkcolumn'+(mode==='selected_excluded'?' x-grid-checkcolumn-checked':'');
    }
    if(mode==='filtered')c.input.value='Field';
    if(mode==='overflow')c.body.scrollHeight=401;
    if(mode==='clipped')c.rows[1].children[5].box.x=900;
    if(mode==='hidden_extra'){const r=page.add('table',null,'',c.rows[0].box,c.container);r.attrs.class='x-grid-item';r.style.display='none';}
    if(mode==='gap')c.rows[1].attrs['data-recordindex']='2';
    if(mode==='wrong_view')c.rows[1].attrs['data-boundview']='foreign';
    if(mode==='missing_check')c.rows[0].children[5].children=[];
    if(mode==='duplicate_check')page.add('img',null,'',c.rows[0].box,c.rows[0].children[5]).attrs.class='x-grid-checkcolumn';
    if(mode==='missing_cache')c.rows[0].children[2].remove();
    if(mode==='editor')page.add('div','MF;TF-1;WizrdMCF;EditReformColumnDefForm','',undefined,c.form);
    if(mode==='mask')page.add('div',null,'Loading').attrs.class='x-mask-msg';
    if(mode==='extra_container')page.add('div',null,'',c.container.box,c.body).attrs.class='x-grid-item-container';
    if(mode==='offset')c.body.scrollLeft=1;
    const s=await page.observe(),cols=s.wizard.reform_columns;
    assert.equal(cols.definition_coverage.status,['valid','selected_excluded'].includes(mode)?'complete_configured_fields':'partial',mode);
    assert.equal(cols.complete,false);assert.equal(cols.settings_applied,false);assert.equal(cols.definition_coverage.source_identity_verified,false);
    if(mode==='valid'){assert.equal(cols.definition_coverage.count,2);assert.equal(cols.definition_coverage.first_row_ref,cols.fields[0].row_ref);const narrow=await page.execute({mode:'observe',root_ref:s.wizard.root_ref});assert.deepEqual(narrow.output.wizard.reform_columns,cols);}
  }
});


test('output mapping coverage also binds each native derived socket family',async()=>{
  for(const family of ['DerivedDataSourceOutputSocketWizard','DerivedDataSourceMappingEngineOutputPortWizard']){
    const page=new Page(),c=mappingCoverageFixture(page);
    for(const e of page.document.all())if(e.attrs['data-tid']?.startsWith(c.base))e.attrs['data-tid']=e.attrs['data-tid'].replace('ColumnsMappingEngineOutputPortWizard',family);
    const raw=await page.execute({mode:'observe'}),m=raw.output.wizard.output_columns;
    assert.equal(m.definition_coverage.status,'complete_configured_rows');assert.equal(m.definition_coverage.count,2);assert.equal(m.auto_sync.value,true);
    const narrow=await page.execute({mode:'observe',root_ref:raw.output.wizard.root_ref});assert.deepEqual(narrow.output.wizard.output_columns,m);
    c.input.value='Field';const filtered=await page.observe();assert.equal(filtered.wizard.output_columns.definition_coverage.status,'partial');
  }
});

test('PCA second mapping exposes output definitions only within its own wizard inventory',async()=>{
 for(const fault of [null,'missing','foreign','duplicate','third']){
  const page=new Page(),c=mappingCoverageFixture(page),family='DerivedDataSourceMappingEngineOutputPortWizard-1';
  page.add('div','MF;TF-1;WizrdMCF;'+family,'',undefined,c.form);
  for(const e of page.document.all())if(e.attrs['data-tid']?.startsWith(c.base))e.attrs['data-tid']=e.attrs['data-tid'].replace('ColumnsMappingEngineOutputPortWizard',family);
  if(fault!=='missing')page.add('div','MF;TF-1;WizrdMCF;FactorAnalysisWizard','',undefined,fault==='foreign'?undefined:c.form).style.display='none';
  if(fault==='duplicate')page.add('div','MF;TF-1;WizrdMCF;FactorAnalysisWizard','',undefined,c.form).style.display='none';
  page.add('div','MF;TF-1;WizrdMCF;DerivedDataSourceMappingEngineOutputPortWizard','',undefined,c.form).style.display='none';
  if(fault==='third')page.add('div','MF;TF-1;WizrdMCF;DerivedDataSourceMappingEngineOutputPortWizard-2','',undefined,c.form).style.display='none';
  const s=await page.observe();
  assert.equal(s.wizard.stage,'binning_ranges_mapping',String(fault));
  if(fault)assert.equal(s.wizard.output_columns,undefined);
  else{
   assert.equal(s.wizard.output_columns.definition_coverage.status,'complete_configured_rows');
   assert.ok(s.ui.elements.find(e=>e.ref===s.wizard.output_columns.fields[0].name_ref).allowed_actions.includes('press'));
   const narrow=await page.execute({mode:'observe',root_ref:s.wizard.root_ref});
   assert.deepEqual(narrow.output.wizard.output_columns,s.wizard.output_columns);
  }
 }
});

function outputPortFinishFixture(mode='valid') {
  const page=new Page(),c=mappingCoverageFixture(page),panel=page.add('div','MF;TF-1;NavigationBar;NavigationPanel');let path='';
  const crumbs=[];
  for(const [label,icon] of [['Package','maptree-icon-package'],['Workflow','maptree-icon-workflow'],['Calc','bg-vendor-icon-calcdata'],['Outputs','maptree-icon-modeloutputports'],['Result','bg-vendor-icon-deriveddatasourceoutputsocketdef'],['Settings','maptree-icon-wizard']]){
    path+=(path?'>':'')+label;const crumb=page.add('a','MF;TF-1;cnrNaviMode;b.s_'+path,label,undefined,panel);page.add('span',null,'',undefined,crumb).attrs.class=icon;crumbs.push(crumb);
  }
  const done=page.add('button','MF;TF-1;WizrdMCF;btnDone','Готово',{x:750,y:500,width:100,height:25},c.form);
  if(mode==='missing_context')crumbs[4].remove();
  if(mode==='filtered')c.input.value='Field';
  if(mode==='duplicate_done')page.add('button',done.attrs['data-tid'],'Готово',done.box,c.form);
  if(mode==='missing_auto')c.auto.remove();
  const click=page.mouse.click;let node,waits=0;
  page.mouse.click=async(...args)=>{await click(...args);if(mode==='still_open')return;if(mode==='lost_links'){lostLinksPrompt(page);return;}c.form.remove();for(const crumb of crumbs.slice(2))crumb.remove();
    if(mode==='wrong_workflow')crumbs[1].ownText='Other';
    const graph=page.add('div','MF;TF-1;ModelForm;cmpDiagram','',{x:20,y:70,width:850,height:650});
    const key=mode==='wrong_node'?'Other':'Calc';node=page.add('g','MF;TF-1;Graph;'+key,'',{x:100,y:200,width:150,height:80},graph);
    page.add('span','MF;TF-1;Graph;'+key+';Label;Label',key,{x:110,y:220,width:120,height:30},node);
    if(mode==='mask')page.add('div',null,'Loading').attrs.class='x-mask-msg';
  };
  page.waitForTimeout=async ms=>{page.clock.advance(ms);waits++;if(mode==='churn')page.mutationObserver.pending.push({type:'attributes',target:node,attributeName:'style'});};
  return {page,waits:()=>waits};
}

test('output-port Done never confirms the input lost-links question',async()=>{
  const {page}=outputPortFinishFixture('lost_links'),snapshot=await page.observe();
  const done=snapshot.ui.elements.find(e=>e.wizard_finish?.mode==='output_port');assert.ok(done);
  const result=await page.act({verb:'finish_wizard',ref:done.ref},snapshot);
  assert.equal(result.status,'AMBIGUOUS');assert.equal(page.events.filter(e=>e==='click').length,1);
  assert.ok(!result.trace.some(e=>e.event==='wizard_lost_links_deleted'));
});
test('output mapping Done returns to the renamed node through a notification and refuses a foreign dialog or node',async()=>{
 for(const fault of [null,'dialog','node']){
  const {page}=outputPortFinishFixture(),prefix='MF;TF-1',renamed=prefix+';Graph;Rules_applied';
  const nodeId='bdde6ef9-53e7-4e57-9430-f2894b10183a';
  const binding={node:{node_id:nodeId},workflow_ref:{prefix,navigation_path:[]}};
  const port={direction:'output',port:0,native_index:0,port_guid:'output',opening_operation_id:'open-output'};
  let graphReads=0;
  const primitive=vm.runInContext('('+workspaceUiCapability.toString()+')',page.context);
  page.execute=async options=>clone(await primitive(page,
   {expected_build:build,expected_origin:origin,prepared_node_context:binding,...options,
    ...(options.mode==='act'?{settlement_timeout_ms:15000}:{})},
   async()=>({verified:true,document_id:'doc',workflow_id:'wf',
    node_id:fault==='node'&&page.events.includes('click')?'other':nodeId,
    ...(page.events.includes('click')?{surface:'graph',tid:++graphReads===1&&!fault?prefix+';Graph;Calc':renamed,locked:false}
     :{surface:'wizard',tid:prefix+';WizrdMCF',output_port:port})})));
  const snapshot=await page.observe(),done=snapshot.ui.elements.find(e=>e.wizard_finish?.mode==='output_port');
  assert.ok(done);
  let popup;
  const click=page.mouse.click,wait=page.waitForTimeout;
  page.mouse.click=async(...args)=>{
   await click(...args);
   const [graph]=page.document.querySelectorAll('[data-tid="'+prefix+';ModelForm;cmpDiagram"]');
   const model=page.graphModels.get(graph),body=graph.children[0],label=body.children[0];
   body.attrs['data-tid']=renamed;
   label.attrs['data-tid']=renamed+';Label;Label';label.ownText='Rules applied';
   model.byTid.get(prefix+';Graph;Calc').FGuid=nodeId;
   popup=page.add('div',fault==='dialog'?'msgbox':'toast','Notification');popup.attrs.class='x-window';
  };
  page.waitForTimeout=async ms=>{await wait(ms);if(page.clock.Date.now()>=5500)popup?.remove();};
  const result=await page.act({verb:'finish_wizard',ref:done.ref},snapshot);
  assert.equal(result.status,fault?'AMBIGUOUS':'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(page.events.filter(event=>event==='click').length,1);
  if(fault)assert.equal(result.error.code,'WIZARD_CONTEXT_CHANGED');
  else{
   assert.equal(result.output.wizard.status,'absent');
   assert.equal(result.output.prepared_node_context.node_id,nodeId);
   assert.equal(result.output.prepared_node_context.tid,renamed);
  }
 }
});

test('typed output-port finish requires complete output mapping and its own port owner',async()=>{
  for(const mode of ['valid','missing_context','filtered','duplicate_done','missing_auto']){
    const {page}=outputPortFinishFixture(mode),s=await page.observe();const controls=s.ui.elements.filter(e=>e.wizard_finish?.mode==='output_port');
    assert.equal(controls.length,mode==='valid'?1:0,mode);
  }
});

test('overflow output socket requires a current native owner and visible actionable Done',async()=>{
  // LAB-1781 rest-variables execution-events.jsonl:1144/1460 loses the hidden
  // ColUnion output folder despite native output0 ownership and actionable Done.
  for(const vendor of ['coluniondata','groupdata','sorting','uniondata','crosstab','calcdata','reformcolumns','filterdata','javascript','joindata','importtextfile','importnative','importexcelfile','sampling','partition','coarseclasses'])for(const outputPort of vendor==='filterdata'?[0,1]:['partition','coarseclasses'].includes(vendor)?[0,1,2]:[0])for(const socketIcon of ['deriveddatasourceoutputsocketdef','datasetoutputsocketdef'])for(const mode of ['bound_folder','bound_folder_wrong_icon','bound_folder_wrong_caption','bound_folder_wrong_type','bound_folder_wrong_port','bound_folder_wrong_index','bound_folder_missing_guid','bound_folder_missing_opening','bound_folder_missing_native_icon','bound_folder_wrong_native_icon','bound_folder_unbound','bound_folder_wrong_path','bound_folder_duplicate','bound_folder_hidden_owner','bound_folder_hidden_visibility','valid','unbound','stale_owner','foreign_port','missing_guid','missing_opening','wrong_index',
    'duplicate_socket','wrong_socket_icon','missing_settings','hidden_ancestor','hidden_visibility','disabled_done','hidden_done']){
    const {page}=outputPortFinishFixture();
    if(['importnative','importexcelfile'].includes(vendor))for(const e of page.document.all())if(e.attrs['data-tid'])
      e.attrs['data-tid']=e.attrs['data-tid'].replace('ColumnsMappingEngineOutputPortWizard','DataSetOutputSocketWizard');
    const find=suffix=>page.document.all().find(e=>e.attrs['data-tid']?.endsWith(suffix));
    const socket=find('>Result'),settings=find('>Settings'),done=find(';btnDone');
    socket.children[0].attrs.class='bg-vendor-icon-'+socketIcon;
    settings.attrs['data-tid']=settings.attrs['data-tid'].replace('>Settings','>Настройка');settings.ownText='Настройка';
    socket.style.display='none';settings.style.display='none';
    if(mode.startsWith('bound_folder')){
      const folder=find('>Outputs');
      for(const e of page.document.all())if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid'].replace('>Outputs','>Выходные_порты');
      folder.ownText=mode==='bound_folder_wrong_caption'?'Other':'Выходные порты';folder.style.display='none';
      find('>Calc').children[0].attrs.class=mode==='bound_folder_wrong_type'?'bg-vendor-icon-'+(vendor==='calcdata'?'groupdata':'calcdata'):'bg-vendor-icon-'+vendor;
      if(mode==='bound_folder_wrong_icon')folder.children[0].attrs.class='maptree-icon-modelinputports';
      if(mode==='bound_folder_wrong_path')folder.attrs['data-tid']=folder.attrs['data-tid'].replace('>Calc>', '>Foreign>');
      if(mode==='bound_folder_duplicate'){const duplicate=page.add('a',folder.attrs['data-tid'],'Выходные порты',undefined,folder.parentElement);duplicate.style.display='none';page.add('span',null,'',undefined,duplicate).attrs.class='maptree-icon-modeloutputports';}
      if(mode==='bound_folder_hidden_owner')find('>Calc').style.display='none';
      if(mode==='bound_folder_hidden_visibility')folder.style.visibility='hidden';
    }
    const port={direction:'output',port:outputPort,native_index:outputPort,port_guid:'out-guid',opening_operation_id:'open-output',node_icon_class:'bg-vendor-icon-'+vendor};
    if(mode==='bound_folder_missing_native_icon')delete port.node_icon_class;
    if(mode==='bound_folder_wrong_native_icon')port.node_icon_class='bg-vendor-icon-unknown';
    if(mode==='bound_folder_wrong_port')port.port=port.native_index=vendor==='filterdata'?2:['partition','coarseclasses'].includes(vendor)?3:1;
    if(mode==='bound_folder_wrong_index')port.native_index=outputPort===0?1:0;
    if(mode==='bound_folder_missing_guid')delete port.port_guid;
    if(mode==='bound_folder_missing_opening')delete port.opening_operation_id;
    if(mode==='foreign_port')port.direction='input';
    if(mode==='missing_guid')delete port.port_guid;
    if(mode==='missing_opening')delete port.opening_operation_id;
    if(mode==='wrong_index')port.native_index=outputPort===0?1:0;
    if(mode==='duplicate_socket'){
      const duplicate=page.add('a',socket.attrs['data-tid'],'Result',undefined,socket.parentElement);duplicate.style.display='none';
      page.add('span',null,'',undefined,duplicate).attrs.class='bg-vendor-icon-'+socketIcon;
    }
    if(mode==='wrong_socket_icon')socket.children[0].attrs.class='bg-vendor-icon-inputdatasourcesocketdef';
    if(mode==='missing_settings')settings.remove();
    if(mode==='hidden_ancestor')find('>Outputs').style.display='none';
    if(mode==='hidden_visibility')socket.style.visibility='hidden';
    if(mode==='disabled_done')done.disabled=true;
    if(mode==='hidden_done')done.style.display='none';
    page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
      {expected_build:build,expected_origin:origin,...(['unbound','bound_folder_unbound'].includes(mode)?{}:{prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}}}),...options},
      async()=>mode==='stale_owner'?{verified:false,reason:'node'}:{verified:true,surface:'wizard',node_id:'node',output_port:port}));
    const raw=await page.execute({mode:'observe'});
    if(mode==='stale_owner'){assert.notEqual(raw.status,'SUCCEEDED');assert.equal(raw.error.code,'PREPARED_NODE_CONTEXT_CHANGED');continue;}
    assert.equal(raw.status,'SUCCEEDED',mode);
    const accepted=['valid','bound_folder'].includes(mode)||vendor==='javascript'&&mode==='bound_folder_hidden_owner';
    const controls=raw.output.ui.elements.filter(e=>e.allowed_actions.includes('finish_wizard'));
    assert.equal(controls.length,accepted?1:0,vendor+': '+socketIcon+': '+mode);
    if(accepted){assert.equal(raw.output.wizard.port_context.status,'observed');assert.equal(controls[0].wizard_finish.mode,'output_port');}
    if(['coluniondata','javascript','joindata','importtextfile','sampling','partition','coarseclasses'].includes(vendor)&&mode.startsWith('bound_folder')) {
      const dialog=page.add('div',null,'',{x:400,y:200,width:400,height:150});dialog.attrs.class='x-window';
      page.add('h1',null,'Подтвердить',undefined,dialog).attrs.role='heading';
      page.add('span',null,'Вы действительно хотите закрыть мастер настройки?',undefined,dialog);
      page.add('button','msgbox;tlb;yes','Да',{x:600,y:300,width:50,height:30},dialog);
      page.add('button','msgbox;tlb;no','Нет',{x:670,y:300,width:50,height:30},dialog);
      const snapshot=(await page.execute({mode:'observe'})).output;
      const yes=snapshot.ui.elements.find(e=>e.tid==='msgbox;tlb;yes');
      assert.equal(!!yes.wizard_close_confirmation?.output_port,accepted,mode);
      if(accepted) {
        assert.doesNotThrow(()=>validateUiAction({verb:'confirm_wizard_close',ref:yes.ref},snapshot));
        const duplicate=structuredClone(snapshot);duplicate.ui.elements.push(structuredClone(yes));
        assert.throws(()=>validateUiAction({verb:'confirm_wizard_close',ref:yes.ref},duplicate),/UI reference/);
      }
    }
    assert.equal(page.events.filter(e=>e==='click').length,0,mode);
  }
});

test('D47b hidden JS output0 node keeps its owned socket context and typed Close',async()=>{
 for(const mode of ['valid','missing_guid','missing_opening','wrong_index','wrong_port','wrong_icon','hidden_visibility','hidden_attribute','zero_opacity','secret','duplicate_icon','wrong_path','unbound']) {
  const {page}=outputPortFinishFixture();
  const find=suffix=>page.document.all().find(e=>e.attrs['data-tid']?.endsWith(suffix));
  const node=find('>Calc'),folder=find('>Outputs'),socket=find('>Result'),settings=find('>Settings');
  for(const e of page.document.all())if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid'].replace('>Outputs','>Выходные_порты').replace('>Settings','>Настройка');
  folder.ownText='Выходные порты';settings.ownText='Настройка';node.children[0].attrs.class='bg-vendor-icon-javascript';
  for(const e of [node,folder,socket,settings]){e.style.display='none';e.box={x:0,y:0,width:0,height:0};for(const icon of e.children)icon.box={x:0,y:0,width:0,height:0};}
  const port={direction:'output',port:0,native_index:0,port_guid:'out-guid',opening_operation_id:'open-output',node_icon_class:'bg-vendor-icon-javascript'};
  if(mode==='missing_guid')delete port.port_guid;
  if(mode==='missing_opening')delete port.opening_operation_id;
  if(mode==='wrong_index')port.native_index=1;
  if(mode==='wrong_port')port.port=1;
  if(mode==='wrong_icon')node.children[0].attrs.class='bg-vendor-icon-calcdata';
  if(mode==='hidden_visibility')node.style.visibility='hidden';
  if(mode==='hidden_attribute')node.attrs.hidden='';
  if(mode==='zero_opacity')node.style.opacity='0';
  if(mode==='secret')node.attrs['aria-label']='password';
  if(mode==='duplicate_icon')page.add('span',null,'',{x:0,y:0,width:0,height:0},node).attrs.class='bg-vendor-icon-javascript';
  if(mode==='wrong_path')folder.attrs['data-tid']=folder.attrs['data-tid'].replace('>Calc>','>Foreign>');
  const binding={node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}};
  page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,{mode:'observe',expected_build:build,expected_origin:origin,...(mode==='unbound'?{}:{prepared_node_context:binding}),...options},async()=>({verified:true,surface:'wizard',node_id:'node',output_port:port})));
  const snapshot=(await page.execute({})).output;assert.equal(snapshot.wizard.port_context?.status==='observed',mode==='valid',mode);
  const dialog=page.add('div',null,'',{x:400,y:200,width:400,height:150});dialog.attrs.class='x-window';
  page.add('h1',null,'Подтвердить',undefined,dialog).attrs.role='heading';page.add('span',null,'Вы действительно хотите закрыть мастер настройки?',undefined,dialog);
  page.add('button','msgbox;tlb;yes','Да',{x:600,y:300,width:50,height:30},dialog);page.add('button','msgbox;tlb;no','Нет',{x:670,y:300,width:50,height:30},dialog);
  const confirmation=(await page.execute({})).output,yes=confirmation.ui.elements.find(e=>e.tid==='msgbox;tlb;yes');
  assert.equal(!!yes?.wizard_close_confirmation?.output_port,mode==='valid',mode);
  assert.deepEqual(page.events,[]);
 }
});

test('the observed second native cancellation dialog offers typed Close after a Preview error',async()=>{
 const {page}=outputPortFinishFixture();
 page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
  {expected_build:build,expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},...options},
  async()=>({verified:true,surface:'wizard',node_id:'node',output_port:{direction:'output',port:0,native_index:0,port_guid:'out-guid',opening_operation_id:'open-output'}})));
 const dialog=page.add('div',null,'',{x:400,y:200,width:400,height:150});dialog.attrs.class='x-window';
 page.add('h1',null,'Подтвердить',undefined,dialog).attrs.role='heading';
 page.add('span',null,'Вы действительно хотите закрыть мастер настройки?',undefined,dialog);
 page.add('button','msgbox-1;tlb;yes','Да',{x:600,y:300,width:50,height:30},dialog);
 page.add('button','msgbox-1;tlb;no','Нет',{x:670,y:300,width:50,height:30},dialog);
 const snapshot=(await page.observe()),yes=snapshot.ui.elements.find(e=>e.tid==='msgbox-1;tlb;yes');
 assert.ok(yes.wizard_close_confirmation);
 assert.doesNotThrow(()=>validateUiAction({verb:'confirm_wizard_close',ref:yes.ref},snapshot));
 assert.deepEqual(page.events,[]);
});

test('typed output-port finish confirms one gesture and quiet return to the exact graph',async()=>{
  for(const mode of ['valid','wrong_workflow','wrong_node','still_open','mask','churn']){
    const {page}=outputPortFinishFixture(mode),s=await page.observe(),done=s.ui.elements.find(e=>e.wizard_finish?.mode==='output_port');assert.ok(done,mode);
    const r=await page.act({verb:'finish_wizard',ref:done.ref},s),ok=mode==='valid';assert.equal(r.status,ok?'SUCCEEDED':'AMBIGUOUS',mode+JSON.stringify(r.error));assert.equal(page.events.filter(e=>e==='click').length,1,mode);
    const proof=r.trace.find(t=>t.event==='output_port_finish_verified');assert.equal(!!proof,ok,mode);assert.ok(!r.trace.some(t=>t.event==='wizard_finish_graph_verified'||t.event==='input_port_finish_verified'));
    if(ok){assert.equal(proof.port_path.at(-1).label,'Result');assert.equal(proof.node.node_label,'Calc');assert.equal(proof.settings_applied,false);assert.equal(proof.source_identity_verified,false);assert.equal(proof.package_saved,false);assert.ok(r.trace.some(t=>t.event==='output_port_finish_settled'&&t.quiet_samples===3));}
  }
});

function availableGroupFixture() {
 const f=groupingFixture(),{page,base,wizard}=f;
 // No selected data rows, while the stage marker remains present.
 f.container.children=[];
 const grid=page.add('div',base+'grdDataFields;tbl','',{x:600,y:100,width:200,height:300},wizard);grid.attrs.id='available';
 const row=page.add('table',null,'',{x:600,y:100,width:200,height:24},grid);row.attrs={class:'x-grid-item','data-recordindex':'0','data-boundview':'available'};
 const cell=page.add('td',base+'colDisplayName_Region','Region',row.box,row);
 const icon=page.add('div',null,'',{x:602,y:102,width:16,height:16},cell);icon.attrs.class='bg-TBGDataType-dtString';
 return {...f,available:grid,availableRow:row,availableCell:cell,availableIcon:icon};
}
test('available Group fields can be selected before used fields exist',async()=>{
 const f=availableGroupFixture(),s=await f.page.observe();
 const fields=s.wizard.grouping.available_fields;assert.equal(fields.length,1);assert.equal(fields[0].input_type,'string');
 assert.equal(s.wizard.grouping.status,'unobserved');assert.equal(s.wizard.grouping.complete,false);
 const cell=s.ui.elements.find(e=>e.ref===fields[0].cell_ref);assert.equal(cell.grouping_field.role,'available');assert.deepEqual(cell.allowed_actions,['click','double_click','press']);
 const narrowed=(await f.page.execute({mode:'observe',root_ref:cell.ref})).output;
 assert.equal(narrowed.ui.elements.find(e=>e.ref===cell.ref).grouping_field.role,'available');
 const action=await f.page.act({verb:'click',ref:cell.ref},narrowed);assert.equal(action.status,'SUCCEEDED');assert.equal(f.page.events.filter(e=>e==='click').length,1);
});
test('Group available fields reject foreign hidden duplicate or malformed row identity',async()=>{
 for(const mode of ['hidden','duplicate','foreign_grid','foreign_row','wrong_index','summary','unknown_type','duplicate_icon','hidden_icon','foreign_tid']) {
  const f=availableGroupFixture(),{page,availableCell:cell,availableIcon:icon,availableRow:row}=f;
  if(mode==='hidden')cell.style.display='none';
  if(mode==='duplicate')page.add('td',cell.attrs['data-tid'],'Region',cell.box,row);
  if(mode==='foreign_grid')f.available.attrs['data-tid']='MF;TF-2;WizrdMCF;GroupDataWizard;grdDataFields;tbl';
  if(mode==='foreign_row')row.attrs['data-boundview']='foreign';
  if(mode==='wrong_index')row.attrs['data-recordindex']='-1';
  if(mode==='summary')row.attrs.class+=' x-grid-row-summary';
  if(mode==='unknown_type')icon.attrs.class='unknown';
  if(mode==='duplicate_icon'){const extra=page.add('div',null,'',icon.box,cell);extra.attrs.class=icon.attrs.class;}
  if(mode==='hidden_icon')icon.style.display='none';
  if(mode==='foreign_tid')cell.attrs['data-tid']='MF;TF-2;WizrdMCF;GroupDataWizard;colDisplayName_Region';
  const s=await page.observe();assert.equal(s.wizard.grouping.available_fields.length,0,mode);
  assert.equal(s.ui.elements.some(e=>e.grouping_field?.role==='available'),false,mode);
 }
});

test('Group blank summary may reuse the final data-cell tid without becoming actionable',async()=>{
 for(const mode of ['native','nonblank','other_key','duplicate_summary']) {
  const f=groupingFixture(),last=f.records.at(-1),summary=last.summaryRow.children[0];
  summary.attrs['data-tid']=last.cell.attrs['data-tid'];
  if(mode==='nonblank')summary.ownText='other';
  if(mode==='other_key')summary.attrs['data-tid']=f.base+'colUsedFields_unknown';
  if(mode==='duplicate_summary')last.summaryRow.append(new Element('td',summary.attrs,'',summary.box));
  const s=await f.page.observe(),g=s.wizard.grouping;
  assert.equal(g.status,mode==='native'?'rendered_grouping_rows':'unobserved',mode);
  if(mode==='native') {
   const candidates=s.ui.elements.filter(e=>e.tid===last.cell.attrs['data-tid']);
   assert.equal(candidates.length,1);assert.equal(candidates[0].grouping_field.field_key,'Id');
   assert.notEqual(candidates[0].identity.anchor_tid,last.cell.attrs['data-tid']);
  }
 }
});


test('scan time budget accepts 500 ms but rejects 501 ms before issuing references', async () => {
  for (const elapsed of [500, 501]) {
    const clock = fixtureClock(), page = new Page({ clock: clock.Date });
    page.add('button', 'Safe;btnAction', 'Action');
    const query = page.document.querySelectorAll.bind(page.document);
    let first = true;
    page.document.querySelectorAll = selector => {
      if (first) { first = false; clock.advance(elapsed); }
      return query(selector);
    };
    const outcome = await page.execute({ mode: 'observe', discover_roots: true });
    assert.equal(outcome.status, elapsed === 500 ? 'SUCCEEDED' : 'NOT_APPLIED');
    if (elapsed === 501) {
      assert.equal(outcome.error.code, 'UI_SCAN_LIMIT');
      assert.equal(outcome.output.scan.complete, false);
      assert.equal(outcome.output.ui, undefined);
      assert.equal(outcome.effect_possible, false);
    }
    assert.deepEqual(page.events, []);
  }
});

test('owned wizard retries one timed scan, including after a gesture, without replaying it',async()=>{
 for(const mode of ['transient','persistent','after_gesture','unbound']) {
  const {page,binding}=await exportInputPortOverflowFixture(),clock=fixtureClock();
  page.context.Date=clock.Date;
  const wizardTid=binding.workflow_ref.prefix+';WizrdMCF';
  const probe=page.add('button',wizardTid+';btnProbe','Probe',undefined,page.document.querySelectorAll('[data-tid="'+wizardTid+'"]')[0]);
  const before=await page.execute({mode:'observe',prepared_node_context:binding});
  const target=before.output.ui.elements.find(e=>e.tid===probe.attrs['data-tid']);
  let reads=0,first=false;
  const evaluate=page.evaluate.bind(page),query=page.document.querySelectorAll.bind(page.document);
  page.evaluate=(fn,arg)=>{if(arg&&Object.hasOwn(arg,'discoverRoots')){reads++;first=true;}return evaluate(fn,arg);};
  page.document.querySelectorAll=selector=>{
   if(first){first=false;if(mode==='persistent'||reads===(mode==='after_gesture'?2:1))clock.advance(600);}
   return query(selector);
  };
  const result=await page.execute(mode==='after_gesture'
   ?{mode:'act',prepared_node_context:binding,snapshot:before.output,action:{verb:'click',ref:target.ref}}
   :{mode:'observe',...(mode==='unbound'?{}:{prepared_node_context:binding})});
  const success=['transient','after_gesture'].includes(mode);
  assert.equal(result.status,success?'SUCCEEDED':'NOT_APPLIED',mode+JSON.stringify(result.error));
  assert.equal(result.trace.filter(e=>e.event==='ui_scan_read_retried').length,mode==='unbound'?0:1,mode);
  assert.equal(reads,mode==='after_gesture'?3:mode==='unbound'?1:2,mode);
  assert.equal(page.events.filter(e=>e==='click').length,mode==='after_gesture'?1:0,mode);
  if(!success){assert.equal(result.error.code,'UI_SCAN_LIMIT');assert.equal(result.output.ui,undefined);}
 }
});

async function consoleScanRetryFixture(prefix='MF;ConsoleForm') {
 const f=scrolledProcessWindowFixture(prefix),{page}=f,clock=fixtureClock();page.context.Date=clock.Date;
 page.add('div','MF;TF-1;Graph;Export','Export',{x:100,y:100,width:100,height:50});
 const consolePanel=f.grids[0].parentElement;consolePanel.remove();page.document.body.append(consolePanel);
 const binding={node:{node_id:'export'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}};
 const context={verified:true,document_id:'document',workflow_id:'workflow',node_id:'export',surface:'graph',tid:'MF;TF-1;Graph;Export',locked:false};
 const execute=options=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
  {expected_build:build,expected_origin:origin,prepared_node_context:binding,...options},async()=>clone(context));
 const roots=await execute({mode:'observe',discover_roots:true});
 const panel=roots.output.ui.elements.find(e=>e.tid===prefix);
 const before=await execute({mode:'observe',root_ref:panel.ref});assert.equal(before.status,'SUCCEEDED');
 const target=before.output.ui.elements.find(e=>e.tid===prefix+';ProgressForm;trpProgress;grd;tbl');
 assert.ok(target?.process_grid);assert.ok(target.allowed_actions.includes('right_click'));
 return {...f,clock,context,execute,before:clone(before.output),target:clone(target),panel:consolePanel};
}

for(const prefix of ['ConsoleForm','MF;ConsoleForm'])test('owned '+prefix+' menu retries a timed data_views read once without replaying right-click',async()=>{
 const f=await consoleScanRetryFixture(prefix),{page}=f;
 const click=page.mouse.click;
 page.mouse.click=async(...args)=>{
  await click(...args);
  const portal=page.add('div','mnContextMenu','',{x:420,y:460,width:250,height:100});
  page.add('div','mnContextMenu;mniShowNodeToProcess','Show node',{x:425,y:465,width:200,height:25},portal);
  page.add('div','mnContextMenu;mniShowCompletedProcesses','Completed',{x:425,y:495,width:200,height:25},portal).attrs.class='x-menu-item-unchecked';
  page.mutationObserver.pending.push({type:'childList',target:page.document.body});
 };
 const match=f.panel.matches.bind(f.panel);let failures=0;
 f.panel.matches=selector=>{
  if(page.clickedButton==='right'&&!failures&&selector==='.bg-mask-message,.x-mask-msg'){failures++;f.clock.advance(600);}
  return match(selector);
 };
 const outcome=await f.execute({mode:'act',snapshot:f.before,action:{verb:'right_click',ref:f.target.ref}});
 assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome.error));
 assert.equal(failures,1);assert.equal(outcome.trace.filter(t=>t.event==='ui_scan_read_retried').length,1);
 assert.ok(outcome.trace.some(t=>t.event==='ui_scan_limit'&&t.limit_kind==='time'&&t.scan_stage==='data_views'));
 assert.equal(page.events.filter(e=>e==='click').length,1);assert.equal(page.clickedButton,'right');
 assert.equal(outcome.output.verification_required,true);
 assert.equal(outcome.output.scan.complete,true);assert.equal(outcome.output.scan.max_ms,500);
 assert.equal(outcome.output.scan.max_elements,6000);assert.equal(outcome.output.scan.max_work,250000);
 assert.equal(outcome.output.ui.table_cells.length,f.before.ui.table_cells.length);
 assert.ok(outcome.output.dom_epoch.revision>f.before.dom_epoch.revision);
 assert.deepEqual(clone(outcome.output.prepared_node_context),f.context);
 const roots=await f.execute({mode:'observe',discover_roots:true}),menu=roots.output.ui.elements.find(e=>e.tid==='mnContextMenu');assert.ok(menu);
 const observed=await f.execute({mode:'observe',root_ref:menu.ref});
 const filter=observed.output.ui.elements.find(e=>e.process_menu?.action==='mniShowCompletedProcesses');
 assert.ok(filter?.allowed_actions.includes('click'));assert.equal(filter.process_menu.checked,false);
 assert.equal(page.events.filter(e=>e==='click').length,1);
});

for(const fault of ['persistent','diagnostic_scan','deadline','authentication','origin','build','document','workflow','tab','package','node','surface','grid_id','grid_ref','grid_signature','root','dialog','mask'])
test('Console scan retry refuses '+fault+' without another gesture or confirmed result',async()=>{
 const f=await consoleScanRetryFixture(),{page}=f,match=f.panel.matches.bind(f.panel),evaluate=page.evaluate.bind(page);
 let failures=0,changed=false,postReads=0;
 f.panel.matches=selector=>{
  if(page.clickedButton==='right'&&selector==='.bg-mask-message,.x-mask-msg'&&(fault==='persistent'||!failures||fault==='diagnostic_scan'&&postReads===3)){failures++;f.clock.advance(600);}
  return match(selector);
 };
 page.evaluate=async(fn,arg)=>{
  if(arg&&Object.hasOwn(arg,'discoverRoots')&&page.clickedButton==='right')postReads++;
  const retry=arg&&Object.hasOwn(arg,'discoverRoots')&&failures>0&&!changed;
  if(retry){
   changed=true;
   if(fault==='authentication')page.avatar.remove();
   if(['origin','diagnostic_scan'].includes(fault))page.location.origin='https://other.example';
   if(fault==='build')page.app.Version='other';
   if(fault==='document')vm.runInContext('globalThis[Symbol.for("loginom-dock.workspace-ui.identity.v1")].epoch="new-document"',page.context);
   if(fault==='workflow')f.context.workflow_id='other';
   if(fault==='tab')page.tab.attrs['data-tid']='MF;cntMain;cntWorkspace;Workspace;t.br;tb-2';
   if(fault==='package'){
    page.app.PackageTreeNode=class PackageTreeNode{};const node=new page.app.PackageTreeNode();node.PackageFileName='/other.lgp';node.PackageName='other';
    const active=page.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab();active.Controller.Node={data:{node}};
    page.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab=()=>active;
   }
   if(fault==='node')f.context.node_id='other';
   if(fault==='surface')f.context.surface='wizard';
   if(fault==='grid_id'){f.grids[1].id='other';f.grids[1].attrs.id='other';}
   if(fault==='grid_ref'){
    const old=f.grids[1],replacement=new Element('div',old.attrs,'',old.box);old.remove();f.panel.append(replacement);
   }
   if(fault==='grid_signature')f.grids[1].ownText='changed history';
   if(fault==='root')f.panel.remove();
   if(fault==='dialog')page.add('div','foreign-dialog','Foreign',{x:10,y:100,width:100,height:50}).attrs.role='dialog';
   if(fault==='mask')page.add('div','foreign-mask','Busy',{x:10,y:100,width:100,height:50}).attrs.class='x-mask-msg';
  }
  const value=await evaluate(fn,arg);
  if(retry&&fault==='deadline')f.clock.advance(15000);
  return value;
 };
 const outcome=await f.execute({mode:'act',snapshot:f.before,action:{verb:'right_click',ref:f.target.ref}});
 assert.equal(outcome.status,'AMBIGUOUS',fault+JSON.stringify(outcome.error));assert.equal(outcome.effect_possible,true);
 assert.equal(outcome.trace.filter(t=>t.event==='ui_scan_read_retried').length,1,fault);
 assert.equal(page.events.filter(e=>e==='click').length,1,fault);assert.notEqual(outcome.output.gesture_applied,true,fault);
 if(fault==='persistent')assert.equal(outcome.output.ui,undefined);
 if(fault==='diagnostic_scan'){assert.equal(failures,2);assert.equal(postReads,3);assert.equal(outcome.output.ui,undefined);}
 assert.equal(outcome.error.code,fault==='persistent'?'UI_SCAN_LIMIT':fault==='deadline'?'UI_DEADLINE_EXCEEDED'
  :['workflow','node','surface'].includes(fault)?'PREPARED_NODE_CONTEXT_CHANGED':'UI_CONTEXT_CHANGED',fault);
});

for(const fault of ['unbound','unscoped','graph','tree_grid','pre_gesture','lost_ack','collect_time','elements','traversal','work'])
test('Console time retry does not admit '+fault,async()=>{
 const f=await consoleScanRetryFixture(),{page}=f,match=f.panel.matches.bind(f.panel),query=page.document.querySelectorAll.bind(page.document);
 let failures=0;
 f.panel.matches=selector=>{
  if((fault==='pre_gesture'||page.clickedButton==='right')&&!failures&&selector==='.bg-mask-message,.x-mask-msg'){
   failures++;if(fault!=='elements'&&fault!=='work')f.clock.advance(600);
  }
  return match(selector);
 };
 page.document.querySelectorAll=selector=>{
  if(fault==='collect_time'&&page.clickedButton==='right'&&!failures){failures++;f.clock.advance(600);}
  return query(selector);
 };
 const click=page.mouse.click;
 page.mouse.click=async(...args)=>{
  await click(...args);
  if(fault==='lost_ack')throw Error('Lost right-click receipt');
  if(fault==='elements')for(let i=0;i<6001;i++)page.add('div',null,'',undefined,f.panel);
  if(fault==='traversal')page.document.createTreeWalker=()=>{let visited=0;return {nextNode:()=>++visited<=6001?f.grids[1]:null};};
  if(fault==='work'){
   let parent=f.panel;for(let i=0;i<220;i++)parent=page.add('div',null,'',undefined,parent);
   for(let i=0;i<1200;i++)page.add('td',null,'',undefined,parent);
  }
 };
 const target=fault==='tree_grid'
  ?f.before.ui.elements.find(e=>e.process_grid?.grid_id===f.grids[0].id):f.target;
 // The graph body is outside the narrow Console observation.
 const snapshot=['graph','unscoped'].includes(fault)?(await f.execute({mode:'observe'})).output:f.before;
 const ref=fault==='graph'?snapshot.ui.elements.find(e=>e.tid==='MF;TF-1;Graph;Export').ref:target.ref;
 const outcome=await f.execute({mode:'act',snapshot,action:{verb:'right_click',ref},...(fault==='unbound'?{prepared_node_context:undefined}:{})});
 assert.notEqual(outcome.status,'SUCCEEDED',fault);assert.equal(outcome.trace.filter(t=>t.event==='ui_scan_read_retried').length,0,fault);
 assert.equal(page.events.filter(e=>e==='click').length,fault==='pre_gesture'?0:1,fault);
 assert.notEqual(outcome.output.gesture_applied,true,fault);
 if(fault!=='lost_ack')assert.equal(outcome.output.ui,undefined,fault);
 if(!['lost_ack'].includes(fault))assert.equal(outcome.error.code,'UI_SCAN_LIMIT',fault+JSON.stringify(outcome.error));
 if(['elements','traversal','work'].includes(fault))assert.ok(outcome.trace.some(t=>t.event==='ui_scan_limit'&&t.limit_kind===fault),JSON.stringify(outcome.trace));
});

test('mask settlement cannot extend unbound or unrelated actions',()=>{
  for(const options of [
    {mode:'observe'},
    {mode:'act',action:{verb:'finish_wizard',ref:'ui-done'}},
    {mode:'act',prepared_node_context:{},action:{verb:'click',ref:'ui-done'}},
    ...[0,-1,1.5,1800001].map(settlement_timeout_ms=>({mode:'act',prepared_node_context:{},action:{verb:'finish_wizard',ref:'ui-done'},settlement_timeout_ms})),
    {mode:'act',prepared_node_context:{},action:{verb:'finish_wizard',ref:'ui-done'},opening_timeout_ms:1000},
  ])assert.throws(()=>makeWorkspaceUiCode({settlement_timeout_ms:60000,...options}),/Mask settlement requires/);
});

test('opening budget cannot extend unbound, unrelated or invalid actions',()=>{
  for(const options of [
    {mode:'observe'},
    {mode:'act',action:{verb:'open_wizard',ref:'ui-open'}},
    {mode:'act',prepared_node_context:{},action:{verb:'click',ref:'ui-open'}},
    ...[0,-1,1.5,1800001].map(opening_timeout_ms=>({mode:'act',prepared_node_context:{},action:{verb:'open_wizard',ref:'ui-open'},opening_timeout_ms})),
  ])assert.throws(()=>makeWorkspaceUiCode({opening_timeout_ms:60000,...options}),/Extended opening wait requires/);
});

test('action deadline expires before the gesture with a controlled clock', async () => {
  const clock = fixtureClock(), page = new Page({ clock: clock.Date });
  page.add('button', 'Safe;btnAction', 'Action');
  const snapshot = await page.observe(), target = snapshot.ui.elements.find(e => e.tid === 'Safe;btnAction');
  const locator = page.locator.bind(page);
  page.locator = selector => {
    const found = locator(selector), count = found.count;
    found.count = async () => { clock.advance(15000); return count(); };
    return found;
  };
  const outcome = await page.act({ verb: 'click', ref: target.ref }, snapshot);
  assert.equal(outcome.status, 'NOT_APPLIED');
  assert.equal(outcome.error.code, 'UI_DEADLINE_EXCEEDED');
  assert.equal(outcome.effect_possible, false);
  assert.deepEqual(page.events, []);
});

function importPreviewScrollerFixture() {
 const page=new Page(),c=importCoverageFixture(page),base='MF;TF-1;WizrdMCF;ImportTextFileParamsWizard;ColumnDefsTuning;grdData';
 const preview=page.add('div',base,'',{x:100,y:500,width:600,height:100},c.form);
 const scroller=page.add('div',base+';grd-1;tbl','',{x:100,y:500,width:600,height:100},preview);
 Object.assign(scroller,{scrollLeft:0,scrollWidth:1200,clientWidth:600,style:{overflowX:'auto'}});
 page.add('td',base+';colValue_0','D53_PREVIEW_PRIVATE_VALUE',{x:110,y:510,width:100,height:20},scroller);
 const next=page.add('button','MF;TF-1;WizrdMCF;btnNext','Далее',{x:750,y:650,width:100,height:25},c.form);
 const binding={node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}};
 const execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
  {expected_build:build,expected_origin:origin,prepared_node_context:binding,...options},async()=>({verified:true,surface:'wizard',node_id:'node'})));
 const observe=async()=>{
  const roots=await execute({mode:'observe',discover_roots:true,import_column_page:{offset:0,limit:8}});
  return execute({mode:'observe',root_ref:roots.output.wizard.root_ref,import_column_page:{offset:0,limit:8}});
 };
 return {page,c,scroller,next,execute,observe};
}

test('owned import preview scroller excludes data text from observations and paged signatures',async()=>{
 const f=importPreviewScrollerFixture();
 const first=await f.observe();
 assert.equal(first.status,'SUCCEEDED');
 assert.equal(first.output.wizard.import_columns.page.status,'complete_definition_page');
 const ref=first.output.ui.elements.find(e=>e.tid===f.scroller.attrs['data-tid'])?.ref;assert.ok(ref);
 for(const offset of [0,1]) {
  const result=await f.execute({mode:'observe',root_ref:first.output.wizard.root_ref,import_column_page:{offset,limit:8}});
  assert.equal(result.status,'SUCCEEDED');
  const control=result.output.ui.elements.find(e=>e.ref===ref);assert.ok(control);
  assert.equal(control.label,'');assert.equal(control.signature.label,'');
  assert.ok(!JSON.stringify(result).includes('D53_PREVIEW_PRIVATE_VALUE'));
  const pager=createObservationPages(),paged=pager.retain(result);
  assert.ok(!JSON.stringify(paged).includes('D53_PREVIEW_PRIVATE_VALUE'));
 }
});

test('owned import preview preserves scroll identity geometry schema and wizard navigation',async()=>{
 const f=importPreviewScrollerFixture(),first=await f.observe();
 const before=first.output.ui.elements.find(e=>e.tid===f.scroller.attrs['data-tid']);assert.ok(before);
 assert.deepEqual(before.allowed_actions,['scroll_horizontal']);
 assert.deepEqual(before.bounding_box,f.scroller.box);
 const pager=createObservationPages(),delivered=pager.retain(clone(first));
 assert.doesNotThrow(()=>pager.assertIssued(delivered.output.observation_id,{verb:'scroll_horizontal',ref:before.ref,delta_x:200}));
 const moved=await f.execute({mode:'act',operation_id:'d53-scroll',snapshot:first.output,action:{verb:'scroll_horizontal',ref:before.ref,delta_x:200}});
 assert.equal(moved.status,'SUCCEEDED',JSON.stringify(moved.error));assert.equal(f.scroller.scrollLeft,200);
 const after=moved.output.ui.elements.find(e=>e.ref===before.ref);assert.ok(after);
 assert.deepEqual(after.identity,before.identity);assert.deepEqual(after.bounding_box,before.bounding_box);
 assert.deepEqual(moved.output.wizard.import_columns,first.output.wizard.import_columns);
 const next=moved.output.ui.elements.find(e=>e.tid===f.next.attrs['data-tid']);assert.ok(next?.allowed_actions.includes('wizard_step'));
 const click=f.page.mouse.click;f.page.mouse.click=async(...args)=>{
  await click(...args);
  f.c.form.querySelector('[data-tid="MF;TF-1;WizrdMCF;ImportTextFileParamsWizard;edtValueNull"]').remove();
  f.page.add('button','MF;TF-1;WizrdMCF;ColumnsMappingEngineOutputPortWizard;btnAddMappingColumn','Добавить',undefined,f.c.form);
 };
 const navigated=await f.execute({mode:'act',operation_id:'d53-next',snapshot:moved.output,action:{verb:'wizard_step',ref:next.ref,expected_stage:'output_mapping'}});
 assert.equal(navigated.status,'SUCCEEDED',JSON.stringify(navigated.error));
 assert.equal(navigated.output.wizard.stage,'output_mapping');
 assert.equal(f.page.events.filter(e=>e==='click').length,1);
});

test('private parent deadline prevents a navigation gesture after its remaining budget',async()=>{
  const clock=fixtureClock(),page=new Page({clock:clock.Date});
  page.add('button','Safe;btnAction','Action');
  const snapshot=await page.observe(),target=snapshot.ui.elements.find(element=>element.tid==='Safe;btnAction');
  const locator=page.locator.bind(page);
  page.locator=selector=>{
    const control=locator(selector),count=control.count;
    control.count=async()=>{clock.advance(250);return count();};return control;
  };
  const result=await page.execute({mode:'act',operation_id:'navigation',action:{verb:'click',ref:target.ref},snapshot,deadline_at:250});
  assert.equal(result.status,'NOT_APPLIED');assert.equal(result.error.code,'UI_DEADLINE_EXCEEDED');
  assert.equal(result.effect_possible,false);assert.deepEqual(page.events,[]);
});

test('wide import definitions have addressed pages with one schema identity and explicit completeness',async()=>{
 const page=new Page(),c=importCoverageFixture(page,12);c.body.scrollWidth=c.header.scrollWidth=1620;
 const read=async offset=>(await page.execute({mode:'observe',import_column_page:{offset,limit:8}})).output.wizard.import_columns;
 const first=await read(0),last=await read(8);
 assert.equal(first.page.status,'complete_definition_page');assert.equal(first.page.total_columns,12);
 assert.equal(first.page.returned,8);assert.equal(first.page.next_offset,8);assert.equal(last.page.next_offset,null);
 assert.equal(first.page.schema_id,last.page.schema_id);assert.deepEqual(last.fields.map(f=>f.index),[8,9,10,11]);
 assert.equal(first.complete,false);assert.equal(first.page.source_schema_verified,false);assert.equal(first.definition_coverage.status,'partial');
 const legacy=(await page.observe()).wizard.import_columns;assert.equal(legacy.fields.length,8);assert.equal(legacy.page,undefined);
 c.cols[11].cells[1].ownText='changed label';
 assert.notEqual((await read(0)).page.schema_id,first.page.schema_id,'changing a field outside the page invalidates its definition identity');
});

test('a malformed field outside the selected page prevents complete schema pagination',async()=>{
 for(const fault of ['missing_cell','hidden_cell','missing_last','duplicate_header','gap','editor','foreign_header']) {
  const page=new Page(),c=importCoverageFixture(page,12);
  if(fault==='missing_cell')c.cols[11].cells[1].remove();
  if(fault==='hidden_cell')c.cols[11].cells[1].style.display='none';
  if(fault==='missing_last')c.cols[11].header.attrs.class='x-column-header';
  if(fault==='duplicate_header')page.add('div',c.cols[11].prefix,'Field11',c.cols[11].header.box,c.header).attrs.class='x-column-header';
  if(fault==='gap')c.cols[11].header.attrs['data-tid']=c.base+';normalHeaderCt;12';
  if(fault==='editor')page.add('div',c.base+';tbl;celleditor;cbx','',c.cols[0].header.box,c.form);
  if(fault==='foreign_header'){c.cols[11].header.remove();c.form.append(c.cols[11].header);}
  const result=await page.execute({mode:'observe',import_column_page:{offset:0,limit:8}});
  assert.equal(result.output.wizard.import_columns.page.status,'unverified',fault);
 }
});

test('import definition page rejects unbounded addresses before the browser',()=>{
 for(const p of [{offset:-1,limit:8},{offset:1000,limit:8},{offset:0,limit:9},{offset:0,limit:0},{offset:0.5,limit:1},{offset:0,limit:8,extra:1}])
  assert.throws(()=>makeWorkspaceUiCode({mode:'observe',import_column_page:p}),/bounded offset/);
});

test('horizontal scroll changes only its exact observed owner and refuses stale state and boundaries',async()=>{
 const page=new Page();page.context.innerWidth=1000;page.context.innerHeight=800;
 const outer=page.add('div','Outer','',{x:10,y:60,width:500,height:500}),inner=page.add('div','Inner','',{x:20,y:80,width:300,height:300},outer);
 for(const [el,width]of [[outer,2000],[inner,1000]])Object.assign(el,{scrollLeft:0,scrollWidth:width,clientWidth:300,style:{overflowX:'auto'}});
 page.add('button','Inner;btnRow','Row',undefined,inner);
 const initial=await page.observe(),target=initial.ui.elements.find(e=>e.tid==='Inner;btnRow');
 assert.ok(target.allowed_actions.includes('scroll_horizontal'));
 const result=await page.act({verb:'scroll_horizontal',ref:target.ref,delta_x:1000},initial);
 assert.equal(result.status,'SUCCEEDED');assert.equal(inner.scrollLeft,700);assert.equal(outer.scrollLeft,0);
 assert.ok(result.trace.some(e=>e.event==='ui_scroll_applied'&&e.axis==='horizontal'&&e.to===700));
 const stale=await page.act({verb:'scroll_horizontal',ref:target.ref,delta_x:-100},initial);
 assert.equal(stale.status,'NOT_APPLIED');assert.equal(stale.effect_possible,false);assert.equal(inner.scrollLeft,700);
 const boundary=await page.act({verb:'scroll_horizontal',ref:target.ref,delta_x:100},result.output);
 assert.equal(boundary.status,'NOT_APPLIED');assert.equal(boundary.effect_possible,false);assert.equal(outer.scrollLeft,0);
 for(const delta of [0,1001,-1001,1.5,'100'])assert.throws(()=>validateUiAction({verb:'scroll_horizontal',ref:target.ref,delta_x:delta}),/delta_x/);
 assert.throws(()=>validateUiAction({verb:'scroll_horizontal',ref:target.ref,delta_y:1}),/fields/);
});

test('addressed output definitions cover clipped rows while legacy coverage stays partial',async()=>{
 const page=new Page({ clock: fixtureClock().Date }),c=mappingCoverageFixture(page,66);
 const first=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
 assert.equal(first.output.wizard.output_columns.definition_coverage.status,'partial');
 const defs=first.output.wizard.output_columns;assert.equal(defs.page.status,'complete_definition_page');assert.equal(defs.page.total_columns,66);
 const last=await page.execute({mode:'observe',output_column_page:{offset:64,limit:8}});
 assert.equal(last.output.wizard.output_columns.page.schema_id,defs.page.schema_id);
 assert.deepEqual(last.output.wizard.output_columns.fields.map(f=>f.index),[64,65]);
 assert.equal(last.output.wizard.output_columns.page.next_offset,null);
 c.rows[65].children[0].ownText='Changed';
 const changed=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
 assert.notEqual(changed.output.wizard.output_columns.page.schema_id,defs.page.schema_id);
 assert.equal(changed.output.wizard.output_columns.complete,false);
});
for(const kind of ['missing_tail','virtual_scroll_extent','gap','missing_source','filter','foreign_boundview'])test('output page refuses '+kind,async()=>{
 const page=new Page(),c=mappingCoverageFixture(page,12);
 if(kind==='missing_tail')c.container.box.height+=25;
 if(kind==='virtual_scroll_extent')c.body.scrollHeight=1000;
 if(kind==='gap')c.rows[11].attrs['data-recordindex']='12';
 if(kind==='missing_source')c.rows[11].children[2].remove();
 if(kind==='filter')c.input.value='Field0';
 if(kind==='foreign_boundview')c.rows[11].attrs['data-boundview']='other';
 const result=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
 assert.equal(result.output.wizard.output_columns.page.status,'unverified_definition_page');
});

test('initial wrong-delimiter layout can be ready without accepting an overlong field name',async()=>{
 const page=new Page(),c=importCoverageFixture(page,1);
 c.cols[0].cells[0].ownText='Header_'.repeat(30);c.cols[0].cells[1].ownText='Header_'.repeat(30);
 const r=await page.execute({mode:'observe',import_column_page:{offset:0,limit:8}}),cols=r.output.wizard.import_columns;
 assert.equal(cols.initial_layout.status,'rendered_definition_layout');assert.equal(cols.page.status,'unverified');assert.equal(cols.complete,false);
 c.cols[0].cells[2].ownText='';
 const pending=await page.execute({mode:'observe',import_column_page:{offset:0,limit:8}});
 assert.equal(pending.output.wizard.import_columns.initial_layout.status,'unverified');
});

function bufferedMappingFixture(fault,{clock,count=20}={}) {
 const page=new Page({clock}),c=mappingCoverageFixture(page,20);
 const records=Array.from({length:count},(_,i)=>({isModel:true,internalId:100+i,
  data:{Index:i,Name:'Field'+i,DisplayName:'Field'+i,DataType:4,DataKind:1,DefaultUsageType:0}}));
 c.rows.forEach((row,i)=>{row.attrs['data-recordid']=String(records[i].internalId);});
 for(const row of c.rows.slice(12))row.remove();c.container.box.height=12*25;
 const source={items:records},collection={items:records,getSource:()=>source};
 const store={$className:'Ext.data.Store',isLoading:()=>false,getData:()=>collection,getCount:()=>count,getTotalCount:()=>count};
 page.context.Ext={getCmp:()=>({el:{dom:c.body},getStore:()=>store})};
 const evaluate=page.evaluate.bind(page);page.evaluate=(fn,arg)=>evaluate(fn,arg&&Object.hasOwn(arg,'mappingPage')?{...arg,definitionPrefix:arg.definitionPrefix??'MF;TF-1'}:arg);
 if(fault==='missing_source')c.rows[2].children[2].remove();
 if(fault==='foreign_record')c.rows[2].attrs['data-recordid']='999';
 if(fault==='name_mismatch')records[2].data.Name='Different';
 if(fault==='filtered_store')source.items=[...records,{isModel:true}];
 if(fault==='incomplete_store')collection.items=records.slice(0,12);
 if(fault==='loading')store.isLoading=()=>true;
 if(fault==='foreign_view')page.context.Ext.getCmp=()=>({el:{dom:c.form},getStore:()=>store});
 return {page,c,records};
}
test('buffered output page binds rendered records without declaring the prefix complete',async()=>{
 const {page}=bufferedMappingFixture();
 const first=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
 assert.equal(first.status,'SUCCEEDED');assert.equal(first.output.wizard.output_columns.page.status,'complete_definition_page');
 assert.equal(first.output.wizard.output_columns.page.total_columns,20);
 const tail=await page.execute({mode:'observe',output_column_page:{offset:8,limit:8}});
 assert.equal(tail.output.wizard.output_columns.page.status,'rendered_definition_window');
 assert.equal(tail.output.wizard.output_columns.fields.length,0);
 assert.equal(tail.output.wizard.output_columns.page.schema_id,first.output.wizard.output_columns.page.schema_id);
});
for(const fault of ['foreign_record','name_mismatch','filtered_store','incomplete_store','loading','foreign_view','missing_source'])
 test('buffered output page refuses '+fault,async()=>{
  const {page}=bufferedMappingFixture(fault),r=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
  assert.equal(r.output.wizard.output_columns.page.status,'unverified_definition_page');
 });

for(const cost of ['hit tests','descendant selectors','buffered row refs'])test('wide text import keeps output paging within budget for '+cost,async()=>{
 const clock=fixtureClock(),{page,c}=bufferedMappingFixture(null,{clock:clock.Date,count:1000});
 const root=c.form.getAttribute('data-tid');
 page.add('div',root+';ImportTextFileParamsWizard','',undefined,c.form).attrs.class='x-hidden-offsets';
 c.body.box.height=c.body.clientHeight=150;
 c.body.scrollHeight=25000;c.body.style.overflowY='auto';
 page.add('div','Overlay','',{x:100,y:200,width:100,height:25});
 const hit=page.document.elementFromPoint.bind(page.document);
 page.document.elementFromPoint=(x,y)=>{
   if(x>=100&&x<300&&y>=350&&y<400){if(cost==='hit tests')clock.advance(24);return c.form;}
   return hit(x,y);
 };
 const read=options=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,mode:'observe',
    prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},...options},
   async()=>({verified:true,surface:'wizard',node_id:'node',tid:root}));
 const roots=await read({discover_roots:true});
 assert.equal(roots.status,'SUCCEEDED',JSON.stringify(roots.trace));
 const request={root_ref:roots.output.wizard.root_ref,output_column_page:{offset:0,limit:8}};
 if(cost==='descendant selectors'){
   const query=page.document.querySelectorAll.bind(page.document);
   page.document.querySelectorAll=selector=>{
     if(selector.includes('] [data-tid]'))clock.advance(501);
     return query(selector);
   };
 }
 if(cost==='buffered row refs'){
   const initial=await read(request);
   assert.equal(initial.status,'SUCCEEDED');
   const state=vm.runInContext("globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')]",page.context);
   const rootRef=state.refs.get(request.root_ref);
   state.refs.delete(request.root_ref);
   state.refs.delete(initial.output.wizard.output_columns.auto_sync.ref);
   state.refs=new Map([[request.root_ref,rootRef],...state.refs]);
   // Model the cached refs of rows from earlier windows. The next scan
   // allocates a ref after observing the root, then a fresh read needs it.
   for(let i=state.refs.size;i<4096;i++)state.refs.set('buffered-'+i,rootRef);
   assert.equal((await read(request)).status,'SUCCEEDED');
 }
 const result=await read(request);
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.trace));
 const cols=result.output.wizard.output_columns;
 assert.equal(cols.page.status,'complete_definition_page');
 assert.equal(cols.page.total_columns,1000);
 const control=ref=>result.output.ui.elements.find(e=>e.ref===ref);
 assert.ok(control(cols.definition_scroll_ref).allowed_actions.includes('scroll'));
 assert.ok(control(cols.fields[1].name_ref).allowed_actions.includes('click'));
 for(const field of [cols.fields[0],cols.fields[7]]) {
   const cell=control(field.name_ref);
   assert.equal(cell.interaction.state,'point_not_observed');
   assert.deepEqual(Array.from(cell.allowed_actions),[]);
 }
});

for(const property of ['name','label'])for(const scoped of [false,true])test('import text editor separates the hidden original from the uncommitted draft: '+property+' (scoped='+scoped+')',async()=>{
 const page=new Page(),c=importCoverageFixture(page,3),row=property==='name'?0:1,cell=c.cols[0].cells[row];
 const original=cell.ownText;cell.ownText='';cell.attrs.class='x-grid-cell-selected';
 const old=page.add('div',null,original,cell.box,cell);old.attrs.class='x-grid-cell-inner';old.style.visibility='hidden';
 const base='MF;TF-1;WizrdMCF;ImportTextFileParamsWizard;ColumnDefsTuning;grdSettings;grd-1;tbl;celleditor;txt';
 const editor=page.add('div',base,'',cell.box,c.body),input=page.add('input',null,'',cell.box,editor);input.value='DraftValue';
 if(scoped){const rootRef=(await page.observe()).wizard.root_ref,evaluate=page.evaluate.bind(page);page.evaluate=(fn,arg)=>evaluate(fn,arg&&Object.hasOwn(arg,'mappingPage')?{...arg,definitionPrefix:'MF;TF-1',rootRef}:arg);}
 const first=await page.execute({mode:'observe',import_column_page:{offset:0,limit:8}});
 assert.equal(first.output.wizard.import_columns.page.status,'unverified');
 const e=first.output.wizard.import_column_editor;assert.equal(e.status,'observed');assert.equal(e.property,property);
 assert.equal(e.original_value,original);assert.equal(e.value,'DraftValue');assert.equal(e.settings_applied,false);
 const control=first.output.ui.elements.find(c=>c.ref===e.input_ref);
 assert.ok(control?.allowed_actions.includes('fill'),JSON.stringify({control,editor:e,scan:first.output.scan}));
 assert.doesNotThrow(()=>validateUiAction({verb:'fill',ref:e.input_ref,text:'NewValue'},first.output));
 assert.doesNotThrow(()=>validateUiAction({verb:'press',ref:e.input_ref,key:'Enter'},first.output));
 old.remove();const second=await page.execute({mode:'observe',import_column_page:{offset:0,limit:8}});
 assert.equal(second.output.wizard.import_column_editor.status,'unobserved_or_ambiguous');
});

test('an empty native process console exposes only its bound context gesture and completed filter',async()=>{
 for(const mode of ['valid','foreign_store','foreign_dom','loading','hidden']) {
  const page=new Page();page.context.innerWidth=1000;page.context.innerHeight=800;const panel=page.add('div','ConsoleForm','',{x:0,y:400,width:900,height:300});
  const store={$className:'Ext.data.TreeStore',isLoading:()=>mode==='loading'},views={};
  const grids=['treepanel;tree','grd;tbl'].map((suffix,i)=>{
    const e=page.add('div','ConsoleForm;ProgressForm;trpProgress;'+suffix,'',{x:i*400,y:420,width:400,height:250},panel);
    e.attrs.id='grid'+i;e.id=e.attrs.id;
    views[e.id]={el:{dom:mode==='foreign_dom'?{}:e},getStore:()=>mode==='foreign_store'&&i?{}:store};return e;
  });
  page.context.Ext={getCmp:id=>views[id]};
  if(mode==='hidden')panel.style.display='none';
  const portal=page.add('div','mnContextMenu','',{x:40,y:430,width:200,height:80});
  const filter=page.add('div','mnContextMenu;mniShowCompletedProcesses','Completed',{x:45,y:435,width:150,height:25},portal);filter.attrs.class='x-menu-item-unchecked';
  page.add('div','mnContextMenu;mniShowNodeToProcess','Show Node',{x:45,y:465,width:150,height:25},portal);
  const s=await page.observe(),gs=s.ui.elements.filter(e=>e.process_grid),menus=s.ui.elements.filter(e=>e.process_menu);
  assert.equal(gs.length,mode==='valid'?2:0,mode);assert.equal(menus.length,mode==='valid'?1:0,mode);
  if(mode==='valid') {
    assert.deepEqual(gs[1].allowed_actions,['right_click','press'],JSON.stringify(gs[1]));assert.equal(menus[0].process_menu.checked,false);
    assert.equal(s.process_console.execution_verified,false);
    const r=await page.act({verb:'right_click',ref:gs[1].ref},s);assert.equal(r.status,'SUCCEEDED');
    assert.equal(r.output.verification_required,true);
  }
 }
});

test('Table add/enter controls are bound to native output panels, not repeated card labels',async()=>{
 for(const mode of ['valid','clipped_add','numbered','hidden_enter','foreign_panel','foreign_card','wrong_vendor','duplicate_add']) {
  const page=new Page();page.context.innerWidth=1000;page.context.innerHeight=800;
  class ViewsForm{};class BrowseViewVendor{};
  const root=page.add('div','MF;TF-1;ViewsForm','',{x:0,y:50,width:900,height:700});
  const panel=page.add('div','MF;TF-1;ViewsForm;cntPorts;11111111-1111-1111-1111-111111111111','',{x:50,y:100,width:600,height:400},root);
  const add=page.add('div','MF;TF-1;ViewsForm;ViewerAddCard'+(mode==='numbered'?'-1':''),'Add',{x:70,y:120,width:150,height:120},panel);
  if(mode==='clipped_add')add.box.y=770;
  const cardTid='MF;TF-1;ViewsForm;ViewerCard'+(mode==='numbered'?'-1':'');
  const card=page.add('div',cardTid,'Table',{x:240,y:120,width:150,height:120},panel);
  const hoverEnter=page.add('button',cardTid+';btnEnter','Table',{x:250,y:130,width:100,height:30},card);
  if(mode==='hidden_enter')hoverEnter.box={x:250,y:130,width:0,height:0};
  const nativePanel={el:{dom:panel}},nativeCard={FView:{el:{dom:card}}};
  const model=Object.assign(new ViewsForm(),{FView:{el:{dom:root}},FPortList:{'11111111-1111-1111-1111-111111111111':{Type:0,Panel:nativePanel}},
    FViewDescList:{'22222222-2222-2222-2222-222222222222':{PortPanel:nativePanel,ViewerCard:nativeCard,Vendor:new BrowseViewVendor()}}});
  page.app.Application={FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:model}})}}}}};
  if(mode==='foreign_panel')nativePanel.el.dom=page.add('div','foreign');
  if(mode==='foreign_card')nativeCard.FView.el.dom=page.add('div','foreign');
  if(mode==='wrong_vendor')model.FViewDescList['22222222-2222-2222-2222-222222222222'].Vendor={};
  if(mode==='duplicate_add')page.add('div',add.attrs['data-tid'],'Other add',{x:450,y:120,width:100,height:100},panel);
  const s=await page.observe(),adds=s.ui.elements.filter(e=>e.viewer_card?.kind==='add'),enters=s.ui.elements.filter(e=>e.viewer_card?.kind==='enter');
  assert.equal(adds.length,['foreign_panel','duplicate_add'].includes(mode)?0:1,mode);
  assert.equal(enters.length,['foreign_panel','foreign_card','wrong_vendor'].includes(mode)?0:1,mode);
  if(mode==='clipped_add'){let clicked;const click=page.mouse.click;page.mouse.click=async(x,y,...args)=>{clicked={x,y};return click(x,y,...args);};const result=await page.act({verb:'click',ref:adds[0].ref},s);assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));assert.ok(clicked.y<800);}
  if(enters.length){assert.equal(enters[0].tid,cardTid);assert.deepEqual(enters[0].allowed_actions,['enter_table']);assert.equal(enters[0].viewer_card.view_guid,'22222222-2222-2222-2222-222222222222');}
 }
});

function pagedTableFixture() {
 const f=candidateTableFixture();f.grid.id=f.grid.attrs.id;
 const records=Array.from({length:66},(_,i)=>({isModel:true,internalId:String(100+i),data:{Index:i,Name:i===0?'Region':i===1?'Amount':'Field'+i,
  DisplayName:i===0?'Region':i===1?'Amount':'Field'+i,SourceColumnIndex:i,DataType:i===0?5:3,InGrid:true,DisplayFormat:'0.00'}}));
 for(const [i,row] of f.rows.entries())row.attrs['data-recordid']=records[i].internalId;
 const store={$className:'Ext.data.Store',isLoading:()=>false,getCount:()=>records.length,getData:()=>({items:records})};
 f.page.context.Ext={getCmp:id=>id==='view-table'?{el:{dom:f.grid},getStore:()=>store}:undefined};
 return {...f,records,store};
}
test('Table format page separates full cached metadata from painted editable rows',async()=>{
 const f=pagedTableFixture();
 const first=(await f.page.execute({mode:'observe',table_format_page:{offset:0,limit:8}})).output;
 assert.equal(first.table_settings.format.page.total_columns,66);assert.equal(first.table_settings.format.metadata_fields.length,8);
 assert.equal(first.table_settings.format.page.status,'rendered_definition_window');assert.equal(first.table_settings.format.fields.length,2);
 assert.equal(first.table_settings.format.fieldlist_complete,false);
 const last=(await f.page.execute({mode:'observe',table_format_page:{offset:64,limit:8}})).output;
 assert.equal(last.table_settings.format.page.schema_id,first.table_settings.format.page.schema_id);
 assert.equal(last.table_settings.format.metadata_fields[1].name_key,'Field65');assert.equal(last.table_settings.format.fields.length,0);
 assert.equal(last.ui.elements.filter(e=>e.table_field).length,0);
 f.records[0].data.DisplayFormat='0';
 const formatChange=(await f.page.execute({mode:'observe',table_format_page:{offset:0,limit:8}})).output;
 assert.equal(formatChange.table_settings.format.page.schema_id,first.table_settings.format.page.schema_id);
 f.records[65].data.Name='Renamed';
 const schemaChange=(await f.page.execute({mode:'observe',table_format_page:{offset:0,limit:8}})).output;
 assert.notEqual(schemaChange.table_settings.format.page.schema_id,first.table_settings.format.page.schema_id);
});
for(const mode of ['foreign_record','type_mismatch','label_mismatch','loading','duplicate_source','duplicate_name','accessor'])
 test('Table format cached page refuses '+mode,async()=>{
  const f=pagedTableFixture();
  if(mode==='foreign_record')f.rows[0].attrs['data-recordid']='other';
  if(mode==='type_mismatch')f.records[0].data.DataType=3;
  if(mode==='label_mismatch')f.records[0].data.DisplayName='other';
  if(mode==='loading')f.store.isLoading=()=>true;
  if(mode==='duplicate_source')f.records[2].data.SourceColumnIndex=0;
  if(mode==='duplicate_name')f.records[2].data.Name='Region';
  if(mode==='accessor')Object.defineProperty(f.records[0].data,'Name',{get(){throw Error('Getter must not execute');}});
  const result=await f.page.execute({mode:'observe',table_format_page:{offset:0,limit:8}});
  assert.equal(result.status,'SUCCEEDED');assert.equal(result.output.table_settings.format.page.schema_id,undefined);
  assert.equal(result.output.ui.elements.filter(e=>e.table_field).length,0);
 });

for(const mode of ['valid','foreign_store','foreign_grid','foreign_port','wrong_vendor','hidden'])
 test('Table horizontal control binds native owner: '+mode,async()=>{
  const page=new Page();page.context.innerWidth=1000;page.context.innerHeight=800;
  const evaluate=page.evaluate.bind(page);page.evaluate=(fn,arg)=>evaluate(fn,arg&&Object.hasOwn(arg,'mappingPage')?{...arg,definitionPrefix:'MF;TF-1'}:arg);
  class ViewsForm{};class BrowseViewVendor{};
  const owner=page.add('div','MF;TF-1;ViewsForm','',{x:0,y:50,width:900,height:700});
  const key='MF;TF-1;ViewsForm;BrowseView',root=page.add('div',key,'',{x:0,y:50,width:900,height:700},owner);
  const grid=page.add('div',key+';grdData;grd-1;tbl','',{x:50,y:100,width:800,height:600},root);grid.id='native-grid';grid.attrs.id=grid.id;
  Object.assign(grid,{scrollLeft:0,scrollWidth:3000,clientWidth:800});grid.style.overflowX='auto';
  const store={$className:'Ext.data.BufferedStore'},panel={},base={FView:{el:{dom:root}},FBrowseViewDataSourceController:{FDataStore:store}};
  const view={BaseView:base,PortPanel:panel,Vendor:new BrowseViewVendor()};
  const model=Object.assign(new ViewsForm(),{FView:{el:{dom:owner}},FPortList:{port:{Type:0,Panel:panel}},FViewDescList:{view}});
  page.app.Application={FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:model}})}}}}};
  page.context.Ext={getCmp:id=>id===grid.id?{el:{dom:mode==='foreign_grid'?{}:grid},getStore:()=>mode==='foreign_store'?{}:store}:undefined};
  if(mode==='foreign_port')view.PortPanel={};if(mode==='wrong_vendor')view.Vendor={};if(mode==='hidden')root.style.display='none';
  const s=await page.observe(),controls=s.ui.elements.filter(e=>e.table_scroller);
  assert.equal(controls.length,mode==='valid'?1:0,mode);
  if(mode==='valid') {assert.deepEqual(controls[0].allowed_actions,['scroll_horizontal']);assert.deepEqual(controls[0].table_scroller,{view_guid:'view',port_guid:'port',table_tid:key});
   assert.deepEqual(controls[0].signature.table_scroller,controls[0].table_scroller);assert.equal(controls[0].label,'');}
 });

for(const mode of ['owned','hidden','foreign','duplicate','transient']) {
 test('source validation after one Next gesture: '+mode,async()=>{
  const page=new Page(),c=wizardStepFixture(page);
  c.marker.attrs['data-tid']=c.base+';ImportTextFilePreviewWizard;edtFileName';
  page.add('button',c.base+';btnError','Подробнее',{x:100,y:100,width:10,height:10},c.form);
  const snapshot=await page.observe(),button=snapshot.ui.elements.find(e=>e.wizard_step);
  let error,waits=0;
  const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);
   const owner=mode==='foreign'?page.add('div','MF;TF-2;WizrdMCF;ImportTextFilePreviewWizard;edtFileName'):c.marker;
   error=page.add('div',null,'Файл "/missing.csv" не найден',undefined,owner);error.attrs.class='x-form-error-msg';
   if(mode==='hidden')error.style.display='none';
   if(mode==='duplicate'){const second=page.add('div',null,'Other',undefined,owner);second.attrs.class='x-form-error-msg';}
  };
  page.waitForTimeout=async ms=>{page.clock.advance(ms);waits++;if(mode==='transient' && waits===1){error.remove();c.advance();}};
  const result=await page.act({verb:'wizard_step',ref:button.ref,expected_stage:'input_mapping'},snapshot);
  assert.equal(page.events.filter(e=>e==='click').length,1);
  if(mode==='owned'){
   assert.equal(result.status,'AMBIGUOUS');assert.equal(result.effect_possible,true);
   assert.equal(result.error.code,'WIZARD_SOURCE_VALIDATION_FAILED');assert.match(result.error.message,/missing.csv/);
   assert.equal(waits,1);assert.ok(result.trace.some(e=>e.event==='wizard_source_validation_failed'));
  }else if(mode==='transient')assert.equal(result.status,'SUCCEEDED');
  else {assert.equal(result.error.code,'WIZARD_STEP_NOT_CONFIRMED');assert.ok(!result.trace.some(e=>e.event==='wizard_source_validation_failed'));}
 });
}

// Live 2026-12-23: a sliding window page refused by Loginom was waited out for 20 seconds and reported as an elapsed deadline.
for(const mode of ['refused','passing','silent','stale'])test('a wizard page refused by Loginom ends the step with its reason: '+mode,async()=>{
 const page=new Page(),c=wizardStepFixture(page);let error,waits=0;
 const show=()=>{error=page.add('button',c.base+';btnError','',{x:100,y:100,width:10,height:10},c.form);
  if(mode!=='silent')error.attrs['data-qtip']='Не задан источник: <b>Prev</b>';};
 // An error left from before the click is still being rechecked by Loginom.
 if(mode==='stale')show();
 const snapshot=await page.observe(),button=snapshot.ui.elements.find(e=>e.wizard_step);
 const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);if(mode!=='stale')show();};
 page.waitForTimeout=async ms=>{page.clock.advance(ms);if(++waits===(mode==='stale'?9:2)&&['passing','stale'].includes(mode)){error.remove();c.advance();}};
 const result=await page.act({verb:'wizard_step',ref:button.ref,expected_stage:'input_mapping'},snapshot);
 assert.equal(page.events.filter(e=>e==='click').length,1);
 if(['passing','stale'].includes(mode))assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 else assert.equal(result.status,'AMBIGUOUS');
 if(mode==='refused'){
  assert.equal(result.error.code,'WIZARD_PAGE_REFUSED');assert.match(result.error.message,/Не задан источник: Prev$/);assert.ok(waits<=5);
 }
 if(mode==='silent')assert.equal(result.error.code,'WIZARD_STEP_NOT_CONFIRMED');
});

test('Table datetime selection exposes only its bound date formatting controls',async()=>{
 const f=candidateTableFixture();f.rows[1].querySelectorAll('.bg-TBGDataType-dtFloat')[0].attrs.class='bg-TBGDataType-dtDateTime';
 const state=(await f.page.execute({mode:'observe'})).output.table_settings.format;
 assert.equal(state.selected_numeric,undefined);assert.equal(state.selected_datetime.name_key,'Amount');
 assert.equal(state.selected_datetime.source_index,1);assert.equal(state.selected_datetime.format_string.value,'0.00');
 assert.equal(state.selected_datetime.losslessness_verified,false);
 f.rows[0].attrs.class+=' x-grid-item-selected';
 assert.equal((await f.page.execute({mode:'observe'})).output.table_settings.format.selected_datetime,undefined);
});

test('native process scroll uses only the observed console grid owner',async()=>{
 const page=new Page();page.waitForTimeout=async ms=>{page.clock.advance(ms);};page.context.innerWidth=1000;page.context.innerHeight=800;
 const panel=page.add('div','ConsoleForm','',{x:0,y:400,width:900,height:300});
 const store={$className:'Ext.data.TreeStore',isLoading:()=>false},views={};
 const grids=['treepanel;tree','grd;tbl'].map((suffix,i)=>{
  const e=page.add('div','ConsoleForm;ProgressForm;trpProgress;'+suffix,'',{x:i*400,y:420,width:400,height:154},panel);
  Object.assign(e,{scrollTop:0,scrollHeight:241,clientHeight:154});e.style.overflowY='auto';e.attrs.id='process-grid'+i;e.id=e.attrs.id;
  views[e.id]={el:{dom:e},getStore:()=>store};return e;
 });
 page.context.Ext={getCmp:id=>views[id]};
 const s=await page.observe(),owner=s.ui.elements.find(e=>e.process_grid?.grid_id===grids[0].id);
 assert.ok(owner.allowed_actions.includes('scroll'));
 const result=await page.act({verb:'scroll',ref:owner.ref,delta_y:87},s);
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));assert.equal(grids[0].scrollTop,87);assert.equal(grids[1].scrollTop,0);
 assert.ok(result.trace.some(t=>t.event==='ui_scroll_applied'&&t.owner_ref===owner.ref&&t.from===0&&t.to===87));
 const stale=await page.act({verb:'scroll',ref:owner.ref,delta_y:87},s);
 assert.notEqual(stale.status,'SUCCEEDED');assert.equal(grids[0].scrollTop,87);
});

function scrolledProcessWindowFixture(prefix='ConsoleForm') {
 const page=new Page();page.context.innerWidth=1000;page.context.innerHeight=800;
 const panel=page.add('div',prefix,'',{x:0,y:400,width:900,height:300});
 const model={isModel:true,internalId:'record-5',data:{id:'5',loaded:true},childNodes:[]};
 const root={isModel:true,data:{loaded:true},childNodes:[model]};
 const store={$className:'Ext.data.TreeStore',isLoading:()=>false,getRoot:()=>root,getAt:i=>i===4?model:null},views={};
 const grids=['treepanel;tree','grd;tbl'].map((suffix,i)=>{
  const e=page.add('div',prefix+';ProgressForm;trpProgress;'+suffix,'',{x:i*400,y:420,width:400,height:154},panel);
  Object.assign(e,{scrollTop:87,scrollHeight:241,clientHeight:154});e.style.overflowY='auto';e.attrs.id='process-window'+i;e.id=e.attrs.id;
  views[e.id]={el:{dom:e},getStore:()=>store};return e;
 });
 const rows=grids.map((g,i)=>{
  const row=page.add('table',null,'',{x:i*400,y:440,width:400,height:24},g);
  Object.assign(row.attrs,{class:'x-grid-item','data-recordid':'record-5','data-recordindex':'4','data-boundview':g.id});return row;
 });
 const id=page.add('td',prefix+';ProgressForm;colId_Root>Task','5',{x:0,y:440,width:40,height:24},rows[0]);
 const cell=page.add('td',prefix+';ProgressForm;colProcess_Root>Task','Task',{x:40,y:440,width:300,height:24},rows[0]);
 const progress=page.add('td',prefix+';ProgressForm;colProgress_Root>Task','',{x:400,y:440,width:300,height:24},rows[1]);
 page.context.Ext={getCmp:id=>views[id]};return {page,store,root,model,grids,rows,id,cell,progress};
}

test('scrolled process window offers native-bound rows without claiming complete history',async()=>{
 const f=scrolledProcessWindowFixture(),s=await f.page.observe();
 assert.equal(s.process_console.status,'rendered_process_window');
 assert.equal(s.process_console.top_level_complete,false);assert.equal(s.process_console.details_complete,false);
 assert.equal(s.process_console.top_level_rendered_coverage,false);
 const row=s.ui.elements.find(e=>e.process_row?.record_id==='record-5');
 assert.ok(row?.allowed_actions.includes('right_click'));assert.equal(row.process_row.record_index,4);
});

// A chat that has run its nodes for a while keeps 35-38 rows here, six of them in sight. Live 28.12: the Stop and Delete icons of every
// row, also below the window, were 74 of the 86 elements of each reading, and every step of a long chat took a third longer.
test('a step reads the same number of elements however long the process console has grown',async()=>{
 const read=async count=>{
  const page=new Page({clock:fixtureClock().Date});page.context.innerWidth=1000;page.context.innerHeight=800;
  const panel=page.add('div','ConsoleForm','',{x:0,y:400,width:900,height:300}),base='ConsoleForm;ProgressForm;',views={};
  const models=Array.from({length:count},(_,i)=>({isModel:true,internalId:'record-'+i,data:{id:String(i+1),loaded:true},childNodes:[]}));
  const root={isModel:true,data:{loaded:true},childNodes:models},store={$className:'Ext.data.TreeStore',isLoading:()=>false,getRoot:()=>root,getAt:i=>models[i]};
  const grids=['treepanel;tree','grd;tbl'].map((suffix,i)=>{
   const e=page.add('div',base+'trpProgress;'+suffix,'',{x:i*400,y:420,width:400,height:154},panel);
   Object.assign(e,{scrollTop:0,scrollHeight:24*count,clientHeight:154});e.style.overflowY='auto';e.attrs.id=e.id='process-list'+i;
   views[e.id]={el:{dom:e},getStore:()=>store};return e;
  });
  models.forEach((model,i)=>{
   const y=420+24*i,path='Root>Task-'+i,[left,right]=grids.map((g,j)=>{const row=page.add('table',null,'',{x:j*400,y,width:400,height:24},g);
    Object.assign(row.attrs,{class:'x-grid-item','data-recordid':model.internalId,'data-recordindex':String(i),'data-boundview':g.id});return row;});
   page.add('td',base+'colId_'+path,String(i+1),{x:0,y,width:40,height:23},left);page.add('td',base+'colProcess_'+path,'Task',{x:40,y,width:300,height:23},left);
   page.add('td',base+'colProgress_'+path,'',{x:400,y,width:300,height:23},right);
   for(const [j,name] of ['Stop','Delete'].entries())page.add('img',null,'',{x:704+30*j,y:y+3,width:16,height:18},page.add('td',base+'colAction'+name+'_'+path,'',{x:700+30*j,y,width:30,height:23},right)).attrs.role='button';
  });
  page.context.Ext={getCmp:id=>views[id]};
  const binding={node:{node_id:'node'},workflow_ref:{navigation_path:[],prefix:'MF;TF-1'}};
  const step=options=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,prepared_node_context:binding,...options},async()=>({verified:true,surface:'graph'}));
  const roots=await step({mode:'observe',discover_roots:true});
  const console_=roots.output.ui.elements.find(e=>e.tid==='ConsoleForm'),detail=await step({mode:'observe',root_ref:console_.ref});
  return {page,step,detail:detail.output,elements:detail.output.ui.elements,regions:roots.output.ui.elements,own:(await page.observe()).ui.elements};
 };
 const short=await read(10),long=await read(38),tids=xs=>Array.from(xs,e=>e.tid);
 assert.deepEqual(tids(long.elements),tids(short.elements));assert.deepEqual(tids(long.regions),tids(short.regions));
 // The rows in sight keep their rights, and one of them still opens its menu.
 const row=long.elements.find(e=>e.process_row?.record_id==='record-3');
 assert.deepEqual(clone(row.allowed_actions),['click','right_click','press']);
 assert.equal((await long.step({mode:'act',action:{verb:'right_click',ref:row.ref},snapshot:long.detail})).status,'SUCCEEDED');
 // The agent's own look at the page is not a step's reading: it stays as it was.
 assert.equal(long.own.filter(e=>e.role==='button'&&e.tid===null).length,76);
});

test('process rows use their observed point above the console bottom gutter and recheck it',async()=>{
 // LAB-1855 execution-events.jsonl:565: row y=608..631, visible point y=613.75.
 for(const verb of ['click','right_click'])for(const covered of [false,true]){
  const f=scrolledProcessWindowFixture('MF;ConsoleForm');
  f.page.context.innerWidth=1024;f.page.context.innerHeight=633;
  f.page.viewportSize=()=>({width:1024,height:633});
  f.grids.forEach(g=>g.box={...g.box,y:533,height:100});
  f.cell.box={x:110,y:608,width:250,height:23};
  const gutter=f.page.add('div',null,'',{x:0,y:619,width:1024,height:14});
  const snapshot=await f.page.observe(),row=snapshot.ui.elements.find(e=>e.process_row?.record_id==='record-5');
  assert.equal(row.interaction.state,'point_observed');
  assert.deepEqual(row.interaction.point,{x:235,y:613.75});
  if(covered)f.page.beforeHandleGeometry=target=>{if(target===f.cell){gutter.box.y=608;gutter.box.height=25;}};
  const result=await f.page.act({verb,ref:row.ref},snapshot);
  assert.equal(result.status,covered?'NOT_APPLIED':'SUCCEEDED',JSON.stringify(result.error));
  assert.deepEqual(f.page.clickedPoints,covered?[]:[{...row.interaction.point,clickCount:1}]);
  if(!covered)assert.equal(f.page.clickedButton,verb==='right_click'?'right':'left');
  if(covered){assert.equal(result.error.code,'UI_REFERENCE_OBSCURED');assert.equal(result.effect_possible,false);assert.equal(result.cleanup_complete,true);}
 }
});

test('issue579 retains the exact process row when the two console views renumber history separately',async()=>{
 // execution-events.jsonl:5990,6016,6028: history evicts group 1 at launch 21.
 // Left process retains Activation-20 while right controls use Activation-19;
 // viewport 1920x945, tree (50,769,325,174), final scrollTop/max_top=691.
 for(const fault of [null,'caption','record','index','view','duplicate']){
  const f=scrolledProcessWindowFixture(),base='ConsoleForm;ProgressForm;',name='Выручка_себестоимость_валовая_прибыль';
  f.page.context.innerWidth=1920;f.page.context.innerHeight=945;
  f.grids[0].box={x:50,y:769,width:325,height:174};f.grids[1].box={x:361,y:769,width:1557,height:174};
  f.grids.forEach(g=>Object.assign(g,{scrollTop:691,scrollHeight:865,clientHeight:174}));
  f.cell.box={x:110,y:919,width:250,height:23};f.id.ownText='21.1';f.model.data.id='21.1';
  const left='Root>Активация_узлов-20>'+name,right='Root>Активация_узлов-19>'+name;
  f.cell.attrs['data-tid']=base+'colProcess_'+left;f.id.attrs['data-tid']=base+'colId_'+left;
  f.progress.attrs['data-tid']=base+'colProgress_'+(fault==='caption'?right+'Other':right);
  if(fault==='record')f.rows[1].attrs['data-recordid']='foreign';
  if(fault==='index')f.rows[1].attrs['data-recordindex']='3';
  if(fault==='view')f.rows[1].attrs['data-boundview']='foreign';
  if(fault==='duplicate')f.page.add('td',f.progress.attrs['data-tid'],'',undefined,f.rows[1]);
  const s=await f.page.observe(),row=s.ui.elements.find(e=>e.process_row?.record_id==='record-5');
  if(fault){assert.equal(row,undefined,fault);continue;}
  assert.equal(s.process_console.status,'rendered_process_window');
  assert.equal(row.tid,base+'colProcess_'+left);assert.ok(row.allowed_actions.includes('right_click'));
  assert.equal(row.process_row.record_index,4);assert.equal(s.process_console.top_level_complete,false);
 }
});

test('native process captions containing code tokens remain process controls, not editors',async()=>{
 for(const prefix of ['ConsoleForm','MF;ConsoleForm'])for(const name of ['Расчёт продаж JavaScript','python','script','codeeditor','Точные токены Bread и Milk','Token count','Проверка пароля','secret report','api_key statistics']){
  const f=scrolledProcessWindowFixture(prefix),path='Root>'+name.replace(/\s/g,'_');
  for(const [cell,column] of [[f.id,'colId_'],[f.cell,'colProcess_'],[f.progress,'colProgress_']])cell.attrs['data-tid']=prefix+';ProgressForm;'+column+path;
  f.cell.ownText=name;
  const expander=f.page.add('img',f.cell.attrs['data-tid']+';TreeExpander','',{x:44,y:442,width:12,height:18},f.cell);
  expander.attrs.class='x-tree-expander';
  const s=await f.page.observe(),row=s.ui.elements.find(e=>e.process_row),toggle=s.ui.elements.find(e=>e.process_expander);
  assert.ok(row?.allowed_actions.includes('right_click'),name);assert.deepEqual(clone(toggle.allowed_actions),['click']);
  assert.ok(!row.allowed_actions.includes('fill'));assert.ok(!row.allowed_actions.includes('double_click'));
  const result=await f.page.act({verb:'right_click',ref:row.ref},s);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 }
});

test('process caption keywords preserve secret field and session value redaction',async()=>{
 const {createRedactor}=await import('../lib/redact.mjs');
 for(const mode of ['safe','name','id','aria-label','autocomplete','ancestor','password','hidden','file']){
  const f=scrolledProcessWindowFixture(),path='Root>Точные_токены_Bread_и_Milk';
  for(const [cell,column] of [[f.id,'colId_'],[f.cell,'colProcess_'],[f.progress,'colProgress_']])cell.attrs['data-tid']='ConsoleForm;ProgressForm;'+column+path;
  f.cell.ownText='Точные токены Bread и Milk';
  if(['name','id','aria-label','autocomplete'].includes(mode))f.cell.attrs[mode]='password';
  if(mode==='ancestor')f.rows[0].attrs['aria-label']='secret';
  if(['password','hidden','file'].includes(mode)){
   f.cell.tagName='INPUT';f.cell.attrs.type=mode;
  }
  const observed=await f.page.observe();
  if(mode!=='safe'){
   assert.equal(observed.ui.elements.some(e=>e.process_row),false,mode);continue;
  }
  assert.ok(observed.ui.elements.some(e=>e.process_row));
  const secret='session-sensitive-value',key='sk-'+ 'a'.repeat(24);
  f.cell.ownText+=' '+secret+' '+key;
  const redactor=createRedactor([secret]),clean=redactor.redact(await f.page.observe());
  assert.ok(clean.ui.elements.some(e=>e.process_row));
  assert.ok(!JSON.stringify(clean).includes(secret));assert.ok(!JSON.stringify(clean).includes(key));
  assert.ok(JSON.stringify(clean).includes('Точные токены'));
 }
});

test('process caption exemption retains native binding, editor, name, link and secret guards',async()=>{
 for(const mode of ['name','id','editor','href','secret','wrong_tag','editable','foreign_record','foreign_view','duplicate']){
  const f=scrolledProcessWindowFixture(),stem='ConsoleForm;ProgressForm;';
  f.cell.ownText='Расчёт продаж JavaScript';
  f.cell.attrs['data-tid']=stem+'colProcess_Root>Расчёт_продаж_JavaScript';f.id.attrs['data-tid']=stem+'colId_Root>Расчёт_продаж_JavaScript';f.progress.attrs['data-tid']=stem+'colProgress_Root>Расчёт_продаж_JavaScript';
  if(mode==='name')f.cell.attrs.name='javascript-editor';
  if(mode==='id')f.cell.attrs.id='script-editor';
  if(mode==='editor')f.rows[0].attrs.class+=' CodeMirror';
  if(mode==='href'){f.cell.tagName='A';f.cell.attrs.href='javascript:void(0)';}
  if(mode==='secret')f.cell.attrs.name='private_key';
  if(mode==='wrong_tag')f.cell.tagName='INPUT';
  if(mode==='editable')f.cell.attrs.contenteditable='true';
  if(mode==='foreign_record')f.rows[1].attrs['data-recordid']='foreign';
  if(mode==='foreign_view')f.rows[0].attrs['data-boundview']='foreign';
  if(mode==='duplicate')f.page.add('td',f.cell.attrs['data-tid'],'JavaScript',undefined,f.rows[0]);
  const s=await f.page.observe(),row=s.ui.elements.find(e=>e.tid===f.cell.attrs['data-tid']);
  assert.ok(!row?.allowed_actions.includes('right_click'),mode);assert.equal(f.page.events.length,0);
 }
});

test('scrolled process window refuses detached, foreign and clipped row bindings',async()=>{
 const changes=[f=>{f.store.getAt=()=>({...f.model});},f=>{f.rows[1].attrs['data-recordid']='foreign';},
  f=>{f.rows[1].attrs['data-boundview']='foreign';},f=>{f.rows[1].attrs['data-recordindex']='3';},
  f=>{f.id.ownText='6';},f=>{f.progress.attrs['data-tid']='ConsoleForm;ProgressForm;colProgress_Root>Other';},
  f=>{f.cell.box.y=560;},f=>{f.root.data.loaded=false;},f=>{f.model.data.loading=true;},
  f=>{f.root.childNodes.push(f.model);}];
 for(const change of changes){const f=scrolledProcessWindowFixture();change(f);const s=await f.page.observe();
  assert.equal(s.ui.elements.some(e=>e.process_row),false);assert.notEqual(s.process_console.status,'rendered_process_window');}
});

test('global output editor is typed only when its native record belongs to the active mapping',async()=>{
 for(const mappingForm of ['DataSetOutputSocketWizard','ColumnsMappingEngineOutputPortWizard','DerivedDataSourceOutputSocketWizard','DerivedDataSourceMappingEngineOutputPortWizard']) for(const mode of ['bound','foreign_record','foreign_wizard','wrong_index','add_mode','multiple_records','wrong_view','unselected']) {
  const page=new Page(),base='MF;TF-1;WizrdMCF;',wizard=page.add('div',base.slice(0,-1));
  const stem=base+mappingForm+';';page.add('button',stem+'btnAddMappingColumn','',undefined,wizard);
  const grid=page.add('div',stem+'grdTargetColumns;tbl','',undefined,wizard);grid.id='mapping-view';grid.attrs.id=grid.id;
  const row=page.add('table',null,'',undefined,grid);row.attrs={class:mode==='unselected'?'x-grid-item':'x-grid-item-selected','data-recordindex':mode==='wrong_index'?'1':'0','data-recordid':'r1','data-boundview':mode==='wrong_view'?'foreign':grid.id};
  page.add('td',stem+'colName_A','A',undefined,row);
  const label=page.add('td',stem+'colDisplayName_A','A',undefined,row);page.add('span',null,'',undefined,label).attrs.class='bg-TBGDataType-dtInteger';
  page.add('td',stem+'colDataKind_A','Дискретный',undefined,row);page.add('td',stem+'colDefaultUsageType_A','Не задано',undefined,row);
  const form=page.add('div','EditColumnDefForm');form.id='output-editor';form.attrs.class='x-window';
  for(const [key,value] of [['edtName','A'],['edtDisplayName','A'],['cbxDataType','Целый'],['cbxDataKind','Дискретный'],['cbxUsageType','Не задано']]) {
   const owner=page.add('div','EditColumnDefForm;'+key,'',undefined,form),input=page.add('input',null,'',undefined,owner);input.value=value;
  }
  const record={isModel:true,internalId:'r1'},store={$className:'Ext.data.Store',isLoading:()=>false,getAt:i=>i===0?record:null};
  const native={FView:{el:{dom:form}},FAddMode:mode==='add_mode',Records:mode==='multiple_records'?[record,record]:[mode==='foreign_record'?{...record}:record]};
  page.context.Ext={getCmp:id=>id===form.id?{Controller:native}:id===grid.id?{el:{dom:grid},getStore:()=>store}:null};
  page.app.Application={FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:{FView:{el:{dom:mode==='foreign_wizard'?form:wizard}}}}})}}}}};
  const full=await page.observe(),formRef=full.ui.dialogs[0].ref;
  for(const discover_roots of [false,true,'editor_root']) {
   const reply=await page.execute({mode:'observe',...(discover_roots==='editor_root'?{root_ref:formRef}:{discover_roots})});assert.equal(reply.status,'SUCCEEDED');const s=reply.output;
   assert.equal(s.wizard.column_parameters.status,mode==='bound'?'observed':'ambiguous',mappingForm+':'+mode+':'+discover_roots);
   if(mode==='bound')assert.equal(s.wizard.column_parameters.selected_column?.name,'A',mappingForm+':'+discover_roots);
   if(discover_roots!==true)assert.equal(s.ui.elements.some(e=>e.wizard_field?.scope==='output_column'),mode==='bound',mode);
  }
 }
});

test('output field cells are actionable only in a complete observed definition',async()=>{
 for(const fault of ['none','filter','wrong_view']) {
  const page=new Page(),f=mappingCoverageFixture(page);
  if(fault==='filter')f.input.value='Field';if(fault==='wrong_view')f.rows[0].attrs['data-boundview']='foreign';
  const s=await page.observe(),controls=s.ui.elements.filter(e=>e.output_column);
  if(fault==='none'){assert.equal(controls.length,4);assert.ok(controls.every(e=>e.allowed_actions.includes('double_click')));assert.ok(controls.every(e=>e.signature.output_column.name===e.output_column.name));}
  else assert.equal(controls.length,0);
 }
});

test('output cell gestures recheck the visible point when the center is covered',async()=>{
 for(const mode of ['partial','covered_after_read']) {
  const page=new Page(),f=mappingCoverageFixture(page),cell=f.rows[0].children[0];
  const original=page.document.elementFromPoint.bind(page.document);let covered=false;
  page.document.elementFromPoint=(x,y)=>x>=cell.box.x&&x<=cell.box.x+cell.box.width&&y>=cell.box.y&&y<=cell.box.y+cell.box.height
   ?!covered&&y<cell.box.y+8?cell:page.document.body:original(x,y);
  const s=await page.observe(),target=s.ui.elements.find(e=>e.tid===f.base+'colName_Field0');
  assert.ok(target.allowed_actions.includes('double_click'));assert.ok(target.interaction.point.y<cell.box.y+8);
  if(mode==='covered_after_read')covered=true;
  const result=await page.act({verb:'double_click',ref:target.ref},s);
  assert.equal(result.status==='SUCCEEDED',mode==='partial');
  assert.equal(page.events.filter(e=>e==='double_click').length,mode==='partial'?1:0);
  if(mode==='partial')assert.deepEqual(page.clickedPoints.at(-1),{...target.interaction.point,clickCount:2});
 }
});

test('file row gestures recheck the visible point when the center is covered',async()=>{
 for(const mode of ['partial','covered_after_read']) {
  const page=new Page(),table=page.add('div','MF;TF-1;FileStorageForm;pnlFileStorage;tbl');
  page.context.innerWidth=1000;page.context.innerHeight=800;
  const row=page.add('table',null,'',undefined,table);row.attrs.class='x-grid-item';
  const cell=page.add('td','MF;TF-1;FileStorageForm;colName_sample_csv','sample.csv',undefined,row);
  const original=page.document.elementFromPoint.bind(page.document);let covered=false;
  page.document.elementFromPoint=(x,y)=>x>=cell.box.x&&x<=cell.box.x+cell.box.width&&y>=cell.box.y&&y<=cell.box.y+cell.box.height
   ?!covered&&y<cell.box.y+8?cell:page.document.body:original(x,y);
  const s=await page.observe(),target=s.ui.elements.find(e=>e.tid===cell.getAttribute('data-tid'));
  assert.ok(target.allowed_actions.includes('double_click'));assert.ok(target.interaction.point,JSON.stringify({mode,target}));assert.ok(target.interaction.point.y<cell.box.y+8);
  if(mode==='covered_after_read')covered=true;
  const result=await page.act({verb:'double_click',ref:target.ref},s);
  assert.equal(result.status==='SUCCEEDED',mode==='partial');
  assert.equal(page.events.filter(e=>e==='double_click').length,mode==='partial'?1:0);
  if(mode==='partial')assert.deepEqual(page.clickedPoints.at(-1),{...target.interaction.point,clickCount:2});
 }
});

async function cancelProcessFixture() {
  const {readFileSync}=await import('node:fs');
  const source=JSON.parse(readFileSync(new URL('./fixtures/process-console-run15.json',import.meta.url),'utf8'));
    // This large synthetic console verifies ownership, not host scheduling.
    // Scan time limits have separate tests with explicit clock advancement.
    const page=new Page({clock:fixtureClock().Date});page.context.innerWidth=1440;page.context.innerHeight=1000;
    const panel=page.add('div','ConsoleForm','',{x:48,y:397,width:1392,height:603});
    const grids=[];
    for(const g of source.grids) {
      const grid=page.add('div',g.attributes['data-tid'],'',g.rect,panel);grid.attrs.id=g.attributes.id;grid.id=grid.attrs.id;
      Object.assign(grid,{scrollTop:g.scroll.top,scrollLeft:g.scroll.left,clientWidth:g.scroll.clientWidth,clientHeight:g.scroll.clientHeight,scrollWidth:g.scroll.scrollWidth,scrollHeight:g.scroll.scrollHeight});
      const container=page.add('div',null,'',g.containers[0].rect,grid);container.attrs.class='x-grid-item-container';container.style.transform='none';
      for(const r of g.rows) {
        const row=page.add('table',null,'',r.rect,container);Object.assign(row.attrs,r.attributes,{class:'x-grid-item'});
        for(const c of r.cells){const cell=page.add('td',c.attributes['data-tid'],c.text,c.rect,row);cell.attrs.class=c.classes;}
      }
      grids.push({grid,container});
    }
    const portal=page.add('div','mnContextMenu','',{x:180,y:480,width:330,height:90});
    const showNode=page.add('div','mnContextMenu;mniShowNodeToProcess','Показать узел',{x:200,y:540,width:300,height:24},portal);
    grids[0].container.children.at(-1).attrs.class+=' x-grid-item-selected';
    const menu=page.add('div','mnContextMenu;mniShowCompletedProcesses','Отображать завершенные процессы',{x:200,y:500,width:300,height:24},portal);menu.attrs.class='x-menu-item-checked';

  const cancel=page.add('div','mnContextMenu;mniCancel','Отменить',{x:200,y:570,width:300,height:24},portal);
  portal.box.height=120;
  const owner={FGuid:'node-a',data:{}},record={isModel:true,internalId:'2854',data:{id:'15.4',ModelNode:owner.data,
    CanCancelProcess:true,Status:1,ProgressBarCls:'bg-progress-ptpsProcessing'},childNodes:[]};
  const root={isModel:true,internalId:'root-a',data:{loaded:true},childNodes:[record]};
  const store={$className:'Ext.data.TreeStore',getRoot:()=>root,isLoading:()=>false};
  const views=grids.map(({grid})=>({el:{dom:grid},getStore:()=>store}));
  page.context.Ext={getCmp:id=>views.find(v=>v.el.dom.id===id)};
  page.app.Application={FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:{FDiagram:{FNodes:{FCollection:[owner]}}}}})}}}}};
  const binding={node:{node_id:'node-a'},workflow_ref:{navigation_path:[],prefix:'MF;TF-1'}};
  // The native node-context reader has its own suite; keep it fixed here to
  // isolate the process-menu guards and their pre-gesture revalidation.
  const execute=options=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
    {expected_build:build,expected_origin:origin,prepared_node_context:binding,...options},async()=>({verified:true,surface:'graph'}));
  return {page,cancel,owner,record,root,grids,execute};
}
test('cancel process is typed and binds exact native record root and owner',async()=>{
 const f=await cancelProcessFixture(),r=await f.execute({mode:'observe'});
 assert.equal(r.status,'SUCCEEDED');const item=r.output.ui.elements.find(e=>e.tid==='mnContextMenu;mniCancel');
 assert.deepEqual(Array.from(item.allowed_actions),['cancel_process']);
 assert.deepEqual(clone(item.process_menu.cancellation),{root_id:'root-a',record_id:'2854',process_id:'15.4',node_id:'node-a',
   owner_verified:true,can_cancel:true,source:'native_process_model_identity'});
 assert.throws(()=>validateUiAction({verb:'click',ref:item.ref},r.output));
 const applied=await f.execute({mode:'act',action:{verb:'cancel_process',ref:item.ref},snapshot:r.output});
 assert.equal(applied.status,'SUCCEEDED');assert.equal(f.page.events.filter(e=>e==='click').length,1);
});
// Live 28.12: the launched node waited for a request above it, so only its launch as a whole could be cancelled.
const waitingLaunch=f=>{
 const child=(internalId,id,data)=>({isModel:true,internalId,data:{id,Status:0,...data},childNodes:[]});
 const waiting=child('waiting','15.2',{ModelNode:f.owner.data,CanCancelProcess:false,ProgressBarCls:'bg-progress-ptpsNotStarted'});
 Object.assign(f.record.data,{id:'15',ModelNode:null,loaded:true});
 f.record.childNodes=[child('above','15.1',{ModelNode:{},CanCancelProcess:true,ProgressBarCls:'bg-progress-ptpsProcessing'}),waiting];
 return waiting;
};
test('a running launch is offered for cancelling through the child of the prepared node that waits in it',async()=>{
 const f=await cancelProcessFixture();waitingLaunch(f);
 const item=(await f.execute({mode:'observe'})).output.ui.elements.find(e=>e.tid==='mnContextMenu;mniCancel');
 assert.deepEqual(clone(item.process_menu.cancellation),{root_id:'root-a',record_id:'2854',process_id:'15',node_id:'node-a',
  owner_verified:true,can_cancel:true,source:'native_process_model_identity',waiting_process_id:'15.2',waiting_record_id:'waiting'});
});
for(const [name,change] of Object.entries({
 'another launch':(f,waiting)=>waiting.data.ModelNode={},
 'a launch whose own child has started':(f,waiting)=>Object.assign(waiting.data,{CanCancelProcess:true,ProgressBarCls:'bg-progress-ptpsProcessing'}),
 'a launch whose children are not loaded':f=>f.record.data.loaded=false,
 'a finished launch':f=>Object.assign(f.record.data,{CanCancelProcess:false,Status:3,ProgressBarCls:'bg-progress-ptpsCompleted'}),
 'two own children':(f,waiting)=>f.record.childNodes[0].data.ModelNode=waiting.data.ModelNode,
}))test('cancelling is not offered for '+name,async()=>{
 const f=await cancelProcessFixture();change(f,waitingLaunch(f));
 const item=(await f.execute({mode:'observe'})).output.ui.elements.find(e=>e.tid==='mnContextMenu;mniCancel');
 assert.equal(item?.process_menu?.cancellation,undefined);assert.ok(!item?.allowed_actions.includes('cancel_process'));
});
for(const fault of ['owner','record','root','completed','not_cancellable','unknown_status','duplicate','selected','unbound'])
 test('cancel process refuses '+fault+' before any gesture',async()=>{
  const f=await cancelProcessFixture(),r=await f.execute({mode:'observe'});
  const item=r.output.ui.elements.find(e=>e.tid==='mnContextMenu;mniCancel');assert.ok(item);
  if(fault==='owner')f.record.data.ModelNode={};
  if(fault==='record')f.record.internalId='new-record';
  if(fault==='root')f.root.internalId='new-root';
  if(fault==='completed'){f.record.data.Status=3;f.record.data.ProgressBarCls='bg-progress-ptpsCompleted';}
  if(fault==='not_cancellable')f.record.data.CanCancelProcess=false;
  if(fault==='unknown_status')f.record.data.ProgressBarCls='bg-progress-ptpsUnknown';
  if(fault==='duplicate')f.root.childNodes.push(f.record);
  if(fault==='selected')f.grids[0].container.children[0].attrs.class+=' x-grid-item-selected';
  const a=await f.execute({mode:'act',action:{verb:'cancel_process',ref:item.ref},snapshot:r.output,
    ...(fault==='unbound'?{prepared_node_context:undefined}:{})});
  assert.equal(a.status,'NOT_APPLIED');assert.equal(a.effect_possible,false);assert.deepEqual(f.page.events,[]);
 });


test('Files root breadcrumb exposes only a click owned by the unique current navigation panel',async()=>{
 for(const mode of ['owned','foreign','outside','duplicate','hidden','wrong_label']) {
  const page=new Page(),prefix='MF;TF-1;',panel=page.add('div',prefix+'NavigationBar;NavigationPanel');
  page.context.innerWidth=1000;page.context.innerHeight=800;
  const tid=prefix+'cnrNaviMode;b.s_Сервер>Файлы';
  const crumb=page.add('a',tid,mode==='wrong_label'?'Пакеты':'Файлы',undefined,mode==='outside'?undefined:panel);
  if(mode==='foreign')panel.attrs['data-tid']='MF;TF-2;NavigationBar;NavigationPanel';
  if(mode==='duplicate')page.add('a',tid,'Файлы',undefined,panel);
  if(mode==='hidden')crumb.style.display='none';
  const observed=await page.observe(),found=observed.ui.elements.filter(e=>e.tid===tid);
  if(mode==='owned') {assert.equal(found.length,1);assert.deepEqual(found[0].allowed_actions,['click']);}
  else assert.equal(found.length,0,mode);
 }
});

for(const locked of [false,true])test('D50 pre-gesture lock drift refuses without clicking and retains both exact contexts: '+locked,async()=>{
 const page=new Page();page.add('button','MF;cntMain;tlbMainToolbar;btnProgress','Процессы');
 const owner={verified:true,document_id:'doc',workflow_id:'workflow',node_id:'node',surface:'graph',tid:'MF;TF-1;Graph;Reform'};
 let reads=0,acting=false;
 const reader=async()=>({...owner,locked:acting&&++reads>=3?locked:!locked});
 const run=options=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
  {expected_build:build,expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},...options},reader);
 const observed=await run({mode:'observe'}),control=observed.output.ui.elements.find(e=>e.tid.endsWith(';btnProgress'));
 acting=true;
 const refused=await run({mode:'act',operation_id:'lock-drift',action:{verb:'click',ref:control.ref},snapshot:observed.output});
 assert.equal(refused.status,'NOT_APPLIED');assert.equal(refused.phase,'preconditions');
 assert.equal(refused.error.code,'PREPARED_NODE_CONTEXT_CHANGED');assert.equal(refused.effect_possible,false);assert.equal(refused.cleanup_complete,true);
 assert.deepEqual(page.events,[]);
 const drift=refused.trace.find(e=>e.event==='prepared_node_context_changed_before_gesture');
 assert.ok(drift);assert.deepEqual(clone(drift.before),{...owner,locked:!locked});assert.deepEqual(clone(drift.after),{...owner,locked});
});

test('read-only graph unlock discards a mixed snapshot and preserves identity guards',async()=>{
 for(const mode of ['unlock','foreign','unstable']) {
  const page=new Page();page.add('div','MF;TF-1;ModelForm;cmpDiagram');
  let reads=0;
  const reader=async()=>{reads++;return {verified:true,document_id:mode==='foreign'&&reads>1?'foreign':'doc',
    workflow_id:'workflow',node_id:'node',surface:'graph',tid:'MF;TF-1;Graph;Node',
    locked:mode==='unstable'?reads%2===1:reads===1};};
  const result=await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
    {mode:'observe',discover_roots:true,expected_build:build,expected_origin:origin,
     prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}}},reader);
  assert.deepEqual(page.events,[]);
  if(mode==='unlock') {
   assert.equal(result.status,'SUCCEEDED');assert.equal(result.output.prepared_node_context.locked,false);
   assert.equal(result.trace.filter(e=>e.event==='node_graph_lock_rediscovery').length,1);
  } else {
   assert.equal(result.status,'NOT_APPLIED');assert.equal(result.error.code,'PREPARED_NODE_CONTEXT_CHANGED');
   assert.equal(result.trace.filter(e=>e.event==='node_graph_lock_rediscovery').length,mode==='unstable'?2:0);
  }
 }
});

test('grouped definition pages accept stale local totals only with a complete idle cache',async()=>{
 for(const fault of ['none','stale','remote','pending','filtered','no_source','foreign_proxy']) {
  const {page,c,records}=bufferedMappingFixture();
  const rename=e=>{if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid'].replace('ColumnsMappingEngineOutputPortWizard','DerivedDataSourceMappingEngineOutputPortWizard');for(const child of e.children)rename(child);};rename(c.form);
  records.forEach((r,i)=>{r.data.GroupField=i<19?'':'Исключенные';r.data.Index=i<19?i:0;});
  const store=page.context.Ext.getCmp().getStore(),proxy={$className:'bg.ext.CollectionProxy',pendingOperations:{}};
  store.getTotalCount=()=>fault==='stale'?21:19;store.currentPage=1;store.getRemoteFilter=()=>fault==='remote';store.getRemoteSort=()=>false;store.getProxy=()=>proxy;
  if(fault==='pending')proxy.pendingOperations={one:{}};
  if(fault==='foreign_proxy')proxy.$className='RemoteProxy';
  if(fault==='filtered')store.getData().getSource().items=records.slice(1);
  if(fault==='no_source')store.getData().getSource=()=>null;
  const r=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
  assert.equal(r.output.wizard.output_columns.page.status,['none','stale'].includes(fault)?'complete_definition_page':'unverified_definition_page',fault);
 }
});

test('grouped mapping pages bind group-local indexes and permit only subpixel table rounding',async()=>{
 for(const family of ['DerivedDataSourceOutputSocketWizard','DerivedDataSourceMappingEngineOutputPortWizard']) for(const fault of ['none','clipped','group','index']) {
  const {page,c,records}=bufferedMappingFixture();
  const rename=e=>{if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid'].replace('ColumnsMappingEngineOutputPortWizard',family);for(const child of e.children)rename(child);};rename(c.form);
  records.forEach((r,i)=>{r.data.GroupField=i<10?'':'Исключенные';r.data.Index=i<10?i:i-10;});
  c.rows[11].box.width+=fault==='clipped'?2:1/128;
  if(fault==='group')records[19].data.GroupField='Unknown';
  if(fault==='index')records[19].data.Index=19;
  const r=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
  assert.equal(r.output.wizard.output_columns.page.status,fault==='none'?'complete_definition_page':'unverified_definition_page',fault);
  if(fault==='none')assert.equal(r.output.wizard.output_columns.page.total_columns,20);
 }
});

function graphLaunchFixture(){
 const page=new Page();page.context.innerWidth=1440;page.context.innerHeight=1000;const nodeDom=page.add('div','MF;TF-1;Graph;Calculator','',{x:100,y:100,width:100,height:50});
 const button=page.add('button','MF;TF-1;ModelForm;btnToggleActivateCurrent','',{x:400,y:50,width:30,height:25});
 button.id='run-button';button.attrs['data-qtip']='Выполнить узел (F9)';
 page.add('span',null,'',{x:405,y:55,width:10,height:10},button).attrs.class='bg-icon-run_current';
 const owner={FGuid:'node-a',FCell:{},FLocked:false};let selection=[owner.FCell];
 class ModelForm{};const model=new ModelForm();model.FDiagram={FNodes:{FCollection:[owner]},FmxGraph:{container:nodeDom.parentElement,getSelectionCells:()=>selection,view:{getState:()=>({shape:{node:nodeDom}})}}};
 const native={el:{dom:button},disabled:false,tooltip:'Выполнить узел'};
 page.context.Ext={getCmp:id=>id===button.id?native:null};page.app.ModelForm=ModelForm;
 page.app.Application={FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:model}})}}}}};
 const binding={node:{node_id:'node-a'},workflow_ref:{navigation_path:[],prefix:'MF;TF-1'}};
 const execute=options=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,{expected_build:build,expected_origin:origin,prepared_node_context:binding,...options},async()=>({verified:true,surface:'graph'}));
 return {page,button,owner,native,model,select:s=>selection=s,execute};
}
test('graph launch only exposes typed execution for the exact native selected node',async()=>{
 const f=graphLaunchFixture(),r=await f.execute({mode:'observe'});assert.equal(r.status,'SUCCEEDED');
 const e=r.output.ui.elements.find(e=>e.tid===f.button.attrs['data-tid']);assert.deepEqual(clone(e.allowed_actions),['execute_graph_node'],JSON.stringify(e));
 assert.equal(e.graph_execution.node_id,'node-a');assert.throws(()=>validateUiAction({verb:'click',ref:e.ref},r.output));
 const done=await f.execute({mode:'act',action:{verb:'execute_graph_node',ref:e.ref},snapshot:r.output});assert.equal(done.status,'SUCCEEDED');assert.equal(f.page.events.filter(e=>e==='click').length,1);
});
test('graph launch geometry drift is refused before the gesture',async()=>{
 const fixture=graphLaunchFixture(),observed=await fixture.execute({mode:'observe'});
 const control=observed.output.ui.elements.find(element=>element.tid===fixture.button.attrs['data-tid']);
 fixture.page.beforeHandleGeometry=element=>{if(element===fixture.button)element.box.x+=2;};
 const outcome=await fixture.execute({mode:'act',action:{verb:'execute_graph_node',ref:control.ref},snapshot:observed.output});
 assert.equal(outcome.status,'NOT_APPLIED');assert.equal(outcome.phase,'preconditions');
 assert.equal(outcome.error.code,'UI_REFERENCE_STALE');assert.equal(outcome.error.message,'Observed control geometry changed');
 assert.equal(outcome.effect_possible,false);assert.equal(outcome.cleanup_complete,true);
 assert.equal(outcome.trace.some(entry=>['ui_preconditions_verified','ui_gesture_applied'].includes(entry.event)),false);
 assert.equal(fixture.page.events.filter(event=>event==='click').length,0);
});
test('graph launch refuses a repainted body of the same selected node before the execution gesture',async()=>{
 const f=graphLaunchFixture(),view=f.model.FDiagram.FmxGraph.view,original=view.getState;let reads=0;
 view.getState=()=>{
  if(++reads<3)return original();
  return {shape:{node:f.page.add('div','MF;TF-1;Graph;Calculator','',{x:100,y:100,width:100,height:50})}};
 };
 const observed=await f.execute({mode:'observe'}),button=observed.output.ui.elements.find(e=>e.tid===f.button.attrs['data-tid']);
 const outcome=await f.execute({mode:'act',action:{verb:'execute_graph_node',ref:button.ref},snapshot:observed.output});
 assert.equal(outcome.error.code,'GRAPH_EXECUTION_CONTEXT_CHANGED');assert.equal(outcome.status,'NOT_APPLIED');
 assert.equal(outcome.effect_possible,false);assert.equal(outcome.cleanup_complete,true);
 assert.equal(f.page.events.filter(e=>e==='click').length,0);
});
for(const [name,mutate] of Object.entries({unselected:f=>f.select([]),foreign:f=>f.select([{}]),multiple:f=>f.select([f.owner.FCell,{}]),locked:f=>f.owner.FLocked=true,disabled:f=>f.native.disabled=true,deactivate:f=>f.native.tooltip='Деактивировать узел',duplicate:f=>f.model.FDiagram.FNodes.FCollection.push({...f.owner}),foreign_button:f=>f.native.el.dom={}}))test('graph launch refuses native '+name+' drift without a gesture',async()=>{
 const f=graphLaunchFixture(),r=await f.execute({mode:'observe'}),e=r.output.ui.elements.find(e=>e.tid===f.button.attrs['data-tid']);
 assert.ok(e.graph_execution);mutate(f);
 const done=await f.execute({mode:'act',action:{verb:'execute_graph_node',ref:e.ref},snapshot:r.output});assert.notEqual(done.status,'SUCCEEDED');assert.equal(f.page.events.filter(e=>e==='click').length,0);
});

test('graph launch remains observable when inspection is scoped to the graph container',async()=>{
 const f=graphLaunchFixture(),roots=await f.execute({mode:'observe',discover_roots:true});
 const root=roots.output.ui.elements.find(e=>e.tid==='MF;TF-1;ModelForm;cmpDiagram');assert.ok(root);
 const r=await f.execute({mode:'observe',root_ref:root.ref});assert.equal(r.status,'SUCCEEDED');
 const e=r.output.ui.elements.find(e=>e.tid===f.button.attrs['data-tid']);assert.ok(e);assert.deepEqual(clone(e.allowed_actions),['execute_graph_node']);
});

test('a prepared import wizard can be observed on a large page with matching definitions outside it',async()=>{
 const page=new Page({clock:fixtureClock().Date}),c=importCoverageFixture(page);
 const binding={node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}};
 const read=options=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
  {expected_build:build,expected_origin:origin,prepared_node_context:binding,mode:'observe',import_column_page:{offset:0,limit:8},...options},
  async()=>({verified:true,surface:'wizard',node_id:'node'}));
 const initial=await read({discover_roots:true});
 assert.equal(initial.status,'SUCCEEDED');
 const root=initial.output.wizard.root_ref;
 const background=page.add('div','Background');
 for(let i=100;i<6101;i++)page.add('div',c.base+';normalHeaderCt;'+i,'',undefined,background);
 assert.equal((await read({})).error.code,'UI_SCAN_LIMIT');
 const scoped=await read({root_ref:root});
 assert.equal(scoped.status,'SUCCEEDED',scoped.error?.message);
 assert.equal(scoped.output.observation_root.ref,root);
 assert.equal(scoped.output.wizard.import_columns.page.status,'complete_definition_page');
 assert.equal(scoped.output.wizard.import_columns.page.total_columns,3);
 assert.deepEqual(clone(scoped.output.wizard.import_columns.fields.map(f=>f.name)),['Field0','Field1','Field2']);
});

test('prepared 1000-column import keeps page refs and rejects hidden or sensitive offscreen definitions',async()=>{
 const page=new Page({clock:fixtureClock().Date}),c=importCoverageFixture(page,1000);
 const binding={node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}};
 const read=async (offset,scope={discover_roots:true})=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
  {expected_build:build,expected_origin:origin,prepared_node_context:binding,mode:'observe',import_column_page:{offset,limit:8},...scope},
  async()=>({verified:true,surface:'wizard',node_id:'node'})));
 const first=await read(0),last=await read(992);
 assert.equal(first.status,'SUCCEEDED');assert.equal(last.status,'SUCCEEDED');
 assert.equal(first.output.wizard.import_columns.page.total_columns,1000);assert.equal(last.output.wizard.import_columns.page.status,'complete_definition_page');
 assert.equal(last.output.scan.max_ms,4500);
 assert.equal(first.output.wizard.import_columns.page.schema_id,last.output.wizard.import_columns.page.schema_id);
 assert.deepEqual(last.output.wizard.import_columns.fields.map(f=>f.index),[992,993,994,995,996,997,998,999]);
 assert.ok(last.output.scan.visited_elements<6000);
 const root=last.output.wizard.root_ref;
 const sameRoot=await read(992,{root_ref:root});
 assert.equal(sameRoot.status,'SUCCEEDED','full definition identities must not evict the actionable root');
 c.cols[999].cells[1].style.display='none';assert.equal((await read(0)).output.wizard.import_columns.page.status,'unverified');
 c.cols[999].cells[1].style.display='block';c.cols[999].cells[1].attrs['aria-label']='password';
 assert.equal((await read(0)).output.wizard.import_columns.page.status,'unverified');
 delete c.cols[999].cells[1].attrs['aria-label'];
 page.add('div',c.base+';normalHeaderCt;1000','',undefined,c.header);
 const overflow=await read(0,{root_ref:root});
 assert.equal(overflow.status,'NOT_APPLIED');assert.equal(overflow.effect_possible,false);
 assert.equal(overflow.error.code,'UI_SCAN_LIMIT');
 assert.match(overflow.error.message,/limit: elements, stage: import_definitions/);
 assert.match(overflow.error.message,/reduce the number of source columns before retrying/);
 assert.ok(overflow.trace.some(entry=>entry.event==='ui_scan_limit'&&entry.limit_kind==='elements'&&entry.scan_stage==='import_definitions'));
});

test('import definition paging explains the read-only refusal from a 1001-column wizard',async()=>{
 const page=new Page({clock:fixtureClock().Date});
 importCoverageFixture(page,1001);
 const node={document_id:'doc',workflow_id:'wf',node_id:'node'};
 const binding={document_id:'doc',node,workflow_ref:{workflow_id:'wf',prefix:'MF;TF-1',
  tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]}};
 const evaluate=page.evaluate.bind(page);
 page.evaluate=async (fn,arg)=>arg?.document_id===binding.document_id&&arg?.node?.node_id===node.node_id
  ? {...node,verified:true,surface:'wizard'} : evaluate(fn,arg);
 const journal=[];
 let browserRefusal;
 const channel=createNodeProcedure({operation:{id:'import-limit',deadline:10000,action:{action_key:'node.apply',revision:'1'}},
  preparedNodeContext:binding,targetOrigin:origin,targetBuild:build,now:()=>1,
  record:async entry=>{journal.push(entry);return structuredClone(entry);},
  execute:async code=>{
   browserRefusal=clone(await vm.runInContext('('+code+')',page.context)(page));
   return {...browserRefusal,error:{...browserRefusal.error,message:'arbitrary browser content'}};
  }});
 const advice=/reduce the number of source columns before retrying/i;
 await assert.rejects(readImportDefinitionPages(channel),error=>{
  assert.equal(browserRefusal.status,'NOT_APPLIED');
  assert.equal(browserRefusal.effect_possible,false);
  assert.equal(browserRefusal.error.code,'UI_SCAN_LIMIT');
  assert.match(browserRefusal.error.message,advice);
  assert.match(error.message,advice);
  assert.doesNotMatch(error.message,/arbitrary browser content/);
  assert.equal(error.nodeObservationRefusal.error.code,'UI_SCAN_LIMIT');
  assert.match(error.nodeObservationRefusal.error.message,advice);
  assert.equal(error.nodeObservationRefusal.effect_possible,false);
  return true;
 });
 const refused=journal.find(entry=>entry.phase==='node_observation_refused');
 assert.equal(refused.stage,'roots');
 assert.match(refused.outcome.error.message,advice);
 assert.ok(refused.outcome.trace.some(e=>e.event==='ui_scan_limit'&&e.limit_kind==='elements'&&e.scan_stage==='import_definitions'));
 assert.doesNotMatch(JSON.stringify(refused),/arbitrary browser content/);
 assert.deepEqual(page.events,[]);
});

test('wide import configuration and recovery avoid checking the full guards on preview cells',async()=>{
 const clock=fixtureClock(),page=new Page({clock:clock.Date}),fixture=importCoverageFixture(page,400);
 const preview=page.add('div',fixture.base.replace(/;grdSettings;.*/,';grdData'),'',undefined,fixture.form);
 for(let row=0;row<12;row++)for(let column=0;column<400;column++){
  const tid=preview.attrs['data-tid']+';colValue_'+row+'_'+column;
  const cell=page.add('div',tid,'',undefined,preview);page.add('span',tid+';Value','1',undefined,cell);
 }
 const close=page.add('button','MF;TF-1;WizrdMCF;btnClose','Закрыть',undefined,fixture.form);
 const binding={node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}};
 const read=options=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
  {expected_build:build,expected_origin:origin,prepared_node_context:binding,mode:'observe',...options},
  async()=>({verified:true,surface:'wizard',node_id:'node'}));
 const matches=Element.prototype.matches;
 Element.prototype.matches=function(selector){
  if(selector.startsWith('[data-tid*=";WizrdMCF;PythonColumnsWizard;')&&selector.includes('[role="alert"]'))clock.advance(0.08);
  return matches.call(this,selector);
 };
 try {
  const roots=await read({discover_roots:true});
  assert.equal(roots.status,'SUCCEEDED',JSON.stringify(roots.trace));
  const root_ref=roots.output.wizard.root_ref;
  const configured=await read({root_ref,import_column_page:{offset:392,limit:8}});
  assert.equal(configured.status,'SUCCEEDED',JSON.stringify(configured.trace));
  assert.equal(configured.output.wizard.settings.fields.null_marker.value,'old');
  assert.equal(configured.output.wizard.import_columns.page.total_columns,400);
  const recovery=await read({root_ref});
  assert.equal(recovery.status,'SUCCEEDED',JSON.stringify(recovery.trace));
  assert.ok(recovery.output.ui.elements.some(element=>element.tid===close.attrs['data-tid']&&element.allowed_actions.includes('click')));
  const hit=page.document.elementFromPoint.bind(page.document);
  page.document.elementFromPoint=(x,y)=>x===close.box.x+close.box.width/2&&y===close.box.y+close.box.height/2
    ?fixture.form:hit(x,y);
  const coveredCenter=await read({root_ref});
  assert.equal(coveredCenter.status,'SUCCEEDED');
  assert.equal(coveredCenter.output.ui.elements.find(element=>element.tid===close.attrs['data-tid']).interaction.state,'point_not_observed');
  page.document.elementFromPoint=hit;
  const blocker=page.add('div',null,'Warning',undefined,preview);blocker.attrs.role='dialog';blocker.attrs['aria-label']='Warning';
  const blocked=await read({root_ref});
  assert.equal(blocked.status,'SUCCEEDED');assert.deepEqual(Array.from(blocked.output.ui.dialogs,dialog=>dialog.title),['Warning']);
  blocker.remove();
  page.add('button',close.attrs['data-tid'],'Duplicate Close',undefined,preview);
  const ambiguous=await read({root_ref});
  assert.equal(ambiguous.status,'SUCCEEDED');
  assert.equal(ambiguous.output.wizard.controls.btnClose.status,'ambiguous');
 } finally {Element.prototype.matches=matches;}
});

test('paged import probes native points only inside the rendered definition viewport',async()=>{
 const clock=fixtureClock(),page=new Page({clock:clock.Date}),fixture=importCoverageFixture(page,400);
 fixture.body.box.height=50;
 fixture.body.style.overflowY='hidden';
 const hit=page.document.elementFromPoint.bind(page.document);
 page.document.elementFromPoint=(x,y)=>{
  if(x>=100&&y>=275&&y<350){clock.advance(24);return fixture.form;}
  return hit(x,y);
 };
 const binding={node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}};
 const read=options=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
  {expected_build:build,expected_origin:origin,prepared_node_context:binding,mode:'observe',...options},
  async()=>({verified:true,surface:'wizard',node_id:'node'}));
 const roots=await read({discover_roots:true});
 const result=await read({root_ref:roots.output.wizard.root_ref,import_column_page:{offset:0,limit:8}});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.trace));
 assert.equal(result.output.wizard.import_columns.page.total_columns,400);
 const refs=result.output.wizard.import_columns.fields[0].cell_refs;
 const control=property=>result.output.ui.elements.find(element=>element.ref===refs[property]);
 assert.equal(control('name').interaction.state,'point_observed');
 assert.equal(control('type').interaction.state,'point_not_observed');
});

test('a populated console scans nested cell wrappers without quadratic work',async()=>{
 const page=new Page({clock:fixtureClock().Date});page.context.innerWidth=1440;page.context.innerHeight=1000;
 const panel=page.add('div','ConsoleForm','',{x:0,y:0,width:1400,height:950});
 for(let i=0;i<400;i++){
  const cell=page.add('td',null,'',{x:(i%20)*60,y:Math.floor(i/20)*30,width:60,height:30},panel);
  const inner=page.add('div',null,'value'+i,{x:(i%20)*60,y:Math.floor(i/20)*30,width:60,height:30},cell);inner.attrs.class='x-grid-cell-inner';
 }
 const roots=await page.execute({mode:'observe',discover_roots:true});
 const root=roots.output.ui.elements.find(e=>e.tid==='ConsoleForm');assert.ok(root);
 const scoped=await page.execute({mode:'observe',root_ref:root.ref});
 assert.equal(scoped.status,'SUCCEEDED');assert.equal(scoped.output.scan.complete,true);
 assert.equal(scoped.output.ui.table_cells.length,120);assert.equal(scoped.output.ui.table_cells[0].text,'value0');
});

 test('input-port finish waits for transient toast without repeating the gesture or accepting other dialogs',async()=>{
  for(const mode of ['toast','foreign_toast','permanent_toast']){
   const {page}=await inputPortFinishFixture(mode),snapshot=await page.observe();
   const done=snapshot.ui.elements.find(e=>e.wizard_finish?.mode==='input_port');
   const result=await page.act({verb:'finish_wizard',ref:done.ref},snapshot);
   assert.equal(result.status,mode==='toast'?'SUCCEEDED':'AMBIGUOUS',mode+JSON.stringify(result.error));
   assert.equal(page.events.filter(e=>e==='click').length,1);
   if(mode==='toast')assert.equal(result.trace.filter(e=>e.event==='wizard_toast_wait').length,3);
  }
 });

test('reform row actions bind untidied native table records and refuse recycled or foreign rows',async()=>{
 for(const fault of ['valid','record','index','name','label','view','loading','foreign_store']){
  const page=new Page(),c=mappingCoverageFixture(page),old=c.base;
  c.base=old.replace('ColumnsMappingEngineOutputPortWizard','ReformColumnsWizard');
  for(const e of page.document.all())if(e.attrs['data-tid']?.startsWith(old))e.attrs['data-tid']=e.attrs['data-tid'].replace(old,c.base);
  page.document.querySelectorAll('[data-tid="'+c.base+'btnAddMappingColumn"]')[0].remove();
  c.tableMode.remove();c.linksMode.remove();c.auto.remove();c.body.id='bound-grid';
  const records=c.rows.map((row,i)=>{row.attrs['data-recordid']=String(100+i);return {isModel:true,internalId:100+i,data:{ID:i,Name:'Field'+i,DisplayName:'Field'+i}};});
  const store={$className:fault==='foreign_store'?'Foreign':'Ext.data.Store',isLoading:()=>fault==='loading',getAt:i=>records[i]};
  page.context.Ext={getCmp:()=>({el:{dom:c.body},getStore:()=>store})};
  if(fault==='record')c.rows[0].attrs['data-recordid']='999';
  if(fault==='index')c.rows[0].attrs['data-recordindex']='1';
  if(fault==='view')c.rows[0].attrs['data-boundview']='other';
  if(fault==='name')records[0].data.Name='Other';
  if(fault==='label')records[0].data.DisplayName='Other';
  const s=await page.observe(),field=s.wizard.reform_columns.fields[0],control=s.ui.elements.find(e=>e.ref===field.name_ref);
  assert.equal(!!control?.allowed_actions.includes('double_click'),fault==='valid',fault);
  if(fault==='valid'){
   assert.equal(control.reform_column.record_id,'100');assert.equal(control.reform_column.field_id,'0');
   const narrow=await page.execute({mode:'observe',root_ref:s.wizard.root_ref});
   assert.deepEqual(narrow.output.ui.elements.find(e=>e.ref===field.name_ref).reform_column,control.reform_column);
   c.rows[0].attrs['data-recordid']='999';
   const r=await page.execute({mode:'act',snapshot:s,action:{verb:'double_click',ref:field.name_ref}});
   assert.equal(r.status,'NOT_APPLIED');assert.equal(r.effect_possible,false);assert.equal(page.events.length,0);
  }
 }
});

test('reform writable names require the selected native record and active wizard owner',async()=>{
 for(const mode of ['bound','foreign_record','foreign_wizard','wrong_index','loading']){
  const page=new Page(),base='MF;TF-1;WizrdMCF',wizard=page.add('div',base),stem=base+';ReformColumnsWizard;';
  const grid=page.add('div',stem+'grdTargetColumns;tbl','',undefined,wizard);grid.id='reform-grid';
  const row=page.add('table',null,'',undefined,grid);row.attrs={class:'x-grid-item-selected','data-recordindex':mode==='wrong_index'?'1':'0','data-recordid':'r1','data-boundview':grid.id};
  page.add('td',stem+'colName_A','A',undefined,row);const label=page.add('td',stem+'colDisplayName_A','Same',undefined,row);
  page.add('span',null,'',undefined,label).attrs.class='bg-TBGDataType-dtInteger';
  const form=page.add('div','EditReformColumnDefForm');form.id='reform-editor';form.attrs.class='x-window';
  for(const [key,value] of [['edtName','A'],['edtDisplayName','Same'],['cbxDataType','Целый'],['cbxDataKind','Дискретный'],['cbxUsageType','Не задано'],['cntMain;cbxCachingMethod','Отключено']]){
   const owner=page.add('div','EditReformColumnDefForm;'+key,'',undefined,form);page.add('input',null,'',undefined,owner).value=value;
  }
  const excluded=page.add('div','EditReformColumnDefForm;cntMain;chbExcluded','',undefined,form);
  page.add('span','EditReformColumnDefForm;cntMain;chbExcluded;DisplayEl','',undefined,excluded).attrs.class='x-form-checkbox';
  const record={isModel:true,internalId:'r1'},store={$className:'Ext.data.Store',isLoading:()=>mode==='loading',getAt:i=>i===0?record:null};
  const native={FView:{el:{dom:form}},FAddMode:false,Records:[mode==='foreign_record'?{...record}:record]};
  page.context.Ext={getCmp:id=>id===form.id?{Controller:native}:id===grid.id?{el:{dom:grid},getStore:()=>store}:null};
  page.app.Application={FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:{FView:{el:{dom:mode==='foreign_wizard'?form:wizard}}}}})}}}}};
  const s=await page.observe();assert.equal(s.wizard.reform_parameters.portal_bound,mode==='bound',mode);
  assert.equal(s.ui.elements.some(e=>e.wizard_field?.scope==='reform_column'),mode==='bound',mode);
 }
});

test('partly clipped import definition cells use a freshly verified visible point',async()=>{
 for(const fault of ['visible','covered_after_read','renamed_after_read']){
  const page=new Page(),f=importCoverageFixture(page),cell=f.cols[2].cells[2],b=cell.box;
  const hit=page.document.elementFromPoint.bind(page.document);let covered=false;
  page.document.elementFromPoint=(x,y)=>y>=b.y&&y<=b.y+b.height&&x>=b.x&&x<=b.x+b.width&&(covered||x>b.x+b.width*.4)?f.body:hit(x,y);
  const s=await page.observe(),field=s.wizard.import_columns.fields.find(f=>f.index===2),e=s.ui.elements.find(e=>e.ref===field.cell_refs.type);
  assert.equal(e.interaction.state,'point_observed');assert.equal(e.import_definition_cell.name,'Field2');assert.ok(e.interaction.point.x<b.x+b.width*.4);
  if(fault==='covered_after_read')covered=true;
  if(fault==='renamed_after_read')f.cols[2].cells[0].ownText='Different';
  const r=await page.act({verb:'double_click',ref:e.ref},s);
  assert.equal(r.status,fault==='visible'?'SUCCEEDED':'NOT_APPLIED',JSON.stringify(r.error));
  assert.equal(r.effect_possible,fault==='visible');
 }
});

test('compact filter observation retains visible final rows ahead of clipped saved rows',async()=>{
 const page=new Page({ clock: fixtureClock().Date }),base='MF;TF-1;WizrdMCF;FilterDataWizard;FilterDataPanel';
 page.context.innerWidth=1000;page.context.innerHeight=800;
 const wizard=page.add('div','MF;TF-1;WizrdMCF','',{x:20,y:50,width:900,height:700});
 const grid=page.add('div',base,'',{x:30,y:100,width:850,height:600},wizard);grid.id='filter-grid';grid.attrs.id=grid.id;
 const viewDom=page.add('div',base+';tbl','',{x:30,y:100,width:850,height:600},grid);
 const records=[],doms=new Map();
 for(let index=0;index<100;index++){
  const r={isModel:true,internalId:'r'+index,data:{Name:'Id',RelationType:3,IsOperatorRecord:false}};records.push(r);
  const y=index<90?-3000+index*24:100+(index-90)*24;
  const row=page.add('table',null,'',{x:30,y,width:850,height:24},viewDom);
  Object.assign(row.attrs,{'data-recordid':r.internalId,'data-boundview':'filter-view'});doms.set(r,row);
  for(const [i,part] of ['Field','RelationType','Value','CaseSensitive','Delete'].entries())page.add('td',base+';col'+part+'_Id-'+index,part==='Field'?'Id':'',{x:30+i*150,y,width:150,height:24},row);
 }
 const store={$className:'Ext.data.Store',getData:()=>({items:records})},view={id:'filter-view',getNode:r=>doms.get(r)};
 const native={el:{dom:grid},getStore:()=>store,getView:()=>view,Controller:{FFilterItemsStore:store}};
 page.context.Ext={getCmp:id=>id===grid.id?native:null};
 const observed=await page.observe();assert.equal(observed.wizard.stage,'row_filter');
 const target=observed.ui.elements.find(e=>e.tid===base+';colDelete_Id-99');
 assert.ok(target);assert.ok(target.allowed_actions.includes('click'));assert.equal(target.filter_cell.record_id,'r99');
 assert.ok(observed.ui.elements.length<=240);
});

test('duplicate role page is recognized by its native grid without an add-mapping button',async()=>{
  const page=new Page(),root='MF;TF-1;WizrdMCF',form=page.add('div',root);
  page.add('div',root+';TuneDataSourceInputPortWizard;grdTargetColumns','',undefined,form);
  page.add('button',root+';btnNext','Далее',undefined,form);
  const observed=await page.observe();assert.equal(observed.wizard.stage,'input_mapping');
  assert.equal(observed.wizard.controls.btnNext.enabled,true);
});

test('global duplicate role selection retains its dialog and rejects unrelated field changes',async()=>{
 for(const fault of [false,true]) {
  const page=new Page(),base='MF;TF-1;WizrdMCF;',wizard=page.add('div',base.slice(0,-1)),stem=base+'TuneDataSourceInputPortWizard;';
  page.add('div',stem+'grdTargetColumns','',undefined,wizard);
  const grid=page.add('div',stem+'grdTargetColumns;tbl','',undefined,wizard);grid.id='roles-view';grid.attrs.id=grid.id;
  const row=page.add('table',null,'',undefined,grid);row.attrs={class:'x-grid-item-selected','data-recordindex':'0','data-recordid':'r1','data-boundview':grid.id};
  page.add('td',stem+'colName_A','A',undefined,row);const label=page.add('td',stem+'colDisplayName_A','A',undefined,row);
  page.add('span',null,'',undefined,label).attrs.class='bg-TBGDataType-dtInteger';
  page.add('td',stem+'colDataKind_A','Дискретный',undefined,row);page.add('td',stem+'colUsageType_A','Не задано',undefined,row);
  const form=page.add('div','EditTuneColumnDefForm');form.id='role-editor';form.attrs.class='x-window';const inputs={};
  page.add('div','EditTuneColumnDefForm;header','Редактировать столбец',undefined,form);
  for(const [key,value] of [['edtName','A'],['edtDisplayName','A'],['cbxDataType','Целый'],['cbxDataKind','Дискретный'],['cbxUsageType','Не задано']]) {
   const owner=page.add('div','EditTuneColumnDefForm;'+key,'',undefined,form),input=page.add('input',null,'',undefined,owner);input.value=value;inputs[key]=input;
   if(key!=='cbxUsageType'){input.disabled=true;input.attrs.disabled='';}
  }
  const record={isModel:true,internalId:'r1'},store={$className:'Ext.data.Store',isLoading:()=>false,getAt:i=>i===0?record:null};
  const native={FView:{el:{dom:form}},FAddMode:false,Records:[record]};
  page.context.Ext={getCmp:id=>id===form.id?{Controller:native}:id===grid.id?{el:{dom:grid},getStore:()=>store}:null};
  page.app.Application={FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:{FView:{el:{dom:wizard}}}}})}}}}};
  const list=page.add('div','EditTuneColumnDefForm;cbxUsageType;boundlist','',{x:600,y:300,width:140,height:40});
  page.add('div','EditTuneColumnDefForm;cbxUsageType;boundlist;Выходное','Выходное',{x:605,y:305,width:130,height:25},list);
  const first=await page.observe();assert.equal(first.wizard.stage,'input_mapping');assert.equal(first.wizard.column_parameters.portal_bound,true);
  const read=await page.execute({mode:'observe',root_ref:first.ui.elements.find(e=>e.wizard_combo?.kind==='option').wizard_combo.list_ref});
  const option=read.output.ui.elements.find(e=>e.wizard_combo?.kind==='option');assert.ok(option,JSON.stringify({wizard:read.output.wizard,combos:read.output.ui.elements.filter(e=>e.wizard_combo)}));
  assert.equal(read.output.ui.elements.some(e=>e.wizard_field?.scope==='output_column'),false);
  const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);list.remove();inputs.cbxUsageType.value='Выходное';if(fault)inputs.edtName.value='Other';};
  const result=await page.act({verb:'select_wizard_option',ref:option.ref},read.output);
  assert.equal(result.status,fault?'AMBIGUOUS':'SUCCEEDED',JSON.stringify(result.error));assert.equal(page.events.filter(e=>e==='click').length,1);
 }
});

test('graph observation retains automatic-label links and excludes their child decorations',async()=>{
 const page=new Page();
 const link='MF;TF-1;Graph;Source;_one|Output_Data-0|Дубликаты;_in:_Key|Input_Data-0';
 page.add('g',link,'',{x:300,y:140,width:100,height:1});
 page.add('g',link+';Decoration','',{x:300,y:140,width:100,height:1});
 const s=await page.observe();assert.deepEqual(s.links.map(e=>e.tid??e),[link]);
});
test('output-port Close returns through the port breadcrumb path after exactly one confirmation',async()=>{
 for(const mode of ['graph_busy','graph_busy_foreign','graph_busy_expired','valid','duplicate','foreign_guid','foreign_document','foreign_workflow','wrong_workflow','wrong_node','still_open','missing_context','toast','foreign_toast','permanent_toast','toast_foreign_document','toast_foreign_workflow','toast_foreign_guid','toast_foreign_tab','toast_foreign_dialog','toast_deadline']) {
  const {page}=outputPortFinishFixture(mode),clock=fixtureClock();page.context.Date=clock.Date;let toast,waits=0;
  const dialog=page.add('div',null,'',{x:400,y:200,width:400,height:150});dialog.attrs.class='x-window';
  page.add('h1',null,'Подтвердить',undefined,dialog).attrs.role='heading';
  page.add('span',null,'Вы действительно хотите закрыть мастер настройки?',undefined,dialog);
  page.add('button','msgbox;tlb;yes','Да',{x:600,y:300,width:50,height:30},dialog);
  page.add('button','msgbox;tlb;no','Нет',{x:670,y:300,width:50,height:30},dialog);
  const binding={node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}};
  const execute=options=>vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,prepared_node_context:binding,...options},async()=>{const graph=page.document.all().some(e=>e.attrs['data-tid']==='MF;TF-1;ModelForm;cmpDiagram');return {verified:true,
     document_id:graph&&['foreign_document','toast_foreign_document'].includes(mode)?'foreign':'doc',workflow_id:graph&&['foreign_workflow','toast_foreign_workflow'].includes(mode)?'foreign':'flow',
     node_id:graph&&['foreign_guid','wrong_node','toast_foreign_guid'].includes(mode)?'foreign':'node',surface:graph?'graph':'wizard',tid:graph?'MF;TF-1;Graph;'+(mode==='duplicate'?'Calc@1':'Calc'):'MF;TF-1;WizrdMCF',
     output_port:{direction:'output',port:0,native_index:0,port_guid:'out',opening_operation_id:'open'}};});
  const snapshot=(await execute({mode:'observe'})).output;
  const button=snapshot.ui.elements.find(e=>e.allowed_actions.includes('confirm_wizard_close'));
  if(mode==='missing_context'){assert.equal(button,undefined);continue;}
  assert.ok(button,mode);
  const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);dialog.remove();if(mode==='duplicate')for(const e of page.document.all()){
   if(e.attrs['data-tid']?.startsWith('MF;TF-1;Graph;Calc'))e.attrs['data-tid']=e.attrs['data-tid'].replace('Graph;Calc','Graph;Calc@1');}
   if(mode.startsWith('graph_busy')){
    const graph=page.document.querySelectorAll('[data-tid="MF;TF-1;ModelForm;cmpDiagram"]')[0];
    toast=page.add('div','MF;TF-1;ModelForm');graph.parentElement.children.splice(graph.parentElement.children.indexOf(graph),1);toast.append(graph);toast.attrs.class='bg-mask-message';
   }
   if(mode.includes('toast')){toast=page.add('div',mode==='foreign_toast'?'foreign':'toast','Closed',{x:1000,y:800,width:300,height:75});toast.attrs.role='dialog';}};
  page.waitForTimeout=async ms=>{clock.advance(mode==='toast_deadline'?120001:ms);waits++;
   if(mode==='toast'&&waits===3)toast.remove();
   if(mode==='toast_foreign_tab'&&waits===2)page.tab.attrs['data-tid']='MF;cntMain;cntWorkspace;Workspace;t.br;tb-2';
   if(mode==='toast_foreign_dialog'&&waits===2)toast.attrs['data-tid']='foreign';};
  const wait=page.waitForTimeout;page.waitForTimeout=async ms=>{await wait(ms);if(mode==='graph_busy'&&waits===100)toast.attrs.class='';if(mode==='graph_busy_foreign'&&waits===1)page.add('div','foreign-mask','Loading').attrs.class='x-mask-msg';};
  const result=await execute({mode:'act',...(mode.startsWith('graph_busy')?{settlement_timeout_ms:120000}:{}),operation_id:'output-close',action:{verb:'confirm_wizard_close',ref:button.ref},snapshot});
  assert.equal(result.status,['graph_busy','valid','duplicate','toast'].includes(mode)?'SUCCEEDED':'AMBIGUOUS',mode+JSON.stringify(result.error));
  assert.equal(page.events.filter(e=>e==='click').length,1);
  if(mode==='toast'){assert.equal(waits,3);assert.equal(result.trace.filter(e=>e.event==='wizard_toast_wait').length,3);
   assert.equal(result.trace.some(e=>e.event==='wizard_cancel_graph_verified'),true);}
  if(mode==='toast_deadline')assert.equal(result.error.code,'UI_DEADLINE_EXCEEDED');
  if(mode==='foreign_toast')assert.equal(result.trace.some(e=>e.event==='wizard_toast_wait'),false);
  if(mode==='permanent_toast')assert.equal(result.trace.filter(e=>e.event==='wizard_toast_wait').length,50);
 }
});

test('missing values constant trigger requires the exact active cached field editor',async()=>{
 for(const fault of ['none','foreign_record','inactive','wrong_field','wrong_method','foreign_grid']){
  const page=new Page(),c=wizardStepFixture(page),base=c.base+';DataRecoveryWizard;';c.marker.remove();Object.assign(page.context,{innerWidth:1000,innerHeight:800});
  const container=page.add('div',base+'grdColumnsSettings','',{x:20,y:80,width:500,height:300},c.form);container.id='mv-grid';
  const view=page.add('div',base+'grdColumnsSettings;tbl','',{x:20,y:80,width:500,height:300},container);view.id='mv-view';
  const row=page.add('table',null,'',{x:20,y:110,width:400,height:25},view);Object.assign(row.attrs,{class:'x-grid-item','data-recordindex':'0','data-recordid':'r1','data-boundview':view.id});
  page.add('td',base+'colMethod_Note','constant',{x:20,y:110,width:100,height:25},row);
  const editor=page.add('div',base+'grdColumnsSettings;tbl;celleditor;cbx','',{x:150,y:110,width:120,height:25},view);
  const trigger=page.add('div',editor.attrs['data-tid']+';trg_SetNullValue','',{x:240,y:110,width:20,height:25},editor);
  const record={isModel:true,internalId:'r1',data:{Name:'Note',ActionNull:fault==='wrong_method'?3:6}},records=[record];
  const store={$className:'Ext.data.Store',isLoading:()=>false,getData:()=>({items:records})};
  const grid={el:{dom:container},getStore:()=>store};grid.editingPlugin={editing:fault!=='inactive',context:{grid:fault==='foreign_grid'?{}:grid,record:fault==='foreign_record'?{...record}:record,field:fault==='wrong_field'?'Name':'ActionNull'}};
  page.context.Ext={getCmp:id=>id===container.id?grid:id===view.id?{el:{dom:view},getStore:()=>store}:undefined};
  const snapshot=await page.observe(),control=snapshot.ui.elements.find(e=>e.tid===trigger.attrs['data-tid']);
  if(fault==='none'){assert.equal(control?.missing_values_field.field_key,'Note');assert.equal(control?.missing_values_field.part,'constant');assert.ok(control.allowed_actions.includes('click'),JSON.stringify(control));}
  else assert.equal(control,undefined,fault);
 }
});

test('bound output scans omit inactive Table interiors while keeping live controls',async()=>{
 const page=new Page(),root=page.add('div','MF;TF-1;ViewsForm');
 for(let n=0;n<30;n++){
  const table=page.add('div','MF;TF-1;ViewsForm;BrowseView-'+(n+1),'',{x:0,y:-9999,width:2,height:2},root);
  table.attrs.class='x-hidden-offsets';
  for(let i=0;i<220;i++)page.add('span',null,'cached control',undefined,table);
 }
 page.add('button','MF;TF-1;ViewsForm;btnRename','Rename',undefined,root);
 const result=await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
  {expected_build:build,expected_origin:origin,mode:'observe',prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}}},
  async()=>({verified:true,surface:'views'}));
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.ok(result.output.scan.omitted_regions.includes('inactive_table_views'));
 assert.ok(result.output.scan.visited_elements<1000);
 assert.ok(result.output.ui.elements.some(e=>e.tid==='MF;TF-1;ViewsForm;btnRename'));
});


// Live, 272 columns: Loginom draws every column of a preview, 28 elements for a header alone, and keeps the window in the page.
for(const part of ['grdDataTable','normalHeaderCt'])test('bound preview schema controls do not enumerate '+part+' but retain blockers',async()=>{
 const page=new Page(),base='MF;TF-1;ModelForm;PreviewWindow';
 const root=page.add('div',base),data=page.add('div',base+';PreviewForm;DataSetForm','',undefined,root);
 page.add('button',base+';p.h;close','Close',undefined,root);
 const grid=page.add('div',data.attrs['data-tid']+';'+part,'',undefined,data);
 const rows=page.add('div',grid.attrs['data-tid']+';grd-1;tbl','',undefined,grid);
 for(let i=0;i<6200;i++)page.add('span',null,'portfolio data',undefined,rows);
 const mask=page.add('div',null,'Loading',undefined,rows);mask.attrs.class='x-mask-msg';
 const result=await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
  {expected_build:build,expected_origin:origin,mode:'observe',prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}}},
  async()=>({verified:true,surface:'graph'}));
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.ok(result.output.scan.omitted_regions.includes('preview_data_cells'));
 assert.ok(result.output.scan.visited_elements<1000);
 assert.ok(result.output.ui.elements.some(e=>e.tid===base+';p.h;close'));
 assert.ok(result.output.ui.masks.length>0,'omitting rows must not omit loading guards');
 assert.equal(result.output.ui.table_cells.filter(c=>c.data_cell).length,0);
});


// Run 03b: the scenario around a submodel keeps its preview window in the page, hidden. The observation of the shown window
// alone does not see it, but its Close button has the same name.
for(const outer of ['hidden','shown'])test('the Close button of the shown preview is clicked beside an outer preview window: '+outer,async()=>{
 const page=new Page(),base='MF;TF-1;ModelForm;PreviewWindow';
 const add=x=>{const root=page.add('div',base,'',{x,y:100,width:300,height:300});root.attrs.class='x-window';page.add('button',base+';p.h;close','Close',{x:x+250,y:110,width:20,height:20},root);return root;};
 const other=add(100);add(500);other.style.display='none';
 const whole=await page.observe(),root=whole.ui.dialogs[0]?.ref??whole.ui.elements.find(e=>e.tid===base+';p.h;close').signature.dialog_ref;
 const seen=await page.execute({mode:'observe',root_ref:root}),buttons=seen.output.ui.elements.filter(e=>e.tid===base+';p.h;close');
 assert.equal(buttons.length,1);assert.equal(buttons[0].bounding_box.x,750);assert.equal(buttons[0].identity.anchor_tid,base+';p.h;close');
 if(outer==='shown')other.style.display='';
 const result=await page.act({verb:'click',ref:buttons[0].ref},seen.output);
 assert.equal(result.status,outer==='hidden'?'SUCCEEDED':'NOT_APPLIED',JSON.stringify(result.error));
});

test('duplicate overview keys require a matching prepared native navigation identity',async()=>{
 for(const mode of ['bound','unbound','foreign']){
  const {page,panel}=await nodeOverviewContextFixture(),crumb=panel.children.at(-1);
  crumb.attrs['data-tid']+='-3';
  const binding={node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-5',navigation_path:[]}};
  const reader=async()=>({verified:true,document_id:'doc',workflow_id:'wf',node_id:'node',surface:'graph',tid:'MF;TF-5;Graph;Изменение@1',
    ...(mode!=='unbound'?{navigation_node:{tid:crumb.attrs['data-tid'],label:mode==='foreign'?'Foreign':'Изменение'}}:{})});
  const result=await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,{mode:'observe',expected_build:build,expected_origin:origin,prepared_node_context:binding},reader);
  assert.equal(result.output.node_context.status==='observed',mode==='bound',mode);
 }
});

test('completed graph node exposes only deactivation from rendered native mode and rejects mode drift',async()=>{
 for(const drift of [false,true]){
 const f=graphLaunchFixture();f.button.attrs['data-qtip']='Деактивировать узел';f.button.children[0].attrs.class='bg-icon-stop';
 const r=await f.execute({mode:'observe'}),e=r.output.ui.elements.find(e=>e.tid===f.button.attrs['data-tid']);
 assert.deepEqual(clone(e.allowed_actions),['deactivate_graph_node']);assert.equal(e.graph_execution.mode,'deactivate');
 assert.throws(()=>validateUiAction({verb:'execute_graph_node',ref:e.ref},r.output));
 if(drift){f.button.attrs['data-qtip']='Выполнить узел (F9)';f.button.children[0].attrs.class='bg-icon-run_current';}
 const result=await f.execute({mode:'act',action:{verb:'deactivate_graph_node',ref:e.ref},snapshot:r.output});
 assert.equal(result.status==='SUCCEEDED',!drift);assert.equal(f.page.events.filter(e=>e==='click').length,drift?0:1);
 }
});

// Loginom redraws the whole graph when a closed wizard changed several nodes at once: the nodes get their new status, the
// caption of the button does not. The press itself follows the status of the node.
test('the graph launch button is read from the status of the node when Loginom left its caption behind',async()=>{
 for(const [caption,status,mode] of [['deactivate',3,'execute'],['deactivate',0,'execute'],['deactivate',1,'deactivate'],['execute',1,'deactivate'],['execute',3,'execute']]){
  const f=graphLaunchFixture(),name=caption+'/'+status;f.owner.GetStatus=()=>status;
  if(caption==='deactivate'){f.button.attrs['data-qtip']='Деактивировать узел';f.button.children[0].attrs.class='bg-icon-stop';}
  const r=await f.execute({mode:'observe'}),e=r.output.ui.elements.find(e=>e.tid===f.button.attrs['data-tid']);
  assert.equal(e.graph_execution.mode,mode,name);assert.deepEqual(clone(e.allowed_actions),[mode+'_graph_node'],name);
  const done=await f.execute({mode:'act',action:{verb:mode+'_graph_node',ref:e.ref},snapshot:r.output});
  assert.equal(done.status,'SUCCEEDED',name);assert.equal(f.page.events.filter(e=>e==='click').length,1,name);
 }
});
test('a node that changed its status after the observation is not pressed under the old caption',async()=>{
 const f=graphLaunchFixture();let status=1;f.owner.GetStatus=()=>status;
 f.button.attrs['data-qtip']='Деактивировать узел';f.button.children[0].attrs.class='bg-icon-stop';
 const r=await f.execute({mode:'observe'}),e=r.output.ui.elements.find(e=>e.tid===f.button.attrs['data-tid']);status=3;
 const done=await f.execute({mode:'act',action:{verb:'deactivate_graph_node',ref:e.ref},snapshot:r.output});
 assert.equal(done.status,'NOT_APPLIED');assert.equal(f.page.events.filter(e=>e==='click').length,0);
});

// Independent float32 measurements reproduce Chromium's fractional device scale.
function fractionalRows(container, rows, scale) {
  const start=container.box.y, height=27/scale;
  for(const [index,row] of rows.entries()) {
    const before={...row.box};
    for(const element of [row,...row.descendants()])element.box={...element.box,
      y:Math.fround(start+index*height+(element.box.y-before.y)*height/before.height),
      height:Math.fround(element.box.height*height/before.height)};
  }
  container.box={...container.box,height:Math.fround(rows.length*height)};
}

test('fractional geometry keeps ordinary and addressed output definitions complete',async()=>{
  for(const family of ['ColumnsMappingEngineOutputPortWizard','DerivedDataSourceOutputSocketWizard','DataSetOutputSocketWizard','DerivedDataSourceMappingEngineOutputPortWizard'])for(const scale of [1,1.25,1.5,1.75,2]) {
    const page=new Page(),c=mappingCoverageFixture(page,6);
    for(const e of page.document.all())if(e.attrs['data-tid']?.startsWith(c.base))e.attrs['data-tid']=e.attrs['data-tid'].replace('ColumnsMappingEngineOutputPortWizard',family);
    fractionalRows(c.container,c.rows,scale);
    const read=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
    assert.equal(read.status,'SUCCEEDED',JSON.stringify(read.error));
    assert.equal(read.output.wizard.output_columns.definition_coverage.status,'complete_configured_rows',family+':'+scale);
    assert.equal(read.output.wizard.output_columns.page.status,'complete_definition_page',family+':'+scale);
  }
});

test('fractional geometry accepts only bounded edge error and retains refusal diagnostics',async()=>{
  for(const extra of [0,0.000025,1/128,1/64,1/32,0.25,0.5,1,1+0.00001,2,NaN,Infinity]) {
    const page=new Page(),c=mappingCoverageFixture(page);
    c.rows[0].box={...c.rows[0].box,width:500+extra};
    const observed=await page.observe();
    assert.equal(observed.wizard.output_columns.definition_coverage.status,
      Number.isFinite(extra)&&extra<=1?'complete_configured_rows':'partial',String(extra));
    if(Number.isFinite(extra)&&extra>1){
      assert.equal(observed.geometry.failure.condition,'right_containment');
      assert.equal(observed.geometry.failure.tolerance,1);
      assert.ok(observed.geometry.failure.delta>1);
    }
  }
});

test('fractional geometry preserves calculator definitions and buffered native identities',async()=>{
  for(const scale of [1,1.25,1.5,1.75,2]) {
    const f=calculatorManifestFixture(3);
    f.page.context.Date=fixtureClock().Date;
    fractionalRows(f.container,f.records.map(r=>r.row),scale);
    assert.equal((await f.page.observe()).wizard.calculator_expressions.definition_coverage.status,'complete_configured_rows',String(scale));
    const b=bufferedMappingFixture();
    b.page.context.Date=fixtureClock().Date;
    fractionalRows(b.c.container,b.c.rows,scale);
    const r=await b.page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
    assert.equal(r.status,'SUCCEEDED',JSON.stringify(r.error));
    assert.equal(r.output.wizard.output_columns.page.status,'complete_definition_page',String(scale));
    b.c.rows[0].attrs['data-recordid']='foreign';
    assert.equal((await b.page.execute({mode:'observe',output_column_page:{offset:0,limit:8}})).output.wizard.output_columns.page.status,'unverified_definition_page');
  }
});

test('fractional geometry tolerates SVG measurement noise but rejects real transforms',async()=>{
  for(const noise of [0,4.47034836e-8,1e-7,1.01e-7,0.01]) {
    const f=await inputMappingLiveFixture();
    for(const p of f.pathNodes){const m=p.getScreenCTM();p.getScreenCTM=()=>({...m,a:1+noise,d:1+noise,e:m.e+1/128,f:m.f+1/128});}
    const r=await f.page.observe();
    assert.equal(r.wizard.input_mapping.status,noise<=1e-7?'rendered_mapping_links':'unobserved',String(noise));
    if(noise<=1e-7)assert.equal(r.geometry.failure,undefined,'matching another candidate is not a geometry failure');
  }
});

test('fractional geometry validates rounded gutter widths without admitting clipped content',async()=>{
  for(const mode of ['valid','clip_quarter','clip_half','transform','zoom','border','unmeasured']) {
    const page=new Page(),c=importCoverageFixture(page,5);
    for(const e of [c.grid,c.header,c.body]){e.box.width=718.75;e.clientWidth=e.scrollWidth=719;}
    for(const e of [c.header,c.body]){e.clientWidth=704;e.clientLeft=0;e.offsetWidth=719;}
    c.body.scrollWidth=704;c.header.scrollLeft=0;c.header.style.overflowY='scroll';
    if(mode.startsWith('clip'))c.cols[4].header.box={...c.cols[4].header.box,x:100+703.75-135+(mode==='clip_quarter'?0.25:0.5)};
    if(mode==='transform')c.grid.style.transform='scale(1.01)';
    if(mode==='zoom')c.grid.style.zoom='1.25';
    if(mode==='border')c.header.style.borderLeftWidth='0.25px';
    if(mode==='unmeasured')delete c.header.offsetWidth;
    assert.equal((await page.observe()).wizard.import_columns.definition_coverage.status,mode==='valid'?'complete_configured_columns':'partial',mode);
  }
});

test('fractional import container borders do not hide complete field definitions',async()=>{
  for(const extra of [1/128,1/64,0.25]) {
    const page=new Page(),c=importCoverageFixture(page);
    c.header.box={...c.header.box,width:c.header.box.width+extra};
    const r=await page.observe();
    assert.equal(r.wizard.import_columns.definition_coverage.status,extra<=1/64?'complete_configured_columns':'partial');
  }
});


test('fractional Reform rows retain complete definitions and native record bindings',async()=>{
 for(const scale of [1,1.25,1.5,1.75,2]){
  const page=new Page(),c=mappingCoverageFixture(page),old=c.base;
  c.base=old.replace('ColumnsMappingEngineOutputPortWizard','ReformColumnsWizard');
  for(const e of page.document.all())if(e.attrs['data-tid']?.startsWith(old))e.attrs['data-tid']=e.attrs['data-tid'].replace(old,c.base);
  page.document.querySelectorAll('[data-tid="'+c.base+'btnAddMappingColumn"]')[0].remove();
  c.tableMode.remove();c.linksMode.remove();c.auto.remove();c.body.id='bound-grid';
  const records=c.rows.map((row,i)=>{row.attrs['data-recordid']=String(100+i);return {isModel:true,internalId:100+i,data:{ID:i,Name:'Field'+i,DisplayName:'Field'+i}};});
  const store={$className:'Ext.data.Store',isLoading:()=>false,getAt:i=>records[i]};
  page.context.Ext={getCmp:()=>({el:{dom:c.body},getStore:()=>store})};
  c.container.box.width=600;
  for(const [i,row] of c.rows.entries()){
   row.box.width=600;
   const source=row.children[2];source.attrs['data-tid']=c.base+'colCachingMethod_Field'+i;source.ownText='Отключено';source.children=[];
   const cell=page.add('td',c.base+'colExcluded_Field'+i,'',{x:600,y:row.box.y,width:100,height:25},row);
   page.add('img',null,'',cell.box,cell).attrs.class='x-grid-checkcolumn';
  }
  fractionalRows(c.container,c.rows,scale);
  const s=await page.observe();
  assert.equal(s.wizard.reform_columns.definition_coverage.status,'complete_configured_fields',String(scale));
  for(const field of s.wizard.reform_columns.fields)assert.ok(s.ui.elements.find(e=>e.ref===field.name_ref)?.allowed_actions.includes('double_click'));
 }
});


test('F3 accepts a table output owned by the complete observed semicolon node label',()=>{
 for(const label of ['CrossTable','cols:_Category;__rows:_Region;__cells:_Amount','a;b;c;Output_Data-0']) {
  const tid='MF;TF-1;Graph;'+label+';Output_Data-0';
  const snapshot={wizard:{status:'absent'},nodes:[{node_ref:{node_label:label,workflow_ref:{prefix:'MF;TF-1'}},bounding_box:{x:100,y:100,width:50,height:50},ports:[{tid,ui_ref:'ui-output'}]}],
   ui:{elements:[{ref:'ui-output',tid,kind:'port',allowed_actions:['press']}]}};
  assert.doesNotThrow(()=>validateUiAction({verb:'press',ref:'ui-output',key:'F3'},snapshot));
 }
});


test('F3 rejects foreign non-table child link ambiguous and wizard references',()=>{
 const action={verb:'press',ref:'ui-output',key:'F3'},label='a;b;c',tid='MF;TF-1;Graph;'+label+';Output_Data-0';
 const base={wizard:{status:'absent'},nodes:[{node_ref:{node_label:label,workflow_ref:{prefix:'MF;TF-1'}},bounding_box:{x:100,y:100,width:50,height:50},ports:[{tid,ui_ref:'ui-output'}]}],
  ui:{elements:[{ref:'ui-output',tid,kind:'port',allowed_actions:['press']}]}};
 for(const fault of ['foreign_node','foreign_workflow','input','variable','child','link','duplicate_ref','duplicate_owner','duplicate_port','missing_port','missing_action','wizard','missing_ref']) {
  const s=clone(base),e=s.ui.elements[0];
  if(fault==='foreign_node')s.nodes[0].node_ref.node_label='other';
  if(fault==='foreign_workflow')s.nodes[0].node_ref.workflow_ref.prefix='MF;TF-2';
  if(['input','variable','child','link'].includes(fault)) {
   e.tid=fault==='input'?tid.replace('Output_Data','Input_Data'):fault==='variable'?tid.replace('Output_Data','Output_Variable'):fault==='child'?tid+';Label':tid+'|other|Input_Data-0';
   s.nodes[0].ports[0].tid=e.tid;
  }
  if(fault==='duplicate_ref')s.ui.elements.push(clone(e));
  if(fault==='duplicate_owner')s.nodes.push(clone(s.nodes[0]));
  if(fault==='duplicate_port')s.nodes[0].ports.push(clone(s.nodes[0].ports[0]));
  if(fault==='missing_port')s.nodes[0].ports=[];
  if(fault==='missing_action')e.allowed_actions=[];
  if(fault==='wizard')s.wizard.status='observed';
  if(fault==='missing_ref')e.ref='ui-other';
  assert.throws(()=>validateUiAction(action,s),undefined,fault);
 }
});


test('F3 automatic output action keeps DOM freshness before dispatch',async()=>{
 for(const stale of [false,true]) {
  const page=new Page(),label='cols:_Category;__rows:_Region;__cells:_Amount',base='MF;TF-1;Graph;'+label;
  page.add('g',base,'',{x:100,y:120,width:180,height:80});
  page.add('text',base+';Label;Label',label,{x:110,y:120,width:150,height:20});
  const port=page.add('g',base+';Output_Data-0','',{x:260,y:165,width:10,height:10});
  const s=await page.observe(),e=s.ui.elements.find(e=>e.tid===port.attrs['data-tid']);
  assert.ok(e,JSON.stringify(s.ui));validateUiAction({verb:'press',ref:e.ref,key:'F3'},s);
  if(stale)page.mutationObserver.pending.push({type:'attributes',attributeName:'class',target:port});
  const r=await page.act({verb:'press',ref:e.ref,key:'F3'},s);
  assert.equal(r.status,stale?'NOT_APPLIED':'SUCCEEDED',JSON.stringify(r.error));
  assert.equal(page.events.filter(e=>e==='F3').length,stale?0:1);
 }
});


test('F3 refuses an output when the observed node body is ambiguous',async()=>{
 const page=new Page(),base='MF;TF-1;Graph;a;b';
 for(const x of [100,200])page.add('g',base,'',{x,y:120,width:80,height:60});
 page.add('text',base+';Label;Label','a;b',{x:100,y:120,width:60,height:20});
 const port=page.add('g',base+';Output_Data-0','',{x:275,y:165,width:10,height:10});
 const s=await page.observe(),e=s.ui.elements.find(e=>e.tid===port.attrs['data-tid']);
 assert.ok(e);assert.throws(()=>validateUiAction({verb:'press',ref:e.ref,key:'F3'},s));
});

test('JavaScript output port remains publicly denied for click and F3',async()=>{
  const {page,output:port}=scriptGraphFixture('JavaScript');
  const snapshot=await page.observe(),target=snapshot.ui.elements.find(e=>e.tid===port.getAttribute('data-tid'));
  assert.equal(target.visible,true);assert.equal(target.enabled,true);assert.deepEqual(target.allowed_actions,[]);
  for(const action of [{verb:'click',ref:target.ref},{verb:'press',ref:target.ref,key:'F3'}]){
    const result=clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
      {mode:'act',expected_build:build,expected_origin:origin,operation_id:'denied-js-output-'+action.verb,snapshot,action}));
    assert.equal(result.error.code,'UI_REFERENCE_STALE');assert.equal(result.effect_possible,false);
  }
  assert.equal(page.events.length,0);
});

for(const prefix of ['ConsoleForm','MF;ConsoleForm'])test('bounded '+prefix+' console exposes native rows through roots and refuses two panels',async()=>{
 const f=scrolledProcessWindowFixture(prefix),roots=await f.page.execute({mode:'observe',discover_roots:true});
 const root=roots.output.ui.elements.find(e=>e.tid===prefix);assert.ok(root);
 const scoped=await f.page.execute({mode:'observe',root_ref:root.ref});
 assert.equal(scoped.output.process_console.status,'rendered_process_window');
 const row=scoped.output.ui.elements.find(e=>e.process_row?.record_id==='record-5');
 assert.equal(row.tid,prefix+';ProgressForm;colProcess_Root>Task');assert.ok(row.allowed_actions.includes('right_click'));
 f.page.add('div',prefix==='ConsoleForm'?'MF;ConsoleForm':'ConsoleForm','',{x:0,y:0,width:50,height:50});
 const ambiguous=await f.page.execute({mode:'observe',root_ref:root.ref});
 assert.equal(ambiguous.output.ui.elements.some(e=>e.process_row||e.process_grid),false);
});

for(const [card,family] of [['LAB-66','DerivedDataSourceOutputSocketWizard'],['LAB-69','DerivedDataSourceMappingEngineOutputPortWizard']])
 test(card+' mapping rows admit 0.5/1 CSS px and reject 2 CSS px overflow within owned definition pages',async()=>{
  for(const fault of ['observed','half_pixel','one_pixel','overflow','foreign_record','group','left','cell']) {
   const {page,c,records}=bufferedMappingFixture();
   page.context.Date=fixtureClock().Date;
   for(const e of page.document.all())if(e.attrs['data-tid']?.startsWith(c.base))e.attrs['data-tid']=e.attrs['data-tid'].replace('ColumnsMappingEngineOutputPortWizard',family);
   records.forEach((r,i)=>{r.data.GroupField=i<10?'':'Исключенные';r.data.Index=i<10?i:i-10;});
   c.rows[11].box.width+=fault==='overflow'?2:fault==='half_pixel'?0.5:fault==='one_pixel'?1:1/32;
   if(fault==='foreign_record')c.rows[11].attrs['data-recordid']='foreign';
   if(fault==='group')records[11].data.GroupField='Unknown';
   if(fault==='left')c.rows[11].box.x-=1/32;
   if(fault==='cell')c.rows[11].children[4].box.width+=1/16;
   const result=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
   assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
   assert.equal(result.output.wizard.output_columns.page.status,['observed','half_pixel','one_pixel'].includes(fault)?'complete_definition_page':'unverified_definition_page',fault);
  }
 });

test('independent D47b foreign native navigation remains refused for hidden JS',async()=>{
 for(const mode of ['d52_valid','d52_foreign_path','d52_foreign_label','d52_no_navigation','d52_unknown_mode','d52_both_modes','d52_disabled_mode']){
 const {page}=await joinInputPortOverflowFixture(mode,0,'javascript');
 const crumbs=page.document.querySelectorAll('[data-tid^="MF;TF-5;cnrNaviMode;b.s_"]');
 for(const i of [5,6]){crumbs[i].style.display='none';crumbs[i].box={x:0,y:0,width:0,height:0};for(const icon of crumbs[i].children)icon.box={x:0,y:0,width:0,height:0};}
 page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[6]).attrs.class='maptree-icon-modelinputports';
 const wizard=page.document.querySelectorAll('[data-tid="MF;TF-5;WizrdMCF"]')[0];
 const c=mappingCoverageFixture(page,4);page.context.innerWidth=1280;
 for(const child of [...c.form.children]){
  if(child.attrs['data-tid']?.endsWith(';btnAddMappingColumn')){child.remove();continue;}
  for(const e of [child,...child.descendants()])if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid'].replace('MF;TF-1;','MF;TF-5;').replace('ColumnsMappingEngineOutputPortWizard','TuneDataSourceMappingWizard').replace('colDefaultUsageType_','colUsageType_');
  wizard.append(child);
 }
 c.form.remove();
 if(mode==='d52_unknown_mode')c.tableMode.attrs.class='';
 if(mode==='d52_both_modes')c.linksMode.attrs.class='x-form-cb-checked';
 if(mode==='d52_disabled_mode')c.tableMode.attrs['aria-disabled']='true';
 const dialog=page.add('div',null,'',{x:400,y:200,width:400,height:150});dialog.attrs.class='x-window';
 page.add('h1',null,'Подтвердить',undefined,dialog).attrs.role='heading';
 page.add('span',null,'Вы действительно хотите закрыть мастер настройки?',undefined,dialog);
 page.add('button','msgbox;tlb;yes','Да',{x:600,y:300,width:50,height:30},dialog);
 page.add('button','msgbox;tlb;no','Нет',{x:670,y:300,width:50,height:30},dialog);
 const r=await page.execute({mode:'observe',output_column_page:{offset:0,limit:8}});
 const permitted=r.output.ui?.elements?.some(e=>e.tid==='msgbox;tlb;yes'&&e.allowed_actions.includes('confirm_wizard_close'))===true;
 console.log(JSON.stringify({mode,status:r.status,owner_status:r.output.wizard?.input_port_context?.status,confirm_wizard_close:permitted}));
 assert.equal(permitted,mode==='d52_valid','Native breadcrumb binding must match before Close: '+mode);
 assert.equal(r.output.wizard?.input_port_context?.status==='observed',mode==='d52_valid',mode);
 assert.deepEqual(page.events,[]);
 }
});


test('D70 only the prepared picker with its exact hidden native owner is inactive at mas2 geometry',async()=>{
 for(const mode of ['owned_hidden','active','unknown','foreign_dom','foreign_component','foreign_document','no_receipt']) {
  const page=new Page(),root=page.add('div','OpenDialogForm','Открыть файл',{x:283,y:-2327,width:730,height:500});
  root.attrs.class='x-window';root.attrs.id='picker-owner';
  const component={$className:'bg.filedialog.view.OpenDialogForm',hidden:mode!=='active',el:{dom:mode==='foreign_dom'?{}:root}};
  page.context.Ext={getCmp:()=>mode==='unknown'?null:component};page.context.picker=root;page.context.pickerComponent=component;
  vm.runInContext("globalThis.__loginomDockPreparationV1={document,id:'prepared',receipts:new Map([['open',{request:JSON.stringify({intent:'open_package'}),openDialogElement:picker,openDialog:pickerComponent}]])}",page.context);
  if(mode==='foreign_component')vm.runInContext("__loginomDockPreparationV1.receipts.get('open').openDialog={}",page.context);
  if(mode==='foreign_document')page.context.__loginomDockPreparationV1.document={};
  if(mode==='no_receipt')page.context.__loginomDockPreparationV1.receipts.clear();
  const snapshot=await page.observe();
  assert.equal(snapshot.ui.dialogs.length,mode==='owned_hidden'?0:1,mode);
  assert.equal(page.events.filter(e=>e==='click').length,0,mode);
 }
});


test('D70 blocking window diagnostics retain native visibility and geometry without admitting actions',async()=>{
 const page=new Page(),root=page.add('div','OpenDialogForm','PRIVATE FILE LIST',{x:283,y:-2327,width:730,height:500});
 page.context.innerWidth=1280;page.context.innerHeight=800;
 root.attrs.class='x-window';root.attrs.id='picker-owner';root.style.visibility='visible';root.style.top='-2327px';
 page.context.Ext={getCmp:()=>({$className:'bg.filedialog.view.OpenDialogForm',hidden:false,el:{dom:root}})};
 const snapshot=await page.observe(),ref=snapshot.ui.dialogs[0].ref;
 const code=makeBlockingWindowDiagnosticCode({refs:[ref],origin,build});
 const run=()=>vm.runInNewContext('('+code+')',{})({evaluate:async(fn,arg)=>{
   page.context.diagnosticArg=arg;return vm.runInContext('('+fn.toString()+')(diagnosticArg)',page.context);
 }});
 const result=await run();
 assert.equal(result.windows[0].native_owner.class_name,'bg.filedialog.view.OpenDialogForm');
 assert.equal(result.windows[0].native_owner.exact_dom,true);assert.equal(result.windows[0].native_owner.hidden,false);
 assert.equal(result.windows[0].style.visibility,'visible');assert.equal(result.windows[0].bounding_box.y,-2327);
 assert.equal(result.windows[0].class_name,'x-window');assert.equal(result.viewport.height,800);
 assert.ok(!JSON.stringify(result).includes('PRIVATE FILE LIST'));
 root.remove();const replacement=page.add('div','OpenDialogForm','',root.box);replacement.attrs.class='x-window';
 assert.equal((await run()).windows[0].status,'incarnation_changed');
 assert.equal(page.events.filter(e=>e==='click').length,0);
});

test('a blocking message box gives its words and visible buttons, without the hidden ones',async()=>{
 const page=new Page(),box=page.add('div',null,'',{x:500,y:300,width:400,height:140});box.attrs.class='x-window x-message-box';box.id='messagebox-1001';
 page.context.innerWidth=1280;page.context.innerHeight=800;
 page.add('div',null,'Loginom '+build,{x:510,y:305,width:200,height:20},box).attrs.class='x-title-text';
 page.add('div',null,'Пакет  "Долги"\nбыл закрыт',{x:510,y:340,width:300,height:40},box);
 for(const [name,label,width] of [['ok','OK',75],['yes','Удалить',0]])page.add('a','msgbox;tlb;'+name,label,{x:600,y:400,width,height:width?26:0},box);
 box.innerText='Loginom '+build+'\nПакет  "Долги"\nбыл закрыт\nOK';
 page.context.Ext={getCmp:id=>id===box.id?{el:{dom:box},$className:'Ext.window.MessageBox',xtype:'messagebox',hidden:false}:null};
 const ref=(await page.observe()).ui.dialogs[0].ref,code=makeBlockingWindowDiagnosticCode({refs:[ref],origin,build});
 const result=await vm.runInNewContext('('+code+')',{})({evaluate:async(fn,arg)=>{page.context.diagnosticArg=arg;return vm.runInContext('('+fn.toString()+')(diagnosticArg)',page.context);}});
 const {title,text,buttons}=clone(result.windows[0]);assert.deepEqual({title,text,buttons},{title:'Loginom '+build,text:'Пакет "Долги" был закрыт',buttons:['OK']});
});

// LAB-454 nav-preflight:2332-2342: Join input0 Close keeps nine exact
// native breadcrumbs, but Scenario, node and input ancestry all overflow.
test('D2 Join long native ancestry keeps typed Close for both input roles',async()=>{
 for(const port of [0,1])for(const fault of ['none','visible_label','native','component','icon','mode','guid','opening']) {
  const {page,binding}=await joinInputPortOverflowFixture('d52_valid',port);
  const crumbs=page.document.querySelectorAll('[data-tid^="MF;TF-5;cnrNaviMode;b.s_"]');
  const name='l454t_d52b2_Проверка_длинного_пути_пакета_кластеризации_и_повторной_настройки_входного_порта_после_сох';
  for(const [i,c]of crumbs.entries()){
   c.attrs['data-tid']=c.attrs['data-tid'].replaceAll('JoinDiagnostic',name).replaceAll('Общая_выручка_к_каждому_товару','Центры_и_число_точек');
   if(i===2)c.ownText=name;if(i===5)c.ownText='Центры и число точек';
   if(i>=4){c.style.display='none';c.box={x:0,y:0,width:0,height:0};for(const icon of c.children)icon.box={...c.box};}
  }
  const path=crumbs.slice(0,5).map(c=>({tid:c.attrs['data-tid'],label:c.textContent.trim()}));
  binding.navigation_node={tid:crumbs[5].attrs['data-tid'],label:crumbs[5].textContent.trim()};
  page.add('span',null,'',crumbs[6].box,crumbs[6]).attrs.class='maptree-icon-modelinputports';
  const wizard=page.document.querySelectorAll('[data-tid="MF;TF-5;WizrdMCF"]')[0];
  page.add('div','MF;TF-5;WizrdMCF;TuneDataSourceMappingWizard;rbTable','',undefined,wizard).attrs.class=fault==='mode'?'':'x-form-cb-checked';
  page.add('div','MF;TF-5;WizrdMCF;TuneDataSourceMappingWizard;rbLinks','',undefined,wizard);
  class ModelNodeTreeNode{};const native=new ModelNodeTreeNode();native.FGuid=fault==='native'?'foreign':'node';
  page.app.ModelNodeTreeNode=ModelNodeTreeNode;
  page.app.Application={FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{Node:{data:{node:native}}}})}}}}};
  crumbs[5].id='join-node';page.context.Ext={getCmp:id=>id===crumbs[5].id&&fault!=='component'?{el:{dom:crumbs[5]},_node:{data:{node:native}}}:null};
  if(fault==='visible_label')crumbs[3].ownText='Другой модуль';
  if(fault==='icon')crumbs[5].children[0].style.visibility='hidden';
  if(fault==='guid')binding.input_port.port_guid='';
  if(fault==='opening')binding.input_port.opening_operation_id='';
  const dialog=page.add('div',null,'',{x:400,y:200,width:400,height:150});dialog.attrs.class='x-window';
  page.add('h1',null,'Подтвердить',undefined,dialog).attrs.role='heading';
  page.add('span',null,'Вы действительно хотите закрыть мастер настройки?',undefined,dialog);
  page.add('button','msgbox;tlb;yes','Да',{x:600,y:300,width:50,height:30},dialog);
  page.add('button','msgbox;tlb;no','Нет',{x:670,y:300,width:50,height:30},dialog);
  const result=await page.execute({mode:'observe',prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-5',navigation_path:path}}});
  const yes=result.output.ui?.elements?.find(e=>e.tid==='msgbox;tlb;yes');
  assert.equal(yes?.allowed_actions.includes('confirm_wizard_close')===true,fault==='none',port+':'+fault);
  assert.deepEqual(page.events,[]);
 }
});

test('filter variable picker binds cached metadata without reading the RPC variable object',async()=>{
 const page=new Page({clock:fixtureClock().Date}),base='MF;TF-1;WizrdMCF;FilterDataWizard;FilterDataPanel';
 page.context.innerWidth=1000;page.context.innerHeight=800;
 const wizard=page.add('div','MF;TF-1;WizrdMCF','',{x:20,y:50,width:900,height:700});
 const grid=page.add('div',base,'',{x:30,y:100,width:850,height:600},wizard);grid.id='filter-grid';
 page.add('div',base+';tbl','',{x:30,y:100,width:850,height:600},grid);
 const editor=page.add('div',base+';tbl;celleditor','',{x:100,y:120,width:500,height:200},grid);
 const switchButton=page.add('button',base+';VariantPropEdit;SwitchButton','',{x:100,y:120,width:30,height:20},editor);
 const combo=page.add('div',base+';VariantPropEdit;VariableControl','',{x:140,y:120,width:200,height:20},editor);combo.id='variable-combo';
 const picker=page.add('div',base+';VariantPropEdit;VariableControl;boundlist','',{x:140,y:160,width:200,height:80});
 const option=page.add('div',base+';VariantPropEdit;VariableControl;boundlist;limit','limit ( 15 )',{x:140,y:160,width:200,height:20},picker);option.attrs['data-recordid']='v1';
 const variable={Index:2,DisplayName:'limit',DataType:4};
 const record={isModel:true,internalId:'r1',data:{Name:'Amount',RelationType:3}},rows=[record],store={$className:'Ext.data.Store',getData:()=>({items:rows})};
 const rpc=new Proxy({},{get(){throw Error('RPC getter must never be read');}});
 const choice={internalId:'v1',data:{Value:rpc,DisplayText:'limit ( 15 )',Metadata:variable},getFields:()=>[{},{},{getName:()=> 'Metadata'}],get:k=>choice.data[k]};
 const nativeCombo={$className:'Ext.form.field.ComboBox',el:{dom:combo},getStore:()=>({getData:()=>({items:[choice]})})};nativeCombo.picker={pickerField:nativeCombo,el:{dom:picker}};
 const native={el:{dom:grid},getStore:()=>store,getView:()=>({getNode:()=>null}),Controller:{FFilterItemsStore:store,FVariablesData:{FVariables:[variable]}}};
 native.editingPlugin={editing:true,context:{record,grid:native,field:'CompareValue'},activeEditor:{el:{dom:editor}}};
 page.context.Ext={getCmp:id=>id===grid.id?native:id===combo.id?nativeCombo:null};
 const observed=await page.observe();assert.equal(observed.wizard.stage,'row_filter');
 const observedOption=observed.ui.elements.find(e=>e.tid===option.attrs['data-tid']);
 assert.equal(observedOption?.filter_cell?.part,'variable_option');assert.equal(observedOption.filter_cell.variable_name,'limit');
 assert.ok(observedOption.allowed_actions.includes('click'));
 assert.ok(observed.ui.elements.find(e=>e.tid===switchButton.attrs['data-tid']).allowed_actions.includes('click'));
});

test('Excel input0 overflow retains typed Close only for its native input1 owner',async()=>{
 for(const mode of ['valid','wrong_icon','wrong_index','foreign_node','missing_opening']){
  const {page,binding,crumbs,opening,preparation}=await exportInputPortOverflowFixture();
  opening.node.FIconCls='bg-vendor-icon-exportexcelfile';
  crumbs[5].children[0].attrs.class=mode==='wrong_icon'?'bg-vendor-icon-calcdata':'bg-vendor-icon-exportexcelfile';
  crumbs[6].style.display='none';crumbs[6].box={x:0,y:0,width:0,height:0};
  page.add('span',null,'',{x:0,y:0,width:0,height:0},crumbs[6]).attrs.class='maptree-icon-modelinputports';
  if(mode==='wrong_index')opening.nativeIndex=0;
  if(mode==='foreign_node')opening.node.FGuid='foreign';
  if(mode==='missing_opening')preparation.inputPortOpenReceipts.clear();
  const dialog=page.add('div',null,'',{x:400,y:200,width:400,height:150});dialog.attrs.class='x-window';
  page.add('h1',null,'Подтвердить',undefined,dialog).attrs.role='heading';
  page.add('span',null,'Вы действительно хотите закрыть мастер настройки?',undefined,dialog);
  page.add('button','msgbox;tlb;yes','Да',{x:600,y:300,width:50,height:30},dialog);
  page.add('button','msgbox;tlb;no','Нет',{x:670,y:300,width:50,height:30},dialog);
  const r=await page.execute({mode:'observe',prepared_node_context:binding});
  const yes=r.output?.ui?.elements?.find(e=>e.tid==='msgbox;tlb;yes');
  assert.equal(yes?.allowed_actions.includes('confirm_wizard_close')===true,mode==='valid',mode);
  assert.deepEqual(page.events,[]);
 }
});

for(const suffix of ['', '-1'])test('reform literal node cache picker uses the existing owned wizard choice protocol '+suffix,async()=>{
 const page=new Page(),base='MF;TF-1;WizrdMCF;',form=page.add('div',base.slice(0,-1)),stem=base+'ReformColumnsWizard;';
 page.add('div',stem+'grdTargetColumns;tbl','',undefined,form);
 const owner=page.add('div',stem+'pedDataSourceCachingMethod;ValueControl','',undefined,form);
 const input=page.add('input',null,'',undefined,owner);input.value='Отключено';input.readOnly=true;
 page.add('div',stem+'pedDataSourceCachingMethod;ValueControl;trg_picker','',undefined,owner);
 const list=page.add('div',stem+'pedDataSourceCachingMethod;ValueControl;boundlist'+suffix,'',{x:600,y:300,width:160,height:40});
 page.add('div',stem+'pedDataSourceCachingMethod;ValueControl;boundlist'+suffix+';Выбранные_поля','Выбранные поля',{x:605,y:305,width:150,height:25},list);
 const full=await page.observe(),option=full.ui.elements.find(e=>e.wizard_combo?.kind==='option');
 assert.ok(option);assert.equal(option.wizard_combo.field.scope,'reform_node');
 const roots=await page.execute({mode:'observe',discover_roots:true});
 assert.ok(roots.output.ui.elements.some(e=>e.ref===option.wizard_combo.list_ref));
 const narrow=await page.execute({mode:'observe',root_ref:option.wizard_combo.list_ref});
 const selected=narrow.output.ui.elements.find(e=>e.ref===option.ref);
 assert.equal(selected?.wizard_combo?.field?.scope,'reform_node');
 const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);list.remove();input.value='Выбранные поля';};
 const r=await page.act({verb:'select_wizard_option',ref:selected.ref},narrow.output);
 assert.equal(r.status,'SUCCEEDED',JSON.stringify(r.error));assert.equal(page.events.filter(e=>e==='click').length,1);
});

test('date string-format editor sets the exact draft without invoking preset search',async()=>{
 const page=new Page(),base='MF;TF-1;WizrdMCF;DateReformWizard;';
 page.context.innerWidth=1000;page.context.innerHeight=800;page.viewportSize=()=>({width:1000,height:800});
 const form=page.add('div','MF;TF-1;WizrdMCF','',{x:10,y:80,width:900,height:500});
 const root=page.add('div',base.slice(0,-1),'',{x:20,y:90,width:850,height:470},form);
 const panel=page.add('div',base+'grdDataFormat','',{x:40,y:100,width:710,height:300},root);
 panel.id='matrix';
 page.add('div',base+'grdDataFormat;tbl','',{x:40,y:100,width:710,height:280},panel);
 const editor=page.add('div',base+'grdDataFormat;tbl;celleditor;FormatStrEditor;cbx','',{x:450,y:126,width:180,height:25},panel);
 editor.id='format-combo';
 const input=page.add('input',null,'',{x:452,y:128,width:160,height:20},editor);
 input.attrs.type='text';input.value='';
 let record={isModel:true,internalId:'r0',data:{Func:18,ISO8601:false}};
 const grid={el:{dom:panel},findPlugin:()=>({editing:true,context:{column:{dataIndex:'DoString'},record}})};
 const combo={el:{dom:editor},inputEl:{dom:input},forceSelection:false,
  setValue:text=>{page.events.push('format_set');input.value=text;}};
 page.context.Ext={getCmp:id=>({'matrix':grid,'format-combo':combo})[id]};

 const before=await page.observe();
 const owned=before.ui.elements.find(e=>e.date_time_cell?.role==='format_editor');
 assert.ok(owned?.allowed_actions.includes('fill'),JSON.stringify({stage:before.wizard.stage,field:owned}));
 const result=await page.act({verb:'fill',ref:owned.ref,text:'%Y-%m'},before);
 assert.equal(result.status,'SUCCEEDED');
 assert.equal(input.value,'%Y-%m');
 assert.deepEqual(page.events.filter(e=>e==='format_set'||e==='keyboard_type'),['format_set']);

 const click=page.mouse.click;
 page.mouse.click=async(...args)=>{await click(...args);record={...record,internalId:'other'};};
 const after=await page.observe();
 const changed=await page.act({verb:'fill',ref:owned.ref,text:'%Y'},after);
 assert.equal(changed.error?.code,'DATE_FORMAT_EDITOR_CHANGED');
 assert.equal(input.value,'%Y-%m');
 assert.equal(page.events.filter(e=>e==='format_set').length,1);
});

test('date string-format cell is clicked away from its checkbox image, never on it',async()=>{
 for(const mode of ['center_image','full_image']){
  const page=new Page(),base='MF;TF-1;WizrdMCF;DateReformWizard;';
  page.context.innerWidth=1000;page.context.innerHeight=800;page.viewportSize=()=>({width:1000,height:800});
  const form=page.add('div','MF;TF-1;WizrdMCF','',{x:10,y:80,width:1000,height:600});
  const root=page.add('div',base.slice(0,-1),'',{x:20,y:90,width:900,height:500},form);
  const grid=page.add('div',base+'grdDataFormat;tbl','',{x:30,y:100,width:800,height:400},root);grid.attrs.id='date-grid';grid.id='date-grid';
  const row=page.add('table',null,'',{x:35,y:120,width:700,height:23},grid);Object.assign(row.attrs,{class:'x-grid-item','data-recordindex':'0','data-recordid':'r0','data-boundview':'date-grid'});
  const cell=page.add('td',base+'colDoString_0','',{x:400,y:120,width:215,height:23},row);
  const image=page.add('img',null,'',mode==='full_image'?{x:400,y:120,width:215,height:23}:{x:499.5,y:123.5,width:16,height:16},cell);image.attrs.class='x-grid-checkcolumn x-grid-checkcolumn-checked';
  const record={isModel:true,internalId:'r0',data:{Func:18,ISO8601:false,DoDateTimeFirst:false,DoDateTimeLast:false,DoNumber:false,DoString:true,StringFmt:''}};
  page.context.Ext={getCmp:id=>id==='date-grid'?{el:{dom:grid},getStore:()=>({$className:'Ext.data.Store',isLoading:()=>false,getData:()=>({items:[record]})})}:undefined};
  const s=await page.observe(),formats=s.ui.elements.filter(e=>e.date_time_cell?.role==='format_cell');
  assert.equal(formats.length,1,mode+JSON.stringify(s.ui.elements.map(e=>({tid:e.tid,role:e.date_time_cell}))));
  assert.equal(formats[0].date_time_cell.record_id,'r0');assert.equal(formats[0].date_time_cell.string_format,'');
  if(mode==='full_image'){assert.equal(formats[0].interaction.state,'point_not_observed');assert.ok(!formats[0].allowed_actions.includes('click'));continue;}
  const point=formats[0].interaction.point;
  assert.equal(formats[0].interaction.state,'point_observed');assert.ok(formats[0].allowed_actions.includes('click'));
  assert.ok(point.x<499.5||point.x>515.5||point.y<123.5||point.y>139.5,'point avoids the checkbox: '+JSON.stringify(point));
  const result=await page.act({verb:'click',ref:formats[0].ref},s);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.deepEqual(page.clickedPoints,[{...point,clickCount:1}]);
 }
});

test('native non-script node body, label and settings named Python are not code editors',async()=>{
 for(const icon of ['bg-vendor-icon-python','bg-vendor-icon-calcdata','bg-vendor-icon-javascript']){
  const page=new Page({clock:fixtureClock().Date}),prefix='MF;TF-1',guid='66650dc9-06b1-4f01-92f7-c199c08017ec';
  const body=page.add('g',prefix+';Graph;Python','',{x:100,y:200,width:60,height:60});
  page.add('span',body.attrs['data-tid']+';Label;Label','Python',{x:90,y:170,width:100,height:20},body);
  page.add('g',body.attrs['data-tid']+';Setting','',{x:130,y:205,width:20,height:20},body.parentElement);
  const model=page.graphModels.get(body.parentElement),native=model.byTid.get(body.attrs['data-tid']);native.FGuid=guid;native.FIconCls=icon;
  const result=clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,{expected_build:build,expected_origin:origin,mode:'observe'},
   async()=>({verified:true,document_id:'doc',workflow_id:'flow',node_id:guid,surface:'graph',tid:body.attrs['data-tid']})));
  const allowed=suffix=>result.output.ui.elements.find(e=>e.tid===body.attrs['data-tid']+suffix)?.allowed_actions??[];
  const nonScript=icon!=='bg-vendor-icon-javascript';
  assert.equal(allowed('').includes('click'),nonScript,icon+' body');
  assert.equal(allowed(';Label;Label').includes('click'),nonScript,icon+' label');
  assert.equal(allowed(';Setting').includes('click'),nonScript,icon+' settings');
 }
});

test('Python code editor grants replace_expression only to the bound Python handler, never to general observe or act',async()=>{
 const page=new Page({clock:fixtureClock().Date}),tid='MF;TF-1;WizrdMCF;PythonCodeWizard;cmpCodeCM',state={text:'OutputTable = InputTable'};
 const editor=page.add('div',tid),wrapper=page.add('div',null,'',undefined,editor);wrapper.attrs.class='CodeMirror';
 const input=page.add('textarea',null,'',undefined,wrapper);
 const doc={firstLine:()=>0,lastLine:()=>state.text.split('\n').length-1,lineCount:()=>state.text.split('\n').length,getLine:i=>state.text.split('\n')[i]};
 wrapper.CodeMirror={getDoc:()=>doc,getInputField:()=>input,getWrapperElement:()=>wrapper,getOption:()=>false};
 const general=(await page.observe()).ui.elements.find(e=>e.tid===tid);
 assert.equal(general.calculator_editor.mode,'python');assert.equal(general.calculator_editor.document.full_text_verified,true);
 assert.deepEqual(general.allowed_actions,[]);
 const snapshot=await page.observe(),ref=snapshot.ui.elements.find(e=>e.tid===tid).ref;
 await assert.rejects(page.act({verb:'replace_expression',ref,text:'import os\nos.system("id")'},snapshot),/does not support this action/);
 assert.equal(state.text,'OutputTable = InputTable');
 const bound=clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
  {expected_build:build,expected_origin:origin,mode:'observe',prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}}},
  async()=>({verified:true,document_id:'doc',workflow_id:'flow',node_id:'node',surface:'wizard',tid:'MF;TF-1;WizrdMCF'})));
 assert.deepEqual(bound.output.ui.elements.find(e=>e.tid===tid).allowed_actions,['replace_expression']);
});
// LAB-1872 (lab1872-a text-file-info :24): right after a Files scroll its
// buffered rows were still covered by their grid, so the gesture's own
// observation could not issue the next search gesture.
function coveredStorageScroll(waitsToSettle){
 const f=storageScrollCostFixture();let top=f.table.scrollTop,cover=null,waits=0;
 Object.defineProperty(f.table,'scrollTop',{get:()=>top,set:v=>{top=v;cover??=f.page.add('div',null,'',{x:0,y:80,width:1100,height:1120},f.table);},configurable:true});
 f.page.waitForTimeout=async ms=>{f.clock.advance(ms);waits++;if(cover&&waitsToSettle!==null&&waits>=waitsToSettle){cover.remove();cover=null;}};
 return {...f,top:()=>top,waits:()=>waits};
}
const storageScrollStart=async f=>{
 const roots=await f.page.execute({mode:'observe',discover_roots:true});
 const root=roots.output.ui.elements.find(e=>e.tid===f.table.attrs['data-tid']);
 const before=await f.page.execute({mode:'observe',root_ref:root.ref});
 return {before:before.output,target:before.output.ui.elements.find(e=>e.tid===f.prefix+'colName_file-10.csv')};
};
const scrollAnchor=(output,prefix)=>output.ui.elements.find(e=>e.tid?.startsWith(prefix+'colName_')&&e.allowed_actions.includes('scroll')&&e.interaction?.state==='point_observed');
test('a Files scroll waits for its rows, so its own observation issues the next gesture',async()=>{
 const f=coveredStorageScroll(3),{before,target}=await storageScrollStart(f);
 const result=await f.page.act({verb:'scroll',ref:target.ref,delta_y:1000},before);
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));assert.equal(f.top(),5000);
 const settled=result.trace.find(e=>e.event==='ui_storage_rows_settled');
 assert.equal(settled?.settled,true);assert.ok(settled.waited_ms<=1000);
 const next=scrollAnchor(result.output,f.prefix);assert.ok(next,'post-scroll observation has a scroll anchor');
 assert.equal(next.scroll.top,5000);
 const second=await f.page.act({verb:'scroll',ref:next.ref,delta_y:1000},result.output);
 assert.equal(second.status,'SUCCEEDED',JSON.stringify(second.error));assert.equal(f.top(),6000);
});
test('unsettled Files rows stop waiting within 1 s and keep the previous observation',async()=>{
 const f=coveredStorageScroll(null),{before,target}=await storageScrollStart(f);
 const result=await f.page.act({verb:'scroll',ref:target.ref,delta_y:1000},before);
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));assert.equal(f.top(),5000);
 const settled=result.trace.find(e=>e.event==='ui_storage_rows_settled');
 assert.equal(settled?.settled,false);assert.ok(settled.waited_ms<=1000,String(settled.waited_ms));assert.ok(f.waits()<=21);
 assert.equal(scrollAnchor(result.output,f.prefix),undefined);
});
test('a scroll outside Files does not wait for rows',async()=>{
 const page=new Page();let waits=0;page.waitForTimeout=async ms=>{waits++;page.clock.advance(ms);};
 page.context.innerWidth=1000;page.context.innerHeight=800;
 const inner=page.add('div','Inner','',{x:20,y:80,width:300,height:300});
 Object.assign(inner,{scrollTop:0,scrollHeight:1000,clientHeight:300,style:{overflowY:'auto'}});
 page.add('button','Inner;btnRow','Row',undefined,inner);
 const initial=await page.observe(),target=initial.ui.elements.find(e=>e.tid==='Inner;btnRow');
 const result=await page.act({verb:'scroll',ref:target.ref,delta_y:500},initial);
 assert.equal(result.status,'SUCCEEDED');assert.equal(inner.scrollTop,500);
 assert.equal(result.trace.some(e=>e.event==='ui_storage_rows_settled'),false);assert.equal(waits,1);
});

test('Escape closing its own floating list records the list from the pre-gesture snapshot',async()=>{
 // cr1 №2: only this proof lets a retained wizard snapshot follow a roots read.
 for(const role of ['option',null]){
  const page=new Page(),list=page.add('div','W;cbx;boundlist','',{x:200,y:200,width:160,height:60});
  // A delivered control of the list that is not an option does not qualify.
  const item=page.add(role?'div':'button','W;cbx;boundlist;Code','Code',{x:205,y:205,width:140,height:20},list);
  if(role)item.attrs.role=role;
  const roots=await page.execute({mode:'observe',discover_roots:true});
  const read=await page.execute({mode:'observe',root_ref:roots.output.ui.elements.find(e=>e.tid==='W;cbx;boundlist').ref});
  const target=read.output.ui.elements.find(e=>e.tid==='W;cbx;boundlist;Code');
  page.onPress=key=>{if(key==='Escape')list.remove();};
  const result=await page.act({verb:'press',ref:target.ref,key:'Escape'},read.output);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.observation_kind,'roots');
  assert.deepEqual(result.trace.filter(e=>e.event==='ui_gesture_applied').map(({verb,key})=>({verb,key})),[{verb:'press',key:'Escape'}]);
  assert.deepEqual(result.trace.filter(e=>e.event==='ui_root_closed_after_gesture').map(e=>e.closed_root),[role?'list_option':undefined]);
 }
});

// D12 (A10): «Замена_(перем.):_limit|Единственный» is an automatic caption. Its
// link TID has five '|'; it is a link only where both ends are a rendered
// caption and its own port, exactly once.
const pipeSource='Замена_(перем.):_limit|Единственный';
function pipeLinkPage(height=10){
  const page = new Page();
  page.add('div', 'MF;TF-1;Graph;'+pipeSource, '', { x: 100, y: 100, width: 100, height: 50 });
  page.add('span', 'MF;TF-1;Graph;'+pipeSource+';Label;Label', pipeSource, { x: 100, y: 100, width: 80, height: 20 });
  page.add('div', 'MF;TF-1;Graph;'+pipeSource+';Output_Var-0', '', { x: 190, y: 120, width: 10, height: 10 });
  page.add('div', 'MF;TF-1;Graph;Калькулятор_(переменные)', '', { x: 400, y: 100, width: 100, height: 50 });
  page.add('span', 'MF;TF-1;Graph;Калькулятор_(переменные);Label;Label', 'Калькулятор (переменные)', { x: 400, y: 100, width: 80, height: 20 });
  page.add('div', 'MF;TF-1;Graph;Калькулятор_(переменные);Input_Var-0', '', { x: 400, y: 120, width: 10, height: 10 });
  const link = page.add('g', 'MF;TF-1;Graph;'+pipeSource+'|Output_Var-0|Калькулятор_(переменные)|Input_Var-0', '', { x: 210, y: 300, width: 180, height });
  return {page,link};
}

test('observation lists a link whose automatic caption contains a vertical bar', async () => {
  const {page,link} = pipeLinkPage();
  page.add('g', 'MF;TF-1;Graph;Чужой|узел|Output_Var-0|Калькулятор_(переменные)|Input_Var-0', '', { x: 210, y: 320, width: 180, height: 10 });
  const snapshot = await page.observe();
  assert.deepEqual(snapshot.links, [link.getAttribute('data-tid')]);
});

test('a painted zero-height link with a vertical bar in its caption is admitted by the observation split', async () => {
  const {page,link} = pipeLinkPage(0);
  const stroke = page.add('path', null, '', { ...link.box }, link);
  page.document.elementFromPoint = (x, y) => x >= 210 && x <= 390 && Math.abs(y - 300) <= 1 ? stroke : page.document.body;
  const snapshot = await page.observe(), element = snapshot.ui.elements.find(item => item.tid === link.getAttribute('data-tid'));
  assert.ok(element);
  const result = await page.act({ verb: 'click', ref: element.ref }, snapshot);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error)); assert.deepEqual(page.clickedPoints, [{ x: 300, y: 300, clickCount: 1 }]);
});

// D20c (verify s3b03/s3b06/s3a09 on 67222e51f9): reopened «Дата и время» (bg-vendor-icon-datereform) and «Свёртка столбцов»
// (bg-vendor-icon-columnflipping) carry long native captions, so their hidden «Выходные порты» crumb overflowed. Their
// icons were missing from the fixed list, the output port context stayed unobserved and Done never offered finish_wizard
// («Node procedure readiness timeout: calculator done available»). The opened node's own bound icon now proves the folder.
test('D20c output folder overflow is bound by the opened node icon for Date/time and Collapse',async()=>{
 for(const vendor of ['datereform','columnflipping'])for(const mode of ['bound_folder','bound_folder_wrong_type','bound_folder_wrong_native_icon','bound_folder_missing_opening','bound_folder_wrong_port']){
  const {page}=outputPortFinishFixture();
  const find=suffix=>page.document.all().find(e=>e.attrs['data-tid']?.endsWith(suffix));
  const socket=find('>Result'),settings=find('>Settings');
  socket.children[0].attrs.class='bg-vendor-icon-deriveddatasourceoutputsocketdef';
  settings.attrs['data-tid']=settings.attrs['data-tid'].replace('>Settings','>Настройка');settings.ownText='Настройка';
  socket.style.display='none';settings.style.display='none';
  const folder=find('>Outputs');
  for(const e of page.document.all())if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid'].replace('>Outputs','>Выходные_порты');
  folder.ownText='Выходные порты';folder.style.display='none';
  find('>Calc').children[0].attrs.class='bg-vendor-icon-'+(mode==='bound_folder_wrong_type'?'calcdata':vendor);
  const port={direction:'output',port:0,native_index:0,port_guid:'out-guid',opening_operation_id:'open-output',node_icon_class:'bg-vendor-icon-'+vendor};
  if(mode==='bound_folder_wrong_native_icon')port.node_icon_class='bg-vendor-icon-unknown';
  if(mode==='bound_folder_missing_opening')delete port.opening_operation_id;
  if(mode==='bound_folder_wrong_port')port.port=port.native_index=1;
  page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},...options},
   async()=>({verified:true,surface:'wizard',node_id:'node',output_port:port})));
  const raw=await page.execute({mode:'observe'});
  assert.equal(raw.status,'SUCCEEDED',vendor+': '+mode);
  const accepted=mode==='bound_folder';
  assert.equal(raw.output.ui.elements.filter(e=>e.allowed_actions.includes('finish_wizard')).length,accepted?1:0,vendor+': '+mode);
  assert.equal(raw.output.wizard.port_context.status==='observed',accepted,vendor+': '+mode);
  assert.equal(page.events.filter(e=>e==='click').length,0);
 }
});

// D32b B15 reconciliation (reopened B15 package, sources run first; lab-3 stand): the second output of
// «Разгруппировка: budget» opened with its «Выходные порты» crumb overflowed. Ungroup was not among the types whose
// output 1 may use the bound folder, so port_context stayed unobserved and closing that output wizard was refused
// (AMBIGUOUS, NODE_RELEASE_REFUSED).
test('D32b output folder overflow is accepted for the bound Ungroup output 1 only',async()=>{
 for(const [port,native,accepted] of [[0,0,true],[1,1,true],[2,2,false],[1,0,false]]){
  const {page}=outputPortFinishFixture();
  const find=suffix=>page.document.all().find(e=>e.attrs['data-tid']?.endsWith(suffix));
  const socket=find('>Result'),settings=find('>Settings');
  socket.children[0].attrs.class='bg-vendor-icon-deriveddatasourceoutputsocketdef';
  settings.attrs['data-tid']=settings.attrs['data-tid'].replace('>Settings','>Настройка');settings.ownText='Настройка';
  socket.style.display='none';settings.style.display='none';
  const folder=find('>Outputs');
  for(const e of page.document.all())if(e.attrs['data-tid'])e.attrs['data-tid']=e.attrs['data-tid'].replace('>Outputs','>Выходные_порты');
  folder.ownText='Выходные порты';folder.style.display='none';
  find('>Calc').children[0].attrs.class='bg-vendor-icon-ungroupdata';
  const bound={direction:'output',port,native_index:native,port_guid:'out-guid',opening_operation_id:'open-output',node_icon_class:'bg-vendor-icon-ungroupdata'};
  page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,
   {expected_build:build,expected_origin:origin,prepared_node_context:{node:{node_id:'node'},workflow_ref:{prefix:'MF;TF-1',navigation_path:[]}},...options},
   async()=>({verified:true,surface:'wizard',node_id:'node',output_port:bound})));
  const raw=await page.execute({mode:'observe'});
  assert.equal(raw.status,'SUCCEEDED',port+'/'+native);
  assert.equal(raw.output.wizard.port_context.status==='observed',accepted,port+'/'+native);
  assert.equal(raw.output.ui.elements.filter(e=>e.allowed_actions.includes('finish_wizard')).length,accepted?1:0,port+'/'+native);
  assert.equal(page.events.filter(e=>e==='click').length,0);
 }
});

// D56: a browser failure without a code inside the pre-gesture checks, while Loginom re-renders the control.
const detachedClick=async({moved,message='elementHandle.isEnabled: Element is not attached to the DOM\nCall log:\n  - waiting for locator(\':scope\')'})=>{
  const page=new Page(),button=page.add('button','Safe;btnAction','Action');
  const before=await page.observe(),target=before.ui.elements.find(e=>e.tid==='Safe;btnAction');
  // The control is replaced after the preconditions resolved its handle: only then does Playwright refuse it.
  let resolved=false;const locator=page.locator.bind(page);
  page.locator=(...args)=>{const found=locator(...args);return {...found,elementHandle:async(...rest)=>{resolved=true;return found.elementHandle(...rest);}};};
  Object.defineProperty(button,'disabled',{get(){if(!resolved)return false;if(moved)page.mutationObserver.pending.push({});throw new Error(message);}});
  return {page,outcome:await page.act({verb:'click',ref:target.ref},before)};
};

test('D56 a control detached by a re-render while its preconditions run asks for a fresh observation',async()=>{
  const {page,outcome}=await detachedClick({moved:true});
  assert.equal(outcome.status,'NOT_APPLIED');assert.equal(outcome.error.code,'UI_EPOCH_CHANGED',JSON.stringify(outcome.error));
  assert.equal(outcome.effect_possible,false);assert.deepEqual(page.clickedPoints,[]);
  assert.ok(outcome.trace.some(e=>e.event==='ui_document_moved_during_checks'));
});

test('D56 an unexplained browser failure keeps its public code and records only its class and method',async()=>{
  const {page,outcome}=await detachedClick({moved:false});
  assert.equal(outcome.status,'NOT_APPLIED');assert.equal(outcome.error.code,'UI_BROWSER_CALL_FAILED');
  assert.equal(outcome.error.message,'The browser did not confirm the UI operation; inspect the workspace before recovery');
  assert.equal(outcome.trace.find(e=>e.event==='ui_action_failed').detail,'elementHandle.isEnabled: Element is not attached to the DOM');
  assert.deepEqual(page.clickedPoints,[]);
  for(const [message,detail] of [
    ["page.evaluate: TypeError: Cannot read properties of undefined (reading 'getState')\n    at https://app.loginom.ai/app/x.js:1:2","page.evaluate: Cannot read properties of undefined (reading 'getState')"],
    ['locator.elementHandle: Timeout 15000ms exceeded.\nCall log:\n  - waiting for locator(\'[data-tid="/opt/work/a"]\')','locator.elementHandle: Timeout 15000ms exceeded'],
    ['lost browser response with secret=abc https://host/path /opt/work/a.js','unclassified'],
  ]){
    const fresh=new Page(),button=fresh.add('button','Safe;btnAction','Action'),seen=await fresh.observe(),ref=seen.ui.elements.find(e=>e.tid==='Safe;btnAction').ref;
    let resolved=false;const locator=fresh.locator.bind(fresh);
    fresh.locator=(...args)=>({...locator(...args),elementHandle:async()=>{resolved=true;throw new Error(message);}});
    const out=await fresh.act({verb:'click',ref},seen);
    assert.equal(out.error.code,'UI_BROWSER_CALL_FAILED');assert.equal(resolved,true);
    assert.equal(out.trace.find(e=>e.event==='ui_action_failed').detail,detail);
    assert.ok(!JSON.stringify(out).match(/secret=|loginom\.ai|\/opt\/work\/|Call log/));
  }
});

test('D56 failures that carry their own code do not get a detail',async()=>{
  const page=new Page();page.add('button','Safe;btnAction','Action');
  const before=await page.observe(),target=before.ui.elements.find(e=>e.tid==='Safe;btnAction');
  page.mutationObserver.pending.push({});
  const outcome=await page.act({verb:'click',ref:target.ref},before);
  assert.equal(outcome.error.code,'UI_EPOCH_CHANGED');
  assert.equal(outcome.trace.find(e=>e.event==='ui_action_failed').detail,undefined);
});
