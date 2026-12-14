import assert from 'node:assert/strict';
import {findStudioOp} from '../../lib/studio-ops/registry.mjs';

export async function runMatrix(runtime,state,cases) {
  const passed=[];
  for (const step of cases) {
    if (process.env.ATTEMPT_DIR) console.log('CASE',step.id);
    const result=await runtime.runStudioOp(findStudioOp(step.tool),{
      ...step.args,operation_id:step.id,document_id:state.document_id,workflow_id:state.workflow_ref.workflow_id,
    });
    if (process.env.ATTEMPT_DIR && result.error && result.error.code!==step.code)
      console.error(result.status,result.error.code,result.error.message?.match(/stage=[a-z_]+/)?.[0]??'');
    assert.equal(result.error?.code,step.code,step.id);
    assert.equal(result.status,step.status??'SUCCEEDED',step.id+' '+(result.error?.code??''));
    if (result.output.test_passed===false) assert.equal(step.expected.test_passed,false,step.id);
    assert.partialDeepStrictEqual(result.output,step.expected,step.id);
    passed.push(step.id);
  }
  return passed;
}

// Run through scripts/studio-capabilities/run-cli-attempt.sh on an isolated QA account.
export async function runLive(createCases) {
  const {readFile}=await import('node:fs/promises');
  const {runInNewContext}=await import('node:vm');
  const {chromium}=await import('playwright-core');
  const {safeStudioLogin}=await import('../../../../../scripts/studio-capabilities/studio-safe-login.mjs');
  const {makeWorkspacePrepareCode}=await import('../../lib/workspace.mjs');
  const {makePackageCleanupCode}=await import('../../lib/package-cleanup.mjs');
  const {createActionRuntime}=await import('../../lib/executor.mjs');
  const {ATTEMPT_DIR,STUDIO_CONFIG,LOGINOM_DOCK_TEST_BROWSER}=process.env;
  assert.ok(ATTEMPT_DIR && STUDIO_CONFIG && !process.env.DEBUG,'Use an isolated attempt without debug logs');
  const credentials=JSON.parse(await readFile(STUDIO_CONFIG,'utf8'));
  const url=new URL(credentials.url);
  url.searchParams.set('testable','true');
  const loginomUrl=url.href, sessionId='live', operationId='prepare';
  const browser=await chromium.launch({executablePath:LOGINOM_DOCK_TEST_BROWSER,args:['--no-proxy-server']});
  try {
    const page=await browser.newPage({viewport:{width:1700,height:1100}});
    await page.goto(loginomUrl,{waitUntil:'domcontentloaded'});
    await safeStudioLogin(page,credentials);
    const execute=code=>runInNewContext(code)(page);
    const compatibility={loginom_build:'7.4.2',profile_id:'loginom-7.4.2-linux-chromium-ru',platform:'linux',browser:'chromium'};
    const state=await execute(makeWorkspacePrepareCode({sessionId,operationId,loginomUrl,compatibility}));
    assert.equal(state.status,'READY');
    assert.ok(state.created_draft && state.ownership_verified && state.package_ref.read_only===false);
    const metadata={sessionId,workspaceReady:true,workflowRef:state.workflow_ref,workspacePreparation:{operation_id:operationId,state}};
    const runtime=createActionRuntime({studioWorkspace:{metadata,loginomUrl},pinned:{actions:new Map(),selectors:new Map()},execute});
    let report;
    try {
      const observer=await page.evaluateHandle(()=>{
        const session=globalThis.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.Session;
        const counts=[0,0];
        const methods=['SavePackage','SavePackageAs'];
        const originals=methods.map(name=>session[name]);
        if (originals.some(method=>typeof method!=='function')) throw Error('Save observation unavailable');
        methods.forEach((name,index)=>{
          session[name]=()=>{counts[index]++;throw Error('Unexpected package write');};
        });
        return ()=>{
          methods.forEach((name,index)=>{session[name]=originals[index];});
          return counts;
        };
      });
      try {
        const passed=await createCases({page,state,execute,run:cases=>runMatrix(runtime,state,cases)});
        assert.equal(await page.locator('[data-tid$=";WizardModelConnectionForm"]:visible,.x-window:visible').count(),0);
        report={passed};
      } finally {
        const counts=await observer.evaluate(stop=>stop());
        await observer.dispose();
        assert.deepEqual(counts,[0,0]);
        if (report) Object.assign(report,{save:counts[0],save_as:counts[1]});
      }
    } finally {
      const closed=await execute(makePackageCleanupCode({sessionId,documentId:state.document_id,loginomUrl,
        loginomBuild:compatibility.loginom_build,account:state.loginom_account,tabTid:state.workflow_ref.tab_tid,
        packagePath:null,unsavedDraft:true,cliDiscard:'unsaved_mutations'}));
      if (!closed.package_closed || !closed.logged_out) {
        if (report) throw Error('Draft cleanup failed');
        console.error('Draft cleanup failed');
      }
    }
    return report;
  } finally {
    await browser.close();
  }
}
