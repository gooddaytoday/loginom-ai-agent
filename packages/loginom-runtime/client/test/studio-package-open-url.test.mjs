import assert from 'node:assert/strict';
import test from 'node:test';
import {chromium} from 'playwright';
import {createActionRuntime} from '../lib/executor.mjs';
import {createStorageBinding} from '../lib/storage-policy.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createUserWorkflowBindings} from '../lib/user-workflow.mjs';
import {prepareWorkspaceSession} from '../lib/workspace.mjs';

const op = findStudioOp('dock_package_open_url');
const origin = 'https://studio.example.test';
const loginomUrl = origin + '/app/';
const submodelGuid = '00000000-0000-4000-8000-000000000001';
const reportGuid = '00000000-0000-4000-8000-000000000002';

test('foreign origins, unsupported schemes and malformed share paths receive no-effect receipts', async () => {
  const runtime = createActionRuntime({
    pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:{metadata:{},loginomUrl},
    execute:async code=>Function('return (' + code + ')')()({evaluate:()=>assert.fail('Refusal reached Studio')}),
  });
  const hash='#packages/./sales.lgp/Unit2/workflow';
  const links=[
    'https://other.studio.example.test/app/'+hash,origin+':8443/app/'+hash,'blob:'+loginomUrl+hash,
    hash,loginomUrl+'#packages/%2e%2e/sales.lgp/Unit2',loginomUrl+'#packages/./a%2fb.lgp/Unit2',
    loginomUrl+'#packages/./sales.lgp/Unit1/workflow/'+Array(9).fill(submodelGuid).join('/unit/workflow/'),
    loginomUrl+'#packages/./sales%zz.lgp/Unit2',loginomUrl+'#packages/./sales.lgp/Unit2/workflow/extra',
    ...[
      'shared/%2e%2e/folder/sales.lgp/Unit2', './folder/./sales.lgp/Unit2',
      'shared/folder//sales.lgp/Unit2', './bad%2ffolder/sales.lgp/Unit2',
      'shared/archive.LGP/folder/sales.lgp/Unit2', './folder/sales.lgp/Unit2/..',
      'shared/folder/sales/Unit2',
    ].map(path=>loginomUrl+'#packages/'+path),
  ];
  for(const [index,url] of links.entries()){
    const result=await runtime.runStudioOp(op,{operation_id:'invalid-'+index,url});
    assert.equal(result.status,'NOT_APPLIED');
    assert.equal(result.effect_possible,false);
    assert.equal(result.error.code,'INVALID_SHARE_URL',url);
  }
});

async function browserFixture(t,{loseReply=false,nativeBackslashes=false,dirty=false,retainOnClose=false,
  loseFocusOnClose=false,transientMask=false,initialPath=null,draftDirty=false,draftNotEmpty=false,draftRunning=false,
  draftEditedDuringOpen=false,draftHasLinks=false,packageDirectory=null,openMessage=null,openToast=null,rejectTargetLookup=false}={}) {
  const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,chromiumSandbox:true,args:['--no-proxy-server']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<main></main>'}));
  await page.goto(loginomUrl);
  let documentNavigations=0;
  page.on('framenavigated',frame=>{if(frame===page.mainFrame())documentNavigations++;});
  await page.evaluate(({submodelGuid,reportGuid,nativeBackslashes,dirty,retainOnClose,loseFocusOnClose,transientMask,
    initialPath,draftDirty,draftNotEmpty,draftRunning,draftEditedDuringOpen,draftHasLinks,openMessage,openToast,rejectTargetLookup})=>{
    const calls=globalThis.studioCalls={opened:[],shown:[],saves:0,closeRequests:[]};
    const showMessage=({text,heading,buttons=['ok'],hideDelay=0})=>new Promise(resolve=>{
      const box=document.createElement('div'), message=document.createElement('div');
      box.id='native-msgbox';
      box.dataset.tid='msgbox';
      box.className='x-window x-message-box';
      box.setAttribute('role','dialog');
      message.className='x-window-text';
      message.textContent=text;
      if(heading){
        const title=document.createElement('div');
        title.dataset.tid='msgbox;p.h;p.t';
        title.textContent=heading;
        box.append(title);
      }
      box.append(message);
      const component={$className:'Ext.window.MessageBox',el:{dom:box}};
      globalThis.Ext={getCmp:id=>id===box.id?component:null};
      for(const name of buttons){
        const button=document.createElement('button');
        button.dataset.tid='msgbox;tlb;'+name;
        button.textContent=name;
        button.addEventListener('click',()=>{
          (calls.messageClicks??=[]).push(name);
          if(hideDelay)setTimeout(()=>box.remove(),hideDelay);
          else box.remove();
          resolve(name);
        });
        box.append(button);
      }
      document.body.append(box);
    });
    const showToast=({text,title='Предупреждение',hideDelay=0,className='x-window x-toast',extraControl,tid='toast',bodyTid='cmp'})=>{
      const box=document.createElement('div'), message=document.createElement('div'), close=document.createElement('button');
      const heading=document.createElement('div');
      box.id='native-toast';
      box.dataset.tid=tid;
      box.className=className;
      heading.dataset.tid=tid+';p.h;p.t';
      heading.textContent=title;
      message.dataset.tid=tid+';cnt;cnt;'+bodyTid;
      message.textContent=text;
      close.dataset.tid=tid+';p.h;close';
      close.className='x-tool';
      close.setAttribute('aria-label','Close');
      close.addEventListener('click',()=>{
        (calls.messageClicks??=[]).push(close.dataset.tid);
        if(hideDelay)setTimeout(()=>box.remove(),hideDelay);
        else box.remove();
      });
      box.append(heading,message,close);
      if(bodyTid==='MessagesView'){
        const empty=document.createElement('div');
        empty.dataset.tid=tid+';cnt;cnt;cmp';
        box.append(empty);
      }
      if(extraControl)box.append(document.createElement(extraControl));
      const component={$className:'Ext.window.Toast',el:{dom:box}};
      globalThis.Ext={getCmp:id=>id===box.id?component:null};
      document.body.append(box);
    };
    class PackageTreeNode {}
    class WorkFlowTreeNode {}
    class ModelForm {}
    const packages=[];
    const connection={Connected:true,UserName:'worker',FRemoteSession:{},FSession:{},Session:{
      IsPackageModified:async pkg=>pkg===draft.Package?draftDirty||draftEditedDuringOpen&&calls.opened.length>0:dirty,
    }};
    const stepSession={connection,nativeSession:connection.Session,remote:connection.FRemoteSession,
      local:connection.FSession,account:connection.UserName};
    const tab={Controller:{}},targetTab={Controller:{}};
    let activeTab=tab;
    const prefix='MF;TF', tabTid='MF;cntMain;cntWorkspace;Workspace;t.br;tb';
    const tabElement=document.createElement('button');
    tabElement.dataset.tid=tabTid;
    const originalElement=document.createElement('button');
    originalElement.dataset.tid=tabTid+'-1';
    originalElement.className='x-tab-active';
    document.body.append(originalElement,tabElement);
    const area=document.querySelector('main');
    const packageRecords=new Map();
    const node=(name,parent,Class=Object)=>Object.assign(new Class(),{name,ParentNode:parent,GetNodeName:()=>name});
    const record=(native,children=[],expanded=true)=>({data:{node:native},childNodes:expanded?children:[],
      isExpanded:()=>expanded,async expandAsync(){this.childNodes=children;expanded=true;}});
    const leaf=(name,parent)=>record(node(name,parent));
    const buildPackage=path=>{
      const pkg=Object.assign(new PackageTreeNode(),{PackageFileName:path,PackageName:'Sales',ReadOnly:path?.startsWith('/worker/')===true,
        name:'package',Package:{},HasRunningNodes:()=>false});
      const unit1=node('Unit1',pkg),unit2=node('Unit2',pkg);
      unit2.GetNodeName=()=>({then(resolve){
        if(transientMask && calls.shown.length===1){
          const mask=document.createElement('div');
          mask.className='bg-mask-message x-mask-msg';
          mask.textContent='Loading';
          document.body.append(mask);
          setTimeout(()=>mask.remove(),250);
        }
        setTimeout(()=>resolve(['Unit2']),10);
      }});
      unit1.GetNodeName=async()=>{
        if(rejectTargetLookup)throw Error('Target name lookup rejected');
        return ['Unit1'];
      };
      const workflow1=node('workflow',unit1,WorkFlowTreeNode),workflow2=node('workflow',unit2,WorkFlowTreeNode);
      const nested=(parent,depth)=>{
        const submodel=node(submodelGuid,parent), innerUnit=node('unit',submodel);
        const innerWorkflow=node('workflow',innerUnit,WorkFlowTreeNode);
        return record(submodel,[record(innerUnit,[record(innerWorkflow,depth<8?[nested(innerWorkflow,depth+1)]:[])])]);
      };
      const reports=node('reports',pkg),report=node(reportGuid,reports);
      report.GetNodeName=async()=>[reportGuid];
      packageRecords.set(pkg,record(pkg,[
        record(unit1,[record(workflow1,[nested(workflow1,1)])]),
        record(unit2,[record(workflow2,[leaf('VariablesNode',workflow2)]),leaf('connections',unit2),leaf('vendors',unit2)],false),
        record(reports,[record(report)]),leaf('variables',pkg),leaf('references',pkg),
      ]));
      packages.push(pkg);
      return pkg;
    };
    const draft=buildPackage(initialPath);
    draft.HasRunningNodes=()=>draftRunning;
    const main={
      FMapTree:{FServerConnection:connection,PackageNodes:{get Count(){return packages.length;},Items:i=>packages[i]},
        HasRunningNodes:()=>false,
        async ClosePackage(pkg,suppressEvents,processAfterCall){
          calls.closeRequests.push(pkg.PackageFileName);
          if(!packages.includes(pkg)||suppressEvents!==false||processAfterCall!==true)return false;
          if(retainOnClose)return true;
          packages.splice(packages.indexOf(pkg),1);
          packageRecords.delete(pkg);
          if(pkg===draft)originalElement.remove();
          else if(loseFocusOnClose)activeTab=null;
          return true;
        }},
      FMapStore:{GetNodeByRef:pkg=>packageRecords.get(pkg)},
      Items:{Workspace:{getActiveTab:()=>activeTab,items:{contains:card=>card===tab},setActiveTab:card=>{activeTab=card;}}},
      async DoOpenPackageFile(path) {
        calls.opened.push(path);
        if(openMessage?.awaitAnswer && await showMessage(openMessage)==='cancel')return null;
        const pkg=buildPackage(path);
        if(nativeBackslashes)pkg.PackageFileName=path.slice(1).replaceAll('/','\\');
        const opened=packageRecords.get(pkg);
        if(loseFocusOnClose){targetTab.Controller.Node=opened;activeTab=targetTab;}
        if(openMessage && !openMessage.awaitAnswer)void showMessage(openMessage);
        if(openToast)showToast(openToast);
        return {Node:opened,Tab:loseFocusOnClose?activeTab:null};
      },
      async ShowNode(target) {
        if(transientMask && document.querySelector('.x-mask-msg'))throw Error('Studio is still loading');
        calls.shown.push(target.data.node.name);
        originalElement.classList.remove('x-tab-active');
        tabElement.classList.add('x-tab-active');
        activeTab=targetTab;
        targetTab.Controller.Node=target;
        const graph=target.data.node instanceof WorkFlowTreeNode;
        targetTab.Controller.FController=graph?new ModelForm():{};
        area.replaceChildren();
        if(graph){
          const canvas=document.createElement('section');
          canvas.dataset.tid=prefix+';ModelForm;cmpDiagram';
          area.append(canvas);
          targetTab.Controller.FController.FDiagram={FmxGraph:{container:canvas}};
          // A narrow window can omit the end of the breadcrumb trail.
          for(const [index,label] of ['','Пакеты','Sales'].entries()){
            const crumb=document.createElement('span');
            crumb.dataset.tid=prefix+';cnrNaviMode;b.s_'+index;
            crumb.textContent=label;
            area.append(crumb);
          }
        }
      },
      DoSavePackage(){calls.saves++;},
      DoSavePackageAs(){calls.saves++;},
    };
    const draftWorkflow=node('workflow',draft,WorkFlowTreeNode);
    tab.Controller.Node=record(draftWorkflow);
    tab.Controller.FController=new ModelForm();
    const nodes=[{FIconCls:'bg-vendor-icon-modelvariables',FRunning:false}];
    if(draftNotEmpty)nodes.push({FIconCls:'bg-vendor-icon-sort',FRunning:false});
    tab.Controller.FController.FDiagram={FNodes:{FCollection:nodes},FLinks:{FCollection:draftHasLinks?[{}]:[]}};
    globalThis.bg={app:{Version:'7.4.2',Application:{FInstance:{FMainForm:main}},PackageTreeNode,WorkFlowTreeNode,ModelForm}};
    globalThis.__loginomDockPreparationV1={id:'doc',document,receipts:new Map([['prepare',{
      phase:'verified',workflowId:'old-workflow',request:JSON.stringify({session:'session',intent:initialPath?'open_package':'new_draft'}),
      stepSession,tab:originalElement,packageNode:draft,packageInventoryBefore:0,stepWorkflowNode:draftWorkflow,
    }]])};
  },{submodelGuid,reportGuid,nativeBackslashes,dirty,retainOnClose,loseFocusOnClose,transientMask,
    initialPath,draftDirty,draftNotEmpty,draftRunning,draftEditedDuringOpen,draftHasLinks,openMessage,openToast,rejectTargetLookup});
  const state={status:'READY',document_id:'doc',loginom_account:'worker',target:{loginom_build:'7.4.2'},
    created_draft:!initialPath,ownership_verified:!initialPath,
    workflow_ref:{workflow_id:'old-workflow',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1'},
    package_ref:{path:initialPath,persisted:!!initialPath}};
  const metadata={workspaceReady:true,sessionId:'session',workflowRef:state.workflow_ref,
    workspacePreparation:{operation_id:'prepare',state}};
  if(packageDirectory)metadata.storageBinding=createStorageBinding({
    sessionId:metadata.sessionId,origin,build:'7.4.2',documentId:'doc',account:'worker',
    directories:{packages:packageDirectory,inputs:'/worker/inputs',exports:'/worker/exports'},
  });
  const bindings=createUserWorkflowBindings();
  const runtime=createActionRuntime({
    pinned:{actions:new Map(),selectors:new Map()},
    getStorageBinding:()=>metadata.storageBinding,
    studioWorkspace:{metadata,loginomUrl,requireStorageBinding:!!packageDirectory,
      remember:value=>bindings.remember(value),save:async()=>{}},
    execute:async code=>{
      const outcome=await Function('return (' + code + ')')()(page);
      if(loseReply && code.includes('function browserReceipt(') && !code.includes('"receipt_read":true'))
        throw Error('MCP reply lost');
      return outcome;
    },
  });
  return {page,runtime,metadata,bindings,documentNavigations:()=>documentNavigations};
}

test('a managed Share URL stays inside the selected package directory',async t=>{
  const f=await browserFixture(t,{packageDirectory:'/worker/team'});
  const open=(operation_id,share)=>f.runtime.runStudioOp(op,{operation_id,url:loginomUrl+'#packages/'+share});
  const before=structuredClone(f.metadata);
  const refused=await open('outside-directory','shared/sales.lgp/Unit2');
  assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
  assert.equal(refused.error.code,'SHARE_PACKAGE_PATH_REFUSED');
  assert.equal(refused.effect_possible,false);
  assert.deepEqual(f.metadata,before);
  assert.deepEqual(await f.page.evaluate(()=>studioCalls),{opened:[],shown:[],saves:0,closeRequests:[]});

  const nested='team/Studio-QA-runner-8/copies/sales.lgp';
  for(const [owner,tail] of [['.','Unit2/workflow'],['worker','Unit2']]){
    const result=await open('inside-directory-'+owner,owner+'/'+nested+'/'+tail);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.package_ref.path,'/worker/'+nested);
  }
  assert.deepEqual(await f.page.evaluate(()=>studioCalls.opened),['/worker/'+nested]);
});

test('a personal scenario link resolves the account folder and awaits the native Unit2 thenable',async t=>{
  const f=await browserFixture(t);
  const request={operation_id:'open-scenario',url:loginomUrl+'#packages/./sales.lgp/Unit2/workflow'};
  const result=await f.runtime.runStudioOp(op,request);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.target_kind,'workflow');
  assert.deepEqual(result.output.package_ref,{path:'/worker/sales.lgp',persisted:true,read_only:true});
  const ref=result.output.workflow_ref;
  assert.notEqual(ref.workflow_id,'old-workflow');
  assert.deepEqual(f.metadata.workflowRef,ref);
  assert.deepEqual(f.bindings.expandNodeDelete({document_id:'doc',workflow_ref:ref}).workflow_ref,ref);
  assert.deepEqual(await f.runtime.runStudioOp(op,request),result);
  assert.deepEqual(await f.page.evaluate(()=>studioCalls),{opened:['/worker/sales.lgp'],shown:['workflow'],saves:0,closeRequests:[null]});
  assert.equal(f.documentNavigations(),0);
});

test('a Unit2 transition waits for its loading mask and refuses a real dialog before navigating',async t=>{
  const f=await browserFixture(t,{transientMask:true});
  const url=loginomUrl+'#packages/./sales.lgp/Unit2';
  assert.equal((await f.runtime.runStudioOp(op,{operation_id:'workflow',url:url+'/workflow'})).status,'SUCCEEDED');
  const unit=await f.runtime.runStudioOp(op,{operation_id:'unit',url});
  assert.equal(unit.status,'SUCCEEDED',JSON.stringify(unit));
  assert.equal(unit.output.target_kind,'module');
  assert.equal(await f.page.locator('.x-mask-msg').count(),0);

  await f.page.evaluate(()=>{
    const dialog=document.createElement('div');
    dialog.setAttribute('role','dialog');
    dialog.textContent='Confirm changes';
    document.body.append(dialog);
  });
  const blocked=await f.runtime.runStudioOp(op,{operation_id:'blocked',url:url+'/workflow'});
  assert.equal(blocked.status,'NOT_APPLIED',JSON.stringify(blocked));
  assert.equal(blocked.error.code,'SHARE_UI_BLOCKED');
  assert.equal(blocked.effect_possible,false);
  assert.deepEqual(await f.page.evaluate(()=>studioCalls.shown),['workflow','Unit2']);
});

test('a stale nested Share URL closes its new package, restores focus and leaves a previously opened package alone',async t=>{
  const f=await browserFixture(t,{loseFocusOnClose:true});
  const base=loginomUrl+'#packages/worker/team/sales.lgp/';
  const operationId='open-stale-scenario';
  const refused=await f.runtime.runStudioOp(op,{operation_id:operationId,url:base+'Unit999/workflow'});
  assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
  assert.equal(refused.error.code,'SHARE_TARGET_NOT_FOUND');
  assert.equal(refused.effect_possible,false);
  assert.equal(refused.cleanup_complete,true);
  assert.equal(f.runtime.hasUnsettledWork(),false);
  const path='/worker/team/sales.lgp';
  assert.deepEqual(await f.page.evaluate(()=>studioCalls),{opened:[path],shown:[],saves:0,closeRequests:[path]});
  assert.deepEqual(await f.page.evaluate(()=>{
    const main=bg.app.Application.FInstance.FMainForm;
    const packages=main.FMapTree.PackageNodes;
    const active=main.Items.Workspace.getActiveTab()?.Controller.Node.data.node;
    const draft=packages.Items(0);
    return {count:packages.Count,originalDraftActive:active.ParentNode===draft&&draft.PackageFileName===null};
  }),{count:1,originalDraftActive:true});
  assert.doesNotThrow(()=>f.runtime.assertPreparationAllowed());
  const inspected=await f.runtime.inspect({operationId});
  assert.equal(inspected.output.state,'resolved');
  assert.deepEqual(inspected.output.outcome,refused);

  const opened=await f.runtime.runStudioOp(op,{operation_id:'open-next-scenario',url:base+'Unit2/workflow'});
  assert.equal(opened.status,'SUCCEEDED',JSON.stringify(opened));
  const refusedAgain=await f.runtime.runStudioOp(op,{operation_id:'refuse-in-open-package',url:base+'Unit999/workflow'});
  assert.equal(refusedAgain.status,'NOT_APPLIED',JSON.stringify(refusedAgain));
  assert.equal(refusedAgain.error.code,'SHARE_TARGET_NOT_FOUND');
  const request={operation_id:'prepare-next',intent:'existing_workflow',workflow_ref:opened.output.workflow_ref};
  const prepared=await prepareWorkspaceSession({
    metadata:f.metadata,request,assertAllowed:()=>f.runtime.assertPreparationAllowed(),
    prepare:async()=>({status:'READY',workflow_ref:opened.output.workflow_ref,effect_possible:false}),
    assertTarget:()=>{},record:async()=>{},save:async()=>{},
  });
  assert.equal(prepared.status,'READY');
  assert.deepEqual(prepared.workflow_ref,opened.output.workflow_ref);
  assert.deepEqual(await f.page.evaluate(()=>studioCalls),{opened:[path,path],shown:['workflow'],saves:0,closeRequests:[path,null]});
  assert.equal(f.documentNavigations(),0);
});

const readOnlyWarning={heading:'Предупреждение',text:'Пакет открыт только для чтения, так как он заблокирован другим пользователем.',hideDelay:50};
const readOnlyToast={
  text:'Пакет "/worker/sales.lgp" открыт только на чтение, потому что он уже открыт другим пользователем, либо к файлу есть доступ только на чтение. Сохранение возможно только под другим именем.',
  hideDelay:50,
};
const englishReadOnlyToast={
  title:'Warning',
  text:'Package "/worker/sales.lgp" was opened as read-only because it is already open by another user or the file is read-only. Saving is only possible under a different name.',
};

for(const [language,openToast] of [['Russian',readOnlyToast],['English',englishReadOnlyToast]])
test(`a Studio 7.4.2 read-only toast in ${language} is closed and the Share target opens without saving`,async t=>{
  const f=await browserFixture(t,{openToast});
  const result=await f.runtime.runStudioOp(op,{operation_id:'open-read-only-toast',url:loginomUrl+'#packages/./sales.lgp/Unit2/workflow'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.package_ref.read_only,true);
  assert.equal(result.output.target_path,'Unit2/workflow');
  assert.equal(await f.page.locator('[data-tid="toast"]').count(),0);
  assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.deepEqual(await f.page.evaluate(()=>studioCalls),{
    opened:['/worker/sales.lgp'],shown:['workflow'],saves:0,closeRequests:[null],messageClicks:['toast;p.h;close'],
  });
});

test('a numbered read-only toast returns its full MessagesView warning',async t=>{
  const f=await browserFixture(t,{openToast:{...readOnlyToast,tid:'toast-2',bodyTid:'MessagesView'}});
  const result=await f.runtime.runStudioOp(op,{operation_id:'numbered-warning',url:loginomUrl+'#packages/./sales.lgp'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.read_only_warning,{heading:'Предупреждение',text:readOnlyToast.text,source:'toast'});
  assert.deepEqual(await f.page.evaluate(()=>studioCalls.messageClicks),['toast-2;p.h;close']);
});

test('a read-only warning during Open is dismissed and the Share target opens',async t=>{
  const f=await browserFixture(t,{openMessage:readOnlyWarning});
  const result=await f.runtime.runStudioOp(op,{operation_id:'open-read-only',url:loginomUrl+'#packages/./sales.lgp/Unit2/workflow'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.package_ref.read_only,true);
  assert.equal(result.output.target_path,'Unit2/workflow');
  assert.deepEqual(result.output.read_only_warning,{heading:readOnlyWarning.heading,text:readOnlyWarning.text,source:'msgbox'});
  assert.equal(await f.page.locator('.x-message-box').count(),0);
  assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.deepEqual(await f.page.evaluate(()=>studioCalls),{
    opened:['/worker/sales.lgp'],shown:['workflow'],saves:0,closeRequests:[null],messageClicks:['ok'],
  });
});

for(const [warning,clicked,rejectTargetLookup,code] of [
  ['openMessage','ok',false,'SHARE_TARGET_NOT_FOUND'],
  ['openMessage','ok',true,'SHARE_OPEN_UNCONFIRMED'],
  ['openToast','toast;p.h;close',false,'SHARE_TARGET_NOT_FOUND'],
]){
  test('a read-only Share open restores the draft after '+code+' with '+(warning==='openToast'?'a toast':'a message box'),async t=>{
    const f=await browserFixture(t,{[warning]:warning==='openToast'?readOnlyToast:readOnlyWarning,loseFocusOnClose:true,rejectTargetLookup});
    const path='/worker/sales.lgp';
    const result=await f.runtime.runStudioOp(op,{operation_id:'open-stale-read-only',url:loginomUrl+'#packages/./sales.lgp/Unit999/workflow'});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,code);
    assert.equal(result.cleanup_complete,true);
    assert.equal(f.runtime.hasUnsettledWork(),false);
    assert.equal(await f.page.locator('.x-message-box,[data-tid="toast"]').count(),0);
    assert.deepEqual(await f.page.evaluate(()=>{
      const main=bg.app.Application.FInstance.FMainForm;
      const packages=main.FMapTree.PackageNodes;
      const active=main.Items.Workspace.getActiveTab()?.Controller.Node.data.node;
      return {count:packages.Count,activeDraft:active?.ParentNode===packages.Items(0)&&packages.Items(0).PackageFileName===null};
    }),{count:1,activeDraft:true});
    assert.deepEqual(await f.page.evaluate(()=>studioCalls),{
      opened:[path],shown:[],saves:0,closeRequests:[path],messageClicks:[clicked],
    });
  });
}

for(const [label,openToast] of [
  ['an unknown toast',{text:'Операция завершена.',className:''}],
  ['an unknown toast that mentions read-only',readOnlyWarning],
  ['a toast that mentions saving',{text:'Пакет открыт только для чтения. Сохраните изменения в копии.'}],
  ['a read-only toast with a save prompt',{...englishReadOnlyToast,text:englishReadOnlyToast.text+' Save changes?'}],
  ['a read-only toast for a different package',{...readOnlyToast,text:readOnlyToast.text.replace('sales.lgp','other.lgp')}],
  ['a read-only toast with an input',{...readOnlyToast,extraControl:'input'}],
  ['a read-only toast with another button',{...readOnlyToast,extraControl:'button'}],
  ['an error toast',{...readOnlyToast,className:'x-window x-toast bg-notify-msg-color-error'}],
])test(label+' stays open and blocks Share URL opening',async t=>{
  const f=await browserFixture(t,{openToast});
  const result=await f.runtime.runStudioOp(op,{operation_id:'open-blocked-toast',url:loginomUrl+'#packages/./sales.lgp/Unit2/workflow'});
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.error.code,'SHARE_UI_BLOCKED');
  assert.equal(result.cleanup_complete,false);
  assert.equal(await f.page.locator('[data-tid="toast"]').count(),1);
  assert.deepEqual(await f.page.evaluate(()=>studioCalls),{
    opened:['/worker/sales.lgp'],shown:[],saves:0,closeRequests:[],
  });
});

test('a save dialog during Open is left for the user and reported without its message text',async t=>{
  const prompt='Сохранить изменения в пакете «данные клиента», который открыт только для чтения?';
  const f=await browserFixture(t,{openMessage:{text:prompt,buttons:['yes','no','cancel']}});
  const result=await f.runtime.runStudioOp(op,{operation_id:'open-blocked',url:loginomUrl+'#packages/./sales.lgp/Unit2/workflow'});
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.error.code,'SHARE_UI_BLOCKED');
  assert.equal(result.cleanup_complete,false);
  assert.equal(await f.page.locator('.x-message-box').count(),1);
  assert.deepEqual(await f.page.evaluate(()=>studioCalls),{
    opened:['/worker/sales.lgp'],shown:[],saves:0,closeRequests:[],
  });
  assert.match(result.error.message,/\.x-message-box.*data-tid=msgbox/);
  assert.doesNotMatch(result.error.message,/Сохранить|данные клиента|sales\.lgp/);
});

test('a read-only question is cancelled while native Open waits for an answer',async t=>{
  const f=await browserFixture(t,{openMessage:{
    text:'Пакет заблокирован. Открыть пакет только для чтения?',buttons:['ok','cancel'],awaitAnswer:true,
  }});
  const result=await f.runtime.runStudioOp(op,{operation_id:'cancel-read-only',url:loginomUrl+'#packages/./sales.lgp/Unit2/workflow'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'SHARE_OPEN_CANCELLED');
  assert.equal(result.cleanup_complete,true);
  assert.equal(await f.page.locator('.x-message-box').count(),0);
  assert.deepEqual(await f.page.evaluate(()=>studioCalls),{
    opened:['/worker/sales.lgp'],shown:[],saves:0,closeRequests:[],messageClicks:['cancel'],
  });
});

for(const [fault,options,closeRequests] of [
  ['modified package',{dirty:true},[]],
  ['package still in inventory after Close',{retainOnClose:true},['/worker/team/sales.lgp']],
])test('a stale Share URL stays ambiguous with a '+fault,async t=>{
  const f=await browserFixture(t,options);
  const result=await f.runtime.runStudioOp(op,{operation_id:'open-stale',url:loginomUrl+'#packages/./team/sales.lgp/Unit999/workflow'});
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.error.code,'SHARE_CLOSE_UNCONFIRMED');
  assert.equal(result.cleanup_complete,false);
  assert.equal(f.runtime.hasUnsettledWork(),true);
  assert.deepEqual(await f.page.evaluate(()=>studioCalls),{opened:['/worker/team/sales.lgp'],shown:[],saves:0,closeRequests});
});

test('nested Share URLs resolve the full native package path',async t=>{
  const cases=[
    {owner:'shared',parts:['Отчёты за год','Продажи.lgp'],tail:'Unit2/workflow',kind:'workflow'},
    {owner:'.',parts:['Отчёты за год','Копии','Продажи 2026.LGP'],
      tail:'Unit1/workflow/'+submodelGuid+'/unit/workflow',kind:'submodel_workflow'},
  ];
  for(const {owner,parts,tail,kind} of cases){
    await t.test(kind,async subtest=>{
      const f=await browserFixture(subtest,{nativeBackslashes:true});
      const path='/'+[owner==='.'?'worker':owner,...parts].join('/');
      const hash='#packages/'+[owner,...parts].map(encodeURIComponent).join('/')+'/'+tail;
      const result=await f.runtime.runStudioOp(op,{operation_id:'nested-'+kind,url:loginomUrl+hash});
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
      assert.equal(result.output.target_kind,kind);
      assert.equal(result.output.target_path,tail);
      assert.deepEqual(result.output.package_ref,{path,persisted:true,read_only:owner==='.'});
      assert.deepEqual(f.metadata.workflowRef,result.output.workflow_ref);
      assert.equal(await f.page.evaluate(()=>studioCalls.opened.at(-1)),path);
      assert.equal(await f.page.evaluate(()=>studioCalls.saves),0);
      assert.equal(f.documentNavigations(),0);
    });
  }
});

test('a root Share URL replaces a fresh draft with the package tab despite a ModelForm mask class',async t=>{
  const f=await browserFixture(t);
  const targetTabTid='MF;cntMain;cntWorkspace;Workspace;t.br;tb-4';
  await f.page.evaluate(targetTabTid=>{
    const main=bg.app.Application.FInstance.FMainForm;
    const source=__loginomDockPreparationV1.receipts.get('prepare');
    const targetTab=document.querySelector('[data-tid="MF;cntMain;cntWorkspace;Workspace;t.br;tb"]');
    targetTab.dataset.tid=targetTabTid;
    const root=document.createElement('section');
    root.dataset.tid='MF;TF-1';
    const model=document.createElement('div');
    model.dataset.tid='MF;TF-1;ModelForm';
    model.textContent='Draft';
    root.append(model);
    document.body.append(root);
    const showNode=main.ShowNode;
    main.ShowNode=async target=>{
      await showNode(target);
      root.className=model.className='bg-mask-message';
    };
    const closePackage=main.FMapTree.ClosePackage;
    main.FMapTree.ClosePackage=async (...args)=>{
      const closed=await closePackage(...args);
      if(closed && args[0]===source.packageNode)root.remove();
      return closed;
    };
  },targetTabTid);
  const result=await f.runtime.runStudioOp(op,{operation_id:'open-root-from-draft',url:loginomUrl+'#packages/./sales.lgp'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.target_kind,'package');
  assert.equal(result.output.target_path,'');
  assert.equal(result.output.tab_tid,targetTabTid);
  assert.ok(result.trace.some(step=>step.event==='draft_package_replaced'));
  assert.equal(f.metadata.workflowRef,null);
  assert.equal(f.metadata.workspacePreparation.state.workflow_ref,null);
  assert.equal(f.metadata.workspacePreparation.state.package_tab_tid,targetTabTid);
  assert.deepEqual(await f.page.evaluate(()=>studioCalls),
    {opened:['/worker/sales.lgp'],shown:['package'],saves:0,closeRequests:[null]});
});

for(const settles of [true,false])test(`a root Share URL closes the draft once when the package tab ${settles?'settles after a redraw':'never settles'}`,async t=>{
  const f=await browserFixture(t);
  await f.page.evaluate(settles=>{
    const main=bg.app.Application.FInstance.FMainForm;
    const map=main.FMapTree, store=main.FMapStore;
    const draft=map.PackageNodes.Items(0);
    const getNode=store.GetNodeByRef, closePackage=map.ClosePackage, showNode=main.ShowNode;
    map.ClosePackage=async (...args)=>{
      const closed=await closePackage(...args);
      if(closed && args[0]===draft){
        if(studioCalls.shown.includes('package'))throw Error('Значение ObjectId не закэшировано');
        const pkg=map.PackageNodes.Items(0);
        const rebuilt={...getNode(pkg)};
        store.GetNodeByRef=node=>node===pkg?rebuilt:getNode(node);
      }
      return closed;
    };
    main.ShowNode=async target=>{
      if(target!==store.GetNodeByRef(target.data.node))throw Error('Stale package record');
      await showNode(target);
      if(map.PackageNodes.Count!==1)return;
      const tab=document.querySelector('[data-tid="MF;cntMain;cntWorkspace;Workspace;t.br;tb"]');
      tab.classList.remove('x-tab-active');
      if(settles)setTimeout(()=>tab.classList.add('x-tab-active'),120);
    };
  },settles);
  const result=await f.runtime.runStudioOp(op,{operation_id:'root-tab-redraw',url:loginomUrl+'#packages/./sales.lgp'});
  assert.equal(result.status,settles?'SUCCEEDED':'AMBIGUOUS',JSON.stringify(result));
  if(settles){
    assert.equal(result.output.target_kind,'package');
    assert.equal(result.output.target_path,'');
    assert.ok(result.trace.some(step=>step.event==='draft_package_replaced'));
  }else{
    assert.equal(result.error.code,'SHARE_TARGET_UNVERIFIED');
    assert.equal(result.effect_possible,true);
    assert.equal(result.cleanup_complete,false);
  }
  assert.deepEqual(await f.page.evaluate(()=>studioCalls),
    {opened:['/worker/sales.lgp'],shown:['package'],saves:0,closeRequests:[null]});
});

test('both share formats open exact target kinds and reuse each open package',async t=>{
  const targets=[
    ['','package'],['variables','variables'],['references','references'],
    ['Unit2/connections','connections'],['Unit2/vendors','vendors'],['Unit2/workflow/VariablesNode','service_node'],
    ['Unit2','module'],['Unit2/workflow','workflow'],['Unit1/workflow/'+submodelGuid,'submodel'],
    ['Unit1/workflow/'+submodelGuid+'/unit/workflow','submodel_workflow'],['reports','reports'],['reports/'+reportGuid,'report'],
    ['Unit1/workflow/'+Array(8).fill(submodelGuid).join('/unit/workflow/'),'submodel'],
    ['Unit1/workflow/'+Array(8).fill(submodelGuid).join('/unit/workflow/')+'/unit/workflow','submodel_workflow'],
  ];
  for(const folder of ['shared','.']){
    const f=await browserFixture(t);
    const path=(folder==='.'?'/worker':'/shared')+'/Sales Demo.lgp';
    for(const [index,target] of targets.entries()){
      const [tail,kind]=target;
      const url=loginomUrl+'#packages/'+folder+'/Sales%20Demo.lgp'+(tail?'/'+tail:'');
      const result=await f.runtime.runStudioOp(op,{operation_id:'open-'+folder+'-'+index,url});
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
      assert.equal(result.output.target_kind,kind);
      assert.equal(result.output.target_path,tail);
      assert.equal(result.output.package_ref.path,path);
      assert.equal(result.output.package_ref.read_only,folder==='.');
      if(['workflow','submodel_workflow'].includes(kind))assert.deepEqual(f.metadata.workflowRef,result.output.workflow_ref);
      else {
        assert.equal(result.output.workflow_ref,undefined);
        assert.equal(f.metadata.workflowRef,null);
        const state=f.metadata.workspacePreparation.state;
        const receipt=await f.page.evaluate(id=>{
          const receipt=__loginomDockPreparationV1.receipts.get(id);
          return {tab_tid:receipt.tab?.getAttribute('data-tid'),path:receipt.packageNode.PackageFileName};
        },result.operation_id);
        assert.equal(receipt.tab_tid,'MF;cntMain;cntWorkspace;Workspace;t.br;tb');
        assert.equal(state.package_tab_tid,receipt.tab_tid);
        assert.equal(state.document_id,result.output.document_id);
        assert.equal(state.package_ref.path,receipt.path);
      }
    }
    assert.deepEqual(await f.page.evaluate(()=>studioCalls),{opened:[path],shown:targets.map(([tail])=>tail.split('/').at(-1)||'package'),
      saves:0,closeRequests:[null]});
    assert.deepEqual(await f.page.evaluate(()=>{
      const nodes=bg.app.Application.FInstance.FMainForm.FMapTree.PackageNodes;
      return {count:nodes.Count,first:nodes.Items(0).PackageFileName};
    }),{count:1,first:path});
    assert.equal(f.documentNavigations(),0);
    assert.equal(f.page.url(),loginomUrl);
  }
});

for(const [kind,options] of [
  ['a modified draft',{draftDirty:true}],['a non-empty draft',{draftNotEmpty:true}],
  ['a draft with links',{draftHasLinks:true}],
  ['a running draft',{draftRunning:true}],['another saved package',{initialPath:'/worker/other.lgp'}],
])test('a Share URL refuses to switch away from '+kind+' before Open',async t=>{
  const f=await browserFixture(t,options);
  const refused=await f.runtime.runStudioOp(op,{operation_id:'refuse-switch',url:loginomUrl+'#packages/./sales.lgp/Unit2/workflow'});
  assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
  assert.equal(refused.error.code,'SHARE_PACKAGE_SWITCH_REFUSED');
  assert.equal(refused.effect_possible,false);
  assert.equal(refused.cleanup_complete,true);
  assert.deepEqual(await f.page.evaluate(()=>studioCalls),{opened:[],shown:[],saves:0,closeRequests:[]});
});

test('a Share URL closes its new package and returns to a draft edited during Open',async t=>{
  const f=await browserFixture(t,{draftEditedDuringOpen:true,loseFocusOnClose:true});
  const refused=await f.runtime.runStudioOp(op,{operation_id:'draft-changed',url:loginomUrl+'#packages/./sales.lgp/Unit2/workflow'});
  assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
  assert.equal(refused.error.code,'SHARE_PACKAGE_SWITCH_REFUSED');
  assert.equal(refused.cleanup_complete,true);
  assert.equal(f.metadata.workspacePreparation.operation_id,'prepare');
  assert.deepEqual(await f.page.evaluate(()=>{
    const main=bg.app.Application.FInstance.FMainForm;
    const packages=main.FMapTree.PackageNodes;
    return {calls:studioCalls,count:packages.Count,activeDraft:main.Items.Workspace.getActiveTab()?.Controller.Node.data.node.ParentNode===packages.Items(0)};
  }),{calls:{opened:['/worker/sales.lgp'],shown:['workflow'],saves:0,closeRequests:['/worker/sales.lgp']},count:1,activeDraft:true});
});

test('inspection publishes a lost successful reply after checking the active native target',async t=>{
  const f=await browserFixture(t,{loseReply:true});
  const operationId='inspect-original';
  const result=await f.runtime.runStudioOp(op,{operation_id:operationId,url:loginomUrl+'#packages/./sales.lgp/Unit2/workflow'});
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(f.metadata.workflowRef.workflow_id,'old-workflow');
  const inspected=await f.runtime.inspect({operationId});
  assert.equal(inspected.output.state,'resolved',JSON.stringify(inspected));
  assert.deepEqual(f.metadata.workflowRef,inspected.output.outcome.output.workflow_ref);
  assert.deepEqual(await f.page.evaluate(()=>studioCalls),{opened:['/worker/sales.lgp'],shown:['workflow'],saves:0,closeRequests:[null]});
  assert.equal(f.documentNavigations(),0);
});
