import {requireTreeCalculator} from './trees-calculatortree-parameters.mjs';

const need = requireTreeCalculator;

export function treeCalculatorConfigurationReadback({node, phases, operation_id}) {
  const receipts = ['configure', 'node_finish', 'output_mapping', 'finish'].map(name => {
    const matches = phases.filter(phase => phase.phase === name);
    const receipt = matches[0];
    need(matches.length === 1 && receipt.status === 'verified' && receipt.receipt_id === operation_id + ':' + name
      && receipt.value?.verified === true && receipt.value.cleanup_complete === true, 'Verified tree calculator ' + name + ' receipt required');
    return receipt;
  });
  const [configured, committed, , finished] = receipts;
  const settings = configured.value.configuration;
  need(settings?.verified === true && ['document_id', 'workflow_id', 'node_id'].every(key => settings.node_context?.[key] === node[key]),
    'Tree calculator readback owner changed');
  need(configured.value.validation?.status === 'accepted_by_loginom_next'
    && committed.value.settings_applied === true && finished.value.settings_applied === true,
  'Tree calculator readback requires native validation and commit');
  return {
    kind: 'tree_calculator', mode: 'javascript', scope: 'observed_before_verified_finish',
    values_are: 'observed_ui_values', node: structuredClone(node),
    receipt_ids: receipts.map(receipt => receipt.receipt_id), package_persistence_verified: false,
    expressions: settings.expressions,
  };
}

export function treeCalculatorOutput(output, executionId) {
  need(output?.port_kind === 'tree' && output.port === 0, 'Tree calculator output 0 must be a native tree');
  need(typeof executionId === 'string' && executionId && output.fresh === true && output.execution_id === executionId
    && output.freshness_basis === 'completed_execution_port_source' && output.port_guid,
  'Tree calculator requires a fresh native output from the owned execution');
  const tree = output.tree;
  need(output.sample_complete === true && tree?.complete === true && tree.schema?.[0]?.path === ''
    && Array.isArray(tree.instances) && tree.instances.length === tree.node_count,
  'Tree calculator requires a complete native tree');
  return output;
}
