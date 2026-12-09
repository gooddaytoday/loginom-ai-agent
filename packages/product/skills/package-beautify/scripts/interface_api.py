"""Fresh read-only API evidence, independent of movement and workload proof.

Inventory accepts only an internally minted immutable assessment bundle, never
serialized verified flags. Resolution reuses native local and declared-library
resolvers. No virtual socket is written into package XML.
"""
import copy
import hashlib
import json
from pathlib import Path

import beautify
import boundary

_SEAL = object()
CONTROL_VARIABLES = '455b65c3-0587-3a9c-b47e-9b0d285bff3c'
CONNECTION_SOCKET = '6a368373-52c9-4178-941e-37d08ee647b1'
CONNECTION_SOCKET_ALTERNATE = '0a69a324-107f-4141-b201-0980f9d778e1'
LOOP_VENDOR = '9875bc6a-17a2-465f-b37a-7b300ac52324'
LOOP_STATUS = 'f7ae9674-6f69-3c95-9f14-9ee1fd7f6c01'


def require(value, reason):
    if not value: raise ValueError('INTERFACE_API_' + reason)


def digest(node):
    return hashlib.sha256(repr((beautify.normalized(node), node.tail if node is not None else None)).encode('utf-8')).hexdigest()


def roots_digest(roots):
    return hashlib.sha256(b''.join(name.encode('utf-8') + b'\0' + beautify.serialize(root) for name, root in sorted(roots.items()))).hexdigest()


def control_socket(node, item):
    """One canonical service socket, never an arbitrary extra ordinary input."""
    from closed_context import shell_equal, xml_whitespace
    ports = node.findall('ServiceInputPorts/Item')
    matches = [p for p in ports if p.get('Guid') == CONTROL_VARIABLES]
    require(len(matches) == 1 and matches[0].get('Name') == 'ControlVariables'
            and set(matches[0].attrib) <= {'Guid', 'Name', 'DisplayName'} and not len(matches[0])
            and xml_whitespace(matches[0].text) and xml_whitespace(matches[0].tail), 'UNPROVED_CONTROL_SERVICE_PORT')
    require(item.get('Guid') == CONTROL_VARIABLES and item.get('Name') == 'ControlVariables'
            and set(item.attrib) <= {'Guid', 'Name', 'DisplayName', 'SocketDefVendorGuid'}
            and item.get('SocketDefVendorGuid') in (None, beautify.SOCKET_DEF['V', 'in'])
            and len(item) == 1 and xml_whitespace(item.text) and xml_whitespace(item.tail), 'UNPROVED_CONTROL_SERVICE_SOCKET')
    expected = boundary.build_full_socket_item(CONTROL_VARIABLES, 'ControlVariables', 'V', []).find('Socket')
    expected.set('Virgin', 'true')
    require(shell_equal(expected, item[0]) and xml_whitespace(item[0].tail), 'UNPROVED_CONTROL_SERVICE_SCHEMA')


def complete(node, *, reference=False):
    """Validate complete unique ordinary API; service ports are separate."""
    import modules
    import endpoint_contracts
    require(node is not None and node.find('Component') is not None, 'MISSING_COMPONENT')
    endpoint_contracts.frame(node)
    result = {}
    for direction in ('Input', 'Output'):
        require(len(node.findall(direction + 'Ports')) == 1 and len(node.findall('Component/' + direction + 'Sockets')) <= 1
                and (not node.findall(direction + 'Ports/Item') or len(node.findall('Component/' + direction + 'Sockets')) == 1),
                'MISSING_OR_AMBIGUOUS_API_CONTAINER')
        ports = node.findall(direction + 'Ports/Item'); sockets = node.findall('Component/' + direction + 'Sockets/Item')
        ids = [p.get('Guid') for p in ports]; socket_ids = [p.get('Guid') for p in sockets]
        extra = [modules.REFERENCE_PORT] if reference and direction == 'Input' else []
        control = [s for s in sockets if s.get('Guid') == CONTROL_VARIABLES and s.get('Guid') not in ids]
        service_controls = [p for p in node.findall('Service'+direction+'Ports/Item')
                            if p.get('Guid') == CONTROL_VARIABLES or p.get('Name') == 'ControlVariables']
        if service_controls:
            require(direction == 'Input' and len(service_controls) == 1 and len(control) == 1, 'INCOMPLETE_CONTROL_SERVICE_API')
        if control:
            require(direction == 'Input' and len(control) == 1, 'UNPROVED_CONTROL_SERVICE_SOCKET')
            control_socket(node, control[0])
        service_ids = [p.get('Guid') for p in node.findall('Service'+direction+'Ports/Item')]
        require(all(ids) and len(ids) == len(set(value.casefold() for value in ids))
                and all(socket_ids) and len(socket_ids) == len(set(value.casefold() for value in socket_ids))
                and not set(value.casefold() for value in ids) & set(value.casefold() for value in service_ids if value)
                and [s.get('Guid') for s in sockets if s not in control] == ids + extra, 'INCOMPLETE_OR_DUPLICATE_API')
        require(not any(beautify.raw_inherited_context(socket) for socket in sockets), 'UNRESOLVED_SOCKET_DELTA')
        kinds = []
        for port in ports:
            info = endpoint_contracts.socket_contract(node, port.get('Guid'), direction, allow_marker=True)
            require(info['kind'] in ('T', 'V', 'Tree', 'connection'), 'UNSUPPORTED_SOCKET')
            kinds.append({'guid': port.get('Guid'), 'kind': info['kind']})
        result[direction.lower()] = len(ids); result[direction.lower() + '_ports'] = kinds
    for direction in ('Input', 'Output'):
        ports = node.findall('Service' + direction + 'Ports/Item'); ids = [p.get('Guid') for p in ports]
        require(all(ids) and len(ids) == len(set(value.casefold() for value in ids)), 'DUPLICATE_SERVICE_API')
        result['service_' + direction.lower()] = len(ids)
    result['api_sha256'] = hashlib.sha256(repr([beautify.normalized(node.find(path)) for path in
        ('InputPorts', 'OutputPorts', 'ServiceInputPorts', 'ServiceOutputPorts', 'Component/InputSockets', 'Component/OutputSockets')]).encode('utf-8')).hexdigest()
    return result


def adapt_reference_output_markers(expected, actual):
    """Recognition only: pure model-output markers may omit Virgin=true."""
    for template in expected.findall('Item'):
        matches = [item for item in actual.findall('Item') if item.get('Guid') == template.get('Guid')]
        if len(matches) != 1:
            continue
        socket = template.find('Socket'); original = matches[0].find('Socket')
        if (socket is not None and original is not None and
                dict(socket.attrib) == {beautify.XSI_TYPE:'TBGModelOutputSocket', 'Virgin':'true'} and
                dict(original.attrib) == {beautify.XSI_TYPE:'TBGModelOutputSocket'} and
                not len(original) and not (original.text or '').strip()):
            socket.attrib.pop('Virgin')


def connection_reference_cache(node, producer, binding):
    """Decode native Connection marker metadata only after target/binding proof."""
    from closed_context import canonical_link, shell_equal, xml_whitespace
    comp = node.find('Component'); cached = comp.findall('OutputSockets/Item')
    if not cached:
        require(not comp.findall('SocketTypes') and not comp.findall('OutputSockets'), 'INCOMPLETE_CONNECTION_CACHE')
        return
    ports = node.findall('OutputPorts/Item')
    require(len(comp.findall('OutputSockets')) == 1 and len(comp.findall('InputSockets')) == 1
            and len(comp.findall('SocketTypes')) == 1 and [s.get('Guid') for s in cached] == [p.get('Guid') for p in ports], 'REFERENCE_API_MISMATCH')
    targets = [p for p in node.findall('ServiceInputPorts/Item') if p.get('Name') == 'NodeReference']
    require(len(targets) == 1 and targets[0].get('Guid'), 'REFERENCE_SERVICE_API')
    expected_input = beautify.etree.Element('InputSockets')
    item = beautify.etree.SubElement(expected_input, 'Item', Guid=targets[0].get('Guid'), Name='NodeReference')
    beautify.etree.SubElement(beautify.etree.SubElement(item, 'Socket', {beautify.XSI_TYPE:'TBGModelInputSocket'}), 'Constraints')
    expected_output = beautify.etree.Element('OutputSockets')
    for port in ports:
        require(port.get('Name') == 'Connection' and set(port.attrib) <= {'Guid','Name','DisplayName'} and not len(port)
                and xml_whitespace(port.text) and xml_whitespace(port.tail), 'REFERENCE_API_MISMATCH')
        item = beautify.etree.SubElement(expected_output, 'Item', Guid=port.get('Guid'), Name='Connection')
        beautify.etree.SubElement(item, 'Socket', {beautify.XSI_TYPE:'TBGModelOutputSocket','Virgin':'true'})
    adapt_reference_output_markers(expected_output, comp.find('OutputSockets'))
    for actual, expected in [(comp.find('InputSockets'), expected_input), (comp.find('OutputSockets'), expected_output)]:
        view = copy.deepcopy(actual)
        for item in view.findall('Item'): item.attrib.pop('DisplayName', None)
        require(shell_equal(expected, view) and xml_whitespace(actual.tail), 'REFERENCE_API_MISMATCH')
    types = comp.find('SocketTypes')
    require(dict(types.attrib) == {'Count':str(len(ports))} and len(types) == len(ports)
            and xml_whitespace(types.text) and xml_whitespace(types.tail)
            and all(i.tag == 'I' and not i.attrib and not len(i) and i.text in (CONNECTION_SOCKET, CONNECTION_SOCKET_ALTERNATE) and xml_whitespace(i.tail) for i in types), 'REFERENCE_SOCKET_TYPE_MISMATCH')
    require([p.get('Guid') for p in producer.findall('OutputPorts/Item')] == [p.get('Guid') for p in ports], 'REFERENCE_API_MISMATCH')
    canonical_link(binding, service='Activatable' in binding.attrib)


def endpoint_cardinality(index, record, module, scope, caller):
    """Prove endpoint GUIDs/kinds only for a bounded unresolved column delta.

    No socket view is produced. Schema merge and all movement guards remain
    with the existing resolver, which rejected this named-column envelope.
    """
    import catalog_families
    from closed_context import xml_whitespace
    base = record['node']; require(base is not None and not beautify.raw_inherited_context(base), 'MATERIALIZED_BASE_API_REQUIRED')
    current = complete(base)
    require(set(caller.attrib) <= {'Guid','GlobalNodeID','Name','DisplayName','VendorGuid','OriginalVendorGuid','IsSealedVendor','Visibility','GenerateNodeTitle'}
            and all(c.tag in ('Component','InputPorts','OutputPorts','ServiceInputPorts','ServiceOutputPorts','Position') for c in caller), 'UNKNOWN_CARDINALITY_CALLER')
    for direction in ('Input','Output','ServiceInput','ServiceOutput'):
        require(len(caller.findall(direction+'Ports')) <= 1, 'DUPLICATE_CARDINALITY_CONTAINER')
        ports = caller.findall(direction+'Ports/Item'); ids = [p.get('Guid') for p in ports]
        require(all(ids) and len(ids) == len(set(g.casefold() for g in ids))
                and all(set(p.attrib) <= {'Guid','Name','DisplayName'} and not len(p) and xml_whitespace(p.text) and xml_whitespace(p.tail) for p in ports), 'UNKNOWN_CARDINALITY_PORT')
        if direction in ('Input','Output'):
            require(len(caller.findall(direction+'Ports')) == 1 and ids == [p.get('Guid') for p in base.findall(direction+'Ports/Item')], 'CARDINALITY_BASE_API_MISMATCH')
    for direction in ('Input','Output'):
        require(not {p.get('Guid').casefold() for p in caller.findall(direction+'Ports/Item')} &
                {p.get('Guid').casefold() for p in caller.findall('Service'+direction+'Ports/Item')}, 'CARDINALITY_PORT_COLLISION')
    component = caller.find('Component')
    require(len(caller.findall('Component')) == 1 and dict(component.attrib) == {
        beautify.XSI_TYPE:'TBGExecNodeComponent','ReferencedVendorGuid':record['alias']}
        and len(component) == 1 and component[0].tag == 'InternalComponent', 'UNKNOWN_CARDINALITY_COMPONENT')
    internal = component[0]
    require(dict(internal.attrib) == {beautify.XSI_TYPE:'IBGModelComponent.DerivedSchemeType'}
            and len(internal) == 1 and internal[0].tag == 'InputSockets', 'UNKNOWN_CARDINALITY_OVERRIDE')
    sockets = internal[0]
    require(sockets.get('__derived') == 'true' and set(sockets.attrib) <= {'__derived',beautify.XSI_TYPE}
            and sockets.get(beautify.XSI_TYPE) in (None,'TBGModelGenericInputSocketItems.DerivedSchemeType') and len(sockets), 'UNKNOWN_CARDINALITY_OVERRIDE')
    for element in (component, internal, sockets):
        require(xml_whitespace(element.text) and xml_whitespace(element.tail), 'UNKNOWN_CARDINALITY_TEXT')
    seen = set()
    for item in sockets:
        guid = item.get('__baseGuid')
        require(item.tag == 'Item' and guid and guid not in seen and dict(item.attrib) == {'__derived':'true','__baseGuid':guid}
                and len(item) == 1 and item[0].tag == 'Socket', 'UNKNOWN_CARDINALITY_SOCKET')
        seen.add(guid)
        info = beautify.port_info(base, guid, 'Input')
        require(guid in [p['guid'] for p in current['input_ports']] and info is not None and info['kind'] == 'T', 'CARDINALITY_SOCKET_KIND')
        socket = item[0]
        require(dict(socket.attrib) == {beautify.XSI_TYPE:'TBGTuneDataSourceSocket.DerivedSchemeType','__derived':'true'}
                and len(socket) == 1 and socket[0].tag == 'DataSource', 'UNKNOWN_CARDINALITY_SOCKET')
        source = socket[0]
        require(dict(source.attrib) == {'__derived':'true'} and len(source) == 1 and source[0].tag == 'ColumnDefs', 'UNKNOWN_CARDINALITY_SCHEMA')
        columns = source[0]
        require(dict(columns.attrib) == {'__derived':'true'} and len(columns), 'UNKNOWN_CARDINALITY_SCHEMA')
        for element in (item, socket, source, columns):
            require(xml_whitespace(element.text) and xml_whitespace(element.tail), 'UNKNOWN_CARDINALITY_TEXT')
        names = set()
        for column in columns:
            name = column.get('Name')
            require(column.tag == 'Item' and not len(column) and name and name not in names
                    and set(column.attrib) <= catalog_families.COLUMN_FIELDS
                    and column.get('DataType') in boundary.DEFAULT_VALUE_CONTAINER and column.get('DataType') != 'dtVariant'
                    and column.get('InputColumnInfoName',name) == name
                    and xml_whitespace(column.text) and xml_whitespace(column.tail), 'UNKNOWN_CARDINALITY_COLUMN')
            names.add(name)
    binding = catalog_families.api_service_binding(index, record, module, scope, caller)
    return {**current, 'basis':'fresh unique native endpoint/cardinality proof; column schema unresolved',
            'capability':'ordinary_endpoint_cardinality_and_kinds', 'schema_verified':False,
            'schema_unverified_reason':'named primitive column delta requires an unsupported schema merge',
            'service_input':len(caller.findall('ServiceInputPorts/Item')), 'service_output':len(caller.findall('ServiceOutputPorts/Item')),
            'caller_sha256':digest(caller), 'base_sha256':digest(base), 'declaration_sha256':digest(record['item']),
            'binding_sha256':digest(binding['link']) if binding else None, 'override_sha256':digest(sockets),
            'api_sha256':hashlib.sha256(repr((current['api_sha256'],digest(caller),digest(sockets))).encode()).hexdigest()}


def materialized(node):
    if (node.find('Component/Engine/ModelUnit') is None or beautify.raw_inherited_context(node)
            or node.get('IsDerivedVendor') == 'true' or node.find('Component').get('ReferencedVendorGuid')
            or node.find('Component').get(beautify.XSI_TYPE) == 'TBGLoopComponent'):
        return None
    try: return {**complete(node), 'basis': 'complete current materialized ordinary XML API', 'caller_sha256': digest(node)}
    except ValueError: return None


def loop_endpoint_cardinality(index, module, scope, caller):
    """Bounded native Loop endpoint proof; no effective socket/schema view.

    Status table kind is a semantic inference from Loginom QA1261/QA1262
    and the native 7.2.10/7.4.1 Loop vendor/status endpoint contract.
    It establishes neither concrete socket class nor complete column schema.
    """
    import catalog_families
    import dependencies
    from closed_context import xml_whitespace
    def formatting(element):
        require(xml_whitespace(element.text) and xml_whitespace(element.tail), 'LOOP_UNKNOWN_XML_TEXT')
    def ports(node, direction):
        containers = node.findall(direction + 'Ports')
        require(len(containers) <= 1 and (direction not in ('Input','Output') or len(containers) == 1), 'LOOP_API_CONTAINER')
        rows = node.findall(direction + 'Ports/Item'); ids = [row.get('Guid') for row in rows]
        require(all(ids) and len(ids) == len({value.casefold() for value in ids}), 'LOOP_DUPLICATE_PORT')
        for container in containers:
            require(not container.attrib and all(child.tag == 'Item' for child in container), 'LOOP_UNKNOWN_PORT_CONTAINER')
            formatting(container)
        for row in rows:
            require(set(row.attrib) <= {'Guid', 'Name', 'DisplayName'} and not len(row), 'LOOP_UNKNOWN_PORT')
            formatting(row)
        return rows
    def base_sockets(component):
        """Adapter-local typed envelopes; complete() is deliberately unchanged."""
        input_types = {'TBGTuneDataSourceSocket':('T','DataSource'),
                       'TBGTuneVariablesSocket':('V','Variables'), 'TBGTuneDataTreeSocket':('Tree','DataTree')}
        for direction in ('Input','Output'):
            containers = component.findall(direction + 'Sockets')
            require(len(containers) == 1, 'LOOP_BASE_SOCKET_CONTAINER')
            container = containers[0]
            require(set(container.attrib) <= {beautify.XSI_TYPE}
                    and container.get(beautify.XSI_TYPE) in (None,'TBGModelGeneric' + direction + 'SocketItems')
                    and all(child.tag == 'Item' for child in container), 'LOOP_BASE_SOCKET_CONTAINER')
            formatting(container)
            for item in container:
                require(item.get('Guid') and set(item.attrib) <= {'Guid','Name','DisplayName','SocketDefVendorGuid'}
                        and len(item) == 1 and item[0].tag == 'Socket', 'LOOP_BASE_SOCKET_ENVELOPE')
                socket = item[0]; kind = None
                require(set(socket.attrib) <= {beautify.XSI_TYPE,'Virgin'} and socket.get('Virgin') in (None,'true'), 'LOOP_BASE_SOCKET_ATTRIBUTES')
                if direction == 'Input':
                    kind, payload = input_types.get(socket.get(beautify.XSI_TYPE), (None,None))
                    require(kind is not None and [child.tag for child in socket] == ['Constraints',payload], 'LOOP_BASE_SOCKET_TYPE')
                    constraints = socket[0]
                    require(not constraints.attrib and not len(constraints), 'LOOP_BASE_SOCKET_CONSTRAINTS')
                    formatting(constraints); formatting(socket[1])
                else:
                    require(socket.get(beautify.XSI_TYPE) == 'TBGModelOutputSocket' and not len(socket), 'LOOP_BASE_SOCKET_TYPE')
                    kind = next((kind for kind in ('T','V','Tree') if item.get('SocketDefVendorGuid') == beautify.SOCKET_DEF[kind,'out']), None)
                    require(kind is not None, 'LOOP_BASE_SOCKET_TYPE')
                require(item.get('SocketDefVendorGuid') in (None,beautify.SOCKET_DEF[kind,'in' if direction == 'Input' else 'out']), 'LOOP_BASE_SOCKET_KIND_CONFLICT')
                formatting(item); formatting(socket)
    component = caller.find('Component')
    require(len(caller.findall('Component')) == 1 and caller.get('VendorGuid') == LOOP_VENDOR
            and caller.get('OriginalVendorGuid') == LOOP_VENDOR and caller.get('IsSealedVendor') == 'true'
            and not beautify.raw_inherited_context(caller)
            and set(caller.attrib) <= {'Guid','GlobalNodeID','Name','DisplayName','VendorGuid','OriginalVendorGuid','IsSealedVendor','Visibility','GenerateNodeTitle'}
            and caller.get('Visibility') in (None,'mvPrivate','mvInternal','mvProtected','mvPublic')
            and all(child.tag in ('Component','InputPorts','OutputPorts','ServiceInputPorts','ServiceOutputPorts','Position') for child in caller), 'LOOP_NATIVE_CALLER_REQUIRED')
    fields = {beautify.XSI_TYPE,'ReferencedVendorGuid','LoopKind','GroupProcessingKind','GroupDataSourceSocketGuid','AppendIterationIdentifiers','IgnoreErrors'}
    require(set(component.attrib) == fields and component.get(beautify.XSI_TYPE) == 'TBGLoopComponent'
            and component.get('LoopKind') == 'lkGroupProcessing' and component.get('GroupProcessingKind') == 'gpkGroupByUniqueValues'
            and all(component.get(field) in ('true','false') for field in ('AppendIterationIdentifiers','IgnoreErrors'))
            and [child.tag for child in component] == ['InternalComponent','GroupColumns'], 'LOOP_UNSUPPORTED_CONFIGURATION')
    alias = component.get('ReferencedVendorGuid'); records = index.aliases.get(alias.casefold(), []) if alias else []
    require(len(records) == 1 and records[0]['alias'] == alias, 'LOOP_AMBIGUOUS_DECLARATION')
    record = records[0]; item = record['item']; vendor = record['vendor']; base = record['node']
    require(record['module'] == module and record['scope'] == scope and base is not None
            and dict(item.attrib) == {'Guid':alias} and len(item) == 1 and item[0] is vendor
            and set(vendor.attrib) <= {'BaseNodeGuid','IsAutoGeneratedVendor','BaseComponentVendorGuid','OriginalComponentVendorGuid','Caption','Description'}
            and vendor.get('IsAutoGeneratedVendor') == 'true' and not len(vendor)
            and vendor.get('BaseNodeGuid') == alias == base.get('Guid')
            and vendor.get('BaseComponentVendorGuid') == vendor.get('OriginalComponentVendorGuid') == base.get('VendorGuid') == boundary.VENDOR_SUBMODEL,
            'LOOP_AUTOGENERATED_SAME_OWNER_BASE_REQUIRED')
    # Raw claims matter even when Index intentionally skipped a malformed row.
    # Plain node GUIDs in other workflows do not belong to this catalog scan.
    claims = [candidate for root in index.roots.values() for candidate in root.findall('.//Vendors/Item')
              if any(element.get(field,'').casefold() == alias.casefold()
                     for element in (candidate, *candidate.findall('Vendor')) for field in ('Guid','DerivedComponentVendorGuid'))]
    require(claims == [item], 'LOOP_DECLARATION_SHADOW')
    definitions = [element for root in index.roots.values() for element in root.iter('Item')
                   if element.getparent() is not None and element.getparent().tag in ('Nodes','ServiceNodes')]
    require(not any(node is not base and node.get('GlobalNodeID','').casefold() == alias.casefold() for node in definitions), 'LOOP_BASE_GLOBAL_ALIAS_SHADOW')
    require([node for node in index.nodes[module, scope].values() if any(node.get(field,'').casefold() == alias.casefold()
            for field in ('Guid','GlobalNodeID'))] == [base]
            and not (index.globals.get(alias.casefold(), set()) - {base}), 'LOOP_BASE_ALIAS_SHADOW')
    for node in (base, caller):
        value = node.get('GlobalNodeID')
        require(not value or (index.globals.get(value.casefold()) == {node}
                and [definition for definition in definitions if definition.get('GlobalNodeID','').casefold() == value.casefold()] == [node]), 'LOOP_AMBIGUOUS_GLOBAL_IDENTITY')
    base_component = base.find('Component'); engine = base.find('Component/Engine'); unit = base.find('Component/Engine/ModelUnit')
    require(not beautify.raw_inherited_context(base) and base.get('IsDerivedVendor') != 'true'
            and base_component is not None and not base_component.attrib
            and engine is not None and dict(engine.attrib) == {beautify.XSI_TYPE:'TBGModelGenericComponentEngine'}
            and unit is not None and dependencies.native_workflow_owner(unit.find('WorkFlow')), 'LOOP_MATERIALIZED_GENERIC_BASE_REQUIRED')
    base_sockets(base_component)
    require(not any(beautify.raw_inherited_context(element) or '__baseName' in element.attrib
                    or element.get(beautify.XSI_TYPE,'').endswith('.DerivedSchemeType')
                    for container in base_component if container.tag in ('InputSockets','OutputSockets') for element in container.iter()),
            'LOOP_MATERIALIZED_BASE_SOCKETS_REQUIRED')
    current = complete(base)
    require(all(row['kind'] in ('T','Tree') for row in current['output_ports']), 'LOOP_UNSUPPORTED_BASE_OUTPUT_KIND')
    base_ports = {direction: ports(base, direction) for direction in ('Input','Output','ServiceInput','ServiceOutput')}
    caller_ports = {direction: ports(caller, direction) for direction in base_ports}
    require(not any(port.get('Guid').casefold() == LOOP_STATUS for rows in base_ports.values() for port in rows), 'LOOP_BASE_STATUS_COLLISION')
    ordinary = {p.get('Guid').casefold() for direction in ('Input','Output') for p in caller_ports[direction]}
    service = {p.get('Guid').casefold() for direction in ('ServiceInput','ServiceOutput') for p in caller_ports[direction]}
    require(not ordinary & service, 'LOOP_ORDINARY_SERVICE_COLLISION')
    require([p.get('Guid') for p in caller_ports['Input']] == [row['guid'] for row in current['input_ports']], 'LOOP_INPUT_API_MISMATCH')
    ignore = component.get('IgnoreErrors') == 'true'
    expected_outputs = [row['guid'] for row in current['output_ports']] + ([LOOP_STATUS] if ignore else [])
    require([p.get('Guid') for p in caller_ports['Output']] == expected_outputs
            and (not ignore or caller_ports['Output'][-1].get('Name') == 'IterationStatus'), 'LOOP_OUTPUT_STATUS_API_MISMATCH')
    for direction in ('ServiceInput','ServiceOutput'):
        expected = [(p.get('Guid'),p.get('Name')) for p in base_ports[direction]]
        if direction == 'ServiceInput': expected.append((catalog_families.BASE_PORT,'BaseNode'))
        require([(p.get('Guid'),p.get('Name')) for p in caller_ports[direction]] == expected, 'LOOP_SERVICE_API_MISMATCH')
    internal = component[0]; sockets = internal.find('InputSockets')
    require(dict(internal.attrib) == {beautify.XSI_TYPE:'IBGModelComponent.DerivedSchemeType'} and len(internal) == 1
            and sockets is not None and not len(sockets) and sockets.get('__derived') == 'true'
            and set(sockets.attrib) <= {'__derived',beautify.XSI_TYPE}
            and sockets.get(beautify.XSI_TYPE) in (None,'TBGModelGenericInputSocketItems.DerivedSchemeType'), 'LOOP_UNSUPPORTED_SOCKET_OVERRIDE')
    selected = component.get('GroupDataSourceSocketGuid')
    require([row for row in current['input_ports'] if row['guid'] == selected and row['kind'] == 'T'], 'LOOP_GROUP_TABLE_INPUT_REQUIRED')
    selected_socket = next(item for item in base_component.findall('InputSockets/Item') if item.get('Guid') == selected).find('Socket')
    require(selected_socket is not None and selected_socket.get(beautify.XSI_TYPE) == 'TBGTuneDataSourceSocket'
            and len(selected_socket.findall('DataSource')) == 1, 'LOOP_GROUP_TABLE_SCHEMA_REQUIRED')
    source = selected_socket.find('DataSource'); definitions = source.findall('ColumnDefs')
    require(set(source.attrib) <= {'SyncThroughColumns'} and source.get('SyncThroughColumns') in (None,'true','false'), 'LOOP_UNKNOWN_GROUP_SOURCE_ATTRIBUTES')
    require(len(definitions) == 1 and not definitions[0].attrib and all(child.tag == 'ColumnDefs' for child in source), 'LOOP_GROUP_COLUMNS_REQUIRED')
    formatting(selected_socket); formatting(source)
    columns = definitions[0]; names = [column.get('Name') for column in columns]
    require(all(names) and len(names) == len({name.casefold() for name in names})
            and all(column.tag == 'Item' and not len(column) and set(column.attrib) <= catalog_families.COLUMN_FIELDS
                    and column.get('DataType') in boundary.DEFAULT_VALUE_CONTAINER for column in columns), 'LOOP_AMBIGUOUS_GROUP_SCHEMA')
    groups = component[1]; require(not groups.attrib and len(groups), 'LOOP_GROUP_COLUMNS_REQUIRED')
    group_ids = []; group_names = []
    for group in groups:
        require(group.tag == 'Item' and set(group.attrib) == {'Guid'} and group.get('Guid')
                and len(group) == 1 and group[0].tag == 'Link' and set(group[0].attrib) == {'Name'} and not len(group[0])
                and group[0].get('Name') in names, 'LOOP_UNKNOWN_GROUP_COLUMN_LINK')
        group_ids.append(group.get('Guid').casefold()); group_names.append(group[0].get('Name'))
        formatting(group); formatting(group[0])
    require(len(group_ids) == len(set(group_ids)) and len(group_names) == len(set(group_names)), 'LOOP_DUPLICATE_GROUP_COLUMN')
    for element in (caller, component, internal, sockets, groups, item, vendor, base, base_component, engine, unit, columns, *columns): formatting(element)
    formatting(unit.find('WorkFlow')); formatting(index.units[module, scope].find('WorkFlow'))
    for ancestor in index.units[module, scope].find('WorkFlow').iterancestors(): formatting(ancestor)
    positions = caller.findall('Position')
    require(len(positions) <= 1 and all(set(p.attrib) <= {'Left','Top'} and not len(p) for p in positions), 'LOOP_UNKNOWN_POSITION')
    for position in positions: formatting(position)
    binding = native_api_binding(index, record, module, scope, caller)
    require(binding is not None and binding['binding_source_encoding'] == 'local', 'LOOP_LOCAL_MANDATORY_BINDING_REQUIRED')
    output_ports = current['output_ports'] + ([{'guid':LOOP_STATUS,'kind':'T'}] if ignore else [])
    inference = {'kind':'T','basis':'semantic inference: Loginom qa-1261 describes a column in iteration status; qa-1262 supports Team 7.2.0; native 7.2.10/7.4.1 Loop vendor/status GUID contract'} if ignore else None
    return {**current, 'input':len(current['input_ports']), 'output':len(output_ports), 'output_ports':output_ports,
            'service_input':len(caller_ports['ServiceInput']), 'service_output':len(caller_ports['ServiceOutput']),
            'basis':'fresh native autogenerated same-owner Loop endpoint/cardinality proof; schemas unresolved',
            'capability':'ordinary_endpoint_cardinality_and_kinds', 'schema_verified':False,
            'schema_unverified_reason':'Loop iteration identifiers and conditional status columns have no complete proven schema or concrete status socket class',
            'status_kind_inference':inference, 'caller_sha256':digest(caller), 'base_sha256':digest(base),
            'declaration_sha256':digest(item), 'binding_sha256':digest(binding['link']),
            **{key:value for key,value in binding.items() if key != 'link'},
            'base_module':module,'base_scope':scope,'base':base.get('Guid'),
            'api_sha256':hashlib.sha256(repr((current['api_sha256'],digest(caller),digest(base),digest(item),digest(binding['link']),inference)).encode('utf-8')).hexdigest()}


def local_alias_claims(roots):
    """Fence external fallback even when the strict local Index cannot be built."""
    claims = set()
    for root in roots.values():
        for item in root.findall('.//Vendors/Item'):
            for element in (item, *item.findall('Vendor')):
                for field in ('Guid', 'DerivedComponentVendorGuid'):
                    if element.get(field): claims.add(element.get(field).casefold())
    return claims


def native_api_binding(index, record, module, scope, caller):
    """Mandatory native API binding, with no family/movement authority.

    A local homonym can prove API consensus only through full exact payload
    equality. It never resolves which materialized invocation is executed.
    """
    import catalog_families
    import dependencies
    from closed_context import canonical_link, xml_whitespace
    base = record['node']; unit = index.units[module, scope]; flow = unit.find('WorkFlow')
    require(index.nodes[module, scope].get(caller.get('Guid')) is caller
            and caller.getparent() is flow.find('Nodes') and dependencies.native_workflow_owner(flow), 'NATIVE_CALLER_OWNER_REQUIRED')
    require(record['module'] == module and record['item'].getparent() is index.units[record['module'], record['scope']].find('Vendors')
            and dependencies.native_workflow_owner(index.units[record['module'], record['scope']].find('WorkFlow')), 'NATIVE_DECLARATION_OWNER_REQUIRED')
    # Include every native namespace, including catalog templates, views and
    # connections. Guid shadows are definitions too, not just GlobalNodeIDs.
    definitions = [element for root in index.roots.values() for element in root.iter('Item')
                   if element.getparent() is not None and element.getparent().tag in ('Nodes', 'ServiceNodes')]
    targets = {caller.get('Guid')}
    global_id = caller.get('GlobalNodeID')
    if global_id:
        matches = [node for node in definitions if any(node.get(field, '').casefold() == global_id.casefold() for field in ('Guid', 'GlobalNodeID'))]
        require(matches == [caller], 'AMBIGUOUS_CALLER_GLOBAL_IDENTITY')
        targets.add(global_id)
        require(all(link.getparent() is flow.find('ServiceLinks') for root in index.roots.values()
                    for link in root.findall('.//ServiceLinks/Item')
                    if any(port.get('NodeGuid', '').casefold() == global_id.casefold() for port in link.findall('TargetPort'))), 'FOREIGN_CALLER_GLOBAL_BINDING')
    folded = {value.casefold() for value in targets}
    links = [link for link in flow.findall('ServiceLinks/Item')
             if any(port.get('NodeGuid', '').casefold() in folded for port in link.findall('TargetPort'))]
    if base is None:
        require(not links, 'EMBEDDED_BINDING_UNSUPPORTED')
        return None
    require(index.nodes[record['module'], record['scope']].get(base.get('Guid')) is base
            and base.getparent() is index.units[record['module'], record['scope']].find('WorkFlow/Nodes'), 'NATIVE_BASE_OWNER_REQUIRED')
    require(len(links) == 1, 'MISSING_OR_CONFLICTING_BINDING')
    link = links[0]; edge = canonical_link(link, service=True)
    require(edge[2] in targets, 'NONCANONICAL_TARGET_IDENTITY')
    require(edge[1] == boundary.GUID_SVC_DEPENDENT_OUT and edge[3] == catalog_families.BASE_PORT, 'STANDARD_BINDING_PORTS_REQUIRED')
    require([(p.get('Guid'), p.get('Name')) for p in base.findall('ServiceOutputPorts/Item') if p.get('Guid') == edge[1]] == [(edge[1], 'DependentNodeOutputPort')]
            and [(p.get('Guid'), p.get('Name')) for p in caller.findall('ServiceInputPorts/Item') if p.get('Guid') == edge[3]] == [(edge[3], 'BaseNode')], 'STANDARD_BINDING_PORTS_REQUIRED')
    for node, path, guid in ((base, 'ServiceOutputPorts/Item', edge[1]), (caller, 'ServiceInputPorts/Item', edge[3])):
        port = next(port for port in node.findall(path) if port.get('Guid') == guid)
        require(set(port.attrib) <= {'Guid', 'Name', 'DisplayName'} and not len(port)
                and xml_whitespace(port.text) and xml_whitespace(port.tail), 'UNKNOWN_BINDING_SERVICE_API')
    homonyms = [node for guid, node in index.nodes[module, scope].items() if guid.casefold() == edge[0].casefold()]
    local = None
    if edge[0] == base.get('Guid') and homonyms == [base]:
        encoding = 'local'
    elif edge[0] == (base.get('GlobalNodeID') or (base.get('Guid') if not record['scope'] else None)) and index.globals[edge[0].casefold()] == {base}:
        require(not homonyms or homonyms == [base], 'GLOBAL_SCOPE_SHADOW')
        encoding = 'global'
    elif (edge[0] == base.get('Guid') and not base.get('GlobalNodeID') and record['scope']
          and not homonyms and record['scope'].split('/')[0] == scope.split('/')[0]):
        encoding = 'scoped'
    else:
        require(edge[0] == base.get('Guid') and len(homonyms) == 1 and homonyms[0] is not base
                and homonyms[0].get('Guid') == edge[0] and record['scope']
                and record['scope'].split('/')[0] == scope.split('/')[0], 'UNRESOLVED_OR_SHADOWED_BINDING')
        local = homonyms[0]
        require(local.getparent() is flow.find('Nodes') and not beautify.raw_inherited_context(local)
                and local.get('IsDerivedVendor') != 'true' and local.find('Component') is not None
                and not local.find('Component').get('ReferencedVendorGuid')
                and not beautify.raw_inherited_context(base) and base.get('IsDerivedVendor') != 'true'
                and not base.find('Component').get('ReferencedVendorGuid'), 'MATERIALIZED_CONSENSUS_SOURCES_REQUIRED')
        for source in (local, base):
            source_global = source.get('GlobalNodeID')
            if source_global:
                require([node for node in definitions if any(node.get(field, '').casefold() == source_global.casefold()
                        for field in ('Guid', 'GlobalNodeID'))] == [source], 'AMBIGUOUS_CONSENSUS_SOURCE_IDENTITY')
        complete(local); complete(base)
        for path in ('Component', 'InputPorts', 'OutputPorts', 'ServiceInputPorts', 'ServiceOutputPorts'):
            require(len(local.findall(path)) == len(base.findall(path)) <= 1
                    and beautify.normalized(local.find(path)) == beautify.normalized(base.find(path)), 'SOURCE_API_CONSENSUS_MISMATCH')
        encoding = 'equal_api_consensus'
    # Bind actual source documents and owner locations without putting API views
    # or new permissions into the strict native resolver cache.
    result = {'link': link, 'binding_source_encoding': encoding,
              'binding_target_encoding': 'guid' if edge[2] == caller.get('Guid') else 'global',
              'invocation_identity_verified': local is None,
              'native_owner_paths': {'caller': unit.getroottree().getpath(unit),
                                     'declared_source': index.units[record['module'], record['scope']].getroottree().getpath(index.units[record['module'], record['scope']])},
              'native_proof_sha256': hashlib.sha256(repr([(role, element.getroottree().getpath(element), digest(element))
                  for role, element in (('caller', caller), ('base', base), ('declaration', record['item']), ('binding', link), ('local_source', local))
                  if element is not None]).encode('utf-8')).hexdigest()}
    if local is not None:
        result['local_source_sha256'] = digest(local)
        result['local_source_module'] = module; result['local_source_scope'] = scope
    return result


def resolver_fingerprint(resolution):
    """Bind full native facts, preserving live XML ownership relationships.

    Each distinct XML document is hashed once, including its envelope; each
    effective element also binds its location in that document. Object keys
    cache XML work only and never stand in for an XML content fingerprint.
    """
    documents = {}
    def encode(value):
        if isinstance(value, beautify.etree._Element):
            tree = value.getroottree(); root = tree.getroot()
            if root not in documents:
                documents[root] = hashlib.sha256(repr((beautify.normalized(root), beautify.document_envelope(root))).encode('utf-8')).hexdigest()
            return ['xml', documents[root], tree.getpath(value)]
        if isinstance(value, dict):
            pairs = [[encode(key), encode(item)] for key, item in value.items()]
            return ['mapping', sorted(pairs, key=lambda pair: json.dumps(pair[0], sort_keys=True))]
        if isinstance(value, (list, tuple)):
            return [type(value).__name__, [encode(item) for item in value]]
        if isinstance(value, (set, frozenset)):
            return ['set', sorted((encode(item) for item in value), key=lambda item: json.dumps(item, sort_keys=True))]
        require(value is None or type(value) in (str, int, float, bool), 'UNSUPPORTED_NATIVE_RESOLVER_PAYLOAD')
        return value
    return hashlib.sha256(json.dumps(encode(resolution), sort_keys=True, separators=(',', ':')).encode('utf-8')).hexdigest()


class _Bundle:
    __slots__ = ('_seal', '_roots', '_meta', '_entries', '_failures', '_signature', '_resolution')

    def __init__(self, seal, roots, meta, entries, failures, resolution):
        require(seal is _SEAL, 'INTERNAL_FRESH_BUNDLE_REQUIRED')
        self._seal = seal; self._roots = roots_digest(roots)
        self._meta = copy.deepcopy(meta); self._entries = copy.deepcopy(entries); self._failures = copy.deepcopy(failures)
        self._resolution = resolution; self._signature = self.signature()

    def signature(self):
        return hashlib.sha256(json.dumps({'meta': self._meta, 'resolution': resolver_fingerprint(self._resolution), 'entries': [(list(key), row) for key, row in sorted(self._entries.items())],
                                          'failures': [(list(key), row) for key, row in sorted(self._failures.items())]}, sort_keys=True).encode()).hexdigest()

    @property
    def resolution(self):
        require(self._signature == self.signature(), 'ROOT_OR_RECEIPT_CHANGED')
        return self._resolution

    def report(self):
        return {**copy.deepcopy(self._meta), 'entries': [{'module': module, 'id': identity, **copy.deepcopy(row)} for (module, identity), row in sorted(self._entries.items())],
                'unverified': [{'module': module, 'id': identity, 'reason': reason} for (module, identity), reason in sorted(self._failures.items())]}


def entries(bundle, roots):
    if bundle is None: return {}, {}
    require(isinstance(bundle, _Bundle) and bundle._seal is _SEAL, 'SERIALIZED_OR_USER_EVIDENCE_FORBIDDEN')
    require(bundle._roots == roots_digest(roots) and bundle._signature == bundle.signature(), 'ROOT_OR_RECEIPT_CHANGED')
    return copy.deepcopy(bundle._entries), copy.deepcopy(bundle._failures)


def fresh(source, roots, *, data=None, delivery_context=None, state='actual', plan_sha256=None, reuse=None):
    """Mint an immutable current assessment; validate every reuse dependency."""
    import catalog_families
    import carrier_projection
    import modules
    import package_metrics
    import quality
    import reference_access
    import agent_graph
    if data is None: _, data, _ = beautify.load(source)
    parsed = beautify.module_roots(data)
    require(roots_digest(parsed) == roots_digest(roots), 'ROOTS_DO_NOT_MATCH_CURRENT_MEMBERS')
    require(state in ('actual', 'predicted') and (state != 'predicted' or isinstance(plan_sha256, str) and plan_sha256), 'ASSESSMENT_STATE_REQUIRED')
    if state == 'actual':
        _, current_data, _ = beautify.load(source)
        require(current_data == data, 'ACTUAL_MEMBERS_DO_NOT_MATCH_SOURCE')
    context_value = delivery_context or Path(source).parent
    dependencies = quality.dependency_files(source, context_value, data=data)
    context = str(Path(context_value).resolve())
    package_sha = beautify.file_hash(source)
    meta = {'source_sha256': package_sha, 'package_roots_sha256': roots_digest(roots), 'delivery_context': context,
            'assessment_state': state, 'plan_sha256': plan_sha256,
            'members_sha256': hashlib.sha256(repr([(name, hashlib.sha256(value).hexdigest()) for name, value in sorted(data.items())]).encode()).hexdigest(),
            'libraries': [{key: row[key] for key in ('hint', 'path', 'inspection', 'policy', 'source_references_sha256', 'declaration_index')} for row in dependencies],
            'basis': 'fresh current package/roots/context/declarations/bindings; API proof grants no movement or workload permission'}
    if reuse is not None:
        entries(reuse, roots)
        require(reuse._meta == meta, 'STALE_CONTEXT_OR_DEPENDENCY')
        return reuse
    known = {}; failures = {}; views = {}
    local_claims = local_alias_claims(roots)
    resolution = quality.resolve(source, roots, delivery_context=context, data=data)
    effective = resolution[0]
    try: index = catalog_families.Index(roots)
    except ValueError: index = None
    all_nodes = {(module, beautify.scoped(scope, node.get('Guid') or node.get('__baseGuid'))): node for module, root in roots.items()
                 for scope, wf in beautify.workflows(root).items() for node in wf.findall('Nodes/Item')}
    for key, node in all_nodes.items():
        candidate = package_metrics.interface_candidate(node)
        if candidate == 'model':
            component = node.find('Component')
            if component is not None and component.get(beautify.XSI_TYPE) == 'TBGLoopComponent':
                module, identity = key; scope = identity.rpartition('/')[0]
                if index is None: failures[key] = 'INTERFACE_API_LOOP_NATIVE_INDEX_UNAVAILABLE'
                else:
                    try: known[key] = loop_endpoint_cardinality(index, module, scope, node)
                    except (ValueError, TypeError, AttributeError) as error: failures[key] = str(error)
                continue
            direct = materialized(node)
            if direct is not None: known[key] = direct; continue
            if key in known or index is None: continue
            component = node.find('Component'); alias = component.get('ReferencedVendorGuid') if component is not None else None
            module, identity = key; scope = identity.rpartition('/')[0]
            if not alias: continue
            try:
                record = index.alias(alias); catalog_families.declaration_api_context(record)
                allowed = set(); view = catalog_families.socket_view(node, record['component'], record['node'], allowed)
                binding = native_api_binding(index, record, module, scope, node)
                current = complete(view)
                known[key] = {**current, 'basis': ('fresh exact local/declared-source API consensus; invocation identity unresolved'
                                        if binding and binding['binding_source_encoding'] == 'equal_api_consensus'
                                        else 'fresh unique local native declaration/socket/base binding'),
                              'caller_sha256': digest(node), 'base_sha256': digest(record['node'] if record['node'] is not None else record['component']),
                              'declaration_sha256': digest(record['item']), 'binding_sha256': digest(binding['link']) if binding else None,
                              **({key: value for key, value in binding.items() if key != 'link'} if binding else {}),
                              'base_module': record['module'], 'base_scope': record['scope'], 'base': record['node'].get('Guid') if record['node'] is not None else None}
                views[module, scope, node.get('Guid')] = view
            except (ValueError, TypeError, AttributeError) as error:
                failures[key] = str(error)
                if str(error) == 'CATALOG_FAMILY_EXPLICIT_TABLE_SCHEMA_REQUIRED':
                    try: known[key] = endpoint_cardinality(index, record, module, scope, node)
                    except ValueError as refusal: failures[key] = str(refusal)
    # Existing exact Connection proof covers native connection references whose
    # sockets are implicit in that known component type. It does not move them.
    connection_refs = {}
    reference_access.classify(roots, {**effective, **views}, _api_callback=lambda row: connection_refs.update({(row['module'],row['owner']):row}))
    identities = carrier_projection.identity_definitions(roots)
    for key, node in all_nodes.items():
        if package_metrics.interface_candidate(node) != 'reference': continue
        module, identity = key; scope = identity.rpartition('/')[0]
        try:
            require(node.get('Guid') and not beautify.raw_inherited_context(node), 'REFERENCE_HEADER_DELTA_UNRESOLVED')
            if key in connection_refs:
                row = connection_refs[key]
                require(not node.findall('InputPorts/Item'), 'CONNECTION_REFERENCE_INPUTS_UNSUPPORTED')
                ports = node.findall('OutputPorts/Item'); ids = [p.get('Guid') for p in ports]
                require(all(ids) and len(ids) == len(set(ids)), 'DUPLICATE_REFERENCE_API')
                producer = next(n for n in roots[module].findall('Connections/Nodes/Item') if n.get('Guid') == row['connection'])
                definitions = identities.get(row['engine_global_id'].casefold(), [])
                require(len(definitions)==1 and definitions[0]['node'] is producer, 'AMBIGUOUS_CONNECTION_REFERENCE')
                for container in ('InputPorts','OutputPorts','ServiceInputPorts','ServiceOutputPorts'):
                    values=[p.get('Guid') for p in node.findall(container+'/Item')]
                    require(all(values) and len(values)==len(set(v.casefold() for v in values)), 'DUPLICATE_REFERENCE_API')
                source_ids = [p.get('Guid') for p in producer.findall('OutputPorts/Item')]
                require(ids == source_ids and len(source_ids) == len(set(source_ids)), 'REFERENCE_API_MISMATCH')
                binding = beautify.find_guid(beautify.workflows(roots[module])[scope], 'ServiceLinks', row['component_link'])
                connection_reference_cache(node, producer, binding)
                known[key] = {'input': 0, 'output': len(ids), 'service_input': len(node.findall('ServiceInputPorts/Item')),
                              'service_output': len(node.findall('ServiceOutputPorts/Item')), 'input_ports': [],
                              'output_ports': [{'guid': guid, 'kind': 'connection'} for guid in ids], 'api_sha256': digest(node),
                              'basis': 'fresh exact same-Unit ROOT Connection reference/port/binding proof', 'caller_sha256': digest(node),
                              'base_sha256': digest(producer), 'binding_sha256': digest(binding)}
                continue
            engine = node.find('Component/Engine'); value = engine.get('GlobalNodeID') if engine is not None else None
            targets = identities.get(value.casefold(), []) if value else []
            require(len(targets) == 1 and targets[0]['kind'] == 'workflow', 'UNRESOLVED_OR_AMBIGUOUS_REFERENCE')
            target = targets[0]; producer = target['node']; target_key = target['module'], target['id']
            require(target_key in known, 'REFERENCE_SOURCE_API_UNVERIFIED')
            producer_view = views.get((target['module'], target['scope'], producer.get('Guid')), producer)
            expected = modules.reference(producer_view, node.get('Guid'))
            # Same exact unique-self declaration proof as local_references.template.
            if node.get('GlobalNodeID'):
                own = identities.get(node.get('GlobalNodeID').casefold(), [])
                require(len(own) == 1 and own[0]['node'] is node, 'REFERENCE_IDENTITY_NOT_UNIQUE')
                expected.set('GlobalNodeID', node.get('GlobalNodeID'))
            actual_outputs = node.find('Component/OutputSockets')
            if actual_outputs is not None:
                adapt_reference_output_markers(expected.find('Component/OutputSockets'), actual_outputs)
            from closed_context import shell_equal
            require(shell_equal(agent_graph.result_contract(expected), agent_graph.result_contract(node)), 'REFERENCE_FULL_API_MISMATCH')
            carrier_projection.disposable_shell(node)
            source_ports = [p for p in producer.findall('ServiceOutputPorts/Item') if p.get('Guid') == boundary.GUID_SVC_COMPONENT_OUT]
            require(len(source_ports) == 1 and source_ports[0].get('Name') == 'ComponentOutputPort', 'REFERENCE_SOURCE_SERVICE_API')
            flow = beautify.workflows(roots[module])[scope]
            bindings = [link for link in flow.findall('ServiceLinks/Item') if (edge := beautify.endpoints(link)) and edge[2] == node.get('Guid')]
            require(len(bindings) == 1 and bindings[0].get('Guid'), 'REFERENCE_BINDING_UNVERIFIED')
            expected_link = carrier_projection.reference_binding(producer, node, bindings[0].get('Guid'))
            require(shell_equal(expected_link, bindings[0]), 'REFERENCE_BINDING_MISMATCH')
            carrier_projection.disposable_shell(bindings[0])
            reference_view = copy.deepcopy(node)
            for socket in reference_view.findall('Component/OutputSockets/Item'):
                socket.set('SocketDefVendorGuid', beautify.SOCKET_DEF['T', 'out'])
            current = complete(reference_view, reference=True)
            known[key] = {**current, 'basis': 'fresh unique native target complete API/template/component binding',
                          'caller_sha256': digest(node), 'base_sha256': digest(producer), 'binding_sha256': digest(bindings[0]),
                          'source_api_sha256': known[target_key]['api_sha256'], 'target_module': target['module'], 'target_id': target['id']}
        except ValueError as error: failures[key] = str(error)
    for row in resolution[2].get('opaque_external_references',[]):
        failures[row['module'],row['node']] = row.get('reason','external base not inspected; effective API unknown')
    for key, node in all_nodes.items():
        if package_metrics.interface_candidate(node) and key not in known: failures.setdefault(key, 'effective API has no complete current binding/socket proof')
    require(package_sha == beautify.file_hash(source) and dependencies == quality.dependency_files(source, context, data=data), 'SOURCE_OR_DEPENDENCY_CHANGED')
    for key in known: failures.pop(key, None)
    return _Bundle(_SEAL, roots, meta, known, failures, resolution)
