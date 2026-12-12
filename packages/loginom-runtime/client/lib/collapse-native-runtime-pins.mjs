import {directNativeRuntimePins} from './direct-source-native-pins.mjs';
// Observed Loginom 7.4.2 critical implementations; hashes of loaded functions, not refetched files.
export const nativeRuntimePins=Object.freeze({
  "functions": {
    "session.DispatchMessageAsync": "c4a634098402e10fd36b7f37c68593c9c6b4b9630fd50f84ae69aaac1aa14f0b",
    "session.$DoDispatchMessageAsync": "10dc15f810e5aa38f7ff91af46869d8aa484be3ab7744c65835cb84f7f33942e",
    "session.$GetNextMessageID": "f34130817afede857929ae65f19dbfd4e0b17bdc9e66cff23ef2fae0fe441282",
    "session.get_TransportStatus": "f6ad28bbead0cb94e1699a362ea00f74e942a2d78a72cddc7b5ff91b59fdd035",
    "manager.GetDynamicData": "a8a33987a655edc8410787733b79e28f36322dc5d2c9e08659960360d7471211",
    "message.get_$ParametersOffset": "fac0c17d04c6882c6f6a37e11f4c5793f7af1b08a52b23d2a883f5ee455ef97e",
    "message.InitializeMethodCallMessage": "a44be6a6595bd08e4ad89d52005b779f71fd44b4ab81660ac57d7d627402e4ca",
    "message.Release": "2ec6f1f5272316243801f2560b5f9a42b443666e4fbec74504e18fb1985e1cf9",
    "message.set_StaticDataSize": "4ded75d6b039ee3f790a7196ac73b01fadfec84d56bb2e9b6cc605fcd82c567b",
    "message.$DoSetDataSize": "494aa5756d83b0ef844ecba8584c5f20859ef62fecf921026671ba60fc575bd0",
    "message.$GrowData": "fd5608f1507d771a35b0f948df7bd24b36643abad26447fe3262789b4abe46af",
    "message.get_MessageType": "4715bf138df2f615669e178541565aa3bc93015c2bdf319336c8c5b3026524e8",
    "message.get_MessageID": "30d93c8067fc3542e0bd0fb27142a501190397ea100fd04bcb782b3714cc4ba8",
    "message.set_MessageID": "f6bbac06fbd0f0cb5c45d2eb96f373e1d731f8e4beebcee15634e8192e54d1a0",
    "message.set_Signature": "9210e90a07bd346de226125d515f63b899ec212111a76dd0a2b9960d57f2bf40",
    "message.set_MessageType": "28a121b7dbbdab147ef8532280510fb860ad6364ee27640c93f588d70f15b72d",
    "message.set_ObjectOwnerID": "980b0dfca3367663a2579d90a66ba319370c19e3dbbba105d8a72127329d68c0",
    "message.set_ObjectID": "8a648240d6d050d76ba9f514218f256b7ddc8c977aedc0c6853a26605ea98372",
    "message.set_MethodID": "10c8f1464d746abc7917637c3d8d1f52e02f51bb3598c8cc338611cd529890d2",
    "message.WriteParameter": "d8687b500108fa286e2e394506c2c5d7b7f1a44c42fa5189a20f6a3af18b5e0f",
    "message.WriteParameter$a": "38f1800fd891821562d2889b7bb45d915ec48e1c472819eaefcab35beca4f137",
    "message.CheckSignature": "2c4f962b67fcb05442e5f81716348d2f013e2498662eb08983b46bbea25f80b0",
    "message.IsSignatureValid": "a3f19f20c8b812c5f1548bdbefbb27c78dcd9041ab7916eca19bc2c40f80f2c0",
    "message.get_Signature": "869c5d473644865e0ae907725b805cbc2d85b0a6c2806da4e6b4c02cc557c285",
    "message.get_MessageFormatVersion": "7453e2da4c132ded6ee17999d95fae300c6b8dceddcfe5124e0601e9ae23b676",
    "class.Acquire": "8c51d7003bdb2cf168cbd6fa8d9facd9a8b342b43105bb7f49cbd81de183a518",
    "transport.SendReceive": "140c9317367dc84ee83b469e84080052fffa1532cac4ac86ad0bba5e5a8c09e0",
    "transport.$SendMessage": "e6cb4ee01a97c4d43012dfb8aea04fb6e86ffe18760640895eb43e511cfc5f1b",
    "transport.Send": "6d33be384f24782e224fb7721b86bc38a451b410595efeb5c931fdc4c9e33088",
    "transport.InternalSend": "54bc48ea3ed0c2087e46f2d3cc3a82383082519193c4bf16ae0bf9a9ebb31eb1",
    "transport.DoReceive": "b32b35c93652bda0f2e71e142e52b0aac0e01a6256aa55751ea630b7e03b458c",
    "transport.DoReceiveMessage": "0323d8e044cc22c900bf04ff91f0c3237147f014798296f0cb93bed952c41e28",
    "transport.$InvalidateResponseAwaiters": "5221b77d1699af2b094a462126c599819df05631b391c8be3075755b5b3e2d6c",
    "transport.$CancelResponseAwaiters": "b9a730ded6bfa1daf5057e8515380d9eb8ffaee4a6bf78e3bb482babcbec5786",
    "bit.FromInt8": "c078b112c0609988ae5c62ea485e72f1afc911dd2ff7091d5dab817899acbece",
    "bit.FromUInt8": "4f27e08d16b5b2930cee44807191e103048cc9ecebdd69f6bc46655627513e63",
    "bit.FromInt16": "9eece6c5889ffcb1785151a7374d484f1daf1cdd1bb90b17dac9e983c9e89a14",
    "bit.FromUInt16": "7f40eb142ef08e5e4f3a7f5f32c6af69929058df83c41853c8c2501d3f11b693",
    "bit.FromInt32": "b4a2547c1e0f04c55f68136c0a37b7f040dd34cbaacfced3c1e31480f6a1522c",
    "bit.FromUInt32": "e557e9b42fd8b2aa4eb42dd43670ca3db7eb6e931b0146942ee39ba325f27645",
    "bit.FromBigInt": "d816874e3c76ce532ea9a3848c12b7466b404678ce52cb8cb2e9510ffa783e28",
    "bit.FromInt64": "857d55fa13485a546a3aa6962c13f82c5dc53db416fc4ac796f5ef3378bbb1d5",
    "bit.FromUInt64": "3a492972e2d4ad94874aae58a9924467f26743a4562cd04ef41258724061cbdc",
    "bit.ToInt8": "d4635dfaab9f8293bc9d1365a455aef71271df150dfde75a99f5fe7f09e015a9",
    "bit.ToUInt8": "6672e98dbbb43c136c0658749caabd43f4e6d2e01eed546913816ae26c9f5dc9",
    "bit.ToInt16": "bb48e3241752e92eaf89ef7db6ae2151ce069806beb692fd523ca6016f288c8c",
    "bit.ToUInt16": "da76335b9965622ad22b19de89408721969447a07b7e2690c0d7413ffeee4ad0",
    "bit.ToInt32": "838aee803e69357222bad4fe528bf9109fd39ee28f3c3bd9457c8f8bd7dbee99",
    "bit.ToUInt32": "695f13d38e2a8b8f786df0159c0991ed180de80de59240f41ec4a533fe6200db",
    "task.continueWith": "4fbd8d81f89a8bede0d130ac787ff3a40b02f1a2bc1b83696e476156b0f36708",
    "task.getAwaitedResult": "77cfbc2a339fb524994b989fcdfda131b6af681cf3d05cd0ddcdf072ff08403c",
    "completion.setResult": "36d3a5f826f96b9ee17a4d0cd90d595f8db27d6db9b9a5527eb4cd952927ec55",
    "completion.setException": "c49a283e688805843d39505f1f703c6592e8e2a04a9224eb93166216e808c1ef"
  },
  "constants": {
    "BGRemoteMessageSignature": 18242,
    "$FSignatureOffset": 0,
    "$FMessageTypeOffset": 2,
    "$FMessageFormatVersionOffset": 3,
    "$FMessageIDOffset": 4,
    "$FObjectOwnerIDOffset": 8,
    "$FObjectIDOffset": 12,
    "$FMethodIDOffset": 16
  }
});

// LAB-1445, Loginom 7.4.2: variable port1081 -> variables541 -> item511 -> value427.
export const nativeVariablePins=Object.freeze({
 port_output:'8cbca15978acc44d6fede947ab19464ed3fb9ab2d35da497006ace6ad969f03c',
 query:'56e77848de35b0f358b8192c80b8318e8cf04d4f6dc36bf962a4099a85fedd56',
 count:'47d87bad770c010590259b41bbf72d5350b926a243c482e514dd936b0bf6ad67',
 item:'6a8359d22200fff6ad65f01b613df1cd5f19be9ff2873cdae4858f84fc611271',
 value:'0ce6df6e9853a87dc5e889bb44a12db70667e4aecbb721791b0bb0beb4a6cc6e',
 as_variant:'5ff1769d77da67f4be54cf8f51de8e17e85a55a4f0aa24db6da8f8434d958b8d',
 // Compact 7.4.2 wizard: editable value205 delegates to the value259 getter (method522).
 editable_as_variant:'f5e916995fdf5d78ef360cb1f7383d91021af9616fa3b411f8f37734f3ac4068',
 compact_as_variant:'acffb834d7737e1f6d05c86701195cb2202398652f53ea7bc5ed26fcba9d6ef8',
});

// LAB-1668 / R3: tree141 -> reader166, internal2178 GetAsVariant7230.
export const nativeTreePins=Object.freeze({
 get_reader:'ca82cebf714d2854aeb1adc60dfc0678e7d19844348760303937e4a6d41cd730',
 get_as_variant:'29323b4c72312231cd0781a87aafba588ada0fa952f84770fc376617f37db36e',
});

// LAB-1943, Loginom 7.4.2: direct DataSource71 AsVariant166 (row, column).
// Getter observed on the compact build only.
export const nativeDataSourcePins=Object.freeze({
 as_variant:'cbad2c6d75a8fa3b54bc73acc3002172622c8ac329b5be6f505e4440294f855a',
});

// Complete pin set per loaded 7.4.2 build; collectNativeRuntime detects the build.
export const nativeRuntimeProfiles=Object.freeze({
 canonical:Object.freeze({functions:nativeRuntimePins.functions,constants:nativeRuntimePins.constants,datetime:Object.freeze({
  from_oadate:'e35fbf955d5d95bd97724063fb6e40fbdbc6235e4cb34b00860d9611ff75949c',
  add_bias:'bbabbc4e121b32ea7f93ff900a4fb7cf47ec5853be1a200fc86b993e62262d19'})}),
 compact:Object.freeze({functions:directNativeRuntimePins.functions,constants:directNativeRuntimePins.constants,datetime:Object.freeze({
  from_oadate:'14292d68490bb88f1854f21afa81b1e59ec81176f80c2f7abd37adf722c52ce8',
  add_bias:'7b799065c792dfb45686d73a8a751a0a0de4ed564827860fa1fa8b2d69fd4486'})}),
});
