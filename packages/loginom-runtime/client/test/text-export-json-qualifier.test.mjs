import test from 'node:test';
import assert from 'node:assert/strict';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {validateTextExportParameters,validateNativeExportParams} from '../lib/text-export-parameters.mjs';
import {textExportParametersSchema} from '../lib/node-api.mjs';

// D27 live A20 (Beta 2, s3a20 №1–№3): «Дерево в JSON» → «Текстовый файл» wrote the JSON string with the only allowed
// qualifier '"', i.e. `"{""items"":[…]}"`, which a JSON parser cannot read. Native «Нет» (empty qualifier) writes it as is.
const request={target:{kind:'new',type:'exports.text'},inputs:[{source:{},output:0,input:0}],mappings:[],read:{ports:[],sample_rows:0,require_exact_numbers:false},finish:'execute'};
const settings={destination:'/test-2/site.txt',encoding:'UTF-8',delimiter:',',header:'none',bom:false,line_ending:'LF',decimal_separator:'.',null_marker:''};
test('D27 a new text export accepts an empty text qualifier for a raw JSON line and still refuses other qualifiers',()=>{
 for(const mode of ['delimited','fixed_width'])assert.doesNotThrow(()=>validateTextExportParameters({...settings,text_qualifier:''},mode,request));
 assert.doesNotThrow(()=>validateTextExportParameters({...settings,text_qualifier:'"'},'delimited',request));
 assert.throws(()=>validateTextExportParameters({...settings,text_qualifier:"'"},'delimited',request),/Unsupported export text_qualifier/);
 const validate=new AjvJsonSchemaValidator().getValidator(textExportParametersSchema);
 assert.equal(validate({...settings,text_qualifier:''}).valid,true);assert.equal(validate({...settings,text_qualifier:"'"}).valid,false);
});
test('D27 a retained empty qualifier is a supported native export setting',()=>{
 const values=p=>Object.fromEntries(Object.entries(p).map(([k,value])=>[k,{value}]));
 const params={destination:'/test-2/site.txt',text_qualifier:'',decimal_separator:'.',null_marker:'',true_value:'True',false_value:'False',date_separator:'',time_separator:'',date_format:'',time_format:''};
 assert.doesNotThrow(()=>validateNativeExportParams(values(params)));
});
