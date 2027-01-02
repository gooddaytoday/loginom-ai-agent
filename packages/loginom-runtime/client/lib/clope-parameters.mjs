const roleKeys=['transaction_field','item_field'];

export function validateClopeParameters(parameters,mode,request){
 if(request.mappings.length||request.read.ports.some(port=>port!==0&&port!==1))
  throw Error('CLOPE supports native table outputs 0 and 1 without mapping overrides');
 if(mode==='apply'){
  if(Object.keys(parameters).length||request.target.kind!=='existing'||request.inputs.length||request.finish!=='execute'||request.target.label!==undefined)
   throw Error('CLOPE apply requires the existing trained node, parameters:{}, no graph or mapping edits, and finish:execute');
  return;
 }
 if(mode!=='clope'||Object.keys(parameters).some(key=>![...roleKeys,'repulsion'].includes(key)))
  throw Error('CLOPE supports only transaction_field, item_field and repulsion in training mode');
 if(request.inputs.length>1||request.inputs.some(link=>link.input!==0)||request.target.kind==='new'&&request.inputs.length!==1)
  throw Error('CLOPE requires the main table input 0; the auxiliary input is outside this slice');
 for(const key of roleKeys){
  const name=parameters[key];
  if(name===undefined&&request.target.kind==='existing')continue;
  if(typeof name!=='string'||!name.length||name.length>128)
   throw Error('CLOPE requires exact technical names for the transaction and item fields');
 }
 if(parameters.transaction_field!==undefined&&parameters.transaction_field===parameters.item_field)
  throw Error('CLOPE transaction and item fields must differ');
 const value=parameters.repulsion;
 if(value!==undefined&&(!Number.isFinite(value)||value<1||value>4))
  throw Error('CLOPE repulsion must be a number from 1 to 4');
}

export function validateClopeFields(parameters,fields){
 for(const key of roleKeys){
  const name=parameters[key];
  if(name!==undefined&&!fields.some(field=>field.name===name&&field.type==='string'&&field.data_kind==='Дискретный'))
   throw Error('CLOPE transaction and item roles require discrete string fields');
 }
}
