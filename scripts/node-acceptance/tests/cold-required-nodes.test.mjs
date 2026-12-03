import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('cold Save verifies required node types without reading any output port', async t => {
  const root = await mkdtemp(join(tmpdir(), 'cold-required-nodes-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const script = fileURLToPath(new URL('../cold-check.mjs', import.meta.url));
  const baseRuntime = new URL('../../../packages/loginom-runtime/', import.meta.url);
  const modules = {
    'src/resources.mjs': 'export const verifyResources = async () => ({manifest:{target:process.platform}});',
    'src/connection-check.mjs': 'export const loginBrowser = async ({candidate}) => ({context:{pages:() => [{url:() => candidate.url}], close:async () => {}}});',
    'client/lib/workspace.mjs': `
      export const redactPreparationError = error => error;
      export const makeWorkspacePrepareCode = ({packagePath}) => '() => ('+JSON.stringify({
        status:'READY', document_id:'doc', package_ref:{path:packagePath},
        workflow_ref:{tab_tid:'tab', navigation_path:[{label:'Saved'}]},
      })+')';
    `,
    'client/lib/node-target-browser.mjs': `
      export const createNodeTargetBrowserAdapter = () => ({observe:async () => ({
        nodes:process.env.COLD_FIXTURE_CALCULATOR === '1' ? [{type:'transform.calculator'}] : [],
      })});
    `,
    'client/lib/saved-package-graph.mjs': `
      export const makeSavedPackageGraphCode = () => '() => ({})';
      export const makeSavedPackageReleaseCode = () => '() => ({state:"released"})';
      export const parseSavedPackageRead = value => value;
      export const readSavedPackageFacts = () => ({evidence:{kind:'savedFileRead', scope:'package',
        file:JSON.parse(process.env.COLD_FIXTURE_VERSION),
      }});
    `,
    'client/lib/package-persistence.mjs': 'export const makeSavedPackageStateCode = () => "() => ({})";',
    'client/lib/package-cleanup.mjs': `
      export const makePackageCleanupCode = ({diagnosticDiscard}) => {
        if (diagnosticDiscard) throw Error('A graph-only check must not discard changes');
        return 'async () => ({status:"SUCCEEDED", package_closed:true, logged_out:true})';
      };
      export const makeFailedOpenCleanupCode = makePackageCleanupCode;
      export const makeColdOpenDiagnosticCode = () => '() => ({})';
    `,
  };
  for (const name of ['redact', 'node-procedure', 'node-execution-procedure', 'execution-journal',
    'executor', 'node-output-procedure', 'table-output-pages', 'table-output-values']) {
    const path = 'client/lib/'+name+'.mjs';
    modules[path] = 'export * from '+JSON.stringify(new URL(path, baseRuntime).href)+';';
  }
  for (const [module, source] of Object.entries(modules)) {
    const path = join(root, 'runtime', module);
    await mkdir(dirname(path), {recursive:true});
    await writeFile(path, source);
  }
  const packagePath = '/fixture/saved.lgp';
  const version = {mtime:'2026-11-28T00:00:00.000Z', size:100, hash:'a'.repeat(64)};
  const config = join(root, 'config.json'), saved = join(root, 'saved.json'), expected = join(root, 'expected.json');
  await writeFile(config, JSON.stringify({loginom_url:'http://127.0.0.1:1',
    workflow_profile:{loginom_user:'fixture', password:'synthetic-fixture-credential'}}));
  await writeFile(saved, JSON.stringify({path:packagePath, file_version:version}));
  await writeFile(expected, JSON.stringify({package_path:packagePath, nodes:[{type:'transform.calculator'}],
    outputs:[], case_port_node_ids:[]}));

  for (const [name, calculator, observed, status, error] of [
    ['type persisted', '1', version, 'PASS', undefined],
    ['type missing', '0', version, 'FAIL', 'COLD_NODE_TYPE_MISSING:transform.calculator'],
    ['file changed', '1', {...version, hash:'b'.repeat(64)}, 'UNKNOWN', 'CASE_PORT_OPENED_FILE_VERSION_CHANGED'],
  ]) await t.test(name, async () => {
    const output = join(root, name);
    const child = spawnSync(process.execPath, [script, '--config', config, '--resources', root,
      '--saved', saved, '--expected', expected, '--output', output],
    {encoding:'utf8', env:{...process.env, COLD_FIXTURE_CALCULATOR:calculator,
      COLD_FIXTURE_VERSION:JSON.stringify(observed)}, timeout:20_000});
    assert.ifError(child.error);
    assert.equal(child.status, status === 'FAIL' ? 1 : 0, child.stderr);
    const result = JSON.parse(await readFile(join(output, 'result.json'), 'utf8'));
    assert.equal(result.status, status);
    assert.equal(result.error, error);
    assert.deepEqual(result.file_version, observed);
    assert.equal(result.cleanup.package_closed, true);
    assert.equal(result.cleanup.logged_out, true);
    if (status === 'PASS') {
      assert.deepEqual(result.outputs, []);
      assert.deepEqual(result.correspondence, []);
    }
  });
});
