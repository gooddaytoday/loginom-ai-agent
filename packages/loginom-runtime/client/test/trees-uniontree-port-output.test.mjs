import test from 'node:test';
import assert from 'node:assert/strict';
import {execution,fixture} from './support/node-port-output-fixture.mjs';

function sparseUnionTreeOutput({clock,rootArray=true}={}){
 const f=fixture({treeOutput:true,treeRows:3,clock});
 f.node.FIconCls='bg-vendor-icon-uniontree';
 f.port.FSubType=2;
 const definition=(name,type,{children,isArray=false}={})=>({
  get_Name:async()=>name,get_DisplayName:async()=>name,get_DataType:async()=>type,
  get_IsContainer:async()=>!!children,get_IsArray:async()=>isArray,
  get_SubNodes:async()=>({get_Count:async()=>children.length,getItem:async index=>children[index],dispose:async()=>{}}),
  dispose:async()=>{},
 });
 const root=definition('user',0,{isArray:rootArray,children:[
  definition('tag',5),
  definition('details',0,{children:[definition('rank',4),definition('marks',5,{isArray:true})]}),
  definition('tag_1',1),
 ]});
 const values=[
  {tag:'',rank:{constructor:{name:'Int64'},toString:()=> '9007199254740993'},tag_1:null},
  {tag:null,tag_1:false},
  {tag:null,tag_1:false},
 ];
 f.dataSource.get_RootNodeDef=async()=>root;
 const reader={
  GetRowCount:async()=>rootArray?values.length:1,
  GetContainerExists:async(index,row)=>{assert.equal(index,2);return row===0;},
  GetRowRange:async(index,row,start,size)=>{
   assert.equal(index,4);assert.equal(row,0);start.$=0;size.$=0;
  },
  AsVariant:async(index,row)=>{
   const name=await definitions[index].get_Name();
   assert.ok(Object.hasOwn(values[row],name));
   return values[row][name];
  },
  dispose:async()=>{},
 };
 let definitions;
 f.dataSource.GetReader=async defs=>{definitions=defs;return reader;};
 return {f,reader,request:{port:0,execution,sampleRows:0,requireExactNumbers:true}};
}

test('UnionTree omits absent containers from instances and keeps the native schema and row order',async()=>{
 const {f,request}=sparseUnionTreeOutput();
 const result=await f.run(request);
 assert.equal(result.verified,true,result.reason);
 assert.equal(result.cleanup_complete,true);
 const {tree}=result.output;
 assert.equal(tree.complete,true);
 assert.equal(tree.schema[0].name,'user');
 assert.deepEqual(tree.schema.map(node=>node.path),['','/tag','/details','/details/rank','/details/marks','/tag_1']);
 assert.deepEqual(tree.instances.map(node=>[node.path,node.type,node.children??node.value]),[
  ['','array',[1,7,10]],['/0','object',[2,3,6]],['/0/tag','string',''],
  ['/0/details','object',[4,5]],['/0/details/rank','integer','9007199254740993'],
  ['/0/details/marks','array',[]],['/0/tag_1','boolean',null],
  ['/1','object',[8,9]],['/1/tag','string',null],['/1/tag_1','boolean',false],
  ['/2','object',[11,12]],['/2/tag','string',null],['/2/tag_1','boolean',false],
 ]);
});

test('only the owned UnionTree output accepts native false for a nested container',async()=>{
 for(const change of [
  ({f})=>{f.node.FIconCls='bg-vendor-icon-jsontotree';},
  ({reader})=>{reader.GetContainerExists=async()=>undefined;},
 ]){
  const tree=sparseUnionTreeOutput();
  change(tree);
  const result=await tree.f.run(tree.request);
  assert.equal(result.verified,false);
  assert.equal(result.reason,'tree_absent_container');
  assert.equal(result.cleanup_complete,true);
  assert.equal(Object.hasOwn(result,'output'),false);
 }
});

test('UnionTree reports a failed container read without returning a partial tree',async()=>{
 const {f,reader,request}=sparseUnionTreeOutput();
 reader.GetContainerExists=async()=>{throw Error('native container read failed');};
 const result=await f.run(request);
 assert.equal(result.verified,false);
 assert.equal(result.reason,'tree_rpc_container');
 assert.equal(result.cleanup_complete,true);
 assert.equal(Object.hasOwn(result,'output'),false);
});

function sparseUnionRootSource(options,{index=3}={}) {
 const tree=sparseUnionTreeOutput(options);
 const {f}=tree;
 f.node.FIconCls='bg-vendor-icon-jsontotree';
 const prefix=f.binding.workflow_ref.prefix+';Graph;',unionTid=prefix+'Union';
 const union={FGuid:'union',FIconCls:'bg-vendor-icon-uniontree',FCell:{}};
 const input={FGuid:'union-input',FCell:{parent:union.FCell},FType:0,FSubType:2,FPortIndex:index,parent:union,data:{}};
 union.FPorts=[{FCollection:[input]}];
 const edge={source:f.port.FCell,target:input.FCell};
 const link={FGuid:'root-edge',FSourcePort:f.port,FTargetPort:input,FCell:edge};
 f.port.FCell.edges=[edge];input.FCell.edges=[edge];
 f.diagram.FNodes.FCollection.push(union);
 f.diagram.FLinks={FCollection:[link]};
 const suffix='Input_DataTree-'+index;
 const shapes=new Map([[union.FCell,f.el(unionTid)],[input.FCell,f.el(unionTid+';'+suffix)],
  [edge,f.el(prefix+'Import|Output_DataTree-0|Union|'+suffix)]]);
 f.graph.children.push(...shapes.values());
 const getState=f.diagram.FmxGraph.view.getState;
 f.diagram.FmxGraph.view.getState=cell=>shapes.has(cell)?{shape:{node:shapes.get(cell)}}:getState(cell);
 return {...tree,union,input,link,edge};
}

test('UnionTree Root source preserves the schema, NULL and empty arrays across owned executions',async()=>{
 for(const groupId of ['1','2']){
  const {f,request}=sparseUnionRootSource();
  f.group.data.id=groupId;f.child.data.id=groupId+'.1';
  const current={...execution,execution_id:'doc:root:'+groupId,group_id:groupId,process_id:groupId+'.1'};
  const result=await f.run({...request,execution:current,...(groupId==='1'?{treePreview:true}:{})});
  assert.equal(result.verified,true,result.reason);
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.output.execution_id,current.execution_id);
  const {tree}=result.output;
  assert.equal(tree.complete,true);
  assert.ok(tree.schema.some(node=>node.path==='/details/rank'));
  assert.ok(!tree.instances.some(node=>node.path==='/1/details'));
  assert.equal(tree.instances.find(node=>node.path==='/0/details/rank').value,'9007199254740993');
  assert.deepEqual(tree.instances.find(node=>node.path==='/0/details/marks').children,[]);
  assert.equal(tree.instances.find(node=>node.path==='/1/tag').is_null,true);
 }
});

test('UnionTree Root exception requires a native root array',async()=>{
 const {f,reader,request}=sparseUnionRootSource({rootArray:false});
 reader.GetContainerExists=async()=>false;
 const result=await f.run(request);
 assert.equal(result.verified,false);
 assert.equal(result.reason,'tree_absent_container');
 assert.equal(result.cleanup_complete,true);
});

test('UnionTree Root exception refuses neighboring owners, ports and foreign edges',async()=>{
 const cases=[
  ['different source component',({f})=>{f.node.FIconCls='bg-vendor-icon-tabletotree';}],
  ['different target component',({union})=>{union.FIconCls='bg-vendor-icon-joindatatree';}],
  ['another UnionTree input',({input})=>{input.FPortIndex=1;}],
  ['foreign target port owner',({union})=>{union.FPorts=[];}],
  ['foreign source port with the same GUID',({f,link})=>{link.FSourcePort={...f.port};}],
  ['foreign graph terminal',({edge})=>{edge.target={};}],
  ['missing native reciprocity',({input})=>{input.FCell.edges=[];}],
  ['second connection to the same input',({f,link})=>{
   f.diagram.FLinks.FCollection.push({...link,FGuid:'other-link',FSourcePort:{}});
  }],
 ];
 for(const [name,change] of cases){
  const tree=sparseUnionRootSource();
  change(tree);
  const result=await tree.f.run(tree.request);
  assert.equal(result.verified,false,name);
  assert.equal(result.reason,'tree_absent_container',name);
  assert.equal(result.cleanup_complete,true,name);
  assert.equal(Object.hasOwn(result,'output'),false,name);
 }
});

test('UnionTree Root read refuses stale execution and an edge replaced during native reading',async()=>{
 const stale=sparseUnionRootSource();
 const {f}=stale;
 const newer={...f.child,internalId:'newer',data:{...f.child.data,id:'2.1'}};
 f.root.childNodes.push({...f.group,data:{...f.group.data,id:'2'},childNodes:[newer]});
 const replay=await f.run(stale.request);
 assert.equal(replay.verified,false);
 assert.equal(Object.hasOwn(replay,'output'),false);
 assert.deepEqual(f.disposed,[]);

 const current=sparseUnionRootSource();
 const exists=current.reader.GetContainerExists;
 current.reader.GetContainerExists=async(index,row)=>{
  if(row===1)current.f.diagram.FLinks.FCollection[0]={...current.link};
  return exists(index,row);
 };
 const replaced=await current.f.run(current.request);
 assert.equal(replaced.verified,false);
 assert.equal(replaced.reason,'context_changed');
 assert.equal(Object.hasOwn(replaced,'output'),false);
});

test('UnionTree Root exception accepts only false and requires descendants when present',async()=>{
 const cases=[
  ['undefined',async()=>undefined,'tree_absent_container'],
  ['non-boolean zero',async()=>0,'tree_absent_container'],
  ['RPC failure',async()=>{throw Error('container read failed');},'tree_rpc_container'],
  ['present container with missing descendants',async()=>true,'tree_rpc_value'],
 ];
 for(const [name,getExists,reason] of cases){
  const {f,reader,request}=sparseUnionRootSource();
  const exists=reader.GetContainerExists;
  reader.GetContainerExists=(index,row)=>row===1?getExists():exists(index,row);
  const result=await f.run(request);
  assert.equal(result.verified,false,name);
  assert.equal(result.reason,reason,name);
  assert.equal(result.cleanup_complete,true,name);
  assert.equal(Object.hasOwn(result,'output'),false,name);
 }
 const clock={now:Date.now()};
 const {f,reader,request}=sparseUnionRootSource({clock});
 reader.GetContainerExists=async()=>{clock.now+=20000;return false;};
 const result=await f.run(request);
 assert.equal(result.verified,false);
 assert.equal(result.reason,'deadline');
 assert.equal(result.cleanup_complete,true);
 assert.equal(Object.hasOwn(result,'output'),false);
});

test('UnionTree returns native rank metadata beside its unchanged tree output',async()=>{
 const {f,request}=sparseUnionTreeOutput();
 const plain=await f.run(request);
 const root=await f.dataSource.get_RootNodeDef();
 const details=await (await root.get_SubNodes()).getItem(1);
 const rank=await (await details.get_SubNodes()).getItem(0);
 rank.get_DataKind=async()=>1;
 rank.get_UsageType=async()=>0;
 rank.get_DefaultUsageType=async()=>0;
 const read=await f.run(request);
 assert.equal(read.verified,true,read.reason);
 assert.deepEqual(read.output,plain.output);
 assert.deepEqual(JSON.parse(JSON.stringify(read.union_tree_metadata.fields.find(field=>field.path==='/details/rank'))),
  {path:'/details/rank',DataKind:1,UsageType:0,DefaultUsageType:0});
});

test('a source receipt retains its edge to the attached UnionTree input',async()=>{
 const {f,request,link}=sparseUnionRootSource({rootArray:false},{index:1});
 const root=await f.dataSource.get_RootNodeDef();
 const details=await (await root.get_SubNodes()).getItem(1);
 const rank=await (await details.get_SubNodes()).getItem(0);
 rank.get_UsageType=async()=>0;
 rank.get_DefaultUsageType=async()=>0;
 const read=await f.run(request);
 assert.equal(read.verified,true,read.reason);
 assert.equal(read.union_tree_metadata.edge_guid,link.FGuid);
 assert.equal(read.union_tree_metadata.fields.find(field=>field.path==='/details/rank').UsageType,0);
});

test('the additional UnionTree source reports its edge without requesting unused leaf metadata',async()=>{
 const {f,request,link}=sparseUnionRootSource();
 const read=await f.run(request);
 assert.equal(read.verified,true,read.reason);
 assert.equal(read.union_tree_metadata.edge_guid,link.FGuid);
 assert.equal(read.union_tree_metadata.fields.length,0);
});

test('private metadata is absent when the source has no owned UnionTree edge',async()=>{
 const {f,request,link}=sparseUnionRootSource({rootArray:false},{index:1});
 link.FSourcePort={...f.port};
 const root=await f.dataSource.get_RootNodeDef();
 const details=await (await root.get_SubNodes()).getItem(1);
 const rank=await (await details.get_SubNodes()).getItem(0);
 let getterReads=0;
 rank.get_UsageType=async()=>{getterReads++;return 0;};
 const read=await f.run(request);
 assert.equal(read.verified,true,read.reason);
 assert.equal(Object.hasOwn(read,'union_tree_metadata'),false);
 assert.equal(getterReads,0);
});

test('changing the native source edge during a metadata read invalidates the entire receipt',async()=>{
 const {f,request,link}=sparseUnionRootSource({rootArray:false},{index:1});
 const root=await f.dataSource.get_RootNodeDef();
 const details=await (await root.get_SubNodes()).getItem(1);
 const rank=await (await details.get_SubNodes()).getItem(0);
 rank.get_UsageType=async()=>{link.FGuid='replacement';return 0;};
 const read=await f.run(request);
 assert.equal(read.verified,false);
 assert.equal(Object.hasOwn(read,'union_tree_metadata'),false);
 assert.equal(Object.hasOwn(read,'output'),false);
});
