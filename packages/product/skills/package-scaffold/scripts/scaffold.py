"""Validate a scenario plan, build an XML package and verify the written archive."""
import argparse
from collections import defaultdict, deque
import copy
import hashlib
import html
import json
import math
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
import zipfile

from lxml import etree

import native
import layout
import native_contract
from note_format import normalize_note

MAX_PLAN_BYTES = 2 * 1024 * 1024
MAX_ARCHIVE_BYTES = 32 * 1024 * 1024
TYPES = {'string': 'dtString', 'integer': 'dtInteger', 'number': 'dtFloat',
         'boolean': 'dtBoolean', 'datetime': 'dtDateTime'}
REFERENCE_VENDOR = 'f92b7fc7-d460-4881-9f20-fb75d6c8451f'
REFERENCE_PORT = '66c6387c-574a-3a7a-b4a2-8a711477953b'
ID_PATTERN = re.compile(r'[a-z][a-z0-9_]{0,63}\Z')
PASCAL_CASE = re.compile(r'[A-Z][A-Za-z0-9]*\Z')


def require(condition, message):
    if not condition:
        raise ValueError(message)


def keys(value, allowed, required, context):
    require(isinstance(value, dict), context + ' must be an object')
    require(not set(value) - set(allowed) and set(required) <= set(value),
            context + ' has missing or unsupported keys')


def text(value, context, limit=4096, *, allow_empty=False):
    require(isinstance(value, str) and (allow_empty or value.strip()) and len(value) <= limit,
            context + ' must be nonempty text within its size limit')
    require(all(char in '\t\r\n' or 32 <= ord(char) <= 0xD7FF or
                0xE000 <= ord(char) <= 0xFFFD or 0x10000 <= ord(char) <= 0x10FFFF
                for char in value), context + ' contains invalid XML characters')
    return value


def identity(value, context):
    require(isinstance(value, str) and ID_PATTERN.fullmatch(value), context + ' has an invalid id')
    return value


def sequence(value, context, maximum=1000):
    require(isinstance(value, list) and len(value) <= maximum, context + ' must be a bounded list')
    return value


def notes(value, context):
    for item in sequence(value, context, 8):
        text(item, context, 8192)
        normalize_note(item, context)


def default_text(value, data_type):
    if data_type == 'string':
        require(isinstance(value, str), 'String default must be a string')
        text(value, 'String default', 4096, allow_empty=True)
        return value
    if data_type == 'boolean':
        require(type(value) is bool, 'Boolean default must be a boolean')
        return 'true' if value else 'false'
    if data_type == 'integer':
        require(type(value) is int and -(2 ** 63) <= value < 2 ** 63,
                'Integer default must be a signed 64-bit integer')
        return str(value)
    if data_type == 'number':
        try:
            finite = type(value) in (int, float) and math.isfinite(value)
        except OverflowError:
            finite = False
        require(finite, 'Number default must be finite')
        return str(value)
    raise ValueError('Datetime defaults require a qualified native format and are currently unsupported')


def fields(value, *, defaults=False, authored=False):
    names = set()
    for field in sequence(value, 'Fields', 256):
        keys(field, {'name', 'type', 'label', 'default'}, {'name', 'type'}, 'Field')
        name = text(field['name'], 'Field name', 128)
        require(not authored or PASCAL_CASE.fullmatch(name),
                f'Field name {name!r} must use Latin PascalCase')
        require(name not in names, 'Duplicate field name')
        names.add(name)
        require(isinstance(field['type'], str) and field['type'] in TYPES, 'Unsupported field type')
        if 'label' in field:
            text(field['label'], 'Field label', 256)
        if 'default' in field:
            require(defaults, 'Defaults are supported only for fixed variable inputs')
            default_text(field['default'], field['type'])


def ports(value, direction, *, authored=False):
    ids = set()
    for port in sequence(value, direction + ' ports', 4):
        keys(port, {'id', 'name', 'kind', 'mode', 'fields'},
             {'id', 'name', 'kind', 'mode'}, 'Port')
        name = identity(port['id'], 'Port')
        require(name not in ids, 'Duplicate port id')
        ids.add(name)
        text(port['name'], 'Port name', 256)
        require(port['kind'] in ('T', 'V'), 'Supported port kinds are T and V')
        require(port['mode'] in ('fixed', 'through'), 'Port mode must be fixed or through')
        require(port['mode'] != 'fixed' or 'fields' in port, 'Fixed ports require explicit fields')
        fields(port.get('fields', []), authored=authored, defaults=direction == 'input' and
               port['kind'] == 'V' and port['mode'] == 'fixed')


def acyclic(vertices, edges, context):
    outgoing = defaultdict(set)
    incoming = {vertex: 0 for vertex in vertices}
    for source, target in edges:
        if target not in outgoing[source]:
            outgoing[source].add(target)
            incoming[target] += 1
    ready = deque(vertex for vertex, count in incoming.items() if count == 0)
    visited = 0
    while ready:
        vertex = ready.popleft()
        visited += 1
        for target in outgoing[vertex]:
            incoming[target] -= 1
            if incoming[target] == 0:
                ready.append(target)
    require(visited == len(incoming), context + ' contains a dependency cycle')


def port_map(node, direction):
    return {port['id']: port for port in node.get(direction, [])}


def validate_decomposition(value, nodes, scopes, routed_edges):
    keys(value, {'work_items', 'required_boundaries', 'shared_leaves'},
         {'work_items', 'required_boundaries'}, 'Decomposition')
    leaves = {location for location, node in nodes.items()
              if node.get('kind', 'submodel') == 'submodel' and location not in scopes}
    work_owners = {}
    work_by_leaf = defaultdict(list)
    for item in sequence(value['work_items'], 'Work items'):
        item_keys = {'id', 'module', 'node', 'description', 'result', 'check'}
        keys(item, item_keys, item_keys, 'Work item')
        item_id = identity(item['id'], 'Work item')
        require(item_id not in work_owners, f'Duplicate work item: {item_id}')
        owner = (identity(item['module'], 'Work item module'), identity(item['node'], 'Work item node'))
        require(owner in leaves, f'Work item {item_id} requires a terminal submodel: {"/".join(owner)}')
        for key in ('description', 'result', 'check'):
            text(item[key], f'Work item {item_id} {key}')
        work_owners[item_id] = owner
        work_by_leaf[owner].append(item_id)
    for owner in sorted(leaves - work_by_leaf.keys()):
        raise ValueError(f'Unmapped terminal submodel: {"/".join(owner)}')

    explained = set()
    for share in sequence(value.get('shared_leaves', []), 'Shared leaves'):
        share_keys = {'module', 'node', 'reason', 'result', 'check'}
        keys(share, share_keys, share_keys, 'Shared leaf')
        owner = (identity(share['module'], 'Shared leaf module'), identity(share['node'], 'Shared leaf node'))
        require(len(work_by_leaf.get(owner, ())) >= 2 and owner not in explained,
                f'Shared leaf rationale must name a unique leaf with multiple work items: {"/".join(owner)}')
        for key in ('reason', 'result', 'check'):
            text(share[key], f'Shared leaf {"/".join(owner)} {key}')
        explained.add(owner)
    for owner, items in work_by_leaf.items():
        require(len(items) == 1 or owner in explained,
                f'Shared leaf needs a rationale, common result and check: {"/".join(owner)}')

    outgoing = defaultdict(list)
    for start, end in routed_edges:
        outgoing[start].append(end)
    boundaries = set()
    for boundary in sequence(value['required_boundaries'], 'Required boundaries', 4000):
        boundary_keys = {'from', 'to', 'reason', 'data_flow'}
        keys(boundary, boundary_keys, boundary_keys, 'Required boundary')
        source = identity(boundary['from'], 'Boundary source')
        target = identity(boundary['to'], 'Boundary target')
        label = f'Boundary {source} -> {target}'
        require(source in work_owners and target in work_owners, label + ' names an unknown work item')
        require(work_owners[source] != work_owners[target], label + ' requires distinct terminal submodels')
        require((source, target) not in boundaries, label + ' is duplicated')
        boundaries.add((source, target))
        text(boundary['reason'], label + ' reason')
        require(type(boundary['data_flow']) is bool, label + ' data_flow must be a boolean')
        if boundary['data_flow']:
            start = work_owners[source]
            end = work_owners[target]
            pending = [(*start, 'out', port['id']) for port in nodes[start].get('outputs', [])]
            seen = set(pending)
            while pending:
                vertex = pending.pop()
                if vertex[:2] == end and vertex[2] == 'in':
                    break
                for adjacent in outgoing.get(vertex, ()):
                    if adjacent not in seen:
                        seen.add(adjacent)
                        pending.append(adjacent)
            else:
                raise ValueError(label + ' has no routed data path between terminal submodels')


def validate_plan(plan):
    base_keys = {'version', 'package', 'modules'}
    keys(plan, base_keys | {'decomposition'}, base_keys, 'Plan')
    require(type(plan['version']) is int and plan['version'] in (1, 2), 'Unsupported plan version')
    authored = plan['version'] == 2
    require(('decomposition' in plan) == authored, 'Decomposition is required for version 2 only')
    keys(plan['package'], {'name'}, {'name'}, 'Package')
    text(plan['package']['name'], 'Package name', 160)
    modules = sequence(plan['modules'], 'Modules', 3)
    require(modules, 'At least one module is required')
    module_map = {}
    nodes = {}
    scopes = defaultdict(list)
    for module in modules:
        keys(module, {'id', 'name', 'nodes', 'links', 'notes'},
             {'id', 'name', 'nodes'}, 'Module')
        module_id = identity(module['id'], 'Module')
        require(module_id not in module_map, 'Duplicate module id')
        module_map[module_id] = module
        text(module['name'], 'Module name', 160)
        notes(module.get('notes', []), 'Module notes')
        local = {}
        for node in sequence(module['nodes'], 'Nodes', 1000):
            keys(node, {'id', 'name', 'kind', 'parent', 'inputs', 'outputs', 'notes', 'target'},
                 {'id', 'name'}, 'Node')
            node_id = identity(node['id'], 'Node')
            require(node_id not in local, 'Duplicate node id')
            local[node_id] = node
            nodes[module_id, node_id] = node
            text(node['name'], 'Node name', 160)
            notes(node.get('notes', []), 'Node notes')
            kind = node.get('kind', 'submodel')
            require(kind in ('submodel', 'reference'), 'Unsupported node kind')
            if kind == 'reference':
                require(not set(node) & {'parent', 'inputs', 'outputs'},
                        'Reference nodes must be at module root and derive their outputs')
                keys(node.get('target'), {'module', 'node'}, {'module', 'node'}, 'Reference target')
                identity(node['target']['module'], 'Reference module')
                identity(node['target']['node'], 'Reference node')
            else:
                require('target' not in node, 'Submodel cannot have a reference target')
                ports(node.get('inputs', []), 'input', authored=authored)
                ports(node.get('outputs', []), 'output', authored=authored)
        require(local, 'Every module must contain a submodel')
        for node_id, node in local.items():
            parent = node.get('parent')
            if parent is not None:
                identity(parent, 'Parent')
            ancestors = set()
            current = node
            while current.get('parent') is not None:
                parent_id = current['parent']
                identity(parent_id, 'Parent')
                require(parent_id in local and parent_id not in ancestors and parent_id != node_id,
                        'Missing parent or parent cycle')
                ancestors.add(parent_id)
                current = local[parent_id]
                require(current.get('kind', 'submodel') == 'submodel', 'Parent must be a submodel')
            require(len(ancestors) < 3, 'Submodel depth exceeds three levels')
            scopes[module_id, parent].append(node)
        for (owner_module, scope), children in scopes.items():
            if owner_module != module_id:
                continue
            require(len(children) <= 10, 'Screen exceeds ten ordinary nodes')
            if scope is not None:
                require(sum(child.get('kind', 'submodel') == 'submodel' for child in children) >= 2,
                        'A compound stage requires at least two substantive children')
        require(any(n.get('kind', 'submodel') == 'submodel' and n.get('parent') is None
                    for n in local.values()), 'Module requires a root submodel')
    require(len(nodes) <= 1000, 'Plan exceeds the total node limit')
    # Output contracts of references are derived from their exact producer.
    references = {}
    for location, node in nodes.items():
        if node.get('kind') != 'reference':
            continue
        target = node['target']
        identity(target['module'], 'Reference module')
        identity(target['node'], 'Reference node')
        producer = nodes.get((target['module'], target['node']))
        require(target['module'] != location[0] and producer is not None and
                producer.get('kind', 'submodel') == 'submodel' and producer.get('parent') is None,
                'Reference target must be a root submodel in another module of this package')
        require(producer.get('outputs') and all(p['kind'] == 'T' for p in producer['outputs']),
                'Reference target must expose table outputs only')
        references[location] = producer
    vertices = set()
    dependencies = []
    routed_edges = []
    for (module_id, node_id), node in nodes.items():
        outputs = references.get((module_id, node_id), node).get('outputs', [])
        for direction, values in [('in', node.get('inputs', [])), ('out', outputs)]:
            vertices.update((module_id, node_id, direction, port['id']) for port in values)
        for incoming in node.get('inputs', []):
            for outgoing in outputs:
                dependencies.append(((module_id, node_id, 'in', incoming['id']),
                                     (module_id, node_id, 'out', outgoing['id'])))
        if (module_id, node_id) in references:
            target = node['target']
            for port in outputs:
                edge = ((target['module'], target['node'], 'out', port['id']),
                        (module_id, node_id, 'out', port['id']))
                dependencies.append(edge)
                if authored:
                    routed_edges.append(edge)
    validated_links = []
    for module_id, module in module_map.items():
        occupied = set()
        for link in sequence(module.get('links', []), 'Links', 4000):
            keys(link, {'scope', 'from', 'to'}, {'from', 'to'}, 'Link')
            scope = link.get('scope')
            if scope is not None:
                identity(scope, 'Link scope')
                require((module_id, scope) in nodes, 'Unknown link scope')
            endpoints = []
            contracts = []
            for side in ('from', 'to'):
                endpoint = link[side]
                keys(endpoint, {'node', 'port'}, {'node'}, 'Endpoint')
                node_id = endpoint['node']
                require(isinstance(node_id, str), 'Endpoint node must be an id')
                identity(endpoint.get('port'), 'Endpoint port')
                if node_id in ('$input', '$output'):
                    require(scope is not None and (side == 'from') == (node_id == '$input'),
                            'Boundary endpoint has the wrong direction or scope')
                    owner = nodes[module_id, scope]
                    direction = 'inputs' if side == 'from' else 'outputs'
                    contract = port_map(owner, direction).get(endpoint.get('port'))
                    vertex = (module_id, scope, 'in' if side == 'from' else 'out', endpoint.get('port'))
                else:
                    identity(node_id, 'Endpoint node')
                    owner = nodes.get((module_id, node_id))
                    require(owner is not None and owner.get('parent') == scope, 'Link crosses a scenario boundary')
                    if side == 'from':
                        owner = references.get((module_id, node_id), owner)
                    contract = port_map(owner, 'outputs' if side == 'from' else 'inputs').get(endpoint.get('port'))
                    vertex = (module_id, node_id, 'out' if side == 'from' else 'in', endpoint.get('port'))
                require(contract is not None, 'Unknown endpoint port')
                endpoints.append(vertex)
                contracts.append(contract)
                vertices.add(vertex)
            require(not (link['from']['node'] == '$input' and link['to']['node'] == '$output'),
                    'A shell cannot simulate a computation with boundary pass-through')
            require(link['from']['node'] != link['to']['node'], 'Node self-link is unsupported')
            require(contracts[0]['kind'] == contracts[1]['kind'], 'Port kinds do not match')
            if contracts[0]['mode'] == contracts[1]['mode'] == 'fixed':
                available = {field['name']: field['type'] for field in contracts[0].get('fields', [])}
                require(all(available.get(field['name']) == field['type'] for field in contracts[1].get('fields', [])),
                        'Fixed receiver schema is incompatible with the producer')
            require(endpoints[1] not in occupied, 'Input has more than one producer or duplicate link')
            occupied.add(endpoints[1])
            dependencies.append(tuple(endpoints))
            if authored:
                routed_edges.append(tuple(endpoints))
            validated_links.append((module_id, scope, link))
    acyclic(vertices, dependencies, 'Plan')
    if authored:
        validate_decomposition(plan['decomposition'], nodes, scopes, routed_edges)
    return {'modules': module_map, 'nodes': nodes, 'scopes': scopes,
            'references': references, 'links': validated_links}


def unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, 'Duplicate JSON key: ' + key)
        result[key] = value
    return result


def plain_path(path):
    path = Path(path).absolute()
    for item in (path, *path.parents):
        if item.exists() or item.is_symlink():
            info = item.lstat()
            require(not item.is_symlink() and not getattr(info, 'st_file_attributes', 0) & 1024,
                    'Linked paths and reparse points are unsupported')
    return path


def read_plan(path):
    path = plain_path(path)
    require(path.is_file() and path.stat().st_size <= MAX_PLAN_BYTES, 'Plan file exceeds the size limit')
    with path.open('r', encoding='utf-8-sig') as stream:
        plan = json.load(stream, object_pairs_hook=unique_pairs,
                         parse_constant=lambda value: (_ for _ in ()).throw(ValueError('Nonfinite JSON number')))
    validate_plan(plan)
    return plan


def xml(root):
    return etree.tostring(root, encoding='utf-8', xml_declaration=True)


def field_items(port):
    result = []
    for field in port.get('fields', []):
        attributes = {'Name': field['name'], 'DataType': TYPES[field['type']], 'OriginType': 'iotCustom'}
        if 'label' in field:
            attributes['DisplayName'] = field['label']
        if port['kind'] == 'T':
            attributes['DataKind'] = 'dkDiscrete' if field['type'] in ('string', 'boolean', 'integer') else 'dkContinuous'
            attributes['InputColumnInfoName'] = field['name']
        item = etree.Element('Item', **attributes)
        if port['kind'] == 'V':
            attributes = {native.XSI_TYPE: native.DEFAULT_VALUE_CONTAINER[TYPES[field['type']]]}
            if 'default' in field:
                attributes['Value'] = default_text(field['default'], field['type'])
            etree.SubElement(item, 'DefaultValue', attributes)
        result.append(item)
    return result


def set_modes(container, ports):
    for item, port in zip(container, ports):
        target = item.find('Socket/' + ('DataSource' if port['kind'] == 'T' else 'Variables'))
        target.set('SyncThroughColumns' if port['kind'] == 'T' else 'SyncThroughVariables',
                   'true' if port['mode'] == 'through' else 'false')


def reference_node(producer, guid, name):
    item = etree.Element('Item', Guid=guid, DisplayName=name, VendorGuid=REFERENCE_VENDOR,
                         OriginalVendorGuid=REFERENCE_VENDOR, IsSealedVendor='true')
    etree.SubElement(item, 'InputPorts')
    ports = etree.SubElement(item, 'OutputPorts')
    ports.extend(copy.deepcopy(port) for port in producer.findall('OutputPorts/Item'))
    native.build_service_ports(item, 'submodel')
    etree.SubElement(item.find('ServiceInputPorts'), 'Item', Guid=REFERENCE_PORT,
                     Name='NodeReference', DisplayName='Ссылка на узел')
    component = etree.SubElement(item, 'Component', {native.XSI_TYPE: 'TBGReferenceNodeComponent'})
    inputs = etree.SubElement(component, 'InputSockets')
    port = etree.SubElement(inputs, 'Item', Guid=REFERENCE_PORT, Name='NodeReference', DisplayName='Ссылка на узел')
    socket = etree.SubElement(port, 'Socket', {native.XSI_TYPE: 'TBGModelInputSocket'})
    etree.SubElement(socket, 'Constraints')
    outputs = etree.SubElement(component, 'OutputSockets')
    for port in ports:
        socket = etree.SubElement(outputs, 'Item', **dict(port.attrib))
        etree.SubElement(socket, 'Socket', {native.XSI_TYPE: 'TBGModelOutputSocket', 'Virgin': 'true'})
    etree.SubElement(component, 'Engine', {native.XSI_TYPE: 'TBGReferenceNodeComponentEngine',
                                         'GlobalNodeID': producer.get('GlobalNodeID')})
    types = etree.SubElement(component, 'SocketTypes', Count=str(len(ports)))
    for _port in ports:
        etree.SubElement(types, 'I').text = native.SOCKET_DEF['T', 'out']
    etree.SubElement(item, 'Position', Left='0', Top='0')
    return item


def arrange(workflow, scope_key, scope_notes, *, name, nested, legacy=False):
    for index, content in enumerate(scope_notes):
        content = normalize_note(content, name)
        note = etree.SubElement(workflow.find('Annotations'), 'Item',
                                Guid=native.new_guid(scope_key, 'note', index), Text=content, StyleNum='4')
        etree.SubElement(note, 'Position', Left='0', Top=str(index * 8), Width='8', Height='8')
    return layout.arrange(workflow, nested=nested, legacy=legacy)


def compile_files(plan, *, legacy_geometry=False):
    state = validate_plan(plan)
    digest = hashlib.sha256(json.dumps(plan, sort_keys=True, ensure_ascii=False,
                                       separators=(',', ':'), allow_nan=False).encode('utf8')).hexdigest()
    def guid(*parts):
        return native.new_guid(digest, *parts)

    built = {}
    workflows = {}
    needed = {(node['target']['module'], node['target']['node'])
              for node in state['nodes'].values() if node.get('kind') == 'reference'}

    def specs(module_id, node_id, direction):
        return [(guid(module_id, node_id, direction, port['id']), port['name'], port['kind'], field_items(port))
                for port in state['nodes'][module_id, node_id].get(direction, [])]

    def scope_workflow(module_id, scope):
        workflow = etree.Element('WorkFlow')
        if scope is None:
            workflow.set(native.XSI_TYPE, 'TBGPackageModelWorkFlow')
        for tag in ('Nodes', 'Links', 'ServiceNodes', 'ServiceLinks', 'Annotations'):
            etree.SubElement(workflow, tag)
        scope_key = guid(module_id, scope or '$root')
        services = workflow.find('ServiceNodes')
        if scope is not None:
            services.append(native.build_input_node(specs(module_id, scope, 'inputs'), scope_key))
            output_node = native.build_output_node(specs(module_id, scope, 'outputs'), scope_key)
            set_modes(output_node.find('Component/InputSockets'), state['nodes'][module_id, scope].get('outputs', []))
            services.append(output_node)
        services.append(native.build_variables_node(scope_key))
        workflows[module_id, scope] = workflow
        for node in state['scopes'][module_id, scope]:
            node_id = node['id']
            if node.get('kind') == 'reference':
                continue
            inner = scope_workflow(module_id, node_id)
            item = native.build_submodel_item(guid(module_id, node_id), guid(module_id, node_id, 'global'),
                       node['name'], specs(module_id, node_id, 'inputs'), specs(module_id, node_id, 'outputs'),
                       *list(inner))
            workflows[module_id, node_id] = item.find('Component/Engine/ModelUnit/WorkFlow')
            set_modes(item.find('Component/InputSockets'), node.get('inputs', []))
            if (module_id, node_id) in needed:
                item.set('Visibility', 'mvInternal')
            built[module_id, node_id] = item
            workflow.find('Nodes').append(item)
        return workflow

    roots = {}
    for module_id, module in state['modules'].items():
        roots[module_id] = scope_workflow(module_id, None)
    for (module_id, node_id), node in state['nodes'].items():
        if node.get('kind') == 'reference':
            target = node['target']
            item = reference_node(built[target['module'], target['node']], guid(module_id, node_id), node['name'])
            built[module_id, node_id] = item
            workflows[module_id, None].find('Nodes').append(item)
            # A reference's explanatory text belongs to the surrounding module.
            if node.get('notes'):
                state['modules'][module_id] = {**state['modules'][module_id], 'notes': [
                    *state['modules'][module_id].get('notes', []), *node['notes']]}
    for index, (module_id, scope, link) in enumerate(state['links']):
        endpoints = []
        for side in ('from', 'to'):
            endpoint = link[side]
            node_id = endpoint['node']
            if node_id in ('$input', '$output'):
                endpoints.extend((native.GUID_INPUT_NODE if node_id == '$input' else native.GUID_OUTPUT_NODE,
                                  guid(module_id, scope, 'inputs' if node_id == '$input' else 'outputs', endpoint['port'])))
            else:
                owner_module, owner_node = module_id, node_id
                if side == 'from' and state['nodes'][module_id, node_id].get('kind') == 'reference':
                    target = state['nodes'][module_id, node_id]['target']
                    owner_module, owner_node = target['module'], target['node']
                endpoints.extend((guid(module_id, node_id), guid(owner_module, owner_node,
                                  'outputs' if side == 'from' else 'inputs', endpoint['port'])))
        workflows[module_id, scope].find('Links').append(native.build_link_item(guid(module_id, 'link', index), *endpoints))
    for (module_id, scope), workflow in workflows.items():
        owner = state['modules'][module_id] if scope is None else state['nodes'][module_id, scope]
        arrange(workflow, guid(module_id, scope or '$root'), owner.get('notes', []),
                name=owner['name'], nested=scope is not None, legacy=legacy_geometry)
    files = {}
    package_info = etree.Element('PackageInfo', Guid=guid('package'), Name=plan['package']['name'], ApplicationVersion='7.3.1')
    files['PackageInfo.xml'] = xml(package_info)
    files['References.xml'] = xml(etree.Element('References'))
    files['Reports.xml'] = xml(etree.Element('Reports'))
    package_variables = etree.Element('Variables')
    etree.SubElement(package_variables, 'Elements')
    files['Variables.xml'] = xml(package_variables)
    index = etree.Element('PackageIndex')
    for tag in ('PackageInfo', 'References', 'Reports', 'Variables'):
        etree.SubElement(index, tag, XMLFile='\\' + tag + '.xml')
    units = etree.SubElement(index, 'Units')
    for number, (module_id, module) in enumerate(state['modules'].items()):
        stem = 'Unit_' + str(number)
        entry = etree.SubElement(units, 'Item', BasePath='\\' + stem)
        for tag in ('Info', 'Unit'):
            etree.SubElement(entry, tag, XMLFile='\\' + stem + '\\' + tag + '.xml')
        files[stem + '/Info.xml'] = xml(etree.Element('Info', Name='Unit' + str(number + 1),
                         Guid=guid(module_id, 'module'), DisplayName=module['name']))
        unit = etree.Element('Unit', nsmap=native.NSMAP)
        unit.append(roots[module_id])
        views = etree.SubElement(unit, 'ModelViews')
        etree.SubElement(views, 'Nodes')
        etree.SubElement(views, 'Links')
        files[stem + '/Unit.xml'] = xml(unit)
    files['PackageIndex.xml'] = xml(index)
    return files


def verify(plan, path):
    expected = compile_files(plan)
    path = plain_path(path)
    require(path.stat().st_size <= MAX_ARCHIVE_BYTES, 'Archive exceeds the size limit')
    geometry_reports = []
    actual_roots = {}
    actual_payloads = {}
    with zipfile.ZipFile(path) as archive:
        entries = archive.infolist()
        names = [entry.filename for entry in entries]
        require(len(names) == len(set(names)) and set(names) == set(expected), 'Archive entry set differs from the plan')
        require(sum(entry.file_size for entry in entries) <= MAX_ARCHIVE_BYTES, 'Expanded archive exceeds the size limit')
        for entry in entries:
            require(not entry.flag_bits & 1 and not stat.S_ISLNK(entry.external_attr >> 16), 'Unsupported archive entry')
            payload = archive.read(entry)
            require(b'<!DOCTYPE' not in payload.upper() and b'<!ENTITY' not in payload.upper(), 'XML declarations are unsupported')
            root = etree.fromstring(payload, etree.XMLParser(resolve_entities=False, no_network=True))
            require(root is not None, 'Invalid package XML')
            actual_roots[entry.filename] = root
            actual_payloads[entry.filename] = payload
    native_contract.validate(actual_roots)
    legacy_geometry = (plan['version'] == 1 and actual_payloads != expected
                       and actual_payloads == compile_files(plan, legacy_geometry=True))
    if legacy_geometry:
        expected = actual_payloads
    for name, root in actual_roots.items():
        if name.endswith('/Unit.xml'):
            for workflow in [root.find('WorkFlow'), *root.findall('.//ModelUnit/WorkFlow')]:
                geometry_reports.append({'module': name.split('/')[0],
                    'scope': root.getroottree().getpath(workflow),
                    **layout.validate(workflow, nested=workflow.getparent().tag != 'Unit',
                                      legacy=legacy_geometry)})
    for name, payload in actual_payloads.items():
        require(payload == expected[name], 'Package differs from plan: ' + name)
    attention = any(not report['fits_viewport'] or report['foreign_channel_intersections']
                    for report in geometry_reports)
    return {'verification': 'passed', 'files': len(expected), 'modules': len(plan['modules']),
            'layout_quality': 'attention_required' if attention else 'passed_estimate',
            'layout_profile': 'legacy_v1' if legacy_geometry else 'current',
            'native_studio_verified': False, 'layout': geometry_reports,
            'layout_fits_viewport': all(report['fits_viewport'] for report in geometry_reports)}


def build(plan, output):
    files = compile_files(plan)
    output = plain_path(output)
    require(output.suffix.lower() == '.lgp', 'Output must have the .lgp extension')
    require(output.parent.is_dir(), 'Output parent directory does not exist')
    require(not output.exists(), 'Output already exists')
    descriptor, temporary_name = tempfile.mkstemp(prefix=output.name + '.', suffix='.pending', dir=output.parent)
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, 'wb') as stream:
            with zipfile.ZipFile(stream, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
                for name, payload in sorted(files.items()):
                    entry = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
                    entry.compress_type = zipfile.ZIP_DEFLATED
                    archive.writestr(entry, payload)
        report = verify(plan, temporary)
        os.link(temporary, output)
        return {**report, 'output': str(output)}
    finally:
        temporary.unlink(missing_ok=True)


def markdown_body(body):
    body = plain_path(body)
    require(body.is_file() and body.stat().st_size <= MAX_PLAN_BYTES, 'Document body exceeds the size limit')
    content = body.read_text(encoding='utf-8-sig')
    require(content.strip(), 'Document body must not be empty')
    return content.rstrip()


def markdown_heading(title):
    require(isinstance(title, str) and title.strip(), 'Document heading must not be empty')
    title = html.escape(' '.join(title.split()), quote=False)
    return re.sub(r'([\\`*\[\]{}()#+.!_~|>-])', r'\\\1', title)


def write_markdown(output, content, *, replace=False):
    output = plain_path(output)
    require(output.parent.is_dir(), 'Document parent directory does not exist')
    if replace:
        require(output.is_file() and stat.S_ISREG(output.stat().st_mode), 'Solution to replace must be an existing regular file')
    else:
        require(not output.exists(), 'Document already exists')
    descriptor, temporary_name = tempfile.mkstemp(prefix=output.name + '.', suffix='.pending', dir=output.parent)
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, 'w', encoding='utf-8', newline='\n') as stream:
            stream.write(content)
        if replace:
            require(plain_path(output).is_file(), 'Solution to replace must be an existing regular file')
            os.replace(temporary, output)
        else:
            os.link(temporary, output)
    finally:
        temporary.unlink(missing_ok=True)


def solution(output, body, heading, *, replace=False):
    output = plain_path(output)
    require(re.fullmatch(r'[a-z0-9]+(?:_[a-z0-9]+)*_solution\.md', output.name),
            'Solution filename must use lowercase Latin words and end in _solution.md')
    markdown = '# ' + markdown_heading(heading) + '\n\n' + markdown_body(body) + '\n'
    write_markdown(output, markdown, replace=replace)
    return {'solution': 'updated' if replace else 'created', 'output': str(output)}


def document(plan, package, body):
    package = plain_path(package)
    require(package.suffix == '.lgp' and re.fullmatch(r'[a-z0-9]+(?:_[a-z0-9]+)*', package.stem),
            'Package filename must use lowercase Latin words separated by underscores')
    output = plain_path(package.with_name(package.stem + '_instruction.md'))
    require(not output.exists(), 'Document already exists')
    content = markdown_body(body)
    report = verify(plan, package)
    title = markdown_heading(plan['package']['name'])
    markdown = '# ' + title + '\n\n[Каркас пакета Loginom](./' + package.name + ')\n\n' + content + '\n'
    write_markdown(output, markdown)
    return {'document': 'created', 'output': str(output), 'package': str(package),
            'verification': report['verification'], 'layout_quality': report['layout_quality']}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    for command in ('validate', 'build', 'verify', 'document'):
        subparser = commands.add_parser(command)
        subparser.add_argument('plan', type=Path)
        if command in ('build', 'verify', 'document'):
            subparser.add_argument('package', type=Path)
        if command == 'document':
            subparser.add_argument('body', type=Path)
    solution_parser = commands.add_parser('solution')
    solution_parser.add_argument('output', type=Path)
    solution_parser.add_argument('body', type=Path)
    solution_parser.add_argument('--heading', required=True)
    solution_parser.add_argument('--replace', action='store_true')
    args = parser.parse_args(argv)
    try:
        if args.command == 'solution':
            result = solution(args.output, args.body, args.heading, replace=args.replace)
            print(json.dumps(result, ensure_ascii=False))
            return 0
        plan = read_plan(args.plan)
        if args.command == 'validate':
            validate_plan(plan)
            result = {'validation': 'passed', 'modules': len(plan['modules'])}
        elif args.command == 'build':
            result = build(plan, args.package)
        elif args.command == 'verify':
            result = verify(plan, args.package)
        else:
            result = document(plan, args.package, args.body)
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except (ValueError, OSError, UnicodeError, zipfile.BadZipFile, etree.XMLSyntaxError) as error:
        print(json.dumps({'error': str(error)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
