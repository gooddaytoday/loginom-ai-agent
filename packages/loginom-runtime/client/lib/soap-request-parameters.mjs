import {requireStorageDestination,validateImportSource} from './storage-policy.mjs';

const text=(maxLength=256)=>({type:'string',minLength:1,maxLength});
const object=(properties,required=Object.keys(properties))=>({type:'object',additionalProperties:false,properties,...(required.length?{required}:{})});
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
  mode:choice('unset','named'),
  zone_id:{...text(),description:'Native zone ID or label in named mode.'},
 },'Zone for SOAP date/time values without an offset.', ['mode']),
 repeat_parent_values:flag('Defaults on. Set false only for a request to keep parent values on the first child row.'),
 xsd_validation:describedChoice(['relaxed','strict'],'Defaults to relaxed. Use strict only if requested.'),
 composite_names:flag('Defaults off. Enable only if compound technical names are requested.'),
 composite_labels:flag('Loginom defaults on. Set false only if simple output labels are explicitly requested.'),
 label_separator:describedChoice(['dot','pipe','space','hyphen','underscore'],'Defaults to dot. Change only with composite labels.'),
},'Response and faults. Omit unrequested settings.');
export const soapDiagnosticsSchema=setting({
 produce_error_descriptions:flag('ErrorDesc defaults on. Set false only if explicitly asked to remove it.'),
 produce_raw_output:flag('RawOutput defaults off. Set true only on an explicit request for raw response/XML.'),
 overall_timeout:setting({
  mode:choice('default','seconds'),
  seconds:{type:'integer',minimum:1,description:'Whole seconds in seconds mode.'},
 },'Whole-request timeout.', ['mode']),
 simulation:setting({
  mode:choice('live','file'),
  file_path:{...text(2048),description:'Absolute Loginom storage file path, only in file mode.'},
 },'Response source.', ['mode']),
 request_dump:setting({
  mode:choice('disabled','directory'),
  directory_path:{...text(2048),description:'Existing directory under the selected exports directory.'},
 },'Record requests, even in simulation.', ['mode']),
},'Port 2 and execution options. Omit unrequested settings to retain their values.');
const soapVersion=choice('soap_1_1','soap_1_2');
const operation=object({service:text(),port:text(),binding:text(),name:text(),soap_version:soapVersion},['service','port','name']);
const referenceId={type:'string'};
const fileRef=object({kind:choice('storage','verified_delivery'),server_source_ref:referenceId,artifact_id:referenceId,upload_operation_id:referenceId},['kind']);
const fileSource=object({kind:choice('file'),source:fileRef});
const wsdlSource=object({kind:choice('url','file'),url:text(2048),source:fileRef},['kind']);
const switchSource=source=>object({mode:choice('off','on'),source},['mode']);
const authModes=['none','username_password','basic','oauth_token','client_certificate_files'];
// Field bounds are checked in validate; the published schema stays compact.
const auth=(...extra)=>object({mode:choice(...authModes,...extra),username:{type:'string'},secret:{type:'string',maxLength:4096},certificate_path:{type:'string'},key_path:{type:'string'}},['mode']);
const connection=object({
 name:text(120),
 wsdl_url:{...text(2048),description:'Legacy HTTP(S) URL. Prefer wsdl.'},
 wsdl:wsdlSource,
 reserve_wsdl:switchSource(wsdlSource),
 wsdl_xslt:switchSource(fileSource),
 label:object({mode:choice('automatic','custom'),text:text(5000)},['mode']),
 comment:comment(100000),
 wsdl_auth:auth(),
 operation_auth:auth('same_as_wsdl'),
 verify_server_certificate:{type:'boolean'},
 connect_timeout_ms:{type:'integer',minimum:1,maximum:3600000},
},['name']);
export const soapRequestParametersSchema=object({soap:{...object({
 connection,
 operation:{...operation,description:'Wizard names. Omit binding for a sole SOAP 1.1 variant. Otherwise use the level under port.'},
 request:object({kind:{type:'string',enum:requestKinds},group_field:{...text(),description:'Technical name of a String or Integer column on input 0.'},timezone:{type:'string',enum:timezones,description:'Request offset: omit, omit_date (Date only), always. Omission retains setting.'}},['kind']),
 input_mapping:{...list(object({path:text(512),field:text()})),description:'Map WSDL paths to technical field names.'},
 output_fields:{...fields,description:'Response leaves in native order. Use > between path segments.'},
 fault_fields:{...fields,description:'SOAP fault leaf paths. [] clears. Omit to keep.'},
 headers:{...list(object({name:{...text(128),pattern:headerPattern},value:{type:'string',maxLength:2048,pattern:'^[^\\u0000-\\u001f\\u007f]*$'}}),32),description:'Literal HTTP headers. [] clears. No credentials or transport headers.'},
 response:soapResponseSchema,diagnostics:soapDiagnosticsSchema,
 comment:comment(100000),
 log_row_count:{type:'boolean'},
 },['connection','operation','request','input_mapping','output_fields']),description:'SOAP settings.'}},[]);

const need=(ok,message)=>{if(!ok)throw Error('SOAP request: '+message);};
function shape(value,schema,path){
 if(schema.type==='object'){
  need(value&&typeof value==='object'&&!Array.isArray(value),path+' must be an object');
  for(const key of Object.keys(value)){
   need(Object.hasOwn(schema.properties,key),path+'.'+key+' is unsupported');
   shape(value[key],schema.properties[key],path+'.'+key);
  }
  for(const key of schema.required??[])need(Object.hasOwn(value,key),path+'.'+key+' is required');
 }else if(schema.type==='array'){
  need(Array.isArray(value)&&value.length<=schema.maxItems,path+' must be a bounded list');
  value.forEach((v,i)=>shape(v,schema.items,path+'['+i+']'));
 }else if(schema.type==='integer'){
  need(Number.isSafeInteger(value)&&value>=schema.minimum&&value<=(schema.maximum??Number.MAX_SAFE_INTEGER),
   path+(schema.maximum===undefined?' must be a positive safe integer':' must be an integer from '+schema.minimum+' to '+schema.maximum));
 }else if(schema.type==='boolean'){
  need(typeof value==='boolean',path+' must be a boolean');
 }else{
  const pattern=schema.pattern?new RegExp(schema.pattern):/^[^\x00-\x1f\x7f]*$/;
  need(typeof value==='string'&&value.length<=(schema.maxLength??512)&&(!schema.minLength||value.trim().length>0)&&pattern.test(value),path+' must be a bounded string');
  need(!schema.enum||schema.enum.includes(value),path+' must be one of '+schema.enum?.join(', '));
 }
}
export function validateSoapRequestParameters(parameters,mode,request,storageDirectories){
 need(mode==='operation','only operation mode is supported');
 for(const key of ['wsdl_auth','operation_auth'])need(parameters?.soap?.connection?.[key]?.mode!=='client_certificate_store',
  'connection.'+key+'.mode client_certificate_store is unavailable: the Linux Loginom certificate store is empty; use client_certificate_files');
 shape(parameters,soapRequestParametersSchema,'parameters');
 need(request.inputs.length<=1&&request.inputs.every(i=>i.input===0),'only data table input 0 is supported');
 need(!request.variable_inputs?.length,'SOAP variable inputs are unsupported');
 need(!request.mappings.length,'use parameters.soap.input_mapping, output_fields and fault_fields for SOAP mappings');
 need(request.read.ports.every(p=>[0,1,2].includes(p)),'output ports are 0 data, 1 fault and 2 diagnostics');
 const soap=parameters.soap;
 if(!soap){
  need(request.target.kind==='existing'&&!request.inputs.length&&request.finish==='execute','a new or edited node requires parameters.soap; an empty patch only executes the saved node');
  return;
 }
 need(soap.operation.soap_version!=='soap_1_2','SOAP 1.2 is unavailable on Loginom 7.4.2 (libxml2 3004); use a SOAP 1.1 binding.');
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
 const simulationPath=diagnostics?.simulation?.file_path;
 if(simulationPath!==undefined){
  need(/^\/(?:[^/\\]+\/)*[^/\\]+$/.test(simulationPath)&&simulationPath.split('/').every(part=>part!=='.'&&part!=='..'),
   'parameters.soap.diagnostics.simulation.file_path must be an absolute Loginom storage path without traversal');
 }
 const dumpPath=diagnostics?.request_dump?.directory_path;
 if(dumpPath!==undefined){
  try{requireStorageDestination(dumpPath,storageDirectories,'exports',{directory:true});}
  catch(error){throw Error('SOAP request: parameters.soap.diagnostics.request_dump.directory_path: '+error.message);}
 }
 need(request.finish!=='close','explicit SOAP settings require finish done or execute');
 need(connection.wsdl_url===undefined||connection.wsdl===undefined,'choose connection.wsdl or connection.wsdl_url');
 if(connection.wsdl_url!==undefined){
  const url=URL.parse(connection.wsdl_url);
  need(['http:','https:'].includes(url?.protocol)&&!url.username&&!url.password&&!url.hash,
   'connection.wsdl_url must be an HTTP(S) URL without credentials or fragment. For a file use connection.wsdl with kind=file and a verified source.');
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
 for(const key of ['wsdl_auth','operation_auth']){
  const access=connection[key];
  if(!access)continue;
  const fields={username_password:['username','secret'],basic:['username','secret'],oauth_token:['secret'],
   client_certificate_files:['certificate_path','key_path','secret']}[access.mode]??[];
  for(const field of ['username','secret','certificate_path','key_path'])
   need(fields.includes(field)||access[field]===undefined,'connection.'+key+'.'+field+' is not used by mode '+access.mode);
  for(const field of fields.filter(field=>field!=='secret'||access.mode!=='client_certificate_files'))
   need(access[field]!==undefined,'connection.'+key+'.'+field+' is required by mode '+access.mode);
  for(const field of fields)need(access[field]===undefined||access[field].trim()&&access[field].length<=(field==='secret'?4096:field==='username'?256:128),
   'connection.'+key+'.'+field+' must be a non-empty bounded string');
  // Exact Loginom file storage paths; the files are not downloaded.
  for(const [field,extension] of [['certificate_path',/\.(?:pem|crt|cer|der|pfx|p12)$/i],['key_path',/\.(?:pem|key)$/i]])
   need(access[field]===undefined||access[field].startsWith('/')&&!access[field].startsWith('//')&&!/[\\:*?%#\x00-\x1f\x7f]/.test(access[field])
    &&!access[field].split('/').includes('..')&&extension.test(access[field]),'connection.'+key+'.'+field+' must be an absolute Loginom storage path with a certificate or key extension');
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
  need(!/^(?:soapaction|host|content-type|content-length|connection|transfer-encoding|cookie|set-cookie|(?:proxy-)?authorization)$/.test(name)&&!/(?:^|-)(?:api-?key|token|secret|password|auth)(?:-|$)/.test(name),'credential and SOAP transport headers are unsupported');
  names.add(name);
 }
}
