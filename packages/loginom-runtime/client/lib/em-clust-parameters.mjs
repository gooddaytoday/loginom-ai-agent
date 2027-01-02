const requireValue = (valid,message)=>{
 if(!valid) throw Error('EM clustering: '+message);
};

export function validateEmClustParameters(parameters,mode,request) {
 requireValue(parameters && typeof parameters==='object' && !Array.isArray(parameters),'parameters must be an object');
 requireValue(request.read.ports.every(port=>port===0 || port===1),'read assignments (0) or centers (1)');
 requireValue(!request.variable_inputs?.length && !request.read.variable_ports?.length,'only tabular ports are supported');
 if(mode==='apply') {
  requireValue(Object.keys(parameters).length===0,'apply requires parameters:{} to preserve saved settings');
  requireValue(request.target.kind==='existing' && request.finish==='execute','apply requires an existing node and finish execute');
  requireValue(request.inputs.length===0 && request.mappings.length===0,'apply requires unchanged links and mappings');
  return;
 }
 requireValue(mode==='fixed','choose fixed or apply for this slice');
 const {features,clusters,seed,normalization,independent_variables,median_modification} = parameters;
 requireValue(Object.keys(parameters).every(key=>['features','clusters','seed','normalization','independent_variables','median_modification'].includes(key)),
  'unsupported parameter in fixed mode');
 requireValue(request.target.kind==='existing' || features!==undefined && clusters!==undefined,'new nodes require features and clusters');
 if(features!==undefined) {
  requireValue(Array.isArray(features) && features.length>0 && features.length<=128 && features.every(field=>
   field && Object.keys(field).sort().join(',')==='kind,name' && field.kind==='input_field' &&
    typeof field.name==='string' && field.name.length>0 && field.name.length<=128) &&
   new Set(features.map(field=>field.name)).size===features.length,'features must be distinct input_field names');
 }
 requireValue(clusters===undefined || Number.isSafeInteger(clusters) && clusters>=2,'clusters must be an integer of at least 2');
 requireValue(seed===undefined || Number.isSafeInteger(seed) && seed>0 && seed<=2147483647,'seed must be a positive integer up to 2147483647');
 requireValue(normalization===undefined || normalization==='none','normalization is limited to none in this slice');
 requireValue(independent_variables===undefined || independent_variables===true,'independent variables must be enabled');
 requireValue(median_modification===undefined || median_modification===false,'median modification must be disabled');
 requireValue(request.inputs.length<=1 && request.inputs.every(link=>link.input===0) &&
  (request.target.kind==='existing' || request.inputs.length===1),'one table input at port 0 is required');
 requireValue(request.mappings.length===0,'custom port mappings are outside this slice');
}
