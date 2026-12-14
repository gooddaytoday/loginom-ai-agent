"""Bounded actionable views; complete evidence remains in exclusive JSON reports."""
import hashlib
import json
import math
import sys
from pathlib import Path
LIMIT=8192

def encoded(value):
    return json.dumps(value,ensure_ascii=False,separators=(',',':')).encode('utf8')

def validate_path(report):
    if len(str(Path(report).resolve()).encode('utf8'))>2048:raise ValueError('COMPACT_REPORT_PATH_TOO_LONG')


def sizing_summary(result):
    """Bounded offline estimates; positional scope attribution needs exact cardinality."""
    notes=result.get('note_sizes'); layouts=result.get('layout_evaluations')
    plan=result.get('plan')
    modules=plan.get('modules') if isinstance(plan,dict) else None
    shape_valid=(isinstance(modules,list) and all(isinstance(module,dict) and
                 isinstance(module.get('id'),str) and bool(module['id']) and
                 isinstance(module.get('layouts'),list) and
                 all(isinstance(scope,str) for scope in module['layouts']) for module in modules))
    if shape_valid:
        shape_valid=len({module['id'] for module in modules})==len(modules)
    scopes=[(module['id'],scope) for module in modules for scope in module['layouts']] if shape_valid else []
    mapped=(shape_valid and isinstance(layouts,list) and len(scopes)==len(layouts) and
            len(set(scopes))==len(scopes))
    counts={'fitting':0,'nonfitting':0,'unknown':0};entries=[]
    for index,row in enumerate(layouts if mapped else []):
        overflow=row.get('overflow') if isinstance(row,dict) else None
        valid=(mapped and isinstance(overflow,dict) and all(type(overflow.get(k)) in (int,float) and
               math.isfinite(overflow[k]) and overflow[k]>=0 for k in ('width','height')) and type(row.get('fits_viewport')) is bool)
        status=('fitting' if row['fits_viewport'] and not any(overflow[k] for k in ('width','height')) else 'nonfitting') if valid else 'unknown'
        counts[status]+=1
        if status=='nonfitting' and len(entries)<8:
            module,scope=scopes[index]; pointer='/layout_evaluations/'+str(index)
            entries.append({'module':module if len(encoded(module))<=160 else {'report_pointer':'/plan/modules'},
                'scope':scope if len(encoded(scope))<=160 else {'report_pointer':'/plan/modules'},
                'overflow':{k:overflow[k] for k in ('width','height')},'report_pointer':pointer})
    return {'basis':'offline estimates only','note_count':len(notes) if isinstance(notes,list) else 'unknown',
            'layout_count':len(layouts) if isinstance(layouts,list) else 'unknown',
            'layout_fit_counts':counts if mapped else {k:'unknown' for k in counts},
            'scope_attribution_complete':mapped,
            'nonfitting':entries,'report_pointer':'/layout_evaluations',
            **{key:result[key] if type(result.get(key)) is int and result[key]>=0 else 'unknown'
               for key in ('estimate_evaluation_count','width_bundle_count','width_bundle_limit')}}


def execution_summary(result):
    """Project declared report fields; absent measurements stay unknown."""
    def count(value, numeric=False):
        if isinstance(value,list):return len(value)
        if numeric and type(value) is int and value>=0:return value
        return 'unknown'
    contract=result.get('contract_check');contract=contract if isinstance(contract,dict) else {}
    quality=contract.get('quality');quality=quality if isinstance(quality,dict) else {}
    layouts=result.get('layouts')
    prefix='/layouts';metric_suffix='/layout';overflow_suffix='/adaptive/overflow'
    if not isinstance(layouts,list):
        layouts=contract.get('required_layouts')
        prefix='/contract_check/required_layouts';metric_suffix='';overflow_suffix='/overflow'
    counts={key:count(result.get(key),numeric=key in ('renamed_nodes','documentation_scopes'))
            for key in ('renamed_nodes','documentation_scopes','note_changes')}
    counts.update(layouts=count(layouts),collisions='unknown',references='unknown',
                  consumer_injections=count(result.get('consumer_injections')),access_changes='unknown')
    if result.get('operation')=='input_internalization':counts['references']=count(result.get('references'))
    else:
        injections=result.get('consumer_injections')
        # Both native Modules serializers declare these four identity fields.
        fields=('module','consumer','input','reference')
        if isinstance(injections,list) and all(isinstance(row,dict) and
                all(isinstance(row.get(key),str) and row[key] for key in fields) for row in injections):
            counts['references']=len({(row['module'],row['consumer'],row['reference']) for row in injections})
    effects=result.get('access_effects')
    if isinstance(effects,list) and all(isinstance(row,dict) and isinstance(row.get('rows'),list) for row in effects):
        counts['access_changes']=sum(len(row['rows']) for row in effects)
    overflow={'count':'unknown','max_width':'unknown','max_height':'unknown','entries':[]}
    if isinstance(layouts,list):
        collisions=[];overflows=[]
        for index,row in enumerate(layouts):
            metric=row.get('layout') if metric_suffix and isinstance(row,dict) else row
            if not isinstance(metric,dict):continue
            collision=metric.get('occupied_collisions')
            if type(collision) is int and collision>=0:collisions.append(collision)
            adaptive=metric.get('adaptive') if metric_suffix else metric
            value=adaptive.get('overflow') if isinstance(adaptive,dict) else None
            if not isinstance(value,dict):continue
            width,height=value.get('width'),value.get('height')
            if not all(type(number) in (int,float) and math.isfinite(number) and number>=0 for number in (width,height)):continue
            overflows.append((width,height))
            if (width or height) and len(overflow['entries'])<8:
                overflow['entries'].append({'report_pointer':prefix+'/'+str(index)+metric_suffix+overflow_suffix})
        if len(collisions)==len(layouts):counts['collisions']=sum(collisions)
        if len(overflows)==len(layouts):
            overflow.update(count=sum(bool(width or height) for width,height in overflows),
                            max_width=max((width for width,height in overflows),default=0),
                            max_height=max((height for width,height in overflows),default=0))
    def strings(value):return isinstance(value,list) and all(isinstance(v,str) for v in value)
    def access(row):
        return isinstance(row,dict) and all(isinstance(row.get(k),str) for k in ('module','connection','to')) and 'from' in row and (row['from'] is None or isinstance(row['from'],str)) and strings(row.get('reference_owners'))
    def setting(row):
        return isinstance(row,dict) and isinstance(row.get('setting'),str) and row.get('scope')=='package' and 'before' in row and (row['before'] is None or isinstance(row['before'],str)) and isinstance(row.get('after'),str) and strings(row.get('affected_files'))
    fields={}
    for key,validator in (('dependency_access_adjustments',lambda v:isinstance(v,list) and all(access(r) for r in v)),
                          ('module_map',lambda v:isinstance(v,dict) and all(isinstance(k,str) and isinstance(r,str) for k,r in v.items())),
                          ('renamed_modules',strings),('package_setting_changes',lambda v:isinstance(v,list) and all(setting(r) for r in v))):
        value=result.get(key);valid=validator(value)
        counts[key]=len(value) if valid else 'unknown'
        entry={'count':counts[key]}
        if key in result:entry['report_pointer']='/'+key
        if valid:
            rows=[{'alias':k,'module':v} for k,v in value.items()] if key=='module_map' else value
            columns={'dependency_access_adjustments':('module','connection','from','to','reference_owners'),'package_setting_changes':('setting','scope','before','after','affected_files')}.get(key)
            if columns:rows=[{k:r[k] for k in columns} for r in rows]
            entry['entries']=[r if len(encoded(r))<=384 else {'report_pointer':'/'+key+'/'+str(i) if key!='module_map' else '/module_map'} for i,r in enumerate(rows[:8])]
        fields[key]=entry
    counts['access_effects']=counts['access_changes']
    if 'dependency_access_adjustments' in result:
        counts['access_changes']='unknown' if 'access_effects' in result else counts['dependency_access_adjustments']
    summary={'counts':counts,'overflow':overflow,'actual_fields':fields}
    if isinstance(quality.get('module_plan_table'),str):summary['module_plan_table_ref']='/contract_check/quality/module_plan_table'
    elif isinstance(result.get('design_check'),dict) and isinstance(result['design_check'].get('module_plan_table'),str):
        summary['module_plan_table_ref']='/design_check/module_plan_table'
    elif isinstance(result.get('module_plan_table'),str):summary['module_plan_table_ref']='/module_plan_table'
    return summary

def compact(result, report, context=None):
    if result.get('schema')=='package-beautify-saved-facts-view-1':
        value={**result,'report':{'path':str(Path(report).resolve()),'sha256':hashlib.sha256(Path(report).read_bytes()).hexdigest()}}
        if len(encoded(value))<=LIMIT:return value
        value={key:item for key,item in value.items() if key not in ('items','fragment','value','next_actions')}
        value.update(content_complete=False,full_content_ref='/',next_actions=[])
        if 'fragment_complete' in value:value['fragment_complete']=False
        value['next_actions']=[{'action':'read_saved_report','path':value['report']['path'],'sha256':value['report']['sha256'],'pointer':'/','requires':'Read the existing saved report, including required_recovery and next_actions.'}]
        if len(encoded(value))>LIMIT:raise ValueError('Compact saved facts recovery exceeds budget')
        return value
    path=Path(report).resolve();context=context or {}
    reference={'path':str(path),'sha256':hashlib.sha256(path.read_bytes()).hexdigest()}
    output={'schema':'package-beautify-compact-1','report':reference,'next_actions':[]}
    if 'plan_output' in result:output['plan_output']=result['plan_output']
    if context.get('command')=='size-notes':output['sizing_summary']=sizing_summary(result)
    if result.get('view') in ('own-xml','own-xml-fragment','declared-grouping'):
        for key in ('view','source_sha256','page_complete','scan_complete','fragment_complete','next_offset','total','char_start','char_end','absent'):
            if key in result:output[key]=result[key]
        output['content_ref']={'report_pointer':'/','requires':'Read this saved bounded view; compact contains navigation only.'}
        for index,action in enumerate(result.get('next_actions',[])):
            if len(encoded({**output,'next_actions':output['next_actions']+[action]}))<=LIMIT:output['next_actions'].append(action)
            else:output['next_actions'].append({'action':'read_navigation','report_pointer':'/next_actions/'+str(index)})
        if result.get('required_retrievals'):output['required_retrievals_ref']='/required_retrievals'
        if len(encoded(output))>LIMIT:raise ValueError('COMPACT_REPORT_REFERENCE_EXCEEDS_BUDGET')
        return output
    snapshots=('propose','analyze','decisions','inspect','prepare','search-boundary','quality')
    validations=('preflight','validate','check-design','size-notes','check-results','bind-design')
    phase=context.get('phase') or ('planning_snapshot' if context.get('command') in snapshots else 'candidate_validation' if context.get('command') in validations else 'execution_audit')
    output['phase']=phase
    if isinstance(result.get('editorial_preview'),dict):
        preview=result['editorial_preview']
        output['editorial_preview']={'state':'forecast','scope_count':len(preview['scopes']),'report_pointer':'/editorial_preview','semantic_correctness':'not_verified','write_authority':False}
    review=result.get('source_evidence_review')
    if isinstance(review,dict):
        summary={key:review[key] for key in ('schema','source_sha256','plan_sha256','counts',
                 'projection_complete','omitted','limits') if key in review}
        summary['full_review_ref']='/source_evidence_review'
        if len(json.dumps(summary,ensure_ascii=False,indent=2).encode('utf8'))+1>4096:
            summary={key:summary[key] for key in ('schema','source_sha256','plan_sha256','projection_complete','full_review_ref') if key in summary}
        output['source_evidence_review']=summary
        output['next_actions'].append({'action':'review_source_evidence','report_pointer':'/source_evidence_review',
            'requires':'Compare proposed texts with source facts; recover omitted targets using exact source views.'})
    audit=result.get('source_identifier_audit')
    if isinstance(audit,dict) or 'requires_destructive_note_rework' in result or context.get('command')=='validate':
        output['source_identifier_audit']={
            key:audit.get(key,'unknown') if isinstance(audit,dict) else 'unknown'
            for key in ('counts','scan_complete','omitted_records','omitted_review_records','omitted_source_refs','semantic_correctness')}
        if isinstance(audit,dict):
            for key in ('policy','omitted_casefold_candidates','omitted_casefold_source_refs'):
                if key in audit:output['source_identifier_audit'][key]=audit[key]
            output['source_identifier_audit']['full_audit_ref']='/source_identifier_audit'
            output['next_actions'].append({'action':'review_source_identifiers','report_pointer':'/source_identifier_audit',
                'requires':'Read warnings and unchecked mentions against original source before semantic claims; matches do not prove roles or native behavior. Preserve author fragments.'})
        else:
            output['source_identifier_audit']['availability']='unavailable'

    if phase=='execution_audit' and any(key in result for key in ('renamed_nodes','documentation_scopes','note_changes','layouts','contract_check','consumer_injections','access_effects','module_plan_table','operation','dependency_access_adjustments','module_map','renamed_modules','package_setting_changes')):
        output['execution_summary']=execution_summary(result)
    prediction=context.get('prediction_result');prediction_path=context.get('prediction_path')
    if context.get('command')=='bind-design' and isinstance(prediction,dict) and prediction_path is not None:
        prediction_path=Path(prediction_path).resolve()
        ref={'path':str(prediction_path),'sha256':hashlib.sha256(prediction_path.read_bytes()).hexdigest()}
        metrics=prediction.get('package_metrics');metrics=metrics if isinstance(metrics,dict) else {}
        rows=metrics.get('overloaded_scopes');ports=prediction.get('port_limit_violations')
        overloaded={'count':len(rows) if isinstance(rows,list) else 'unknown','report_pointer':'/package_metrics/overloaded_scopes'}
        if isinstance(rows,list):
            overloaded['entries']=[{key:row[key] if len(encoded(row[key]))<=160 else {'report_pointer':'/package_metrics/overloaded_scopes/'+str(index)+'/'+key} for key in ('module','scope','ordinary_elements','element_limit','depth','depth_limit','overloaded','depth_exceeded','raw_inherited_unknown') if key in row} for index,row in enumerate(rows[:8]) if isinstance(row,dict)]
        output['prediction']={'report':ref,'limit_basis':metrics.get('limit_basis','unknown'),'limits':metrics.get('limits','unknown'),'overloaded_scopes':overloaded,'port_limit_violations':{'count':len(ports) if isinstance(ports,list) else 'unknown','report_pointer':'/port_limit_violations'}}
        for key in ('limits','limit_basis'):
            if len(encoded(output['prediction'][key]))>512:output['prediction'][key]={'report_pointer':'/package_metrics/'+key}
    def at(route):
        value=result
        for part in route.split('/'):
            if not isinstance(value,dict) or part not in value:return None
            value=value[part]
        return value
    violation_path=next((p for p in ('design_check/violations','violations','contract_check/quality/violations') if isinstance(at(p),list)),None)
    if violation_path:
        values=at(violation_path)
        entries=[]
        for index,row in enumerate(values[:8]):
            if not isinstance(row,dict):continue
            pointer='/'+violation_path+'/'+str(index)
            entries.append({**{key:row[key] if len(encoded(row[key]))<=160 else {'report_pointer':pointer+'/'+key} for key in ('reason','module','scope','metric') if key in row},'report_pointer':pointer})
        output['design_violations']={'count':len(values),'entries':entries,'report_pointer':'/'+violation_path,'report_sha256':reference['sha256']}
    else:output['design_violations']={'count':'unknown'}
    dossier=result.get('dossier')
    if isinstance(dossier,dict) and isinstance(dossier.get('modules'),list):
        scopes=[scope for module in dossier['modules'] for scope in module.get('scopes',[])]
        output['dossier']={'report_pointer':'/dossier','report_sha256':reference['sha256'],'scope_count':len(scopes),'own_node_count':sum(len(scope.get('nodes',[])) for scope in scopes),'rename_candidate_count':sum(len(module.get('nodes',[])) for module in result.get('modules',[]))}
        if isinstance(dossier.get('semantic_facts'),list):
            output['dossier'].update({'semantic_facts_ref':'/dossier/semantic_facts','semantic_fact_count':len(dossier['semantic_facts'])})
    if isinstance(result.get('access_effects'),list):
        output['access_effects']={'count':sum(len(plan.get('rows',[])) for plan in result['access_effects']),'report_pointer':'/access_effects','report_sha256':reference['sha256']}
    if phase=='planning_snapshot':
        output['planning_status']='in_progress'
        output['continuation']='Continue the current request through selected read-only evidence and candidate validation to one concrete achievable plan; this snapshot is not a final answer.'
    analysis=result.get('analysis',result)
    for key in ('valid','status','source_sha256','analysis_sha256','completion_status','original_goal_achieved','output','package','report_link','package_link','final_answer','diagnostic_data','contract_template','mechanical_evidence','semantic_selection_required','write_authority','required_slots'):
        value=result.get(key,analysis.get(key))
        if value is not None:
            output[key]=value if len(encoded(value))<=1024 else {'report_pointer':'/'+key}
    if 'diagnostic' in result:
        output['diagnostic']=str(result['diagnostic'])[:384]
        read_only=context.get('command') in ('decisions','propose','analyze','inspect','prepare','preflight','bind-design','validate','check-design','size-notes','check-results','search-boundary','quality')
        output['classification']='read_only_failure' if read_only else 'unsafe_or_unknown_failure'
        output['requires_state_check']=not read_only
        output['next_actions'].append({'action':'inspect_diagnostic' if read_only else 'check_registered_state','requires':'Read-only command gave no package mutation authority.' if read_only else 'Resolve actual registered outcome before dependent mutation, pruning or retry.'})
        output['full_diagnostic_ref']='/diagnostic'
    def lookup(paths):
        for route in paths:
            value=result
            for key in route.split('/'):
                if not isinstance(value,dict) or key not in value:break
                value=value[key]
            else:return value
        return 'unknown'
    output['proof_facts']={
        'correctness_valid':lookup(['correctness_valid','design_check/correctness_valid','contract_check/quality/correctness_valid']),
        'topology_valid':lookup(['topology_comparison/valid','design_check/topology_comparison/valid']),
        'goal_achieved':lookup(['original_goal_achieved','design_check/original_goal_achieved','contract_check/original_goal_achieved']),
        'completion_status':lookup(['completion_status','design_check/completion_status'])}
    for key in ('correctness_valid','topology_valid','goal_achieved'):
        if type(output['proof_facts'][key]) is not bool:output['proof_facts'][key]='unknown'
    if output['proof_facts']['completion_status'] not in ('completed_agreed_scope','partial_original_goal','blocked'):output['proof_facts']['completion_status']='unknown'
    if phase=='planning_snapshot':output['proof_facts']='not_applicable'
    facts=[]
    def collect(value,path='',depth=0):
        if depth>7 or len(facts)>=8:return
        if isinstance(value,dict):
            for key,item in value.items():
                location=path+'/'+key
                if key in ('package_setting_changes','collisions','overflow','overflows','fit','fits','outside_viewport','note_display','occupied_collisions','overflow_1600_width','overflow_1000_height','fits_viewport','content_reservation_violations','navigation_reservation_violations'):
                    facts.append({'path':location,'value':item if len(encoded(item))<=512 else {'count':len(item) if isinstance(item,(list,dict)) else None,'report_pointer':location}})
                    if len(facts)>=8:return
                elif key in ('design_check','correctness_checks','report','result','layouts','layout','quality','views','note_display','adaptive'):collect(item,location,depth+1)
        elif isinstance(value,list):
            for index,item in enumerate(value[:8]):collect(item,path+'/'+str(index),depth+1)
    collect(result)
    output['existing_fit_and_setting_facts']=facts or ('not_applicable' if phase=='planning_snapshot' else 'unknown')
    for key in ('note_display','note_effects','available_note_scopes','selected_scope_count','selected_module_count','available_scope_count','note_scope_selection','required_editorial_cases','required_documentation_scopes','authoring_template','diagnostic_available','reanalysis_required','observation_count','group_count'):
        value=result.get(key,analysis.get(key))
        if value is not None:output[key]=value if len(encoded(value))<=1024 else {'report_pointer':'/'+key,'count':len(value)}
    conflicts = result.get('public_interface_conflicts')
    if conflicts:
        output['public_interface_conflicts'] = {'count': len(conflicts), 'blocking': False,
                                                'report_pointer': '/public_interface_conflicts'}
    if result.get('graph_cuts'):
        output['graph_cuts'] = {'count': len(result['graph_cuts']), 'report_pointer': '/graph_cuts'}
    scopes=result.get('required_documentation_scopes')
    if isinstance(scopes,dict) and isinstance(output.get('required_documentation_scopes'),dict) and 'report_pointer' in output['required_documentation_scopes']:
        output['required_documentation_scopes']={'count':scopes['count'],'selectors':{'report_pointer':'/required_documentation_scopes/selectors','count':scopes['count']}}
    effects=result.get('note_effects',analysis.get('note_effects'))
    if isinstance(effects,dict):
        output['note_effects']={key:effects[key] for key in ('intent','policy_if_notes_selected','source_note_count','affected_source_note_count','effect_applicability','required_coverage_scope_count','all_source_notes_in_affected_modules_consumed','fresh_note_guids_required','preserve_old_note_objects_supported','replacement_consent_required','consent_flag','requires_apply_flag','apply_flag','approval_policy','verbatim_text_preservation','write_authority') if key in effects}
        output['note_effects']['full_effects_ref']='/note_effects' if 'note_effects' in result else '/analysis/note_effects'
    for key in ('package_identity','report_identity','verified_stage_summaries','proposal_presentation'):
        if key in result:
            output[key]=result[key] if len(encoded(result[key]))<=1024 else {'report_pointer':'/'+key}
    actions=list(result.get('next_actions',[]))
    if isinstance(result.get('proposal_presentation'),dict):
        actions.insert(0,{'action':'read_generated_proposal','report_pointer':'/proposal_presentation','requires':'Read the generated proposal before approval; recover its actual paths from the saved report.'})
    if 'analysis' in result:
        source=result.get('planning_snapshot',{}).get('source')
        output['route']='editorial' if result.get('design',{}).get('quality_goal',{}).get('kind')=='editorial' else 'structure'
        output['counts']={key:len(analysis.get(key,[])) for key in ('objects','screens','candidates','product_candidates')}
        base=[sys.executable,'-B',str(Path(__file__).with_name('beautify.py'))]
        actions=[{'action':'prepare','requires':'choose the nearest actual operation; inspect saved facts from its recipe', 'argv':base+['prepare',source,'--analysis',str(path),'--operation',output['route'],'--directory',str(path.with_name(path.stem+'-draft')),'--compact','--report',str(path.with_name(path.stem+'-recipe.json'))]}]
    if 'analysis' in result and output.get('route')=='editorial':
        available=analysis.get('available_note_scopes',[])
        prepare_action=actions[-1]
        prepare_action['action']='prepare_rename_layout';prepare_action['argv'].extend(['--intent','rename-layout'])
        if len(available)==1:
            note_action={'action':'prepare_notes','requires':'Only for requested notes; agree exact display/author-note effects before execution.',
                'argv':prepare_action['argv'][:-2]+['--intent','notes','--note-scope',available[0]]}
            actions.append(note_action)
        else:
            actions.append({'action':'select_note_scopes','selectors':available if len(encoded(available))<512 else {'report_pointer':'/analysis/available_note_scopes'},'syntax':'prepare SOURCE --analysis PROPOSAL --operation editorial --intent notes --note-scope MODULE:SCOPE --directory NEW --compact --report NEW_REPORT'})
    for action in actions[:16]:
        if len(encoded({**output,'next_actions':output['next_actions']+[action]}))<LIMIT-2048:output['next_actions'].append(action)
    if 'source_facts_bundle' in result:output['source_facts_bundle']=result['source_facts_bundle']
    if 'managed_recipe' in result:output['managed_recipe_ref']='/managed_recipe'
    if isinstance(result.get('items'),list):
        section=result.get('section') or context.get('section')
        output.update(section=section,offset=result.get('offset',0),total=result.get('total'),items=[])
        if section=='module-overview':
            output.update({key:result[key] for key in ('diagnostic_available','reanalysis_required','observation_count','group_count')})
        if section=='graph' and 'physical_cut' in result:
            summary=result['physical_cut']
            output['physical_cut']=summary if len(encoded(summary))<=1024 else {'report_pointer':'/physical_cut'}
        if context.get('source'):
            output['detail_command_template']={'argv':[sys.executable,'-B',str(Path(__file__).with_name('beautify.py')),'decisions',context['source'],'--section','detail','--pointer','ANALYSIS_POINTER','--limit','100','--compact','--report','NEW_REPORT'],
                'arguments':'Use a facet pointer for ANALYSIS_POINTER and an unused report path for each call; selected reading does not close other obligations.'}
        for index,item in enumerate(result['items']):
            detail={'report_pointer':'/items/'+str(index)}
            if section=='module-overview':
                item={key:item[key] for key in ('group_id','group_key','observation_count','sample_observation_ref')}
                item['observation_refs_ref']='/items/'+str(index)+'/observation_refs'
            entry=item if len(encoded(item))<=1024 else {**{k:item[k] if len(encoded(item[k]))<=256 else {'report_pointer':'/items/'+str(index)+'/'+k} for k in ('item_id','kind','status','label','module','scope','case_id','facet_count','reason_codes','group_id','group_key','observation_count','sample_observation_ref','observation_refs_ref') if k in item},'detail_ref':detail}
            if len(encoded({**output,'items':output['items']+[entry]}))>LIMIT-1024:break
            output['items'].append(entry)
        count=len(output['items']);output['returned']=count
        output['next_offset']=output['offset']+count if count<len(result['items']) else result.get('next_offset')
        if output['next_offset'] is not None and context.get('source') and section in ('components','products','archive','archive-cuts','objects','facts','drafts','modules','module-overview','graph','worklist','detail'):
            output['next_actions'].insert(0,{'action':'next_page','argv':[sys.executable,'-B',str(Path(__file__).with_name('beautify.py')),'decisions',context['source'],'--section',section,'--offset',str(output['next_offset']),'--limit','100' if section=='worklist' else '10','--compact','--report',str(path.with_name(path.stem+'-next.json'))]})
    if phase=='planning_snapshot' and 'diagnostic' not in result:
        action={'action':'continue_selected_evidence','requires':'Select unresolved subject facets using detail_command_template or the full report; then fill and validate the nearest candidate before presenting one concrete plan. End of this page selection does not prove plan readiness.', 'report_pointer':'/items' if 'items' in result else '/'}
        if not output['next_actions'] or output.get('next_offset') is None:output['next_actions'].append(action)
    for action in output['next_actions']:
        if action.get('action')=='next_page':
            for key,value in context.get('filters',{}).items():
                if value is not None:action['argv'].extend(['--'+key,*([str(part) for part in value] if isinstance(value,list) else [str(value)])])
    output['next_actions']=output['next_actions'][:16]
    if not output['next_actions'] and not result.get('items'):
        output['next_actions']=[{'action':'inspect_result_field','report_ref':'report','pointer':'/diagnostic' if 'diagnostic' in result else '/'}]
    admission=result.get('structural_admission')
    if isinstance(admission,dict):
        output['structural_admission']={key:admission.get(key,'unknown') for key in ('status','finding_count','retained_original_count')}
        output['structural_admission']['report_pointer']='/structural_admission'
        output['structural_admission']['write_authority']=False
    if result.get('has_pending_attempts') is True:
        output.update(has_pending_attempts=True,pending_attempt_count=result['pending_attempt_count'],
            continuation='blocked_pending_attempt',pending_attempts_ref='/pending_attempts',requires_state_check=True)
        output['next_actions'].insert(0,{'action':'check_registered_state','requires':'Preserve state and unknown files; establish old process quiescence. Pending attempts prohibit dependent mutation/retry/publication.'})
    if len(encoded(output))<=LIMIT:return output
    # Never trade away the state-check requirement to fit optional projections.
    required=[action for action in output['next_actions'] if action.get('action')=='check_registered_state']
    optional=[action for action in output['next_actions'] if action.get('action')!='check_registered_state']
    output['next_actions']=required
    output['budget_references']=[]
    projections=('sizing_summary','proposal_presentation','verified_stage_summaries','package_identity','report_identity','existing_fit_and_setting_facts','note_display','note_effects','available_note_scopes','required_slots','graph_cuts','public_interface_conflicts',
                 'required_documentation_scopes','diagnostic_data','output','package','package_link','report_link','final_answer','counts','route')
    for key in projections:
        if len(encoded(output))<=LIMIT:break
        if key in output:
            pointer='/'+key if key in result else '/'
            output[key]={'report_pointer':pointer,'projection':key}
            output['budget_references'].append(key)
    # A pathological aggregate may also contain a large page. Reference its full
    # retained array rather than clipping values or losing the original cursor.
    if len(encoded(output))>LIMIT and 'items' in output:
        output['items']=[{'detail_ref':{'report_pointer':'/items','all_reported_items':True}}]
        output['budget_references'].append('items')
        output['returned']=result.get('returned',len(result['items']))
        output['next_offset']=result.get('next_offset')
    if len(encoded(output))>LIMIT:
        preserved={key:output[key] for key in ('schema','report','valid','status','classification','requires_state_check',
            'original_goal_achieved','completion_status','proof_facts','phase','planning_status','has_pending_attempts','pending_attempt_count','continuation','pending_attempts_ref','structural_admission','design_violations','dossier','access_effects','prediction','execution_summary') if key in output}
        preserved.update({key:{'report_pointer':'/'+key} for key in ('proposal_presentation','verified_stage_summaries','package_identity','report_identity') if key in result})
        output={**preserved,'next_actions':required,'budget_references':{'report_pointer':'/','all_optional_fields':True}}
    # Restore actionable guidance only when it fits the remaining global budget.
    for action in optional:
        if len(encoded({**output,'next_actions':output['next_actions']+[action]}))<=LIMIT:
            output['next_actions'].append(action)
    if len(encoded(output))>LIMIT:
        if 'execution_summary' in output:
            output['execution_summary']['overflow'].pop('entries',None)
            output['execution_summary']['actual_fields']={'report_pointer':'/'}
        if 'prediction' in output:output['prediction']['overloaded_scopes'].pop('entries',None)
        if isinstance(output.get('design_violations'),dict):
            output['design_violations'].pop('entries',None)
    if len(encoded(output))>LIMIT:
        # Invalid overlong scalar authority fields stay addressable, never cut.
        for key in ('status','valid','original_goal_achieved','completion_status'):
            if key in output and type(output[key]) is not bool:output[key]={'report_pointer':'/'+key}
    if len(encoded(output))>LIMIT:raise ValueError('COMPACT_REPORT_REFERENCE_EXCEEDS_BUDGET')
    return output

def reserve(report, protected, *, compact_output=False):
    if compact_output:validate_path(report)
    path=Path(report)
    for parent in [path,*path.parents]:
        if parent.is_symlink() or parent.exists() and getattr(parent.lstat(),'st_file_attributes',0)&1024:raise ValueError('Refuse linked report path')
    if path.exists() or path.resolve() in {Path(p).resolve() for p in protected if p is not None}:raise ValueError('Refuse existing/aliased report')
    return path.open('x',encoding='utf8')
