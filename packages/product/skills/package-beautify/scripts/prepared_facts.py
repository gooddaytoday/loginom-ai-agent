"""Authenticated, bounded navigation over saved source snapshots."""
import hashlib
import json
from pathlib import Path
import sys


SCHEMA='package-beautify-source-facts-1'


def size(value):
    return len((json.dumps(value,ensure_ascii=False,indent=2)+'\n').encode('utf8'))


def validate_index(bundle,analysis):
    """Admit only exact saved physical identities and their authenticated facets."""
    try:
        for key,kind in (('dossier',dict),('node_index',list),('scopes',list),('analysis_ref',dict),('coverage',dict)):
            if not isinstance(bundle[key],kind):raise ValueError('Malformed saved facts '+key)
        dossier=bundle['dossier']
        for scope in bundle['scopes']:
            if not isinstance(scope,dict) or not isinstance(scope.get('module'),str) or not isinstance(scope.get('scope'),str) or not isinstance(scope.get('members'),list) or not isinstance(scope.get('notes'),list):raise ValueError('Malformed mechanical scope')
        if any(type(value) is not int for value in bundle['coverage'].values()):raise ValueError('Malformed coverage counts')
        if not isinstance(dossier['modules'],list) or not isinstance(dossier['semantic_facts'],list):raise ValueError('Malformed dossier')
        physical=[];scope_count=0
        for mi,module in enumerate(dossier['modules']):
            scope_count+=len(module['scopes'])
            for si,scope in enumerate(module['scopes']):
                for ni,node in enumerate(scope['nodes']):
                    physical.append((module['id'],scope['scope'],node['id'],node['container'],f'/dossier/modules/{mi}/scopes/{si}',ni))
        facts=dossier['semantic_facts'];index=bundle['node_index']
        if len(physical)!=len(facts) or len(index)!=len(physical):raise ValueError('Incomplete physical index')
        objects={};catalog=0
        for i,obj in enumerate(analysis['objects']):
            if obj['scope'].startswith('$catalog:'):catalog+=1;continue
            if obj['domain']=='package' and obj['kind']=='workflow':
                key=(obj['module'],obj['id'])
                if key in objects:raise ValueError('Duplicate object identity')
                objects[key]=(i,obj)
        seen=set();cases=set()
        for i,(identity,fact,row) in enumerate(zip(physical,facts,index)):
            module,scope,node,container,scope_ref,ni=identity;key=(module,node)
            oi,obj=objects[key];case=obj['case_id']
            if key in seen or case in cases:raise ValueError('Duplicate physical identity/case')
            seen.add(key);cases.add(case)
            expected={'case_id':case,'domain':'package','module':module,'scope':scope,'node':node,'container':container,
                'object_ref':f'/analysis/objects/{oi}','semantic_fact_ref':f'/dossier/semantic_facts/{i}',
                'scope_ref':scope_ref,'dependency_fact_refs':[f'/analysis/facts/{j}' for j,f in enumerate(analysis['facts']) if f.get('consumer')==case or case in f.get('targets',[])]}
            if row!=expected or any(fact[k]!=expected[k] for k in ('module','scope','node','container')) or fact['raw_node_xml_ref']!=scope_ref+f'/nodes/{ni}/xml' or fact['raw_links_xml_ref']!=scope_ref+'/links_xml':raise ValueError('Invalid physical index correspondence')
        if seen!=set(objects):raise ValueError('Missing physical identity')
        expected={'physical_node_count':len(physical),'indexed_node_count':len(index),'scope_count':scope_count,'catalog_objects_in_analysis_only':catalog}
        if bundle['coverage']!=expected:raise ValueError('Invalid coverage correspondence')
    except (KeyError,TypeError,AttributeError,IndexError) as error:
        raise ValueError('Malformed saved facts structure') from error


def validate_prior(bundle):
    if 'bound_prior' not in bundle:return
    try:
        prior=bundle['bound_prior'];snapshot=bundle['planning_snapshot']
        if prior['schema']!='package-beautify-bound-prior-1' or prior['snapshot_only'] is not True or prior['write_authority'] is not False or prior['semantic_correctness']!='not_verified':raise ValueError('Invalid bound prior schema')
        capture=prior['capture']
        expected={'planning_snapshot_sha256':snapshot['sha256'],'head_sha256':bundle['source_sha256'],'implementation_sha256':snapshot['implementation_sha256']}
        if any(capture[k]!=v for k,v in expected.items()):raise ValueError('Invalid bound prior binding')
        hashes=[capture['original_source_sha256'],prior['contract']['registered_evidence_sha256']]
        fields=prior['contract']['fields']
        if not isinstance(fields,dict) or not {'original_goal','quality_goal','steps'}<=set(fields) or not set(fields)<={'original_goal','quality_goal','steps','required_results'} or not isinstance(fields['original_goal'],str) or not isinstance(fields['quality_goal'],dict) or not isinstance(fields['steps'],list) or not isinstance(fields.get('required_results',[]),list):raise ValueError('Invalid prior contract')
        # These are saved native record shapes, without endpoint/source proof.
        def text_record(row,keys,*,strip=True):
            if not isinstance(row,dict) or any(not isinstance(row.get(k),str) or not (row[k].strip() if strip else row[k]) for k in keys):raise ValueError('Invalid prior text record')
        for step in fields['steps']:
            text_record(step,('id','operation'),strip=False)
            text_record(step,('goal',))
            if any(k in step and type(step[k]) is not bool for k in ('require_module_split','require_notes','require_renames','require_adaptive_layout')):raise ValueError('Invalid prior step flags')
        for requirement in fields.get('required_results',[]):
            text_record(requirement,('id','visible_at'),strip=False)
            text_record(requirement,('basis',))
            text_record(requirement.get('source'),('module','node','port'),strip=False)
        if not isinstance(prior['stages'],list):raise ValueError('Invalid prior stages')
        for stage in prior['stages']:
            if type(stage['number']) is not int or not isinstance(stage['step_id'],str) or not isinstance(stage['groups'],list) or not isinstance(stage['ledger'],list):raise ValueError('Invalid prior stage')
            hashes.extend(stage[k] for k in ('source_sha256','output_sha256','registered_plan_sha256','registered_design_sha256'))
            for group in stage['groups']:
                if not isinstance(group,dict) or not all(k in group for k in ('module','scope','group_keypath','id','name','members','plan_pointer')) or not all(isinstance(group[k],str) for k in ('module','scope','id','name','plan_pointer')) or not all(isinstance(group[k],list) for k in ('group_keypath','members')) or any(k in group and not isinstance(group[k],list) for k in ('results','completion')):raise ValueError('Invalid prior group')
                if any(not isinstance(value,str) for key in ('members','group_keypath') for value in group[key]):raise ValueError('Invalid prior group identity')
                for key in ('results','completion'):
                    for endpoint in group.get(key,[]):
                        text_record(endpoint,('node','port','basis'))
                        if set(endpoint)!={'node','port','basis'}:raise ValueError('Invalid prior endpoint fields')
            for row in stage['ledger']:
                if not isinstance(row,dict) or not all(k in row for k in ('case_id','action','basis','expected_location','design_pointer')) or not all(isinstance(row[k],str) for k in ('case_id','action','basis','design_pointer')):raise ValueError('Invalid prior ledger')
                if 'demand_basis' in row and not isinstance(row['demand_basis'],str):raise ValueError('Invalid prior demand basis')
                if row['expected_location'] is not None and (not isinstance(row['expected_location'],dict) or not all(isinstance(row['expected_location'].get(k),str) for k in ('module','id'))):raise ValueError('Invalid prior location')
        if any(not isinstance(h,str) or len(h)!=64 or any(c not in '0123456789abcdef' for c in h) for h in hashes):raise ValueError('Invalid prior hash')
    except (KeyError,TypeError,AttributeError) as error:raise ValueError('Malformed bound prior') from error


def authenticate(bundle):
    import beautify
    import decisions
    if not isinstance(bundle,dict) or bundle.get('schema')!=SCHEMA:raise ValueError('TAMPERED_SOURCE_FACTS')
    required=('source_sha256','planning_snapshot','analysis_ref','dossier','node_index','scopes','bundle_sha256')
    if any(key not in bundle for key in required) or bundle['bundle_sha256']!=decisions.digest({k:v for k,v in bundle.items() if k!='bundle_sha256'}):
        raise ValueError('TAMPERED_SOURCE_FACTS')
    if not isinstance(bundle['source_sha256'],str) or not bundle['source_sha256']:
        raise ValueError('Malformed source_sha256 header')
    if not isinstance(bundle['analysis_ref'],dict):raise ValueError('Malformed analysis_ref')
    ref=bundle['analysis_ref']
    if any(not isinstance(ref.get(k),str) for k in ('path','sha256','analysis_sha256')):raise ValueError('Malformed analysis_ref')
    raw=Path(ref['path']).read_bytes()
    if hashlib.sha256(raw).hexdigest()!=ref['sha256']:raise ValueError('TAMPERED_LINKED_PROPOSAL')
    proposal=json.loads(raw.decode('utf-8-sig'),object_pairs_hook=beautify.unique_keys)
    analysis=decisions.saved_analysis(proposal)
    if analysis['analysis_sha256']!=ref['analysis_sha256'] or analysis['source_sha256']!=bundle['source_sha256'] or proposal.get('planning_snapshot')!=bundle['planning_snapshot'] or bundle.get('snapshot_only') is not True or bundle.get('write_authority') is not False:
        raise ValueError('TAMPERED_SOURCE_BINDING')
    snapshot=bundle['planning_snapshot']
    if snapshot.get('source_sha256')!=analysis['source_sha256'] or snapshot.get('analysis_sha256')!=analysis['analysis_sha256'] or snapshot.get('sha256')!=decisions.digest({k:v for k,v in snapshot.items() if k!='sha256'}):
        raise ValueError('TAMPERED_SNAPSHOT_BINDING')
    validate_prior(bundle)
    validate_index(bundle,analysis)
    return analysis


def page(bundle,section,*,artifact_path=None,module=None,scope=None,domain='package',case=None,node=None,pointer=None,offset=0,limit=100,page_bytes=32768,projection='hierarchy'):
    import beautify
    import decisions
    if type(offset) is not int or offset<0 or type(limit) is not int or not 1<=limit<=200 or type(page_bytes) is not int or not 4096<=page_bytes<=131072:
        raise ValueError('Invalid page bounds')
    if domain not in (None,'all','package'):raise ValueError('Saved facts require package domain')
    if case is not None and node is not None or node is not None and module is None:raise ValueError('Use case OR node with module')
    base={'schema':'package-beautify-saved-facts-view-1','section':section,'snapshot_only':True,'write_authority':False,
          'source_freshness':'not_checked_by_saved_view','offset':offset,'page_bytes':page_bytes,'next_actions':[],
          'report_policy':'Replace NEW_REPORT with an exclusive new report path for every command.'}
    if bundle.get('schema')!=SCHEMA:
        actions=[]
        snapshot=bundle.get('planning_snapshot',{})
        source=snapshot.get('source')
        if source and artifact_path:
            goal=bundle.get('design',{}).get('quality_goal',{}).get('kind')
            operation='editorial' if goal=='editorial' else 'structure'
            actions=[{'action':'prepare','argv':[sys.executable,'-B',str(Path(__file__).with_name('beautify.py')),'prepare',source,'--analysis',str(artifact_path),'--operation',operation,'--directory','NEW_DIRECTORY','--compact','--report','NEW_REPORT'],
                      'requires':'Replace NEW_DIRECTORY and NEW_REPORT with exclusive new paths.'}]
        return {**base,'diagnostic_available':False,'preparation_required':True,'total':None,'items':[],
                'next_actions':actions,'diagnostic':'Run fresh prepare for source facts; requires original source and saved proposal, plus exclusive new directory/report paths.'}
    analysis=authenticate(bundle)
    base['source_sha256']=bundle['source_sha256']
    def command(section,offset=0,pointer=None,filters=False):
        argv=[sys.executable,'-B',str(Path(__file__).with_name('beautify.py')),'decisions',str(artifact_path or '<SOURCE_FACTS>'),'--section',section,'--offset',str(offset),'--limit',str(limit),'--page-bytes',str(page_bytes)]
        if projection=='compact':argv+=['--projection','compact']
        if pointer is not None:argv+=['--pointer',pointer]
        if filters:
            for key,value in (('domain',domain),('module',module),('scope',scope),('case',case),('node',node)):
                if value is not None:argv+=['--'+key,str(value)]
        return argv+['--compact','--report','NEW_REPORT']
    def recovery(pointer):return {'action':'read_detail','argv':command('detail',pointer=pointer),'requires':'Replace NEW_REPORT with an exclusive new report path.'}
    def resolve(pointer):
        if not isinstance(pointer,str) or not any(pointer==p or pointer.startswith(p+'/') for p in ('/dossier','/node_index','/scopes','/analysis','/bound_prior')):raise ValueError('Unknown detail namespace')
        value={'dossier':bundle['dossier'],'node_index':bundle['node_index'],'scopes':bundle['scopes'],'analysis':analysis,'bound_prior':bundle.get('bound_prior')}
        try:
            for token in pointer[1:].split('/'):
                if '~' in token.replace('~0','').replace('~1',''):raise ValueError('Invalid pointer escape')
                key=token.replace('~1','/').replace('~0','~')
                if isinstance(value,list):
                    if not key.isdecimal() or str(int(key))!=key:raise ValueError('Invalid list index')
                    value=value[int(key)]
                else:value=value[key]
        except (KeyError,IndexError,TypeError):raise ValueError('Unknown detail pointer') from None
        return value
    def finish(result):
        if size(result)>page_bytes:raise ValueError('Page budget cannot fit minimum envelope')
        return result
    if section=='planning-index':
        indexed=list(enumerate(bundle['node_index']))
        if case is not None and not any(r['case_id']==case for _,r in indexed) or node is not None and not any(r['node']==node and r['module']==module for _,r in indexed):raise ValueError('Unknown exact node selector')
        selected=[(i,r) for i,r in indexed if (module is None or r['module']==module) and (scope is None or r['scope']==scope) and (case is None or r['case_id']==case) and (node is None or r['node']==node)]
        result={**base,'projection':'planning-index-1','diagnostic_available':True,'evidence_complete':False,
                'full_settings_deferred':True,'content_complete':True,'scan_complete':offset>=len(selected),
                'total':len(selected),'physical_node_count':len(indexed),'analysis_object_count':len(analysis['objects']),
                'context_objects_ref':'/analysis/objects','scope_inventory_ref':'/scopes','source_notes_ref':'/scopes',
                'items':[],'returned':0,'remaining':max(0,len(selected)-offset),'next_offset':None}
        for index,row in selected[offset:offset+limit]:
            fact=resolve(row['semantic_fact_ref']);ref=row['semantic_fact_ref'];index_ref='/node_index/'+str(index)
            card={k:row[k] for k in ('case_id','domain','module','scope','node','container','semantic_fact_ref','object_ref','scope_ref')}
            header=('label','engine_present','engine_type','input_ports_state','output_ports_state','effective_input','raw_node_xml_ref')
            if any(key not in fact for key in header):raise ValueError('Malformed planning-index header: missing required field')
            card.update({k:fact[k] for k in header})
            card.update(node_index_ref=index_ref,own_settings_ref=ref+'/own_settings',input_context_ref=ref+'/input_connectivity',
                        output_context_ref=ref+'/output_port_records',dependencies_ref=index_ref+'/dependency_fact_refs',localgraph_ref='/analysis/graph',
                        full_node_facts={'argv':command('node-facts')},content_complete=True)
            card['full_node_facts']['argv'].extend(['--case',row['case_id']])
            if 'inherited_context' in fact:card['inherited_context_ref']=ref+'/inherited_context'
            if 'supported_native_routes' in fact:card['supported_native_routes']=fact['supported_native_routes']
            if 'rename_policy' in fact:card['rename_policy_ref']=ref+'/rename_policy'
            end=offset+len(result['items'])+1
            def candidate(card):
                return {**result,'items':result['items']+[card],'returned':len(result['items'])+1,'remaining':max(0,len(selected)-end),
                        'next_offset':end if end<len(selected) else None,'scan_complete':end>=len(selected),
                        'next_actions':[] if end>=len(selected) else [{'action':'next_page','argv':command(section,end,filters=True)}]}
            value=candidate(card)
            if size(value)>page_bytes:
                if result['items']:break
                card={'node_index_ref':index_ref,'content_complete':False,'required_recovery':[recovery(index_ref),recovery(ref)]}
                value=candidate(card)
            result=finish(value);result['content_complete']=all(r['content_complete'] for r in result['items'])
        return finish(result)
    if section=='node-facts':
        rows=bundle['node_index']
        if case is not None and not any(r['case_id']==case for r in rows) or node is not None and not any(r['node']==node and r['module']==module for r in rows):raise ValueError('Unknown exact node selector')
        rows=[r for r in rows if (module is None or r['module']==module) and (scope is None or r['scope']==scope) and (case is None or r['case_id']==case) and (node is None or r['node']==node)]
        result={**base,'diagnostic_available':True,'total':len(rows),'items':[],'next_offset':None,'scan_complete':True,'content_complete':True}
        for row in rows[offset:offset+limit]:
            refs={**row,'annotations_ref':row['scope_ref']+'/annotations_xml','graph_ref':'/analysis/graph'}
            card={**refs,'semantic_fact':resolve(row['semantic_fact_ref']),'object':resolve(row['object_ref']),
                  'dependency_facts':[resolve(p) for p in row['dependency_fact_refs']],'content_complete':True}
            if projection=='compact':
                fact=card['semantic_fact'];scope_fact=resolve(row['scope_ref'])
                card={**refs,'semantic_fact':{k:v for k,v in fact.items() if k!='own_settings'},
                      'own_settings_ref':row['semantic_fact_ref']+'/own_settings',
                      'xml':resolve(fact['raw_node_xml_ref']),
                      'object_ref':row['object_ref'],'dependency_fact_refs':row['dependency_fact_refs'],
                      'content_complete':True}
                if not any(item.get('scope_ref')==row['scope_ref'] for item in result['items']):
                    card['scope_context']={'module':row['module'],'scope':row['scope'],'scope_ref':row['scope_ref'],
                        'label':scope_fact.get('label'),'content_mode':'references_only',
                        'links_ref':row['scope_ref']+'/links_xml','service_links_ref':row['scope_ref']+'/service_links_xml',
                        'annotations_ref':row['scope_ref']+'/annotations_xml',
                        'omitted_nested_scopes_ref':row['scope_ref']+'/omitted_nested_scopes',
                        'source_notes':[{'note_ref':{'module':r['module'],'scope':r['scope'],'id':note['id']},
                            'sha256':note['sha256'],'blank':not note['text'].strip(),
                            'text_ref':f'/scopes/{si}/notes/{ni}/text','xml_ref':f'/scopes/{si}/notes/{ni}/xml'}
                            for si,r in enumerate(bundle['scopes']) if r['module']==row['module'] and r['scope']==row['scope']
                            for ni,note in enumerate(r['notes'])]}
            if size({**result,'items':[card]})>page_bytes:
                card={**refs,'content_complete':False,'required_recovery':[recovery(row['semantic_fact_ref']),recovery(row['object_ref']),recovery(row['scope_ref'])]}
            candidate={**result,'items':result['items']+[card]}
            # Reserve the exact continuation envelope before admitting a card.
            end=offset+len(candidate['items']);candidate.update(next_offset=end if end<len(rows) else None,scan_complete=end>=len(rows))
            candidate['next_actions']=[] if end>=len(rows) else [{'action':'next_page','argv':command(section,end,filters=True)}]
            if size(candidate)>page_bytes and not result['items']:
                index=next(i for i,r in enumerate(bundle['node_index']) if r['case_id']==row['case_id'])
                ref='/node_index/'+str(index)
                card={'case_id':row['case_id'],'node_index_ref':ref,'content_complete':False,'required_recovery':[recovery(ref)]}
                candidate['items']=[card]
            if size(candidate)>page_bytes:
                if not result['items']:raise ValueError('Page budget cannot fit node identity')
                break
            result=candidate;result['content_complete']=all(r['content_complete'] for r in result['items'])
        return finish(result)
    if section!='detail':raise ValueError('Unsupported saved facts section')
    if pointer=='/bound_prior' and 'bound_prior' not in bundle:
        return finish({**base,'diagnostic_available':False,'prior_available':False,'items':[]})
    value=resolve(pointer);result={**base,'pointer':pointer,'content_complete':True,'next_offset':None,'scan_complete':True}
    if isinstance(value,str):
        if offset>len(value):raise ValueError('String offset beyond end')
        result.update(full_text_sha256=hashlib.sha256(value.encode('utf8')).hexdigest(),total_unicode_chars=len(value),total_utf8_bytes=len(value.encode('utf8')),char_start=offset)
        def fragment(end):
            done=end==len(value)
            return {**result,'fragment':value[offset:end],'char_end':end,'fragment_complete':done,'content_complete':done,'scan_complete':done,'next_offset':None if done else end,
                    'next_actions':[] if done else [{'action':'next_page','argv':command('detail',end,pointer)}]}
        terminal=fragment(len(value))
        if size(terminal)<=page_bytes:return terminal
        low=offset;high=len(value)-1
        while low<high:
            mid=(low+high+1)//2
            if size(fragment(mid))<=page_bytes:low=mid
            else:high=mid-1
        if low==offset:raise ValueError('Page budget cannot advance string')
        return finish(fragment(low))
    if not isinstance(value,(dict,list)):
        if offset:raise ValueError('Scalar offset must be zero')
        return finish({**result,'value':value,'total':1})
    members=list(value.items()) if isinstance(value,dict) else list(enumerate(value))
    result.update(items=[],total=len(members))
    for key,child in members[offset:offset+limit]:
        ref=pointer+'/'+str(key).replace('~','~0').replace('/','~1')
        item={'key':key,'value':child,'pointer':ref,'content_complete':True}
        if size({**result,'items':[item]})>page_bytes:item={'key':key,'pointer':ref,'content_complete':False,'required_recovery':recovery(ref)}
        end=offset+len(result['items'])+1
        candidate={**result,'items':result['items']+[item],'next_offset':end if end<len(members) else None,'scan_complete':end>=len(members),
                   'next_actions':[] if end>=len(members) else [{'action':'next_page','argv':command('detail',end,pointer)}]}
        if size(candidate)>page_bytes and not result['items']:
            item={'key':key,'pointer':ref,'content_complete':False,'required_recovery':recovery(ref)}
            candidate['items']=[item]
        if size(candidate)>page_bytes:
            if not result['items']:raise ValueError('Page budget cannot fit member identity')
            break
        result=candidate;result['content_complete']=all(r['content_complete'] for r in result['items'])
    return finish(result)
