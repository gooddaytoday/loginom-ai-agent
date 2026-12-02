import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {nodeApiTools} from '../lib/node-api.mjs';
import {userNodeTool} from '../lib/user-workflow.mjs';
import {describeNodeTypes} from '../lib/node-contracts.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
test('calculator fits the apply, type card, node reference and route budgets and publishes syntax',async t=>{
 const {name,description,inputSchema}=userNodeTool(nodeApiTools.find(tool=>tool.name==='dock_node_apply'));
 assert.ok(Buffer.byteLength(JSON.stringify({name,description,inputSchema}))<=20000);
 const card=describeNodeTypes(['transform.calculator'],{},new Map(),createCandidateNodeSupport({}).nodeApplyHandlers)[0];
 const size=Buffer.byteLength(JSON.stringify(card));
 t.diagnostic(`Calculator node card: ${size} bytes`);
 assert.ok(size<=12000,`Calculator node card: ${size} bytes exceeds 12000`);
 assert.match(card.parameter_schema.properties.syntax.description,
  /Loginom 7\.4\.2 returns NULL when the same this\.Expr\.X is read twice in one expression\. Read each this\.Expr\.X once into a local variable and reuse that variable\./);
 const skill=await readFile(new URL('../../../product/skills/loginom-automation/SKILL.md',import.meta.url),'utf8');
 assert.ok(Buffer.byteLength(skill)<=40000);
 const route=skill.split('\n').find(line=>line.includes('references/nodes/transform.calculator.md'));
 assert.ok(route&&Buffer.byteLength(route)<=200);
});
