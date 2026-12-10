"""Explicit data-result exposures and immutable original-endpoint obligations."""
import copy
import hashlib
import json
from pathlib import Path

import beautify
import boundary
import endpoint_contracts


def require(value, reason):
    if not value:
        raise ValueError('RESULT_' + reason)


def schema_hash(kind, items):
    return hashlib.sha256(repr((kind, [beautify.normalized(item) for item in items])).encode('utf8')).hexdigest()


def emitted(kind, items):
    if kind == 'T':
        return boundary.project_table_columns(items)
    result = copy.deepcopy(items)
    if kind == 'V':
        names = [item.get('Name') for item in result]
        require(all(names) and len(set(names)) == len(names), 'VARIABLE_SCHEMA_UNPROVED')
        require(all(item.tag == 'Item' and not len(item) and not (item.text or '').strip()
                    and set(item.attrib) <= {'Name', 'DisplayName', 'DataType', 'DataKind', 'OriginType', 'InputVariableInfoName'}
                    for item in result), 'VARIABLE_SCHEMA_UNPROVED')
    for item in result:
        for element in item.iter():
            field = 'InputVariableInfoName' if kind == 'V' else 'InputNodeInfoName'
            if field in element.attrib:
                require(bool(element.get('Name')), 'UNRESOLVED_EMITTED_NAME')
                element.set(field, element.get('Name'))
    return result


def endpoint(roots, source):
    beautify.exact_keys(source, ['module', 'node', 'port'], ['module', 'node', 'port'])
    require(all(isinstance(value, str) and value for value in source.values()), 'INVALID_ENDPOINT')
    module = source['module']; scope, _, identity = source['node'].rpartition('/')
    require(module in roots and scope in beautify.workflows(roots[module]), 'UNKNOWN_ENDPOINT_SCOPE')
    workflow = beautify.workflows(roots[module])[scope]
    nodes = [node for node in workflow.findall('Nodes/Item') if node.get('Guid') == identity]
    require(len(nodes) == 1, 'ORDINARY_ENDPOINT_REQUIRED')
    node = nodes[0]
    info = node_endpoint(node, source['port'])
    return {**info, 'node': node, 'workflow': workflow, 'scope': scope}


def native_read(node, port, direction='Output', *, marker=False):
    try:
        return endpoint_contracts.read(node, port, direction, allow_marker=marker)
    except ValueError as error:
        raise ValueError('RESULT_' + str(error).removeprefix('ENDPOINT_')) from error


def node_endpoint(node, port):
    """Read a published result, stopping at its real authoritative boundary."""
    require(not beautify.raw_inherited_context(node)
            and not any(element.get('DisplayName') == '__Archive' or element.get('Name') == '__Archive' for element in (node, *node.iterancestors())), 'ARCHIVE_OR_INHERITED_ENDPOINT')
    inner = node.find('Component/Engine/ModelUnit/WorkFlow')
    info = native_read(node, port, marker=inner is not None)
    if inner is not None:
        require(node.find('Component/Engine').get(beautify.XSI_TYPE) == 'TBGModelGenericComponentEngine', 'NATIVE_MODEL_CONTEXT_REQUIRED')
        outputs = [n for n in inner.findall('ServiceNodes/Item') if n.get('Guid','').casefold() == boundary.GUID_OUTPUT_NODE]
        require(len(outputs) == 1 and outputs[0].get('Guid') == boundary.GUID_OUTPUT_NODE
                and outputs[0].get('VendorGuid') == boundary.VENDOR_OUTPUT_NODE, 'AUTHORITATIVE_OUTPUT_MISSING')
        authoritative = native_read(outputs[0], port, 'Input')
        require(authoritative['kind'] == info['kind'], 'AUTHORITATIVE_OUTPUT_MISMATCH')
        incoming = [link for tag in ('Links','ServiceLinks') for link in inner.findall(tag+'/Item')
                    if any(target.get('NodeGuid','').casefold() == boundary.GUID_OUTPUT_NODE
                           and target.get('PortGuid','').casefold() == port.casefold() for target in link.findall('TargetPort'))]
        require(len(incoming) == 1 and incoming[0].getparent().tag == 'Links', 'REAL_OUTPUT_PREDECESSOR_REQUIRED')
        edge = beautify.native_data_link(incoming[0])
        candidates = [producer for tag in ('Nodes','ServiceNodes') for producer in inner.findall(tag+'/Item')
                      if producer.get('Guid','').casefold() == edge[0].casefold()]
        require(edge[2:] == (boundary.GUID_OUTPUT_NODE,port) and len(candidates) == 1
                and candidates[0].get('Guid') == edge[0], 'REAL_OUTPUT_ROUTE_REQUIRED')
        producer = candidates[0]
        declarations = producer.findall('OutputPorts')
        require(len(declarations) == 1 and not declarations[0].attrib
                and all(row.tag == 'Item' and set(row.attrib) <= {'Guid','Name','DisplayName'} and not len(row) for row in declarations[0]), 'DECLARED_OUTPUT_REQUIRED')
        for element in (declarations[0], *declarations[0]): endpoint_contracts.whitespace(element)
        endpoint_contracts.unique(producer,'OutputPorts/Item',edge[1])
        require(len(producer.findall('ServiceOutputPorts')) <= 1
                and not any(row.get('Guid','').casefold() == edge[1].casefold() for row in producer.findall('ServiceOutputPorts/Item')), 'ORDINARY_PREDECESSOR_REQUIRED')
        known_kind = None
        if producer.getparent().tag == 'ServiceNodes':
            if edge[0] == boundary.GUID_INPUT_NODE:
                require(producer.get('VendorGuid') == boundary.VENDOR_INPUT_NODE
                        and producer.find('Component') is not None and producer.find('Component').get(beautify.XSI_TYPE) == 'TBGModelInputComponent', 'REAL_INPUT_NODE_REQUIRED')
                marker = native_read(producer, edge[1], marker=True)
                origin = native_read(node, edge[1], 'Input')
                require(marker['kind'] == origin['kind'], 'REAL_OUTPUT_KIND_MISMATCH')
                known_kind = origin['kind']
            else:
                require(edge[0] == boundary.GUID_VARS_NODE and producer.get('VendorGuid') == boundary.VENDOR_VARIABLES_NODE
                        and producer.get('OriginalVendorGuid') == boundary.VENDOR_VARIABLES_NODE and producer.get('Name') == 'VariablesNode'
                        and producer.find('Component/Engine') is not None
                        and producer.find('Component/Engine').get(beautify.XSI_TYPE) == 'TBGModelVariablesComponentEngine', 'NATIVE_SERVICE_PREDECESSOR_REQUIRED')
                origin = native_read(producer,edge[1])
                require(origin['kind'] == 'V' and origin['stream_status'] not in ('unproved','context-required'), 'NATIVE_SERVICE_PREDECESSOR_REQUIRED')
                known_kind = origin['kind']
        else:
            require(edge[0] not in beautify.SERVICE_IDS, 'NATIVE_SERVICE_PREDECESSOR_REQUIRED')
            # Existing authoritative output is the contract boundary. An
            # unchanged opaque/reference body need not expose raw sockets.
            # A positively proved native kind still cannot contradict it.
            try:
                known_kind = endpoint_contracts.socket_contract(producer,edge[1],allow_marker=producer.find('Component/Engine/ModelUnit/WorkFlow') is not None)['kind']
            except ValueError:
                pass
        require(known_kind is None or known_kind == info['kind'], 'REAL_OUTPUT_KIND_MISMATCH')
        info = {**authoritative, 'name':info['name']}
    require(info['stream_status'] not in ('unproved','context-required'),
            'DYNAMIC_TABLE_UNPROVED' if info['kind'] == 'T' else 'OUTPUT_SCHEMA_MISSING')
    items = emitted(info['kind'], info['items'])
    return {'kind':info['kind'], 'label':info['name'], 'name':info['name'],
            'socket':info['socket'], 'socket_item':info['socket_item'], 'items':items, 'emitted_items':items,
            'dynamic_variables':info['dynamic_variables'], 'schema_sha256':schema_hash(info['kind'],items),
            **{field:info[field] for field in ('schema_status','schema_verified','stream_status')}}


def evidence(info):
    return {field:info[field] for field in ('schema_sha256','schema_status','schema_verified','stream_status')} | {
        'schema_hash_basis':'projected metadata only; endpoint lineage and identity stream verified separately'}



def receiving(info, port, label):
    return boundary.build_full_socket_item(port, label, info['kind'], copy.deepcopy(info['items']),
                                           dynamic_variables=info.get('dynamic_variables', False))


def prove_integrations(plan, roots, mapping, moves, integrations):
    proofs = []; seen = set()
    for target in plan['modules']:
        if 'results' not in target:
            continue
        unit = mapping[target['id']]
        require(unit in integrations and plan.get('destination_placement', 'integration') == 'integration', 'NEW_INTEGRATION_REQUIRED')
        require(isinstance(target['results'], list) and len(target['results']) <= 4, 'OUTPUT_LIMIT')
        for row in target['results']:
            beautify.exact_keys(row, ['source_module', 'node', 'port', 'basis'], ['source_module', 'node', 'port', 'basis'])
            require(isinstance(row['basis'], str) and row['basis'].strip(), 'BASIS_REQUIRED')
            source = {'module': row['source_module'], 'node': row['node'], 'port': row['port']}
            require(all(isinstance(value, str) and value for value in source.values()), 'INVALID_ENDPOINT')
            require('/' not in row['node'] and moves.get((row['source_module'], row['node'])) == unit, 'MOVED_TARGET_ROOT_REQUIRED')
            key = (unit, row['source_module'], row['node'], row['port'])
            require(key not in seen, 'DUPLICATE_ENDPOINT'); seen.add(key)
            info = endpoint(roots, source)
            require(info['node'].find('Component/Engine/ModelUnit/WorkFlow') is not None, 'MATERIALIZED_MODEL_REQUIRED')
            integration = boundary.new_guid(plan['source_sha256'], 'module-integration', unit)
            port = boundary.new_guid(plan['source_sha256'], 'integration-result-port', *key)
            link = boundary.new_guid(plan['source_sha256'], 'integration-result-link', *key)
            proofs.append({**info, 'source': source, 'target_module': unit, 'integration': integration,
                           'port': port, 'link': link, 'basis': row['basis']})
    return proofs


def build_integrations(proofs, integrations):
    for proof in proofs:
        wrapper = integrations[proof['target_module']]
        inner = wrapper.find('Component/Engine/ModelUnit/WorkFlow')
        output = beautify.find_guid(inner, 'ServiceNodes', boundary.GUID_OUTPUT_NODE)
        api = beautify.etree.Element('Item', Guid=proof['port'], DisplayName=proof['label'])
        wrapper.find('OutputPorts').append(api); output.find('InputPorts').append(copy.deepcopy(api))
        wrapper.find('Component/OutputSockets').append(boundary.build_marker_socket_item(proof['port'], proof['label'], proof['kind'], proof['items']))
        output.find('Component/InputSockets').append(receiving(proof, proof['port'], proof['label']))
        inner.find('Links').append(beautify.link(proof['link'], proof['source']['node'], proof['source']['port'], boundary.GUID_OUTPUT_NODE, proof['port']))


def verify_integrations(state, actual):
    """Read actual ports, receiving sockets, and predecessors before inverse removal."""
    proofs = state['result_proofs']; reports = []
    targets = {state['module_map'][row['id']] for row in state['selected'].values() if 'results' in row}
    for target in targets:
        expected = [row for row in proofs if row['target_module'] == target]
        guid = boundary.new_guid(state['source_sha256'], 'module-integration', target)
        wrapper = beautify.find_guid(actual[target].find('WorkFlow'), 'Nodes', guid)
        require(wrapper is not None, 'INTEGRATION_MISSING')
        inner = wrapper.find('Component/Engine/ModelUnit/WorkFlow')
        output = beautify.find_guid(inner, 'ServiceNodes', boundary.GUID_OUTPUT_NODE)
        require(output is not None, 'OUTPUT_NODE_MISSING')
        port_ids = [row['port'] for row in expected]
        for owner, path in [(wrapper, 'OutputPorts'), (wrapper, 'Component/OutputSockets'), (output, 'InputPorts'), (output, 'Component/InputSockets')]:
            require([item.get('Guid') for item in owner.findall(path + '/Item')] == port_ids, 'UNDECLARED_OUTPUT')
        incoming = [(tag, link) for tag in ('Links', 'ServiceLinks') for link in inner.findall(tag + '/Item')
                    if link.find('TargetPort') is not None and link.find('TargetPort').get('NodeGuid') == boundary.GUID_OUTPUT_NODE
                    and link.find('TargetPort').get('PortGuid') != boundary.GUID_SVC_SYNC_IN]
        require(len(incoming) == len(expected) and all(tag == 'Links' for tag, _ in incoming)
                and {link.get('Guid') for _, link in incoming} == {row['link'] for row in expected}, 'AMBIGUOUS_PREDECESSOR')
        for row in expected:
            api = beautify.etree.Element('Item', Guid=row['port'], DisplayName=row['label'])
            for owner, path, expected_item in [(wrapper, 'OutputPorts', api), (output, 'InputPorts', api),
                    (wrapper, 'Component/OutputSockets', boundary.build_marker_socket_item(row['port'], row['label'], row['kind'], row['items'])),
                    (output, 'Component/InputSockets', receiving(row, row['port'], row['label']))]:
                require(beautify.normalized(beautify.find_guid(owner, path, row['port'])) == beautify.normalized(expected_item), 'ACTUAL_OUTPUT_CONTRACT')
            require(beautify.normalized(beautify.find_guid(inner, 'Links', row['link'])) == beautify.normalized(
                beautify.link(row['link'], row['source']['node'], row['source']['port'], boundary.GUID_OUTPUT_NODE, row['port'])), 'ACTUAL_OUTPUT_ROUTE')
            reports.append({'source': row['source'], 'new_output': {'module': target, 'node': guid, 'port': row['port']},
                            'kind': row['kind'], **evidence(row), 'link': row['link'], 'basis': row['basis']})
    return reports


def validate_requirements(roots, requirements):
    require(isinstance(requirements, list), 'REQUIREMENTS_LIST_REQUIRED')
    seen = set(); reports = []
    for row in requirements:
        beautify.exact_keys(row, ['id', 'source', 'visible_at', 'basis'], ['id', 'source', 'visible_at', 'basis'])
        require(isinstance(row['id'], str) and row['id'] and row['id'] not in seen, 'UNIQUE_REQUIREMENT_ID_REQUIRED')
        seen.add(row['id'])
        require(row['visible_at'] == 'module-root' and isinstance(row['basis'], str) and row['basis'].strip(), 'REQUIREMENT_BASIS_REQUIRED')
        info = endpoint(roots, row['source'])
        reports.append({'id':row['id'], 'source':copy.deepcopy(row['source']), 'kind':info['kind'],
                        'schema_item_count':len(info['items']), 'dynamic_variables':info['dynamic_variables'], **evidence(info)})
    return reports


def visible_route(roots, source):
    """Ascend only exact identity output seams; never traverse a calculation."""
    initial = endpoint(roots, source)
    cursor = dict(source); route = []; visited = set()
    while True:
        key = tuple(cursor.values()); require(key not in visited, 'CYCLIC_VISIBILITY_ROUTE'); visited.add(key)
        info = endpoint(roots, cursor)
        require(info['schema_sha256'] == initial['schema_sha256'] and info['kind'] == initial['kind'], 'OUTPUT_SCHEMA_CHANGED')
        require(initial['stream_status'] != 'dynamic-full-stream' or info['stream_status'] == 'dynamic-full-stream', 'OUTPUT_STREAM_CHANGED')
        if not info['scope']:
            return {'root_endpoint': cursor, 'route': route, 'kind': initial['kind'], **evidence(initial)}
        candidates = [link for link in info['workflow'].findall('Links/Item') if (edge := beautify.endpoints(link))
                      and edge[:2] == (cursor['node'].rpartition('/')[2], cursor['port']) and edge[2] == boundary.GUID_OUTPUT_NODE]
        require(candidates, 'MODULE_ROOT_RESULT_MISSING')
        successful = []
        for link in candidates:
            edge = beautify.endpoints(link); parent = info['scope']
            parent_scope, _, parent_guid = parent.rpartition('/')
            owner = beautify.find_guid(beautify.workflows(roots[cursor['module']])[parent_scope], 'Nodes', parent_guid)
            output = beautify.find_guid(info['workflow'], 'ServiceNodes', boundary.GUID_OUTPUT_NODE)
            api = beautify.find_guid(owner, 'OutputPorts', edge[3])
            if api is None or output is None:
                continue
            predecessors = [item for tag in ('Links', 'ServiceLinks') for item in info['workflow'].findall(tag + '/Item')
                            if item.find('TargetPort') is not None and item.find('TargetPort').get('NodeGuid') == boundary.GUID_OUTPUT_NODE
                            and item.find('TargetPort').get('PortGuid') == edge[3]]
            expected = receiving(info, edge[3], api.get('DisplayName') or api.get('Name') or edge[3])
            actual = beautify.find_guid(output, 'Component/InputSockets', edge[3])
            if len(predecessors) != 1 or beautify.normalized(actual) != beautify.normalized(expected):
                continue
            successful.append((link, {'module': cursor['module'], 'node': parent, 'port': edge[3]}))
        require(successful, 'IDENTITY_OUTPUT_ROUTE_UNPROVED')
        # A result may have several legitimate aliases. Prefer the route whose
        # continuation reaches ROOT; a local dead-end alias must not mask it.
        for link, target in successful:
            try:
                continuation = visible_route(roots, target)
            except ValueError:
                continue
            step = {'module': cursor['module'], 'scope': info['scope'], 'link': link.get('Guid'), 'from': cursor, 'to': target}
            return {**continuation, 'route': route + [step] + continuation['route'], 'kind': initial['kind'], **evidence(initial)}
        raise ValueError('RESULT_MODULE_ROOT_RESULT_MISSING')


def stage_lineage(state, index, stage):
    plan_path = Path(state['work']) / stage['plan_snapshot']
    require(beautify.file_hash(plan_path) == stage['plan_sha256'], 'STALE_LINEAGE_PLAN')
    plan = json.loads(plan_path.read_text(encoding='utf8'))
    if not plan.get('boundary_splits'):
        return []
    import boundary_split
    source_path = Path(state['source']) if not index else Path(state['work']) / state['stages'][index - 1]['snapshot']
    require(beautify.file_hash(source_path) == stage['source_sha256'] == plan['source_sha256'], 'STALE_LINEAGE_SOURCE')
    split = boundary_split.validate(source_path, {'operation': 'boundary_split', 'source_sha256': plan['source_sha256'], 'boundary_splits': plan['boundary_splits']})
    lineage = [endpoint for proof in split['proofs'] for endpoint in boundary_split.report(proof)['boundary_endpoints']]
    claims = stage['result'].get('boundary_splits', [])
    require(isinstance(claims, list) and all(isinstance(proof, dict) and isinstance(proof.get('boundary_endpoints'), list) for proof in claims), 'SPLIT_ENDPOINT_RECEIPT_CHANGED')
    claimed = [endpoint for proof in claims for endpoint in proof['boundary_endpoints']]
    require(claimed == lineage, 'SPLIT_ENDPOINT_RECEIPT_CHANGED')
    return lineage


def check_requirements(state, roots):
    import decisions
    requirements = state['contract'].get('required_results', [])
    if not requirements:
        return []
    originals = beautify.load(state['source'])[2]
    reports = []; lineage_cache = {}; design_cache = {}
    for requirement in requirements:
        original = requirement['source']; current = dict(original)
        evidence = {'id': requirement['id'], 'original_endpoint': original, 'visible_at': requirement['visible_at'], 'basis': requirement['basis']}
        try:
            original_info = endpoint(originals, original)
            for index, stage in enumerate(state['stages']):
                if index not in design_cache:
                    design_path = Path(state['work']) / stage['design_snapshot']
                    require(beautify.file_hash(design_path) == stage['design_sha256'], 'STALE_ENDPOINT_DESIGN')
                    design = json.loads(design_path.read_text(encoding='utf8'))
                    require(design['source_sha256'] == stage['source_sha256'], 'STALE_ENDPOINT_DESIGN')
                    design_cache[index] = {row['case_id']: row['expected_location'] for row in design['ledger']}
                if index not in lineage_cache:
                    try:
                        lineage_cache[index] = (stage_lineage(state, index, stage), None)
                    except ValueError as error:
                        lineage_cache[index] = ([], str(error))
                lineage, error = lineage_cache[index]
                if error:
                    raise ValueError(error)
                replacements = [row['to'] for row in lineage
                                if row['from'] == {**current, 'direction': 'Output'}]
                require(len(replacements) <= 1, 'AMBIGUOUS_SPLIT_ENDPOINT')
                if replacements:
                    current = {key: replacements[0][key] for key in ('module', 'node', 'port')}
                    continue
                case = decisions.case_id('package', current['module'], current['node'], 'workflow')
                target = design_cache[index].get(case)
                require(target is not None, 'ORIGINAL_ENDPOINT_REMOVED')
                current = {'module': target['module'], 'node': target['id'], 'port': current['port']}
            current_info = endpoint(roots, current)
            require(current_info['kind'] == original_info['kind'] and current_info['schema_sha256'] == original_info['schema_sha256']
                    and current_info['dynamic_variables'] == original_info['dynamic_variables']
                    and current_info['stream_status'] == original_info['stream_status'], 'ORIGINAL_OUTPUT_CHANGED')
            reports.append({**evidence, 'current_endpoint': current, 'valid': True, **visible_route(roots, current)})
        except ValueError as error:
            reports.append({**evidence, 'current_endpoint': current, 'valid': False, 'reason': str(error)})
    return reports
