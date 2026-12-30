import {isDeepStrictEqual} from 'node:util';
import {USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';
import {makeAccessCode} from './access-manage.mjs';
import {STUDIO_ID_SCHEMA, prepareStudioScenario, studioObjectSchema} from './shared-browser.mjs';
import {localLocaleCheckInStudio} from './local-locale-check-browser.mjs';

const id = STUDIO_ID_SCHEMA;
const text = {type: 'string', maxLength: 4096};
const bool = {type: 'boolean'};
const nullableText = {oneOf: [text, {const: null}]};
const commands = {enum: ['read', 'catalog', 'probe']};
const catalogItem = studioObjectSchema({key: text, label: text});
const offset = {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER};
const catalogPage = studioObjectSchema({
  offset, total: {...offset, minimum: 1}, next_offset: {oneOf: [offset, {const: null}]},
});
const actionKey = 'package.locale.check';
const cell = studioObjectSchema({unset_style: bool, deferred: bool, current_locale_hint: nullableText});
const selection = studioObjectSchema({key: nullableText, label: text, disabled: bool, read_only: bool});
const messages = {
  ACCESS_LOCAL_LIST_UNAVAILABLE: 'The prepared package list is unavailable. Reopen the package and prepare its scenario.',
  ACCESS_LOCAL_LIST_UNVERIFIED: 'No unique open Packages tab matches the prepared package list. Verify the Packages tab and prepare the intended scenario again.',
  ACCESS_LOCAL_TAB_RESTORE_UNCONFIRMED: 'Studio did not return to the prepared scenario. Check the open Properties form and return to the scenario manually.',
  ACCESS_LOCAL_LIST_INCOMPLETE: 'The open package list could not be read completely. Wait for Packages to finish loading and retry.',
  ACCESS_LOCAL_TARGET_MISSING: 'The exact package selector is absent from Packages. Check the name or path and open the intended package.',
  ACCESS_LOCAL_TARGET_AMBIGUOUS: 'The selector matches several open packages. Use the exact path of the intended package.',
  ACCESS_LOCAL_TARGET_FOREIGN: 'The selected package does not match the prepared session. Prepare the intended package before retrying.',
  ACCESS_LOCAL_ROW_UNVERIFIED: 'The package row could not be selected and verified. Show the intended row in Packages and retry.',
  ACCESS_LOCAL_PROPERTIES_UNAVAILABLE: 'Properties could not be opened for the selected package. Check that the selected row enables Properties.',
  ACCESS_LOCAL_FORM_UNVERIFIED: 'Package Properties did not identify the intended package. Inspect the active Studio view.',
  ACCESS_LOCAL_CANCEL_UNCONFIRMED: 'Cancel of the owned Properties form could not be confirmed. Inspect this operation and its form.',
  ACCESS_LOCAL_FIELD_UNAVAILABLE: 'The locale field could not be read. Check the selected package in Studio 7.4.2.',
  ACCESS_LOCAL_PICKER_UNAVAILABLE: 'The locale list did not open. Check that the selected package allows opening the locale picker.',
  ACCESS_LOCAL_CATALOG_INCOMPLETE: 'The native locale catalog is loading, filtered, or incomplete. Let it load and retry with a fresh Properties form.',
  ACCESS_LOCAL_CATALOG_OFFSET: 'The requested offset is outside the complete catalog. Start at offset 0 and use each returned catalog_page.next_offset.',
  ACCESS_LOCAL_CATALOG_ENTRY_TOO_LARGE: 'The next catalog entry does not fit in a Dock reply. Read its exact key and label in the native Studio locale picker.',
  ACCESS_LOCAL_CELL_UNAVAILABLE: 'The locale cell is unavailable. Show the Locale column in Packages and retry.',
  ACCESS_LOCAL_PROBE_READ_ONLY: 'Studio has disabled editing for this locale. Use read or prepare a writable copy for a probe.',
  ACCESS_LOCAL_CHOICE_MISSING: 'The exact locale key is absent from the complete catalog. Use catalog to get the supported keys.',
  ACCESS_LOCAL_CHOICE_UNVERIFIED: 'Studio did not confirm the requested locale selection. Check the choice in the native list.',
  ACCESS_LOCAL_LABEL_KNOWN: 'The label belongs to the native catalog. Use locale_key for a known choice.',
  ACCESS_LOCAL_INPUT_UNVERIFIED: 'The unknown label could not be entered into the active Studio field. Check that the input is editable.',
  ACCESS_LOCAL_REVERT_UNVERIFIED: 'Studio did not restore the previous key and label after blur. Inspect the result of cancellation.',
  ACCESS_LOCAL_READBACK_CHANGED: 'After Cancel, the selected locale or its cell markers differ from the original. Inspect the package in Studio.',
  ACCESS_WORKSPACE_BUSY: 'The prepared scenario has a blocking Studio view or dialog. Return to the scenario and retry.',
  ACCESS_WORKSPACE_CHANGED: 'The active tab, route, or Studio session changed. Check for an open Properties form and prepare the intended scenario again.',
};

export const localLocaleCheckOp = {
  mutates_package: false,
  tool: {
    name: 'dock_local_locale_check',
    description: 'Read the selected locale, page through the native catalog, or try a selection for one open prepared package and cancel Properties. See references/studio/local-locale-check.md.',
    inputSchema: studioObjectSchema({
      operation_id: {...id, description: 'Unique Dock operation ID. Reuse for inspection of this request.'},
      document_id: {...id, description: 'Document ID from Dock preparation.'},
      workflow_id: {...id, description: 'Scenario workflow ID from Dock preparation.'},
      action: {...commands, description: 'Use read for the selected locale, catalog for a page of native choices, or probe to try a locale and verify cancellation.'},
      catalog_offset: {...offset, description: 'Catalog only. Omit or send 0 for the first page. Continue with catalog_page.next_offset and a new operation_id until next_offset is null.'},
      package_name: {...text, minLength: 1, description: 'Exact open package name. Omit when using package_path.'},
      package_path: {...text, minLength: 1, description: 'Exact open package path. Omit when using package_name.'},
      locale_key: {...text, description: 'Exact native locale key for probe. The empty string is the Unspecified choice. Omit for an unknown_label probe.'},
      unknown_label: {type: 'string', maxLength: 240, pattern: '\\S',
        description: 'Nonblank label absent from the native catalog. Probe types it into Studio and checks reversion on blur. Omit when using locale_key.'},
    }, ['operation_id', 'document_id', 'workflow_id', 'action']),
    annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
  },
  action: {
    action_key: actionKey, capability: actionKey, revision: '1', timeout_ms: 30_000,
    output_schema: studioObjectSchema({
      document_id: id, workflow_id: id, action: commands,
      properties_available: studioObjectSchema({before_selection: bool, after_selection: {const: true}}),
      selection, cell, catalog: {type: 'array', minItems: 1, items: catalogItem}, catalog_page: catalogPage,
      probe: studioObjectSchema({outcome: {enum: ['selected', 'unknown_label_reverted']}, key: nullableText, label: text}),
      after_cancel: studioObjectSchema({selection, cell}),
      applied: {const: false}, package_saved: {const: false},
    }, ['document_id', 'workflow_id', 'action', 'properties_available', 'selection', 'cell', 'applied', 'package_saved']),
  },
  enabled: ({userProfile}) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    if ((request.package_name === undefined) === (request.package_path === undefined))
      throw Error('Provide exactly one of package_name or package_path for the prepared package');
    const probeArgs = [request.locale_key, request.unknown_label].filter(arg => arg !== undefined).length;
    if (probeArgs !== (request.action === 'probe' ? 1 : 0))
      throw Error('Provide exactly one of locale_key or unknown_label for probe. Omit both for read or catalog.');
    if (request.catalog_offset !== undefined && request.action !== 'catalog')
      throw Error('Use catalog_offset only with action catalog. Omit it for read or probe.');
    const extraTask = {writable: false, actionKey};
    // Leave room for receipt metadata, page fields and the MCP envelope.
    if (request.action === 'catalog') extraTask.catalogWireBudget = USER_PREVIEW_WIRE_BUDGET - 4000;
    return prepareStudioScenario(request, context, {writable: false, extraTask});
  },
  browserCode: task => makeAccessCode(task, localLocaleCheckInStudio),
  verifyCode: task => makeAccessCode(task, localLocaleCheckInStudio, true),
  finalize(_operation, outcome) {
    if (!outcome.error) return outcome;
    const message = messages[outcome.error.code] ?? localLocaleCheckOp.inspectInstruction;
    return {...outcome, error: {...outcome.error, message}};
  },
  validateReceipt({parameters}, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const out = outcome.output;
    const isCatalog = parameters.action === 'catalog';
    if (outcome.effect_possible || out.action !== parameters.action
      || isCatalog !== Array.isArray(out.catalog) || isCatalog !== Boolean(out.catalog_page)
      || out.document_id !== parameters.document_id || out.workflow_id !== parameters.workflow_id)
      throw Error('Locale check receipt differs from the admitted request');
    if (isCatalog) {
      const {offset, total, next_offset} = out.catalog_page;
      const end = offset + out.catalog.length;
      if (offset !== (parameters.catalog_offset ?? 0) || end > total
        || next_offset !== (end < total ? end : null))
        throw Error('Locale catalog receipt does not prove the requested page');
    }
    if (parameters.action === 'probe') {
      const expected = parameters.locale_key === undefined
        ? out.probe?.outcome === 'unknown_label_reverted' && out.probe.key === out.selection.key && out.probe.label === out.selection.label
        : out.probe?.outcome === 'selected' && out.probe.key === parameters.locale_key;
      if (!expected || !isDeepStrictEqual(out.after_cancel, {selection: out.selection, cell: out.cell}))
        throw Error('Locale probe receipt does not prove selection and cancellation');
    } else if (out.probe || out.after_cancel) {
      throw Error('Locale read unexpectedly returned a probe');
    }
  },
  uncertainCode: 'LOCAL_LOCALE_CHECK_UNCONFIRMED',
  inspectInstruction: 'Inspect the original Dock locale check and the prepared Studio view before retrying.',
};
