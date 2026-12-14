"""Immutable adaptive obligations, independent of the most recent layout choice."""
import copy
import json
from pathlib import Path

import adaptive_layout
import beautify
import layered_layout


def require(value, reason):
    if not value:raise ValueError('REQUIRED_LAYOUT_' + reason)


def validate(roots, rows):
    require(isinstance(rows,list),'LIST_REQUIRED')
    seen=set()
    for row in rows:
        beautify.exact_keys(row,['module','scope','profile','basis','require_viewport_fit'],['module','scope','profile','basis'])
        require(isinstance(row['module'],str) and isinstance(row['scope'],str),'INVALID_SCOPE')
        key=row['module'],row['scope']
        require(key not in seen and key[0] in roots and key[1] in beautify.workflows(roots[key[0]]),'UNKNOWN_OR_DUPLICATE_SCOPE')
        require(isinstance(row['basis'],str) and row['basis'].strip(),'BASIS_REQUIRED')
        require('require_viewport_fit' not in row or type(row['require_viewport_fit']) is bool,'FIT_BOOLEAN_REQUIRED')
        adaptive_layout.require_profile(row['profile']);seen.add(key)


def requested(state):
    contract=state.get('contract',{})
    return bool(contract.get('required_adaptive_scopes') or any(row.get('require_adaptive_layout') for row in contract.get('steps',[])))


def check(state, roots, data, final_layouts):
    """Carry original/step scopes through hash-checked ledgers, then inspect XML."""
    if not requested(state):return []
    import decisions
    owed=[{**copy.deepcopy(row),'origin':{'module':row['module'],'scope':row['scope']}} for row in state['contract'].get('required_adaptive_scopes',[])]
    steps={row['id']:row for row in state['contract']['steps']}
    completed={stage.get('step_id') for stage in state['stages']}
    failures=[{'step':step['id'],'valid':False,'reason':'Required adaptive step has not been executed'}
              for step in state['contract']['steps'] if step.get('require_adaptive_layout') and step['id'] not in completed]
    for number,stage in enumerate(state['stages']):
        plan_path=Path(state['work'])/stage['plan_snapshot']
        design_path=Path(state['work'])/stage['design_snapshot']
        require(beautify.file_hash(plan_path)==stage['plan_sha256'] and beautify.file_hash(design_path)==stage['design_sha256'],'STALE_STAGE_EVIDENCE')
        plan=json.loads(plan_path.read_text(encoding='utf8'));design=json.loads(design_path.read_text(encoding='utf8'))
        require(plan['source_sha256']==design['source_sha256']==stage['source_sha256'],'STALE_STAGE_SOURCE')
        ledger={row['case_id']:row['expected_location'] for row in design['ledger']}
        split_parts=None;next_owed=[]
        for row in owed:
            if not row['scope']:
                next_owed.append(row);continue
            case=decisions.case_id('package',row['module'],row['scope'],'workflow')
            target=ledger.get(case)
            if target is not None:
                next_owed.append({**row,'module':target['module'],'scope':target['id']});continue
            if plan.get('boundary_splits'):
                if split_parts is None:
                    import boundary_split
                    source=Path(state['source']) if not number else Path(state['work'])/state['stages'][number-1]['snapshot']
                    require(beautify.file_hash(source)==plan['source_sha256'],'STALE_SPLIT_SOURCE')
                    proof=boundary_split.validate(source,{'operation':'boundary_split','source_sha256':plan['source_sha256'],'boundary_splits':plan['boundary_splits']})
                    split_parts={(item['module'],item['id']):boundary_split.report(item)['parts'] for item in proof['proofs']}
                parts=split_parts.get((row['module'],row['scope']))
                if parts:
                    next_owed.extend({**row,'scope':part} for part in parts);continue
            failures.append({**row,'valid':False,'reason':'Required original scope was removed without a supported replacement'})
        owed=next_owed
        if steps.get(stage.get('step_id'),{}).get('require_adaptive_layout'):
            require(plan['operation']=='editorial' and plan.get('layout'),'ADAPTIVE_STEP_MISSING')
            adaptive_layout.require_profile(plan['layout'])
            required=[{'module':selection['id'],'scope':scope,'profile':copy.deepcopy(plan['layout']),
                       'basis':steps[stage['step_id']]['goal'],'origin':{'step':stage['step_id'],'module':selection['id'],'scope':scope}}
                      for selection in plan['modules'] for scope in selection.get('layouts',[])]
            require(required,'EMPTY_ADAPTIVE_STEP');owed.extend(required)
    scopes={(module,scope):wf for module,root in roots.items() for scope,wf in beautify.workflows(root).items()}
    profiles=final_layouts[4];context=layered_layout.geometry_context(roots,data)
    for key,guid in final_layouts[3].items():
        if key in scopes:context['common_notes'][scopes[key]]=guid
    reports=list(failures);cache={}
    for row in owed:
        key=row['module'],row['scope'];evidence={**row,'valid':False}
        try:
            require(key in scopes,'FINAL_SCOPE_MISSING')
            require(profiles.get(key)==row['profile'],'PROFILE_DOWNGRADED_OR_MISSING')
            cache_key=key,json.dumps(row['profile'],sort_keys=True)
            if cache_key not in cache:
                cache[cache_key]=layered_layout.validate_and_measure(scopes[key],context=context,regular=True,check_reservations=True,profile=row['profile'])['adaptive']
            metrics=cache[cache_key]
            require(not (row.get('require_viewport_fit') or __import__('terminal_interfaces').requested(state)) or metrics['fits_viewport'],'VIEWPORT_NOT_FIT')
            evidence.update(valid=True,fits_viewport=metrics['fits_viewport'],overflow=metrics['overflow'])
        except ValueError as error:evidence['reason']=str(error)
        reports.append(evidence)
    return reports
