"""Structural checks for generated package XML."""
import geometry_xml
import native


def require(condition, message):
    if not condition:
        raise ValueError(message)


def socket_kinds(node, direction):
    component = node.find('Component')
    kinds = {}
    for item in component.findall(direction + 'Sockets/Item'):
        guid = item.get('Guid')
        vendor = item.get('SocketDefVendorGuid')
        for kind in ('T', 'V'):
            if vendor == native.SOCKET_DEF[kind, 'in' if direction == 'Input' else 'out']:
                kinds[guid] = kind
                break
    return kinds


def validate(roots):
    require('PackageIndex.xml' in roots, 'Missing package index')
    index = roots['PackageIndex.xml']
    declared = []
    for tag in ('PackageInfo', 'References', 'Reports', 'Variables'):
        items = index.findall(tag)
        require(len(items) == 1 and items[0].get('XMLFile') == '\\' + tag + '.xml', 'Invalid package index pointer')
        declared.append(tag + '.xml')
    units = index.findall('Units/Item')
    require(len(units) > 0, 'Package index has no modules')
    unit_names = []
    for item in units:
        base = item.get('BasePath', '')
        require(base.startswith('\\') and '/' not in base and base.count('\\') == 1, 'Invalid module index path')
        name = base[1:]
        require(name and name not in unit_names, 'Duplicate module index')
        unit_names.append(name)
        for tag in ('Info', 'Unit'):
            entries = item.findall(tag)
            require(len(entries) == 1 and entries[0].get('XMLFile') == base + '\\' + tag + '.xml', 'Invalid module index pointer')
            declared.append(name + '/' + tag + '.xml')
    require(set(roots) == set(declared + ['PackageIndex.xml']), 'Index coverage mismatch')

    models = {}
    references = []
    for name in unit_names:
        root = roots[name + '/Unit.xml']
        workflow = root.find('WorkFlow')
        require(workflow is not None, 'Missing root workflow')
        for node in workflow.findall('Nodes/Item'):
            engine = node.find('Component/Engine')
            if engine is not None and engine.get(native.XSI_TYPE) == 'TBGReferenceNodeComponentEngine':
                references.append((name, node))
            elif engine is not None and engine.find('ModelUnit/WorkFlow') is not None:
                key = node.get('GlobalNodeID')
                require(key and key not in models, 'Ambiguous model identity')
                models[key] = (name, node)
        for wf in [workflow, *root.findall('.//ModelUnit/WorkFlow')]:
            nested = wf is not workflow
            services = wf.findall('ServiceNodes/Item')
            expected = {native.GUID_VARS_NODE}
            if nested:
                expected.update((native.GUID_INPUT_NODE, native.GUID_OUTPUT_NODE))
            require(len(services) == len(expected) and {n.get('Guid') for n in services} == expected, 'Invalid service nodes')
            member = name + '/Unit.xml'
            local_nodes = {}
            scoped_guids = set()
            for node in [*wf.findall('Nodes/Item'), *services]:
                guid = node.get('Guid', '')
                key = guid.casefold()
                if not guid or key in scoped_guids:
                    location = member + '#' + root.getroottree().getpath(node)
                    raise ValueError(f'Missing or duplicate scoped node identity at {location} ({guid!r})')
                scoped_guids.add(key)
                local_nodes[guid] = node
            if nested:
                owner = wf.getparent().getparent().getparent().getparent()
                for direction, service_guid, service_direction in (
                    ('Input', native.GUID_INPUT_NODE, 'Output'),
                    ('Output', native.GUID_OUTPUT_NODE, 'Input')):
                    owner_kinds = socket_kinds(owner, direction)
                    boundary_kinds = socket_kinds(local_nodes[service_guid], service_direction)
                    require(list(owner_kinds.items()) == list(boundary_kinds.items()),
                            'Boundary socket kind mismatch')
            incoming = set()
            for link in wf.findall('Links/Item'):
                location = member + '#' + root.getroottree().getpath(link)
                edge = geometry_xml.endpoints(link)
                require(edge is not None and all(edge) and len(link.findall('SourcePort')) == 1
                        and len(link.findall('TargetPort')) == 1, f'Missing or ambiguous link endpoint at {location}')
                source_guid, source_port, target_guid, target_port = edge
                witness = f'{location} ({source_guid}/{source_port} -> {target_guid}/{target_port})'
                require(native.GUID_VARS_USER_PORT not in (source_port, target_port),
                        f'Unsupported user variables connection at {witness}')
                source_node = local_nodes.get(source_guid)
                target_node = local_nodes.get(target_guid)
                require(source_node is not None and target_node is not None, f'Link endpoint node missing at {witness}')
                source_engine = source_node.find('Component/Engine')
                is_reference = (source_engine is not None and source_engine.get(native.XSI_TYPE) ==
                                'TBGReferenceNodeComponentEngine')
                if is_reference:
                    source_kinds = {p.get('Guid'): 'T' for p in source_node.findall('OutputPorts/Item')}
                else:
                    source_kinds = socket_kinds(source_node, 'Output')
                target_kinds = socket_kinds(target_node, 'Input')
                source_kind = source_kinds.get(source_port)
                target_kind = target_kinds.get(target_port)
                require(source_kind is not None and source_kind == target_kind, f'Link socket kind mismatch at {witness}')
                receiver = (target_guid, target_port)
                require(receiver not in incoming, f'Input has more than one producer at {witness}')
                incoming.add(receiver)
            for node in local_nodes.values():
                component = node.find('Component')
                require(component is not None, 'Missing component')
                engine = component.find('Engine')
                reference = engine is not None and engine.get(native.XSI_TYPE) == 'TBGReferenceNodeComponentEngine'
                for direction in ('Input', 'Output'):
                    ports = node.findall(direction + 'Ports/Item')
                    sockets = component.findall(direction + 'Sockets/Item')
                    if reference and direction == 'Input':
                        require(not ports and len(sockets) == 1 and sockets[0].get('Guid') == '66c6387c-574a-3a7a-b4a2-8a711477953b', 'Invalid reference input')
                        ref_port = '66c6387c-574a-3a7a-b4a2-8a711477953b'
                        service = node.findall('ServiceInputPorts/Item')
                        matches = [item for item in service if item.get('Guid') == ref_port]
                        sock = sockets[0].find('Socket')
                        require(len(matches) == 1 and sock is not None and
                                sock.get(native.XSI_TYPE) == 'TBGModelInputSocket' and
                                sock.find('Constraints') is not None, 'Invalid reference input')
                        continue
                    ids = [p.get('Guid') for p in ports]
                    require(all(ids) and len(set(ids)) == len(ids) and ids == [s.get('Guid') for s in sockets], 'Port and socket identities differ')
                    for socket_item in sockets:
                        socket = socket_item.find('Socket')
                        require(socket is not None, 'Missing socket')
                        kind = socket.get(native.XSI_TYPE)
                        variables_node = node.get('Guid') == native.GUID_VARS_NODE
                        if variables_node:
                            expected_kind = ('TBGVariablesOutputSocket' if socket_item.get('Guid') == native.GUID_VARS_USER_PORT
                                             else 'TBGModelVariablesOutputSocket')
                            require(direction == 'Output' and kind == expected_kind, 'Invalid variables socket')
                        elif not reference and direction == 'Input':
                            require(kind in ('TBGTuneDataSourceSocket', 'TBGTuneVariablesSocket'), 'Invalid receiver socket type')
                            socket_kind = 'T' if kind == 'TBGTuneDataSourceSocket' else 'V'
                            require(socket_item.get('SocketDefVendorGuid') == native.SOCKET_DEF[socket_kind, 'in'], 'Invalid receiver socket definition')
                        elif not reference and direction == 'Output':
                            require(kind == 'TBGModelOutputSocket' and socket_item.get('SocketDefVendorGuid') in
                                    (native.SOCKET_DEF['T', 'out'], native.SOCKET_DEF['V', 'out']), 'Invalid output marker')
                        if kind in ('TBGTuneDataSourceSocket', 'TBGTuneVariablesSocket'):
                            table = kind == 'TBGTuneDataSourceSocket'
                            payload = socket.find('DataSource' if table else 'Variables')
                            require(payload is not None and socket.find('Constraints') is not None, 'Invalid receiver socket')
                            sync = 'SyncThroughColumns' if table else 'SyncThroughVariables'
                            require(payload.get(sync) in ('true', 'false'), 'Invalid receiver synchronization')
                            container = payload.find('ColumnDefs' if table else 'Elements')
                            require(container is not None, 'Missing receiver structure')
                            for field in container.findall('Item'):
                                if table:
                                    require(field.get('InputColumnInfoName') == field.get('Name'), 'Invalid table column mapping')
                                else:
                                    values = field.findall('DefaultValue')
                                    require(len(values) == 1 and values[0].get(native.XSI_TYPE) == native.DEFAULT_VALUE_CONTAINER.get(field.get('DataType')) and field.get('DataType') in native.DEFAULT_VALUE_CONTAINER, 'Invalid variable default')
                        elif reference and direction == 'Output':
                            require(kind == 'TBGModelOutputSocket' and socket.get('Virgin') == 'true', 'Invalid reference output')
    for name, reference in references:
        engine = reference.find('Component/Engine')
        target = models.get(engine.get('GlobalNodeID'))
        require(target is not None and target[0] != name and target[1].get('Visibility') == 'mvInternal', 'Invalid reference target')
        require(all(s.get('SocketDefVendorGuid') == native.SOCKET_DEF['T', 'out'] and
                    s.find('Socket') is not None and
                    s.find('Socket').get(native.XSI_TYPE) == 'TBGModelOutputSocket'
                    for s in target[1].findall('Component/OutputSockets/Item')), 'Invalid reference producer outputs')
        require([p.get('Guid') for p in reference.findall('OutputPorts/Item')] ==
                [p.get('Guid') for p in target[1].findall('OutputPorts/Item')], 'Reference output mismatch')
        types = reference.find('Component/SocketTypes')
        ports = reference.findall('OutputPorts/Item')
        require(types is not None and types.get('Count') == str(len(ports)) and
                [i.text for i in types.findall('I')] == [native.SOCKET_DEF['T', 'out']] * len(ports), 'Invalid reference socket types')
