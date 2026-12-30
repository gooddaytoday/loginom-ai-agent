import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {watch} from 'node:fs';
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {createConnection} from '@playwright/mcp';
import {createSession} from '../lib/session.mjs';
import {prepareBrowserProfile} from '../lib/browser-launch.mjs';
import {loginBrowser} from '../../src/connection-check.mjs';
import {browserProcessEnvironment} from '../lib/bridge.mjs';
import {browserServerDownloadProgress} from '../lib/executor.mjs';
import {chromium} from 'playwright-core';
import {chromiumSandbox, productBrowserExecutable} from './support/chromium-fixture.mjs';

const browserPath = process.env.LOGINOM_DOCK_TEST_BROWSER;

test('Chromium progress tracks only the owned page transfer before saveAs completes',{
 skip:!browserPath,timeout:30000,
},async t=>{
 const directory=await mkdtemp(join(tmpdir(),'server-byte-progress-'));
 const responses=[];
 const http=createServer((request,response)=>{
  if(request.url==='/file'){
   response.writeHead(200,{'Content-Disposition':'attachment; filename="source.csv"','Content-Length':1048576});
   response.write(Buffer.alloc(524288,'a'));responses.push(response);return;
  }
  response.end('<a href="/file">download</a>');
 });
 await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve));
 const origin=`http://127.0.0.1:${http.address().port}`;
 let browser;
 t.after(async()=>{
  try{await browser?.close();}
  finally{http.closeAllConnections();await new Promise(resolve=>http.close(resolve));await rm(directory,{recursive:true,force:true});}
 });
 browser=await chromium.launch({executablePath:browserPath,headless:true,
  chromiumSandbox,downloadsPath:directory});
 const context=await browser.newContext({acceptDownloads:true}),page=await context.newPage(),foreign=await context.newPage();
 await page.goto(origin);await foreign.goto(origin);
 await page.evaluate(()=>{
  const manager={FDownloadViewController:{FFileLoaders:[]}};
  globalThis.bg={app:{Application:{FInstance:{FMainForm:{
   FMapTree:{FServerConnection:{UserName:'worker'}},
   Items:{Workspace:{getActiveTab:()=>({Controller:{FController:globalThis.testController}})}}
  }}}}};
  globalThis.testController={FFileSenderManager:manager};
 });
 const progress=await browserServerDownloadProgress(page,{artifact:{name:'source.csv'},expected_origin:origin,
  server_source_binding:{bytes:1048576,account:'worker',directory:'/worker',destination:'/worker/source.csv'},browser_downloads_path:directory});
 const other=foreign.waitForEvent('download');await foreign.locator('a').click();
 const otherDownload=await other;responses[0].end(Buffer.alloc(524288,'b'));await otherDownload.path();
 assert.equal(progress.guid,null);assert.equal(progress.bytes,0);
 // LAB-457: real Loginom receives native WebSocket Blob chunks before a
 // browser Download exists. A foreign path must never renew its allowance.
 await page.evaluate(()=>testController.FFileSenderManager.FDownloadViewController.FFileLoaders.push({
  FFullFileName:'/worker/foreign.csv',FFileName:'foreign.csv',FFileDirectory:'/worker/',
  FFileSize:1048576,FFileBlobs:[new Blob([new Uint8Array(1048576)])]
 }));
 await progress.sample();assert.equal(progress.bytes,0);
 await page.evaluate(()=>testController.FFileSenderManager.FDownloadViewController.FFileLoaders.push({
  FFullFileName:'/worker/source.csv',FFileName:'source.csv',FFileDirectory:'/worker/',
  FFileSize:1048576,FFileBlobs:[new Blob([new Uint8Array(524288)])]
 }));
 await progress.sample();assert.equal(progress.bytes,524288);assert.equal(progress.guid,null);
 await progress.sample();assert.equal(progress.bytes,524288);
 const event=page.waitForEvent('download');await page.locator('a').click();const download=await event;
 const copy=download.saveAs(join(directory,'copy.csv'));
 const until=Date.now()+10000;
 while(progress.bytes===0&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,50));
 assert.ok(progress.bytes>0&&progress.bytes<1048576,JSON.stringify(progress));
 assert.equal(progress.failed,false);assert.equal(progress.url,download.url());
 responses[1].end(Buffer.alloc(524288,'b'));await copy;
 assert.equal(progress.bytes,1048576);assert.equal((await readFile(join(directory,'copy.csv'))).length,1048576);
 await page.evaluate(()=>{
  const loaders=testController.FFileSenderManager.FDownloadViewController.FFileLoaders;
  loaders[1]={...loaders[1]};
 });
 await progress.sample();assert.equal(progress.failed,true);
 await progress.close();
 await progress.close();
 // LAB-559: detaching the progress session revoked ordinary downloads.
 // Use Chromium's next real event and saveAs, including source deletion.
 await download.delete();
 const exported=page.waitForEvent('download');
 await page.locator('a').click();
 const ordinary=await exported;
 responses[2].end(Buffer.alloc(524288,'c'));
 await ordinary.saveAs(join(directory,'ordinary.csv'));
 assert.equal((await readFile(join(directory,'ordinary.csv'))).length,1048576);
 // An already running exact-path receiver cannot be adopted by a new job.
 await assert.rejects(browserServerDownloadProgress(page,{artifact:{name:'source.csv'},expected_origin:origin,
  server_source_binding:{bytes:1048576,account:'worker',directory:'/worker',destination:'/worker/source.csv'},browser_downloads_path:directory}),/already has a native receiver/);
});

// No synthetic download event: a trusted click follows the native Blob link
// selected by the first page script, inside the same Page that MCP owns.
const html = `<!doctype html><html><body>
<div data-tid="MF;cntMain;tlbMainToolbar;btnAvatar">user</div>
<input id="upload" type="file" hidden><input id="chooser" type="file">
<a id="save" download="sales.csv">Download</a>
<script>
window.initialPicker = typeof showSaveFilePicker;
window.bg = {app:{Application:{FInstance:{FMainForm:{FMapTree:{FServerConnection:{UserName:'user'}}}}}}};
window.downloadClicks = 0;
document.querySelector('#save').addEventListener('click', () => window.downloadClicks++);
window.downloadMode = window.initialPicker === 'undefined' ? 'blob' : 'picker';
if (window.downloadMode === 'blob') {
  document.querySelector('#save').href = URL.createObjectURL(new Blob(['group;qty\\nA;1\\n']));
} else {
  document.querySelector('#save').onclick = async event => {
    event.preventDefault();
    await showSaveFilePicker({suggestedName:'sales.csv'});
  };
}
</script></body></html>`;

for (const owner of ['mcp', 'managed']) {
  test(`${owner} browser selects downloads before the first page script and retains uploads`, {
    skip: !browserPath && 'Set LOGINOM_DOCK_TEST_BROWSER to pinned Chromium',
    timeout: 90000,
  }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'dock-browser-downloads-'));
    const http = createServer((request, response) => {
      response.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
      response.end(html);
    });
    await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${http.address().port}/app/`;
    const client = new Client({name:'download-regression', version:'1'});
    const handles = {};
    try {
      const headless = process.env.LOGINOM_DOCK_TEST_HEADED !== '1';
      const executable = await productBrowserExecutable(browserPath, directory);
      const session = await createSession({stateDir: directory, mode:'executor-replay', agent:'codex', adapterRevision:'test', loginomUrl:url}, {
        headless, managed:{directory:join(directory,'session'), browserPath:executable, browserRoot:dirname(browserPath)},
      });
      const config = JSON.parse(await readFile(session.browserConfig, 'utf8'));
      assert.equal(config.browser.launchOptions.downloadsPath,join(session.directory,'d'));
      await writeFile(join(session.metadata.artifacts, 'input.csv'), 'value\n42\n');
      if (owner === 'managed') {
        const authenticated = await loginBrowser({browserPath:executable, profile:join(directory,'authenticated'),
          candidate:{url, username:'user', password:''}, headless, keepOpen:true,
          downloadsPath:config.browser.launchOptions.downloadsPath});
        handles.context = authenticated.context;
        // This assertion intentionally precedes MCP: its init script cannot fix
        // a capability decision already made by an authenticated application.
        assert.equal(await handles.context.pages()[0].evaluate(() => window.initialPicker), 'undefined');
        assert.equal(await handles.context.pages()[0].evaluate(() => window.downloadMode), 'blob');
      }
      if (owner === 'managed') {
        handles.server = await createConnection(config, async () => handles.context);
        const [local, remote] = InMemoryTransport.createLinkedPair();
        await handles.server.connect(remote);
        await client.connect(local);
      } else {
        await prepareBrowserProfile(config.browser.userDataDir, config.browser.launchOptions.downloadsPath);
        // Match the product's MCP-owned CLI path. The upstream in-process API
        // does not own browser disposal; managed callers close their context.
        handles.transport = new StdioClientTransport({command:process.execPath,
          args:[session.browserCli, '--config', session.browserConfig],
          env:browserProcessEnvironment(session.browserRoot,{profile:config.browser.userDataDir}), cwd:session.directory, stderr:'pipe'});
        handles.transport.stderr?.on('data', () => {});
        handles.transport.onclose = () => { handles.transportClosed = true; };
        await client.connect(handles.transport);
      }
      handles.connected = true;
      const code = async source => {
        const reply = await client.callTool({name:'browser_run_code_unsafe', arguments:{code:source}}, undefined, {timeout:30000});
        const text = reply.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
        assert.equal(reply.isError ?? false, false, text);
        const result = text.match(/### Result\n([\s\S]*?)(?:\n###|$)/);
        assert.ok(result, text);
        return JSON.parse(result[1]);
      };
      assert.deepEqual(await code(`async page => {
        ${owner === 'mcp' ? `await page.goto(${JSON.stringify(url)});` : ''}
        return await page.evaluate(() => ({picker:window.initialPicker, mode:window.downloadMode}));
      }`), {picker:'undefined', mode:'blob'});
      const geometry=await code('async page => ({viewport:page.viewportSize(),dpr:await page.evaluate(()=>devicePixelRatio)})');
      assert.equal(geometry.dpr,1,'agent browser normalizes OS scale at default page zoom');
      assert.deepEqual(geometry.viewport,headless?{width:1280,height:800}:null);
      const browserWrites=new Set();
      if(process.platform==='linux')handles.downloadWatcher=watch(config.browser.launchOptions.downloadsPath, (_event, name)=>browserWrites.add(name));
      const downloaded = await code(`async page => {
        const started = Date.now();
        const events = [];
        const mark = phase => events.push({phase, ms:Date.now()-started});
        const onPageError = error => events.push({phase:'pageerror', ms:Date.now()-started, message:error.message.slice(0,500)});
        const onCrash = () => mark('crash');
        page.on('pageerror', onPageError);
        page.on('crash', onCrash);
        // Register before the action; retain the cold Chromium budget.
        const event = page.waitForEvent('download', {timeout:20000});
        event.then(() => mark('download'), () => mark('download_failed'));
        try {
          mark('click_start');
          const [file] = await Promise.all([event, page.locator('#save').click({timeout:20000})]);
          mark('click_done');
          const download_ms = Date.now() - started;
          await file.saveAs(${JSON.stringify(join(session.metadata.artifacts, 'sales.csv'))});
          await page.locator('#upload').setInputFiles(${JSON.stringify(join(session.metadata.artifacts, 'input.csv'))});
          return {download_ms, clicks:await page.evaluate(() => window.downloadClicks), url:file.url(),
            name:file.suggestedFilename(), failure:await file.failure(), listeners:page.listenerCount('filechooser'),
            uploaded:await page.locator('#upload').evaluate(async input => await input.files[0].text())};
        } catch (error) {
          const state = await page.locator('#save').evaluate(link => ({picker:window.initialPicker,
            mode:window.downloadMode, clicks:window.downloadClicks, href:link.href,
            ready:document.readyState, visibility:document.visibilityState})).catch(() => ({unavailable:true}));
          throw new Error(String(error) + '\\nDownload diagnostics: ' + JSON.stringify({closed:page.isClosed(), events, fixture:state}), {cause:error});
        } finally {
          page.off('pageerror', onPageError);
          page.off('crash', onCrash);
        }
      }`);
      assert.equal(downloaded.name, 'sales.csv');
      assert.equal(downloaded.clicks, 1, 'one trusted click without replay');
      assert.ok(downloaded.url.startsWith('blob:' + new URL(url).origin + '/'));
      t.diagnostic(`${owner} native Blob download ${downloaded.download_ms.toFixed(1)}ms`);
      assert.equal(downloaded.failure, null);
      assert.ok(downloaded.listeners > 0);
      assert.equal(downloaded.uploaded, 'value\n42\n');
      assert.equal(await readFile(join(session.metadata.artifacts, 'sales.csv'), 'utf8'), 'group;qty\nA;1\n');
      if(process.platform==='linux')
        assert.ok([...browserWrites].some(name=>name?.startsWith('.org.chromium.Chromium.')),
          'Chromium must start the download in the private directory, before the .crdownload rename');
      // The same real Download is also saved by pinned MCP's automatic handler.
      // Exercise a failing destination while a second consumer still succeeds.
      for(const failFirst of [false,true]){
        const first=join(session.directory,failFirst?'occupied':'first.csv');
        const second=join(session.directory,'second.csv');
        if(failFirst)await writeFile(first,'not a directory');
        const copied=await code(`async page=>{
          const pending=page.waitForEvent('download');
          await page.locator('#save').click();
          const download=await pending;
          const copies=await Promise.allSettled([
            download.saveAs(${JSON.stringify(first+(failFirst?'/bad.csv':''))}),
            download.saveAs(${JSON.stringify(second)})
          ]);
          return {copies:copies.map(c=>c.status),failure:await download.failure(),path:await download.path()};
        }`);
        assert.deepEqual(copied.copies,[failFirst?'rejected':'fulfilled','fulfilled']);
        assert.equal(copied.failure,null);
        assert.equal(dirname(copied.path),config.browser.launchOptions.downloadsPath);
        assert.equal(await readFile(second,'utf8'),'group;qty\nA;1\n');
        if(!failFirst)assert.equal(await readFile(first,'utf8'),'group;qty\nA;1\n');
      }
      const navigation = await code(`async page => {
        await page.reload();
        const reloaded = await page.evaluate(() => window.initialPicker);
        const tab = await page.context().newPage();
        try {
          await tab.goto(${JSON.stringify(url)});
          const fresh = await tab.evaluate(() => window.initialPicker);
          await tab.goto(${JSON.stringify(url.replace('127.0.0.1', 'localhost'))});
          return {reloaded, fresh, other:await tab.evaluate(() => window.initialPicker)};
        } finally { await tab.close(); }
      }`);
      assert.deepEqual(navigation, {reloaded:'undefined', fresh:'undefined', other:'function'});
      // Leave the chooser to MCP's public upload tool, preserving its modal lifecycle.
      const opened = await client.callTool({name:'browser_run_code_unsafe', arguments:{code:`async page => {
        await page.locator('#chooser').click();
      }`}});
      assert.equal(opened.isError ?? false, false);
      const uploaded = await client.callTool({name:'browser_file_upload', arguments:{paths:[join(session.metadata.artifacts,'sales.csv')]}});
      assert.equal(uploaded.isError ?? false, false, JSON.stringify(uploaded));
      assert.equal(await code('async page => await page.locator("#chooser").evaluate(async input => await input.files[0].text())'), 'group;qty\nA;1\n');
    } finally {
      handles.downloadWatcher?.close();
      try {
        if (handles.connected) {
          const closed = await client.callTool({name:'browser_close', arguments:{}}, undefined, {timeout:15000});
          assert.equal(closed.isError ?? false, false, JSON.stringify(closed));
        }
      } finally {
        try { await client.close(); }
        finally {
          try { await handles.server?.close(); }
          finally {
            try { await handles.context?.close(); }
            finally {
              await new Promise(resolve => http.close(resolve));
              await rm(directory, {recursive:true, force:true, maxRetries:5});
            }
          }
        }
      }
      if (handles.transport) assert.equal(handles.transportClosed, true, 'MCP child transport must close');
    }
  });
}

test('owned upload dismisses only the observed Loginom toast debugger confirm through pinned MCP', {
 skip:!browserPath,timeout:30000,
},async t=>{
 const {guardUploadDebugDialog}=await import('../lib/artifact-discovery.mjs');
 const directory=await mkdtemp(join(tmpdir(),'upload-dialog-'));
 const http=createServer((request,response)=>response.end(html));
 await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve));
 const url=`http://127.0.0.1:${http.address().port}/app/`,origin=new URL(url).origin;
 const client=new Client({name:'upload-dialog',version:'1'});let context,server;
 try{
  const executable=await productBrowserExecutable(browserPath,directory);
  context=(await loginBrowser({browserPath:executable,profile:join(directory,'browser'),candidate:{url,username:'user',password:''},headless:true,keepOpen:true})).context;
  server=await createConnection({snapshot:{mode:'none'}},async()=>context);
  const [local,remote]=InMemoryTransport.createLinkedPair();await server.connect(remote);await client.connect(local);
  const task={operation_id:'upload-test',expected_origin:origin,expected_build:'7.4.2'};
  const message=`Assert failed: at LoadView.CorrectWindowPosition (${origin}/app/bg/filestorage/LoadView.js:94:23)\n\nBreak into debugger?`;
  await client.callTool({name:'browser_run_code_unsafe',arguments:{code:`async page=>{
   const task=${JSON.stringify(task)},guard=${guardUploadDebugDialog.toString()};
   await guard(page,task,'install');
   const accepted=await page.evaluate(message=>confirm(message),${JSON.stringify(message)});
   page[Symbol.for('upload-test.result')]={accepted,...await guard(page,task,'release')};
  }`}});
  // MCP returns the call above as soon as the confirm opens. Until the guard has
  // dismissed it, MCP refuses other tools for this exact modal; then the result
  // is stored. A fixed 250 ms pause raced both. Wait for that condition (bounded
  // by the test timeout, whose abort also ends this loop); the read never
  // handles the dialog itself.
  let response,text;
  for(;;){
   t.signal.throwIfAborted();
   response=await client.callTool({name:'browser_run_code_unsafe',arguments:{code:`async page=>page[Symbol.for('upload-test.result')]??null`}});
   text=response.content.find(b=>b.type==='text').text;
   const dialogPending=response.isError&&text.includes('does not handle the modal state')&&text.includes(`"confirm" dialog with message "${message}"`);
   if(!dialogPending&&!/^### Result\nnull(?:\n|$)/.test(text))break;
   await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.notEqual(response.isError,true,JSON.stringify(response));
  const match=text.match(/^### Result\n([\s\S]*?)(?:\n### |$)/);assert.ok(match,text);
  const result=JSON.parse(match[1]);
  assert.equal(result.accepted,false);assert.equal(result.dismissed,1);assert.equal(result.failed,false);
 }finally{
  await client.close();await server?.close();await context?.close();
  await new Promise(resolve=>http.close(resolve));await rm(directory,{recursive:true,force:true});
 }
});
