import { validateActionParameters } from '../action-catalog.mjs';
import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario, makeStudioBrowserCode, makeStudioReceipt,
} from './shared-browser.mjs';
import { bindKafkaScenario, runKafkaScenario, kafkaAddressProof, kafkaPortProof } from './connection-kafka-scenario-browser.mjs';

const key = 'connection.kafka.scenario';
const identity = {
  document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, action: { enum: ['inspect', 'link'] },
  source_node_id: STUDIO_ID_SCHEMA, target_node_id: STUDIO_ID_SCHEMA, consumer: { enum: ['import', 'export'] },
  connection_id: STUDIO_GUID_SCHEMA,
};
const inputSchema = studioObjectSchema({
  operation_id: STUDIO_ID_SCHEMA, ...identity, brokers: { type: 'string', minLength: 1, maxLength: 2048 },
});
const output = studioObjectSchema({
  ...identity, link_id: STUDIO_ID_SCHEMA, output_port: { const: 'Output_Connection-0' },
  input_port: { const: 'Input_Connection-0' }, address_verified: { const: true },
  activation_available: { type: 'boolean' }, package_saved: { const: false },
});

export const connectionKafkaScenarioOp = {
  tool: {
    name: 'dock_connection_kafka_scenario',
    description: 'Inspect or link a Kafka reference to the connection input of an existing Kafka import or export. Supply the reference and node IDs, expected definition GUID and broker address. Export needs its data input ready. Verify the address in the consumer wizard without saving.',
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  action: { action_key: key, revision: '1', capability: key, timeout_ms: 60_000, output_schema: output },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    validateActionParameters(inputSchema, request);
    if (request.source_node_id === request.target_node_id ||
        !/^\{?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}?$/i.test(request.connection_id) ||
        request.connection_id.startsWith('{') !== request.connection_id.endsWith('}') ||
        !request.brokers.trim() || request.brokers.trim() === 'Нет подключения' ||
        !/^[\p{L}\p{N}\[\]:.,_% -]+$/u.test(request.brokers)) {
      throw Error('KAFKA_SCENARIO_INVALID_ARGUMENTS');
    }
    const prepared = prepareStudioScenario(request, context);
    const { brokers, ...parameters } = prepared.parameters;
    return { ...prepared, parameters };
  },
  browserCode: task => makeStudioBrowserCode(runKafkaScenario, task, bindKafkaScenario, makeStudioReceipt, key,
    kafkaAddressProof, kafkaPortProof),
  validateReceipt({ parameters }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    if (Object.keys(identity).some(name => parameters[name] !== outcome.output[name])) {
      throw Error('Kafka scenario receipt differs from admitted action');
    }
  },
  uncertainCode: 'KAFKA_SCENARIO_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation and consumer wizard before retrying or saving.',
};
