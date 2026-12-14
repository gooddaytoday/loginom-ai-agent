"""Mechanical current-snapshot selections for existing public operations."""
import copy
import json
import uuid

import beautify
import editorial


def has_note_body(text):
    """Body presence only, without claiming semantic correctness."""
    import re
    lines=text.splitlines()
    return any(line.strip() and not re.match(r'^\s{0,3}#{1,6}(?:\s|$)',line)
               and not re.match(r'^\s*(?:=+|-+)\s*$',line)
               and not (index+1<len(lines) and re.match(r'^\s*(?:=+|-+)\s*$',lines[index+1]))
               for index,line in enumerate(lines))


def append_note_fragments(text, fragments, *, deduplicate=False, quote=False):
    first=True;seen=set()
    for literal in fragments:
        if not literal or deduplicate and literal in seen:continue
        seen.add(literal)
        if quote:
            text=editorial.append_author_quote(text,literal)
            continue
        separator=('' if text.endswith('\n\n') else '\n' if text.endswith('\n') else '\n\n') if first else ('' if text.endswith('\n') or literal.startswith('\n') else '\n')
        if first and deduplicate:separator='' if text.endswith('\n') or literal.startswith('\n') else '\n'
        text+=separator+literal;first=False
    return text


def option_contract(operation):
    """Shipped technical alternatives, never automatically selected options."""
    choices={
        'structure':{'native_options.same_module_relocations':[{'module':'<SOURCE_MODULE>','scope':'','group':'<AUTHORED_TOP_GROUP_KEY>'}],
                     'native_options.catalog_relocations':[{'module':'<SOURCE_MODULE>','scope':'','declaration':'<SOURCE_DECLARATION>','base':'<SOURCE_BASE>','group':'<AUTHORED_GROUP_KEY>'}],
                     'native_options.retained_table_references':[{'module':'<SOURCE_MODULE>','scope':'<NESTED_SCOPE>',
                         'reference':'<LOCAL_REFERENCE_GUID>','producer':'<ROOT_PRODUCER_GUID>'}],
                     'requires':'Exact closed same-Unit partition; source/actual identity, binding and delivery proof; other guards remain',
                     'retained_table_reference_requires':'Independent regions with anchored source and Ref. Require an own typed table or an exact native carrier feed.'},
        'modules':{'native_options.context_policy':'verified-subset','native_options.root_input_strategy':'preserve','selection.placement':'root',
                   'requires':'All affected ROOT nodes materialized; selected whole table models; package variables exact; V and anchored catalogs remain in original module'},
        'editorial':{'native_options.title_mode':'manual',
                     'requires':'Explicit source-evidenced rename only; external/unresolved component labels and title flags must remain unchanged'},
        'archive':{}}
    return {'candidate_validation_required':True,'contract_heading':'Supported native options','options':choices[operation],
            'authority':'Authored semantic choices plus fresh materialize/bind/preflight; discovery alone grants no admission'}
import quality


def require(value):
    if not isinstance(value,str) or not value.strip():raise ValueError('AUTHORING_MISSING_SEMANTIC_FIELD')
    return value


def keys(value,allowed):
    if not isinstance(value,dict) or set(value)-set(allowed):raise ValueError('AUTHORING_NATIVE_FIELD_COLLISION')


def template(snapshot,operation,selectors=(),*,bundle=None):
    selections={'structure':{'scopes':[]},'modules':{'placement':'root','modules':[]},
        'archive':{'policy':'new-only','roots':[],'notes':[]},
        'editorial':{'names':[],'layout_scopes':[],'documentation':[{'scope':{'module':s.partition(':')[0],'scope':s.partition(':')[2]},'key':'documentation','text':'','sources':'all-in-scope','preserve_text':None,'append_source_text':None,'basis':'','evidence':'direct-ordinary-nodes'} for s in selectors],
                     'layout':{'mode':'adaptive','viewport':{'width':1400,'height':800},'presentation':'compact'}}}
    if operation=='editorial' and bundle is not None:
        selections['editorial']['names']=[{'node':{'case':r['case_id']},'decision':'','basis':''} for r in bundle['node_index']
            if r['module'] in snapshot['selected_modules'] and r['container']=='Nodes']
    if operation=='editorial' and bundle is not None:
        for row in selections['editorial']['documentation']:
            row['overview']=True
    return {**({'terminal_interface_policy':__import__('terminal_interfaces').POLICY} if operation=='structure' else {}),'schema':'package-beautify-authoring-1','snapshot_sha256':snapshot['sha256'],'operation':operation,
            'step_id':operation+'-1','basis':'','selection':selections[operation]}


def compile(author,bundle,roots,operation,*,resolver=None,proposal_steps=None):
    try:return _compile(author,bundle,roots,operation,resolver,proposal_steps)
    except (KeyError,TypeError,AttributeError) as error:
        raise ValueError('AUTHORING_MISSING_SEMANTIC_FIELD: malformed selection') from error


def _compile(author,bundle,roots,operation,resolver,proposal_steps):
    keys(author,('schema','snapshot_sha256','operation','step_id','basis','selection','native_options','project','proposal','terminal_interface_policy','graph_cuts'))
    if 'graph_cuts' in author and operation != 'structure':
        raise ValueError('GRAPH_CUT_REQUIRES_DIRECT_STRUCTURE')
    if author.get('schema')!='package-beautify-authoring-1' or author.get('snapshot_sha256')!=bundle['planning_snapshot']['sha256']:raise ValueError('AUTHORING_SNAPSHOT_MISMATCH')
    if author.get('operation')!=operation:raise ValueError('AUTHORING_OPERATION_MISMATCH')
    require(author.get('basis'));require(author.get('step_id'))
    selected=bundle['planning_snapshot']['selected_modules'];index={r['case_id']:r for r in bundle['node_index']}
    def ref(value):
        if isinstance(value,dict) and ('original_case' in value or 'group' in value):
            if resolver is None:raise ValueError('AUTHORING_UNVERIFIED_STEP_REF')
            row=resolver(value)
            if row['module'] not in selected:raise ValueError('AUTHORING_OUT_OF_SCOPE')
            return row
        keys(value,('case',))
        row=index.get(value.get('case'))
        if row is None:raise ValueError('AUTHORING_UNKNOWN_OR_AMBIGUOUS_REF')
        if row['module'] not in selected:raise ValueError('AUTHORING_OUT_OF_SCOPE')
        return row
    flows={m:beautify.workflows(r) for m,r in roots.items()}
    def scope(value):
        if set(value)=={'owner'}:
            owner=ref(value['owner']);m,s=owner['module'],owner['node']
        else:
            keys(value,('module','scope'));m,s=value.get('module'),value.get('scope')
        if m not in selected or s not in flows[m]:raise ValueError('AUTHORING_OUT_OF_SCOPE')
        return m,s
    def note(value):
        keys(value,('module','scope','id'));m,s=scope({'module':value.get('module'),'scope':value.get('scope')})
        matches=[n for n in flows[m][s].findall('Annotations/Item') if beautify.scoped(s,n.get('Guid'))==value.get('id')]
        if len(matches)!=1:raise ValueError('AUTHORING_UNKNOWN_OR_AMBIGUOUS_REF')
        return m,s,matches[0]
    def endpoint(value):
        keys(value,('node','port','basis'));r=ref(value['node'])
        return {'module':r['module'],'node':r['node'],'port':require(value.get('port')),'basis':require(value.get('basis'))}
    options=copy.deepcopy(author.get('native_options',{}))
    whitelist={'structure':('activation_policy','structure_goal','element_budget','delivery_context','dependency_access_adjustments','catalog_relocations','hierarchy_relocations','transport_unwraps','boundary_splits','carrier_projections','input_internalizations','source_restructures','reference_specializations','closed_context_unwraps','scope_input_projections','reference_output_forwardings','common_starts','export_completions','same_module_relocations','retained_table_references'),
        'modules':('root_input_strategy','context_policy'),'archive':('inherited_bindings',),'editorial':('title_mode',)}
    keys(options,whitelist[operation]);selection=author['selection'];rows={};assigned=set()
    def assign(r):
        key=(r['module'],r['node'])
        if key in assigned:raise ValueError('AUTHORING_DUPLICATE_ASSIGNMENT')
        assigned.add(key)
    plan={'operation':operation,'source_sha256':bundle['source_sha256'],'modules':[],**options}
    if operation=='structure':
        keys(selection,('scopes',));plan.setdefault('activation_policy',quality.POLICY);plan.setdefault('structure_goal','module-roots')
        seen_scopes=set()
        for item in selection['scopes']:
            keys(item,('scope','retain','groups','notes'));m,s=scope(item['scope'])
            if (m,s) in seen_scopes:raise ValueError('AUTHORING_DUPLICATE_ASSIGNMENT')
            seen_scopes.add((m,s));members=set();group_keys=set()
            def member(v):
                r=ref(v)
                if r['module']!=m or r['scope']!=s or r['container']!='Nodes':raise ValueError('AUTHORING_OUT_OF_SCOPE')
                assign(r);members.add(r['node']);return r['node']
            def group(g):
                keys(g,('id','name','basis','members','groups','results','completion','terminal_role'));gid=require(g.get('id'));require(g.get('basis'))
                if gid in group_keys:raise ValueError('AUTHORING_DUPLICATE_ASSIGNMENT')
                group_keys.add(gid)
                value={'id':gid,'name':require(g.get('name')),'members':[member(v) for v in g.get('members',[])],'groups':[group(v) for v in g.get('groups',[])]}
                for field in ('results','completion'):
                    value[field]=[]
                    for e in g.get(field,[]):
                        ep=endpoint(e)
                        if ep.pop('module')!=m:raise ValueError('AUTHORING_OUT_OF_SCOPE')
                        value[field].append(ep)
                if 'terminal_role' in g:value['terminal_role']=copy.deepcopy(g['terminal_role'])
                return value
            retained=[member(v) for v in item.get('retain',[])];groups=[group(g) for g in item.get('groups',[])]
            expected={beautify.scoped(s,n.get('Guid')) for n in flows[m][s].findall('Nodes/Item')}
            if members!=expected:raise ValueError('AUTHORING_INCOMPLETE_PARTITION')
            policy=item['notes'];keys(policy,('unassigned','moves','home_review'))
            if policy.get('home_review')!='complete':raise ValueError('AUTHORING_INCOMPLETE_NOTE_CONSUMPTION')
            if policy.get('unassigned')!='retain-in-source-scope':raise ValueError('AUTHORING_INCOMPLETE_NOTE_CONSUMPTION')
            homes={}
            for move in policy.get('moves',[]):
                keys(move,('note','group','basis'))
                if 'basis' in move or policy.get('home_review')=='complete':require(move.get('basis'))
                nm,ns,n=note(move['note']);identity=beautify.scoped(ns,n.get('Guid'));target=move['group']
                if (nm,ns)!=(m,s) or target is not None and target not in group_keys:raise ValueError('AUTHORING_OUT_OF_SCOPE')
                if identity in homes:raise ValueError('AUTHORING_DUPLICATE_ASSIGNMENT')
                homes[identity]=target
            if policy.get('home_review')=='complete' and set(homes)!={beautify.scoped(s,n.get('Guid')) for n in flows[m][s].findall('Annotations/Item')}:raise ValueError('AUTHORING_INCOMPLETE_NOTE_CONSUMPTION')
            notes=[{'id':beautify.scoped(s,n.get('Guid')),'group':homes.get(beautify.scoped(s,n.get('Guid')))} for n in flows[m][s].findall('Annotations/Item')]
            rows.setdefault(m,{'id':m,'scopes':[]})['scopes'].append({'id':s,'members':retained,'groups':groups,'notes':notes})
    elif operation=='modules':
        keys(selection,('placement','modules'));plan['destination_placement']=selection['placement'];plan['moves']=[]
        for dest in selection['modules']:
            keys(dest,('key','create','display_name','integration_display_name','members','results','completion'));key=require(dest.get('key'))
            if key in rows:raise ValueError('AUTHORING_DUPLICATE_ASSIGNMENT')
            if key in roots and key not in selected:raise ValueError('AUTHORING_OUT_OF_SCOPE')
            if 'create' in dest and type(dest['create']) is not bool:raise ValueError('AUTHORING_MISSING_SEMANTIC_FIELD')
            row={'id':key,'moduleDisplayName':require(dest.get('display_name'))}
            if dest.get('create'):row['create']=True
            if 'integration_display_name' in dest:row['integrationDisplayName']=require(dest['integration_display_name'])
            rows[key]=row
            for value in dest.get('members',[]):
                r=ref(value);assign(r)
                if r['scope'] or r['node'] not in flows[r['module']] or r['container']!='Nodes':raise ValueError('AUTHORING_OUT_OF_SCOPE')
                if r['module']!=key:plan['moves'].append({'source_module':r['module'],'id':r['node'],'target_module':key})
            if dest.get('results'):
                if selection['placement']=='root':raise ValueError('AUTHORING_NATIVE_FIELD_COLLISION')
                import result_contracts
                if len(dest['results'])>4:raise ValueError('AUTHORING_OUT_OF_SCOPE: maximum four results')
                row['results']=[]
                for value in dest['results']:
                    ep=endpoint(value);basis=ep.pop('basis');route=result_contracts.visible_route(roots,ep)['root_endpoint']
                    if not any(move['source_module']==route['module'] and move['id']==route['node'] and move['target_module']==key for move in plan['moves']):raise ValueError('AUTHORING_OUT_OF_SCOPE: result must move to destination')
                    row['results'].append({'source_module':route['module'],'node':route['node'],'port':route['port'],'basis':basis})
            if dest.get('completion'):
                if selection['placement']!='integration':raise ValueError('AUTHORING_OUT_OF_SCOPE: completion requires integration')
                row['completion']=[]
                for value in dest['completion']:
                    ep=endpoint(value)
                    if '/' in ep['node'] or not any(move['source_module']==ep['module'] and move['id']==ep['node'] and move['target_module']==key for move in plan['moves']):raise ValueError('AUTHORING_OUT_OF_SCOPE: completion must select moved ROOT')
                    row['completion'].append({'source_module':ep['module'],'node':ep['node'],'port':ep['port'],'basis':ep['basis']})
        if any(move['source_module'] not in rows for move in plan['moves']):raise ValueError('AUTHORING_MISSING_SEMANTIC_FIELD: origin module display name')
    elif operation=='archive':
        import archive
        keys(selection,('policy','roots','notes','module_options'));plan['archive_policy']=selection['policy']
        if selection['policy'] not in ('new-only','append-existing'):raise ValueError('AUTHORING_NATIVE_FIELD_COLLISION')
        for value in selection['roots']:
            keys(value,('node','basis'));r=ref(value['node']);assign(r)
            if r['container']!='Nodes':raise ValueError('AUTHORING_OUT_OF_SCOPE')
            m=r['module'];row=rows.setdefault(m,{'id':m,'roots':[],'notes':[],'relocation_map':[]})
            row['roots'].append({'id':r['node'],'selection_basis':require(value.get('basis'))})
            wrapper=archive.archive_id(bundle['source_sha256'],m)
            if selection['policy']=='append-existing':
                # __Archive is the backend's reserved technical owner marker.
                owners=[n for wf in flows[m].values() for n in wf.findall('Nodes/Item') if '__Archive' in {n.get('DisplayName'),n.get('Name')}]
                if len(owners)!=1 or owners[0].getparent() is not roots[m].find('WorkFlow/Nodes'):raise ValueError('AUTHORING_UNKNOWN_OR_AMBIGUOUS_REF: use raw archive route for unsupported owner')
                wrapper=owners[0].get('Guid')
            row['relocation_map'].append({'from':r['node'],'to':wrapper+'/'+r['node'].rsplit('/',1)[-1]})
        for value in selection.get('notes',[]):
            keys(value,('note','roots','basis'));m,s,n=note(value['note'])
            references=[ref(v) for v in value['roots']]
            if any(r['module']!=m for r in references):raise ValueError('AUTHORING_OUT_OF_SCOPE')
            ids=[r['node'] for r in references]
            if m not in rows or not set(ids)<={r['id'] for r in rows[m]['roots']}:raise ValueError('AUTHORING_OUT_OF_SCOPE')
            identity=beautify.scoped(s,n.get('Guid'))
            if any(s==root['id'] or s.startswith(root['id']+'/') for root in rows[m]['roots']):raise ValueError('AUTHORING_DUPLICATE_ASSIGNMENT: note already inside selected subtree')
            if any(v['id']==identity for v in rows[m]['notes']):raise ValueError('AUTHORING_DUPLICATE_ASSIGNMENT')
            rows[m]['notes'].append({'id':identity,'roots':ids,'selection_basis':require(value.get('basis'))})
        option_modules=set()
        for option in selection.get('module_options',[]):
            keys(option,('module','detach_data_links'))
            cuts=option.get('detach_data_links')
            if option.get('module') not in rows or not isinstance(cuts,list) or not cuts:raise ValueError('AUTHORING_OUT_OF_SCOPE')
            for cut in cuts:
                keys(cut,('scope','id'))
                if set(cut)!={'scope','id'} or not isinstance(cut['scope'],str):raise ValueError('AUTHORING_NATIVE_FIELD_COLLISION')
                require(cut['id'])
            if option['module'] in option_modules:raise ValueError('AUTHORING_DUPLICATE_ASSIGNMENT')
            option_modules.add(option['module'])
            rows[option['module']]['detach_data_links']=copy.deepcopy(cuts)
    else:
        keys(selection,('names','documentation','layout','layout_scopes'));seen_names=set();seen_scopes=set();consumed=set()
        for value in selection['names']:
            keys(value,('node','decision','new','basis'));r=ref(value['node']);assign(r);require(value.get('basis'))
            if r['container']!='Nodes':raise ValueError('AUTHORING_OUT_OF_SCOPE')
            seen_names.add((r['module'],r['node']));row=rows.setdefault(r['module'],{'id':r['module'],'renames':[],'notes':[],'layouts':[],'coverage':[]})
            if value.get('decision')=='rename':
                node=next(n for n in flows[r['module']][r['scope']].findall('Nodes/Item') if beautify.scoped(r['scope'],n.get('Guid'))==r['node'])
                row['renames'].append({'id':r['node'],'old':node.get('DisplayName'),'new':require(value.get('new')),'engine_sha256':editorial.fingerprint(node.find('Component/Engine')),'basis':value['basis']})
                if r['scope'] not in row['layouts']:row['layouts'].append(r['scope'])
            elif value.get('decision')!='keep':raise ValueError('AUTHORING_MISSING_SEMANTIC_FIELD')
        expected={(r['module'],r['node']) for r in index.values() if r['module'] in selected and r['container']=='Nodes'}
        if seen_names!=expected:raise ValueError('AUTHORING_INCOMPLETE_PARTITION')
        overview_counts={}
        used={n.get('Guid') for root in roots.values() for n in root.iter() if n.get('Guid')}
        for value in selection.get('documentation',[]):
            keys(value,('scope','key','text','sources','preserve_text','append_source_text','basis','evidence','overview','deduplicate_source_text'));m,s=scope(value['scope'])
            if 'overview' in value and type(value['overview']) is not bool:raise ValueError('AUTHORING_OVERVIEW_REQUIRED')
            overview=value.get('overview',True)
            overview_counts[m,s]=overview_counts.get((m,s),0)+int(overview)
            seen_scopes.add((m,s));wf=flows[m][s];sources=wf.findall('Annotations/Item')
            if value['sources']!='all-in-scope':
                requested=[note(v) for v in value['sources']]
                if any((nm,ns)!=(m,s) for nm,ns,n in requested) or len({n.get('Guid') for nm,ns,n in requested})!=len(requested):raise ValueError('AUTHORING_DUPLICATE_ASSIGNMENT')
                wanted={n.get('Guid') for nm,ns,n in requested};sources=[n for n in sources if n.get('Guid') in wanted]
            for n in sources:
                identity_key=(m,s,n.get('Guid'))
                if identity_key in consumed:raise ValueError('AUTHORING_DUPLICATE_ASSIGNMENT: source note consumed twice')
                consumed.add(identity_key)
            if type(value.get('preserve_text')) is not bool or type(value.get('append_source_text')) is not bool:raise ValueError('AUTHORING_MISSING_SEMANTIC_FIELD')
            if 'deduplicate_source_text' in value and type(value['deduplicate_source_text']) is not bool:raise ValueError('AUTHORING_MISSING_SEMANTIC_FIELD')
            identity=str(uuid.uuid5(uuid.NAMESPACE_URL,bundle['planning_snapshot']['sha256']+m+s+require(value.get('key'))))
            if identity in used:raise ValueError('AUTHORING_DUPLICATE_ASSIGNMENT')
            used.add(identity);text=require(value.get('text'))
            if overview and not has_note_body(text):raise ValueError('AUTHORING_OVERVIEW_BODY_REQUIRED')
            if value['append_source_text']:
                compact=selection.get('layout',{}).get('presentation')=='compact'
                text=append_note_fragments(text,[source_note.get('Text','') for source_note in sources],
                                           deduplicate=value.get('deduplicate_source_text',False),quote=compact)
            allowed={beautify.scoped(s,n.get('Guid')) for n in wf.findall('Nodes/Item')}
            if value['evidence']=='direct-ordinary-nodes':
                evidence=list(beautify.scoped(s,n.get('Guid')) for n in wf.findall('Nodes/Item'))
                if not evidence:
                    raise ValueError('AUTHORING_EMPTY_SCOPE_REQUIRES_EXPLICIT_OWNER: module='+m+' scope='+repr(s)+'; inspect /node_index for an ordinary same-module node whose node equals the nested scope; author its exact NodeRef explicitly. Empty ROOT has no scope owner.')
            else:
                resolved=[ref(v) for v in value['evidence']]
                if allowed:
                    if any(r['module']!=m or r['scope']!=s or r['container']!='Nodes' for r in resolved):raise ValueError('AUTHORING_OUT_OF_SCOPE')
                else:
                    parent=s.rpartition('/')[0]
                    if not s or len(resolved)!=1 or any(r['module']!=m or r['node']!=s or r['scope']!=parent or r['container']!='Nodes' for r in resolved):raise ValueError('AUTHORING_OUT_OF_SCOPE: empty scope requires its exact ordinary owner')
                    allowed={s}
                evidence=[r['node'] for r in resolved]
            if not evidence or not set(evidence)<=allowed:raise ValueError('AUTHORING_OUT_OF_SCOPE')
            n={'action':'replace' if sources else 'add','scope':s,'id':identity,'text':text,'size':{'width':640,'height':240},'provenance':[]}
            if sources:n.update(sources=[beautify.scoped(s,x.get('Guid')) for x in sources],provenance=[editorial.provenance(s,x) for x in sources],preserve_text=value['preserve_text'])
            row=rows.setdefault(m,{'id':m,'renames':[],'notes':[],'layouts':[],'coverage':[]});row['notes'].append(n)
            if s not in row['layouts']:row['layouts'].append(s)
            if overview:row['coverage'].append({'scope':s,'note':identity,'basis':require(value.get('basis')),'evidence_nodes':evidence})
        if any(count!=1 for count in overview_counts.values()):raise ValueError('AUTHORING_OVERVIEW_REQUIRED: exactly one overview per scope')
        if seen_scopes:
            if seen_scopes!={(m,s) for m in selected for s in flows[m]} or consumed!={(m,s,n.get('Guid')) for m in selected for s,wf in flows[m].items() for n in wf.findall('Annotations/Item')}:raise ValueError('AUTHORING_INCOMPLETE_NOTE_CONSUMPTION')
        for value in selection.get('layout_scopes',[]):
            m,s=scope(value);row=rows.setdefault(m,{'id':m,'renames':[],'notes':[],'layouts':[],'coverage':[]})
            if s not in row['layouts']:row['layouts'].append(s)
        if any(row['layouts'] for row in rows.values()):
            if 'layout' not in selection:raise ValueError('AUTHORING_MISSING_SEMANTIC_FIELD: layout')
            plan['layout']=copy.deepcopy(selection['layout'])
    plan['modules']=list(rows.values())
    if operation=='structure':
        import terminal_interfaces
        if author.get('terminal_interface_policy')!=terminal_interfaces.POLICY:raise ValueError('TERMINAL_INTERFACE_POLICY_REQUIRED')
        plan['terminal_interface_policy']=terminal_interfaces.POLICY
        terminal_interfaces.validate(plan,roots)
    choices={'basis':author['basis'],'quality_goal':bundle['planning_snapshot']['quality_goal']}
    if 'graph_cuts' in author:
        from agent_graph import require_direct_group_plan
        require_direct_group_plan(plan)
        choices['graph_cuts'] = copy.deepcopy(author['graph_cuts'])
    if operation=='archive':
        choices['archive_basis']=json.dumps([{'module':row['id'],'roots':row['roots'],'notes':row['notes']} for row in plan['modules']],ensure_ascii=False)
    if 'proposal' in author:
        import proposal_projection
        proposal_projection.validate(author,bundle,steps=proposal_steps)
    return plan,choices,{'schema':'package-beautify-authoring-audit-1','branch_partition_cards':branch_partition_cards(roots,author,index,selected_modules=selected),'authoring':copy.deepcopy(author),'selected_identities':[r for r in index.values() if (r['module'],r['node']) in assigned],'retained_unassigned_identities':[r for r in index.values() if r['module'] in selected and (r['module'],r['node']) not in assigned],'generated_plan':copy.deepcopy(plan),'semantic_correctness':'not_verified','write_authority':False}


def branch_partition_cards(roots, author, index=None, *, selected_modules=None):
    """Complete physical predicate evidence paired with authored compression, not prose validation."""
    cards=[];selection=author.get('selection',{})
    for module,root in roots.items():
        if selected_modules is not None and module not in selected_modules:continue
        for scope,flow in beautify.workflows(root).items():
            for node in flow.findall('Nodes/Item'):
                engine=node.find('Component/Engine')
                if engine is None or engine.get(beautify.XSI_TYPE)!='TBGFilterDataEngine':continue
                identity=beautify.scoped(scope,node.get('Guid'));filters=engine.findall('Filter')
                outputs=node.findall('OutputPorts/Item')
                edges=[{'source_xml_path':link.getroottree().getpath(link),'source':dict(link.find('SourcePort').attrib),'target':dict(link.find('TargetPort').attrib)}
                       for link in flow.findall('Links/Item') if link.find('SourcePort') is not None and link.find('TargetPort') is not None
                       and link.find('SourcePort').get('NodeGuid')==node.get('Guid')]
                cases={case for case,row in (index or {}).items() if row['module']==module and row['node']==identity}
                groups=[]
                def visit(group):
                    if any(isinstance(ref,dict) and ref.get('case') in cases for ref in group.get('members',[])):
                        groups.append({key:copy.deepcopy(group[key]) for key in ('id','name','basis','members') if key in group})
                    for child in group.get('groups',[]):visit(child)
                for authored_scope in selection.get('scopes',[]):
                    for group in authored_scope.get('groups',[]):visit(group)
                cards.append({'module':module,'scope':scope,'node':identity,'semantic_interpretation':'unknown',
                    'predicate_capture_complete':len(filters)==1 and not beautify.raw_inherited_context(node),
                    'predicate_xml':[beautify.etree.tostring(f,encoding='unicode') for f in filters],
                    'own_settings':editorial._own_settings(node,identity),
                    'input_connectivity':editorial._input_connectivity(flow,node),
                    'outputs':[dict(port.attrib) for port in outputs],'outgoing_edges':edges,
                    'source_xml_path':node.getroottree().getpath(node),
                    'authored_groups':groups,'authored_names':[copy.deepcopy(row) for row in selection.get('names',[]) if row.get('node',{}).get('case') in cases],
                    'authored_documentation':[copy.deepcopy(row) for row in selection.get('documentation',[]) if row.get('scope')=={'module':module,'scope':scope}],
                    'authored_basis':author.get('basis'),'semantic_correctness':'not_verified',
                    'neutral_reading':'Describe the full predicate within its selected input; the alternative is rows not meeting it. Do not infer an exclusive business category.'})
    return cards
