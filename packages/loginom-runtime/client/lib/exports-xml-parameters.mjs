export const xmlExportParametersSchema={
 type:'object',additionalProperties:false,required:['xsd_source_node_id'],
 properties:{
  xsd_source_node_id:{type:'string',minLength:1,maxLength:128,pattern:'^[A-Za-z0-9_.:-]+$',
   description:'Native node ID of the XSD connection already linked to this XML exporter.'},
  destination:{type:'string',minLength:1,maxLength:512,
   description:'Exact .xml path in the selected exports directory. Optional Files preflight for Close.'},
 },
};
