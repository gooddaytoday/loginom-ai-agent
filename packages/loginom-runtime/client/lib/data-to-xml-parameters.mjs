import {isDataToXmlGuid} from './data-to-xml-target.mjs';

const object=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
 &&Object.keys(value).every(key=>keys.includes(key));
const text=(value,max=200)=>typeof value==='string'&&value.length<=max&&value.trim()===value&&value.length>0&&!/[\x00-\x1f]/.test(value);
export const dataToXmlType='integration.data_to_xml';

export function validateDataToXmlParameters(p,mode,request){
 if(mode!=='xsd'||request.target.kind!=='existing'||!object(p,['xsd_source_node_id','root','xml_links','grouping'])
   ||!isDataToXmlGuid(p.xsd_source_node_id)||!isDataToXmlGuid(request.target.ref.node_id)
   ||p.xsd_source_node_id===request.target.ref.node_id
   ||request.target.label!==undefined||request.target.position!==undefined||request.inputs.length>1||request.inputs.some(input=>input.input!==0)
   ||request.variable_inputs?.length||request.mappings.length||request.read.variable_ports?.length
   ||request.read.ports.some(port=>port!==0))
  throw Error('DataToXml requires mode xsd, an existing target and its XSD source GUID; only tabular input and output 0 are supported');
 if(p.root!==undefined&&(!object(p.root,['name','namespace'])||!text(p.root.name)||typeof p.root.namespace!=='string'
   ||p.root.namespace.length>1024||/[\x00-\x20]/.test(p.root.namespace)))
  throw Error('DataToXml root requires an exact XSD element name and namespace (empty for no namespace)');
 if(p.xml_links!==undefined){
  const links=p.xml_links;
  if(!object(links,['mode','fields'])||!['manual','automatic','clear'].includes(links.mode)
    ||(links.mode==='manual'? !Array.isArray(links.fields)||!links.fields.length||links.fields.length>128
      ||links.fields.some(link=>!object(link,['path','field'])||!Array.isArray(link.path)||!link.path.length||link.path.length>32
       ||link.path.some(part=>!text(part))||!text(link.field))
      ||new Set(links.fields.map(link=>JSON.stringify(link.path))).size!==links.fields.length:links.fields!==undefined))
   throw Error('DataToXml mappings require distinct full XSD paths and exact input field names, or automatic/clear');
 }
 if(p.grouping!==undefined&&(!object(p.grouping,['mode','field'])||!['all','row','field'].includes(p.grouping.mode)
   ||(p.grouping.mode==='field'?!text(p.grouping.field):p.grouping.field!==undefined)))
  throw Error('DataToXml grouping requires all, row, or field with an exact input field name');
 if(request.finish==='close')
  throw Error('DataToXml Close readback is unavailable in the shared node lifecycle');
 if(p.root===undefined&&p.xml_links===undefined&&p.grouping===undefined)
  throw Error('DataToXml apply without a settings change is unavailable in the shared node lifecycle');
}
