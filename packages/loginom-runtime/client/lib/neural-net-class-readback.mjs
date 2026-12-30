const trainingSummary=[
 ['TotalSamples','integer'],
 ['TotalSelectedSamples','integer'],
 ['TrainSamples','integer'],
 ['TrainRMSError','real'],
 ['TrainClsErrorPercentage','real'],
 ['TrainAvgCE','real'],
];

export async function readNeuralNetClassSummary(channel,{execution,predictorNames}){
 // Native Output_Var-1 is the first port in the variable-only inventory.
 const result=await channel.readVariablePort({port:0,execution});
 const output=result.output;
 if(result.verified!==true||result.cleanup_complete!==true||output?.port!==0||output.kind!=='variables'
  ||output.native_source!=='VariablesForm'||output.source!=='execution'||output.fresh!==true||output.execution_id!==execution.execution_id){
  throw Error('NeuralnetClass: fresh native Summary from the same execution required');
 }

 const schema=[...trainingSummary,...predictorNames.flatMap(name=>[
  ['GTest_'+name,'real'],
  ['GTestDF_'+name,'integer'],
  ['GTestPValue_'+name,'real'],
  ['MutualInf_'+name,'real'],
 ])];
 if(output.complete!==true||output.count!==schema.length||output.variables?.length!==schema.length
  ||!schema.every(([name,type],index)=>{
   const variable=output.variables[index];
   return variable?.index===index&&variable.name===name&&variable.type===type&&variable.cell?.type===type;
  })){
  throw Error('NeuralnetClass: Summary schema differs from the training counters and ordered predictor statistics');
 }
 return output;
}
