import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('cold Open writes the same masked cause to the execution journal and result', async t => {
  const root = await mkdtemp(join(tmpdir(), 'cold-open-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const runtime = new URL('../../../packages/loginom-runtime/', import.meta.url);
  const modules = {
    'src/resources.mjs': 'export const verifyResources = async () => ({manifest:{target:process.platform+"-fixture"}});',
    'src/connection-check.mjs': `
      import { runInNewContext } from 'node:vm';
      export async function loginBrowser({candidate}) {
        const page = {
          url: () => candidate.url,
          async evaluate(fn, options) {
            if (options?.mode) return options.mode === 'observe' ? {home_ready:true} : {};
            if (options) return {status:'unavailable'};
            return runInNewContext('('+fn+')()', {location:new URL(candidate.url), bg:{app:{Version:'7.4.2'}}});
          },
          locator(selector) {
            return {
              isVisible: async () => true,
              async click() {
                if (!selector.includes('btnPackagesMenu')) throw Error('Unexpected gesture');
                const code=Number(process.env.COLD_FIXTURE_CODE);
                const canonical=process.env.COLD_FIXTURE_EXPONENT==='1' ? '; '+String(code) : '';
                throw Object.assign(Error('Menu unavailable; '+candidate.password+canonical), {code});
              },
            };
          },
        };
        return {context:{pages:() => [page], close:async () => {}}};
      }`,
  };
  for (const name of ['workspace', 'redact', 'node-target-browser', 'node-procedure', 'node-execution-procedure',
    'execution-journal', 'package-persistence', 'executor', 'package-cleanup', 'node-output-procedure', 'table-output-pages', 'table-output-values']) {
    const path = 'client/lib/'+name+'.mjs';
    modules[path] = 'export * from '+JSON.stringify(new URL(path, runtime).href)+';';
  }
  for (const [module, source] of Object.entries(modules)) {
    const path = join(root, 'runtime', module);
    await mkdir(dirname(path), {recursive:true});
    await writeFile(path, source);
  }
  const expected = join(root, 'expected.json');
  const packagePath = '/fixture/saved.lgp';
  await writeFile(expected, JSON.stringify({package_path:packagePath, nodes:[], output_node_type:'export_input',
    rows:[], columns:[{name:'value', type:'string'}]}));
  const script = fileURLToPath(new URL('../cold-check.mjs', import.meta.url));
  for (const [name, password, code, expectedCode] of [
    ['exponential', (10n**21n).toString(), 1e21, '[redacted]'],
    ['infinite', 'fixture-credential-with-spaces', Infinity, '[redacted]'],
    ['nan', 'fixture-credential-with-spaces', NaN, '[redacted]'],
    ['ordinary', 'fixture-credential-with-spaces', 401, 401],
    ['field-name', 'error', 401, 401],
  ]) await t.test(name, async () => {
    const config = join(root, name+'.json'), output = join(root, name);
    await writeFile(config, JSON.stringify({loginom_url:'https://loginom.test/app/',
      workflow_profile:{loginom_user:'fixture', password}}));
    const child = spawnSync(process.execPath, [script, '--config', config, '--resources', root,
      '--saved', packagePath, '--expected', expected, '--output', output],
    {encoding:'utf8', env:{...process.env, COLD_FIXTURE_CODE:String(code), COLD_FIXTURE_EXPONENT:name==='exponential'?'1':'0'}, timeout:20_000});
    assert.ifError(child.error);
    assert.equal(child.status, 1, child.stderr);
    const reportText = await readFile(join(output, 'result.json'), 'utf8');
    const journalText = await readFile(join(output, 'execution-events.jsonl'), 'utf8');
    if (name === 'exponential') for (const artifact of [reportText, journalText]) {
      assert.ok(!artifact.includes(password));
      assert.ok(!artifact.includes(String(code)));
    }
    const result = JSON.parse(reportText);
    assert.equal(result.error, 'COLD_PACKAGE_OPEN_NOT_READY');
    assert.equal(result.reason, 'PREPARATION_INTERRUPTED');
    const journal = journalText.trim().split('\n').map(line => JSON.parse(line));
    const cause = {stage:'packages_menu_click', code:expectedCode,
      message:name==='exponential'?'Menu unavailable; [redacted]; [redacted]':'Menu unavailable; [redacted]'};
    assert.deepEqual(journal.find(event => event.phase === 'cold_package_opened')?.prepared.preparation_error, cause);
    assert.deepEqual(journal.find(event => event.phase === 'cold_open_refused_native')?.open_failure.preparation_error, cause);
    assert.deepEqual(result.open_failure.preparation_error, cause);
  });
});
