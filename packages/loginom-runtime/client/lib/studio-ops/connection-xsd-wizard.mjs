import { validateActionParameters } from '../action-catalog.mjs';
import { createTextRedactor } from '../redact.mjs';
import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';
import { xsdSurface } from './connection-xsd-browser.mjs';

const actions = ['create', 'read', 'update', 'cancel', 'test', 'connect', 'disconnect', 'reset_labels', 'delete'];
const statuses = ['untested', 'on', 'off', 'error'];
const string = { type: 'string' };
const bool = { type: 'boolean' };
const labelMode = { enum: ['auto', 'custom'] };
const path = { ...string, minLength: 1 };
const pathFields = { path, path_mode: { enum: ['relative', 'absolute'] }, file_filter: { enum: ['xsd', 'all'] } };
const index = { type: 'integer', minimum: 0 };
const files = { type: 'array', items: { oneOf: [path, studioObjectSchema(pathFields, ['path'])] } };
const fileOp = (op, properties, required) => studioObjectSchema({ op: { const: op }, ...properties }, ['op', ...required]);
const fileOps = {
  type: 'array', maxItems: 50, items: { oneOf: [
    fileOp('add', { ...pathFields, cancel: bool }, ['path']),
    fileOp('edit', { ...pathFields, index, cancel: bool }, ['index', 'path']),
    ...['remove', 'move_up', 'move_down'].map(op => fileOp(op, { index }, ['index'])),
    fileOp('clear_all', { confirm: bool }, []),
  ] },
};
const scope = { document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, action: { enum: actions } };
const inputSchema = studioObjectSchema({
  operation_id: STUDIO_ID_SCHEMA, ...scope,
  connection_id: STUDIO_GUID_SCHEMA, label: { ...string, maxLength: 5000 },
  connection_ids: { type: 'array', minItems: 1, maxItems: 20, items: STUDIO_GUID_SCHEMA },
  settings: studioObjectSchema({ label_mode: labelMode, title: { ...string, maxLength: 512 }, comment: string, files }, []),
  file_ops: fileOps, allow_empty_title: bool, allow_deactivate: bool, refresh_title: bool,
  verify_stay_open: bool, from_wizard: bool, cancel: bool, confirm_delete: bool,
}, ['operation_id', ...Object.keys(scope)]);
const cardFields = { connection_id: STUDIO_GUID_SCHEMA, status: { enum: statuses }, active: bool };
const key = 'connection.xsd';

function xsdGuid(value) {
  const match = typeof value === 'string' && /^(?:\{([a-f0-9-]+)\}|([a-f0-9-]+))$/i.exec(value);
  const id = match && (match[1] ?? match[2]);
  return id && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ? id.toLowerCase() : null;
}

function externalPath(value) {
  return /:\/\/|(?:^|;)\s*[/\\]{2}/.test(value);
}

function redactDiagnostic(message, paths, redact) {
  const sanitized = message
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>;,()]+/gi, '[путь]')
    .replace(/["'«][^"'»\r\n]*[/\\][^"'»\r\n]*["'»]/g, '[путь]')
    .replace(/(?<![\p{L}\p{N}_.%~-])(?:[a-z]:[/\\]|[/\\]{1,2})[^"'<>;,()\r\n]*?\.(?:xsd|xml|txt)\b/giu, '[путь]')
    .replace(/(?:[a-z]:[/\\]|[\p{L}\p{N}_.%~-]+[/\\]|[/\\]{1,2})[^\s"'<>;,()]+/giu, '[путь]')
    .trim();
  const scrubbed = paths.filter(Boolean).sort((a, b) => b.length - a.length)
    .reduce((text, path) => text.replaceAll(path, '[путь]'), sanitized);
  return redact(scrubbed).slice(0, 2048);
}

export const connectionXsdWizardOp = {
  tool: {
    name: 'dock_connection_xsd',
    description: 'Manage XSD schema-set cards in a prepared writable Studio module. Actions: create, read, update, cancel, test, connect, disconnect, reset_labels, delete. Use a GUID or exact label, or connection_ids for group actions. Test uses applied settings. File edits use zero-based indices. No package save.',
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 60_000,
    output_schema: studioObjectSchema({
      ...scope, ...cardFields, provider: { const: 'xsd' }, label: string,
      settings: studioObjectSchema({
        label_mode: labelMode, title: string, comment: string, files: { type: 'array', items: string },
        use_base_file_storage_icon: bool,
      }),
      enabled: studioObjectSchema(Object.fromEntries(
        ['add', 'edit', 'up', 'down', 'clear_all', 'refresh_title', 'connect', 'finish'].map(name => [name, bool]),
      )),
      cards: { type: 'array', items: studioObjectSchema({ ...cardFields, label: string, generated_title: bool, deleted: bool },
        Object.keys(cardFields)) },
      test_passed: bool, diagnostic: string, deleted: bool, cancelled: bool, package_saved: { const: false },
    }, [...Object.keys(scope), 'provider', 'package_saved']),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    try { validateActionParameters(inputSchema, request); } catch { throw Error('Invalid XSD request'); }
    const { action, connection_id, connection_ids, label, settings, file_ops } = request;
    if (settings?.title === '' && request.allow_empty_title !== true) {
      throw Error('Empty XSD title requires allow_empty_title: true');
    }
    const ids = (connection_ids ?? (connection_id === undefined ? [] : [connection_id])).map(xsdGuid);
    const group = ['test', 'connect', 'disconnect', 'reset_labels', 'delete'].includes(action);
    const patch = ['create', 'update', 'cancel'].includes(action);
    const wizard = ['read', 'update', 'cancel'].includes(action) || (action === 'connect' && request.from_wizard);
    if (Number(connection_ids !== undefined) + Number(connection_id !== undefined) + Number(label !== undefined) !== Number(action !== 'create') ||
        ids.includes(null) || new Set(ids).size !== ids.length ||
        (connection_ids && (!group || request.from_wizard || (ids.length < 2 && action !== 'reset_labels'))) ||
        (action === 'reset_labels' && !connection_ids) ||
        ((settings || file_ops || request.allow_empty_title !== undefined) && !patch) ||
        (request.allow_deactivate !== undefined && !wizard) ||
        (request.refresh_title !== undefined && action !== 'update') ||
        (request.verify_stay_open !== undefined && action !== 'cancel') ||
        (request.from_wizard !== undefined && action !== 'connect') ||
        ((request.cancel !== undefined || request.confirm_delete !== undefined) && action !== 'delete') ||
        (action === 'delete' && Boolean(request.cancel) === Boolean(request.confirm_delete)) ||
        (Object.hasOwn(settings ?? {}, 'title') && (request.refresh_title || settings.label_mode === 'auto'))) {
      throw Error('Supply only the XSD arguments required by the selected action');
    }
    const paths = [...(settings?.files ?? []), ...(file_ops ?? []).filter(op => Object.hasOwn(op, 'path'))]
      .map(file => typeof file === 'string' ? file : file.path);
    if (paths.some(externalPath)) throw Error('XSD_EXTERNAL_PATH_BLOCKED');
    if (paths.some(path => !path.trim() || /\p{Cc}/u.test(path))) throw Error('Enter a nonempty Studio file path');
    const prepared = prepareStudioScenario(request, context);
    const { label: _label, settings: _settings, file_ops: _fileOps, ...parameters } = prepared.parameters;
    return { ...prepared, parameters };
  },
  browserCode(task) {
    return makeStudioBrowserCode(runXsd, task, xsdSurface, makeStudioReceipt, xsdGuid, externalPath, redactDiagnostic, createTextRedactor, { key, statuses });
  },
  validateReceipt({ parameters: p }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output;
    const ids = p.connection_ids?.map(xsdGuid) ?? (p.connection_id ? [xsdGuid(p.connection_id)] : null);
    const cards = o.cards ?? (o.connection_id ? [o] : []);
    const actual = cards.map(card => card.connection_id);
    const hasError = cards.some(card => card.status === 'error');
    const hasDiagnostic = typeof o.diagnostic === 'string' && o.diagnostic.trim().length > 0;
    if (o.document_id !== p.document_id || o.workflow_id !== p.workflow_id || o.action !== p.action ||
        (ids && JSON.stringify(ids) !== JSON.stringify(actual)) ||
        cards.some(card => card.active !== (card.status === 'on')) ||
        (o.cards && (cards.length === 1 ? o.connection_id !== cards[0].connection_id ||
          o.active !== cards[0].active || o.status !== cards[0].status : o.connection_id !== undefined)) ||
        (o.diagnostic !== undefined && (!hasDiagnostic || !hasError || !['test', 'connect', 'disconnect'].includes(p.action))) ||
        (p.action === 'test' && (!cards.length || o.test_passed !== !hasError ||
          cards.some(card => !card.active && !['off', 'error'].includes(card.status)))) ||
        (p.action === 'connect' && (!cards.length || hasDiagnostic !== hasError ||
          cards.some(card => !card.active && card.status !== 'error' &&
            !(p.from_wizard && cards.length === 1 && card.status === 'untested')))) ||
        (p.action === 'disconnect' && (!cards.length || cards.some(card => card.active))) ||
        Boolean(o.settings) !== ['create', 'read', 'update', 'cancel'].includes(p.action) ||
        Boolean(o.enabled) !== (p.action === 'read') || (typeof o.test_passed === 'boolean') !== (p.action === 'test')) {
      throw Error('XSD receipt differs from the admitted action');
    }
  },
  redactForLog(outcome) {
    const hidden = new Set(['label', 'title', 'comment', 'files', 'diagnostic', 'packagePath']);
    const strip = value => Array.isArray(value) ? value.map(strip) : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).filter(([key]) => !hidden.has(key)).map(([key, item]) => [key, strip(item)]))
      : value;
    return strip(outcome);
  },
  uncertainCode: 'XSD_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation_id and prepared module before retrying.',
};

async function runXsd(page, task, runtime, poll, _evaluate, surface, receipt, guid, external, diagnosticText, makeRedactor, spec) {
  const p = task.parameters, { action, workflow_id, document_id } = p;
  const patch = p.settings ?? {};
  const defaults = 'Набор XSD-схем';
  const base = { action, workflow_id, document_id, provider: 'xsd' };
  const { text: redact } = makeRedactor();
  let handle, initial, target, created, original, output, failure, consumers;
  let effect = false, doneClicked = false, clean = false, restoring = false;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const refuse = code => { throw Object.assign(Error(code), { refusal: code }); };
  const dispatch = (phase, value) => handle.evaluate((fn, args) => fn(...args), [phase, value]);
  const deadline = () => Math.min(Date.now() + 4500, task.deadline - (restoring ? 0 : 8000));
  const wait = fn => poll(page, deadline(), fn);
  const state = where => wait(async () => await dispatch('where') === where && await dispatch('quiet'));
  const control = command => dispatch('control', command);
  const gesture = async (command, { method = 'click', options, input, arm, changes = false, unavailable, beforeClick } = {}) => {
    const end = deadline();
    const label = String(command);
    const clickable = method === 'click' || method === 'dblclick';
    let locator;
    for (;;) {
      const selector = await poll(page, end, () => control(command), { label }).catch(error => {
        if (unavailable && error.message === `Timed out waiting for ${label}`) refuse(unavailable);
        throw error;
      });
      locator = page.locator(selector);
      if (clickable) {
        const started = Date.now();
        const remaining = end - started;
        if (remaining <= 0) throw Error('Studio control changed');
        try {
          await locator[method]({ ...options, trial: true, timeout: Math.min(450, remaining) });
        } catch (error) {
          const now = Date.now();
          const timedOut = error.name === 'TimeoutError';
          if (now >= end || (!timedOut && !/\b(?:detached|not attached)\b/i.test(error.message))) throw error;
          if (!timedOut && now - started < 40) await page.waitForTimeout(Math.min(40, end - now));
          continue;
        }
      }
      if (await control(command) === selector && Date.now() < end) break;
      if (!clickable || Date.now() >= end) throw Error('Studio control changed');
    }
    if (arm) await dispatch('arm', arm);
    if (changes) effect = true;
    beforeClick?.();
    if (method === 'fill') {
      await locator.fill(input, { timeout: end - Date.now() });
      await locator.press('Tab', { timeout: Math.max(1, end - Date.now()) });
    } else if (method === 'press') await locator.press(input, { timeout: end - Date.now() });
    else await locator[method]({ ...options, timeout: end - Date.now() });
  };
  const button = (name, options) => gesture(['button', name], options);
  const answer = (name, options) => gesture(['answer', name], options);
  const module = async () => {
    if (await control('crumb')) await gesture('crumb');
    else {
      if (await control('navigator')) await gesture('navigator');
      await gesture('navigatorRow');
    }
    await state('module');
  };
  const rows = () => wait(() => dispatch('rows'));
  const snapshot = () => wait(() => dispatch('snapshot'));
  const currentFiles = () => wait(() => dispatch('files'));
  const select = async ids => {
    await dispatch('targets', ids);
    for (const [i, id] of ids.entries()) {
      await gesture(['row', id], { options: i ? { modifiers: ['Control'] } : undefined });
      await wait(async () => same(await dispatch('selected'), ids.slice(0, i + 1)));
    }
  };
  const open = async connectionId => {
    const row = await wait(async () => (await rows()).find(row => row.xsd && row.connection_id === connectionId));
    if (row.status === 'on' && !p.allow_deactivate) refuse('XSD_ACTIVE_DEACTIVATE_REQUIRED');
    await select([connectionId]);
    await gesture(['toolbar', 'btnConfigConnection'], {
      arm: 'configure', changes: row.active, unavailable: 'XSD_EDIT_UNAVAILABLE',
    });
    if (row.active && await wait(async () => await control(['answer', 'yes']) ? 'confirm'
      : await dispatch('where') === 'wizard' && await dispatch('quiet') && 'wizard') === 'confirm') {
      await answer('yes');
    }
    await state('wizard');
  };
  const close = async (stay = false) => {
    if (stay) {
      await button('btnClose', { arm: 'close' });
      await answer('no');
      await state('wizard');
    }
    await button('btnClose', { arm: 'close' });
    if (await wait(async () => await control(['answer', 'yes']) ? 'confirm'
      : await dispatch('where') === 'list' && await dispatch('quiet') && 'list') === 'confirm') await answer('yes');
    await state('list');
  };
  const field = name => dispatch('field', name);
  const edit = async (name, value, caption) => {
    if (await field(name) === value) return;
    if (caption) {
      if (!await control(['picker', name])) refuse('XSD_EDIT_UNAVAILABLE');
      await gesture(['picker', name]);
      await gesture(['option', name, caption]);
    } else {
      if (!await control(['input', name])) refuse('XSD_EDIT_UNAVAILABLE');
      await gesture(['input', name], { method: 'fill', input: value });
    }
    await wait(async () => await field(name) === value);
  };
  const slash = path => path.replaceAll('\\', '/');
  const absolute = path => /^(?:[A-Za-z]:)?\//.test(path);
  const relativeToPackage = path => {
    const parts = path.split('/');
    const folder = slash(task.packagePath ?? '').split('/').slice(0, -1);
    if (!folder.length || folder[0] !== parts[0]) throw Error('XSD package directory unavailable');
    let common = 1;
    while (common < folder.length && folder[common] === parts[common]) common++;
    return [...Array(folder.length - common).fill('..'), ...parts.slice(common)].join('/');
  };
  const pick = async (op, reuseFrom) => {
    const before = await currentFiles();
    await button(op.op === 'add' ? 'btnAdd' : 'btnEdit', { arm: 'file' });
    await wait(() => dispatch('picker'));
    if (op.file_filter) await edit('cbxFileType', op.file_filter === 'xsd' ? 'MASK_XSD_FILES' : 'MASK_ALL_FILES',
      op.file_filter === 'xsd' ? 'xsd' : 'all');
    const priorFile = await field('edtFileName');
    const priorMode = await field('cbbPathKind');
    const priorAdjusted = await field('edtAdjustedFileName');
    const mode = op.path_mode ? (op.path_mode === 'absolute' ? 0 : 1) : priorMode;
    const requested = slash(op.path);
    const expression = /%[^%/]+%/.test(requested);
    const unavailable = expression && (!task.packagePath || mode !== 1);
    const cancelPicker = async () => {
      await gesture('fileCancel');
      await state('wizard');
      await wait(async () => same(await currentFiles(), before));
    };
    if (unavailable) {
      await cancelPicker();
      if (op.cancel) return op.index;
      refuse('XSD_EXPRESSION_UNAVAILABLE');
    }
    if (mode !== priorMode) {
      await edit('cbbPathKind', mode, mode === 0 ? 'Абсолютный' : 'Относительный');
    }
    if (op.path !== priorFile) await edit('edtFileName', op.path);
    const unchanged = op.path === priorFile && mode === priorMode;
    const pickerDirectory = async () => {
      const directory = await dispatch('pickerDirectory');
      return typeof directory === 'string' ? slash(directory).replace(/\/$/, '') : null;
    };
    const exactExpression = async path => path === requested &&
      await pickerDirectory() === slash(task.packagePath).replace(/\/[^/]*$/, '');
    const canReuse = unchanged && (!expression ||
      typeof priorAdjusted === 'string' && await exactExpression(slash(priorAdjusted)));
    const existing = canReuse && reuseFrom !== undefined ? before.indexOf(priorAdjusted, reuseFrom) : -1;
    if (op.cancel || existing !== -1 || (canReuse && op.op === 'edit' && before[op.index] === priorAdjusted)) {
      await cancelPicker();
      return existing === -1 ? op.index : existing;
    }
    const previewSettledAfter = Date.now() + 800;
    const expected = absolute(requested) && !expression ? (mode === 0 ? requested : relativeToPackage(requested))
      : await wait(async () => {
        const preview = await field('edtAdjustedFileName');
        const path = typeof preview === 'string' ? slash(preview) : '';
        if (external(path)) refuse('XSD_EXTERNAL_PATH_BLOCKED');
        if (expression) {
          if (await exactExpression(path)) return path;
          return Date.now() >= previewSettledAfter && 'expression-unavailable';
        }
        if (!path.trim()) return null;
        const suffix = requested.replace(/^\.\//, '');
        if (!unchanged && preview === priorAdjusted) {
          // A stale preview can look like the same file when Studio opens a different directory.
          const directory = await pickerDirectory();
          const full = directory === null ? null : directory + '/' + suffix;
          const sameFile = op.op === 'edit' && !suffix.includes('/') &&
            before[op.index] === preview && full && path === (mode === 0 ? full : relativeToPackage(full));
          if (!sameFile || Date.now() < previewSettledAfter ||
              await field('edtFileName') !== op.path || await field('cbbPathKind') !== mode) return null;
        }
        return absolute(path) === (mode === 0) && (path === suffix || path.endsWith('/' + suffix)) ? path : null;
      });
    if (expression && expected !== requested) {
      await cancelPicker();
      refuse('XSD_EXPRESSION_UNAVAILABLE');
    }
    await gesture('fileOpen', { arm: ['fileSubmit', expected] });
    const closeResult = await wait(async () => await control(['answer', 'ok']) ? 'duplicate'
      : await dispatch('where') === 'wizard' && await dispatch('quiet') && 'wizard');
    if (closeResult === 'duplicate') {
      const dupPath = await dispatch('duplicatePath');
      await answer('ok');
      if (await dispatch('picker')) await gesture('fileCancel');
      await state('wizard');
      await wait(async () => same(await currentFiles(), before));
      if (typeof dupPath !== 'string' || slash(dupPath) !== expected) throw Error('XSD duplicate path changed');
      const existing = reuseFrom === undefined ? -1 : before.findIndex((path, i) =>
        i >= reuseFrom && slash(path) === slash(dupPath));
      if (existing !== -1) return existing;
      refuse('XSD_DUPLICATE_PATH');
    }
    const after = await currentFiles();
    const index = op.index ?? before.length;
    if (after.length !== before.length + Number(op.op === 'add') ||
        !before.every((path, i) => i === index || after[i] === path)) {
      throw Error('Unexpected XSD file list after submission');
    }
    const resolved = after[index];
    if (external(resolved)) refuse('XSD_EXTERNAL_PATH_BLOCKED');
    if (typeof resolved !== 'string' || slash(resolved) !== expected) {
      throw Error('Unexpected XSD file path after submission');
    }
    return index;
  };
  const fileEdit = async (op, reuseFrom) => {
    const before = await currentFiles(), expected = [...before];
    if (op.index !== undefined && op.index >= before.length) refuse('XSD_EDIT_UNAVAILABLE');
    if (op.op === 'clear_all') {
      await gesture('clearAll', { arm: 'clear' });
      await answer(op.confirm === false ? 'no' : 'yes');
      if (op.confirm !== false) expected.length = 0;
    } else if (op.op === 'remove') {
      await wait(() => dispatch('prepareRemove', [op.index, before[op.index]]));
      await gesture(['removeRow', op.index], { method: 'hover' });
      await gesture(['remove', op.index]);
      expected.splice(op.index, 1);
    } else {
      if (op.index !== undefined) {
        await gesture(['fileRow', op.index]);
        await wait(() => dispatch('fileSelected', op.index));
      }
      if (op.op === 'add' || op.op === 'edit') return pick(op, reuseFrom);
      const next = op.index + (op.op === 'move_up' ? -1 : 1);
      if (next < 0 || next >= before.length) refuse('XSD_EDIT_UNAVAILABLE');
      await button(op.op === 'move_up' ? 'btnUp' : 'btnDown');
      [expected[op.index], expected[next]] = [expected[next], expected[op.index]];
    }
    await state('wizard');
    await wait(async () => same(await currentFiles(), expected));
  };
  const apply = async preserveEmptyTitle => {
    const mode = patch.label_mode ?? (Object.hasOwn(patch, 'title') ? 'custom' : null);
    if (mode) await edit('cbxConnectionTitleMode', mode === 'auto',
      mode === 'auto' ? 'Автоматическая метка' : 'Пользовательская метка');
    if (Object.hasOwn(patch, 'title')) await edit('fldLabel', patch.title);
    if (Object.hasOwn(patch, 'comment')) await edit('fldDescription', patch.comment);
    if (p.refresh_title && (await field('cbxConnectionTitleMode') !== false ||
        await field('fldLabel') !== defaults)) {
      if (!await control('refreshTitle')) refuse('XSD_EDIT_UNAVAILABLE');
      await gesture('refreshTitle');
      await wait(async () => await field('fldLabel') === defaults && await field('cbxConnectionTitleMode') === false);
    }
    if (patch.files) {
      const wanted = patch.files.map(file => typeof file === 'string' ? { path: file } : file);
      for (const [index, file] of wanted.entries()) {
        const before = await currentFiles();
        let found = before.indexOf(file.path, index);
        if (found === -1 || file.path_mode || file.file_filter || /%[^%/]+%/.test(slash(file.path))) {
          const replace = found === -1 && index < before.length &&
            !wanted.slice(index + 1).some(later => later.path === before[index]);
          const editAt = found !== -1 ? found : replace ? index : null;
          found = await fileEdit(editAt === null ? { ...file, op: 'add' }
            : { ...file, op: 'edit', index: editAt }, index);
        }
        while (found > index) await fileEdit({ op: 'move_up', index: found-- });
      }
      for (let index = (await currentFiles()).length - 1; index >= wanted.length; index--) {
        await fileEdit({ op: 'remove', index });
      }
    }
    for (const op of p.file_ops ?? []) await fileEdit(op);
    if (preserveEmptyTitle) await edit('fldLabel', '');
  };
  const card = row => ({ connection_id: row.connection_id, label: row.label, status: row.status, active: row.active });
  const targetsIn = (inventory, ids) => ids.map(id => inventory.find(row => row.connection_id === id));
  const removeCards = async (ids, confirmDelete) => {
    const idsSet = new Set(ids);
    const before = await rows();
    if (targetsIn(before, ids).some(row => !row?.deletable)) refuse('XSD_EDIT_UNAVAILABLE');
    await select(ids);
    await gesture(['toolbar', 'btnDeleteConnection'], { arm: 'delete' });
    await answer(confirmDelete ? 'yes' : 'no', { changes: confirmDelete });
    await state('list');
    await wait(async () => same(await rows(), confirmDelete ? before.filter(row => !idsSet.has(row.connection_id)) : before));
  };
  const lifecycle = async selected => {
    const ids = selected.map(row => row.connection_id);
    let diagnostic, test_passed, wizardStatus;
    const paths = selected.map(row => row.path).filter(path => typeof path === 'string');
    if (action === 'delete') {
      if (p.confirm_delete && !p.cancel) {
        if (consumers.incomplete) refuse('CONNECTION_CONSUMERS_UNVERIFIABLE');
        if (ids.some(id => consumers.ids.includes(id))) refuse('CONNECTION_HAS_CONSUMERS');
      }
      await removeCards(ids, !p.cancel);
      return { ...(selected.length === 1 ? card(selected[0]) : {}),
        deleted: !p.cancel, cancelled: Boolean(p.cancel),
        cards: selected.map(row => ({ ...card(row), deleted: !p.cancel })) };
    }
    if (action === 'test' && selected.every(row => row.active)) refuse('XSD_TEST_UNAVAILABLE');
    if ((action === 'test' || action === 'connect') && paths.some(external)) refuse('XSD_EXTERNAL_PATH_BLOCKED');
    const affected = selected.filter(row => action === 'disconnect' ? row.active
      : action === 'connect' ? !row.active : action === 'reset_labels' ? !row.generated_title : true);
    if (affected.length) {
      const runIds = affected.map(row => row.connection_id);
      if (p.from_wizard) {
        await open(affected[0].connection_id);
        paths.push(...await currentFiles());
        if (paths.some(external)) refuse('XSD_EXTERNAL_PATH_BLOCKED');
        await button('btnExecute', { arm: 'connect', changes: true });
      } else {
        if (action === 'test' || action === 'connect') {
          for (const row of affected.filter(row => !row.active)) {
            await open(row.connection_id);
            const files = await currentFiles();
            await close();
            if (files.some(external)) refuse('XSD_EXTERNAL_PATH_BLOCKED');
            paths.push(...files);
          }
        }
        await select(runIds);
        if (action === 'reset_labels') {
          await gesture(['row', runIds.at(-1)], { options: { button: 'right' }, arm: 'menu' });
          await gesture('resetLabels', { changes: true });
          if (runIds.length === 1 && await wait(async () =>
            await control('resetMenu') ? 'menu' : await dispatch('quiet', 'list') && 'list') === 'menu') {
            await gesture('resetMenu', { method: 'press', input: 'Escape' });
          }
        } else {
          const command = ['toolbar', action === 'test' ? 'btnTestConnection' : 'btnConnect'];
          await gesture(command, {
            arm: action, changes: true, unavailable: action === 'test' ? 'XSD_TEST_UNAVAILABLE' : undefined,
          });
        }
      }
      let quietSince, quietRows;
      const result = await poll(page, task.deadline - 8000, async () => {
        const modal = await dispatch('result');
        if (modal) return modal;
        const inventory = action !== 'test' && await dispatch('quiet', 'list') && await dispatch('rows');
        if (p.from_wizard) {
          const current = inventory ? targetsIn(inventory, runIds)[0] : null;
          if (current?.xsd && current.active) return { passed: true, wizardStatus: current.status };
          if (!current?.xsd || current.status !== 'untested') {
            quietSince = quietRows = undefined;
            return null;
          }
          if (!same(inventory, quietRows)) {
            quietRows = inventory;
            quietSince = Date.now();
          }
          return Date.now() - quietSince >= 1200 ? { passed: true, wizardStatus: current.status } : null;
        }
        if (!inventory) return null;
        const actual = targetsIn(inventory, runIds);
        return actual.every(row => row && (action === 'connect' ? row.active : action === 'disconnect'
          ? row.status === 'off' : row.generated_title)) && { passed: true };
      });
      wizardStatus = result.wizardStatus;
      if (result.message !== undefined) {
        if (!result.passed) diagnostic = diagnosticText(result.message, paths, redact);
        await answer('ok');
        if (await dispatch('where') === 'wizard') await close();
      }
      if (action === 'test') test_passed = result.passed;
      await state('list');
    }
    const verified = await wait(async () => {
      if (!await dispatch('quiet', 'list')) return null;
      const inventory = await dispatch('rows');
      if (!inventory) return null;
      const now = targetsIn(inventory, ids);
      if (now.some(row => !row?.xsd) || !same(inventory.filter(row => !ids.includes(row.connection_id)),
        initial.filter(row => !ids.includes(row.connection_id)))) return null;
      const settled = action === 'test'
        ? now.every((row, i) => selected[i].active ? row.active : ['off', 'error'].includes(row.status))
        : action === 'connect' ? now.every(row => row.active || row.status === wizardStatus ||
          (row.status === 'error' && Boolean(diagnostic)))
        : action === 'disconnect' ? now.every((row, i) => row.status === (selected[i].active ? 'off' : selected[i].status) ||
          (selected[i].active && row.status === 'error' && Boolean(diagnostic)))
        : now.every(row => row.generated_title);
      return settled && now;
    });
    if (action === 'test') test_passed = test_passed && verified.every(row => row.status !== 'error');
    const cards = verified.map(row => action === 'reset_labels' ? { ...card(row), generated_title: true } : card(row));
    return { ...(cards.length === 1 ? card(verified[0]) : {}), cards,
      ...(test_passed === undefined ? {} : { test_passed }), ...(diagnostic === undefined ? {} : { diagnostic }) };
  };
  try {
    handle = await page.evaluateHandle('(' + surface + ')(' + JSON.stringify(task) + ',' + runtime + ',' + guid +
      ',' + JSON.stringify(spec.statuses) + ')');
    await state('scenario');
    if (action === 'delete' && p.confirm_delete && !p.cancel) consumers = await wait(() => dispatch('consumers'));
    await module();
    await gesture('connections', { method: 'dblclick' });
    await state('list');
    initial = await rows();
    if (action === 'create') {
      if (initial.length >= 200) refuse('CONNECTION_CAPACITY');
      await gesture('vendor', { method: 'dblclick', changes: true });
      created = await wait(async () => {
        const current = await rows();
        const extra = current.filter(row => !initial.some(prior => prior.connection_id === row.connection_id));
        return current.length === initial.length + 1 && extra.length === 1 && extra[0].blank &&
          same(current.filter(row => row !== extra[0]), initial) && extra[0];
      });
      target = created;
    } else {
      const ids = p.connection_ids?.map(guid) ?? (p.connection_id ? [guid(p.connection_id)] : null);
      const selected = ids ? targetsIn(initial, ids) : initial.filter(row => row.xsd && row.label === p.label);
      if (!ids && selected.length > 1) refuse('CONNECTION_LABEL_AMBIGUOUS');
      if (!selected.length || selected.some(row => !row?.xsd)) refuse('CONNECTION_NOT_FOUND');
      [target] = selected;
      if (['test', 'connect', 'disconnect', 'reset_labels', 'delete'].includes(action)) output = await lifecycle(selected);
    }
    if (!output) {
      await open(target.connection_id);
      const before = await snapshot();
      original = before.settings;
      const preserveEmptyTitle = action === 'update' && target.label === '' && original.label_mode === 'custom' &&
        !Object.hasOwn(patch, 'title') && patch.label_mode !== 'auto' && !p.refresh_title;
      if (action === 'read') {
        await close();
        output = before;
      } else {
        await apply(preserveEmptyTitle);
        const expected = action === 'cancel' ? before.settings : (await snapshot()).settings;
        if (action === 'cancel') await close(p.verify_stay_open);
        else {
          await button('btnDone', { changes: true, beforeClick: () => { doneClicked = true; } });
          await state('list');
        }
        await open(target.connection_id);
        const actual = await snapshot();
        const normalized = (patch.title === '' && action !== 'cancel' || preserveEmptyTitle) && actual.settings.label_mode === 'custom' &&
          actual.settings.title === defaults ? { ...actual.settings, title: '' } : actual.settings;
        if (!same(normalized, expected)) throw Error('XSD settings changed after reopening');
        await close();
        output = { settings: preserveEmptyTitle ? normalized : actual.settings, ...(action === 'cancel' ? { cancelled: true } : {}) };
      }
      const after = await wait(async () => (await rows()).find(row => row.connection_id === target.connection_id && row.xsd && !row.active));
      if ((preserveEmptyTitle || (['create', 'update'].includes(action) && patch.title === '')) && after.label !== '') {
        throw Error('Empty XSD label was not persisted');
      }
      output = { ...card(after), ...output };
    }
  } catch (error) {
    failure = error.refusal ?? 'XSD_UNCONFIRMED';
  } finally {
    restoring = true;
    try {
      if (handle) {
        let rollbackVerified = true;
        if (await control(['answer', 'ok'])) await answer('ok');
        if (await control('fileCancel')) await gesture('fileCancel');
        if (await dispatch('where') === 'wizard') await close();
        if (failure && !created && !doneClicked && original && await dispatch('where') === 'list') {
          await open(target.connection_id);
          rollbackVerified = same((await snapshot()).settings, original);
          await close();
        }
        if (failure && created && !doneClicked && await dispatch('where') === 'list') {
          const current = await rows();
          const extra = current.find(row => row.connection_id === created.connection_id);
          if (extra?.blank && same(current.filter(row => row !== extra), initial)) {
            await removeCards([created.connection_id], true);
            effect = false;
          }
        }
        if (await dispatch('where') === 'list') await module();
        if (await dispatch('where') === 'module') await gesture('scenario', { method: 'dblclick' });
        await state('scenario');
        clean = rollbackVerified;
      }
    } catch {
      clean = false;
    }
    await handle?.dispose().catch(() => {});
  }
  if (output && clean && !failure) return receipt(task, { actionKey: spec.key, status: 'SUCCEEDED',
    output: { ...base, ...output }, effectPossible: effect });
  const uncertain = !clean || doneClicked || (effect && failure === 'XSD_UNCONFIRMED');
  const status = uncertain ? 'AMBIGUOUS' : effect ? 'FAILED' : 'NOT_APPLIED';
  return receipt(task, { actionKey: spec.key, status,
    output: { ...base, package_saved: false }, code: uncertain ? 'XSD_UNCONFIRMED' : failure,
    effectPossible: effect, cleanupComplete: clean });
}
