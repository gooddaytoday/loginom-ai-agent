"""Mechanical drafts for existing public plans, without semantic write authority."""
import hashlib
import json
import sys
from pathlib import Path

import beautify
import decisions
import quality


def snapshot(source, analysis, goal):
    import run_manager
    value={'terminal_interface_policy':__import__('terminal_interfaces').POLICY,'source':str(Path(source).resolve()),'source_sha256':beautify.file_hash(source),
           'context':str(Path(source).resolve().parent),'dependencies':run_manager.dependencies(source),
           'implementation_sha256':run_manager.implementation_hash(),'selected_modules':analysis['selected_modules'],
           'analysis_sha256':analysis['analysis_sha256'],'quality_goal':goal}
    return {**value,'sha256':decisions.digest(value)}


def prepare(source, saved, operation, directory, note_scopes=None, intent=None, *, authoring=None, facts=None, work=None, step=None, all_note_scopes=False):
    if type(all_note_scopes) is not bool:raise ValueError('all_note_scopes must be bool')
    if all_note_scopes and (operation!='editorial' or intent!='notes' or note_scopes is not None):raise ValueError('All note scopes require editorial notes intent without exact selectors')
    if bool(authoring)!=bool(facts):raise ValueError('authoring and facts must be supplied together')
    captured={Path(p):Path(p).read_bytes() for p in (authoring,facts) if p is not None}
    authored=json.loads(captured[Path(authoring)].decode('utf-8-sig'),object_pairs_hook=beautify.unique_keys) if authoring else None
    bundle=json.loads(captured[Path(facts)].decode('utf-8-sig'),object_pairs_hook=beautify.unique_keys) if facts else None
    if step is not None and work is None:raise ValueError('AUTHORING_UNVERIFIED_STEP_REF: step requires work')
    history=None
    if work is not None:
        import planning_history
        if authored is not None and ('project' in authored or step is not None and step!=authored.get('step_id')):raise ValueError('AUTHORING_SEALED_CONTRACT_MISMATCH')
        history=planning_history.Context(work,source,operation,authored.get('step_id') if authored is not None else step)
    if authored is not None:
        import prepared_facts,planning_authoring
        prepared_facts.authenticate(bundle)
        if history is not None:history.bind(bundle)
        planning_authoring.keys(authored,('schema','snapshot_sha256','operation','step_id','basis','selection','native_options','project','proposal','terminal_interface_policy','graph_cuts'))
        if not isinstance(authored.get('selection'),dict):raise ValueError('AUTHORING_MISSING_SEMANTIC_FIELD')
    if authored is not None and operation=='editorial':
        selectors=[]
        for row in authored.get('selection',{}).get('documentation',[]):
            if not isinstance(row,dict) or not isinstance(row.get('scope'),dict):raise ValueError('AUTHORING_MISSING_SEMANTIC_FIELD')
            selected=row['scope']
            if set(selected)=={'owner'}:
                owner=selected['owner']
                if history is not None and set(owner) in ({'original_case'},{'group'}):
                    row=history.resolve(owner,bundle);owner={'case':row['case_id']}
                matches=[r for r in bundle['node_index'] if set(owner)=={'case'} and r['case_id']==owner['case']]
                if len(matches)!=1:raise ValueError('AUTHORING_UNKNOWN_OR_AMBIGUOUS_REF')
                selected={'module':matches[0]['module'],'scope':matches[0]['node']}
            if set(selected)!={'module','scope'}:raise ValueError('AUTHORING_UNKNOWN_OR_AMBIGUOUS_REF: documentation requires exact module/scope')
            selectors.append(selected['module']+':'+selected['scope'])
        if intent=='rename-layout' and selectors or intent=='notes' and not selectors or note_scopes is not None and set(note_scopes)!=set(selectors):raise ValueError('AUTHORING_OPERATION_MISMATCH: note selectors')
        note_scopes=selectors or None
    if intent=='notes' and not note_scopes and not all_note_scopes:raise ValueError('Notes intent requires exact --note-scope selectors from available_note_scopes')
    if intent=='rename-layout' and note_scopes:raise ValueError('Rename/layout-only intent must not create notes')
    if operation not in ('structure','modules','archive','editorial'):raise ValueError('Unsupported operation')
    proposal_bytes=Path(saved).read_bytes()
    proposal=json.loads(proposal_bytes.decode('utf-8-sig'),object_pairs_hook=beautify.unique_keys)
    analysis=decisions.saved_analysis(proposal)
    if 'design' not in proposal or proposal.get('planning_snapshot')!=snapshot(source,analysis,proposal['design']['quality_goal']):
        raise ValueError('STALE_PLANNING_SNAPSHOT: run one fresh propose')
    if analysis['source_sha256']!=beautify.file_hash(source):raise ValueError('STALE_SOURCE')
    def check_freshness():
        if history is not None:history.fresh()
        if any(path.read_bytes()!=value for path,value in captured.items()):raise ValueError('AUTHORING_SNAPSHOT_MISMATCH: changed input')
        if Path(saved).read_bytes()!=proposal_bytes:
            raise ValueError('STALE_PROPOSAL: run one fresh propose')
        if proposal['planning_snapshot']!=snapshot(source,analysis,proposal['design']['quality_goal']):
            raise ValueError('STALE_PLANNING_SNAPSHOT: run one fresh propose')
    directory=Path(directory)
    if directory.exists() or directory.is_symlink():raise ValueError('Prepare directory must be new')
    for parent in directory.parents:
        if parent.is_symlink() or parent.exists() and getattr(parent.lstat(),'st_file_attributes',0)&1024:
            raise ValueError('Refuse linked prepare directory')
    _,data,roots=beautify.load(source)
    available=[module+':'+scope for module in analysis['selected_modules'] for scope in beautify.workflows(roots[module])]
    ordered=[s for s in analysis.get('available_note_scopes',[]) if s in available]
    ordered.extend(s for s in available if s not in ordered)
    if all_note_scopes:
        if authored is not None and set(note_scopes or [])!=set(ordered):raise ValueError('AUTHORING_OPERATION_MISMATCH: all note scopes require complete documentation')
        note_scopes=ordered
    if bundle is not None:
        if operation=='structure' and bundle.get('terminal_interface_policy')!=__import__('terminal_interfaces').POLICY:raise ValueError('TERMINAL_INTERFACE_POLICY_REQUIRED')
        if bundle['planning_snapshot']!=proposal['planning_snapshot'] or bundle['analysis_ref']['sha256']!=hashlib.sha256(proposal_bytes).hexdigest():raise ValueError('AUTHORING_SNAPSHOT_MISMATCH')
    rows=[]
    for module in analysis['selected_modules']:
        if operation=='structure':
            rows.append({'id':module,'scopes':[{'id':'','members':[node.get('Guid') for node in roots[module].findall('WorkFlow/Nodes/Item')],
                'groups':[],'notes':[]}]})
        elif operation=='modules':rows.append({'id':module,'moduleDisplayName':''})
        elif operation=='archive':rows.append({'id':module,'roots':[],'notes':[],'relocation_map':[]})
        else:rows.append({'id':module,'renames':[],'notes':[],'layouts':[],'coverage':[]})
    if note_scopes:
        import editorial,uuid
        for selector in note_scopes:
            module,separator,scope=selector.partition(':')
            if not separator or module not in analysis['selected_modules'] or scope not in beautify.workflows(roots[module]):raise ValueError('Unknown note scope selector')
            selection=next(row for row in rows if row['id']==module)
            if operation!='editorial':raise ValueError('Note selectors require editorial operation')
            workflow=beautify.workflows(roots[module])[scope];old=list(workflow.findall('Annotations/Item'))
            identity=str(uuid.uuid5(uuid.NAMESPACE_URL,analysis['source_sha256']+module+scope+'documentation'))
            note={'action':'replace' if old else 'add','scope':scope,'id':identity,'text':'','size':{'width':640,'height':240},'provenance':[editorial.provenance(scope,item) for item in old]}
            if old:note.update(sources=[beautify.scoped(scope,item.get('Guid')) for item in old],preserve_text=False)
            selection['notes'].append(note);selection['layouts'].append(scope)
            selection['coverage'].append({'scope':scope,'note':identity,'basis':'','evidence_nodes':[beautify.scoped(scope,node.get('Guid')) for node in workflow.findall('Nodes/Item')]})
    plan={'operation':operation,'source_sha256':analysis['source_sha256'],'modules':rows}
    if operation=='editorial' and note_scopes:plan['layout']={'mode':'adaptive','viewport':{'width':1400,'height':800},'presentation':'compact'}
    if operation=='structure':plan.update(activation_policy=quality.POLICY,structure_goal='module-roots',terminal_interface_policy=__import__('terminal_interfaces').POLICY)
    if operation=='modules':plan['moves']=[]
    choices={'basis':'','quality_goal':proposal['design']['quality_goal']}
    # Semantic basis is intentionally empty: these are not bindable decisions.
    scripts=Path(__file__).resolve().parent
    command=[sys.executable,'-B','-X','utf8',str(scripts/'beautify.py')]
    recipe={'schema':'package-beautify-prepare-1','source_sha256':analysis['source_sha256'],
            'semantic_selection_required':True,'write_authority':False,
            'unresolved':['Choose semantic grouping/names/text and supply nonempty evidence-based choices.basis.',
                          'Select concrete results and disclose material effects in the single plan before begin.',
                          'Declare only actual planned steps in the existing run contract; no spare IDs.'],
            'next_actions':[{'action':'edit_plan','path':str((directory/'plan.json').resolve())},
                {'action':'edit_choices','path':str((directory/'choices.json').resolve())},
                {'action':'bind_design','argv':command+['bind-design',str(Path(source).resolve()),str((directory/'plan.json').resolve()),
                 '--choices',str((directory/'choices.json').resolve()),'--report',str((directory/'design.json').resolve()),'--compact']}],
            'managed_recipe':{'begin':[sys.executable,'-B',str(scripts/'run_manager.py'),'begin',str(Path(source).resolve()),'<NEW_WORK>','--contract','<AGREED_CONTRACT>'],
                'stage':[sys.executable,'-B',str(scripts/'run_manager.py'),'stage','<WORK>',str((directory/'plan.json').resolve()),'--design',str((directory/'design.json').resolve()),'--step','<DECLARED_STEP_ID>'],
                'check':[sys.executable,'-B',str(scripts/'run_manager.py'),'check','<WORK>'],
                'finish':[sys.executable,'-B',str(scripts/'run_manager.py'),'finish','<WORK>','<CHANGES_MARKDOWN>']}}
    import editorial
    mechanical={'source_sha256':analysis['source_sha256'],'scopes':[{'module':module,'scope':scope,
        'members':[beautify.scoped(scope,node.get('Guid')) for node in workflow.findall('Nodes/Item')],
        'notes':[editorial.provenance(scope,note) for note in workflow.findall('Annotations/Item')]}
        for module in analysis['selected_modules'] for scope,workflow in beautify.workflows(roots[module]).items()]}
    contract={'schema':'package-beautify-run-contract-1','source_sha256':analysis['source_sha256'],
              'selected_modules':analysis['selected_modules'],'original_goal':'','quality_goal':choices['quality_goal'],
              'steps':[{'id':operation+'-1','operation':operation,'goal':''}]}
    contract['terminal_interface_policy']=__import__('terminal_interfaces').POLICY
    if operation=='editorial' and note_scopes:contract['steps'][0].update(require_notes=True,require_adaptive_layout=True)
    import result_contracts
    endpoints=[]
    for module in analysis['selected_modules']:
        for scope,workflow in beautify.workflows(roots[module]).items():
            for node in workflow.findall('Nodes/Item'):
                for port in node.findall('OutputPorts/Item'):
                    endpoint={'module':module,'node':beautify.scoped(scope,node.get('Guid')),'port':port.get('Guid')}
                    try:
                        result_contracts.endpoint(roots,endpoint)
                        endpoints.append({'source':endpoint,'native_endpoint_verified':True,'selected':False})
                    except ValueError as error:
                        endpoints.append({'source':endpoint,'native_endpoint_verified':False,'diagnostic':str(error),'selected':False})
    mechanical['output_endpoint_candidates']=endpoints
    mechanical['operation_slots']={
        'structure':{'group':{'id':'','name':'','members':[],'results':[],'completion':[],'terminal_role':{'kind':'working','basis':'','principal_result':None}},'scope_members_source':'scopes[*].members'},
        'modules':{'new_module':{'id':'','create':True,'moduleDisplayName':'','integrationDisplayName':''},'move':{'source_module':'','id':'','target_module':''}},
        'archive':{'root':{'id':'','selection_basis':''},'relocation':{'from':'','to':''}},
        'editorial':{'note_intent_selector':'--note-scope MODULE:SCOPED_WORKFLOW','requires':'Fill text and coverage basis; exact generated fields and provenance already present.'}}
    recipe['required_slots']=[{'path':'choices.json#/basis','kind':'semantic_basis'},
        {'path':'contract.json#/original_goal','kind':'agreed_goal'},{'path':'contract.json#/steps/0/goal','kind':'actual_step_goal'},
        {'path':'plan.json#/modules','kind':'operation_selection_and_semantics'}]
    if operation=='structure':
        import retained_source_context
        registration=retained_source_context.registration(source,choices['quality_goal'],analysis['selected_modules'])
        if registration['contexts']:
            manifest=retained_source_context.validate(source,{**contract,'retained_source_context':registration})
            mechanical['retained_source_context_option']={'registration':registration,'write_authority':False,
                'closure':[{'module':module,'id':identity} for module,identity in sorted(manifest['covered'])],
                'protected_owners':[{'module':module,'id':identity,'basis':entry.get('basis')} for (module,identity),entry in sorted(manifest['owners'].items())],
                'contract_field':'retained_source_context','requires':'Only add this exact source-bound option after the one concrete limited project is accepted; original goals remain pending.'}
    recipe['available_note_scopes']=analysis.get('available_note_scopes',[])
    recipe['selected_scope_count']=len(note_scopes or [])
    recipe['selected_module_count']=len(analysis['selected_modules'])
    recipe['available_scope_count']=len(ordered)
    recipe['required_documentation_scopes']={'count':len(note_scopes or []),'selectors':list(note_scopes or [])}
    if all_note_scopes:recipe['note_scope_selection']='all-selected-module-workflows'
    recipe['note_display']=analysis.get('note_display',{'state':'unknown'})
    import editorial
    recipe['note_effects']=editorial.note_effect_facts(roots,analysis['source_sha256'],analysis['selected_modules'],note_scopes,'notes' if note_scopes else 'rename-layout')
    recipe['contract_template']=str((directory/'contract.json').resolve())
    recipe['mechanical_evidence']=str((directory/'source-facts.json').resolve())
    recipe['unresolved'].append('Review actual package-setting changes in bind/preflight; note display changes need explicit scope agreement.')
    recipe['unresolved'].append('A later Editorial stage must be sized and bound against its actual verified predecessor output; do not validate its future geometry against the original source merely to finish the overall plan.')
    import tempfile,uuid
    work=str(Path(tempfile.gettempdir())/('package-beautify-run-'+str(uuid.uuid4())));contract_path=str((directory/'contract.json').resolve())
    plan_path=str((directory/'plan.json').resolve());design_path=str((directory/'design.json').resolve())
    report=lambda name:str((directory/(name+'.json')).resolve())
    flags=lambda name:['--compact','--report',report(name)]
    if note_scopes:
        recipe['next_actions'].insert(2,{'action':'size_notes','argv':command+['size-notes',str(Path(source).resolve()),plan_path,'--plan-output',str((directory/'sized-plan.json').resolve()),'--report',report('sized'),'--compact']})
        recipe['next_actions'][-1]['argv'][recipe['next_actions'][-1]['argv'].index(plan_path)]=str((directory/'sized-plan.json').resolve())
        plan_path=str((directory/'sized-plan.json').resolve())
    manager=[sys.executable,'-B',str(scripts/'run_manager.py')]
    recipe['next_actions'].extend([{'action':'preflight','argv':command+['preflight',str(Path(source).resolve()),design_path]+flags('preflight')},
        {'action':'present_one_plan','requires':'nearest stage bind/preflight succeeded; disclose material changes and package-setting effects in one plan before begin'}])
    recipe['managed_recipe']={'begin':manager+['begin',str(Path(source).resolve()),work,'--contract',contract_path]+flags('begin-report'),
        'stage':manager+['stage',work,plan_path,'--design',design_path,'--step',operation+'-1']+flags('stage-report'),
        'check':manager+['check',work]+flags('check-report'),
        'finish':manager+['finish',work,str((directory/'changes.md').resolve())]+flags('finish-report')}
    if note_scopes and any(note.get('sources') for row in rows for note in row.get('notes',[])):
        recipe['managed_recipe']['stage'].append('--allow-destructive-note-rework')
    recipe['host_write_requirement']={'directory':str(Path(source).resolve().parent),'when':'before first stage','basis':'Stage writes adjacent to source; establish host sandbox write permission separately from CLI flags before applying. Do not probe with writes or restart unknown outcomes.'}
    recipe['managed_requires']='One concrete plan accepted. Select supported technical flags and fill contract goal and choices without further per-operation approvals. Each report path is exclusive: choose a new report name for a diagnosed correction; never blindly retry an unknown apply or add spare step IDs.'
    recipe['next_actions'].extend({'action':name,'requires':'after concrete plan approval','argv':argv} for name,argv in recipe['managed_recipe'].items())
    recipe['tool_invocation_policy']={'one_operator_per_invocation':True,'recommended_tool_timeout_ms':600000,
        'timeout_is_host_metadata_not_cli_flag':True,'requires':'Wait for the native process/session to terminate. Timeout never authorizes retry of a pending managed attempt.'}
    for action in recipe['next_actions']:
        if action.get('action') in ('bind_design','preflight','stage','finish','check'):
            action.update(recommended_tool_timeout_ms=600000,standalone_tool_call=True)
    dossier=editorial.detailed_dossier({module:beautify.workflows(root) for module,root in roots.items()})
    import planning_authoring
    dossier['native_option_contract']=planning_authoring.option_contract(operation)
    origin_map=editorial.component_origins(source,roots,data) if operation=='editorial' else {}
    for fact in dossier['semantic_facts']:
        if fact['container']!='Nodes':continue
        if operation=='editorial':
            node=beautify.node_map(beautify.workflows(roots[fact['module']])[fact['scope']])[fact['node'].rpartition('/')[2]]
            fact['rename_policy']=editorial.rename_policy(node,origin=origin_map[fact['module'],fact['node']])
        if operation!='structure' or not fact['scope']:
            fact['supported_native_routes']={'contract_ref':'/dossier/native_option_contract','candidate_validation_required':True,
                'source_selector':{k:fact[k] for k in ('module','scope','node')}}
    objects={}
    for index,obj in enumerate(analysis['objects']):
        if obj['domain']=='package' and obj['kind']=='workflow' and not obj['scope'].startswith('$catalog:'):
            key=(obj['module'],obj['id'])
            if key in objects:raise ValueError('Ambiguous physical identity correspondence')
            objects[key]=(index,obj)
    node_index=[];seen=set()
    for index,fact in enumerate(dossier['semantic_facts']):
        key=(fact['module'],fact['node'])
        if key in seen or key not in objects:raise ValueError('Missing or duplicate physical identity correspondence')
        seen.add(key);object_index,obj=objects[key];case=obj['case_id']
        node_index.append({'case_id':case,'domain':'package',
            **{name:fact[name] for name in ('module','scope','node','container')},
            'object_ref':'/analysis/objects/'+str(object_index),
            'semantic_fact_ref':'/dossier/semantic_facts/'+str(index),
            'scope_ref':fact['raw_node_xml_ref'].split('/nodes/',1)[0],
            'dependency_fact_refs':['/analysis/facts/'+str(i) for i,dependency in enumerate(analysis['facts'])
                if dependency.get('consumer')==case or case in dependency.get('targets',[])]})
    if seen!=set(objects):raise ValueError('Missing physical identity correspondence')
    physical_count=sum(len(scope['nodes']) for module in dossier['modules'] for scope in module['scopes'])
    if physical_count!=len(node_index):raise ValueError('Incomplete physical identity correspondence')
    mechanical.update(schema='package-beautify-source-facts-1',planning_snapshot=proposal['planning_snapshot'],
        analysis_ref={'path':str(Path(saved).resolve()),'sha256':hashlib.sha256(proposal_bytes).hexdigest(),
                      'analysis_sha256':analysis['analysis_sha256']},
        dossier=dossier,node_index=node_index,
        coverage={'physical_node_count':physical_count,'indexed_node_count':len(node_index),
                  'scope_count':sum(len(module['scopes']) for module in dossier['modules']),
                  'catalog_objects_in_analysis_only':sum(obj['scope'].startswith('$catalog:') for obj in analysis['objects'])},
        snapshot_only=True,write_authority=False)
    if history is not None:
        check_freshness()
        mechanical['bound_prior']=history.capture_prior(mechanical)
    if operation=='structure':
        import terminal_interfaces
        mechanical['terminal_interface_policy']=terminal_interfaces.POLICY
        mechanical['terminal_interface_inventory']=terminal_interfaces.inventory(roots,analysis['selected_modules'])
        contract['terminal_interface_policy']=terminal_interfaces.POLICY
    mechanical['bundle_sha256']=decisions.digest(mechanical)
    audit=None
    import planning_authoring
    author_template=planning_authoring.template(proposal['planning_snapshot'],operation,note_scopes or [],bundle=mechanical)
    if operation=='editorial':recipe['required_editorial_cases']={'count':len(author_template['selection']['names']),'template_pointer':'/selection/names','source_index_pointer':'/node_index'}
    if authored is not None:
        plan,choices,audit=planning_authoring.compile(authored,bundle,roots,operation,**({'resolver':history.resolve,'proposal_steps':history.state['contract']['steps']} if history is not None else {}))
        if history is not None:audit['history_receipts']=history.receipts
        audit.update(source_sha256=analysis['source_sha256'],proposal_sha256=hashlib.sha256(proposal_bytes).hexdigest(),
            facts_sha256=hashlib.sha256(captured[Path(facts)]).hexdigest(),authoring_sha256=hashlib.sha256(captured[Path(authoring)]).hexdigest(),approval_policy='single-approved-plan')
        if operation=='structure' and plan.get('dependency_access_adjustments'):
            recipe['managed_recipe']['stage'].append('--allow-dependency-access-change')
        if operation=='modules' and plan.get('moves'):
            recipe['managed_recipe']['stage'].append('--allow-module-split')
        if operation=='archive':recipe['managed_recipe']['stage'].append('--allow-archive-relocation')
        if operation=='editorial' and any(note.get('sources') for row in plan['modules'] for note in row.get('notes',[])) and '--allow-destructive-note-rework' not in recipe['managed_recipe']['stage']:
            recipe['managed_recipe']['stage'].append('--allow-destructive-note-rework')
        step=authored['step_id'];contract['steps'][0]['id']=step
        project=authored.get('project')
        if project is not None:
            planning_authoring.keys(project,('original_goal','quality_goal','steps','required_results'))
            planning_authoring.require(project.get('original_goal'))
            if project.get('quality_goal')!=choices['quality_goal']:raise ValueError('AUTHORING_SNAPSHOT_MISMATCH: quality goal')
            if not any(row.get('id')==step and row.get('operation')==operation for row in project.get('steps',[])):raise ValueError('AUTHORING_OPERATION_MISMATCH: step')
            contract.update(project)
            requirements=[]
            for row in project.get('required_results',[]):
                planning_authoring.keys(row,('id','node','port','visible_at','basis'))
                reference=row['node']
                if set(reference)!={'case'}:raise ValueError('AUTHORING_UNVERIFIED_STEP_REF')
                matches=[r for r in bundle['node_index'] if r['case_id']==reference['case'] and r['module'] in analysis['selected_modules']]
                if len(matches)!=1 or row['visible_at']!='module-root':raise ValueError('AUTHORING_OUT_OF_SCOPE')
                obj=matches[0];requirements.append({'id':planning_authoring.require(row['id']),'source':{'module':obj['module'],'node':obj['node'],'port':planning_authoring.require(row['port'])},'visible_at':row['visible_at'],'basis':planning_authoring.require(row['basis'])})
            contract['required_results']=requirements
        for argv in [recipe['managed_recipe']['stage']]+[a['argv'] for a in recipe['next_actions'] if a.get('action')=='stage']:
            argv[argv.index('--step')+1]=step
    recipe['authoring_template']=str((directory/'authoring.json').resolve())
    if authored is None:
        recipe['next_actions'].insert(0,{'action':'materialize_authoring','argv':command+['prepare',str(Path(source).resolve()),'--analysis',str(Path(saved).resolve()),'--operation',operation,'--authoring',recipe['authoring_template'],'--facts',recipe['mechanical_evidence'],'--directory','NEW_DIRECTORY','--compact','--report','NEW_REPORT']})
        recipe['next_actions'].insert(0,{'action':'edit_authoring','path':recipe['authoring_template'],'requires':'Fill semantic decisions, text, basis and explicit text policies before materialize_authoring.'})
        if all_note_scopes:recipe['next_actions'][1]['argv'].extend(['--intent','notes','--all-note-scopes'])
        if operation in ('structure','editorial'):
            grouping_modules={fact['module'] for fact in dossier['semantic_facts'] if fact.get('engine_type')=='TBGGroupDataEngine'}
            reviews=[{'action':'review_declared_grouping',
                'argv':command+['inspect',str(Path(source).resolve()),'--operation','editorial','--view','declared-grouping',
                    '--module',module,'--expected-source-sha256',analysis['source_sha256'],'--report',report('declared-grouping-'+str(index)),'--compact'],
                'requires':'Read the bounded saved declared-grouping view, role_projection and all native continuation/recovery before naming affected groups or writing notes; the compact envelope alone is not the reading. Only TBGGroupDataEngine is covered; use own XML/settings/connectivity for pivot/join and retain unknowns.'}
                for index,module in enumerate(analysis['selected_modules']) if module in grouping_modules]
            recipe['next_actions'][0:0]=reviews
    else:
        recipe.update(authoring_materialized=True,semantic_selection_required=False,semantic_correctness='not_verified')
        recipe['next_actions']=[action for action in recipe['next_actions'] if action['action'] not in ('edit_plan','edit_choices')]
        recipe['unresolved']=[item for item in recipe['unresolved'] if not item.startswith('Choose semantic grouping')]
        recipe['required_slots']=[slot for slot in recipe['required_slots'] if not slot['path'].startswith(('choices.json','plan.json'))]
        if authored.get('project'):
            recipe['required_slots']=[]
            recipe['unresolved']=[item for item in recipe['unresolved'] if not item.startswith('Declare only actual planned steps')]
        if operation=='editorial' and any(row['layouts'] for row in plan['modules']) and not any(a['action']=='size_notes' for a in recipe['next_actions']):
            sized_path=str((directory/'sized-plan.json').resolve());original_path=str((directory/'plan.json').resolve())
            recipe['next_actions'][0:0]=[{'action':'size_notes','argv':command+['size-notes',str(Path(source).resolve()),original_path,'--plan-output',sized_path,'--report',report('sized'),'--compact']}]
            for action in recipe['next_actions']:
                if action['action'] in ('bind_design','stage'):action['argv'][:]=[sized_path if value==original_path else value for value in action['argv']]
            recipe['managed_recipe']['stage'][:]=[sized_path if value==original_path else value for value in recipe['managed_recipe']['stage']]
        if contract.get('required_results'):
            recipe['next_actions'].insert(0,{'action':'check_results','argv':command+['check-results',str(Path(source).resolve()),'--contract',contract_path,'--compact','--report',report('required-results')]})
    check_freshness()
    if history is not None:
        history.bind(mechanical)
        author_template['step_id']=history.step
        sealed=str(__import__('run_manager').validate_evidence(history.state,'contract.json'))
        recipe.pop('contract_template',None);recipe['contract_ref']=sealed
        recipe['managed_recipe'].pop('begin',None)
        recipe['required_slots']=[s for s in recipe['required_slots'] if not s['path'].startswith('contract.json')]
        recipe['unresolved']=[s for s in recipe['unresolved'] if not s.startswith('Declare only actual planned steps')]
        recipe['next_actions']=[a for a in recipe['next_actions'] if a['action'] not in ('begin','check_results')]
        for argv in list(recipe['managed_recipe'].values())+[a['argv'] for a in recipe['next_actions'] if 'argv' in a]:
            argv[:]=[str(history.work) if value==work else sealed if value==contract_path else value for value in argv]
            if '--step' in argv:argv[argv.index('--step')+1]=history.step
            if 'prepare' in argv and '--authoring' in argv:argv.extend(['--work',str(history.work),'--step',history.step])
        for action,argv in recipe['managed_recipe'].items():
            argv[argv.index(action)+1]=str(history.work)
        for action in recipe['next_actions']:
            if action['action'] in recipe['managed_recipe']:action['argv']=recipe['managed_recipe'][action['action']]
    presentation=None
    if authored is not None and 'proposal' in authored:
        import proposal_projection
        resolved=proposal_projection.validate(authored,bundle,steps=history.state['contract']['steps'] if history is not None else None)
        effective_contract=contract
        if history is not None:
            effective_contract=json.loads(Path(sealed).read_text(encoding='utf8'))
            resolved['steps']=effective_contract['steps']
        resolved['quality_goal']=effective_contract.get('quality_goal',{})
        if 'element_budget' in plan:resolved['current_element_budget']=plan['element_budget']
        import os
        encoded=lambda value: json.dumps(value,ensure_ascii=False,indent=2).replace('\n',os.linesep).encode('utf8')
        bindings={'source_sha256':analysis['source_sha256'],
            'snapshot_sha256':bundle['planning_snapshot']['sha256'],
            'input_facts_sha256':hashlib.sha256(captured[Path(facts)]).hexdigest(),
            'input_facts_bundle_sha256':bundle['bundle_sha256'],
            'facts_sha256':hashlib.sha256(encoded(mechanical)).hexdigest(),
            'facts_bundle_sha256':mechanical['bundle_sha256'],
            'authoring_sha256':hashlib.sha256(captured[Path(authoring)]).hexdigest(),
            'native_plan_sha256':hashlib.sha256(encoded(plan)).hexdigest(),
            'contract_sha256':beautify.file_hash(sealed) if history is not None else hashlib.sha256(encoded(contract)).hexdigest(),
            'projection_version':proposal_projection.VERSION}
        presentation=proposal_projection.render(authored,bundle,resolved,bindings)
        recipe['proposal_presentation']={'markdown':str((directory/'proposal.md').resolve()),'projection':str((directory/'proposal-projection.json').resolve()),'requires':'Read generated Markdown before approval; changed inputs require a new prepare directory.'}
    if audit is not None and audit.get('branch_partition_cards'):
        recipe['branch_partition_review']={'path':str((directory/'authoring-audit.json').resolve()),'pointer':'/branch_partition_cards','semantic_correctness':'not_verified'}
        recipe['next_actions'].insert(0,{'action':'review_branch_partition_compression',**recipe['branch_partition_review'],
            'requires':'Compare complete predicate hierarchy/negative conditions, selected input and both routes with the paired authored basis/overview. Card presence is not truthful-prose proof; use neutral literal wording when uncertain.'})
    checkpoint={'source_sha256':analysis['source_sha256'],'facts_path':recipe['mechanical_evidence'],
                'facts_bundle_sha256':mechanical['bundle_sha256'],'scope_pointer':'/scopes',
                'node_pointer':'/node_index','recovery':'Use exact saved source refs and bounded node-facts/detail recovery; no whole-package re-extraction.',
                'requires':'Review note homes, affected/shared routes and visible caveat access with current facts. A ROOT in another module does not cover moved routes; provide local caveat or readable cross-reference. Read source expression and target literally when caption meaning is unproved. This review grants no approval or semantic proof.'}
    if operation=='structure':
        moved={(module['id'],scope['id'],note['id']) for module in plan['modules'] for scope in module['scopes']
               for note in scope.get('notes',[]) if note.get('group') is not None}
        nonempty=[{'module':row['module'],'scope':row['scope'],'id':note['id']} for row in mechanical['scopes']
                  for note in row['notes'] if note.get('text') and (row['module'],row['scope'],note['id']) in moved]
        if nonempty:
            recipe['next_actions'].insert(next(i for i,a in enumerate(recipe['next_actions']) if a['action']=='present_one_plan'),
                {'action':'draft_targeted_note_preview','source_notes':nonempty,'source_sha256':analysis['source_sha256'],
                 'plan_sha256':decisions.digest(plan),'predicted_scope_recovery':'Read prediction-report source_cases future_location and graph scopes; use exact authoritative values, never construct group GUIDs.',
                 'requires':'Before begin/approval, draft useful short overview/attribution for these moved nonempty note homes only, then optional bind-design --prediction-report NEW --note-preview FILE. No all-name/full-Editorial pass or dummy text. Forecast gives no final proof or time promise.'})
    before=next(i for i,a in enumerate(recipe['next_actions']) if a['action']=='present_one_plan')
    recipe['next_actions'].insert(before,{'action':'review_context_before_approval',**checkpoint})
    if operation=='editorial':
        before=next((i for i,a in enumerate(recipe['next_actions']) if a['action'] in ('edit_authoring','size_notes','bind_design')),0)
        recipe['next_actions'].insert(before,{'action':'review_current_context_before_editorial',**checkpoint})
    check_freshness()
    directory.mkdir()
    for name,value in [('plan.json',plan),('choices.json',choices),('contract.json',contract),('source-facts.json',mechanical),('recipe.json',recipe)]:
        if name=='contract.json' and history is not None:continue
        if name=='recipe.json':
            recipe['source_facts_bundle']={'path':recipe['mechanical_evidence'],
                'sha256':beautify.file_hash(directory/'source-facts.json'),'bundle_sha256':mechanical['bundle_sha256']}
            if authored is None:
                recipe['authoring_contract']={'path':str((Path(__file__).resolve().parent.parent/'references'/'authoring.md').resolve()),'operation':operation,'heading':operation.title(),
                    'supported_native_options':planning_authoring.option_contract(operation)}
                recipe['next_actions'].insert(0,{'action':'read_authoring_contract',**recipe['authoring_contract'],'requires':'Read common format and current operation before edit_authoring; examples require exact saved identities and authored meaning.'})
                structural=operation in ('structure','modules')
                recipe['next_actions'].insert(0,{'action':'inspect_planning_index' if structural else 'inspect_node_facts',
                    'argv':command+['decisions',recipe['mechanical_evidence'],'--section','planning-index' if structural else 'node-facts','--limit','50' if structural else '10','--page-bytes','32768'],
                    'requires':'Continue unfinished enumeration; inspect full facts for current operation boundaries and unresolved roles. Editorial requires fresh full source facts on the transformed head.'})
        with (directory/name).open('x',encoding='utf8') as stream:json.dump(value,stream,ensure_ascii=False,indent=2)
    with (directory/'authoring.json').open('x',encoding='utf8') as stream:json.dump(authored or author_template,stream,ensure_ascii=False,indent=2)
    if audit is not None:
        with (directory/'authoring-audit.json').open('x',encoding='utf8') as stream:json.dump(audit,stream,ensure_ascii=False,indent=2)
    if presentation is not None:
        markdown,projection=presentation
        with (directory/'proposal.md').open('x',encoding='utf8',newline='') as stream:stream.write(markdown)
        with (directory/'proposal-projection.json').open('x',encoding='utf8') as stream:json.dump(projection,stream,ensure_ascii=False,indent=2)
    check_freshness()
    return recipe
