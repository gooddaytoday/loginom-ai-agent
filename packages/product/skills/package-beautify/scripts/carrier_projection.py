"""Native wired consumer interfaces; the original execution boundary stays intact.

Carriers contain only identity T routes. They never contain a reference to the
wide source. Removal of an old reference requires exact shell/binding proof.
The inverse reads actual infrastructure and actual original payloads.
"""
import copy
import re

import beautify
import boundary
import boundary_split
import dependencies
import layered_layout
import modules as module_ops
import transport


INNER = 'Component/Engine/ModelUnit/WorkFlow'


def identity_key(value):
    return value.casefold() if value and dependencies.UUID.fullmatch(value) else value


def require(value, reason):
    if not value:
        raise ValueError('CARRIER_' + reason)


def disposable_shell(node):
    """Normalization must never discard meaningful tail payload."""
    require(node is not None and not set(node.tail or '') - set(' \t\r\n')
            and all(not set(position.tail or '') - set(' \t\r\n') for position in node.findall('.//Position')),
            'DISPOSABLE_SHELL_TAIL')


def restore_proved_position(old, current):
    import module_inputs
    position = current.find('Position')
    if old.find('Position') is None and position is not None:
        require(not set(position.tail or '') - set(' \t\r\n'), 'POSITION_TAIL')
    module_inputs.restore_position(old, current)


def reference_identity(node, scope):
    """An implicit Guid is global only for an ordinary ROOT definition."""
    value = node.get('GlobalNodeID')
    require('GlobalNodeID' not in node.attrib or bool(value), 'EMPTY_GLOBAL_IDENTITY')
    if value:
        return value
    require(not scope and node.get('Guid'), 'EXPLICIT_IDENTITY_REQUIRED_OUTSIDE_ROOT')
    return node.get('Guid')


def identity_definitions(roots):
    """Read-only reference namespace; Engine references are not definitions."""
    result = {}
    for module, root in roots.items():
        for scope, flow in beautify.workflows(root).items():
            for node in [*flow.findall('Nodes/Item'), *flow.findall('ServiceNodes/Item')]:
                value = node.get('GlobalNodeID')
                if not value and not scope and node.getparent().tag == 'Nodes': value = node.get('Guid')
                if value:
                    locator = node.get('Guid') or node.get('__baseGuid')
                    result.setdefault(identity_key(value), []).append({'module': module, 'scope': scope,
                        'id': beautify.scoped(scope, locator), 'kind': 'workflow', 'node': node})
            unit = root if not scope else flow.getparent()
            for node in unit.findall('Connections/Nodes/Item'):
                aliases = {node.get('GlobalNodeID')} - {None, ''}
                if not scope and node.get('Guid'): aliases.add(node.get('Guid'))
                for value in {identity_key(alias) for alias in aliases}:
                    result.setdefault(value, []).append({'module': module, 'scope': scope,
                        'id': beautify.scoped(scope, node.get('Guid')), 'kind': 'connection', 'node': node})
    return result


def resolve_source_identity(roots, module, source_id):
    """Pure identity eligibility diagnostic; never project or modify XML.

    A later verified placement may make the original implicit ROOT Guid an
    explicit identical GlobalNodeID. Nested missing globals remain unsupported.
    """
    require(module in roots and isinstance(source_id, str), 'UNKNOWN_SOURCE_IDENTITY')
    scope, _, guid = source_id.rpartition('/')
    flow = beautify.workflows(roots[module]).get(scope)
    nodes = [] if flow is None else [node for node in flow.findall('Nodes/Item') if node.get('Guid') == guid]
    require(len(nodes) == 1, 'SOURCE_AMBIGUOUS')
    node = nodes[0]; value = reference_identity(node, scope)
    definitions = identity_definitions(roots).get(identity_key(value), [])
    require(len(definitions) == 1 and definitions[0]['node'] is node, 'AMBIGUOUS_SOURCE_GLOBAL')
    return {'module': module, 'id': source_id, 'value': value,
            'binding': 'explicit_global' if node.get('GlobalNodeID') else 'implicit_root_guid'}


def identity(source_hash, module, source, *parts):
    return boundary.new_guid(source_hash, module, source, 'wired-carrier', *parts)


def carrier_node(guid, global_id, name, ports):
    inputs = [(incoming, label, 'T', columns) for outgoing, incoming, label, columns in ports]
    outputs = [(outgoing, label, 'T', columns) for outgoing, incoming, label, columns in ports]
    containers = [beautify.etree.Element(tag) for tag in boundary_split.TAGS]
    containers[2].extend([boundary.build_input_node(inputs, guid), boundary.build_output_node(outputs, guid),
                          boundary.build_variables_node(guid)])
    for outgoing, incoming, label, columns in ports:
        containers[1].append(beautify.link(boundary.new_guid(guid, outgoing, 'identity'), boundary.GUID_INPUT_NODE,
                                          incoming, boundary.GUID_OUTPUT_NODE, outgoing))
    node = boundary.build_submodel_item(guid, global_id, name, inputs, outputs, *containers)
    node.set('Visibility', 'mvInternal')
    layered_layout.arrange(node.find(INNER))
    return node


def reference_binding(producer, reference, guid):
    return beautify.link(guid, reference_identity(producer, ''), boundary.GUID_SVC_COMPONENT_OUT,
                         reference.get('Guid'), module_ops.REFERENCE_PORT)


def intact_atom_output_barrier(node, source_id, source_sha256):
    """A bounded obstruction to the current intact-atom boundary_split only.

    Called after guard_tree passes. One ordinary, non-model operation owning
    more than four original output aliases forces its containing part to retain
    that many outputs. A child ModelUnit may itself be split and is not an atom
    for this proof. No claim about every possible restructuring is made here.
    """
    inner = node.find(INNER)
    ports = [port.get('Guid') for port in node.findall('OutputPorts/Item')]
    incoming = {port: [] for port in ports}
    if inner is None or not all(ports) or len(incoming) != len(ports): return None
    for tag in ('Links', 'ServiceLinks'):
        for link in inner.findall(tag + '/Item'):
            edge = beautify.endpoints(link)
            if edge is None or edge[2] != boundary.GUID_OUTPUT_NODE: continue
            if tag != 'Links' or edge[3] not in incoming: return None
            incoming[edge[3]].append(edge)
    if any(len(edges) != 1 for edges in incoming.values()): return None
    for atom in inner.findall('Nodes/Item'):
        if atom.find('Component/Engine/ModelUnit') is not None: continue
        owned = [port for port in ports if incoming[port][0][0] == atom.get('Guid')]
        if len(owned) > 4:
            return {'operator': 'boundary_split', 'kind': 'intact_atom_boundary_outputs',
                    'source_sha256': source_sha256, 'atom': beautify.scoped(source_id, atom.get('Guid')),
                    'original_output_ports': owned, 'max_ports': 4}
    return None


def validate(source, plan):
    beautify.exact_keys(plan, ['operation', 'source_sha256', 'carrier_projections'],
                        ['operation', 'source_sha256', 'carrier_projections'])
    require(plan['operation'] == 'carrier_projection', 'OPERATION_REQUIRED')
    require(plan['source_sha256'] == beautify.file_hash(source), 'STALE_SOURCE')
    rows = plan['carrier_projections']
    require(isinstance(rows, list) and rows, 'SELECTION_REQUIRED')
    infos, data, roots = beautify.load(source)
    extra_xml = {name: payload for name, payload in data.items()
                 if name.lower().endswith('.xml') and not name.endswith('/Unit.xml')}
    dependency_index = dependencies.build(roots, extra_xml)
    original_objects = dependencies.object_locations(roots, include_notes=True)
    proofs = []; selected = set(); generated = set()
    occupied = {value.casefold() for root in roots.values() for element in root.iter()
                for key, value in element.attrib.items() if key in ('Guid', 'GlobalNodeID')}

    def reserve(value):
        require(value.casefold() not in occupied and value.casefold() not in generated, 'ID_COLLISION')
        generated.add(value.casefold())

    for row in rows:
        beautify.exact_keys(row, ['module', 'id', 'fallback_basis', 'groups'], ['module', 'id', 'fallback_basis', 'groups'])
        module, source_id = row['module'], row['id']
        require(isinstance(module, str) and module in roots and isinstance(source_id, str) and source_id
                and (module, source_id) not in selected, 'SCOPED_SOURCE_REQUIRED')
        selected.add((module, source_id))
        require(isinstance(row['fallback_basis'], str) and row['fallback_basis'].strip(), 'FALLBACK_BASIS_REQUIRED')
        source_scope, _, source_guid = source_id.rpartition('/')
        source_wf = beautify.workflows(roots[module]).get(source_scope)
        require(source_wf is not None, 'SOURCE_SCOPE_MISSING')
        source_nodes = [n for n in source_wf.findall('Nodes/Item') if n.get('Guid') == source_guid]
        require(len(source_nodes) == 1, 'SOURCE_AMBIGUOUS')
        node = source_nodes[0]
        require(node.get('VendorGuid') == boundary.VENDOR_SUBMODEL and node.find(INNER) is not None
                and not beautify.raw_inherited_context(node)
                and not node.find('Component').get('ReferencedVendorGuid') and node.get('IsDerivedVendor') != 'true', 'MATERIALIZED_SOURCE_REQUIRED')
        source_identity = ({'module': module, 'id': source_id, 'value': None, 'binding': 'scoped_local_guid'}
                           if source_scope and 'GlobalNodeID' not in node.attrib else resolve_source_identity(roots, module, source_id))
        global_id = source_identity['value']
        reference_keys = {identity_key(value) for value in (global_id, source_id if not source_scope else None) if value}
        if source_scope and global_id is None:
            definitions = identity_definitions(roots)
            for root in roots.values():
                for engine in root.iter('Engine'):
                    value = identity_key(engine.get('GlobalNodeID'))
                    if (engine.get(beautify.XSI_TYPE) == 'TBGReferenceNodeComponentEngine'
                        and value in (identity_key(source_id), identity_key(source_guid))):
                        require(bool(definitions.get(value)), 'LOCAL_SOURCE_HAS_NO_GLOBAL_REFERENCE_ALIAS')
        split_barrier = None
        try:
            boundary_split.guard_tree(node, dependency_index, module, source_id)
        except ValueError as error:
            split_guard = str(error)
            require(split_guard.startswith('SPLIT_'), 'UNKNOWN_SPLIT_GUARD')
        else:
            split_barrier = intact_atom_output_barrier(node, source_id, plan['source_sha256'])
            require(split_barrier is not None, 'SPLIT_GUARDS_PASS: no bounded intact-atom barrier; validate a physical decomposition')
            split_guard = 'SPLIT_INTACT_ATOM_OUTPUT_LIMIT'
        output_ports, sockets = module_ops.output_contract(node)
        port_ids = [p.get('Guid') for p in output_ports]
        require(len(port_ids) > 4 and all(port_ids), 'WIDE_OUTPUT_REQUIRED')
        output_services = node.findall(INNER + '/ServiceNodes/Item[@Guid="' + boundary.GUID_OUTPUT_NODE + '"]')
        require(len(output_services) == 1 and all([p.get('Guid') for p in output_services[0].findall(path + '/Item')] == port_ids
                for path in ('InputPorts', 'Component/InputSockets')), 'AUTHORITATIVE_OUTPUT_AMBIGUOUS')
        schemas = {p: transport.table_schema(node, p) for p in port_ids}
        groups = []; owners = {}; group_ids = set()
        require(isinstance(row['groups'], list) and row['groups'], 'GROUPS_REQUIRED')
        for spec in row['groups']:
            beautify.exact_keys(spec, ['id', 'name', 'ports'], ['id', 'name', 'ports'])
            require(isinstance(spec['id'], str) and re.fullmatch('[a-z][a-z0-9_-]{0,63}', spec['id'])
                    and spec['id'] not in group_ids and isinstance(spec['name'], str)
                    and spec['name'].strip() and len(spec['name']) <= 256, 'GROUP_IDENTITY_REQUIRED')
            group_ids.add(spec['id'])
            require(isinstance(spec['ports'], list) and 1 <= len(spec['ports']) <= 4, 'PORT_LIMIT')
            guid = identity(plan['source_sha256'], module, source_id, spec['id']); reserve(guid)
            global_guid = identity(plan['source_sha256'], module, source_id, spec['id'], 'global'); reserve(global_guid)
            ports = []
            for port in spec['ports']:
                require(isinstance(port, str) and port in port_ids and port not in owners, 'OUTPUT_COVERAGE')
                incoming = identity(plan['source_sha256'], module, source_id, spec['id'], port, 'in'); reserve(incoming)
                label = output_ports[port_ids.index(port)].get('DisplayName') or port
                ports.append((port, incoming, label, schemas[port]))
            group = {'spec': spec, 'guid': guid, 'global': global_guid, 'ports': ports,
                     'node': carrier_node(guid, global_guid, spec['name'], ports)}
            groups.append(group)
            for port in spec['ports']: owners[port] = group
        # References are discovered globally, not selected in the human plan.
        references = []; routes = []; allowed = set(); retired = set()
        for unit, root in roots.items():
            for scope, wf in beautify.workflows(root).items():
                for ref in wf.findall('Nodes/Item'):
                    engine = ref.find('Component/Engine')
                    if engine is None or engine.get(beautify.XSI_TYPE) != 'TBGReferenceNodeComponentEngine' or identity_key(engine.get('GlobalNodeID')) not in reference_keys:
                        continue
                    require(unit == module, 'CROSS_UNIT_REFERENCE_UNSUPPORTED')
                    require(not (scope == source_id or scope.startswith(source_id + '/')), 'SOURCE_SUBTREE_REFERENCE_UNSUPPORTED')
                    disposable_shell(ref)
                    require(boundary_split.normalized(ref) == boundary_split.normalized(module_ops.reference(node, ref.get('Guid'))), 'OPAQUE_REFERENCE')
                    rid = ref.get('Guid'); require(rid and (scope, rid) not in retired, 'AMBIGUOUS_REFERENCE_ID')
                    bindings = [link for link in wf.findall('ServiceLinks/Item') if (edge := beautify.endpoints(link)) and rid in (edge[0], edge[2])]
                    require(len(bindings) == 1 and boundary_split.normalized(bindings[0]) == boundary_split.normalized(
                        reference_binding(node, ref, bindings[0].get('Guid'))), 'REFERENCE_BINDING_CONTEXT')
                    require(bindings[0].get('Guid'), 'REFERENCE_BINDING_ID_REQUIRED')
                    allowed.add((ref, 'Guid')); allowed.add((bindings[0].find('TargetPort'), 'NodeGuid'))
                    references.append({'scope': scope, 'node': ref, 'binding': bindings[0],
                                       'position': wf.find('Nodes').index(ref), 'binding_position': wf.find('ServiceLinks').index(bindings[0])})
                    disposable_shell(bindings[0])
                    retired.add((scope, rid))
                origins = {source_guid} if unit == module and scope == source_scope else set()
                origins.update(ref['node'].get('Guid') for ref in references if ref['scope'] == scope and unit == module)
                for tag in ('Links', 'ServiceLinks'):
                    for link in wf.findall(tag + '/Item'):
                        edge = beautify.endpoints(link)
                        if edge is None:
                            require(not any(element.get('NodeGuid') in origins for element in link.iter()), 'UNKNOWN_ROUTE')
                            continue
                        if edge[0] in origins:
                            if tag == 'ServiceLinks' and edge[0] == source_guid and scope == source_scope:
                                continue  # Source control remains completely unchanged.
                            require(tag == 'Links' and edge[1] in port_ids and edge[2] not in origins
                                    and beautify.valid_endpoints(beautify.node_map(wf), edge, tag), 'CONSUMER_ROUTE_CONTEXT')
                            require(beautify.port_info(beautify.node_map(wf)[edge[2]], edge[3], 'Input')['kind'] == 'T', 'NON_TABLE_CONSUMER')
                            require(link.get('Guid') and len([l for l in wf.findall('Links/Item') if l.get('Guid') == link.get('Guid')]) == 1, 'AMBIGUOUS_CONSUMER_LINK')
                            routes.append({'scope': scope, 'link': link, 'edge': edge})
                            if (scope, edge[0]) in retired: allowed.add((link.find('SourcePort'), 'NodeGuid'))
                        if (scope, edge[2]) in retired:
                            require(tag == 'ServiceLinks' and any(link is ref['binding'] for ref in references), 'REFERENCE_INPUT_CONTEXT')
        for ref in references:
            require(any(route['scope'] == ref['scope'] and route['edge'][0] == ref['node'].get('Guid') for route in routes), 'UNCONNECTED_REFERENCE')
        known_engines = {ref['node'].find('Component/Engine') for ref in references}
        for root in roots.values():
            for engine in root.iter('Engine'):
                if engine.get(beautify.XSI_TYPE) == 'TBGReferenceNodeComponentEngine' and identity_key(engine.get('GlobalNodeID')) in reference_keys:
                    require(engine in known_engines, 'UNSUPPORTED_REFERENCE_SCOPE')
        require(set(owners) == {route['edge'][1] for route in routes}, 'USED_OUTPUT_COVERAGE_REQUIRED')
        if retired:
            # Any note, catalog, connection, script or unknown route observing a
            # removed reference is a blocker, including non-Unit XML members.
            for root in roots.values(): boundary_split.identity_uses(root, {guid for _, guid in retired}, allowed)
            for name, payload in data.items():
                if name.lower().endswith('.xml') and not name.endswith('/Unit.xml'):
                    boundary_split.identity_uses(beautify.parse_xml(payload), {guid for _, guid in retired})
        new_refs = []; bindings = []; incoming_links = []
        for group in groups:
            for port, incoming, _, _ in group['ports']:
                guid = identity(plan['source_sha256'], module, source_id, group['spec']['id'], port, 'feed'); reserve(guid)
                incoming_links.append(beautify.link(guid, source_guid, port, group['guid'], incoming))
            for scope, consumer in sorted({(route['scope'], route['edge'][2]) for route in routes if route['edge'][1] in group['spec']['ports']}):
                guid = identity(plan['source_sha256'], module, source_id, group['spec']['id'], scope, consumer, 'reference'); reserve(guid)
                ref = module_ops.reference(group['node'], guid)
                bind_guid = identity(plan['source_sha256'], module, source_id, group['spec']['id'], scope, consumer, 'binding'); reserve(bind_guid)
                new_refs.append({'scope': scope, 'consumer': consumer, 'group': group, 'node': ref})
                bindings.append({'scope': scope, 'node': reference_binding(group['node'], ref, bind_guid)})
        for route in routes:
            route['reference'] = next(ref for ref in new_refs if ref['scope'] == route['scope'] and ref['consumer'] == route['edge'][2] and route['edge'][1] in ref['group']['spec']['ports'])
        proofs.append({'module': module, 'id': source_id, 'scope': source_scope, 'source': node, 'source_identity': source_identity, 'fallback_basis': row['fallback_basis'], 'split_guard': split_guard, 'split_barrier': split_barrier,
                       'groups': groups, 'references': references, 'routes': routes, 'new_refs': new_refs,
                       'bindings': bindings, 'incoming_links': incoming_links})
    require(len(selected) == len(proofs), 'SELECTION_COVERAGE')
    import source_restructures
    contexts = source_restructures.prove_inverse_context(source, roots,
        {(proof['module'], scope) for proof in proofs for scope in {proof['scope'], *(route['scope'] for route in proof['routes'])}})
    return {'infos': infos, 'data': data, 'roots': roots, 'proofs': proofs, 'original_objects': original_objects, 'vendor_contexts': contexts}


def report(proof):
    return {'operation': 'carrier_projection', 'module': proof['module'], 'source': proof['id'],
            'fallback_basis': proof['fallback_basis'], 'physical_split': False,
            'split_guard': proof['split_guard'],
            'split_barrier': copy.deepcopy(proof['split_barrier']),
            'source_reference_identity': proof['source_identity'],
            'retained_physical_output_ports': len(proof['source'].findall('OutputPorts/Item')),
            'unused_source_outputs': [p.get('Guid') for p in proof['source'].findall('OutputPorts/Item')
                                      if p.get('Guid') not in {route['edge'][1] for route in proof['routes']}],
            'same_source_directory_required': False, 'inverse_contract': True,
            'carriers': [beautify.scoped(proof['scope'], group['guid']) for group in proof['groups']],
            'created_carrier_count': len(proof['groups']), 'created_reference_count': len(proof['new_refs']),
            'new_references': [{'id': beautify.scoped(ref['scope'], ref['node'].get('Guid')), 'scope': ref['scope'],
                'consumer': beautify.scoped(ref['scope'], ref['consumer']), 'carrier': beautify.scoped(proof['scope'], ref['group']['guid']),
                'deliveries': [route['link'].get('Guid') for route in proof['routes'] if route['reference'] is ref],
                'co_location_required': True, 'forwarding_alternative': 'conditional managed reference_output_forwardings; fresh birth/shape/full fanout proof required'}
                for ref in proof['new_refs']],
            'removed_objects': [beautify.scoped(ref['scope'], ref['node'].get('Guid')) for ref in proof['references']],
            'routes': [{'source_port': route['edge'][1], 'carrier': beautify.scoped(proof['scope'], route['reference']['group']['guid']),
                        'carrier_input': next(p[1] for p in route['reference']['group']['ports'] if p[0] == route['edge'][1]),
                        'carrier_output': route['edge'][1], 'reference': beautify.scoped(route['scope'], route['reference']['node'].get('Guid')),
                        'reference_output': route['edge'][1], 'consumer': beautify.scoped(route['scope'], route['edge'][2]),
                        'consumer_input': route['edge'][3], 'link': route['link'].get('Guid'), 'scope': route['scope']}
                       for route in proof['routes']]}


def rebuild(source, plan):
    state = validate(source, plan); data = dict(state['data'])
    for proof in state['proofs']:
        root = state['roots'][proof['module']]; workflows = beautify.workflows(root); wf = workflows[proof['scope']]
        for ref in proof['references']:
            workflows[ref['scope']].find('Nodes').remove(ref['node'])
            workflows[ref['scope']].find('ServiceLinks').remove(ref['binding'])
        wf.find('Nodes').extend(copy.deepcopy(group['node']) for group in proof['groups'])
        wf.find('Links').extend(copy.deepcopy(proof['incoming_links']))
        for ref in proof['new_refs']: workflows[ref['scope']].find('Nodes').append(copy.deepcopy(ref['node']))
        for binding in proof['bindings']: workflows[binding['scope']].find('ServiceLinks').append(copy.deepcopy(binding['node']))
        for route in proof['routes']:
            route['link'].find('SourcePort').set('NodeGuid', route['reference']['node'].get('Guid'))
        data[proof['module'] + '/Unit.xml'] = beautify.serialize(root)
    return state, data, [report(row) for row in state['proofs']]


def verify_inverse(state, actual_roots):
    from closed_context import clone_document
    restored = {module:clone_document(root) for module,root in actual_roots.items()}
    for proof in state['proofs']:
        root = restored[proof['module']]; workflows = beautify.workflows(root); wf = workflows[proof['scope']]
        for group in proof['groups']:
            actual = beautify.find_guid(wf, 'Nodes', group['guid'])
            require(actual is not None and boundary_split.normalized(actual) == boundary_split.normalized(group['node']), 'ACTUAL_CARRIER_CONTRACT')
            disposable_shell(actual)
            wf.find('Nodes').remove(actual)
        for ref in proof['new_refs']:
            flow = workflows.get(ref['scope']); require(flow is not None, 'REFERENCE_SCOPE_MISSING')
            actual = beautify.find_guid(flow, 'Nodes', ref['node'].get('Guid'))
            require(actual is not None and boundary_split.normalized(actual) == boundary_split.normalized(ref['node']), 'ACTUAL_REFERENCE_CONTRACT')
            disposable_shell(actual)
            flow.find('Nodes').remove(actual)
        for scope, path, expected in [(proof['scope'], 'Links', link) for link in proof['incoming_links']] + [
                (row['scope'], 'ServiceLinks', row['node']) for row in proof['bindings']]:
            actual = beautify.find_guid(workflows[scope], path, expected.get('Guid'))
            require(actual is not None and beautify.normalized(actual) == beautify.normalized(expected), 'ACTUAL_WIRED_ROUTE')
            disposable_shell(actual)
            workflows[scope].find(path).remove(actual)
        for route in proof['routes']:
            actual = beautify.find_guid(workflows[route['scope']], 'Links', route['link'].get('Guid'))
            require(actual is not None and beautify.endpoints(actual) == (route['reference']['node'].get('Guid'), route['edge'][1], route['edge'][2], route['edge'][3]), 'ACTUAL_CONSUMER_ROUTE')
            actual.find('SourcePort').set('NodeGuid', route['edge'][0])
        # Exact old shells/bindings were proved disposable before replacement;
        # all original computation/consumer/link payloads above come from actual.
        for ref in sorted(proof['references'], key=lambda ref: ref['position']):
            workflows[ref['scope']].find('Nodes').insert(ref['position'], copy.deepcopy(ref['node']))
        for ref in sorted(proof['references'], key=lambda ref: ref['binding_position']):
            workflows[ref['scope']].find('ServiceLinks').insert(ref['binding_position'], copy.deepcopy(ref['binding']))
    require(set(restored) == set(state['roots']), 'UNIT_COVERAGE')
    for module, expected in state['roots'].items():
        import module_inputs
        affected = {scope for proof in state['proofs'] if proof['module'] == module
                    for scope in {proof['scope'], *(route['scope'] for route in proof['routes'])}}
        for scope in affected:
            before = beautify.workflows(expected)[scope]; actual = beautify.workflows(restored[module]).get(scope)
            require(actual is not None, 'ACTUAL_SCOPE_MISSING')
            for tag in ('Nodes', 'ServiceNodes', 'Annotations'):
                for old in before.findall(tag + '/Item'):
                    current = beautify.find_guid(actual, tag, old.get('Guid'))
                    require(current is not None, 'ACTUAL_OBJECT_MISSING')
                    restore_proved_position(old, current)
        require(beautify.normalized(restored[module]) == beautify.normalized(expected)
                and beautify.document_envelope(restored[module]) == beautify.document_envelope(expected), 'INVERSE_ORIGINAL_PAYLOAD')
    return restored


def _copy_presentation_notes(node, expected):
    """Compare the carrier shape with its own, strictly presentation-only notes."""
    notes = node.find(INNER + '/Annotations')
    if notes is None:
        return
    geometry_fields = {'Left', 'Top', 'Width', 'Height'}
    whitespace = set(' \t\r\n')
    identities = set()
    for note in notes:
        guid = note.get('Guid')
        require(note.tag == 'Item' and guid and guid.strip() and identity_key(guid) not in identities
                and set(note.attrib) - geometry_fields == {'Guid', 'StyleNum', 'Text'}
                and note.get('StyleNum') in ('0', '1', '2', '3', '4', '5', '6')
                and not set((note.text or '') + (note.tail or '')) - whitespace, 'CARRIER_NOTE_SHAPE')
        position = beautify.position_element(note)
        flat = position is note and not len(note)
        nested = (position is not None and len(note) == 1 and position is note[0] and not len(position)
                  and set(position.attrib) <= geometry_fields and {'Width', 'Height'} <= set(position.attrib)
                  and not set((position.text or '') + (position.tail or '')) - whitespace)
        require(flat or nested, 'CARRIER_NOTE_POSITION')
        _, _, width, height = beautify.geometry(position)
        require(width > 0 and height > 0, 'CARRIER_NOTE_SIZE')
        identities.add(identity_key(guid))
    # The surrounding carrier context is still compared, including all
    # executable elements and attributes of the Annotations container.
    boundary_split.replace_children(expected.find(INNER + '/Annotations'), notes)


def is_carrier(node, *, allow_presentation_notes=False):
    """Recognize only exact native generated-style identity infrastructure."""
    if node is None or node.get('Visibility') != 'mvInternal' or node.find(INNER) is None:
        return False
    try:
        disposable_shell(node)
        inputs = node.findall('InputPorts/Item'); outputs = node.findall('OutputPorts/Item')
        require(1 <= len(inputs) == len(outputs) <= 4, 'PORT_LIMIT')
        ports = [(out.get('Guid'), incoming.get('Guid'), out.get('DisplayName') or out.get('Guid'),
                  transport.table_schema(node, out.get('Guid'))) for incoming, out in zip(inputs, outputs)]
        expected = carrier_node(node.get('Guid'), node.get('GlobalNodeID'), node.get('DisplayName'), ports)
        if allow_presentation_notes:
            _copy_presentation_notes(node, expected)
        return boundary_split.normalized(node) == boundary_split.normalized(expected)
    except (ValueError, TypeError, AttributeError):
        return False


def reference_wiring(producer, ref, flow):
    """Canonical native Ref shell, binding and ordinary table deliveries."""
    engine = ref.find('Component/Engine')
    if not ref.get('Guid') or engine is None or engine.get(beautify.XSI_TYPE) != 'TBGReferenceNodeComponentEngine':
        return None
    try:
        disposable_shell(ref)
        expected = module_ops.reference(producer, ref.get('Guid'))
    except ValueError:
        return None
    if identity_key(engine.get('GlobalNodeID')) == identity_key(producer.get('GlobalNodeID')):
        expected.find('Component/Engine').set('GlobalNodeID', engine.get('GlobalNodeID'))
    if ref.get('DisplayName') is not None:
        expected.set('DisplayName', ref.get('DisplayName'))
    if boundary_split.normalized(ref) != boundary_split.normalized(expected):
        return None
    guid = ref.get('Guid')
    edges = [(tag, link, edge) for tag in ('Links', 'ServiceLinks') for link in flow.findall(tag + '/Item')
             if (edge := beautify.endpoints(link)) and guid in (edge[0], edge[2])]
    bindings = [link for tag, link, edge in edges if tag == 'ServiceLinks' and edge[2] == guid]
    if len(bindings) != 1 or beautify.normalized(bindings[0]) != beautify.normalized(reference_binding(producer, ref, bindings[0].get('Guid'))):
        return None
    binding = bindings[0]
    try:
        disposable_shell(binding)
    except ValueError:
        return None
    targets = beautify.node_map(flow)
    ports = {port.get('Guid') for port in ref.findall('OutputPorts/Item')}
    outgoing = [link for tag, link, edge in edges if tag == 'Links' and edge[0] == guid and edge[1] in ports
                and beautify.valid_endpoints(targets, edge, 'Links')
                and beautify.port_info(targets[edge[2]], edge[3], 'Input')['kind'] == 'T']
    if len(edges) != len(outgoing) + 1 or not outgoing:
        return None
    return engine, binding, outgoing


def native_reference_proofs(roots, *, documented_carriers=()):
    """Exact native references to narrow, wired identity producers only.

    This is a semantic movement proof, not a claim that an arbitrary authored
    passthrough is source-bound generated infrastructure for quality purposes.
    """
    globals_index = identity_definitions(roots)
    records = []
    for module, root in roots.items():
        for scope, flow in beautify.workflows(root).items():
            for ref in flow.findall('Nodes/Item'):
                engine = ref.find('Component/Engine')
                if engine is None or engine.get(beautify.XSI_TYPE) != 'TBGReferenceNodeComponentEngine': continue
                targets = globals_index.get(identity_key(engine.get('GlobalNodeID')), [])
                if len(targets) != 1 or targets[0]['kind'] != 'workflow': continue
                target = targets[0]
                producer_module, producer_scope, producer = target['module'], target['scope'], target['node']
                producer_flow = beautify.workflows(roots[producer_module])[producer_scope]
                producer_location = (producer_module, beautify.scoped(producer_scope, producer.get('Guid')))
                if not is_carrier(producer, allow_presentation_notes=producer_location in documented_carriers):
                    continue
                try:
                    producer_identity = resolve_source_identity(roots, producer_module, beautify.scoped(producer_scope, producer.get('Guid')))['value']
                except ValueError:
                    continue
                wiring = reference_wiring(producer, ref, flow)
                if wiring is None: continue
                _, binding, outgoing = wiring
                good = True; feeds = []
                for port in producer.findall('InputPorts/Item'):
                    incoming = [link for link in producer_flow.findall('Links/Item') if (edge := beautify.endpoints(link)) and edge[2:] == (producer.get('Guid'), port.get('Guid'))]
                    if len(incoming) != 1: good = False; break
                    edge = beautify.endpoints(incoming[0]); source = beautify.node_map(producer_flow).get(edge[0])
                    try:
                        if edge[0] == boundary.GUID_INPUT_NODE:
                            import scope_input_projection
                            schema = scope_input_projection.input_schema(producer_flow, edge[1])
                            if source is not schema['input_node']: raise ValueError('InputNode identity differs')
                            columns = boundary.project_table_columns(schema['columns'])
                            basis = {'kind':'scoped_input', 'module':producer_module, 'scope':producer_scope, 'port':edge[1], 'schema_basis':schema['schema_basis']}
                        else:
                            columns = transport.table_schema(source, edge[1]); basis = {'kind':'ordinary_source'}
                        actual = beautify.find_guid(producer, 'Component/InputSockets', port.get('Guid')).findall('Socket/DataSource/ColumnDefs/Item')
                        if [beautify.normalized(c) for c in boundary.project_table_columns(actual)] != [beautify.normalized(c) for c in columns]: good = False
                        feeds.append({'link':incoming[0], 'source':source, 'port':edge[1], 'basis':basis})
                    except (ValueError, AttributeError, TypeError): good = False
                if not good: continue
                allowed = {(ref, 'Guid'), (engine, 'GlobalNodeID'), (binding.find('TargetPort'), 'NodeGuid')}
                allowed.update((link.find('SourcePort'), 'NodeGuid') for link in outgoing)
                try:
                    for document in roots.values(): boundary_split.identity_uses(document, {ref.get('Guid')}, allowed)
                except ValueError: continue
                records.append({'module': module, 'scope': scope, 'target': ref.get('Guid'), 'producer': producer,
                                'engine': engine, 'binding': binding, 'outgoing': outgoing,
                                'producer_module': producer_module, 'producer_scope': producer_scope,
                                'producer_identity':producer_identity, 'feeds':feeds})
    # A native link exemption must not accidentally classify an extra script or
    # opaque field that observes the same external global as locally declared.
    blocked = set()
    for global_id in {row['producer_identity'] for row in records}:
        uses = [row for row in records if row['producer_identity'] == global_id]
        producer = uses[0]['producer']
        allowed = {(producer, 'GlobalNodeID' if producer.get('GlobalNodeID') else 'Guid')}
        allowed.update((row['engine'], 'GlobalNodeID') for row in uses)
        allowed.update((row['binding'].find('SourcePort'), 'NodeGuid') for row in uses)
        if not producer.get('GlobalNodeID'):
            allowed.update((feed['link'].find('TargetPort'), 'NodeGuid') for row in uses for feed in row['feeds'])
        try:
            for document in roots.values(): boundary_split.identity_uses(document, {global_id}, allowed)
        except ValueError: blocked.add(global_id)
    return [row for row in records if row['producer_identity'] not in blocked]


def exact_cohorts(proof):
    """Partition used ports by their scoped consumer incidence, at most four."""
    incidence = {}
    for route in proof['routes']:
        incidence.setdefault(route['edge'][1], set()).add((route['scope'], route['edge'][2]))
    classes = {}
    for port in sorted(incidence):
        classes.setdefault(tuple(sorted(incidence[port])), []).append(port)
    return [ports[start:start + 4] for consumers, ports in sorted(classes.items())
            for start in range(0, len(ports), 4)]


def require_exact(proofs):
    for proof in proofs:
        expected = {frozenset(ports) for ports in exact_cohorts(proof)}
        require({frozenset(group['spec']['ports']) for group in proof['groups']} == expected,
                'EXACT_CONSUMER_COHORTS_REQUIRED')
        for ref in proof['new_refs']:
            needed = {route['edge'][1] for route in proof['routes'] if route['reference'] is ref}
            require({p.get('Guid') for p in ref['node'].findall('OutputPorts/Item')} == needed,
                    'EXACT_CONSUMER_REFERENCE_API_REQUIRED')


def demand_map(proofs):
    """All physical delivery occurrences; aliases keep both endpoint identities."""
    import hashlib
    import json
    result = []
    for proof in proofs:
        for route in proof['routes']:
            edge = route['edge']
            result.append({'module': proof['module'], 'scope': route['scope'], 'container': 'Links',
                'link': route['link'].get('Guid'), 'physical_source': list(edge[:2]),
                'target': list(edge[2:]),
                'resolved_source': [proof['module'], proof['id'], edge[1]],
                'payload_sha256': hashlib.sha256(json.dumps(beautify.normalized(route['link']), ensure_ascii=False, separators=(',', ':')).encode('utf8')).hexdigest()})
    return sorted(result, key=lambda row: (row['module'], row['scope'], row['container'], row['link']))


def _plan_exact_cohorts(source, sources):
    """Public offline planner. Returns existing carrier plan and immutable goal.

    sources contains module/id/fallback_basis rows. No XML is changed.
    Existing validate remains the authority for transport and source eligibility.
    """
    roots = beautify.load(source)[2]; rows = []
    for selected in sources:
        beautify.exact_keys(selected, ['module', 'id', 'fallback_basis'], ['module', 'id', 'fallback_basis'])
        module, source_id = selected['module'], selected['id']
        require(module in roots, 'UNKNOWN_SOURCE_IDENTITY')
        scope, _, guid = source_id.rpartition('/')
        flow = beautify.workflows(roots[module]).get(scope)
        node = beautify.find_guid(flow, 'Nodes', guid) if flow is not None else None
        require(node is not None, 'SOURCE_AMBIGUOUS')
        aliases = {identity_key(value) for value in (node.get('GlobalNodeID'), guid if not scope else None) if value}
        used = set()
        for current_scope, current in beautify.workflows(roots[module]).items():
            origins = {guid} if current_scope == scope else set()
            for ref in current.findall('Nodes/Item'):
                engine = ref.find('Component/Engine')
                if engine is not None and engine.get(beautify.XSI_TYPE) == 'TBGReferenceNodeComponentEngine' and identity_key(engine.get('GlobalNodeID')) in aliases:
                    origins.add(ref.get('Guid'))
            for link in current.findall('Links/Item'):
                edge = beautify.endpoints(link)
                if edge and edge[0] in origins: used.add(edge[1])
        ports = sorted(used)
        rows.append({**selected, 'groups': [{'id': 'cohort-' + str(i // 4), 'name': 'Consumer interface ' + str(i // 4 + 1),
                                           'ports': ports[i:i+4]} for i in range(0, len(ports), 4)]})
    plan = {'operation': 'carrier_projection', 'source_sha256': beautify.file_hash(source), 'carrier_projections': rows}
    initial = validate(source, plan)
    for row, proof in zip(rows, initial['proofs']):
        row['groups'] = [{'id': 'cohort-' + str(i), 'name': 'Consumer interface ' + str(i + 1), 'ports': ports}
                         for i, ports in enumerate(exact_cohorts(proof))]
    return plan


def plan_exact_consumer(source, sources):
    """Public read-only planner; return existing carrier plan and immutable goal.

    The discovery phase returns JSON only. Its parsed trees and initial proof
    leave scope before the independent final validation begins.
    """
    plan = _plan_exact_cohorts(source, sources)
    checked = validate(source, plan); require_exact(checked['proofs'])
    goal = {'source_sha256': plan['source_sha256'], 'sources': copy.deepcopy(sources), 'max_ports': 4,
            'mode': 'exact_consumer_fallback', 'demand_map': demand_map(checked['proofs'])}
    if any('/' in row['id'] for row in sources): goal['source_structure_policy'] = 'verified'
    return {'plan': plan, 'consumer_interface_goal': goal}
