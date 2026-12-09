const text=(maxLength=256)=>({type:'string',minLength:1,maxLength});
const object=(properties,required=Object.keys(properties))=>({type:'object',additionalProperties:false,properties,required});
const list=(items,maxItems=64)=>({type:'array',maxItems,items});
const requestKinds=['per_row','group_by_id','no_input'];
const timezones=['omit','omit_date','always'];
const headerPattern="^[!#$%&'*+.^_`|~0-9A-Za-z-]+$";
const headerToken=new RegExp(headerPattern);
const fields=list(text(512));
const operation=object({service:text(),port:text(),binding:text(),name:text()});
export const soapRequestParametersSchema=object({soap:{...object({
 connection:{...object({name:text(120),wsdl_url:{...text(2048),description:'HTTPS WSDL URL without credentials. Required for a new connection.'}},['name']),description:'Named SOAP service in the same module. Reuse requires the same WSDL.'},
 operation:{...operation,description:'Exact WSDL SOAP 1.1 service, port, binding and operation name.'},
 request:object({kind:{type:'string',enum:requestKinds},group_field:{...text(),description:'Technical name of a String or Integer column on table input 0. Group adjacent equal IDs without converting their type.'},timezone:{type:'string',enum:timezones,description:'Request Date/Time serialization. omit = no timezone; omit_date = omit only for Date; always = include for Date and DateTime. Omission retains native setting.'}},['kind']),
 input_mapping:{...list(object({path:text(512),field:text()})),description:'Complete input mapping: WSDL path to technical input field; [] for a parameterless operation.'},
 output_fields:{...fields,description:'Select response leaves by WSDL path, in native tree order. Use > between path segments, e.g. ListCountriesResponse>Countries>Country>Code.'},
 fault_fields:{...fields,description:'Select SOAP fault leaves by WSDL path (e.g. Fault>faultstring). [] clears. Omit to keep selection.'},
 headers:{...list(object({name:{...text(128),pattern:headerPattern},value:{type:'string',maxLength:2048,pattern:'^[^\\u0000-\\u001f\\u007f]*$'}}),32),description:'Replace custom literal HTTP headers. [] clears. Omit to retain. No credential or SOAP transport headers.'},
 },['connection','operation','request','input_mapping','output_fields']),description:'Native SOAP settings. Existing node with parameters:{} executes saved settings.'}},[]);

const need=(ok,message)=>{if(!ok)throw Error('SOAP request: '+message);};
function shape(value,schema,path){
 if(schema.type==='object'){
  need(value&&typeof value==='object'&&!Array.isArray(value),path+' must be an object');
  for(const key of Object.keys(value)){
   need(Object.hasOwn(schema.properties,key),path+'.'+key+' is unsupported in stage 1');
   shape(value[key],schema.properties[key],path+'.'+key);
  }
  for(const key of schema.required)need(Object.hasOwn(value,key),path+'.'+key+' is required');
 }else if(schema.type==='array'){
  need(Array.isArray(value)&&value.length<=schema.maxItems,path+' must be a bounded list');
  value.forEach((v,i)=>shape(v,schema.items,path+'['+i+']'));
 }else{
  need(typeof value==='string'&&value.length<=(schema.maxLength??512)&&(!schema.minLength||value.trim().length>0)&&!/[\x00-\x1f\x7f]/.test(value),path+' must be a bounded single-line string');
  need(!schema.enum||schema.enum.includes(value),path+' must be one of '+schema.enum?.join(', '));
 }
}
export function validateSoapRequestParameters(parameters,mode,request){
 need(mode==='operation','only operation mode is supported');
 shape(parameters,soapRequestParametersSchema,'parameters');
 need(request.inputs.length<=1&&request.inputs.every(i=>i.input===0),'only data table input 0 is supported');
 need(!request.variable_inputs?.length,'SOAP variable inputs are outside stage 1');
 need(!request.mappings.length,'use parameters.soap.input_mapping, output_fields and fault_fields for SOAP mappings');
 need(request.read.ports.every(p=>[0,1,2].includes(p)),'output ports are 0 data, 1 fault and 2 diagnostics');
 const soap=parameters.soap;
 if(!soap){
  need(request.target.kind==='existing'&&!request.inputs.length&&request.finish==='execute','a new or edited node requires parameters.soap; an empty patch only executes the saved node');
  return;
 }
 const {connection,operation,request:settings,input_mapping,output_fields,fault_fields,headers}=soap;
 need(request.finish!=='close','explicit SOAP settings require finish done or execute');
 if(connection.wsdl_url!==undefined){
  const url=URL.parse(connection.wsdl_url);
  need(url?.protocol==='https:'&&!url.username&&!url.password&&!url.hash,'connection.wsdl_url must be an HTTPS URL without credentials or fragment');
 }
 need(![operation.port,operation.binding].some(name=>/(?:soap|^)[_.-]?1[_.-]?2$/i.test(name)),'SOAP 1.2 is unsupported in stage 1');
 need(settings.kind!=='group_by_id'||settings.group_field,'group_by_id requires request.group_field');
 need(settings.kind==='group_by_id'||settings.group_field===undefined,'request.group_field is only allowed with group_by_id');
 if(settings.kind==='no_input')need(!request.inputs.length&&!input_mapping.length,'no_input requires no table input or input mapping');
 if(settings.kind!=='no_input')need(request.target.kind!=='new'||request.inputs.length===1,'per_row and group_by_id require one table input');
 for(const [list,name] of [[input_mapping.map(item=>item.path),'input_mapping'],[output_fields,'output_fields'],[fault_fields??[],'fault_fields']])
  need(new Set(list).size===list.length,name+' paths must be unique');
 const names=new Set();
 for(const header of headers??[]){
  const name=header.name.toLowerCase();
  need(headerToken.test(name)&&!names.has(name),'headers require unique HTTP token names');
  need(!/^(?:soapaction|host|content-type|content-length|connection|transfer-encoding|cookie|set-cookie|(?:proxy-)?authorization)$/.test(name)&&!/(?:^|-)(?:api-?key|token|secret|password|auth)(?:-|$)/.test(name),'credential and SOAP transport headers are unsupported in stage 1');
  names.add(name);
 }
}
