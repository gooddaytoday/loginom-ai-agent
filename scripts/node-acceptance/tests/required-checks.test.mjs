import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const script=fileURLToPath(new URL('../required-checks.py',import.meta.url));
function repo(t) {
 const cwd=mkdtempSync(join(tmpdir(),'required-checks-'));
 t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const git=(...args)=>{
  const r=spawnSync('git',args,{cwd,encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);return r.stdout.trim();
 };
 git('init','-q');git('config','user.name','Test');git('config','user.email','test@example.invalid');
 const commit=(path,body='changed')=>{
  mkdirSync(dirname(join(cwd,path)),{recursive:true});writeFileSync(join(cwd,path),body);
  git('add','--all');git('commit','-qm','fixture');return git('rev-parse','HEAD');
 };
 commit('README.md','base');git('branch','base');
 const run=(...args)=>spawnSync('python3',[script,...args],{cwd,encoding:'utf8'});
 const list=(...args)=>{
  const r=run('list','--base','base',...args);assert.equal(r.status,0,r.stderr);return r.stdout;
 };
 return {cwd,git,commit,run,list};
}
const rows=text=>text.split('\n').filter(line=>/^\| `[a-z-]+` \|/.test(line));
const ids=text=>rows(text).map(line=>line.split('`')[1]);
const result=(row,status='exit 0')=>`${row} ${status} |`;

test('JSON list resolves both refs and preserves protected paths with delimiters',t=>{
 const r=repo(t),mergeBase=r.git('rev-parse','base');
 const path='packages/opencode/src/first, '+(process.platform==='win32'?'':'\n')+'second.ts';
 const head=r.commit(path);r.git('branch','proposed');
 r.git('checkout','-q','base');const base=r.commit('unrelated.md');
 assert.deepEqual(JSON.parse(r.list('--json','--head','proposed')),{
  head,base,merge_base:mergeBase,paths:{'main-chat-approval':[path]},explicit_cases:[],
 });
});

for(const [path,id,command] of [
 ['packages/loginom-runtime/src/connection-check.mjs','host-unit','cd packages/loginom-host && bun test'],
 ['packages/product/skills/loginom-automation/SKILL.md','product-unit','(cd packages/product && bun test)'],
 ['packages/loginom-runtime/client/test/login-retry.test.mjs','client-full','nice -n 19 node --test test/*.test.mjs'],
 ['scripts/node-acceptance/run-check.md','acceptance-tests','node --test scripts/node-acceptance/tests/*.test.mjs'],
]) test(`path requires full suite: ${path}`,t=>{
 const r=repo(t);r.commit(path);const text=r.list();
 assert.ok(ids(text).includes(id));assert.ok(text.includes(command));
 if(id==='client-full')assert.match(text,/LOGINOM_DOCK_TEST_BROWSER=.*chromium-1246\/chrome-linux64\/chrome/);
});

test('studio-ops changes require approval, client-full and live-ui with only s1',t=>{
 const r=repo(t);r.commit('packages/loginom-runtime/client/lib/studio-ops/storage-copy.mjs');
 r.commit('packages/loginom-runtime/client/lib/studio-ops/nested/node-tooltip.mjs');
 const studio=r.list();
 assert.deepEqual(ids(studio).sort(),['client-full','live-ui','main-chat-approval']);
 assert.match(studio,/--scenarios s1 --pair/);
 r.commit('packages/loginom-runtime/client/lib/loop-pages.mjs');
 const mixed=r.list();
 assert.deepEqual(ids(mixed).sort(),['client-full','live-ui','main-chat-approval']);
 assert.match(mixed,/--scenarios loop-pages-offline,loop-pages-rest,rest-get-plain,s1,supernode-calc --pair/);
});

test('studio-ops changes preserve the default live-ui scenarios required by other paths',t=>{
 const r=repo(t);r.commit('packages/loginom-runtime/client/lib/observation-pages.mjs');
 r.commit('packages/loginom-runtime/client/lib/studio-ops/storage-copy.mjs');
 const text=r.list();
 assert.deepEqual(ids(text).sort(),['client-full','live-ui','main-chat-approval']);
 assert.match(text,/--scenarios s1,s3,s5,n18,n19,n20 --pair/);
});

for(const path of ['packages/opencode/src/tool.ts','packages/protocol/src/index.ts',
 'packages/loginom-host/src/host-port.ts','packages/loginom-runtime/executor/schemas/action-catalog.schema.json',
 'packages/loginom-runtime/client/lib/node-contracts.mjs','packages/loginom-runtime/client/lib/bridge.mjs',
 'packages/loginom-runtime/client/lib/executor.mjs',
 ...['node-api.mjs','node-apply.mjs','text-export-output.mjs','node-read-contract.mjs',
  'package-cleanup.mjs','managed-entry.mjs','workspace.mjs','node-target-browser.mjs',
  'node-output-context.mjs','crosstable-variables.mjs','storage-policy.mjs',
  'imports-database-parameters.mjs','studio-ops/scenario-link.mjs']
  .map(name=>'packages/loginom-runtime/client/lib/'+name)]) test(`public/agent stop: ${path}`,t=>{
 const r=repo(t);r.commit(path,'initial');r.git('branch','-f','base','HEAD');r.commit(path);
 const row=rows(r.list()).find(x=>x.includes('main-chat-approval'));
 assert.ok(row);assert.match(row,/стоп: нужно разрешение основного чата/);
 assert.equal(row.split('|')[2].trim(),'—');
});

test('new connection code and gate scripts require owner approval without a command',t=>{
 const r=repo(t);
 const paths=['imports-database-fixture.mjs','rest-connection-fixture.mjs','studio-ops/connection-card.mjs']
  .map(name=>'packages/loginom-runtime/client/lib/'+name)
  .concat('scripts/node-acceptance/required-checks.py','scripts/studio-capabilities/merge-gate.py');
 for(const path of paths) r.commit(path);
 const text=r.list();
 const row=rows(text).find(x=>x.startsWith('| `owner-approval-always` |'));
 assert.ok(row);
 assert.equal(row.split('|')[2].trim(),'—');
 assert.deepEqual(JSON.parse(r.list('--json')).paths['owner-approval-always'],paths.sort());
 const report=join(r.cwd,'report.md');
 const other=rows(text).filter(x=>x!==row).map(x=>result(x,
  x.includes('main-chat-approval')?'APPROVED; решение studio-additive-dock':'exit 0'));
 for(const [outcome,status] of [['exit 0',1],['APPROVED; решение decision-fixture',0]]){
  writeFileSync(report,[...other,result(row,outcome)].join('\n'));
  const check=r.run('verify','--base','base','--report',report);
  assert.equal(check.status,status,check.stdout+check.stderr);
 }
});

for(const [path,scenario] of [
 ['packages/product/skills/loginom-automation/references/nodes/transform.collapse_columns.md','variant-reader-collapse'],
 ['scripts/node-acceptance/assnrules-holdout.mjs','assnrules-holdout'],
 ['docs/node-development/nodes/datamining-assnrules/acceptance/v040/task-recommendations.md','assnrules-holdout'],
 ['packages/product/skills/loginom-automation/references/nodes/datamining.assn_rules.md','assnrules-holdout'],
 ['docs/node-development/nodes/datamining-assnrules/acceptance/v040/task-consequents.md','assnrules-consequents'],
 ['docs/node-development/nodes/datamining-assnrules/fixtures/v040/train.csv','assnrules-consequents'],
 ['docs/node-development/nodes/transform-crosstable/acceptance/modes/README.md','crosstable-datetime'],
 ['docs/node-development/nodes/transform-crosstable/acceptance/task-numeric-aggregates.md','crosstable-numeric'],
 ['docs/node-development/nodes/transform-crosstable/acceptance/task-scalar-aggregates.md','crosstable-scalar'],
 ['docs/node-development/nodes/transform-crosstable/acceptance/task-null-cells.md','crosstable-null-cells'],
 ['packages/loginom-runtime/client/lib/calculator-context.mjs','calculator-vars-update'],
 ['packages/loginom-runtime/client/lib/workspace-ui.mjs','s5'],
 ['packages/loginom-runtime/client/lib/observation-pages.mjs','s5'],
 ['packages/loginom-runtime/client/lib/node-procedure.mjs','s1'],
 ['packages/loginom-runtime/client/lib/node-port-output.mjs','n19'],
 ['packages/loginom-runtime/client/lib/crosstable-readback.mjs','n13'],
 ['packages/loginom-runtime/client/lib/variables-calculator-context.mjs','variables-calculator'],
 ['packages/loginom-runtime/client/lib/variables-vartodata-node.mjs','variables-columns'],
 ['packages/loginom-runtime/client/lib/rest-connection.mjs','n11'],
 ['packages/loginom-runtime/client/lib/log-regression-node.mjs','logreg-enter'],
 ['packages/loginom-runtime/client/lib/linregression-procedure.mjs','linreg-partition-sequential'],
 ['packages/loginom-runtime/client/lib/sliding-window-node.mjs','n21'],
 ['packages/loginom-runtime/client/lib/date-time-parameters.mjs','date-time-iso'],
 ['packages/loginom-runtime/client/lib/date-time-removal.mjs','date-time-iso-empty'],
 ['packages/loginom-runtime/client/lib/date-time-procedure.mjs','date-time-formats'],
 ['packages/loginom-runtime/client/lib/text-export-node.mjs','s8'],
]) test(`live reading/node rule: ${path}`,t=>{
 const r=repo(t);r.commit(path);const text=r.list();
 assert.ok(ids(text).includes('live-ui'));assert.match(text,/run-check.py start/);
 assert.ok(text.includes(scenario));
 if(scenario==='variables-calculator')assert.match(text,/--scenarios variables-calculator,variables-calculator-modes --pair/);
 assert.match(text,/--cold/);assert.match(text,/офлайн-replay не заменяет/);
 if(path.includes('text-export')){assert.ok(ids(text).includes('cold-export'));assert.match(text,/--csv/);}
});

for(const path of ['docs/node-development/nodes/duplicates/acceptance/task-typed-keys.md',
 'docs/node-development/nodes/duplicates/fixtures/typed-empty.csv',
 'packages/product/skills/loginom-automation/references/nodes/research.duplicates.md'])
test(`duplicates typed acceptance paths require all three cases: ${path}`,t=>{
 const r=repo(t);r.commit(path);const text=r.list();
 assert.ok(ids(text).includes('live-ui'));
 for(const name of ['duplicates-typed','duplicates-empty','duplicates-singleton'])assert.ok(text.includes(name));
});

for(const path of ['packages/loginom-runtime/client/lib/binning-procedure.mjs',
 'docs/node-development/nodes/preprocessing-binning/acceptance/modes/semantics.txt'])
test(`Binning current and default next acceptance remain required: ${path}`,t=>{
 const r=repo(t);r.commit(path);const text=r.list();
 assert.ok(ids(text).includes('live-ui'));
 for(const name of ['binning-ties-current','binning-frequency-ties','binning-sd','binning-count','binning-apply'])assert.ok(text.includes(name));
});

test('REST C1 requires four single-method cases and excludes the retired eight-row example',t=>{
 const r=repo(t);r.commit('packages/loginom-runtime/client/lib/rest-request.mjs');const text=r.list();
 for(const name of ['rest-post-body','rest-put-body','rest-patch-body','rest-delete'])assert.ok(text.includes(name));
 assert.ok(!text.includes('rest-methods-body'));
});
test('REST reference keeps literal and variable headers without the deferred query case',t=>{
 const r=repo(t);r.commit('packages/product/skills/loginom-automation/references/nodes/integration.rest_request.md');
 const text=r.list();
 for(const name of ['rest-headers','rest-variables'])assert.ok(text.includes(name),name);
 assert.ok(!text.includes('rest-query-variables'));
});
test('REST query kit and package persistence require the registered variable-query case',t=>{
 for(const path of ['docs/node-development/variables/acceptance/README.md','packages/loginom-runtime/client/lib/package-persistence.mjs']){
  const r=repo(t);r.commit(path);assert.ok(r.list().includes('rest-query-variables'));
 }
});
for(const path of ['packages/loginom-runtime/client/lib/rest-request.mjs',
 'packages/loginom-runtime/client/lib/rest-request-parameters.mjs',
 'docs/node-development/nodes/integration-restrequest/acceptance/modes/headers/expected.json',
 'docs/node-development/nodes/integration-restrequest/acceptance/task-headers.md'])
test('REST C2 requires the headers scenario: '+path,t=>{
 const r=repo(t);r.commit(path);assert.ok(r.list().includes('rest-headers'));
});
test('tree changes require J2 scenarios and includes tree-empty-containers from J3',t=>{
 const r=repo(t);r.commit('packages/loginom-runtime/client/lib/tree-parameters.mjs');const text=r.list();
 assert.ok(ids(text).includes('live-ui'));
 for(const name of ['table-tree-json','json-tree-json','tree-null-leaves','tree-nested-records'])assert.ok(text.includes(name));
 assert.ok(text.includes('tree-empty-containers'));
});
test('empty/unrelated diff, explicit head, subdirectory and uncommitted files',t=>{
 const r=repo(t);assert.deepEqual(ids(r.list()),[]);
 r.commit('unrelated file.md');const head=r.git('rev-parse','HEAD');
 writeFileSync(join(r.cwd,'untracked'),'not committed');
 r.commit('packages/loginom-runtime/src/managed-entry.mjs');
 assert.deepEqual(ids(r.list('--head',head)),[]);
 const sub=spawnSync('python3',[script,'list','--base','base'],{cwd:join(r.cwd,'packages'),encoding:'utf8'});
 assert.equal(sub.status,0,sub.stderr);assert.ok(ids(sub.stdout).includes('host-unit'));
 assert.notEqual(r.run('list','--base','missing-ref').status,0);
});

test('join changes require the three registered mode scenarios',t=>{
 const r=repo(t);r.commit('packages/loginom-runtime/client/lib/join-parameters.mjs');
 const text=r.list();assert.ok(ids(text).includes('live-ui'));
 for(const name of ['join-right','join-full','join-difference'])assert.ok(text.includes(name));
});

test('deleted and renamed source paths still require their suites',t=>{
 const r=repo(t),path='packages/loginom-runtime/src/managed-entry.mjs';
 r.commit(path);r.git('branch','-f','base','HEAD');
 r.git('mv',path,'moved.mjs');r.git('commit','-qm','move');
 assert.ok(ids(r.list()).includes('host-unit'));
 r.git('rm','moved.mjs');r.git('commit','-qm','delete');
 assert.ok(ids(r.list()).includes('host-unit'));
});

test('head-retest only when base advanced over the same paths',t=>{
 const r=repo(t),path='packages/loginom-runtime/src/managed-entry.mjs';
 r.commit(path,'original');r.git('branch','-f','base','HEAD');r.git('branch','topic');
 r.commit(path,'head');const head=r.git('rev-parse','HEAD');
 assert.ok(!ids(r.list()).includes('head-retest'));
 r.git('checkout','-q','base');r.commit('other.md');
 assert.ok(!ids(r.list('--head',head)).includes('head-retest'));
 r.commit(path,'base advanced');const text=r.list('--head',head);
 assert.ok(ids(text).includes('head-retest'));assert.match(text,/MERGED_HEAD_REPO/);
 assert.match(rows(text).find(x=>x.includes('head-retest')),/bun test/);
 assert.ok(text.includes(path));
});

test('verify requires per-ID command and exact outcome; FAIL needs journal line',t=>{
 const r=repo(t);r.commit('packages/loginom-runtime/src/managed-entry.mjs');
 r.commit('scripts/node-acceptance/run-check.md');
 const checks=rows(r.list()),report=join(r.cwd,'report.md');
 const verify=text=>{writeFileSync(report,text);return r.run('verify','--base','base','--report',report);};
 assert.equal(verify(checks.map(row=>result(row)).join('\n')).status,0);
 const missing=verify(result(checks[0]));assert.equal(missing.status,1);
 assert.ok(missing.stdout.includes(checks[1].split('`')[1]));
 for(const bad of ['exit 01','exit 0abc','FAIL','FAIL; журнал: run.log','FAIL; журнал: run.log:0'])
  assert.equal(verify(checks.map(row=>result(row,bad)).join('\n')).status,1,bad);
 assert.equal(verify(checks.map(row=>result(row,'FAIL; журнал: run.log:12')).join('\n')).status,0);
 assert.equal(verify(checks.map(row=>result(row.replace('bun test','bun test subset'))).join('\n')).status,1);
 assert.equal(verify(checks.join('\n')+'\nexit 0').status,1);
 assert.equal(verify(checks.map(row=>result(row).replace('host-unit','host-unit-other')).join('\n')).status,1);
 assert.equal(verify(checks.map(row=>result(row)).join('\n').replace('exit 0','exit 0; FAIL')).status,1);
});

test('approval has no executable command and cannot be cleared with exit 0',t=>{
 const r=repo(t);r.commit('packages/opencode/src/example.ts');const [row]=rows(r.list());
 const report=join(r.cwd,'report.md');writeFileSync(report,result(row));
 assert.equal(r.run('verify','--base','base','--report',report).status,1);
 writeFileSync(report,result(row,'FAIL; журнал: owner-decision.md:3'));
 assert.equal(r.run('verify','--base','base','--report',report).status,0);
});

test('verify accepts NOT_RUN, CI, COVERED and APPROVED and prints an outcome summary',t=>{
 const r=repo(t);r.commit('packages/loginom-runtime/src/managed-entry.mjs');
 r.commit('scripts/node-acceptance/run-check.md');r.commit('packages/opencode/src/example.ts');
 const checks=rows(r.list()),report=join(r.cwd,'report.md');
 const row=id=>checks.find(x=>x.startsWith('| `'+id+'`'));
 const verify=lines=>{writeFileSync(report,lines.join('\n'));return r.run('verify','--base','base','--report',report);};
 const ci='CI; https://github.com/gooddaytoday/loginom-ai-agent/actions/runs/123';
 const rest=checks.filter(x=>!/`(host-unit|acceptance-tests|main-chat-approval)`/.test(x)).map(x=>result(x));
 for(const [id,outcome] of [['host-unit','NOT_RUN; причина: docs-only этап'],['host-unit',ci],['host-unit',ci+'/job/456'],
  ['host-unit','COVERED; LAB-1533'],['main-chat-approval','APPROVED; решение LAB-1538'],['main-chat-approval','NOT_RUN; причина: этап 0'],
  ['main-chat-approval','COVERED; LAB-1551'],['main-chat-approval',ci]]){
  const other=['host-unit','acceptance-tests','main-chat-approval'].filter(x=>x!==id).map(x=>result(row(x),x==='main-chat-approval'?'APPROVED; решение 42':'exit 0'));
  const out=verify([result(row(id),outcome),...other,...rest]);
  assert.equal(out.status,0,outcome+'\n'+out.stdout);
 }
 for(const [id,bad] of [['host-unit','NOT_RUN'],['host-unit','NOT_RUN; причина:'],['host-unit','NOT_RUN; причина:  '],
  ['host-unit','CI'],['host-unit','CI; https://github.com/gooddaytoday/loginom-ai-agent/pull/1086'],
  ['host-unit','CI; https://github.com/gooddaytoday/loginom-ai-agent/actions/runs/'],['host-unit','CI; https://example.com/actions/runs/1'],
  ['host-unit','COVERED'],['host-unit','COVERED; 1533'],['host-unit','APPROVED; решение LAB-1538'],
  ['main-chat-approval','APPROVED'],['main-chat-approval','APPROVED; решение'],['main-chat-approval','exit 0']]){
  const other=['host-unit','acceptance-tests','main-chat-approval'].filter(x=>x!==id).map(x=>result(row(x),x==='main-chat-approval'?'APPROVED; решение 42':'exit 0'));
  const out=verify([result(row(id),bad),...other,...rest]);
  assert.equal(out.status,1,bad);assert.match(out.stdout,new RegExp('Недостающие / неполные ID: .*'+id));
 }
 const out=verify([result(row('host-unit'),'NOT_RUN; причина: этап 0'),result(row('acceptance-tests'),'COVERED; LAB-1533'),
  result(row('main-chat-approval'),'APPROVED; решение LAB-1538'),...rest]);
 assert.equal(out.status,0,out.stdout);
 const summary=out.stdout.split('\n').filter(x=>x.startsWith('Исходы: '));
 assert.equal(summary.length,1,out.stdout);
 assert.match(summary[0],/exit 0: \d+/);assert.match(summary[0],/FAIL: 0(;|$)/);assert.match(summary[0],/CI: 0(;|$)/);
 assert.match(summary[0],/NOT_RUN: 1 \(host-unit\)/);assert.match(summary[0],/COVERED: 1 \(acceptance-tests\)/);
 assert.match(summary[0],/APPROVED: 1 \(main-chat-approval\)/);
 const partial=verify([result(row('host-unit'),'NOT_RUN; причина: этап 0')]);
 assert.equal(partial.status,1);assert.match(partial.stdout,/^Исходы: .*NOT_RUN: 1 \(host-unit\)/m);
});

test('live/cold/full-client reports preserve complete commands and multiple IDs',t=>{
 const r=repo(t);r.commit('packages/loginom-runtime/client/lib/text-export-node.mjs');
 const checks=rows(r.list()),report=join(r.cwd,'report.md');
 writeFileSync(report,checks.map(row=>result(row)).join('\n'));
 assert.equal(r.run('verify','--base','base','--report',report).status,0);
 writeFileSync(report,checks.filter(row=>!row.includes('`live-ui`')).map(row=>result(row)).join('\n'));
 const missing=r.run('verify','--base','base','--report',report);
 assert.equal(missing.status,1);assert.match(missing.stdout,/live-ui/);
 assert.equal(r.run('verify','--base','base','--report','absent-report.md').status,2);
});

const contract = 'packages/loginom-runtime/client/lib/';
for (const [name, before, after] of [
 ['node-contracts.mjs', "const definitions = [\n ['imports.text','Text'],\n];\n", "const definitions = [\n ['imports.text','Text'],\n ['transform.new_node','New'],\n];\n"],
 ['effect-contracts.mjs', "export const EFFECT_CONTRACTS = Object.freeze({inspect: {ownership:'none'}});\n", "export const EFFECT_CONTRACTS = Object.freeze({inspect: {ownership:'none'}, new_node: {ownership:'owned'}});\n"],
 ['node-result-schema.mjs', "const oldSchema=object({kind:values('old')});\nconst configurationReadback={anyOf:[oldSchema]};\n", "const oldSchema=object({kind:values('old')});\nconst newSchema=object({kind:values('new')});\nconst configurationReadback={anyOf:[oldSchema,newSchema]};\n"],
 ['node-read-contract.mjs', "export const MODE='read';\n", "export const MODE='read';\nconst newSchema=object({kind:values('new')});\n"],
 ['node-contracts.d.ts', "export type NodeType = 'imports.text';\n", "export type NodeType = 'imports.text' | 'transform.new_node';\n"],
]) test(`additive registration by diff: ${name}`, t => {
 const r=repo(t);r.commit(contract+name,before);r.git('branch','-f','base','HEAD');
 r.commit(contract+name,after);const text=r.list();
 assert.ok(!ids(text).includes('main-chat-approval'),text);
 for(const id of ['client-full','acceptance-tests','live-ui']) assert.ok(ids(text).includes(id),text);
 assert.match(text,/NODE_SCENARIOS/);
 // Editing or deleting any old entry still stops, even alongside additions.
 r.commit(contract+name,after.replace(/imports.text|ownership:'none'|kind:values\('old'\)|MODE='read'/, 'CHANGED'));
 assert.ok(ids(r.list()).includes('main-chat-approval'));
 r.commit(contract+name,'');assert.ok(ids(r.list()).includes('main-chat-approval'));
});

test('adding a property to an existing entry is not a new registration',t=>{
 const r=repo(t),path=contract+'effect-contracts.mjs';
 r.commit(path,"export const EFFECT_CONTRACTS=Object.freeze({inspect:{ownership:'none'}});\n");
 r.git('branch','-f','base','HEAD');
 r.commit(path,"export const EFFECT_CONTRACTS=Object.freeze({inspect:{ownership:'none',changed:true}});\n");
 assert.ok(ids(r.list()).includes('main-chat-approval'));
});

test('real production contracts permit new registrations and preserve old validators',t=>{
 for(const name of ['node-contracts.mjs','effect-contracts.mjs','node-result-schema.mjs','node-read-contract.mjs','node-contracts.d.ts']) {
  const r=repo(t),path=contract+name;
  const before=readFileSync(fileURLToPath(new URL('../../../'+path,import.meta.url)),'utf8');
  r.commit(path,before);r.git('branch','-f','base','HEAD');
  const after=name==='node-contracts.mjs'?before.replace('const definitions = [',"const definitions = [\n ['transform.new_node','New','new',1,1,false,['new'],'new.md'],"):
   name==='effect-contracts.mjs'?before.replace('Object.freeze({',"Object.freeze({\n new_node: Object.freeze({ownership:'owned'}),"):
   name==='node-result-schema.mjs'?before.replace('const configurationReadback={anyOf:[',"const newNodeSchema=object({kind:values('new_node')});\nconst configurationReadback={anyOf:[newNodeSchema,"):
   name==='node-read-contract.mjs'?before+"\nconst newNodeSchema=object({kind:values('new_node')});\n":
   before.replace('export type NodeType = ',"export type NodeType = 'transform.new_node' | ")+"\nexport interface NewNodeReadback { kind: 'new_node'; fields: {name: string}[] }\n";
  r.commit(path,after);assert.ok(!ids(r.list()).includes('main-chat-approval'), name);
  r.commit(path,after.replace(/NODE_POSITION_MIN = 64|resource !== 'package'|const str=|const need=|interface WorkflowRef/, 'CHANGED'));
  assert.ok(ids(r.list()).includes('main-chat-approval'),name);
 }
});

for(const after of [
 "export const EFFECT_CONTRACTS=Object.freeze({inspect:{ownership:'none'},inspect:{ownership:'other'}});\n",
 "export const EFFECT_CONTRACTS=Object.freeze({inspect:{ownership:'none'},__proto__:{ownership:'other'}});\n",
 "export const EFFECT_CONTRACTS=Object.freeze({inspect:{ownership:'changed'},new_node:{ownership:'other'}});\n",
]) test('duplicate/prototype/mixed edits preserve stop: '+after,t=>{
 const r=repo(t),path=contract+'effect-contracts.mjs';
 r.commit(path,"export const EFFECT_CONTRACTS=Object.freeze({inspect:{ownership:'none'}});\n");
 r.git('branch','-f','base','HEAD');r.commit(path,after);
 assert.ok(ids(r.list()).includes('main-chat-approval'));
});

test('a new key cannot execute a mutation of existing contracts',t=>{
 const r=repo(t),path=contract+'effect-contracts.mjs';
 r.commit(path,"export const EFFECT_CONTRACTS=Object.freeze({inspect:{ownership:'none'}});\n");
 r.git('branch','-f','base','HEAD');
 r.commit(path,"export const EFFECT_CONTRACTS=Object.freeze({inspect:{ownership:'none'},new_node:(existingSchema.changed=true)});\n");
 assert.ok(ids(r.list()).includes('main-chat-approval'));
});

test('warehouse handlers and acceptance harness scripts require owner approval',t=>{
 const r=repo(t);
 const paths=[
  'packages/loginom-runtime/client/lib/exports-warehouse-node.mjs',
  'packages/loginom-runtime/client/lib/imports-warehouse-connection.mjs',
  'scripts/node-acceptance/run-check.py',
  'scripts/node-acceptance/cold-check.mjs',
  'scripts/node-acceptance/expected-outputs.mjs',
  'scripts/node-acceptance/dw-firebird-audit.mjs',
 ];
 for(const path of paths) r.commit(path);
 const text=r.list();
 const row=rows(text).find(x=>x.startsWith('| `owner-approval-always` |'));
 assert.ok(row);
 assert.equal(row.split('|')[2].trim(),'—');
 assert.deepEqual(JSON.parse(r.list('--json')).paths['owner-approval-always'],paths.sort());
});

test('database export paths require owner approval without an explicit live case', t => {
  const r = repo(t);
  const paths = [
    contract + 'exports-database-node.mjs',
    contract + 'database-export.mjs',
    'packages/product/skills/loginom-automation/references/nodes/exports.database.md',
    'docs/node-development/nodes/exports-database/acceptance/task.md',
  ];
  for (const path of paths) r.commit(path);
  const parsed = JSON.parse(r.list('--json'));
  assert.deepEqual(parsed.paths['owner-approval-always'], paths.sort());
  assert.deepEqual(parsed.explicit_cases, []);
});

for (const path of [
  contract + 'exports-warehouse-node.mjs',
  contract + 'node-warehouse-export.mjs',
  contract + 'dw-warehouse-export.mjs',
  contract + 'warehouse-report-export.mjs',
  contract + 'export-to-warehouse.mjs',
  'packages/product/skills/loginom-automation/references/nodes/exports.warehouse.md',
  'packages/product/skills/loginom-automation/references/nodes/exports.warehouse.audit.md',
  'docs/node-development/nodes/exports-warehouse/acceptance/task.md',
]) test('warehouse export has an explicit scenario: ' + path, t => {
  const r = repo(t);
  r.commit(path);
  assert.ok(JSON.parse(r.list('--json')).explicit_cases.includes('exports-warehouse'));
});

test('frozen expected.json and oracle.py files require owner approval',t=>{
 const r=repo(t);
 const protectedPaths=[
  'docs/node-development/nodes/imports-warehouse/acceptance/expected.json',
  'docs/node-development/nodes/imports-warehouse/acceptance/task.md',
  'docs/node-development/nodes/imports-warehouse/acceptance/seed/sales-seed.json',
  'docs/node-development/nodes/exports-warehouse/acceptance/oracle.py',
  'docs/node-development/nodes/integration-restrequest/acceptance/modes/headers/expected.json',
  'docs/node-development/nodes/integration-restrequest/acceptance/modes/headers/Expected.json',
  'docs/node-development/nodes/control-loop/acceptance/expected-for-offline.json',
  'docs/node-development/variables/acceptance/expected.json',
  'docs/node-development/graph/node-delete/acceptance/oracle.mjs',
  'scripts/node-acceptance/scenarios/linreg-lasso/expected.json',
  'scripts/node-acceptance/scenarios/linreg-lasso/oracle.py',
 ];
 for(const path of protectedPaths) r.commit(path);
 r.commit('docs/node-development/nodes/imports-warehouse/plan.md');
 const parsed=JSON.parse(r.list('--json'));
 assert.deepEqual(parsed.paths['owner-approval-always'],protectedPaths.sort());
 assert.ok(parsed.explicit_cases.includes('exports-warehouse'));
 assert.ok(parsed.explicit_cases.includes('imports-warehouse'));
});
