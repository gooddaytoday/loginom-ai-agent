import {canvasSurface} from './canvas-nodes-browser.mjs';
import {cachingFieldsSurface} from './caching-fields-browser.mjs';
import {USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';
import {
  STUDIO_ID_SCHEMA, makeStudioBrowserCode, makeStudioReceipt, prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';

const labels = ['Отключено', 'При активации', 'При обращении', 'Выбранные поля'];
const maxFields = 200;
// Studio field UsageType codes are single-digit integers (0–9).
const maxUsageType = 9;
const inputIdentity = {
  operation_id:{...STUDIO_ID_SCHEMA, description:'Unique Dock operation ID.'},
  document_id:{...STUDIO_ID_SCHEMA, description:'Prepared Studio document ID.'},
  workflow_id:{...STUDIO_ID_SCHEMA, description:'Prepared active scenario ID.'},
  node_id:{...STUDIO_ID_SCHEMA, description:'ID of the selected inactive Parameters of Fields node.'},
};
const outputIdentity = {document_id:STUDIO_ID_SCHEMA, workflow_id:STUDIO_ID_SCHEMA, node_id:STUDIO_ID_SCHEMA};
const names = {type:'array', minItems:1, maxItems:maxFields, uniqueItems:true,
  items:{type:'string', minLength:1, maxLength:128, description:'Exact technical name of a field.'}};
const fieldTarget = {
  description:'Exact field names or all fields in the ready schema.',
  oneOf:[names, {const:'all'}],
};
const modes = {type:'integer', minimum:0, maximum:3};
const methods = {type:'integer', minimum:0, maximum:2};
const fieldColumn = items => ({type:'array', maxItems:maxFields, items});
const methodState = studioObjectSchema({mode:modes, methods:fieldColumn(methods)});
const draftState = {oneOf:[methodState, studioObjectSchema({
  mode:modes, methods_unchanged:{const:true},
})]};
const snapshot = studioObjectSchema({
  mode:modes,
  field_names:fieldColumn(names.items),
  methods:fieldColumn(methods),
  required:fieldColumn({type:'boolean'}),
  usage_type:fieldColumn({type:'integer'}),
  is_derived:fieldColumn({type:'boolean'}),
  cell_editable:{type:'string', maxLength:maxFields, pattern:'^[01?]+$'},
});
const editorState = studioObjectSchema({
  value:{enum:[null, 0, 1, 2]}, text:{type:'string'}, disabled:{type:'boolean'},
});
const step = {
  description:'One general-mode change or one group editor action.',
  oneOf:[
    studioObjectSchema({mode:{...modes, description:'Manual mode 0 Off, 1 On activation, 2 On access, 3 Selected fields.'}}),
    studioObjectSchema({
      fields:fieldTarget,
      method:{...methods, description:'Field method 0 Off, 1 On activation, 2 On access.'},
      editor:{enum:['apply', 'cancel'], description:'Apply to draft rows or cancel only the field editor.'},
    }),
  ],
};
const inspectInstruction = 'Inspect the original operation and Studio wizard before issuing another command.';

function requireDistinctFields(fields, path) {
  if (Array.isArray(fields) && new Set(fields).size !== fields.length) {
    throw Error(`${path} contains duplicate technical names. List each field name only once.`);
  }
}

function cachingOperation(name, description, inputs, required, output, writable) {
  const key = 'scenario.caching_fields.' + name;
  return {
    tool:{
      name:'dock_caching_fields_' + name, description,
      inputSchema:studioObjectSchema({...inputIdentity, ...inputs}, [...Object.keys(inputIdentity), ...required]),
      annotations:{readOnlyHint:!writable, destructiveHint:false, idempotentHint:!writable, openWorldHint:false},
    },
    action:{
      action_key:key, revision:'1', capability:key, timeout_ms:25_000,
      output_schema:studioObjectSchema({...outputIdentity, ...output, wizard_count:{const:0}, package_saved:{const:false}}),
    },
    mutates_package:writable,
    enabled:({userProfile}) => Boolean(userProfile),
    connectionGuard:'in-receipt',
    prepare(request, context) {
      requireDistinctFields(request.fields, 'fields');
      request.steps?.forEach((step, index) => requireDistinctFields(step.fields, `steps[${index}].fields`));
      return prepareStudioScenario(request, context, {extraTask:{key}});
    },
    browserCode: task => makeStudioBrowserCode(
      runCachingFields, task, cachingFieldsSurface, canvasSurface, makeStudioReceipt, labels, USER_PREVIEW_WIRE_BUDGET,
      maxUsageType, maxFields,
    ),
    validateReceipt({parameters}, {status, output}) {
      if (status === 'SUCCEEDED' && Object.keys(outputIdentity).some(key => output[key] !== parameters[key]))
        throw Error('Caching receipt belongs to a different scenario or node');
    },
    uncertainCode:'CACHING_FIELDS_UNCONFIRMED',
    inspectInstruction,
  };
}

export const cachingFieldsReadOp = cachingOperation('read',
  'Inspect manual caching and field methods on the selected inactive Parameters of Fields node. Optionally inspect a field editor. Closes the owned wizard without applying changes. See references/studio/caching-fields.md.',
  {fields:fieldTarget}, [], {current:snapshot, editor:{oneOf:[editorState, {const:null}]}}, false);
export const cachingFieldsEditOp = cachingOperation('edit',
  'Change manual caching mode or one or more exact fields on the selected inactive Parameters of Fields node. Applies in memory or discards the draft, then reopens to verify. See references/studio/caching-fields.md.',
  {
    steps:{type:'array', minItems:1, maxItems:8, items:step, description:'Ordered changes in one wizard draft.'},
    finish:{enum:['apply', 'cancel'], description:'Finish the wizard in memory or discard all its draft changes.'},
  }, ['steps', 'finish'], {
    before:methodState, current:snapshot, finish:{enum:['apply', 'cancel']},
    steps:{type:'array', maxItems:8, items:studioObjectSchema({
      draft:draftState, editor:{oneOf:[editorState, {const:null}]},
    })},
  }, true);

async function runCachingFields(page, task, runtime, poll, _evaluate, surface, canvas, receipt, captions, budget, maxUsageType, maxFields) {
  const {document_id, workflow_id, node_id, fields, steps, finish} = task.parameters;
  let rootId = null;
  let inGraph = true;
  let donePossible = false;
  const read = (kind, args) => page.evaluate(
    `(${surface})((${runtime})(${JSON.stringify(task)}),${JSON.stringify({kind, nodeId:node_id, rootId, ...args})},${canvas},${JSON.stringify(captions)},${maxUsageType},${maxFields})`,
  );
  const wait = (kind, label, args, accept = () => true) => poll(page, task.deadline, async () => {
    const value = await read(kind, args);
    return value && accept(value) ? value : null;
  }, {label});
  const click = ({x, y}) => page.mouse.click(x, y);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const check = (condition, message) => { if (!condition) throw Error(message); };
  const emit = (status, rest) => receipt(task, {actionKey:task.key, status, ...rest});
  const output = {document_id, workflow_id, node_id, wizard_count:0};
  const fieldLimitError = Error(
    `Dock caching supports at most ${maxFields} fields. Reduce the input schema or configure caching directly in Studio`,
  );
  const lostLinksError = Error('Studio reported lost links while opening the caching fields');
  async function snapshot(checkFieldLimit = false) {
    const state = await wait('snapshot', 'complete caching records on the owned field page', {checkFieldLimit});
    if (state.stage === 'field_limit') await rejectFieldLimit();
    return state;
  }
  const methodsOf = state => state.fields.map(row => row.method);
  const methodState = state => ({mode:state.mode, methods:methodsOf(state)});
  const fieldColumns = state => ({
    ...methodState(state),
    field_names:state.fields.map(row => row.name),
    required:state.fields.map(row => row.required),
    usage_type:state.fields.map(row => row.usage_type),
    is_derived:state.fields.map(row => row.is_derived),
    cell_editable:state.fields.map(row => row.cell_editable === null ? '?' : Number(row.cell_editable)).join(''),
  });
  const valuesOf = state => ({mode:state.mode, fields:state.fields.map(({cell_editable, ...row}) => row)});
  const sameSet = (actual, expected) => actual.length === expected.length &&
    actual.every(name => expected.includes(name));
  let graph;

  function fitsReply(success) {
    // The Studio bridge removes trace and sends the receipt in both MCP representations.
    const {trace, ...result} = success;
    result.result_version = 'user-v1';
    const text = JSON.stringify(result);
    const wire = JSON.stringify({content:[{type:'text', text}], structuredContent:result});
    // Playwright's code sandbox does not expose Buffer or TextEncoder.
    let bytes = 0;
    for (const char of wire) {
      const point = char.codePointAt(0);
      bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    }
    return bytes <= budget;
  }

  function budgetRefusal() {
    return emit('NOT_APPLIED', {
      code:'CACHING_FIELDS_RESPONSE_BUDGET',
      message:'The complete caching report cannot be guaranteed to fit the MCP reply budget. No changes were applied. ' +
        (steps?.length > 1 ? 'Try fewer steps, or inspect and configure the fields directly in Studio.' :
          'Inspect or configure the fields directly in Studio.'),
    });
  }

  async function returnToGraph(kind) {
    let returned = await wait(kind, 'the original graph or its wizard discard confirmation');
    if (returned.confirm) {
      await click(returned.confirm);
      returned = await wait('closed', 'the original graph after discarding the wizard');
    }
    inGraph = same(graph.viewport, returned.viewport) && (donePossible || graph.status === returned.status);
    check(inGraph, 'The original graph viewport changed after closing the wizard');
    rootId = null;
  }

  async function open() {
    const ready = await read('graph');
    check(ready?.point, 'Open the active graph, clear overlays and select only the inactive Parameters of Fields node');
    graph ??= ready;
    check(same(graph.viewport, ready.viewport), 'The original graph viewport changed before reopening');
    inGraph = false;
    await click(ready.point);
    let opening = await wait('opening', 'the owned Parameters of Fields wizard');
    if (opening.stage === 'deactivation') {
      await click(opening.point);
      await returnToGraph('closed');
      throw Error('Studio requested deactivation and the exact prompt was cancelled');
    }
    rootId = opening.rootId;
    if (opening.stage === 'input') {
      await click(opening.point);
      opening = await wait('opening', 'the Parameters of Fields page', {afterInputNext:true},
        state => state.stage === 'fields' || state.stage === 'field_limit' || state.stage === 'lost_links');
      if (opening.stage === 'lost_links') {
        await click(opening.point);
        await close();
        throw lostLinksError;
      }
    }
    if (opening.stage === 'field_limit') await rejectFieldLimit();
    return snapshot(true);
  }

  async function close() {
    await click((await wait('close', 'the owned wizard Close button')).point);
    await returnToGraph('closing');
  }

  async function rejectFieldLimit() {
    await close();
    throw fieldLimitError;
  }

  async function pick(kind, value, args = {}) {
    await click((await wait(kind + '_picker', 'the owned caching picker', args)).point);
    await click((await wait(kind + '_option', 'the exact caching choice', {...args, value})).point);
  }

  async function useEditor(target, current, edit) {
    const chosen = target === 'all' ? current.fields.map(row => row.name) : target;
    const args = {fields:chosen};
    if (edit && current.mode !== 3 || !chosen.every(name => current.fields.some(row => row.name === name))) {
      await close();
      throw Error(edit && current.mode !== 3
        ? 'Select general mode 3 before editing field methods'
        : 'Each requested technical field name must exist in the ready schema');
    }
    for (const [index, name] of chosen.entries()) {
      const label = 'the exact field row for ' + name;
      const expected = chosen.slice(0, index);
      const withControl = index > 0;
      let ready = await wait('select', label, {name});
      if (withControl) check(sameSet(ready.selected, expected), 'The field selection changed before Ctrl-click');
      const needsReveal = !ready.point;
      if (needsReveal) {
        await wait('reveal', 'the owned grid scroll for ' + name, {name, deadline:task.deadline});
      }
      if (withControl) await page.keyboard.down('Control');
      try {
        if (needsReveal) {
          let previous = null;
          ready = await poll(page, task.deadline, async () => {
            const state = await read('select', {name});
            if (state && withControl)
              check(sameSet(state.selected, expected), 'The field selection changed before Ctrl-click');
            const stable = state?.point && previous?.point &&
              state.point.x === previous.point.x && state.point.y === previous.point.y &&
              sameSet(state.selected, previous.selected);
            previous = state;
            return stable && Date.now() < task.deadline ? state : null;
          }, {label});
        } else if (withControl) {
          ready = await wait('select', label, {name}, state => state.point);
          check(sameSet(ready.selected, expected), 'The field selection changed before Ctrl-click');
        }
        await click(ready.point);
      } finally {
        if (withControl) await page.keyboard.up('Control');
      }
      await wait('select', 'the exact selection after choosing ' + name, {name},
        state => sameSet(state.selected, chosen.slice(0, index + 1)));
    }
    await click((await wait('open_editor', 'Edit Mapping Column for the exact selection', args)).point);
    const observed = await wait('editor', 'the editor for the exact selection', args);
    args.editorId = observed.editorId;
    const values = new Set(current.fields.filter(row => chosen.includes(row.name)).map(row => row.method));
    if (current.mode === 3)
      check(observed.editor.value === (values.size === 1 ? [...values][0] : null),
        'The editor value does not match the selected methods');
    if (edit) await pick('editor', edit.method, args);
    await click((await wait('editor_finish', 'the verified field editor button', {
      ...args, expected:edit?.method, apply:edit?.editor === 'apply',
    })).point);
    return observed.editor;
  }

  try {
    const before = await open();
    if (!steps) {
      const editor = fields ? await useEditor(fields, before.current, null) : null;
      if (editor) {
        const afterEditor = await snapshot();
        check(same(valuesOf(afterEditor.current), valuesOf(before.current)) &&
          same(afterEditor.properties, before.properties), 'The read-only field editor changed the draft');
      }
      await close();
      const success = emit('SUCCEEDED', {output:{...output, current:fieldColumns(before.current), editor}});
      return fitsReply(success) ? success : budgetRefusal();
    }

    let current = before.current;
    const results = [];
    for (const change of steps) {
      let editor = null;
      const previousMethods = methodsOf(current);
      let expected = previousMethods;
      const mode = change.mode ?? current.mode;
      if (change.mode !== undefined && mode !== current.mode) await pick('mode', mode);
      if (change.fields) {
        editor = await useEditor(change.fields, current, change);
        if (change.editor === 'apply') expected = current.fields.map(row =>
          change.fields === 'all' || change.fields.includes(row.name) ? change.method : row.method);
      }
      const observed = await snapshot();
      const observedMethods = methodsOf(observed.current);
      check(observed.current.mode === mode && same(observedMethods, expected) &&
        same(observed.properties, before.properties), 'The draft differs from the requested mode, methods or unchanged field properties');
      const draft = same(observedMethods, previousMethods)
        ? {mode, methods_unchanged:true} : {mode, methods:observedMethods};
      current = observed.current;
      results.push({draft, editor});
    }

    const editOutput = {...output, before:methodState(before.current), finish, steps:results};
    if (finish === 'apply') {
      const projected = fieldColumns(current);
      // Reopening can recalculate flags. Reserve their maximum JSON widths.
      // The cell visibility string already has fixed width.
      projected.required.fill(false);
      projected.usage_type.fill(maxUsageType);
      projected.is_derived.fill(false);
      if (!fitsReply(emit('SUCCEEDED', {effectPossible:true, output:{...editOutput, current:projected}}))) {
        await close();
        return budgetRefusal();
      }
      let state = await wait('advance', 'the owned wizard advancement controls');
      if (state.stage === 'fields') {
        await click(state.point);
        state = await wait('advance', 'the output mapping or Done page', {}, next => next.stage !== 'fields');
      }
      if (state.stage === 'output') {
        await click(state.point);
        await wait('advance', 'the Done page after untouched output mapping', {}, next => next.stage === 'done');
      }
      const done = await wait('done', 'the owned wizard Done button');
      donePossible = true;
      await click(done.point);
      await returnToGraph('closed');
    } else {
      await close();
    }

    const reopened = await open();
    await close();
    const expected = finish === 'apply' ? current : before.current;
    check(reopened.current.mode === expected.mode && same(methodsOf(reopened.current), methodsOf(expected)) &&
      same(reopened.properties, before.properties) &&
      (finish === 'apply' || same(valuesOf(reopened.current), valuesOf(before.current))),
    'Reopened field settings differ from the expected mode, methods or field properties');
    const success = emit('SUCCEEDED', {
      effectPossible:donePossible, output:{...editOutput, current:fieldColumns(reopened.current)},
    });
    return finish === 'apply' || fitsReply(success) ? success : budgetRefusal();
  } catch (error) {
    const uncertain = donePossible || !inGraph;
    return emit(uncertain ? 'AMBIGUOUS' : 'NOT_APPLIED', {
      output:error === fieldLimitError ? {wizard_count:0} : undefined,
      effectPossible:uncertain, cleanupComplete:inGraph,
      code:uncertain ? 'CACHING_FIELDS_UNCONFIRMED' : 'CACHING_FIELDS_UNAVAILABLE',
      message:String(error.message).slice(0, 240) + '. ' + (uncertain
        ? 'Inspect the original operation and Studio wizard before issuing another command.'
        : error === lostLinksError ? 'Prepare or activate the input source in Studio before retrying.'
          : 'Check the selected node, field names and ready schema before retrying.'),
    });
  }
}
