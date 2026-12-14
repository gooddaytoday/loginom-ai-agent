"""Conservative XML-only Loginom hierarchy transformation and invariant checker.

Scoped ports, logical paths and opaque settings are preserved. No package code
is executed.
"""
import argparse
from collections import defaultdict
import copy
import json
import math
import os
from pathlib import Path
import re
import sys
import tempfile
import zipfile
import public_api

from lxml import etree
from boundary import (XSI_TYPE, SOCKET_DEF, GUID_INPUT_NODE, GUID_OUTPUT_NODE,
                      GUID_VARS_NODE, new_guid, build_variables_node,
                      build_input_node, build_output_node, build_submodel_item,
                      build_link_item, project_table_columns, validate_table_transport,
                      project_variable_receiver_fields, require_full_table_receiver)

from package_io import (
    EncryptedArchiveError, LINK_CONTAINERS, MAX_COORD, MAX_ENTRIES, MAX_MEMBER, MAX_TOTAL, NODE_CONTAINERS, SERVICE_IDS,
    document_envelope, endpoints, ensure, file_hash, find_guid, geometry, load, module_members, module_roots,
    node_map, normalized, parse_xml, position_element, raw_inherited_context, scoped, serialize, workflows,
)


def link(guid, source, source_port, target, target_port):
    return build_link_item(guid, source, source_port, target, target_port)


def native_data_link(item):
    """Read an existing ordinary route; only native DisplayName is optional."""
    edge = endpoints(item)
    if (not item.get('Guid') or edge is None or not all(edge)
        or set(item.attrib) - {'Guid','DisplayName'} or [child.tag for child in item] != ['SourcePort','TargetPort']
        or any(set(child.attrib) != {'NodeGuid','PortGuid'} or len(child) for child in item)
        or any((element.text or '').strip(' \t\r\n') or (element.tail or '').strip(' \t\r\n') for element in item.iter())):
        raise ValueError('Unknown native ordinary data route')
    return edge


def port_info(node, port_guid, direction):
    port = find_guid(node, direction + 'Ports', port_guid)
    if port is None:
        return None
    socket_item = find_guid(node, 'Component/' + direction + 'Sockets', port_guid)
    socket = socket_item.find('Socket') if socket_item is not None else None
    socket_type = socket.get(XSI_TYPE, '') if socket is not None else ''
    kind = next((kind for (kind, _), guid in SOCKET_DEF.items()
                 if socket_item is not None and socket_item.get('SocketDefVendorGuid') == guid), None)
    for marker, value in [('connection', 'connection'), ('tree', 'Tree'),
                          ('variables', 'V'), ('datasource', 'T'), ('dataset', 'T')]:
        if marker in socket_type.lower():
            kind = value
            break
    return {'guid': port_guid, 'name': port.get('DisplayName') or port.get('Name') or port_guid,
            'kind': kind, 'socket': socket, 'socket_item': socket_item}


def structure(info):
    socket = info['socket']
    if socket is None:
        return []
    path = {'T': 'DataSource/ColumnDefs/Item', 'V': 'Variables/Elements/Item',
            'Tree': 'DataTree/NodeDefTree/Root'}[info['kind']]
    return [copy.deepcopy(item) for item in socket.findall(path)]


def transport_structure(info, boundary=False):
    items = copy.deepcopy(info['emitted_items']) if 'emitted_items' in info else structure(info)
    if info['kind'] == 'T':
        return validate_table_transport(items) if boundary else project_table_columns(items)
    if info['kind'] == 'V' and info['socket'] is not None and info['socket'].get(XSI_TYPE) == 'TBGTuneVariablesSocket':
        return project_variable_receiver_fields(items, require_defaults=boundary)
    return items


def pin_index(modules, data):
    """Resolve workflow and Connections GUIDs; pin uncertain scope-sensitive nodes."""
    pins = defaultdict(lambda: defaultdict(set))
    all_nodes = []
    identities = defaultdict(list)
    connections = set()
    for module, root in modules.items():
        connections.update(n.get('Guid') for n in root.findall('Connections/Nodes/Item'))
        for scope, workflow in workflows(root).items():
            for guid, item in node_map(workflow).items():
                identity = (module, scope, guid, item)
                all_nodes.append(identity)
                for value in [guid, item.get('GlobalNodeID')]:
                    if value:
                        identities[value].append(identity)

    def pin(module, scope, guid, reason):
        pins[module][scoped(scope, guid)].add(reason)
        while scope:
            parent, _, ancestor = scope.rpartition('/')
            pins[module][scoped(parent, ancestor)].add('contains pinned dependency')
            scope = parent

    dependencies = []
    for module, scope, guid, item in all_nodes:
        engine = item.find('Component/Engine')
        component = item.find('Component')
        engine_type = engine.get(XSI_TYPE, '') if engine is not None else ''
        if guid in SERVICE_IDS or item.getparent().tag == 'ServiceNodes':
            pin(module, scope, guid, 'scope service node')
        if item.find('Component/Engine/ModelUnit/WorkFlow') is not None:
            pin(module, scope, guid, 'existing hierarchy retained')
        if (not item.get('Guid') or item.get('__baseGuid') or
            (component is not None and component.get('ReferencedVendorGuid')) or
            any(marker in engine_type.lower() for marker in ['reference', 'loop', 'execute', 'derived', 'control'])):
            pin(module, scope, guid, 'reference, derived component or control boundary')
        if (item.get('Visibility') not in (None, 'mvPrivate') or
            item.get('AccessModifier') not in (None, 'amPrivate', 'private') or item.get('PublishedName')):
            pin(module, scope, guid, 'public or published identity')
        if item.get('GlobalNodeID'):
            pin(module, scope, guid, 'global identity visibility is scope-sensitive')
        # Prune materialized child workflows: their nodes have their own scoped entries.
        elements = [item]
        while elements:
            element = elements.pop()
            if element.tag == 'ModelUnit':
                continue
            elements.extend(element)
            if not isinstance(element.tag, str):
                continue
            documentation = element.tag == 'Annotations' or any(parent.tag == 'Annotations' for parent in element.iterancestors())
            values = [] if documentation else [element.text or '', *element.attrib.values()]
            # A conservative token guard, not a language parser: whitespace,
            # Unicode names and computed/bracket access must not bypass it.
            if any(re.search(r'(?<!\w)Var(?!\w)', value) for value in values):
                pin(module, scope, guid, 'local variable expression is scope-sensitive')
            if any(key.lower() in ('variablename', 'variableguid') for key in element.attrib):
                pin(module, scope, guid, 'local variable binding is scope-sensitive')
            for key, value in element.attrib.items():
                if key in ('GlobalNodeID', 'BaseNodeGuid', 'NodeGuid') and element is not item:
                    pin(module, scope, guid, 'embedded identity dependency')
                    targets = identities.get(value, [])
                    for target_module, target_scope, target_guid, _ in targets:
                        pin(target_module, target_scope, target_guid, 'referenced identity target')
                    dependencies.append({'module': module, 'node': scoped(scope, guid),
                                         'key': key, 'target': value,
                                         'resolved': bool(targets or value in connections),
                                         'target_kind': 'connection' if value in connections else 'workflow'})
    # Catalog base components and report/model-view identities are outside WorkFlow.
    for module, root in modules.items():
        for child in root:
            if child.tag == 'WorkFlow':
                continue
            for element in child.iter():
                for key, value in element.attrib.items():
                    if key.lower() in ('globalnodeid', 'viewglobalnodeid', 'nodeguid', 'basenodeguid'):
                        targets = identities.get(value, [])
                        for target_module, target_scope, target_guid, _ in targets:
                            pin(target_module, target_scope, target_guid, 'catalog, base or view target')
                        dependencies.append({'module': module, 'node': None, 'key': key,
                                             'target': value, 'resolved': bool(targets or value in connections),
                                             'target_kind': 'connection' if value in connections else 'workflow'})
    for name, payload in data.items():
        if not name.endswith('.xml') or name.endswith('/Unit.xml'):
            continue
        root = parse_xml(payload)
        for element in root.iter():
            for key, value in element.attrib.items():
                if key.lower() in ('globalnodeid', 'viewglobalnodeid', 'nodeguid', 'basenodeguid'):
                    for module, scope, guid, _ in identities.get(value, []):
                        pin(module, scope, guid, 'external package identity dependency')
    for module, root in modules.items():
        for scope, workflow in workflows(root).items():
            nodes = node_map(workflow)
            ordinary_outgoing = {edge[0] for item in workflow.findall('Links/Item')
                                 if (edge := endpoints(item)) and valid_endpoints(nodes, edge, 'Links')}
            for guid, item in nodes.items():
                if not item.findall('OutputPorts/Item') or guid not in ordinary_outgoing:
                    pin(module, scope, guid, 'terminal activation must remain in original scope')
            for tag in LINK_CONTAINERS:
                for item in workflow.findall(tag + '/Item'):
                    edge = endpoints(item)
                    if edge is None:
                        for guid in nodes:
                            pin(module, scope, guid, 'unreadable baseline link')
                        continue
                    unknown = edge[0] not in nodes or edge[2] not in nodes
                    source = port_info(nodes[edge[0]], edge[1], 'Output') if edge[0] in nodes else None
                    target = port_info(nodes[edge[2]], edge[3], 'Input') if edge[2] in nodes else None
                    if tag == 'Links' and (source is None or target is None or
                        source['kind'] not in ('T', 'V', 'Tree') or
                        target['kind'] not in ('T', 'V', 'Tree')):
                        unknown = True
                    if tag == 'ServiceLinks' or unknown:
                        for guid in (edge[0], edge[2]):
                            if guid in nodes:
                                pin(module, scope, guid, 'service or uncertain baseline link')
    from dependencies import pin_vendor_bases
    pin_vendor_bases(modules, pins)
    return pins, dependencies


def inspect(path, module=None, scope=None, offset=0, limit=100, details=False, inventory=False):
    _, data, modules = load(path)
    pins, dependencies = pin_index(modules, data)
    summaries = []
    scopes = []
    for module_id, root in modules.items():
        workflow_map = workflows(root)
        summaries.append({'id': module_id, 'scopes': len(workflow_map),
                          'nodes': sum(len(node_map(w)) for w in workflow_map.values())})
        if module is not None and module_id != module:
            continue
        for scope_id, workflow in workflow_map.items():
            if scope is not None and scope_id != scope:
                continue
            if inventory:
                parent, _, guid = scope_id.rpartition('/')
                owner = node_map(workflow_map[parent]).get(guid) if scope_id else None
                scopes.append({'module': module_id, 'id': scope_id,
                               'name': (owner.get('DisplayName') or owner.get('Name') or guid) if owner is not None else 'Root',
                               'node_count': len(node_map(workflow)),
                               'eligible_count': sum(not pins[module_id].get(scoped(scope_id, guid)) for guid in node_map(workflow)),
                               'link_count': sum(len(workflow.findall(tag + '/Item')) for tag in LINK_CONTAINERS),
                               'note_count': len(workflow.findall('Annotations/Item'))})
                continue
            nodes = []
            for guid, item in node_map(workflow).items():
                engine = item.find('Component/Engine')
                row = {'id': scoped(scope_id, guid), 'guid': guid,
                       'name': item.get('DisplayName') or item.get('Name') or guid,
                       'engine_type': engine.get(XSI_TYPE) if engine is not None else None,
                       'pinned': sorted(pins[module_id].get(scoped(scope_id, guid), [])),
                       'position': dict(item.find('Position').attrib) if item.find('Position') is not None else {},
                       'ports': []}
                for direction in ('Input', 'Output'):
                    for port in item.findall(direction + 'Ports/Item'):
                        info = port_info(item, port.get('Guid'), direction)
                        row['ports'].append({'guid': info['guid'], 'direction': direction.lower(),
                                             'name': info['name'], 'kind': info['kind']})
                if details:
                    row['xml'] = etree.tostring(item, encoding='unicode')
                nodes.append(row)
            scopes.append({'module': module_id, 'id': scope_id, 'node_count': len(nodes),
                           'eligible_count': sum(not node['pinned'] for node in nodes),
                           'nodes': nodes[offset:offset + limit],
                           'links': [{'guid': e.get('Guid'), 'kind': tag, 'ports': endpoints(e)}
                                     for tag in LINK_CONTAINERS for e in workflow.findall(tag + '/Item')],
                           'notes': [dict(n.attrib, position={key:value for key,value in position_element(n).attrib.items() if key in ('Left','Top','Width','Height')} if position_element(n) is not None else {})
                                     for n in workflow.findall('Annotations/Item')]})
    if module is not None and module not in modules:
        raise ValueError('Unknown module')
    if scope is not None and not scopes:
        raise ValueError('Unknown original scope')
    return {'version': 1, 'source_sha256': file_hash(path), 'modules': summaries,
            'scopes': scopes, 'dependencies': dependencies if not inventory else {'count': len(dependencies), 'unresolved': sum(not item['resolved'] for item in dependencies)},
            'limitations': ['Native Loginom opening/execution is not checked',
                            'Cross-module restructuring is unsupported']}


def exact_keys(value, allowed, required):
    if not isinstance(value, dict) or set(value) - set(allowed) or not set(required) <= set(value):
        raise ValueError('Unknown or missing plan keys')


def validate_plan(path, plan, modules, data):
    exact_keys(plan, ['version', 'source_sha256', 'modules'], ['version', 'source_sha256', 'modules'])
    if type(plan['version']) is not int or plan['version'] != 1 or plan['source_sha256'] != file_hash(path):
        raise ValueError('Unsupported version or stale source_sha256')
    if not isinstance(plan['modules'], list) or not plan['modules']:
        raise ValueError('Explicit module selection is required')
    pins, _ = pin_index(modules, data)
    seen_modules = set()
    edits = []
    for selection in plan['modules']:
        exact_keys(selection, ['id', 'scopes'], ['id', 'scopes'])
        module = selection['id']
        if not isinstance(module, str) or module not in modules or module in seen_modules:
            raise ValueError('Unknown or duplicate module')
        seen_modules.add(module)
        if not isinstance(selection['scopes'], list):
            raise ValueError('scopes must be a list')
        mapping = workflows(modules[module])
        seen_scopes = set()
        for spec in selection['scopes']:
            exact_keys(spec, ['id', 'groups'], ['id', 'groups'])
            scope = spec['id']
            if not isinstance(scope, str) or scope not in mapping or scope in seen_scopes:
                raise ValueError('Unknown or duplicate original scope')
            seen_scopes.add(scope)
            workflow = mapping[scope]
            nodes = node_map(workflow)
            destinations = {guid: () for guid in nodes}
            group_specs = {}
            seen_members = set()
            seen_group_ids = set()

            def groups(values, parent=()):
                if len(parent) >= 16:
                    raise ValueError('Plan nesting exceeds 16 levels')
                if not isinstance(values, list):
                    raise ValueError('groups must be a list')
                for group in values:
                    exact_keys(group, ['id', 'name', 'members', 'groups'], ['id', 'name', 'members'])
                    identity = group['id']
                    if (not isinstance(identity, str) or not re.fullmatch(r'[a-z][a-z0-9_-]{0,63}', identity)
                        or identity in seen_group_ids or not isinstance(group['name'], str)
                        or not group['name'].strip() or len(group['name']) > 256):
                        raise ValueError('Invalid or duplicate group identity/name')
                    seen_group_ids.add(identity)
                    if len(seen_group_ids) > 512:
                        raise ValueError('Plan exceeds 512 groups per scope')
                    group_path = parent + (identity,)
                    group_specs[group_path] = group
                    if not isinstance(group['members'], list):
                        raise ValueError('members must be a list')
                    for member in group['members']:
                        if not isinstance(member, str) or member in seen_members:
                            raise ValueError('Duplicate or invalid member')
                        local = member[len(scope) + 1:] if scope and member.startswith(scope + '/') else member
                        if scoped(scope, local) != member or local not in nodes:
                            raise ValueError('Member is not an immediate node of selected scope')
                        if pins[module].get(member):
                            raise ValueError('Pinned node cannot move: ' + member)
                        seen_members.add(member)
                        destinations[local] = group_path
                    groups(group.get('groups', []), group_path)
                    if not any(value[:len(group_path)] == group_path for value in destinations.values() if value):
                        raise ValueError('Empty group')
            groups(spec['groups'])
            reject_contraction_cycles(workflow, destinations)
            require_observable_groups(workflow, destinations)
            edits.append((module, scope, workflow, destinations, group_specs))
    return edits


def reject_contraction_cycles(workflow, destinations):
    # Every new group must be graph-convex: no path may leave it and re-enter.
    graph = defaultdict(set)
    for tag in LINK_CONTAINERS:
        for item in workflow.findall(tag + '/Item'):
            edge = endpoints(item)
            if edge and edge[0] != edge[2]:
                graph[edge[0]].add(edge[2])
    group_paths = {path[:length] for path in destinations.values() for length in range(1, len(path) + 1)}
    for path in group_paths:
        members = {node for node, dest in destinations.items() if dest[:len(path)] == path}
        pending = [target for source in members for target in graph[source] if target not in members]
        seen = set()
        while pending:
            current = pending.pop()
            if current in members:
                raise ValueError('Grouping would introduce a quotient-graph cycle')
            if current in seen:
                continue
            seen.add(current)
            pending.extend(graph[current])
    # Convexity alone misses A1->B1 and B2->A2 when siblings merge A1/A2
    # and B1/B2. Check the complete quotient at root and every group prefix.
    for prefix in {(), *group_paths}:
        vertices = {node: ('group', dest[:len(prefix) + 1]) if len(dest) > len(prefix)
                    else ('node', node) for node, dest in destinations.items()
                    if dest[:len(prefix)] == prefix}
        quotient = defaultdict(set)
        for source, targets in graph.items():
            for target in targets:
                if source in vertices and target in vertices and vertices[source] != vertices[target]:
                    quotient[vertices[source]].add(vertices[target])
        for component in cyclic_components(quotient):
            if any(vertex[0] == 'group' for vertex in component):
                raise ValueError('Grouping would introduce a quotient-graph cycle')


def cyclic_components(graph):
    """Iterative SCC traversal also supports large workflows without recursion."""
    vertices = set(graph) | {target for targets in graph.values() for target in targets}
    reverse = defaultdict(set)
    for source, targets in graph.items():
        for target in targets:
            reverse[target].add(source)
    seen, order = set(), []
    for vertex in vertices:
        pending = [(vertex, False)]
        while pending:
            current, visited = pending.pop()
            if visited:
                order.append(current)
                continue
            if current in seen:
                continue
            seen.add(current)
            pending.append((current, True))
            pending.extend((target, False) for target in graph.get(current, ()) if target not in seen)
    seen = set()
    result = []
    for vertex in reversed(order):
        if vertex in seen:
            continue
        component, pending = set(), [vertex]
        while pending:
            current = pending.pop()
            if current in seen:
                continue
            seen.add(current); component.add(current)
            pending.extend(reverse[current] - seen)
        if len(component) > 1 or vertex in graph.get(vertex, ()):
            result.append(frozenset(component))
    return result


def verify_physical_cycles(before, after):
    original_ancestors = {guid for scope in workflows(before) for guid in scope.split('/') if guid}
    def cycles(root):
        result = set()
        for scope, workflow in workflows(root).items():
            nodes, graph, edges = node_map(workflow), defaultdict(set), []
            for tag in LINK_CONTAINERS:
                for item in workflow.findall(tag + '/Item'):
                    edge = endpoints(item)
                    # SourceServiceLinks/GlobalGuid and missing external owners
                    # are not local graph vertices.
                    if edge and edge[0] in nodes and edge[2] in nodes:
                        graph[edge[0]].add(edge[2])
                        edges.append((tag, item.get('Guid'), edge))
            for component in cyclic_components(graph):
                # An original cycle wholly inside a moved group is unchanged;
                # only generated hierarchy segments may disappear in its home.
                original_scope = '/'.join(guid for guid in scope.split('/') if guid in original_ancestors)
                result.add((original_scope, component, frozenset((tag, guid, edge) for tag, guid, edge in edges
                                                       if edge[0] in component and edge[2] in component)))
        return result
    if cycles(after) - cycles(before):
        raise ValueError('New physical workflow cycle in output')


def require_observable_groups(workflow, destinations):
    """Each moved branch must feed an original typed edge leaving EVERY wrapper.

    No new synchronization/ordering edges are invented for terminal side effects.
    """
    nodes = node_map(workflow)
    graph = defaultdict(set)
    for item in workflow.findall('Links/Item'):
        edge = endpoints(item)
        if not valid_endpoints(nodes, edge, 'Links'):
            continue
        source_info = port_info(nodes[edge[0]], edge[1], 'Output')
        target_info = port_info(nodes[edge[2]], edge[3], 'Input')
        if source_info['kind'] in ('T', 'V', 'Tree') and target_info['kind'] in ('T', 'V', 'Tree'):
            graph[edge[0]].add(edge[2])
    paths = {dest[:depth] for dest in destinations.values() for depth in range(1, len(dest) + 1)}
    for path in paths:
        members = {guid for guid, dest in destinations.items() if dest[:len(path)] == path}
        observable = {guid for guid in members if graph[guid] - members}
        reverse = defaultdict(set)
        for source in members:
            for target in graph[source] & members:
                reverse[target].add(source)
        pending = list(observable)
        while pending:
            current = pending.pop()
            for source in reverse[current] - observable:
                observable.add(source)
                pending.append(source)
        if observable != members:
            raise ValueError('Group has a branch without an observable output path: ' + '/'.join(path))


def transform(module, scope, workflow, destinations, specs, source_sha):
    if not specs:
        return
    nodes = node_map(workflow)
    salt = (source_sha, module, scope)
    group_guids = {path: new_guid(*salt, 'group', *path) for path in specs}
    group_wfs = {}
    group_nodes = {}
    in_ports = defaultdict(list)
    out_ports = defaultdict(list)
    for path, spec in specs.items():
        containers = [etree.Element(tag) for tag in ('Nodes', 'Links', 'ServiceNodes', 'ServiceLinks', 'Annotations')]
        node = build_submodel_item(group_guids[path], new_guid(*salt, 'global', *path),
                                  spec['name'], [], [], *containers)
        group_nodes[path] = node
        group_wfs[path] = node.find('Component/Engine/ModelUnit/WorkFlow')
    all_wfs = {(): workflow, **group_wfs}
    for path, node in group_nodes.items():
        ensure(all_wfs[path[:-1]], 'Nodes').append(node)
    for guid, dest in destinations.items():
        if dest:
            node = nodes[guid]
            node.getparent().remove(node)
            ensure(all_wfs[dest], 'Nodes').append(node)
    for tag in LINK_CONTAINERS:
        for original in list(workflow.findall(tag + '/Item')):
            edge = endpoints(original)
            if edge is None:
                continue
            source, source_port, target, target_port = edge
            source_path, target_path = destinations.get(source, ()), destinations.get(target, ())
            if not source_path and not target_path:
                continue
            if tag == 'ServiceLinks':
                raise ValueError('Internal error: service endpoint moved')
            workflow.find(tag).remove(original)
            if source_path == target_path:
                ensure(all_wfs[source_path], tag).append(original)
                continue
            info = port_info(nodes[source], source_port, 'Output')
            if info is None or info['kind'] not in ('T', 'V', 'Tree'):
                raise ValueError('Unsupported boundary socket type')
            items = transport_structure(info)
            common = 0
            while common < min(len(source_path), len(target_path)) and source_path[common] == target_path[common]:
                common += 1
            current_node, current_port = source, source_port
            segments = []
            guid = original.get('Guid')
            if not guid:
                raise ValueError('Affected link has no Guid')
            for depth in range(len(source_path), common, -1):
                path = source_path[:depth]
                port = new_guid(*salt, guid, 'out', *path)
                out_ports[path].append((port, info['name'], info['kind'], copy.deepcopy(items)))
                segments.append((path, current_node, current_port, GUID_OUTPUT_NODE, port))
                current_node, current_port = group_guids[path], port
            for depth in range(common + 1, len(target_path) + 1):
                path = target_path[:depth]
                port = new_guid(*salt, guid, 'in', *path)
                in_ports[path].append((port, info['name'], info['kind'], copy.deepcopy(items)))
                segments.append((path[:-1], current_node, current_port, group_guids[path], port))
                current_node, current_port = GUID_INPUT_NODE, port
            segments.append((target_path, current_node, current_port, target, target_port))
            for index, (path, sn, sp, tn, tp) in enumerate(segments):
                segment = copy.deepcopy(original) if index == 0 else link(new_guid(*salt, guid, 'segment', index), sn, sp, tn, tp)
                segment.find('SourcePort').set('NodeGuid', sn)
                segment.find('SourcePort').set('PortGuid', sp)
                segment.find('TargetPort').set('NodeGuid', tn)
                segment.find('TargetPort').set('PortGuid', tp)
                ensure(all_wfs[path], 'Links').append(segment)
    for path, old in group_nodes.items():
        wf = group_wfs[path]
        service = ensure(wf, 'ServiceNodes')
        service.append(build_input_node(in_ports[path], '/'.join((*salt, *path))))
        service.append(build_output_node(out_ports[path], '/'.join((*salt, *path))))
        service.append(build_variables_node('/'.join((*salt, *path))))
        # Rebuild only the NEW wrapper to populate its boundary ports/sockets.
        replacement = build_submodel_item(old.get('Guid'), old.get('GlobalNodeID'), specs[path]['name'],
                                         in_ports[path], out_ports[path], *[wf.find(tag) for tag in ('Nodes', 'Links', 'ServiceNodes', 'ServiceLinks', 'Annotations')])
        old.getparent().replace(old, replacement)
        group_nodes[path] = replacement
        group_wfs[path] = replacement.find('Component/Engine/ModelUnit/WorkFlow')
    for path, wf in group_wfs.items():
        layout(wf, list(node_map(wf).values()))
    layout(workflow, [group_nodes[path] for path in group_nodes if len(path) == 1])


def layout(workflow, movable):
    movable_set = set(movable)
    obstacles = []
    for item in list(node_map(workflow).values()) + workflow.findall('Annotations/Item'):
        if item in movable_set:
            continue
        pos = position_element(item)
        if pos is not None:
            obstacles.append(geometry(pos))
    ids = {item.get('Guid'): item for item in movable}
    incoming = defaultdict(set)
    outgoing = defaultdict(set)
    for item in workflow.findall('Links/Item'):
        edge = endpoints(item)
        if edge and edge[0] in ids and edge[2] in ids and edge[0] != edge[2]:
            incoming[edge[2]].add(edge[0])
            outgoing[edge[0]].add(edge[2])
    ranks = {}
    pending = sorted(guid for guid in ids if not incoming[guid])
    while pending:
        guid = pending.pop(0)
        ranks[guid] = max((ranks[source] + 1 for source in incoming[guid]), default=0)
        for target in sorted(outgoing[guid]):
            if target not in ranks and all(source in ranks for source in incoming[target]) and target not in pending:
                pending.append(target)
    # Existing cycles remain preserved; only layout falls back to a stable column.
    for guid in ids:
        ranks.setdefault(guid, 0)
    rows = defaultdict(int)
    for guid in sorted(ids, key=lambda value: (ranks[value], value)):
        x, y = 128 + ranks[guid] * 240, 80 + rows[ranks[guid]] * 160
        # Jump to the next grid row beyond the collision, never iterate by its
        # height. With monotonically increasing y each obstacle is cleared once.
        for _ in range(len(obstacles) + 1):
            collisions = [(ox, oy, width, height) for ox, oy, width, height in obstacles
                          if x < ox + width and x + 160 > ox and y < oy + height and y + 96 > oy]
            if not collisions:
                break
            bottom = max(oy + height for _, oy, _, height in collisions)
            y = 80 + max(0, math.ceil((bottom - 80) / 160)) * 160
            if y > MAX_COORD - 96:
                raise ValueError('Layout exceeds supported coordinate range')
        else:
            raise ValueError('Cannot place node within bounded obstacle passes')
        if x > MAX_COORD - 160 or y > MAX_COORD - 96:
            raise ValueError('Layout exceeds supported coordinate range')
        rows[ranks[guid]] = (y - 80) // 160 + 1
        pos = ensure(ids[guid], 'Position')
        pos.set('Left', str(x))
        pos.set('Top', str(y))
        obstacles.append((x, y, 160, 96))


def validate_position(node):
    position = node.find('Position')
    if position is None or 'Left' not in position.attrib or 'Top' not in position.attrib:
        raise ValueError('Generated/moved node missing position')
    left, top, width, height = geometry(position)
    if not left.is_integer() or not top.is_integer() or left < 128 or top < 80 or (left - 128) % 240 or (top - 80) % 160:
        raise ValueError('Generated/moved node outside dead-zone/grid constraints')
    if left + width > MAX_COORD or top + height > MAX_COORD:
        raise ValueError('Generated/moved node exceeds coordinate range')


def verify_roots(before, after, plan, source_sha):
    if document_envelope(before) != document_envelope(after):
        raise ValueError('Module document comments/processing instructions changed')
    original_wfs = workflows(before)
    result_wfs = workflows(after)
    specs = {scope['id']: scope for scope in plan.get('scopes', [])}
    generated = set()
    for scope, spec in specs.items():
        def gather(groups, parent=()):
            for group in groups:
                path = parent + (group['id'],)
                generated.add(new_guid(source_sha, plan['id'], scope, 'group', *path))
                gather(group.get('groups', []), path)
        gather(spec['groups'])
    edges_checked = 0
    nodes_checked = 0
    for scope, old_wf in original_wfs.items():
        if scope not in result_wfs:
            raise ValueError('Original scope lost')
        new_wf = result_wfs[scope]
        originals = node_map(old_wf)
        expected_paths = {guid: () for guid in originals}
        def expected_groups(groups, path=()):
            for group in groups:
                new_path = path + (new_guid(source_sha, plan['id'], scope, 'group', *group_path[group['id']]),)
                for member in group['members']:
                    local = member[len(scope) + 1:] if scope else member
                    expected_paths[local] = new_path
                expected_groups(group.get('groups', []), new_path)
        group_path = {}
        def group_paths(groups, path=()):
            for group in groups:
                group_path[group['id']] = path + (group['id'],)
                group_paths(group.get('groups', []), path + (group['id'],))
        group_paths(specs.get(scope, {}).get('groups', []))
        expected_groups(specs.get(scope, {}).get('groups', []))
        collected = {}
        scoped_nodes = {}
        scoped_links = []
        aliases = {}
        infrastructure = set()

        def collect(wf, path=()):
            for guid, node in node_map(wf).items():
                scoped_nodes[(path, guid)] = node
                if guid in generated:
                    inner = node.find('Component/Engine/ModelUnit/WorkFlow')
                    if inner is None:
                        raise ValueError('Generated wrapper missing workflow')
                    infrastructure.add((path, guid))
                    validate_position(node)
                    group_id = next(identity for identity, identity_path in group_path.items()
                                    if new_guid(source_sha, plan['id'], scope, 'group', *identity_path) == guid)
                    group_spec = None
                    def find_group(groups):
                        for group in groups:
                            if group['id'] == group_id:
                                return group
                            found = find_group(group.get('groups', []))
                            if found is not None:
                                return found
                        return None
                    group_spec = find_group(specs[scope]['groups'])
                    validate_boundary(node, group_spec['name'],
                                      new_guid(source_sha, plan['id'], scope, 'global', *group_path[group_id]),
                                      '/'.join((source_sha, plan['id'], scope, *group_path[group_id])))
                    for port in node.findall('InputPorts/Item'):
                        aliases[(path, guid, port.get('Guid'))] = (path + (guid,), GUID_INPUT_NODE, port.get('Guid'))
                    for port in node.findall('OutputPorts/Item'):
                        aliases[(path + (guid,), GUID_OUTPUT_NODE, port.get('Guid'))] = (path, guid, port.get('Guid'))
                    collect(inner, path + (guid,))
                elif path and guid in SERVICE_IDS:
                    infrastructure.add((path, guid))
                    validate_position(node)
                else:
                    if guid in collected:
                        raise ValueError('Original scoped identity duplicated')
                    collected[guid] = (path, node)
            for tag in LINK_CONTAINERS:
                for item in wf.findall(tag + '/Item'):
                    scoped_links.append((path, tag, item))
        collect(new_wf)
        if set(collected) != set(originals):
            raise ValueError('Original node set changed')
        for guid, node in originals.items():
            if collected[guid][0] != expected_paths[guid]:
                raise ValueError('Node hierarchy does not match validated plan')
            moved = collected[guid][0] != ()
            if moved:
                validate_position(collected[guid][1])
            if normalized(node, moved, True) != normalized(collected[guid][1], moved, True):
                raise ValueError('Node settings or payload changed: ' + scoped(scope, guid))
            nodes_checked += 1
        # Preserve container metadata, notes, comments and all unknown workflow children.
        def skeleton(wf):
            clone = copy.deepcopy(wf)
            for tag in (*NODE_CONTAINERS, *LINK_CONTAINERS):
                container = clone.find(tag)
                if container is not None:
                    for item in container.findall('Item'):
                        container.remove(item)
            return normalized(clone)
        if skeleton(old_wf) != skeleton(new_wf):
            raise ValueError('Workflow metadata, notes or opaque children changed')
        by_guid = defaultdict(list)
        outgoing = defaultdict(list)
        baseline_invalid = set()
        for tag in LINK_CONTAINERS:
            for original in old_wf.findall(tag + '/Item'):
                edge = endpoints(original)
                if not valid_endpoints(originals, edge, tag):
                    baseline_invalid.add(((), tag, original.get('Guid'), edge))
        for path, tag, item in scoped_links:
            by_guid[item.get('Guid')].append((path, tag, item))
            edge = endpoints(item)
            local_nodes = {guid: node for (node_path, guid), node in scoped_nodes.items() if node_path == path}
            if not valid_endpoints(local_nodes, edge, tag) and (path, tag, item.get('Guid'), edge) not in baseline_invalid:
                raise ValueError('New dangling node/port endpoint')
            if edge:
                outgoing[(path, edge[0], edge[1])].append((path, edge[2], edge[3], item.get('Guid')))
        accounted = set()
        for tag in LINK_CONTAINERS:
            for original in old_wf.findall(tag + '/Item'):
                guid = original.get('Guid')
                matches = by_guid.get(guid, [])
                if len(matches) != 1 or matches[0][1] != tag:
                    raise ValueError('Original link missing or duplicated')
                path, _, first = matches[0]
                old_edge, new_edge = endpoints(original), endpoints(first)
                if old_edge is None:
                    if path or normalized(original) != normalized(first):
                        raise ValueError('Opaque baseline link changed')
                    accounted.add((path, guid))
                    continue
                expected_source_path = collected[old_edge[0]][0] if old_edge[0] in collected else ()
                if path != expected_source_path or (path, new_edge[0]) in infrastructure or new_edge[:2] != old_edge[:2]:
                    raise ValueError('Original source endpoint changed')
                # First segment must preserve opaque link settings, changing endpoints only.
                old_copy, new_copy = copy.deepcopy(original), copy.deepcopy(first)
                for node in (old_copy, new_copy):
                    for port in (node.find('SourcePort'), node.find('TargetPort')):
                        port.set('NodeGuid', '')
                        port.set('PortGuid', '')
                if normalized(old_copy) != normalized(new_copy):
                    raise ValueError('Original link settings changed')
                cursor = (path, new_edge[2], new_edge[3])
                accounted.add((path, guid))
                seen = set()
                while (cursor[0], cursor[1]) in infrastructure:
                    if cursor in seen:
                        raise ValueError('Boundary route cycle')
                    seen.add(cursor)
                    original_info = port_info(originals[old_edge[0]], old_edge[1], 'Output') if old_edge[0] in originals else None
                    boundary_info = port_info(scoped_nodes[(cursor[0], cursor[1])], cursor[2], 'Input')
                    if original_info is None or boundary_info is None or original_info['kind'] != boundary_info['kind']:
                        raise ValueError('Boundary source/target socket kind mismatch')
                    if original_info['name'] != boundary_info['name']:
                        raise ValueError('Boundary port label changed')
                    if [normalized(item) for item in transport_structure(original_info)] != [normalized(item) for item in transport_structure(boundary_info,True)]:
                        raise ValueError('Boundary data/variables/tree structure changed')
                    if cursor not in aliases:
                        raise ValueError('Missing boundary alias')
                    cursor = aliases[cursor]
                    branches = outgoing[cursor]
                    if len(branches) != 1:
                        raise ValueError('Missing or branching boundary segment')
                    path2, node2, port2, guid2 = branches[0]
                    accounted.add((path2, guid2))
                    cursor = (path2, node2, port2)
                expected_target_path = collected[old_edge[2]][0] if old_edge[2] in collected else ()
                if cursor != (expected_target_path, *old_edge[2:]):
                    raise ValueError('Logical target endpoint changed')
                edges_checked += 1
        if accounted != {(path, item.get('Guid')) for path, _, item in scoped_links}:
            raise ValueError('Unexpected routing links')
    def outside(root):
        clone = copy.deepcopy(root)
        clone.remove(clone.find('WorkFlow'))
        return normalized(clone)
    if outside(before) != outside(after):
        raise ValueError('Module properties/connections/vendors changed')
    return nodes_checked, edges_checked


def valid_endpoints(nodes, edge, tag):
    if edge is None:
        return False
    for guid, port, direction in [(edge[0], edge[1], 'Output'), (edge[2], edge[3], 'Input')]:
        node = nodes.get(guid)
        if node is None:
            return False
        container = ('Service' if tag == 'ServiceLinks' else '') + direction + 'Ports'
        if find_guid(node, container, port) is None:
            return False
    return True


def validate_boundary(node, name, global_id, scope_key, *, preserve_dynamic_variables=False, _service_identities=None):
    """Check canonical generated XML; strict-fact callers opt into dynamic V.

    Legacy callers retain their original nonempty-variable receiver defaults.
    Source-bound stream/mapping equality is checked by the caller separately.
    """
    workflow = node.find('Component/Engine/ModelUnit/WorkFlow')
    nodes = node_map(workflow)
    port_lists = []
    dynamic_variables = {}
    for direction, inner_guid, inner_direction in [('Input', GUID_INPUT_NODE, 'Output'),
                                                   ('Output', GUID_OUTPUT_NODE, 'Input')]:
        ports = node.findall(direction + 'Ports/Item')
        guids = [port.get('Guid') for port in ports]
        if len(guids) != len(set(guids)):
            raise ValueError('Duplicate generated boundary port')
        inner = nodes.get(inner_guid)
        if inner is None:
            raise ValueError('Missing generated boundary service node')
        if guids != [port.get('Guid') for port in inner.findall(inner_direction + 'Ports/Item')]:
            raise ValueError('Boundary inner/outer ports mismatch')
        values = []
        dynamic_variables[direction] = set()
        for guid in guids:
            outer_socket = find_guid(node, 'Component/' + direction + 'Sockets', guid)
            inner_socket = find_guid(inner, 'Component/' + inner_direction + 'Sockets', guid)
            if outer_socket is None or inner_socket is None:
                raise ValueError('Boundary missing socket')
            # A tuned input socket and marker output socket are on opposite sides.
            info = port_info(node if direction == 'Input' else inner, guid,
                             'Input')
            if info is None or info['kind'] not in ('T', 'V', 'Tree'):
                raise ValueError('Boundary socket kind unknown')
            # Check raw receivers independently of the factory used below.
            if info['kind'] == 'T':require_full_table_receiver(info['socket'])
            if preserve_dynamic_variables and info['kind'] == 'V' and info['socket'].find('Variables') is not None and info['socket'].find('Variables').get('SyncThroughVariables') == 'true':
                dynamic_variables[direction].add(guid)
            expected_outer = SOCKET_DEF[(info['kind'], 'in' if direction == 'Input' else 'out')]
            expected_inner = SOCKET_DEF[(info['kind'], 'out' if direction == 'Input' else 'in')]
            if outer_socket.get('SocketDefVendorGuid') != expected_outer or inner_socket.get('SocketDefVendorGuid') != expected_inner:
                raise ValueError('Boundary socket vendor mismatch')
            values.append((guid, info['name'], info['kind'], transport_structure(info,True)))
        expected = build_input_node(values, scope_key) if direction == 'Input' else build_output_node(values, scope_key, dynamic_variables=dynamic_variables[direction])
        if _service_identities is not None:expected.set('GlobalNodeID',_service_identities[inner_guid])
        ensure(expected, 'Position')
        if normalized(expected, True) != normalized(inner, True):
            raise ValueError('Generated input/output node payload changed')
        port_lists.append(values)
    variables = nodes.get(GUID_VARS_NODE)
    expected_variables = build_variables_node(scope_key)
    if _service_identities is not None:expected_variables.set('GlobalNodeID',_service_identities[GUID_VARS_NODE])
    ensure(expected_variables, 'Position')
    if normalized(variables, True) != normalized(expected_variables, True):
        raise ValueError('Generated variables node payload changed')
    if set(child.tag for child in workflow) != {'Nodes', 'Links', 'ServiceNodes', 'ServiceLinks', 'Annotations'} or len(workflow) != 5:
        raise ValueError('Unexpected generated workflow structure')
    expected = build_submodel_item(node.get('Guid'), global_id, name, *port_lists,
                                  *[etree.Element(tag) for tag in ('Nodes', 'Links', 'ServiceNodes', 'ServiceLinks', 'Annotations')],
                                  dynamic_variables=dynamic_variables['Input'])
    if normalized(expected, True, True) != normalized(node, True, True):
        raise ValueError('Generated wrapper payload changed')


def rebuild(path, plan):
    infos, data, modules = load(path)
    edits = validate_plan(path, plan, modules, data)
    changed = set()
    for module, scope, workflow, destinations, specs in edits:
        if specs:
            transform(module, scope, workflow, destinations, specs, plan['source_sha256'])
            changed.add(module)
    result = dict(data)
    removed = set()
    for module in changed:
        result[module + '/Unit.xml'] = serialize(modules[module])
        cache = module + '/Unit.bin'
        if cache in result:
            removed.add(cache)
            del result[cache]
    if changed:
        if 'PackageIndex.xml' not in result:
            raise ValueError('Changed package needs PackageIndex.xml')
        index = parse_xml(result['PackageIndex.xml'])
        for unit in index.findall('.//Unit'):
            xml = unit.get('XMLFile', '').replace('\\', '/').lstrip('/')
            cache = unit.get('BinFile', '').replace('\\', '/').lstrip('/')
            if xml in {module + '/Unit.xml' for module in changed}:
                if cache and cache not in removed:
                    raise ValueError('Unknown affected BinFile cache')
                unit.attrib.pop('BinFile', None)
        result['PackageIndex.xml'] = serialize(index)
        if 'PackageIndex.bin' in result:
            del result['PackageIndex.bin']
            removed.add('PackageIndex.bin')
    return infos, data, result, changed, removed


def verify(source, output, plan):
    _, before_data, before_modules = load(source)
    _, after_data, after_modules = load(output)
    validate_plan(source, plan, before_modules, before_data)
    changed = {module['id'] for module in plan['modules']
               if any(scope['groups'] for scope in module['scopes'])}
    allowed = {module + '/Unit.xml' for module in changed}
    if changed:
        allowed.add('PackageIndex.xml')
    removed = ({module + '/Unit.bin' for module in changed} | {'PackageIndex.bin'}) & before_data.keys() if changed else set()
    if set(after_data) != set(before_data) - removed:
        raise ValueError('Archive member set changed unexpectedly')
    import dependencies
    dependencies.verify_vendor_bindings(before_modules, after_modules)
    for module, root in before_modules.items():
        verify_physical_cycles(root, after_modules[module])
    for name, data in before_data.items():
        if name not in allowed | removed and after_data[name] != data:
            raise ValueError('Unaffected ZIP member changed: ' + name)
    total_nodes, total_edges = 0, 0
    selected = {module['id']: module for module in plan['modules']}
    for module in before_modules:
        nodes, edges = verify_roots(before_modules[module], after_modules[module],
                                    selected.get(module, {'id': module, 'scopes': []}), plan['source_sha256'])
        total_nodes += nodes
        total_edges += edges
    if changed:
        index = parse_xml(after_data['PackageIndex.xml'])
        original_index = parse_xml(before_data['PackageIndex.xml'])
        if document_envelope(original_index) != document_envelope(index):
            raise ValueError('PackageIndex document comments/processing instructions changed')
        for unit in original_index.findall('.//Unit'):
            if unit.get('XMLFile', '').replace('\\', '/').lstrip('/') in allowed:
                unit.attrib.pop('BinFile', None)
        if normalized(index) != normalized(original_index):
            raise ValueError('PackageIndex changed beyond removed cache references')
        for element in index.iter():
            if element.get('BinFile') and element.get('BinFile').replace('\\', '/').lstrip('/') not in after_data:
                raise ValueError('Dangling BinFile reference')
    return {'valid': True, 'source_sha256': file_hash(source), 'output_sha256': file_hash(output),
            'original_nodes': total_nodes, 'logical_edges': total_edges,
            'changed_modules': sorted(changed), 'removed_stale_caches': sorted(removed),
            'native_loginom_verified': False}


def apply(source, plan, output):
    source, output = Path(source), Path(output)
    if source.resolve() == output.resolve() or output.exists():
        raise ValueError('Refuse to overwrite source or existing output')
    infos, before, result, changed, _ = rebuild(source, plan)
    # Verify the staged file before publishing its requested name.
    # mkstemp establishes exclusive ownership before any cleanup path exists.
    descriptor, temporary_name = tempfile.mkstemp(prefix=output.name + '.', suffix='.pending', dir=output.parent)
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, 'wb') as stream:
            if not changed:
                stream.write(source.read_bytes())
            else:
                with zipfile.ZipFile(stream, 'w') as archive:
                    for info in infos:
                        if info.filename in result:
                            archive.writestr(info, result[info.filename])
        report = verify(source, temporary, plan)
        # Same-directory hard-link publication is atomic and never overwrites a file.
        os.link(temporary, output)
        temporary.unlink()
        return report
    finally:
        if temporary.exists():
            temporary.unlink()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    inspect_parser = commands.add_parser('inspect')
    inspect_parser.add_argument('source')
    inspect_parser.add_argument('--module')
    inspect_parser.add_argument('--scope')
    inspect_parser.add_argument('--offset', type=int, default=0)
    inspect_parser.add_argument('--limit', type=int, default=100)
    inspect_parser.add_argument('--details', action='store_true')
    inspect_parser.add_argument('--view',choices=('own-xml','own-xml-fragment','declared-grouping'))
    inspect_parser.add_argument('--node')
    inspect_parser.add_argument('--page-bytes',type=int,default=32768)
    inspect_parser.add_argument('--expected-source-sha256')
    inspect_parser.add_argument('--part',choices=('node','links','service-links'),default='node')
    inspect_parser.add_argument('--inventory', action='store_true')
    inspect_parser.add_argument('--operation',choices=('structure','modules','archive','editorial'),default='structure')
    inspect_parser.add_argument('-o', '--json-output')
    for command in ('validate', 'apply', 'verify'):
        sub = commands.add_parser(command)
        sub.add_argument('source')
        sub.add_argument('plan')
        if command in ('apply', 'verify'):
            sub.add_argument('output')
        if command == 'apply':
            sub.add_argument('--allow-module-split',action='store_true')
            sub.add_argument('--allow-dependency-access-change',action='store_true')
            sub.add_argument('--allow-archive-relocation',action='store_true')
            sub.add_argument('--allow-destructive-note-rework',action='store_true')
        sub.add_argument('--report')
    for command in ('quality', 'render'):
        sub = commands.add_parser(command)
        sub.add_argument('source')
        if command == 'render':
            sub.add_argument('directory')
            sub.add_argument('--root-only', action='store_true')
        sub.add_argument('--operation',choices=('structure','archive','editorial'),default='structure')
        sub.add_argument('--budget', type=int, default=10)
        sub.add_argument('--overcrowded', type=int, default=25)
        sub.add_argument('--critical', type=int, default=40)
        sub.add_argument('--depth', type=int, default=5)
        sub.add_argument('--small', type=int, default=2)
        sub.add_argument('--report')
    for command in ('analyze', 'propose', 'preflight', 'check-design'):
        sub = commands.add_parser(command)
        sub.add_argument('source')
        if command in ('preflight', 'check-design'):
            sub.add_argument('plan')
        if command == 'check-design':
            sub.add_argument('output')
        if command in ('analyze', 'propose'):
            sub.add_argument('--module', action='append', dest='selected_modules')
            sub.add_argument('--summary',action='store_true')
        sub.add_argument('--report')
    commands.choices['propose'].add_argument('--goal',choices=('structure','editorial'),default='structure')
    sub=commands.add_parser('decisions');sub.add_argument('source',help='Saved analysis JSON');sub.add_argument('--section',choices=('components','products','archive','archive-cuts','objects','facts','drafts','modules','module-overview','graph','worklist','detail','node-facts','planning-index'),required=True)
    sub.add_argument('--module');sub.add_argument('--scope');sub.add_argument('--domain',default='package');sub.add_argument('--offset',type=int,default=0);sub.add_argument('--limit',type=int,default=100);sub.add_argument('--report')
    sub.add_argument('--projection',choices=('hierarchy','flow','planned','compact'),default='hierarchy');sub.add_argument('--query',choices=('overview','upstream','downstream','consumers','shared-sources','cut','coverage'),default='overview')
    sub.add_argument('--node');sub.add_argument('--page-bytes',type=int,default=32768);sub.add_argument('--pointer');sub.add_argument('--case');sub.add_argument('--hops',type=int,default=8);sub.add_argument('--members',nargs='+');sub.add_argument('--prediction')
    sub=commands.add_parser('bind-design');sub.add_argument('source');sub.add_argument('plan');sub.add_argument('--choices',required=True);sub.add_argument('--module',action='append',dest='selected_modules');sub.add_argument('--report',required=True);sub.add_argument('--prediction-report');sub.add_argument('--note-preview')
    sub=commands.add_parser('size-notes',help='Read-only explicit note sizing before bind')
    sub.add_argument('source');sub.add_argument('plan');sub.add_argument('--report');sub.add_argument('--plan-output');sub.add_argument('--by-scope',action='store_true')
    sub=commands.add_parser('check-results',help='Read-only original required-result endpoints before project binding')
    sub.add_argument('source');sub.add_argument('--contract',required=True)
    import boundary_search_cli
    boundary_search_cli.configure_parser(commands.add_parser('search-boundary',help='Bounded read-only native split candidates; semantic selection/bind required'))
    sub=commands.add_parser('prepare',help='Source-bound draft for an existing public operation; semantic selection required')
    sub.add_argument('source');sub.add_argument('--analysis',required=True);sub.add_argument('--note-scope',action='append');sub.add_argument('--all-note-scopes',action='store_true');sub.add_argument('--intent',choices=('notes','rename-layout'));sub.add_argument('--operation',choices=('structure','modules','archive','editorial'),required=True);sub.add_argument('--directory',required=True);sub.add_argument('--authoring');sub.add_argument('--facts');sub.add_argument('--work');sub.add_argument('--step');sub.add_argument('--report')
    for subparser in commands.choices.values():
        subparser.add_argument('--compact',action='store_true')
        if '--report' not in subparser._option_string_actions:subparser.add_argument('--report')
    args = parser.parse_args()
    report_stream = None
    report_path = None
    prediction_stream = None; prediction_path = None; reserved_outputs = []; predicted_result = None
    try:
        if args.command=='check-results' and args.report and not args.compact:raise ValueError('check-results --report requires explicit --compact; default output is stdout-only')
        target = getattr(args, 'report', None) or getattr(args, 'json_output', None)
        if args.compact and not target:raise ValueError('--compact requires --report')
        if target:
            report_path = Path(target)
            if args.compact:
                import cli_reports
                cli_reports.validate_path(report_path)
            reserved = [Path(args.source)]
            if hasattr(args,'choices'):reserved.append(Path(args.choices))
            if getattr(args,'contract',None):reserved.append(Path(args.contract))
            if getattr(args,'prediction',None):reserved.append(Path(args.prediction))
            prediction_target = getattr(args,'prediction_report',None)
            if prediction_target:
                prediction_path = Path(prediction_target)
                if prediction_path.exists() or prediction_path.resolve() in {path.resolve() for path in [report_path,*reserved]}: raise ValueError('Refuse to overwrite prediction report/input or alias')
                reserved.append(prediction_path)
            if hasattr(args, 'plan'):
                reserved.append(Path(args.plan))
            if hasattr(args, 'output'):
                reserved.extend([Path(args.output), Path(args.output).with_name(Path(args.output).name + '.pending')])
            if report_path.exists() or report_path.resolve() in {path.resolve() for path in reserved}:
                raise ValueError('Refuse to overwrite report/source/plan/output or alias')
            # Reserve the report before any package publication; invalid paths fail first.
            import cli_reports
            report_stream = cli_reports.reserve(report_path,reserved,compact_output=args.compact)
            reserved_outputs.append((report_path,report_stream,os.fstat(report_stream.fileno())))
            if prediction_path:
                prediction_stream = cli_reports.reserve(prediction_path,[report_path,*[path for path in reserved if path!=prediction_path]],compact_output=args.compact)
                reserved_outputs.append((prediction_path,prediction_stream,os.fstat(prediction_stream.fileno())))
        plan_stream=None
        if getattr(args,'plan_output',None):
            import cli_reports
            plan_stream=cli_reports.reserve(args.plan_output,[args.source,args.plan,report_path],compact_output=args.compact)
            reserved_outputs.append((Path(args.plan_output),plan_stream,os.fstat(plan_stream.fileno())))
        if args.command=='prepare':
            import planning_templates
            result=planning_templates.prepare(args.source,args.analysis,args.operation,args.directory,note_scopes=args.note_scope,intent=args.intent,all_note_scopes=args.all_note_scopes,authoring=args.authoring,facts=args.facts,work=args.work,step=args.step)
        elif args.command=='check-results':
            import run_manager
            contract=json.loads(Path(args.contract).read_text(encoding='utf-8-sig'),object_pairs_hook=unique_keys)
            result=run_manager.preflight_required_results(args.source,contract)
        elif args.command=='search-boundary':
            result=boundary_search_cli.handle(args)
        elif args.command=='size-notes':
            import editorial
            raw=json.loads(Path(args.plan).read_text(encoding='utf-8-sig'),object_pairs_hook=unique_keys)
            result=editorial.size_notes(raw,source=args.source,by_scope=args.by_scope)
            editorial.validate(args.source,public_api.plan(result['plan'],expected_operation='editorial'))
            result['source_sha256']=file_hash(args.source)
            if plan_stream is not None:
                plan_stream.write(json.dumps(result['plan'],ensure_ascii=False,indent=2));plan_stream.close()
                result['plan_output']={'path':str(Path(args.plan_output).resolve()),'sha256':file_hash(args.plan_output)}
        elif args.command in ('decisions','bind-design'):
            import decisions
            if args.command=='decisions':
                analysis=json.loads(Path(args.source).read_text(encoding='utf-8-sig'),object_pairs_hook=unique_keys)
                result=decisions.page(analysis,args.section,module=args.module,scope=args.scope,domain=None if args.domain=='all' else args.domain,offset=args.offset,limit=args.limit,projection=args.projection,query=args.query,case=args.case,hops=args.hops,members=args.members,pointer=args.pointer,node=args.node,page_bytes=args.page_bytes,artifact_path=args.source,prediction=json.loads(Path(args.prediction).read_text(encoding='utf-8-sig'),object_pairs_hook=unique_keys) if args.prediction else None)
            else:
                raw=json.loads(Path(args.plan).read_text(encoding='utf-8-sig'),object_pairs_hook=unique_keys)
                choices=json.loads(Path(args.choices).read_text(encoding='utf-8-sig'),object_pairs_hook=unique_keys)
                if args.note_preview and not prediction_stream:raise ValueError('NOTE_PREVIEW_REQUIRES_PREDICTION_REPORT')
                if prediction_stream:
                    result,predicted_result=decisions._bind_with_prediction(args.source,raw,choices,args.selected_modules,note_preview=json.loads(Path(args.note_preview).read_text(encoding='utf-8-sig'),object_pairs_hook=unique_keys) if args.note_preview else None)
                else:
                    result=decisions.bind(args.source,raw,choices,args.selected_modules)
        elif args.command in ('analyze', 'propose', 'preflight', 'check-design'):
            import decisions
            if args.command == 'analyze':
                result = decisions.analyze(args.source, args.selected_modules)
            elif args.command == 'propose':
                result = decisions.propose(args.source, args.selected_modules,quality_goal={'kind':'editorial'} if args.goal=='editorial' else None)
            else:
                design = json.loads(Path(args.plan).read_text(encoding='utf-8-sig'), object_pairs_hook=unique_keys)
                result = decisions.preflight(args.source, design) if args.command == 'preflight' else decisions.check_design(args.source, args.output, design)
        elif args.command == 'inspect':
            if args.operation!='editorial' and (args.view or args.node or args.expected_source_sha256 or args.page_bytes!=32768 or args.part!='node'):raise ValueError('Editorial view flags require editorial operation')
            if not args.view and (args.node or args.expected_source_sha256 or args.page_bytes!=32768 or args.part!='node'):raise ValueError('View required for editorial selectors')
            if args.offset < 0 or not 1 <= args.limit <= 1000:
                raise ValueError('offset >= 0, limit 1..1000 required')
            import quality
            if args.operation=='modules':
                import modules
                result=modules.inspect(args.source,args.module)
            elif args.operation=='archive':
                import archive
                result=archive.inspect(args.source,args.module)
            elif args.operation=='editorial':
                import editorial
                if args.view=='declared-grouping':
                    result=editorial.declared_grouping_view(args.source,module=args.module,scope=args.scope,node=args.node,offset=args.offset,limit=args.limit,page_bytes=args.page_bytes,expected_source_sha256=args.expected_source_sha256,part=args.part)
                else:
                    result=editorial.own_xml_view(args.source,view=args.view,module=args.module,scope=args.scope,node=args.node,offset=args.offset,limit=args.limit,page_bytes=args.page_bytes,expected_source_sha256=args.expected_source_sha256,part=args.part) if args.view else editorial.inspect(args.source,details=args.details)
            else:result = quality.inspect(args.source, args.module, args.scope, args.offset, args.limit, args.details, args.inventory)
        elif args.command in ('quality', 'render'):
            import quality
            if args.operation=='archive':
                import archive
                result=archive.quality(args.source) if args.command=='quality' else archive.render(args.source,args.directory)
            else:result = quality.quality(args.source, args.budget,
                                       {'overcrowded_threshold':args.overcrowded,'critical_threshold':args.critical,
                                        'depth_threshold':args.depth,'small_threshold':args.small}) if args.command == 'quality' else quality.render(args.source, args.directory, args.root_only)
        else:
            raw = json.loads(Path(args.plan).read_text(encoding='utf-8-sig'), object_pairs_hook=unique_keys)
            plan=public_api.plan(raw)
            operation=raw['operation']
            if operation=='structure':
                import quality
                implementation = quality
            elif operation=='modules':
                import modules
                implementation=modules
            elif operation=='archive':
                import archive
                implementation=archive
            else:
                import editorial
                implementation=editorial
            if args.command == 'apply':
                if operation=='structure':
                    result = implementation.apply(args.source,plan,args.output,allow_dependency_access_change=args.allow_dependency_access_change)
                elif operation=='modules':result=implementation.apply(args.source,plan,args.output,allow_module_split=args.allow_module_split)
                elif operation=='archive':result=implementation.apply(args.source,plan,args.output,allow_archive_relocation=args.allow_archive_relocation)
                else:
                    result = implementation.apply(args.source,plan,args.output,allow_destructive_note_rework=args.allow_destructive_note_rework)
            elif args.command == 'verify':
                result = implementation.verify(args.source, args.output, plan)
            else:
                if operation=='modules':
                    result=implementation.validation_report(args.source,plan)
                elif operation=='editorial':
                    state=implementation.validate(args.source,plan)
                    result={'valid':True,'source_sha256':file_hash(args.source),'requires_destructive_note_rework':state['requires_destructive_note_rework'],'package_setting_changes':state['package_setting_changes'],'source_identifier_audit':state['source_identifier_audit'],'source_evidence_review':state['source_evidence_review']}
                elif operation=='archive':
                    state=implementation.validate(args.source,plan)
                    result={'valid':True,'source_sha256':file_hash(args.source),'requires_apply_opt_in':True,
                            'same_source_directory_required':any(row['resources'] or row['inherited'] for row in state['selections'])}
                else:
                    _, _, evidence = implementation.rebuild(args.source, plan)
                    result = {'valid': True, 'source_sha256': file_hash(args.source),
                              'diagnostics': {key: evidence[key] for key in ('prestage_reports', 'reference_output_forwardings', 'reference_forwarding_transit') if key in evidence}}
                    if plan.get('reference_output_forwardings'):
                        result.update(write_ready=False, generated_provenance_verified=False, requires_managed_provenance=True)
        brief=None
        if getattr(args,'summary',False) and not args.compact:
            import decisions
            brief=json.dumps(decisions.summary(result),ensure_ascii=False,indent=2)
        stdout_indent=(0 if args.command=='decisions' and getattr(args,'section',None)=='node-facts'
                       and getattr(args,'projection',None)=='compact' and report_stream is None and not args.compact and brief is None else 2)
        serialized = json.dumps(public_api.report(result), ensure_ascii=False, indent=stdout_indent)
        predicted_serialized = json.dumps(predicted_result,ensure_ascii=False,indent=2) if prediction_stream else None
        if prediction_stream:
            prediction_stream.write(predicted_serialized);prediction_stream.close();prediction_stream=None
        if report_stream:
            if getattr(args,'view',None)=='declared-grouping':report_stream.reconfigure(newline='\n')
            report_stream.write(serialized)
            report_stream.close()
            report_stream = None
            if brief is not None:
                sys.stdout.reconfigure(encoding='utf-8');print(brief)
        else:
            serialized=brief if brief is not None else serialized
            sys.stdout.reconfigure(encoding='utf-8')
            print(serialized)
        if args.compact:
            import cli_reports
            compact_context={'command':args.command,'source':args.source,'section':getattr(args,'section',None),'filters':{key:getattr(args,key,None) for key in ('module','scope','domain','projection','query','case','hops','members','prediction','pointer','node','page_bytes')}}
            if args.command=='bind-design' and prediction_path is not None:
                compact_context.update(prediction_result=predicted_result,prediction_path=prediction_path)
            sys.stdout.reconfigure(encoding='utf8');print(cli_reports.encoded(cli_reports.compact(public_api.report(result),report_path,compact_context)).decode('utf8'))
        return 0
    except (ValueError, OSError, json.JSONDecodeError) as error:
        if locals().get('plan_stream') is not None and not plan_stream.closed:
            plan_stream.close()
            for path,stream,identity in reserved_outputs:
                if stream is plan_stream and path.exists() and not path.is_symlink():
                    current=path.stat()
                    if (current.st_dev,current.st_ino)==(identity.st_dev,identity.st_ino) and current.st_size==0:path.unlink()
        if args.compact and report_path is not None and report_stream is None and 'result' in locals():
            print(json.dumps({'valid':False,'status':'reporting_failed_after_known_result','diagnostic':str(error)[:384],'report':str(report_path),'next_action':'Check the registered state before any further action; do not blindly retry.'},ensure_ascii=False));return 2
        if args.compact and report_stream is not None and not report_stream.closed:
            import cli_reports
            failure={'valid':False,'diagnostic':str(error),'diagnostic_data':getattr(error,'diagnostic',None)}
            report_stream.write(json.dumps(failure,ensure_ascii=False));report_stream.close()
            if prediction_stream is not None:prediction_stream.close()
            print(cli_reports.encoded(cli_reports.compact(failure,report_path,{'command':args.command})).decode('utf8'));return 2
        for path,stream,identity in reserved_outputs:
            if not stream.closed: stream.close()
            if path.exists() and not path.is_symlink():
                current=path.stat()
                if (current.st_dev,current.st_ino)==(identity.st_dev,identity.st_ino) and current.st_size==0:path.unlink()
        print('package-beautify: ' + str(error), file=sys.stderr)
        return 2


def unique_keys(pairs):
    value = {}
    for key, item in pairs:
        if key in value:
            raise ValueError('Duplicate JSON key: ' + key)
        value[key] = item
    return value


if __name__ == '__main__':
    raise SystemExit(main())
