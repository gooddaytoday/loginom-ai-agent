import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {runInThisContext} from 'node:vm';
import {chromium} from 'playwright-core';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {chromiumSandbox} from './support/chromium-fixture.mjs';

const origin='https://loginom.invalid';
const build='7.4.2';
const prefix='MF;TF-2';
const tabs='MF;cntMain;cntWorkspace;Workspace;t.br';
const toolbar='MF;cntMain;tlbMainToolbar';
const folder='analyst-with-a-very-long-personal-folder-name-0123456';
const name='input.csv';
const csv='id,name\n1,Alice\n';
const sha256=createHash('sha256').update(csv).digest('hex');
const markup=`
 <style>
  #nav {width:min(452px, 100%)}
  @media (max-width: 648px) { #personal-folder {display:none} }
 </style>
 <div data-tid="${toolbar}">
  <button data-tid="${toolbar};btnAvatar">Account</button>
  <button id="open" data-tid="${toolbar};btnFilestorage">Файлы</button>
 </div>
 <div data-tid="${tabs}">
  <button id="home" data-tid="${tabs};tb-1" class="x-tab-active">Главная</button>
  <button id="files" data-tid="${tabs};tb-2" hidden>Файлы</button>
 </div>
 <div id="nav" data-tid="${prefix};NavigationBar;NavigationPanel" hidden>
  <button data-tid="${prefix};cnrNaviMode;b.s_Сервер>Файлы"><span class="x-btn-inner-default-toolbar-small">Файлы</span></button>
  <button id="personal-folder" data-tid="${prefix};cnrNaviMode;b.s_Сервер>Файлы>${folder}"><span class="x-btn-inner-default-toolbar-small">${folder}</span></button>
 </div>
 <div id="form" data-tid="${prefix};FileStorageForm" hidden>
  <div data-tid="${prefix};FileStorageForm;tbrActions">
   <button id="refresh" data-tid="${prefix};FileStorageForm;btnRefresh">Обновить</button>
   <input id="upload" type="file" hidden>
  </div>
  <div id="grid" data-tid="${prefix};FileStorageForm;pnlFileStorage">
   <div id="rows" data-tid="${prefix};FileStorageForm;pnlFileStorage;tbl" style="height:100px"></div>
  </div>
 </div>`;

for(const [width,mountAt] of [[1280,16000],[648,16000],[648,32000]])test(`CSV delivery at ${width} px with Files mounting at ${mountAt} ms`, {
 skip:!process.env.LOGINOM_DOCK_TEST_BROWSER,timeout:30000,
},async t=>{
 const directory=await mkdtemp(join(tmpdir(),'delivery-navigation-'));
 let browser;
 t.after(async()=>{await browser?.close();await rm(directory,{force:true,recursive:true});});
 const sourcePath=join(directory,name),destination='/'+folder+'/'+name;
 await writeFile(sourcePath,csv);
 const artifactStore=await createArtifactStore({directory:join(directory,'store')});
 const artifact=await artifactStore.admit({sourcePath,name,bytes:Buffer.byteLength(csv),sha256,
  upload:{directory:'/'+folder,overwrite:'replace'}});
 browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,
  chromiumSandbox,downloadsPath:directory});
 const page=await browser.newPage({acceptDownloads:true,viewport:{width,height:800}});
 await page.route(origin+'/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:markup}));
 await page.goto(origin);
 await page.evaluate(({build,prefix,destination,name,folder})=>{
  const byId=id=>document.getElementById(id);
  const upload=byId('upload'),grid=byId('grid'),rows=byId('rows'),records=[];
  const transfers=globalThis.fixtureTransfers={opens:0,uploads:0,downloads:0,bytes:null};
  class FileSenderManager {
   CurrentDirectory='/'+folder+'/';
   FActiveLoadersCount=0;
   FCurrentUploadFilePaths={};
  }
  class FileStorageForm {
   FFileInput=upload;
   FFileSenderManager=new FileSenderManager();
  }
  const card={Controller:{FController:new FileStorageForm(),Node:{data:{node:{}}}}};
  const workspace={getActiveTab:()=>transfers.opens?card:null};
  globalThis.bg={app:{Version:build,Application:{FInstance:{FMainForm:{Items:{Workspace:workspace}}}}}};
  const store={$className:'bg.filedialog.FileStore',loadCount:1,isLoading:()=>false,getCount:()=>records.length,
   getTotalCount:()=>records.length,getRange:()=>records,getData:()=>({items:records})};
  const view={el:{dom:rows},getStore:()=>store,getRecord:row=>row.record,getNode:record=>record.row};
  const component={el:{dom:grid},getView:()=>view,getStore:()=>store};
  globalThis.Ext={getCmp:id=>id==='grid'?component:id==='rows'?view:null};
  byId('open').onclick=()=>{
   transfers.opens++;byId('home').classList.remove('x-tab-active');
   byId('files').hidden=false;byId('files').classList.add('x-tab-active');byId('nav').hidden=false;
  };
  byId('refresh').onclick=()=>{store.loadCount++;};
  upload.onchange=async()=>{
   const file=upload.files[0];
   transfers.uploads++;
   transfers.bytes=await file.text();
   const row=document.createElement('table'),cell=row.insertRow().insertCell();
   row.className='x-grid-item';cell.textContent=name;cell.dataset.tid=prefix+';FileStorageForm;colName_'+name;
   row.record={row,isModel:true,data:{Type:0,FileName:name,FilePath:destination,id:destination,Size:file.size}};
   records.push(row.record);rows.append(row);store.loadCount++;upload.value='';
   cell.ondblclick=()=>{
    transfers.downloads++;
    const link=document.createElement('a');link.href=URL.createObjectURL(file);link.download=name;link.click();
   };
  };
 },{build,prefix,destination,name,folder});
 const start=Date.now();
 let elapsed=0,filesMounted=false,verification;
 const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},allowCandidate:true,
  targetOrigin:origin,targetBuild:build,artifactStore,now:()=>start+elapsed,
  execute:code=>runInThisContext('('+code+')')(page),
  onRecord:async event=>{
   if(event.outcome?.action_key==='artifact.download')verification=event.outcome.error;
   if(event.phase==='observation_completed'&&event.outcome.output.workflow_ref?.prefix===prefix&&!filesMounted){
    // Advance the readiness clock between actual browser observations.
    elapsed+=4000;
    if(elapsed===mountAt){
     await page.locator('#form').evaluate(form=>{form.hidden=false;});
     filesMounted=true;
    }
   }
   return event;
  }});
 const result=await runtime.deliverArtifact({operation_id:'slow-files',artifact_id:artifact.artifact_id,
  upload_grant_id:artifact.upload.grant_id,budget_ms:120000});
 const transfers=await page.evaluate(()=>globalThis.fixtureTransfers);
 if(mountAt===32000){
  assert.equal(result.outcome.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.outcome.upload_submitted_or_unknown,false);
  assert.deepEqual(transfers,{opens:1,uploads:0,downloads:0,bytes:null});
  return;
 }
 assert.equal(await page.locator('#personal-folder').isVisible(),width>648);
 assert.equal(result.outcome.status,'SUCCEEDED',JSON.stringify({result,verification}));
 assert.equal(result.outcome.destination,destination);
 assert.equal(result.outcome.upload_completion_verified,true);
 assert.equal(result.outcome.sha256,sha256);
 assert.deepEqual(transfers,{opens:1,uploads:1,downloads:1,bytes:csv});
});
