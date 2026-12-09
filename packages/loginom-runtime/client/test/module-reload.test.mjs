import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loginBrowser } from '../../src/connection-check.mjs';
import { productBrowserExecutable } from './support/chromium-fixture.mjs';

// Chromium may abort every in-flight load right after launch (net::ERR_CERT_VERIFIER_CHANGED on macOS).
// Loginom never re-requests a failed module, so its login form never appears without a reload.
const browserPath=process.env.LOGINOM_DOCK_TEST_BROWSER;
const form=`document.body.insertAdjacentHTML('beforeend', \`
<div data-tid="LoginForm;Login;edtUsername"><input></div>
<div data-tid="LoginForm;Login;edtPassword"><input type="password"></div>
<button data-tid="LoginForm;Login;btnLogin" onclick="document.querySelector('#avatar').hidden=false">Login</button>
<button id="avatar" data-tid="MF;cntMain;tlbMainToolbar;btnAvatar" hidden>User</button>\`);
window.bg={app:{Application:{FInstance:{FMainForm:{FMapTree:{FServerConnection:{UserName:'worker'}}}}}}};`;
for(const mode of ['once','twice'])
test('production login reloads once after a failed Loginom module: '+mode,{skip:!browserPath,timeout:30000},async()=>{
  const profile=await mkdtemp(join(tmpdir(),'module-reload-'));
  const contexts=[];
  let documents=0,authenticated;
  try {
    const executable=await productBrowserExecutable(browserPath,profile);
    const started=Date.now(),deadline=started+20000;
    const result=loginBrowser({browserPath:executable,profile,headless:true,keepOpen:true,
      candidate:{url:'http://module.invalid/app/',username:'worker',password:'fixture-password'},deadline,
      onContextCreated:async context=>{
        contexts.push(context);
        await context.route('**/*',async route=>{
          const path=new URL(route.request().url()).pathname;
          if(path.endsWith('.css'))return route.fulfill({contentType:'text/css',body:'.theme-probe { color: red; }'});
          if(path.endsWith('.js'))return mode==='twice'||documents===1?route.abort('failed')
            :route.fulfill({contentType:'text/javascript',body:form});
          documents++;
          return route.fulfill({contentType:'text/html',body:`<!doctype html>
<link rel="stylesheet" href="/app/packages/deductor-theme/build/resources/deductor-theme-all-debug.css">
<body><script src="/app/bg/login-form.js"></script></body>`});
        });
      },
    });
    if(mode==='twice')await assert.rejects(result,{message:'LOGINOM_LOGIN_UNAVAILABLE'});
    else {authenticated=await result;assert.equal(authenticated.authenticated,true);}
    assert.ok(Date.now()<started+10000,'a failed module must not wait for the whole login deadline');
    assert.equal(documents,2);
    assert.equal(contexts.length,1);
    const events=(await readFile(join(profile,'execution-events.jsonl'),'utf8').catch(()=>'')).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
    assert.deepEqual(events.filter(event=>event.reason==='login_module_load_failed').length,1);
  }finally{
    await authenticated?.context?.close();
    for(const context of contexts)await context.close().catch(()=>{});
    await rm(profile,{recursive:true,force:true});
  }
});
