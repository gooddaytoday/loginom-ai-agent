import {validateSequentialParameters} from './sampling-parameters.mjs';
// Sequential groups from the first input row (A01: «первые 450 — обучающее»).
export const PARTITION_ORDERS={test_train_unused:['test','train','unused'],train_test_unused:['train','test','unused']};
export function validateDataPartitionParameters(p,mode,request){
 validateSequentialParameters(p,mode,request,['train_count','test_count','allocation_order']);
 for(const key of ['train_count','test_count'])if(p[key]!==undefined&&(!Number.isSafeInteger(p[key])||p[key]<0||p[key]>2147483647))throw Error(key+' must be a nonnegative row count');
 if(p.allocation_order!==undefined&&!Object.hasOwn(PARTITION_ORDERS,p.allocation_order))throw Error('Unsupported sequential allocation order');
}
