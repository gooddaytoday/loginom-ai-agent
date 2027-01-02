const field={type:'string',minLength:1,maxLength:128};
const roles={
 input_fields:{type:'array',items:field,minItems:2,maxItems:2,uniqueItems:true,description:'Two continuous Integer or Real predictor names.'},
 target_field:{...field,description:'One discrete String target by technical name.'},
};
const training={
 seed:{type:'integer',minimum:1,maximum:2147483647,description:'Fixed positive Random seed.'},
 restarts:{type:'integer',minimum:1,maximum:2147483647,description:'Number of fresh training restarts.'},
 regularization:{type:'number',minimum:0,maximum:100,description:'Native regularization coefficient.'},
 max_epochs:{type:'integer',minimum:1,maximum:2147483647,description:'Positive training epoch limit.'},
};
const object=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
export const neuralNetClassParametersSchema=object({
 neural_net:{...object({...roles,...training},Object.keys(roles)),
  description:'Manual mode needs all training settings. Apply uses only the saved model and expected field names.'},
});
export const neuralNetClassFitParametersSchema=object({neural_net:object({...roles,...training})});
export const neuralNetClassApplyParametersSchema=object({neural_net:object(roles)});

const need=(valid,message)=>{if(!valid)throw Error('NeuralnetClass: '+message);};
const name=value=>typeof value==='string'&&value.trim().length>0&&value.length<=128;
const positive=value=>Number.isSafeInteger(value)&&value>=1&&value<=2147483647;

export function validateNeuralNetClassParameters(parameters,mode,request){
 need(['manual','apply'].includes(mode),'use manual to configure/train or apply to run a saved model');
 need(parameters&&Object.keys(parameters).length===1&&parameters.neural_net,'use parameters.neural_net');
 const p=parameters.neural_net,keys=Object.keys(mode==='apply'?roles:{...roles,...training});
 need(typeof p==='object'&&!Array.isArray(p)&&Object.keys(p).length===keys.length&&keys.every(key=>Object.hasOwn(p,key)),
  mode==='apply'?'apply accepts only input_fields and target_field':'manual requires input_fields, target_field, seed, restarts, regularization and max_epochs');
 need(Array.isArray(p.input_fields)&&p.input_fields.length===2&&p.input_fields.every(name)&&name(p.target_field)
  &&new Set([...p.input_fields,p.target_field].map(value=>value.toLowerCase())).size===3,'two distinct predictor names and one distinct target are required');
 if(mode==='manual')need(positive(p.seed)&&positive(p.restarts)&&positive(p.max_epochs)
  &&Number.isFinite(p.regularization)&&p.regularization>=0&&p.regularization<=100,'positive seed, restarts and max_epochs, and regularization in 0..100 are required');
 need(request.mappings.length===0&&!(request.variable_inputs?.length)&&!(request.bindings?.length),'mapping overrides and variable bindings are outside stage 1');
 need(request.read.ports.every(port=>port===0)&&(request.read.variable_ports??[]).every(port=>port===0),
  'read prediction table 0 and Summary variable port 0');
 if(mode==='apply')need(request.target.kind==='existing'&&request.target.label===undefined&&request.target.position===undefined
  &&request.inputs.length===0&&request.finish==='execute',
  'apply requires an unchanged existing trained node and finish execute');
 else need(request.target.kind==='new'?request.inputs.length===1&&request.inputs[0].input===0:request.inputs.length===0,
  'connect input 0 on creation and preserve the existing input link on retrain');
}

export function resolveNeuralNetClassRoles(p,fields){
 need(Array.isArray(fields)&&new Set(fields.map(f=>f.name.toLowerCase())).size===fields.length,'complete unique input fields required');
 for(const predictor of p.input_fields){
  const field=fields.find(f=>f.name===predictor);
  need(field&&['integer','real'].includes(field.type)&&field.data_kind==='Непрерывный',
   'predictor must be an observed continuous numeric field: '+predictor);
 }
 const target=fields.find(f=>f.name===p.target_field);
 need(target?.type==='string'&&target.data_kind==='Дискретный','target must be an observed discrete String field');
 return fields.map(field=>({...field,usage_type:field.name===p.target_field?4:p.input_fields.includes(field.name)?3:0}));
}
