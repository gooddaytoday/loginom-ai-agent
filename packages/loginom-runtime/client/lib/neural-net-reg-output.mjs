import {alignReadSchema} from './node-read-contract.mjs';
import {requireNeuralNetReg} from './neural-net-reg-parameters.mjs';

export async function readNeuralNetRegPredictions(channel, read, context, fields) {
  const target = fields.find(field => field.usage_type === 4);
  requireNeuralNetReg(target, 'verified target column required');
  const prediction = {...target, name:target.name + '_predicted', label:target.label + '|Прогноз'};
  const {output} = await channel.readOutputPort({
    port:0, execution:context.portExecution, sampleRows:read.sample_rows, requireExactNumbers:read.require_exact_numbers,
  });
  const aligned = alignReadSchema(output.schema, [prediction, ...fields]);
  const sourceNames = output.schema.filter(field => field.name !== prediction.name).map(field => field.name);
  requireNeuralNetReg(sourceNames.every((name, index) => name === fields[index].name),
    'prediction output changed the order of the incoming columns');
  output.schema = output.schema.map((field, index) => ({...field, data_kind:aligned[index].data_kind}));
  return {
    verified:true, cleanup_complete:true, effect_possible:true, status:output.sample_complete ? 'complete' : 'partial',
    execution_id:context.execution.execution_id, evidence_ref:context.receipt_id, ports:[output],
  };
}
