"""Pure source-bound forwarding of one native model input through an identity T.

This prestage retains the original input, owner, computation and synchronization.
It creates a carrier and native reference in the same existing workflow. It does
not group nodes, write packages, or grant infrastructure/layout exemptions.
"""
import copy
import re

import beautify
import boundary
import carrier_projection as carrier
import closed_context
import dependencies
import modules


INNER = carrier.INNER
FIELDS = ('module', 'scope', 'input', 'deliveries', 'carrier_name', 'reference_name')


def require(value, reason):
    if not value:
        raise ValueError('SCOPE_INPUT_PROJECTION_' + reason)


def identity(source_hash, module, scope, port, kind):
    return boundary.new_guid(source_hash, module, scope, port, 'scope-input-projection', kind)


def one(owner, path, guid):
    matches = [item for item in owner.findall(path + '/Item')
               if (item.get('Guid') or '').casefold() == guid.casefold()]
    require(len(matches) == 1 and matches[0].get('Guid') == guid, 'EXACT_UNIQUE_IDENTITY:' + path)
    return matches[0]


def unique(owner, path):
    values = [item.get('Guid') for item in owner.findall(path + '/Item')]
    require(all(values) and len(values) == len({value.casefold() for value in values}),
            'AMBIGUOUS_IDENTITIES:' + path)


def shell_equal(expected, actual):
    return actual is not None and closed_context.shell_equal(expected, actual)


def document_elements(root):
    """Include comments/PIs outside the document element in observer checks."""
    for item in root.getroottree().xpath('/node()'):
        yield from item.iter()


def identity_uses(documents, values, allowed=()):
    matcher = re.compile(r'(?<![\w-])(?:' + '|'.join(re.escape(value) for value in values) + r')(?![\w-])', re.I)
    allowed = set(allowed)
    for document in documents:
        for element in document_elements(document):
            require(not matcher.search(element.text or '') and not matcher.search(element.tail or ''), 'OPAQUE_IDENTITY_OBSERVER')
            if isinstance(element, beautify.etree._ProcessingInstruction):
                require(not matcher.search(element.target), 'OPAQUE_IDENTITY_OBSERVER')
            if isinstance(element.tag, str):
                require(not matcher.search(element.tag), 'OPAQUE_IDENTITY_OBSERVER')
                for key, value in element.attrib.items():
                    require(not matcher.search(key) and (not matcher.search(value) or (element, key) in allowed),
                            'OPAQUE_IDENTITY_OBSERVER')


def native_frame(flow):
    """Guard only the native invocation frame; owned catalogs/views stay intact."""
    require(flow is not None and flow.tag == 'WorkFlow' and not flow.attrib, 'NATIVE_SCOPE_REQUIRED')
    unit = flow.getparent()
    require(unit is not None and unit.tag == 'ModelUnit' and not unit.attrib
            and {item.tag for item in unit} <= {'WorkFlow', 'Vendors', 'ModelViews', 'Connections'}
            and len(unit.findall('WorkFlow')) == 1
            and all(len(unit.findall(tag)) <= 1 for tag in ('Vendors', 'ModelViews', 'Connections')), 'MODEL_UNIT_CONTEXT')
    engine = unit.getparent(); component = engine.getparent(); owner = component.getparent()
    require(engine.tag == 'Engine' and dict(engine.attrib) == {beautify.XSI_TYPE: 'TBGModelGenericComponentEngine'}
            and len(engine) == 1 and component.tag == 'Component' and not component.attrib
            and {item.tag for item in component} == {'InputSockets', 'OutputSockets', 'Engine'}
            and all(len(component.findall(tag)) == 1 for tag in ('InputSockets', 'OutputSockets', 'Engine')),
            'NATIVE_GENERIC_FRAME_REQUIRED')
    require(owner.tag == 'Item' and owner.get('Guid') and owner.get('VendorGuid') == boundary.VENDOR_SUBMODEL
            and set(owner.attrib) <= {'Guid', 'DisplayName', 'VendorGuid', 'GlobalNodeID', 'GenerateNodeTitle',
                                      'Visibility', 'AccessModifier'}
            and owner.get('Visibility') in (None, 'mvPrivate', 'mvInternal')
            and owner.get('AccessModifier') in (None, 'amPrivate', 'private')
            and owner.get('GenerateNodeTitle') in (None, 'false')
            and ('GlobalNodeID' not in owner.attrib or bool(owner.get('GlobalNodeID'))), 'PRIVATE_NATIVE_OWNER_REQUIRED')
    require({item.tag for item in owner} <= {'InputPorts', 'OutputPorts', 'ServiceInputPorts', 'ServiceOutputPorts', 'Component', 'Position'}
            and all(len(owner.findall(tag)) == 1 for tag in ('InputPorts', 'OutputPorts', 'ServiceInputPorts', 'ServiceOutputPorts', 'Component'))
            and len(owner.findall('Position')) <= 1, 'UNKNOWN_OWNER_CONTEXT')
    for path, kind in (('InputSockets', 'Input'), ('OutputSockets', 'Output')):
        require(dict(component.find(path).attrib) == {beautify.XSI_TYPE: 'TBGModelGeneric' + kind + 'SocketItems'}, 'SOCKET_CONTAINER_CONTEXT')
    for position in owner.findall('Position'):
        require(set(position.attrib) <= {'Left', 'Top', 'Width', 'Height'} and not len(position)
                and closed_context.xml_whitespace(position.text), 'OWNER_POSITION_CONTEXT')
    require({item.tag for item in flow} <= {'Nodes', 'Links', 'ServiceNodes', 'ServiceLinks', 'Annotations'}
            and all(len(flow.findall(tag)) == 1 for tag in ('Nodes', 'Links', 'ServiceNodes'))
            and all(len(flow.findall(tag)) <= 1 for tag in ('ServiceLinks', 'Annotations')), 'FLOW_CONTAINER_CONTEXT')
    for tag in ('Nodes', 'Links', 'ServiceNodes', 'ServiceLinks', 'Annotations'):
        container = flow.find(tag)
        if container is not None:
            require(not container.attrib and all(child.tag == 'Item' for child in container), 'FLOW_CONTAINER_CONTEXT')
            unique(flow, tag)
    ids = [node.get('Guid').casefold() for path in ('Nodes', 'ServiceNodes') for node in flow.findall(path + '/Item')]
    require(len(ids) == len(set(ids)), 'SCOPED_NODE_COLLISION')
    ids = [node.get('Guid').casefold() for path in ('Links', 'ServiceLinks') for node in flow.findall(path + '/Item')]
    require(len(ids) == len(set(ids)), 'SCOPED_LINK_COLLISION')
    return owner


def frame(flow):
    """Raw selector privacy is separate from native input/schema decoding."""
    owner = native_frame(flow)
    require(owner.get('Visibility') in (None, 'mvPrivate')
            and owner.get('AccessModifier') in (None, 'amPrivate', 'private'), 'PRIVATE_NATIVE_OWNER_REQUIRED')
    return owner


def input_schema(flow, port):
    """Fresh ACTUAL InputNode marker to same-owner full identity-T input proof.

    A native marker carries no schema. Only its exact owning Tune input may
    supply the columns. An empty, synchronizing ColumnDefs is an open identity.
    Returned objects are actual XML; no virtual socket is ever constructed there.
    """
    require(isinstance(port, str) and port, 'INPUT_REQUIRED')
    owner = native_frame(flow)
    node = one(flow, 'ServiceNodes', boundary.GUID_INPUT_NODE)
    expected_node = boundary.build_input_node([], 'proof-only')
    for path in ('OutputPorts', 'Component/OutputSockets'):
        require(node.find(path) is not None and len(node.findall(path)) == 1, 'INPUT_NODE_CONTEXT')
        expected_node.find(path)[:] = [copy.deepcopy(item) for item in node.find(path)]
    if node.get('GlobalNodeID') is None:
        expected_node.attrib.pop('GlobalNodeID', None)
    else:
        require(bool(node.get('GlobalNodeID')), 'INPUT_NODE_GLOBAL_REQUIRED')
        expected_node.set('GlobalNodeID', node.get('GlobalNodeID'))
    if node.find('Position') is not None:
        require(len(node.findall('Position')) == 1, 'INPUT_NODE_POSITION_CONTEXT')
        position = node.find('Position')
        require(set(position.attrib) <= {'Left', 'Top', 'Width', 'Height'} and not len(position)
                and closed_context.xml_whitespace(position.text), 'INPUT_NODE_POSITION_CONTEXT')
        expected_node.append(copy.deepcopy(position))
    require(shell_equal(expected_node, node), 'INPUT_NODE_CONTEXT')
    paths = [(owner, 'InputPorts'), (owner, 'Component/InputSockets'),
             (node, 'OutputPorts'), (node, 'Component/OutputSockets')]
    for element, path in paths:
        unique(element, path)
    port_lists = [[item.get('Guid') for item in element.findall(path + '/Item')] for element, path in paths]
    require(all(values == port_lists[0] for values in port_lists), 'INPUT_CORRESPONDENCE')
    selected = [one(element, path, port) for element, path in paths]
    label = selected[0].get('DisplayName')
    require(isinstance(label, str), 'INPUT_API_LABEL_REQUIRED')
    api = beautify.etree.Element('Item', Guid=port, DisplayName=label)
    require(shell_equal(api, selected[0]) and shell_equal(api, selected[2]), 'INPUT_API_CONTEXT')
    columns = selected[1].findall('Socket/DataSource/ColumnDefs/Item')
    boundary.validate_table_transport(columns)
    for column in columns:
        require(closed_context.xml_whitespace(column.text) and closed_context.xml_whitespace(column.tail), 'SCHEMA_TEXT_CONTEXT')
    require(shell_equal(boundary.build_full_socket_item(port, label, 'T', columns), selected[1]), 'FULL_IDENTITY_T_REQUIRED')
    marker = boundary.build_marker_socket_item(port, label, 'T', columns)
    actual_socket = selected[3].find('Socket')
    require(actual_socket is not None and actual_socket.get('Virgin') in (None, 'true'), 'INPUT_MARKER_CONTEXT')
    if actual_socket.get('Virgin') is None:
        marker.find('Socket').attrib.pop('Virgin', None)
    else:
        marker.find('Socket').set('Virgin', 'true')
    require(shell_equal(marker, selected[3]), 'INPUT_MARKER_CONTEXT')
    return {'owner': owner, 'input_node': node, 'input': port, 'label': label, 'columns': columns,
            'elements': selected, 'schema_basis': 'owner_full_identity_t' if columns else 'owner_open_identity_t'}


def trace_input_origin(roots, module, scope, guid, port, terminal, columns, *, terminal_kind="input", _native_reference_index=None):
    """Trace actual identity-T seams to one proved scoped InputNode endpoint."""
    import transport
    require(terminal_kind in ('input', 'output') and len(terminal) == (3 if terminal_kind == 'input' else 4), 'TYPED_TERMINAL_REQUIRED')
    maps={name:beautify.workflows(root) for name,root in roots.items()}
    native = _native_reference_index
    if native is None:
        native = {(row['module'],row['scope'],row['target']):row for row in carrier.native_reference_proofs(roots)}
    schema=[beautify.normalized(c) for c in boundary.project_table_columns(columns)]
    seen=set(); hops=[]
    while True:
        key=module,scope,guid,port
        require(key not in seen and len(seen)<128, 'ACTUAL_FEED_CYCLE_OR_LIMIT'); seen.add(key)
        flow=maps.get(module,{}).get(scope); require(flow is not None, 'ACTUAL_FEED_SCOPE_MISSING')
        if terminal_kind == 'output' and key == tuple(terminal):
            node = one(flow, 'Nodes', guid)
            require([beautify.normalized(c) for c in transport.table_schema(node, port)] == schema, 'ACTUAL_OUTPUT_TERMINAL_SCHEMA_CHANGED')
            return {'terminal':list(terminal), 'hops':hops}
        if guid == boundary.GUID_INPUT_NODE:
            decoded=input_schema(flow,port)
            require([beautify.normalized(c) for c in boundary.project_table_columns(decoded['columns'])] == schema, 'ACTUAL_FEED_SCHEMA_CHANGED')
            if terminal_kind == 'input' and (module,scope,port) == tuple(terminal): return {'terminal':list(terminal),'hops':hops}
            require(scope, 'ACTUAL_ROOT_INPUT_BARRIER')
            parent,_,owner=scope.rpartition('/')
            links=[l for l in maps[module][parent].findall('Links/Item') if (e:=beautify.endpoints(l)) and e[2:] == (owner,port)]
            require(len(links)==1, 'ACTUAL_INPUT_FEED_CARDINALITY')
            hops.append({'module':module,'scope':scope,'kind':'input_boundary','port':port,'link':links[0].get('Guid')})
            guid,port,_,_=beautify.endpoints(links[0]); scope=parent; continue
        node=one(flow,'Nodes',guid); engine=node.find('Component/Engine')
        require(engine is not None, 'ACTUAL_FEED_ENGINE_MISSING')
        if engine.get(beautify.XSI_TYPE) == 'TBGReferenceNodeComponentEngine':
            record=native.get((module,scope,guid)); require(record is not None, 'ACTUAL_NATIVE_FEED_REFERENCE_REQUIRED')
            hops.append({'module':module,'scope':scope,'kind':'native_reference','id':guid,'binding':record['binding'].get('Guid')})
            module,scope,guid=record['producer_module'],record['producer_scope'],record['producer'].get('Guid'); continue
        inner=node.find(INNER); require(inner is not None, 'ACTUAL_FEED_COMPUTATION_BARRIER')
        require(beautify.port_info(node,port,'Output') is not None and
                [beautify.normalized(c) for c in transport.table_schema(node,port)] == schema, 'ACTUAL_FEED_OUTPUT_SCHEMA')
        output=one(inner,'ServiceNodes',boundary.GUID_OUTPUT_NODE); socket=one(output,'Component/InputSockets',port)
        actual_columns=socket.findall('Socket/DataSource/ColumnDefs/Item'); boundary.validate_table_transport(actual_columns)
        require(shell_equal(boundary.build_full_socket_item(port,socket.get('DisplayName'),'T',actual_columns),socket), 'ACTUAL_FEED_FULL_OUTPUT_REQUIRED')
        links=[l for l in inner.findall('Links/Item') if (e:=beautify.endpoints(l)) and e[2:] == (boundary.GUID_OUTPUT_NODE,port)]
        require(len(links)==1, 'ACTUAL_OUTPUT_FEED_CARDINALITY')
        hops.append({'module':module,'scope':scope,'kind':'output_boundary','id':guid,'port':port,'link':links[0].get('Guid')})
        scope=beautify.scoped(scope,guid); guid,port,_,_=beautify.endpoints(links[0])


def unchanged_view_endpoints(root, node):
    """Exact unchanged same-parent Browse viewers; permit source NodeGuid only."""
    require(len(root.findall('ModelViews')) <= 1, 'ANCESTOR_VIEW_CONTAINER')
    views = root.find('ModelViews')
    if views is None:
        return set(), []
    require(not views.attrib and [item.tag for item in views] == ['Nodes', 'Links']
            and all(not item.attrib for item in views), 'ANCESTOR_VIEW_CONTAINER')
    unique(views, 'Nodes'); unique(views, 'Links'); unique(node, 'OutputPorts')
    allowed = set(); proved = []
    for link in views.findall('Links/Item'):
        edge = beautify.endpoints(link)
        if not edge or node.get('Guid') not in (edge[0], edge[2]):
            continue
        edge = closed_context.canonical_link(link)
        require(edge[0] == node.get('Guid'), 'ANCESTOR_VIEW_SOURCE')
        one(node, 'OutputPorts', edge[1])
        viewer = one(views, 'Nodes', edge[2]); component = viewer.find('Component'); engine = viewer.find('Component/Engine')
        require(viewer.get('VendorGuid') == 'e6ed8484-b292-4534-a136-fd82df5cc01c'
                and set(viewer.attrib) <= {'Guid', 'DisplayName', 'VendorGuid', 'GlobalNodeID'}
                and component is not None and not component.attrib
                and engine is not None and dict(engine.attrib) == {beautify.XSI_TYPE: 'TBGBrowseView'}
                and len(component.findall('Engine')) == 1
                and {child.tag for child in component} == {'InputSockets', 'Engine'}
                and len(component.findall('InputSockets')) == 1
                and not viewer.findall('OutputPorts/Item')
                and len(viewer.findall('InputPorts')) == 1 and len(viewer.findall('InputPorts/Item')) == 1
                and len(viewer.findall('Component/InputSockets/Item')) == 1
                and {child.tag for child in viewer} == {'InputPorts', 'OutputPorts', 'ServiceInputPorts', 'ServiceOutputPorts', 'Component'},
                'ANCESTOR_NATIVE_VIEWER_REQUIRED')
        one(viewer, 'InputPorts', edge[3]); socket = one(viewer, 'Component/InputSockets', edge[3])
        require(socket.find('Socket') is not None and socket.find('Socket').get(beautify.XSI_TYPE) == 'TBGTuneDataSourceSocket'
                and beautify.port_info(viewer, edge[3], 'Input')['kind'] == 'T', 'ANCESTOR_VIEW_INPUT_REQUIRED')
        incoming = [item for item in views.findall('Links/Item')
                    if any(element.get('NodeGuid', '').casefold() == edge[2].casefold() for element in item.iter())]
        require(incoming == [link] and not any(item.get('Guid', '').casefold() == edge[2].casefold()
                                              for item in root.findall('WorkFlow/Nodes/Item')), 'ANCESTOR_CLOSED_VIEW_ROUTE_REQUIRED')
        allowed.add((link.find('SourcePort'), 'NodeGuid'))
        proved.append({'viewer': edge[2], 'link': link.get('Guid'), 'output': edge[1], 'input': edge[3]})
    return allowed, proved


def unobserved_owner_context(node, parent, documents):
    """Scan every native invocation frame, including unindexed XML observers."""
    guid = node.get('Guid')
    allowed = {(node, key) for key in ('Guid', 'GlobalNodeID', 'DisplayName')}
    for container in ('Links', 'ServiceLinks'):
        for route in parent.findall(container + '/Item'):
            edge = beautify.endpoints(route)
            if edge and guid in (edge[0], edge[2]) and beautify.valid_endpoints(beautify.node_map(parent), edge, container):
                allowed.update((route.find(tag), 'NodeGuid') for tag in ('SourcePort', 'TargetPort'))
    view_allowed, views = unchanged_view_endpoints(parent.getparent(), node)
    allowed.update(view_allowed)
    identity_uses(documents, {node.get('Guid'), node.get('GlobalNodeID')} - {None}, allowed)
    return views


def ancestor_base_context(roots, module, scope, node, index, documents):
    """Only an unchanged ROOT Generic declaration with zero actual callers.

    This is not a reusable/derived invocation waiver. The selected owner itself
    must remain unobserved; this proof applies only to an enclosing ROOT base.
    """
    require('/' not in scope, 'ANCESTOR_ROOT_BASE_REQUIRED')
    bindings = dependencies.vendor_bases(roots)
    selected = [binding for binding in bindings if binding['module'] == module
                and binding['scope'] == '' and binding['node'] is node]
    require(len(selected) == 1, 'ANCESTOR_UNIQUE_DECLARATION_REQUIRED')
    binding = selected[0]; item = binding['item']; declaration = binding['declaration']; alias = binding['alias']
    require(item.get('Guid') and set(item.attrib) <= {'Guid', 'Visibility'}
            and item.get('Visibility') in (None, 'mvPrivate', 'mvInternal', 'mvPublic', 'mvProtected')
            and len(item) == 1 and declaration.tag == 'Vendor' and not len(declaration)
            and set(declaration.attrib) <= {'BaseNodeGuid', 'BaseComponentVendorGuid', 'DerivedComponentVendorGuid',
                                            'OriginalComponentVendorGuid', 'Targets', 'Caption', 'Visibility'}
            and declaration.get('BaseNodeGuid') == scope and declaration.get('DerivedComponentVendorGuid') == alias
            and declaration.get('BaseComponentVendorGuid') == boundary.VENDOR_SUBMODEL
            and declaration.get('OriginalComponentVendorGuid') == boundary.VENDOR_SUBMODEL
            and declaration.get('Targets') in (None, 'ctDerivedNode')
            and all(closed_context.xml_whitespace(element.text) and closed_context.xml_whitespace(element.tail)
                    for element in (item, declaration)), 'ANCESTOR_LOCAL_NATIVE_DECLARATION_REQUIRED')
    require(sum((other['alias'] or '').casefold() == alias.casefold() for other in bindings) == 1,
            'ANCESTOR_AMBIGUOUS_ALIAS')
    for document in documents:
        for other in document.iter('Item'):
            component = other.find('Component')
            require(other.get('VendorGuid', '').casefold() != alias.casefold()
                    and (component is None or component.get('ReferencedVendorGuid', '').casefold() != alias.casefold()),
                    'ANCESTOR_CALLER_OR_OVERRIDE')
    for observation in index['observations']:
        if not any(target.get('module') == module and target.get('kind') == 'workflow'
                   and target.get('id') == scope for target in observation['targets']):
            continue
        require(observation['status'] == 'resolved'
                and observation['dependency_type'] in ('vendor_base', 'published_declaration')
                and observation['consumer'] == {'module': module, 'scope': '', 'id': alias, 'kind': 'vendor_declaration'}
                and observation['xml_path'] == roots[module].getroottree().getpath(declaration),
                'ANCESTOR_CALLER_OR_UNKNOWN_OBSERVATION')
    allowed = {(item, 'Guid'), (declaration, 'DerivedComponentVendorGuid')}
    identity_uses(documents, {alias, item.get('Guid')}, allowed)
    base_allowed = {(node, key) for key in ('Guid', 'GlobalNodeID', 'DisplayName')}
    base_allowed.add((declaration, 'BaseNodeGuid'))
    root_flow = roots[module].find('WorkFlow')
    for link in root_flow.findall('Links/Item'):
        edge = beautify.endpoints(link)
        if edge and scope in (edge[0], edge[2]) and beautify.valid_endpoints(beautify.node_map(root_flow), edge, 'Links'):
            base_allowed.update((link.find(tag), 'NodeGuid') for tag in ('SourcePort', 'TargetPort'))
    view_allowed, views = unchanged_view_endpoints(roots[module], node)
    base_allowed.update(view_allowed)
    identity_uses(documents, {node.get('Guid'), node.get('GlobalNodeID')} - {None}, base_allowed)
    return {'scope': scope, 'declaration': item.get('Guid'), 'alias': alias, 'actual_callers': 0, 'unchanged_views': views}


def validate(source, plan):
    beautify.exact_keys(plan, ['operation', 'source_sha256', 'scope_input_projections'],
                        ['operation', 'source_sha256', 'scope_input_projections'])
    require(plan['operation'] == 'scope_input_projection', 'OPERATION_REQUIRED')
    require(plan['source_sha256'] == beautify.file_hash(source), 'STALE_SOURCE')
    rows = plan['scope_input_projections']
    require(isinstance(rows, list) and rows, 'SELECTION_REQUIRED')
    infos, data, roots = beautify.load(source)
    extras = {name: beautify.parse_xml(payload) for name, payload in data.items()
              if name.lower().endswith('.xml') and not name.endswith('/Unit.xml')}
    documents = [*roots.values(), *extras.values()]
    index = dependencies.build(roots, extras)
    proofs = []; selected = set(); deliveries = set(); reserved = set()
    standard = {value for key, value in vars(boundary).items() if key.startswith('GUID_')} | {modules.REFERENCE_PORT}

    def reserve(objects):
        values = {value for obj in objects for item in obj.iter() for key, value in item.attrib.items()
                  if key in ('Guid', 'GlobalNodeID') and (key == 'GlobalNodeID' or value not in standard
                  or item.getparent() is not None and item.getparent().tag in ('Links', 'Nodes'))}
        require(not reserved.intersection(value.casefold() for value in values), 'GENERATED_ID_COLLISION')
        for value in values:
            for name in data:
                require(value.casefold() not in name.casefold(), 'GENERATED_XML_NAME_COLLISION')
            for document in documents:
                for item in document_elements(document):
                    contexts = [item.text or '', item.tail or '']
                    if isinstance(item, beautify.etree._ProcessingInstruction):
                        contexts.append(item.target)
                    if isinstance(item.tag, str):
                        contexts += [item.tag, *item.attrib, *item.attrib.values()]
                    require(not any(value.casefold() in text.casefold() for text in contexts), 'GENERATED_ID_COLLISION')
        reserved.update(value.casefold() for value in values)
        return sorted(values)

    for row in rows:
        beautify.exact_keys(row, FIELDS, FIELDS)
        module, scope, port = row['module'], row['scope'], row['input']
        require(isinstance(module, str) and module in roots and isinstance(scope, str) and scope
                and all(scope.split('/')) and isinstance(port, str) and port, 'SELECTION_IDENTITY_REQUIRED')
        key = (module, scope, port)
        require(key not in selected, 'DUPLICATE_SOURCE_ENDPOINT'); selected.add(key)
        for field in ('carrier_name', 'reference_name'):
            require(isinstance(row[field], str) and row[field].strip() and len(row[field]) <= 256, 'DISPLAY_NAME_REQUIRED')
        flows = beautify.workflows(roots[module]); flow = flows.get(scope)
        require(flow is not None, 'UNKNOWN_SCOPE')
        basis = input_schema(flow, port)
        # Prove every invocation ancestor as a native, private, unambiguous frame.
        ancestor_contexts = []; owner_views = []
        for length in range(1, len(scope.split('/')) + 1):
            ancestor_scope = '/'.join(scope.split('/')[:length])
            ancestor = frame(flows.get(ancestor_scope))
            parent_scope, _, guid = ancestor_scope.rpartition('/')
            require(one(flows[parent_scope], 'Nodes', guid) is ancestor, 'AMBIGUOUS_ANCESTRY')
            observed = any(any(target.get('module') == module and target.get('kind') == 'workflow'
                               and target.get('id') == ancestor_scope for target in observation['targets'])
                           for observation in index['observations'])
            if observed:
                require(ancestor_scope != scope, 'OWNER_OBSERVED_OR_REUSED')
                ancestor_contexts.append(ancestor_base_context(roots, module, ancestor_scope, ancestor, index, documents))
            else:
                views = unobserved_owner_context(ancestor, flows[parent_scope], documents)
                if ancestor_scope == scope:
                    owner_views = views
        uses = [item for item in flow.findall('Links/Item') if (edge := beautify.endpoints(item))
                and edge[:2] == (boundary.GUID_INPUT_NODE, port)]
        require(uses, 'INPUT_UNUSED')
        chosen = row['deliveries']
        require(isinstance(chosen, list) and chosen and all(isinstance(value, str) and value for value in chosen)
                and len(set(chosen)) == len(chosen), 'UNIQUE_DELIVERIES_REQUIRED')
        links = []
        for guid in chosen:
            link = one(flow, 'Links', guid); edge = beautify.endpoints(link)
            require(link in uses and len(link.findall('SourcePort')) == len(link.findall('TargetPort')) == 1
                    and set(link.find('SourcePort').attrib) == {'NodeGuid', 'PortGuid'}
                    and not len(link.find('SourcePort')) and closed_context.xml_whitespace(link.find('SourcePort').text)
                    and beautify.valid_endpoints(beautify.node_map(flow), edge, 'Links'), 'EXACT_INPUT_DELIVERY_REQUIRED')
            receiver = beautify.node_map(flow)[edge[2]]
            require(beautify.port_info(receiver, edge[3], 'Input')['kind'] == 'T', 'TABLE_DELIVERY_REQUIRED')
            delivery = (module, scope, guid)
            require(delivery not in deliveries, 'DELIVERY_OVERLAP'); deliveries.add(delivery)
            links.append(link)
        links.sort(key=lambda link: flow.find('Links').index(link))
        parent_scope, _, owner_guid = scope.rpartition('/')
        parent = flows[parent_scope]
        feeds = [item for item in parent.findall('Links/Item') if (edge := beautify.endpoints(item)) and edge[2:] == (owner_guid, port)]
        require(len(feeds) == 1 and beautify.valid_endpoints(beautify.node_map(parent), beautify.endpoints(feeds[0]), 'Links'), 'ONE_OUTER_FEED_REQUIRED')
        require(beautify.port_info(beautify.node_map(parent)[beautify.endpoints(feeds[0])[0]], beautify.endpoints(feeds[0])[1], 'Output')['kind'] == 'T', 'TABLE_OUTER_FEED_REQUIRED')
        allowed = {(item, 'Guid') for item in basis['elements']}
        allowed.add((feeds[0].find('TargetPort'), 'PortGuid'))
        allowed.update((link.find('SourcePort'), 'PortGuid') for link in uses)
        identity_uses(documents, {port}, allowed)
        # No source InputNode/control identity changes; unknown observers of the
        # selected delivery itself are nevertheless unsafe when its source moves.
        identity_uses(documents, set(chosen), {(link, 'Guid') for link in links})
        ids = {kind: identity(plan['source_sha256'], module, scope, port, kind)
               for kind in ('carrier', 'global', 'input', 'output', 'reference', 'binding', 'feed')}
        require(len(set(value.casefold() for value in ids.values())) == len(ids)
                and not {value.casefold() for value in ids.values()} & {value.casefold() for value in standard}, 'GENERATED_ID_COLLISION')
        node = carrier.carrier_node(ids['carrier'], ids['global'], row['carrier_name'],
                                    [(ids['output'], ids['input'], basis['label'], basis['columns'])])
        reference = modules.reference(node, ids['reference']); reference.set('DisplayName', row['reference_name'])
        binding = carrier.reference_binding(node, reference, ids['binding'])
        feed = beautify.link(ids['feed'], boundary.GUID_INPUT_NODE, port, ids['carrier'], ids['input'])
        generated = {'carrier': node, 'reference': reference, 'binding': binding, 'feed': feed}
        identities = reserve(generated.values())
        proofs.append({'source_sha256': plan['source_sha256'], 'module': module, 'scope': scope, 'input': port, 'basis': basis, 'deliveries': links,
                       'residual': [link for link in uses if link not in links], 'generated': generated, 'ids': ids,
                       'identities': identities, 'ancestor_contexts': ancestor_contexts, 'owner_views': owner_views,
                       'had_service_links': flow.find('ServiceLinks') is not None})
    proofs.sort(key=lambda proof: (proof['module'], proof['scope'], proof['input']))
    require(beautify.file_hash(source) == plan['source_sha256'], 'SOURCE_CHANGED_DURING_VALIDATION')
    return {'source': str(source), 'plan': copy.deepcopy(plan), 'source_sha256': plan['source_sha256'],
            'infos': infos, 'data': data, 'roots': roots, 'proofs': proofs,
            'original_objects': dependencies.object_locations(roots, include_notes=True)}


def report(proof):
    return {'operation': 'scope_input_projection', 'source_sha256': proof['source_sha256'], 'module': proof['module'], 'scope': proof['scope'],
            'source_input_node': boundary.GUID_INPUT_NODE, 'source_input': proof['input'],
            'schema_basis': proof['basis']['schema_basis'],
            'columns': [dict(item.attrib) for item in proof['basis']['columns']],
            'deliveries': [{'link': item.get('Guid'), 'original_endpoint': list(beautify.endpoints(item))} for item in proof['deliveries']],
            'residual_deliveries': [item.get('Guid') for item in proof['residual']],
            'generated': dict(proof['ids']), 'generated_identities': list(proof['identities']),
            'unchanged_ancestor_declarations': copy.deepcopy(proof['ancestor_contexts']),
            'unchanged_owner_views': copy.deepcopy(proof['owner_views']),
            'generated_infrastructure': {'carriers': 1, 'references': 1, 'bindings': 1, 'feeds': 1, 'identity_routes': 1},
            'generated_api': {'inputs': [proof['ids']['input']], 'outputs': [proof['ids']['output']], 'kind': 'T'},
            'footprint': {'added_parent_nodes': 2, 'added_parent_links': 1, 'added_parent_service_links': 1,
                          'carrier_inputs': 1, 'carrier_outputs': 1, 'carrier_computations': 0, 'carrier_identity_routes': 1},
            'original_api_retained': True, 'computation_cloned': False, 'native_execution_verified': False,
            'inverse_contract': True, 'central_native_input_feed_support_required': True}


def rebuild(source, plan):
    state = validate(source, plan)
    roots = {name: closed_context.clone_document(root) for name, root in state['roots'].items()}
    result = dict(state['data'])
    for proof in state['proofs']:
        flow = beautify.workflows(roots[proof['module']])[proof['scope']]
        if flow.find('ServiceLinks') is None:
            beautify.etree.SubElement(flow, 'ServiceLinks')
        for kind, container in (('carrier', 'Nodes'), ('reference', 'Nodes'), ('binding', 'ServiceLinks'), ('feed', 'Links')):
            flow.find(container).append(copy.deepcopy(proof['generated'][kind]))
        for original in proof['deliveries']:
            endpoint = one(flow, 'Links', original.get('Guid')).find('SourcePort')
            endpoint.set('NodeGuid', proof['ids']['reference']); endpoint.set('PortGuid', proof['ids']['output'])
    for module in {proof['module'] for proof in state['proofs']}:
        result[module + '/Unit.xml'] = beautify.serialize(roots[module])
    return state, result, [report(proof) for proof in state['proofs']]


def verify_inverse(state, actual_roots, *, actual_data=None):
    """Reprove source facts; invert only exact actual generated infrastructure.

    Source computational/catalog/view payloads are never used to patch output.
    An optional complete member mapping also checks non-Unit XML and payloads.
    """
    fresh = validate(state['source'], state['plan'])
    require(fresh['source_sha256'] == state['source_sha256'], 'STALE_INVERSE_SOURCE')
    require(set(actual_roots) == set(fresh['roots']), 'UNIT_COVERAGE')
    if actual_data is not None:
        require(set(actual_data) == set(fresh['data']), 'MEMBER_COVERAGE')
        unit_names = {module + '/Unit.xml' for module in fresh['roots']}
        for name, payload in actual_data.items():
            if name in unit_names:
                actual = beautify.parse_xml(payload); module = name[:-9]
                require(beautify.normalized(actual) == beautify.normalized(actual_roots[module])
                        and beautify.document_envelope(actual) == beautify.document_envelope(actual_roots[module]), 'ACTUAL_DATA_ROOT_MISMATCH')
            else:
                require(payload == fresh['data'][name], 'NON_UNIT_MEMBER_CHANGED')
    restored = {name: closed_context.clone_document(root) for name, root in actual_roots.items()}
    absent = set()
    for proof in fresh['proofs']:
        flow = beautify.workflows(restored[proof['module']]).get(proof['scope'])
        actual_basis = input_schema(flow, proof['input'])
        require([beautify.normalized(item) for item in actual_basis['elements']] ==
                [beautify.normalized(item) for item in proof['basis']['elements']], 'ACTUAL_INPUT_API_CHANGED')
        for kind, container in (('carrier', 'Nodes'), ('reference', 'Nodes'), ('binding', 'ServiceLinks'), ('feed', 'Links')):
            expected = proof['generated'][kind]; actual = one(flow, container, expected.get('Guid'))
            require(beautify.normalized(actual) == beautify.normalized(expected) and actual.tail == expected.tail,
                    'ACTUAL_GENERATED_OBJECT_CHANGED:' + kind)
        require(carrier.is_carrier(one(flow, 'Nodes', proof['ids']['carrier'])), 'ACTUAL_NATIVE_CARRIER_REQUIRED')
        for original in proof['deliveries']:
            actual = one(flow, 'Links', original.get('Guid'))
            expected = copy.deepcopy(original)
            expected.find('SourcePort').set('NodeGuid', proof['ids']['reference'])
            expected.find('SourcePort').set('PortGuid', proof['ids']['output'])
            require(beautify.normalized(actual) == beautify.normalized(expected) and actual.tail == original.tail,
                    'ACTUAL_DELIVERY_CHANGED')
            endpoint = actual.find('SourcePort'); source = original.find('SourcePort')
            endpoint.set('NodeGuid', source.get('NodeGuid')); endpoint.set('PortGuid', source.get('PortGuid'))
        for kind, container in (('carrier', 'Nodes'), ('reference', 'Nodes'), ('binding', 'ServiceLinks'), ('feed', 'Links')):
            flow.find(container).remove(one(flow, container, proof['generated'][kind].get('Guid')))
        if not proof['had_service_links']:
            absent.add((proof['module'], proof['scope']))
    for module, scope in absent:
        flow = beautify.workflows(restored[module])[scope]
        container = flow.find('ServiceLinks')
        require(container is not None and not len(container) and not container.attrib
                and container.text is None and container.tail is None, 'CREATED_SERVICE_CONTAINER_CHANGED')
        flow.remove(container)
    for module, original in fresh['roots'].items():
        require(beautify.normalized(restored[module]) == beautify.normalized(original)
                and beautify.document_envelope(restored[module]) == beautify.document_envelope(original), 'INVERSE_ORIGINAL_DOCUMENT_CHANGED')
    return restored
