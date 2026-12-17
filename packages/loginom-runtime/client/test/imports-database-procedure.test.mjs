import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {createDatabaseImportNodeSupport} from '../lib/imports-database-node.mjs';
import {createActionRuntime} from '../lib/executor.mjs';

test('database SQL configuration waits for its editor on the first mode switch',async t=>{
 const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,chromiumSandbox:true,args:['--no-proxy-server']});
 t.after(()=>browser.close());
 for(const fault of ['saved SQLite','delayed','absent','native_error','owner'])await t.test(fault,async t=>{
  const page=await browser.newPage();t.after(()=>page.close());
  await page.route('http://database.test/**',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));
  await page.goto('http://database.test/');
  await page.evaluate(fault=>{
   const root='MF;TF-1;WizrdMCF',wiz=root+';DBImportWizard;';
   const make=(tid,tag='div')=>{const e=document.createElement(tag);e.dataset.tid=tid;document.body.append(e);return e;};
   const card=make(root+';DBImportWizard'),done=make(root+';DoneWizard');
   const connection=make(wiz+'edtConnection');connection.append(document.createElement('input'));connection.firstChild.value='/own/people.db';
   make(wiz+'pedTableName;ValueControl').append(document.createElement('input'));
   const connect=make(wiz+'btnConnect','button');connect.textContent='Activate';
   const radio=make(wiz+'rbSQL;DisplayEl','button');radio.textContent='SQL';
   const container=make(wiz+'cmpQueryCM');
   const error=make(root+';btnError','button');error.style.display='none';error.dataset.qtip='Connection lost';
   const next=make(root+';btnNext','button');next.textContent='Next';
   const audit={switches:0,nexts:0,typed:0,editorAtModeSwitch:0,owner:true};window.audit=audit;
   const saved=fault==='saved SQLite';
   let query=saved?'SELECT Id FROM People':'',active=card;
   const wizard={Connected:false,IsNowSQLImportMode:saved,FImportObjSql:{GetQuery:()=>query},Items:{},constructor:{name:'DBImportWizard'}};
   connect.onclick=()=>{wizard.Connected=true;};
   radio.onclick=()=>{
    audit.switches++;wizard.IsNowSQLImportMode=true;
    audit.editorAtModeSwitch=container.querySelectorAll('.CodeMirror').length;
    if(fault==='native_error'){setTimeout(()=>{error.style.display='block';},100);return;}
    if(fault==='owner'){setTimeout(()=>{audit.owner=false;},100);return;}
    if(fault==='absent')return;
    setTimeout(()=>{
     const editor=document.createElement('textarea');editor.className='CodeMirror';editor.style.visibility='hidden';container.append(editor);
     editor.oninput=()=>{query=editor.value;audit.typed++;};
     setTimeout(()=>{editor.style.visibility='visible';},100);
    },150);
   };
   next.onclick=()=>{audit.nexts++;active=done;};
   const controller={FWizardItems:[{FWizard:wizard}],FCardLayout:{getActiveItem:()=>({el:{dom:active}})}};
   const workspace={getActiveTab:()=>({Controller:{FController:controller}})};
   window.bg={app:{Version:'7.4.2',Application:{FInstance:{FMainForm:{Items:{Workspace:workspace}}}}}};
  },fault);
  const task={document_id:'doc',workflow_ref:{workflow_id:'flow',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]},
   node:{document_id:'doc',workflow_id:'flow',node_id:'node'},database_path:'/own/people.db',mode:'sql',sql:'SELECT Id FROM People',origin:'http://database.test',build:'7.4.2',deadline:Date.now()+2000};
  // Stub only prepared ownership; run the serialized production configure and
  // receipt envelope, so a missing editor exercises DATABASE_STEP_UNCONFIRMED.
  const boundPage={locator:selector=>page.locator(selector),mouse:page.mouse,keyboard:page.keyboard,waitForTimeout:ms=>page.waitForTimeout(ms),
   evaluate:async(fn,arg)=>arg&&Object.keys(arg).sort().join(',')==='document_id,node,workflow_ref'
    ?{verified:await page.evaluate(()=>window.audit.owner),surface:'wizard'}:page.evaluate(fn,arg)};
  const records=[],request={document_id:task.document_id,workflow_ref:task.workflow_ref,target:{kind:'new',type:'imports.database'},mode:'sql',parameters:{database:{database_path:task.database_path,sql:task.sql}}};
  const operation={id:'configure',parameters:request,deadline:task.deadline,nodeApply:{request,node:task.node,phases:[]}};
  const support=createDatabaseImportNodeSupport({targetOrigin:task.origin,targetBuild:task.build});
  const execute=code=>new Function('page','return ('+code+')(page)')(boundPage);
  if(fault==='saved SQLite'){
   const verified={verified:true,cleanup_complete:true,effect_possible:false};
   const graph={complete:true,interaction_ready:true,document_id:task.document_id,workflow_ref:task.workflow_ref,
    nodes:[{ref:task.node,type:'imports.database',label:'Import',position:{x:128,y:64},inputs:[],outputs:[0],locked:false}],
    links:[],foreign_links:[]};
   const finish=async mode=>({...verified,mode,settings_applied:true,execution_started:false,execution_id:null});
   const runtime=createActionRuntime({
    pinned:{actions:new Map(),selectors:new Map()},
    execute:async()=>assert.fail('Unexpected public transport'),
    onRecord:async record=>{records.push(record);return record;},
    nodeTargetAdapterFactory:()=>({
     observe:async()=>structuredClone(graph),preflight:async()=>{},
     verifyWorkflow:async()=>({status:'SUCCEEDED',...verified,document_id:task.document_id,workflow_ref:task.workflow_ref}),
    }),
    nodeApplyHandlers:support.nodeApplyHandlers,
    nodeApplyDriverFactory:options=>({
     ...support.nodeApplyDriverFactory({...options,execute}),
     openWizard:async()=>verified,finish,finishGraph:finish,
    }),
   });
   const result=await runtime.runNodeApply({...request,operation_id:'saved-sqlite',contract_revision:'1.0.0',
    target:{kind:'existing',type:'imports.database',ref:task.node},parameters:{},inputs:[],mappings:[],
    finish:'done',read:{ports:[],sample_rows:0,require_exact_numbers:false},
    budgets:{configure_ms:10000,execute_ms:1000,total_ms:15000}});
   assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
   assert.equal(result.output.package_saved,false);
   assert.equal(result.output.configuration.readback.database_path,task.database_path);
   assert.equal(result.output.configuration.readback.sql,task.sql);
   const {switches,typed,nexts}=await page.evaluate(()=>window.audit);
   assert.deepEqual({switches,typed,nexts},{switches:0,typed:0,nexts:1});
   return;
  }
  const drivers=support.nodeApplyDriverFactory({operation,execute,
   onRecord:async r=>{records.push(r);return r;},now:Date.now,receiptOptions:()=>({})});
  if(fault==='delayed')await drivers.configureCalculator(task,request.parameters);
  else await assert.rejects(drivers.configureCalculator(task,request.parameters),/Database import:/);
  const outcome=records.find(r=>r.phase==='node_step_completed')?.outcome;
  assert.ok(outcome,'configure must preserve its receipt');
  const result=outcome.output;
  const audit=await page.evaluate(()=>window.audit);
  assert.equal(audit.switches,1);assert.equal(audit.editorAtModeSwitch,0);
  if(fault==='delayed'){
   assert.equal(result.verified,true,JSON.stringify(result));
   assert.equal(result.configuration.sql,task.sql);assert.equal(audit.typed,1);assert.equal(audit.nexts,1);
   return;
  }
  assert.equal(result.verified,false);assert.equal(result.effect_possible,true);assert.equal(result.cleanup_complete,false);
  assert.equal(outcome.error.code,'DATABASE_STEP_UNCONFIRMED');
  assert.equal(audit.typed,0);assert.equal(audit.nexts,0);
  assert.match(result.error,fault==='absent'?/SQL editor.*did not settle/:fault==='native_error'?/Connection lost/:/owned node wizard changed/);
 });
});

test('PostgreSQL import selects a qualified table/view, rejects ambiguity and cancels login',async t=>{
 const {configureDatabaseImportBrowser}=await import('../lib/imports-database-procedure.mjs');
 const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,chromiumSandbox:true,args:['--no-proxy-server']});
 t.after(()=>browser.close());
 const cases=[
  {table:'public.demo_items',selected:'public.demo_items'},
  {table:'metrics',selected:'analytics.metrics'},
  {table:'public.demo_view',selected:'public.demo_view'},
  {table:'demo_items',error:/ambiguous.*schema.table/},
  {table:'public.demo_items',prompt:'with acknowledgement',error:/password directly in Studio/},
  {table:'public.demo_items',prompt:'without acknowledgement',error:/password directly in Studio/},
  {table:'public.demo_items',prompt:'with connection error value',error:/password directly in Studio/},
 ];
 for(const example of cases)await t.test(example.prompt?'login prompt '+example.prompt:example.table,async t=>{
  const page=await browser.newPage();t.after(()=>page.close());
  await page.route('http://database.test/**',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));
  await page.goto('http://database.test/');
  const expected='pg.example.test:5432:demo';
  await page.evaluate(({expected,prompt})=>{
   const root='MF;TF-1;WizrdMCF',wiz=root+';DBImportWizard;',tree=wiz+'pnlDBObjects;headercontainer;text_0>';
   const make=(tid,tag='div',caption='',parent=document.body)=>{
    const el=document.createElement(tag);el.dataset.tid=tid;el.textContent=caption;parent.append(el);return el;
   };
   const card=make(root+';DBImportWizard'),done=make(root+';DoneWizard');
   const connection=make(wiz+'edtConnection').appendChild(document.createElement('input'));connection.value=expected;
   const table=make(wiz+'pedTableName;ValueControl').appendChild(document.createElement('input'));
   const fields=[],audit=window.audit={selects:[],cancels:0,ok:0,next:0};
   const wizard={Connected:false,IsNowSQLImportMode:false,constructor:{name:'DBImportWizard'},
    Items:{grdTableFields:{getStore:()=>({getRange:()=>fields})}}};
   let active=card;
   const controller={FWizardItems:[{FWizard:wizard}],FCardLayout:{getActiveItem:()=>({el:{dom:active}})}};
   const workspace={getActiveTab:()=>({Controller:{FController:controller}})};
   const controls=new Map(),errorBox={};
   window.Ext={getCmp:id=>controls.get(id)};
   window.bg={app:{Version:'7.4.2',Application:{FInstance:{FMainForm:{Items:{Workspace:workspace}}}}},
    ext:{errormessage:{ErrorMsg:{FInstance:{FMessageBox:errorBox}}}}};
   const expand=(path,draw)=>{
    const row=make(tree+path+';TreeRow');
    row.setAttribute('aria-expanded','false');
    make(tree+path+';TreeText','span',path.split('>').at(-1),row);
    make(tree+path+';TreeExpander','button','+',row).onclick=()=>{
     setTimeout(()=>{draw();row.setAttribute('aria-expanded','true');},50);
    };
   };
   const object=(schema,group,name)=>{
    const button=make(tree+schema+'>'+group+'>'+name+';TreeText','button',name);
    button.ondblclick=()=>{
     table.value=schema+'.'+name;audit.selects.push(table.value);fields.push({data:{Name:'id',Checked:true}});
    };
   };
   const connect=make(wiz+'btnConnect','button','Activate');
   connect.onclick=()=>{
    if(!prompt){
     for(const [schema,groups] of Object.entries({public:{Таблицы:['demo_items'],Представления:['demo_view']},
      analytics:{Таблицы:['metrics','demo_items']}})){
      expand(schema,()=>Object.entries(groups).forEach(([group,names])=>expand(schema+'>'+group,()=>names.forEach(name=>object(schema,group,name)))));
     }
     wizard.Connected=true;
     return;
    }
    const dialog=make('DBLoginPromptForm');dialog.id='db-prompt';dialog.className='x-window';
    controls.set(dialog.id,{el:{dom:dialog},$className:'bg.app.view.DBLoginPromptForm',title:'Подключение к БД',modal:true});
    make('DBLoginPromptForm;btnCancel','button','Отмена',dialog).onclick=()=>{
     audit.cancels++;dialog.remove();
     if(prompt==='with connection error value')connection.value='Ошибка';
     if(prompt!=='with acknowledgement')return;
     const error=make('msgbox');error.id='db-error';error.className='x-window';
     Object.assign(errorBox,{el:{dom:error},cfg:{},title:'Loginom 7.4.2'});controls.set(error.id,errorBox);
     make('msgbox;cnt','div','Подключение прервано',error);
     make('msgbox;tlb;ok','button','OK',error).onclick=()=>{audit.ok++;error.remove();};
    };
   };
   make(root+';btnNext','button','Next').onclick=()=>{audit.next++;active=done;};
  },{expected,prompt:example.prompt});
  const result=await configureDatabaseImportBrowser(page,{
   document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1'},node:{node_id:'import'},
   expected_connection:expected,postgres:true,mode:'table',table:example.table,origin:'http://database.test',
   build:'7.4.2',deadline:Date.now()+2500,
  },async()=>({verified:true,surface:'wizard'}));
  const audit=await page.evaluate(()=>window.audit);
  if(example.error){
   assert.equal(result.verified,false);assert.match(result.error,example.error);
   assert.deepEqual(audit.selects,[]);assert.equal(audit.next,0);
   if(example.prompt){
    assert.equal(result.cleanup_complete,true);assert.equal(audit.cancels,1);
    assert.equal(audit.ok,Number(example.prompt==='with acknowledgement'));
    assert.equal(await page.locator('.x-window:visible').count(),0);
   }
  }else{
   assert.equal(result.verified,true,JSON.stringify(result));assert.equal(result.configuration.table,example.selected);
   assert.deepEqual(audit.selects,[example.selected]);assert.equal(audit.next,1);
  }
 });
});
