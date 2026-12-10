"""Source-bound removal of private outputless native model boundaries.

Only identity table inputs and closed, coowned catalog/Exec/view context are
supported. Children are moved intact. The inverse restores structural shell
only and reads every computation, declaration, observer and binding from the
actual transformed XML. This is an offline structural proof, not execution.
"""
import copy
import re

import beautify
import boundary

INNER = 'Component/Engine/ModelUnit/WorkFlow'
FLOW_TAGS = ('Nodes', 'Links', 'ServiceNodes', 'ServiceLinks', 'Annotations')
ENGINES = {'TBGCalcData', 'TBGJoinDataEngine', 'TBGFilterDataEngine',
           'TBGGroupDataEngine', 'TBGSortingEngine', 'TBGDuplicatesEngine', 'TBGCrossTabEngine', 'TBGReformColumnsEngine'}


def require(value, reason):
    if not value:
        raise ValueError('CLOSED_CONTEXT_' + reason)


def xml_whitespace(value):
    """XML formatting whitespace only; Unicode spaces remain significant."""
    return re.fullmatch(r'[ \t\r\n]*', value or '') is not None


def unique(container, path):
    items = container.findall(path)
    ids = [item.get('Guid') for item in items]
    require(all(ids) and len(ids) == len({value.casefold() for value in ids}), 'AMBIGUOUS_IDENTITY')
    return items


def canonical_link(link, service=False):
    edge = beautify.endpoints(link)
    fields = {'Guid', 'Activatable'} if service else {'Guid'}
    require(edge is not None and link.get('Guid') and set(link.attrib) == fields
            and len(link) == 2 and all(set(link.find(tag).attrib) == {'NodeGuid', 'PortGuid'}
                                     for tag in ('SourcePort', 'TargetPort'))
            and xml_whitespace(link.text)
            and xml_whitespace(link.tail)
            and all(not len(item) and xml_whitespace(item.text) and xml_whitespace(item.tail) for item in link),
            'UNKNOWN_LINK_CONTEXT')
    if service:
        require(link.get('Activatable') == 'false', 'ACTIVATING_SERVICE_BINDING')
    return edge


def table_schema(node, port):
    info = beautify.port_info(node, port, 'Output')
    require(info is not None and info['kind'] == 'T', 'NON_TABLE_SOURCE')
    inner = node.find(INNER)
    if inner is None:
        socket = info['socket']
        ds = socket.find('DataSource') if socket is not None else None
        require(ds is not None and (len(ds.findall('ColumnDefs/Item')) or ds.get('SyncThroughColumns') == 'true'), 'UNKNOWN_SOURCE_SCHEMA')
        return boundary.project_table_columns(ds.findall('ColumnDefs/Item'))
    output = beautify.find_guid(inner, 'ServiceNodes', boundary.GUID_OUTPUT_NODE)
    socket = beautify.find_guid(output, 'Component/InputSockets', port) if output is not None else None
    require(socket is not None and socket.get('SocketDefVendorGuid') == boundary.SOCKET_DEF['T', 'in'], 'UNKNOWN_SOURCE_SCHEMA')
    ds = socket.find('Socket/DataSource')
    require(ds is not None and (len(ds.findall('ColumnDefs/Item')) or ds.get('SyncThroughColumns') == 'true'), 'UNKNOWN_SOURCE_SCHEMA')
    return boundary.project_table_columns(ds.findall('ColumnDefs/Item'))


def stripped_positions(node):
    result = copy.deepcopy(node)
    for position in result.findall('.//Position'):
        require(set(position.attrib) <= {'Left', 'Top'} and not len(position) and xml_whitespace(position.text)
                and xml_whitespace(position.tail), 'UNKNOWN_POSITION_CONTEXT')
        position.getparent().remove(position)
    return result


def shell_equal(expected, actual):
    expected = copy.deepcopy(expected)
    def align(template, original):
        if template.tag != original.tag:
            return
        for key in ('text', 'tail'):
            if all(xml_whitespace(value) for value in (getattr(template, key), getattr(original, key))):
                setattr(template, key, getattr(original, key))
        if len(template) == len(original):
            for a, b in zip(template, original):
                align(a, b)
    align(expected, actual)
    return beautify.normalized(expected) == beautify.normalized(actual)


def guard_discarded_tails(node):
    # Child payloads and their tails move intact. Every other element belongs
    # to the retiring structural shell, including masked context containers.
    inner = node.find(INNER); unit = inner.getparent()
    moved = set(inner.findall('Nodes/Item') + inner.findall('Links/Item') + inner.findall('ServiceLinks/Item')
                + unit.findall('Vendors/Item') + unit.findall('ModelViews/Nodes/Item') + unit.findall('ModelViews/Links/Item'))
    for element in node.iter():
        if element in moved or any(parent in moved for parent in element.iterancestors()):
            continue
        require(xml_whitespace(element.tail), 'DISCARDED_SHELL_TAIL_CONTEXT')


def wrapper_inputs(node):
    """Read the wrapper's own native identity-T declarations, not its feeds."""
    inputs = []
    for port in unique(node, 'InputPorts/Item'):
        socket = beautify.find_guid(node, 'Component/InputSockets', port.get('Guid'))
        require(socket is not None and socket.get('SocketDefVendorGuid') == boundary.SOCKET_DEF['T', 'in']
                and socket.find('Socket/DataSource') is not None and socket.find('Socket/DataSource').get('SyncThroughColumns') == 'true', 'IDENTITY_TABLE_INPUT_REQUIRED')
        columns = socket.findall('Socket/DataSource/ColumnDefs/Item'); boundary.validate_table_transport(columns)
        inputs.append((port.get('Guid'), port.get('DisplayName'), 'T', columns))
    return inputs


def wrapper_shell(node, inputs):
    """Match known native boundary fields; discard no unknown execution flags."""
    inner = node.find(INNER)
    require(inner is not None and node.get('VendorGuid') == boundary.VENDOR_SUBMODEL, 'MATERIALIZED_WRAPPER_REQUIRED')
    guard_discarded_tails(node)
    require(node.get('Visibility') in (None, 'mvPrivate') and node.get('AccessModifier') in (None, 'amPrivate', 'private'), 'PRIVATE_WRAPPER_REQUIRED')
    require(not node.findall('OutputPorts/Item') and not node.findall('Component/OutputSockets/Item'), 'OUTPUTLESS_WRAPPER_REQUIRED')
    parts = [beautify.etree.Element(tag) for tag in FLOW_TAGS]
    parts[2].extend([boundary.build_input_node(inputs, node.get('Guid')),
                     boundary.build_output_node([], node.get('Guid')), boundary.build_variables_node(node.get('Guid'))])
    expected = boundary.build_submodel_item(node.get('Guid'), node.get('GlobalNodeID'), node.get('DisplayName'), inputs, [], *parts)
    if node.find('Component/OutputSockets') is None:
        expected.find('Component').remove(expected.find('Component/OutputSockets'))
    if 'GenerateNodeTitle' not in node.attrib:
        expected.attrib.pop('GenerateNodeTitle', None)
    for field in ('Visibility', 'AccessModifier', 'Name'):
        if field in node.attrib:
            expected.set(field, node.get(field))
    for field, value in (('OriginalVendorGuid', boundary.VENDOR_SUBMODEL), ('IsSealedVendor', 'true')):
        if field in node.attrib:
            require(node.get(field) == value, 'UNKNOWN_WRAPPER_FLAG')
            expected.set(field, value)
    require('GlobalNodeID' not in node.attrib or bool(node.get('GlobalNodeID')), 'EMPTY_GLOBAL_IDENTITY')
    for service in expected.findall(INNER + '/ServiceNodes/Item'):
        actual = beautify.find_guid(inner, 'ServiceNodes', service.get('Guid'))
        require(actual is not None, 'CANONICAL_SERVICES_REQUIRED')
        boundary.adapt_native_service_template(service, actual)
        if service.get('Guid') == boundary.GUID_VARS_NODE and actual.find('ServiceInputPorts') is not None and not len(actual.find('ServiceInputPorts')):
            service.find('ServiceInputPorts')[:] = []
        if service.get('Guid') == boundary.GUID_OUTPUT_NODE and actual.find('Component/InputSockets') is None:
            service.find('Component').remove(service.find('Component/InputSockets'))
        if 'GlobalNodeID' in actual.attrib:
            require(actual.get('GlobalNodeID'), 'EMPTY_GLOBAL_IDENTITY')
            service.set('GlobalNodeID', actual.get('GlobalNodeID'))
        else:
            service.attrib.pop('GlobalNodeID', None)
    expected_services = expected.find(INNER + '/ServiceNodes')
    service_map = {service.get('Guid'): service for service in expected_services}
    require(len(inner.findall('ServiceNodes/Item')) == 3, 'CANONICAL_SERVICES_REQUIRED')
    expected_services[:] = [service_map[service.get('Guid')] for service in inner.findall('ServiceNodes/Item') if service.get('Guid') in service_map]
    for marker in expected.findall(INNER + '/ServiceNodes/Item[@Guid="' + boundary.GUID_INPUT_NODE + '"]/Component/OutputSockets/Item'):
        actual_marker = beautify.find_guid(inner, 'ServiceNodes', boundary.GUID_INPUT_NODE)
        actual_marker = beautify.find_guid(actual_marker, 'Component/OutputSockets', marker.get('Guid'))
        actual_socket = actual_marker.find('Socket') if actual_marker is not None else None
        require(actual_socket is not None and actual_socket.get('Virgin') in (None, 'true'), 'UNKNOWN_INPUT_MARKER')
        if actual_socket.get('Virgin') is None:
            marker.find('Socket').attrib.pop('Virgin', None)
        else:
            marker.find('Socket').set('Virgin', 'true')
    shell = copy.deepcopy(node)
    wf = shell.find(INNER)
    for tag in ('Nodes', 'Links', 'ServiceLinks'):
        container = wf.find(tag)
        require(container is not None and not container.attrib and xml_whitespace(container.text) and all(item.tag == 'Item' for item in container), 'UNKNOWN_CONTAINER_CONTEXT')
        container[:] = []
    unit = wf.getparent()
    for tag, child_tags in (('ModelViews', ('Nodes', 'Links')), ('Vendors', ('Item',))):
        containers = unit.findall(tag)
        require(len(containers) <= 1, 'AMBIGUOUS_CONTEXT_CONTAINER')
        if containers:
            container = containers[0]
            require(not container.attrib and xml_whitespace(container.text) and all(item.tag in child_tags for item in container), 'UNKNOWN_CONTEXT_CONTAINER')
            unit.remove(container)
    expected_unit = expected.find(INNER).getparent()
    expected_unit.remove(expected_unit.find('ModelViews'))
    require(shell_equal(stripped_positions(expected), stripped_positions(shell)), 'UNKNOWN_WRAPPER_OR_SERVICE_CONTEXT')
    return shell


def closed_catalogs(inner):
    """Prove one same-owner alias/base and exact nonactivating Exec bindings."""
    unit = inner.getparent()
    nodes = {n.get('Guid'): n for n in unique(inner, 'Nodes/Item')}
    allowed = set(); aliases = {}; catalogs = []
    for item in unique(unit, 'Vendors/Item'):
        guard_variable_context(item)
        vendor = item.find('Vendor')
        require(set(item.attrib) == {'Guid', 'Visibility'} and item.get('Visibility') == 'mvInternal'
                and len(item) == 1 and vendor is not None and not len(vendor)
                and {'DerivedComponentVendorGuid', 'BaseNodeGuid'} <= set(vendor.attrib)
                and set(vendor.attrib) <= {'DerivedComponentVendorGuid', 'BaseNodeGuid', 'BaseComponentVendorGuid', 'OriginalComponentVendorGuid', 'Caption'}, 'UNKNOWN_CATALOG_CONTEXT')
        alias = vendor.get('DerivedComponentVendorGuid'); base = nodes.get(vendor.get('BaseNodeGuid'))
        require(alias and alias.casefold() not in {key.casefold() for key in aliases} and base is not None and base.find(INNER) is not None
                and base.get('VendorGuid') == boundary.VENDOR_SUBMODEL, 'LOCAL_MATERIALIZED_BASE_REQUIRED')
        require(all(vendor.get(key) == base.get('VendorGuid') for key in ('BaseComponentVendorGuid', 'OriginalComponentVendorGuid') if key in vendor.attrib), 'CATALOG_BASE_VENDOR_MISMATCH')
        require(alias.casefold() not in {value.casefold() for current in nodes.values() for key in ('Guid', 'GlobalNodeID') for value in [current.get(key)] if value}, 'CATALOG_NODE_IDENTITY_COLLISION')
        require(xml_whitespace(item.text) and xml_whitespace(vendor.text), 'UNKNOWN_CATALOG_TEXT')
        aliases[alias] = base; catalogs.append(item)
        allowed.update(((item, 'Guid'), (vendor, 'DerivedComponentVendorGuid'), (vendor, 'BaseNodeGuid')))
    consumers = {}
    for node in nodes.values():
        component = node.find('Component')
        require(component is not None, 'OPAQUE_CHILD')
        alias = component.get('ReferencedVendorGuid')
        if alias is None:
            require(component.get(beautify.XSI_TYPE) != 'TBGExecNodeComponent', 'UNRESOLVED_EXEC')
            continue
        require(alias in aliases and component.get(beautify.XSI_TYPE) == 'TBGExecNodeComponent'
                and set(component.attrib) == {beautify.XSI_TYPE, 'ReferencedVendorGuid'}, 'UNKNOWN_EXEC_CONTEXT')
        if len(component):
            expected_component = beautify.etree.Element('Component', dict(component.attrib))
            derived = beautify.etree.SubElement(expected_component, 'InternalComponent', {beautify.XSI_TYPE: 'IBGModelComponent.DerivedSchemeType'})
            beautify.etree.SubElement(derived, 'InputSockets', {beautify.XSI_TYPE: 'TBGModelGenericInputSocketItems.DerivedSchemeType', '__derived': 'true'})
            require(shell_equal(expected_component, component), 'UNKNOWN_EXEC_OVERRIDE')
        base = aliases[alias]
        for direction in ('Input', 'Output'):
            ports = unique(node, direction + 'Ports/Item'); base_ports = unique(base, direction + 'Ports/Item')
            require([p.get('Guid') for p in ports] == [p.get('Guid') for p in base_ports], 'EXEC_BASE_API_MISMATCH')
            require(all(set(p.attrib) <= {'Guid', 'Name', 'DisplayName'} and not len(p) for p in ports), 'UNKNOWN_EXEC_PORT')
        require(set(node.attrib) <= {'Guid', 'GlobalNodeID', 'Name', 'DisplayName', 'VendorGuid', 'OriginalVendorGuid', 'IsSealedVendor', 'Visibility', 'GenerateNodeTitle'}
                and all(child.tag in ('Component', 'InputPorts', 'OutputPorts', 'ServiceInputPorts', 'ServiceOutputPorts', 'Position') for child in node), 'UNKNOWN_EXEC_NODE_CONTEXT')
        consumers[node.get('Guid')] = (node, base, alias)
        allowed.add((component, 'ReferencedVendorGuid'))
    bindings = []; bound = set()
    for link in unique(inner, 'ServiceLinks/Item'):
        edge = canonical_link(link, service=True)
        require(edge[2] in consumers and edge[2] not in bound, 'UNKNOWN_SERVICE_CONTEXT')
        node, base, alias = consumers[edge[2]]
        require(edge[0] == base.get('Guid') and len([p for p in base.findall('ServiceOutputPorts/Item') if p.get('Guid') == edge[1] and p.get('Name') == 'DependentNodeOutputPort']) == 1
                and len([p for p in node.findall('ServiceInputPorts/Item') if p.get('Guid') == edge[3] and p.get('Name') == 'BaseNode']) == 1, 'UNKNOWN_BASE_BINDING')
        bindings.append(link); bound.add(edge[2])
        allowed.update(((link.find('SourcePort'), 'NodeGuid'), (link.find('TargetPort'), 'NodeGuid')))
    require(bound == set(consumers) and set(aliases) == {value[2] for value in consumers.values()}, 'UNUSED_OR_UNBOUND_CATALOG')
    return catalogs, bindings, consumers, allowed


def closed_views(inner):
    unit = inner.getparent(); views = unit.find('ModelViews'); allowed = set()
    if views is None:
        return [], [], allowed
    require([item.tag for item in views] == ['Nodes', 'Links'] and all(not item.attrib for item in views), 'UNKNOWN_VIEW_CONTAINER')
    require(all(xml_whitespace(container.text) and all(item.tag == 'Item' for item in container) for container in views), 'UNKNOWN_VIEW_CONTAINER_CONTENT')
    viewers = unique(views, 'Nodes/Item'); links = unique(views, 'Links/Item')
    nodes = {n.get('Guid'): n for n in inner.findall('Nodes/Item')}
    destinations = {n.get('Guid'): n for n in viewers}; handled = set()
    require(not {value.casefold() for value in nodes} & {value.casefold() for value in destinations}, 'VIEW_NODE_IDENTITY_COLLISION')
    for viewer in viewers:
        guard_payload(viewer)
        allowed.update((viewer, key) for key in ('Guid', 'GlobalNodeID') if viewer.get(key))
    for link in links:
        edge = canonical_link(link)
        require(edge[0] in nodes and edge[2] in destinations
                and len([p for p in nodes[edge[0]].findall('OutputPorts/Item') if p.get('Guid') == edge[1]]) == 1
                and len([p for p in destinations[edge[2]].findall('InputPorts/Item') if p.get('Guid') == edge[3]]) == 1, 'VIEWS_NOT_CLOSED')
        handled.add(edge[2])
        allowed.update(((link.find('SourcePort'), 'NodeGuid'), (link.find('TargetPort'), 'NodeGuid')))
    require(handled == set(destinations), 'UNBOUND_VIEW')
    return viewers, links, allowed


def guard_children(inner, consumers):
    for node in inner.findall('Nodes/Item'):
        require(node.get('Visibility') in (None, 'mvPrivate', 'mvInternal')
                and node.get('AccessModifier') in (None, 'amPrivate', 'private'), 'PUBLIC_CHILD_CONTEXT')
        if node.get('Guid') in consumers:
            guard_variable_context(node)
            continue
        engine = node.find('Component/Engine')
        require(engine is not None and (engine.get(beautify.XSI_TYPE) in ENGINES or
                engine.get(beautify.XSI_TYPE) == 'TBGModelGenericComponentEngine' and node.get('VendorGuid') == boundary.VENDOR_SUBMODEL and node.find(INNER) is not None), 'UNKNOWN_CHILD_ENGINE')
        require(not beautify.raw_inherited_context(node), 'INHERITED_CHILD_CONTEXT')
        guard_payload(node)


def guard_variable_context(tree):
    # Token guard, deliberately not a language parser: bracket/computed access,
    # Unicode names and spacing cannot establish unchanged variable ownership.
    for element in tree.iter():
        if not isinstance(element.tag, str):
            continue
        require(not any(key.lower() in ('variablename', 'variableguid') for key in element.attrib), 'VARIABLE_BINDING_CONTEXT')
        values = [element.text or '', element.tail or '', *element.attrib.values()]
        require(not any(re.search(r'(?<!\w)Var(?!\w)', value, re.I) for value in values), 'VARIABLE_CONTEXT')
        require(not any(re.search(r'(?<!\w)(?:Variables|PackageVariables|SystemVariables|SessionVariables)\s*\(', value, re.I)
                        for value in values), 'VARIABLE_CONTEXT')


def guard_payload(tree):
    guard_variable_context(tree)
    for element in tree.iter():
        if not isinstance(element.tag, str):
            continue
        tag = element.tag.lower()
        require(tag not in ('code', 'script', 'python', 'pythoncode', 'program', 'path', 'file', 'filename', 'directory'), 'OPAQUE_OR_RESOURCE_CONTEXT')
        require(not (tag == 'annotations' and len(element)), 'NOTES_CONTEXT')
        require(not (tag == 'elements' and len(element) and element.getparent().tag == 'Variables'), 'VARIABLE_CONTEXT')
        require(not (tag == 'servicelinks' and len(element)), 'NESTED_CONTROL_CONTEXT')
        require(not (tag == 'vendors' and len(element)), 'NESTED_CATALOG_UNSUPPORTED')
        require(not any(key.lower() in ('filename', 'path', 'file', 'directory', 'scope', 'basenodeguid',
                     'referencedvendorguid', 'basemoduleguid', 'basemoduleid', 'moduleguid', 'moduleid', 'unitname', '__baseguid', 'alwaysactivate', 'activatable', 'isderivedvendor', 'publishedname') for key in element.attrib), 'SCOPE_OR_RESOURCE_CONTEXT')
        if tag == 'engine':
            kind = element.get(beautify.XSI_TYPE)
            native_view = kind == 'TBGBrowseView' and element.getparent().getparent().getparent().tag == 'Nodes' and element.getparent().getparent().getparent().getparent().tag == 'ModelViews'
            require(kind in ENGINES | {'TBGModelGenericComponentEngine', 'TBGModelVariablesComponentEngine'} or native_view, 'UNKNOWN_NESTED_ENGINE')
            if kind == 'TBGBrowseView':
                require(dict(element.attrib) == {beautify.XSI_TYPE: kind} and all(item.tag in ('ViewColumns', 'Filtering', 'Grouping', 'Sorting', 'Options') for item in element), 'UNKNOWN_BROWSE_CONTEXT')
            if kind == 'TBGReformColumnsEngine':
                require(dict(element.attrib) == {beautify.XSI_TYPE: kind} and not len(element) and xml_whitespace(element.text), 'UNKNOWN_REFORM_CONTEXT')

def boundary_identity_closure(node):
    # These service Guids are intentionally repeated in every native model.
    # Scope them to this subtree, and authorize concrete native declarations
    # and resolved routes only, including the unchanged children's boundaries.
    protected = set(beautify.SERVICE_IDS) | {p.get('Guid') for p in node.findall('InputPorts/Item')}
    allowed = set()
    vendors = {boundary.GUID_INPUT_NODE: boundary.VENDOR_INPUT_NODE,
               boundary.GUID_OUTPUT_NODE: boundary.VENDOR_OUTPUT_NODE,
               boundary.GUID_VARS_NODE: boundary.VENDOR_VARIABLES_NODE}
    for flow in node.findall('.//WorkFlow'):
        nodes = beautify.node_map(flow)
        for service in flow.findall('ServiceNodes/Item'):
            if service.get('Guid') in vendors and service.get('VendorGuid') == vendors[service.get('Guid')]:
                allowed.add((service, 'Guid'))
        for link in flow.findall('Links/Item'):
            edge = beautify.endpoints(link)
            if edge is not None and beautify.valid_endpoints(nodes, edge, 'Links'):
                for tag in ('SourcePort', 'TargetPort'):
                    allowed.update((link.find(tag), key) for key in ('NodeGuid', 'PortGuid'))
    for element in node.iter():
        parent = element.getparent()
        if parent is not None and element.tag == 'Item' and parent.tag in ('InputPorts', 'OutputPorts', 'InputSockets', 'OutputSockets'):
            allowed.update((element, key) for key in ('Guid', 'Name', 'DisplayName'))
    matcher = re.compile(r'(?<![\w-])(?:' + '|'.join(re.escape(value) for value in protected) + r')(?![\w-])', re.I)
    for element in node.iter():
        require(not matcher.search(element.text or '') and not matcher.search(element.tail or ''), 'UNKNOWN_BOUNDARY_IDENTITY_OBSERVER')
        for key, value in element.attrib.items():
            require(not matcher.search(value) or (element, key) in allowed, 'UNKNOWN_BOUNDARY_IDENTITY_OBSERVER')


def identity_closure(data, roots, node, inner, incoming, allowed):
    """Scan fresh XML, allowing concrete definition/reference fields only."""
    objects = [node, *inner.findall('Nodes/Item'), *inner.findall('ServiceNodes/Item'),
               *inner.getparent().findall('Vendors/Item'), *inner.getparent().findall('ModelViews/Nodes/Item')]
    identities = {item.get(key) for item in objects for key in ('Guid', 'GlobalNodeID') if item.get(key)} - beautify.SERVICE_IDS
    identities.update(vendor.get('DerivedComponentVendorGuid') for vendor in inner.getparent().findall('Vendors/Item/Vendor'))
    require(all(identities), 'EMPTY_IDENTITY')
    for item in objects:
        allowed.update((item, key) for key in ('Guid', 'GlobalNodeID') if item.get(key) in identities)
    for link in [*inner.findall('Links/Item'), *incoming.values()]:
        allowed.update(((link.find('SourcePort'), 'NodeGuid'), (link.find('TargetPort'), 'NodeGuid')))
    matcher = re.compile(r'(?<![\w-])(?:' + '|'.join(re.escape(value) for value in sorted(identities, key=lambda value: (-len(value), value))) + r')(?![\w-])', re.I)
    for name, payload in data.items():
        if not name.lower().endswith('.xml'):
            continue
        document = roots.get(name[:-9]) if name.endswith('/Unit.xml') else None
        if document is None:
            document = beautify.parse_xml(payload)
        for element in document.iter():
            if not isinstance(element.tag, str):
                require(not matcher.search(element.text or ''), 'UNKNOWN_IDENTITY_OBSERVER')
                continue
            require(not matcher.search(element.text or '') and not matcher.search(element.tail or ''), 'UNKNOWN_IDENTITY_OBSERVER')
            for key, value in element.attrib.items():
                require(not matcher.search(value) or (element, key) in allowed, 'UNKNOWN_IDENTITY_OBSERVER')
    return sorted(identities)


def public_context(state):
    """Prove outer retirement policy without borrowing input socket grammar."""
    import dependencies
    import input_internalization as internal
    import boundary_split
    extra = {name: beautify.parse_xml(payload) for name, payload in state['data'].items()
             if name.lower().endswith('.xml') and not name.endswith('/Unit.xml')}
    index = dependencies.build(state['roots'], extra)
    documents = [*state['roots'].values(), *extra.values()]
    for proof in state['proofs']:
        node, module, identity = proof['node'], proof['module'], proof['id']
        scope, _, guid = identity.rpartition('/')
        parent = beautify.workflows(state['roots'][module]).get(scope)
        require(proof['source_sha256'] == state['source_sha256'] and parent is not None
                and [item for item in parent.findall('Nodes/Item') if item.get('Guid') == guid] == [node], 'PUBLIC_CONTEXT_IDENTITY_REQUIRED')
        require(node.get('VendorGuid') == boundary.VENDOR_SUBMODEL and not beautify.raw_inherited_context(node)
                and node.get('Visibility') in (None, 'mvPrivate') and node.get('AccessModifier') in (None, 'amPrivate', 'private')
                and not node.get('Name') and not node.get('PublishedName') and node.get('IsDerivedVendor') != 'true',
                'PRIVATE_UNPUBLISHED_WRAPPER_REQUIRED')
        unit = node.find(INNER).getparent()
        own_views = (internal.preserved_own_views(node, module, identity, index, documents)
                     if unit.findall('ModelViews/Nodes/Item[@GlobalNodeID]') else None)
        for observation in index['observations']:
            require(not any(target.get('module') == module and target.get('kind') == 'workflow'
                            and target.get('id') == identity for target in observation['targets']), 'OUTER_WRAPPER_OBSERVED_OR_REUSED')
            owner = observation['consumer']
            if observation['status'] != 'resolved' and owner.get('module') == module and owner.get('id') == identity:
                if own_views is None: own_views = internal.preserved_own_views(node, module, identity, index, documents)
                require(observation['xml_path'] in own_views and observation['status'] == 'unresolved'
                        and observation['dependency_type'] == 'catalog_view' and not observation['targets']
                        and owner == {'module': module, 'scope': scope, 'id': identity, 'guid': guid, 'kind': 'workflow'},
                        'UNKNOWN_WRAPPER_CONTEXT')
        # The outer identity disappears. Only its concrete declarations and
        # actual ordinary incoming endpoints may mention it, even in extra XML.
        identities = {node.get(key) for key in ('Guid', 'GlobalNodeID') if node.get(key)}
        allowed = {(node, key) for key in ('Guid', 'GlobalNodeID') if node.get(key)}
        for link in parent.findall('Links/Item'):
            edge = beautify.endpoints(link)
            if edge is not None and edge[2] == guid:
                canonical_link(link)
                require(beautify.valid_endpoints(beautify.node_map(parent), edge, 'Links'), 'UNKNOWN_OUTER_ROUTE')
                allowed.add((link.find('TargetPort'), 'NodeGuid'))
        for document in documents: boundary_split.identity_uses(document, identities, allowed)
    return True


def original_public_context(source, source_sha256, selections):
    """Fresh immutable shell/privacy proof; incoming execution is proved later."""
    require(beautify.file_hash(source) == source_sha256, 'ORIGINAL_SOURCE_CHANGED')
    infos, data, roots = beautify.load(source); proofs = []
    for module, identity in selections:
        scope, _, guid = identity.rpartition('/')
        parent = beautify.workflows(roots[module]).get(scope) if module in roots else None
        matches = [item for item in parent.findall('Nodes/Item') if item.get('Guid') == guid] if parent is not None else []
        require(len(matches) == 1, 'ORIGINAL_WRAPPER_IDENTITY_REQUIRED')
        node = matches[0]
        wrapper_shell(node, wrapper_inputs(node))
        proofs.append({'module': module, 'id': identity, 'node': node, 'source_sha256': source_sha256})
    state = {'infos': infos, 'data': data, 'roots': roots, 'proofs': proofs, 'source_sha256': source_sha256}
    public_context(state)
    require(beautify.file_hash(source) == source_sha256, 'ORIGINAL_SOURCE_CHANGED')
    return state


def validate(source, plan):
    beautify.exact_keys(plan, ['operation', 'source_sha256', 'closed_context_unwraps'], ['operation', 'source_sha256', 'closed_context_unwraps'])
    require(plan['operation'] == 'closed_context_unwrap', 'OPERATION_REQUIRED')
    require(plan['source_sha256'] == beautify.file_hash(source), 'STALE_SOURCE')
    rows = plan['closed_context_unwraps']; require(isinstance(rows, list) and rows, 'SELECTION_REQUIRED')
    infos, data, roots = beautify.load(source); proofs = []; selected = []
    import carrier_projection as carrier
    import boundary_split
    native_sources = {(row['module'], row['scope'], row['target']): row for row in carrier.native_reference_proofs(roots)}
    extra = [beautify.parse_xml(payload) for name, payload in data.items() if name.lower().endswith('.xml')
             and not name.endswith('/Unit.xml')]
    for row in rows:
        beautify.exact_keys(row, ['module', 'id'], ['module', 'id'])
        module, identity = row['module'], row['id']
        require(isinstance(module, str) and module in roots and isinstance(identity, str) and identity
                and all(identity.split('/')), 'UNKNOWN_SELECTION')
        require(not any(module == m and (identity == i or identity.startswith(i + '/') or i.startswith(identity + '/')) for m, i in selected), 'OVERLAPPING_SELECTION')
        selected.append((module, identity))
        scope, _, guid = identity.rpartition('/')
        parent = beautify.workflows(roots[module]).get(scope)
        require(parent is not None, 'UNKNOWN_SCOPE')
        require(len([n for n in parent.findall('Nodes/Item') if n.get('Guid') == guid]) == 1, 'UNKNOWN_WRAPPER')
        node = beautify.find_guid(parent, 'Nodes', guid); inner = node.find(INNER)
        require(inner is not None and not inner.findall('Annotations/Item'), 'MATERIALIZED_UNANNOTATED_REQUIRED')
        inputs = wrapper_inputs(node)
        require(inputs and inner.findall('Nodes/Item'), 'INPUTS_AND_CHILDREN_REQUIRED')
        shell = wrapper_shell(node, inputs)
        catalogs, bindings, consumers, allowed = closed_catalogs(inner)
        views, view_links, view_allowed = closed_views(inner); allowed.update(view_allowed)
        guard_children(inner, consumers)
        ordinary = unique(inner, 'Nodes/Item'); links = unique(inner, 'Links/Item')
        unique(parent, 'Nodes/Item'); unique(parent, 'Links/Item'); unique(parent, 'ServiceLinks/Item')
        occupied = set(beautify.node_map(parent)); moved = {n.get('Guid') for n in ordinary}
        require(not {value.casefold() for value in occupied} & {value.casefold() for value in moved}, 'DESTINATION_NODE_COLLISION')
        incoming = {}; input_ids = {row[0] for row in inputs}; parent_nodes = beautify.node_map(parent)
        for link in parent.findall('Links/Item'):
            edge = beautify.endpoints(link)
            require(edge is not None, 'UNKNOWN_OUTER_ROUTE')
            if guid not in (edge[0], edge[2]):
                continue
            edge = canonical_link(link)
            require(edge[2] == guid and edge[0] != guid and edge[3] in input_ids and edge[3] not in incoming
                    and beautify.valid_endpoints(parent_nodes, edge, 'Links'), 'WRAPPER_INCOMING_ONLY')
            producer = parent_nodes[edge[0]]
            source_engine = producer.find('Component/Engine')
            if source_engine is not None and source_engine.get(beautify.XSI_TYPE) == 'TBGReferenceNodeComponentEngine':
                # Interpret only an independently proved native narrow carrier
                # seam. No virtual sockets or generic inherited API resolution.
                native = native_sources.get((module, scope, edge[0]))
                require(native is not None and native['producer_module'] == module, 'CANONICAL_SAME_UNIT_REFERENCE_SOURCE_REQUIRED')
                for document in extra:
                    boundary_split.identity_uses(document, {producer.get('Guid'), native['producer_identity']}, set())
                producer = native['producer']
            source_info = beautify.port_info(producer, edge[1], 'Output')
            require(source_info is not None and source_info['kind'] == 'T', 'NON_TABLE_SOURCE')
            columns = next(row[3] for row in inputs if row[0] == edge[3])
            if columns:
                expected = table_schema(producer, edge[1])
                require([beautify.normalized(c) for c in columns] == [beautify.normalized(c) for c in expected], 'INCOMPLETE_IDENTITY_COLUMNS')
            incoming[edge[3]] = link
        require(set(incoming) == input_ids, 'MISSING_INPUT_SOURCE')
        used = set(); nodes = beautify.node_map(inner)
        for link in links:
            edge = canonical_link(link)
            require(edge[2] in moved and (edge[0] in moved or edge[0] == boundary.GUID_INPUT_NODE)
                    and beautify.valid_endpoints(nodes, edge, 'Links'), 'UNKNOWN_INNER_ROUTE')
            if edge[0] == boundary.GUID_INPUT_NODE:
                require(edge[1] in input_ids, 'UNKNOWN_INPUT_USE'); used.add(edge[1])
            else:
                # Exec output types are inherited from its exact local base.
                producer = consumers[edge[0]][1] if edge[0] in consumers else nodes[edge[0]]
                info = beautify.port_info(producer, edge[1], 'Output')
                require(info is not None and info['kind'] == 'T', 'NON_TABLE_ROUTE')
            receiver = consumers[edge[2]][1] if edge[2] in consumers else nodes[edge[2]]
            info = beautify.port_info(receiver, edge[3], 'Input')
            require(info is not None and info['kind'] == 'T', 'NON_TABLE_ROUTE')
        require(used == input_ids, 'MISSING_INPUT_USE')
        for tag in ('Links', 'ServiceLinks'):
            require(not {n.get('Guid').casefold() for n in inner.findall(tag + '/Item')} & {n.get('Guid').casefold() for n in parent.findall(tag + '/Item')}, 'DESTINATION_LINK_COLLISION')
        destination = parent.getparent()
        for path, moving in (('Vendors/Item', catalogs), ('ModelViews/Nodes/Item', views), ('ModelViews/Links/Item', view_links)):
            require(not {n.get('Guid').casefold() for n in moving} & {n.get('Guid').casefold() for n in destination.findall(path)}, 'DESTINATION_CONTEXT_COLLISION')
        boundary_identity_closure(node)
        identities = identity_closure(data, roots, node, inner, incoming, allowed)
        # Record structural shell with no original computation/catalog/view bodies.
        shell = copy.deepcopy(node)
        for path in ('Nodes', 'Links', 'ServiceLinks'):
            shell.find(INNER + '/' + path)[:] = []
        for path in ('Vendors', 'ModelViews/Nodes', 'ModelViews/Links'):
            container = shell.find('Component/Engine/ModelUnit/' + path)
            if container is not None:
                container[:] = []
        moving = {'Nodes/Item': ordinary, 'Links/Item': links, 'ServiceLinks/Item': bindings}
        context = {'Vendors/Item': catalogs, 'ModelViews/Nodes/Item': views, 'ModelViews/Links/Item': view_links}
        proofs.append({'module': module, 'id': identity, 'scope': scope, 'guid': guid, 'node': node, 'source_sha256': plan['source_sha256'],
                       'shell': shell, 'incoming': incoming, 'moving': moving, 'context': context,
                       'identities': identities, 'parent_context_presence': {path: destination.find(path) is not None for path in ('Vendors', 'ModelViews', 'ModelViews/Nodes', 'ModelViews/Links')}})
    require(beautify.file_hash(source) == plan['source_sha256'], 'SOURCE_CHANGED_DURING_VALIDATION')
    state = {'infos': infos, 'data': data, 'roots': roots, 'proofs': proofs, 'source_sha256': plan['source_sha256']}
    for proof in proofs:
        proof['input_routes'] = input_routes(proof)
    state['orders'] = expected_orders(state)
    return state


def expected_orders(state):
    orders = {}
    def order(row, owner, path):
        key = (row['module'], row['scope'], owner, path)
        if key not in orders:
            flow = beautify.workflows(state['roots'][row['module']])[row['scope']]
            root = flow if owner == 'workflow' else flow.getparent()
            orders[key] = [item.get('Guid') for item in root.findall(path)]
        return orders[key]
    for row in state['proofs']:
        order(row, 'workflow', 'Nodes/Item').remove(row['guid'])
        for incoming in row['incoming'].values():
            order(row, 'workflow', 'Links/Item').remove(incoming.get('Guid'))
        for owner, moving in (('workflow', row['moving']), ('unit', row['context'])):
            for path, items in moving.items():
                order(row, owner, path).extend(item.get('Guid') for item in items)
    return orders


def ensure_path(root, path):
    for tag in path.split('/'):
        element = root.find(tag)
        if element is None:
            element = beautify.etree.Element(tag)
            if tag == 'Vendors' and root.find('WorkFlow') is not None:
                root.insert(root.index(root.find('WorkFlow')), element)
            else:
                root.append(element)
        root = element
    return root


def clone_document(root):
    # Element deepcopy loses the document envelope; ElementTree deepcopy in
    # supported lxml can reverse post-root siblings. The core roundtrip keeps
    # ordered comments/PIs and CDATA while retaining its DTD/network guards.
    result = beautify.parse_xml(beautify.serialize(root))
    require(beautify.normalized(result) == beautify.normalized(root)
            and beautify.document_envelope(result) == beautify.document_envelope(root), 'DOCUMENT_CLONE_CONTRACT')
    return result


def rebuild(source, plan):
    state = validate(source, plan); roots = {name: clone_document(root) for name, root in state['roots'].items()}
    result = dict(state['data']); changed = {row['module'] for row in state['proofs']}
    for row in state['proofs']:
        parent = beautify.workflows(roots[row['module']])[row['scope']]
        wrapper = beautify.find_guid(parent, 'Nodes', row['guid']); inner = wrapper.find(INNER)
        for path in row['moving']:
            container = path.rpartition('/')[0]
            for current in list(inner.findall(path)):
                if path == 'Links/Item':
                    edge = beautify.endpoints(current)
                    if edge[0] == boundary.GUID_INPUT_NODE:
                        incoming = beautify.endpoints(row['incoming'][edge[1]])
                        current.find('SourcePort').set('NodeGuid', incoming[0]); current.find('SourcePort').set('PortGuid', incoming[1])
                ensure_path(parent, container).append(current)
        for path in row['context']:
            for current in list(inner.getparent().findall(path)):
                ensure_path(parent.getparent(), path.rpartition('/')[0]).append(current)
        for old in row['incoming'].values():
            current = beautify.find_guid(parent, 'Links', old.get('Guid')); parent.find('Links').remove(current)
        parent.find('Nodes').remove(wrapper)
    for module in changed:
        result[module + '/Unit.xml'] = beautify.serialize(roots[module]); result.pop(module + '/Unit.bin', None)
    require('PackageIndex.xml' in result, 'INDEX_REQUIRED')
    index = beautify.parse_xml(result['PackageIndex.xml'])
    for item in index.findall('.//Unit'):
        xml = item.get('XMLFile', '').replace('\\', '/').lstrip('/')
        if xml in {module + '/Unit.xml' for module in changed}:
            binary = item.get('BinFile')
            require(not binary or binary.replace('\\', '/').lstrip('/') == xml.removesuffix('.xml') + '.bin', 'UNKNOWN_CACHE')
            item.attrib.pop('BinFile', None)
    result['PackageIndex.xml'] = beautify.serialize(index); result.pop('PackageIndex.bin', None)
    return state, result, changed


def verify_inverse(state, actual_roots):
    require(set(actual_roots) == set(state['roots']), 'MODULE_SET_CHANGED')
    for (module, scope, owner, path), ids in state['orders'].items():
        flow = beautify.workflows(actual_roots[module]).get(scope)
        require(flow is not None, 'ACTUAL_PARENT_MISSING')
        root = flow if owner == 'workflow' else flow.getparent()
        require([item.get('Guid') for item in root.findall(path)] == ids, 'ACTUAL_OBJECT_ORDER_CHANGED')
    restored = {name: clone_document(root) for name, root in actual_roots.items()}
    for row in reversed(state['proofs']):
        parent = beautify.workflows(restored[row['module']]).get(row['scope'])
        require(parent is not None and not [n for n in parent.findall('Nodes/Item') if n.get('Guid') == row['guid']], 'INVERSE_WRAPPER_COLLISION')
        shell = copy.deepcopy(row['shell']); inner = shell.find(INNER)
        for path, originals in row['moving'].items():
            container = path.rpartition('/')[0]
            for old in originals:
                matches = [n for n in parent.findall(path) if n.get('Guid') == old.get('Guid')]
                require(len(matches) == 1, 'MOVED_OBJECT_MISSING_OR_AMBIGUOUS')
                current = matches[0]
                if path == 'Links/Item':
                    edge = beautify.endpoints(old); expected = edge
                    if edge[0] == boundary.GUID_INPUT_NODE:
                        incoming = beautify.endpoints(row['incoming'][edge[1]])
                        expected = (incoming[0], incoming[1], edge[2], edge[3])
                    require(beautify.endpoints(current) == expected, 'ACTUAL_ROUTE_CHANGED')
                    if edge[0] == boundary.GUID_INPUT_NODE:
                        current.find('SourcePort').set('NodeGuid', edge[0]); current.find('SourcePort').set('PortGuid', edge[1])
                inner.find(container).append(current)
        for path, originals in row['context'].items():
            for old in originals:
                matches = [n for n in parent.getparent().findall(path) if n.get('Guid') == old.get('Guid')]
                require(len(matches) == 1, 'MOVED_CONTEXT_MISSING_OR_AMBIGUOUS')
                ensure_path(inner.getparent(), path.rpartition('/')[0]).append(matches[0])
        original_parent = beautify.workflows(state['roots'][row['module']])[row['scope']]
        parent.find('Nodes').insert(original_parent.find('Nodes').index(row['node']), shell)
        for old in sorted(row['incoming'].values(), key=lambda item: original_parent.find('Links').index(item)):
            require(not [n for n in parent.findall('Links/Item') if n.get('Guid') == old.get('Guid')], 'INCOMING_NOT_REMOVED')
            parent.find('Links').insert(original_parent.find('Links').index(old), copy.deepcopy(old))
    # Remove newly created context containers after all sibling selections
    # have returned their actual payloads to their original owners.
    for row in reversed(state['proofs']):
        parent = beautify.workflows(restored[row['module']])[row['scope']]
        for path in ('ModelViews/Nodes', 'ModelViews/Links', 'ModelViews', 'Vendors'):
            current = parent.getparent().find(path)
            if not row['parent_context_presence'][path] and current is not None:
                require(not len(current) and not current.attrib and xml_whitespace(current.text)
                        and xml_whitespace(current.tail), 'EXTRA_DESTINATION_CONTEXT')
                current.getparent().remove(current)
    for module, original in state['roots'].items():
        require(beautify.normalized(restored[module]) == beautify.normalized(original)
                and beautify.document_envelope(restored[module]) == beautify.document_envelope(original), 'INVERSE_CONTRACT')
    return True


def input_routes(proof):
    routes = []
    for port, outer in proof['incoming'].items():
        source = beautify.endpoints(outer)
        uses = []
        for inner in proof['moving']['Links/Item']:
            edge = beautify.endpoints(inner)
            if edge[:2] != (boundary.GUID_INPUT_NODE, port):
                continue
            uses.append({'link': inner.get('Guid'), 'original_owner': proof['id'], 'new_owner': proof['scope'],
                         'original_endpoints': list(edge),
                         'bypassed_endpoints': [source[0], source[1], edge[2], edge[3]],
                         'original_target': beautify.scoped(proof['id'], edge[2]),
                         'target': beautify.scoped(proof['scope'], edge[2])})
        routes.append({'input': port, 'outer_link': outer.get('Guid'), 'owner': proof['scope'],
                       'source': {'id': beautify.scoped(proof['scope'], source[0]), 'guid': source[0], 'port': source[1]},
                       'retired_target': {'id': proof['id'], 'guid': proof['guid'], 'port': port},
                       'inner_uses': uses})
    return routes


def report(proof):
    """Serializable evidence, never a generic public API compatibility claim."""
    return {'module': proof['module'], 'id': proof['id'], 'source_sha256': proof['source_sha256'], 'depth_reduction': 1,
            'lifted_children': [n.get('Guid') for n in proof['moving']['Nodes/Item']],
            'local_catalogs': [n.get('Guid') for n in proof['context']['Vendors/Item']],
            'native_base_bindings': [n.get('Guid') for n in proof['moving']['ServiceLinks/Item']],
            'coowned_views': [n.get('Guid') for n in proof['context']['ModelViews/Nodes/Item']],
            'identity_closure': proof['identities'],
            'retired_wrapper': {'module': proof['module'], 'id': proof['id'], 'scope': proof['scope'],
                                'guid': proof['guid'], 'global_node_id': proof['node'].get('GlobalNodeID')},
            'input_routes': copy.deepcopy(proof['input_routes']), 'native_execution_verified': False}
