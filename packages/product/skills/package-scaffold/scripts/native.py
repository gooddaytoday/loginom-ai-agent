"""Native XML constructors for scenario shells and their interfaces."""


import copy
import uuid
from lxml import etree


XSI_NS = 'http://www.w3.org/2001/XMLSchema-instance'


XSI_TYPE = '{%s}type' % XSI_NS


NSMAP = {'xsi': XSI_NS}


VENDOR_SUBMODEL = 'a38d1b44-ce57-4f4c-9357-2adb8697d6f3'


VENDOR_INPUT_NODE = '7e5f7bff-98e8-481f-b976-6a548dc62bf6'


VENDOR_OUTPUT_NODE = '150ce531-44f3-4e4c-9a10-ae90ecef61fb'


VENDOR_VARIABLES_NODE = 'af096bfc-0c02-4126-89f5-bc3a1b585321'


GUID_INPUT_NODE = 'da493381-d79a-3458-8192-b3fa1602118b'


GUID_OUTPUT_NODE = '0227b0f2-f56a-3ccd-9002-2addf19da5bb'


GUID_VARS_NODE = '6620f9de-e585-39c7-88a9-35255088ebb7'


GUID_VARS_PORT = 'b671426b-642b-3e7c-b9a9-9653573f3199'


GUID_VARS_SYS_PORT = '0c7eccb7-0e65-36e9-89f4-1b674aca3b25'


GUID_VARS_SESSION_PORT = '87f24987-bc26-330f-aa19-5a67687c90a6'


GUID_VARS_PACKAGE_PORT = 'cdece2e4-848d-331b-96e0-b52a51909547'


GUID_VARS_USER_PORT = '8f72d2e6-ba56-3732-b12e-98badbeafe47'


GUID_SVC_SYNC_IN = '00bd0b43-e4b5-3ac1-b95a-ac1bee14f858'


GUID_SVC_SYNC_OUT = 'ca080ff0-2342-32b0-b480-586f9747bace'


GUID_SVC_COMPONENT_OUT = 'e98be5ba-c627-3a55-af82-a399dd13c73b'


GUID_SVC_DEPENDENT_OUT = '58922a98-d1ea-36de-9099-3ce26fe160e2'


SOCKET_DEF = {('T', 'in'): '05969d66-64f2-4d9f-b714-a2c9821461db', ('T', 'out'): 'd2278de3-ce0b-407b-9839-c05d14a1debe', ('V', 'in'): 'ba746e45-732e-4115-b420-f8f645b94c8d', ('V', 'out'): '269b1f91-f6d1-49b7-9a2b-e19a85ec13c5', ('Tree', 'in'): 'cb3d7821-577e-4f57-90f5-144813c71456', ('Tree', 'out'): '26dcc873-b27b-4846-b8c4-856e8dd59149'}


DEFAULT_VALUE_CONTAINER = {'dtString': 'TBGStringVariableContainer', 'dtBoolean': 'TBGBooleanVariableContainer', 'dtInteger': 'TBGIntegerVariableContainer', 'dtFloat': 'TBGFloatVariableContainer', 'dtDateTime': 'TBGDateTimeVariableContainer', 'dtVariant': 'TBGVariantVariableContainer'}


NAMESPACE = uuid.uuid5(uuid.NAMESPACE_URL, 'https://loginom.ru/package-scaffold/v1')


def new_guid(*parts):
    return str(uuid.uuid5(NAMESPACE, '/'.join((str(p) for p in parts))))


def _el(tag, **attrs):
    e = etree.Element(tag)
    for k, v in attrs.items():
        if v is not None:
            e.set(k, str(v))
    return e


def _sub(parent, tag, **attrs):
    e = _el(tag, **attrs)
    parent.append(e)
    return e


def build_service_ports(item, role):
    si = _sub(item, 'ServiceInputPorts')
    so = _sub(item, 'ServiceOutputPorts')
    if role != 'input':
        _sub(si, 'Item', Guid=GUID_SVC_SYNC_IN, Name='SynchronizationInputPort', DisplayName='Порядок выполнения')
    if role != 'output':
        _sub(so, 'Item', Guid=GUID_SVC_SYNC_OUT, Name='SynchronizationOutputPort', DisplayName='Порядок выполнения')
    _sub(so, 'Item', Guid=GUID_SVC_COMPONENT_OUT, Name='ComponentOutputPort', DisplayName='Компонент')
    _sub(so, 'Item', Guid=GUID_SVC_DEPENDENT_OUT, Name='DependentNodeOutputPort', DisplayName='Зависимые узлы')


TABLE_COLUMN_ATTRIBUTES = {'Name', 'DisplayName', 'DataType', 'DataKind', 'OriginType', 'InputColumnInfoName'}


COLUMN_MAPPING_VENDOR = '936daf67-3d6e-474b-982f-98133c27a35b'


def project_table_columns(columns):
    result = []
    names = set()
    for column in columns:
        if column.tag != 'Item' or set(column.attrib) - TABLE_COLUMN_ATTRIBUTES or (not column.get('Name')) or (not column.get('DataType')) or (column.get('Name') in names) or (column.text or '').strip():
            raise ValueError('Unsupported table boundary column definition')
        names.add(column.get('Name'))
        extensions = [child for child in column if isinstance(child.tag, str)]
        if len(extensions) > 1 or (extensions and extensions[0].tag != 'Extensions'):
            raise ValueError('Unsupported contextual table column metadata')
        if extensions:
            container = extensions[0]
            if container.attrib or (container.text or '').strip():
                raise ValueError('Unsupported table column extension container')
            for item in container:
                if not isinstance(item.tag, str):
                    continue
                extension = item.find('Extension')
                mapping = extension.find('Mapping') if extension is not None else None
                if item.tag != 'Item' or dict(item.attrib) != {'Guid': COLUMN_MAPPING_VENDOR} or len(item) != 1 or (extension is None) or (dict(extension.attrib) != {XSI_TYPE: 'TBGColumnDefMappingExtension'}) or (len(extension) != 1) or (mapping is None) or (not mapping.get('Source')) or (set(mapping.attrib) != {'Source'}) or len(mapping) or (item.text or '').strip() or (extension.text or '').strip() or (mapping.text or '').strip():
                    raise ValueError('Unsupported producer/value-relevant table column extension')
        projected = etree.Element('Item', **dict(column.attrib))
        projected.set('InputColumnInfoName', column.get('Name'))
        result.append(projected)
    return result


def build_full_socket_item(port_guid, label, kind, struct_items, *, dynamic_variables=False):
    if kind == 'T':
        struct_items = project_table_columns(struct_items)
    item = _el('Item', Guid=port_guid, DisplayName=label, SocketDefVendorGuid=SOCKET_DEF[kind, 'in'])
    socket = _sub(item, 'Socket')
    if kind == 'Tree':
        socket.set(XSI_TYPE, 'TBGTuneDataTreeSocket')
        _sub(socket, 'Constraints')
        tree = _sub(socket, 'DataTree')
        defs = _sub(tree, 'NodeDefTree')
        if struct_items:
            for original in struct_items:
                defs.append(copy.deepcopy(original))
        else:
            _sub(defs, 'Root', Name='Root', IsContainer='true', InputNodeInfoName='')
        return item
    socket.set(XSI_TYPE, 'TBGTuneDataSourceSocket' if kind == 'T' else 'TBGTuneVariablesSocket')
    _sub(socket, 'Constraints')
    container_tag = 'DataSource' if kind == 'T' else 'Variables'
    container = _sub(socket, container_tag)
    if kind == 'T' or not struct_items or (kind == 'V' and dynamic_variables):
        container.set('SyncThroughColumns' if kind == 'T' else 'SyncThroughVariables', 'true')
    items_tag = 'ColumnDefs' if kind == 'T' else 'Elements'
    items_el = _sub(container, items_tag)
    for it in struct_items:
        items_el.append(it)
    return item


def build_marker_socket_item(port_guid, label, kind, struct_items):
    item = _el('Item', Guid=port_guid, DisplayName=label, SocketDefVendorGuid=SOCKET_DEF[kind, 'out'])
    socket = _sub(item, 'Socket')
    socket.set(XSI_TYPE, 'TBGModelOutputSocket')
    if not struct_items:
        socket.set('Virgin', 'true')
    return item


def build_variables_node(scope_key):
    item = _el('Item', Guid=GUID_VARS_NODE, Name='VariablesNode', DisplayName='Переменные сценария', VendorGuid=VENDOR_VARIABLES_NODE, OriginalVendorGuid=VENDOR_VARIABLES_NODE, IsSealedVendor='true', GlobalNodeID=new_guid('vars-node-instance', scope_key))
    _sub(item, 'InputPorts')
    op = _sub(item, 'OutputPorts')
    ports = [(GUID_VARS_PORT, 'Variables', 'Переменные', 'TBGModelVariablesOutputSocket'), (GUID_VARS_SYS_PORT, 'SystemVariables', 'Переменные системы', 'TBGModelVariablesOutputSocket'), (GUID_VARS_SESSION_PORT, 'SessionVariables', 'Переменные сессии', 'TBGModelVariablesOutputSocket'), (GUID_VARS_PACKAGE_PORT, 'PackageVariables', 'Переменные пакета', 'TBGModelVariablesOutputSocket'), (GUID_VARS_USER_PORT, 'UserVariables', 'Переменные пользователя', 'TBGVariablesOutputSocket')]
    for guid, name, label, _socket_type in ports:
        _sub(op, 'Item', Guid=guid, Name=name, DisplayName=label)
    build_service_ports(item, 'variables')
    component = _sub(item, 'Component')
    out_sockets = _sub(component, 'OutputSockets')
    for guid, name, label, socket_type in ports:
        sock_item = _sub(out_sockets, 'Item', Guid=guid, Name=name, DisplayName=label)
        socket = _sub(sock_item, 'Socket')
        socket.set(XSI_TYPE, socket_type)
        if socket_type == 'TBGVariablesOutputSocket':
            socket.set('Virgin', 'true')
            _sub(_sub(socket, 'Variables'), 'Elements')
    engine = _sub(component, 'Engine')
    engine.set(XSI_TYPE, 'TBGModelVariablesComponentEngine')
    return item


def build_input_node(ports, scope_key):
    item = _el('Item', Guid=GUID_INPUT_NODE, Name='InputNode', DisplayName='Входной узел', VendorGuid=VENDOR_INPUT_NODE, OriginalVendorGuid=VENDOR_INPUT_NODE, IsSealedVendor='true', GlobalNodeID=new_guid('input-node-instance', scope_key))
    _sub(item, 'InputPorts')
    op = _sub(item, 'OutputPorts')
    for guid, label, kind, _items in ports:
        _sub(op, 'Item', Guid=guid, DisplayName=label)
    build_service_ports(item, 'input')
    component = _sub(item, 'Component')
    component.set(XSI_TYPE, 'TBGModelInputComponent')
    out_sockets = _sub(component, 'OutputSockets')
    out_sockets.set(XSI_TYPE, 'TBGModelGenericOutputSocketItems')
    for guid, label, kind, items in ports:
        out_sockets.append(build_marker_socket_item(guid, label, kind, items))
    return item


def build_output_node(ports, scope_key, *, dynamic_variables=()):
    item = _el('Item', Guid=GUID_OUTPUT_NODE, Name='OutputNode', DisplayName='Выходной узел', VendorGuid=VENDOR_OUTPUT_NODE, OriginalVendorGuid=VENDOR_OUTPUT_NODE, IsSealedVendor='true', GlobalNodeID=new_guid('output-node-instance', scope_key))
    ip = _sub(item, 'InputPorts')
    for guid, label, kind, _items in ports:
        _sub(ip, 'Item', Guid=guid, DisplayName=label)
    _sub(item, 'OutputPorts')
    build_service_ports(item, 'output')
    component = _sub(item, 'Component')
    component.set(XSI_TYPE, 'TBGModelOutputComponent')
    in_sockets = _sub(component, 'InputSockets')
    in_sockets.set(XSI_TYPE, 'TBGModelGenericInputSocketItems')
    for guid, label, kind, items in ports:
        in_sockets.append(build_full_socket_item(guid, label, kind, items, dynamic_variables=guid in dynamic_variables))
    return item


def build_submodel_item(guid, global_id, display_name, in_ports, out_ports, nodes_el, links_el, service_nodes_el, service_links_el, annotations_el, *, dynamic_variables=()):
    item = _el('Item', Guid=guid, DisplayName=display_name, VendorGuid=VENDOR_SUBMODEL, GlobalNodeID=global_id, GenerateNodeTitle='false')
    ip = _sub(item, 'InputPorts')
    for guid_p, label, _k, _i in in_ports:
        _sub(ip, 'Item', Guid=guid_p, DisplayName=label)
    op = _sub(item, 'OutputPorts')
    for guid_p, label, _k, _i in out_ports:
        _sub(op, 'Item', Guid=guid_p, DisplayName=label)
    build_service_ports(item, 'submodel')
    component = _sub(item, 'Component')
    in_sockets = _sub(component, 'InputSockets')
    in_sockets.set(XSI_TYPE, 'TBGModelGenericInputSocketItems')
    for guid_p, label, kind, items in in_ports:
        in_sockets.append(build_full_socket_item(guid_p, label, kind, items, dynamic_variables=guid_p in dynamic_variables))
    out_sockets = _sub(component, 'OutputSockets')
    out_sockets.set(XSI_TYPE, 'TBGModelGenericOutputSocketItems')
    for guid_p, label, kind, items in out_ports:
        out_sockets.append(build_marker_socket_item(guid_p, label, kind, items))
    engine = _sub(component, 'Engine')
    engine.set(XSI_TYPE, 'TBGModelGenericComponentEngine')
    model_unit = _sub(engine, 'ModelUnit')
    workflow = _sub(model_unit, 'WorkFlow')
    workflow.append(nodes_el)
    workflow.append(links_el)
    workflow.append(service_nodes_el)
    workflow.append(service_links_el)
    workflow.append(annotations_el)
    model_views = _sub(model_unit, 'ModelViews')
    _sub(model_views, 'Nodes')
    _sub(model_views, 'Links')
    _sub(item, 'Position', Left='0', Top='0')
    return item


def build_link_item(guid, src_node, src_port, tgt_node, tgt_port):
    item = _el('Item', Guid=guid)
    _sub(item, 'SourcePort', NodeGuid=src_node, PortGuid=src_port)
    _sub(item, 'TargetPort', NodeGuid=tgt_node, PortGuid=tgt_port)
    return item
