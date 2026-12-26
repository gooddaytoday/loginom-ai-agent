import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import { runInNewContext, createContext, runInContext } from 'node:vm';
import { makeWorkspacePrepareCode, makeWorkspaceBootstrapCode, makeWorkspaceStepCode, parseWorkspacePreparation, prepareSavedWorkspace, prepareWorkspaceSession, requirePreparedWorkspace } from '../lib/workspace.mjs';
import { createPackageStateReader } from '../lib/package-state.mjs';
import {readGraph} from '../lib/node-target-browser.mjs';
import {NODE_TYPES} from '../lib/node-contracts.mjs';
import {prepareTool} from '../lib/skill.mjs';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import { createSerialGate } from '../lib/clipboard.mjs';
import {createExecutionJournal} from '../lib/execution-journal.mjs';
import {createRedactor} from '../lib/redact.mjs';
import { loginomAddress, loginPage } from '../../src/connection-check.mjs';
import { fixture } from './support/artifact-delivery-fixture.mjs';

const build = '7.5.0-alpha+build.49202';

async function bootstrap({ url='https://loginom.test/app', actualBuild=build, tids=[], dialog=false, mask=false, size=0 }={}) {
  let scanned=0, evaluations=0;
  const elements=[...tids.map(tid=>({tid})), ...(dialog?[{dialog:true}]:[]), ...(mask?[{mask:true}]:[]), ...Array.from({length:size},()=>({}))].map(item=>({
    getAttribute(name) { assert.equal(name,'data-tid');return item.tid??null; },
    hasAttribute() { return false; },
    getBoundingClientRect() { return {width:10,height:10}; },
    matches(selector) { return selector.includes('role="dialog"') ? !!item.dialog : !!item.mask; },
    get value() { throw new Error('Credential values must never be read'); },
    get textContent() { throw new Error('Bootstrap must not read arbitrary text'); },
  }));
  const page={url:()=>url, async evaluate(fn,args) {
    evaluations++;
    return runInNewContext(`(${fn.toString()})(args)`,{URL,args,location:{origin:'https://loginom.test'},bg:{app:{Version:actualBuild}},
      Date:{now:()=>0},getComputedStyle:()=>({}),document:{documentElement:{},createTreeWalker:()=>({nextNode:()=>elements[scanned++]??null})}});
  }};
  const result=await runInNewContext(makeWorkspaceBootstrapCode({origin:'https://loginom.test',build}),{page,__end__:()=>{}})(page);
  return {result:JSON.parse(JSON.stringify(result)),evaluations,scanned};
}

test('bootstrap does not inspect another origin or require preparation',async()=>{
  const {result,evaluations}=await bootstrap({url:'about:blank'});
  assert.equal(evaluations,0);assert.equal(result.output.target_state,'not_open');
  assert.equal(result.effect_possible,false);assert.equal(result.output.observation_only,true);
});

test('bootstrap reports login, ready, incompatible build and blockers without reading values',async()=>{
  for (const [options,state] of [
    [{tids:['LoginForm;Login;edtUsername']},'login_required'],
    [{tids:['MF;cntMain;tlbMainToolbar;btnAvatar']},'ready_for_prepare'],
    [{actualBuild:'different'},'incompatible_or_loading'],
    [{dialog:true,mask:true},'blocked'],
  ]) {
    const {result}=await bootstrap(options);assert.equal(result.output.target_state,state);
    assert.equal(result.output.scan.complete,true);assert.equal(result.output.ui,undefined);
  }
});

test('bootstrap stops the DOM walk at its budget and cannot claim readiness',async()=>{
  const {result,scanned}=await bootstrap({tids:['MF;cntMain;tlbMainToolbar;btnAvatar'],size:5000});
  assert.equal(scanned,4000);assert.equal(result.output.scan.complete,false);
  assert.equal(result.output.target_state,'indeterminate');
});
function pageFixture({ authenticated = false, workflow = false, nativeWorkflow = false, actualBuild = build, loseReply = false, refuseMenuOnce = false, blocked = false, entryDelay = 0, busyTicks = 0, fileExists = true, fileRead = null, fileDialog = {}, copyUi = {} } = {}) {
  const events = [], tabs = [], packages = new Map();
  const observers=new Set();
  const surfaceChanged=()=>{for(const observer of observers)queueMicrotask(observer.callback);};
  class SurfaceObserver{
    constructor(callback){this.callback=callback;}
    observe(){observers.add(this);}
    disconnect(){observers.delete(this);}
  }
  let url = 'about:blank', active = null, openedPath = null, pickerOpen = fileDialog.foreign === true, menuOpen=false, hasBlocker=blocked;
  const element = (tid, text = '') => ({tid,textContent:text,innerHTML:'',isConnected:true,
    getAttribute: () => tid,getBoundingClientRect:()=>({width:100,height:100}),
    classList:{contains:()=>false},matches:()=>false});
  const nativeSurface=properties=>{
    const listeners=new Map();
    return {...properties,
      on(event,listener){listeners.set(event,listener);},
      emitHide(){const listener=listeners.get('hide');listeners.delete('hide');listener?.();}};
  };
  const picker=element('OpenDialogForm');picker.id='picker-owner';
  picker.getBoundingClientRect=()=>({x:283,y:-2327,width:730,height:500});
  const nativePicker=nativeSurface({$className:'bg.filedialog.view.OpenDialogForm',el:{dom:picker},hidden:false,
    close(){this.hidden=true;pickerOpen=false;this.emitHide();events.push('close_picker');}});
  const pickerChild=element('picker-child');pickerChild.closest=()=>picker;
  const openButton=element('OpenDialogForm;btnOpen');
  openButton.closest=()=>null;
  openButton.getBoundingClientRect=()=>({x:0,y:100,width:100,height:20});
  picker.contains=e=>e===openButton||e===field;
  openButton.click=()=>{
    events.push('open_package');add(openedPath);nativePicker.hidden=fileDialog.hidden!==false;
    if(nativePicker.hidden)nativePicker.emitHide();
    if(loseReply){loseReply=false;throw new Error('lost response');}
  };
  const field=element('OpenDialogForm;edtFileName');
  const fieldInput=element('picker-input');
  Object.defineProperty(fieldInput,'value',{get:()=>openedPath??'',set(value){
    events.push({fill:value});
    openedPath=copyUi.fill?copyUi.fill(value):value;
  }});
  fieldInput.focus=()=>{context.document.activeElement=fieldInput;};
  fieldInput.dispatchEvent=()=>{};
  fieldInput.blur=()=>{
    context.document.activeElement=null;
    if(copyUi.commitPath)openedPath=copyUi.commitPath(openedPath);
  };
  field.querySelectorAll=()=>[fieldInput];
  const toolbar=element('MF;cntMain;tlbMainToolbar;btnPackagesMenu');
  const menu=element('MF;MainMenuForm');menu.id='packages-menu';
  const menuItem=element('MF;MainMenuForm;btnOpenPackage');
  const controls=[toolbar,menuItem,openButton];
  toolbar.getBoundingClientRect=()=>({x:0,y:20,width:100,height:20});
  menuItem.getBoundingClientRect=()=>({x:0,y:50,width:100,height:20});
  toolbar.closest=menuItem.closest=()=>null;
  toolbar.click=()=>{
    events.push('menu');
    const show=()=>{menuOpen=!menuOpen;if(!menuOpen)nativeMenu.emitHide();surfaceChanged();};
    if(copyUi.deferMenu)copyUi.deferMenu(show);
    else show();
  };
  menuItem.click=()=>{
    menuOpen=false;nativeMenu.emitHide();events.push('menu');
    const show=()=>{pickerOpen=true;nativePicker.hidden=false;surfaceChanged();};
    if(copyUi.deferPicker)copyUi.deferPicker(show);
    else show();
  };
  menu.contains=e=>e===menuItem;
  const nativeMenu=nativeSurface({el:{dom:menu},hide(){menuOpen=false;this.emitHide();events.push('close_menu');}});
  const hitControl=y=>controls.find(control=>{
    const box=control.getBoundingClientRect();
    return y===box.y+box.height/2;
  });
  const add = path => {
    const n=tabs.length+2,prefix='MF;TF-'+n;
    const tab=element('MF;cntMain;cntWorkspace;Workspace;t.br;tb-'+n);
    tab.classList.contains=()=>active===tab;
    tab.graph=element(prefix+';ModelForm;cmpDiagram');tab.area=element(prefix+';ModelForm;pnlWorkarea');
    tab.crumbs=['Server','Packages','Package'+n,'Module','Workflow'].map((text,i)=>element(prefix+';cnrNaviMode;b.s_'+i,text));
    tabs.push(tab);active=tab;packages.set(tab,new PackageNode(path));
    tab.workflowNode=Object.assign(new WorkFlowTreeNode(),{ParentNode:packages.get(tab)});
    tab.model=Object.assign(new ModelForm(),{FDiagram:{FmxGraph:{container:tab.graph}}});
    tab.card={tab:{el:{dom:tab}},get Controller(){
      return {Node:{data:{node:nativeWorkflow&&packages.has(tab)?tab.workflowNode:packages.get(tab)}},
        FController:tab.filesForm??(nativeWorkflow?tab.model:undefined)};
    }};
    tab.crumbs.at(-1).id=prefix+'-workflow-crumb';
  };
  class PackageNode { constructor(path) {this.PackageFileName=path;this.PackageName='Draft';} }
  class WorkFlowTreeNode {}
  class ModelForm {}
  class FileSenderManager{constructor(){this.CurrentDirectory='/user/';this.FActiveLoadersCount=0;this.FCurrentUploadFilePaths={};}}
  class FileStorageForm{constructor(root){this.FView={el:{dom:root}};this.FFileInput={isConnected:true,files:[]};this.FFileSenderManager=new FileSenderManager();}}
  if (workflow) add(null);
  else {add(null);tabs[0].home=element('MF;TF-2;HomePage;btnCreateUnsavedPackage');tabs[0].graph=null;tabs[0].area=null;packages.delete(tabs[0]);}
  const context=createContext({Date,Math,Map,Set,JSON,Event,MutationObserver:SurfaceObserver,setTimeout,clearTimeout,screen:{availWidth:1000,availHeight:900},
    innerWidth:1000,innerHeight:800,outerWidth:1000,outerHeight:900,getComputedStyle:e=>({visibility:
      (e===picker&&nativePicker.hidden&&!fileDialog.cssVisible||[menu,menuItem].includes(e)&&!menuOpen)?'hidden':'visible'}),
    Ext:{getCmp:id=>{
      if(id===picker.id&&!fileDialog.unknownOwner)return nativePicker;
      if(id===menu.id)return nativeMenu;
      const crumb=active?.crumbs.at(-1);
      return nativeWorkflow&&id&&id===crumb?.id?{el:{dom:crumb},_node:{data:{node:active.workflowNode}}}:null;
    }},
    location:{origin:'http://loginom.example',pathname:'/app'},
    document:{documentElement:{},addEventListener(){},removeEventListener(){},elementFromPoint:(_x,y)=>hitControl(y),querySelectorAll(selector) {
      if(selector.startsWith('[data-tid^="MF;cntMain;cntWorkspace'))return tabs;
      if(pickerOpen&&selector.includes('.x-window'))return fileDialog.nested?[picker,pickerChild]:[picker];
      if(pickerOpen&&selector==='[data-tid="OpenDialogForm"]')return [picker];
      if(pickerOpen&&selector==='[data-tid="OpenDialogForm;btnOpen"]')return [openButton];
      if(pickerOpen&&selector==='[data-tid="OpenDialogForm;edtFileName"]')return [field];
      if(selector.startsWith('[role=')) {
        assert.ok(!selector.endsWith(']')||selector==='[role="dialog"]','Invalid blocker selector');
        if(hasBlocker)return [element('blocker')];
        if(busyTicks>0)return [{...element('busy'),matches:()=>true}];
        return [];
      }
      const prefix=selector.match(/^\[data-tid\^=(".*")\]$/);
      if(prefix)return tabs.flatMap(t=>t.crumbs).filter(e=>e.tid.startsWith(JSON.parse(prefix[1])));
      const exact=selector.match(/^\[data-tid=(".*")\]$/);
      if(exact && JSON.parse(exact[1]).endsWith(';HomePage;btnCreateUnsavedPackage') && entryDelay>0)return [];
      const menuControls=copyUi.deferMenu&&!menuOpen?[toolbar]:[toolbar,menu,menuItem];
      return exact?[...menuControls,...tabs.flatMap(t=>[t,t.graph,t.area,t.home,t.files,...t.crumbs])].filter(e=>e&&e.tid===JSON.parse(exact[1])):[];
    }},bg:{app:{Version:actualBuild,PackageTreeNode:PackageNode,WorkFlowTreeNode,ModelForm,Application:{FInstance:{FMainForm:{Items:{Workspace:{
      getActiveTab:()=>active?.card,
      items:{get items(){return tabs.map(tab=>tab.card);}},
    }},FMapTree:{FServerConnection:{UserName:'test-account'}}}}}}}});
  const map=context.bg.app.Application.FInstance.FMainForm.FMapTree;
  map.PackageNodes={get Count(){return packages.size;},Items:index=>[...packages.values()][index]};
  map.FServerConnection.Connected=true;
  if(nativeWorkflow) Object.assign(map.FServerConnection,{FRemoteSession:{},FSession:{}});
  map.FServerConnection.Session={async SavePackage(){},async SavePackageAs(){},async get_FileStorage(){return {async FileExists(path){events.push({file_exists:path});await fileRead?.(context);return fileExists;}};}};
  const locator = selector => ({
    or() { return this; }, first() { return this; }, async waitFor() {}, async inputValue() { return ''; },
    async isVisible() {
      if (selector.includes('btnAvatar')) return authenticated;
      if (selector.includes('edtUsername')) return !authenticated;
      return true;
    },
    async count() { return selector.includes('x-form-invalid')?0:1; },
    async click() {
      if(refuseMenuOnce&&selector.includes('btnPackagesMenu')){refuseMenuOnce=false;throw new Error('menu unavailable');}
      if(selector.includes('btnLogin')) {events.push('login');authenticated=true;}
      else if(selector.includes('btnCreateUnsavedPackage')) {
        events.push('create_draft');if(active?.home)tabs.splice(tabs.indexOf(active),1);add(null);
        if(loseReply){loseReply=false;throw new Error('lost response');}
      } else if(selector.includes('btnOpen"')){openButton.click();}
      else if(selector.includes('t.br;tb')){
        active=tabs.find(t=>selector.includes(t.tid));
      }
      else {assert.equal(entryDelay,0,'menu must wait for homepage readiness');
        if(selector.includes('btnPackagesMenu'))toolbar.click();
        else if(selector.includes('btnOpenPackage'))menuItem.click();
        else events.push('menu');}
    },
    async fill(value) {
      events.push({fill:value});
      if(!selector.includes('edtFileName'))return;
      openedPath=copyUi.fill?copyUi.fill(value):value;
    },
    async press(key) {
      assert.equal(key,'Tab');
      if(selector.includes('OpenDialogForm;edtFileName')){
        if(copyUi.commitPath)openedPath=copyUi.commitPath(openedPath);
        return;
      }
      assert.ok(selector.includes('edtUsername'));events.push('username_lookup');
    },
    locator(child) { return locator(selector + ' ' + child); },
  });
  return { events, tabs, context, openButton, hitControl, openPackagesMenu:toolbar.click, menuVisible:()=>menuOpen,
    setPickerPath(value){openedPath=value;},pickerPath:()=>openedPath,closePicker:()=>nativePicker.close(),openPicker:menuItem.click,
    setBlocked(value){hasBlocker=value;}, activate(tab){active=tab;}, activeTab:()=>active, openFiles() {add(null);const tab=tabs.at(-1);tab.graph=null;tab.area=null;packages.delete(tab);tab.files=element('MF;TF-'+(tabs.length+1)+';FileStorageForm');tab.filesForm=new FileStorageForm(tab.files);return tab;},
    async replaceActivePackage(path) {
      const proxy = packages.get(active).Package;
      await map.FServerConnection.Session.SavePackageAs(proxy,path);
      const replacement = new PackageNode(path);
      replacement.Package = proxy;
      packages.set(active,replacement);
      active.workflowNode.ParentNode = replacement;
    },
    closeActivePackage() {packages.delete(active);tabs.splice(tabs.indexOf(active),1);active=null;},
    page: {
    url: () => url,
    async goto(value) { url = value;context.location={origin:new URL(value).origin,pathname:new URL(value).pathname};events.push('navigate'); },
    async waitForFunction() {
      assert.equal(authenticated, true);
      return { jsonValue: async () => 'authenticated', dispose: async () => {} };
    },
    async evaluate(fn,args) {context.args=args;return runInContext(`(${fn.toString()})(args)`,context);},
    locator, async waitForTimeout() {entryDelay=Math.max(0,entryDelay-1);busyTicks=Math.max(0,busyTicks-1);},
  } };
}
const execute = async (fixture, options = {}, clock = Date) => runInNewContext(makeWorkspacePrepareCode({
  loginomUrl: 'http://loginom.example/app?testable=true',
  compatibility: { profile_id: 'tested-ui', loginom_build: build, platform: 'macos', browser: 'chromium' }, platform: 'darwin', ...options,
}), {Date:clock})(fixture.page);

test('a saved read reports a foreign page before starting outage observation', async () => {
  const origin = 'http://foreign.example';
  const page = {
    url: () => origin + '/app',
    evaluate: async () => ({ origin, pathname: '/app' }),
  };
  const result = await execute({page}, {
    intent:'open_package', packagePath:'/user/example.lgp', recoverInterruptedRead:true,
  });

  assert.equal(result.status, 'NOT_READY');
  assert.equal(result.reason, 'FOREIGN_PAGE');
});

for (const [label, workflow, read, origin, reason] of [
  ['saved read in an empty workspace', false, true, 'http://loginom.example', 'LOGINOM_DISCONNECTED'],
  ['saved read with an existing draft', true, true, 'http://loginom.example', 'DEADLINE'],
  ['potential write', false, false, 'http://loginom.example', 'DEADLINE'],
  ['unrelated network failure', false, true, 'http://elsewhere.example', 'DEADLINE'],
]) test('an interrupted Open can release only a read with an empty workspace: '+label, async () => {
  const fixture = pageFixture({authenticated:true, workflow});
  const locator = fixture.page.locator;
  const listeners = new Set();
  fixture.page.on = (event, listener) => { if (event === 'requestfailed') listeners.add(listener); };
  fixture.page.off = (event, listener) => { if (event === 'requestfailed') listeners.delete(listener); };
  fixture.page.locator = selector => {
    const control = locator(selector);
    if (selector.includes('btnOpen"')) control.click = async () => {
      for (const listener of listeners) listener({
        url: () => origin + '/package',
        resourceType: () => 'fetch',
        failure: () => ({errorText:'net::ERR_CONNECTION_RESET'}),
      });
    };
    return control;
  };
  let elapsed = 0;
  class Clock extends Date { static now() { return elapsed; } }
  fixture.context.Date = Clock;
  fixture.page.waitForTimeout = async ms => { elapsed += ms; };

  const result = await execute(fixture, {intent:'open_package', packagePath:'/user/example.lgp',
    timeoutMs:500, recoverInterruptedRead:read}, Clock);
  assert.equal(result.status, 'NOT_READY');
  assert.equal(result.reason, reason);
  assert.equal(listeners.size, 0);
});

for(const intent of ['open_package','new_draft'])for(const fault of ['none','old error','foreign DOM','different text'])test('D78 captures only a new native ErrorMsg from this preparation: '+intent+' '+fault,async()=>{
 const f=pageFixture({authenticated:true}),c=f.context,query=c.document.querySelectorAll;
 const failures=[],evaluate=f.page.evaluate;
 f.page.evaluate=async(...args)=>{try{return await evaluate(...args);}catch(e){failures.push(e.message);throw e;}};
 const body={textContent:"Cannot read properties of undefined (reading 'TestableCellRenderer')",getAttribute:()=>null,
  getBoundingClientRect:()=>({width:20,height:10})};
 const root={id:'native-message',getAttribute:()=> 'msgbox',contains:e=>e===body};
 const before={},info=fault==='old error'?before:{};
 const message={el:{dom:root}},messages={el:{dom:body}};
 const instance={FMessageBox:message,FMessages:messages,FErrorMessageInfo:before};
 c.bg.ext={errormessage:{ErrorMsg:{FInstance:instance}}};
 const getCmp=c.Ext.getCmp;c.Ext.getCmp=id=>id===root.id?(fault==='foreign DOM'?{}:message):getCmp(id);
 let shown=false;
 c.document.querySelectorAll=q=>q==='.bg-error-messages'?(shown?[body]:[]):query(q);
 if(fault==='different text')body.textContent='Some other error';
 const locator=f.page.locator;
 f.page.locator=q=>{const l=locator(q),click=l.click;l.click=async(...args)=>{await click(...args);if(q.includes('OpenDialogForm;btnOpen')||q.includes('btnCreateUnsavedPackage')){shown=true;instance.FErrorMessageInfo=info;}};return l;};
 const {makeWorkspacePrepareCode:makeCode}=await import(process.env.D78_WORKSPACE_MODULE??'../lib/workspace.mjs');
 const state=await runInNewContext(makeCode({loginomUrl:'http://loginom.example/app',compatibility:{loginom_build:build,platform:'macos',browser:'chromium'},
  platform:'darwin',intent,...(intent==='open_package'?{packagePath:'/test-account/result.lgp'}:{}),sessionId:'d78',operationId:'d78-open'}))(f.page);
 assert.equal(state.reason,intent==='open_package'?'PACKAGE_OPEN_REJECTED':'NATIVE_MESSAGE_BOX_BLOCKED',JSON.stringify(failures));assert.equal(state.effect_possible,true);
 const receipt=c.__loginomDockPreparationV1.receipts.get('d78-open');
 // A broken file opens with the same errors every time: the refusal says what Loginom said and does not send the agent round again.
 if(intent==='open_package'&&fault==='different text'){assert.match(state.message,/«Some other error»/);
  assert.match(state.message,/do not repeat this call and do not make another copy/);assert.match(state.message,/tell the user/i);}
 assert.equal(!!receipt.openError,fault==='none');assert.equal(f.events.filter(e=>e===(intent==='new_draft'?'create_draft':'open_package')).length,1);
});

test('normal preparation opens Loginom and asks for login without assuming test credentials', async () => {
  const fixture = pageFixture();
  const state = await execute(fixture);
  assert.equal(state.status, 'LOGIN_REQUIRED');
  assert.deepEqual(fixture.events, ['navigate']);
});

test('private identity observation binds the real preparation document without a draft, receipt or READY',async()=>{
  const fixture=pageFixture({authenticated:true});
  const identity=await execute(fixture,{identityOnly:true});
  assert.equal(identity.status,'BOUND');
  assert.equal(identity.authenticated,true);assert.equal(identity.effect_possible,false);
  assert.equal(identity.loginom_account,'test-account');
  assert.equal(identity.document_id,fixture.context.__loginomDockPreparationV1.id);
  assert.equal(fixture.context.__loginomDockPreparationV1.receipts.size,0);
  assert.deepEqual(fixture.events,['navigate']);
  const prepared=await execute(fixture,{operationId:'actual-open'});
  assert.equal(prepared.status,'READY');assert.equal(prepared.document_id,identity.document_id);
});

for(const pending of ['entry','mask'])test('private upload identity waits for initialized workspace: '+pending,async()=>{
  const fixture=pageFixture({authenticated:true,entryDelay:pending==='entry'?3:0,busyTicks:pending==='mask'?3:0});
  let waits=0;
  const wait=fixture.page.waitForTimeout;
  fixture.page.waitForTimeout=async()=>{waits++;await wait();};
  const identity=await execute(fixture,{identityOnly:true});
  assert.equal(identity.status,'BOUND');
  assert.equal(waits,3,'avatar visibility must not authorize storage navigation before workspace initialization');
  assert.equal(identity.effect_possible,false);assert.equal(identity.created_draft,false);
  assert.equal(fixture.context.__loginomDockPreparationV1.receipts.size,0);
  assert.deepEqual(fixture.events,['navigate']);
});

test('private upload identity refuses a blocking window without navigation or a receipt',async()=>{
  const fixture=pageFixture({authenticated:true,blocked:true});
  const identity=await execute(fixture,{identityOnly:true});
  assert.equal(identity.status,'NOT_READY');assert.equal(identity.reason,'STORAGE_IDENTITY_UNAVAILABLE');
  assert.equal(identity.effect_possible,false);assert.equal(identity.created_draft,false);
  assert.equal(fixture.context.__loginomDockPreparationV1.receipts.size,0);
  assert.deepEqual(fixture.events,['navigate']);
});

test('private upload identity can bind an initialized Files workspace before choosing a destination',async()=>{
  const fixture=pageFixture({authenticated:true});fixture.openFiles();
  const identity=await execute(fixture,{identityOnly:true});
  assert.equal(identity.status,'BOUND');assert.equal(identity.effect_possible,false);
  assert.equal(fixture.context.__loginomDockPreparationV1.receipts.size,0);
  assert.deepEqual(fixture.events,['navigate']);
});

test('private upload identity consumes the original deadline while waiting for initialization',async()=>{
  const fixture=pageFixture({authenticated:true,entryDelay:30});let elapsed=0;
  const wait=fixture.page.waitForTimeout;
  fixture.page.waitForTimeout=async()=>{elapsed+=100;await wait();};
  const identity=await execute(fixture,{identityOnly:true,timeoutMs:1000},{now:()=>elapsed});
  assert.equal(identity.status,'NOT_READY');assert.equal(identity.reason,'DEADLINE');
  assert.equal(identity.phase,'storage_workspace_ready');assert.equal(elapsed,1000);
  assert.equal(identity.effect_possible,false);assert.equal(identity.created_draft,false);
  assert.equal(fixture.context.__loginomDockPreparationV1.receipts.size,0);
  assert.deepEqual(fixture.events,['navigate']);
});

test('preparing a viewer opens the requested saved package without creating or saving a draft',async()=>{
  const fixture=pageFixture({authenticated:true});
  const path='/test-account/stage-d/Copy.lgp';
  const opened=await prepareSavedWorkspace(fixture.page,{
    loginomUrl:'http://loginom.example/app?testable=true',
    compatibility:{profile_id:'tested-ui',loginom_build:build,platform:'macos',browser:'chromium'},
    platform:'darwin',packagePath:path,timeoutMs:500,
  });
  assert.equal(opened.status,'READY',JSON.stringify(opened));
  assert.equal(opened.package_ref.path,path);
  assert.equal(opened.created_draft,false);
  assert.equal(fixture.events.filter(event=>event==='open_package').length,1);
  assert.equal(fixture.events.includes('create_draft'),false);
});

test('server-path opening from the exact native Files directory preserves the existing workflow and storage identity',async()=>{
  const fixture=pageFixture({authenticated:true,workflow:true});
  const identity=await execute(fixture,{identityOnly:true});
  fixture.openFiles();
  const state=await execute(fixture,{intent:'open_package',operationId:'package-B',packagePath:'/user/B.lgp',timeoutMs:500,
    storageBinding:{document_id:identity.document_id,loginom_account:'test-account',origin:'http://loginom.example',loginom_build:build}});
  assert.equal(state.status,'READY',JSON.stringify(state));assert.equal(state.package_ref.path,'/user/B.lgp');
  assert.equal(state.document_id,identity.document_id);assert.equal(state.operation_id,'package-B');
  assert.ok(state.preserved_workflows.some(workflow=>workflow.graph_unchanged===true));
  assert.equal(fixture.events.filter(event=>event==='open_package').length,1);
  assert.equal(fixture.events.includes('create_draft'),false);
});

for (const entry of ['ready', 'masked', 'graph missing']) test('working copy from an open source package: '+entry, async () => {
  const fixture = pageFixture({authenticated:true,nativeWorkflow:true});
  const original = await execute(fixture,{intent:'open_package',operationId:'original',packagePath:'/test-account/Original.lgp'});
  assert.equal(original.status,'READY',JSON.stringify(original));
  const source = fixture.tabs.at(-1);
  const graph = source.graph;
  const scan = fixture.context.document.querySelectorAll;
  let elapsed=0;
  if(entry!=='ready')fixture.context.document.querySelectorAll=selector=>{
    if(selector.includes('.bg-mask-message')&&(entry==='masked'||elapsed===0))
      return [{...graph,matches:()=>true}];
    if(entry==='graph missing'&&selector.includes(';cmpDiagram'))return [];
    return scan(selector);
  };
  fixture.page.waitForTimeout=async ms=>{elapsed+=ms;};
  const clock={now:()=>elapsed};
  fixture.context.Date=clock;
  fixture.events.length=0;
  const path='/test-account/Копии агента/Original — правка агента.lgp';
  const raw = await execute(fixture,{intent:'open_package',operationId:'copy',packagePath:path,timeoutMs:500},clock);
  const receipt = parseWorkspacePreparation({content:[{type:'text',text:JSON.stringify(raw)}]});
  if(entry==='ready'){
    assert.equal(receipt.status,'READY',JSON.stringify(receipt));
    assert.equal(receipt.package_ref.path,path);
    assert.deepEqual(receipt.preserved_workflows,[{tab_tid:source.tid,graph_unchanged:true}]);
    assert.equal(fixture.events.filter(event=>event==='open_package').length,1);
  }else{
    assert.equal(receipt.status,'NOT_READY');
    assert.equal(receipt.reason,'DEADLINE');
    assert.equal(receipt.phase,'workspace_entry_ready');
    assert.equal(receipt.effect_possible,false);
    assert.deepEqual(receipt.entry_readiness,{
      blocked:entry==='masked',hard_blocked:false,ready:false,home_ready:false,files_ready:false,
      files_active:false,files_directory_matches:false,
    });
    assert.deepEqual(fixture.events,[]);
  }
});

for (const scenario of ['one Open','observe','reserve','effect','open_submit','masked switch','graph missing switch',
  'graph settles','Open enables','switch while Open disabled','Open stays disabled','foreign picker']) {
  test('working copy from an already active source: '+scenario, async () => {
    const workspace=pageFixture({authenticated:true,workflow:true,nativeWorkflow:true});
    const sourcePath='/test-account/Original.lgp';
    const copyPath='/test-account/Copies/Original copy.lgp';
    await workspace.page.goto('http://loginom.example/app?testable=true');
    const source=workspace.activeTab();
    source.workflowNode.ParentNode.PackageFileName=sourcePath;
    source.graph.innerHTML='<g id="original-node"></g>';
    const other=await execute(workspace,{intent:'open_package',operationId:'other',packagePath:'/other/Original.lgp'});
    assert.equal(other.status,'READY',JSON.stringify(other));
    const foreign=workspace.activeTab();
    workspace.activate(source);
    workspace.events.length=0;
    const graph=source.graph;
    const masked=scenario==='masked switch';
    const missing=['graph missing switch','graph settles'].includes(scenario);
    if(masked){
      const query=workspace.context.document.querySelectorAll;
      workspace.context.document.querySelectorAll=selector=>selector.includes('.bg-mask-message')&&workspace.activeTab()===source
        ? [{...graph,matches:()=>true}]:query(selector);
    }
    if(missing)source.graph=null;
    let injected=false,elapsed=0;
    const clock={now:()=>elapsed};
    workspace.context.Date=clock;
    const disabled=['Open enables','switch while Open disabled','Open stays disabled'].includes(scenario);
    workspace.openButton.closest=()=>disabled&&(elapsed<100||scenario==='Open stays disabled')?workspace.openButton:null;
    workspace.page.waitForTimeout=async ms=>{
      elapsed+=ms;
      if(scenario==='switch while Open disabled')workspace.activate(foreign);
    };
    const evaluate=workspace.page.evaluate;
    workspace.page.evaluate=async (fn,args)=>{
      if(!injected&&(['effect','open_submit'].includes(scenario)&&args?.mode===scenario
        ||scenario==='foreign picker'&&args?.mode==='open_submit')){
        workspace.activate(foreign);
        injected=true;
        if(scenario==='foreign picker'){
          const getCmp=workspace.context.Ext.getCmp;
          const replacement={...getCmp('picker-owner'),close:()=>workspace.events.push('close_foreign_picker')};
          workspace.context.Ext.getCmp=id=>id==='picker-owner'?replacement:getCmp(id);
        }
      }
      const observed=await evaluate(fn,args);
      if(!injected&&(args?.mode==='observe'&&(masked||missing||scenario==='observe')||scenario==='reserve'&&args?.mode===scenario)){
        injected=true;
        if(scenario==='graph settles'){
          source.graph=graph;
          source.workflowNode=Object.assign(new workspace.context.bg.app.WorkFlowTreeNode(),{ParentNode:source.workflowNode.ParentNode});
          source.crumbs.at(-1).textContent='Ready workflow';
        }else workspace.activate(foreign);
      }
      return observed;
    };

    const options={intent:'open_package',operationId:'copy',packagePath:copyPath,copySourcePath:sourcePath,timeoutMs:500};
    const raw=await execute(workspace,options,clock);
    const receipt=parseWorkspacePreparation({content:[{type:'text',text:JSON.stringify(raw)}]});
    const opens=workspace.events.filter(event=>event==='open_package').length;
    const succeeds=['one Open','graph settles','Open enables'].includes(scenario);
    assert.equal(opens,succeeds?1:0,JSON.stringify(receipt));
    assert.equal(graph.innerHTML,'<g id="original-node"></g>');
    if(!succeeds){
      assert.equal(receipt.status,'NOT_READY');
      assert.equal(receipt.reason,scenario==='Open stays disabled'?'DEADLINE':'WORKFLOW_CHANGED');
      assert.equal(receipt.effect_possible,false);
      assert.equal(workspace.activeTab(),scenario==='Open stays disabled'?source:foreign);
      if(['open_submit','switch while Open disabled','Open stays disabled'].includes(scenario)){
        assert.ok(workspace.events.includes('close_picker'));
        workspace.activate(source);
        workspace.openButton.closest=()=>null;
        const retry=await execute(workspace,{...options,operationId:'retry-copy'},clock);
        assert.equal(retry.status,'READY',JSON.stringify(retry));
      }
      if(scenario==='effect')assert.ok(workspace.events.includes('close_menu'));
      if(scenario==='foreign picker')assert.ok(!workspace.events.includes('close_foreign_picker'));
    }else{
      assert.equal(receipt.status,'READY');
      assert.equal(receipt.package_ref.path,copyPath);
      assert.deepEqual(receipt.preserved_workflows,[{tab_tid:source.tid,graph_unchanged:true},{tab_tid:foreign.tid,graph_unchanged:true}]);
    }
  });
}

for(const scenario of ['delayed menu','delayed dialog','mask before menu','path commits on Tab',
  'fill fails','path changes after Tab','user reopens menu before Open','switch while dialog opens']){
  test('guarded copy preparation: '+scenario,async()=>{
    const sourcePath='/test-account/Original.lgp',copyPath='/test-account/Copies/Original copy.lgp';
    const copyUi={};
    const workspace=pageFixture({authenticated:true,workflow:true,nativeWorkflow:true,copyUi});
    await workspace.page.goto('http://loginom.example/app?testable=true');
    const source=workspace.activeTab();
    source.workflowNode.ParentNode.PackageFileName=sourcePath;
    const other=await execute(workspace,{intent:'open_package',operationId:'other',packagePath:'/other/Original.lgp'});
    assert.equal(other.status,'READY',JSON.stringify(other));
    const foreign=workspace.activeTab();
    workspace.activate(source);
    workspace.events.length=0;
    let elapsed=0,pendingUi;
    const clock={now:()=>elapsed};
    workspace.context.Date=clock;
    workspace.page.waitForTimeout=async ms=>{
      elapsed+=ms;
      const show=pendingUi;
      pendingUi=undefined;
      show?.();
    };
    if(scenario==='delayed menu')copyUi.deferMenu=show=>{pendingUi=show;};
    if(['delayed dialog','switch while dialog opens'].includes(scenario))copyUi.deferPicker=show=>{pendingUi=show;};
    if(scenario==='path commits on Tab'){
      copyUi.fill=value=>value+' ';
      copyUi.commitPath=value=>value.trim();
    }
    if(scenario==='fill fails')copyUi.fill=()=>{throw Error('fixture fill failed before writing the filename');};
    if(scenario==='path changes after Tab')copyUi.commitPath=()=>'/test-account/Unexpected.lgp';
    if(scenario==='mask before menu'){
      const query=workspace.context.document.querySelectorAll;
      let masked=false;
      workspace.context.document.querySelectorAll=selector=>masked&&selector.includes('.bg-mask-message')
        ? [{...source.graph,matches:()=>true}]:query(selector);
      const evaluate=workspace.page.evaluate;
      workspace.page.evaluate=async(fn,args)=>{
        const result=await evaluate(fn,args);
        if(args?.mode==='reserve'&&result?.guarded_open){
          masked=true;
          pendingUi=()=>{masked=false;};
        }
        return result;
      };
    }
    if(['user reopens menu before Open','switch while dialog opens'].includes(scenario)){
      const evaluate=workspace.page.evaluate;
      workspace.page.evaluate=async(fn,args)=>{
        if(scenario==='user reopens menu before Open'&&args?.mode==='open_submit'){
          workspace.activate(foreign);
          workspace.openPackagesMenu();
        }
        const result=await evaluate(fn,args);
        if(scenario==='switch while dialog opens'&&args?.mode==='effect'&&pendingUi)workspace.activate(foreign);
        return result;
      };
    }
    const options={intent:'open_package',operationId:'copy',packagePath:copyPath,copySourcePath:sourcePath,timeoutMs:1000};
    const receipt=await execute(workspace,options,clock);
    const opens=()=>workspace.events.filter(event=>event==='open_package').length;
    if(['fill fails','path changes after Tab'].includes(scenario)){
      assert.equal(receipt.reason,scenario==='fill fails'?'PREPARATION_INTERRUPTED':'UI_BLOCKED');
      assert.equal(receipt.effect_possible,false);
      assert.equal(opens(),0);
      assert.ok(workspace.events.includes('close_picker'));
      delete copyUi.fill;
      delete copyUi.commitPath;
      const retry=await execute(workspace,{...options,operationId:'retry-copy'},clock);
      assert.equal(retry.status,'READY',JSON.stringify(retry));
      assert.equal(opens(),1);
      return;
    }
    if(['user reopens menu before Open','switch while dialog opens'].includes(scenario)){
      assert.equal(receipt.reason,'WORKFLOW_CHANGED');
      assert.equal(receipt.effect_possible,false);
      assert.equal(opens(),0);
      assert.equal(workspace.activeTab(),foreign);
      if(scenario==='user reopens menu before Open')assert.equal(workspace.menuVisible(),true);
      assert.ok(workspace.events.includes('close_picker'));
      return;
    }
    assert.equal(receipt.status,'READY',JSON.stringify(receipt));
    assert.equal(receipt.package_ref.path,copyPath);
    assert.equal(opens(),1);
  });
}

for(const [loseReplyAt,recovery] of [
  ['copy_menu','recoverOnly'],['effect','recoverOnly'],['open_dialog','recoverOnly'],
  ['effect','ordinary retry'],['copy_menu','user reopens menu'],['copy_menu','delayed menu'],['effect','delayed picker'],
]){
  test('guarded copy lost reply at '+loseReplyAt+': '+recovery,async()=>{
    const sourcePath='/test-account/Original.lgp',copyPath='/test-account/Copies/Original copy.lgp';
    const copyUi={};
    let showSurface;
    if(recovery==='delayed menu')copyUi.deferMenu=show=>{showSurface=show;};
    if(recovery==='delayed picker')copyUi.deferPicker=show=>{showSurface=show;};
    const workspace=pageFixture({authenticated:true,workflow:true,nativeWorkflow:true,copyUi});
    await workspace.page.goto('http://loginom.example/app?testable=true');
    workspace.activeTab().workflowNode.ParentNode.PackageFileName=sourcePath;
    const evaluate=workspace.page.evaluate;
    let lost=false;
    workspace.page.evaluate=async(fn,args)=>{
      const observed=await evaluate(fn,args);
      if(!lost&&args?.mode===loseReplyAt&&observed?.bound){
        lost=true;
        throw Error('fixture lost the browser reply before Open');
      }
      return observed;
    };
    const options={intent:'open_package',operationId:'copy',packagePath:copyPath,copySourcePath:sourcePath,timeoutMs:1000};
    const first=await execute(workspace,options);
    const opens=()=>workspace.events.filter(event=>event==='open_package').length;
    assert.equal(first.reason,'PREPARATION_INTERRUPTED');
    assert.equal(opens(),0);
    if(recovery==='user reopens menu'){
      workspace.openPackagesMenu();
      workspace.openPackagesMenu();
    }
    if(showSurface){
      showSurface();
      delete copyUi.deferMenu;
      delete copyUi.deferPicker;
    }
    if(recovery!=='ordinary retry'){
      const recovered=await execute(workspace,{...options,recoverOnly:true});
      assert.equal(recovered.status,'NOT_READY');
      assert.equal(recovered.effect_possible,false);
      assert.equal(opens(),0);
      if(recovery==='user reopens menu'){
        assert.equal(recovered.reason,'UI_BLOCKED');
        assert.equal(workspace.menuVisible(),true);
        assert.ok(!workspace.events.includes('close_menu'));
        return;
      }
      assert.equal(recovered.reason,'PREVIOUS_ATTEMPT_NOT_COMPLETED');
      assert.ok(workspace.events.includes(loseReplyAt==='copy_menu'?'close_menu':'close_picker'));
    }
    const retry=await execute(workspace,options);
    assert.equal(retry.status,'READY',JSON.stringify(retry));
    assert.equal(retry.package_ref.path,copyPath);
    assert.equal(opens(),1);
  });
}

for(const [loseReplyAt,prepareBudget] of [['copy_menu',12000],['effect',12000],['effect',4000]]){
  test('early copy recovery after '+loseReplyAt+' with original budget '+prepareBudget,async()=>{
    const sourcePath='/test-account/Original.lgp',copyPath='/test-account/Copies/Original copy.lgp';
    const showAt=4500;
    let elapsed=0,showSurface;
    const clock={now:()=>elapsed};
    const copyUi={};
    const defer=show=>{showSurface=show;};
    if(loseReplyAt==='copy_menu')copyUi.deferMenu=defer;
    else copyUi.deferPicker=defer;
    const workspace=pageFixture({authenticated:true,workflow:true,nativeWorkflow:true,copyUi});
    workspace.context.Date=clock;
    const renderSurface=()=>{
      const show=showSurface;
      showSurface=undefined;
      delete copyUi.deferMenu;
      delete copyUi.deferPicker;
      show?.();
    };
    workspace.page.waitForTimeout=async ms=>{
      elapsed+=ms;
      if(elapsed>=showAt&&showSurface)renderSurface();
    };
    await workspace.page.goto('http://loginom.example/app?testable=true');
    workspace.activeTab().workflowNode.ParentNode.PackageFileName=sourcePath;
    const evaluate=workspace.page.evaluate;
    let lost=false;
    workspace.page.evaluate=async(fn,args)=>{
      const observed=await evaluate(fn,args);
      if(!lost&&args?.mode===loseReplyAt&&observed?.bound){
        lost=true;
        throw Error('fixture lost the browser reply before the window appeared');
      }
      return observed;
    };
    const options={intent:'open_package',operationId:'copy',packagePath:copyPath,copySourcePath:sourcePath,timeoutMs:prepareBudget};
    const first=await execute(workspace,options,clock);
    assert.equal(first.reason,'PREPARATION_INTERRUPTED');
    const opens=()=>workspace.events.filter(event=>event==='open_package').length;
    try {
      const recovered=await execute(workspace,{...options,timeoutMs:12000,recoverOnly:true},clock);
      assert.equal(recovered.status,'NOT_READY');
      assert.equal(recovered.effect_possible,false);
      assert.equal(opens(),0);
      if(prepareBudget<showAt){
        assert.equal(recovered.reason,'DEADLINE');
        assert.equal(elapsed,prepareBudget);
        assert.ok(!workspace.events.includes('close_picker'));
        return;
      }
      assert.equal(recovered.reason,'PREVIOUS_ATTEMPT_NOT_COMPLETED');
      assert.ok(elapsed>=showAt);
      assert.ok(workspace.events.includes(loseReplyAt==='copy_menu'?'close_menu':'close_picker'));
      const retry=await execute(workspace,options,clock);
      assert.equal(retry.status,'READY',JSON.stringify(retry));
      assert.equal(opens(),1);
    } finally {
      if(showSurface){
        elapsed=Math.max(elapsed,prepareBudget);
        renderSurface();
      }
    }
  });
}

for(const surface of ['menu','picker','picker before submit']){
  test('guarded copy preparation preserves a manually reopened '+surface,async()=>{
    const sourcePath='/test-account/Original.lgp',copyPath='/test-account/Copies/Original copy.lgp';
    const workspace=pageFixture({authenticated:true,workflow:true,nativeWorkflow:true});
    await workspace.page.goto('http://loginom.example/app?testable=true');
    const source=workspace.activeTab();
    source.workflowNode.ParentNode.PackageFileName=sourcePath;
    assert.equal((await execute(workspace,{intent:'open_package',operationId:'other',packagePath:'/other/Original.lgp'})).status,'READY');
    const other=workspace.activeTab();
    workspace.activate(source);
    workspace.events.length=0;
    const evaluate=workspace.page.evaluate;
    let reopened=false;
    const reopenPicker=path=>{
      reopened=true;
      workspace.closePicker();
      workspace.openPackagesMenu();
      workspace.openPicker();
      workspace.setPickerPath(path);
    };
    workspace.page.evaluate=async(fn,args)=>{
      if(!reopened&&surface==='menu'&&args?.mode==='effect'){
        reopened=true;
        workspace.openPackagesMenu();
        workspace.activate(other);
        workspace.openPackagesMenu();
      }
      if(!reopened&&surface==='picker before submit'&&args?.mode==='open_submit')reopenPicker(copyPath);
      const observed=await evaluate(fn,args);
      if(!reopened&&surface==='picker'&&args?.mode==='open_dialog'&&observed?.bound)reopenPicker('/test-account/Manual.lgp');
      return observed;
    };
    const receipt=await execute(workspace,{intent:'open_package',operationId:'copy',packagePath:copyPath,copySourcePath:sourcePath,timeoutMs:1000});
    assert.equal(reopened,true);
    assert.equal(receipt.status,'NOT_READY');
    assert.equal(receipt.effect_possible,false);
    assert.ok(!workspace.events.includes('open_package'));
    if(surface==='menu'){
      assert.equal(receipt.reason,'WORKFLOW_CHANGED');
      assert.equal(workspace.menuVisible(),true);
      assert.equal(workspace.activeTab(),other);
    }else{
      assert.equal(receipt.reason,'UI_BLOCKED');
      assert.equal(workspace.pickerPath(),surface==='picker'?'/test-account/Manual.lgp':copyPath);
      assert.equal(workspace.events.filter(event=>event==='close_picker').length,1);
    }
  });
}

async function deliverToFiles(workspace, original) {
  const delivery = fixture();
  const toolbar = 'MF;cntMain;tlbMainToolbar', filesButton = toolbar+';btnFilestorage';
  const observeFiles = delivery.runtime.observe;
  const navigateFiles = delivery.runtime.uiAct;
  let files;
  delivery.runtime.observe = async options => {
    if (files) {
      const observed = await observeFiles(options);
      files.filesForm.FFileSenderManager.CurrentDirectory = observed.output.file_storage.directory+'/';
      return observed;
    }
    const button={tid:filesButton,ref:filesButton,visible:true,enabled:true,allowed_actions:['click'],
      interaction:{state:'point_observed'}};
    return {status:'SUCCEEDED',output:{observation_id:'toolbar',dom_epoch:{document:original.document_id},
      workflow_ref:original.workflow_ref,active_tab_ref:original.workflow_ref.tab_tid,
      ui:{elements:[{tid:toolbar,ref:toolbar},button]}}};
  };
  delivery.runtime.uiAct = async (action, options) => {
    if (action.ref !== filesButton) return navigateFiles(action,options);
    files = workspace.openFiles();
    return {operation_id:options.operationId,action_key:'ui.act',status:'SUCCEEDED',cleanup_complete:true};
  };
  const receipt = await delivery.service.deliver({operation_id:'delivery',artifact_id:'artifact',upload_grant_id:'grant',budget_ms:120000});
  assert.equal(receipt.outcome.status,'SUCCEEDED',JSON.stringify(receipt));
  assert.equal(receipt.outcome.destination,delivery.artifact.upload.destination);
  assert.equal(workspace.activeTab(),files);
  assert.equal(files.filesForm.FFileSenderManager.CurrentDirectory,delivery.artifact.upload.directory+'/');
  return files;
}

for (const state of ['available', 'source prepared twice', 'two source tabs', 'alert only', 'masked', 'same directory busy', 'source closed',
  'source tab reused', 'source covered', 'user switches before activation', 'user switches after check', 'source replaced after check',
  'user switches before reservation', 'user switches after reservation', 'user switches after filling the picker', 'user returns to Files', 'lost Open reply',
  'modal', 'unsaved']) {
  test('working copy after artifact delivery from Files: '+state, async t => {
    const workspace = pageFixture({authenticated:true,nativeWorkflow:true});
    const sourcePath = '/test-account/Original.lgp';
    const original = await execute(workspace,{intent:'open_package',operationId:'original',packagePath:sourcePath});
    assert.equal(original.status,'READY',JSON.stringify(original));
    const source=workspace.activeTab(), graph=source.graph;
    graph.innerHTML='<g id="original-node"></g>';
    if (state==='source prepared twice') {
      const again=await execute(workspace,{intent:'open_package',operationId:'original-again',packagePath:sourcePath});
      assert.equal(again.status,'READY',JSON.stringify(again));
      assert.equal(again.workflow_ref.tab_tid,original.workflow_ref.tab_tid);
      assert.equal(workspace.activeTab(),source);
      assert.equal(workspace.events.filter(event=>event==='open_package').length,1);
    }
    let foreign;
    if (state.startsWith('user switches')||state==='two source tabs') {
      const other=await execute(workspace,{intent:'open_package',operationId:'other',packagePath:'/other/Original.lgp'});
      assert.equal(other.status,'READY',JSON.stringify(other));
      if (state==='two source tabs') {
        const duplicate=await execute(workspace,{intent:'open_package',operationId:'duplicate-tab',packagePath:sourcePath});
        assert.equal(duplicate.status,'READY',JSON.stringify(duplicate));
        assert.notEqual(duplicate.workflow_ref.tab_tid,original.workflow_ref.tab_tid);
      } else {
        foreign=workspace.activeTab();
      }
      workspace.activate(source);
    }
    const files=await deliverToFiles(workspace,original);
    const copyPath='/test-account/Копии агента/Original — правка агента.lgp';
    if (state==='source closed') {
      workspace.activate(source);
      workspace.closeActivePackage();
      workspace.activate(files);
    }
    if (state==='source tab reused') {
      const replacement={...source,classList:{contains:()=>false}};
      workspace.tabs.splice(workspace.tabs.indexOf(source),1,replacement);
    }
    if (state==='same directory busy') {
      const sender=files.filesForm.FFileSenderManager;
      sender.CurrentDirectory='/test-account/Копии агента/';
      sender.FActiveLoadersCount=1;
    }
    if (['masked','modal','unsaved'].includes(state)) {
      const query=workspace.context.document.querySelectorAll;
      const blocker={...graph,matches:()=>state==='masked',
        textContent:state==='unsaved'?'Сохранить изменения в пакете?':'Fixture blocker'};
      workspace.context.document.querySelectorAll=selector=>selector.includes('.bg-mask-message')?[blocker]:query(selector);
    }
    if (state==='alert only') {
      const query=workspace.context.document.querySelectorAll;
      const alert={...graph,matches:selector=>selector==='[role="alert"]'};
      workspace.context.document.querySelectorAll=selector=>selector.includes('[role="alert"]')?[alert]:query(selector);
    }
    workspace.events.length=0;
    const activations=[];
    source.getBoundingClientRect=()=>({x:0,y:0,width:100,height:20});
    workspace.openButton.getBoundingClientRect=()=>({x:0,y:100,width:100,height:20});
    workspace.context.document.elementFromPoint=(_x,y)=>workspace.hitControl(y)??(state==='source covered'?null:source);
    source.click=()=>{
      workspace.activate(source);
      activations.push(source);
    };
    let interleaved=false;
    const locate=workspace.page.locator;
    workspace.page.locator=selector=>{
      const control=locate(selector);
      if(selector.includes('Workspace;t.br;tb')){
        const click=control.click;
        control.click=async options=>{
          await click(options);
          activations.push(workspace.activeTab());
        };
      }
      return control;
    };
    const evaluate=workspace.page.evaluate;
    workspace.page.evaluate=async (fn,args)=>{
      const value=await evaluate(fn,args);
      if (interleaved) return value;
      if(state==='lost Open reply'&&args?.mode==='open_submit'&&!value?.error){
        interleaved=true;
        throw new Error('lost browser reply');
      }
      const afterObservation=state==='user switches before activation'&&value?.copy_source_workflow;
      const afterCheck=['user switches after check','source replaced after check','user returns to Files'].includes(state)&&['INACTIVE','ACTIVATED'].includes(value?.status);
      const beforeReservation=state==='user switches before reservation'&&args?.requiredPackagePath&&!args.fromFilesTab&&value?.status==='READY';
      const afterReservation=state==='user switches after reservation'&&args?.mode==='reserve'&&!value?.error;
      const afterFill=state==='user switches after filling the picker'&&args?.mode==='copy_fill'&&value?.bound;
      if (afterObservation||afterCheck||beforeReservation||afterReservation||afterFill) {
        interleaved=true;
        if (foreign) workspace.activate(foreign);
        else if(state==='user returns to Files')workspace.activate(files);
        else {
          workspace.tabs.splice(workspace.tabs.indexOf(source),1,{...source,classList:{contains:()=>false}});
          workspace.activate(files);
        }
      }
      return value;
    };
    let elapsed=0;
    const clock={now:()=>elapsed};
    workspace.context.Date=clock;
    workspace.page.waitForTimeout=async ms=>{elapsed+=ms;};
    const options={intent:'open_package',operationId:'copy',packagePath:copyPath,copySourcePath:sourcePath,timeoutMs:500};
    const raw=await execute(workspace,options,clock);
    const result=parseWorkspacePreparation({content:[{type:'text',text:JSON.stringify(raw)}]});
    const opens=workspace.events.filter(event=>event==='open_package').length;
    t.diagnostic(JSON.stringify({status:result.status,reason:result.reason,phase:result.phase,opens,activations:activations.length,entry_readiness:result.entry_readiness}));
    if(state==='lost Open reply'){
      assert.equal(result.status,'NOT_READY');
      assert.equal(result.reason,'PREPARATION_INTERRUPTED');
      assert.equal(result.effect_possible,true);
      assert.equal(opens,1);
      const replay=await execute(workspace,{...options,recoverOnly:true},clock);
      assert.equal(replay.status,'READY',JSON.stringify(replay));
      assert.equal(replay.replayed,true);
      assert.equal(replay.package_ref.path,copyPath);
      assert.equal(workspace.events.filter(event=>event==='open_package').length,1);
      return;
    }
    if (['available','alert only','source prepared twice'].includes(state)) {
      assert.equal(result.status,'READY',JSON.stringify(result));
      assert.equal(opens,1);
      assert.equal(activations.length,1);
      assert.equal(activations[0],source);
      assert.equal(result.package_ref.path,copyPath);
      assert.deepEqual(result.preserved_workflows,[{tab_tid:source.tid,graph_unchanged:true}]);
      assert.equal(source.graph,graph);
      assert.equal(graph.innerHTML,'<g id="original-node"></g>');
      assert.equal(files.filesForm.FFileSenderManager.CurrentDirectory,'/user/dock-p3/');
      workspace.activate(files);
      const replay=await execute(workspace,{...options,refreshVerified:true,recoverOnly:true},clock);
      assert.equal(replay.status,'READY',JSON.stringify(replay));
      assert.equal(replay.replayed,true);
      assert.equal(workspace.events.filter(event=>event==='open_package').length,1);
      return;
    }
    if (foreign||state==='source replaced after check') {
      assert.equal(interleaved,true);
      assert.equal(result.status,'NOT_READY');
      assert.equal(result.reason,foreign?'WORKFLOW_CHANGED':'WORKFLOW_LOST');
      assert.equal(result.effect_possible,false);
      assert.equal(opens,0);
      assert.equal(activations.length,state==='user switches before activation'?0:1);
      assert.ok(activations.every(tab=>tab===source));
      assert.equal(workspace.activeTab(),foreign??files);
      return;
    }
    if(state==='user returns to Files'){
      assert.equal(result.status,'NOT_READY');
      assert.equal(result.reason,'WORKFLOW_CHANGED');
      assert.equal(result.effect_possible,false);
      assert.equal(opens,0);
      assert.equal(workspace.activeTab(),files);
      return;
    }
    assert.equal(result.status,'NOT_READY');
    assert.equal(result.effect_possible,false);
    assert.deepEqual(workspace.events,[]);
    assert.deepEqual(activations,[]);
    assert.equal(workspace.activeTab(),files);
    if (['modal','unsaved','source covered'].includes(state)) {
      assert.equal(result.reason,state==='unsaved'?'UNSAVED_CHANGES':'UI_BLOCKED');
      assert.equal(elapsed,0);
      return;
    }
    assert.equal(result.reason,'DEADLINE');
    assert.equal(result.phase,'workspace_entry_ready');
    assert.deepEqual(result.entry_readiness,{blocked:state==='masked',hard_blocked:false,ready:false,home_ready:false,
      files_ready:false,files_active:true,files_directory_matches:state==='same directory busy'});
  });
}

// LAB-1331: cleanup after Save As rebinds the package it reopened. This binding
// may only adopt that already active package; it never opens, logs in or navigates.
test('bindOpenOnly binds the active saved package without any package gesture',async()=>{
  const fixture=pageFixture({authenticated:true,workflow:true});
  await fixture.page.goto('http://loginom.example/app?testable=true');
  fixture.context.bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.Node.data.node.PackageFileName='/user/B.lgp';
  const state=await execute(fixture,{intent:'open_package',operationId:'cleanup-rebind-1',packagePath:'/user/B.lgp',timeoutMs:500,bindOpenOnly:true});
  assert.equal(state.status,'READY',JSON.stringify(state));assert.equal(state.effect_possible,false);assert.equal(state.created_draft,false);
  assert.equal(state.package_ref.path,'/user/B.lgp');assert.equal(state.workflow_ref.tab_tid,fixture.tabs[0].tid);
  assert.deepEqual(fixture.events,['navigate']);
  const receipt=fixture.context.__loginomDockPreparationV1.receipts.get('cleanup-rebind-1');
  assert.equal(receipt.phase,'verified');assert.equal(receipt.tab,fixture.tabs[0]);
  // A rebinding never replays or adopts an existing receipt, even its own.
  const replay=await execute(fixture,{intent:'open_package',operationId:'cleanup-rebind-1',packagePath:'/user/B.lgp',timeoutMs:500,bindOpenOnly:true});
  assert.equal(replay.status,'NOT_READY');assert.equal(replay.reason,'OPERATION_CONFLICT');assert.equal(replay.effect_possible,false);
  assert.deepEqual(fixture.events,['navigate']);
});

test('reload opens the exact saved path with its native read-only state in the authenticated account',async()=>{
  const fixture=pageFixture({authenticated:true});
  const locate=fixture.page.locator;
  fixture.page.locator=selector=>{
    const locator=locate(selector), click=locator.click;
    if(selector.includes('OpenDialogForm;btnOpen'))locator.click=async()=>{
      await click();
      fixture.context.bg.app.Application.FInstance.FMainForm.Items.Workspace
        .getActiveTab().Controller.Node.data.node.ReadOnly=true;
    };
    return locator;
  };
  const request={intent:'open_package',packagePath:'/user/B.lgp',timeoutMs:500,recoveryAccount:'test-account'};
  const state=await execute(fixture,request);
  assert.equal(state.status,'READY',JSON.stringify(state));
  assert.equal(state.package_ref.read_only,true);
  assert.equal(state.package_ref.path,request.packagePath);
  assert.equal(fixture.events.filter(event=>event==='open_package').length,1);

  for(const changed of [pageFixture({authenticated:true,workflow:true}),pageFixture({authenticated:true})]){
    if(!changed.tabs[0].graph)changed.context.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.UserName='other-account';
    const refused=await execute(changed,request);
    assert.equal(refused.reason,'RELOAD_IDENTITY_UNVERIFIED');
    assert.equal(changed.events.includes('open_package'),false);
  }
});

test('reload binds the exact package already opened by the user without opening it again',async()=>{
  const fixture=pageFixture({authenticated:true,workflow:true});
  await fixture.page.goto('http://loginom.example/app?testable=true');
  const active=fixture.context.bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab();
  Object.assign(active.Controller.Node.data.node,{PackageFileName:'/user/B.lgp',ReadOnly:true});
  const request={intent:'open_package',operationId:'manual-package',packagePath:'/user/B.lgp',
    timeoutMs:500,recoveryAccount:'test-account'};
  const state=await execute(fixture,request);
  assert.equal(state.status,'READY',JSON.stringify(state));
  assert.equal(state.package_ref.path,request.packagePath);
  assert.equal(state.package_ref.read_only,true);
  assert.equal(state.effect_possible,false);
  assert.deepEqual(fixture.events,['navigate']);
});

test('interrupted reload Open uses the exact receipt with no second gesture',async()=>{
  const fixture=pageFixture({authenticated:true,loseReply:true});
  const request={intent:'open_package',operationId:'lost-open',packagePath:'/user/B.lgp',
    timeoutMs:500,recoveryAccount:'test-account'};
  const interrupted=await execute(fixture,request);
  assert.equal(interrupted.reason,'PREPARATION_INTERRUPTED');
  assert.equal(interrupted.effect_possible,true);
  const before=structuredClone(fixture.events);
  const lost=await execute(fixture,{...request,operationId:'foreign',recoverOnly:true});
  assert.equal(lost.reason,'RECEIPT_LOST');
  const recovered=await execute(fixture,{...request,recoverOnly:true});
  assert.equal(recovered.status,'READY',JSON.stringify(recovered));
  assert.equal(recovered.package_ref.path,request.packagePath);
  assert.equal(recovered.replayed,true);
  assert.deepEqual(fixture.events,before);
});

test('bindOpenOnly retains an already rebound logical workflow identity',async()=>{
 const f=pageFixture({authenticated:true,workflow:true});await f.page.goto('http://loginom.example/app?testable=true');
 f.context.bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.Node.data.node.PackageFileName='/user/B.lgp';
 const first=await execute(f,{intent:'open_package',operationId:'save-rebound',packagePath:'/user/B.lgp',bindOpenOnly:true});
 const second=await execute(f,{intent:'open_package',operationId:'bridge-rebound',packagePath:'/user/B.lgp',bindOpenOnly:true});
 assert.equal(first.status,'READY');assert.equal(second.status,'READY');
 assert.equal(first.document_id,second.document_id);assert.deepEqual(first.workflow_ref,second.workflow_ref);
 assert.deepEqual(f.events,['navigate']);
});

for (const [scenario, expectedPath] of [
  ['ordinary close', undefined],
  ['ordinary close after a successful poll', '/user/Sales.lgp'],
  ['close with replaced native identity', undefined],
  ['Save As', undefined],
  ['Save As without retained native identity', undefined],
  ['Save As without a readable filename', undefined],
  ['close without a native binding', undefined],
  ['Save As replacing the native node between preparation and closure', undefined],
  ['Save As replacing the native node observed before closure', '/user/Sales-v2.lgp'],
  ['Save As replacing the native node during the first poll', undefined],
  ['Save As started before the first poll and closed before the next', undefined],
  ['Save As replacing the native node after a successful poll', undefined],
  ['Save As replacing the native node after a poll that observed an earlier replacement', undefined],
]) test('package path on the first poll after '+scenario, async () => {
  const fixture = pageFixture({authenticated:true,workflow:true,nativeWorkflow:true});
  const url = 'http://loginom.example/app?testable=true';
  const path = '/user/Sales.lgp';
  const operationId = 'ready-to-copy';
  await fixture.page.goto(url);
  const node = fixture.tabs[0].workflowNode.ParentNode;
  node.PackageFileName = path;
  if (scenario !== 'close without a native binding') node.Package = {};
  const session = fixture.context.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.Session;
  session.IsPackageModified = async () => false;
  const save = Promise.withResolvers();
  if (scenario.startsWith('Save As started before')) session.SavePackageAs = () => save.promise;
  const prepared = await execute(fixture,{
    intent:'open_package',operationId,packagePath:path,bindOpenOnly:true,sessionId:'standalone',
  });
  assert.equal(prepared.status,'READY',JSON.stringify(prepared));
  assert.equal(prepared.native_step_owner,true);

  const read = createPackageStateReader({
    sessionId:'standalone',workspaceReady:true,targetIdentity:{loginom_build:build},
    workspacePreparation:{operation_id:operationId,state:prepared},
  },url);
  const page = { ...fixture.page, isClosed: () => false };
  const openedPackage = {documentID:prepared.document_id,workflowID:prepared.workflow_ref.workflow_id,path};
  const snapshot = () => read(page,undefined,false,false,false,{openedPackage});
  if (scenario.startsWith('Save As started before')) {
    const saving = fixture.replaceActivePackage('/user/Sales-v2.lgp');
    const pending = await snapshot();
    assert.equal(pending.open,true);
    assert.equal(pending.copy,undefined);
    save.resolve();
    await saving;
    fixture.closeActivePackage();
    assert.equal((await snapshot()).copy,undefined);
    assert.equal((await snapshot()).copy,undefined);
    return;
  }
  if (scenario.endsWith('during the first poll')) {
    session.IsPackageModified = async () => {
      await fixture.replaceActivePackage('/user/Sales-v2.lgp');
      fixture.closeActivePackage();
      return false;
    };
    assert.equal((await snapshot()).copy,undefined);
    assert.equal((await snapshot()).copy,undefined);
    return;
  }
  if (scenario.endsWith('after a successful poll')) {
    const before = await snapshot();
    assert.equal(before.open,true);
    assert.equal(before.copy?.path,path);
  }
  if (scenario.endsWith('after a poll that observed an earlier replacement')) {
    await fixture.replaceActivePackage('/user/Sales-v1.lgp');
    const before = await snapshot();
    assert.equal(before.open,true);
    assert.equal(before.copy?.path,'/user/Sales-v1.lgp');
  }
  if (scenario.includes('replacing the native node')) {
    await fixture.replaceActivePackage('/user/Sales-v2.lgp');
    assert.equal(node.PackageFileName,path);
  } else if (scenario.startsWith('Save As')) {
    await session.SavePackageAs(node.Package,'/user/Sales-v2.lgp');
    node.PackageFileName = '/user/Sales-v2.lgp';
  }
  if (scenario.endsWith('native identity')) node.Package = {};
  if (scenario.endsWith('readable filename')) Object.defineProperty(node,'PackageFileName',{
    get() {throw Error('Closed package filename is unavailable');},
  });
  if (scenario.endsWith('observed before closure')) {
    const observed = await snapshot();
    assert.equal(observed.open,true);
    assert.equal(observed.copy?.path,expectedPath);
  }
  fixture.closeActivePackage();
  const copyPaths = [];
  for (let poll=0;poll<2;poll++) {
    const observed = await snapshot();
    copyPaths.push(observed.copy?.path);
    if (expectedPath || scenario === 'ordinary close') assert.equal(observed.open,false);
    if (expectedPath) assert.equal(observed.copy.lastSave,true);
  }
  assert.deepEqual(copyPaths,[expectedPath,expectedPath]);
});

for(const situation of ['home','other-package','blank-page'])test('bindOpenOnly refuses without a package gesture: '+situation,async()=>{
  const fixture=pageFixture({authenticated:true,workflow:situation!=='home'});
  if(situation!=='blank-page')await fixture.page.goto('http://loginom.example/app?testable=true');
  if(situation==='other-package')fixture.context.bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.Node.data.node.PackageFileName='/user/A.lgp';
  const before=[...fixture.events];
  const state=await execute(fixture,{intent:'open_package',operationId:'cleanup-rebind-2',packagePath:'/user/B.lgp',timeoutMs:500,bindOpenOnly:true});
  assert.equal(state.status,'NOT_READY');assert.equal(state.effect_possible,false);
  assert.equal(state.reason,situation==='blank-page'?'DOCUMENT_LOST':'PACKAGE_NOT_ACTIVE');
  assert.deepEqual(fixture.events,before);
});

test('bindOpenOnly is limited to an exact open_package binding without login',()=>{
  const base={loginomUrl:'http://loginom.example/app',compatibility:{profile_id:'tested-ui',loginom_build:build,platform:'macos',browser:'chromium'},platform:'darwin'};
  assert.doesNotThrow(()=>makeWorkspacePrepareCode({...base,intent:'open_package',packagePath:'/user/B.lgp',bindOpenOnly:true}));
  for(const changed of [{intent:'new_draft'},{intent:'open_package',packagePath:'/user/B.lgp',allowTestLogin:true,testLoginUser:'test-account'},
    {intent:'open_package',packagePath:'/user/B.lgp',recoverOnly:true},{intent:'open_package',packagePath:'/user/B.lgp',identityOnly:true},
    {intent:'open_package',packagePath:'/user/B.lgp',bindOpenOnly:'yes'}])
    assert.throws(()=>makeWorkspacePrepareCode({...base,bindOpenOnly:true,...changed}),/bind/i);
});

test('opening from Files refuses a changed storage account before the open gesture',async()=>{
  const fixture=pageFixture({authenticated:true,workflow:true});
  const identity=await execute(fixture,{identityOnly:true});fixture.openFiles();
  const locator=fixture.page.locator;
  fixture.page.locator=selector=>{
    const control=locator(selector),click=control.click;
    control.click=async()=>{await click();if(selector.includes('btnPackagesMenu'))
      fixture.context.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.UserName='foreign';};
    return control;
  };
  const state=await execute(fixture,{intent:'open_package',operationId:'changed-account',packagePath:'/user/B.lgp',timeoutMs:500,
    storageBinding:{document_id:identity.document_id,loginom_account:'test-account',origin:'http://loginom.example',loginom_build:build}});
  assert.equal(state.reason,'STORAGE_IDENTITY_CHANGED');assert.equal(state.effect_possible,false);
  assert.equal(fixture.events.includes('open_package'),false);
});

test('a lost package opening reply reconciles the original receipt without another open',async()=>{
  const fixture=pageFixture({authenticated:true,workflow:true,loseReply:true});
  const options={intent:'open_package',operationId:'lost-open',packagePath:'/user/B.lgp',timeoutMs:500};
  const first=await execute(fixture,options);
  assert.equal(first.status,'NOT_READY');assert.equal(first.effect_possible,true);
  const reconciled=await execute(fixture,{...options,recoverOnly:true});
  assert.equal(reconciled.status,'READY');assert.equal(reconciled.package_ref.path,'/user/B.lgp');
  assert.equal(fixture.events.filter(event=>event==='open_package').length,1);
});

test('server-path continuation opens once with the original ID after a confirmed pre-open refusal',async()=>{
  const fixture=pageFixture({authenticated:true,workflow:true,refuseMenuOnce:true});
  fixture.openFiles();
  const metadata={skillRevision:'skill'};
  const request={operation_id:'uploaded-open',intent:'open_package',package_path:'/user/uploaded.lgp',workflow_ref:null};
  const continuation={metadata,request,assertAllowed(){},assertTarget(){},record:async()=>{},save:async()=>{},
    prepare:({recoverOnly})=>execute(fixture,{intent:request.intent,operationId:request.operation_id,
      packagePath:request.package_path,timeoutMs:500,recoverOnly})};
  const first=await prepareWorkspaceSession(continuation);
  assert.equal(first.reason,'PREPARATION_INTERRUPTED');assert.equal(first.effect_possible,false);
  assert.equal(metadata.workspaceReady,false);assert.equal(fixture.events.includes('open_package'),false);
  const opened=await prepareWorkspaceSession(continuation);
  assert.equal(opened.status,'READY',JSON.stringify(opened));
  assert.equal(opened.operation_id,request.operation_id);assert.equal(opened.package_ref.path,request.package_path);
  assert.equal(opened.preserved_workflows[0].graph_unchanged,true);assert.equal(metadata.workspaceReady,true);
  await prepareWorkspaceSession(continuation);
  assert.equal(fixture.events.filter(event=>event==='open_package').length,1);
  assert.equal(fixture.events.includes('create_draft'),false);
});

for(const [scenario,secret,code,expectedCode] of [
  ['ordinary code','fixture-credential-with-spaces','MENU_UNAVAILABLE','MENU_UNAVAILABLE'],
  ['bounded numeric credential','81934',81934,'[redacted]'],
  ['exponential numeric credential',(10n**21n).toString(),1e21,'[redacted]'],
  ['credential with hexadecimal spelling','0x191','NATIVE_401','NATIVE_[redacted]'],
  ['credential with zero-padded spelling','0007',7,'[redacted]'],
  ['numeric credential above safe integer range',(2n**53n).toString(),2**53,'[redacted]'],
  ['positive numeric limit','fixture-credential-with-spaces',100_000,'[redacted]'],
  ['negative numeric limit','fixture-credential-with-spaces',-100_000,'[redacted]'],
  ['small negative integer','fixture-credential-with-spaces',-99_999,-99_999],
  ['fractional numeric code','fixture-credential-with-spaces',4.25,'[redacted]'],
  ['non-finite numeric code','fixture-credential-with-spaces',Infinity,'[redacted]'],
  ['negative infinity code','fixture-credential-with-spaces',-Infinity,'[redacted]'],
  ['NaN code','fixture-credential-with-spaces',NaN,'[redacted]'],
  ['null code','fixture-credential-with-spaces',null,'[redacted]'],
  ['non-numeric code','fixture-credential-with-spaces',false,'[redacted]'],
  ['credential denial code','fixture-credential-with-spaces','ERR_INVALID_PASSWORD','ERR_INVALID_PASSWORD'],
  ['credential matching an identifier','ERR_INVALID_PASSWORD','ERR_INVALID_PASSWORD','[redacted]'],
  ['non-secret numeric code','fixture-credential-with-spaces',401,401],
  ['credential matching the diagnostic key','error','MENU_UNAVAILABLE','MENU_UNAVAILABLE'],
  ['credential command','fixture-credential-with-spaces','password = inline fixture','[credential operation omitted]'],
])test('interrupted Open keeps the masked browser cause in the private execution journal: '+scenario,async t=>{
  const directory=await mkdtemp(join(tmpdir(),'workspace-open-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const canonical=String(Number(secret));
  const alias=canonical!=='NaN' && canonical!==secret ? canonical : null;
  const fixture=pageFixture({authenticated:true});
  const locator=fixture.page.locator;
  fixture.page.locator=selector=>{
    const control=locator(selector);
    if(selector.includes('btnPackagesMenu'))control.click=async()=>{
      const number=alias ? ` as ${alias};` : '';
      throw Object.assign(Error(`Menu unavailable; ${secret};${number} PWD="local credential";\nCall log:\n  extra browser details`),
        {code});
    };
    return control;
  };
  const metadata={skillRevision:'skill',sessionId:'open-test'};
  const request={operation_id:'failed-open',intent:'open_package',package_path:'/user/saved.lgp',workflow_ref:null};
  const redactor=createRedactor([secret]);
  const state=await prepareWorkspaceSession({metadata,request,redactor,assertAllowed(){},assertTarget(){},save:async()=>{},
    record:createExecutionJournal({directory,metadata,redactor}),
    async prepare(){
      const raw=await execute(fixture,{intent:'open_package',operationId:request.operation_id,packagePath:request.package_path,captureFailure:true});
      if(alias)raw.preparation_error.stage+=' '+alias;
      return parseWorkspacePreparation({content:[{type:'text',text:'### Result\n'+JSON.stringify(raw)}]});
    }});
  assert.equal(state.reason,'PREPARATION_INTERRUPTED');
  assert.equal(state.effect_possible,false);
  assert.equal(state.phase,'workspace_entry_ready');
  assert.equal(state.preparation_error,undefined);
  assert.equal(metadata.workspacePreparation.state.preparation_error,undefined);
  const contents=await readFile(join(directory,'execution-events.jsonl'),'utf8');
  const event=JSON.parse(contents);
  assert.equal(event.event,'workspace_prepared');
  assert.equal(event.state.reason,'PREPARATION_INTERRUPTED');
  assert.equal(event.preparation_error.code,expectedCode);
  assert.equal(event.preparation_error.stage,alias?'packages_menu_click [redacted]':'packages_menu_click');
  assert.match(event.preparation_error.message,/^Menu unavailable; \[redacted\]/);
  if(alias)assert.match(event.preparation_error.message,/as \[redacted\]/);
  const diagnostic=JSON.stringify(event.preparation_error);
  for(const text of [secret,'local credential','extra browser details','inline fixture'])assert.ok(!diagnostic.includes(text));
  if(scenario==='exponential numeric credential'){
    assert.ok(!contents.includes(secret));
    assert.ok(!contents.includes(String(code)));
  }
  assert.equal(fixture.events.includes('open_package'),false);
});

test('reserved opening continuation refuses a changed original foreign graph before another gesture',async()=>{
  const fixture=pageFixture({authenticated:true,workflow:true,refuseMenuOnce:true});
  fixture.openFiles();
  const options={intent:'open_package',operationId:'refused-open',packagePath:'/user/uploaded.lgp',timeoutMs:500};
  const first=await execute(fixture,options);
  assert.equal(first.reason,'PREPARATION_INTERRUPTED');assert.equal(first.effect_possible,false);
  fixture.tabs[0].graph.innerHTML='changed';
  const events=fixture.events.slice();
  const continued=await execute(fixture,options);
  assert.equal(continued.reason,'FOREIGN_WORKFLOW_CHANGED');assert.equal(continued.effect_possible,false);
  assert.deepEqual(fixture.events,events);
});

test('an uncertain preparation reply cannot restart opening from a reserved browser receipt',async()=>{
  const fixture=pageFixture({authenticated:true,workflow:true,refuseMenuOnce:true});
  const metadata={skillRevision:'skill'};
  const request={operation_id:'unknown-open',intent:'open_package',package_path:'/user/uploaded.lgp',workflow_ref:null};
  const continuation={metadata,request,assertAllowed(){},assertTarget(){},record:async()=>{},save:async()=>{},
    prepare:async({recoverOnly})=>{
      const state=await execute(fixture,{intent:request.intent,operationId:request.operation_id,
        packagePath:request.package_path,timeoutMs:500,recoverOnly});
      if(!recoverOnly)throw new Error('preparation reply lost');
      return state;
    }};
  await assert.rejects(prepareWorkspaceSession(continuation),/preparation reply lost/);
  assert.equal(metadata.workspacePreparation.effect_possible,true);
  const events=fixture.events.slice();
  const reconciled=await prepareWorkspaceSession(continuation);
  assert.equal(reconciled.reason,'PREVIOUS_ATTEMPT_NOT_COMPLETED');assert.equal(reconciled.effect_possible,true);
  assert.equal(metadata.workspaceReady,false);assert.deepEqual(fixture.events,events);
});

for (const address of ['https://app.loginom.ai', 'https://app.loginom.ai/app/', 'https://app.loginom.ai/?lang=ru&testable=false', 'https://private.example/custom/?lang=ru', 'https://private.example/app']) {
  test('private login and preparation share the canonical address: '+address, async () => {
    const fixture=pageFixture();
    await loginPage(fixture.page,{url:address,username:'test-account',password:''});
    const state=await execute(fixture,{loginomUrl:loginomAddress(address)});
    assert.equal(state.status,'READY');
    assert.equal(state.authenticated,true);
    assert.equal(fixture.events.filter(event=>event==='navigate').length,1);
    assert.equal(fixture.events.filter(event=>event==='login').length,1);
    assert.equal(fixture.events.filter(event=>event==='create_draft').length,1);
    assert.equal(new URL(fixture.page.url()).searchParams.get('testable'),'true');
  });
}

test('public /app preparation accepts the page after its trailing-slash redirect', async () => {
  const fixture=pageFixture();
  const goto=fixture.page.goto;
  fixture.page.goto=async value=>{
    const url=new URL(value);
    if(url.origin==='https://app.loginom.ai' && url.pathname==='/app')url.pathname='/app/';
    await goto(url.href);
  };
  const address='https://app.loginom.ai/app?lang=ru';
  await loginPage(fixture.page,{url:address,username:'test-account',password:''});
  const state=await execute(fixture,{loginomUrl:loginomAddress(address)});
  assert.equal(state.status,'READY',JSON.stringify(state));
  assert.equal(state.authenticated,true);
  assert.equal(fixture.events.filter(event=>event==='create_draft').length,1);
  assert.equal(new URL(fixture.page.url()).searchParams.get('lang'),'ru');
  assert.equal(new URL(fixture.page.url()).searchParams.get('testable'),'true');
  assert.equal(loginomAddress('https://private.example/app'),'https://private.example/app?testable=true');
});

test('prepared login rejects a foreign path or origin before creating a draft', async () => {
  for (const address of ['https://app.loginom.ai/foreign/', 'https://other.example/app/', 'http://app.loginom.ai/app/', 'https://app.loginom.ai/app-other/']) {
    const fixture=pageFixture();
    await loginPage(fixture.page,{url:'https://app.loginom.ai',username:'test-account',password:''});
    await fixture.page.goto(address);
    const state=await execute(fixture,{loginomUrl:loginomAddress('https://app.loginom.ai')});
    assert.equal(state.reason,'FOREIGN_PAGE');
    assert.equal(state.effect_possible,false);
    assert.ok(!fixture.events.includes('create_draft'));
  }
});

test('operator test login and authenticated normal preparation reach the same workspace contract', async () => {
  const replay = pageFixture();
  const normal = pageFixture({ authenticated: true });
  const replayState = await execute(replay, { allowTestLogin: true, testLoginUser: 'test-account' });
  const normalState = await execute(normal);
  assert.equal(replayState.status, 'READY');
  assert.equal(normalState.status, 'READY');
  assert.equal(replayState.workflow_ref.prefix, normalState.workflow_ref.prefix);
  assert.notEqual(replayState.workflow_ref.workflow_id, normalState.workflow_ref.workflow_id);
  assert.equal(replayState.workflow_ref.prefix, 'MF;TF-2');
  assert.equal(normalState.target.loginom_build, build);
  assert.ok(replay.events.includes('login'));
  assert.ok(replay.events.some(event=>event.fill==='test-account'));
  assert.ok(!replay.events.some(event=>event.fill==='user'));
  assert.ok(!normal.events.includes('login'));
});

test('an incompatible UI is rejected before login or draft creation', async () => {
  const fixture = pageFixture({ actualBuild: '8.0.0' });
  const state = await execute(fixture, { allowTestLogin: true, testLoginUser: 'test-account' });
  assert.equal(state.status, 'INCOMPATIBLE');
  assert.deepEqual(fixture.events, ['navigate']);
});

test('an incompatible operating system is rejected before any browser call', async () => {
  const fixture = pageFixture({ authenticated: true });
  await assert.rejects(execute(fixture, { platform: 'linux' }), /platform\/browser/);
  assert.deepEqual(fixture.events, []);
});

test('new preparation creates its own draft and preserves the existing workflow', async () => {
  const fixture = pageFixture({ authenticated: true, workflow: true });
  const state = await execute(fixture);
  assert.equal(state.created_draft, true);
  assert.equal(fixture.tabs.length, 2);
  assert.equal(state.preserved_workflows[0].graph_unchanged, true);
});

test('only a fully prepared workspace can admit action mutations', () => {
  for (const metadata of [{}, { skillRevision: 'skill' }, { workspaceReady: true },
    { skillRevision: 'skill', workspaceReady: true }]) assert.throws(() => requirePreparedWorkspace(metadata), /NOT_READY/);
  requirePreparedWorkspace({ skillRevision: 'skill', workspaceReady: true, targetIdentity: { loginom_build: build } });
  assert.throws(() => parseWorkspacePreparation({ content: [{ type: 'text', text: '{"status":"READY"}' }] }), /no verified/);
  assert.throws(() => makeWorkspacePrepareCode({ loginomUrl: 'http://loginom.example/?token=secret' }), /credential-free/);
});

test('preparation failure cannot admit a queued action before durable readiness', async () => {
  for (const failure of ['record', 'save']) {
    const metadata = { skillRevision: 'skill' };
    const gate = createSerialGate();
    const events = [];
    const preparing = gate(() => prepareWorkspaceSession({ metadata,
      assertAllowed() {}, assertTarget() {},
      async prepare() { return { status: 'READY', target: { loginom_build: build }, workflow_ref: { prefix: 'MF;TF-1' } }; },
      async record() { events.push('record'); if (failure === 'record') throw new Error('disk failure'); },
      async save() { events.push('save'); throw new Error('disk failure'); },
    }));
    const action = gate(() => requirePreparedWorkspace(metadata));
    await assert.rejects(preparing, /disk failure/);
    await assert.rejects(action, /NOT_READY/);
    assert.equal(metadata.workspaceReady, false);
    assert.deepEqual(events, failure === 'record' ? ['record'] : ['record', 'save']);
  }
});

test('pending-operation guard prevents preparation from mutating a workspace', async () => {
  const metadata = { skillRevision: 'skill', workspaceReady: true, targetIdentity: { loginom_build: build } };
  let calls = 0;
  await assert.rejects(prepareWorkspaceSession({ metadata,
    assertAllowed() { throw new Error('pending operation'); },
    prepare() { calls++; }, record() { calls++; }, save() { calls++; },
  }), /pending operation/);
  assert.equal(calls, 0);
  assert.equal(metadata.workspaceReady, true);
});

test('automatic test login requires an explicit account', async () => {
  const fixture=pageFixture();
  await assert.rejects(()=>execute(fixture,{allowTestLogin:true}),/explicit Loginom account/);
  assert.deepEqual(fixture.events,[]);
});


test('repeat preparation preserves an existing workspace and never navigates or clears readiness', async () => {
  const metadata={skillRevision:'skill',workspaceReady:true,targetIdentity:{loginom_build:build},workflowRef:{prefix:'MF;TF-1'}};
  const before=structuredClone(metadata);let effects=0;
  await assert.rejects(prepareWorkspaceSession({metadata,assertAllowed(){},
    prepare(){effects++;},assertTarget(){effects++;},record(){effects++;},save(){effects++;}}),/already prepared/);
  assert.equal(effects,0);assert.deepEqual(metadata,before);
  requirePreparedWorkspace(metadata);
});

test('lost creation response and repeated ID reconcile one exact draft', async () => {
  const fixture=pageFixture({authenticated:true,workflow:true,loseReply:true});
  const first=await execute(fixture);
  assert.equal(first.status,'NOT_READY');assert.equal(first.effect_possible,true);
  const recovered=await execute(fixture,{recoverOnly:true});
  assert.equal(recovered.status,'READY');assert.equal(recovered.replayed,true);
  const again=await execute(fixture);
  assert.equal(again.workflow_ref.tab_tid,recovered.workflow_ref.tab_tid);
  assert.equal(fixture.events.filter(e=>e==='create_draft').length,1);
  assert.equal(fixture.tabs.length,2);
});

test('operation identity cannot be reused for a different task or package', async () => {
  const fixture=pageFixture({authenticated:true});await execute(fixture);
  const state=await execute(fixture,{sessionId:'other'});
  assert.equal(state.reason,'OPERATION_CONFLICT');assert.equal(fixture.tabs.length,1);
  assert.match(state.message,/nothing was opened.*NEW operation_id, or without one/);
  assert.equal(state.next_step.new_operation_id_required,true);
});

test('a preparation refused for its used ID gives way to the same request under a new one',async()=>{
  const draft={operation_id:'used',intent:'new_draft',package_path:null,workflow_ref:null},saved={...draft,intent:'open_package',package_path:'/test/Saved.lgp'};
  const ready={status:'READY',effect_possible:true,created_draft:true,authenticated:true,target:{},workflow_ref:{}};
  const metadata={skillRevision:'skill'},answers=[ready,ready,{...ready,status:'NOT_READY',reason:'OPERATION_CONFLICT',effect_possible:false,created_draft:false},ready];
  const run=request=>prepareWorkspaceSession({metadata,request,assertAllowed(){},assertTarget(){},record:async()=>{},save:async()=>{},prepare:async()=>structuredClone(answers.shift())});
  await run(draft);
  // The session knows its last ID, the page all of them.
  await assert.rejects(run(saved),/operation_id used already belongs to another preparation.*NEW operation_id, or without one/);
  assert.equal(metadata.workspaceReady,true);
  await run({...saved,operation_id:'opened'});
  assert.equal((await run(draft)).reason,'OPERATION_CONFLICT');
  assert.equal((await run({...draft,operation_id:'new'})).status,'READY');
  assert.equal(answers.length,0);
});

test('lost browser receipt cannot recreate a nonpersistent draft', async () => {
  const fixture=pageFixture({authenticated:true});await execute(fixture);
  runInContext('globalThis.__loginomDockPreparationV1 = undefined',fixture.context);
  const state=await execute(fixture,{recoverOnly:true});
  assert.equal(state.reason,'RECEIPT_LOST');assert.equal(fixture.tabs.length,1);
});

test('strict preparation rejects a retained foreign graph change and then a closed draft', async()=>{
  const fixture=pageFixture({authenticated:true,workflow:true});
  await execute(fixture);
  fixture.tabs[0].graph.innerHTML='foreign change';
  assert.equal((await execute(fixture,{recoverOnly:true})).reason,'FOREIGN_WORKFLOW_CHANGED');
  fixture.tabs.pop();
  assert.equal((await execute(fixture,{recoverOnly:true})).reason,'WORKFLOW_LOST');
});

for(const [edit, apply] of [
  ['add a node',t=>{t.graph.innerHTML+=' <node id="manual"/>'; }],
  ['move a node',t=>{t.graph.innerHTML=t.graph.innerHTML.replace('x="1"','x="4"');}],
  ['rename a node',t=>{t.graph.innerHTML=t.graph.innerHTML.replace('Source','Renamed');}],
  ['remove a link',t=>{t.graph.innerHTML=t.graph.innerHTML.replace('<link from="source" to="target"/>','');}],
  ['reconnect a link',t=>{t.graph.innerHTML=t.graph.innerHTML.replace('to="target"','to="agent"');}],
  ['delete an agent node',t=>{t.graph.innerHTML=t.graph.innerHTML.replace('<node id="agent"/>','');}],
  ['change a parameter visible on the canvas',t=>{
    t.model.FDiagram.settings={threshold:10};
    t.graph.innerHTML=t.graph.innerHTML.replace('param="old"','param="new"');
  }],
  ['save the package',t=>{
    t.workflowNode.ParentNode.PackageFileName='user/manual.lgp';
    t.workflowNode.ParentNode.PackageName='Manual';
    t.crumbs[2].textContent='Manual';
  }],
])test('verified dock_prepare observes a manual edit between steps: '+edit, async()=>{
  const fixture=pageFixture({authenticated:true,nativeWorkflow:true});
  const first=await execute(fixture);
  const tab=fixture.tabs[0];
  tab.model.FDiagram.settings={threshold:5};
  tab.graph.innerHTML='<node id="source" x="1">Source</node><node id="target" param="old"/><node id="agent"/><link from="source" to="target"/>';
  const request={intent:'existing_workflow',operationId:'step',workflowRef:{...first.workflow_ref,document_id:first.document_id}};
  const step=await execute(fixture,request);
  assert.equal(step.status,'READY');
  apply(tab);
  const remainingGraph=tab.graph.innerHTML;
  const later=await execute(fixture,{...request,refreshVerified:true,recoverOnly:true});
  assert.equal(later.status,'READY',later.reason);
  assert.equal(later.workflow_ref.workflow_id,first.workflow_ref.workflow_id);
  assert.equal(tab.graph.innerHTML,remainingGraph);
  assert.equal(later.package_ref.path,edit==='save the package'?'/user/manual.lgp':null);
  if(edit==='save the package')assert.equal(later.workflow_ref.navigation_path[2].label,'Manual');
  assert.equal(fixture.events.filter(e=>e==='create_draft').length,1);
});

test('package schema observes unsaved graph edits and keeps native node and port GUIDs without gestures', async()=>{
  const fixture=pageFixture({authenticated:true,nativeWorkflow:true});
  const prepared=await execute(fixture);
  const tab=fixture.tabs.at(-1);
  const shapes=new Map(), elements=[];
  const add=(guid,label,direction,portGuid)=>{
    const cell={geometry:{x:60,y:80}};
    const node={FGuid:guid,FIconCls:'bg-vendor-icon-calcdata',FCell:cell};
    const port={FGuid:portGuid,data:{},parent:node,FType:direction==='Input'?0:1,FSubType:1,
      FCell:{parent:cell,visible:true}};
    node.FPorts=[{FCollection:[port]}];
    node.FLabel={parent:node,FCell:{parent:cell,visible:false},FRawValue:label};
    const prefix=prepared.workflow_ref.prefix+';Graph;';
    const body=()=>prefix+node.FLabel.FRawValue;
    const shape=tid=>({getAttribute:tid,getBoundingClientRect:()=>({width:10,height:10})});
    const insert=(cell,tid)=>{
      const entry=shape(tid);
      elements.push(entry);
      shapes.set(cell,{shape:{node:entry}});
    };
    insert(cell,body);
    insert(port.FCell,()=>body()+';'+direction+'_Data-0');
    return node;
  };
  const source=add('48FC4BE7-DCBE-4621-91D7-86D822FD3292','Source','Output','source-port');
  const target=add('320790e8-3d1c-4612-b1b3-86c025cddb81','Submodel output','Input','target-port');
  target.FIconCls='bg-vendor-icon-nullvendor';
  target.FCell.geometry.x=480;
  const query=fixture.context.document.querySelectorAll;
  fixture.context.document.querySelectorAll=selector=>{
    if(selector==='[role="dialog"],.bg-mask-message,.x-mask-msg')return query('[role="dialog"]');
    return [...query(selector),...elements.filter(element=>selector==='[data-tid='+JSON.stringify(element.getAttribute())+']')];
  };
  Object.assign(tab.model,{FCreateDraggedNodeStarted:false,FDraggingOverGraph:false});
  Object.assign(tab.model.FDiagram,{FIsSubmodel:true,GenericOutputNode:target,FNodes:{FCollection:[source,target]},FLinks:{FCollection:[{
    FSourcePort:source.FPorts[0].FCollection[0],FTargetPort:target.FPorts[0].FCollection[0],
  }]}});
  tab.graph.contains=element=>elements.includes(element);
  tab.graph.querySelectorAll=()=>elements;
  tab.model.FDiagram.FmxGraph.view={getState:cell=>shapes.get(cell)};
  const events=[...fixture.events];
  const snapshot=async()=>{
    const read=runInNewContext(makeWorkspaceStepCode({loginomUrl:'http://loginom.example/app',build,
      sessionId:'standalone',workflowRef:{...prepared.workflow_ref,document_id:prepared.document_id},
      readGraph,types:NODE_TYPES,snapshotDetails:true}));
    return JSON.parse(JSON.stringify((await read(fixture.page)).output.snapshot??null));
  };
  const before=await snapshot();
  source.FLabel.FRawValue='Renamed';
  source.FCell.geometry.x=120;
  const after=await snapshot();
  assert.equal(after.name,'Draft');
  assert.equal(after.document,prepared.document_id);
  assert.equal(after.workflow,prepared.workflow_ref.workflow_id);
  assert.deepEqual(after.nodes.map(n=>n.guid),before.nodes.map(n=>n.guid));
  assert.deepEqual(after.nodes.find(n=>n.guid===source.FGuid),{
    guid:source.FGuid,label:'Renamed',type:'transform.calculator',position:{x:120,y:80},
    ports:[{direction:'output',index:0,name:'Output_Data-0',kind:'data',guid:'source-port'}],
  });
  assert.deepEqual(after.links,before.links);
  assert.deepEqual(after.links,[{source:source.FGuid,output:'source-port',target:target.FGuid,input:'target-port'}]);
  const outputBoundary=after.nodes.find(node=>node.guid===target.FGuid);
  assert.equal(outputBoundary.boundary_role,'output');
  assert.deepEqual(outputBoundary.position,{x:480,y:80});
  fixture.setBlocked(true);
  assert.equal(await snapshot(),null);
  fixture.setBlocked(false);
  fixture.openFiles();
  assert.equal(await snapshot(),null);
  fixture.activate(tab);
  const main=fixture.context.bg.app.Application.FInstance.FMainForm;
  main.FMapTree.FServerConnection.Session={};
  assert.equal(await snapshot(),null);
  assert.deepEqual(fixture.events,events);
});

test('repeat dock_prepare accepts a manually saved draft with the same native owner', async()=>{
  const fixture=pageFixture({authenticated:true,nativeWorkflow:true});
  const first=await execute(fixture);
  fixture.tabs[0].workflowNode.ParentNode.PackageFileName='user/manual.lgp';
  const second=await execute(fixture,{refreshVerified:true,recoverOnly:true});
  assert.equal(second.status,'READY',second.reason);
  assert.equal(second.workflow_ref.workflow_id,first.workflow_ref.workflow_id);
  assert.equal(second.package_ref.path,'/user/manual.lgp');
  assert.equal(fixture.events.filter(e=>e==='create_draft').length,1);
});

test('state check reads the native dirty flag and requests a graph without rebinding ports',async()=>{
  const fixture=pageFixture({authenticated:true,nativeWorkflow:true});
  const first=await execute(fixture);
  const main=fixture.context.bg.app.Application.FInstance.FMainForm,card=main.Items.Workspace.getActiveTab();
  main.Items.Workspace.getActiveTab=()=>card;
  const pkg=fixture.tabs[0].workflowNode.ParentNode;
  pkg.Package={};pkg.HasRunningNodes=()=>false;pkg.PackageFileName='user/scenario.lgp';
  let dirtyReads=0, graphReads=0;
  main.FMapTree.FServerConnection.Session.IsPackageModified=async proxy=>{
    assert.equal(proxy,pkg.Package);dirtyReads++;return true;
  };
  const readStep=runInNewContext(makeWorkspaceStepCode({loginomUrl:'http://loginom.example/app',build,
    sessionId:'standalone',workflowRef:{...first.workflow_ref,document_id:first.document_id},types:{},inspectState:true,
    readGraph:async(_page,options)=>{
      check(options);return {complete:true};
    }}),{check:options=>{assert.equal(options.read_only,true);graphReads++;}});
  const result=await readStep(fixture.page);
  assert.equal(result.effect_possible,false);
  assert.equal(result.output.modified,true);
  assert.equal(result.output.package_ref.path,'/user/scenario.lgp');
  assert.equal(result.output.graph.complete,true);
  assert.equal(dirtyReads,1);assert.equal(graphReads,1);
  assert.equal(fixture.events.filter(event=>event==='create_draft').length,1);
});

test('new Apply preflight reads manual Save navigation without replacing the issued preparation', async()=>{
  const fixture=pageFixture({authenticated:true,nativeWorkflow:true});
  const first=await execute(fixture);
  const tab=fixture.tabs[0],workflowRef={...first.workflow_ref,document_id:first.document_id};
  const readStep=runInNewContext(makeWorkspaceStepCode({loginomUrl:'http://loginom.example/app',build,sessionId:'standalone',
    workflowRef,types:{},readGraph:async()=>{throw Error('No retained ports to refresh');}}));
  tab.workflowNode.ParentNode.PackageFileName='user/manual.lgp';
  tab.crumbs[2].textContent='Manual Save';
  for(let index=0;index<2;index++){
    const outcome=await readStep(fixture.page);
    assert.equal(outcome.status,'SUCCEEDED');
    assert.equal(outcome.effect_possible,false);
    assert.equal(outcome.output.workflow_ref.navigation_path[2].label,'Manual Save');
    assert.equal(outcome.output.package_ref.path,'/user/manual.lgp');
  }
  const prepared=await execute(fixture,{intent:'existing_workflow',operationId:'publish-current',workflowRef});
  assert.equal(prepared.status,'READY',prepared.reason);
  assert.equal(prepared.workflow_ref.navigation_path[2].label,'Manual Save');
  const recovered=await execute(fixture,{intent:'existing_workflow',operationId:'publish-current',workflowRef,recoverOnly:true});
  assert.equal(recovered.status,'READY',recovered.reason);
  assert.equal(recovered.replayed,true);
  assert.equal(fixture.events.filter(e=>e==='create_draft').length,1);
});

for(const [fault,reason,change] of [
  ['native workflow','WORKFLOW_CHANGED',({fixture,tab})=>{tab.workflowNode=Object.assign(
    new fixture.context.bg.app.WorkFlowTreeNode(),{ParentNode:tab.workflowNode.ParentNode});}],
  ['native package','WORKFLOW_CHANGED',({fixture,tab})=>{tab.workflowNode.ParentNode=new fixture.context.bg.app.PackageTreeNode('/user/other.lgp');}],
  ['unbound breadcrumb','WORKFLOW_CHANGED',({fixture})=>{fixture.context.Ext.getCmp=()=>null;}],
  ['breadcrumb native owner','WORKFLOW_CHANGED',({fixture,tab})=>{
    fixture.context.Ext.getCmp=()=>({el:{dom:tab.crumbs.at(-1)},_node:{data:{node:{}}}});
  }],
  ['server session','WORKFLOW_CHANGED',({connection})=>{connection.Session={};}],
  ['remote session','WORKFLOW_CHANGED',({connection})=>{connection.FRemoteSession={};}],
  ['local session','WORKFLOW_CHANGED',({connection})=>{connection.FSession={};}],
  ['account','WORKFLOW_CHANGED',({connection})=>{connection.UserName='other';}],
  ['disconnect','WORKFLOW_CHANGED',({connection})=>{connection.Connected=false;}],
  ['reconnect','WORKFLOW_CHANGED',({main})=>{main.FReconnecting=true;}],
  ['connection object','WORKFLOW_CHANGED',({main,connection})=>{main.FMapTree.FServerConnection={...connection};}],
  ['connection absent','WORKFLOW_CHANGED',({main})=>{delete main.FMapTree.FServerConnection;}],
  ['origin','WORKFLOW_LOST',({fixture})=>{fixture.context.location.origin='https://other.test';}],
  ['path','WORKFLOW_LOST',({fixture})=>{fixture.context.location.pathname='/other';}],
  ['build','WORKFLOW_LOST',({fixture})=>{fixture.context.bg.app.Version='different';}],
  ['document object','WORKFLOW_LOST',({state})=>{state.document={};}],
  ['document id','WORKFLOW_LOST',({state})=>{state.id='other';}],
  ['tab element with same tid','WORKFLOW_LOST',({fixture,tab})=>{
    const query=fixture.context.document.querySelectorAll;
    fixture.context.document.querySelectorAll=q=>q==='[data-tid='+JSON.stringify(tab.tid)+']'?[{...tab}]:query(q);
  }],
  ['duplicate tab tid','WORKFLOW_LOST',({fixture,tab})=>{fixture.tabs.push({...tab});}],
  ['different receipt tab','WORKFLOW_CHANGED',({state,tab})=>{state.receipts.set('other',{...state.receipts.get('prepare'),tab:{...tab}});}],
  ['different receipt package','WORKFLOW_CHANGED',({state})=>{state.receipts.set('other',{...state.receipts.get('prepare'),packageNode:{}});}],
  ['different receipt owner','WORKFLOW_CHANGED',({state})=>{state.receipts.set('other',{...state.receipts.get('prepare'),stepWorkflowNode:{}});}],
  ['different receipt session','WORKFLOW_CHANGED',({state})=>{
    const receipt=state.receipts.get('prepare');
    state.receipts.set('other',{...receipt,request:JSON.stringify({...JSON.parse(receipt.request),session:'other'})});
  }],
  ['active blocker','UNAVAILABLE',({fixture})=>fixture.setBlocked(true)],
  ['inactive tab','INACTIVE',({fixture})=>fixture.activate(fixture.tabs[0])],
])test('new Apply preflight refuses or defers '+fault,async()=>{
  const fixture=pageFixture({authenticated:true,workflow:true,nativeWorkflow:true});
  const first=await execute(fixture);
  const tab=fixture.tabs.at(-1),workflowRef={...first.workflow_ref,document_id:first.document_id};
  const readStep=runInNewContext(makeWorkspaceStepCode({loginomUrl:'http://loginom.example/app',build,sessionId:'standalone',
    workflowRef,types:{},readGraph:async()=>{throw Error('Foreign owner must be refused before the graph read');}}));
  tab.crumbs[2].textContent='Manual Save';
  assert.equal((await readStep(fixture.page)).output.status,'READY');
  const main=fixture.context.bg.app.Application.FInstance.FMainForm;
  const state=fixture.context.__loginomDockPreparationV1;
  change({fixture,tab,main,state,connection:main.FMapTree.FServerConnection});
  const outcome=await readStep(fixture.page);
  assert.equal(outcome.effect_possible,false);
  assert.equal(outcome.output.reason??outcome.output.status,reason);
  if(outcome.output.reason)assert.equal(outcome.output.status,'NOT_READY');
});

for(const useNewId of [false,true])test('Prepare returns to a manually saved inactive scenario '+(useNewId?'with a new id':'with the original id'),async()=>{
  const fixture=pageFixture({authenticated:true,workflow:true,nativeWorkflow:true});
  const metadata={skillRevision:'skill'};
  const run=request=>prepareWorkspaceSession({metadata,request,assertAllowed(){},assertTarget(){},record:async()=>{},save:async()=>{},
    prepare:options=>execute(fixture,{...options,intent:request.intent,workflowRef:request.workflow_ref,operationId:request.operation_id})});
  const request={operation_id:'prepare',intent:'new_draft',workflow_ref:null};
  const first=await run(request);
  const tab=fixture.tabs.at(-1);
  tab.workflowNode.ParentNode.PackageFileName='/user/manual.lgp';
  tab.crumbs[2].textContent='Manual Save';
  fixture.tabs[0].graph.innerHTML='manual change before the step';
  fixture.activate(fixture.tabs[0]);
  const result=await run(useNewId?{operation_id:'return',intent:'existing_workflow',
    workflow_ref:{...first.workflow_ref,document_id:first.document_id}}:request);
  assert.equal(result.status,'READY',result.reason);
  assert.equal(result.package_ref.path,'/user/manual.lgp');
  assert.equal(result.workflow_ref.workflow_id,first.workflow_ref.workflow_id);
  assert.equal(result.workflow_ref.navigation_path[2].label,'Manual Save');
  assert.equal(fixture.events.filter(e=>e==='create_draft').length,1);
});

for(const useNewId of [false,true])test('Prepare refresh refuses a foreign package before any tab click '+(useNewId?'with a new id':'with the original id'),async()=>{
  const fixture=pageFixture({authenticated:true,nativeWorkflow:true});
  const first=await execute(fixture);
  const tab=fixture.tabs[0];
  tab.workflowNode.ParentNode=new fixture.context.bg.app.PackageTreeNode('/user/other.lgp');
  const locator=fixture.page.locator;
  let clicks=0;
  fixture.page.locator=selector=>{
    const control=locator(selector);
    return {...control,click:async(...args)=>{if(selector.includes(tab.tid))clicks++;await control.click(...args);}};
  };
  const result=await execute(fixture,useNewId?{operationId:'other',intent:'existing_workflow',
    workflowRef:{...first.workflow_ref,document_id:first.document_id}}:{refreshVerified:true,recoverOnly:true});
  assert.equal(result.reason,'WORKFLOW_CHANGED');
  assert.equal(clicks,0);
});

test('foreign edit while an existing workflow is being activated still refuses', async()=>{
  const fixture=pageFixture({authenticated:true,workflow:true,nativeWorkflow:true});
  const first=await execute(fixture);
  const second=await execute(fixture,{operationId:'another-draft'});
  fixture.tabs[1].crumbs[2].textContent='Manual Save before activation';
  const locator=fixture.page.locator;
  fixture.page.locator=selector=>{
    const control=locator(selector), click=control.click;
    control.click=async(...args)=>{
      await click(...args);
      if(selector.includes(first.workflow_ref.tab_tid))fixture.tabs.at(-1).graph.innerHTML='<node id="foreign"/>';
    };
    return control;
  };
  const state=await execute(fixture,{intent:'existing_workflow',operationId:'return',workflowRef:{...first.workflow_ref,document_id:first.document_id}});
  assert.notEqual(second.workflow_ref.workflow_id,first.workflow_ref.workflow_id);
  assert.equal(state.reason,'FOREIGN_WORKFLOW_CHANGED');
});

test('a lost inactive Prepare activation reply reconciles the original click once',async()=>{
  const fixture=pageFixture({authenticated:true,workflow:true,nativeWorkflow:true});
  const first=await execute(fixture);
  const target=fixture.tabs[1];
  target.crumbs[2].textContent='Manual Save';
  fixture.activate(fixture.tabs[0]);
  const locator=fixture.page.locator;
  let clicks=0;
  fixture.page.locator=selector=>{
    const control=locator(selector);
    return {...control,click:async(...args)=>{
      if(selector.includes(first.workflow_ref.tab_tid)&&++clicks===1)throw Error('lost activation reply');
      await control.click(...args);
    }};
  };
  const request={intent:'existing_workflow',operationId:'return',workflowRef:{...first.workflow_ref,document_id:first.document_id},timeoutMs:500};
  const interrupted=await execute(fixture,request);
  assert.equal(interrupted.reason,'PREPARATION_INTERRUPTED');
  assert.equal(interrupted.effect_possible,true);
  assert.equal(target.classList.contains('x-tab-active'),false);
  assert.equal((await execute(fixture,{...request,operationId:'foreign'})).reason,'OPERATION_CONFLICT');
  // The original click settles after the retry has already observed the inactive tab.
  fixture.page.waitForTimeout=async()=>fixture.activate(target);
  const recovered=await execute(fixture,{...request,recoverOnly:true});
  assert.equal(recovered.status,'READY',recovered.reason);
  assert.equal(recovered.workflow_ref.navigation_path[2].label,'Manual Save');
  assert.equal(clicks,1);
});

for(const change of ['owner','package'])for(const rebindReceipt of [false,true])test(
  'Prepare rechecks the reserved '+change+' after the activation click'+(rebindReceipt?' even when the receipt also changes':''),async()=>{
  const fixture=pageFixture({authenticated:true,workflow:true,nativeWorkflow:true});
  const first=await execute(fixture);
  const target=fixture.tabs[1];
  if(rebindReceipt)target.crumbs[2].textContent='Manual Save';
  fixture.activate(fixture.tabs[0]);
  const locator=fixture.page.locator;
  fixture.page.locator=selector=>{
    const control=locator(selector);
    return {...control,click:async(...args)=>{
      await control.click(...args);
      if(!selector.includes(target.tid))return;
      // Even a receipt that agrees with the live state cannot replace the
      // owner captured by the original reservation.
      const {bg:{app},__loginomDockPreparationV1:state}=fixture.context;
      const receipt=state.receipts.get('prepare');
      if(change==='owner'){
        target.workflowNode=Object.assign(new app.WorkFlowTreeNode(),{ParentNode:receipt.packageNode});
        if(rebindReceipt)receipt.stepWorkflowNode=target.workflowNode;
      }else{
        target.workflowNode.ParentNode=new app.PackageTreeNode('/user/other.lgp');
        if(rebindReceipt)receipt.packageNode=target.workflowNode.ParentNode;
      }
    }};
  };
  const result=await execute(fixture,{intent:'existing_workflow',operationId:'return',
    workflowRef:{...first.workflow_ref,document_id:first.document_id},timeoutMs:500});
  assert.equal(result.status,'NOT_READY');
  assert.equal(result.reason,rebindReceipt?'FOREIGN_WORKFLOW_CHANGED':'WORKFLOW_CHANGED');
  assert.equal(result.effect_possible,true);
});

test('a READY Prepare releases the reservation for the next inactive activation',async()=>{
  const fixture=pageFixture({authenticated:true,workflow:true,nativeWorkflow:true});
  const first=await execute(fixture);
  const target=fixture.tabs[1];
  target.crumbs[2].textContent='Manual Save';
  const activate=async (operationId,prepared)=>{
    fixture.activate(fixture.tabs[0]);
    const result=await execute(fixture,{intent:'existing_workflow',operationId,
      workflowRef:{...prepared.workflow_ref,document_id:prepared.document_id}});
    assert.equal(result.status,'READY',result.reason);
    assert.equal(result.workflow_ref.workflow_id,first.workflow_ref.workflow_id);
    assert.equal(target.classList.contains('x-tab-active'),true);
    return result;
  };
  const returned=await activate('return',first);
  await activate('return-again',returned);
  assert.equal(fixture.events.filter(event=>event==='create_draft').length,1);
});

test('Prepare activation preserves a conflicting receipt that appears after lookup',async()=>{
  const fixture=pageFixture({authenticated:true,workflow:true,nativeWorkflow:true});
  const first=await execute(fixture);
  fixture.tabs[1].crumbs[2].textContent='Manual Save';
  fixture.activate(fixture.tabs[0]);
  const locator=fixture.page.locator,foreign={phase:'reserved',request:'foreign'};
  fixture.page.locator=selector=>{
    const control=locator(selector);
    return {...control,click:async(...args)=>{
      await control.click(...args);
      if(selector.includes(first.workflow_ref.tab_tid))
        fixture.context.__loginomDockPreparationV1.receipts.set('return',foreign);
    }};
  };
  const result=await execute(fixture,{intent:'existing_workflow',operationId:'return',
    workflowRef:{...first.workflow_ref,document_id:first.document_id}});
  assert.equal(result.reason,'OPERATION_CONFLICT');
  assert.equal(fixture.context.__loginomDockPreparationV1.receipts.get('return'),foreign);
});

test('a hard blocker during the inactive Prepare activation keeps the click unresolved',async()=>{
  const fixture=pageFixture({authenticated:true,workflow:true,nativeWorkflow:true});
  const first=await execute(fixture);
  fixture.tabs[1].crumbs[2].textContent='Manual Save';
  fixture.activate(fixture.tabs[0]);
  const locator=fixture.page.locator;
  fixture.page.locator=selector=>{
    const control=locator(selector);
    return {...control,click:async(...args)=>{
      await control.click(...args);
      if(selector.includes(first.workflow_ref.tab_tid))fixture.setBlocked(true);
    }};
  };
  const result=await execute(fixture,{intent:'existing_workflow',operationId:'return',
    workflowRef:{...first.workflow_ref,document_id:first.document_id}});
  assert.equal(result.reason,'NATIVE_MESSAGE_BOX_BLOCKED');
  assert.equal(result.effect_possible,true);
});

test('an active blocker cannot click or retire a verified Prepare refresh anchor',async()=>{
  const fixture=pageFixture({authenticated:true,nativeWorkflow:true});
  const request={operation_id:'prepare',intent:'new_draft',workflow_ref:null};
  const metadata={skillRevision:'skill'};
  const run=()=>prepareWorkspaceSession({metadata,request,assertAllowed(){},assertTarget(){},record:async()=>{},save:async()=>{},
    prepare:options=>execute(fixture,{...options,timeoutMs:250})});
  const first=await run();
  fixture.tabs[0].crumbs[2].textContent='Manual Save';
  fixture.setBlocked(true);
  const locator=fixture.page.locator;
  let clicks=0;
  fixture.page.locator=selector=>{
    const control=locator(selector);
    return {...control,click:async(...args)=>{if(selector.includes(first.workflow_ref.tab_tid))clicks++;await control.click(...args);}};
  };
  const blocked=await run();
  assert.equal(blocked.reason,'UI_BLOCKED');
  assert.equal(blocked.effect_possible,true);
  fixture.setBlocked(false);
  const recovered=await run();
  assert.equal(recovered.status,'READY',recovered.reason);
  assert.equal(recovered.workflow_ref.navigation_path[2].label,'Manual Save');
  assert.equal(clicks,0);
});

for(const restart of ['receipt lost','about:blank'])test('blocked Prepare replay refuses '+restart+' without recreating a draft',async()=>{
  const firstPage=pageFixture({authenticated:true,nativeWorkflow:true});
  let fixture=firstPage;
  const request={operation_id:'prepare',intent:'new_draft',workflow_ref:null};
  const metadata={skillRevision:'skill'};
  const run=()=>prepareWorkspaceSession({metadata,request,assertAllowed(){},assertTarget(){},record:async()=>{},save:async()=>{},
    prepare:options=>execute(fixture,{...options,timeoutMs:500})});
  assert.equal((await run()).status,'READY');
  firstPage.setBlocked(true);
  assert.equal((await run()).reason,'UI_BLOCKED');
  firstPage.setBlocked(false);
  if(restart==='about:blank')fixture=pageFixture({authenticated:true,nativeWorkflow:true});
  else runInContext('globalThis.__loginomDockPreparationV1 = undefined',firstPage.context);
  const result=await run();
  const events=fixture===firstPage?firstPage.events:[...firstPage.events,...fixture.events];
  assert.equal(result.reason,restart==='about:blank'?'DOCUMENT_LOST':'RECEIPT_LOST',
    JSON.stringify({status:result.status,events}));
  assert.equal(result.status,'NOT_READY');
  assert.equal(result.created_draft,false);
  assert.equal(events.filter(event=>event==='create_draft').length,1);
  if(restart==='about:blank')assert.deepEqual(fixture.events,[]);
});

test('blocking a new Prepare ID before activation reports no possible effect',async()=>{
  const fixture=pageFixture({authenticated:true,nativeWorkflow:true});
  const first=await execute(fixture);
  fixture.setBlocked(true);
  const result=await execute(fixture,{intent:'existing_workflow',operationId:'blocked',
    workflowRef:{...first.workflow_ref,document_id:first.document_id}});
  assert.equal(result.reason,'UI_BLOCKED');
  assert.equal(result.effect_possible,false);
  assert.equal(fixture.events.filter(event=>event==='create_draft').length,1);
});

test('a host receipt that never published readiness does not authorize a fresh Prepare snapshot',async()=>{
  const request={operation_id:'original',intent:'new_draft'};
  const metadata={workspaceReady:false,workspacePreparation:{identity:JSON.stringify(request),
    operation_id:'original',effect_possible:true,state:{status:'READY'}}};
  const result=await prepareWorkspaceSession({metadata,request,assertAllowed(){},assertTarget(){},record:async()=>{},save:async()=>{},
    prepare:options=>{
      assert.equal(options.recoverOnly,true);
      assert.equal(options.refreshVerified,false);
      return {status:'NOT_READY',reason:'WORKFLOW_CHANGED',effect_possible:true};
    }});
  assert.equal(result.status,'NOT_READY');
});

test('blockers refuse preparation before any package creation', async () => {
  const fixture=pageFixture({authenticated:true,blocked:true});
  const state=await execute(fixture);assert.equal(state.reason,'UI_BLOCKED');
  assert.equal(state.effect_possible,false);assert.equal(fixture.tabs.filter(t=>t.graph).length,0);
});

test('opening an exact package verifies its cached path without executing or saving', async () => {
  const fixture=pageFixture({authenticated:true,workflow:true});
  const state=await execute(fixture,{intent:'open_package',packagePath:'/operator/example.lgp'});
  assert.equal(state.status,'READY');assert.equal(state.package_ref.path,'/operator/example.lgp');
  assert.equal(state.ownership_verified,false);assert.equal(state.created_draft,false);
  assert.equal(fixture.events.filter(e=>e==='open_package').length,1);
  assert.equal(state.preserved_workflows[0].graph_unchanged,true);
});

test('D60 nonexistent future Save path refuses before Open and permits explicit new draft', async () => {
  const fixture=pageFixture({authenticated:true,fileExists:false});
  const request={operation_id:'missing',intent:'open_package',package_path:'/test-account/future.lgp'};
  const metadata={skillRevision:'skill'};
  const args={metadata,assertAllowed(){},assertTarget(){},record:async()=>{},save:async()=>{}};
  const prepare=request=>prepareWorkspaceSession({...args,request,prepare:({recoverOnly})=>execute(fixture,{
    operationId:request.operation_id,intent:request.intent,packagePath:request.package_path??null,recoverOnly})});
  const state=await prepare(request);
  assert.equal(state.reason,'PACKAGE_OPEN_REJECTED');assert.equal(state.effect_possible,false);
  assert.equal(state.package_absence_verified,true);assert.equal(state.created_draft,false);
  assert.equal(state.next_step.intent,'new_draft');assert.equal(state.next_step.save_path,request.package_path);
  assert.match(state.message,/new_draft/);
  assert.ok(!fixture.events.includes('open_package'));assert.ok(!fixture.events.includes('create_draft'));
  const replay=await prepare(request);assert.equal(replay.reason,'PACKAGE_OPEN_REJECTED');
  assert.equal(fixture.events.filter(e=>e?.file_exists).length,1,'terminal refusal is replayed without a second server read');
  const ready=await prepare({operation_id:'create',intent:'new_draft'});
  assert.equal(ready.status,'READY');assert.equal(ready.created_draft,true);
  assert.equal(fixture.events.filter(e=>e==='create_draft').length,1);
});

for (const exists of [true,false]) test('saved Open recovers from a lost first existence reply: file exists='+exists, async () => {
  const packagePath='/test-account/exports-excel.lgp';
  let first=true;
  const fixture=pageFixture({authenticated:true,fileExists:exists,fileRead:()=>{
    if (!first) return;
    first=false;
    throw new TypeError('Failed to fetch');
  }});
  const state=await execute(fixture,{intent:'open_package',packagePath});
  assert.equal(state.status,exists?'READY':'NOT_READY');
  if(exists)assert.equal(state.package_ref.path,packagePath);
  else assert.equal(state.package_absence_verified,true);
  assert.equal(fixture.events.filter(event=>event==='open_package').length,exists?1:0);
});

test('a lost existence reply cannot retry in a replaced session', async () => {
  const packagePath='/test-account/exports-excel.lgp';
  const fixture=pageFixture({authenticated:true,fileRead:context=>{
    const connection=context.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection;
    connection.Session={...connection.Session};
    throw new TypeError('Failed to fetch');
  }});
  const state=await execute(fixture,{intent:'open_package',packagePath});
  assert.equal(state.status,'NOT_READY');
  assert.equal(state.effect_possible,false);
  assert.equal(fixture.events.filter(event=>event?.file_exists===packagePath).length,1);
  assert.ok(!fixture.events.includes('open_package'));
});

test('a pending existence retry keeps the original preparation deadline', async () => {
  let elapsed=0, expire, reads=0;
  class Clock extends Date { static now() { return elapsed; } }
  const fixture=pageFixture({authenticated:true,fileRead:()=>{
    if (++reads===1) throw new TypeError('Failed to fetch');
    elapsed=500;
    expire();
    return new Promise(()=>{});
  }});
  fixture.context.Date=Clock;
  fixture.context.setTimeout=(fn,ms)=>{assert.equal(ms,500);expire=fn;};
  fixture.context.clearTimeout=()=>{};
  const state=await execute(fixture,{intent:'open_package',packagePath:'/test-account/exports-excel.lgp',timeoutMs:500},Clock);
  assert.equal(state.reason,'DEADLINE');
  assert.equal(state.effect_possible,false);
  assert.ok(!fixture.events.includes('open_package'));
});

for(const variant of ['exists','unavailable','account-changed','inventory-changed','session-changed','late-blocker'])
test('D60 missing-file recovery needs bound native absence: '+variant,async()=>{
 const fixture=pageFixture({authenticated:true,fileExists:variant==='exists',fileRead:context=>{
  const m=context.bg.app.Application.FInstance.FMainForm.FMapTree;
  if(variant==='unavailable')throw Error('native read failed');
  if(variant==='account-changed')m.FServerConnection.UserName='other';
  if(variant==='inventory-changed')Object.defineProperty(m.PackageNodes,'Count',{value:1});
  if(variant==='session-changed')m.FServerConnection.Session={};
  if(variant==='late-blocker'){
   const original=context.document.querySelectorAll;
   context.document.querySelectorAll=selector=>selector.startsWith('[role=')
    ? [{getBoundingClientRect:()=>({width:100,height:100}),matches:()=>false}] : original(selector);
  }
 }});
 const state=await execute(fixture,{operationId:'missing',intent:'open_package',packagePath:'/test-account/future.lgp'});
 assert.notEqual(state.package_absence_verified,true);
 if(variant==='exists')assert.equal(state.status,'READY');
 else {assert.equal(state.status,'NOT_READY');assert.ok(!fixture.events.includes('open_package'));}
});

for(const variant of ['unproven','effect','created','same-id'])
test('D60 uncertain rejected Open still refuses a different preparation: '+variant,async()=>{
 const request={operation_id:'old',intent:'open_package',package_path:'/test-account/future.lgp'};
 const metadata={workspaceReady:false,workspacePreparation:{identity:JSON.stringify(request),operation_id:'old',effect_possible:variant==='effect',state:{
  status:'NOT_READY',reason:'PACKAGE_OPEN_REJECTED',authenticated:true,created_draft:variant==='created',effect_possible:variant==='effect',package_absence_verified:variant!=='unproven',package_path:request.package_path}}};
 await assert.rejects(prepareWorkspaceSession({metadata,request:{operation_id:variant==='same-id'?'old':'new',intent:'new_draft'},assertAllowed(){},prepare(){assert.fail('must not dispatch');}}),/conflict/);
});

test('preparation deadline returns the last named phase with no mutation', async () => {
  const fixture=pageFixture({actualBuild:null});
  // Cross the deadline between the old predicate and subtraction in remaining().
  // The clock is scoped to this generated-code VM; no process-global clock changes.
  const ticks=[0,0,0,1,2];
  const state=await execute(fixture,{timeoutMs:2},{now:()=>ticks.shift()??2});
  assert.equal(state.reason,'DEADLINE');assert.equal(state.phase,'ui_build');
  assert.equal(state.effect_possible,false);assert.equal(fixture.tabs.filter(t=>t.graph).length,0);
});

for (const [stage,elapsed] of [['ui_build',120000],['exact_workflow_ready',120000],['exact_workflow_ready',120001],['exact_workflow_ready',115000]]) {
 test(`preparation rechecks its original deadline after ${stage} read at ${elapsed} ms`,async()=>{
  const fixture=pageFixture({authenticated:true}),evaluate=fixture.page.evaluate;
  let now=0;
  fixture.page.evaluate=async(fn,args)=>{
   const value=await evaluate(fn,args);
   if(stage==='ui_build' && value===build || stage==='exact_workflow_ready' && args?.mode==='verify')now=elapsed;
   return value;
  };
  const state=await execute(fixture,{timeoutMs:120000},{now:()=>now});
  assert.equal(state.status,elapsed<120000?'READY':'NOT_READY');
  if(elapsed>=120000){assert.equal(state.reason,'DEADLINE');assert.equal(state.phase,stage);}
  const drafts=stage==='ui_build'?0:1;
  assert.equal(fixture.events.filter(e=>e==='create_draft').length,drafts);
  assert.equal(state.created_draft,drafts===1);
  assert.equal(state.effect_possible,drafts===1);
 });
}

test('durable attempt prevents duplicate creation after save or transport failure', async () => {
  const metadata={skillRevision:'skill'},request={operation_id:'op',intent:'new_draft',package_path:null};
  let calls=0;
  const args={metadata,request,assertAllowed(){},assertTarget(){},record:async()=>{},save:async()=>{},
    prepare:async({recoverOnly})=>{calls++;assert.equal(recoverOnly,calls>1);throw new Error('transport lost');}};
  await assert.rejects(prepareWorkspaceSession(args),/transport lost/);
  await assert.rejects(prepareWorkspaceSession(args),/transport lost/);
  assert.equal(metadata.workspaceReady,false);
  await assert.rejects(prepareWorkspaceSession({...args,request:{...request,operation_id:'another'}}),/conflict/);
  assert.equal(calls,2);
});

test('cancellation after creation preserves the receipt and never publishes READY', async () => {
  const controller=new AbortController(),metadata={skillRevision:'skill'};
  const state=await prepareWorkspaceSession({metadata,request:{operation_id:'cancel'},signal:controller.signal,
    assertAllowed(){},assertTarget(){},record:async()=>{},save:async()=>{},
    prepare:async()=>{controller.abort();return {status:'READY',effect_possible:true,created_draft:true};}});
  assert.equal(state.reason,'CANCELLED');assert.equal(state.created_draft,true);
  assert.equal(metadata.workspaceReady,false);assert.equal(metadata.workspacePreparation.effect_possible,true);
});


test('authenticated avatar alone does not authorize the package menu before homepage initialization',async()=>{
  const fixture=pageFixture({authenticated:true,entryDelay:3});
  const result=await execute(fixture);
  assert.equal(result.status,'READY');
  assert.ok(result.trace.some(t=>t.condition==='workspace_entry_ready' && t.satisfied));
  assert.equal(fixture.events.filter(e=>e==='create_draft').length,1);
});


test('transient loading mask waits locally instead of asking the agent to retry',async()=>{
  const fixture=pageFixture({authenticated:true,busyTicks:3});
  const state=await execute(fixture);
  assert.equal(state.status,'READY');assert.equal(fixture.events.filter(e=>e==='create_draft').length,1);
});

test('explicit existing workflow requires matching document, tab and navigation identity',async()=>{
  const fixture=pageFixture({authenticated:true});const first=await execute(fixture);
  const workflowRef={...first.workflow_ref,document_id:first.document_id};
  validateActionParameters(prepareTool.inputSchema,{operation_id:'resume',intent:'existing_workflow',workflow_ref:workflowRef});
  const returned=await execute(fixture,{operationId:'resume',intent:'existing_workflow',workflowRef});
  assert.equal(returned.status,'READY');assert.equal(returned.created_draft,false);
  assert.equal(returned.workflow_ref.tab_tid,first.workflow_ref.tab_tid);
  assert.equal(fixture.events.filter(e=>e==='create_draft').length,1);
  const reordered={...workflowRef,navigation_path:workflowRef.navigation_path.map(c=>({label:c.label,tid:c.tid}))};
  const reorderedResult=await execute(fixture,{operationId:'reordered-ref',intent:'existing_workflow',workflowRef:reordered});
  assert.equal(reorderedResult.status,'READY','JSON object key order must not change workflow identity');
  const damaged=structuredClone(reordered);damaged.navigation_path[1].tid+='-wrong';
  assert.equal((await execute(fixture,{operationId:'damaged-ref',intent:'existing_workflow',workflowRef:damaged})).reason,'WORKFLOW_CHANGED');
  const lost=await execute(fixture,{operationId:'bad-ref',intent:'existing_workflow',workflowRef:{...workflowRef,document_id:'foreign'}});
  assert.equal(lost.reason,'WORKFLOW_LOST');assert.equal(lost.effect_possible,false);
});

test('existing workflow returns from Files without requiring a graph on the active tab',async()=>{
  const fixture=pageFixture({authenticated:true}),first=await execute(fixture);
  const workflowRef={...first.workflow_ref,document_id:first.document_id};
  fixture.openFiles();
  const result=await execute(fixture,{operationId:'return-from-files',intent:'existing_workflow',workflowRef,timeoutMs:1000});
  assert.equal(result.status,'READY');assert.equal(result.created_draft,false);
  assert.equal(result.workflow_ref.tab_tid,first.workflow_ref.tab_tid);
  assert.equal(fixture.events.filter(e=>e==='create_draft').length,1);
  fixture.openFiles();
  const foreign=await execute(fixture,{operationId:'foreign-from-files',intent:'existing_workflow',workflowRef:{...workflowRef,document_id:'foreign'},timeoutMs:1000});
  assert.equal(foreign.reason,'WORKFLOW_LOST');assert.equal(foreign.effect_possible,false);
});

test('a new attempt after a no-effect refusal is uncertain until its own reply arrives',async()=>{
  const metadata={skillRevision:'skill'},request={operation_id:'retry'};let attempt=0;
  const args={metadata,request,assertAllowed(){},assertTarget(){},record:async()=>{},save:async()=>{},
    prepare:async({recoverOnly})=>{
      attempt++;
      assert.equal(metadata.workspacePreparation.effect_possible,true);
      if(attempt===1)return {status:'NOT_READY',effect_possible:false,created_draft:false};
      if(attempt===2){assert.equal(recoverOnly,false);throw new Error('reply lost');}
      assert.equal(recoverOnly,true);throw new Error('receipt missing');
    }};
  await prepareWorkspaceSession(args);
  await assert.rejects(prepareWorkspaceSession(args),/reply lost/);
  await assert.rejects(prepareWorkspaceSession(args),/receipt missing/);
});

test('a new explicit package can follow a verified no-effect open refusal',async()=>{
  const metadata={skillRevision:'skill'};
  const options={metadata,assertAllowed(){},assertTarget(){},record:async()=>{},save:async()=>{},
    request:{operation_id:'refused-open',intent:'open_package',package_path:'/user/A.lgp'},
    prepare:async()=>({status:'NOT_READY',reason:'UI_BLOCKED',effect_possible:false,created_draft:false,authenticated:true})};
  await prepareWorkspaceSession(options);
  const state=await prepareWorkspaceSession({...options,
    request:{operation_id:'new-open',intent:'open_package',package_path:'/user/B.lgp'},
    prepare:async({recoverOnly})=>{assert.equal(recoverOnly,false);return {status:'READY',effect_possible:true,target:{},workflow_ref:{}};}});
  assert.equal(state.status,'READY');assert.equal(metadata.workspaceReady,true);
});

for(const variant of ['lost','effect','created','unauthenticated','cancelled','same-id'])
 test('new explicit preparation after missing workflow: '+variant,async()=>{
  const metadata={skillRevision:'skill'},request={operation_id:'old',intent:'existing_workflow'};
  const state={status:'NOT_READY',reason:variant==='cancelled'?'CANCELLED':'WORKFLOW_LOST',
   effect_possible:variant==='effect',created_draft:variant==='created',authenticated:variant!=='unauthenticated'};
  let calls=0;
  const args={metadata,request,assertAllowed(){},assertTarget(){},record:async()=>{},save:async()=>{},
   prepare:async()=>{calls++;return state;}};
  await prepareWorkspaceSession(args);
  const next={...args,request:{operation_id:variant==='same-id'?'old':'new',intent:'new_draft'},
   prepare:async({recoverOnly})=>{calls++;assert.equal(recoverOnly,false);return {status:'READY',effect_possible:true,created_draft:true,target:{},workflow_ref:{}};}};
  if(variant==='lost'){
   assert.equal((await prepareWorkspaceSession(next)).status,'READY');assert.equal(calls,2);
  }else{
   await assert.rejects(prepareWorkspaceSession(next),/conflict/);assert.equal(calls,1);
  }
 });


// LAB-2054 (bh-i103): a Submodel entry refused before any gesture left only
// dock_prepare, and every new ID hit the conflict until the run ended.
for(const variant of ['refused','other-intent','other-document','effect','gesture','verification','same-id','phase','status','created','held-plain','restore'])
 test('new existing_workflow preparation after a no-effect navigation refusal: '+variant,async()=>{
  const ref={document_id:'doc',workflow_id:'doc-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'MF;TF-1;crumb',label:'Сценарий'}]};
  const metadata={skillRevision:'skill'};
  const request={operation_id:'enter',intent:'existing_workflow',package_path:null,workflow_ref:ref,
   ...(variant==='held-plain'?{}:{graph_navigation:{direction:'enter',node_ref:{document_id:'doc',workflow_id:'doc-1',node_id:'node'}}})};
  const state={status:variant==='status'?'LOGIN_REQUIRED':'NOT_READY',reason:'page.evaluate: Error: Submodel selection control unavailable',
   phase:variant==='phase'?'login_or_workspace':'graph_navigation',
   authenticated:true,created_draft:variant==='created',effect_possible:variant==='effect',operation_id:'enter',trace:variant==='gesture'?[{event:'graph_navigation_owner_selected'}]:[],
   verification_required:variant==='verification',...(variant==='restore'?{connection_restore:'attempted'}:{})};
  let calls=0;
  const args={metadata,request,assertAllowed(){},assertTarget(){},record:async()=>{},save:async()=>{},prepare:async()=>{calls++;return structuredClone(state);}};
  await prepareWorkspaceSession(args);assert.equal(metadata.workspaceReady,false);
  const next={...args,request:{operation_id:variant==='same-id'?'enter':'parent',intent:variant==='other-intent'?'new_draft':'existing_workflow',package_path:null,
   workflow_ref:variant==='other-intent'?null:variant==='other-document'?{...ref,document_id:'foreign'}:ref},
   prepare:async({recoverOnly})=>{calls++;assert.equal(recoverOnly,false);return {status:'READY',effect_possible:false,created_draft:false,target:{},workflow_ref:ref};}};
  if(variant==='refused'){
   assert.equal((await prepareWorkspaceSession(next)).status,'READY');assert.equal(calls,2);assert.equal(metadata.workspaceReady,true);
   assert.equal(metadata.workspacePreparation.after_refused_navigation,true);
   // A later ordinary preparation does not inherit the refused navigation's binding.
   await prepareWorkspaceSession({...next,request:{...next.request,operation_id:'again'}});
   assert.equal(metadata.workspacePreparation.after_refused_navigation,undefined);
  }else{
   await assert.rejects(prepareWorkspaceSession(next),/Preparation operation conflict: .*operation_id enter/);assert.equal(calls,1);
  }
 });

test('D70 readiness refuses an unknown offscreen file window before any package gesture',async()=>{
 const fixture=pageFixture({authenticated:true,workflow:true,fileDialog:{foreign:true,unknownOwner:true,cssVisible:true}});
 const result=await execute(fixture,{intent:'open_package',packagePath:'/operator/example.lgp'});
 assert.equal(result.status,'NOT_READY');assert.equal(result.reason,'UI_BLOCKED');
 assert.equal(result.effect_possible,false);assert.deepEqual(fixture.events,['navigate']);
 assert.equal(result.trace.at(-1).blocking_windows.windows[0].bounding_box.y,-2327);
});

test('D70 readiness retains the exact hidden native owner opened by this preparation',async()=>{
 const fixture=pageFixture({authenticated:true,fileDialog:{cssVisible:true,nested:true}});
 const result=await execute(fixture,{intent:'open_package',packagePath:'/operator/example.lgp'});
 assert.equal(result.status,'READY');
 assert.equal(fixture.events.filter(e=>e==='open_package').length,1);
 const receipt=fixture.context.__loginomDockPreparationV1.receipts.get('prepare');
 assert.equal(receipt.openDialog.$className,'bg.filedialog.view.OpenDialogForm');
 assert.equal(receipt.openDialog.el.dom,receipt.openDialogElement);
});


test('D70 an active owned offscreen picker retains the original preparation deadline without replaying Open',async()=>{
 const f=pageFixture({authenticated:true,fileDialog:{cssVisible:true,hidden:false}});
 let elapsed=0;class Clock extends Date {static now(){return elapsed;}}
 f.context.Date=Clock;f.page.waitForTimeout=async ms=>{elapsed+=ms;};
 const r=await execute(f,{intent:'open_package',packagePath:'/operator/example.lgp',timeoutMs:500},Clock);
 assert.equal(r.status,'NOT_READY');assert.equal(r.reason,'DEADLINE');assert.equal(r.phase,'exact_workflow_ready');
 assert.equal(elapsed,500);assert.equal(f.events.filter(e=>e==='open_package').length,1);
 assert.equal(r.entry_readiness,undefined);
 assert.equal(r.trace.at(-1).blocking_windows.windows[0].native_owner.hidden,false);
});

for(const intent of ['new_draft','open_package'])for(const owner of ['native','foreign','custom body','transient progress'])test('preparation reports bounded native MessageBox diagnostics: '+intent+' '+owner,async()=>{
 const f=pageFixture({authenticated:true}),c=f.context,query=c.document.querySelectorAll,getCmp=c.Ext.getCmp;
 const text=value=>({isConnected:true,innerText:value,getAttribute:()=>null,parentElement:null,
  getBoundingClientRect:()=>({width:100,height:20}),matches:()=>false,closest:()=>null});
 const title=text('Ошибка'),body=text('Не удалось открыть пакет. '+ 'x'.repeat(2500)),button=text('OK');
 const box={...text('DO NOT READ WHOLE DIALOG'),id:'native-msgbox',getAttribute:k=>k==='data-tid'?'msgbox':null,
  contains:e=>[title,body,button].includes(e),querySelector:()=>null,querySelectorAll:()=>owner==='transient progress'?[]:[button]};
 button.getAttribute=k=>k==='data-tid'?'msgbox;tlb;ok':null;
 const native={$className:'Ext.window.MessageBox',el:{dom:owner==='foreign'?{}:box},hidden:false,
  header:{titleCmp:{textEl:{dom:title}}},body:{dom:body},
  msg:{el:{dom:owner==='custom body'?{getBoundingClientRect:()=>({width:0,height:0})}:body}}};
 let shown=false;
 c.Ext.getCmp=id=>id===box.id?native:getCmp(id);
 c.document.querySelectorAll=q=>shown&&q.startsWith('[role=')?[box]:query(q);
 c.document.createTreeWalker=e=>{let read=false;return {nextNode:()=>read?null:(read=true,{textContent:e.innerText,parentElement:e})};};
 const locator=f.page.locator;
 f.page.locator=q=>{const l=locator(q),click=l.click;l.click=async(...args)=>{await click(...args);if(q.includes('btnCreateUnsavedPackage')||q.includes('OpenDialogForm;btnOpen'))shown=true;};return l;};
 let elapsed=0;class Clock extends Date{static now(){return elapsed;}}
 c.Date=Clock;f.page.waitForTimeout=async ms=>{elapsed+=ms;if(owner==='transient progress')shown=false;};
 const r=await execute(f,{intent,...(intent==='open_package'?{packagePath:'/user/test.lgp'}:{}),timeoutMs:500},Clock);
 if(owner==='transient progress'){
  assert.equal(r.status,'READY');assert.equal(elapsed,100);
  assert.equal(f.events.filter(e=>e==='create_draft'||e==='open_package').length,1);return;
 }
 assert.equal(r.status,'NOT_READY');assert.equal(r.effect_possible,true);
 const diagnostic=r.trace.at(-1).blocking_windows.windows[0].message_box;
 if(owner==='foreign'){assert.equal(diagnostic,undefined);return;}
 assert.equal(r.reason,'NATIVE_MESSAGE_BOX_BLOCKED');
 assert.equal(diagnostic.title,'Ошибка');assert.equal(diagnostic.text.length,2048);assert.equal(diagnostic.text_truncated,true);
 assert.equal(diagnostic.buttons[0].label,'OK');assert.equal(diagnostic.buttons[0].tid,'msgbox;tlb;ok');
 assert.equal(f.events.filter(e=>e==='create_draft'||e==='open_package').length,1);
 body.innerText='password=supersecret';
 const again=await execute(f,{intent,...(intent==='open_package'?{packagePath:'/user/test.lgp'}:{}),recoverOnly:true,timeoutMs:500},Clock);
 assert.ok(!JSON.stringify(again).includes('supersecret'));
});

// Loginom 7.4.2 restore prompt, observed on app.loginom.ai (LAB-1960 1943/a-3).
function sessionRestoreFixture(intent,{fault='none',boxTid='msgbox'}={}){
 const f=pageFixture({authenticated:true}),c=f.context,query=c.document.querySelectorAll,getCmp=c.Ext.getCmp,locator=f.page.locator,evaluate=f.page.evaluate;
 const connection=c.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection,form=c.bg.app.Application.FInstance.FMainForm;
 if(fault!=='no baseline'){connection.FSession={};connection.FRemoteSession={};}
 form.FReconnecting=false;
 const state={shown:false,restores:0,cfg:{},fault,disconnectOnGesture:true,disconnectOnVerify:false,connected:false};
 const text=value=>({isConnected:true,innerText:value,getAttribute:()=>null,parentElement:null,
  getBoundingClientRect:()=>({width:100,height:20}),matches:()=>false,closest:()=>null});
 const title=text('Восстановление сессии'),body=text(fault==='retry text'?'Ошибка при попытке восстановить сессию Восстановить сессию?':'Обнаружен разрыв связи. Восстановить сессию?');
 const yes=text('Восстановить'),no=text(fault==='foreign buttons'?'OK':'Закрыть');
 // boxTid: the shared MessageBox tid (msgbox, or msgbox-1 once the native error box took the plain tid); both buttons share it.
 yes.getAttribute=k=>k==='data-tid'?boxTid+';tlb;yes':null;no.getAttribute=k=>k==='data-tid'?(fault==='mixed buttons'?'msgbox;tlb;no':boxTid+';tlb;no'):null;
 const box={...text('Восстановление сессии Обнаружен разрыв связи. Восстановить сессию? Восстановить Закрыть'),id:'messagebox-1001',
  getAttribute:k=>k==='class'?'x-window x-message-box x-layer':null,contains:e=>[title,body,yes,no].includes(e),querySelector:()=>null,querySelectorAll:()=>[yes,no]};
 const second={...box,id:'messagebox-1002'};
 const mask={...text(''),id:'mf-mask',getAttribute:k=>k==='data-tid'?'MF':k==='class'?'x-body x-container bg-mask-message':null,matches:q=>q.includes('mask')};
 const native={$className:'Ext.window.MessageBox',el:{dom:box},hidden:false,header:{titleCmp:{textEl:{dom:title}}},body:{dom:body},msg:{el:{dom:body}},get cfg(){return state.cfg;}};
 const secondNative={...native,el:{dom:second}};
 c.Ext.getCmp=id=>id===box.id?native:id===second.id?secondNative:getCmp(id);
 c.Ext.Msg=fault==='foreign message box'?{el:{dom:box},cfg:state.cfg}:native;
 c.document.querySelectorAll=q=>q==='[data-tid="'+boxTid+';tlb;yes"]'?(state.shown?[yes]:[])
  :state.shown&&q.startsWith('[role=')?(state.fault==='second window'?[mask,box,second]:[mask,box])
  :state.busy&&q.startsWith('[role=')?[mask]:query(q);
 c.document.createTreeWalker=e=>{let read=false;return {nextNode:()=>read?null:(read=true,{textContent:e.innerText,parentElement:e})};};
 // A shown prompt over a still connected session is an unproven state.
 const disconnect=()=>{state.shown=true;if(state.connected)return;connection.Connected=false;form.FReconnecting=true;};
 state.reconnect=()=>{connection.Connected=true;form.FReconnecting=false;
  if(state.fault==='replaced session')connection.FSession={};if(state.fault==='replaced account')connection.UserName='other-account';};
 // Loginom swaps the first prompt for its retry error with the same buttons.
 state.retryPrompt=()=>{body.innerText='Ошибка при попытке восстановить сессию Восстановить сессию?';state.cfg={};};
 f.page.locator=q=>{
  if(q==='[data-tid="'+boxTid+';tlb;yes"]')return {count:async()=>state.shown?1:0,isVisible:async()=>state.shown&&state.fault!=='yes hidden',
   innerText:async()=>{if(state.fault==='prompt swapped at click')state.retryPrompt();return 'Восстановить';},
   click:async()=>{if(state.fault==='click lost')throw Error('click reply lost');
    state.restores++;state.shown=false;if(state.fault==='reload at click')runInContext('delete globalThis.__loginomDockPreparationV1',c);
    if(state.fault!=='lost reconnect')state.reconnect();}};
  const l=locator(q),click=l.click;
  l.click=async(...args)=>{
   // A silent native session/account swap after this gesture was reserved.
   if(q.includes('btnPackagesMenu')&&state.fault==='session swapped after reserve')connection.FSession={};
   if(q.includes('btnPackagesMenu')&&state.fault==='account swapped after reserve')connection.UserName='other-account';
   if(q.includes('btnPackagesMenu')&&state.fault==='server session swapped after reserve')connection.Session={...connection.Session};
   await click(...args);
   if(state.disconnectOnGesture&&(q.includes('btnCreateUnsavedPackage')||q.includes('OpenDialogForm;btnOpen')))disconnect();
   if(q.includes('btnCreateUnsavedPackage')||q.includes('OpenDialogForm;btnOpen'))
    if(state.fault==='guard answered')(c.__loginomDockPreparationV1.connectionGuard??=new Map()).set('standalone',{pending:true,prompt:state.cfg});
  };return l;
 };
 f.page.evaluate=async(fn,args)=>{if(args?.mode==='verify'&&state.disconnectOnVerify){state.disconnectOnVerify=false;disconnect();}return evaluate(fn,args);};
 f.page.waitForFunction=async fn=>{if(!runInContext('('+fn.toString()+')()',c))throw Error('timeout');};
 let elapsed=0;class Clock extends Date{static now(){return elapsed;}}
 c.Date=Clock;f.page.waitForTimeout=async ms=>{elapsed+=ms;state.onTick?.();};
 const run=(extra={})=>execute(f,{intent,...(intent==='open_package'?{packagePath:'/user/test.lgp'}:{}),timeoutMs:2000,...extra},Clock);
 // A real reload gives the page a new document and a clean global state.
 const reload=()=>runInContext('delete globalThis.__loginomDockPreparationV1',c);
 return {f,state,elapsed:()=>elapsed,connection,run,reload,gestures:()=>f.events.filter(e=>e==='create_draft'||e==='open_package').length};
}
for(const intent of ['new_draft','open_package'])test('preparation restores the original session from the exact native restore prompt and verifies again: '+intent,async()=>{
 const s=sessionRestoreFixture(intent);
 const r=await s.run();
 assert.equal(r.status,'READY',JSON.stringify(r));assert.equal(s.state.restores,1);assert.equal(s.gestures(),1);
 assert.ok(r.trace.some(t=>t.condition==='connection_restored'&&t.satisfied===true));
});
for(const intent of ['new_draft','open_package'])for(const fault of ['no baseline','retry text','foreign buttons'])test('preparation never answers an unproven or different restore prompt: '+intent+' '+fault,async()=>{
 const s=sessionRestoreFixture(intent,{fault});
 const r=await s.run();
 assert.equal(r.status,'NOT_READY');assert.equal(r.reason,'NATIVE_MESSAGE_BOX_BLOCKED');assert.equal(r.effect_possible,true);
 assert.equal(s.state.restores,0);assert.equal(s.gestures(),1);
 if(fault==='no baseline'){assert.equal(r.connection_restore,'owner_unbound');assert.equal(r.next_step.same_operation_id,true);}
});
for(const intent of ['new_draft','open_package'])test('a replaced native session after restore fails closed without repeating the package gesture: '+intent,async()=>{
 const s=sessionRestoreFixture(intent,{fault:'replaced session'});
 const r=await s.run();
 assert.equal(r.status,'NOT_READY');assert.equal(r.reason,'NATIVE_MESSAGE_BOX_BLOCKED');assert.equal(r.connection_restore,'session_replaced');
 assert.equal(r.effect_possible,true);assert.equal(s.state.restores,1);assert.equal(s.gestures(),1);
});
for(const intent of ['new_draft','open_package'])test('a pending restore is never answered twice for the same native prompt: '+intent,async()=>{
 const s=sessionRestoreFixture(intent,{fault:'lost reconnect'});
 const r=await s.run();
 assert.equal(r.status,'NOT_READY');assert.equal(r.connection_restore,'awaiting_original_attempt');assert.equal(s.state.restores,1);
 s.state.shown=true;
 const again=await s.run({recoverOnly:true});
 assert.equal(again.status,'NOT_READY');assert.equal(again.connection_restore,'attempted');assert.equal(s.state.restores,1);assert.equal(s.gestures(),1);
 s.state.reconnect();s.state.shown=false;
 const recovered=await s.run({recoverOnly:true});
 assert.equal(recovered.status,'READY',JSON.stringify(recovered));assert.equal(s.state.restores,1);assert.equal(s.gestures(),1);
});
for(const intent of ['new_draft','open_package'])test('a late reconnect to a replaced native session never becomes READY: '+intent,async()=>{
 const s=sessionRestoreFixture(intent,{fault:'lost reconnect'});
 const r=await s.run();
 assert.equal(r.status,'NOT_READY');assert.equal(r.connection_restore,'awaiting_original_attempt');assert.equal(s.state.restores,1);
 s.state.reconnect();s.connection.FSession={};
 for(let i=0;i<2;i++){
  const again=await s.run({recoverOnly:true});
  assert.equal(again.status,'NOT_READY');assert.equal(again.reason,'NATIVE_MESSAGE_BOX_BLOCKED');assert.equal(again.connection_restore,'session_replaced');
 }
 assert.equal(s.state.restores,1);assert.equal(s.gestures(),1);
});
test('restore diagnostics survive the production preparation parser',async()=>{
 const refused=sessionRestoreFixture('new_draft',{fault:'no baseline'}),restored=sessionRestoreFixture('new_draft');
 for(const [fixture,status] of [[refused,'NOT_READY'],[restored,'READY']]){
  const raw=await fixture.run();
  const parsed=parseWorkspacePreparation({content:[{type:'text',text:'### Result\n'+JSON.stringify(raw)}]});
  assert.equal(parsed.status,status);
  if(status==='READY')assert.ok(parsed.trace.some(t=>t.condition==='connection_restored'));
  else{assert.equal(parsed.connection_restore,'owner_unbound');assert.equal(parsed.next_step.tool,'dock_prepare');assert.match(parsed.message,/Восстановление сессии/);}
 }
});
// Review of #1280: the restore baseline belongs to the gesture receipt, its
// reservation sits right before the click, and each refusal tells the truth.
for(const intent of ['new_draft','open_package'])for(const fault of ['session swapped after reserve','account swapped after reserve','server session swapped after reserve'])test('restore compares the prompt with the gesture receipt, not the latest connected session: '+intent+' '+fault,async()=>{
 const s=sessionRestoreFixture(intent,{fault});
 const r=await s.run();
 assert.equal(r.status,'NOT_READY');assert.equal(r.connection_restore,'owner_unbound');
 assert.equal(s.state.restores,0);assert.equal(s.gestures(),1);assert.match(r.message,/did not press/);
});
for(const intent of ['new_draft','open_package'])test('a restore onto another account settles as session_replaced: '+intent,async()=>{
 const s=sessionRestoreFixture(intent,{fault:'replaced account'});
 const r=await s.run();
 assert.equal(r.connection_restore,'session_replaced');assert.equal(s.state.restores,1);assert.equal(s.gestures(),1);
});
for(const intent of ['new_draft','open_package'])test('session_replaced asks for reload and a new operation, and does not block it: '+intent,async()=>{
 const s=sessionRestoreFixture(intent,{fault:'replaced session'});
 const r=await s.run();
 assert.equal(r.connection_restore,'session_replaced');assert.match(r.message,/reload the Loginom page/);assert.match(r.message,/NEW operation_id/);
 assert.equal(r.next_step.new_operation_id_required,true);assert.equal(r.next_step.same_operation_id,undefined);
 const same=await s.run({recoverOnly:true});
 assert.equal(same.connection_restore,'session_replaced');assert.equal(same.next_step.new_operation_id_required,true);
 s.state.fault='none';s.state.disconnectOnGesture=false;s.reload();
 const next=await s.run({operationId:'prepare-after-reload'});
 assert.equal(next.status,'READY',JSON.stringify(next));assert.equal(next.connection_restore,undefined);assert.equal(s.state.restores,1);
});
for(const intent of ['new_draft','open_package'])test('a restore refused before the click reserves nothing and a later call may press it once: '+intent,async()=>{
 const s=sessionRestoreFixture(intent,{fault:'yes hidden'});
 const r=await s.run();
 assert.equal(r.connection_restore,'dialog');assert.equal(s.state.restores,0);
 assert.match(r.message,/did not press/);assert.doesNotMatch(r.message,/already pressed/);assert.match(r.message,/package gesture may have taken effect/);
 s.state.fault='none';
 const again=await s.run({recoverOnly:true});
 assert.equal(again.status,'READY',JSON.stringify(again));assert.equal(s.state.restores,1);assert.equal(s.gestures(),1);
});
for(const intent of ['new_draft','open_package'])test('an unconfirmed restore click is reported as tried and never repeated: '+intent,async()=>{
 const s=sessionRestoreFixture(intent,{fault:'click lost'});
 const r=await s.run();
 assert.equal(r.connection_restore,'gesture_unconfirmed');assert.match(r.message,/tried to press/);assert.doesNotMatch(r.message,/did not press/);
 s.state.fault='none';
 const again=await s.run({recoverOnly:true});
 assert.equal(again.connection_restore,'attempted');assert.equal(s.state.restores,0);assert.equal(s.gestures(),1);
});
for(const intent of ['new_draft','open_package'])for(const fault of ['prompt swapped at click','foreign message box','second window','guard answered'])test('restore rechecks the exact Ext.Msg prompt and its other owners before the click: '+intent+' '+fault,async()=>{
 const s=sessionRestoreFixture(intent,{fault});
 const r=await s.run();
 assert.equal(r.status,'NOT_READY');assert.equal(r.reason,'NATIVE_MESSAGE_BOX_BLOCKED');
 assert.equal(s.state.restores,0);assert.equal(s.gestures(),1);
 if(fault==='prompt swapped at click')assert.equal(r.connection_restore,'dialog');
 if(fault==='guard answered')assert.equal(r.connection_restore,'attempted');
});
for(const intent of ['new_draft','open_package'])test('a restore prompt over a connected session is state_unproven: '+intent,async()=>{
 const s=sessionRestoreFixture(intent);s.state.connected=true;
 const r=await s.run();
 assert.equal(r.connection_restore,'state_unproven');assert.equal(s.state.restores,0);assert.equal(s.gestures(),1);
});
test('a restore refusal without a package gesture does not claim one',async()=>{
 for(const intent of ['open_package','existing_workflow']){
  const s=sessionRestoreFixture(intent==='open_package'?'open_package':'new_draft');s.state.disconnectOnGesture=false;
  const first=await s.run();assert.equal(first.status,'READY',JSON.stringify(first));
  s.state.connected=true;s.state.disconnectOnVerify=true;
  const r=await s.run(intent==='open_package'?{operationId:'prepare-open-again'}
   :{intent,operationId:'prepare-workflow',workflowRef:{...first.workflow_ref,document_id:first.document_id}});
  assert.equal(r.status,'NOT_READY',JSON.stringify(r));assert.equal(r.connection_restore,'state_unproven');assert.equal(s.state.restores,0);
  assert.doesNotMatch(r.message,/may have taken effect/);
  if(intent==='open_package'){assert.equal(r.effect_possible,false);assert.match(r.message,/No package gesture/);}
  else assert.doesNotMatch(r.message,/package gesture/);
 }
});
for(const intent of ['new_draft','open_package'])test('a retry prompt during a pending restore is reported at once without a second click: '+intent,async()=>{
 const s=sessionRestoreFixture(intent,{fault:'lost reconnect'});
 const r=await s.run();
 assert.equal(r.connection_restore,'awaiting_original_attempt');assert.equal(s.state.restores,1);
 s.state.retryPrompt();s.state.shown=true;
 const start=s.elapsed(),again=await s.run({recoverOnly:true});
 assert.equal(again.status,'NOT_READY');assert.equal(again.reason,'NATIVE_MESSAGE_BOX_BLOCKED');assert.equal(again.connection_restore,'attempted');
 assert.ok(s.elapsed()-start<1000,'must not wait for the deadline');assert.ok(again.trace.some(t=>t.blocking_windows));
 assert.equal(s.state.restores,1);assert.equal(s.gestures(),1);
});
for(const intent of ['new_draft','open_package'])test('a settled restore leaves no stale restore diagnostic on a later refusal: '+intent,async()=>{
 const s=sessionRestoreFixture(intent,{fault:'lost reconnect'});
 const r=await s.run();
 assert.equal(r.connection_restore,'awaiting_original_attempt');
 s.state.busy=true;s.state.onTick=()=>{s.state.onTick=null;s.state.reconnect();};
 const again=await s.run({recoverOnly:true});
 assert.equal(again.status,'NOT_READY');assert.equal(again.reason,'DEADLINE');
 assert.equal(again.connection_restore,undefined);assert.equal(again.next_step,undefined);assert.equal(s.state.restores,1);
});
test('the session accepts a NEW operation_id only after a proven session_replaced',async()=>{
 const s=sessionRestoreFixture('new_draft',{fault:'replaced session'});
 const metadata={skillRevision:'skill'},calls=[];
 const prepareWith=(operation_id,run)=>prepareWorkspaceSession({metadata,request:{operation_id,intent:'new_draft',package_path:null,workflow_ref:null},
  assertAllowed(){},assertTarget(){},async record(){},async save(){},
  async prepare({recoverOnly}){calls.push([operation_id,recoverOnly]);return run({operationId:operation_id,recoverOnly});}});
 const replaced=await prepareWith('first',s.run);
 assert.equal(replaced.connection_restore,'session_replaced');assert.equal(replaced.effect_possible,true);
 assert.equal((await prepareWith('first',s.run)).connection_restore,'session_replaced');
 s.state.fault='none';s.state.disconnectOnGesture=false;s.reload();
 const next=await prepareWith('after-reload',s.run);
 assert.equal(next.status,'READY',JSON.stringify(next));
 assert.deepEqual(calls,[['first',false],['first',true],['after-reload',false]]);
 // An unsettled restore keeps its operation: a new ID is still a conflict.
 const pending=sessionRestoreFixture('new_draft',{fault:'lost reconnect'}),other={skillRevision:'skill'};
 const attempt=(operation_id)=>prepareWorkspaceSession({metadata:other,request:{operation_id,intent:'new_draft',package_path:null,workflow_ref:null},
  assertAllowed(){},assertTarget(){},async record(){},async save(){},async prepare({recoverOnly}){return pending.run({operationId:operation_id,recoverOnly});}});
 assert.equal((await attempt('first')).connection_restore,'awaiting_original_attempt');
 await assert.rejects(attempt('second'),/operation conflict/);
});
// Review 2 of #1280: a pressed restore binds the whole page. Another
// operation_id never adopts a replaced or still restoring native session
// without a reload, even when it needs no package gesture.
for(const intent of ['new_draft','open_package'])for(const fault of ['replaced session','replaced account'])test('a NEW operation_id in the same document is refused after session_replaced: '+intent+' '+fault,async()=>{
 const s=sessionRestoreFixture(intent,{fault});
 const r=await s.run();
 assert.equal(r.connection_restore,'session_replaced');assert.equal(s.state.restores,1);assert.equal(s.gestures(),1);
 s.state.fault='none';s.state.disconnectOnGesture=false;
 for(const operationId of ['x','y']){
  const next=await s.run({operationId});
  assert.equal(next.status,'NOT_READY',JSON.stringify(next));assert.equal(next.reason,'NATIVE_MESSAGE_BOX_BLOCKED');
  assert.equal(next.connection_restore,'restore_unresolved');assert.equal(next.effect_possible,false);assert.equal(next.loginom_account,undefined);
  assert.equal(next.next_step.new_operation_id_required,true);assert.match(next.message,/reload the Loginom page/);assert.match(next.message,/No package gesture/);
 }
 assert.equal(s.state.restores,1);assert.equal(s.gestures(),1);
 s.reload();
 const reloaded=await s.run({operationId:'after-reload'});
 assert.equal(reloaded.status,'READY',JSON.stringify(reloaded));assert.equal(s.state.restores,1);
});
test('storage identity binding is refused behind an unresolved restore',async()=>{
 const s=sessionRestoreFixture('new_draft',{fault:'replaced account'});
 assert.equal((await s.run()).connection_restore,'session_replaced');
 const bound=await s.run({operationId:'identity',identityOnly:true});
 assert.equal(bound.status,'NOT_READY',JSON.stringify(bound));assert.equal(bound.connection_restore,'restore_unresolved');
 assert.equal(bound.loginom_account,undefined);assert.equal(bound.effect_possible,false);
 s.reload();
 const after=await s.run({operationId:'identity-after-reload',identityOnly:true});
 assert.equal(after.status,'BOUND',JSON.stringify(after));
});
// Review 4 of #1280: the operation that pressed "Восстановить" never binds
// storage identity on its own replaced session either.
for(const fault of ['replaced session','replaced account'])test('the restoring operation itself is refused storage identity behind its unresolved restore: '+fault,async()=>{
 const s=sessionRestoreFixture('new_draft',{fault});
 const metadata={skillRevision:'skill'};
 const prepareWith=operation_id=>prepareWorkspaceSession({metadata,request:{operation_id,intent:'new_draft',package_path:null,workflow_ref:null},
  assertAllowed(){},assertTarget(){},async record(){},async save(){},
  async prepare({recoverOnly}){return s.run({operationId:operation_id,recoverOnly});}});
 assert.equal((await prepareWith('X')).connection_restore,'session_replaced');
 s.state.fault='none';s.state.disconnectOnGesture=false;
 const z=await prepareWith('Z');
 assert.equal(z.connection_restore,'restore_unresolved');assert.equal(z.effect_possible,false);
 // The session rule admits X again, now with no previous receipt to reconcile.
 assert.equal((await prepareWith('X')).connection_restore,'session_replaced');
 const bound=await s.run({operationId:'X',identityOnly:true});
 assert.equal(bound.status,'NOT_READY',JSON.stringify(bound));assert.equal(bound.connection_restore,'restore_unresolved');
 assert.equal(bound.loginom_account,undefined);assert.equal(bound.effect_possible,false);
 const pending=sessionRestoreFixture('new_draft',{fault:'lost reconnect'});
 assert.equal((await pending.run({operationId:'X'})).connection_restore,'awaiting_original_attempt');
 const waiting=await pending.run({operationId:'X',identityOnly:true});
 assert.equal(waiting.status,'NOT_READY',JSON.stringify(waiting));assert.equal(waiting.connection_restore,'restore_unresolved');
 assert.equal(waiting.loginom_account,undefined);
 s.reload();
 assert.equal((await s.run({operationId:'X',identityOnly:true})).status,'BOUND');
});
test('a NEW operation_id never passes an unresolved restore of a gesture-free open_package',async()=>{
 const s=sessionRestoreFixture('open_package');s.state.disconnectOnGesture=false;
 const metadata={skillRevision:'skill'};
 const prepareWith=operation_id=>prepareWorkspaceSession({metadata,request:{operation_id,intent:'open_package',package_path:'/user/test.lgp',workflow_ref:null},
  assertAllowed(){},assertTarget(){},async record(){},async save(){},
  async prepare({recoverOnly}){return s.run({operationId:operation_id,recoverOnly});}});
 assert.equal((await prepareWith('op1')).status,'READY');
 assert.equal(s.gestures(),1);
 s.state.fault='lost reconnect';s.state.disconnectOnVerify=true;
 const op2=await prepareWith('op2');
 assert.equal(op2.connection_restore,'awaiting_original_attempt',JSON.stringify(op2));assert.equal(op2.effect_possible,false);assert.equal(s.state.restores,1);
 // Loginom reconnects on another native session and closes the prompt.
 s.state.reconnect();s.connection.FSession={};s.state.shown=false;
 await assert.rejects(prepareWith('op3'),/operation conflict/);
 const page=await s.run({operationId:'op3'});
 assert.equal(page.status,'NOT_READY',JSON.stringify(page));assert.equal(page.connection_restore,'restore_unresolved');
 const same=await prepareWith('op2');
 assert.equal(same.status,'NOT_READY');assert.equal(same.connection_restore,'session_replaced');
 assert.equal(s.state.restores,1);assert.equal(s.gestures(),1);
});
for(const fault of ['gesture_unconfirmed','attempted'])test('a pressed restore is never treated as a no-effect refusal: '+fault,async()=>{
 const metadata={skillRevision:'skill',workspacePreparation:{identity:JSON.stringify({operation_id:'op2',intent:'open_package',package_path:'/user/test.lgp',workflow_ref:null}),
  operation_id:'op2',attempted:true,effect_possible:false,state:{status:'NOT_READY',reason:'NATIVE_MESSAGE_BOX_BLOCKED',connection_restore:fault,
   effect_possible:false,created_draft:false,authenticated:true}}};
 await assert.rejects(prepareWorkspaceSession({metadata,request:{operation_id:'op3',intent:'open_package',package_path:'/user/test.lgp',workflow_ref:null},
  assertAllowed(){},assertTarget(){},async record(){},async save(){},async prepare(){throw Error('must not prepare');}}),/operation conflict/);
});
for(const intent of ['new_draft','open_package'])test('a receipt lost after the restore click is an unconfirmed attempt, not session_replaced: '+intent,async()=>{
 const s=sessionRestoreFixture(intent,{fault:'reload at click'});
 const r=await s.run();
 assert.equal(r.status,'NOT_READY');assert.equal(r.connection_restore,'attempted',JSON.stringify(r));
 assert.equal(r.next_step.same_operation_id,true);assert.equal(s.state.restores,1);
});
// Review 3 of #1280: the restore lock covers every operation except the one
// that pressed "Восстановить", including replay of an earlier verified one.
// Bind-only never presses it, and a deadline keeps the pressed state.
const restoreSession=(s,intent='open_package')=>{
 const metadata={skillRevision:'skill'};
 const prepareWith=(operation_id,extra={})=>prepareWorkspaceSession({metadata,request:{operation_id,intent,
  package_path:intent==='open_package'?'/user/test.lgp':null,workflow_ref:null},
  assertAllowed(){},assertTarget(){},async record(){},async save(){},
  async prepare({recoverOnly}){return s.run({operationId:operation_id,recoverOnly,...extra});}});
 return {metadata,prepareWith};
};
for(const intent of ['new_draft','open_package'])test('replay of an earlier verified operation is refused behind another operation\'s replaced restore: '+intent,async()=>{
 const s=sessionRestoreFixture('open_package');s.state.disconnectOnGesture=false;
 const {metadata,prepareWith}=restoreSession(s);
 const op1=await s.run({operationId:'op1',intent,...(intent==='new_draft'?{packagePath:null}:{})});
 assert.equal(op1.status,'READY',JSON.stringify(op1));
 s.state.fault='replaced account';s.state.disconnectOnVerify=true;
 const op2=await prepareWith('op2');
 assert.equal(op2.connection_restore,'session_replaced',JSON.stringify(op2));assert.equal(s.state.restores,1);
 // The exact earlier request reaches the page through the session layer.
 const replay=await s.run({operationId:'op1',intent,...(intent==='new_draft'?{packagePath:null}:{})});
 assert.equal(replay.status,'NOT_READY',JSON.stringify(replay));assert.equal(replay.reason,'NATIVE_MESSAGE_BOX_BLOCKED');
 assert.equal(replay.connection_restore,'restore_unresolved');assert.equal(replay.loginom_account,undefined);
 assert.equal(replay.next_step.new_operation_id_required,true);assert.match(replay.message,/earlier package gesture may have taken effect/);
 const sameOpen=await prepareWith('op1');
 assert.equal(sameOpen.status,'NOT_READY',JSON.stringify(sameOpen));assert.equal(sameOpen.connection_restore,'restore_unresolved');
 assert.equal(metadata.workspaceReady,false);
 // op2 opens the package over op1's draft; nothing is repeated after it.
 assert.equal(s.state.restores,1);assert.equal(s.gestures(),intent==='new_draft'?2:1);
});
test('replay of the earlier operation is refused while another operation\'s restore is pending',async()=>{
 const s=sessionRestoreFixture('open_package');s.state.disconnectOnGesture=false;
 assert.equal((await s.run({operationId:'op1'})).status,'READY');
 s.state.fault='lost reconnect';s.state.disconnectOnVerify=true;
 assert.equal((await s.run({operationId:'op2'})).connection_restore,'awaiting_original_attempt');
 s.state.reconnect();s.state.shown=false;
 const replay=await s.run({operationId:'op1',recoverOnly:true});
 assert.equal(replay.status,'NOT_READY',JSON.stringify(replay));assert.equal(replay.connection_restore,'restore_unresolved');
 // The pressing operation itself still settles on its own baseline.
 const owner=await s.run({operationId:'op2'});
 assert.equal(owner.status,'READY',JSON.stringify(owner));
 assert.equal((await s.run({operationId:'op1',recoverOnly:true})).status,'READY');
 assert.equal(s.state.restores,1);assert.equal(s.gestures(),1);
});
test('bind-only preparation never presses the restore prompt',async()=>{
 const s=sessionRestoreFixture('open_package');s.state.disconnectOnGesture=false;
 assert.equal((await s.run({operationId:'op1'})).status,'READY');
 s.state.fault='replaced account';s.state.disconnectOnVerify=true;
 const bound=await s.run({operationId:'bind',bindOpenOnly:true,timeoutMs:5000});
 assert.equal(bound.status,'NOT_READY',JSON.stringify(bound));assert.equal(bound.reason,'NATIVE_MESSAGE_BOX_BLOCKED');
 assert.equal(bound.connection_restore,'bind_only');assert.match(bound.message,/did not press/);
 assert.equal(bound.effect_possible,false);assert.equal(bound.loginom_account,undefined);
 assert.equal(s.state.restores,0);assert.equal(s.gestures(),1);
 // Bind-only left no restore receipt; the owner of the session still may answer.
 assert.equal(s.f.context.__loginomDockPreparationV1.receipts.get('bind')?.restore,undefined);
 const owner=await s.run({operationId:'op1',recoverOnly:true});
 assert.equal(owner.connection_restore,'session_replaced',JSON.stringify(owner));assert.equal(s.state.restores,1);
});
for(const intent of ['new_draft','open_package'])test('a deadline after the restore click keeps the pressed restore: '+intent,async()=>{
 const s=sessionRestoreFixture(intent,{fault:'lost reconnect'});
 // The reconnect wait consumes the rest of this call's deadline.
 s.f.page.waitForFunction=async(fn,arg,{timeout})=>{await s.f.page.waitForTimeout(timeout);throw Error('timeout');};
 const {prepareWith}=restoreSession(s,intent);
 const r=await prepareWith('op1');
 assert.equal(r.status,'NOT_READY');assert.equal(r.reason,'DEADLINE');
 assert.equal(r.connection_restore,'awaiting_original_attempt',JSON.stringify(r));assert.equal(r.next_step.same_operation_id,true);
 assert.match(r.message,/pressed "Восстановить" once/);assert.equal(s.state.restores,1);
 await assert.rejects(prepareWith('op2'),/operation conflict/);
 // The page receipt, not only the returned field, holds the lock.
 const page=await s.run({operationId:'op2'});
 assert.equal(page.status,'NOT_READY',JSON.stringify(page));assert.equal(page.connection_restore,'restore_unresolved');
 assert.equal(s.state.restores,1);assert.equal(s.gestures(),1);
});
test('a deadline after the click of a gesture-free preparation keeps its operation',async()=>{
 const s=sessionRestoreFixture('open_package');s.state.disconnectOnGesture=false;
 const {prepareWith}=restoreSession(s);
 assert.equal((await prepareWith('op1')).status,'READY');
 s.state.fault='lost reconnect';s.state.disconnectOnVerify=true;
 s.f.page.waitForFunction=async(fn,arg,{timeout})=>{await s.f.page.waitForTimeout(timeout);throw Error('timeout');};
 const op2=await prepareWith('op2');
 assert.equal(op2.reason,'DEADLINE');assert.equal(op2.effect_possible,false);
 assert.equal(op2.connection_restore,'awaiting_original_attempt',JSON.stringify(op2));
 await assert.rejects(prepareWith('op3'),/operation conflict/);
 assert.equal(s.state.restores,1);assert.equal(s.gestures(),1);
});

// D48b: after Loginom's native error box took the plain tid the shared restore prompt is msgbox-1 with msgbox-1;tlb;yes/no.
for(const intent of ['new_draft','open_package'])test('D48b numbered msgbox-1 restore prompt is answered once and verified again: '+intent,async()=>{
 const s=sessionRestoreFixture(intent,{boxTid:'msgbox-1'});
 const r=await s.run();
 assert.equal(r.status,'READY',JSON.stringify(r));assert.equal(s.state.restores,1);assert.equal(s.gestures(),1);
});
for(const intent of ['new_draft','open_package'])for(const fault of ['retry text','foreign buttons','mixed buttons','no baseline'])test('D48b numbered msgbox-1 prompt is never answered when unproven or different: '+intent+' '+fault,async()=>{
 const s=sessionRestoreFixture(intent,{fault,boxTid:'msgbox-1'});
 const r=await s.run();
 assert.equal(r.status,'NOT_READY');assert.equal(r.reason,'NATIVE_MESSAGE_BOX_BLOCKED');assert.equal(s.state.restores,0);
});
