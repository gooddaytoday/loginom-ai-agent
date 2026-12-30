import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createActionRuntime } from '../../../packages/loginom-runtime/client/lib/executor.mjs'
import { createStorageBinding } from '../../../packages/loginom-runtime/client/lib/storage-policy.mjs'
import { matchColdXmlTableOutputs, parseExpectedOutputs } from '../expected-outputs.mjs'

const directory = '/test/xml-run'

function coldRuntime(execute) {
  const origin = 'https://loginom.test'
  const binding = createStorageBinding({
    sessionId: 'cold-session', origin, build: '7.4.2', documentId: 'reopened-document', account: 'worker',
    directories: {inputs: directory, exports: directory, packages: directory},
  })
  return createActionRuntime({
    pinned: {actions: new Map(), selectors: new Map(), pins: {}},
    execute,
    targetOrigin: origin, targetBuild: '7.4.2', getStorageBinding: () => binding, allowCandidate: true,
    cacheDirectory: join(tmpdir(), 'xml-source-cache'),
  })
}

test('the cold storage lookup rejects XML and XSD in the assigned directory before browser navigation', async () => {
  const runtime = coldRuntime(async () => assert.fail('an unsupported source must not enter the browser'))
  for (const [index, name] of ['schema.xsd', 'orders.xml', 'output/result.xml'].entries()) {
    await assert.rejects(
      runtime.serverDownload({operation_id: 'cold-xml-source-' + index, path: directory + '/' + name}, 'dock_storage_source'),
      /Server source must be CSV\/TSV\/TXT\/XLSX\/LGD/,
    )
  }
})

test('a same-session storage observation still cannot start an XML or XSD download', async () => {
  let browserCalls = 0
  const runtime = coldRuntime(async () => {
    assert.equal(++browserCalls, 1, 'refusal must precede any download navigation or transfer')
    return {
      status: 'SUCCEEDED',
      output: {
        file_storage: {status: 'observed', directory},
        ui: {
          elements: ['orders.xml', 'schema.xsd'].map((name, index) => ({
            ref: 'ui-file-' + index,
            label: name,
            storage_entry: {kind: 'file', path: directory + '/' + name, bytes: 42,
              bytes_source: 'native_file_store', mtime: 'observed-time'},
          })),
        },
      },
    }
  })
  const observation = await runtime.observe()
  assert.equal(observation.status, 'SUCCEEDED')
  assert.equal(observation.output.ui.elements.length, 2)
  for (const {storage_entry} of observation.output.ui.elements) {
    assert.ok(storage_entry.server_source_ref)
    const operation_id = 'cold-download-' + storage_entry.path.split('/').at(-1)
    await runtime.serverDownload({operation_id, server_source_ref: storage_entry.server_source_ref},
      'dock_storage_download_start')
    const receipt = await runtime.serverDownload({operation_id, timeout_ms: 1000}, 'dock_storage_download_wait')
    assert.equal(receipt.state, 'settled')
    assert.equal(receipt.status, 'FAILED')
    assert.equal(receipt.error?.code, 'LOGINOM_DOWNLOAD_FORMAT_UNSUPPORTED')
    assert.equal(receipt.cleanup_complete, true)
    assert.equal(receipt.output.path, undefined)
  }
  assert.equal(browserCalls, 1)
})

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

test('DataToXml associates the completed cold table using the GUID from its native read', () => {
  const node = {document_id: 'reopened', workflow_id: 'flow', node_id: 'generate'}
  const execution = {execution_id: 'cold-execution'}
  const actual = [{node, execution, output_port: 0,
    data: {port: 0, port_guid: 'xml-documents', execution_id: execution.execution_id}}]
  assert.deepEqual(matchColdXmlTableOutputs(actual, [{output_port: 0}], {node_id: 'generate'}), [
    {expected_index: 0, node, output_port: 0, execution},
  ])
})

test('ExtractXml requires two distinct native ports belonging to the same cold execution', () => {
  const node = {document_id: 'reopened', workflow_id: 'flow', node_id: 'extract'}
  const execution = {execution_id: 'cold-execution'}
  const actual = ['data-set', 'error-data'].map((port_guid, port) => ({
    node, execution, output_port: port, data: {port, port_guid, execution_id: execution.execution_id},
  }))
  const outputs = [{output_port: 0}, {output_port: 1}]
  assert.deepEqual(matchColdXmlTableOutputs(actual, outputs, node).map(match => match.output_port), [0, 1])

  const [dataSet, errors] = actual
  for (const bad of [
    [dataSet],
    [errors, dataSet],
    [dataSet, {...errors, node: {...node, node_id: 'other-extract'}}],
    [dataSet, {...errors, data: {...errors.data, port_guid: undefined}}],
    [dataSet, {...errors, data: {...errors.data, port_guid: dataSet.data.port_guid}}],
    [dataSet, {...errors, data: {...errors.data, execution_id: 'other-execution'}}],
  ]) {
    assert.throws(() => matchColdXmlTableOutputs(bad, outputs, node), /COLD_XML_TABLE_OWNER/)
  }
})

test('cold XML export rejects a sidecar in the parent directory even when output still matches', async () => {
  const script = readFileSync(new URL('../cold-check.mjs', import.meta.url), 'utf8')
  const inventory = script.slice(script.indexOf("  if(contract.effects?.kind==='create_xml'){"),
    script.indexOf('  for(const [i,want] of wanted.entries())'))
  const check = new Function('contract', 'runtime', `return (async () => {
    const wanted=[]
    ${inventory}
    return wanted
  })()`)
  const destination = directory + '/output/result.xml'
  const contract = {destination, effects: {kind: 'create_xml'}, actual_bytes: {bytes: 42, sha256: 'a'.repeat(64)}}
  const parentEntries = [{kind: 'folder', name: 'output'}, {kind: 'file', path: directory + '/sidecar.xml'}]
  const runtime = {
    async serverDownload(request, tool) {
      assert.equal(tool, 'dock_storage_list')
      return {status: 'SUCCEEDED', cleanup_complete: true, output: {directory: request.path,
        complete: true, truncated: false, entries: request.path === directory ? parentEntries :
          [{kind: 'file', path: destination, bytes: 42}]}}
    },
  }
  await assert.rejects(check(contract, runtime), /COLD_XML_EXPORT_DIRECTORY_DIFF/)
  parentEntries.pop()
  assert.deepEqual(await check(contract, runtime), [{destination, ...contract.actual_bytes}])
})
