const cluster = {name: 'Cluster', label: 'Номер кластера', type: 'integer'};
const node = {name: 'Node', label: 'Номер узла', type: 'integer'};
const distance = {name: 'Distance', label: 'Расстояние до узла', type: 'real'};

export async function readSonnOutputs(channel, read, context, configuration) {
  const partition = [cluster, node, distance, ...configuration.fields];
  const coordinates = [node, cluster, ...configuration.fields.filter(field => field.usage_type === 3)];
  const schemas = [partition, coordinates];
  const ports = [];

  for (const port of read.ports) {
    const {output} = await channel.readOutputPort({
      port,
      execution: context.portExecution,
      sampleRows: read.sample_rows,
      requireExactNumbers: read.require_exact_numbers,
    });
    if (output.port !== port || !output.port_guid) throw Error('SONN: output port identity differs');
    if (!output.fresh || output.freshness_basis !== 'completed_execution_port_source' ||
      output.execution_id !== context.execution.execution_id)
      throw Error('SONN: both outputs must belong to the completed execution');
    if (ports.some(previous => previous.port_guid === output.port_guid))
      throw Error('SONN: results must come from distinct native ports');

    const schema = schemas[port];
    if (!schema || output.schema.length !== schema.length ||
      !schema.every((field, index) => ['name', 'label', 'type'].every(key => field[key] === output.schema[index][key]))) {
      throw Error('SONN: output columns differ from the native schema for port ' + port
        + '; observed=' + JSON.stringify(output.schema.map(({name, label, type}) => ({name, label, type})))
        + ' expected=' + JSON.stringify(schema ? schema.map(({name, label, type}) => ({name, label, type})) : null));
    }
    if (port === 1 && output.row_count !== configuration.size_x)
      throw Error('SONN: coordinates row count differs from size_x');
    ports.push(output);
  }

  return {
    verified: true,
    cleanup_complete: true,
    effect_possible: true,
    status: ports.every(port => port.sample_complete) ? 'complete' : 'partial',
    execution_id: context.execution.execution_id,
    evidence_ref: context.receipt_id,
    ports,
  };
}
