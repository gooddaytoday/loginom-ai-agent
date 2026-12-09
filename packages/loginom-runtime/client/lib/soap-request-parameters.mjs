import {validateImportSource} from './storage-policy.mjs';

const text=(maxLength=256)=>({type:'string',minLength:1,maxLength});
const object=(properties,required=Object.keys(properties))=>({type:'object',additionalProperties:false,properties,required});
const list=(items,maxItems=64)=>({type:'array',maxItems,items});
const choice=(...values)=>({type:'string',enum:values});
const comment=maxLength=>({type:'string',maxLength,pattern:'^[^\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]*$'});
const requestKinds=['per_row','group_by_id','no_input'];
const timezones=['omit','omit_date','always'];
const headerPattern="^[!#$%&'*+.^_`|~0-9A-Za-z-]+$";
const headerToken=new RegExp(headerPattern);
const fields=list(text(512));
const describedChoice=(values,description)=>({type:'string',enum:values,description});
const flag=description=>({type:'boolean',description});
const setting=(properties,description,required=[])=>({...object(properties,required),description});
export const soapResponseSchema=setting({
 default_time_zone:setting({
  mode:describedChoice(['unset','named'],'Use the native empty setting or select an exact zone from the Loginom list.'),
  zone_id:{...text(),description:'Exact zone value or label from the list. Required only in named mode.'},
 },'Zone for SOAP date/time values without an offset.', ['mode']),
 repeat_parent_values:flag('Repeat single parent values across child rows. False leaves them on the first row.'),
 xsd_validation:describedChoice(['relaxed','strict'],'Relaxed parsing or full response validation against the WSDL XSD.'),
 composite_names:flag('Use compound technical names for XML output fields.'),
 composite_labels:flag('Use XML paths in output labels. False uses leaf labels.'),
 label_separator:describedChoice(['dot','pipe','space','hyphen','underscore'],'Separator for enabled composite labels.'),
},'Response and fault parsing. Unspecified fields retain their settings.');
export const soapDiagnosticsSchema=setting({
 produce_error_descriptions:flag('Include ErrorDesc on port 2. ErrorCode remains available.'),
 produce_raw_output:flag('Include RawOutput for the server response on port 2.'),
 overall_timeout:setting({
  mode:describedChoice(['default','seconds'],'Clear the native timeout or set an explicit number of seconds.'),
  seconds:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER,description:'Positive whole seconds. Required only in seconds mode.'},
 },'Time limit for the entire SOAP request.', ['mode']),
 simulation:setting({
  mode:describedChoice(['live','file'],'Call the service or parse a SOAP XML response file.'),
  file_path:{...text(2048),description:'Absolute Loginom storage file path. Required only in file mode.'},
 },'Choose a live SOAP response or an uploaded response file.', ['mode']),
 request_dump:setting({
  mode:describedChoice(['disabled','directory'],'Disable recording or save requests to an existing directory.'),
  directory_path:{...text(2048),description:'Absolute Loginom storage directory path. Required only in directory mode.'},
 },'Record generated requests, including during file simulation.', ['mode']),
},'Port 2, request timeout, simulation and recording. Unspecified fields retain their settings.');
const soapVersion=choice('soap_1_1','soap_1_2');
const operation=object({service:text(),port:text(),binding:text(),name:text(),soap_version:soapVersion},['service','port','binding','name']);
const fileRef=object({kind:choice('storage','verified_delivery'),server_source_ref:text(128),artifact_id:text(128),upload_operation_id:text(128)},['kind']);
const fileSource=object({kind:choice('file'),source:fileRef});
const wsdlSource=object({kind:choice('url','file'),url:text(2048),source:fileRef},['kind']);
const switchSource=source=>object({mode:choice('off','on'),source},['mode']);
const connection=object({
 name:text(120),
 wsdl_url:{...text(2048),description:'Optional legacy HTTPS URL. For a WSDL file set wsdl.kind to file and omit wsdl_url.'},
 wsdl:{...wsdlSource,description:'Main WSDL from an HTTP(S) URL or a verified file.'},
 reserve_wsdl:switchSource(wsdlSource),
 wsdl_xslt:switchSource(fileSource),
 label:object({mode:choice('automatic','custom'),text:text(5000)},['mode']),
 comment:comment(100000),
},['name']);
export const soapRequestParametersSchema=object({soap:{...object({
 connection,
 operation:{...operation,description:'Exact WSDL names. Defaults to soap_1_1.'},
 request:object({kind:{type:'string',enum:requestKinds},group_field:{...text(),description:'Technical name of a String or Integer column on table input 0. Group adjacent equal IDs without converting their type.'},timezone:{type:'string',enum:timezones,description:'Request Date/Time serialization. omit = no timezone; omit_date = omit only for Date; always = include for Date and DateTime. Omission retains native setting.'}},['kind']),
 input_mapping:{...list(object({path:text(512),field:text()})),description:'Complete input mapping: WSDL path to technical input field; [] for a parameterless operation.'},
 output_fields:{...fields,description:'Select response leaves by WSDL path, in native tree order. Use > between path segments, e.g. ListCountriesResponse>Country>Code.'},
 fault_fields:{...fields,description:'Select SOAP fault leaves by WSDL path (e.g. Fault>faultstring). [] clears. Omit to keep selection.'},
 headers:{...list(object({name:{...text(128),pattern:headerPattern},value:{type:'string',maxLength:2048,pattern:'^[^\\u0000-\\u001f\\u007f]*$'}}),32),description:'Replace custom literal HTTP headers. [] clears. Omit to retain. No credential or SOAP transport headers.'},
 response:soapResponseSchema,diagnostics:soapDiagnosticsSchema,
 comment:{...comment(100000),description:'Node Markdown comment. Empty clears it.'},
 log_row_count:{type:'boolean',description:'Log output row counts on node activation.'},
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
 }else if(schema.type==='boolean'){
  need(typeof value==='boolean',path+' must be a boolean');
 }else if(schema.type==='integer'){
  need(Number.isSafeInteger(value)&&value>=schema.minimum&&value<=schema.maximum,path+' must be a positive safe integer');
 }else{
  const pattern=schema.pattern?new RegExp(schema.pattern):/^[^\x00-\x1f\x7f]*$/;
  need(typeof value==='string'&&value.length<=(schema.maxLength??512)&&(!schema.minLength||value.trim().length>0)&&pattern.test(value),path+' must be a bounded string');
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
 const {connection,request:settings,input_mapping,output_fields,fault_fields,headers,response,diagnostics}=soap;
 for(const [group,config,key,mode] of [
  ['response.default_time_zone',response?.default_time_zone,'zone_id','named'],
  ['diagnostics.overall_timeout',diagnostics?.overall_timeout,'seconds','seconds'],
  ['diagnostics.simulation',diagnostics?.simulation,'file_path','file'],
  ['diagnostics.request_dump',diagnostics?.request_dump,'directory_path','directory'],
 ]){
  if(config)need((config[key]!==undefined)===(config.mode===mode),'parameters.soap.'+group+'.'+key+' is required and only allowed in '+mode+' mode');
 }
 need(response?.label_separator===undefined||response.composite_labels!==false,
  'parameters.soap.response.label_separator requires enabled composite labels');
 for(const [key,path] of [['simulation.file_path',diagnostics?.simulation?.file_path],['request_dump.directory_path',diagnostics?.request_dump?.directory_path]]){
  if(path===undefined)continue;
  const absolute=key==='request_dump.directory_path'?path.replace(/\/$/,''):path;
  need(/^\/(?:[^/\\]+\/)*[^/\\]+$/.test(absolute)&&absolute.split('/').every(part=>part!=='.'&&part!=='..'),
   'parameters.soap.diagnostics.'+key+' must be an absolute Loginom storage path without traversal');
 }
 need(request.finish!=='close','explicit SOAP settings require finish done or execute');
 need(connection.wsdl_url===undefined||connection.wsdl===undefined,'choose connection.wsdl or connection.wsdl_url');
 if(connection.wsdl_url!==undefined){
  const url=URL.parse(connection.wsdl_url);
  need(url?.protocol==='https:'&&!url.username&&!url.password&&!url.hash,
   'connection.wsdl_url must be an HTTPS URL without credentials or fragment. For a file use connection.wsdl with kind=file and a verified source.');
 }
 for(const key of ['reserve_wsdl','wsdl_xslt']){
  const setting=connection[key];
  if(!setting)continue;
  if(setting.mode==='on')need(setting.source,key+' mode on requires a source');
  else need(setting.source===undefined,key+' mode off must omit source');
 }
 for(const source of [connection.wsdl,connection.reserve_wsdl?.source,connection.wsdl_xslt?.source]){
  if(!source)continue;
  if(source.kind==='file'){
   need(source.url===undefined,'file source must omit url');
   validateImportSource(source.source);
  }else{
   const url=typeof source.url==='string'&&URL.parse(source.url);
   need(source.source===undefined&&url&&['http:','https:'].includes(url.protocol)&&!url.username&&!url.password&&!url.hash,
    'WSDL requires an HTTP(S) URL without credentials or fragment');
  }
 }
 if(connection.label)need((connection.label.mode==='custom')===(connection.label.text!==undefined),
  'custom connection label requires text; automatic label must omit text');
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
