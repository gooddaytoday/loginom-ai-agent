"""Strict native endpoint facts; never computation or movement authority."""
import copy
import re

import beautify
import boundary


def require(value, reason):
    if not value:
        raise ValueError('ENDPOINT_' + reason)


def whitespace(element):
    require(re.fullmatch(r'[ \t\r\n]*', element.text or '') is not None
            and re.fullmatch(r'[ \t\r\n]*', element.tail or '') is not None, 'UNKNOWN_XML_TEXT')


def unique(parent, path, guid):
    rows = parent.findall(path); ids = [row.get('Guid') for row in rows]
    require(all(ids) and len(ids) == len({value.casefold() for value in ids}), 'AMBIGUOUS_IDENTITY')
    found = [row for row in rows if row.get('Guid') == guid]
    require(len(found) == 1, 'MISSING_SELECTED_IDENTITY')
    return found[0]


def pattern_metadata(payload):
    """Validate the observed dynamic float-pattern grammar, never emit columns."""
    require(dict(payload.attrib) == {'SyncThroughColumns': 'true'}
            and [child.tag for child in payload] == ['ColumnDefs', 'PatternDefs']
            and not payload[0].attrib and not payload[1].attrib, 'UNKNOWN_SCHEMA_CONTAINER')
    patterns = payload[1]
    require(len(patterns) > 0, 'UNSUPPORTED_PATTERN_SCHEMA')
    for element in payload.iter(): whitespace(element)
    for row in patterns:
        require(row.tag == 'Item' and not len(row) and set(row.attrib) == {'Guid', 'Name', 'DataType'}
                and re.fullmatch(r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}', row.get('Guid', '')) is not None
                and bool(row.get('Name', '').strip()) and row.get('DataType') == 'dtFloat', 'UNSUPPORTED_PATTERN_SCHEMA')
    for field in ('Guid', 'Name'):
        values = [row.get(field).casefold() for row in patterns]
        require(len(values) == len(set(values)), 'AMBIGUOUS_PATTERN_IDENTITY')


def frame(node, *, direction=None):
    """Validate the whole API, or the selected direction for endpoint facts.

    Empty socket collections may be absent. Special service/reference sockets
    are envelope-checked here; their meaning and allowed extras remain with
    the caller's existing native context proof.
    """
    require(node is not None and len(node.findall('Component')) == 1, 'NATIVE_COMPONENT_REQUIRED')
    component = node.find('Component')
    for element in (node, component): whitespace(element)
    require(direction in (None, 'Input', 'Output'), 'DIRECTION_REQUIRED')
    for direction in ((direction,) if direction is not None else ('Input', 'Output')):
        ordinary = node.findall(direction + 'Ports')
        service = node.findall('Service' + direction + 'Ports')
        collections = component.findall(direction + 'Sockets')
        require(len(ordinary) == 1 and len(service) <= 1 and len(collections) <= 1, 'AMBIGUOUS_CONTAINER')
        require(not len(ordinary[0]) or len(collections) == 1, 'MISSING_SOCKET_CONTAINER')
        ids = []
        for container in ordinary + service:
            require(not container.attrib and all(child.tag == 'Item' for child in container), 'UNKNOWN_CONTAINER')
            whitespace(container)
            values = [row.get('Guid') for row in container]
            require(all(values) and len(values) == len({value.casefold() for value in values}), 'AMBIGUOUS_IDENTITY')
            ids.append({value.casefold() for value in values})
            for row in container:
                require(set(row.attrib) <= {'Guid','Name','DisplayName'} and not len(row), 'UNKNOWN_PORT_ENVELOPE')
                whitespace(row)
        require(len(ids) == 1 or not ids[0] & ids[1], 'ORDINARY_SERVICE_COLLISION')
        for collection in collections:
            require(set(collection.attrib) <= {beautify.XSI_TYPE}
                    and collection.get(beautify.XSI_TYPE) in (None, 'TBGModelGeneric' + direction + 'SocketItems')
                    and all(child.tag == 'Item' for child in collection), 'UNKNOWN_CONTAINER')
            whitespace(collection)
            values = [row.get('Guid') for row in collection]
            require(all(values) and len(values) == len({value.casefold() for value in values}), 'AMBIGUOUS_IDENTITY')
            for item in collection:
                fields = {'Guid','Name','DisplayName','SocketDefVendorGuid'}
                # Exact native input metadata, retained verbatim. It grants no
                # permission to omit deliveries or change optional semantics.
                for field, value, kind, socket_type in (
                        ('Optional', 'sioTrue', 'T', 'TBGTuneDataSourceSocket'),
                        ('EmptyName', 'true', 'V', 'TBGTuneVariablesSocket')):
                    if (direction == 'Input' and item.get(field) == value and len(item) == 1
                            and item[0].get(beautify.XSI_TYPE) == socket_type
                            and item.get('SocketDefVendorGuid') == boundary.SOCKET_DEF[kind, 'in']):
                        fields.add(field)
                require(set(item.attrib) <= fields
                        and len(item) == 1 and item[0].tag == 'Socket', 'UNKNOWN_SOCKET_ENVELOPE')
                socket = item[0]
                require(set(socket.attrib) <= {beautify.XSI_TYPE,'Virgin'} and socket.get('Virgin') in (None,'true'), 'UNKNOWN_SOCKET_ATTRIBUTES')
                require(not any(beautify.raw_inherited_context(element) or '__baseName' in element.attrib
                                or element.get(beautify.XSI_TYPE, '').endswith('.DerivedSchemeType') for element in item.iter()), 'INHERITED_SOCKET')
                whitespace(item); whitespace(socket)
    return component


def socket_contract(node, port, direction='Output', *, allow_marker=False):
    """Read one fresh XML endpoint, without inspecting computational Engine.

    Marker facts require an authoritative native boundary context in the
    caller. A synchronized table's ColumnDefs are cache metadata, even when
    nonempty; they never establish the full runtime field set.
    """
    require(direction in ('Input', 'Output'), 'DIRECTION_REQUIRED')
    component = frame(node, direction=direction)
    selected = unique(node, direction + 'Ports/Item', port)
    item = unique(component, direction + 'Sockets/Item', port)
    socket = item[0]
    kind = None; marker = False; payload_tag = None
    native = {'TBGDerivedDataSourceOutputSocket': ('T', 'DataSource'),
              'TBGDataSetOutputSocket': ('T', 'DataSource'),
              'TBGVariablesOutputSocket': ('V', 'Variables'),
              'TBGDerivedVariablesOutputSocket': ('V', 'Variables')}
    tune = {'TBGTuneDataSourceSocket': ('T', 'DataSource'),
            'TBGTuneVariablesSocket': ('V', 'Variables'), 'TBGTuneDataTreeSocket': ('Tree', 'DataTree')}
    socket_type = socket.get(beautify.XSI_TYPE)
    if direction == 'Input' and socket_type in tune:
        kind, payload_tag = tune[socket_type]
        require([child.tag for child in socket] == ['Constraints', payload_tag]
                and not socket[0].attrib and not len(socket[0]), 'UNKNOWN_INPUT_SOCKET')
        whitespace(socket[0])
    elif direction == 'Output' and socket_type in native:
        kind, payload_tag = native[socket_type]
        require([child.tag for child in socket] == [payload_tag], 'UNKNOWN_OUTPUT_SOCKET')
    elif direction == 'Output' and socket_type in ('TBGModelOutputSocket', 'TBGModelVariablesOutputSocket'):
        require(allow_marker and not len(socket), 'AUTHORITATIVE_CONTEXT_REQUIRED')
        kind = 'V' if socket_type == 'TBGModelVariablesOutputSocket' else next(
            (kind for kind in ('T', 'V', 'Tree') if item.get('SocketDefVendorGuid') == boundary.SOCKET_DEF[kind, 'out']), None)
        marker = True
    require(kind is not None, 'UNSUPPORTED_NATIVE_SOCKET')
    require(item.get('SocketDefVendorGuid') in (None, boundary.SOCKET_DEF[kind, 'in' if direction == 'Input' else 'out']), 'VENDOR_DIRECTION_OR_TYPE_CONFLICT')
    facts = {'kind': kind, 'socket': socket, 'socket_item': item,
             'name': selected.get('DisplayName') or selected.get('Name') or port,
             'items': [], 'dynamic_variables': False, 'schema_verified': False,
             'schema_status': 'context-required', 'stream_status': 'context-required'}
    if not marker:
        payload = socket.find(payload_tag)
        container = {'T':'ColumnDefs','V':'Elements','Tree':'NodeDefTree'}[kind]
        if payload.findall('PatternDefs'):
            require(kind == 'T' and direction == 'Output' and socket_type == 'TBGDerivedDataSourceOutputSocket',
                    'UNSUPPORTED_PATTERN_SOCKET')
            pattern_metadata(payload)
        else:
            require(len(payload.findall(container)) <= 1 and all(child.tag == container for child in payload), 'UNKNOWN_SCHEMA_CONTAINER')
        whitespace(payload)
    return {**facts, 'payload': None if marker else payload, 'marker': marker}


def read(node, port, direction='Output', *, allow_marker=False):
    facts = socket_contract(node, port, direction, allow_marker=allow_marker)
    require(not beautify.raw_inherited_context(node) and node.get('IsDerivedVendor') != 'true'
            and not node.find('Component').get('ReferencedVendorGuid'), 'UNRESOLVED_COMPONENT')
    return read_payload(facts)


def read_payload(facts):
    """Decode an already validated local descriptor; this grants no node context."""
    if facts['marker']:
        return facts
    kind = facts['kind']; payload = facts['payload']
    container_tag = {'T': 'ColumnDefs', 'V': 'Elements', 'Tree': 'NodeDefTree'}[kind]
    if payload.findall('PatternDefs'):
        require(kind == 'T' and facts['socket'].get(beautify.XSI_TYPE) == 'TBGDerivedDataSourceOutputSocket', 'UNSUPPORTED_PATTERN_SOCKET')
        pattern_metadata(payload)
    else:
        require(len(payload) == 1 and payload[0].tag == container_tag and not payload[0].attrib, 'UNKNOWN_SCHEMA_CONTAINER')
    for element in payload.iter(): whitespace(element)
    if kind == 'Tree':
        require(not any(key.lower().startswith('sync') for element in payload.iter() for key in element.attrib), 'DYNAMIC_TREE_UNPROVED')
        require(not payload.attrib, 'UNKNOWN_PAYLOAD_ATTRIBUTES')
        items = copy.deepcopy(list(payload[0]))
        require(len(items) == 1 and items[0].tag == 'Root' and items[0].get('Name'), 'UNSUPPORTED_TREE_SCHEMA')
        dynamic = False
    else:
        flag = 'SyncThroughColumns' if kind == 'T' else 'SyncThroughVariables'
        require(set(payload.attrib) <= {flag} and payload.get(flag) in (None, 'true', 'false'), 'UNKNOWN_PAYLOAD_ATTRIBUTES')
        dynamic = payload.get(flag) == 'true'
        items = list(payload[0])
        if kind == 'T':
            items = boundary.project_table_columns(items)
        else:
            if facts['socket'].get(beautify.XSI_TYPE) == 'TBGTuneVariablesSocket':
                items = boundary.project_variable_receiver_fields(items)
            names = [row.get('Name') for row in items]
            require(all(names) and len(names) == len(set(names))
                    and all(row.tag == 'Item' and not len(row) and set(row.attrib) <= {
                        'Name', 'DisplayName', 'DataType', 'DataKind', 'OriginType', 'InputVariableInfoName'} for row in items), 'UNSUPPORTED_VARIABLE_SCHEMA')
            items = copy.deepcopy(items)
    return {**facts, 'items': items, 'dynamic_variables': kind == 'V' and dynamic,
            'schema_verified': False,
            'schema_status': 'opaque-descriptor' if kind == 'Tree' else 'dynamic-cache' if dynamic else 'declared-descriptor' if items else 'unproved',
            'stream_status': 'closed-descriptor' if kind == 'Tree' else 'dynamic-full-stream' if dynamic else 'declared-descriptor' if items else 'unproved'}
