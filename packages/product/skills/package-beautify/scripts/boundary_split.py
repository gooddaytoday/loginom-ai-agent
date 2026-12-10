"""Source-bound replacement of private native boundaries by narrow slices.

Original boundary mappings belong to exactly one slice. New inter-slice seams
forward the complete emitted T table; original receiving mappings stay intact.
"""
import copy
from dataclasses import dataclass
import hashlib
import re

import archive
import beautify
import boundary
import dependencies
import layered_layout
import transport


TAGS = ('Nodes', 'Links', 'ServiceNodes', 'ServiceLinks', 'Annotations')
ENGINES = {'TBGCalcData', 'TBGFilterDataEngine', 'TBGGroupDataEngine', 'TBGSortingEngine',
           'TBGDuplicatesEngine', 'TBGCrossTabEngine', 'TBGJoinDataEngine',
           'TBGImportTextFile', 'TBGImportExcelFileEngine'}


def require(value, reason):
    if not value:
        raise ValueError('SPLIT_' + reason)


def part_guid(source_sha256, module, identity, part):
    return boundary.new_guid(source_sha256, module, identity, 'boundary-part', part)


def normalized(node):
    clone = copy.deepcopy(node)
    for pos in clone.findall('.//Position'):
        require(set(pos.attrib) <= {'Left', 'Top', 'Width', 'Height'} and not len(pos) and pos.text is None, 'POSITION_CONTEXT')
        pos.attrib.pop('Left', None); pos.attrib.pop('Top', None)
        if not pos.attrib:
            pos.getparent().remove(pos)
    return beautify.normalized(clone)


def replace_children(target, source):
    require(target is not None and source is not None, 'NATIVE_CONTAINER_MISSING')
    target[:] = [copy.deepcopy(item) for item in source]


def private(node, index, module, identity):
    component = node.find('Component')
    require(not beautify.raw_inherited_context(node) and node.get('Visibility') in (None, 'mvPrivate')
            and node.get('AccessModifier') in (None, 'amPrivate', 'private') and not node.get('PublishedName')
            and component is not None and not component.get('ReferencedVendorGuid')
            and not dependencies.archive_exclusions(index, module, identity), 'PUBLIC_REUSED_OR_OBSERVED_CONTEXT')


def align_shell_formatting(expected, actual, preserved):
    """Adapt only the expected scaffold's XML indentation, never source payloads.

    Copied nodes, routes, notes, ports and sockets already match exactly. Their
    text (including whitespace-only leaves) must not be interpreted as format.
    A structural mismatch remains for the strict shell comparison to reject.
    """
    if expected in preserved or expected.tag != actual.tag:
        return
    for key in ('text', 'tail'):
        if all(re.fullmatch(r'[ \t\r\n]*', value or '') is not None
               for value in (getattr(expected, key), getattr(actual, key))):
            setattr(expected, key, getattr(actual, key))
    if len(expected) == len(actual):
        for template, original in zip(expected, actual):
            align_shell_formatting(template, original, preserved)


def native(node):
    """Compare the native shell skeleton, substituting its ORIGINAL sockets.

    A fixed/mapped boundary is retained, never rebuilt as an identity mapping.
    Unknown engine, execution, service, or view payload must still fail closed.
    """
    require(node.get('VendorGuid') == boundary.VENDOR_SUBMODEL, 'NATIVE_BOUNDARY_REQUIRED')
    inner = node.find('Component/Engine/ModelUnit/WorkFlow')
    require(inner is not None and not inner.findall('ServiceLinks/Item'), 'CONTROL_CONTEXT')
    for tag in ('Nodes', 'Links', 'Annotations'):
        container = inner.find(tag)
        require(container is not None and all(not isinstance(item.tag, str) or item.tag == 'Item' for item in container), 'UNKNOWN_WORKFLOW_CONTENT')
        identities = [item.get('Guid') for item in container.findall('Item')]
        require(all(identities) and len(set(identities)) == len(identities), 'AMBIGUOUS_INNER_IDENTITIES')
    services = {item.get('Guid'): item for item in inner.findall('ServiceNodes/Item')}
    require(set(services) == {boundary.GUID_INPUT_NODE, boundary.GUID_OUTPUT_NODE, boundary.GUID_VARS_NODE}
            and len(inner.findall('ServiceNodes/Item')) == 3, 'SERVICE_CONTEXT')
    ports = {}
    for direction in ('Input', 'Output'):
        items = node.findall(direction + 'Ports/Item')
        ids = [item.get('Guid') for item in items]
        require(all(ids) and len(set(ids)) == len(ids), 'AMBIGUOUS_PORTS')
        ports[direction] = []
        for port in items:
            receiver = node if direction == 'Input' else services[boundary.GUID_OUTPUT_NODE]
            socket = beautify.find_guid(receiver.find('Component'), 'InputSockets', port.get('Guid'))
            require(socket is not None and socket.get('SocketDefVendorGuid') == boundary.SOCKET_DEF['T', 'in']
                    and socket.find('Socket/DataSource/ColumnDefs') is not None
                    and socket.find('Socket').get(beautify.XSI_TYPE) == 'TBGTuneDataSourceSocket', 'NON_TABLE_BOUNDARY')
            # Validate supported column metadata without normalizing the copy.
            boundary.project_table_columns(socket.findall('Socket/DataSource/ColumnDefs/Item'))
            ports[direction].append((port.get('Guid'), port.get('DisplayName'), 'T', []))
    parts = [beautify.etree.Element(tag) for tag in TAGS]
    for tag in ('Nodes', 'Links', 'Annotations'):
        replace_children(parts[TAGS.index(tag)], inner.find(tag))
    parts[2].extend([boundary.build_input_node(ports['Input'], 'native'),
                     boundary.build_output_node(ports['Output'], 'native'), boundary.build_variables_node('native')])
    expected = boundary.build_submodel_item(node.get('Guid'), node.get('GlobalNodeID'), node.get('DisplayName'),
                                           ports['Input'], ports['Output'], *parts)
    for key in ('Visibility', 'AccessModifier'):
        if key in node.attrib:
            expected.set(key, node.get(key))
    if 'GenerateNodeTitle' not in node.attrib:
        expected.attrib.pop('GenerateNodeTitle')
    for path in ('InputPorts', 'OutputPorts', 'Component/InputSockets', 'Component/OutputSockets'):
        replace_children(expected.find(path), node.find(path))
    expected_services = {item.get('Guid'): item for item in expected.findall('Component/Engine/ModelUnit/WorkFlow/ServiceNodes/Item')}
    # Native files may serialize these three known services in another order.
    expected_inner = expected.find('Component/Engine/ModelUnit/WorkFlow')
    expected_inner.find('ServiceNodes')[:] = [expected_services[identity] for identity in services]
    preserved = set()
    for tag in ('Nodes', 'Links', 'Annotations'):
        preserved.update(expected_inner.find(tag))
    for path in ('InputPorts', 'OutputPorts', 'Component/InputSockets', 'Component/OutputSockets'):
        preserved.update(expected.find(path))
    for identity, actual in services.items():
        template = expected_services[identity]
        boundary.adapt_native_service_template(template, actual)
        if actual.get('GlobalNodeID') is None:
            template.attrib.pop('GlobalNodeID', None)
        else:
            template.set('GlobalNodeID', actual.get('GlobalNodeID'))
        if identity != boundary.GUID_VARS_NODE:
            for path in ('InputPorts', 'OutputPorts', 'Component/InputSockets', 'Component/OutputSockets'):
                actual_container = actual.find(path)
                if actual_container is not None:
                    replace_children(template.find(path), actual_container)
                    preserved.update(template.find(path))
        else:
            # Both native declarations exist: empty SyncIn or the exact builder
            # declaration. Missing containers and unknown content still differ.
            actual_container = actual.find('ServiceInputPorts')
            if (actual_container is not None and not actual_container.attrib and not len(actual_container)
                    and re.fullmatch(r'[ \t\r\n]*', actual_container.text or '') is not None):
                template.find('ServiceInputPorts')[:] = []
    align_shell_formatting(expected, node, preserved)
    require(normalized(expected) == normalized(node), 'EXECUTION_OR_UNKNOWN_SHELL_CONTEXT')
    # Redundant declarations must match the retained API, not conceal extra ports.
    require([item.get('Guid') for item in services[boundary.GUID_INPUT_NODE].findall('OutputPorts/Item')]
            == [row[0] for row in ports['Input']], 'BOUNDARY_API_MISMATCH')
    require([item.get('Guid') for item in services[boundary.GUID_OUTPUT_NODE].findall('InputPorts/Item')]
            == [row[0] for row in ports['Output']], 'BOUNDARY_API_MISMATCH')
    for owner, path, ids in [(node, 'Component/InputSockets', [p[0] for p in ports['Input']]),
                              (node, 'Component/OutputSockets', [p[0] for p in ports['Output']]),
                              (services[boundary.GUID_INPUT_NODE], 'Component/OutputSockets', [p[0] for p in ports['Input']]),
                              (services[boundary.GUID_OUTPUT_NODE], 'Component/InputSockets', [p[0] for p in ports['Output']])]:
        require([item.get('Guid') for item in owner.findall(path + '/Item')] == ids, 'BOUNDARY_SOCKET_MISMATCH')
    return inner, ports


def guard_tree(node, index, module, identity):
    private(node, index, module, identity)
    inner = node.find('Component/Engine/ModelUnit/WorkFlow')
    if inner is not None:
        native(node)
        for link in inner.findall('Links/Item'):
            edge = beautify.endpoints(link)
            require(edge is not None and beautify.valid_endpoints(beautify.node_map(inner), edge, 'Links')
                    and boundary.GUID_VARS_NODE not in (edge[0], edge[2]), 'NESTED_ROUTE_CONTEXT')
            for direction, endpoint_id, port in [('Output', edge[0], edge[1]), ('Input', edge[2], edge[3])]:
                info = beautify.port_info(beautify.node_map(inner)[endpoint_id], port, direction)
                require(info is not None and info['kind'] == 'T', 'NON_TABLE_ROUTE')
        for atom in inner.findall('Nodes/Item'):
            guard_tree(atom, index, module, beautify.scoped(identity, atom.get('Guid')))
    else:
        engine = node.find('Component/Engine')
        require(engine is not None and engine.get(beautify.XSI_TYPE) in ENGINES, 'OPAQUE_OPERATION')
    for element in node.iter():
        if not isinstance(element.tag, str):
            continue
        if any(parent.tag == 'Annotations' and parent.getparent() is not None and parent.getparent().tag == 'WorkFlow'
               for parent in element.iterancestors()):
            # Annotation prose is retained verbatim and is not executed. The
            # retired-identity scan remains separate and does not skip notes.
            continue
        require(not any(re.search(r'(?<!\w)Var(?!\w)', value) for value in [element.text or '', *element.attrib.values()]), 'VARIABLE_CONTEXT')
        require(element.tag.lower() not in ('code', 'script', 'python', 'pythoncode', 'program') or not (element.text or '').strip(), 'OPAQUE_CODE')
        require(not any(key.lower() in ('scope', 'basenodeguid', 'referencedvendorguid', 'basemoduleguid', 'basemoduleid', 'moduleguid', 'moduleid') for key in element.attrib), 'OPERATION_CONTEXT')
        for key, value in element.attrib.items():
            if key.lower() in ('filename', 'path', 'file', 'directory'):
                require(key == 'FileName' and element.tag == 'Engine'
                        and element.get(beautify.XSI_TYPE) in ('TBGImportTextFile', 'TBGImportExcelFileEngine')
                        and archive.literal_file(value), 'RESOURCE_CONTEXT')


def identity_uses(document, retired, allowed_attributes=()):
    """Reject uses, allowing only individually proved identity declarations/routes."""
    matcher = re.compile(r'(?<![\w-])(?:' + '|'.join(re.escape(value) for value in sorted(retired, key=lambda v: (-len(v), v))) + r')(?![\w-])', re.IGNORECASE)
    allowed = set(allowed_attributes)
    for element in document.iter():
        require(not matcher.search(element.tail or ''), 'EXTERNAL_IDENTITY_USE')
        if not isinstance(element.tag, str):
            continue
        require(not matcher.search(element.text or ''), 'EXTERNAL_IDENTITY_USE')
        for key, value in element.attrib.items():
            require((element, key) in allowed or not matcher.search(value), 'EXTERNAL_IDENTITY_USE')



# ASCII query grammar; occurrence boundaries intentionally retain Unicode \w.
_UUID_TEXT = r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
_UUID_OCCURRENCE = re.compile(r'(?<![\w-])' + _UUID_TEXT + r'(?![\w-])')


def _identity_occurrences(document):
    """One document walk, retaining exact field owners for attribute allowances."""
    result = {}
    def record(element, kind, key, value):
        for match in _UUID_OCCURRENCE.finditer(value or ''):
            result.setdefault(match.group().lower(), set()).add((element, kind, key))
    for element in document.iter():
        record(element, 'tail', None, element.tail)
        if not isinstance(element.tag, str):
            continue
        record(element, 'text', None, element.text)
        for key, value in element.attrib.items():
            record(element, 'attribute', key, value)
    return result


class _IdentityUseIndex:
    """Manifest-local observer lookup; the enclosing call must exit before use.

    Documents remain private to source_manifest. Check their fingerprints once
    on exit, outside its per-node conservative fallback, before returning any
    proof. No snapshot, element or cached occurrence survives that invocation.
    Noncanonical queries retain the original scanner and its exact diagnostics.
    """
    def __init__(self, documents):
        self._documents = {document: self._fingerprint(document) for document in documents}
        self._occurrences = {}
        self._active = False

    @staticmethod
    def _fingerprint(document):
        return hashlib.sha256(beautify.etree.tostring(document)).digest()

    def __enter__(self):
        require(not self._active and self._documents is not None, 'IDENTITY_INDEX_LIFETIME')
        self._active = True
        return self

    def __exit__(self, *exception):
        try:
            for document, expected in self._documents.items():
                require(self._fingerprint(document) == expected, 'STALE_IDENTITY_DOCUMENT')
        finally:
            self._active = False
            self._documents = None
            self._occurrences.clear()

    def identity_uses(self, document, retired, allowed_attributes=()):
        require(self._active, 'IDENTITY_INDEX_LIFETIME')
        require(document in self._documents, 'IDENTITY_DOCUMENT_REQUIRED')
        if type(retired) not in (set, frozenset) or not retired or not all(isinstance(value, str) and re.fullmatch(_UUID_TEXT, value) for value in retired):
            return identity_uses(document, retired, allowed_attributes)
        if document not in self._occurrences:
            self._occurrences[document] = _identity_occurrences(document)
        allowed = set(allowed_attributes)
        for identity in retired:
            for element, kind, key in self._occurrences[document].get(identity.lower(), ()):
                require(kind == 'attribute' and (element, key) in allowed, 'EXTERNAL_IDENTITY_USE')


def subset(node, input_ids, output_ids):
    """Slice copies of a validated native boundary; original child objects move later."""
    clone = copy.deepcopy(node)
    inner = clone.find('Component/Engine/ModelUnit/WorkFlow')
    for tag in ('Nodes', 'Links', 'Annotations'):
        inner.find(tag)[:] = []
    for path, ids in [('InputPorts', input_ids), ('OutputPorts', output_ids),
                      ('Component/InputSockets', input_ids), ('Component/OutputSockets', output_ids),
                      ('Component/Engine/ModelUnit/WorkFlow/ServiceNodes/Item[@Guid="' + boundary.GUID_INPUT_NODE + '"]/OutputPorts', input_ids),
                      ('Component/Engine/ModelUnit/WorkFlow/ServiceNodes/Item[@Guid="' + boundary.GUID_INPUT_NODE + '"]/Component/OutputSockets', input_ids),
                      ('Component/Engine/ModelUnit/WorkFlow/ServiceNodes/Item[@Guid="' + boundary.GUID_OUTPUT_NODE + '"]/InputPorts', output_ids),
                      ('Component/Engine/ModelUnit/WorkFlow/ServiceNodes/Item[@Guid="' + boundary.GUID_OUTPUT_NODE + '"]/Component/InputSockets', output_ids)]:
        container = clone.find(path)
        container[:] = [item for item in container if item.get('Guid') in ids]
    return clone


def add_cut_port(node, direction, port, label, columns):
    inner = node.find('Component/Engine/ModelUnit/WorkFlow')
    input_node = beautify.find_guid(inner, 'ServiceNodes', boundary.GUID_INPUT_NODE)
    output_node = beautify.find_guid(inner, 'ServiceNodes', boundary.GUID_OUTPUT_NODE)
    api = beautify.etree.Element('Item', Guid=port, DisplayName=label)
    node.find(direction + 'Ports').append(api)
    if direction == 'Input':
        node.find('Component/InputSockets').append(boundary.build_full_socket_item(port, label, 'T', columns))
        input_node.find('OutputPorts').append(copy.deepcopy(api))
        input_node.find('Component/OutputSockets').append(boundary.build_marker_socket_item(port, label, 'T', columns))
    else:
        node.find('Component/OutputSockets').append(boundary.build_marker_socket_item(port, label, 'T', columns))
        output_node.find('InputPorts').append(copy.deepcopy(api))
        output_node.find('Component/InputSockets').append(boundary.build_full_socket_item(port, label, 'T', columns))


@dataclass(frozen=True)
class _SourceSnapshot:
    """In-call read-only source facts used by boundary candidate search."""
    source_sha256: str
    infos: list
    data: dict
    roots: dict
    index: object

    @classmethod
    def from_loaded(cls, source_sha256, infos, data, roots):
        extra_xml = {name: payload for name, payload in data.items()
                     if name.endswith('.xml') and not name.endswith('/Unit.xml')}
        return cls(source_sha256, infos, data, roots, dependencies.build(roots, extra_xml))


def validate(source, plan):
    beautify.exact_keys(plan, ['operation', 'source_sha256', 'boundary_splits'], ['operation', 'source_sha256', 'boundary_splits'])
    require(plan['operation'] == 'boundary_split', 'OPERATION_REQUIRED')
    source_sha256 = beautify.file_hash(source)
    require(plan['source_sha256'] == source_sha256, 'STALE_SOURCE')
    require(isinstance(plan['boundary_splits'], list) and plan['boundary_splits'], 'SELECTION_REQUIRED')
    return _validate_snapshot(plan, _SourceSnapshot.from_loaded(source_sha256, *beautify.load(source)))


def _validate_snapshot(plan, snapshot):
    require(plan['source_sha256'] == snapshot.source_sha256, 'STALE_SOURCE')
    infos, data, roots, index = snapshot.infos, snapshot.data, snapshot.roots, snapshot.index
    proofs = []; selected = set()
    for selection in plan['boundary_splits']:
        beautify.exact_keys(selection, ['module', 'id', 'parts'], ['module', 'id', 'parts'])
        module = selection['module']; identity = selection['id']
        require(isinstance(module, str) and module in roots and isinstance(identity, str) and identity, 'UNKNOWN_IDENTITY')
        require((module, identity) not in selected and not any(unit == module and (identity.startswith(old + '/') or old.startswith(identity + '/')) for unit, old in selected), 'OVERLAPPING_SELECTION')
        selected.add((module, identity))
        scope, _, guid = identity.rpartition('/')
        parent = beautify.workflows(roots[module]).get(scope)
        require(parent is not None, 'UNKNOWN_SCOPE')
        node = beautify.find_guid(parent, 'Nodes', guid)
        require(node is not None, 'UNKNOWN_NODE')
        guard_tree(node, index, module, identity)
        inner, ports = native(node)
        require(max(map(len, ports.values())) > 4, 'WIDE_BOUNDARY_REQUIRED')
        nodes = inner.findall('Nodes/Item'); notes = inner.findall('Annotations/Item')
        require(all(atom.get('Guid') for atom in nodes + notes) and len({a.get('Guid') for a in nodes}) == len(nodes)
                and len({a.get('Guid') for a in notes}) == len(notes), 'AMBIGUOUS_MEMBERS')
        require(isinstance(selection['parts'], list) and len(selection['parts']) >= 2, 'TWO_PARTS_REQUIRED')
        owners = {}; note_owners = {}; parts = []; ids = set()
        for spec in selection['parts']:
            beautify.exact_keys(spec, ['id', 'name', 'members', 'notes'], ['id', 'name', 'members', 'notes'])
            require(isinstance(spec['id'], str) and re.fullmatch('[a-z][a-z0-9_-]{0,63}', spec['id']) and spec['id'] not in ids
                    and isinstance(spec['name'], str) and spec['name'].strip() and len(spec['name']) <= 256, 'INVALID_PART')
            ids.add(spec['id'])
            part = {'spec': spec, 'guid': part_guid(plan['source_sha256'], module, identity, spec['id']),
                    'input': set(), 'output': set(), 'links': [], 'cuts_in': {}, 'cuts_out': {}}
            require(isinstance(spec['members'], list) and spec['members'], 'EMPTY_PART')
            require(isinstance(spec['notes'], list), 'INVALID_NOTES')
            for values, original, homes in [(spec['members'], nodes, owners), (spec['notes'], notes, note_owners)]:
                allowed = {beautify.scoped(identity, atom.get('Guid')) for atom in original}
                for member in values:
                    require(isinstance(member, str) and member in allowed and member not in homes, 'MEMBER_COVERAGE')
                    homes[member] = part
            require(part['guid'] not in beautify.node_map(parent), 'ID_COLLISION')
            parts.append(part)
        require(set(owners) == {beautify.scoped(identity, atom.get('Guid')) for atom in nodes}
                and set(note_owners) == {beautify.scoped(identity, atom.get('Guid')) for atom in notes}, 'COMPLETE_COVERAGE_REQUIRED')
        ordinary = {atom.get('Guid'): owners[beautify.scoped(identity, atom.get('Guid'))] for atom in nodes}
        api_owners = {'Input': {}, 'Output': {}}; cuts = []; quotient = {}
        all_nodes = beautify.node_map(inner)
        links = inner.findall('Links/Item')
        require(len({link.get('Guid') for link in links}) == len(links), 'AMBIGUOUS_LINKS')
        for link in links:
            edge = beautify.endpoints(link)
            require(edge is not None and link.get('Guid') and beautify.valid_endpoints(all_nodes, edge, 'Links')
                    and set(link.attrib) == {'Guid'} and len(link) == 2
                    and set(link.find('SourcePort').attrib) == set(link.find('TargetPort').attrib) == {'NodeGuid', 'PortGuid'}, 'UNKNOWN_INNER_ROUTE')
            a, p, b, q = edge
            require((a in ordinary or a == boundary.GUID_INPUT_NODE) and (b in ordinary or b == boundary.GUID_OUTPUT_NODE)
                    and not (a == boundary.GUID_INPUT_NODE and b == boundary.GUID_OUTPUT_NODE), 'PASSTHROUGH_OR_CONTROL_ROUTE')
            source_part = ordinary.get(a); target_part = ordinary.get(b)
            for direction, owner, port in [('Input', target_part, p)] if a == boundary.GUID_INPUT_NODE else [('Output', source_part, q)] if b == boundary.GUID_OUTPUT_NODE else []:
                require(port in {row[0] for row in ports[direction]} and owner is not None, 'UNKNOWN_BOUNDARY_PORT')
                require(port not in api_owners[direction] or api_owners[direction][port] is owner and direction == 'Input', 'SHARED_BOUNDARY_PORT')
                api_owners[direction][port] = owner; owner[direction.lower()].add(port)
            home = target_part if target_part is not None else source_part
            home['links'].append(link)
            if source_part is not None and target_part is not None and source_part is not target_part:
                info = beautify.port_info(all_nodes[b], q, 'Input')
                require(info is not None and info['kind'] == 'T', 'NON_TABLE_CUT')
                columns = transport.table_schema(all_nodes[a], p)
                endpoint = (a, p)
                cut_out = source_part['cuts_out'].setdefault(endpoint, boundary.new_guid(plan['source_sha256'], module, identity, 'cut-out', a, p))
                cut_in = target_part['cuts_in'].setdefault(endpoint, boundary.new_guid(plan['source_sha256'], module, identity, 'cut-in', target_part['spec']['id'], a, p))
                cuts.append({'link': link, 'source': source_part, 'target': target_part, 'out': cut_out, 'in': cut_in, 'columns': columns})
                quotient.setdefault(source_part['guid'], set()).add(target_part['guid'])
        for direction in ('Input', 'Output'):
            require(set(api_owners[direction]) == {row[0] for row in ports[direction]}, 'UNUSED_BOUNDARY_PORT')
        def acyclic(current, pending, done):
            require(current not in pending, 'CYCLIC_PART_GRAPH')
            if current in done:
                return
            for target in quotient.get(current, set()):
                acyclic(target, pending | {current}, done)
            done.add(current)
        done = set()
        for part in parts:
            acyclic(part['guid'], set(), done)
            require(len(part['input']) + len(part['cuts_in']) <= 4 and len(part['output']) + len(part['cuts_out']) <= 4, 'PORT_LIMIT_EXCEEDED')
            part['node'] = subset(node, part['input'], part['output'])
            part['node'].set('Guid', part['guid']); part['node'].set('DisplayName', part['spec']['name'])
            part['node'].set('GenerateNodeTitle', 'false')
            part['node'].set('GlobalNodeID', boundary.new_guid(plan['source_sha256'], module, identity, 'boundary-global', part['spec']['id']))
            for service in part['node'].findall('Component/Engine/ModelUnit/WorkFlow/ServiceNodes/Item'):
                service.set('GlobalNodeID', boundary.new_guid(part['guid'], service.get('Guid')))
        cut_links = []; seen_out = set(); seen_in = set()
        for cut in cuts:
            edge = beautify.endpoints(cut['link']); source_part = cut['source']; target_part = cut['target']
            if (source_part['guid'], cut['out']) not in seen_out:
                seen_out.add((source_part['guid'], cut['out']))
                add_cut_port(source_part['node'], 'Output', cut['out'], 'Передача результата', cut['columns'])
                source_part['node'].find('Component/Engine/ModelUnit/WorkFlow/Links').append(
                    beautify.link(boundary.new_guid(cut['out'], 'source-link'), edge[0], edge[1], boundary.GUID_OUTPUT_NODE, cut['out']))
            if (target_part['guid'], cut['in']) not in seen_in:
                seen_in.add((target_part['guid'], cut['in']))
                add_cut_port(target_part['node'], 'Input', cut['in'], 'Данные предыдущего этапа', cut['columns'])
                cut_links.append(beautify.link(boundary.new_guid(cut['in'], 'parent-link'), source_part['guid'], cut['out'], target_part['guid'], cut['in']))
        outer_links = []
        for tag in ('Links', 'ServiceLinks'):
            for link in parent.findall(tag + '/Item'):
                edge = beautify.endpoints(link)
                if edge is None or guid not in (edge[0], edge[2]):
                    continue
                require(tag == 'Links' and edge[0] != edge[2] and beautify.valid_endpoints(beautify.node_map(parent), edge, tag), 'OUTER_CONTROL_OR_UNKNOWN_ROUTE')
                require(set(link.attrib) == {'Guid'} and len(link) == 2 and set(link.find('SourcePort').attrib) == set(link.find('TargetPort').attrib) == {'NodeGuid', 'PortGuid'}, 'OUTER_LINK_CONTEXT')
                direction = 'Input' if edge[2] == guid else 'Output'; port = edge[3] if direction == 'Input' else edge[1]
                require(port in api_owners[direction], 'UNKNOWN_OUTER_PORT')
                outer_links.append((link, direction, api_owners[direction][port]))
        # A scoped Guid is sufficient only when no observer anywhere else names
        # the retired shell/services. GlobalNodeID is optional, never fabricated.
        retired = {value for item in [node, *inner.findall('ServiceNodes/Item')] for key in ('Guid', 'GlobalNodeID')
                   for value in [item.get(key)] if value and value not in beautify.SERVICE_IDS}
        permitted = {(item, key) for item in [node, *inner.findall('ServiceNodes/Item')] for key in ('Guid', 'GlobalNodeID')}
        permitted.update((link.find('TargetPort' if direction == 'Input' else 'SourcePort'), 'NodeGuid') for link, direction, _ in outer_links)
        for name, payload in data.items():
            if not name.lower().endswith('.xml'):
                continue
            document = roots.get(name[:-9]) if name.endswith('/Unit.xml') else None
            if document is None:
                document = beautify.parse_xml(payload)
            identity_uses(document, retired, permitted)
        placements = [{'from': member, 'to': beautify.scoped(scope, part['guid']) + '/' + member[len(identity) + 1:]}
                      for member, part in owners.items()]
        note_homes = [{'from': member, 'to': beautify.scoped(scope, part['guid']) + '/' + member[len(identity) + 1:]}
                      for member, part in note_owners.items()]
        proofs.append({'module': module, 'id': identity, 'scope': scope, 'node': node, 'workflow': parent, 'parts': parts,
                       'owners': owners, 'note_owners': note_owners, 'outer_links': outer_links, 'cuts': cuts, 'cut_links': cut_links,
                       'placements': placements, 'note_homes': note_homes, 'api_owners': api_owners,
                       'retired_identities': retired,
                       'removed_objects': [identity, *[beautify.scoped(identity, item.get('Guid')) for item in inner.findall('ServiceNodes/Item')]],
                       'same_directory_resources': any(element.get('FileName') and not archive.absolute_file(element.get('FileName')) for element in node.iter())})
    # Adjacent simultaneous replacements need a separate composed route proof.
    for row in proofs:
        require(not any(unit == row['module'] and old != row['id'] and old.rpartition('/')[0] == row['scope']
                        and any(old.rpartition('/')[2] in (beautify.endpoints(link)[0], beautify.endpoints(link)[2]) for link, _, _ in row['outer_links'])
                        for unit, old in selected), 'ADJACENT_SPLITS_UNSUPPORTED')
    return {'infos': infos, 'data': data, 'roots': roots, 'proofs': proofs}


def report(row):
    return {'module': row['module'], 'from': row['id'], 'to_scope': row['scope'], 'parts': [beautify.scoped(row['scope'], part['guid']) for part in row['parts']],
            'placements': row['placements'], 'note_homes': row['note_homes'], 'removed_objects': row['removed_objects'],
            'boundary_endpoints': [{'from': {'module': row['module'], 'node': row['id'], 'port': port, 'direction': direction},
                                    'to': {'module': row['module'], 'node': beautify.scoped(row['scope'], part['guid']), 'port': port, 'direction': direction}}
                                   for direction, owners in row['api_owners'].items() for port, part in owners.items()],
            'same_source_directory_required': row['same_directory_resources'], 'inverse_contract': True,
            'generated_cut_count': len(row['cut_links'])}


def rebuild(source, plan):
    state = validate(source, plan); result = dict(state['data'])
    state['original_objects'] = dependencies.object_locations(state['roots'], include_notes=True)
    for row in state['proofs']:
        inner = row['node'].find('Component/Engine/ModelUnit/WorkFlow')
        for atom in list(inner.findall('Nodes/Item')):
            row['owners'][beautify.scoped(row['id'], atom.get('Guid'))]['node'].find('Component/Engine/ModelUnit/WorkFlow/Nodes').append(atom)
        for note in list(inner.findall('Annotations/Item')):
            row['note_owners'][beautify.scoped(row['id'], note.get('Guid'))]['node'].find('Component/Engine/ModelUnit/WorkFlow/Annotations').append(note)
        cuts = {cut['link']: cut for cut in row['cuts']}
        for part in row['parts']:
            for link in part['links']:
                if link in cuts:
                    link.find('SourcePort').set('NodeGuid', boundary.GUID_INPUT_NODE)
                    link.find('SourcePort').set('PortGuid', cuts[link]['in'])
                part['node'].find('Component/Engine/ModelUnit/WorkFlow/Links').append(link)
        for link, direction, owner in row['outer_links']:
            link.find('TargetPort' if direction == 'Input' else 'SourcePort').set('NodeGuid', owner['guid'])
        parent_nodes = row['workflow'].find('Nodes'); position = parent_nodes.index(row['node'])
        parent_nodes.remove(row['node'])
        for offset, part in enumerate(row['parts']):
            parent_nodes.insert(position + offset, part['node'])
        row['workflow'].find('Links').extend(row['cut_links'])
    changed = {row['module'] for row in state['proofs']}
    geometry = layered_layout.geometry_context(state['roots'], state['data'])
    for row in state['proofs']:
        for part in row['parts']:
            layered_layout.arrange(part['node'].find('Component/Engine/ModelUnit/WorkFlow'), context=geometry)
    for module in changed:
        result[module + '/Unit.xml'] = beautify.serialize(state['roots'][module]); result.pop(module + '/Unit.bin', None)
    require('PackageIndex.xml' in result, 'INDEX_REQUIRED')
    index = beautify.parse_xml(result['PackageIndex.xml'])
    for item in index.findall('.//Unit'):
        xml = item.get('XMLFile', '').replace('\\', '/').lstrip('/')
        if xml in {module + '/Unit.xml' for module in changed}:
            require(not item.get('BinFile') or item.get('BinFile').replace('\\', '/').lstrip('/') == xml.removesuffix('.xml') + '.bin', 'UNKNOWN_CACHE')
            item.attrib.pop('BinFile', None)
    result['PackageIndex.xml'] = beautify.serialize(index); result.pop('PackageIndex.bin', None)
    return state, result, changed


def verify_inverse(state, actual):
    """Reconstruct original shell from actual slices, including actual sockets.

    Source child payload is never substituted. Only the retired skeleton and
    declared identities are restored; all preserved data comes from the output.
    """
    for row in state['proofs']:
        identity_uses(actual[row['module']], row['retired_identities'])
        wf = beautify.workflows(actual[row['module']]).get(row['scope'])
        require(wf is not None and beautify.find_guid(wf, 'Nodes', row['node'].get('Guid')) is None, 'OLD_SHELL_RETAINED')
        original_inner = row['node'].find('Component/Engine/ModelUnit/WorkFlow')
        part_ids = {part['guid'] for part in row['parts']}
        expected_incident = {link.get('Guid') for link, _, _ in row['outer_links']} | {link.get('Guid') for link in row['cut_links']}
        incident = [(tag, link) for tag in ('Links', 'ServiceLinks') for link in wf.findall(tag + '/Item')
                    if any(element.get('NodeGuid') in part_ids | {row['node'].get('Guid')} for element in link.iter())]
        require(len(incident) == len(expected_incident) and all(tag == 'Links' for tag, _ in incident)
                and {link.get('Guid') for _, link in incident} == expected_incident, 'INCIDENT_PARENT_ROUTES_CHANGED')
        restored = copy.deepcopy(row['node']); restored_inner = restored.find('Component/Engine/ModelUnit/WorkFlow')
        slices = {}; actual_nodes = {}; actual_links = {}; actual_notes = {}
        for part in row['parts']:
            current = beautify.find_guid(wf, 'Nodes', part['guid']); require(current is not None, 'PART_MISSING')
            clone = copy.deepcopy(current); current_inner = clone.find('Component/Engine/ModelUnit/WorkFlow')
            require(current_inner is not None, 'PART_MISSING')
            slices[part['guid']] = current
            expected = copy.deepcopy(part['node']); expected_inner = expected.find('Component/Engine/ModelUnit/WorkFlow')
            for tag in ('Nodes', 'Links', 'Annotations'):
                current_items = current_inner.findall(tag + '/Item')
                originals = ([member.rpartition('/')[2] for member in part['spec']['members']] if tag == 'Nodes' else
                             [member.rpartition('/')[2] for member in part['spec']['notes']] if tag == 'Annotations' else [link.get('Guid') for link in part['links']])
                generated = expected_inner.findall(tag + '/Item')
                require(len(current_items) == len(originals) + len(generated)
                        and len({item.get('Guid') for item in current_items}) == len(current_items), 'PART_CONTENT_CHANGED')
                target = actual_nodes if tag == 'Nodes' else actual_links if tag == 'Links' else actual_notes
                for identity in originals:
                    item = beautify.find_guid(current_inner, tag, identity); require(item is not None, 'ORIGINAL_OBJECT_MISSING')
                    require(identity not in target, 'DUPLICATED_ORIGINAL_OBJECT'); target[identity] = item
                    current_inner.find(tag).remove(item)
            require(normalized(clone) == normalized(expected), 'NATIVE_SLICE_OR_CUT_CHANGED')
        for link, direction, part in row['outer_links']:
            current = beautify.find_guid(wf, 'Links', link.get('Guid')); require(current is not None, 'OUTER_ROUTE_MISSING')
            expected = copy.deepcopy(link); expected.find('TargetPort' if direction == 'Input' else 'SourcePort').set('NodeGuid', part['guid'])
            require(beautify.normalized(current) == beautify.normalized(expected), 'OUTER_ROUTE_CHANGED')
        for link in row['cut_links']:
            require(beautify.normalized(beautify.find_guid(wf, 'Links', link.get('Guid'))) == beautify.normalized(link), 'CUT_ROUTE_CHANGED')
        cuts = {cut['link'].get('Guid'): cut for cut in row['cuts']}
        for original in original_inner.findall('Links/Item'):
            current = actual_links[original.get('Guid')]
            if original.get('Guid') in cuts:
                cut = cuts[original.get('Guid')]; expected = copy.deepcopy(original)
                expected.find('SourcePort').set('NodeGuid', boundary.GUID_INPUT_NODE); expected.find('SourcePort').set('PortGuid', cut['in'])
                require(beautify.normalized(current) == beautify.normalized(expected), 'CUT_DELIVERY_CHANGED')
                current.find('SourcePort').attrib.clear(); current.find('SourcePort').attrib.update(original.find('SourcePort').attrib)
        for tag, values in [('Nodes', actual_nodes), ('Links', actual_links), ('Annotations', actual_notes)]:
            restored_inner.find(tag)[:] = [values[item.get('Guid')] for item in original_inner.findall(tag + '/Item')]
        # Reassemble the actual original boundary declarations and socket payloads.
        paths = [('InputPorts', 'Input'), ('OutputPorts', 'Output'), ('Component/InputSockets', 'Input'), ('Component/OutputSockets', 'Output'),
                 ('Component/Engine/ModelUnit/WorkFlow/ServiceNodes/Item[@Guid="' + boundary.GUID_INPUT_NODE + '"]/OutputPorts', 'Input'),
                 ('Component/Engine/ModelUnit/WorkFlow/ServiceNodes/Item[@Guid="' + boundary.GUID_INPUT_NODE + '"]/Component/OutputSockets', 'Input'),
                 ('Component/Engine/ModelUnit/WorkFlow/ServiceNodes/Item[@Guid="' + boundary.GUID_OUTPUT_NODE + '"]/InputPorts', 'Output'),
                 ('Component/Engine/ModelUnit/WorkFlow/ServiceNodes/Item[@Guid="' + boundary.GUID_OUTPUT_NODE + '"]/Component/InputSockets', 'Output')]
        for path, direction in paths:
            container = restored.find(path)
            container[:] = [copy.deepcopy(beautify.find_guid(slices[row['api_owners'][direction][port.get('Guid')]['guid']], path, port.get('Guid')))
                            for port in row['node'].findall(path + '/Item')]
        require(normalized(restored) == normalized(row['node']), 'INVERSE_CONTRACT')
