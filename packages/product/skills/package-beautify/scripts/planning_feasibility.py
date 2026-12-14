"""Pure own-XML observations and necessary conditions, never execution proof.

Callers supply authenticated source/implementation identities. This module does
not load packages, resolve libraries, execute code or mutate plans/contracts.
"""
import hashlib
import json
from collections import defaultdict

import beautify
import boundary
import endpoint_contracts
import interface_api


def local_endpoint(node,port,direction):
    """Strict own envelopes; a Generic marker needs its actual OutputNode."""
    for ancestor in (node,*node.iterancestors()):
        component=ancestor.find('Component') if ancestor.tag=='Item' else None
        if beautify.raw_inherited_context(ancestor) or component is not None and component.get('ReferencedVendorGuid'):raise ValueError('inherited endpoint context')
    facts=endpoint_contracts.socket_contract(node,port,direction,allow_marker=False) if direction=='Input' else None
    if facts is not None:
        endpoint_contracts.read(node,port,direction)
        return facts['kind']
    try:return endpoint_contracts.read(node,port,direction)['kind']
    except ValueError:
        api=interface_api.materialized(node)
        engine=node.find('Component/Engine')
        if api is None or engine.get(beautify.XSI_TYPE)!='TBGModelGenericComponentEngine':raise ValueError('unproven output marker')
        inner=engine.find('ModelUnit/WorkFlow');out=inner.findall('ServiceNodes/Item[@Guid="'+boundary.GUID_OUTPUT_NODE+'"]')
        if len(out)!=1 or out[0].get('VendorGuid')!=boundary.VENDOR_OUTPUT_NODE:raise ValueError('ambiguous OutputNode')
        owner=endpoint_contracts.socket_contract(node,port,'Output',allow_marker=True)
        traced=endpoint_contracts.read(out[0],port,'Input')
        if owner['kind']!=traced['kind']:raise ValueError('OutputNode kind mismatch')
        return traced['kind']


def physical_ports(node):
    """Canonical local Generic API lower bound; inherited body is irrelevant."""
    if not node.get('Guid') or beautify.raw_inherited_context(node):return None
    api=interface_api.materialized(node);engine=node.find('Component/Engine')
    if api is None or engine.get(beautify.XSI_TYPE)!='TBGModelGenericComponentEngine' or node.get('VendorGuid')!=boundary.VENDOR_SUBMODEL:return None
    siblings=node.getparent().findall('Item') if node.getparent() is not None else [node]
    if sum((item.get('Guid') or '').casefold()==(node.get('Guid') or '').casefold() for item in siblings)!=1:return None
    for ancestor in node.iterancestors():
        if beautify.raw_inherited_context(ancestor):return None
    result={}
    try:
        for direction,service_id,vendor,opposite in (('Input',boundary.GUID_INPUT_NODE,boundary.VENDOR_INPUT_NODE,'Output'),
                                                    ('Output',boundary.GUID_OUTPUT_NODE,boundary.VENDOR_OUTPUT_NODE,'Input')):
            service=engine.findall('ModelUnit/WorkFlow/ServiceNodes/Item[@Guid="'+service_id+'"]')
            expected_component='TBGModelInputComponent' if direction=='Input' else 'TBGModelOutputComponent'
            if len(service)!=1 or service[0].get('VendorGuid')!=vendor or service[0].find('Component') is None or service[0].find('Component').get(beautify.XSI_TYPE)!=expected_component:raise ValueError('canonical boundary missing')
            ports=node.findall(direction+'Ports/Item');ids=[p.get('Guid') for p in ports]
            if ids!=[p.get('Guid') for p in service[0].findall(opposite+'Ports/Item')]:raise ValueError('boundary API mismatch')
            for port in ids:
                owner=endpoint_contracts.socket_contract(node,port,direction,allow_marker=direction=='Output')
                endpoint=endpoint_contracts.socket_contract(service[0],port,opposite,allow_marker=opposite=='Output')
                if not owner['marker']:endpoint_contracts.read_payload(owner)
                if not endpoint['marker']:endpoint_contracts.read_payload(endpoint)
                if owner['kind']!=endpoint['kind']:raise ValueError('boundary kinds mismatch')
            result[direction.lower()]=len(ids)
    except ValueError:return None
    return result


def published_interface_bounds(roots, observations):
    """Report a fixed-width witness only for a resolved own public declaration."""
    public = {}
    for module, root in roots.items():
        tree = root.getroottree()
        for item in root.iter('Item'):
            visibility = item.get('Visibility')
            if visibility == 'mvPublic':
                public[module, tree.getpath(item)] = item
            vendors = item.findall('Vendor') if item.getparent() is not None and item.getparent().tag == 'Vendors' else []
            if len(vendors) == 1:
                vendor = vendors[0]
                declared = {value for value in (visibility, vendor.get('Visibility')) if value is not None}
                if declared == {'mvPublic'}:
                    public[module, tree.getpath(vendor)] = item
    candidates = defaultdict(dict)
    for row in observations:
        if (row['dependency_type'] not in ('published_declaration', 'vendor_base')
                or row['status'] != 'resolved' or len(row['targets']) != 1):
            continue
        module = row['consumer'].get('module')
        declaration = public.get((module, row['xml_path']))
        target = row['targets'][0]
        if declaration is not None and target['kind'] == 'workflow':
            path = declaration.getroottree().getpath(declaration)
            candidates[target['module'], target['scope'], target['guid']][module, path] = {
                'module': module, 'xml_path': path, 'binding_xml_path': row['xml_path'], 'guid': declaration.get('Guid')}
    scopes = {module: beautify.workflows(roots[module]) for module in {key[0] for key in candidates}}
    result = []
    for (module, scope, guid), publications in sorted(candidates.items()):
        node = beautify.find_guid(scopes[module][scope], 'Nodes', guid)
        ports = physical_ports(node) if node is not None else None
        if ports is not None:
            result.append({'module': module, 'scope': beautify.scoped(scope, guid), 'ports': ports,
                           'api_sha256': interface_api.materialized(node)['api_sha256'],
                           'publications': [publications[key] for key in sorted(publications)]})
    return result


def public_interface_conflicts(analysis, goal):
    if (not isinstance(goal, dict) or goal.get('kind') != 'structure'
            or goal.get('require_port_limit') is not True or type(goal.get('max_ports')) is not int):
        return []
    limit = goal['max_ports']
    selected = analysis.get('selected_modules')
    return [{'status': 'conflict_if_current_api_retained', 'module': row['module'], 'scope': row['scope'],
             'side': side, 'actual': count, 'limit': limit, 'api_sha256': row['api_sha256'],
             'publications': row['publications'], 'blocking': False}
            for row in analysis.get('published_interface_bounds', [])
            if selected is None or row['module'] in selected
            for side, count in row['ports'].items()
            if count > limit]


def digest(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()


def inspect(roots, data, *, source_sha256, implementation_sha256, plan=None,
            quality_goal=None, contract=None, proof=None, attempt=None, fixed_targets=None,
            _baseline_source_sha256=None, _step_id=None):
    plan=plan or {};goal=quality_goal or {};contract=contract or {}
    # Only a caller that authenticated the managed original source and sealed
    # contract may supply this private binding. Serialized proof never supplies it.
    original_source_sha256=source_sha256 if _baseline_source_sha256 is None else _baseline_source_sha256
    if _baseline_source_sha256 is not None:
        if not isinstance(_baseline_source_sha256,str) or not _baseline_source_sha256 or contract.get('source_sha256')!=_baseline_source_sha256:
            raise ValueError('PLANNING_ORIGINAL_SOURCE_CONTRACT_BINDING_CHANGED')
        for key in ('retained_source_context','retained_inherited_preservation'):
            if key in contract and contract[key].get('source_sha256')!=_baseline_source_sha256:
                raise ValueError('PLANNING_RETAINED_SOURCE_BINDING_CHANGED')
    identities={'source_sha256':source_sha256,'implementation_sha256':implementation_sha256,
                'original_source_sha256':original_source_sha256,
                'source_binding_mode':'current' if _baseline_source_sha256 is None else 'authenticated_managed_original',
                'step_id':_step_id,
                'plan_sha256':digest(plan),'proof_sha256':digest({'goal':goal,'proof':proof}),
                'contract_sha256':digest(contract),'attempt_sha256':digest(attempt),'fixed_targets_sha256':digest(fixed_targets)}
    fingerprint=digest(identities);rows=[]
    operation=plan.get('operation')
    selected={(row.get('id'),scope.get('id')) for row in plan.get('modules',[])
              for scope in row.get('scopes',[])}
    cap=goal.get('max_elements',plan.get('element_budget'))
    port_cap=goal.get('max_ports')
    local=plan.get('structure_goal')=='independent-regions'
    protected={(row.get('module'),row.get('id'))
               for key,field in (('retained_source_context','contexts'),('retained_inherited_preservation','owners'))
               for row in contract.get(key,{}).get(field,[])
               if contract.get(key,{}).get('source_sha256')==original_source_sha256}
    def add(code,module,scope,witness,classification='context_required',proof_hint=None):
        rows.append({'code':code,'classification':classification,'module':module,'scope':scope,
                     'operator':operation,'witness':witness,'proof_hint':proof_hint,
                     'next_step':'Review the exact witness and obtain fresh native proof for a supported candidate.',
                     'return_condition':'Change source, proof, capability or explicitly authorized scope; revalidate the candidate.',
                     'fingerprint':fingerprint,**identities,
                     'authorizes_apply':False,'candidate_validated':False})
    for module,root in sorted(roots.items()):
        for scope,flow in beautify.workflows(root).items():
            # workflows validates missing/colliding Guid-or-base identities first.
            # A native inherited identity is observable, never own endpoint proof.
            nodes={identity:node for identity,node in beautify.node_map(flow).items()
                   if node.getparent().tag=='Nodes'}
            sync=[];service=[];paths=defaultdict(list);catalog=[]
            for link in flow.findall('Links/Item'):
                edge=beautify.endpoints(link)
                if edge and edge[1]==boundary.GUID_SVC_SYNC_OUT and edge[3]==boundary.GUID_SVC_SYNC_IN:
                    sync.append({'id':link.get('Guid'),'endpoints':edge})
            for link in flow.findall('ServiceLinks/Item'):
                service.append({'id':link.get('Guid'),'endpoints':beautify.endpoints(link)})
            anchored=sorted({endpoint for row in sync for endpoint in (row['endpoints'][0],row['endpoints'][2]) if endpoint in nodes})
            control_bound=len(anchored)
            common_status='not_requested'
            input_cut_witness=None
            import common_start
            if (module,scope) in common_start.declarations(plan):
                common_status='unproved'
                control_bound=None
                selection=next((row for unit in plan.get('modules',[]) if unit['id']==module for row in unit.get('scopes',[]) if row['id']==scope),None)
                destinations={identity:() for identity in nodes}
                def locate(groups,parent=()):
                    for group in groups:
                        path=parent+(group['id'],)
                        for identity in group['members']:destinations[identity.rpartition('/')[2]]=path
                        locate(group.get('groups',[]),path)
                if selection is not None:
                    locate(selection.get('groups',[]))
                    try:
                        start_proof=common_start.prove(plan,module,scope,flow,destinations)
                    except common_start.PrefixInputProofRequired as error:
                        input_cut_witness=error.witness
                        common_status='native_prerequisite_proof_required'
                        control_bound=None
                    except ValueError:
                        control_bound=None
                    else:
                        moved={beautify.endpoints(link)[2] for link in start_proof['moved'].values()}
                        prefixes={destinations[identity][:1] for identity in moved}
                        control_bound=len(set(anchored)-moved)+len(prefixes)
                        common_status='own_xml_route_lower_bound'
            import export_completion
            export_status='not_requested'
            if (module,scope) in export_completion.declarations(plan):
                control_bound=None;export_status='unproved'
                selection=next((row for unit in plan.get('modules',[]) if unit['id']==module for row in unit.get('scopes',[]) if row['id']==scope),None)
                destinations={identity:() for identity in nodes};export_groups={}
                def locate_exports(groups,parent=()):
                    for group in groups:
                        path=parent+(group['id'],);export_groups[path]=group
                        for identity in group['members']:destinations[identity.rpartition('/')[2]]=path
                        locate_exports(group.get('groups',[]),path)
                if selection is not None:
                    locate_exports(selection.get('groups',[]))
                    try:export_proof=export_completion.prove(plan,module,scope,flow,destinations,export_groups)
                    except ValueError as error:
                        input_cut_witness={'module':module,'scope':scope,'reason':str(error),'required_proof':'export_completion_partition'}
                        export_status='operator_proof_required'
                    else:
                        moved={beautify.endpoints(link)[0] for link in export_proof['moved'].values()}
                        control_bound=len(set(anchored)-moved)+len({destinations[identity][:1] for identity in moved})
                        export_status='own_xml_route_lower_bound'
            explicit=(module,scope) in selected and operation=='structure'
            # New infrastructure-changing operators have their own stronger proof;
            # this bound concerns ordinary grouping with original control retained.
            ordinary=not any(plan.get(key) for key in ('scope_input_projections','input_internalizations','carrier_projections',
                'reference_specializations','closed_context_unwraps','boundary_splits','transport_unwraps'))
            scope_cap=next((row['max_elements'] for row in goal.get('scope_limits',[])
                            if row.get('module')==module and row.get('scope')==scope),cap)
            excepted=any(row.get('module')==module and row.get('scope')==scope and row.get('metric')=='elements'
                         for row in goal.get('exceptions',[]))
            failed=explicit and ordinary and type(scope_cap) is int and control_bound is not None and control_bound>scope_cap and not local and not excepted
            add('E2',module,scope,{'control_links':sync,'ordinary_nodes_anchored':anchored,
                'lower_bound':control_bound,'common_start_proof':common_status,'export_completion_proof':export_status,'input_cut_witness':input_cut_witness,'requested_cap':scope_cap,'elements_exception':excepted},
                'operator_proof_required' if explicit and input_cut_witness is not None else 'necessary_condition_failed' if failed else 'not_evaluated' if control_bound is None else 'retained_debt' if local and type(cap) is int and control_bound>cap else 'not_evaluated' if cap is None else 'observational')
            for guid,node in nodes.items():
                identity=beautify.scoped(scope,guid);inner=node.find('Component/Engine/ModelUnit/WorkFlow')
                if inner is not None:
                    unit=node.find('Component/Engine/ModelUnit')
                    declarations=[{'declaration':item.get('Guid'),'attributes':dict(item.attrib),
                                   'binding':dict(item.find('Vendor').attrib) if item.find('Vendor') is not None else None}
                                  for item in unit.findall('Vendors/Item')]
                    if declarations:
                        add('E4',module,identity,{'local_descendant_declarations':declarations,
                            'owner_publication_inferred':False},proof_hint='Exact local declaration closure; preserve owner and permissions.')
                    views=unit.findall('ModelViews/Nodes/Item')
                    if views:
                        add('E3',module,identity,{'view_ids':[v.get('Guid') for v in views]},
                            proof_hint={'operator':'structure','catalog_relocations':[],
                                        'condition':'Prove closed ModelView ownership, all viewers and inverse on the actual output.'})
                    if any(module==m and (identity==owner or identity.startswith(owner+'/')) for m,owner in protected):
                        raw_inherited=beautify.raw_inherited_context(node)
                        counts=None if raw_inherited else {direction:len(node.findall(direction+'Ports/Item')) for direction in ('Input','Output')}
                        known=physical_ports(node)
                        targets=[target for target in fixed_targets or [] if target.get('module')==module and target.get('id')==identity]
                        for target in targets:
                            if set(target)!={'kind','module','id','side','max_ports'} or target.get('kind')!='fixed_physical_owner_ports' or target.get('side') not in ('input','output') or type(target.get('max_ports')) is not int or target['max_ports']<0:
                                raise ValueError('Invalid private fixed physical target')
                        conflict=known is not None and goal.get('require_port_limit') is True and any(known[t['side']]>t['max_ports'] for t in targets)
                        add('E1',module,identity,{'immutable_owner':True,'raw_declared_ports':counts,'known_physical_lower_bound':known,
                            'effective_api_verified':False,'requested_cap':port_cap},
                            'necessary_condition_failed' if conflict else 'retained_debt' if known is not None else 'context_required',
                            'Unknown effective API is never zero; prove immutable API/cap compatibility separately.')
                for element in node.iter():
                    for key,value in element.attrib.items():
                        if key=='FileName':paths[value].append(identity)
                if node.find('Component/InternalComponent') is not None or node.get('GlobalNodeID'):
                    catalog.append({'id':identity,'global_identity':node.get('GlobalNodeID'),
                                    'internal_binding':node.find('Component/InternalComponent') is not None})
            add('E5',module,scope,{'service_links':service,'binding_identity_observations':catalog,'independent_barrier':True},
                'context_required' if service or catalog else 'observational')
            data_links=[{'id':link.get('Guid'),'endpoints':beautify.endpoints(link)}
                for link in flow.findall('Links/Item') if not any(row['id']==link.get('Guid') for row in sync)]
            selected_scope=next((item for row in plan.get('modules',[]) if row.get('id')==module
                                 for item in row.get('scopes',[]) if item.get('id')==scope),{})
            destinations={guid:() for guid in beautify.node_map(flow)};groups={};seen=set();malformed=None
            def register(values,path):
                if not isinstance(values,list):raise ValueError('members must be list')
                for identity in values:
                    guid=identity[len(scope)+1:] if scope and isinstance(identity,str) and identity.startswith(scope+'/') else identity
                    if not isinstance(identity,str) or beautify.scoped(scope,guid)!=identity or guid not in nodes or identity in seen:
                        raise ValueError('Member outside immediate original scope or duplicate')
                    seen.add(identity);destinations[guid]=path
            def walk(values,parent=()):
                if len(parent)>=16:raise ValueError('Excessive group nesting')
                for group in values:
                    path=parent+(group['id'],)
                    groups[path]=group;register(group.get('members',[]),path);walk(group.get('groups',[]),path)
            try:
                register(selected_scope.get('members',[]),());walk(selected_scope.get('groups',[]))
            except (ValueError,KeyError,TypeError) as error:malformed=str(error)
            cycle=False
            if explicit and ordinary and malformed is None:
                try:beautify.reject_contraction_cycles(flow,destinations)
                except ValueError:cycle=True
            add('E6',module,scope,{'data_links':data_links,'necessary_supported_cut_count':None,
                'quotient_cycle':cycle,'malformed_candidate':malformed},
                'necessary_condition_failed' if cycle else 'context_required',
                'Prove typed data endpoints and quotient acyclicity; raw/unknown API is not a known cut count.')
            if malformed is None:
                for path in groups:
                    inside={guid for guid,destination in destinations.items() if destination[:len(path)]==path}
                    cuts={'input':set(),'output':set()};residuals=[]
                    for link in data_links:
                        edge=link['endpoints']
                        if not edge or (edge[0] in inside)==(edge[2] in inside):continue
                        side='output' if edge[0] in inside else 'input'
                        try:
                            if edge[0] not in nodes or edge[2] not in nodes or len(nodes)!=len(flow.findall('Nodes/Item')):
                                raise ValueError('missing/ambiguous own ordinary endpoint')
                            source_kind=local_endpoint(nodes[edge[0]],edge[1],'Output')
                            target_kind=local_endpoint(nodes[edge[2]],edge[3],'Input')
                            if source_kind!=target_kind:raise ValueError('incompatible kinds')
                            cuts[side].add((edge[0],edge[1]))
                        except ValueError as error:residuals.append({'link':link['id'],'reason':str(error)})
                    # Port exceptions apply to the screen CONTAINING the new
                    # group, not its symbolic destination or its own interior.
                    containing_scope=scope
                    if len(path)>1:
                        containing_scope=None
                        if plan.get('source_sha256')==source_sha256:
                            from quality import group_guid
                            containing_scope='/'.join(part for part in (scope,*(group_guid(plan,module,scope,path[:depth])
                                for depth in range(1,len(path)))) if part)
                    port_exceptions=[row for row in goal.get('exceptions',[]) if row.get('module')==module and row.get('metric')=='max_ports']
                    port_exception=any(row.get('scope')==containing_scope for row in port_exceptions) if containing_scope is not None else False
                    unknown_exception_scope=containing_scope is None and bool(port_exceptions)
                    cut_cap=port_cap if type(port_cap) is int else 4 if contract else None
                    if local and cut_cap is None:cut_cap=4
                    over_cap=cut_cap is not None and any(len(values)>cut_cap for values in cuts.values())
                    regional_over_cap=local and any(len(values)>4 for values in cuts.values())
                    violation=regional_over_cap or over_cap and (goal.get('require_port_limit') is True or not port_exception and not unknown_exception_scope)
                    add('E6',module,scope,{'group_destination':list(path),'known_lower_bounds':{side:len(values) for side,values in cuts.items()},
                        'endpoints':{side:sorted(values) for side,values in cuts.items()},'unknown_residuals':residuals,'per_side_cap':cut_cap,
                        'containing_scope':containing_scope,'max_ports_exception':port_exception,'exception_scope_unproven':unknown_exception_scope,
                        'unconditional_new_group_cap':4 if local else None,
                        'reason_code':'INDEPENDENT_REGIONS_NEW_GROUP_CAP_UNMET' if regional_over_cap else 'PORT_LOWER_BOUND_EXCEEDED' if violation else None},
                        'necessary_condition_failed' if violation else 'context_required' if residuals or unknown_exception_scope else 'retained_debt' if over_cap and port_exception else 'observational',
                        'Known lower bounds do not prove feasibility; preserve unresolved endpoint obligations.')
            add('E7',module,scope,{'terminal_activation':'unknown','control_links':sync},
                proof_hint='Preserve original terminal until completion and activation semantics have native proof.')
            add('E8',module,scope,{'file_name_observations':[{'raw_value':path,'users':users} for path,users in sorted(paths.items())],
                'binding_identity_observations':catalog,'control_links':sync,'independence_proven':False,
                'observer_documents':[name for name in sorted(data) if name.lower().endswith('.xml') and not name.endswith('/Unit.xml')]},
                proof_hint='Absence of data edges or shared literal paths is not an independence theorem.')
            if explicit and any(module==m and (scope==owner or scope.startswith(owner+'/')) for m,owner in protected):
                import retained_source_context
                editable=('retained_source_context' in contract and retained_source_context.editable_intent(contract,plan,_step_id,module,scope))
                add('E9',module,scope,{'retained_owner_scope':True,'native_feasibility_grants_managed_authority':False},
                    'context_required' if editable else 'necessary_condition_failed',
                    'Exact editable intent requires fresh managed actual-inverse guard; legacy retained owners remain frozen.')
    add('E10',None,None,{'attempt':attempt,'retry_registry':'existing managed attempt fingerprints only'},
        'not_evaluated' if attempt is None else 'observational',
        'An unchanged diagnosed attempt needs changed evidence, capability or authorized scope; do not retry by renaming a step.')
    return {'schema':'package-beautify-planning-feasibility-1','fingerprint':fingerprint,**identities,
            'authorizes_apply':False,'candidate_validated':False,
            'blocking':any(row['classification'] in ('necessary_condition_failed','operator_proof_required') for row in rows),'observations':rows}


def require_possible(report):
    unqualified=[row for row in report['observations'] if row['classification']=='operator_proof_required']
    if unqualified:
        raise ValueError('PLANNING_OPERATOR_PROOF_REQUIRED: '+json.dumps(unqualified,ensure_ascii=False))
    failures=[row for row in report['observations'] if row['classification']=='necessary_condition_failed']
    if failures:
        raise ValueError('PLANNING_NECESSARY_CONDITION_FAILED: '+json.dumps(failures,ensure_ascii=False))
