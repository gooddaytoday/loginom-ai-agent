import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {runInThisContext} from 'node:vm';
import {chromium} from 'playwright-core';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {readNativeExportFile} from '../lib/text-export-output.mjs';
import {chromiumSandbox} from './support/chromium-fixture.mjs';

const origin='https://loginom.invalid';
const tabBar='MF;cntMain;cntWorkspace;Workspace;t.br';
const crumb='MF;TF-1;cnrNaviMode;b.s_Сценарий';
const workflow={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:tabBar+';tb-1',navigation_path:[{tid:crumb,label:'Сценарий'}]};
const node={document_id:'doc',workflow_id:'wf',node_id:'export'};
const destination='/user/result.csv';
const storageDirectories={packages:'/user',inputs:'/user',exports:'/user'};
const payload='id,name\n1,Alice\n2,Caroline\n';
const expectedHash=createHash('sha256').update(payload).digest('hex');

const markup=`
 <style>
  body { margin: 0 }
  [hidden] { display: none !important }
  #clip { position: absolute; left: 331px; right: 0; top: 74px; height: 24px; overflow-x: hidden }
  .toolbar { position: relative; width: 903px; height: 22px }
  #refresh { position: absolute; left: 881px; width: 22px; height: 22px; padding: 0 }
 </style>
 <div data-tid="MF;cntMain;tlbMainToolbar">
  <button data-tid="MF;cntMain;tlbMainToolbar;btnAvatar">Account</button>
  <button id="open" data-tid="MF;cntMain;tlbMainToolbar;btnFilestorage">Файлы</button>
 </div>
 <div data-tid="${tabBar}">
  <button id="graph-tab" data-tid="${workflow.tab_tid}" class="x-tab-active">Сценарий</button>
  <button id="files-tab" data-tid="${tabBar};tb-2">Файлы 1</button>
  <button id="root-tab" data-tid="${tabBar};tb-3">Файлы 2</button>
 </div>
 <section id="graph">
  <span data-tid="${crumb}">Сценарий</span>
  <div id="diagram" data-tid="MF;TF-1;ModelForm;cmpDiagram">
   <div id="node" data-tid="MF;TF-1;ModelForm;Graph;Vertex">Export</div>
  </div>
 </section>
 <section id="files" hidden>
  <div data-tid="MF;TF-2;NavigationBar;NavigationPanel">
   <button id="files-root" data-tid="MF;TF-2;cnrNaviMode;b.s_Сервер>Файлы"><span class="x-btn-inner-default-toolbar-small">Файлы</span></button>
   <button data-tid="MF;TF-2;cnrNaviMode;b.s_Сервер>Файлы>user"><span class="x-btn-inner-default-toolbar-small">user</span></button>
  </div>
  <div id="clip"><div class="toolbar">
   <button id="refresh" data-tid="MF;TF-2;FileStorageForm;btnRefresh" aria-label="Обновить">↻</button>
  </div></div>
  <div id="grid" data-tid="MF;TF-2;FileStorageForm;pnlFileStorage" style="position:absolute;top:110px;width:300px">
   <div id="rows" data-tid="MF;TF-2;FileStorageForm;pnlFileStorage;tbl" style="min-height:40px"></div>
  </div>
 </section>
 <section id="files-home" hidden><div data-tid="MF;TF-3;NavigationBar;NavigationPanel">Файлы</div></section>`;

async function setupPage(page,name,innerScroll) {
 await page.route(origin+'/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:markup}));
 await page.goto(origin);
 if(innerScroll)await page.locator('.toolbar').evaluate((toolbar,scrollRoom)=>{
  const inner=document.createElement('div');
  inner.id='inner';
  inner.style.cssText='width:930px;height:24px;overflow-x:hidden';
  toolbar.style.width=(930+scrollRoom)+'px';
  toolbar.before(inner);
  inner.append(toolbar);
 },innerScroll);
 await page.evaluate(({name,payload})=>{
  const byId=id=>document.getElementById(id);
  const counters=globalThis.fixtureCounters={root:0,refresh:0,download:0};
  const grid=byId('grid'),rows=byId('rows'),diagram=byId('diagram'),graphTab=byId('graph-tab');
  const records=[],node={FGuid:'export',FCell:{}};
  class PackageTreeNode {}
  class WorkFlowTreeNode {}
  class ModelForm {}
  const packageNode=new PackageTreeNode(),workflowNode=Object.assign(new WorkFlowTreeNode(),{ParentNode:packageNode});
  const model=Object.assign(new ModelForm(),{FDiagram:{FNodes:{FCollection:[node]},FmxGraph:{
   container:diagram,view:{getState:()=>({shape:{node:byId('node')}})},
  }}});
  globalThis.__loginomDockPreparationV1={id:'doc',document,receipts:new Map([['prep',{
   phase:'verified',workflowId:'wf',tab:graphTab,packageNode,nodeTargetWorkflowNode:workflowNode,
  }]])};
  globalThis.bg={app:{Version:'7.4.2',PackageTreeNode,WorkFlowTreeNode,ModelForm,Application:{FInstance:{FMainForm:{
   Items:{Workspace:{getActiveTab:()=>({Controller:{FController:model,Node:{data:{node:workflowNode}}}})}},
  }}}}};
  const view={el:{dom:rows},getRecord:row=>row.record,getNode:record=>record.row};
  const store={$className:'bg.filedialog.FileStore',isLoading:()=>false,getCount:()=>records.length,getRange:()=>records};
  globalThis.Ext={getCmp:id=>id==='grid'?{el:{dom:grid},getView:()=>view,getStore:()=>store}:null};
  function activate(id) {
   for(const tab of ['graph','files','root'])byId(tab+'-tab').classList.toggle('x-tab-active',tab===id);
   byId('graph').hidden=id!=='graph';
   byId('files').hidden=id!=='files';
   byId('files-home').hidden=id!=='root';
  }
  graphTab.onclick=()=>activate('graph');
  byId('open').onclick=()=>activate('files');
  // In the archived narrow run the Files breadcrumb changed the active tab
  // and its old Files grid disappeared without a replacement in the new tab.
  byId('files-root').onclick=()=>{counters.root++;activate('root');};
  byId('refresh').onclick=()=>{
   counters.refresh++;
   const inner=byId('inner');
   if(inner)globalThis.fixtureScrollAtRefresh={inner:inner.scrollLeft,outer:byId('clip').scrollLeft};
   const row=document.createElement('div'),cell=document.createElement('div');
   row.className='x-grid-item';
   cell.dataset.tid='MF;TF-2;FileStorageForm;colName_result.csv';
   cell.textContent='result.csv';
   row.record={row,isModel:true,data:{Type:0,FileName:'result.csv',FilePath:'/user/result.csv',id:'/user/result.csv',Size:new Blob([payload]).size}};
   records.push(row.record);
   row.append(cell);
   rows.append(row);
   cell.ondblclick=()=>{
    counters.download++;
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([payload],{type:'text/csv'}));
    link.download=name;
    link.click();
   };
  };
 },{name,payload});
}

for(const variant of ['narrow','wide','foreign-name','nested-15','nested-230','tab-replaced','same-tab-epoch'])test('first export read '+variant,{
 skip:!process.env.LOGINOM_DOCK_TEST_BROWSER,timeout:45000,
},async t=>{
 const directory=await mkdtemp(join(tmpdir(),'export-narrow-'));
 const artifactStore=await createArtifactStore({directory,sessionId:'session',storageDirectories});
 let browser;
 t.after(async()=>{await browser?.close();await rm(directory,{force:true,recursive:true});});
 browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,
  chromiumSandbox,downloadsPath:directory});
 const viewport=variant==='wide'?{width:1280,height:800}:{width:1024,height:633};
 const page=await browser.newPage({viewport,acceptDownloads:true});
 const wrongName=variant==='foreign-name';
 const innerScroll={'nested-15':15,'nested-230':230}[variant];
 const replaceTab=variant==='tab-replaced';
 await setupPage(page,wrongName?'another.csv':'result.csv',innerScroll);
 const execution={verified:true,owner_verified:true,status:'completed',execution_id:'exec'};
 const ctx={document_id:'doc',node,workflow_ref:workflow,execution,deadline:Date.now()+40000};
 const events=[];
 let injected=false;
 const options={execute:code=>runInThisContext('('+code+')')(page),artifactStore,operation:{id:'export'},
  targetOrigin:origin,targetBuild:'7.4.2',storageDirectories,receiptOptions:()=>({}),
  onRecord:async event=>{
   events.push(event);
   if(!injected&&(replaceTab||variant==='same-tab-epoch')&&event.phase==='export_file_step_prepared'){
    injected=await page.evaluate(({ref,replaceTab})=>{
     const state=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
     if(state?.ids.get(document.getElementById('refresh'))!==ref)return false;
     const tab=document.getElementById('files-tab');
     if(replaceTab)tab.replaceWith(tab.cloneNode(true));
     else tab.classList.add('fixture-tab-repaint');
     return true;
    },{ref:event.action.ref,replaceTab});
   }
   return event;
  }};
 const config={destination,configured:{destination_check:{verified:true,destination,existed:false}}};
 let result,failure;
 try {result=await readNativeExportFile(options,ctx,config,execution);} catch(error) {failure=error;}
 const counters=await page.evaluate(()=>globalThis.fixtureCounters);
 const before=events.find(e=>e.phase==='export_file_refresh_geometry')?.geometry;
 const download=events.find(e=>e.phase==='export_file_download_completed')?.outcome;
 const last=events.find(e=>e.phase==='export_file_observation_unsettled')?.observed;
 t.diagnostic(JSON.stringify({viewport,counters,refreshBox:before?.ancestors[0]?.box,scroll:before?.scroll,
  failure:failure?.message,storage:last?.storage?.reason,lastTab:last?.workflow?.tab_tid,
  download:download?.error?.code,bytes:result?.bytes,sha256:result?.sha256}));
 if(innerScroll){
  const positions=await page.evaluate(()=>globalThis.fixtureScrollAtRefresh);
  assert.deepEqual(positions,{inner:0,outer:210});
 }
 if(replaceTab||variant==='same-tab-epoch'){
  assert.equal(injected,true);
  assert.ok(events.some(e=>e.phase==='export_file_step_completed'&&e.outcome.error?.code==='UI_EPOCH_CHANGED'));
 }
 if(replaceTab){
  assert.ok(failure);
  assert.deepEqual(counters,{root:0,refresh:0,download:0});
  assert.equal(events.some(e=>e.phase==='export_file_download_prepared'),false);
 }else if(wrongName){
  assert.ok(failure);
  assert.equal(download?.error?.code,'DOWNLOAD_FILENAME_MISMATCH');
  assert.equal(events.some(e=>e.phase==='export_file_bytes_verified'),false);
  assert.deepEqual((await readdir(directory)).filter(name=>name.startsWith('output-')),[]);
 }else{
  assert.ifError(failure);
  assert.deepEqual({destination:result.destination,execution_id:result.execution_id,bytes:result.bytes,sha256:result.sha256},
   {destination,execution_id:'exec',bytes:Buffer.byteLength(payload),sha256:expectedHash});
  const retained=await artifactStore.resolveOutput(result.artifact_id);
  assert.equal(retained.buffer.toString(),payload);
 }
 assert.equal(await page.locator('#graph-tab').evaluate(e=>e.classList.contains('x-tab-active')),true);
 if(!replaceTab)assert.deepEqual(counters,{root:0,refresh:1,download:1});
});
