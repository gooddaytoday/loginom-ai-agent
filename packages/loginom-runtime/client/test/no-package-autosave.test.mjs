import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const unconditionalSave = [
  /save the package (?:at the end|with package\.save_checkpoint)/gi,
  /(?:call|use) package\.save_checkpoint/gi,
  /save the (?:retained )?scenario\b(?! only if)/gi,
  /so call dock_prepare\(intent="existing_workflow"\) before Save/gi,
];

for (const name of ['bridge', 'node-api', 'executor', 'node-apply', 'text-export-output']) {
  test(`${name} does not instruct the agent to save an unrequested package`, () => {
    const source = readFileSync(new URL(`../lib/${name}.mjs`, import.meta.url), 'utf8');
    // Include instructions split across consecutive string literals.
    const instructions = source.replace(/(['"])\s*\+\s*\1/g, '');
    assert.deepEqual(unconditionalSave.flatMap(pattern => instructions.match(pattern) ?? []), []);
  });
}
