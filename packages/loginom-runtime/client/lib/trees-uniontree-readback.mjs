// Serialized into the existing port snapshot. An empty binding keeps the
// ordinary reader strict. Only the added UnionTree input is eligible.
export function readUnionRootBinding(diagram,container,nodes,source,port,sourceTid,exact,allowedInputs=[3]){
 const links=diagram.FLinks?.FCollection;
 if(!Array.isArray(links)||links.length>400)return [];
 const byCell=cell=>cell&&diagram.FmxGraph.view.getState(cell)?.shape?.node;
 const guid=value=>typeof value==='string'&&value.length>0;
 const ownShape=(shape,tid)=>{
  const found=exact(tid).filter(element=>container.contains(element));
  return found.length===1&&found[0]===shape&&shape.getAttribute('data-tid')===tid;
 };
 const prefix=sourceTid.split(';Graph;')[0]+';Graph;';
 const matches=[];
 for(const link of links){
  if(link?.FSourcePort!==port)continue;
  const input=link.FTargetPort,owner=input?.parent;
  if(owner?.FIconCls!=='bg-vendor-icon-uniontree'||input.FType!==0||input.FSubType!==2)continue;
  const inputShape=byCell(input.FCell),ownerShape=byCell(owner.FCell);
  const ownerTid=ownerShape?.getAttribute('data-tid');
  if(!ownerTid?.startsWith(prefix)||!ownShape(ownerShape,ownerTid))continue;
  const index=allowedInputs.find(i=>(input.FPortIndex===undefined||input.FPortIndex===i)
   &&ownShape(inputShape,ownerTid+';Input_DataTree-'+i));
  if(index===undefined)continue;
  matches.push({link,input,owner,inputShape,ownerShape,ownerTid,index});
 }
 if(matches.length!==1)return [];
 const {link,input,owner,inputShape,ownerShape,ownerTid,index}=matches[0];
 if(!guid(owner.FGuid)||owner===source||nodes.filter(node=>node?.FGuid===owner.FGuid).length!==1
  ||!nodes.includes(owner)||!guid(input.FGuid)||input.FGuid===port.FGuid||!input.data
  ||input.FCell.parent!==owner.FCell||!Array.isArray(owner.FPorts)||owner.FPorts.length>16
  ||!owner.FPorts.every(list=>Array.isArray(list?.FCollection)&&list.FCollection.length<=100))return [];
 const nativeInputs=owner.FPorts.flatMap(list=>list.FCollection).filter(candidate=>candidate?.FGuid===input.FGuid);
 if(nativeInputs.length!==1||nativeInputs[0]!==input)return [];
 const edge=link.FCell,shape=byCell(edge);
 const linkTid=sourceTid+'|Output_DataTree-0|'+ownerTid.slice(prefix.length)+'|Input_DataTree-'+index;
 if(!guid(link.FGuid)||!edge||edge.source!==port.FCell||edge.target!==input.FCell
  ||!port.FCell.edges?.includes(edge)||!input.FCell.edges?.includes(edge)||!ownShape(shape,linkTid)
  ||links.filter(candidate=>candidate&&(candidate.FGuid===link.FGuid||candidate.FCell===edge
   ||candidate.FTargetPort===input)).length!==1)return [];
 return [link.FGuid,index,owner,owner.FGuid,owner.FCell,ownerShape,ownerTid,input,input.data,input.FGuid,
  input.FCell,inputShape,link,edge,shape];
}

// A source must own a native edge to a UnionTree input.
// The additional source has no metadata assertions in the Stage 1 contract.
export function makeUnionTreeMetadataReader({baseline,target,request,tid,exact,call,readBinding}){
 const {diagram,node,port}=baseline;
 if(request.treeSchemaOnly||request.port!==0||target.native_index!==0)return undefined;
 const ownOutput=node.FIconCls==='bg-vendor-icon-uniontree'&&port.FSubType===2;
 const bind=()=>readBinding(diagram,diagram.FmxGraph.container,diagram.FNodes.FCollection,node,port,tid,exact,[0,1,3]);
 const edge=ownOutput?[]:bind();
 if(!ownOutput&&edge.length===0)return undefined;
 const assertEdge=()=>{
  if(ownOutput)return;
  const current=bind();
  if(current.length!==edge.length||edge.some((part,i)=>part!==current[i]))
   throw Error('tree_union_metadata_edge_changed');
 };
 const [edgeGuid,inputIndex]=edge;
 const fields=[];
 const paths=ownOutput?['/tag','/details/rank','/tag_1']:['/tag','/details/rank'];
 const evidence=ownOutput?{fields}:{fields,edge_guid:edgeGuid};
 return {
  evidence,
  assertEdge,
  async read(definition,{path,is_container}){
   if(inputIndex===3||is_container||!paths.includes(path))return;
   const field={path};
   for(const name of ['DataKind','UsageType','DefaultUsageType']){
    const getter=definition['get_'+name];
    if(typeof getter!=='function')continue;
    assertEdge();
    const raw=await call(async()=>{
     try{return await getter.call(definition);}catch{return undefined;}
    });
    assertEdge();
    if(Number.isSafeInteger(raw))field[name]=raw;
   }
   fields.push(field);
  },
 };
}
