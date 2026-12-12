import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareTool,createSkillLoader} from '../lib/skill.mjs';
import {createUserWorkflowBindings} from '../lib/user-workflow.mjs';
import {makeWorkspacePrepareCode} from '../lib/workspace.mjs';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {createBundledSkillFixture} from './support/bundled-skill-fixture.mjs';

test('dock_prepare advertises and validates the Ctrl+Enter option within the MCP budget',()=>{
 const graph_navigation={direction:'enter',open_in_new_tab:true,node_ref:{document_id:'doc',workflow_id:'wf',node_id:'node'}};
 const args={operation_id:'ctrl-enter',intent:'existing_workflow',graph_navigation};
 validateActionParameters(prepareTool.inputSchema,args);
 assert.throws(()=>validateActionParameters(prepareTool.inputSchema,{...args,graph_navigation:{...graph_navigation,open_in_new_tab:'true'}}),/expected boolean/);
 assert.match(prepareTool.inputSchema.properties.graph_navigation.description,/Ctrl\+Enter/);
 assert.ok(Buffer.byteLength(prepareTool.description)<=1024);
 assert.ok(Buffer.byteLength(JSON.stringify(prepareTool))<46000);
});

test('prepare schema explains continuation before admission and keeps the same-runtime identity guard',()=>{
 const properties=prepareTool.inputSchema.properties;
 for(const text of [properties.intent.description,properties.workflow_ref.description]){
  assert.match(text,/THIS runtime/);assert.match(text,/open_package/);assert.match(text,/confirmed Save path/);
  assert.match(text,/history|Chat history/);
 }
 assert.match(properties.package_path.description,/Never guess/);assert.match(properties.intent.description,/pending.*recovery/);
 assert.ok(Buffer.byteLength(JSON.stringify(prepareTool))<46000);
 const prior={document_id:'doc',workflow_ref:{workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'scenario',label:'Scenario'}]}};
 const args={intent:'existing_workflow',workflow_ref:{document_id:prior.document_id,...prior.workflow_ref}};
 const fresh=createUserWorkflowBindings();assert.throws(()=>fresh.normalizePreparation(args),/UNKNOWN_PREPARED_WORKFLOW/);
 const open={intent:'open_package',package_path:'/fixture/confirmed-save.lgp'};
 assert.deepEqual(fresh.normalizePreparation(open),open);
 assert.doesNotThrow(()=>makeWorkspacePrepareCode({loginomUrl:'http://loginom.test/app/',
  compatibility:{loginom_build:'7.4.2',profile_id:'fixture',platform:'linux',browser:'chromium'},intent:open.intent,packagePath:open.package_path}));
 assert.throws(()=>fresh.normalizePreparation(args),/UNKNOWN_PREPARED_WORKFLOW/);
 fresh.remember(prior);assert.deepEqual(fresh.normalizePreparation(args),args);
 const damaged=structuredClone(args);damaged.workflow_ref.prefix='foreign';
 assert.throws(()=>fresh.normalizePreparation(damaged),/WORKFLOW_REFERENCE_MISMATCH/);
});

test('verified main skill delivers saved-package preparation rule without reading browser.md',async t=>{
 const source=await createBundledSkillFixture(t),loaded=await createSkillLoader({resources:source.resources}).prepare();
 assert.match(loaded.detail.content,/without successful preparation in the current runtime, start\s+with `open_package`/);
 assert.match(loaded.detail.content,/exact path from the request or the confirmed Save/);
 assert.match(loaded.detail.content,/If an operation is pending, follow recovery first/);
});
