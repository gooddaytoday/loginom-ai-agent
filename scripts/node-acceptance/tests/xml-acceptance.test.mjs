import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { readFile } from 'node:fs/promises'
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

async function auditColdXmlExport(t, { savedName, foreignOwner, sidecar, journal = [] }) {
  const tmp = mkdtempSync(join(tmpdir(), 'cold-xml-audit-'))
  t.after(() => rmSync(tmp, {recursive: true, force: true}))
  const source = readFileSync(new URL('../cold-check.mjs', import.meta.url), 'utf8')
  const branch = source.slice(source.indexOf('  if(expected.xml_export||expected.xml_table){'),
    source.indexOf('  if(expected.condition_audit||'))
  const functions = source.slice(source.indexOf('async function verifyColdXmlSourceSetting('),
    source.indexOf('async function recordColdPackageModified('))
  const audit = new Function('fixture', 'join', 'readFile', 'createHash', `
    ${functions}
    return (async () => {
      const {expected, graph, load, prepared, execute, origin, session,
        config, record, args, adapter, channelFor} = fixture
      const state = {}, coldExportsExecuted = 0
      ${branch}
      return state.xmlExport
    })()
  `)
  const destination = directory + '/output/result.xml'
  const inputPath = directory + '/source.csv'
  const xsdPath = directory + '/schema.xsd'
  const workflow = {workflow_id: 'workflow', prefix: 'cold'}
  const owner = {document_id: 'cold-document', workflow_id: workflow.workflow_id, node_id: 'export'}
  const input = {...owner, node_id: 'csv'}
  const link = {link_id: 'schema-link', target_node_id: owner.node_id, target_port: 3}
  const files = new Map([
    [destination, '<rows><row/></rows>'],
    [inputPath, 'id\n1\n'],
    [xsdPath, '<schema/>'],
  ].map(([path, body]) => {
    const localPath = join(tmp, path.split('/').at(-1))
    writeFileSync(localPath, body)
    return [path, {localPath, bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex')}]
  }))
  const {bytes, sha256} = files.get(destination)
  const receipt = output => ({status: 'SUCCEEDED', state: 'settled', cleanup_complete: true, output})
  const runtime = {
    async runStudioOp(op, request) {
      if (request.action === 'inspect_nodes') return receipt({nodes: [{outgoing_xsd: [link]}]})
      assert.equal(request.action, 'read')
      return receipt({settings: {files: [xsdPath]}})
    },
    async serverDownload(request, tool) {
      if (tool === 'dock_storage_list') {
        const entries = request.path === directory ? [{kind: 'folder', name: 'output'}] :
          [{kind: 'file', path: destination, bytes}]
        if (sidecar && request.path === directory) entries.push({kind: 'file', path: directory + '/sidecar.xml'})
        return receipt({directory: request.path, complete: true, truncated: false, entries})
      }
      if (tool === 'dock_storage_source') {
        return receipt({source: {path: request.path, bytes: files.get(request.path).bytes, server_source_ref: request.path}})
      }
      assert.equal(tool, 'dock_storage_download_start')
      return receipt({coverage: 'downloaded_copy', path: files.get(request.server_source_ref).localPath})
    },
    async cleanupServerCache() { return {cleanup_complete: true} },
  }
  const modules = {
    'executor': {createActionRuntime: () => runtime},
    'storage-policy': {createStorageBinding: () => ({})},
    'connection-xsd-scenario': {connectionXsdScenarioOp: 'scenario'},
    'connection-xsd-wizard': {connectionXsdWizardOp: 'wizard'},
    'node-wizard-open': {async openPreparedWizard(channel) { return channel.open() }},
    'node-wizard-close': {async closePreparedWizard(channel) { return channel.close() }},
    'text-import-procedure': {isTextImportSourceReady: () => true},
    'node-context': {readPreparedNodeContext: async function (page) { return page.owner() }},
  }
  let activeWizard
  const rootTid = workflow.prefix + ';WizrdMCF'
  const formTid = rootTid + ';ExportXmlParamsWizard'
  const fieldTid = formTid + ';edtFileName;ValueControl'
  const field = {id: 'filename', checkVisibility: () => true}
  const form = {checkVisibility: () => true, contains: element => element === field}
  const root = {contains: element => element === form || element === field}
  const elements = savedName === undefined ? {[rootTid]: [root]} :
    {[rootTid]: [root], [formTid]: [form], [fieldTid]: [field]}
  const browser = {
    document: {querySelectorAll: selector => elements[JSON.parse(selector.slice(10, -1))] ?? []},
    Ext: {getCmp: id => id === field.id ? {el: {dom: field}, getValue: () => savedName} : undefined},
    page: {
      owner: () => ({...activeWizard, ...(foreignOwner ? {node_id: 'other-export'} : {}),
        verified: true, surface: 'wizard', tid: rootTid}),
      evaluate: (fn, arg) => fn(arg),
    },
  }
  try {
    return await audit({
      expected: {xml_export: {owner, source_node_id: input.node_id, destination,
        effects: {kind: 'create_xml'}, actual_bytes: {bytes, sha256},
        input: {destination: inputPath, ...files.get(inputPath)},
        xsd: {link, connection_id: 'connection', file: {destination: xsdPath, ...files.get(xsdPath)}}}},
      graph: {nodes: [{type: 'exports.xml', ref: owner}, {type: 'imports.text', ref: input}],
        links: [{source: input.node_id, target: owner.node_id, input: 0, output: 0}]},
      load: async file => modules[file.split('/').at(-1).replace('.mjs', '')] ?? assert.fail(file),
      prepared: {document_id: owner.document_id, workflow_ref: workflow},
      execute: code => runInNewContext('(' + code + ')(page)', browser),
      origin: 'https://loginom.test', session: 'cold',
      config: {workflow_profile: {package_directory: directory}}, args: {output: tmp},
      record: async entry => journal.push(entry),
      adapter: {async activateWorkflow() { return {...receipt({}), verified: true} }},
      channelFor: node => ({
        async revealGraphNode() {},
        async open() { activeWizard = node },
        async close() {
          activeWizard = undefined
          return {verified: true, settings_applied: false}
        },
        async observe() { return {wizard: {import_source: {fields: {source_path: {status: 'observed', value: inputPath}}}}} },
      }),
    }, join, readFile, createHash)
  } finally {
    assert.equal(activeWizard, undefined, 'every opened settings draft must be cancelled')
  }
}

test('cold XML export rejects a changed saved destination while the original XML bytes still match', async t => {
  await assert.rejects(auditColdXmlExport(t, {savedName: directory + '/output/other.xml'}),
    /COLD_XML_EXPORT_DESTINATION_CHANGED/)
})

test('cold XML export rejects missing native destination readback after matching the file', async t => {
  const journal = []
  await assert.rejects(auditColdXmlExport(t, {journal}), /COLD_XML_EXPORT_DESTINATION_UNOBSERVED/)
  assert.ok(journal.some(entry => entry.phase === 'cold_xml_export_verified'))
  assert.ok(journal.every(entry => entry.phase !== 'cold_xml_export_destination_verified'))
})

test('cold XML export rejects the correct path read from a different saved node', async t => {
  await assert.rejects(auditColdXmlExport(t, {savedName: directory + '/output/result.xml', foreignOwner: true}),
    /COLD_XML_EXPORT_DESTINATION_OWNER/)
})

test('cold XML export accepts the exact native destination on the reopened export node', async t => {
  const destination = directory + '/output/result.xml'
  const journal = []
  assert.equal((await auditColdXmlExport(t, {savedName: destination, journal})).destination, destination)
  assert.deepEqual(journal.at(-1), {
    phase: 'cold_xml_export_destination_verified',
    node: {document_id: 'cold-document', workflow_id: 'workflow', node_id: 'export'},
    destination, settings_applied: false,
  })
})

test('cold XML export rejects a sidecar in the parent directory even when output still matches', async t => {
  await assert.rejects(auditColdXmlExport(t, {savedName: directory + '/output/result.xml', sidecar: true}),
    /COLD_XML_EXPORT_DIRECTORY_DIFF/)
})
