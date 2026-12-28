import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {runInNewContext} from 'node:vm';
import {safeStudioLogin} from '../../../../../scripts/studio-capabilities/studio-safe-login.mjs';
import {createActionRuntime} from '../../lib/executor.mjs';
import {makePackageCleanupCode} from '../../lib/package-cleanup.mjs';
import {findStudioOp} from '../../lib/studio-ops/registry.mjs';
import {makeWorkspacePrepareCode} from '../../lib/workspace.mjs';

// Run via run-cli-attempt.sh with a writable personal .lgp copy and seven existing node IDs.
// STUDIO_XSD_SCENARIO_NODES is a JSON object with derived, reference, import, export, extract,
// build and freeImport. The five XML inputs must initially be free; freeImport is a second XML Import.
export async function smokeXsdScenario() {
  const {
    ATTEMPT_DIR,STUDIO_CONFIG,LOGINOM_DOCK_TEST_BROWSER,STUDIO_XSD_SCENARIO_PACKAGE:packagePath,
    STUDIO_XSD_SCENARIO_NODES,
  } = process.env;
  assert.ok(ATTEMPT_DIR && STUDIO_CONFIG && LOGINOM_DOCK_TEST_BROWSER && !process.env.DEBUG,
    'Use an isolated QA attempt and the pinned Chromium');
  const ids = JSON.parse(STUDIO_XSD_SCENARIO_NODES??'{}');
  const keys = ['derived','reference','import','export','extract','build','freeImport'];
  const nodeIds = keys.map(key=>ids[key]);
  assert.ok(nodeIds.every(id=>typeof id==='string' && id.length>0) && new Set(nodeIds).size===keys.length,
    'Provide seven distinct prepared fixture node IDs');

  const credentials = JSON.parse(await readFile(STUDIO_CONFIG,'utf8'));
  assert.ok(packagePath?.startsWith('/'+credentials.username+'/') && packagePath.endsWith('.lgp')
    && packagePath.split('/').slice(1).every(part=>part && part!=='.' && part!=='..' && !part.includes('\\')),
    'Use a writable personal copy in the isolated QA account');
  const url = new URL(credentials.url);
  url.searchParams.set('testable','true');
  const {chromium} = await import('playwright-core');
  const compatibility = {
    loginom_build:'7.4.2',profile_id:'loginom-7.4.2-linux-chromium-ru',platform:'linux',browser:'chromium',
  };
  const sessionId = 'live', operationId = 'xsd-fixture-open';
  const browser = await chromium.launch({executablePath:LOGINOM_DOCK_TEST_BROWSER,args:['--no-proxy-server']});
  try {
    const page = await browser.newPage({viewport:{width:1700,height:1100}});
    await page.goto(url.href,{waitUntil:'domcontentloaded'});
    await safeStudioLogin(page,credentials);
    const execute = code=>runInNewContext(code)(page);
    const state = await execute(makeWorkspacePrepareCode({
      loginomUrl:url.href,sessionId,operationId,compatibility,intent:'open_package',packagePath,
    }));
    assert.equal(state.status,'READY',state.error?.code);
    try {
      assert.equal(state.package_ref.path,packagePath);
      assert.equal(state.package_ref.read_only,false);
      const observer = await page.evaluateHandle(()=>{
        const session = globalThis.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.Session;
        const methods = ['SavePackage','SavePackageAs'];
        const originals = methods.map(name=>session[name]);
        if (originals.some(method=>typeof method!=='function')) throw Error('Save observation unavailable');
        const counts = [0,0];
        methods.forEach((name,index)=>{
          session[name] = ()=>{ counts[index] += 1; throw Error('Unexpected package write'); };
        });
        return ()=>counts;
      });
      try {
        const passed = await checkScenario(state,execute,sessionId,operationId,url.href,ids);
        const [save,save_as] = await observer.evaluate(read=>read());
        assert.deepEqual([save,save_as],[0,0]);
        return {passed,save,save_as};
      } finally {
        await observer.dispose();
      }
    } finally {
      const closed = await execute(makePackageCleanupCode({
        sessionId,documentId:state.document_id,account:state.loginom_account,packagePath,
        loginomUrl:url.href,loginomBuild:compatibility.loginom_build,tabTid:state.workflow_ref.tab_tid,
        cliDiscard:'unsaved_mutations',
      }));
      assert.ok(closed.package_closed && closed.logged_out,'Fixture package cleanup failed');
    }
  } finally {
    await browser.close();
  }
}

async function checkScenario(state,execute,sessionId,operationId,loginomUrl,ids) {
  const op = findStudioOp('dock_connection_xsd_scenario');
  const metadata = {sessionId,workspaceReady:true,workflowRef:state.workflow_ref,
    workspacePreparation:{operation_id:operationId,state}};
  const runtime = createActionRuntime({studioWorkspace:{metadata,loginomUrl},
    pinned:{actions:new Map(),selectors:new Map()},execute});
  const passed = [];
  async function step(id,action,args={},code) {
    const result = await runtime.runStudioOp(op,{operation_id:id,action,...args,
      document_id:state.document_id,workflow_id:state.workflow_ref.workflow_id});
    assert.equal(result.status,code?'NOT_APPLIED':'SUCCEEDED',id+' '+(result.error?.code??''));
    assert.equal(result.error?.code,code,id);
    assert.equal(result.cleanup_complete,true,id);
    assert.equal(result.output.package_saved,false,id);
    passed.push(id);
    return result;
  }

  const {output:{nodes}} = await step('inspect-before','inspect_nodes');
  const xmlCases = [
    ['XSD-99','derived','import'],['XSD-100','derived','extract'],['XSD-101','derived','build'],
    ['XSD-102','derived','export'],['XSD-104','reference','freeImport'],
  ];
  assert.equal(nodes.find(node=>node.node_id===ids.derived)?.node_kind,'derived');
  assert.equal(nodes.find(node=>node.node_id===ids.reference)?.node_kind,'reference');
  const expected = new Map(nodes.map(node=>[node.node_id,[...node.outgoing_xsd]]));
  const baseline = [...expected.values()].flat();
  assert.ok(xmlCases.every(([, , target])=>!baseline.some(link=>link.target_node_id===ids[target])));
  const args = (source,target)=>({source_node_id:ids[source],target_node_id:ids[target]});
  const incompatible = await step('refuse-table','link_xsd',
    {...args('derived','export'),target_port_tid:'Input_Data-0'},'XSD_INCOMPATIBLE_PORT');
  assert.equal(incompatible.effect_possible,false);

  for (const [id,source,target] of xmlCases) {
    const request = args(source,target);
    const {output} = await step(id,'link_xsd',request);
    assert.partialDeepStrictEqual(output,{linked:true,link:{...request,source_port:'Output_Connection-0'}});
    assert.match(output.link.target_port,/^Input_Connection-\d+$/);
    expected.get(ids[source]).push(output.link);
  }
  const repeated = await step('skip-existing','link_xsd',args('derived','import'));
  assert.equal(repeated.effect_possible,false);
  const original = expected.get(ids.derived).find(link=>link.target_node_id===ids.import);
  assert.equal(repeated.output.link.link_id,original.link_id);
  const occupied = await step('refuse-occupied','link_xsd',args('reference','import'),'XSD_SCENARIO_UNAVAILABLE');
  assert.equal(occupied.effect_possible,false);
  const inspected = await step('inspect-after','inspect_nodes');
  const orderLinks = links=>[...links].sort((a,b)=>a.link_id.localeCompare(b.link_id));
  assert.deepEqual(
    new Map(inspected.output.nodes.map(node=>[node.node_id,orderLinks(node.outgoing_xsd)])),
    new Map([...expected].map(([id,links])=>[id,orderLinks(links)])),
  );
  return passed;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  smokeXsdScenario().then(report=>console.log(JSON.stringify(report))).catch(error=>{
    console.error('Studio XSD scenario smoke failed',error.name);
    process.exitCode = 1;
  });
}
