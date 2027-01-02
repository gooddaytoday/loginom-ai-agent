import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { readFile } from 'node:fs/promises'
import { createActionRuntime } from '../../../packages/loginom-runtime/client/lib/executor.mjs'
import { createNodeProcedure } from '../../../packages/loginom-runtime/client/lib/node-procedure.mjs'
import { cancelledWizardReady, closePreparedWizard } from '../../../packages/loginom-runtime/client/lib/node-wizard-close.mjs'
import { boundWizardDeactivationConfirmation, openPreparedWizard } from '../../../packages/loginom-runtime/client/lib/node-wizard-open.mjs'
import { createStorageBinding, requireStorageDestination } from '../../../packages/loginom-runtime/client/lib/storage-policy.mjs'
import { prepareStorageFiles, storageFilesSession } from '../../../packages/loginom-runtime/client/lib/studio-ops/storage-files-session.mjs'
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

function exportSettingsFixture(owner, workflow, journal, {active = true, retainedPrompt = false, foreignPrompt, lostReply} = {}) {
  const origin = 'https://loginom.test'
  const build = '7.4.2'
  const path = workflow.navigation_path
  const tid = workflow.prefix + ';Graph;Export'
  const wizardTid = workflow.prefix + ';WizrdMCF'
  const pending = {tid: path.at(-1).tid + '>Export', label: 'Export'}
  const openedWizard = {status: 'observed', root_ref: 'ui-export-wizard', root_tid: wizardTid, stage: 'input_mapping',
    owner_context: {status: 'observed', node: pending, path: [...path, pending, {tid: pending.tid + '>Settings', label: 'Settings'}]}}
  const dialog = {ref: 'deactivation', title: 'Loginom ' + build,
    text: 'Loginom 7.4.2 Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел? Да Да, больше не спрашивать Нет'}
  const fixture = {gestures: [], prompt: false}
  const settings = {ref: 'ui-export-settings', tid: tid + ';Setting', allowed_actions: ['begin_wizard'],
    wizard_open: {node: {node_label: pending.label}, workflow_path: path}}
  const close = {ref: 'ui-close-export-wizard', tid: wizardTid + ';btnClose', allowed_actions: ['click']}
  const snapshot = ({portal = true, replaced = false} = {}) => {
    const {prompt} = fixture
    const currentDialog = replaced ? {...dialog, ref: 'foreign-deactivation'} : dialog
    const buttons = Object.entries({yes: 'Да', no: 'Да, больше не спрашивать', cancel: 'Нет'}).map(([id, label]) => ({
      ref: 'ui-answer-' + id, tid: 'msgbox;tlb;' + id, label, signature: {dialog_ref: currentDialog.ref}, allowed_actions: ['click'],
    }))
    return {
      origin, loginom_build: build, authenticated: true, workflow_ref: workflow,
      package_identity: {name: 'Package', path: directory + '/package.lgp'}, active_tab_ref: 'package-tab',
      dom_epoch: {document: 'browser', revision: fixture.gestures.length}, scan: {complete: true},
      prepared_node_context: {...owner, verified: true, surface: fixture.wizard ? 'wizard' : 'graph',
        tid: fixture.wizard ? wizardTid : tid, locked: false,
        ...(prompt ? {pending_wizard_node: pending} : {})},
      workflow_navigation: {status: 'observed', path, current_path: prompt ? [...path, pending] : path},
      wizard: fixture.wizard ? openedWizard : {status: 'absent'},
      wizard_pending_owner: prompt ? {status: 'observed', node: pending, path: [...path, pending]} : {status: 'unobserved'},
      ui: {
        truncated: {elements: false, dialogs: false, masks: false},
        dialogs: prompt ? [portal ? currentDialog : {...currentDialog, title: '', text: '[outside selected root]'}] : [],
        masks: prompt ? [{kind: 'modal_background', target_tid: workflow.prefix, dialog_ref: null}] : [],
        elements: prompt ? (portal ? buttons : []) : [fixture.wizard ? close : settings],
      },
    }
  }
  let action, originalQuestionObserved = false
  const channel = createNodeProcedure({
    operation: {id: 'xml-export-destination', action: {action_key: 'acceptance.cold_read', revision: '1'}, deadline: 100000},
    preparedNodeContext: {document_id: owner.document_id, workflow_ref: workflow, node: owner},
    targetOrigin: origin, targetBuild: build, now: () => 1,
    record: async entry => {
      journal.push(entry)
      if (entry.phase === 'node_step_prepared') action = entry.action
      return entry
    },
    wrapMutation: (code, ref) => ({code, ref}),
    execute: async request => {
      if (typeof request === 'string') {
        const replaced = foreignPrompt && originalQuestionObserved
        const portalRef = replaced ? 'foreign-deactivation' : dialog.ref
        const portal = request.includes('"root_ref":"' + portalRef + '"')
        if (portal && fixture.prompt) originalQuestionObserved = true
        return {status: 'SUCCEEDED', output: snapshot({portal, replaced})}
      }
      fixture.gestures.push(action)
      if (action.verb === 'begin_wizard') {
        fixture.prompt = active
        fixture.wizard = !active
      }
      else if (action.verb === 'click' && action.ref === close.ref) fixture.wizard = false
      else if (action.verb === 'click' && action.ref === 'ui-answer-cancel') {
        fixture.prompt = retainedPrompt
        if (lostReply) throw Error('Transport response lost')
      }
      else assert.fail('Unexpected export settings gesture')
      return {status: 'SUCCEEDED', action_key: 'ui.act', action_revision: '1', operation_id: request.ref.id,
        cleanup_complete: true, effect_possible: true, output: {...snapshot(), gesture_applied: true},
        trace: [{event: 'ui_gesture_applied', verb: action.verb}]}
    },
  })
  fixture.channel = {...channel, async revealGraphNode() {}}
  return fixture
}

async function auditColdXmlExport(t, { savedName, foreignOwner, sidecar, journal = [], exportSettings,
  privateFileOverrides = {}, releaseFails = false, wrongOrigin = false, openCalls = [],
  inputPath = directory + '/source.csv', inputBody = 'id\n1\n', extraDestination, expectedShaOverride, expectedBytesOverride } = {}) {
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
  const destination = extraDestination ?? directory + '/output/result.xml'
  const xsdPath = directory + '/schema.xsd'
  const workflow = {workflow_id: 'workflow', prefix: 'MF;TF-1',
    tab_tid: 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1', navigation_path: [{tid: 'scenario', label: 'Scenario'}]}
  const owner = {document_id: 'cold-document', workflow_id: workflow.workflow_id, node_id: 'export'}
  const active = exportSettings?.(owner, workflow, journal)
  const input = {...owner, node_id: 'csv'}
  const link = {link_id: 'schema-link', target_node_id: owner.node_id, target_port: 3}
  const files = new Map([
    [destination, '<rows><row/></rows>'],
    [inputPath, inputBody],
    [xsdPath, '<schema/>'],
  ].map(([path, body]) => {
    const localPath = join(tmp, path.split('/').at(-1))
    writeFileSync(localPath, body)
    return [path, {body, localPath, bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex')}]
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
        if (/\.(xml|xsd)$/i.test(request.path)) {
          throw Error('Server source must be CSV/TSV/TXT/XLSX/LGD')
        }
        return receipt({source: {path: request.path, bytes: files.get(request.path).bytes, server_source_ref: request.path}})
      }
      assert.equal(tool, 'dock_storage_download_start')
      if (/\.(xml|xsd)$/i.test(request.server_source_ref)) {
        throw Error('LOGINOM_DOWNLOAD_FORMAT_UNSUPPORTED')
      }
      return receipt({coverage: 'downloaded_copy', path: files.get(request.server_source_ref).localPath})
    },
    async cleanupServerCache() { return {cleanup_complete: true} },
  }
  const modules = {
    'executor': {createActionRuntime: () => runtime},
    'storage-policy': {createStorageBinding, requireStorageDestination},
    'storage-files-session': {prepareStorageFiles, storageFilesSession},
    'connection-xsd-scenario': {connectionXsdScenarioOp: 'scenario'},
    'connection-xsd-wizard': {connectionXsdWizardOp: 'wizard'},
    'node-wizard-open': {boundWizardDeactivationConfirmation,
      openPreparedWizard: channel => channel.open ? channel.open() : openPreparedWizard(channel)},
    'node-wizard-close': {cancelledWizardReady,
      closePreparedWizard: channel => channel.close ? channel.close() : closePreparedWizard(channel)},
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
  const nativeSession = {}
  const localSession = {}
  const remoteSession = {}
  const activeTab = {Controller: {Node: {data: {node: {}}}}}
  const conn = {
    Connected: true,
    UserName: 'worker',
    Session: nativeSession,
    FSession: localSession,
    FRemoteSession: remoteSession,
  }
  const statCounts = new Map()
  nativeSession.get_FileStorage = async () => ({
    async FileExists(path) {
      const ov = privateFileOverrides[path]
      if (ov?.exists === false) return false
      return files.has(path)
    },
    async GetFileInfo(path) {
      const ov = privateFileOverrides[path]
      const f = files.get(path)
      if (!f) return null
      const count = statCounts.get(path) ?? 0
      statCounts.set(path, count + 1)
      return {Size: ov?.size ?? f.bytes, Time: new Date(ov?.mtimeChanges && count > 0 ? 2000 : 1000)}
    },
    async OpenFile(path) {
      openCalls.push(path)
      const ov = privateFileOverrides[path]
      const f = files.get(path)
      const raw = Buffer.from(ov?.body ?? f.body, 'utf8')
      let cursor = 0
      return {
        async ReadBuffer(buf) {
          const slice = raw.subarray(cursor, cursor + buf.length)
          buf.set(slice)
          cursor += slice.length
          return slice.length
        },
      }
    },
  })
  const main = {
    FReconnecting: false,
    FMapTree: {FServerConnection: conn},
    Items: {Workspace: {getActiveTab: () => activeTab}},
  }
  const prepDoc = {querySelectorAll: selector => elements[JSON.parse(selector.slice(10, -1))] ?? []}
  const prep = {
    id: owner.document_id,
    document: prepDoc,
    receipts: new Map([['cold-open', {
      phase: 'verified',
      stepSession: {account: 'worker', connection: conn, nativeSession, local: localSession, remote: remoteSession},
    }]]),
  }
  const browser = {
    location: {origin: wrongOrigin ? 'https://evil.test' : 'https://loginom.test', pathname: '/app'},
    document: prepDoc,
    bg: {
      app: {Version: '7.4.2', Application: {FInstance: {FMainForm: main}}},
      TBGFileOpenMode: {fomRead: 0},
      TBGShareFileMode: {sfmShareDenyWrite: 1},
    },
    __loginomDockPreparationV1: prep,
    ReleaseObject: async () => releaseFails ? false : true,
    crypto: globalThis.crypto,
    Uint8Array,
    Array,
    Number,
    Error,
    Date,
    Ext: {getCmp: id => id === field.id ? {el: {dom: field}, getValue: () => savedName} : undefined},
    page: {
      owner: () => ({...(active?.wizard ? owner : activeWizard), ...(foreignOwner ? {node_id: 'other-export'} : {}),
        verified: true, surface: 'wizard', tid: rootTid}),
      evaluate: (fn, arg) => fn(arg),
    },
  }
  try {
    return await audit({
      expected: {xml_export: {owner, source_node_id: input.node_id, destination,
        effects: {kind: 'create_xml'}, actual_bytes: {bytes: expectedBytesOverride ?? bytes, sha256: expectedShaOverride ?? sha256},
        input: {destination: inputPath, ...files.get(inputPath)},
        xsd: {link, connection_id: 'connection', file: {destination: xsdPath, ...files.get(xsdPath)}}}},
      graph: {nodes: [{type: 'exports.xml', ref: owner}, {type: 'imports.text', ref: input}],
        links: [{source: input.node_id, target: owner.node_id, input: 0, output: 0}]},
      load: async file => modules[file.split('/').at(-1).replace('.mjs', '')] ?? assert.fail(file),
      prepared: {status: 'READY', document_id: owner.document_id, loginom_account: 'worker',
        target: {loginom_build: '7.4.2'}, workflow_ref: workflow},
      execute: code => runInNewContext('(' + code + ')(page)', browser),
      origin: 'https://loginom.test', session: 'cold',
      config: {loginom_url: 'https://loginom.test/app', workflow_profile: {package_directory: directory}}, args: {output: tmp},
      record: async entry => journal.push(entry),
      adapter: {async activateWorkflow() { return {...receipt({}), verified: true} }},
      channelFor: node => node === owner && active ? active.channel : ({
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
    assert.ok(!activeWizard && !active?.wizard, 'every opened settings draft must be cancelled')
  }
}

test('cold XML export rejects a changed saved destination before opening the export file', async t => {
  const openCalls = []
  await assert.rejects(auditColdXmlExport(t, {savedName: directory + '/output/other.xml', openCalls}),
    /COLD_XML_EXPORT_DESTINATION_CHANGED/)
  assert.deepEqual(openCalls, [])
})

test('cold XML export rejects missing native destination readback before opening the export file', async t => {
  const journal = []
  const openCalls = []
  await assert.rejects(auditColdXmlExport(t, {journal, openCalls}), /COLD_XML_EXPORT_DESTINATION_UNOBSERVED/)
  assert.deepEqual(openCalls, [])
  assert.ok(journal.every(entry => entry.phase !== 'cold_xml_export_verified'))
  assert.ok(journal.every(entry => entry.phase !== 'cold_xml_export_destination_verified'))
})

test('cold XML export rejects the correct path read from a different saved node', async t => {
  await assert.rejects(auditColdXmlExport(t, {savedName: directory + '/output/result.xml', foreignOwner: true}),
    /COLD_XML_EXPORT_DESTINATION_OWNER/)
})

test('cold XML export accepts the exact native destination on the reopened export node', async t => {
  const destination = directory + '/output/result.xml'
  const journal = []
  let fixture
  const result = await auditColdXmlExport(t, {savedName: destination, journal, exportSettings: (owner, workflow, entries) =>
    fixture = exportSettingsFixture(owner, workflow, entries, {active: false})})
  assert.equal(result.destination, destination)
  assert.deepEqual(fixture.gestures.map(g => g.verb), ['begin_wizard', 'click'])
  const destIdx = journal.findIndex(entry => entry.phase === 'cold_xml_export_destination_verified')
  const fileIdx = journal.findIndex(entry => entry.phase === 'cold_xml_export_verified')
  assert.ok(destIdx >= 0 && fileIdx > destIdx, 'saved destination must be verified before reading export bytes')
  assert.deepEqual(journal[destIdx], {
    phase: 'cold_xml_export_destination_verified',
    node: {document_id: 'cold-document', workflow_id: 'workflow', node_id: 'export'},
    destination, settings_applied: false,
  })
})

test('cold XML export rejects a sidecar in the parent directory even when output still matches', async t => {
  await assert.rejects(auditColdXmlExport(t, {savedName: directory + '/output/result.xml', sidecar: true}),
    /COLD_XML_EXPORT_DIRECTORY_DIFF/)
})

test('cold XML destination refuses deactivation and leaves the active export on its graph', async t => {
  const journal = []
  let fixture
  await assert.rejects(auditColdXmlExport(t, {journal, exportSettings: (...args) => fixture = exportSettingsFixture(...args)}),
    /COLD_XML_EXPORT_DESTINATION_DEACTIVATION_REQUIRED/)
  assert.equal(fixture.prompt, false, 'the negative answer must dismiss the deactivation question')
  assert.deepEqual(fixture.gestures, [
    {verb: 'begin_wizard', ref: 'ui-export-settings'},
    {verb: 'click', ref: 'ui-answer-cancel'},
  ])
  assert.ok(journal.every(entry => entry.phase !== 'cold_xml_export_destination_verified'))
  assert.equal(journal.find(entry => entry.phase === 'cold_xml_export_deactivation_cancel')?.verified, true)
})

test('cold XML destination keeps the refusal and leaves cancellation unverified when No does not dismiss the question', async t => {
  const journal = []
  let fixture
  await assert.rejects(auditColdXmlExport(t, {journal, exportSettings: (owner, workflow, entries) =>
    fixture = exportSettingsFixture(owner, workflow, entries, {retainedPrompt: true})}),
    /COLD_XML_EXPORT_DESTINATION_DEACTIVATION_REQUIRED/)
  assert.equal(fixture.prompt, true)
  assert.deepEqual(fixture.gestures.map(g => g.ref), ['ui-export-settings', 'ui-answer-cancel'])
  assert.equal(journal.find(entry => entry.phase === 'cold_xml_export_deactivation_cancel')?.verified, false)
  assert.ok(journal.every(entry => entry.phase !== 'cold_xml_export_destination_verified'))
})

test('cold XML destination leaves a replacement deactivation question with identical wording untouched', async t => {
  const journal = []
  let fixture
  await assert.rejects(auditColdXmlExport(t, {journal, exportSettings: (owner, workflow, entries) =>
    fixture = exportSettingsFixture(owner, workflow, entries, {foreignPrompt: true})}),
    /COLD_XML_EXPORT_DESTINATION_DEACTIVATION_REQUIRED/)
  assert.equal(fixture.prompt, true)
  assert.deepEqual(fixture.gestures.map(g => g.ref), ['ui-export-settings'])
  assert.equal(journal.find(entry => entry.phase === 'cold_xml_export_deactivation_cancel')?.verified, false)
  assert.ok(journal.every(entry => entry.phase !== 'cold_xml_export_destination_verified'))
})

test('cold XML destination does not replay No or certify cancellation after a lost reply', async t => {
  const journal = []
  let fixture
  await assert.rejects(auditColdXmlExport(t, {journal, exportSettings: (owner, workflow, entries) =>
    fixture = exportSettingsFixture(owner, workflow, entries, {lostReply: true})}),
    /COLD_XML_EXPORT_DESTINATION_DEACTIVATION_REQUIRED/)
  assert.deepEqual(fixture.gestures.map(g => g.ref), ['ui-export-settings', 'ui-answer-cancel'])
  assert.equal(journal.find(entry => entry.phase === 'cold_xml_export_deactivation_cancel')?.verified, false)
  assert.ok(journal.every(entry => entry.phase !== 'cold_xml_export_destination_verified'))
})

test('cold XML private read verifies XML input and XSD bytes without public download', async t => {
  const destination = directory + '/output/result.xml'
  const journal = []
  const result = await auditColdXmlExport(t, {
    savedName: destination,
    inputPath: directory + '/input.xml',
    inputBody: '<orders><id>1</id></orders>',
    journal,
    exportSettings: (owner, workflow, entries) => exportSettingsFixture(owner, workflow, entries, {active: false}),
  })
  assert.equal(result.destination, destination)
  const verified = journal.filter(e => e.phase === 'cold_xml_source_verified' || e.phase === 'cold_xml_export_verified')
  assert.equal(verified.length, 3)
  assert.ok(verified.every(e => e.transport === 'private_storage_binding_hash'))
})

test('cold XML private read fails closed on tampered bytes, mtime change, missing file, release failure and wrong origin', async t => {
  const destination = directory + '/output/result.xml'
  const xsdPath = directory + '/schema.xsd'
  await assert.rejects(
    auditColdXmlExport(t, {savedName: destination, privateFileOverrides: {[xsdPath]: {body: '<tamper/>'}}}),
    /COLD_XML_SOURCE_BYTES_CHANGED/,
  )
  await assert.rejects(
    auditColdXmlExport(t, {savedName: destination, privateFileOverrides: {[xsdPath]: {mtimeChanges: true}}}),
    /COLD_XML_SOURCE_BYTES_CHANGED/,
  )
  await assert.rejects(
    auditColdXmlExport(t, {savedName: destination, privateFileOverrides: {[xsdPath]: {exists: false}}}),
    /COLD_XML_FILE_UNLOCATED/,
  )
  await assert.rejects(
    auditColdXmlExport(t, {savedName: destination, releaseFails: true}),
    /COLD_XML_DOWNLOAD_CLEANUP/,
  )
  await assert.rejects(
    auditColdXmlExport(t, {savedName: destination, wrongOrigin: true}),
    /COLD_XML_SESSION_CHANGED/,
  )
})

test('cold XML private read rejects a path outside storageBinding.directories', async t => {
  await assert.rejects(
    auditColdXmlExport(t, {savedName: '/other/output/result.xml', extraDestination: '/other/output/result.xml'}),
    /Destination is outside the selected Loginom directory/,
  )
})
