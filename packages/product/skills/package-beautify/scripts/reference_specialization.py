"""Specialize native carrier references for proved private consumer groups.

The original reference and binding always survive. Only additional native
reference infrastructure is generated; computation and consumer APIs do not move.
This explicit prestage precedes any separately authorized input internalization.
"""
import copy

import beautify
import boundary
import boundary_split
import carrier_projection as carrier
import dependencies
import input_internalization as internal
import modules
import module_inputs


def require(value, reason):
    if not value: raise ValueError('REFERENCE_SPECIALIZATION_' + reason)


def identity(source_hash, module, reference, consumer, kind):
    return boundary.new_guid(source_hash, module, reference, 'reference-specialization', consumer, kind)


def scoped_identity(value):
    require(isinstance(value, str) and value and all(value.split('/')), 'SCOPED_ID_REQUIRED')
    scope, _, guid = value.rpartition('/')
    return scope, guid


def one(flow, tag, guid):
    rows = [item for item in flow.findall(tag + '/Item') if carrier.identity_key(item.get('Guid')) == carrier.identity_key(guid)]
    require(len(rows) == 1 and rows[0].get('Guid') == guid, 'ACTUAL_SCOPED_IDENTITY')
    return rows[0]


def validate(source, plan):
    beautify.exact_keys(plan, ['operation', 'source_sha256', 'reference_specializations'],
                        ['operation', 'source_sha256', 'reference_specializations'])
    require(plan['operation'] == 'reference_specialization', 'OPERATION_REQUIRED')
    require(plan['source_sha256'] == beautify.file_hash(source), 'STALE_SOURCE')
    rows = plan['reference_specializations']; require(isinstance(rows, list) and rows, 'SELECTION_REQUIRED')
    infos, data, roots = beautify.load(source)
    extra = {name: beautify.parse_xml(payload) for name, payload in data.items() if name.lower().endswith('.xml')
             and not name.endswith('/Unit.xml')}
    documents = [*roots.values(), *extra.values()]
    index = dependencies.build(roots, extra)
    native_records = carrier.native_reference_proofs(roots)
    native = {(row['module'], row['scope'], row['target']): row for row in native_records}
    selected = set(); reserved = set(); proofs = []

    def reserve(guid):
        key = carrier.identity_key(guid)
        require(guid and key not in reserved, 'GENERATED_ID_COLLISION')
        for document in documents: boundary_split.identity_uses(document, {guid})
        reserved.add(key)

    for row in rows:
        beautify.exact_keys(row, ['module', 'reference', 'consumers'], ['module', 'reference', 'consumers'])
        module = row['module']; scope, rid = scoped_identity(row['reference'])
        require(isinstance(module, str) and module in roots, 'MODULE_REQUIRED')
        key = (module, scope, rid)
        require(key not in selected and key in native, 'UNIQUE_NATIVE_REFERENCE_REQUIRED'); selected.add(key)
        record = native[key]
        require(record['producer_module'] == module, 'SAME_UNIT_CARRIER_REQUIRED')
        flow = beautify.workflows(roots[module])[scope]; internal.scope_identities(flow)
        ref = one(flow, 'Nodes', rid); binding = record['binding']
        # The fresh native proof covers Unit XML; include opaque/non-Unit XML
        # explicitly before changing any distribution or creating infrastructure.
        allowed = {(ref, 'Guid'), (binding.find('TargetPort'), 'NodeGuid')}
        allowed.update((link.find('SourcePort'), 'NodeGuid') for link in record['outgoing'])
        for document in documents: boundary_split.identity_uses(document, {rid}, allowed)
        global_id = record['producer'].get('GlobalNodeID')
        global_allowed = {(record['producer'], 'GlobalNodeID')}
        for other in native_records:
            if other['producer'] is record['producer']:
                global_allowed.add((other['engine'], 'GlobalNodeID'))
                global_allowed.add((other['binding'].find('SourcePort'), 'NodeGuid'))
        for document in documents: boundary_split.identity_uses(document, {global_id}, global_allowed)
        consumers = row['consumers']
        require(isinstance(consumers, list) and consumers and all(isinstance(cid, str) for cid in consumers)
                and len(set(consumers)) == len(consumers), 'UNIQUE_CONSUMERS_REQUIRED')
        distribution = []; deliveries = []; inputs = set()
        for cid in sorted(consumers):
            consumer_scope, consumer_guid = scoped_identity(cid)
            require(consumer_scope == scope, 'SAME_PARENT_SCOPE_REQUIRED')
            consumer = one(flow, 'Nodes', consumer_guid)
            inner = internal.private_consumer(consumer, module, cid, index, documents=documents)
            internal.scope_identities(inner); internal.input_node_shell(inner)
            links = [link for link in record['outgoing'] if beautify.endpoints(link)[2] == consumer_guid]
            require(links, 'SELECTED_CONSUMER_UNUSED')
            for link in links:
                item = internal.input_proof(consumer, inner, record['producer'], link, flow)
                require(item['input'] not in inputs, 'INPUT_CARDINALITY'); inputs.add(item['input'])
                allowed_input = item['allowed'] | {(link.find('TargetPort'), 'PortGuid')}
                for document in documents: boundary_split.identity_uses(document, {item['input']}, allowed_input)
            distribution.append({'consumer': cid, 'links': links})
            deliveries.extend(links)
        residual = [link for link in record['outgoing'] if link not in deliveries]
        for number, group in enumerate(distribution):
            retained = not residual and number == 0
            if retained:
                group.update({'node': ref, 'binding': binding, 'generated': False})
            else:
                guid = identity(plan['source_sha256'], module, row['reference'], group['consumer'], 'reference'); reserve(guid)
                binding_guid = identity(plan['source_sha256'], module, row['reference'], group['consumer'], 'binding'); reserve(binding_guid)
                clone = modules.reference(record['producer'], guid)
                if ref.get('DisplayName') is not None: clone.set('DisplayName', ref.get('DisplayName'))
                group.update({'node': clone, 'binding': carrier.reference_binding(record['producer'], clone, binding_guid), 'generated': True})
        proofs.append({'module': module, 'scope': scope, 'reference': row['reference'], 'node': ref,
                       'binding': binding, 'producer': record['producer'], 'producer_scope': record['producer_scope'],
                       'distribution': distribution, 'residual': residual})
    proofs.sort(key=lambda proof: (proof['module'], proof['reference']))
    return {'infos': infos, 'data': data, 'roots': roots, 'proofs': proofs,
            'original_objects': dependencies.object_locations(roots, include_notes=True)}


def report(proof):
    scope = proof['scope']; generated = sum(group['generated'] for group in proof['distribution'])
    return {'operation': 'reference_specialization', 'module': proof['module'], 'scope': scope,
            'reference': proof['reference'], 'source_carrier_module': proof['module'],
            'source_carrier': beautify.scoped(proof['producer_scope'], proof['producer'].get('Guid')),
            'source_carrier_global': proof['producer'].get('GlobalNodeID'),
            'original_reference_retained': True, 'computation_cloned': False,
            'same_source_directory_required': False, 'inverse_contract': True,
            'generated_infrastructure': {'references': generated, 'bindings': generated},
            'distribution': [{'consumer': group['consumer'], 'reference': beautify.scoped(scope, group['node'].get('Guid')),
                              'binding': beautify.scoped(scope, group['binding'].get('Guid')), 'generated': group['generated'],
                              'deliveries': [beautify.scoped(scope, link.get('Guid')) for link in group['links']]}
                             for group in proof['distribution']],
            'residual_deliveries': [beautify.scoped(scope, link.get('Guid')) for link in proof['residual']],
            'deliveries': [{'link': beautify.scoped(scope, link.get('Guid')), 'source_reference': proof['reference'],
                            'reference': beautify.scoped(scope, group['node'].get('Guid')),
                            'source_port': beautify.endpoints(link)[1], 'consumer': group['consumer'],
                            'consumer_input': beautify.endpoints(link)[3]}
                           for group in proof['distribution'] for link in group['links']]}


def clone_roots(roots):
    """Deep-copy actual documents without dropping or reordering root siblings."""
    result = {}
    for module, root in roots.items():
        clone = copy.deepcopy(root)
        for direction in ('previous', 'next'):
            original = root; cursor = clone
            while (original := getattr(original, 'get' + direction)()) is not None:
                sibling = copy.deepcopy(original)
                getattr(cursor, 'add' + direction)(sibling)
                sibling.tail = original.tail
                cursor = sibling
        clone.tail = root.tail
        require(beautify.document_envelope(clone) == beautify.document_envelope(root), 'DOCUMENT_CLONE_CHANGED')
        result[module] = clone
    return result


def rebuild(source, plan):
    state = validate(source, plan); data = dict(state['data']); roots = clone_roots(state['roots'])
    for proof in state['proofs']:
        flow = beautify.workflows(roots[proof['module']])[proof['scope']]
        for group in proof['distribution']:
            if group['generated']:
                flow.find('Nodes').append(copy.deepcopy(group['node']))
                flow.find('ServiceLinks').append(copy.deepcopy(group['binding']))
            for link in group['links']:
                one(flow, 'Links', link.get('Guid')).find('SourcePort').set('NodeGuid', group['node'].get('Guid'))
        data[proof['module'] + '/Unit.xml'] = beautify.serialize(roots[proof['module']])
    return state, data, [report(proof) for proof in state['proofs']]



def native_tail(expected, actual):
    """Own tails are outside normalized(element); discard native indentation only."""
    require(expected == actual or not set(expected or '') - set(' \t\r\n')
            and not set(actual or '') - set(' \t\r\n'), 'ACTUAL_DISPOSABLE_TAIL_CHANGED')


def restore_position(old, current):
    """Permit direct native coordinates only, never descendant layout or payload."""
    for node in (old, current):
        positions = node.findall('Position')
        require(len(positions) <= 1 and all(set(position.attrib) <= {'Left', 'Top', 'Width', 'Height'}
                and not len(position) and position.text is None for position in positions), 'POSITION_CONTEXT')
    before = old.find('Position'); actual = current.find('Position')
    if actual is not None: native_tail(None if before is None else before.tail, actual.tail)
    module_inputs.restore_position(old, current)


def verify_inverse(state, actual_roots):
    require(set(actual_roots) == set(state['roots']), 'UNIT_COVERAGE')
    # Inspect actual infrastructure independently; a matching remembered shell
    # alone cannot establish canonical producer, schema or current distribution.
    native = {(row['module'], row['scope'], row['target']): row for row in carrier.native_reference_proofs(actual_roots)}
    restored = clone_roots(actual_roots)
    for proof in state['proofs']:
        flow = beautify.workflows(restored[proof['module']]).get(proof['scope'])
        require(flow is not None, 'ACTUAL_SCOPE_MISSING')
        for group in proof['distribution']:
            guid = group['node'].get('Guid'); key = (proof['module'], proof['scope'], guid)
            require(key in native, 'ACTUAL_NATIVE_REFERENCE_REQUIRED')
            current = native[key]
            require(current['producer_module'] == proof['module'] and current['producer_scope'] == proof['producer_scope']
                    and current['producer'].get('Guid') == proof['producer'].get('Guid'), 'ACTUAL_CANONICAL_PRODUCER')
            node = one(flow, 'Nodes', guid); binding = one(flow, 'ServiceLinks', group['binding'].get('Guid'))
            restore_position(group['node'], node)
            require(beautify.normalized(node) == beautify.normalized(group['node'])
                    and beautify.normalized(binding) == beautify.normalized(group['binding']), 'ACTUAL_REFERENCE_OR_BINDING_CHANGED')
            require({link.get('Guid') for link in current['outgoing']} ==
                    {link.get('Guid') for link in (group['links'] if group['generated'] else group['links'] + proof['residual'])},
                    'ACTUAL_DELIVERY_DISTRIBUTION')
            for link in group['links']:
                actual = one(flow, 'Links', link.get('Guid')); edge = beautify.endpoints(link)
                require(beautify.endpoints(actual) == (guid, *edge[1:]), 'ACTUAL_DELIVERY_CHANGED')
                # Restore this one proved field on the actual link; full XML
                # comparison below still checks its flags, metadata and order.
                actual.find('SourcePort').set('NodeGuid', edge[0])
            if group['generated']:
                native_tail(group['node'].tail, node.tail); native_tail(group['binding'].tail, binding.tail)
                flow.find('Nodes').remove(node); flow.find('ServiceLinks').remove(binding)
        # Never restore a source reference, binding or computation from copies.
        # The unchanged original objects must still exist in the actual tree.
        one(flow, 'Nodes', proof['node'].get('Guid')); one(flow, 'ServiceLinks', proof['binding'].get('Guid'))
    for module, expected in state['roots'].items():
        # Only selected references' exact parent workflows may receive layout.
        # In particular, consumer descendants and a carrier in another scope
        # retain their actual coordinates as part of the complete XML proof.
        for scope in {proof['scope'] for proof in state['proofs'] if proof['module'] == module}:
            old_flow = beautify.workflows(expected)[scope]
            current_flow = beautify.workflows(restored[module]).get(scope)
            require(current_flow is not None, 'ACTUAL_SCOPE_MISSING')
            for tag in ('Nodes', 'ServiceNodes', 'Annotations'):
                for old in old_flow.findall(tag + '/Item'):
                    restore_position(old, one(current_flow, tag, old.get('Guid')))
        require(beautify.normalized(restored[module]) == beautify.normalized(expected)
                and beautify.document_envelope(restored[module]) == beautify.document_envelope(expected), 'INVERSE_ORIGINAL_PAYLOAD')
    return restored
