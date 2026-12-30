import test from 'node:test'
import assert from 'node:assert/strict'
import { parseExpectedOutputs } from '../expected-outputs.mjs'

test('create_xml allows a file-only cold check and does not change warehouse validation', () => {
  const expected = {
    package_path: '/test/own.lgp',
    nodes: [{type: 'exports.xml'}],
    outputs: [],
    xml_export: {
      destination: '/test/run/output/result.xml',
      effects: {
        kind: 'create_xml',
        scope: 'private_run_directory',
        before: 'destination_absent',
        after: 'one_new_complete_xsd_valid_file_at_exact_destination',
        writes_per_case: 1,
        overwrite_allowed: false,
        other_file_changes_allowed: false,
        cold_execute_forbidden: true,
        retry_requires_reconciliation: true,
      },
    },
  }
  assert.deepEqual(parseExpectedOutputs(expected), {multiple: true, outputs: []})
  assert.throws(() => parseExpectedOutputs({...expected, xml_export: {
    ...expected.xml_export, effects: {...expected.xml_export.effects, writes_per_case: 2},
  }}), /EXPECTED_XML_EFFECTS/)
  assert.throws(() => parseExpectedOutputs({...expected, external_effects: expected.xml_export.effects}),
    /EXPECTED_EXTERNAL_EFFECTS_INVALID/)
})
