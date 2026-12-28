import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const absolute = 'https://studio.example.invalid/app/#packages/analyst/demo.lgp/Unit2/workflow';

test('collaboration share exposes mutates_package on top level and omits allOf/if/then', () => {
  const op = findStudioOp('dock_collaboration_share');
  assert.ok(op);
  assert.equal(op.mutates_package, false);
  assert.equal(op.action.mutates_package, undefined);
  assert.equal(op.tool.inputSchema.allOf, undefined);
  assert.match(op.tool.inputSchema.properties.link_kind.description ?? '', /copy/i);
  assert.throws(() => op.prepare({
    operation_id: 'share-no-kind', document_id: 'doc-1', workflow_id: 'wf-1', command: 'copy',
  }, createStudioFixture().workspaceContext), /link_kind/);
});
const relative = 'https://studio.example.invalid/app/#packages/./demo.lgp/Unit2/workflow';
const command = {operation_id:'share-1', document_id:'doc-1', workflow_id:'wf-1', command:'read'};

function shareFixture({path='/analyst/demo.lgp', readOnly=false, denied=false, loseReply=false, escapeOnly=false,
  loadingMask=false, draftFormRemains=false, menuReopenDelay=0, newTabShareDelay=0, emptyOpens=0, hideDelay=0} = {}) {
  const f = createStudioFixture({packagePath:path, readOnly});
  const body = f.document.body;
  let clipboard = null;
  let clicked = 0;
  let opened = 0;
  let openAttempts = 0;
  let emptyCloses = 0;
  let saves = 0;
  let tabOpenedAt = -Infinity;
  const shown = [];
  let menu;
  let closedAt=-Infinity;
  let toast;
  const closeMenu=(delay=0)=>{
    if (opened<=emptyOpens) emptyCloses++;
    const closingMenu=menu;
    const close=()=>{
      closingMenu.remove();
      closedAt=Date.now();
    };
    if (delay) setTimeout(close,delay);
    else close();
  };
  const absoluteUrl = path?.startsWith('/temp/') ? absolute.replace('/analyst/', '/temp/') : absolute;
  const unit={ParentNode:f.pkg,GetNodeName:()=>['Unit2']};
  f.workflow.ParentNode=unit;
  f.workflow.GetNodeName=()=>'workflow';
  const record=(node,childNodes=[])=>({data:{node},childNodes,isExpanded:()=>true});
  const branch=(name,parent)=>record({ParentNode:parent,GetNodeName:()=>name});
  const variables=branch('variables',f.pkg), vendors=branch('vendors',unit), connections=branch('connections',unit);
  const pkgRecord=record(f.pkg,[variables,branch('references',f.pkg),branch('reports',f.pkg),
    record(unit,[record(f.workflow),vendors,connections])]);
  const workspace=f.main.Items.Workspace;
  const otherTab=f.addElement(body,'div',{tid:'MF;Workspace;t.br;tb-2'});
  const otherCard={Controller:{},tab:{el:{dom:otherTab}}};
  let active=f.card;
  workspace.getActiveTab=()=>active;
  workspace.items={contains:card=>card===f.card||card===otherCard};
  workspace.setActiveTab=card=>{
    active.tab.el.dom.classList.remove('x-tab-active');
    active=card;
    active.tab.el.dom.classList.add('x-tab-active');
  };
  f.main.FMapStore={GetNodeByRef:pkg=>pkg===f.pkg?pkgRecord:null};
  f.main.DoSavePackage=f.main.DoSavePackageAs=()=>{ saves++; };
  f.main.ShowNode=async target=>{
    shown.push(target.data.node);
    otherCard.Controller.Node=target;
    workspace.setActiveTab(otherCard);
    tabOpenedAt=Date.now();
  };
  const share = f.addElement(body, 'button', {tid:'MF;TF-1;share', ext:{disabled:false}});
  const otherShare=f.addElement(body,'button',{tid:'MF;TF-2;share',ext:{disabled:false}});
  otherShare.rect.y=90;
  const tabRoot=f.addElement(body,'div',{tid:'MF;TF-1'});
  const modelForm=f.addElement(tabRoot,'div',{tid:'MF;TF-1;ModelForm'});
  tabRoot.rect.y=modelForm.rect.y=200;
  if (loadingMask) {
    const disabledColumn=f.addElement(body,'div',{tid:'HomePage;colActionClean',className:'x-item-disabled'});
    const mask=f.addElement(disabledColumn,'div',{className:'x-mask x-border-box'});
    disabledColumn.rect.y=mask.rect.y=240;
  }
  share.click=otherShare.click=()=>{
    const tab=active===f.card?'MF;TF-1':'MF;TF-2';
    const node=active.Controller.Node.data.node;
    const tail=node===f.pkg?'':node===unit?'/Unit2':node.ParentNode===unit && node!==f.workflow?
      '/Unit2/'+node.GetNodeName() : node===f.workflow?'/Unit2/workflow':'/'+node.GetNodeName();
    const local=absoluteUrl.replace('/Unit2/workflow',tail);
    const personal=relative.replace('/Unit2/workflow',tail);
    if (menu?.isConnected) { if (!escapeOnly) closeMenu(); return; }
    openAttempts++;
    if (active===otherCard && Date.now()-tabOpenedAt<newTabShareDelay) return;
    if (Date.now()-closedAt<menuReopenDelay) return;
    opened++;
    const empty=opened<=emptyOpens;
    menu = f.addElement(body, 'div', {tid:tab+';share;mn',className:'x-menu',
      ext:empty && hideDelay?{hide:()=>closeMenu(hideDelay)}:undefined});
    const form = f.addElement(menu, 'div', {tid:tab+';ShareForm'});
    if (!path) {
      for (const label of ['Absolute','Relative'])
        Object.assign(f.addElement(form,'input',{tid:'ShareForm;txt'+label+'Url'}),{value:''});
      tabRoot.classList.add('bg-mask-message');
      setTimeout(()=>{
        if (!draftFormRemains) closeMenu();
        tabRoot.classList.remove('bg-mask-message');
        toast = f.addElement(body, 'div', {tid:'toast-2',className:'x-window bg-notify-msg-color-error',
          ext:{$className:'Ext.window.Toast'}});
        f.addElement(toast, 'div', {tid:'toast-2;p.h;p.t',text:'Ошибка'});
        f.addElement(toast, 'div', {tid:'toast-2;cnt;cnt;cmp'});
        f.addElement(toast, 'div', {tid:'toast-2;cnt;cnt;MessagesView',text:'Текущий пакет не сохранён'});
        f.addElement(toast, 'button', {tid:'toast-2;p.h;close'}).click = () => {
          toast.remove();
          const mask=f.addElement(tabRoot,'div',{className:'x-mask-msg',text:'Загрузка'});
          setTimeout(()=>mask.remove(),60);
        };
      },30);
      return;
    }
    if (loadingMask) {
      tabRoot.classList.add('bg-mask-message');
      modelForm.classList.add('bg-mask-message');
      const message=f.addElement(tabRoot,'div',{className:'x-mask-msg',text:'Загрузка'});
      setTimeout(()=>{
        tabRoot.classList.remove('bg-mask-message');
        modelForm.classList.remove('bg-mask-message');
        message.remove();
      },60);
    }
    for (const [label,url,hidden] of [['Absolute',local,false],['Relative',personal,path.startsWith('/temp/')]]) {
      const field = f.addElement(form, 'div', {tid:'ShareForm;txt'+label+'Url'});
      if (hidden) field.style.display = 'none';
      Object.assign(f.addElement(field, 'input'), {value:empty?'':url, readOnly:true});
      const button = f.addElement(form, 'button', {tid:'ShareForm;btnCopy'+label+'Url'});
      button.rect.x = label==='Absolute' ? 200 : 400;
      if (hidden) button.style.display = 'none';
      button.click = () => { clicked++; clipboard=url; };
    }
  };
  Object.assign(f.globals, {URL,setTimeout,clearTimeout,navigator:{clipboard:{async readText() {
    if (denied) throw Error('Clipboard permission denied');
    return clipboard;
  }}}});
  const page = {
    ...f.page,
    evaluate:async (fn,arg) => structuredClone(await runInNewContext(
      typeof fn==='string' ? fn : `(${fn})(${JSON.stringify(arg)})`,f.globals)),
    mouse:{click:async (x,y)=>f.document.elementFromPoint(x,y).click()},
    keyboard:{press:async key=>{ assert.equal(key,'Escape'); closeMenu(); }},
  };
  const runtime = createActionRuntime({
    pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:f.workspaceContext.studioWorkspace,
    execute:async code=>{
      const result = await Function('return ('+code+')')()(page);
      if (loseReply && opened && result?.status==='SUCCEEDED') {
        loseReply=false;
        throw Error('Lost browser reply');
      }
      return result;
    },
  });
  const run = request => {
    const {workflow_id,...input}={...command,...request};
    return runtime.runStudioOp(findStudioOp('dock_collaboration_share'),workflow_id?{...input,workflow_id}:input);
  };
  return {...f,runtime,run,share,otherShare,tabRoot,absoluteUrl,shown,workspace,opened:()=>opened,clicked:()=>clicked,
    openAttempts:()=>openAttempts,emptyCloses:()=>emptyCloses,saves:()=>saves,
    clean:()=>!menu?.isConnected&&!toast?.isConnected};
}

function coverShareButton(f, isCovered, button=f.share) {
  const hitTest=f.document.elementFromPoint.bind(f.document);
  f.document.elementFromPoint=(x,y)=>{
    const hit=hitTest(x,y);
    return hit===button && isCovered()?f.tabRoot:hit;
  };
}

test('Open URL describes how to prepare a fresh session for a Share URL', () => {
  const {description} = findStudioOp('dock_package_open_url').tool;
  assert.match(description, /dock_prepare[^.]*new_draft/);
  assert.match(description, /Do not[^.]*URL[^.]*open_package/);
});

test('reads the actual Share fields from a prepared read-only package and closes the menu',async () => {
  const f=shareFixture({readOnly:true,escapeOnly:true});
  const result=await f.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.absolute_url,absolute);
  assert.equal(result.output.relative_url,relative);
  assert.equal(result.output.has_relative_url,true);
  assert.equal(result.output.inputs_readonly,true);
  assert.deepEqual(result.output.package_ref,{path:'/analyst/demo.lgp',persisted:true,read_only:true});
  assert.equal(result.output.target_kind,'workflow');
  assert.equal(result.output.target_path,'Unit2/workflow');
  assert.equal(result.output.package_saved,false);
  assert.equal(f.clean(),true);
});

test('saved Share waits for the tab loading mask and ignores a disabled column mask',async () => {
  const f=shareFixture({loadingMask:true,escapeOnly:true});
  const read=await f.run();
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
  assert.equal(read.output.absolute_url,absolute);
  assert.equal(f.clean(),true);
  const copy=await f.run({operation_id:'copy-saved',command:'copy',link_kind:'relative'});
  assert.equal(copy.status,'SUCCEEDED',JSON.stringify(copy));
  assert.equal(copy.output.copied_url,relative);
  assert.equal(f.clicked(),1);
  assert.equal(f.clean(),true);
});

test('a persistent unmasked active tab allows Share read and copy',async () => {
  const f=shareFixture();
  const mask=f.addElement(f.document.body,'div',{tid:'MF;TF-1;ModelForm',className:'bg-mask-message',
    ext:{isMasked:()=>false}});
  mask.rect.y=250;
  const read=await f.run();
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
  assert.equal(read.output.absolute_url,absolute);
  const copy=await f.run({operation_id:'copy-unmasked',command:'copy',link_kind:'relative'});
  assert.equal(copy.status,'SUCCEEDED',JSON.stringify(copy));
  assert.equal(copy.output.copied_url,relative);
  assert.equal(f.clicked(),1);
  assert.equal(f.clean(),true);
  assert.equal(mask.isConnected,true);
});

for (const [label,tid,ext] of [
  ['native mask is active','MF;TF-1',{isMasked:()=>true}],
  ['native mask state is unknown','MF;TF-1',{}],
  ['unmasked element belongs to another tab','MF;TF-2',{isMasked:()=>false}],
]) test('Share remains blocked when the '+label,async () => {
  const f=shareFixture();
  const mask=f.addElement(f.document.body,'div',{tid,className:'bg-mask-message',ext});
  mask.rect.y=250;
  const result=await f.run();
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'SHARE_UI_BLOCKED');
  assert.equal(f.opened(),0);
  assert.equal(mask.isConnected,true);
});

test('Share refuses to open behind a global ExtJS backdrop',async () => {
  for (const root of [null,'MF']) {
    const f=shareFixture();
    const parent=root?f.addElement(f.document.body,'div',{tid:root}):f.document.body;
    const mask=f.addElement(parent,'div',{className:'x-mask x-border-box'});
    const result=await f.run();
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,'SHARE_UI_BLOCKED');
    assert.equal(f.opened(),0);
    assert.equal(mask.isConnected,true);
  }
});

for (const draftFormRemains of [false,true]) test(
  'draft Share handles the numbered error toast '+(draftFormRemains?'alongside the form':'after the form closes'),async () => {
  const f=shareFixture({path:null,draftFormRemains,menuReopenDelay:250});
  const read=await f.run();
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
  const {package_ref, ...notice}=read.output;
  assert.deepEqual(package_ref,{path:null,persisted:false,read_only:false});
  assert.deepEqual(notice,{share_available:false,saved:false,notice_heading:'Ошибка',
    notice_text:'Текущий пакет не сохранён',absolute_url:null,relative_url:null,has_relative_url:false,package_saved:false});
  const copy=await f.run({operation_id:'copy-draft',command:'copy',link_kind:'absolute'});
  assert.equal(copy.status,'NOT_APPLIED',JSON.stringify(copy));
  assert.equal(copy.error.code,'SHARE_DRAFT_UNSAVED');
  assert.equal(copy.cleanup_complete,true);
  assert.equal(f.clicked(),0);
  assert.equal(f.clean(),true);
});

test('a shared read-only package exposes only the absolute link and restores the tab after refused relative copy',async () => {
  const f=shareFixture({path:'/temp/demo.lgp',readOnly:true});
  const read=await f.run();
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
  assert.equal(read.output.absolute_url,f.absoluteUrl);
  assert.equal(read.output.relative_url,null);
  assert.equal(read.output.has_relative_url,false);
  const copy=await f.run({operation_id:'copy-shared',command:'copy',link_kind:'relative',
    target:'variables',return_to_scenario:false});
  assert.equal(copy.status,'NOT_APPLIED',JSON.stringify(copy));
  assert.equal(copy.error.code,'SHARE_RELATIVE_URL_UNAVAILABLE');
  assert.equal(copy.effect_possible,false);
  assert.equal(f.clicked(),0);
  assert.equal(f.clean(),true);
  assert.equal(f.workspace.getActiveTab(),f.card);
});

test('Share reopens a buffered menu for consecutive absolute and relative copies',async () => {
  const f=shareFixture({menuReopenDelay:250});
  const first=await f.run({command:'copy',link_kind:'absolute'});
  assert.equal(first.status,'SUCCEEDED',JSON.stringify(first));
  assert.equal(first.output.copied_url,absolute);
  assert.equal(f.clicked(),1);
  const second=await f.run({operation_id:'copy-next',command:'copy',link_kind:'relative'});
  assert.equal(second.status,'SUCCEEDED',JSON.stringify(second));
  assert.equal(second.output.copied_url,relative);
  assert.equal(f.clicked(),2);
  assert.equal(f.opened(),2);
  assert.equal(f.clean(),true);
});

test('Share waits for the TabForm redraw after closing the previous menu',async () => {
  const f=shareFixture();
  const read=await f.run();
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
  assert.equal(f.clean(),true);
  let hits=0;
  coverShareButton(f,()=>{
    assert.equal(f.openAttempts(),1);
    return ++hits===1;
  });
  const copy=await f.run({operation_id:'copy-after-redraw',command:'copy',link_kind:'relative'});
  assert.equal(copy.status,'SUCCEEDED',JSON.stringify(copy));
  assert.equal(copy.output.copied_url,relative);
  assert.equal(hits,2);
  assert.equal(f.openAttempts(),2);
  assert.equal(f.clicked(),1);
  assert.equal(f.saves(),0);
  assert.equal(f.clean(),true);
});

test('Share times out without clicking when TabForm keeps covering the button',async () => {
  const f=shareFixture();
  coverShareButton(f,()=>true);
  const started=performance.now();
  const result=await f.run({command:'copy',link_kind:'absolute'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'SHARE_BUTTON_UNAVAILABLE');
  assert.ok(performance.now()-started>=950,'Share returned before the readiness timeout');
  assert.equal(f.openAttempts(),0);
  assert.equal(f.clicked(),0);
  assert.equal(f.saves(),0);
});

for (const [label,code,interrupt] of [
  ['a foreign overlay','SHARE_UI_BLOCKED',f=>f.addElement(f.document.body,'div',{className:'x-window'})],
  ['an active tab change','SHARE_WORKSPACE_CHANGED',f=>f.main.ShowNode(f.main.FMapStore.GetNodeByRef(f.pkg))],
]) test('Share stops waiting for button readiness on '+label,async () => {
  const f=shareFixture();
  let hits=0;
  coverShareButton(f,()=>{
    if (++hits===1) queueMicrotask(()=>interrupt(f));
    return true;
  });
  const result=await f.run({command:'copy',link_kind:'absolute'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,code);
  assert.equal(hits,1);
  assert.equal(f.openAttempts(),0);
  assert.equal(f.clicked(),0);
  assert.equal(f.saves(),0);
});

test('Share reopens a buffered menu after reading a shared workflow and still refuses relative copy',async () => {
  const f=shareFixture({path:'/temp/demo.lgp',readOnly:true,menuReopenDelay:250});
  const read=await f.run();
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
  assert.equal(read.output.absolute_url,f.absoluteUrl);
  assert.equal(read.output.has_relative_url,false);
  const copy=await f.run({operation_id:'copy-shared-next',command:'copy',link_kind:'relative'});
  assert.equal(copy.status,'NOT_APPLIED',JSON.stringify(copy));
  assert.equal(copy.error.code,'SHARE_RELATIVE_URL_UNAVAILABLE');
  assert.equal(f.clicked(),0);
  assert.equal(f.opened(),2);
  assert.equal(f.clean(),true);
});

for (const command of ['read','copy']) test('Share can '+command+' when a new workflow tab takes 700 ms to become ready',async () => {
  const f=shareFixture({newTabShareDelay:700});
  f.controller.Node=f.main.FMapStore.GetNodeByRef(f.pkg);
  const result=await f.run({command,target:'workflow',module_id:'Unit2',
    ...(command==='copy'?{link_kind:'relative'}:{})});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.target_path,'Unit2/workflow');
  assert.equal(result.output.absolute_url,absolute);
  if (command==='copy') assert.equal(result.output.copied_url,relative);
  assert.equal(f.clicked(),command==='copy'?1:0);
  assert.equal(f.saves(),0);
  assert.equal(f.opened(),1);
  assert.equal(f.workspace.getActiveTab(),f.card);
  assert.equal(f.clean(),true);
});

test('Share stops after five retries when the new workflow tab never responds',async () => {
  const f=shareFixture({newTabShareDelay:Infinity});
  f.controller.Node=f.main.FMapStore.GetNodeByRef(f.pkg);
  const result=await f.run({command:'copy',link_kind:'absolute',target:'workflow',module_id:'Unit2'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'SHARE_FORM_UNAVAILABLE');
  assert.equal(result.effect_possible,false);
  assert.equal(f.openAttempts(),6);
  assert.equal(f.clicked(),0);
  assert.equal(f.saves(),0);
  assert.equal(f.workspace.getActiveTab(),f.card);
  assert.equal(f.clean(),true);
});

test('Share closes a stuck empty form and retries through a blocked button hit-test',async () => {
  const f=shareFixture({emptyOpens:1,hideDelay:90,escapeOnly:true,menuReopenDelay:300});
  f.controller.Node=f.main.FMapStore.GetNodeByRef(f.pkg);
  let retryHits=0;
  coverShareButton(f,()=>f.emptyCloses()>0 && ++retryHits===1,f.otherShare);
  const result=await f.run({command:'copy',link_kind:'relative',target:'workflow',module_id:'Unit2'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.copied_url,relative);
  assert.equal(retryHits,2);
  assert.equal(f.openAttempts(),2);
  assert.equal(f.emptyCloses(),1);
  assert.equal(f.clicked(),1);
  assert.equal(f.saves(),0);
  assert.equal(f.clean(),true);
});

test('Share gives up and closes the menu when every form stays empty',async () => {
  const f=shareFixture({emptyOpens:Infinity,menuReopenDelay:300});
  f.controller.Node=f.main.FMapStore.GetNodeByRef(f.pkg);
  const result=await f.run({command:'copy',link_kind:'absolute',target:'workflow',module_id:'Unit2'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'SHARE_FORM_UNAVAILABLE');
  assert.equal(result.effect_possible,false);
  assert.ok(f.openAttempts()>1 && f.openAttempts()<=6);
  assert.equal(f.emptyCloses(),f.opened());
  assert.equal(f.clicked(),0);
  assert.equal(f.saves(),0);
  assert.equal(f.clean(),true);
});

for (const [link_kind,denied,url] of [['relative',false,relative],['absolute',true,absolute]]) {
  test('copies the '+link_kind+' field and reports clipboard verification accurately',async () => {
    const f=shareFixture({denied});
    const result=await f.run({command:'copy',link_kind});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
    assert.equal(result.output.panel_remained_open,true);
    assert.equal(result.output.clipboard_verified,!denied);
    assert.equal(result.output.copied_url,url);
    assert.equal(f.clicked(),1);
    assert.equal(f.clean(),true);
  });
}

test('copy is limited to a headless CLI and requires a link kind',async () => {
  const f=shareFixture();
  await assert.rejects(f.run({command:'copy'}),/link_kind/);
  f.workspaceContext.studioWorkspace.metadata.browserWindowMode='visible';
  await assert.rejects(f.run({command:'copy',link_kind:'absolute'}),/isolated headless CLI/);
  assert.equal(f.opened(),0);
});

test('reads tree targets and returns to the original scenario by default',async () => {
  const f=shareFixture({readOnly:true});
  const cases=[
    ['package_root','package',''],['variables','variables','variables'],['references','references','references'],
    ['reports','reports','reports'],['module','module','Unit2'],
    ['connections','connections','Unit2/connections'],['vendors','vendors','Unit2/vendors'],
    ['workflow','workflow','Unit2/workflow'],
  ];
  for (const [target,kind,path] of cases) {
    const result=await f.run({operation_id:target,target,...(target==='vendors'?{module_id:'Unit2'}:{})});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.target_kind,kind);
    assert.equal(result.output.target_path,path);
    assert.equal(result.output.returned_to_scenario,true);
    assert.equal(f.workspace.getActiveTab(),f.card);
    assert.equal(f.clean(),true);
  }
  assert.equal(f.shown.length,cases.length-1);
});

test('keeps the selected package tab when requested and inspects its Share button without opening it',async () => {
  const f=shareFixture();
  const read=await f.run({target:'variables',return_to_scenario:false});
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
  assert.equal(read.effect_possible,false);
  assert.equal(read.output.returned_to_scenario,false);
  const inspect=await f.run({operation_id:'inspect-share',command:'inspect_context'});
  assert.equal(inspect.status,'SUCCEEDED',JSON.stringify(inspect));
  assert.equal(inspect.output.active_tab_tid,'MF;Workspace;t.br;tb-2');
  assert.equal(inspect.output.share_button_visible,true);
  assert.equal(inspect.output.share_button_disabled,false);
  assert.equal(f.opened(),1);
  assert.equal(f.clean(),true);
});

test('inspect_context also reports a disabled or absent Share button',async () => {
  const f=shareFixture();
  f.share.disabled=true;
  const disabled=await f.run({command:'inspect_context'});
  assert.equal(disabled.output.share_button_visible,true);
  assert.equal(disabled.output.share_button_disabled,true);
  f.share.remove();
  f.controller.Node={data:{node:{}}};
  const absent=await f.run({operation_id:'inspect-outside',command:'inspect_context'});
  assert.equal(absent.output.share_button_visible,false);
  assert.equal(absent.output.share_button_disabled,null);
  assert.equal(absent.output.package_ref,null);
  assert.equal(f.opened(),0);
});

test('operation inspection verifies a lost copy reply without touching the clipboard twice',async () => {
  const f=shareFixture({loseReply:true});
  const original=await f.run({command:'copy',link_kind:'absolute',target:'variables',return_to_scenario:false});
  assert.equal(original.status,'AMBIGUOUS',JSON.stringify(original));
  const inspected=await f.runtime.inspect({operationId:command.operation_id});
  assert.equal(inspected.output.state,'resolved',JSON.stringify(inspected));
  assert.equal(inspected.output.outcome.output.clipboard_verified,true);
  assert.equal(f.clicked(),1);
  assert.equal(f.clean(),true);
});

test('a package prepared by opening a root link can read Share without a workflow ID',async () => {
  const f=shareFixture();
  const state=f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  state.workflow_ref=null;
  f.workspaceContext.studioWorkspace.metadata.workflowRef=null;
  delete f.prepReceipt.workflowId;
  await f.main.ShowNode(f.main.FMapStore.GetNodeByRef(f.pkg));
  const result=await f.run({workflow_id:undefined});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.target_kind,'package');
  assert.equal(result.output.target_path,'');
});
