"""Explicit interior grouping of anchored native scoped vendor bases.

Only exact empty same-owner native Exec invocations are interpreted. Actual structural verification remains
mandatory; these helpers prove only the bounded API/context and pin allowance.
"""
import copy
import re

import beautify
import boundary
import dependencies


def require(value, reason):
    if not value: raise ValueError('SOURCE_RESTRUCTURE_' + reason)


def local_view_sources(flow, node):
    """Only exact typed source endpoints in the unchanged local view container.

    Viewer computations/options are preserved, never interpreted or rewritten.
    This permission does not include callers, GlobalNodeID aliases or opaque uses.
    """
    import endpoint_contracts
    import input_internalization
    unit = flow.getparent()
    require(len(unit.findall('ModelViews')) <= 1, 'LOCAL_VIEW_CONTAINER_REQUIRED')
    views = unit.find('ModelViews')
    if views is None: return set()
    require(not views.attrib and [child.tag for child in views] == ['Nodes', 'Links']
            and all(not child.attrib and all(row.tag == 'Item' for row in child) for child in views), 'LOCAL_VIEW_CONTAINER_REQUIRED')
    for path in ('Nodes', 'Links'):
        values = [item.get('Guid') for item in views.find(path)]
        require(all(values) and len(values) == len({value.casefold() for value in values}), 'LOCAL_VIEW_ID_COLLISION')
    require(not {item.get('Guid').casefold() for item in views.findall('Nodes/Item')}
            & {(item.get('Guid') or '').casefold() for path in ('Nodes', 'ServiceNodes') for item in flow.findall(path + '/Item')},
            'LOCAL_VIEW_ID_COLLISION')
    allowed = set(); targets = set()
    for link in views.findall('Links/Item'):
        edge = beautify.endpoints(link)
        if edge is not None and node.get('Guid') not in (edge[0], edge[2]): continue
        require(edge is not None and edge[0] == node.get('Guid'), 'LOCAL_VIEW_SOURCE_REQUIRED')
        input_internalization.native_route_shell(link)
        viewers = [viewer for viewer in views.findall('Nodes/Item') if viewer.get('Guid') == edge[2]]
        require(len(viewers) == 1 and edge[2:] not in targets, 'LOCAL_VIEW_ROUTE_REQUIRED'); targets.add(edge[2:])
        source = endpoint_contracts.socket_contract(node, edge[1], allow_marker=True)
        target = endpoint_contracts.socket_contract(viewers[0], edge[3], 'Input')
        require(source['kind'] == target['kind'], 'LOCAL_VIEW_TYPE_REQUIRED')
        allowed.add((link.find('SourcePort'), 'NodeGuid'))
    return allowed


def closed_base_context(roots, binding, bindings, index, extra):
    module, identity = binding['module'], binding['base']
    require(not binding['scope'], 'ROOT_CONTEXT_REQUIRED')
    node = binding['node']; component = node.find('Component'); engine = node.find('Component/Engine')
    unit = node.find('Component/Engine/ModelUnit')
    declaration = binding['declaration']
    require(declaration.get('BaseNodeGuid') == identity and len(declaration) == 0 and len(binding['item']) == 1
            and not any(key.rsplit('}', 1)[-1].lower() in ('basemoduleguid', 'basemoduleid', 'moduleguid', 'moduleid', 'unitname', 'scope')
                        or key.startswith('__') for element in (binding['item'], declaration) for key in element.attrib),
            'LOCAL_NATIVE_DECLARATION_REQUIRED')
    require(node.get('VendorGuid') == boundary.VENDOR_SUBMODEL and not beautify.raw_inherited_context(node)
            and node.get('IsDerivedVendor') != 'true' and component is not None and not component.attrib
            and all(len(node.findall(tag)) == 1 for tag in ('Component', 'InputPorts', 'OutputPorts'))
            and all(len(node.findall(tag)) <= 1 for tag in ('ServiceInputPorts', 'ServiceOutputPorts'))
            and len(component) == 3
            and {child.tag for child in component} == {'InputSockets', 'OutputSockets', 'Engine'}
            and engine is not None and dict(engine.attrib) == {beautify.XSI_TYPE: 'TBGModelGenericComponentEngine'}
            and len(engine) == 1 and unit is not None and not unit.attrib and unit.find('WorkFlow') is not None
            and not unit.find('WorkFlow').attrib
            and {child.tag for child in unit} <= {'WorkFlow', 'Vendors', 'ModelViews', 'Connections'}, 'NATIVE_MATERIALIZED_BASE_REQUIRED')
    alias = binding['alias']
    require(sum((other['alias'] or '').casefold() == alias.casefold() for other in bindings) == 1, 'AMBIGUOUS_ALIAS')
    # Resolve every actual caller encoding; a missing or conflicting native
    # BaseNode link cannot turn an Exec/derived instance into a no-caller base.
    for root in roots.values():
        for other in root.iter('Item'):
            part = other.find('Component')
            require(other is node or (other.get('VendorGuid', '').casefold() != alias.casefold()
                and (part is None or part.get('ReferencedVendorGuid', '').casefold() != alias.casefold())), 'CALLER_OR_OVERRIDE_UNSUPPORTED')
    for observation in index['observations']:
        targets = [target for target in observation['targets'] if target.get('module') == module
                   and target.get('kind') == 'workflow' and target.get('id') == identity]
        if not targets: continue
        if (observation['dependency_type'] == 'published_declaration' and observation['status'] == 'resolved'
            and observation['consumer'].get('module') == module and observation['consumer'].get('id') == identity
            and observation['consumer'].get('kind') == 'workflow'): continue
        require(observation['status'] == 'resolved' and observation['dependency_type'] in ('vendor_base', 'published_declaration')
                and observation['consumer'].get('kind') == 'vendor_declaration'
                and observation['consumer'].get('id') == alias, 'CALLER_OR_UNKNOWN_OBSERVATION')
    view_sources = local_view_sources(roots[module].find('WorkFlow'), node)
    identities = {node.get('Guid'), node.get('GlobalNodeID'), alias, binding['item'].get('Guid')} - {None, ''}
    matcher = re.compile(r'(?<![\w-])(?:' + '|'.join(re.escape(value) for value in identities) + r')(?![\w-])', re.I)
    for root in [*roots.values(), *extra.values()]:
        for element in root.iter():
            if not isinstance(element.tag, str) or element is node or node in element.iterancestors(): continue
            if element is binding['item'] or binding['item'] in element.iterancestors(): continue
            for key, value in element.attrib.items():
                if not matcher.search(value) or (element, key) in view_sources: continue
                local = element.getparent()
                if (element.tag in ('SourcePort', 'TargetPort') and key == 'NodeGuid' and local is not None
                    and local.tag == 'Item' and local.getparent() is not None
                    and local.getparent().tag == 'Links' and local.getparent().getparent() is roots[module].find('WorkFlow')
                    and value == identity): continue
                # A direct service use is a caller/context obligation even
                # when the referenced alias or BaseNode payload is malformed.
                raise ValueError('SOURCE_RESTRUCTURE_CALLER_OR_OPAQUE_CONTEXT')
            require(not matcher.search(element.text or '') and not matcher.search(element.tail or ''), 'OPAQUE_IDENTITY_TEXT')
    return alias


def scoped_node(roots, module, identity):
    scope, _, guid = identity.rpartition('/')
    flow = beautify.workflows(roots[module]).get(scope)
    return beautify.find_guid(flow, 'Nodes', guid) if flow is not None else None


def empty_exec_context(node, base, alias, flow):
    """Prove only an anchored native invocation with no effective overrides."""
    from closed_context import xml_whitespace, canonical_link
    component = node.find('Component')
    require(node.get('VendorGuid') == 'f2b7b8c5-ac4b-403f-a99e-d64fb4ae0d10'
            and node.get('OriginalVendorGuid') == node.get('VendorGuid') and node.get('IsSealedVendor') == 'true'
            and set(node.attrib) <= {'Guid', 'GlobalNodeID', 'Name', 'DisplayName', 'VendorGuid', 'OriginalVendorGuid',
                                    'IsSealedVendor', 'Visibility', 'GenerateNodeTitle'}
            and component is not None and dict(component.attrib) == {beautify.XSI_TYPE: 'TBGExecNodeComponent', 'ReferencedVendorGuid': alias}
            and all(len(node.findall(tag)) == 1 for tag in ('Component', 'InputPorts', 'OutputPorts', 'ServiceInputPorts', 'ServiceOutputPorts'))
            and len(node.findall('Position')) <= 1
            and all(child.tag in ('Component', 'InputPorts', 'OutputPorts', 'ServiceInputPorts', 'ServiceOutputPorts', 'Position') for child in node),
            'CALLER_OR_OVERRIDE_UNSUPPORTED')
    require(all(isinstance(element.tag, str) and xml_whitespace(element.text) and xml_whitespace(element.tail)
                for element in node.iter()), 'CALLER_OR_OVERRIDE_UNSUPPORTED')
    if len(component):
        require(len(component) == 1 and component[0].tag == 'InternalComponent'
                and dict(component[0].attrib) == {beautify.XSI_TYPE: 'IBGModelComponent.DerivedSchemeType'}
                and len(component[0]) == 1 and component[0][0].tag == 'InputSockets'
                and dict(component[0][0].attrib) == {beautify.XSI_TYPE: 'TBGModelGenericInputSocketItems.DerivedSchemeType', '__derived': 'true'}
                and not len(component[0][0]), 'CALLER_OR_OVERRIDE_UNSUPPORTED')
    for direction in ('Input', 'Output'):
        ports = node.find(direction + 'Ports'); expected = base.findall(direction + 'Ports/Item')
        ids = [port.get('Guid') for port in ports]
        require(not ports.attrib and all(port.tag == 'Item' and set(port.attrib) <= {'Guid', 'Name', 'DisplayName'}
                                        and not len(port) for port in ports)
                and all(ids) and len({value.casefold() for value in ids}) == len(ids) and ids == [port.get('Guid') for port in expected]
                and all((info := beautify.port_info(base, port, direction)) is not None and info['kind'] == 'T' for port in ids),
                'CALLER_API_MISMATCH')
    template = beautify.etree.Element('Item'); boundary.build_service_ports(template, 'submodel')
    beautify.etree.SubElement(template.find('ServiceInputPorts'), 'Item', Guid='77a933bc-f423-303c-b25f-1caebd2b687e', Name='BaseNode')
    for direction in ('Input', 'Output'):
        ports = node.find('Service' + direction + 'Ports'); expected = template.find('Service' + direction + 'Ports')
        require(not ports.attrib and all(port.tag == 'Item' and set(port.attrib) <= {'Guid', 'Name', 'DisplayName'} and not len(port) for port in ports)
                and [(port.get('Guid'), port.get('Name')) for port in ports] == [(port.get('Guid'), port.get('Name')) for port in expected],
                'CALLER_SERVICE_API_MISMATCH')
    position = node.find('Position')
    require(position is None or set(position.attrib) <= {'Left', 'Top', 'Width', 'Height'} and not len(position), 'CALLER_OR_OVERRIDE_UNSUPPORTED')
    links = [link for link in flow.findall('ServiceLinks/Item') if (edge := beautify.endpoints(link))
             and edge[2:] == (node.get('Guid'), '77a933bc-f423-303c-b25f-1caebd2b687e')]
    require(len(links) == 1, 'CALLER_OR_OVERRIDE_UNSUPPORTED')
    link = links[0]; edge = canonical_link(link, service=True)
    require(edge == (base.get('Guid'), boundary.GUID_SVC_DEPENDENT_OUT, node.get('Guid'), '77a933bc-f423-303c-b25f-1caebd2b687e')
            and len([item for tag in ('Links', 'ServiceLinks') for item in flow.findall(tag + '/Item') if item.get('Guid') == link.get('Guid')]) == 1
            and len([port for port in base.findall('ServiceOutputPorts/Item')
                     if port.get('Guid') == edge[1] and port.get('Name') == 'DependentNodeOutputPort']) == 1,
            'CALLER_OR_OVERRIDE_UNSUPPORTED')
    return link


def ordinary_base_context(roots, binding, bindings, index, extra):
    """Scoped interior capability; no base, declaration or invocation moves."""
    import carrier_projection as carrier
    from closed_context import xml_whitespace
    module, scope, base = binding['module'], binding['scope'], binding['base']
    identity = beautify.scoped(scope, base); node = binding['node']; declaration = binding['declaration']; item = binding['item']
    require(scope in beautify.workflows(roots[module]) and node is scoped_node(roots, module, identity), 'LOCAL_NATIVE_DECLARATION_REQUIRED')
    require(declaration.get('BaseNodeGuid') == base and declaration.get('DerivedComponentVendorGuid') and len(declaration) == 0 and len(item) == 1
            and set(item.attrib) <= {'Guid', 'Visibility'}
            and set(declaration.attrib) <= {'DerivedComponentVendorGuid', 'BaseNodeGuid', 'BaseComponentVendorGuid',
                                           'OriginalComponentVendorGuid', 'Caption', 'Visibility', 'Targets'}
            and declaration.get('Targets') in (None, 'ctDerivedNode')
            and all(xml_whitespace(element.text) and xml_whitespace(element.tail) for element in (item, declaration))
            and all(declaration.get(key) == node.get('VendorGuid') for key in ('BaseComponentVendorGuid', 'OriginalComponentVendorGuid') if key in declaration.attrib),
            'LOCAL_NATIVE_DECLARATION_REQUIRED')
    component = node.find('Component'); engine = node.find('Component/Engine'); unit = node.find('Component/Engine/ModelUnit')
    require(node.get('VendorGuid') == boundary.VENDOR_SUBMODEL and not beautify.raw_inherited_context(node)
            and node.get('IsDerivedVendor') != 'true' and component is not None and not component.attrib
            and all(len(node.findall(tag)) == 1 for tag in ('Component', 'InputPorts', 'OutputPorts'))
            and all(len(node.findall(tag)) <= 1 for tag in ('ServiceInputPorts', 'ServiceOutputPorts'))
            and len(component) == 3 and {child.tag for child in component} == {'InputSockets', 'OutputSockets', 'Engine'}
            and engine is not None and dict(engine.attrib) == {beautify.XSI_TYPE: 'TBGModelGenericComponentEngine'}
            and len(engine) == 1 and unit is not None and not unit.attrib and len(unit.findall('WorkFlow')) == 1
            and not unit.find('WorkFlow').attrib and {child.tag for child in unit} <= {'WorkFlow', 'Vendors', 'ModelViews', 'Connections'},
            'NATIVE_MATERIALIZED_BASE_REQUIRED')
    alias = binding['alias']; require(alias and sum((other['alias'] or '').casefold() == alias.casefold() for other in bindings) == 1
            and sum(other['node'] is node for other in bindings) == 1, 'AMBIGUOUS_ALIAS')
    require('GlobalNodeID' not in node.attrib or bool(node.get('GlobalNodeID')), 'AMBIGUOUS_GLOBAL_IDENTITY')
    if node.get('GlobalNodeID'):
        definitions = carrier.identity_definitions(roots).get(carrier.identity_key(node.get('GlobalNodeID')), [])
        require(len(definitions) == 1 and definitions[0]['node'] is node, 'AMBIGUOUS_GLOBAL_IDENTITY')
    allowed = {(node, 'Guid'), (node, 'GlobalNodeID'), (item, 'Guid'), (declaration, 'BaseNodeGuid'), (declaration, 'DerivedComponentVendorGuid')}
    callers = []; flow = beautify.workflows(roots[module])[scope]
    for owner, root in roots.items():
        for other_scope, other_flow in beautify.workflows(root).items():
            for other in other_flow.findall('Nodes/Item'):
                part = other.find('Component')
                if other is node or not (other.get('VendorGuid', '').casefold() == alias.casefold()
                    or part is not None and part.get('ReferencedVendorGuid', '').casefold() == alias.casefold()): continue
                require(owner == module and other_scope == scope, 'CALLER_OR_OVERRIDE_UNSUPPORTED')
                link = empty_exec_context(other, node, alias, flow)
                allowed.add((part, 'ReferencedVendorGuid'))
                allowed.update((link.find(tag), 'NodeGuid') for tag in ('SourcePort', 'TargetPort'))
                callers.append({'module': module, 'scope': scope, 'id': beautify.scoped(scope, other.get('Guid')), 'binding': link.get('Guid')})
    allowed.update(local_view_sources(flow, node))
    caller_ids = {row['id'] for row in callers}
    for observation in index['observations']:
        if not any(target.get('module') == module and target.get('kind') == 'workflow' and target.get('id') == identity for target in observation['targets']): continue
        consumer = observation['consumer']; kind = observation['dependency_type']
        valid = (kind == 'published_declaration' and consumer.get('kind') == 'workflow' and consumer.get('module') == module and consumer.get('id') == identity
                 or kind in ('vendor_base', 'published_declaration') and consumer.get('kind') == 'vendor_declaration'
                    and consumer.get('module') == module and consumer.get('scope') == scope and consumer.get('id') == alias
                 or kind == 'vendor_instance' and consumer.get('module') == module and consumer.get('scope') == scope and consumer.get('id') in caller_ids)
        require(observation['status'] == 'resolved' and valid, 'CALLER_OR_UNKNOWN_OBSERVATION')
    identities = {node.get('Guid'), node.get('GlobalNodeID'), alias, item.get('Guid')} - {None, ''}
    matcher = re.compile(r'(?<![\w-])(?:' + '|'.join(re.escape(value) for value in identities) + r')(?![\w-])', re.I)
    for document in [*roots.values(), *extra.values()]:
        for element in document.iter():
            require(not matcher.search(element.text or '') and not matcher.search(element.tail or ''), 'OPAQUE_IDENTITY_TEXT')
            if not isinstance(element.tag, str): continue
            for key, value in element.attrib.items():
                if not matcher.search(value) or (element, key) in allowed: continue
                parent = element.getparent()
                if (key == 'NodeGuid' and value == base and element.tag in ('SourcePort', 'TargetPort') and parent is not None
                    and parent.getparent() is flow.find('Links') and beautify.valid_endpoints(beautify.node_map(flow), beautify.endpoints(parent), 'Links')): continue
                raise ValueError('SOURCE_RESTRUCTURE_CALLER_OR_OPAQUE_CONTEXT: ' + element.getroottree().getpath(element) + '/@' + key)
    return alias, callers


def prove(source, plan, roots, edits, relocations):
    if 'source_restructures' not in plan: return []
    rows = plan['source_restructures']
    require(isinstance(rows, list) and rows, 'SELECTION_REQUIRED')
    require(not any(key in plan for key in ('carrier_projections', 'input_internalizations', 'transport_unwraps', 'boundary_splits', 'reference_specializations', 'closed_context_unwraps', 'scope_input_projections')),
            'ORDINARY_GROUPING_ONLY')
    _, data, _ = beautify.load(source)
    extra = {name: beautify.parse_xml(payload) for name, payload in data.items() if name.lower().endswith('.xml')
             and not name.endswith('/Unit.xml')}
    index = dependencies.build(roots, extra); bindings = dependencies.vendor_bases(roots)
    proof = []; selected = set()
    for row in rows:
        beautify.exact_keys(row, ['module', 'id'], ['module', 'id'])
        module, identity = row['module'], row['id']
        require(isinstance(module, str) and module in roots and isinstance(identity, str) and identity
                and (module, identity) not in selected, 'SCOPED_SELECTION_REQUIRED')
        selected.add((module, identity))
        matches = [binding for binding in bindings if binding['module'] == module and beautify.scoped(binding['scope'], binding['base']) == identity]
        require(len(matches) == 1 and matches[0]['node'] is not None and matches[0]['alias'], 'UNIQUE_SCOPED_VENDOR_BASE_REQUIRED')
        binding = matches[0]
        alias, callers = ordinary_base_context(roots, binding, bindings, index, extra)
        scopes = sorted(scope for owner, scope, *_ in edits if owner == module and (scope == identity or scope.startswith(identity + '/')))
        require(scopes and any(groups for owner, scope, _, _, groups, _ in edits if owner == module and scope in scopes), 'ACTUAL_INTERIOR_GROUPING_REQUIRED')
        anchored = {identity, *(caller['id'] for caller in callers)}
        for owner, scope, _, paths, *_ in edits:
            require(not any(owner == module and beautify.scoped(scope, guid) in anchored and path for guid, path in paths.items()), 'BASE_OR_CALLER_MUST_STAY_ANCHORED')
        proof.append({'module': module, 'id': identity, 'alias': alias, 'scopes': scopes, **({'callers': callers} if callers else {})})
    require(all(any(owner == module and (scope == identity or scope.startswith(identity + '/'))
                    for module, identity in selected) for owner, scope, *_ in edits), 'BASE_OR_DESCENDANT_ESCAPE')
    for owner, scope, *_ in edits:
        causal = [binding for binding in bindings if binding['node'] is not None and binding['module'] == owner
                  and (scope == beautify.scoped(binding['scope'], binding['base']) or scope.startswith(beautify.scoped(binding['scope'], binding['base']) + '/'))]
        require(all((owner, beautify.scoped(binding['scope'], binding['base'])) in selected for binding in causal), 'EVERY_CAUSAL_BASE_REQUIRED')
    require(not relocations['identity_promotions'], 'IDENTITY_PROMOTION_UNSUPPORTED')
    return proof


def descendant_allowance(bindings, module, scope, proof):
    """All causal owners must be proved; identical pin strings never hide one."""
    owners = [binding for binding in bindings if binding['node'] is not None
              and binding['module'] == module and (scope == beautify.scoped(binding['scope'], binding['base'])
              or scope.startswith(beautify.scoped(binding['scope'], binding['base']) + '/'))]
    return bool(owners) and all(any(row['module'] == module and row['id'] == beautify.scoped(binding['scope'], binding['base'])
                                    and scope in row['scopes'] for row in proof) for binding in owners)


def masked_base(node, identity, scopes):
    clone = copy.deepcopy(node); unit = clone.find('Component/Engine/ModelUnit')
    require(unit is not None, 'ACTUAL_BASE_MISSING')
    flows = beautify.workflows(unit)
    for scope in scopes:
        relative = scope[len(identity):].lstrip('/')
        require(relative in flows, 'PROVED_SCOPE_MISSING')
        flow = flows[relative]
        # The structural proof owns Item bodies in these five containers.
        # WorkFlow/container headers and unknown children remain strict data;
        # masking them would turn an API proof into an execution-config waiver.
        for container in flow:
            if container.tag not in ('Nodes', 'Links', 'ServiceNodes', 'ServiceLinks', 'Annotations'): continue
            for child in list(container):
                if child.tag != 'Item': continue
                require(not set(child.tail or '') - set(' \t\r\n'), 'OPAQUE_WORKFLOW_ITEM_TAIL')
                container.remove(child)
    return clone


def verify_headers(before, after, proof):
    for row in proof:
        old = scoped_node(before, row['module'], row['id'])
        actual = scoped_node(after, row['module'], row['id'])
        require(old is not None and actual is not None, 'ACTUAL_SCOPED_BASE_MISSING_OR_AMBIGUOUS')
        require(beautify.normalized(masked_base(old, row['id'], row['scopes']))
                == beautify.normalized(masked_base(actual, row['id'], row['scopes'])), 'PUBLIC_API_OR_UNSELECTED_METADATA_CHANGED')


def prove_inverse_context(source, roots, scopes):
    """Derive every vendor ancestor affected by a pure, fully invertible prestage."""
    bindings = dependencies.vendor_bases(roots)
    causal = [binding for binding in bindings if binding['node'] is not None
              and any(module == binding['module'] and (scope == beautify.scoped(binding['scope'], binding['base'])
                      or scope.startswith(beautify.scoped(binding['scope'], binding['base']) + '/')) for module, scope in scopes)]
    if not causal: return []
    _, data, _ = beautify.load(source)
    extra = {name: beautify.parse_xml(payload) for name, payload in data.items() if name.lower().endswith('.xml')
             and not name.endswith('/Unit.xml')}
    index = dependencies.build(roots, extra)
    return [{'module': row['module'], 'id': row['base'], 'alias': closed_base_context(roots, row, bindings, index, extra)} for row in causal]
