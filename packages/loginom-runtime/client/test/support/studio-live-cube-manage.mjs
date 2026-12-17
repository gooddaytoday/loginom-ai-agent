import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, readFile, readdir, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {createActionRuntime} from '../../lib/executor.mjs';
import {createJavascriptCodeNodeSupport} from '../../lib/javascript-code-node.mjs';
import {createRedactor} from '../../lib/redact.mjs';
import {findStudioOp} from '../../lib/studio-ops/registry.mjs';
import {runInNewContext} from 'node:vm';
import {browserDownloadScript} from '../../lib/browser-downloads.mjs';
import {makePackageCleanupCode} from '../../lib/package-cleanup.mjs';
import {makeWorkspacePrepareCode} from '../../lib/workspace.mjs';
import {safeStudioLogin} from '../../../../../scripts/studio-capabilities/studio-safe-login.mjs';

// Run via scripts/studio-capabilities/run-cli-attempt.sh in an isolated Studio QA profile.
export async function cubeManageSmoke({page, state, execute}) {
  const targetBuild = '7.4.2', targetOrigin = new URL(page.url()).origin, redactor = createRedactor();
  const artifacts = resolve(process.env.ATTEMPT_DIR, 'cube-manage-artifacts');
  await mkdir(artifacts, {mode:0o700});
  try {
    const metadata = {sessionId:'live', workspaceReady:true, workflowRef:state.workflow_ref, artifacts,
      workspacePreparation:{operation_id:'prepare', state}};
    const runtime = createActionRuntime({targetBuild, targetOrigin, redactor, allowCandidate:true,
      pinned:{actions:new Map(), selectors:new Map()}, execute, studioWorkspace:{metadata, loginomUrl:page.url()},
      onRecord:async event => event, ...createJavascriptCodeNodeSupport({targetBuild, targetOrigin, redactor})});
    const seed = await runtime.runNodeApply({
      operation_id:'cube-seed', contract_revision:'1.0.0', document_id:state.document_id, workflow_ref:state.workflow_ref,
      target:{kind:'new', type:'programming.javascript', position:{x:240,y:160}}, mode:'script',
      inputs:[], mappings:[], finish:'execute', read:{ports:[0], sample_rows:2, require_exact_numbers:false},
      budgets:{configure_ms:180000, execute_ms:60000, total_ms:300000},
      parameters:{schema_mode:'code', input_state:'unconnected', source_text:`import {OutputTable,DataType} from "builtIn/Data";
OutputTable.AssignColumns([{Name:"Region",DataType:DataType.String},{Name:"Amount",DataType:DataType.Integer}]);
for (const region of ["North","South"]) {
  OutputTable.Append();
  OutputTable.Set("Region",region);
  OutputTable.Set("Amount",40);
}`},
    });
    assert.equal(seed.status, 'SUCCEEDED', seed.error?.code);
    const common = {document_id:state.document_id, workflow_id:state.workflow_ref.workflow_id,
      node_id:seed.output.node.node_id, output_port:'Output_Data-0'};
    const configured = await runtime.runStudioOp(findStudioOp('dock_visualizer_chart_cube'), {
      operation_id:'cube-create', ...common, kind:'cube', dimension:'Region', fact:'Amount',
    });
    assert.equal(configured.status, 'SUCCEEDED', configured.error?.code);
    const {view_guid} = configured.output;
    const passed = [];
    async function step(action, patch = {}) {
      const operation_id = action + '-' + passed.length;
      console.log('CASE', operation_id);
      const result = await runtime.runStudioOp(findStudioOp('dock_visualizer_cube_manage'),
        {operation_id, ...common, action, ...patch});
      assert.equal(result.status, 'SUCCEEDED', result.error?.message);
      assert.equal(result.output.package_saved, false);
      assert.equal(result.output.returned_to_scenario, true);
      passed.push(operation_id);
      return result.output;
    }
    for (const format of ['xlsx', 'html']) {
      const {export:artifact} = await step('export', {view_guid, format});
      const bytes = await readFile(join(artifacts, artifact.relative_path));
      assert.equal(bytes.length, artifact.size_bytes);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), artifact.sha256);
      assert.equal(artifact.signature_verified, true);
      assert.equal(artifact.temp_cleaned, true);
      assert.equal(typeof artifact.repeat_headers, 'boolean');
      assert.ok((await readdir(join(artifacts,'cube-exports'))).every(name => !name.startsWith('.tmp-')));
    }
    const {cloned_view_guid} = await step('card_clone', {view_guid});
    await step('card_rename', {view_guid:cloned_view_guid, name:'Cube smoke clone'});
    await step('card_delete', {view_guid:cloned_view_guid});
    const group_path = ['Cube smoke', 'Weekly'];
    await step('report_add', {view_guid, group_path});
    await step('report_show', {view_guid, group_path});
    await step('report_rename', {view_guid, group_path, name:'Cube smoke report'});
    await step('report_reload', {view_guid, group_path});
    assert.equal((await step('report_delete', {view_guid, group_path})).source_card_retained, true);
    assert.ok((await step('cards_list')).cards.some(row => row.view_guid === view_guid && row.name === 'Cube smoke report'));
    return passed;
  } finally {
    await rm(artifacts, {recursive:true, force:true});
  }
}

async function runLiveCube() {
  const {ATTEMPT_DIR, STUDIO_CONFIG, LOGINOM_DOCK_TEST_BROWSER} = process.env;
  assert.ok(ATTEMPT_DIR && STUDIO_CONFIG && !process.env.DEBUG, 'Use an isolated attempt without debug logs');
  const credentials = JSON.parse(await readFile(STUDIO_CONFIG,'utf8'));
  const loginomUrl = new URL(credentials.url);
  loginomUrl.searchParams.set('testable','true');
  const {chromium} = await import('playwright-core');
  const browser = await chromium.launch({executablePath:LOGINOM_DOCK_TEST_BROWSER, args:['--no-proxy-server']});
  try {
    const page = await browser.newPage({viewport:{width:1700,height:1100}, acceptDownloads:true});
    await page.addInitScript({content:browserDownloadScript(loginomUrl.href)});
    await page.goto(loginomUrl.href,{waitUntil:'domcontentloaded'});
    await safeStudioLogin(page,credentials);
    const execute = code => runInNewContext(code)(page);
    const sessionId = 'live', operationId = 'prepare';
    const compatibility = {loginom_build:'7.4.2', profile_id:'loginom-7.4.2-linux-chromium-ru', platform:'linux', browser:'chromium'};
    const state = await execute(makeWorkspacePrepareCode({sessionId, operationId, loginomUrl:loginomUrl.href, compatibility}));
    assert.equal(state.status,'READY');
    assert.ok(state.created_draft && state.ownership_verified && state.package_ref.read_only===false);
    try {
      const observer = await page.evaluateHandle(() => {
        const {Session:session} = globalThis.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection;
        const methods = ['SavePackage','SavePackageAs'];
        const originals = methods.map(name => session[name]);
        if (originals.some(method => typeof method !== 'function')) throw Error('Save observation unavailable');
        const counts = [0,0];
        methods.forEach((name,index) => {
          session[name] = () => { counts[index]++; throw Error('Unexpected package write'); };
        });
        return () => {
          methods.forEach((name,index) => { session[name] = originals[index]; });
          return counts;
        };
      });
      let passed;
      try {
        passed = await cubeManageSmoke({page,state,execute});
      } finally {
        const counts = await observer.evaluate(stop => stop());
        await observer.dispose();
        assert.deepEqual(counts,[0,0]);
      }
      return {passed,save:0,save_as:0};
    } finally {
      const closed = await execute(makePackageCleanupCode({sessionId, documentId:state.document_id,
        loginomUrl:loginomUrl.href, loginomBuild:compatibility.loginom_build, account:state.loginom_account,
        tabTid:state.workflow_ref.tab_tid, packagePath:null, unsavedDraft:true, cliDiscard:'unsaved_mutations'}));
      assert.ok(closed.package_closed && closed.logged_out,'Draft cleanup failed');
    }
  } finally {
    await browser.close();
  }
}

if (import.meta.main) {
  runLiveCube().then(report => console.log(JSON.stringify(report))).catch(error => {
    console.error('Studio Cube Manage smoke failed', error.name);
    process.exitCode = 1;
  });
}
