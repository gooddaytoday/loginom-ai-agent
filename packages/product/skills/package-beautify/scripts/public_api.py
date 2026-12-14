"""Strict current CLI boundary; backend discriminators remain implementation details."""
import copy


def plan(value, expected_operation=None):
    if not isinstance(value,dict):raise ValueError('Public plan must be an object')
    if 'root_policy' in value:raise ValueError('root_policy is private and is not accepted by the public CLI')
    if 'note_policy' in value:raise ValueError('note_policy is private and is not accepted by the public CLI')
    if 'version' in value:raise ValueError('Explicit version is not accepted by the public CLI')
    operation=value.get('operation')
    if operation not in ('structure','modules','archive','editorial') or (expected_operation and operation!=expected_operation):
        raise ValueError('Explicit matching operation structure/modules/archive/editorial required')
    if 'structure_goal' in value and (operation != 'structure' or value['structure_goal'] not in ('module-roots','nested-only','independent-regions')):
        raise ValueError('structure_goal requires structure operation and module-roots, nested-only or independent-regions')
    result=copy.deepcopy(value)
    result['version']=2 if operation=='structure' else 1
    if operation=='structure':
        result.pop('operation')
        if result.get('structure_goal','module-roots') == 'module-roots':result['root_policy']='submodels-only'
    if operation=='editorial':result['note_policy']='renew-all'
    return result


def report(value):
    result=dict(value)
    for key in ('version','snapshot_version'):result.pop(key,None)
    for key in ('quality_before','quality'):
        if isinstance(result.get(key),dict):
            result[key]=dict(result[key]);result[key].pop('snapshot_version',None)
    return result
