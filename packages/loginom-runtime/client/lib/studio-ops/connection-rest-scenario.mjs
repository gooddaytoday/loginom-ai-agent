import { validateActionParameters } from '../action-catalog.mjs';
import { openRestScenario, runRestScenario } from './connection-rest-scenario-browser.mjs';
import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario, makeStudioBrowserCode, makeStudioReceipt,
} from './shared-browser.mjs';

const key = 'connection.rest.scenario';
const id = STUDIO_ID_SCHEMA;
const identity = {
  document_id: id,
  workflow_id: id,
  action: { const: 'link_consumer' },
  source_node_id: id,
  target_node_id: id,
};
const input = studioObjectSchema({ operation_id: id, ...identity });
const output = studioObjectSchema({ ...identity, link_id: id, package_saved: { const: false } });

export const connectionRestScenarioOp = {
  tool: {
    name: 'dock_connection_rest_scenario',
    description: 'Link an existing REST reference or derived node to a free REST request connection input in the prepared root scenario. See references/studio/connections-rest-scenario.md.',
    inputSchema: input,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  action: { action_key: key, capability: key, revision: '1', timeout_ms: 60_000, output_schema: output },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    validateActionParameters(input, request);
    return prepareStudioScenario(request, context);
  },
  browserCode: task => makeStudioBrowserCode(runRestScenario, task, openRestScenario, makeStudioReceipt, key),
  validateReceipt({ parameters }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const result = outcome.output;
    if (result.action !== 'link_consumer' || result.package_saved !== false ||
      typeof result.link_id !== 'string' || !result.link_id.trim() ||
      Object.keys(identity).some(name => result[name] !== parameters[name])) {
      throw Error('REST scenario receipt differs from admitted action');
    }
  },
  redactForLog(outcome) {
    const privateKeys = new Set(['label', 'canvas_label', 'module_label', 'title', 'comment', 'path',
      'base_url', 'example_url', 'username', 'cert_path', 'key_path', 'variable', 'available_variables',
      'account', 'origin', 'pathname', 'authorization', 'packagePath']);
    const strip = value => Array.isArray(value) ? value.map(strip) : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).filter(([name]) =>
        !privateKeys.has(name) && !/secret|password|token/i.test(name))
        .map(([name, nested]) => [name, strip(nested)])) : value;
    return strip(outcome);
  },
  uncertainCode: 'REST_SCENARIO_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation and the prepared scenario before retrying or saving.',
};
