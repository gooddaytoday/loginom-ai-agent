"""Exact, agent-consumed topology. No drawing and no package mutation."""
from collections import defaultdict
import copy

import beautify
import boundary
import dependencies


def hierarchy(domains, objects, facts):
    from decisions import case_id, digest
    nodes = []; edges = []; barriers = []; port_lookup = defaultdict(list)
    lookup = {(row['domain'], row['module'], row['kind'], row['id']): row for row in objects}
    for domain, roots, _ in domains:
        for module, root in roots.items():
            for unit, scope in dependencies.unit_scopes(root):
                workflow = unit.find('WorkFlow')
                for guid, node in beautify.node_map(workflow).items():
                    row = lookup[domain, module, 'workflow', beautify.scoped(scope, guid)]
                    component = node.find('Component'); engine = node.find('Component/Engine')
                    engine_type = engine.get(beautify.XSI_TYPE, '') if engine is not None else ''
                    operation = ('reference' if engine_type == 'TBGReferenceNodeComponentEngine' else
                                 'execute' if component is not None and component.get(beautify.XSI_TYPE) == 'TBGExecNodeComponent' else
                                 'definition' if node.find('Component/Engine/ModelUnit') is not None else
                                 'service' if node.getparent().tag != 'Nodes' else 'operation')
                    ports = []
                    for direction in ('Input', 'Output', 'ServiceInput', 'ServiceOutput'):
                        for port in node.findall(direction + 'Ports/Item'):
                            info = beautify.port_info(node, port.get('Guid'), direction)
                            ports.append({'id': 'port-' + digest([row['case_id'], direction, port.get('Guid')])[:24],
                                          'guid': port.get('Guid'), 'direction': direction, 'kind': info['kind'] if info else None,
                                          'xml_path': port.getroottree().getpath(port), 'attributes': dict(port.attrib)})
                    for port in ports: port_lookup[row['case_id'], port['direction'], port['guid']].append(port)
                    nodes.append({**copy.deepcopy(row), 'operation_type': operation, 'ports': ports,
                                  'engine_type': engine_type, 'container': node.getparent().tag, 'attributes': dict(node.attrib), 'xml_path': node.getroottree().getpath(node),
                                  'parent_case_id': case_id(domain, module, scope, 'workflow') if scope and not scope.startswith('$catalog:') else None})
                for container in beautify.LINK_CONTAINERS:
                    for link in workflow.findall(container + '/Item'):
                        xml_path = link.getroottree().getpath(link)
                        identity = 'edge-' + digest([domain, module, scope, container, link.get('Guid'), xml_path])[:24]
                        ends = []
                        for tag, direction in (('SourcePort', 'Output'), ('TargetPort', 'Input')):
                            endpoint = link.find(tag)
                            guid = endpoint.get('NodeGuid') if endpoint is not None else None
                            port_guid = endpoint.get('PortGuid') if endpoint is not None else None
                            case = lookup.get((domain, module, 'workflow', beautify.scoped(scope, guid))) if guid else None
                            matches = port_lookup.get((case['case_id'], 'Service' + direction if container == 'ServiceLinks' else direction, port_guid), []) if case else []
                            resolution = 'resolved' if case and len(matches) == 1 else 'unresolved' if not case or not matches else 'ambiguous'
                            ends.append({'case_id': case['case_id'] if case else None, 'node_guid': guid, 'port_guid': port_guid,
                                         'port_id': matches[0]['id'] if len(matches) == 1 else None, 'resolution': resolution,
                                         'port_kind': matches[0]['kind'] if len(matches) == 1 else None,
                                         'attributes': dict(endpoint.attrib) if endpoint is not None else {},
                                         'xml_path': endpoint.getroottree().getpath(endpoint) if endpoint is not None else None})
                        evidence = [fact['evidence_id'] for fact in facts if fact.get('physical_edge_id') == identity]
                        edge = {'id': identity, 'domain': domain, 'module': module, 'scope': scope, 'container': container,
                                'link_guid': link.get('Guid'), 'xml_path': xml_path, 'attributes': dict(link.attrib),
                                'source': ends[0], 'target': ends[1], 'evidence_ids': evidence,
                                'evidence_chain': [identity], 'kind': 'control' if container == 'ServiceLinks' else 'variable' if ends[0]['port_kind'] == ends[1]['port_kind'] == 'V' else 'data' if ends[0]['port_kind'] == ends[1]['port_kind'] and ends[0]['port_kind'] in ('T','Tree') else 'unknown'}
                        edges.append(edge)
                        if any(end['resolution'] != 'resolved' for end in ends) or edge['kind'] == 'unknown':
                            barriers.append({'edge_id': identity, 'reason': 'unresolved_ambiguous_endpoint_or_unknown_port_semantics', 'endpoints': ends})
    represented = {row['case_id'] for row in nodes}
    nodes.extend({**copy.deepcopy(row), 'operation_type': row['kind'], 'container': row['kind'], 'ports': [], 'xml_path': row.get('xml_path'), 'parent_case_id': None}
                 for row in objects if row['case_id'] not in represented)
    # Observations are distinct from physical data transfer and cannot authorize contraction.
    for fact in facts:
        if fact.get('physical_edge_id'): continue
        for target in fact['targets'] or [None]:
            edges.append({'id': 'observation-' + digest([fact['evidence_id'], target])[:24], 'domain': fact['domain'],
                          'module': None, 'scope': None, 'container': 'observations', 'kind': fact['type'],
                          'source': {'case_id': target, 'port_id': None, 'resolution': fact['status']},
                          'target': {'case_id': fact['consumer'], 'port_id': None, 'resolution': fact['status']},
                          'evidence_ids': [fact['evidence_id']], 'evidence_chain': [fact['evidence_id']],
                          'xml_path': fact.get('xml_path'), 'subtype': fact['subtype']})
        if fact['status'] != 'resolved': barriers.append({'evidence_id': fact['evidence_id'], 'reason': fact['subtype'], 'case_id': fact['consumer'], 'case_ids': [key for key in [fact['consumer'],*fact['targets']] if key]})
    return {'nodes': sorted(nodes, key=lambda row: row['case_id']), 'edges': edges, 'barriers': barriers,
            'operation_identity_preserved': True, 'exact_physical_links': True}


def boundary_ports(node):
    """Prove native port correspondence independently of movement eligibility."""
    engine = node.find('Component/Engine'); unit = node.find('Component/Engine/ModelUnit')
    if engine is None or dict(engine.attrib) != {beautify.XSI_TYPE: 'TBGModelGenericComponentEngine'} or unit is None or unit.attrib:
        raise ValueError('execution_or_unknown_boundary_context')
    workflow = unit.find('WorkFlow')
    values = []; transitions = []
    for direction, service_guid, other_direction in (('Input', boundary.GUID_INPUT_NODE, 'Output'), ('Output', boundary.GUID_OUTPUT_NODE, 'Input')):
        service = beautify.find_guid(workflow, 'ServiceNodes', service_guid)
        if service is None: raise ValueError('native_boundary_service_missing')
        outer_ports = node.findall(direction + 'Ports/Item')
        guids = [port.get('Guid') for port in outer_ports]
        if None in guids or len(set(guids)) != len(guids) or guids != [port.get('Guid') for port in service.findall(other_direction + 'Ports/Item')]:
            raise ValueError('ambiguous_boundary_port_correspondence')
        ports = []
        for port in outer_ports:
            tuned = node if direction == 'Input' else service
            info = beautify.port_info(tuned, port.get('Guid'), 'Input')
            if info is None or info['kind'] != 'T': raise ValueError('non_table_or_unknown_boundary')
            columns = info['socket'].findall('DataSource/ColumnDefs/Item') if info['socket'] is not None else []
            boundary.validate_table_transport(columns)
            ports.append((port.get('Guid'), info['name'], 'T', columns))
            transitions.append((direction, service_guid, port.get('Guid')))
        expected = boundary.build_input_node(ports, 'analytic') if direction == 'Input' else boundary.build_output_node(ports, 'analytic')
        expected.attrib.pop('GlobalNodeID', None)
        actual = copy.deepcopy(service); actual.attrib.pop('GlobalNodeID', None)
        boundary.adapt_native_service_template(expected, actual)
        if beautify.normalized(result_contract(expected)) != beautify.normalized(result_contract(actual)): raise ValueError('boundary_service_mapping_or_context')
        values.append(ports)
    expected = boundary.build_submodel_item(node.get('Guid'), node.get('GlobalNodeID'), node.get('DisplayName'), *values,
                                           *[beautify.etree.Element(tag) for tag in ('Nodes', 'Links', 'ServiceNodes', 'ServiceLinks', 'Annotations')])
    # Public identity and observers do not change proven data port correspondence.
    actual = copy.deepcopy(node)
    for item in (actual, expected):
        for attr in ('Visibility', 'AccessModifier', 'Name', 'PublishedName'): item.attrib.pop(attr, None)
    if beautify.normalized(result_contract(expected), False, True) != beautify.normalized(result_contract(actual), False, True): raise ValueError('context_or_unknown_boundary_envelope')
    return transitions


def flow(source, original, domains, *, transitions_only=False):
    from decisions import digest
    definitions = [node for node in original['nodes'] if node['operation_type'] == 'definition']
    if not definitions:
        return {'equivalent_to': 'hierarchy', 'boundary_transitions': [], 'semantic_boundary_steps':[], 'barriers': copy.deepcopy(original['barriers']), 'operation_identity_preserved': True}
    result = copy.deepcopy(original); result['boundary_transitions'] = [];result['semantic_boundary_steps']=[]
    semantic_edges=[]
    lookup = {(row['domain'], row['module'], row['id']): row for row in original['nodes']}
    physical = [edge for edge in original['edges'] if edge['container'] == 'Links']
    transitions = {}; boundary_sources = set()
    elements = {(domain, module, beautify.scoped(scope, guid)): element for domain, roots, _ in domains
                for module, root in roots.items() for unit, scope in dependencies.unit_scopes(root)
                for guid, element in beautify.node_map(unit.find('WorkFlow')).items()}
    identities = reference_identities(elements); reference_cache = {}
    for domain, roots, _ in domains:
        for module, root in roots.items():
            for unit, scope in dependencies.unit_scopes(root):
                for guid, element in beautify.node_map(unit.find('WorkFlow')).items():
                    if element.find('Component/Engine/ModelUnit') is None: continue
                    node = lookup[domain, module, beautify.scoped(scope, guid)]
                    configured={}
                    try: ports = boundary_ports(element)
                    except ValueError as error:
                        try:ports,configured=configured_input_boundary(element)
                        except ValueError:
                            result['barriers'].append({'case_id': node['case_id'], 'reason': str(error), 'boundary': 'context_mapping_or_unknown'}); continue
                    for direction, service_guid, port_guid in ports:
                        import transport
                        wf = unit.find('WorkFlow') if direction == 'Input' else element.find('Component/Engine/ModelUnit/WorkFlow')
                        target_guid = guid if direction == 'Input' else service_guid
                        tuned = element if direction == 'Input' else beautify.find_guid(wf, 'ServiceNodes', service_guid)
                        expected_columns = beautify.find_guid(tuned, 'Component/InputSockets', port_guid).findall('Socket/DataSource/ColumnDefs/Item')
                        incoming = [link for link in wf.findall('Links/Item') if beautify.endpoints(link) and beautify.endpoints(link)[2:] == (target_guid, port_guid)]
                        try:
                            for link in incoming:
                                endpoint = beautify.endpoints(link)
                                producer = beautify.node_map(wf).get(endpoint[0])
                                if producer is None: raise ValueError('unresolved_boundary_producer')
                                if endpoint[0] == boundary.GUID_INPUT_NODE:
                                    owner = element if direction == 'Output' else unit.getparent().getparent().getparent() if unit.getparent() is not None else None
                                    input_socket = beautify.find_guid(owner, 'Component/InputSockets', endpoint[1]) if owner is not None else None
                                    if input_socket is None: raise ValueError('unknown_input_service_schema')
                                    actual_columns = boundary.validate_table_transport(input_socket.findall('Socket/DataSource/ColumnDefs/Item'))
                                else: actual_columns = result_table_schema(producer, endpoint[1], elements, identities, reference_cache)
                                if (direction,port_guid) in configured:
                                    actual_by_name={column.get('Name'):column for column in actual_columns}
                                    for column in configured[direction,port_guid].findall('ColumnDefs/Item'):
                                        source_column=actual_by_name.get(column.get('InputColumnInfoName'))
                                        if source_column is None or source_column.get('DataType')!=column.get('DataType'):raise ValueError('unproved_native_mapping_source')
                                elif [beautify.normalized(column) for column in actual_columns] != [beautify.normalized(column) for column in expected_columns]:
                                    raise ValueError('subset_reorder_or_transform_boundary')
                        except ValueError as error:
                            result['barriers'].append({'case_id': node['case_id'], 'direction': direction, 'port_guid': port_guid, 'reason': str(error)}); continue
                        inner = lookup[domain, module, beautify.scoped(node['id'], service_guid)]
                        outer_port = next(port for port in node['ports'] if port['guid'] == port_guid and port['direction'] == direction)
                        inner_port = next(port for port in inner['ports'] if port['guid'] == port_guid and port['direction'] == ('Output' if direction == 'Input' else 'Input'))
                        a, b = ((node, outer_port), (inner, inner_port)) if direction == 'Input' else ((inner, inner_port), (node, outer_port))
                        if (direction,port_guid) in configured:
                            if not incoming:
                                result['barriers'].append({'case_id':node['case_id'],'direction':direction,'port_guid':port_guid,'reason':'unproved_native_mapping_source'});continue
                            config=configured[direction,port_guid];identity='semantic-step-'+digest([node['case_id'],direction,port_guid])[:24]
                            xml=beautify.etree.tostring(config,encoding='unicode')
                            step={'id':identity,'case_id':identity,'source_identity':{'domain':domain,'module':module,'id':node['id'],'case_id':node['case_id'],'port_guid':port_guid},
                                  'direction':direction,'identity':False,'movement_permission':False,'archive_permission':False,
                                  'configuration_xml':xml,'configuration_sha256':digest(xml),'xml_path':config.getroottree().getpath(config),
                                  'basis':'explicit native fixed rename with each configured source field and type proved; no field-level computational dependencies inferred'}
                            result['semantic_boundary_steps'].append(step)
                            virtual_ports=[{'id':identity+'-'+side,'guid':port_guid,'direction':side,'kind':'T','attributes':{},'xml_path':step['xml_path']} for side in ('Input','Output')]
                            result['nodes'].append({**copy.deepcopy(node),'case_id':identity,'id':node['id']+'/$mapping/'+port_guid,'operation_type':'semantic_boundary_step','parent_case_id':node['case_id'],'ports':virtual_ports, 'boundary_configuration':step,'virtual':True})
                            for suffix,source_end,target_end in [('in',(a[0]['case_id'],a[1]['id']),(identity,virtual_ports[0]['id'])),('out',(identity,virtual_ports[1]['id']),(b[0]['case_id'],b[1]['id']))]:
                                semantic_edges.append({'id':identity+'-'+suffix,'domain':domain,'module':module,'scope':scope,'container':'semantic_boundaries','kind':'semantic_boundary_step',
                                                       'source':{'case_id':source_end[0],'port_id':source_end[1],'resolution':'resolved'},
                                                       'target':{'case_id':target_end[0],'port_id':target_end[1],'resolution':'resolved'},'evidence_ids':[], 'evidence_chain':[identity], 'semantic_step_id':identity})
                            result['barriers'].append({'case_id':node['case_id'],'direction':direction,'port_guid':port_guid,'reason':'semantic_mapping_step_not_identity','boundary':'context_mapping_or_unknown'})
                            continue
                        identity = 'transition-' + digest([a[1]['id'], b[1]['id']])[:24]
                        transitions[a[1]['id']] = (b[1]['id'], identity); boundary_sources.add(b[1]['id'])
                        result['boundary_transitions'].append({'id': identity, 'case_id': node['case_id'], 'direction': direction,
                                                              'from_port_id': a[1]['id'], 'to_port_id': b[1]['id'],
                                                              'basis': 'exact native identity-T socket/service contract',
                                                              'xml_paths': [a[1]['xml_path'], b[1]['xml_path']],
                                                              'context_refs': sorted(set(node['evidence_ids'] + inner['evidence_ids'])), 'physical_removal_eligible': 'not_assessed'})
    if transitions_only:return result
    by_source = defaultdict(list)
    for edge in physical: by_source[edge['source']['port_id']].append(edge)
    result['edges'] = [edge for edge in original['edges'] if edge['container'] != 'Links']
    composition_steps = 0; result['complete'] = True
    for edge in physical:
        if composition_steps > 50000: break
        if edge['source']['port_id'] in boundary_sources: continue
        pending = [(edge, [edge['id']], set())]
        while pending:
            composition_steps += 1
            if composition_steps > 50000:
                result['complete'] = False
                result['barriers'].append({'edge_id': edge['id'], 'reason': 'flow_composition_limit', 'step_limit': 50000})
                break
            current, chain, visited = pending.pop()
            port = current['target']['port_id']
            if port in transitions and port not in visited:
                target_port, transition_id = transitions[port]
                following = by_source[target_port]
                if following:
                    capacity = max(0, 50000 - composition_steps - len(pending))
                    if len(following) > capacity:
                        result['complete'] = False
                        result['barriers'].append({'edge_id': edge['id'], 'reason': 'flow_pending_limit', 'step_limit': 50000})
                    pending.extend((next_edge, chain + [transition_id, next_edge['id']], visited | {port}) for next_edge in following[:capacity])
                    continue
                result['barriers'].append({'edge_id': edge['id'], 'reason': 'unused_boundary_port', 'transition_id': transition_id})
            if port in visited: result['barriers'].append({'edge_id': edge['id'], 'reason': 'boundary_cycle', 'port_id': port})
            projected = copy.deepcopy(edge); projected['target'] = copy.deepcopy(current['target']); projected['evidence_chain'] = chain
            if len(chain) > 1:
                projected['id'] = 'flow-edge-' + digest(chain)[:24]
                projected['evidence_ids'] = sorted({value for original_edge in physical if original_edge['id'] in chain for value in original_edge['evidence_ids']})
            result['edges'].append(projected)
    covered = {identity for edge in result['edges'] for identity in edge['evidence_chain']}
    unvisited = [edge for edge in physical if edge['id'] not in covered]
    if unvisited:
        # A boundary-only cycle has no ordinary producer from which to seed a
        # composed path. Preserve its exact physical evidence rather than erase it.
        result['complete'] = False
        result['edges'].extend({**copy.deepcopy(edge), 'uncontracted_reason': 'no_proved_origin_or_closed_boundary_cycle'} for edge in unvisited)
        result['barriers'].extend({'edge_id': edge['id'], 'reason': 'no_proved_origin_or_closed_boundary_cycle'} for edge in unvisited)
    result['physical_edges_total'] = len(physical)
    result['physical_edges_covered'] = len({identity for edge in result['edges'] for identity in edge['evidence_chain']} & {edge['id'] for edge in physical})
    result['composition_steps'] = composition_steps
    result['edges'].extend(semantic_edges)
    result['projection_basis'] = 'Proved native identity transitions and explicit nonidentity semantic steps; operations and configuration remain distinct.'
    return result


def configured_input_boundary(node):
    """A deliberately narrow analytic proof, never an XML transformation.

    A nonempty cache or absent SyncThroughColumns cannot prove a projection.
    Only explicit fixed field renames with no extension/default/context qualify.
    The remaining complete native envelope must pass the existing identity proof.
    """
    cloned=copy.deepcopy(node);configured={}
    for socket in node.findall('Component/InputSockets/Item'):
        ds=socket.find('Socket/DataSource')
        if ds is None or ds.get('SyncThroughColumns')!='false':continue
        columns=ds.findall('ColumnDefs/Item')
        if not columns or not any(column.get('InputColumnInfoName') and column.get('InputColumnInfoName')!=column.get('Name') for column in columns):continue
        if dict(ds.attrib)!={'SyncThroughColumns':'false'} or len(ds)!=1 or ds[0].tag!='ColumnDefs' or ds[0].attrib or (ds.text or '').strip():raise ValueError('unknown_native_mapping_context')
        names=set()
        for column in columns:
            if set(column.attrib)-boundary.TABLE_COLUMN_ATTRIBUTES or len(column) or not column.get('Name') or not column.get('DataType') or not column.get('InputColumnInfoName') or column.get('Name') in names or (column.text or '').strip():raise ValueError('unknown_native_mapping_column')
            names.add(column.get('Name'))
        guid=socket.get('Guid');configured['Input',guid]=ds
        receiver=beautify.find_guid(cloned,'Component/InputSockets',guid).find('Socket/DataSource')
        receiver.set('SyncThroughColumns','true')
        for column in receiver.findall('ColumnDefs/Item'):column.set('InputColumnInfoName',column.get('Name'))
    if not configured:raise ValueError('native_mapping_unproved')
    return boundary_ports(cloned),configured


def _modelview_constraints(domains):
    from decisions import case_id
    from structure_relocations import modelview_inputs

    rows = []
    for domain, roots, _ in domains:
        if domain != 'package':
            continue
        for module, root in sorted(roots.items()):
            for unit, scope in dependencies.unit_scopes(root):
                views = unit.find('ModelViews')
                if views is None or not (views.findall('Nodes/Item') or views.findall('Links/Item')):
                    continue
                try:
                    workflow = unit.find('WorkFlow')
                    if workflow is None:
                        raise ValueError('ModelViews workflow is unavailable')
                    inputs = modelview_inputs(workflow)
                except ValueError as error:
                    rows.append({'module': module, 'scope': scope, 'unresolved': str(error), 'views': []})
                    continue
                groups = [{'view': viewer.get('Guid'), 'inputs': [
                    {'producer': case_id(domain, module, beautify.scoped(scope, edge[0]), 'workflow'),
                     'producer_port': edge[1], 'view_port': edge[3], 'link': link.get('Guid')}
                    for link, edge in routes]} for viewer, routes in inputs if len({edge[0] for _, edge in routes}) > 1]
                if groups:
                    rows.append({'module': module, 'scope': scope, 'unresolved': None, 'views': groups})
    return rows


def build(source, domains, objects, facts):
    original = hierarchy(domains, objects, facts)
    original['modelview_constraints'] = _modelview_constraints(domains)
    return {'schema': 'package-beautify-agent-graph-1', 'hierarchy': original, 'flow': flow(source, original, domains),
            'planned': {'state': 'unbound', 'basis': 'Requires one validated next-stage technical plan; human target is separate.'}}


def _modelview_closure(graph, nodes, module, scope, members):
    if 'modelview_constraints' not in graph:
        return {'status': 'unavailable', 'additional_members': []}
    constraints = next((row for row in graph['modelview_constraints']
                        if (row['module'], row['scope']) == (module, scope)), None)
    if constraints and constraints['unresolved']:
        return {'status': 'requires_context', 'additional_members': [], 'reason': constraints['unresolved']}
    groups = [{route['producer'] for route in view['inputs']} for view in (constraints['views'] if constraints else [])]
    closure = set(members)
    pending = groups
    while pending:
        touched = [group for group in pending if group & closure]
        if not touched:
            break
        closure.update(set().union(*touched))
        pending = [group for group in pending if not group <= closure]
    additional = sorted(closure - members)
    if any(key not in nodes or nodes[key]['container'] != 'Nodes' for key in additional):
        return {'status': 'requires_context', 'additional_members': [], 'reason': 'ModelViews include a scope anchor'}
    return {'status': 'expand_members' if additional else 'closed', 'additional_members': additional}


def _crossing(edges, members):
    return [edge for edge in edges if (edge['source']['case_id'] in members) != (edge['target']['case_id'] in members)]


def _cut_binding(analysis, module, scope, members, crossing):
    from decisions import digest
    return digest({'source_sha256': analysis['source_sha256'], 'analysis_sha256': analysis['analysis_sha256'],
                   'module': module, 'scope': scope, 'members': sorted(members),
                   'crossing_edges': sorted(edge['id'] for edge in crossing)})


def require_direct_group_plan(raw):
    # These options preserve the original workflow up to ordinary grouping.
    # Any prestage or unknown plan option requires a fresh graph for its result.
    direct_keys = {'operation', 'version', 'source_sha256', 'activation_policy', 'modules', 'element_budget',
                   'delivery_context', 'structure_goal', 'terminal_interface_policy', 'dependency_access_adjustments',
                   'catalog_relocations', 'hierarchy_relocations', 'source_restructures', 'same_module_relocations',
                   'retained_table_references'}
    if not isinstance(raw, dict) or raw.get('operation') != 'structure' or set(raw) - direct_keys:
        raise ValueError('GRAPH_CUT_REQUIRES_DIRECT_STRUCTURE')


def validate_cut_bindings(analysis, raw, bindings):
    """Match the display-time cut to a group in an independently rebuilt plan."""
    require_direct_group_plan(raw)
    if not isinstance(bindings, list) or not bindings:
        raise ValueError('GRAPH_CUT_BINDINGS_REQUIRED')
    graph = analysis['graph']['hierarchy']
    planned = {(module['id'], scope['id']): scope['groups'] for module in raw['modules'] for scope in module['scopes']}
    case_ids = {(row['module'], row['scope'], row['id']): row['case_id'] for row in graph['nodes']
                if row['domain'] == 'package' and row['container'] == 'Nodes'}
    seen = set()
    for binding in bindings:
        beautify.exact_keys(binding, ['module', 'scope', 'group', 'sha256'], ['module', 'scope', 'group', 'sha256'])
        module, scope, path = binding['module'], binding['scope'], binding['group']
        if (not isinstance(module, str) or not isinstance(scope, str) or not isinstance(path, list) or not path
                or not all(isinstance(part, str) and part for part in path)):
            raise ValueError('INVALID_GRAPH_CUT_IDENTITY')
        key = (module, scope, tuple(path))
        if key in seen:
            raise ValueError('DUPLICATE_GRAPH_CUT')
        seen.add(key)
        groups = planned.get((module, scope), [])
        for part in path:
            group = next((row for row in groups if row['id'] == part), None)
            if group is None:
                raise ValueError('UNKNOWN_GRAPH_CUT_GROUP')
            groups = group.get('groups', [])
        pending = [group]
        selected = set()
        while pending:
            current = pending.pop()
            for identity in current['members']:
                case = case_ids.get((module, scope, identity))
                if case is None:
                    raise ValueError('GRAPH_CUT_REQUIRES_DIRECT_STRUCTURE')
                selected.add(case)
            pending.extend(current.get('groups', []))
        if not selected or binding['sha256'] != _cut_binding(analysis, module, scope, selected, _crossing(graph['edges'], selected)):
            raise ValueError('GRAPH_CUT_MISMATCH')
    return copy.deepcopy(bindings)


def physical_cut_summary(nodes, members, crossing):
    """Describe a proposed group of ordinary nodes at one original level."""
    origin = next(iter(members))
    module, scope = nodes[origin]['module'], nodes[origin]['scope']
    if any((nodes[case]['domain'], nodes[case]['module'], nodes[case]['scope'], nodes[case]['container'])
           != ('package', module, scope, 'Nodes') for case in members) or scope.startswith('$catalog:'):
        return None
    ports = {'input': defaultdict(set), 'output': defaultdict(set)}
    unresolved = control = observations = 0
    for edge in crossing:
        source, target = edge['source'], edge['target']
        kind = source.get('port_kind')
        if edge['container'] == 'observations':
            observations += 1
        elif edge['container'] == 'ServiceLinks' or (
                source.get('port_guid'), target.get('port_guid')) == (boundary.GUID_SVC_SYNC_OUT, boundary.GUID_SVC_SYNC_IN):
            control += 1
        elif kind in ('T', 'V', 'Tree') and kind == target.get('port_kind') and all(
                endpoint['resolution'] == 'resolved' and endpoint.get('port_guid') and endpoint.get('port_id')
                for endpoint in (source, target)):
            side = 'output' if source['case_id'] in members else 'input'
            ports[side][kind].add(source['port_id'])
        else:
            unresolved += 1
    return {
        'module': module, 'scope': scope,
        'known_producer_ports': {side: sum(map(len, kinds.values())) for side, kinds in ports.items()},
        'known_by_kind': {side: {kind: len(ids) for kind, ids in sorted(kinds.items())} for side, kinds in ports.items()},
        'unresolved_data_links': unresolved, 'control_links': control, 'observer_edges': observations,
        'movement_validated': False,
    }


def query(analysis, projection='hierarchy', query='overview', *, case=None, hops=8, members=None, prediction=None,
          module=None, scope=None, domain='package', offset=0, limit=100):
    from decisions import digest
    if projection not in ('hierarchy', 'flow', 'planned') or query not in ('overview', 'upstream', 'downstream', 'consumers', 'shared-sources', 'cut', 'coverage'):
        raise ValueError('Unknown graph projection/query')
    if type(hops) is not int or not 0 <= hops <= 32: raise ValueError('hops must be 0..32')
    if projection == 'planned':
        validate_prediction(analysis, prediction)
        graph = prediction['graph']; projection_hash = prediction['prediction_sha256']
    else:
        graph = analysis['graph'][projection]
        if graph.get('equivalent_to'): graph = analysis['graph'][graph['equivalent_to']]
        projection_hash = digest(graph)
    nodes = {row['case_id']: row for row in graph['nodes']}
    if case is not None and case not in nodes: raise ValueError('Unknown graph case')
    selected = set(members or ([case] if case else []))
    if selected - set(nodes): raise ValueError('Unknown graph member')
    edges = graph['edges']; adjacency = defaultdict(set); reverse = defaultdict(set)
    traversable = []; result_consumers = defaultdict(set)
    for edge in edges:
        a = edge['source']['case_id']; b = edge['target']['case_id']
        if a in nodes and b in nodes and edge['source']['resolution'] == edge['target']['resolution'] == 'resolved':
            adjacency[a].add(b); reverse[b].add(a); traversable.append(edge)
            if edge['kind'] == 'data' or edge['kind'] == 'reference' and edge.get('subtype') == 'node_reference': result_consumers[a].add(b)
    container_paths = set()
    if projection == 'flow' and query in ('upstream', 'downstream', 'consumers'):
        original_edges = {edge['id']:edge for edge in analysis['graph']['hierarchy']['edges']}
        for key in selected:
            if nodes[key]['operation_type'] != 'definition': continue
            direction = 'target' if query == 'upstream' else 'source'
            for edge in traversable:
                if not any(original_edges[identity][direction]['case_id'] == key for identity in edge['evidence_chain'] if identity in original_edges): continue
                # Select only the corresponding outward output / inward input
                # paths. This never connects arbitrary inputs to outputs.
                if query == 'upstream': reverse[key].add(edge['source']['case_id'])
                else: adjacency[key].add(edge['target']['case_id'])
                container_paths.add(edge['id'])
    def matches(row):
        return (domain is None or row.get('domain') == domain) and (module is None or row.get('module') == module) and (scope is None or row.get('scope') == scope)
    reached = set(); frontier = set(); depth = 0; exhausted = False; traversal_limit = 2048
    cut_summary = None
    if query in ('upstream', 'downstream', 'consumers'):
        if not selected: raise ValueError('Graph traversal requires --case or --members')
        reached = set(selected); frontier = set(selected); links = reverse if query == 'upstream' else adjacency
        allowed_hops = 1 if query == 'consumers' else hops
        for depth in range(allowed_hops):
            following = {target for origin in frontier for target in links[origin]} - reached
            capacity = traversal_limit - len(reached)
            if len(following) > capacity:
                reached.update(sorted(following)[:capacity]); frontier = following; exhausted = True; break
            reached.update(following); frontier = following
            if not frontier: break
        pending = {target for origin in frontier for target in links[origin]} - reached
        exhausted = exhausted or bool(pending)
        rows = [nodes[key] for key in sorted(reached - selected) if matches(nodes[key])]
    elif query == 'cut':
        if not selected: raise ValueError('Graph cut requires --case or --members')
        reached = selected
        rows = _crossing(edges, selected)
        if projection == 'hierarchy':
            cut_summary = physical_cut_summary(nodes, selected, rows)
            if cut_summary is not None:
                owner, containing_scope = cut_summary['module'], cut_summary['scope']
                cut_summary['binding_sha256'] = _cut_binding(analysis, owner, containing_scope, selected, rows)
                cut_summary['modelview_closure'] = _modelview_closure(graph, nodes, owner, containing_scope, selected)
    elif query == 'shared-sources':
        rows = [{'case_id': key, 'domain': nodes[key]['domain'], 'module': nodes[key]['module'], 'scope': nodes[key]['scope'],
                 'consumer_count': len(values), 'consumers': sorted(values)[:limit], 'consumers_returned': min(len(values),limit), 'business_meaning': None}
                for key, values in sorted(result_consumers.items()) if len(values) > 1 and matches(nodes[key])]
    elif query == 'coverage':
        if projection == 'planned': rows = prediction['source_cases']
        else: rows = [{'case_id': row['case_id'], 'domain': row['domain'], 'module': row['module'], 'scope': row['scope'],
                      'in_graph': row['case_id'] in nodes, 'write_scope': row['write_scope']} for row in analysis['objects']]
        rows = [row for row in rows if matches(row)]
    else:
        groups = defaultdict(list)
        for node in nodes.values():
            if matches(node): groups[node['domain'], node['module']].append(node)
        rows = [{'kind': 'module', 'domain': key[0], 'module': key[1], 'node_count': len(values),
                 'operation_counts': {kind: sum(row['operation_type'] == kind for row in values) for kind in sorted({row['operation_type'] for row in values})},
                 'effect_count': sum('RESOURCE_EFFECT' in row.get('reason_codes', []) or 'EXPORT_EFFECT' in row.get('reason_codes', []) for row in values)}
                for key, values in sorted(groups.items())]
        rows += [{'kind': 'component', **{key: value for key, value in row.items() if key != 'members'}, 'member_count': len(row['members'])} for row in analysis['candidates'] if matches(row)] if projection != 'planned' else []
        rows += [{'kind': 'draft_branch', **{key: row[key] for key in ('id', 'domain', 'module', 'scope', 'roots', 'classification', 'complete', 'terminal', 'observed_outcome', 'demand', 'semantic_review_required', 'automatic_selection', 'archive_eligibility')}, 'member_count': len(row['members'])}
                 for row in analysis.get('draft_branch_diagnostics', []) if matches(row)] if projection != 'planned' else []
        rows += [{'kind': 'shared_source', 'case_id': key, 'domain': nodes[key]['domain'], 'module': nodes[key]['module'],
                  'consumer_count': len(values), 'business_meaning': None} for key, values in sorted(result_consumers.items()) if len(values) > 1 and matches(nodes[key])]
    relevant_paths = [edge for edge in traversable if edge['id'] in container_paths or
                      edge['source']['case_id'] in reached and edge['target']['case_id'] in reached]
    path_evidence = {identity for edge in relevant_paths for identity in [*edge['evidence_chain'], *edge['evidence_ids']]}
    path_context = {evidence for transition in graph.get('boundary_transitions',[]) if transition['id'] in path_evidence
                    for evidence in transition.get('context_refs',[])}
    barriers = [row for row in graph['barriers'] if not reached or row.get('case_id') in reached or set(row.get('case_ids',[])) & reached or row.get('evidence_id') in path_context or row.get('edge_id') in path_evidence or
                any(edge['id'] == row.get('edge_id') and (edge['source']['case_id'] in reached or edge['target']['case_id'] in reached) for edge in edges)]
    items = rows[offset:offset + limit]
    return {'source_sha256': analysis['source_sha256'], 'analysis_sha256': analysis['analysis_sha256'],
            'projection_sha256': projection_hash, 'projection': projection, 'query': query, 'offset': offset,
            'total': len(rows), 'returned': len(items), 'items': items, 'next_offset': offset + limit if offset + limit < len(rows) else None,
            'traversal': {'hops_requested': hops, 'node_limit': traversal_limit, 'visited': len(reached), 'limit_reached': exhausted,
                          'known_reachability_complete': not exhausted and graph.get('complete',True), 'semantic_reachability_complete': not exhausted and not barriers and graph.get('complete',True)},
            'draft_branch_diagnostics_available': 'draft_branch_diagnostics' in analysis,
            'draft_branch_reanalysis_required': 'draft_branch_diagnostics' not in analysis,
            'unknown_barriers': barriers[:limit], 'unknown_barrier_total': len(barriers), 'snapshot_only': True,
            'business_meaning_inferred': False, 'relation_types': sorted({edge['kind'] for edge in traversable}),
            'direction': 'producer_or_observed_definition_to_consumer', 'container_projection': 'corresponding native input/output evidence paths only', 'shared_sources_basis': 'data transfer or result reference only; algorithm instances excluded',
            **({'physical_cut': cut_summary} if cut_summary is not None else {})}


def validate_prediction(analysis, report):
    from decisions import digest
    if not isinstance(report, dict) or report.get('schema') != 'package-beautify-prediction-1' or report.get('prediction_sha256') != digest({key: value for key, value in report.items() if key != 'prediction_sha256'}):
        raise ValueError('STALE_OR_TAMPERED_PREDICTION')
    if report['source_sha256'] != analysis['source_sha256'] or report['analysis_sha256'] != analysis['analysis_sha256']:
        raise ValueError('STALE_PREDICTION')

def package_hierarchy(data, roots, selected):
    from decisions import case_id, digest
    extra = {name: payload for name, payload in data.items() if name.endswith('.xml') and not name.endswith('/Unit.xml')}
    index = dependencies.build(roots, extra)
    objects = [{**row, 'case_id': case_id('package', row['module'], row['id'], row['kind']), 'domain': 'package',
                'write_scope': 'selected' if row['module'] in selected else 'out_of_scope', 'evidence_ids': [], 'reason_codes': []} for row in index['objects']]
    lookup = {(row['module'], row['kind'], row['id']): row['case_id'] for row in objects}
    facts = []
    for observation in index['observations']:
        kind = observation['dependency_type']
        fact = {'type': 'reference' if kind == 'node_reference' else 'vendor' if kind.startswith('vendor') else 'view',
                'subtype': kind, 'domain': 'package', 'status': observation['status'], 'xml_path': observation['xml_path'],
                'consumer': lookup.get((observation['consumer'].get('module'), observation['consumer'].get('kind'), observation['consumer'].get('id'))),
                'targets': [lookup[(target['module'], target['kind'], target['id'])] for target in observation['targets'] if (target['module'], target['kind'], target['id']) in lookup]}
        fact['evidence_id'] = 'fact-' + digest(fact)[:24]; facts.append(fact)
    return hierarchy([('package', roots, extra)], objects, facts)


def topology(graph):
    """Exact predicted/actual topology and membership, excluding explanatory facts."""
    return {'nodes': sorted([{'case_id': row['case_id'], 'module': row['module'], 'scope': row['scope'], 'id': row['id'],
                             'kind': row['kind'], 'operation_type': row['operation_type'], 'container': row['container'],
                             'xml_path': row['xml_path'], 'ports': row['ports'], 'attributes': row.get('attributes')} for row in graph['nodes']], key=lambda row: row['case_id']),
            'edges': sorted([{key: row.get(key) for key in ('id', 'module', 'scope', 'container', 'link_guid', 'kind', 'xml_path', 'attributes', 'source', 'target')}
                             for row in graph['edges']], key=lambda row: row['id'])}



def result_dependencies(graph, domains, transitions, boundary_barriers=()):
    """Exact result seams; ordinary computations remain operation dependencies.

    Service objects, definitions and reference nodes never connect all outputs.
    Unknown correspondence is a barrier, not an inferred dependency.
    """
    from decisions import digest
    import archive
    import modules
    nodes = {row['case_id']: row for row in graph['nodes']}
    ports = {port['id']: {**port, 'case_id': row['case_id']} for row in graph['nodes'] for port in row['ports']}
    elements = {(domain, module, beautify.scoped(scope, guid)): element
                for domain, roots, _ in domains for module, root in roots.items()
                for unit, scope in dependencies.unit_scopes(root)
                for guid, element in beautify.node_map(unit.find('WorkFlow')).items()}
    upstream = defaultdict(list); downstream = defaultdict(list); demand_upstream = defaultdict(list); barriers = defaultdict(list); port_barriers = defaultdict(list)
    node_lookup = {(row['domain'], row['module'], row['id']): row for row in nodes.values()}
    identities = reference_identities(elements)
    references_proved = set()
    inputs_connected = {(edge['target']['case_id'], edge['target'].get('port_guid')) for edge in graph['edges'] if edge['container'] == 'Links'}
    def connect(source, target, identity, kind):
        arc = {'id': identity, 'source': source, 'target': target, 'kind': kind}
        upstream[target].append(arc); downstream[source].append(arc)
    for edge in graph['edges']:
        if edge['container'] != 'observations' or edge['source']['resolution'] == 'resolved' or edge.get('subtype') == 'node_reference': continue
        for end in (edge['source'], edge['target']):
            if end['case_id']: barriers[end['case_id']].append('unknown_observation:' + edge.get('subtype', 'unknown'))
    for transition in transitions:
        connect(transition['from_port_id'], transition['to_port_id'], transition['id'], 'native_boundary')
    # Failed native seams affect only the ports whose correspondence was not
    # proved. Keep their proof uncertainty separate from movement protection.
    for failure in boundary_barriers:
        row = nodes.get(failure.get('case_id'))
        if row is None or row['operation_type'] != 'definition': continue
        if failure.get('boundary') != 'context_mapping_or_unknown' and 'port_guid' not in failure: continue
        for port in row['ports']:
            if port['direction'] not in ('Input', 'Output'): continue
            if failure.get('direction') and failure['direction'] != port['direction']: continue
            if failure.get('port_guid') and failure['port_guid'] != port['guid']: continue
            port_barriers[port['id']].append(failure['reason'])
            service_guid = boundary.GUID_INPUT_NODE if port['direction'] == 'Input' else boundary.GUID_OUTPUT_NODE
            service = node_lookup.get((row['domain'], row['module'], beautify.scoped(row['id'], service_guid)))
            if service is None: continue
            for other in service['ports']:
                if other['guid'] == port['guid'] and other['direction'] == ('Output' if port['direction'] == 'Input' else 'Input'):
                    port_barriers[other['id']].append(failure['reason'])
    for case, row in nodes.items():
        element = elements.get((row['domain'], row['module'], row['id']))
        if element is None: continue
        outputs = [port for port in row['ports'] if port['direction'] == 'Output']
        inputs = [port for port in row['ports'] if port['direction'] == 'Input']
        engine = element.find('Component/Engine')
        if row['operation_type'] == 'reference':
            try:
                target_key, producer = result_reference_target(element, elements, identities=identities)
            except ValueError as error:
                barriers[case].append(str(error)); continue
            target = node_lookup.get(target_key)
            if target is None:
                barriers[case].append('unresolved_reference_target'); continue
            references_proved.add(case)
            for port in outputs:
                matches = [other for other in target['ports'] if other['direction'] == 'Output' and other['guid'] == port['guid']]
                if len(matches) != 1:
                    barriers[case].append('ambiguous_reference_output_port'); continue
                connect(matches[0]['id'], port['id'], 'reference-' + digest([matches[0]['id'], port['id']])[:24], 'reference')
            continue
        if row['operation_type'] in ('definition', 'service'): continue
        known_source = row['engine_type'] in archive.FILE_ENGINES and 'Import' in row['engine_type']
        known_processing = row['engine_type'] in archive.SAFE_ENGINES and 'Model' not in row['engine_type']
        if not known_source and not known_processing:
            barriers[case].append('unknown_operation_result_dependencies'); continue
        if engine is None or len(engine) and any(child.tag.lower() in ('code', 'script', 'python', 'pythoncode', 'program') for child in engine):
            barriers[case].append('opaque_operation_result_dependencies'); continue
        if known_source and inputs and not native_file_config_inputs(element, row, inputs_connected):
            barriers[case].append('source_input_context_requires_proof'); continue
        for output in outputs:
            if output['kind'] != 'T': barriers[case].append('unknown_output_kind'); continue
            for input_port in inputs if known_processing else []:
                if input_port['kind'] != 'T': barriers[case].append('unknown_input_kind'); continue
                connect(input_port['id'], output['id'], 'operation-' + digest([input_port['id'], output['id']])[:24], 'processing')
    # Reference model output sockets are intentionally virgin. Resolve their
    # kinds from the proved referenced output, then validate physical links.
    changed = True
    while changed:
        changed = False
        for arcs in downstream.values():
            for arc in arcs:
                if arc['kind'] != 'reference': continue
                source, target = ports[arc['source']], ports[arc['target']]
                if target['kind'] is None and source['kind'] is not None:
                    target['kind'] = source['kind']; changed = True
    for edge in graph['edges']:
        if edge['container'] == 'ServiceLinks':
            # A proved native reference can bind its producer by GlobalNodeID,
            # outside the local workflow. Other unresolved incident service
            # endpoints remain barriers; control edges are not result seams.
            if edge['target']['case_id'] in references_proved and edge['target'].get('port_guid') == modules.REFERENCE_PORT: continue
            if any(end['resolution'] != 'resolved' for end in (edge['source'], edge['target'])):
                for end in (edge['source'], edge['target']):
                    if end['case_id']: barriers[end['case_id']].append('unresolved_incident_service_link:' + edge['id'])
            continue
        if edge['container'] != 'Links': continue
        source, target = edge['source']['port_id'], edge['target']['port_id']
        if source and target and ports[source]['kind'] == ports[target]['kind'] == 'T':
            connect(source, target, edge['id'], 'physical')
        else:
            if source and target and ports[source]['kind'] == ports[target]['kind'] == 'Tree':
                demand_upstream[target].append({'id': edge['id'], 'source': source, 'target': target, 'kind': 'physical_tree_demand'})
            for end in (edge['source'], edge['target']):
                if end['case_id']: barriers[end['case_id']].append('unresolved_or_non_data_result_link:' + edge['id'])
    return {'nodes': nodes, 'ports': ports, 'upstream': dict(upstream), 'downstream': dict(downstream), 'barriers': dict(barriers), 'port_barriers': dict(port_barriers), 'demand_upstream': dict(demand_upstream)}


def result_closure(dependency_graph, initial, *, demand=False):
    import archive
    ports = dependency_graph['ports']; nodes = dependency_graph['nodes']
    visited = set(); pending = list(initial); arcs = {}; barriers = set(); cases = set(); sources = set(); processing = set()
    while pending:
        port_id = pending.pop()
        if port_id in visited: continue
        visited.add(port_id)
        port = ports[port_id]; case = port['case_id']; node = nodes[case]; cases.add(case)
        barriers.update(dependency_graph['barriers'].get(case, []))
        barriers.update(dependency_graph.get('port_barriers', {}).get(port_id, []))
        incoming = dependency_graph['upstream'].get(port_id, []) + (dependency_graph['demand_upstream'].get(port_id, []) if demand else [])
        if demand and port['direction'] == 'Output' and node['operation_type'] == 'operation':
            # Demand for an ordinary operation protects its actually connected
            # inputs, even when its code/result mapping is unknown. This is not
            # a cohesion or movement proof, and never fans out model siblings.
            pending.extend(value['id'] for value in node['ports'] if value['direction'] == 'Input' and (dependency_graph['upstream'].get(value['id']) or dependency_graph['demand_upstream'].get(value['id'])))
        for arc in incoming:
            arcs[arc['id']] = arc; pending.append(arc['source'])
        if port['direction'] == 'Output' and node['operation_type'] == 'operation':
            if node['engine_type'] in ('TBGImportTextFile', 'TBGImportExcelFileEngine'): sources.add(port_id)
            elif node['engine_type'] in archive.SAFE_ENGINES: processing.add(case)
        if not incoming and not (port_id in sources or case in processing):
            barriers.add('unproved_result_origin:' + port_id)
    adjacency = defaultdict(set)
    for arc in arcs.values(): adjacency[arc['source']].add(arc['target'])
    if beautify.cyclic_components(adjacency): barriers.add('result_dependency_cycle')
    return {'source_ports': sorted(sources), 'processing_cases': sorted(processing), 'closure_ports': sorted(visited),
            'closure_cases': sorted(cases), 'evidence_chain': sorted(arcs), 'barriers': sorted(barriers), 'complete': not barriers}


def source_products(roots, extra_xml=None, graph=None, dependency_graph=None, *, _wrapper_rows=None):
    """Port-complete source-family diagnosis, never a transformation permit."""
    import quality
    if graph is None:
        graph = package_hierarchy(extra_xml or {}, roots, roots)
    if dependency_graph is None:
        domains = [('package', roots, extra_xml or {})]
        projection = flow(None, graph, domains, transitions_only=True)
        dependency_graph = result_dependencies(graph, domains, projection['boundary_transitions'], projection['barriers'])
    nodes = dependency_graph['nodes']; ports = dependency_graph['ports']
    wrapper_rows = quality.wrapper_diagnostics(roots, extra_xml) if _wrapper_rows is None else _wrapper_rows
    wrappers = {(row['module'], row['id']): row for row in wrapper_rows}
    workflow_maps = {module: beautify.workflows(root) for module, root in roots.items()}
    definitions = [row for row in graph['nodes'] if row['domain'] == 'package' and row['operation_type'] == 'definition']
    observations = defaultdict(list); reference_consumers = defaultdict(set)
    for edge in graph['edges']:
        if edge['container'] != 'observations': continue
        observations[edge['source']['case_id']].append(edge)
        if edge.get('subtype') == 'node_reference': reference_consumers[edge['source']['case_id']].add(edge['target']['case_id'])
    contexts = {row['case_id']: boundary_context(row, wrappers, workflow_maps, observations) for row in definitions}
    descendants = defaultdict(list); source_counts = defaultdict(int)
    for node in graph['nodes']:
        parent = node['parent_case_id']
        while parent in nodes:
            if node['case_id'] in contexts: descendants[parent].append(node['case_id'])
            if node.get('engine_type') in ('TBGImportTextFile', 'TBGImportExcelFileEngine'): source_counts[parent] += 1
            parent = nodes[parent]['parent_case_id']
    rows = []
    for row in definitions:
        output_ports = [port for port in row['ports'] if port['direction'] == 'Output']
        if not output_ports: continue
        context = set(contexts[row['case_id']])
        for descendant in descendants[row['case_id']]: context.update(contexts[descendant])
        products = []
        for port in output_ports:
            passport = result_closure(dependency_graph, [port['id']])
            visited = set(); pending = [port['id']]; consumers = set(); references = set(); consumer_edges = set(); consumer_barriers = set()
            while pending:
                current = pending.pop()
                if current in visited: continue
                visited.add(current)
                current_node = nodes[ports[current]['case_id']]
                consumer_barriers.update(dependency_graph['barriers'].get(current_node['case_id'], []))
                consumer_barriers.update(dependency_graph.get('port_barriers', {}).get(current, []))
                if current_node['operation_type'] == 'definition' and ports[current]['direction'] == 'Input' and not dependency_graph['downstream'].get(current):
                    consumer_barriers.add('unproved_result_consumer:' + current)
                for target in reference_consumers[current_node['case_id']]:
                    consumer_barriers.update(dependency_graph['barriers'].get(target, []))
                for arc in dependency_graph['downstream'].get(current, []):
                    target_port = ports[arc['target']]; target_node = nodes[target_port['case_id']]
                    if arc['kind'] == 'reference': references.add(arc['target'])
                    if arc['kind'] in ('native_boundary', 'reference') or target_node['operation_type'] in ('definition', 'service'):
                        pending.append(arc['target']); continue
                    if arc['kind'] == 'physical':
                        consumers.add(target_node['case_id']); consumer_edges.add(arc['id'])
            products.append({'output_port_id': port['id'], 'output_port_guid': port['guid'], **passport,
                             'consumers': sorted(consumers), 'reference_consumers': sorted(references), 'consumer_edge_ids': sorted(consumer_edges),
                             'consumer_barriers': sorted(consumer_barriers), 'consumers_complete': not consumer_barriers,
                             'upstream_complete': passport['complete'], 'complete': passport['complete'] and not consumer_barriers})
        shared_processing = sorted(set.intersection(*(set(item['processing_cases']) for item in products)))
        shared_sources = set.intersection(*(set(item['source_ports']) for item in products))
        complete = all(item['complete'] for item in products)
        known_source_families = all(item['source_ports'] for item in products)
        distinct = {tuple(item['source_ports']) for item in products}
        # Separate ports of the same source operation are an unknown contract,
        # not independent imports; a boundary service is never a common source.
        source_cases = [{ports[key]['case_id'] for key in family} for family in distinct]
        disjoint = all(not first & second for index, first in enumerate(source_cases) for second in source_cases[index + 1:])
        classification = ('unresolved' if not complete else
                          'cohesive' if len(products) == 1 or shared_processing or shared_sources else
                          'independent_source_products' if known_source_families and len(distinct) > 1 and disjoint else 'context_required')
        rows.append({'module': row['module'], 'parent_scope': row['scope'], 'id': row['id'], 'classification': classification,
                     'violation': classification == 'independent_source_products', 'complete': complete,
                     'products': products, 'shared_processing': shared_processing, 'context_reasons': sorted(context),
                     'protection_reasons': sorted(context), 'movement_protected': bool(context),
                     'source_candidate': len(products) > 1 and source_counts[row['case_id']] > 1,
                     'basis': 'Exact output-port closures through proved native boundaries and result references; no automatic removal.'})
    return rows



def boundary_context(row, wrappers, workflow_maps, observations):
    """Retain API, execution, observer and variable guards around port proof."""
    diagnostic = wrappers.get((row['module'], row['id']))
    if diagnostic is None: return ['catalog_or_uneditable_context']
    context = set(diagnostic['context_reasons']) - {'interface_contract', 'ordinary_work_or_unknown_adapter', 'observed_or_reused_context'}
    if 'variables_or_service_context' in context:
        element = beautify.find_guid(workflow_maps[row['module']][row['scope']], 'Nodes', row['guid'])
        try:
            boundary_ports(element)
            actual = element.find('Component/Engine/ModelUnit/WorkFlow/ServiceNodes/Item[@Guid="' + boundary.GUID_VARS_NODE + '"]')
            expected = boundary.build_variables_node(row['id'])
            if actual is not None:
                expected = copy.deepcopy(expected)
                if actual.get('GlobalNodeID'): expected.set('GlobalNodeID', actual.get('GlobalNodeID'))
                else: expected.attrib.pop('GlobalNodeID', None)
                boundary.adapt_native_service_template(expected, actual)
                actual = copy.deepcopy(actual)
                for value in (actual, expected):
                    for position in value.findall('Position'): value.remove(position)
                if beautify.normalized(actual) == beautify.normalized(expected): context.remove('variables_or_service_context')
        except ValueError:
            pass
    for edge in observations[row['case_id']]:
        if edge.get('subtype') != 'node_reference':
            context.add('observed_or_reused_context:' + edge.get('subtype', 'unknown'))
    return sorted(context)



def result_contract(element):
    """Ignore only known cosmetic node metadata in a read-only port proof."""
    result = copy.deepcopy(element)
    for position in result.findall('Position'):
        if set(position.attrib) - {'Left', 'Top', 'Width', 'Height'} or len(position) or position.text:
            raise ValueError('unknown_cosmetic_position_context')
        result.remove(position)
    for key in ('DisplayName', 'GenerateNodeTitle'): result.attrib.pop(key, None)
    return result


def result_reference_target(element, elements, *, identities=None, cache=None):
    """Prove one native result reference, including global component bindings.

    This does not change dependency/Archive movement guards or resolve arbitrary
    conflicting references. Every binding must name the same exact producer.
    """
    import modules
    guid = element.get('Guid')
    if not guid or beautify.raw_inherited_context(element): raise ValueError('inherited_reference_contract_unproved')
    if cache is not None and element in cache: return cache[element]
    engine = element.find('Component/Engine')
    identity = engine.get('GlobalNodeID') if engine is not None else None
    targets = (identities if identities is not None else reference_identities(elements)).get(identity.casefold(), []) if identity else []
    if len(targets) != 1: raise ValueError('unresolved_reference_target')
    key, producer = targets[0]
    if not producer.get('Guid') or beautify.raw_inherited_context(producer): raise ValueError('inherited_reference_target_unproved')
    expected = modules.reference(producer, guid)
    if beautify.normalized(result_contract(expected)) != beautify.normalized(result_contract(element)):
        raise ValueError('unknown_reference_port_contract')
    workflow = next((parent for parent in element.iterancestors() if parent.tag == 'WorkFlow'), None)
    aliases = {value.casefold() for value in (producer.get('Guid'), producer.get('GlobalNodeID')) if value}
    for link in workflow.findall('ServiceLinks/Item') if workflow is not None else []:
        target = link.find('TargetPort')
        if target is None or target.get('NodeGuid') != guid: continue
        edge = beautify.endpoints(link)
        port = beautify.find_guid(element, 'ServiceInputPorts', target.get('PortGuid'))
        if not edge or not all(edge) or port is None: raise ValueError('unresolved_reference_service_binding')
        if edge[3] != modules.REFERENCE_PORT: continue
        if edge[0].casefold() not in aliases or edge[1] != boundary.GUID_SVC_COMPONENT_OUT:
            raise ValueError('conflicting_reference_component_binding')
    if cache is not None: cache[element] = (key, producer)
    return key, producer


def result_table_schema(producer, port, elements, identities=None, cache=None):
    import transport
    engine = producer.find('Component/Engine')
    if engine is not None and engine.get(beautify.XSI_TYPE) == 'TBGReferenceNodeComponentEngine':
        _, producer = result_reference_target(producer, elements, identities=identities, cache=cache)
    return transport.table_schema(producer, port)



def native_file_config_inputs(element, row, inputs_connected):
    """Only empty, unconnected native file-source configuration is boilerplate."""
    for port in element.findall('InputPorts/Item'):
        if (row['case_id'], port.get('Guid')) in inputs_connected: return False
        info = beautify.port_info(element, port.get('Guid'), 'Input')
        if info is None or info['socket'] is None: return False
        if port.get('Name') == 'Connection' and info['kind'] == 'connection':
            expected = beautify.etree.Element('Socket', {beautify.XSI_TYPE: 'TBGConnectionInputSocket', 'Virgin': 'true'})
            beautify.etree.SubElement(expected, 'Constraints')
        elif port.get('Name') == 'ControlVariables' and info['kind'] == 'V':
            expected = boundary.build_full_socket_item(port.get('Guid'), 'ControlVariables', 'V', []).find('Socket')
        else: return False
        actual = copy.deepcopy(info['socket'])
        # These known empty configuration payloads contain no meaningful text.
        for value in (actual, expected):
            for child in value.iter():
                if child.text and not child.text.strip(): child.text = None
                if child.tail and not child.tail.strip(): child.tail = None
        if beautify.normalized(actual) != beautify.normalized(expected): return False
    return True



def reference_identities(elements):
    identities = defaultdict(list)
    for key, node in elements.items():
        identity = node.get('GlobalNodeID') or (node.get('Guid') if not key[2].rpartition('/')[0] and node.getparent().tag == 'Nodes' else None)
        if identity: identities[identity.casefold()].append((key, node))
    return identities

def scope_cohesion(graph, facts, boundary_barriers=(), screens=()):
    """Diagnose responsibility before geometry; no semantic approval or move permit.

    Index live package scopes, facts and barriers once; library/catalog endpoints
    remain external dependency evidence, never additional writable tasks.
    Shared service nodes never merge
    ordinary result trees. Descendant context stays addressable in its own scope.
    """
    from decisions import case_id, digest
    nodes = {row['case_id']: row for row in graph['nodes']}
    scopes = defaultdict(list); owned = {}
    scope_flags = {(row['domain'], row['module'], row['scope']): row['write_scope'] for row in screens if row['domain'] == 'package'}
    for key in scope_flags: scopes[key]
    for node in nodes.values():
        if node['kind'] != 'workflow' or node['domain'] != 'package' or node['scope'].startswith('$catalog:'): continue
        key = node['domain'], node['module'], node['scope']
        scopes[key].append(node)
        if node['operation_type'] == 'definition':
            inner = node['domain'], node['module'], node['id']
            scopes[inner]  # Include empty models and models without result ports.
            owned[node['case_id']] = inner

    def locations(keys):
        return {location for key in keys if key in nodes
                for location in [(nodes[key]['domain'], nodes[key]['module'], nodes[key]['scope']),
                                 *([owned[key]] if key in owned else [])] if location in scopes}

    indexed_facts = defaultdict(list)
    for fact in facts:
        keys = [fact.get('consumer'), *fact.get('targets', [])]
        relevant = locations(keys)
        explicit = fact.get('domain'), fact.get('module'), fact.get('scope')
        if explicit in scopes: relevant.add(explicit)
        for key in relevant: indexed_facts[key].append(fact)
    indexed_barriers = defaultdict(list)
    edge_scopes = {edge['id']: (edge['domain'], edge['module'], edge['scope'])
                   for edge in graph['edges'] if edge['container'] != 'observations'}
    barred_edges = set()
    for barrier in [*graph['barriers'], *boundary_barriers]:
        # Incomplete flow contraction is not unknown hierarchy membership.
        if barrier['reason'] in ('unused_boundary_port', 'no_proved_origin_or_closed_boundary_cycle', 'flow_composition_limit', 'flow_pending_limit'): continue
        keys = [barrier.get('case_id'), *barrier.get('case_ids', [])]
        keys.extend(end.get('case_id') for end in barrier.get('endpoints', []))
        relevant = locations(keys)
        if barrier.get('edge_id') in edge_scopes:
            relevant.add(edge_scopes[barrier['edge_id']]); barred_edges.add(barrier['edge_id'])
        for key in relevant: indexed_barriers[key].append(barrier)

    # Count all ordinary operations under a displayed model without repeated
    # descendant scans or treating native service nodes as business operations.
    weights = {key: int(node['container'] == 'Nodes') for key, node in nodes.items()}
    child_counts = defaultdict(int)
    for node in nodes.values():
        if node.get('parent_case_id') in nodes: child_counts[node['parent_case_id']] += 1
    pending = [key for key in nodes if not child_counts[key]]
    while pending:
        current = pending.pop(); parent = nodes[current].get('parent_case_id')
        if parent not in nodes: continue
        weights[parent] += weights[current]; child_counts[parent] -= 1
        if not child_counts[parent]: pending.append(parent)

    reports = {}
    context_scopes = defaultdict(set)
    protected = {'PUBLIC_CONTEXT', 'REFERENCED_PROVIDER', 'MANUAL_VIEW',
                 'REUSED_ALGORITHM', 'CONTROL_CONTEXT', 'UNKNOWN_SEMANTICS'}
    for key in sorted(scopes, key=lambda key: (-key[2].count('/'), -len(key[2]), key)):
        domain, module, scope = key
        owner_id = case_id(domain, module, scope, 'workflow') if scope and not scope.startswith('$catalog:') else None
        owner = nodes.get(owner_id)
        ordinary = {node['case_id']: node for node in scopes[key] if node['container'] == 'Nodes'}
        neighbors = defaultdict(set)
        for fact in indexed_facts[key]:
            if fact['type'] != 'data' or fact['status'] != 'resolved' or fact.get('physical_edge_id') in barred_edges: continue
            if fact['consumer'] not in ordinary: continue
            for target in fact['targets']:
                if target in ordinary:
                    neighbors[target].add(fact['consumer']); neighbors[fact['consumer']].add(target)
        components = []; remaining = set(ordinary)
        while remaining:
            pending = [remaining.pop()]; members = set()
            while pending:
                current = pending.pop()
                if current in members: continue
                members.add(current); pending.extend(neighbors[current] - members)
            remaining.difference_update(members)
            components.append({'id': 'scope-tree-' + digest(sorted(members))[:24],
                               'members': sorted(members), 'ordinary_count': len(members),
                               'subtree_ordinary_count': sum(weights[member] for member in members),
                               'internal_evidence_ids': []})
        components.sort(key=lambda row: (-row['subtree_ordinary_count'], row['id']))
        membership = {member: row for row in components for member in row['members']}
        evidence = []; has_context = False
        for fact in indexed_facts[key]:
            endpoints = set(filter(None, [fact.get('consumer'), *fact.get('targets', [])]))
            component_ids = sorted({membership[endpoint]['id'] for endpoint in endpoints if endpoint in membership})
            evidence.append({field: copy.deepcopy(fact.get(field)) for field in
                             ('evidence_id', 'type', 'subtype', 'status', 'consumer', 'targets', 'basis', 'physical_edge_id')})
            evidence[-1].update(component_ids=component_ids,
                                service_case_ids=sorted(endpoint for endpoint in endpoints if endpoint in nodes and nodes[endpoint]['container'] == 'ServiceNodes'),
                                external_case_ids=sorted(endpoint for endpoint in endpoints if endpoint not in membership and endpoint != owner_id and
                                                         (endpoint not in nodes or nodes[endpoint]['container'] != 'ServiceNodes')))
            if fact['type'] == 'data' and fact['status'] == 'resolved' and len(component_ids) == 1 and all(endpoint in membership for endpoint in endpoints):
                member = next(endpoint for endpoint in endpoints if endpoint in membership)
                membership[member]['internal_evidence_ids'].append(fact['evidence_id'])
            if fact['status'] != 'resolved' or fact['type'] in ('control', 'variable', 'reference', 'vendor', 'view', 'unknown', 'resource'):
                has_context = True
        reasons = sorted({reason for node in [*ordinary.values(), *([owner] if owner else [])]
                          for reason in node.get('reason_codes', []) if reason in protected})
        barriers = list({digest(row): row for row in indexed_barriers[key]}.values())
        has_context = has_context or bool(reasons or barriers or context_scopes[key])
        role = ('module_root' if not scope else
                'archive_container' if owner and '__Archive' in {owner['attributes'].get('DisplayName'), owner['attributes'].get('Name')} else 'ordinary_model')
        sizes = [row['subtree_ordinary_count'] for row in components]
        dominant = len(sizes) > 1 and sizes[0] >= 4 and sizes[0] >= 2 * sizes[1]
        balanced = len(sizes) > 1 and sizes[0] <= 2 * sizes[-1]
        shape = ('empty' if not sizes else 'single_tree' if len(sizes) == 1 else
                 'dominant_with_side_trees' if dominant else 'balanced_parallel_trees' if balanced else 'multiple_trees')
        classification = ('container' if role != 'ordinary_model' else 'context_required' if has_context else
                          'decomposition_candidate' if dominant else 'parallel_purpose_candidate' if len(sizes) > 1 else
                          'single_flow' if sizes else 'empty')
        reports[key] = {'domain': domain, 'module': module, 'scope': scope, 'owner_case_id': owner_id,
                        'container_role': role, 'write_scope': owner.get('write_scope') if owner else next((node.get('write_scope') for node in scopes[key]), scope_flags.get(key, 'out_of_scope')),
                        'classification': classification, 'shape': shape,
                        'components': components, 'dominant_component_id': components[0]['id'] if dominant else None,
                        'side_component_ids': [row['id'] for row in components[1:]] if dominant else [],
                        'shape_convention': 'Dominant: largest >=4 and >=2x next tree; balanced: largest <=2x smallest; counts include nested ordinary nodes.',
                        'linking_evidence': evidence, 'unknown_barriers': barriers, 'protection_reasons': reasons,
                        'descendant_context_scopes': sorted(context_scopes[key]),
                        'semantic_review_required': role == 'ordinary_model' and (len(sizes) > 1 or has_context),
                        'semantic_purpose_verified': False, 'automatic_selection': False, 'movement_permitted': False,
                        'basis': 'Observed typed data trees and dependency context; tree shape is a review convention, not business independence proof.'}
        if owner:
            parent = domain, module, owner['scope']
            context_scopes[parent].update(context_scopes[key])
            if has_context: context_scopes[parent].add(scope)
    return [reports[key] for key in sorted(reports)]
