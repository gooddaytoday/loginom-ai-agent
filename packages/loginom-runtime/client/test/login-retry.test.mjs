import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loginBrowser } from '../../src/connection-check.mjs';
import { productBrowserExecutable } from './support/chromium-fixture.mjs';
import { createProtectedOperation } from '../../src/protected-operation.mjs';

const browserPath=process.env.LOGINOM_DOCK_TEST_BROWSER;
const html=identity=>`<div data-tid="MF;cntMain;tlbMainToolbar;btnAvatar">User</div>
<script>window.bg={app:{Application:{FInstance:{FMainForm:{FMapTree:{FServerConnection:{UserName:${JSON.stringify(identity)}}}}}}}};</script>`;

test('only the authenticated conversation page warns while a protected operation runs',
  {skip:!browserPath,timeout:30000},async()=>{
  const profile=await mkdtemp(join(tmpdir(),'login-busy-'));
  const url='http://login-busy.invalid/app/';
  let context;
  try {
    const executable=await productBrowserExecutable(browserPath,profile);
    const {page,context:browser}=await loginBrowser({browserPath:executable,profile,headless:true,keepOpen:true,
      candidate:{url,username:'worker',password:''},
      onContextCreated:async value=>{
        await value.route('**/*',route=>route.fulfill({contentType:'text/html',body:html('worker')}));
      }});
    context=browser;
    const other=await context.newPage();
    await other.goto(url);
    await other.bringToFront();
    const tracker=createProtectedOperation(page,new URL(url).origin);
    const layer='[id^="loginom-agent-busy-"]';
    const end=await tracker.begin('pending-operation');
    await page.locator(layer).waitFor({state:'attached',timeout:5000});
    assert.equal(await other.locator(layer).count(),0);
    await page.reload();
    await page.locator(layer).waitFor({state:'attached',timeout:5000});
    end();
    await page.locator(layer).waitFor({state:'detached',timeout:5000});
    await page.reload();
    assert.equal(await page.locator(layer).count(),0);
  } finally {
    await context?.close();
    await rm(profile,{recursive:true,force:true});
  }
});

for(const keepOpen of [false,true])
for(const mode of ['normal','success','form','retry-deadline','twice','mismatch','rejected','cancel','deadline','cleanup','journal'])
test('production browser login retry: '+mode+', keepOpen='+keepOpen,{skip:!browserPath,timeout:30000},async()=>{
  const profile=await mkdtemp(join(tmpdir(),'login-retry-'));
  const contexts=[],events=[],requests=[];
  const controller=new AbortController();
  let authenticated;
  try {
    const started=Date.now();
    const executable=await productBrowserExecutable(browserPath,profile);
    const promise=loginBrowser({browserPath:executable,profile,headless:true,keepOpen,
      candidate:{url:'http://login-retry.invalid/app/',username:'worker',password:'wrong-password',apiKey:'private-key'},
      signal:controller.signal,deadline:Date.now()+10000,
      onRetry:mode==='journal'?undefined:async event=>{
        assert.ok(contexts[0].pages().length===0,'first browser must be closed before retry');
        events.push(event);
        if(mode==='cancel')controller.abort(Error('cancelled'));
      },
      onContextCreated:async context=>{
        assert.ok(contexts.every(previous=>previous.pages().length===0),'contexts must never overlap');
        contexts.push(context);
        if(mode==='cleanup'){
          const close=context.close.bind(context);
          context.close=async()=>{await close();throw Error('cleanup failed');};
        }
        await context.route('**/*',async route=>{
          requests.push(contexts.length);
          if(mode==='retry-deadline')await new Promise(resolve=>setTimeout(resolve,contexts.length===1?4000:11000));
          if(mode==='form'&&contexts.length===1){
            context.pages()[0].once('domcontentloaded',()=>setTimeout(()=>context.pages()[0]?.close().catch(()=>{}),50));
            return route.fulfill({contentType:'text/html',body:'<div>Loading</div>'});
          }
          if(mode==='deadline')await new Promise(resolve=>setTimeout(resolve,10500));
          if(['mismatch','rejected'].includes(mode)){
            await route.fulfill({contentType:'text/html',body:mode==='mismatch'?html('foreign'):
              '<div data-tid="LoginForm;Login;edtUsername"><input></div><div id="password" data-tid="LoginForm;Login;edtPassword"><input></div><button data-tid="LoginForm;Login;btnLogin">Login</button><script>window.Ext={getCmp:id=>id==="password"?{isVisible:()=>true,getActiveErrors:()=>["Invalid credentials"]}:undefined};</script>'});
          }else if((contexts.length===1&&mode!=='normal')||mode==='twice')await route.abort('connectionrefused');
          else await route.fulfill({contentType:'text/html',body:html('worker')});
        });
      },
    });
    if(['normal','success','form','journal'].includes(mode)){
      authenticated=await promise;
      assert.equal(authenticated.authenticated,true);
    }else await assert.rejects(promise,{
      message:{'retry-deadline':'LOGINOM_LOGIN_UNAVAILABLE',twice:'LOGINOM_LOGIN_UNAVAILABLE',mismatch:'LOGINOM_ACCOUNT_MISMATCH',
        rejected:'LOGINOM_LOGIN_REJECTED',cancel:'cancelled',deadline:'LOGINOM_LOGIN_UNAVAILABLE',
        cleanup:'LOGINOM_RUNTIME_CLEANUP_FAILED'}[mode],
    });
    if(mode==='journal')events.push(JSON.parse((await readFile(join(profile,'execution-events.jsonl'),'utf8')).trim()));
    const retried=['success','form','retry-deadline','twice','cancel','journal'].includes(mode);
    assert.equal(contexts.length,['success','form','retry-deadline','twice','journal'].includes(mode)?2:1);
    assert.equal(events.length,retried?1:0);
    if(retried){
      assert.equal(events[0].phase,'login_retry');
      assert.equal(events[0].reason,'LOGINOM_LOGIN_UNAVAILABLE');
      assert.equal(events[0].login.phase,mode==='form'?'form':'goto');
      assert.ok(!JSON.stringify(events).includes('private-key'));
    }
    assert.equal(new Set(requests).size,contexts.length);
    if(['deadline','retry-deadline'].includes(mode))assert.ok(Date.now()-started<12000,'original deadline must bound both attempts');
  }finally{
    await authenticated?.context?.close();
    for(const context of contexts)await context.close().catch(()=>{});
    await rm(profile,{recursive:true,force:true});
  }
});
