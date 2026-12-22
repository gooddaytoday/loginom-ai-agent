import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {chromium} from 'playwright-core';
import {makeCapabilityCode} from '../lib/executor.mjs';
import {makeSavedPackageStateCode} from '../lib/package-persistence.mjs';
import {chromiumSandbox} from './support/chromium-fixture.mjs';
import {actions, selectors} from './support/executor-fixture.mjs';

const browserPath = process.env.LOGINOM_DOCK_TEST_BROWSER;
const options = {skip:!browserPath && 'Set LOGINOM_DOCK_TEST_BROWSER to pinned Chromium'};
const origin = 'http://package-checkpoint.test';
const path = '/user/data/packages/chain.lgp';
const account = 'fixture';
const build = '7.4.2';
const storageBinding = {session_id:'fixture-session', document_id:'fixture-document', loginom_account:account, origin,
  directories:{packages:'/user/data/packages'}};
const prefix = 'MF;TF-1';
const tabTid = 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1';

async function fixture(t) {
  const browser = await chromium.launch({executablePath:browserPath, headless:true,
    chromiumSandbox, args:['--no-proxy-server']});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route(origin+'/**', route => route.fulfill({contentType:'text/html', body:'<!doctype html><body></body>'}));
  await page.goto(origin);
  await page.evaluate(({path, account, build, storageBinding, prefix, tabTid}) => {
    const child = (tag, tid, text, parent = document.body) => {
      const element = document.createElement(tag);
      if (tid) element.dataset.tid = tid;
      if (text) element.textContent = text;
      parent.append(element);
      return element;
    };
    child('button','MF;cntMain;tlbMainToolbar;btnAvatar',account);
    const tab = child('div',tabTid,'Сценарий');
    tab.className = 'x-tab-active';
    const graph = child('div',prefix+';ModelForm;cmpDiagram');
    graph.style.minHeight = '100px';
    const layout = child('button',prefix+';ModelForm;btnLayout','Автоматическое упорядочивание узлов');
    let arrangements = 0;
    // Loginom redraws the graph for a moment after its ordering button; a node is not on the canvas until it ends.
    layout.onclick = () => {
      arrangements++;
      modified = true;
      const drawn = nodes.splice(0, 1);
      setTimeout(() => nodes.unshift(...drawn), 400);
    };
    const menuButton = child('button','MF;cntMain;tlbMainToolbar;btnPackagesMenu','Пакеты');
    const menu = child('section');
    menu.hidden = true;
    const saveAs = child('button','MF;MainMenuForm;btnSaveAsPackage','Сохранить как',menu);
    const saveCurrent = child('button','MF;MainMenuForm;btnSavePackage','Сохранить',menu);
    const picker = child('section');
    picker.hidden = true;
    const name = child('input',null,null,child('div','SaveDialogForm;edtFileName',null,picker));
    const ok = child('button','SaveDialogForm;btnOpen','Сохранить',picker);
    const confirm = child('section');
    confirm.hidden = true;
    const message = child('div','msgbox;cnt;cnt;cmp',null,confirm);
    const yes = child('button','msgbox;tlb;yes','Да',confirm);
    const no = child('button','msgbox;tlb;no','Нет',confirm);
    const files = new Map(), nodes = [];
    let modified = false, replacementDialogs = 0;
    class PackageTreeNode {}
    class WorkFlowTreeNode {}
    class ModelForm {}
    const pack = Object.assign(new PackageTreeNode(),{Package:{}, ReadOnly:false, HasRunningNodes:() => false});
    const workflow = Object.assign(new WorkFlowTreeNode(),{ParentNode:pack});
    const diagram = {FNodes:{FCollection:nodes}, FLinks:{FCollection:[]},
      FmxGraph:{container:graph, view:{getState:cell => ({shape:{node:cell.dom}})}}};
    const card = {tab:{el:{dom:tab}}, Controller:{Node:{data:{node:workflow}}, FController:Object.assign(new ModelForm(),{FDiagram:diagram})}};
    const session = {IsPackageModified:async pkg => {
      if (pkg !== pack.Package) throw Error('Wrong package');
      return modified;
    }};
    const connection = {Connected:true, UserName:account, Session:session};
    const main = {Items:{Workspace:{getActiveTab:() => card}},
      FMapTree:{PackageNodes:{Count:1, Items:() => pack}, FServerConnection:connection}};
    globalThis.bg = {app:{Version:build, PackageTreeNode, WorkFlowTreeNode, ModelForm, Application:{FInstance:{FMainForm:main}}}};
    const crumbs = ['Пакет','Модуль','Сценарий'].map((label, index) => {
      const tid = prefix+';cnrNaviMode;b.s_'+['0','0>1','0>1>2'][index];
      const el = child('span',tid,label);
      if (index === 2) el.id = 'workflow-breadcrumb';
      return {tid,label};
    });
    globalThis.Ext = {getCmp:id => id === 'workflow-breadcrumb'
      ? {el:{dom:document.getElementById(id)}, _node:{data:{node:workflow}}} : undefined};
    globalThis.__loginomDockPreparationV1 = {document, id:storageBinding.document_id, receipts:new Map([['prepare',{
      phase:'verified', workflowId:'fixture-workflow', tab, packageNode:pack, nodeTargetWorkflowNode:workflow, crumbs,
      request:JSON.stringify({session:storageBinding.session_id,intent:'new_draft'}),
      stepSession:{connection,nativeSession:session},
    }]])};
    const write = destination => {
      files.set(destination,nodes.map(node => node.FLabel.FRawValue));
      pack.PackageFileName = destination;
      modified = false;
      picker.hidden = confirm.hidden = true;
    };
    menuButton.onclick = () => { menu.hidden = !menu.hidden; };
    saveAs.onclick = () => { menu.hidden = true; picker.hidden = false; name.value = ''; };
    saveCurrent.onclick = () => { menu.hidden = true; write(pack.PackageFileName); };
    ok.onclick = () => {
      if (!files.has(name.value)) return write(name.value);
      replacementDialogs++;
      message.textContent = '"'+name.value+'" уже существует. Вы хотите заменить его?';
      confirm.hidden = false;
    };
    yes.onclick = () => write(name.value);
    no.onclick = () => { picker.hidden = confirm.hidden = true; };
    globalThis.checkpointFixture = {
      addNode(label) {
        const nodeTid = prefix+';Graph;'+label;
        const dom = child('div',nodeTid,null,graph);
        child('span',nodeTid+';Label;Label',label,dom);
        const node = {FGuid:'node-'+label, FIconCls:'bg-vendor-icon-importtext', FCell:{dom}};
        node.FLabel = {FRawValue:label,parent:node,FCell:{parent:node.FCell}};
        nodes.push(node);
        modified = true;
      },
      seedForeign(destination) { files.set(destination,['Foreign']); },
      openedByIntent(intent) { __loginomDockPreparationV1.receipts.get('prepare').request = JSON.stringify({session:storageBinding.session_id,intent}); },
      arrangements:() => arrangements,
      changeNativeSession() { connection.Session = {...session}; },
      persisted:(destination = path) => ({nodes:files.get(destination), replacementDialogs}),
    };
  }, {path, account, build, storageBinding, prefix, tabTid});
  const save = (id, destination = path, extra = {}) => runInNewContext(makeCapabilityCode(actions.get('package.save_checkpoint'), selectors,
    {path:destination, conflict_policy:'fail'}, {operation_id:id, expected_build:build, storage_binding:storageBinding, ...extra}))(page);
  const readState = () => runInNewContext(makeSavedPackageStateCode({sessionId:storageBinding.session_id,
    documentId:storageBinding.document_id, account, packagePath:path, loginomUrl:origin, loginomBuild:build}))(page);
  await page.evaluate(() => checkpointFixture.addNode('Orders'));
  const first = await save('turn-1');
  assert.equal(first.status,'SUCCEEDED',JSON.stringify(first));
  assert.equal((await readState()).modified,false);
  await page.evaluate(() => checkpointFixture.addNode('Customers'));
  assert.equal((await readState()).modified,true);
  return {page, save, readState};
}

test('a second checkpoint of the same prepared package saves the added node without a replacement dialog', options, async t => {
  const {page, save, readState} = await fixture(t);
  const second = await save('turn-2');
  const events = second.trace.map(entry => entry.event);
  assert.equal(second.status,'SUCCEEDED',`turn 1: SUCCEEDED, IsPackageModified=false; turn 2: ${second.status}; ${events.join(' → ')}`);
  assert.equal((await readState()).modified,false);
  assert.deepEqual(await page.evaluate(() => checkpointFixture.persisted()),
    {nodes:['Orders','Customers'],replacementDialogs:0});
});

// D76 (owner decision 22.12): the agent inserted a node and its new link runs backward. The next Save of the agent's own
// draft or agent copy lets Loginom order the nodes; any other later Save keeps the layout, as before (6б).
for(const {name,intent='new_draft',extra,arranged} of [
  {name:'the draft after a backward insertion',extra:{arrangement_backward:true},arranged:1},
  {name:'the draft without one',extra:{arrangement_backward:false},arranged:0},
  {name:'a draft with a place the user named',extra:{arrangement_backward:true,arrangement_positioned:true},arranged:0},
  {name:'the agent copy after a backward insertion',intent:'open_package',extra:{arrangement_backward:true,arrangement_copy:true},arranged:1},
  {name:'a package that is not an agent copy',intent:'open_package',extra:{arrangement_backward:true,arrangement_copy:false},arranged:0},
]) test('D76 a second checkpoint orders '+name+': '+arranged, options, async t => {
  const {page, save, readState} = await fixture(t);
  const before = await page.evaluate(intent => { checkpointFixture.openedByIntent(intent); return checkpointFixture.arrangements(); },intent);
  const second = await save('turn-2',path,extra);
  assert.equal(second.status,'SUCCEEDED',JSON.stringify(second));
  assert.equal(await page.evaluate(() => checkpointFixture.arrangements())-before,arranged);
  assert.equal((await readState()).modified,false,'the ordered layout is saved');
  assert.deepEqual((await page.evaluate(() => checkpointFixture.persisted())).nodes,['Orders','Customers']);
});

test('a graph changed after the checkpoint is refused at once, before the package menu opens', options, async t => {
  const {page, save, readState} = await fixture(t);
  // The user edits the scenario after the Save took its checkpoint.
  await page.evaluate(() => {
    const read = globalThis.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.Session.IsPackageModified;
    globalThis.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.Session.IsPackageModified = async pkg => {
      const value = await read(pkg);
      if (!globalThis.editedByHand) { globalThis.editedByHand = true; checkpointFixture.addNode('Manual'); }
      return value;
    };
  });
  const started = Date.now(), second = await save('turn-2');
  assert.equal(second.status,'FAILED',JSON.stringify(second));
  assert.equal(second.error.message,'Package changed after save preflight');
  assert.equal(second.effect_possible,false);
  assert.ok(Date.now()-started<15000);
  assert.equal((await readState()).modified,true);
});

test('a checkpoint to a foreign existing path still rejects replacement', options, async t => {
  const {page, save, readState} = await fixture(t);
  const destination = '/user/data/packages/foreign.lgp';
  await page.evaluate(destination => checkpointFixture.seedForeign(destination),destination);
  const second = await save('foreign',destination);
  assert.equal(second.status,'NOT_APPLIED',JSON.stringify(second));
  assert.equal(second.output.conflict,true);
  assert.equal((await readState()).modified,true);
  assert.deepEqual(await page.evaluate(destination => checkpointFixture.persisted(destination),destination),
    {nodes:['Foreign'],replacementDialogs:1});
});

test('a checkpoint refuses a replaced native session before saving in place', options, async t => {
  const {page, save, readState} = await fixture(t);
  await page.evaluate(() => checkpointFixture.changeNativeSession());
  const second = await save('stale-owner');
  assert.equal(second.status,'FAILED',JSON.stringify(second));
  assert.equal(second.effect_possible,false);
  assert.equal((await readState()).modified,true);
  assert.deepEqual(await page.evaluate(() => checkpointFixture.persisted()),
    {nodes:['Orders'],replacementDialogs:0});
});
