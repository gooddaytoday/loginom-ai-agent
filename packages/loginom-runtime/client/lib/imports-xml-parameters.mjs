import {validateActionParameters} from './action-catalog.mjs';
import {importSourceSchema} from './storage-policy.mjs';

const object=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const text=(maxLength,description,minLength=1)=>({type:'string',minLength,maxLength,description});
const id=description=>({...text(128,description),pattern:'^[A-Za-z0-9_.:-]+$'});
const flag=description=>({type:'boolean',description});
const source={...importSourceSchema.oneOf[1],description:'IDs of an exact, completed server-copy delivery'};
const qname=text(128,'Exact XML local name');
const step=text(128,'Exact element name or @attribute');
export const xmlFieldSchema=object({path:{type:'array',minItems:2,maxItems:16,items:step,
 description:'Full path in native order, starting at the root and ending at an element or @attribute'}});
export const xmlSettingsSchema=object({
 namespace:text(512,'Exact namespace URI, empty for an unqualified root',0),root:qname,
 fields:{type:'array',minItems:1,maxItems:32,items:xmlFieldSchema,description:'Complete selected leaves in native order'},
 composite_names:flag('Use compound technical names. Omit to keep the current value'),
 composite_labels:flag('Use compound display names. Omit to keep the current value'),
 label_separator:{type:'string',enum:['.','|',' ','-','_'],description:'Exact compound display-name separator. Omit to keep the current value'},
 repeat_parents:flag('Repeat single parent values in every child row. Omit to keep the current value'),
});
export const xmlImportSettingsSchema=object({...xmlSettingsSchema.properties,
 xsd:object({source_node_id:id('Scenario XSD reference GUID'),connection_id:id('Referenced XSD card GUID'),
  read_operation_id:id('Completed XSD card read operation'),source}),
},['namespace','root','fields','xsd']);
export const xmlImportParametersSchema=object({source,xml_import:xmlImportSettingsSchema});

export function validateXmlImportParameters(parameters,mode,request) {
 if(mode!=='xsd'||request.target.kind!=='existing'||request.target.label!==undefined||request.target.position!==undefined)
  throw Error('XML import requires an existing node with a linked XSD reference. Use add_only, then connect the XSD reference.');
 if(request.inputs.length||request.variable_inputs?.length||request.mappings.length||request.read.variable_ports?.length
  ||request.finish==='execute'&&(request.read.ports.length!==1||request.read.ports[0]!==0))
  throw Error('XML import accepts only the existing XSD link and table output 0. Remove other input, mapping and read options.');
 validateActionParameters(xmlImportParametersSchema,parameters);
 const {root,fields}=parameters.xml_import;
 const keys=fields.map(({path})=>JSON.stringify(path));
 if(new Set(keys).size!==keys.length||fields.some(({path})=>path[0]!==root||path.slice(0,-1).some(name=>name.startsWith('@'))
  ||path.some(name=>!/^@?[\p{L}_][\p{L}\p{N}_.-]*$/u.test(name))))
  throw Error('Select unique XML leaf paths under the exact root, with @ only at the attribute leaf.');
}
