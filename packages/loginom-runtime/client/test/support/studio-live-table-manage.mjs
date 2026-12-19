import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../../lib/executor.mjs';
import {createCandidateNodeSupport} from '../../lib/node-support.mjs';
import {createNodeTargetBrowserAdapter} from '../../lib/node-target-browser.mjs';
import {makePackageCleanupCode} from '../../lib/package-cleanup.mjs';
import {findStudioOp} from '../../lib/studio-ops/registry.mjs';
import {makeWorkspacePrepareCode} from '../../lib/workspace.mjs';
import {safeStudioLogin} from '../../../../../scripts/studio-capabilities/studio-safe-login.mjs';
import {runLive} from './studio-live.mjs';

const tool = 'dock_visualizer_table_manage';
const group_path = ['Table QA', 'Daily'];
const compatibility = {loginom_build:'7.4.2', profile_id:'loginom-7.4.2-linux-chromium-ru',
  platform:'linux', browser:'chromium'};
const isUserVariableOutput = port => port.kind === 'variables' && port.native_index === 4;

export function tableSeedOutputRequest(base, source) {
  const output = source.variable_outputs.find(isUserVariableOutput);
  return {...base,operation_id:'table-seed-output',
    target:{kind:'new',type:'variables.to_table',position:{x:240,y:160}},mode:'columns',finish:'execute',
    variable_inputs:[{source:source.ref,output:output.port,input:0,kind:'variables'}],parameters:{},
    read:{ports:[0],sample_rows:1,require_exact_numbers:true}};
}

async function loadPinnedActions(...keys) {
  const [{actions},{selectors}] = await Promise.all([
    readFile(new URL('../../../executor/catalog/actions.json',import.meta.url),'utf8').then(JSON.parse),
    readFile(new URL('../../../executor/catalog/selectors.json',import.meta.url),'utf8').then(JSON.parse),
  ]);
  return {actions:new Map(keys.map(key => {
    const action = actions.find(row => row.action_key === key);
    assert.ok(action,'Missing pinned '+key);
    return [key,action];
  })), selectors:new Map(selectors.map(row => [row.symbol,row]))};
}

async function harness({page,state,execute,operationId='prepare',pinned}) {
  pinned ??= await loadPinnedActions('link.create');
  const loginomUrl = page.url();
  const targetOrigin = new URL(loginomUrl).origin, targetBuild = compatibility.loginom_build;
  const metadata = {sessionId:'live', workspaceReady:true, workflowRef:state.workflow_ref,
    workspacePreparation:{operation_id:operationId,state}};
  const runtime = createActionRuntime({targetOrigin,targetBuild,execute,pinned,allowCandidate:true,
    onRecord:event => JSON.parse(JSON.stringify(event)),
    studioWorkspace:{metadata,loginomUrl}, ...createCandidateNodeSupport({targetOrigin,targetBuild})});
  const identity = {document_id:state.document_id, workflow_id:state.workflow_ref.workflow_id};
  const graphRequest = {document_id:state.document_id, workflow_ref:state.workflow_ref};
  const passed = [];
  async function step(node_id, action, options={}) {
    const operation_id = action+'-'+passed.length;
    console.log('CASE', operation_id);
    const started = performance.now();
    const result = await runtime.runStudioOp(findStudioOp(tool),
      {operation_id,...identity,node_id,output_port:'Output_Data-0',action,...options});
    if (action === 'report_reload') {
      // Studio 7.4.2 disables btnReloadViewData for this freshly executed source.
      assert.equal(result.status,'NOT_APPLIED',result.error?.message);
      assert.equal(result.error?.code,'VISUALIZER_PREFLIGHT');
      assert.equal(result.effect_possible,false);
      assert.equal(result.cleanup_complete,true);
      assert.ok(performance.now()-started < 15_000,'Disabled report reload should refuse promptly');
    } else {
      assert.equal(result.status,'SUCCEEDED',result.error?.message);
      assert.equal(result.output.package_saved,false);
      assert.equal(result.output.returned_to_scenario,true);
    }
    passed.push(operation_id);
    return result.output;
  }
  async function seed() {
    const adapter = createNodeTargetBrowserAdapter({execute,origin:targetOrigin,build:targetBuild,pinned});
    const graph = await adapter.observe(graphRequest,Date.now()+30_000);
    const variables = graph.nodes.filter(node => node.type === 'variables.user' &&
      node.variable_outputs?.some(isUserVariableOutput));
    assert.equal(graph.complete,true);
    assert.equal(variables.length,1,'Expected the prepared scenario variable node and its user port');
    const source = variables[0].ref;
    const base = {...graphRequest,contract_revision:'1.0.0',inputs:[],mappings:[],
      budgets:{configure_ms:180_000,execute_ms:60_000,total_ms:300_000}};
    const edited = await runtime.runNodeApply({...base,operation_id:'table-seed-variables',
      target:{kind:'existing',type:'variables.user',ref:source},mode:'values',finish:'done',
      parameters:{variables:[{name:'Region',type:'string',value:'North'},{name:'Amount',type:'integer',value:40}]},
      read:{ports:[],sample_rows:0,require_exact_numbers:false}});
    assert.equal(edited.status,'SUCCEEDED',edited.error?.code);
    const table = await runtime.runNodeApply(tableSeedOutputRequest(base,variables[0]));
    assert.equal(table.status,'SUCCEEDED',table.error?.code);
    return table.output.node.node_id;
  }
  return {runtime,step,seed,passed};
}

export async function tableManageSmoke(context) {
  const {step,seed,passed} = await harness(context);
  const node = await seed();
  const {view_guid} = await step(node,'card_create',{name:'Table QA source'});
  const extra = await step(node,'card_create');
  assert.equal(extra.kind,'Table');
  const clone = await step(node,'card_clone',{view_guid});
  await step(node,'card_rename',{view_guid:clone.cloned_view_guid,name:'Table QA clone'});
  await step(node,'card_copy',{view_guids:[extra.view_guid,clone.cloned_view_guid]});
  const copied = await step(node,'card_paste');
  assert.equal(copied.pasted_view_guids.length,2);
  await step(node,'card_cut',{view_guid:extra.view_guid});
  assert.equal((await step(node,'card_paste')).pasted_view_guids.length,1);
  await step(node,'card_delete',{view_guids:copied.pasted_view_guids});
  await step(node,'report_add',{view_guid,group_path});
  assert.equal((await step(node,'report_show',{view_guid,group_path})).reports[0].kind,'Table');
  const name = 'Table QA report';
  await step(node,'report_rename',{view_guid,group_path,name});
  assert.ok((await step(node,'cards_list')).cards.some(row => row.view_guid === view_guid && row.name === name));
  await step(node,'report_reload',{view_guid,group_path});
  assert.equal((await step(node,'report_delete',{view_guid,group_path})).source_card_retained,true);
  assert.equal((await step(node,'card_delete_all')).deleted_total,3);
  assert.equal((await step(node,'cards_list')).cards_total,0);
  return passed;
}

// The optional persistence case uses an isolated QA directory and one new package.
export async function tableManageSaveReopen() {
  const {ATTEMPT_DIR,STUDIO_CONFIG,LOGINOM_DOCK_TEST_BROWSER,STUDIO_QA_DIRECTORY} = process.env;
  assert.ok(ATTEMPT_DIR && STUDIO_CONFIG && LOGINOM_DOCK_TEST_BROWSER && STUDIO_QA_DIRECTORY && !process.env.DEBUG);
  const credentials = JSON.parse(await readFile(STUDIO_CONFIG,'utf8'));
  const directory = STUDIO_QA_DIRECTORY.replace(/\/$/,'');
  const accountRoot = '/'+credentials.username;
  assert.ok(directory.startsWith(accountRoot+'/') &&
    directory.split('/').slice(1).every(part => part && part !== '.' && part !== '..' && !part.includes('\\')),
    'Use a dedicated directory in the isolated QA account');
  const packagePath = directory+'/table-manage-'+randomUUID()+'.lgp';
  const [pinned,{chromium}] = await Promise.all([
    loadPinnedActions('link.create','package.save_as'),
    import('playwright-core'),
  ]);
  pinned.actions.get('package.save_as').effect.allowed_roots = [directory];
  const url = new URL(credentials.url);
  url.searchParams.set('testable','true');
  const browser = await chromium.launch({executablePath:LOGINOM_DOCK_TEST_BROWSER,args:['--no-proxy-server']});
  let state, saved = false;
  try {
    const page = await browser.newPage({viewport:{width:1700,height:1100}});
    await page.goto(url.href,{waitUntil:'domcontentloaded'});
    await safeStudioLogin(page,credentials);
    const execute = code => runInNewContext(code)(page);
    const prepare = async (operationId, open=false) => {
      const prepared = await execute(makeWorkspacePrepareCode({loginomUrl:url.href,compatibility,
        sessionId:'live',operationId,...(open?{intent:'open_package',packagePath}:{})}));
      assert.equal(prepared.status,'READY',prepared.error?.code);
      assert.equal(prepared.package_ref.path,open?packagePath:null);
      return prepared;
    };
    const storageCheck = async (remove=false) => page.evaluate(async ({path,directory,remove}) => {
      const map = globalThis.bg.app.Application.FInstance.FMainForm.FMapTree;
      if (map.PackageNodes.Count !== 0) throw Error('Expected an isolated empty session');
      const storage = await map.FServerConnection.Session.get_FileStorage();
      if (!await storage.DirectoryExists(directory)) throw Error('Missing isolated QA directory');
      if (remove && await storage.FileExists(path)) await storage.DeleteFile(path);
      return storage.FileExists(path);
    },{path:packagePath,directory,remove});
    assert.equal(await storageCheck(),false);
    try {
      state = await prepare('prepare');
      const draft = await harness({page,state,execute,pinned});
      const node = await draft.seed();
      const {view_guid} = await draft.step(node,'card_create',{name:'Saved Table QA'});
      await draft.step(node,'report_add',{view_guid,group_path});
      const receipt = await draft.runtime.run('package.save_as',{path:packagePath,conflict_policy:'fail'},
        {operationId:'table-qa-save-reopen'});
      assert.equal(receipt.status,'SUCCEEDED',receipt.error?.code);
      assert.equal(receipt.output.reopened,true);
      assert.equal(receipt.output.package_ref.path,packagePath);
      saved = true;
      state = await prepare('table-qa-open',true);
      const reopened = await harness({page,state,execute,operationId:'table-qa-open',pinned});
      const list = await reopened.step(node,'cards_list');
      assert.ok(list.cards.some(row => row.view_guid === view_guid && row.name === 'Saved Table QA'));
      const report = await reopened.step(node,'report_show',{view_guid,group_path});
      assert.equal(report.reports[0].name,'Saved Table QA');
      return [...draft.passed,'save+reopen',...reopened.passed];
    } finally {
      if (state) {
        const closed = await execute(makePackageCleanupCode({sessionId:'live',documentId:state.document_id,
          loginomUrl:url.href,loginomBuild:compatibility.loginom_build,account:state.loginom_account,
          tabTid:state.workflow_ref.tab_tid,packagePath:state.package_ref.path,
          ...(state.package_ref.path ? {cliDiscard:'require_clean'} : {unsavedDraft:true,cliDiscard:'unsaved_mutations'})}));
        assert.ok(closed.package_closed && closed.logged_out,'Table persistence package cleanup failed');
      }
      if (saved) {
        await safeStudioLogin(page,credentials);
        assert.equal(await storageCheck(true),false,'Table persistence file cleanup failed');
        await page.locator('[data-tid="MF;cntMain;tlbMainToolbar;btnAvatar"]').click();
        await page.locator('[data-tid="MF;AppMenuForm;btnLogOut"]').click();
        await page.locator('[data-tid="LoginForm;Login;edtUsername"]').waitFor();
      }
    }
  } finally {
    await browser.close();
  }
}

if (import.meta.main) {
  const run = process.env.TABLE_MANAGE_SAVE_REOPEN === '1' ? tableManageSaveReopen() : runLive(tableManageSmoke);
  run.then(report => console.log(JSON.stringify(report))).catch(error => {
    console.error('Studio Table Manage smoke failed',error.name);
    process.exitCode = 1;
  });
}
