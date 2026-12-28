import {requireStorageDestination, storagePath} from '../storage-policy.mjs';
import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario, makeStudioBrowserCode,
  makeStudioVerifyCode, makeStudioReceipt,
} from './shared-browser.mjs';
import {mainMenuPackage} from './main-menu-package.mjs';
import {mainMenuFind} from './main-menu-find.mjs';
import {mainMenuTree} from './main-menu-tree.mjs';
import {mainMenuAddress} from './main-menu-address.mjs';
import {mainMenuToolbar} from './main-menu-toolbar.mjs';
import {mainMenuSurface, runMainMenu} from './main-menu-browser.mjs';

const text = {type: 'string', maxLength: 2048};
const bool = {type: 'boolean'};
const integer = {type: 'integer', minimum: 0};
const choice = values => ({enum: values});
const path = {type: 'array', minItems: 1, maxItems: 32, items: {...text, minLength: 1, maxLength: 256}};
const control = studioObjectSchema({
  name: text, visible: bool, enabled: bool, pressed: bool, label: text, tooltip: {type: ['string', 'null']},
});
const tabTid = {...text, pattern: '^MF;cntMain;cntWorkspace;Workspace;t\\.br;tb(-[0-9]+)?$'};
const panels = ['app', 'packages', 'navigator'];
const findOptions = {
  node_type: choice(['all', 'scenario', 'derived', 'connection']),
  criterion: choice(['label', 'name', 'guid']),
};
const searchOptions = {...findOptions, query: {...text, minLength: 1, maxLength: 256}, from_selection: bool};
const packagePath = {...text, minLength: 1};
const cancelClose = {package_path: packagePath, close_mode: {const: 'cancel'}};
const releasePackage = {package_path: packagePath, close_mode: choice(['clean', 'discard'])};
const menuCommands = {
  inspect: {},
  toolbar_width: {expanded: bool},
  toolbar_resize: {width_px: {...integer, minimum: 70, maximum: 500}},
  panel: {panel: choice(panels), open: bool},
  processes: {open: bool},
  section: {target: choice(['home', 'web_services', 'scheduler', 'files', 'admin', 'about'])},
  close_about: {},
  external: {external_page: choice(['help', 'forum'])},
  history: {direction: choice(['up', 'back', 'forward']), path},
  breadcrumb: {path},
  breadcrumb_child: {path, child: choice(['Сценарий', 'Подключения', 'Компоненты'])},
  backspace_outside: {},
  address_edit: {mode: choice(['read', 'cancel'])},
  address_cancel: {address: text, cancel_with: choice(['escape', 'cursor'])},
  address_backspace: {address: text},
  address_apply: {address: text, path},
  address_reject: {address: text},
  address_empty: {},
  tree_inspect: {},
  tree_expand: {path, expanded: bool},
  tree_context: {path},
  tree_find: {path, destination: path, ...searchOptions},
  tree_find_miss: {path, ...searchOptions},
  tree_find_backspace: {path, query: searchOptions.query},
  tree_find_reset: {path, ...findOptions},
  tree_find_cancel: {path},
  tree_route: {path, destination: path, route: choice(['show', 'configure', 'views'])},
  tree_expand_to: {path, destination: path, expanded: bool},
  tree_ports: {path, open: bool, destination: path},
  tree_form_cancel: {path, form: choice([
    'link', 'publish', 'visibility', 'package_job', 'node_job', 'package_properties', 'module_properties',
  ])},
  package_close: cancelClose,
  tree_close: {path, ...cancelClose},
  packages_close_all_cancel: {package_paths: {type: 'array', minItems: 2, maxItems: 2, uniqueItems: true, items: packagePath}},
  package_dialog_cancel: {dialog: choice(['create', 'open', 'save_as', 'address_save_as'])},
};
const lifecycleCommands = {
  lock: {confirm_lock: {const: true}},
  create_draft_control: {confirm_create_draft: {const: true}},
  package_close: releasePackage,
  tree_close: {path, ...releasePackage},
};
const identity = {operation_id: STUDIO_ID_SCHEMA, document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, tab_tid: tabTid};
const args = [makeStudioReceipt, mainMenuSurface, mainMenuToolbar, mainMenuAddress, mainMenuTree, mainMenuFind, mainMenuPackage];

function createMainMenuOperation({key, name, description, fields, enabled, destructiveHint}) {
  const commands = Object.keys(fields);
  return {
    mutates_package: false,
    enabled,
    connectionGuard: 'in-receipt',
    tool: {
      name,
      description,
      inputSchema: studioObjectSchema({
        ...identity, command: choice(commands), ...Object.assign({}, ...Object.values(fields)),
      }, [...Object.keys(identity), 'command']),
      annotations: {readOnlyHint: false, destructiveHint, idempotentHint: false, openWorldHint: false},
    },
    action: {
      action_key: key, revision: '1', capability: key, timeout_ms: 15_000,
      output_schema: studioObjectSchema({
        command: choice(commands), document_id: STUDIO_ID_SCHEMA, tab_tid: tabTid,
        package_saved: {const: false}, toolbar_width: integer, splitter_width: integer,
        toolbar_preference: choice(['compact', 'expanded', 'unset', 'invalid']),
        stored_toolbar_width: {type: ['integer', 'null']},
        toolbar: {type: 'array', items: control}, panel: choice([...panels, null]),
        menu: {type: 'array', items: control}, breadcrumbs: {type: 'array', items: text},
        draft_created: {const: true},
        close_result: choice(['closed', 'cancelled', 'discarded']),
        close_all_cancelled: {const: true},
        popup_opened: {const: true}, locked: {const: true}, console_open: bool, dialog_cancelled: menuCommands.package_dialog_cancel.dialog,
        edition: text, version: text, locale: studioObjectSchema({code: text, label: text}), object_guid: text, editor_path: text, editor_open: bool,
        address_result: choice(['applied', 'rejected', 'empty', 'cancelled', 'backspace_verified']),
        backspace_unchanged: {const: true},
        search_result: choice(['found', 'miss', 'cancelled', 'criterion_reset', 'backspace_verified']),
        criterion_after_reset: findOptions.criterion, criterion_after_choice: findOptions.criterion,
        scheduler_denied: bool, scheduler_result: choice(['save_required', 'editor_not_observed']),
        publish_result: {const: 'save_required'},
        expanded: bool, selection: path, ports: bool, form_cancelled: menuCommands.tree_form_cancel.form,
        tree_rows: {type: 'array', items: studioObjectSchema({path, expanded: bool, leaf: bool})},
        context_menu: {type: 'array', items: studioObjectSchema({name: text, label: text, enabled: bool, checked: bool})},
        history: {type: 'array', items: control}, save_control: control, share_control: control,
      }, ['command', 'document_id', 'tab_tid', 'package_saved', 'toolbar_width', 'splitter_width',
        'toolbar', 'panel', 'menu', 'breadcrumbs', 'console_open', 'history', 'save_control', 'share_control']),
    },
    prepare(request, context) {
      const expected = Object.hasOwn(fields, request.command) ? Object.keys(fields[request.command]) : null;
      const common = [...Object.keys(identity), 'command'];
      if (!expected || expected.some(name => !Object.hasOwn(request, name))
        || Object.keys(request).some(name => !common.includes(name) && !expected.includes(name))) {
        throw Error('Provide exactly the fields required by the main menu command');
      }
      if (request.command === 'lock' && context.studioWorkspace.metadata.browserWindowMode !== 'maximized') {
        throw Error('Lock requires an interactive Studio window');
      }
      if ([...(request.path ?? []), ...(request.destination ?? [])].some(segment => /[>\x00-\x1f\x7f]/.test(segment))
        || request.address !== undefined
          && (!request.address.startsWith('\\') || /[\x00-\x1f\x7f]/.test(request.address))) {
        throw Error('Provide an exact Studio breadcrumb path or an address beginning with a backslash');
      }
      if (request.query !== undefined && (!request.query.trim() || /[\x00-\x1f\x7f]/.test(request.query)
        || request.criterion === 'guid'
          && !/^(?:\{[0-9a-f-]{36}\}|[0-9a-f-]{36})$/i.test(request.query))) {
        throw Error('Provide a nonempty exact Studio search value or a GUID');
      }
      const closesPackage = ['package_close', 'tree_close', 'packages_close_all_cancel'].includes(request.command);
      const prepared = prepareStudioScenario(request, context, {writable: closesPackage, extraTask: {actionKey: key}});
      if (closesPackage) {
        const paths = request.package_paths ?? [request.package_path];
        paths.forEach(storagePath);
        if (new Set(paths).size !== paths.length) throw Error('Provide two distinct package paths');
        const binding = context.getStorageBinding?.();
        if (context.studioWorkspace.requireStorageBinding || binding) {
          const {checkpoint} = prepared;
          if (!binding?.directories || binding.document_id !== checkpoint.documentId || binding.session_id !== checkpoint.sessionId
            || binding.loginom_account !== checkpoint.account || binding.loginom_build !== checkpoint.build
            || binding.origin !== checkpoint.origin) {
            throw Error('A matching selected Loginom package directory is required');
          }
          for (const path of paths) requireStorageDestination(path, binding.directories, 'packages');
        }
      }
      return prepared;
    },
    browserCode: task => makeStudioBrowserCode(runMainMenu, task, ...args),
    verifyCode: task => makeStudioVerifyCode(runMainMenu, task, ...args),
    validateReceipt({parameters, checkpoint}, result) {
      if (result.status !== 'SUCCEEDED') return;
      const output = result.output;
      const q = parameters;
      const sameTab = !['section', 'close_about', 'history', 'breadcrumb', 'breadcrumb_child',
        'address_apply', 'tree_route', 'create_draft_control'].includes(q.command)
        && (!['package_close', 'tree_close'].includes(q.command) || q.close_mode === 'cancel');
      const proofs = {
        inspect: {toolbar_preference: output.toolbar_preference},
        toolbar_resize: {toolbar_width: q.width_px, console_open: false},
        external: {popup_opened: true},
        lock: {locked: true},
        processes: {console_open: q.open},
        panel: q.open ? {panel: q.panel} : {},
        history: {breadcrumbs: q.path},
        breadcrumb: {breadcrumbs: q.path},
        breadcrumb_child: {breadcrumbs: q.path ? [...q.path, q.child] : null},
        backspace_outside: {backspace_unchanged: true},
        address_edit: {editor_open: false, address_result: 'cancelled'},
        address_cancel: {editor_open: false, address_result: 'cancelled'},
        address_backspace: {editor_open: false, address_result: 'backspace_verified'},
        address_apply: {editor_open: false, address_result: 'applied', breadcrumbs: q.path},
        address_reject: {editor_open: true, address_result: 'rejected'},
        address_empty: {editor_open: false, address_result: 'empty', breadcrumbs: ['']},
        tree_expand: {expanded: q.expanded},
        tree_expand_to: {expanded: q.expanded},
        tree_route: {selection: q.path, breadcrumbs: q.destination},
        tree_ports: {ports: q.open},
        tree_find: {selection: q.destination, search_result: 'found'},
        tree_find_miss: {search_result: 'miss'},
        tree_find_backspace: {search_result: 'backspace_verified'},
        tree_find_cancel: {search_result: 'cancelled'},
        tree_find_reset: {search_result: 'criterion_reset', criterion_after_reset: 'label',
          criterion_after_choice: q.criterion},
        tree_context: {selection: q.path},
        create_draft_control: {draft_created: true},
        package_dialog_cancel: {dialog_cancelled: q.dialog},
        package_close: {close_result: {clean: 'closed', cancel: 'cancelled', discard: 'discarded'}[q.close_mode]},
        tree_close: {close_result: {clean: 'closed', cancel: 'cancelled', discard: 'discarded'}[q.close_mode]},
        packages_close_all_cancel: {close_all_cancelled: true},
      };
      if (output.command !== q.command || output.document_id !== checkpoint.documentId
        || sameTab && output.tab_tid !== q.tab_tid || output.package_saved !== false || !result.cleanup_complete
        || q.command === 'panel' && !q.open && output.panel === q.panel
        || q.command === 'section' && q.target === 'about' && (!output.edition || !output.version)
        || q.form === 'package_properties' && (!output.locale?.code || !output.locale.label)
        || q.command === 'tree_context' && !Array.isArray(output.context_menu)
        || q.command === 'tree_inspect' && !Array.isArray(output.tree_rows)
        || q.command === 'tree_form_cancel' && output.form_cancelled !== q.form
          && !(q.form === 'publish' && output.publish_result === 'save_required')
          && !(['package_job', 'node_job'].includes(q.form)
            && (output.scheduler_denied === true || output.scheduler_result))
        || Object.entries(proofs[q.command] ?? {}).some(([field, value]) => value === undefined
          || JSON.stringify(output[field]) !== JSON.stringify(value))) {
        throw Error('Main menu receipt differs from the admitted request');
      }
    },
    redactForLog(record) {
      if (record.parameters) return {...record, parameters: {command: record.parameters.command}, checkpoint: null};
      if (record.output) return {...record, output: {command: record.output.command, package_saved: false}};
      return record;
    },
    uncertainCode: 'MAIN_MENU_UNCONFIRMED',
    inspectInstruction: 'Inspect the original operation and active Studio surface before trying another gesture.',
  };
}

export const mainMenuOp = createMainMenuOperation({
  key: 'main_menu',
  name: 'dock_main_menu',
  description: 'Use Studio 7.4.2 toolbar, sections, Navigator, address and cancellable dialogs. See references/studio/main-menu.md.',
  fields: menuCommands,
  enabled: ({userProfile}) => userProfile,
  destructiveHint: false,
});

export const mainMenuLifecycleOp = createMainMenuOperation({
  key: 'main_menu.lifecycle',
  name: 'dock_main_menu_lifecycle',
  description: 'Explicitly lock Studio, create a draft with Ctrl from Home, or close the exact owned package as clean or with discard. Use only on request in an interactive session without automatic package shutdown. See references/studio/main-menu.md.',
  fields: lifecycleCommands,
  enabled: ({userProfile, config}) => userProfile && config?.closeSavedPackageOnShutdown !== true
    && !config?.acceptanceCleanupPackage,
  destructiveHint: true,
});
