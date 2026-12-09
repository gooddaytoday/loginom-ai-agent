"""Source-bound movement of existing native references into private consumers.

Only identity table inputs disappear. The actual reference, binding and original
inner deliveries move; the inverse never substitutes an original computation.
"""
import copy

import beautify
import boundary
import boundary_split
import carrier_projection as carrier
import dependencies
import module_inputs
import transport


INNER = carrier.INNER

# Index repeated UUID lookups. Smaller proofs scan the document directly.
_OWN_VIEW_INDEX_MIN_QUERIES = 4


def require(value, reason):
    if not value: raise ValueError('INTERNAL_INPUT_' + reason)


def shell_equal(expected, actual):
    """Permit native XML indentation only in a proved API shell template."""
    if actual is None: return False
    expected = copy.deepcopy(expected)
    boundary_split.align_shell_formatting(expected, actual, set())
    return beautify.normalized(expected) == beautify.normalized(actual)


def unique_containers(owner, tags):
    require(owner is not None and all(len(owner.findall(tag)) == 1 for tag in tags), 'AMBIGUOUS_NATIVE_CONTAINER')


def native_route_shell(link):
    """Only proved native delivery settings may be deleted or rewritten."""
    edge = beautify.endpoints(link)
    require(link.get('Guid') and edge is not None and all(edge), 'ROUTE_SHELL_CONTEXT')
    expected = beautify.link(link.get('Guid'), *edge)
    if 'DisplayName' in link.attrib: expected.set('DisplayName', link.get('DisplayName'))
    require(not set(link.tail or '') - set(' \t\r\n') and shell_equal(expected, link), 'ROUTE_SHELL_CONTEXT')
    return edge


def preserved_own_views(node, module, identity, index, documents, *, _identity_index=None):
    """Prove only unresolved declarations in the owner's unchanged native views.

    Complete package documents are mandatory: an index cannot prove that an
    otherwise unknown identity is absent from opaque or non-Unit XML payloads.
    The actual inverse compares the entire preserved ModelViews subtree.
    """
    if documents is None: return set()
    documents = tuple(documents)
    root = node.getroottree().getroot()
    require(any(document is root for document in documents), 'VIEW_PACKAGE_CONTEXT_REQUIRED')
    unit = node.find('Component/Engine/ModelUnit'); inner = unit.find('WorkFlow')
    views = unit.find('ModelViews')
    if views is None: return set()
    unique_containers(unit, ('ModelViews',))
    unique_containers(views, ('Nodes', 'Links'))
    require(not views.attrib and {child.tag for child in views} == {'Nodes', 'Links'}, 'VIEW_NATIVE_CONTEXT')
    viewers = views.findall('Nodes/Item'); links = views.findall('Links/Item')
    for items in (viewers, links):
        keys = [carrier.identity_key(item.get('Guid')) for item in items]
        require(all(keys) and len(set(keys)) == len(keys), 'VIEW_ID_COLLISION')
    # Viewer and workflow nodes occupy distinct native containers, but a route
    # must never be able to identify both with the same local Guid.
    inner_nodes = inner.findall('Nodes/Item')
    inner_ids = [carrier.identity_key(item.get('Guid')) for item in [*inner_nodes, *inner.findall('ServiceNodes/Item')]]
    require(not set(inner_ids) & {carrier.identity_key(item.get('Guid')) for item in viewers}, 'VIEW_ID_COLLISION')
    forbidden = {port.get('Guid') for port in node.findall('InputPorts/Item')}
    for service in inner.findall('ServiceNodes/Item'):
        if service.get('Guid') == boundary.GUID_INPUT_NODE:
            forbidden.update((service.get('Guid'), service.get('GlobalNodeID')))
            forbidden.update(port.get('Guid') for port in service.findall('OutputPorts/Item'))
    forbidden.discard(None); forbidden.discard('')
    if forbidden: boundary_split.identity_uses(views, forbidden)
    routes = []
    for link in links:
        edge = native_route_shell(link)
        producers = [item for item in inner_nodes if item.get('Guid') == edge[0]]
        targets = [item for item in viewers if item.get('Guid') == edge[2]]
        require(len(producers) == len(targets) == 1 and edge[0] != boundary.GUID_INPUT_NODE
                and producers[0].get('VendorGuid') != boundary.VENDOR_INPUT_NODE, 'VIEW_ROUTE_CONTEXT')
        kinds = []
        for owner, port, direction in ((producers[0], edge[1], 'Output'), (targets[0], edge[3], 'Input')):
            unique_containers(owner, (direction + 'Ports',))
            paths = [direction + 'Ports']
            # Other preserved viewers may consume derived native nodes whose
            # sockets live in their unchanged vendor definitions. Only the own
            # GlobalNodeID declaration receives this local typed exemption.
            if targets[0].get('GlobalNodeID'):
                unique_containers(owner, ('Component',))
                unique_containers(owner.find('Component'), (direction + 'Sockets',))
                paths.append('Component/' + direction + 'Sockets')
            for path in paths:
                rows = [item for item in owner.findall(path + '/Item')
                        if carrier.identity_key(item.get('Guid')) == carrier.identity_key(port)]
                require(len(rows) == 1 and rows[0].get('Guid') == port, 'VIEW_PORT_CONTEXT')
            if targets[0].get('GlobalNodeID'):
                socket_item = beautify.find_guid(owner, 'Component/' + direction + 'Sockets', port)
                unique_containers(socket_item, ('Socket',))
                kinds.append(beautify.port_info(owner, port, direction)['kind'])
        if kinds: require(kinds[0] is not None and kinds[0] == kinds[1], 'VIEW_PORT_TYPE_CONTEXT')
        routes.append(edge)
    require(all(sum(edge[2] == viewer.get('Guid') for edge in routes) == 1 for viewer in viewers), 'VIEW_ROUTE_CARDINALITY')
    # Allocate only at the repeated package-query boundary, after native guards.
    # Documents were consumed above in the original order. Malformed collections
    # keep the scanner's original failure, rather than failing in a constructor.
    queries = sum(bool(boundary_split._UUID_OCCURRENCE.fullmatch(viewer.get('GlobalNodeID') or ''))
                  for viewer in viewers)
    if (_identity_index is None and queries >= _OWN_VIEW_INDEX_MIN_QUERIES
            and all(isinstance(document, beautify.etree._Element) for document in documents)):
        with boundary_split._IdentityUseIndex(documents) as identity_index:
            return _preserved_own_view_observations(viewers, root, module, identity, index, documents, identity_index)
    return _preserved_own_view_observations(viewers, root, module, identity, index, documents, _identity_index)


def _preserved_own_view_observations(viewers, root, module, identity, index, documents, _identity_index):
    tree = root.getroottree(); proved = set()
    scope, _, guid = identity.rpartition('/')
    owner = {'module': module, 'scope': scope, 'id': identity, 'guid': guid, 'kind': 'workflow'}
    for viewer in viewers:
        global_id = viewer.get('GlobalNodeID')
        if not global_id: continue
        # No known identity, duplicate declaration or opaque use anywhere in the
        # package may turn this own definition into an unresolved target guess.
        for document in documents:
            check = _identity_index.identity_uses if _identity_index is not None else boundary_split.identity_uses
            check(document, {global_id}, {(viewer, 'GlobalNodeID')})
        path = tree.getpath(viewer) + '/@GlobalNodeID'
        observations = [row for row in index['observations'] if row['xml_path'] == path
                        and row['consumer'].get('module') == module]
        if (len(observations) == 1 and observations[0]['status'] == 'unresolved'
            and observations[0]['dependency_type'] == 'catalog_view' and not observations[0]['targets']
            and observations[0]['consumer'] == owner):
            # The path is derived from this actual direct Item and exact key;
            # the value above is read from that same element, never from a hint.
            proved.add(path)
    return proved


def private_consumer(node, module, identity, index, *, documents=None, _identity_index=None):
    unique_containers(node, ('Component', 'InputPorts', 'OutputPorts', 'ServiceInputPorts', 'ServiceOutputPorts'))
    component = node.find('Component'); engine = node.find('Component/Engine')
    unique_containers(component, ('InputSockets', 'OutputSockets', 'Engine'))
    unique_containers(engine, ('ModelUnit',))
    unit = node.find('Component/Engine/ModelUnit'); inner = node.find(INNER)
    unique_containers(unit, ('WorkFlow',))
    require(node.get('VendorGuid') == boundary.VENDOR_SUBMODEL and not beautify.raw_inherited_context(node)
            and node.get('Visibility') in (None, 'mvPrivate') and node.get('AccessModifier') in (None, 'amPrivate', 'private')
            and not node.get('PublishedName') and not node.get('Name') and node.get('IsDerivedVendor') != 'true'
            and component is not None and not component.attrib and engine is not None
            and dict(engine.attrib) == {beautify.XSI_TYPE: 'TBGModelGenericComponentEngine'}
            and len(engine) == 1 and unit is not None and not unit.attrib and inner is not None and not inner.attrib
            and {child.tag for child in component} == {'InputSockets', 'OutputSockets', 'Engine'}
            and {child.tag for child in unit} <= {'WorkFlow', 'Vendors', 'ModelViews', 'Connections'}
            and {child.tag for child in inner} <= {'Nodes', 'Links', 'ServiceNodes', 'ServiceLinks', 'Annotations'},
            'PRIVATE_MATERIALIZED_CONSUMER_REQUIRED')
    # Only the removed OUTER API changes. Child publication/reuse/catalogs keep
    # their exact scope and payload, and must not be mistaken for outer reuse.
    # A collision may make the generic observation resolved; prove own
    # declarations before branching on status, so it cannot bypass uniqueness.
    own_views = (preserved_own_views(node, module, identity, index, documents, _identity_index=_identity_index)
                 if documents is not None and unit.findall('ModelViews/Nodes/Item[@GlobalNodeID]') else None)
    for observation in index['observations']:
        outer = [target for target in observation['targets'] if target.get('module') == module
                 and target.get('kind') == 'workflow' and target.get('id') == identity]
        require(not outer, 'OUTER_CONSUMER_OBSERVED_OR_REUSED')
        if observation['status'] != 'resolved':
            owner = observation['consumer']
            if owner.get('module') == module and owner.get('id') == identity:
                if own_views is None: own_views = preserved_own_views(node, module, identity, index, documents, _identity_index=_identity_index)
                require(observation['xml_path'] in own_views and observation['status'] == 'unresolved'
                        and observation['dependency_type'] == 'catalog_view' and not observation['targets']
                        and owner == {'module': module, 'scope': identity.rpartition('/')[0], 'id': identity,
                                      'guid': identity.rpartition('/')[2], 'kind': 'workflow'},
                        'UNKNOWN_CONSUMER_CONTEXT')
    return inner


def scope_identities(flow):
    unique_containers(flow, ('Nodes', 'Links', 'ServiceNodes', 'ServiceLinks', 'Annotations'))
    for paths in [('Nodes', 'ServiceNodes'), tuple(beautify.LINK_CONTAINERS)]:
        values = [carrier.identity_key(item.get('Guid')) for path in paths for item in flow.findall(path + '/Item')]
        require(all(values) and len(set(values)) == len(values), 'SCOPED_ID_COLLISION')


def input_node_shell(inner):
    nodes = inner.findall("ServiceNodes/Item[@Guid='" + boundary.GUID_INPUT_NODE + "']")
    require(len(nodes) == 1, 'INPUT_NODE_REQUIRED')
    node = nodes[0]; expected = boundary.build_input_node([], 'proof-only')
    for path in ('OutputPorts', 'Component/OutputSockets'):
        actual = node.find(path)
        require(actual is not None, 'INPUT_NODE_CONTEXT')
        expected.find(path)[:] = [copy.deepcopy(item) for item in actual]
    if node.get('GlobalNodeID') is None: expected.attrib.pop('GlobalNodeID', None)
    else: expected.set('GlobalNodeID', node.get('GlobalNodeID'))
    if node.find('Position') is not None:
        position = node.find('Position')
        require(set(position.attrib) <= {'Left', 'Top', 'Width', 'Height'} and not len(position)
                and position.text is None, 'INPUT_NODE_POSITION_CONTEXT')
        expected.append(copy.deepcopy(position))
    boundary.adapt_native_service_template(expected, node)
    require(shell_equal(expected, node), 'INPUT_NODE_UNKNOWN_CONTEXT')


def input_proof(consumer, inner, producer, link, flow):
    edge = native_route_shell(link); port = edge[3]
    require(sum(beautify.endpoints(item) is not None and beautify.endpoints(item)[2:] == edge[2:]
                for item in flow.findall('Links/Item')) == 1, 'INPUT_CARDINALITY')
    services = inner.findall("ServiceNodes/Item[@Guid='" + boundary.GUID_INPUT_NODE + "']")
    require(len(services) == 1, 'INPUT_NODE_REQUIRED')
    input_node = services[0]
    require(input_node.get('VendorGuid') == boundary.VENDOR_INPUT_NODE and input_node.find('Component') is not None
            and input_node.find('Component').get(beautify.XSI_TYPE) == 'TBGModelInputComponent', 'INPUT_NODE_CONTEXT')
    elements = []
    for owner, path in [(consumer, 'InputPorts'), (consumer, 'Component/InputSockets'),
                        (input_node, 'OutputPorts'), (input_node, 'Component/OutputSockets')]:
        rows = [item for item in owner.findall(path + '/Item') if carrier.identity_key(item.get('Guid')) == carrier.identity_key(port)]
        require(len(rows) == 1 and rows[0].get('Guid') == port, 'INPUT_ELEMENTS_MISSING_OR_DUPLICATE')
        elements.append((path, rows[0].getparent().index(rows[0]), rows[0]))
    columns = transport.table_schema(producer, edge[1]); label = elements[0][2].get('DisplayName')
    require(isinstance(label, str), 'INPUT_API_CONTEXT')
    expected_port = beautify.etree.Element('Item', Guid=port, DisplayName=label)
    require(shell_equal(expected_port, elements[0][2]) and shell_equal(expected_port, elements[2][2]), 'INPUT_API_CONTEXT')
    socket = elements[1][2]; actual_columns = socket.findall('Socket/DataSource/ColumnDefs/Item')
    # Native SyncThroughColumns=true with an empty ColumnDefs is a dynamic
    # full-table identity. Explicit columns must equal the authoritative feed.
    expected_socket = boundary.build_full_socket_item(port, label, 'T', columns if actual_columns else [])
    require(shell_equal(expected_socket, socket), 'INPUT_NOT_FULL_IDENTITY_T')
    expected_marker = boundary.build_marker_socket_item(port, label, 'T', columns)
    marker = elements[3][2]
    # Both native marker serializations are supported; neither carries mapping.
    marker_socket = marker.find('Socket')
    require(marker_socket is not None and marker_socket.get('Virgin') in (None, 'true'), 'INPUT_MARKER_CONTEXT')
    if marker_socket.get('Virgin') is None: expected_marker.find('Socket').attrib.pop('Virgin', None)
    else: expected_marker.find('Socket').set('Virgin', 'true')
    require(shell_equal(expected_marker, marker), 'INPUT_MARKER_CONTEXT')
    uses = [item for item in inner.findall('Links/Item') if (route := beautify.endpoints(item))
            and route[:2] == (boundary.GUID_INPUT_NODE, port)]
    require(uses, 'INPUT_UNUSED')
    for use in uses:
        require(beautify.valid_endpoints(beautify.node_map(inner), native_route_shell(use), 'Links'), 'INPUT_ROUTE_CONTEXT')
    require(not any(boundary.GUID_INPUT_NODE in (element.get('NodeGuid'),) for item in inner.findall('ServiceLinks/Item')
                    for element in item.iter()), 'INPUT_CONTROL_OBSERVATION')
    # Shared InputNode service Guids are scoped. Authorize each typed native
    # declaration and each ordinary source endpoint individually, including
    # children whose own input services remain unchanged in the same scope.
    input_uses = set()
    for unit, _ in dependencies.unit_scopes(consumer.getroottree().getroot()):
        child_flow = unit.find('WorkFlow')
        if child_flow is None: continue
        if child_flow is not inner and consumer not in child_flow.iterancestors(): continue
        service = beautify.find_guid(child_flow, 'ServiceNodes', boundary.GUID_INPUT_NODE)
        if service is not None and service.get('VendorGuid') == boundary.VENDOR_INPUT_NODE:
            input_uses.add((service, 'Guid'))
        for route in child_flow.findall('Links/Item'):
            endpoints = beautify.endpoints(route)
            if endpoints and endpoints[0] == boundary.GUID_INPUT_NODE and beautify.valid_endpoints(beautify.node_map(child_flow), endpoints, 'Links'):
                input_uses.add((route.find('SourcePort'), 'NodeGuid'))
    boundary_split.identity_uses(consumer, {boundary.GUID_INPUT_NODE}, input_uses)
    allowed = {(element, 'Guid') for _, _, element in elements}
    allowed.update((use.find('SourcePort'), 'PortGuid') for use in uses)
    # Identity uses anywhere in the package are checked by validate below.
    return {'input': port, 'source_port': edge[1], 'link': link, 'link_index': flow.find('Links').index(link),
            'elements': elements, 'uses': uses, 'allowed': allowed, 'columns': columns}


def prove_delivery_retirement(roots, extra, proofs):
    """Reject observers before removing links; local declarations stay scoped.

    Only a real native ordinary Link's own Guid is permitted. No containing
    subtree, unknown attribute, text or serialized lookalike receives a waiver.
    The other route's computation is unchanged and need not be interpreted.
    """
    retired = {row['link'].get('Guid') for proof in proofs for row in proof['inputs']}
    if not retired: return
    keys = {carrier.identity_key(value) for value in retired}; allowed = set()
    for root in roots.values():
        for unit, _ in dependencies.unit_scopes(root):
            flow = unit.find('WorkFlow')
            for link in flow.findall('Links/Item'):
                if carrier.identity_key(link.get('Guid')) not in keys: continue
                require(dependencies.native_workflow_owner(flow)
                        and len(flow.findall('Links')) == 1 and not flow.find('Links').attrib,
                        'RETIRED_LINK_NATIVE_SCOPE_REQUIRED')
                edge = native_route_shell(link)
                require(sum(carrier.identity_key(item.get('Guid')) == carrier.identity_key(link.get('Guid'))
                            for path in beautify.LINK_CONTAINERS for item in flow.findall(path + '/Item')) == 1,
                        'RETIRED_LINK_SCOPED_DECLARATION_REQUIRED')
                for guid, port, direction in ((edge[0], edge[1], 'Output'), (edge[2], edge[3], 'Input')):
                    nodes = [item for path in beautify.NODE_CONTAINERS for item in flow.findall(path + '/Item')
                             if carrier.identity_key(item.get('Guid')) == carrier.identity_key(guid)]
                    require(len(nodes) == 1 and nodes[0].get('Guid') == guid
                            and len(nodes[0].findall(direction + 'Ports')) == 1, 'RETIRED_LINK_ENDPOINT_REQUIRED')
                    container = nodes[0].getparent(); api = nodes[0].find(direction + 'Ports')
                    require(len(flow.findall(container.tag)) == 1 and not container.attrib
                            and all(item.tag == 'Item' for item in container) and not api.attrib
                            and all(item.tag == 'Item' for item in api), 'RETIRED_LINK_ENDPOINT_REQUIRED')
                    ports = [item for item in nodes[0].findall(direction + 'Ports/Item')
                             if carrier.identity_key(item.get('Guid')) == carrier.identity_key(port)]
                    require(len(ports) == 1 and ports[0].get('Guid') == port
                            and set(ports[0].attrib) <= {'Guid', 'Name', 'DisplayName'} and not len(ports[0])
                            and not (set((ports[0].text or '') + (ports[0].tail or '')) - set(' \t\r\n')),
                            'RETIRED_LINK_ENDPOINT_REQUIRED')
                allowed.add((link, 'Guid'))
    for document in [*roots.values(), *extra.values()]:
        boundary_split.identity_uses(document, retired, allowed)


def direct_selection(row):
    deliveries = row.get('deliveries', [])
    groups = row.get('delivery_groups', [])
    require(isinstance(deliveries, list)
            and all(isinstance(value, str) and value for value in deliveries), 'UNIQUE_DELIVERIES_REQUIRED')
    require(isinstance(groups, list), 'DELIVERY_GROUPS_REQUIRED')
    selected = [([delivery], None) for delivery in deliveries]
    for group in groups:
        beautify.exact_keys(group, ['deliveries', 'name'], ['deliveries', 'name'])
        members, name = group['deliveries'], group['name']
        require(isinstance(members, list) and 2 <= len(members) <= 4
                and all(isinstance(value, str) and value for value in members), 'DELIVERY_GROUP_SIZE')
        require(isinstance(name, str) and name.strip() and len(name) <= 256, 'DELIVERY_GROUP_NAME')
        selected.append((members, name))
    all_deliveries = [delivery for members, _ in selected for delivery in members]
    require(len(set(all_deliveries)) == len(all_deliveries), 'UNIQUE_DELIVERIES_REQUIRED')
    return selected


def prove_direct_delivery(flow, consumer, inner, delivery):
    links = [link for link in flow.findall('Links/Item') if carrier.identity_key(link.get('Guid')) == carrier.identity_key(delivery)]
    require(len(links) == 1 and links[0].get('Guid') == delivery, 'EXACT_DIRECT_DELIVERY_REQUIRED')
    link = links[0]
    edge = native_route_shell(link)
    require(edge[2] == consumer.get('Guid'), 'DIRECT_CONSUMER_REQUIRED')
    producers = [node for node in flow.findall('Nodes/Item') if node.get('Guid') == edge[0]]
    require(len(producers) == 1 and edge[0] != edge[2], 'ORDINARY_DIRECT_PRODUCER_REQUIRED')
    producer = producers[0]
    require(producer.find('Component/Engine/ModelUnit/WorkFlow') is not None
            or producer.find('Component/Engine') is not None
            and producer.find('Component/Engine').get(beautify.XSI_TYPE) != 'TBGReferenceNodeComponentEngine',
            'DIRECT_REFERENCE_USE_REFERENCES_SELECTOR')
    return producer, input_proof(consumer, inner, producer, link, flow)


def build_direct_carrier(proof, routes, name, source_sha, occupied):
    import modules

    delivery_ids = tuple(item['link'].get('Guid') for _, item in routes)
    singleton = len(routes) == 1
    identity = (source_sha, proof['module'], proof['consumer'],
                delivery_ids[0] if singleton else delivery_ids,
                'direct-private-input' if singleton else 'direct-private-input-group')
    ids = {kind: boundary.new_guid(*identity, kind) for kind in ('carrier', 'global', 'reference', 'binding')}
    deliveries = []
    ports = []
    for producer, item in routes:
        original_link = item['link'].get('Guid')
        route_identity = identity if singleton else (*identity, original_link)
        route_ids = {kind: boundary.new_guid(*route_identity, kind) for kind in ('feed', 'input', 'output')}
        label = item['elements'][0][2].get('DisplayName')
        producer_guid, source_port = producer.get('Guid'), item['source_port']
        columns = item['columns']
        ports.append((route_ids['output'], route_ids['input'], label, columns))
        deliveries.append({'ids': route_ids, 'original_link': original_link, 'columns': columns,
            'source': {'module': proof['module'], 'scope': proof['scope'], 'node': producer_guid, 'port': source_port},
            'feed': beautify.link(route_ids['feed'], producer_guid, source_port, ids['carrier'], route_ids['input']),
            'input': item['input'], 'uses': item['uses']})
        item.update(reference=ids['reference'], source_port=route_ids['output'], generated=True)
    identities = [*ids.values(), *(value for row in deliveries for value in row['ids'].values())]
    keys = {carrier.identity_key(value) for value in identities}
    require(len(keys) == len(identities) and not occupied & keys, 'GENERATED_ID_COLLISION')
    occupied.update(keys)
    node = carrier.carrier_node(ids['carrier'], ids['global'], name if name is not None else ports[0][2], ports)
    ref = modules.reference(node, ids['reference'])
    return {'ids': ids, 'carrier': node, 'reference': ref,
            'binding': carrier.reference_binding(node, ref, ids['binding']), 'deliveries': deliveries}


def check_retired_port(roots, documents, consumer, port, allowed, *, scoped=False):
    """Use complete local table routes for independent repeated boundary identifiers."""
    def check(proved):
        for document in documents:
            boundary_split.identity_uses(document, {port}, proved)
    try:
        check(allowed)
        return []
    except ValueError as error:
        if not scoped or str(error) != 'SPLIT_EXTERNAL_IDENTITY_USE':
            raise

    import interface_api
    from closed_context import xml_whitespace

    def native_collections(flow, tags):
        for tag in tags:
            items = flow.findall(tag)
            if (len(items) != 1 or items[0].attrib or not xml_whitespace(items[0].text)
                    or not xml_whitespace(items[0].tail) or any(item.tag != 'Item' for item in items[0])):
                return False
        return True

    aliases = []
    proved = set(allowed)
    port_key = carrier.identity_key(port)
    for module, root in roots.items():
        table = beautify.workflows(root)
        for scope, parent in table.items():
            adjacent = beautify.node_map(parent)
            for owner in parent.findall('Nodes/Item'):
                if owner is consumer or not any(
                    carrier.identity_key(candidate.get('Guid')) == port_key
                    for candidate in owner.findall('InputPorts/Item')
                ):
                    continue
                address = beautify.scoped(scope, owner.get('Guid'))
                inner = table.get(address)
                if (inner is None or inner is not owner.find(INNER) or not dependencies.native_workflow_owner(inner)
                        or not native_collections(parent, ('Nodes', 'Links'))
                        or not native_collections(inner, ('Nodes', 'ServiceNodes', 'Links', 'ServiceLinks'))
                        or interface_api.materialized(owner) is None):
                    continue
                links = [link for link in parent.findall('Links/Item')
                         if (edge := beautify.endpoints(link)) and edge[2:] == (owner.get('Guid'), port)]
                if len(links) != 1:
                    continue
                link = links[0]
                producer = adjacent.get(beautify.endpoints(link)[0])
                if producer is None:
                    continue
                try:
                    scope_identities(parent)
                    scope_identities(inner)
                    input_node_shell(inner)
                    witness = input_proof(owner, inner, producer, link, parent)
                except ValueError:
                    continue
                proved.update(witness['allowed'])
                proved.add((link.find('TargetPort'), 'PortGuid'))
                aliases.append({'module': module, 'scope': address, 'input': port, 'uses': len(witness['allowed']) + 1})
    check(proved)
    return aliases


def validate(source, plan):
    beautify.exact_keys(plan, ['operation', 'source_sha256', 'input_internalizations'],
                        ['operation', 'source_sha256', 'input_internalizations'])
    require(plan['operation'] == 'input_internalization', 'OPERATION_REQUIRED')
    require(plan['source_sha256'] == beautify.file_hash(source), 'STALE_SOURCE')
    rows = plan['input_internalizations']; require(isinstance(rows, list) and rows, 'SELECTION_REQUIRED')
    infos, data, roots = beautify.load(source)
    extra = {name: beautify.parse_xml(payload) for name, payload in data.items() if name.lower().endswith('.xml')
             and not name.endswith('/Unit.xml')}
    index = dependencies.build(roots, extra)
    native = {(row['module'], row['scope'], row['target']): row for row in carrier.native_reference_proofs(roots)}
    documents = [*roots.values(), *extra.values()]
    proofs = []; selected = set(); consumers = set(); inputs = set()
    occupied = None
    for row in rows:
        beautify.exact_keys(row, ['module', 'consumer', 'references', 'deliveries', 'delivery_groups', 'allow_scoped_port_aliases'], ['module', 'consumer'])
        scoped = row.get('allow_scoped_port_aliases', False)
        require('allow_scoped_port_aliases' not in row or scoped is True, 'SCOPED_PORT_MODE')
        module, cid = row['module'], row['consumer']
        require(isinstance(module, str) and module in roots and isinstance(cid, str) and cid
                and (module, cid) not in consumers, 'SCOPED_CONSUMER_REQUIRED')
        scope, _, consumer_guid = cid.rpartition('/')
        consumers.add((module, cid)); flow = beautify.workflows(roots[module]).get(scope)
        require(flow is not None, 'CONSUMER_SCOPE_MISSING'); unique_containers(flow.getparent(), ('WorkFlow',))
        consumer = beautify.find_guid(flow, 'Nodes', consumer_guid); require(consumer is not None, 'CONSUMER_MISSING')
        inner = private_consumer(consumer, module, cid, index, documents=documents)
        scope_identities(flow); scope_identities(inner); input_node_shell(inner)
        refs = row.get('references', []); direct = direct_selection(row)
        require(refs or direct, 'UNIQUE_DELIVERIES_REQUIRED')
        require(isinstance(refs, list) and all(isinstance(ref, str) and ref
                                         and ref.rpartition('/')[0] == scope for ref in refs)
                                         and len(set(refs)) == len(refs), 'UNIQUE_SAME_SCOPE_REFERENCES_REQUIRED')
        proof = {'module': module, 'consumer': cid, 'scope': scope, 'consumer_guid': consumer_guid, 'references': [], 'generated': [], 'inputs': [], 'scoped_port_aliases': [],
                 'input_api': [port.get('Guid') for port in consumer.findall('InputPorts/Item')],
                 'output_api': [port.get('Guid') for port in consumer.findall('OutputPorts/Item')]}
        for rid in refs:
            local_ref = rid.rpartition('/')[2]
            key = (module, scope, local_ref)
            require(key not in selected and key in native, 'NATIVE_REFERENCE_REQUIRED'); selected.add(key)
            record = native[key]; ref = beautify.find_guid(flow, 'Nodes', local_ref)
            require(record['producer_module'] == module, 'SAME_UNIT_CARRIER_REQUIRED')
            require(all(beautify.endpoints(link)[2] == consumer_guid for link in record['outgoing']), 'REFERENCE_SHARED')
            require(not any(carrier.identity_key(n.get('Guid')) == carrier.identity_key(local_ref) for n in [*inner.findall('Nodes/Item'), *inner.findall('ServiceNodes/Item')]), 'SCOPED_ID_COLLISION')
            binding = record['binding']
            require(not any(carrier.identity_key(item.get('Guid')) == carrier.identity_key(binding.get('Guid')) for tag in beautify.LINK_CONTAINERS
                            for item in inner.findall(tag + '/Item')), 'BINDING_ID_COLLISION')
            identities = {local_ref, ref.get('GlobalNodeID')} - {None, ''}
            allowed = {(ref, 'Guid'), (ref, 'GlobalNodeID'), (binding.find('TargetPort'), 'NodeGuid')}
            allowed.update((link.find('SourcePort'), 'NodeGuid') for link in record['outgoing'])
            for document in [*roots.values(), *extra.values()]: boundary_split.identity_uses(document, identities, allowed)
            proof['references'].append({'node': ref, 'binding': binding, 'position': flow.find('Nodes').index(ref),
                                        'binding_position': flow.find('ServiceLinks').index(binding)})
            for link in record['outgoing']:
                item = input_proof(consumer, inner, record['producer'], link, flow)
                require((module, cid, item['input']) not in inputs, 'INPUT_CARDINALITY'); inputs.add((module, cid, item['input']))
                item['reference'] = local_ref
                # Outer target is the last allowed use of this disappearing API.
                allowed_input = item['allowed'] | {(link.find('TargetPort'), 'PortGuid')}
                proof['scoped_port_aliases'].extend(check_retired_port(roots, documents, consumer, item['input'], allowed_input, scoped=scoped))
                proof['inputs'].append(item)
        for deliveries, name in direct:
            routes = [prove_direct_delivery(flow, consumer, inner, delivery) for delivery in deliveries]
            require(all(producer is routes[0][0] for producer, _ in routes), 'SAME_PRODUCER_REQUIRED')
            require(len({item['source_port'] for _, item in routes}) == len(routes), 'DISTINCT_OUTPUTS_REQUIRED')
            for _, item in routes:
                key = (module, cid, item['input'])
                require(key not in inputs, 'INPUT_CARDINALITY'); inputs.add(key)
                allowed = item['allowed'] | {(item['link'].find('TargetPort'), 'PortGuid')}
                proof['scoped_port_aliases'].extend(check_retired_port(roots, documents, consumer, item['input'], allowed, scoped=scoped))
                proof['inputs'].append(item)
            if occupied is None:
                occupied = {carrier.identity_key(value) for document in documents
                            for element in document.iter() for value in element.attrib.values()}
            proof['generated'].append(build_direct_carrier(proof, routes, name, plan['source_sha256'], occupied))
        proofs.append(proof)
    prove_delivery_retirement(roots, extra, proofs)
    import source_restructures
    contexts = source_restructures.prove_inverse_context(source, roots,
        {(proof['module'], scope) for proof in proofs for scope in (proof['scope'], proof['consumer'])})
    return {'infos': infos, 'data': data, 'roots': roots, 'proofs': proofs, 'vendor_contexts': contexts,
            'original_objects': dependencies.object_locations(roots, include_notes=True)}


def report(proof):
    generated_deliveries = []
    for holder in proof['generated']:
        for route in holder['deliveries']:
            ids = {**holder['ids'], **route['ids']}
            generated_deliveries.append({'delivery': route['original_link'], 'source_endpoint': route['source'],
                **{key: ids[key] for key in ('carrier', 'global', 'reference', 'feed', 'binding', 'input', 'output')}})
    return {'operation': 'input_internalization', 'module': proof['module'], 'consumer': proof['consumer'],
            'source_scope': proof['scope'], 'target_scope': proof['consumer'], 'same_source_directory_required': False,
            **({'scoped_port_aliases': proof['scoped_port_aliases']} if proof['scoped_port_aliases'] else {}),
            'inverse_contract': True, 'references': [beautify.scoped(proof['scope'], row['node'].get('Guid')) for row in proof['references']],
            'generated_deliveries': generated_deliveries,
            'consumed_inputs': [row['input'] for row in proof['inputs']],
            'consumer_api_before': {'inputs': proof['input_api'], 'outputs': proof['output_api']},
            'consumer_api_after': {'inputs': [port for port in proof['input_api'] if port not in {row['input'] for row in proof['inputs']}],
                                   'outputs': proof['output_api']},
            'routes': [{'link': row['link'].get('Guid'), 'consumer_input': row['input'], 'reference': beautify.scoped(proof['consumer'] if 'generated' in row else proof['scope'], row['reference']),
                        'reference_output': row['source_port'], 'inner_uses': [
                            {'link': use.get('Guid'), 'target': beautify.endpoints(use)[2],
                             'target_id': beautify.scoped(proof['consumer'], beautify.endpoints(use)[2]), 'target_port': beautify.endpoints(use)[3]}
                            for use in row['uses']]} for row in proof['inputs']]}


def rebuild(source, plan):
    state = validate(source, plan); data = dict(state['data']); reports = [report(proof) for proof in state['proofs']]
    for proof in state['proofs']:
        flow = beautify.workflows(state['roots'][proof['module']])[proof['scope']]
        consumer = beautify.find_guid(flow, 'Nodes', proof['consumer_guid']); inner = consumer.find(INNER)
        for row in proof['references']:
            inner.find('Nodes').append(row['node']); inner.find('ServiceLinks').append(row['binding'])
        for row in proof['generated']:
            flow.find('Nodes').append(row['carrier'])
            flow.find('Links').extend(route['feed'] for route in row['deliveries'])
            inner.find('Nodes').append(row['reference']); inner.find('ServiceLinks').append(row['binding'])
        for row in proof['inputs']:
            for use in row['uses']:
                use.find('SourcePort').set('NodeGuid', row['reference']); use.find('SourcePort').set('PortGuid', row['source_port'])
            for _, _, element in row['elements']: element.getparent().remove(element)
            row['link'].getparent().remove(row['link'])
        data[proof['module'] + '/Unit.xml'] = beautify.serialize(state['roots'][proof['module']])
    return state, data, reports


def verify_inverse(state, actual_roots):
    restored = copy.deepcopy(actual_roots); insertions = []
    for proof in state['proofs']:
        require(proof['module'] in restored, 'UNIT_MISSING')
        flow = beautify.workflows(restored[proof['module']]).get(proof['scope'])
        require(flow is not None, 'ACTUAL_PARENT_SCOPE_MISSING'); consumer = beautify.find_guid(flow, 'Nodes', proof['consumer_guid'])
        require(consumer is not None, 'ACTUAL_CONSUMER_MISSING'); inner = consumer.find(INNER)
        require(inner is not None, 'ACTUAL_CONSUMER_CONTEXT')
        input_node = beautify.find_guid(inner, 'ServiceNodes', boundary.GUID_INPUT_NODE)
        require(input_node is not None, 'ACTUAL_INPUT_NODE_MISSING')
        for row in proof['references']:
            ref = beautify.find_guid(inner, 'Nodes', row['node'].get('Guid'))
            binding = beautify.find_guid(inner, 'ServiceLinks', row['binding'].get('Guid'))
            require(ref is not None and binding is not None and boundary_split.normalized(ref) == boundary_split.normalized(row['node'])
                    and beautify.normalized(binding) == beautify.normalized(row['binding']), 'ACTUAL_REFERENCE_OR_BINDING_CHANGED')
            require(beautify.find_guid(flow, 'Nodes', ref.get('Guid')) is None
                    and beautify.find_guid(flow, 'ServiceLinks', binding.get('Guid')) is None, 'OLD_REFERENCE_REAPPEARED')
            insertions.extend([(flow.find('Nodes'), row['position'], ref), (flow.find('ServiceLinks'), row['binding_position'], binding)])
        for row in proof['generated']:
            generated = [(flow, 'Nodes', 'carrier', row['carrier']),
                         *((flow, 'Links', 'feed', route['feed']) for route in row['deliveries']),
                         (inner, 'Nodes', 'reference', row['reference']),
                         (inner, 'ServiceLinks', 'binding', row['binding'])]
            for owner, path, kind, expected in generated:
                actual = beautify.find_guid(owner, path, expected.get('Guid'))
                require(actual is not None and boundary_split.normalized(actual) == boundary_split.normalized(expected),
                        'ACTUAL_GENERATED_' + kind.upper() + '_CHANGED')
                actual.getparent().remove(actual)
        for row in proof['inputs']:
            require(beautify.find_guid(flow, 'Links', row['link'].get('Guid')) is None, 'OLD_DELIVERY_REAPPEARED')
            for use in row['uses']:
                current = beautify.find_guid(inner, 'Links', use.get('Guid'))
                require(current is not None and beautify.endpoints(current)[:2] == (row['reference'], row['source_port']), 'ACTUAL_INNER_ROUTE_CHANGED')
                current.find('SourcePort').set('NodeGuid', boundary.GUID_INPUT_NODE); current.find('SourcePort').set('PortGuid', row['input'])
            for number, (path, position, original) in enumerate(row['elements']):
                owner = consumer if number < 2 else input_node
                require(beautify.find_guid(owner, path, row['input']) is None, 'CONSUMED_INPUT_REAPPEARED')
                insertions.append((owner.find(path), position, copy.deepcopy(original)))
            insertions.append((flow.find('Links'), row['link_index'], copy.deepcopy(row['link'])))
    # Move actual elements back, jointly restoring each original container order.
    for container, position, element in sorted(insertions, key=lambda row: (id(row[0]), row[1])):
        container.insert(position, element)
    require(set(restored) == set(state['roots']), 'UNIT_COVERAGE')
    for module, root in state['roots'].items():
        # Only the two explicitly selected workflows may receive layout. Restore
        # those exact coordinates, then compare the complete original infoset;
        # descendants and unknown position payload never receive a blanket mask.
        for scope in {scope for proof in state['proofs'] if proof['module'] == module for scope in (proof['scope'], proof['consumer'])}:
            before_flow = beautify.workflows(root)[scope]; actual_flow = beautify.workflows(restored[module]).get(scope)
            require(actual_flow is not None, 'ACTUAL_SCOPE_MISSING')
            for tag in ('Nodes', 'ServiceNodes', 'Annotations'):
                for old in before_flow.findall(tag + '/Item'):
                    current = beautify.find_guid(actual_flow, tag, old.get('Guid'))
                    require(current is not None, 'ACTUAL_OBJECT_MISSING')
                    carrier.restore_proved_position(old, current)
        require(beautify.normalized(restored[module]) == beautify.normalized(root)
                and beautify.document_envelope(restored[module]) == beautify.document_envelope(root), 'INVERSE_ORIGINAL_PAYLOAD')
    return restored
