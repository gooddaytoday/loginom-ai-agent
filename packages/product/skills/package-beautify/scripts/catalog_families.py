"""Pure source-bound proofs for coowned native local catalog families.

Only catalog_relocations with an explicit callers list opt in. No transformation,
identity promotion, pin mutation or effective XML materialization occurs here.
Socket views are detached copies for routing only. The caller owns placement,
aggregate pins, generated group identities and the complete XML inverse.
"""
from collections import defaultdict
import copy
import hashlib
import re

import beautify
import boundary
import dependencies
from closed_context import canonical_link, xml_whitespace

INNER = 'Component/Engine/ModelUnit/WorkFlow'
BASE_PORT = '77a933bc-f423-303c-b25f-1caebd2b687e'
BASE_ENGINES = {'TBGCalcData', 'TBGFilterDataEngine', 'TBGGroupDataEngine',
                'TBGModelGenericComponentEngine'}
DATA_ENGINES = BASE_ENGINES | {'TBGJoinDataEngine', 'TBGUnionDataEngine',
    'TBGReformColumnsEngine', 'TBGSortingEngine', 'TBGDuplicatesEngine', 'TBGCrossTabEngine'}
CONTEXT_FIELDS = {'variablename', 'variableguid', 'path', 'file', 'filename',
    'directory', 'scope', 'basemoduleguid', 'basemoduleid', 'baseglobalnodeid',
    'moduleguid', 'moduleid', 'unitname', 'publishedname', 'alwaysactivate', 'isderivedvendor'}
COLUMN_FIELDS = {'Name', 'DisplayName', 'DataType', 'DataKind', 'DefaultSize',
    'DefaultUsageType', 'UsageType', 'OriginType', 'InputColumnInfoName',
    'Description', 'Size', 'Precision', 'Scale', 'Nullable'}


def require(value, reason):
    if not value:
        raise ValueError('CATALOG_FAMILY_' + reason)


def payload(element):
    """Exact infoset including tails; never trim Unicode spaces."""
    return beautify.normalized(element), element.tail if element is not None else None


def digest(element):
    return hashlib.sha256(repr(payload(element)).encode('utf-8')).hexdigest()


def unique(parent, path):
    items = parent.findall(path)
    ids = [item.get('Guid') for item in items]
    require(all(ids) and len(ids) == len({value.casefold() for value in ids}), 'AMBIGUOUS_IDENTITY')
    return items


def identity(scope, guid):
    return beautify.scoped(scope, guid)


def direct_guid(scope, value):
    require(isinstance(value, str) and value, 'SCOPED_ID_REQUIRED')
    guid = value[len(scope) + 1:] if scope and value.startswith(scope + '/') else value
    require('/' not in guid and identity(scope, guid) == value, 'DIRECT_OWNER_REQUIRED')
    return guid


def formatting(element):
    require(xml_whitespace(element.text) and xml_whitespace(element.tail), 'UNKNOWN_XML_TEXT')


class Index:
    """Fresh native definitions including embedded catalog namespaces."""
    def __init__(self, roots):
        self.roots = roots
        self.units = {}
        self.nodes = {}
        self.owners = {}
        self.aliases = defaultdict(list)
        self.globals = defaultdict(set)
        self.declarations = []
        for module, root in roots.items():
            for unit, scope in dependencies.unit_scopes(root):
                self.units[module, scope] = unit
                wf = unit.find('WorkFlow')
                ordinary = unique(wf, 'Nodes/Item')
                service = unique(wf, 'ServiceNodes/Item')
                ids = [node.get('Guid') for node in ordinary + service]
                require(len(ids) == len({value.casefold() for value in ids}), 'AMBIGUOUS_IDENTITY')
                self.nodes[module, scope] = {node.get('Guid'): node for node in ordinary + service}
                for node in ordinary + service:
                    self.owners[node] = (module, scope)
                    global_id = node.get('GlobalNodeID')
                    if global_id:
                        self.globals[global_id.casefold()].add(node)
                    elif not scope and node in ordinary:
                        self.globals[node.get('Guid').casefold()].add(node)
                unique(wf, 'Links/Item'); unique(wf, 'ServiceLinks/Item')
                for item in unique(unit, 'Vendors/Item'):
                    vendors = item.findall('Vendor')
                    if len(vendors) != 1:
                        continue
                    vendor = vendors[0]
                    alias = vendor.get('DerivedComponentVendorGuid') or item.get('Guid')
                    base = self.nodes[module, scope].get(vendor.get('BaseNodeGuid'))
                    component = base.find('Component') if base is not None else vendor.find('ModelComponent')
                    record = {'module': module, 'scope': scope, 'item': item, 'vendor': vendor,
                              'alias': alias, 'node': base, 'component': component}
                    self.aliases[alias.casefold()].append(record)
                    self.declarations.append(record)
                for viewer in unit.findall('ModelViews/Nodes/Item'):
                    if viewer.get('GlobalNodeID'):
                        self.globals[viewer.get('GlobalNodeID').casefold()].add(viewer)
            for node in root.findall('Connections/Nodes/Item'):
                for value in {node.get('Guid'), node.get('GlobalNodeID')} - {None}:
                    self.globals[value.casefold()].add(node)

    def alias(self, value):
        records = self.aliases.get(value.casefold(), [])
        require(len(records) == 1 and records[0]['alias'] == value, 'AMBIGUOUS_ALIAS')
        record = records[0]
        require(not any(value.casefold() in {n.get(k, '').casefold() for k in ('Guid', 'GlobalNodeID')}
                        for nodes in self.nodes.values() for n in nodes.values()), 'ALIAS_NODE_COLLISION')
        return record

    def callers(self, alias):
        found = []
        for (module, scope), nodes in self.nodes.items():
            for node in nodes.values():
                component = node.find('Component')
                if component is not None and component.get('ReferencedVendorGuid', '').casefold() == alias.casefold():
                    require(component.get('ReferencedVendorGuid') == alias, 'AMBIGUOUS_ALIAS')
                    found.append((module, scope, node))
        return found


def declaration_context(record, *, family=False):
    require(record['item'].get('Visibility') == 'mvInternal', 'INTERNAL_NATIVE_DECLARATION_REQUIRED')
    declaration_api_context(record, family=family)


def declaration_api_context(record, *, family=False):
    """Native API binding shape; visibility/movement permission is separate."""
    item, vendor, base = record['item'], record['vendor'], record['node']
    require(set(item.attrib) <= {'Guid', 'Visibility'} and item.get('Guid')
            and item.get('Visibility') in (None, 'mvPrivate', 'mvInternal', 'mvProtected', 'mvPublic')
            and len(item) == 1 and record['component'] is not None, 'INTERNAL_NATIVE_DECLARATION_REQUIRED')
    require(set(vendor.attrib) <= {'BaseNodeGuid', 'BaseComponentVendorGuid',
            'DerivedComponentVendorGuid', 'OriginalComponentVendorGuid', 'Caption', 'Description'}
            and vendor.get('DerivedComponentVendorGuid') == record['alias'], 'UNKNOWN_DECLARATION_CONTEXT')
    if base is not None:
        require(base.getparent().tag == 'Nodes' and not len(vendor), 'ORDINARY_NATIVE_BASE_REQUIRED')
        require(all(vendor.get(key) == base.get('VendorGuid') for key in
                    ('BaseComponentVendorGuid', 'OriginalComponentVendorGuid') if key in vendor.attrib),
                'BASE_VENDOR_MISMATCH')
    else:
        require(not family and 'BaseNodeGuid' not in vendor.attrib and len(vendor) == 1
                and vendor[0].tag == 'ModelComponent'
                and vendor[0].get(beautify.XSI_TYPE) == 'IBGModelComponent', 'MISSING_NATIVE_BASE')
    formatting(item); formatting(vendor)


def guard_context(tree, allowed):
    """Same-Unit native data context; intentionally no module relocation waiver."""
    for element in tree.iter():
        if not isinstance(element.tag, str):
            continue
        tag = element.tag.lower()
        require(tag not in {'code', 'script', 'python', 'pythoncode', 'program',
                            'path', 'file', 'filename', 'directory'}, 'OPAQUE_RESOURCE_CONTEXT')
        require(not (tag == 'annotations' and len(element)), 'NOTES_CONTEXT')
        require(not (tag == 'elements' and len(element) and element.getparent().tag == 'Variables'), 'VARIABLE_CONTEXT')
        values = [element.text or '', element.tail or '', *element.attrib.values()]
        require(not any(re.search(r'(?<!\w)Var(?!\w)|(?<!\w)(?:Variables|PackageVariables|SystemVariables|SessionVariables|Module|Scope|Node|Execute|Eval)\s*\(', value, re.I)
                        for value in values), 'VARIABLE_OR_DYNAMIC_CONTEXT')
        require(not any(re.search(r'(?:[A-Za-z]:[\\/]|\\\\|https?://|\.\.[\\/])', value, re.I)
                        for value in values), 'RESOURCE_LITERAL_CONTEXT')
        for key in element.attrib:
            require(key.lower() not in CONTEXT_FIELDS, 'SCOPE_RESOURCE_VARIABLE_CONTEXT')
            if key in ('__baseGuid', '__baseName', '__derived', '__deleted', 'BaseNodeGuid',
                       'ReferencedVendorGuid', 'DerivedComponentVendorGuid', 'Activatable'):
                require((element, key) in allowed, 'UNPROVED_NATIVE_CONTEXT')
        if tag == 'engine':
            kind = element.get(beautify.XSI_TYPE)
            require(kind in DATA_ENGINES | {'TBGModelVariablesComponentEngine', 'TBGBrowseView'}, 'UNKNOWN_ENGINE_CONTEXT')
            if kind == 'TBGModelGenericComponentEngine':
                require(element.find('ModelUnit/WorkFlow') is not None, 'MATERIALIZED_GENERIC_REQUIRED')
            if kind == 'TBGBrowseView':
                require(set(element.attrib) == {beautify.XSI_TYPE}
                        and all(child.tag in ('ViewColumns', 'Filtering', 'Grouping', 'Sorting', 'Options')
                                for child in element), 'UNKNOWN_VIEW_CONTEXT')


def merge_view(base, override):
    """Merge validated schema records only, leaving both raw trees intact."""
    result = copy.deepcopy(base)
    for key, value in override.attrib.items():
        if key == '__derived':
            continue
        key = {'__baseGuid': 'Guid', '__baseName': 'Name'}.get(key, key)
        result.set(key, value.removesuffix('.DerivedSchemeType') if key == beautify.XSI_TYPE else value)
    if not xml_whitespace(override.text):
        result.text = override.text
    for child in override:
        key = child.get('Guid') or child.get('__baseGuid') or child.get('Name') or child.get('__baseName')
        matches = [item for item in result if item.tag == child.tag
                   and (key is None or (item.get('Guid') or item.get('Name')) == key)]
        require(len(matches) <= 1, 'AMBIGUOUS_SCHEMA_OVERRIDE')
        if matches:
            result.replace(matches[0], merge_view(matches[0], child))
        else:
            require(not child.get('__baseGuid') and not child.get('__baseName'), 'MISSING_SCHEMA_IDENTITY')
            result.append(copy.deepcopy(child))
    return result


def input_overrides(caller, base_component, allowed):
    component = caller.find('Component')
    require(component is not None and set(component.attrib) == {beautify.XSI_TYPE, 'ReferencedVendorGuid'}
            and component.get(beautify.XSI_TYPE) == 'TBGExecNodeComponent', 'NATIVE_EXEC_REQUIRED')
    allowed.add((component, 'ReferencedVendorGuid')); formatting(component)
    require(len(component) == 1 and component[0].tag == 'InternalComponent', 'UNKNOWN_EXEC_OVERRIDE')
    internal = component[0]
    require(dict(internal.attrib) == {beautify.XSI_TYPE: 'IBGModelComponent.DerivedSchemeType'}
            and len(internal) == 1 and internal[0].tag == 'InputSockets', 'UNKNOWN_EXEC_OVERRIDE')
    formatting(internal)
    sockets = internal[0]
    require(sockets.get('__derived') == 'true' and set(sockets.attrib) <= {'__derived', beautify.XSI_TYPE}
            and sockets.get(beautify.XSI_TYPE) in (None, 'TBGModelGenericInputSocketItems.DerivedSchemeType'), 'UNKNOWN_INPUT_OVERRIDE')
    formatting(sockets); allowed.add((sockets, '__derived'))
    seen = set()
    for item in sockets:
        guid = item.get('__baseGuid')
        require(item.tag == 'Item' and guid and guid not in seen and dict(item.attrib) == {
                    '__derived': 'true', '__baseGuid': guid} and len(item) == 1
                and item[0].tag == 'Socket', 'UNKNOWN_SOCKET_OVERRIDE')
        seen.add(guid); formatting(item)
        base_items = [s for s in base_component.findall('InputSockets/Item') if s.get('Guid') == guid]
        require(len(base_items) == 1, 'MISSING_BASE_SOCKET')
        base_socket = base_items[0].find('Socket')
        require(base_socket is not None and base_socket.get(beautify.XSI_TYPE) == 'TBGTuneDataSourceSocket'
                and base_socket.find('DataSource/ColumnDefs') is not None, 'TABLE_INPUT_OVERRIDE_REQUIRED')
        socket = item[0]
        require(dict(socket.attrib) == {beautify.XSI_TYPE: 'TBGTuneDataSourceSocket.DerivedSchemeType',
                                       '__derived': 'true'} and len(socket) == 1
                and socket[0].tag == 'DataSource', 'UNKNOWN_SOCKET_OVERRIDE')
        source = socket[0]
        require(source.get('__derived') == 'true' and set(source.attrib) <= {'__derived', 'SyncThroughColumns'}
                and source.get('SyncThroughColumns') in (None, 'false') and len(source) == 1
                and source[0].tag == 'ColumnDefs', 'UNKNOWN_SCHEMA_OVERRIDE')
        columns = source[0]
        require(dict(columns.attrib) == {'__derived': 'true'}, 'UNKNOWN_SCHEMA_OVERRIDE')
        for element in (socket, source, columns):
            formatting(element); allowed.add((element, '__derived'))
        allowed.update(((item, '__derived'), (item, '__baseGuid')))
        base_columns = base_socket.findall('DataSource/ColumnDefs/Item')
        names = [c.get('Name') for c in base_columns]
        require(all(names) and len(names) == len(set(names)), 'AMBIGUOUS_BASE_COLUMNS')
        seen_names = set()
        for column in columns:
            formatting(column)
            name = column.get('__baseName') or column.get('Name')
            require(column.tag == 'Item' and not len(column) and name and name not in seen_names, 'AMBIGUOUS_OVERRIDE_COLUMNS')
            seen_names.add(name)
            require(set(column.attrib) <= COLUMN_FIELDS | {'__derived', '__baseName'}, 'UNKNOWN_COLUMN_OVERRIDE')
            if column.get('__baseName'):
                require(column.get('__derived') == 'true' and 'Name' not in column.attrib
                        and column.get('__baseName') in names, 'MISSING_BASE_COLUMN')
                allowed.update(((column, '__derived'), (column, '__baseName')))
            else:
                require('__derived' not in column.attrib and 'DataType' in column.attrib
                        and source.get('SyncThroughColumns') == 'false', 'EXPLICIT_TABLE_SCHEMA_REQUIRED')
        require(len(columns), 'EMPTY_SCHEMA_OVERRIDE')
    return sockets


def socket_view(caller, base_component, base, allowed):
    overrides = input_overrides(caller, base_component, allowed)
    for direction in ('Input', 'Output'):
        ports = unique(caller, direction + 'Ports/Item')
        if base is not None:
            expected = [p.get('Guid') for p in unique(base, direction + 'Ports/Item')]
        else:
            # Embedded snapshots have sockets but no node API. Control-only
            # sockets stay in the view without inventing public node ports.
            expected = [p.get('Guid') for p in ports]
            available = [s.get('Guid') for s in unique(base_component, direction + 'Sockets/Item')]
            require(set(expected) <= set(available), 'EXEC_BASE_API_MISMATCH')
        require([p.get('Guid') for p in ports] == expected, 'EXEC_BASE_API_MISMATCH')
        require(all(set(p.attrib) <= {'Guid', 'Name', 'DisplayName'} and not len(p)
                    and xml_whitespace(p.text) and xml_whitespace(p.tail) for p in ports), 'UNKNOWN_EXEC_PORT')
    require(set(caller.attrib) <= {'Guid', 'GlobalNodeID', 'Name', 'DisplayName', 'VendorGuid',
            'OriginalVendorGuid', 'IsSealedVendor', 'Visibility', 'GenerateNodeTitle'}
            and all(child.tag in ('Component', 'InputPorts', 'OutputPorts', 'ServiceInputPorts',
                                 'ServiceOutputPorts', 'Position') for child in caller), 'UNKNOWN_EXEC_NODE_CONTEXT')
    view = copy.deepcopy(caller)
    component = view.find('Component'); component[:] = []; component.attrib.clear()
    for direction in ('Input', 'Output'):
        base_sockets = base_component.find(direction + 'Sockets')
        require(base_sockets is not None, 'BASE_SOCKET_API_REQUIRED')
        unique(base_component, direction + 'Sockets/Item')
        copied = merge_view(base_sockets, overrides) if direction == 'Input' else copy.deepcopy(base_sockets)
        component.append(copied)
    for direction in ('Input', 'Output'):
        require(all(beautify.port_info(view, p.get('Guid'), direction)['kind'] in ('T', 'V', 'Tree')
                    for p in view.findall(direction + 'Ports/Item')), 'UNKNOWN_EFFECTIVE_SOCKET_KIND')
    return view


def service_binding(index, record, module, scope, caller, allowed):
    return _service_binding(index, record, module, scope, caller, allowed)


def api_service_binding(index, record, module, scope, caller):
    """API-only native identity proof; never used by family movement proofs."""
    return _service_binding(index, record, module, scope, caller, set(), implicit_root_api=True)


def _service_binding(index, record, module, scope, caller, allowed, *, implicit_root_api=False):
    base = record['node']; wf = index.units[module, scope].find('WorkFlow')
    links = [link for link in wf.findall('ServiceLinks/Item')
             if (edge := beautify.endpoints(link)) and edge[2] == caller.get('Guid')]
    if base is None:
        require(not links, 'EMBEDDED_BINDING_UNSUPPORTED')
        return None
    require(len(links) == 1, 'MISSING_OR_CONFLICTING_BINDING')
    link = links[0]; edge = canonical_link(link, service=True)
    require(edge[1] == boundary.GUID_SVC_DEPENDENT_OUT and edge[3] == BASE_PORT, 'STANDARD_BINDING_PORTS_REQUIRED')
    require([(p.get('Guid'), p.get('Name')) for p in base.findall('ServiceOutputPorts/Item')
             if p.get('Guid') == edge[1]] == [(edge[1], 'DependentNodeOutputPort')]
            and [(p.get('Guid'), p.get('Name')) for p in caller.findall('ServiceInputPorts/Item')
                 if p.get('Guid') == edge[3]] == [(edge[3], 'BaseNode')], 'STANDARD_BINDING_PORTS_REQUIRED')
    require(record['module'] == module, 'FOREIGN_MODULE_BINDING')
    nodes = index.nodes[module, scope]
    homonyms = [n for k, n in nodes.items() if k.casefold() == edge[0].casefold()]
    if edge[0] == base.get('Guid') and homonyms == [base]:
        encoding = 'local'
    elif edge[0] == (base.get('GlobalNodeID') or (base.get('Guid') if implicit_root_api and not record['scope'] else None)) and index.globals[edge[0].casefold()] == {base}:
        require(not homonyms or homonyms == [base], 'GLOBAL_SCOPE_SHADOW')
        encoding = 'global'
    else:
        require(edge[0] == base.get('Guid') and not base.get('GlobalNodeID') and record['scope']
                and not homonyms and record['scope'].split('/')[0] == scope.split('/')[0],
                'UNRESOLVED_OR_SHADOWED_BINDING')
        encoding = 'scoped'
    allowed.update(((link, 'Activatable'), (link.find('SourcePort'), 'NodeGuid'), (link.find('TargetPort'), 'NodeGuid')))
    return {'module': module, 'scope': scope, 'link': link, 'id': link.get('Guid'),
            'encoding': encoding, 'edge': edge, 'source_module': record['module'],
            'source_scope': record['scope'], 'base': base.get('Guid'), 'alias': record['alias']}


def add_declaration_fields(record, allowed):
    allowed.add((record['item'], 'Guid'))
    allowed.update((record['vendor'], key) for key in ('BaseNodeGuid', 'DerivedComponentVendorGuid') if record['vendor'].get(key))


def nested_dependencies(index, module, node, allowed, views):
    result = []; dispatches = set(); inside = set(node.iter())
    for record in index.declarations:
        if record['item'] in inside:
            require(index.alias(record['alias']) is record, 'AMBIGUOUS_NESTED_ALIAS')
            declaration_context(record); add_declaration_fields(record, allowed)
            dispatches.add(record['alias'])
    for current, (owner_module, scope) in index.owners.items():
        if current not in inside or current is node:
            continue
        component = current.find('Component')
        alias = component.get('ReferencedVendorGuid') if component is not None else None
        if not alias:
            require(component is not None and component.get(beautify.XSI_TYPE) != 'TBGExecNodeComponent', 'UNRESOLVED_NESTED_EXEC')
            continue
        record = index.alias(alias); declaration_context(record)
        require(owner_module == module == record['module'], 'FOREIGN_NESTED_DEPENDENCY')
        add_declaration_fields(record, allowed)
        views[module, scope, current.get('Guid')] = socket_view(current, record['component'], record['node'], allowed)
        binding = service_binding(index, record, module, scope, current, allowed)
        dispatches.add(alias)
        result.append({'module': module, 'scope': scope, 'caller': current,
            'caller_id': current.get('Guid'), 'alias': alias, 'record': record, 'binding': binding,
            'coowned': record['item'] in inside})
    # Unused own catalogs remain declarations, not opaque-observer exemptions.
    for alias in dispatches:
        record = index.alias(alias)
        if record['item'] in inside:
            require(all(n in inside for _, _, n in index.callers(alias)), 'FOREIGN_NESTED_ALIAS_CALLER')
    return result


def view_context(index, module, scope, destinations, selected, allowed, *, retained=False):
    """Coowned direct observers with exact native producer and port evidence."""
    unit = index.units[module, scope]; container = unit.find('ModelViews')
    if container is None:
        return []
    require([child.tag for child in container] == ['Nodes', 'Links'], 'UNKNOWN_VIEW_CONTAINER')
    viewers = unique(container, 'Nodes/Item'); links = unique(container, 'Links/Item')
    nodes = index.nodes[module, scope]; result = []
    require(not {v.get('Guid').casefold() for v in viewers} & {k.casefold() for k in nodes}, 'VIEW_NODE_COLLISION')
    for viewer in viewers:
        incoming = [link for link in links if (edge := beautify.endpoints(link)) and edge[2] == viewer.get('Guid')]
        if not any(beautify.endpoints(link)[0] in selected for link in incoming):
            require(not retained, 'UNBOUND_RETAINED_VIEW')
            continue
        target_paths = set()
        for link in incoming:
            edge = canonical_link(link)
            producer = nodes.get(edge[0])
            require(producer is not None and len([p for p in producer.findall('OutputPorts/Item') if p.get('Guid') == edge[1]]) == 1
                    and len([p for p in viewer.findall('InputPorts/Item') if p.get('Guid') == edge[3]]) == 1,
                    'UNRESOLVED_VIEW_PRODUCER_PORT')
            require(edge[0] in destinations, 'VIEW_PRODUCER_DESTINATION_REQUIRED')
            target_paths.add(tuple(destinations[edge[0]]))
            allowed.update(((link.find('SourcePort'), 'NodeGuid'), (link.find('TargetPort'), 'NodeGuid')))
        require(len(target_paths) == 1 and (retained or next(iter(target_paths))), 'SPLIT_VIEW_PRODUCERS')
        guard_context(viewer, allowed)
        allowed.update((viewer, key) for key in ('Guid', 'GlobalNodeID') if viewer.get(key))
        result.append({'module': module, 'scope': scope, 'node': viewer, 'links': incoming,
                       'destination_path': next(iter(target_paths)), 'retained': retained})
    require(all(beautify.endpoints(link) is not None for link in links), 'OPAQUE_VIEW_LINK')
    return result


def native_routes(index, protected, allowed):
    """Whitelist concrete native fields, never arbitrary UUID-bearing fields."""
    for (module, scope), nodes in index.nodes.items():
        wf = index.units[module, scope].find('WorkFlow')
        if not dependencies.native_workflow_owner(wf):continue
        for node in nodes.values():
            allowed.update((node, key) for key in ('Guid', 'GlobalNodeID') if node.get(key))
        for link in wf.findall('Links/Item'):
            edge = beautify.endpoints(link)
            if edge is None or not all(isinstance(v, str) and v for v in edge):
                continue
            if not ({edge[0].casefold(), edge[2].casefold()} & protected):
                continue
            edge = canonical_link(link)
            require(beautify.valid_endpoints(nodes, edge, 'Links'), 'UNRESOLVED_DATA_ROUTE')
            source_node = nodes[edge[0]]
            require(not (source_node.get('Guid') == boundary.GUID_VARS_NODE
                         and edge[2].casefold() in protected), 'PARENT_VARIABLE_ROUTE')
            allowed.update(((link.find('SourcePort'), 'NodeGuid'), (link.find('TargetPort'), 'NodeGuid')))
        container = index.units[module, scope].find('ModelViews')
        if container is not None:
            touched = any(v.get(key, '').casefold() in protected
                          for v in container.findall('Nodes/Item') for key in ('Guid', 'GlobalNodeID'))
            touched = touched or any((edge := beautify.endpoints(link)) and
                                    (edge[0].casefold() in protected or edge[2].casefold() in protected)
                                    for link in container.findall('Links/Item'))
            if touched:
                view_context(index, module, scope, {key: () for key in nodes}, set(nodes), allowed, retained=True)
    for record in index.declarations:
        base = record['node']
        if base is not None and base.get('Guid').casefold() in protected:
            add_declaration_fields(record, allowed)
    # External users of retained aliases stay unchanged but need native proof.
    for records in index.aliases.values():
        if len(records) != 1 or records[0]['alias'].casefold() not in protected:
            continue
        record = records[0]; add_declaration_fields(record, allowed)
        for module, scope, caller in index.callers(record['alias']):
            socket_view(caller, record['component'], record['node'], allowed)
            service_binding(index, record, module, scope, caller, allowed)


def documents(data, roots):
    for name, content in data.items():
        if name.lower().endswith('.xml'):
            module = name[:-len('/Unit.xml')] if name.endswith('/Unit.xml') else None
            yield roots[module] if module in roots else beautify.parse_xml(content)


def scan_observers(data, roots, protected, allowed):
    if not protected:
        return
    matcher = re.compile(r'(?<![\w-])(?:' + '|'.join(re.escape(value) for value in
                         sorted(protected, key=lambda value: (-len(value), value))) + r')(?![\w-])', re.I)
    for root in documents(data, roots):
        tree_nodes = list(root.iter())
        preceding = root.getprevious()
        while preceding is not None:
            tree_nodes.extend(preceding.iter()); preceding = preceding.getprevious()
        following = root.getnext()
        while following is not None:
            tree_nodes.extend(following.iter()); following = following.getnext()
        for element in tree_nodes:
            require(not matcher.search(element.text or '') and not matcher.search(element.tail or ''), 'UNKNOWN_IDENTITY_OBSERVER')
            for key, value in element.attrib.items():
                require(not matcher.search(value) or (element, key) in allowed, 'UNKNOWN_IDENTITY_OBSERVER')


def family_context(index, module, scope, declaration, base_guid, expected_callers, allowed, views):
    unit = index.units.get((module, scope))
    require(unit is not None and not scope.startswith('$catalog:'), 'LIVE_OWNER_REQUIRED')
    nodes = index.nodes[module, scope]; node = nodes.get(base_guid)
    require(node is not None and node.getparent().tag == 'Nodes', 'DIRECT_BASE_REQUIRED')
    records = [r for r in index.declarations if r['module'] == module and r['scope'] == scope
               and r['item'].get('Guid') == declaration]
    require(len(records) == 1 and records[0]['node'] is node, 'DECLARATION_BASE_MISMATCH')
    record = records[0]; declaration_context(record, family=True)
    require(index.alias(record['alias']) is record, 'AMBIGUOUS_ALIAS')
    require(len([r for r in index.declarations if r['node'] is node]) == 1, 'SHARED_BASE_DECLARATION')
    component = node.find('Component'); engine = node.find('Component/Engine')
    require(component is not None and not component.get('ReferencedVendorGuid') and engine is not None
            and engine.get(beautify.XSI_TYPE) in BASE_ENGINES and not beautify.raw_inherited_context(node),
            'SUPPORTED_NATIVE_BASE_REQUIRED')
    if engine.get(beautify.XSI_TYPE) == 'TBGModelGenericComponentEngine':
        require(node.get('VendorGuid') == boundary.VENDOR_SUBMODEL and node.find(INNER) is not None, 'MATERIALIZED_GENERIC_REQUIRED')
    else:
        require(node.find('.//ModelUnit') is None, 'LEAF_DATA_BASE_REQUIRED')
    if node.get('GlobalNodeID'):
        require(index.globals[node.get('GlobalNodeID').casefold()] == {node}, 'AMBIGUOUS_GLOBAL_IDENTITY')
    actual = index.callers(record['alias'])
    require(all(m == module and s == scope and n.getparent().tag == 'Nodes' for m, s, n in actual), 'FOREIGN_OR_NONDIRECT_CALLER')
    require(sorted(n.get('Guid') for _, _, n in actual) == sorted(expected_callers), 'CALLER_SET_MISMATCH')
    moving = [node, *(n for _, _, n in actual)]
    for item in (element for root in moving for element in root.iter()):
        global_id = item.get('GlobalNodeID')
        if global_id:
            require(index.globals[global_id.casefold()] == {item}, 'AMBIGUOUS_GLOBAL_IDENTITY')
    for item in moving:
        if not scope and not item.get('GlobalNodeID'):
            require(index.globals[item.get('Guid').casefold()] == {item}, 'AMBIGUOUS_ROOT_IDENTITY')
    add_declaration_fields(record, allowed)
    bindings = []
    for _, _, caller in actual:
        views[module, scope, caller.get('Guid')] = socket_view(caller, component, node, allowed)
        bindings.append(service_binding(index, record, module, scope, caller, allowed))
    retained = nested_dependencies(index, module, node, allowed, views)
    proved = {d['binding']['link'] for d in retained if d['binding'] is not None}
    require(all(link in proved for link in node.findall('.//ServiceLinks/Item')), 'UNKNOWN_NESTED_CONTROL')
    retained_views = []
    for (m, s), nested_unit in index.units.items():
        if m == module and nested_unit in set(node.iter()):
            nested_nodes = index.nodes[m, s]
            retained_views.extend(view_context(index, m, s, {key: () for key in nested_nodes},
                                               set(nested_nodes), allowed, retained=True))
    guard_context(node, allowed)
    for _, _, caller in actual:
        guard_context(caller, allowed)
    return {'module': module, 'scope': scope, 'base': identity(scope, base_guid), 'guid': base_guid,
            'declaration': declaration, 'alias': record['alias'], 'node': node, 'item': record['item'],
            'caller_nodes': tuple(n for _, _, n in actual),
            'caller_ids': tuple(identity(scope, n.get('Guid')) for _, _, n in actual),
            'bindings': bindings, 'retained_dependencies': retained, 'retained_views': retained_views,
            'contained_catalogs': [r for r in index.declarations if r['item'] in set(node.iter())], 'views': []}


def family_identities(families):
    protected = set()
    for family in families:
        objects = [family['node'], *family['caller_nodes'], family['item']]
        objects += [v['node'] for v in family['views']]
        for dep in family['retained_dependencies']:
            protected.add(dep['alias'].casefold()); objects.append(dep['record']['item'])
            if dep['record']['node'] is not None:
                objects.append(dep['record']['node'])
        for obj in objects:
            for element in obj.iter():
                parent = element.getparent()
                if parent is not None and parent.tag in ('Nodes', 'ServiceNodes', 'Vendors'):
                    protected.update(element.get(key).casefold() for key in ('Guid', 'GlobalNodeID')
                                     if element.get(key) and element.get(key) not in beautify.SERVICE_IDS)
                if element.tag == 'Vendor' and element.get('DerivedComponentVendorGuid'):
                    protected.add(element.get('DerivedComponentVendorGuid').casefold())
    return protected


def cuts(index, family):
    selected = {family['guid']} | {n.get('Guid') for n in family['caller_nodes']}
    result = {'incoming': [], 'outgoing': []}
    for link in index.units[family['module'], family['scope']].findall('WorkFlow/Links/Item'):
        edge = beautify.endpoints(link)
        if edge and ((edge[0] in selected) != (edge[2] in selected)):
            result['outgoing' if edge[0] in selected else 'incoming'].append({'id': link.get('Guid'), 'edge': list(edge)})
    return result


def binding_report(binding):
    if binding is None:
        return None
    return {key: value for key, value in binding.items() if key != 'link'} | {'sha256': digest(binding['link'])}


def dependency_report(dep):
    record = dep['record']
    return {'module': dep['module'], 'scope': dep['scope'], 'caller': dep['caller_id'], 'alias': dep['alias'],
            'declaration_module': record['module'], 'declaration_scope': record['scope'],
            'declaration': record['item'].get('Guid'), 'base': record['node'].get('Guid') if record['node'] is not None else None,
            'coowned': dep['coowned'], 'source_anchor': record['scope'].split('/')[0],
            'declaration_sha256': digest(record['item']), 'component_sha256': digest(record['component']),
            'caller_sha256': digest(dep['caller']), 'binding': binding_report(dep['binding'])}


def report_family(index, family):
    return {key: family[key] for key in ('module', 'scope', 'base', 'guid', 'declaration', 'alias')} | {
        'callers': list(family['caller_ids']), 'destination_path': list(family.get('destination_path', ())),
        'base_sha256': digest(family['node']), 'declaration_sha256': digest(family['item']),
        'bindings': [binding_report(b) for b in family['bindings']],
        'retained_dependencies': [dependency_report(d) for d in family['retained_dependencies']],
        'contained_catalogs': [{'scope': r['scope'], 'declaration': r['item'].get('Guid'), 'alias': r['alias'],
                                'sha256': digest(r['item'])} for r in family['contained_catalogs']],
        'retained_views': [{'scope': v['scope'], 'id': v['node'].get('Guid'), 'sha256': digest(v['node']),
                            'links': [{'id': link.get('Guid'), 'sha256': digest(link)} for link in v['links']]}
                           for v in family['retained_views']],
        'views': [{'id': v['node'].get('Guid'), 'sha256': digest(v['node']),
                   'links': [{'id': link.get('Guid'), 'sha256': digest(link)} for link in v['links']]}
                  for v in family['views']], 'cuts': cuts(index, family)}


def rows(plan):
    entries = plan.get('catalog_relocations', [])
    require(isinstance(entries, list), 'CATALOG_ROWS_REQUIRED')
    selected = []
    for row in entries:
        require(isinstance(row, dict), 'CATALOG_ROW_REQUIRED')
        if 'callers' not in row:
            continue
        keys = {'module', 'scope', 'declaration', 'base', 'group', 'callers'}
        require(set(row) == keys and all(isinstance(row[k], str) for k in keys - {'callers'})
                and row['module'] and row['declaration'] and row['group']
                and isinstance(row['callers'], list) and all(isinstance(c, str) for c in row['callers']), 'EXPLICIT_FAMILY_ROW_REQUIRED')
        guid = direct_guid(row['scope'], row['base'])
        callers = [direct_guid(row['scope'], c) for c in row['callers']]
        require(len(callers) == len(set(c.casefold() for c in callers)) and guid not in callers, 'DUPLICATE_CALLER')
        require(not any(r['module'] == row['module'] and r['base'] == row['base'] for r in selected), 'DUPLICATE_FAMILY')
        selected.append(row)
    return selected


def identity_fields(allowed, protected):
    fields = {'Guid', 'GlobalNodeID', 'NodeGuid', 'BaseNodeGuid', 'DerivedComponentVendorGuid', 'ReferencedVendorGuid'}
    return {(element, key) for element, key in allowed
            if key in ('__baseGuid', '__baseName') or
            key in fields and element.get(key, '').casefold() in protected}


def prove(source, plan, roots, edits):
    """Return fresh XML evidence and detached routing-only socket views.

    edits uses existing (module, scope, workflow, destinations, groups, homes)
    tuples. destination_path is the compiled group ID path, NOT XML GUIDs.
    Legacy catalog rows lacking callers are intentionally ignored.
    """
    selected = rows(plan)
    result = {'families': [], 'socket_views': {}, 'allowed_identity_fields': set(),
              'report': {'families': [], 'native_execution_verified': False}}
    if not selected:
        return result
    require(plan.get('source_sha256') == beautify.file_hash(source), 'STALE_SOURCE')
    _, data, originals = beautify.load(source)
    require(set(roots) == set(originals) and all(payload(roots[m]) == payload(originals[m])
            and beautify.document_envelope(roots[m]) == beautify.document_envelope(originals[m]) for m in roots), 'SOURCE_ROOTS_REQUIRED')
    index = Index(roots); allowed = result['allowed_identity_fields']; views = result['socket_views']
    edited = {}
    for module, scope, wf, destinations, groups, _ in edits:
        require((module, scope) not in edited, 'DUPLICATE_EDIT_SCOPE')
        require((module, scope) in index.units and index.units[module, scope].find('WorkFlow') is wf, 'FRESH_EDIT_WORKFLOW_REQUIRED')
        edited[module, scope] = (destinations, groups)
    for row in selected:
        key = row['module'], row['scope']
        require(key in edited, 'SELECTED_EDIT_REQUIRED')
        guid = direct_guid(row['scope'], row['base'])
        callers = [direct_guid(row['scope'], c) for c in row['callers']]
        destinations, groups = edited[key]; path = tuple(destinations.get(guid, ()))
        require(path and path in groups and path[-1] == row['group']
                and all(tuple(destinations.get(c, ())) == path for c in callers), 'COOWNED_DESTINATION_REQUIRED')
        family = family_context(index, *key, row['declaration'], guid, callers, allowed, views)
        family['destination_path'] = path
        family['views'] = view_context(index, *key, destinations, {guid, *callers}, allowed)
        result['families'].append(family)
    protected = family_identities(result['families'])
    native_routes(index, protected, allowed); scan_observers(data, roots, protected, allowed)
    result['allowed_identity_fields'] = identity_fields(allowed, protected)
    result['report']['families'] = [report_family(index, f) for f in result['families']]
    return result


def revalidate(source, plan, roots, locations, *, scope_locations=None):
    """Resolve actual context independently; never trust a saved receipt.

    locations maps (module, ORIGINAL scope, base Guid) -> ACTUAL family owner.
    Optional scope_locations maps (module, ORIGINAL scope) -> ACTUAL scope for
    retained dependencies. Both come from main's fresh compiled/actual mapping,
    never persisted reports or user bypass fields. Main independently enforces
    planned placement and the whole XML inverse. All mappings stay same-Unit.
    """
    selected = rows(plan)
    require(plan.get('source_sha256') == beautify.file_hash(source), 'STALE_SOURCE')
    _, data, originals = beautify.load(source)
    expected_keys = {(r['module'], r['scope'], direct_guid(r['scope'], r['base'])) for r in selected}
    require(set(locations) == expected_keys and all(isinstance(s, str) for s in locations.values()), 'ACTUAL_LOCATIONS_REQUIRED')
    require(set(roots) == set(originals), 'ACTUAL_MODULE_SET_CHANGED')
    scope_locations = scope_locations or {}; before = Index(originals); after = Index(roots)
    require(all(isinstance(key, tuple) and len(key) == 2 and key in before.units
                and isinstance(target, str) and (key[0], target) in after.units
                and (not key[1] or key[1].split('/')[0] == target.split('/')[0])
                for key, target in scope_locations.items()), 'UNKNOWN_DEPENDENCY_SCOPE_MOVE')
    allowed = set(); virtual = {}; actual_families = []; mappings = dict(scope_locations)
    for row in selected:
        guid = direct_guid(row['scope'], row['base']); target = locations[row['module'], row['scope'], guid]
        mappings[row['module'], row['base']] = identity(target, guid)
    def mapped(module, scope):
        candidates = [(old, new) for (m, old), new in mappings.items() if m == module
                      and (scope == old or scope.startswith(old + '/'))]
        if not candidates:
            return scope
        old, new = max(candidates, key=lambda pair: len(pair[0]))
        require(isinstance(new, str) and not new.startswith('$catalog:'), 'UNKNOWN_DEPENDENCY_SCOPE_MOVE')
        return new + scope[len(old):]
    for row in selected:
        module, scope = row['module'], row['scope']; guid = direct_guid(scope, row['base'])
        callers = [direct_guid(scope, c) for c in row['callers']]; target = locations[module, scope, guid]
        require(not scope or target == scope or target.startswith(scope + '/'), 'SAME_UNIT_DESTINATION_REQUIRED')
        old = family_context(before, module, scope, row['declaration'], guid, callers, set(), {})
        new = family_context(after, module, target, row['declaration'], guid, callers, allowed, virtual)
        require(payload(old['item']) == payload(new['item']) and payload(old['node']) == payload(new['node'])
                and [payload(n) for n in old['caller_nodes']] == [payload(n) for n in new['caller_nodes']], 'ACTUAL_FAMILY_PAYLOAD_CHANGED')
        require([payload(b['link']) for b in old['bindings']] == [payload(b['link']) for b in new['bindings']]
                and [b['encoding'] for b in old['bindings']] == [b['encoding'] for b in new['bindings']], 'ACTUAL_BINDING_CHANGED')
        require(len(old['retained_dependencies']) == len(new['retained_dependencies']), 'ACTUAL_DEPENDENCY_SET_CHANGED')
        for previous, current in zip(old['retained_dependencies'], new['retained_dependencies']):
            a, b = previous['record'], current['record']
            require(a['module'] == b['module'] == module and mapped(module, a['scope']) == b['scope']
                    and mapped(module, previous['scope']) == current['scope']
                    and a['alias'] == b['alias'] and payload(a['item']) == payload(b['item'])
                    and payload(a['component']) == payload(b['component'])
                    and payload(previous['caller']) == payload(current['caller'])
                    and payload(previous['binding']['link'] if previous['binding'] else None)
                        == payload(current['binding']['link'] if current['binding'] else None), 'ACTUAL_RETAINED_DEPENDENCY_CHANGED')
        paths = {key: ('actual',) for key in after.nodes[module, target]}
        new['views'] = view_context(after, module, target, paths, {guid, *callers}, allowed)
        original_paths = {key: ('actual',) for key in before.nodes[module, scope]}
        old_views = view_context(before, module, scope, original_paths, {guid, *callers}, set())
        require([(payload(v['node']), [payload(link) for link in v['links']]) for v in old_views]
                == [(payload(v['node']), [payload(link) for link in v['links']]) for v in new['views']], 'ACTUAL_OBSERVER_CHANGED')
        actual_families.append(new)
    protected = family_identities(actual_families)
    native_routes(after, protected, allowed); scan_observers(data, roots, protected, allowed)
    return {'families': actual_families, 'socket_views': virtual, 'allowed_identity_fields': identity_fields(allowed, protected),
            'report': {'families': [report_family(after, f) for f in actual_families], 'native_execution_verified': False}}
