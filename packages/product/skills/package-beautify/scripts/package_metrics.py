"""Read-only inventory of actual roots and source-bound workload provenance.

Counts are local conventions, not empirically validated cognitive limits.
Atomic workload is counted once per source operation, never at every ancestor.
"""
import beautify
import dependencies


def balanced_partition(count, limit=4):
    if type(count) is not int or count < 0 or type(limit) is not int or limit < 1:
        raise ValueError('Nonnegative count and positive integer limit required')
    groups=(count+limit-1)//limit
    if not groups:return []
    size,remainder=divmod(count,groups)
    return [size]*(groups-remainder)+[size+1]*remainder


def interface_candidate(node):
    """One contract classifier: own models and native references, never atoms."""
    import modules
    component = node.find('Component'); engine = node.find('Component/Engine')
    component_type = component.get(beautify.XSI_TYPE, '') if component is not None else ''
    engine_type = engine.get(beautify.XSI_TYPE, '') if engine is not None else ''
    if (component_type == 'TBGReferenceNodeComponent' or engine_type == 'TBGReferenceNodeComponentEngine'
            or node.get('VendorGuid') == modules.REFERENCE_VENDOR): return 'reference'
    if (node.find('Component/Engine/ModelUnit') is not None or node.get('IsDerivedVendor') == 'true'
            or component_type in ('TBGExecNodeComponent', 'TBGLoopComponent', 'IBGModelComponent.DerivedSchemeType')
            or component is not None and component.get('ReferencedVendorGuid')): return 'model'
    return None


def interface_rows(metrics):
    return metrics['models'] + metrics['reference_infrastructure']


def category(node):
    if node.get('DisplayName')=='__Archive':return 'archive'
    if interface_candidate(node)=='reference':return 'reference'
    inner=node.find('Component/Engine/ModelUnit/WorkFlow')
    if inner is not None:
        ordinary=inner.findall('Nodes/Item')
        if ordinary and all(category(child)=='reference' for child in ordinary):return 'technical_adapter'
        return 'business_submodel'
    return 'ordinary_operation'


def control_observations(workflow, scope, element_limit, port_limit, owner_interface=None):
    """Observe the exact ordinary-grouping guard, without granting movement.

    Only Links SyncOut -> SyncIn participates in quality.validate's guard.
    Service endpoints remain evidence but do not count as ordinary elements.
    """
    import boundary
    ordinary={node.get('Guid') or node.get('__baseGuid'):node for node in workflow.findall('Nodes/Item')}
    services={node.get('Guid') or node.get('__baseGuid'):node for node in workflow.findall('ServiceNodes/Item')}
    def endpoint(guid, port):
        node=ordinary.get(guid)
        if node is None:node=services.get(guid)
        return {'node':guid,'port':port,'id':beautify.scoped(scope,guid),
                'label':(node.get('DisplayName') or node.get('Name') or guid) if node is not None else None,
                'ordinary':guid in ordinary}
    links=[];anchors=set()
    for link in workflow.findall('Links/Item'):
        edge=beautify.endpoints(link)
        if not edge or edge[1]!=boundary.GUID_SVC_SYNC_OUT or edge[3]!=boundary.GUID_SVC_SYNC_IN:continue
        links.append({'container':'Links','link_id':link.get('Guid'),
                      'source':endpoint(edge[0],edge[1]),'target':endpoint(edge[2],edge[3])})
        anchors.update(guid for guid in (edge[0],edge[2]) if guid in ordinary)
    owner=owner_interface or {}
    verified=bool(owner.get('effective_ports_verified'))
    return {'sync_links':links,
            'ordinary_sync_anchors':[{'id':beautify.scoped(scope,guid),
                                      'label':ordinary[guid].get('DisplayName') or ordinary[guid].get('Name') or guid}
                                     for guid in sorted(anchors)],
            'ordinary_grouping_lower_bound':len(anchors),'element_limit':element_limit,
            'exceeds_element_limit':len(anchors)>element_limit,
            'lower_bound_basis':'conditional on retaining these sync endpoints in this scope under ordinary grouping; not a minimum across all operators',
            'input_node_sync_links':[row for row in links if row['source']['node']==boundary.GUID_INPUT_NODE],
            'owner_interface':{'id':scope or None,'input':owner.get('effective_input') if verified else None,
                               'output':owner.get('effective_output') if verified else None,'verified':verified,
                               'declared_input':owner.get('declared_input'),'declared_output':owner.get('declared_output'),
                               'basis':owner.get('port_count_basis','no ordinary owner API available for this scope')},
            'port_limit':port_limit,'observational_only':True,'movement_permission':False,'native_execution_verified':False}


def inventory(roots, *, source_graph=None, locations=None, source_roots=None, element_limit=10, port_limit=4, depth_limit=5, quality_goal=None, api_evidence=None, source_data=None, actual_data=None):
    """Own Units only. External libraries are intentionally absent from roots."""
    import interface_api
    proved_api, api_failures = interface_api.entries(api_evidence, roots)
    import external_references
    external_by_id = {(row['module'],row['node']):row for row in api_evidence.resolution[2].get('opaque_external_references',[])} if api_evidence is not None else {}
    reference_facts = external_references.local_references(roots,list(external_by_id.values()))
    original_reference_facts = {}
    original_opaque = {}
    if source_roots is not None and source_data is not None and api_evidence is not None:
        source_references = external_references.discover('.', api_evidence.report()['delivery_context'], data=source_data)
        original_opaque = {(row['module'],row['node']):row for row in external_references.assess(source_roots,source_references)}
        original_reference_facts = external_references.local_references(source_roots,list(original_opaque.values()))
    structural_goal=quality_goal if quality_goal and quality_goal['kind']=='structure' else None
    if structural_goal:
        element_limit=structural_goal['max_elements'];port_limit=structural_goal['max_ports'];depth_limit=structural_goal['max_depth']
    limit_basis='quality_goal' if structural_goal else 'advisory_defaults'
    scope_limits={(row['module'],row['scope']):row for row in (structural_goal or {}).get('scope_limits',[])}
    origins={};opaque_origins=set();source_globals={}
    source_lookup={(module,beautify.scoped(scope,guid)):element for module,root in (source_roots or {}).items()
                   for scope,workflow in beautify.workflows(root).items() for guid,element in beautify.node_map(workflow).items()}
    if source_graph is not None:
        for row in source_graph['nodes']:
            if row['domain']!='package' or row['kind']!='workflow':continue
            if row.get('raw_inherited_unknown'):opaque_origins.add(row['case_id'])
            if row['operation_type']=='execute':opaque_origins.add(row['case_id'])
            attributes=row.get('attributes',{})
            global_id=attributes.get('GlobalNodeID') or (attributes.get('Guid') if not row['scope'] else None)
            if global_id:source_globals.setdefault(global_id,[]).append({'module':row['module'],'id':row['id'],'case_id':row['case_id']})
            target=locations.get(row['case_id']) if locations is not None else {'module':row['module'],'id':row['id']}
            if target is None:continue
            origins[target['module'],target['id']]=row
            if source_roots is not None:
                element=source_lookup.get((row['module'],row['id']))
                if element is not None and beautify.raw_inherited_context(element):opaque_origins.add(row['case_id'])
    import same_module_relocation
    closed_preserved=(same_module_relocation.preserved_calls(source_roots,roots,source_data,actual_data,origins)
                      if source_roots is not None and source_data is not None and actual_data is not None else {})
    def preserved_origin(key, seen=()):
        if key in seen or key not in origins: return False
        origin = origins[key];original_key = origin['module'],origin['id']
        if external_references.preserved(original_opaque.get(original_key),external_by_id.get(key)): return True
        if key in closed_preserved:return True
        before = original_reference_facts.get(original_key);after = reference_facts.get(key)
        if before is None or after is None or any(before[field]!=after[field] for field in ('local_payload_sha256','binding_sha256')):return False
        target_origin = origins.get(after['target_key'])
        if target_origin is None or (target_origin['module'],target_origin['id']) != before['target_key']:return False
        return preserved_origin(after['target_key'],(*seen,key))
    modules=[];screens=[];models=[];references=[];crossings=[];atomic=set();opaque=set();interfaces_by_id={}
    for module,root in sorted(roots.items()):
        root_nodes=root.findall('WorkFlow/Nodes/Item');counts={key:0 for key in ('ordinary_operation','business_submodel','reference','archive','technical_adapter')}
        for node in root_nodes:counts[category(node)]+=1
        module_atomic=set();module_opaque=set();new_nodes=0
        for unit,scope in dependencies.unit_scopes(root):
            if scope.startswith('$catalog:'):continue
            workflow=unit.find('WorkFlow');ordinary=workflow.findall('Nodes/Item')
            if source_graph is not None:
                new_nodes+=sum((module,beautify.scoped(scope,node.get('Guid') or node.get('__baseGuid'))) not in origins for node in workflow.findall('ServiceNodes/Item'))
            depth=len(scope.split('/')) if scope else 0
            local=scope_limits.get((module,scope));scope_budget=local['max_elements'] if local else element_limit
            screens.append({'module':module,'scope':scope,'ordinary_elements':len(ordinary),'depth':depth,
                            'overloaded':len(ordinary)>scope_budget,'depth_exceeded':depth>depth_limit,
                            'element_limit':scope_budget,'depth_limit':depth_limit,'limit_basis':'scope_limits' if local else limit_basis,
                            'limit_explanation':local['basis'] if local else None,
                            'raw_inherited_unknown':bool(beautify.raw_inherited_context(workflow) or any(beautify.raw_inherited_context(node) for node in ordinary))})
            for node in ordinary:
                identity=beautify.scoped(scope,node.get('Guid') or node.get('__baseGuid'));origin=origins.get((module,identity))
                component=node.find('Component')
                candidate=interface_candidate(node)
                raw=bool(beautify.raw_inherited_context(node)) or component is not None and (bool(component.get('ReferencedVendorGuid')) or component.get(beautify.XSI_TYPE)=='TBGExecNodeComponent') or origin is not None and origin['case_id'] in opaque_origins
                if raw:module_opaque.add(origin['case_id'] if origin else identity)
                kind=category(node)
                if source_graph is None:
                    if kind=='ordinary_operation' and not raw:module_atomic.add((module,identity))
                elif origin is None:new_nodes+=1
                elif origin['operation_type'] in ('operation','execute') and not raw:module_atomic.add(origin['case_id'])
                if candidate:
                    declared={direction.lower():len(node.findall(direction+'Ports/Item')) for direction in ('Input','Output')}
                    proof=proved_api.get((module,identity))
                    if proof is None and candidate=='model': proof=interface_api.materialized(node)
                    sides={side:proof[side] if proof else count for side,count in declared.items()}
                    wide={side:count for side,count in sides.items() if count>port_limit}
                    local_opaque = external_by_id.get((module,identity)) or reference_facts.get((module,identity))
                    original_proof = original_opaque.get((origin['module'],origin['id'])) if origin is not None else None
                    preserved_opaque = preserved_origin((module,identity))
                    local_ports = bool(local_opaque and local_opaque.get('local_ports_verified'))
                    row={'module':module,'id':identity,**sides,
                         'declared_input':declared['input'],'declared_output':declared['output'],
                         'effective_input':proof['input'] if proof else None,'effective_output':proof['output'] if proof else None,
                         'local_api_verified':bool(local_opaque and local_opaque['local_api_verified']),'local_ports_verified':local_ports,
                         'local_api':local_opaque['local_api'] if local_opaque else None,'schema_verified':False,
                         'closed_local_ports':closed_preserved.get((module,identity)),
                         'preserved_external_opaque':preserved_opaque,
                         'opaque_preservation_basis':('fresh immutable caller/binding/reference metadata + contracted actual identity routes; effective external API unknown'
                            if (module,identity) in closed_preserved else 'exact original local caller/API/binding/reference metadata + verified location lineage') if preserved_opaque else None,
                         'service_input':len(node.findall('ServiceInputPorts/Item')),'service_output':len(node.findall('ServiceOutputPorts/Item')),
                         'source_case_id':origin['case_id'] if origin else None,'provenance':'retained' if origin else 'new_infrastructure' if source_graph is not None else 'source',
                         'declared_wide_interface':max(declared.values())>port_limit,
                         'wide_interface':bool(wide) and (proof is not None or local_ports or (module,identity) in closed_preserved),'wide_status':('retained_wide' if origin else 'new_wide') if wide and proof else None,
                         'balanced_partition_candidates':{side:balanced_partition(count,port_limit) for side,count in wide.items()} if proof else {},
                         'raw_inherited_unknown':raw,'role':kind,'effective_ports_verified':proof is not None,
                         'port_count_basis':proof['basis'] if proof else 'declared XML delta/cache; effective API unverified',
                         'api_evidence':proof,'api_unverified_reason':None if proof else api_failures.get((module,identity),'complete current API evidence unavailable'),
                         'port_limit':port_limit,'limit_basis':limit_basis}
                    interfaces_by_id[module,identity]=row
                    if candidate=='model': models.append(row)
                    else:
                        engine=node.find('Component/Engine');source_identity=engine.get('GlobalNodeID') if engine is not None else None
                        references.append({**row,'source_identity':source_identity,
                                           'source_endpoints':source_globals.get(source_identity,[]),'infrastructure':True,
                                           'output_port_guids':[port.get('Guid') for port in node.findall('OutputPorts/Item')]})
            interfaces=[row for row in models+references if row['module']==module and row['id'].rpartition('/')[0]==scope]
            raw_max=max((max(len(node.findall('InputPorts/Item')),len(node.findall('OutputPorts/Item'))) for node in ordinary),default=0)
            screens[-1].update(max_ports=raw_max,max_ports_basis='legacy raw all ordinary-node XML ports',
                max_interface_ports=max((max(row['input'],row['output']) for row in interfaces),default=0) if all(row['effective_ports_verified'] for row in interfaces) else None,
                interface_ports_verified=all(row['effective_ports_verified'] for row in interfaces),
                interface_port_basis='models/references, each ordinary side separately; fresh complete current API required',
                interface_ids=[row['id'] for row in interfaces])
            screens[-1]['control_observations']=control_observations(workflow,scope,scope_budget,port_limit,interfaces_by_id.get((module,scope)))
            for link in workflow.findall('Links/Item'):
                edge=beautify.endpoints(link)
                if edge and scope=='':crossings.append({'module':module,'link':link.get('Guid'),'source_node':edge[0],'source_port':edge[1],'target_node':edge[2],'target_port':edge[3]})
        atomic.update(module_atomic);opaque.update(module_opaque)
        modules.append({'module':module,'root_total':len(root_nodes),'root_ordinary':counts['ordinary_operation'],
                        'root_submodels':counts['business_submodel']+counts['technical_adapter']+sum(category(node)=='archive' and node.find('Component/Engine/ModelUnit') is not None for node in root_nodes),
                        'root_business':counts['business_submodel']+counts['ordinary_operation'],'root_reference':counts['reference'],
                        'root_archive':counts['archive'],'root_technical':counts['technical_adapter']+counts['reference'],
                        'original_atomic_workload':len(module_atomic),'new_infrastructure':new_nodes,
                        'raw_inherited_unknown':bool(module_opaque),'opaque_source_objects':len(module_opaque),
                        'screen_count':sum(row['module']==module for row in screens)})
    return {'own_module_count':len(roots),'modules':modules,'screens':screens,'models':models,
            'limit_basis':limit_basis,'limits':{'max_elements':element_limit,'max_ports':port_limit,'max_depth':depth_limit},
            'original_atomic_workload':len(atomic),'opaque_source_objects':len(opaque),'raw_inherited_unknown':bool(opaque),
            'new_infrastructure':sum(row['new_infrastructure'] for row in modules),'reference_infrastructure':references,
            'root_source_endpoints':crossings,'overloaded_scopes':[row for row in screens if row['overloaded'] or row['depth_exceeded']],
            'wide_interfaces':[row for row in models+references if row['wide_interface']],
            'declared_wide_interfaces':[row for row in models+references if row['declared_wide_interface']],
            'count_basis':'all own Units; source atomic operations counted once, opaque inherited workload unknown; services separate',
            'partition_candidates_are_permission':False,'interface_api_evidence':api_evidence.report() if api_evidence is not None else None}


def module_table(metrics):
    lines=['| Модуль | ROOT всего | Бизнес | Подмодели | Ссылки | Archive | Технические | Исходные атомарные | Новая инфраструктура | Наследование unknown |',
           '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |']
    for row in metrics['modules']:
        lines.append('| '+' | '.join(str(row[key]) for key in ('module','root_total','root_business','root_submodels','root_reference','root_archive','root_technical','original_atomic_workload','new_infrastructure','raw_inherited_unknown'))+' |')
    return '\n'.join(lines)


def classify_reference_forwardings(metrics, proven_locations):
    """Only typed creation plus fresh managed stage/inverse/route replay grants this role."""
    proven = set(proven_locations)
    for row in metrics['models']:
        if (row['module'], row['id']) not in proven: continue
        if row['role'] == 'reference_output_forwarding': continue
        original_role = row['role']
        if original_role not in ('business_submodel', 'technical_adapter'): raise ValueError('REFERENCE_FORWARDING_METRIC_LOCATION_MISMATCH')
        row['role'] = 'reference_output_forwarding'; row['infrastructure'] = True
        if '/' not in row['id'] and original_role == 'business_submodel':
            module = next(item for item in metrics['modules'] if item['module'] == row['module'])
            module['root_business'] -= 1; module['root_technical'] += 1
    if proven != {(row['module'], row['id']) for row in metrics['models'] if row['role'] == 'reference_output_forwarding'}:
        raise ValueError('REFERENCE_FORWARDING_METRIC_COVERAGE')
    metrics['reference_forwarding_basis'] = 'fresh projection new_refs birth, exact stage/ledger/inverse and current full upstream replay'
    return metrics


def classify_consumer_carriers(metrics, proven_locations):
    """Reclassify only locations supplied by a source-bound actual proof.

    Width, API, workload and infrastructure counts remain physical facts. A
    lookalike empty model in a plain inventory does not receive this exemption.
    """
    proven = set(proven_locations)
    for row in metrics['models']:
        if (row['module'], row['id']) not in proven: continue
        if row['role'] == 'wired_consumer_carrier': continue
        if row['role'] != 'business_submodel': raise ValueError('CARRIER_METRIC_PROOF_LOCATION_MISMATCH')
        row['role'] = 'wired_consumer_carrier'; row['infrastructure'] = True
        if '/' not in row['id']:
            module = next(item for item in metrics['modules'] if item['module'] == row['module'])
            module['root_business'] -= 1; module['root_technical'] += 1
    if proven != {(row['module'], row['id']) for row in metrics['models'] if row.get('role') == 'wired_consumer_carrier'}:
        raise ValueError('CARRIER_METRIC_PROOF_COVERAGE')
    metrics['consumer_carrier_basis'] = 'source-bound actual identity-route proof; physical wide interfaces retained'
    return metrics


def classify_scope_input_carriers(metrics, proven_locations, *, kind="scope"):
    """Distinct fresh input infrastructure; no source-port alternative."""
    if kind not in ('scope', 'direct'): raise ValueError('INPUT_METRIC_PROOF_KIND_REQUIRED')
    role=kind+'_input_carrier'
    proven=set(proven_locations)
    for row in metrics['models']:
        if (row['module'],row['id']) not in proven: continue
        if row['role']==role: continue
        if row['role']!='business_submodel': raise ValueError('SCOPE_INPUT_METRIC_PROOF_LOCATION_MISMATCH')
        row['role']=role; row['infrastructure']=True
        if '/' not in row['id']:
            module=next(item for item in metrics['modules'] if item['module']==row['module'])
            module['root_business']-=1; module['root_technical']+=1
    if proven!={(row['module'],row['id']) for row in metrics['models'] if row.get('role')==role}:
        raise ValueError('SCOPE_INPUT_METRIC_PROOF_COVERAGE')
    metrics[kind+'_input_carrier_basis']='fresh stage/ledger/current native identity proof; exact '+('original input API retained' if kind=='scope' else 'original producer output retained')
    return metrics
