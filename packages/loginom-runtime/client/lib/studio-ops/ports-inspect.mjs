import {
  STUDIO_ID_SCHEMA,
  studioObjectSchema,
  prepareStudioScenario,
  makeStudioBrowserCode,
  makeStudioReceipt,
  makeStudioVerifyCode,
} from './shared-browser.mjs';
import {portsInspectSurface} from './ports-inspect-browser.mjs';

const actionKey = 'scenario.ports.inspect';
const browserArgs = [portsInspectSurface, makeStudioReceipt, actionKey];
const id = description => ({...STUDIO_ID_SCHEMA, description});
const identity = {
  document_id: id('Document identifier returned by workspace preparation.'),
  workflow_id: id('Active scenario identifier returned by workspace preparation.'),
  node_id: id('Native node identifier in that scenario, obtained from a workspace observation.'),
};
const suffix = {type: 'string', pattern: '^(Input|Output)_[A-Za-z][A-Za-z0-9_]*(?:-[0-9]+)?$', maxLength: 80};
const nullable = schema => ({oneOf: [schema, {const: null}]});
const bool = {type: 'boolean'};
const size = studioObjectSchema({
  width: {type: 'number', minimum: 0},
  height: {type: 'number', minimum: 0},
});
const port = studioObjectSchema({
  suffix: nullable(suffix),
  port_id: nullable(STUDIO_ID_SCHEMA),
  direction: {enum: ['input', 'output']},
  kind: {enum: ['table', 'variables', 'tree', 'connection', 'add', 'service', 'unknown']},
  side: {enum: ['left', 'right', null]},
  icon: nullable({type: 'string', maxLength: 100}),
  status: {enum: ['error', 'warning', 'inactive', 'active', null]},
  optional: nullable(bool),
  no_automapping: nullable(bool),
  svg_size: nullable(size),
  rendered_size: nullable(size),
});
const menuSchema = studioObjectSchema({
  port_suffix: suffix,
  port_id: STUDIO_ID_SCHEMA,
  left_click_opened_menu: {enum: [false, null]},
  tooltip_optionality: {enum: ['required', 'optional', null]},
  items: {type: 'array', maxItems: 40, items: studioObjectSchema({
    id: {type: 'string', pattern: '^mni[A-Za-z0-9_]{1,61}$'},
    enabled: bool,
    main: bool,
  })},
});

export const portsInspectOp = {
  mutates_package: false,
  tool: {
    name: 'dock_ports_inspect',
    description: 'Inspect visible ports and SVG indicators of one node in the prepared Studio scenario. Optionally read the menu of one ordinary port without running its commands. See references/studio/ports-inspect.md.',
    inputSchema: studioObjectSchema({
      operation_id: id('Unique identifier for this inspection.'),
      ...identity,
      port_suffix: {...suffix, description: 'Optional exact visible port suffix, such as Input_Data-0, for menu and input tooltip inspection. Omit for passive SVG inspection.'},
    }, ['operation_id', ...Object.keys(identity)]),
    annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false},
  },
  action: {
    action_key: actionKey, revision: '1', capability: actionKey, timeout_ms: 10_000,
    output_schema: studioObjectSchema({
      ...identity,
      node_frame: studioObjectSchema({
        stroke: nullable({type: 'string', pattern: '^#[a-f0-9]{6}$'}),
        selected: nullable(bool),
        status: {enum: ['inactive', 'active', 'error', null]},
      }),
      ports: {type: 'array', maxItems: 128, items: port},
      menu: nullable(menuSchema),
      package_saved: {const: false},
    }),
  },
  enabled: ({userProfile}) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    try {
      return prepareStudioScenario(request, context, {writable: false});
    } catch (error) {
      throw Error(error.message + '. Run dock_prepare for the active scenario and use its current document and workflow IDs.');
    }
  },
  browserCode: task => makeStudioBrowserCode(runPortsInspect, task, ...browserArgs),
  verifyCode: task => makeStudioVerifyCode(runPortsInspect, task, ...browserArgs),
  validateReceipt({parameters}, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const {menu, ports} = outcome.output;
    if (Object.keys(identity).some(key => outcome.output[key] !== parameters[key])
      || menu?.port_suffix !== parameters.port_suffix
      || (menu && !ports.some(port => port.suffix === menu.port_suffix && port.port_id === menu.port_id)))
      throw Error('The port inspection belongs to a different scenario or node');
  },
  uncertainCode: 'PORTS_INSPECT_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation_id.',
};

async function runPortsInspect(page, task, runtime, poll, evaluate, surface, receipt, actionKey) {
  const {port_suffix, ...identity} = task.parameters;
  const read = (step, extra) => evaluate(page, task, runtime, surface, {
    step, node_id: identity.node_id, port_suffix, operationId: task.operationId, source: task.sourceOperation, ...extra,
  });
  if (task.verifyOnly) {
    const outcome = await read('verify', {verifyCleanupOnly: task.verifyCleanupOnly});
    return receipt(task, {actionKey, ...outcome});
  }
  const reason = error => String(error?.message ?? error).split('\n', 1)[0].replace(/^page\.evaluate: (?:Error: )?/, '');
  const refuse = (message, cleanupComplete) => ({
    status: 'NOT_APPLIED', code: 'PORTS_INSPECT_UNAVAILABLE', cleanupComplete,
    message, output: {package_saved: false},
  });
  const closeMenu = async () => {
    await read('hide');
    await poll(page, task.deadline, () => read('closed'), {label: 'closure of the inspected port menu'});
  };
  let observed = false;
  let cleanupComplete = true;
  let outcome;
  try {
    const {target, point, ...snapshot} = await read('observe');
    observed = true;
    let menu = null;
    if (target) {
      await page.mouse.move(point.x, point.y);
      let tooltip = null;
      if (target.direction === 'input') {
        const until = Date.now() + 1_000;
        ({tooltip} = await poll(page, task.deadline - 2_500, async () => {
          const value = await read('tooltip', {point});
          return value || Date.now() >= until ? {tooltip: value} : null;
        }, {label: 'the target input tooltip observation'}));
      }
      const testLeft = target.kind === 'table' && target.direction === 'input';
      if (testLeft) {
        const left = await read('point');
        cleanupComplete = false;
        await page.mouse.click(left.x, left.y, {button: 'left'});
        const until = Date.now() + 300;
        const unexpectedMenu = await poll(page, task.deadline - 2_500, async () => {
          if (await read('left_menu')) return {opened: true};
          return Date.now() >= until ? {opened: false} : null;
        }, {label: 'the single left click observation'});
        if (unexpectedMenu.opened)
          throw Error('A single left click unexpectedly opened a port menu. Inspect the input in Studio before retrying');
        cleanupComplete = true;
      }
      const right = await read('point');
      cleanupComplete = false;
      await page.mouse.click(right.x, right.y, {button: 'right'});
      const items = await poll(page, Math.min(task.deadline - 1_000, Date.now() + 1_500), () => read('menu'),
        {label: 'the target port menu'});
      await closeMenu();
      cleanupComplete = true;
      menu = {
        port_suffix, port_id: target.port_id, left_click_opened_menu: testLeft ? false : null,
        tooltip_optionality: tooltip, items,
      };
    }
    outcome = {status: 'SUCCEEDED', output: {...identity, ...snapshot, menu}};
  } catch (error) {
    let message = reason(error) + '. Restore the prepared canvas, clear overlays and verify the visible node or port before retrying.';
    if (!cleanupComplete) {
      try {
        await closeMenu();
        cleanupComplete = true;
      } catch (cleanupError) {
        message += ' Menu cleanup could not be confirmed. ' + reason(cleanupError) + '.'
          + ' Return to the original prepared canvas and close any open menu. Inspect the original operation, observe the workspace and recover with accept_observed_state.';
      }
    }
    outcome = refuse(message, cleanupComplete);
  }
  if (observed) {
    try {
      await read('finish', {outcome});
    } catch (error) {
      outcome = refuse((outcome.message ? outcome.message + ' ' : '') +
        'The inspection result could not be retained in the prepared canvas. ' + reason(error), cleanupComplete);
    }
  }
  return receipt(task, {actionKey, ...outcome});
}
