"""Source-bound consumer obligations, proved against actual stage payloads/routes."""
import copy
import json
from pathlib import Path

import beautify
import boundary
import boundary_split
import carrier_projection as carrier
import transport


def require(value, reason):
    carrier.require(value, reason)


def validate(source, goal, quality_goal):
    beautify.exact_keys(goal, ['source_sha256', 'sources', 'max_ports', 'source_structure_policy', 'mode', 'demand_map'], ['source_sha256', 'sources', 'max_ports'])
    require('source_structure_policy' not in goal or goal['source_structure_policy'] == 'verified', 'SOURCE_STRUCTURE_POLICY_REQUIRED')
    require(goal['source_sha256'] == beautify.file_hash(source), 'GOAL_STALE_BASELINE')
    require(type(goal['max_ports']) is int and goal['max_ports'] == 4, 'GOAL_PORT_LIMIT')
    require(not quality_goal.get('require_port_limit'), 'PHYSICAL_AND_CONSUMER_GOALS_CONFLICT')
    require(isinstance(goal['sources'], list) and goal['sources'], 'GOAL_SOURCES_REQUIRED')
    roots = beautify.load(source)[2]; seen = set()
    for row in goal['sources']:
        beautify.exact_keys(row, ['module', 'id', 'fallback_basis'], ['module', 'id', 'fallback_basis'])
        require(all(isinstance(v, str) and v for v in row.values()) and row['module'] in roots
                and (goal.get('source_structure_policy') == 'verified' or '/' not in row['id'])
                and (row['module'], row['id']) not in seen, 'GOAL_SOURCE_IDENTITY')
        seen.add((row['module'], row['id']))
        scope, _, guid = row['id'].rpartition('/')
        flow = beautify.workflows(roots[row['module']]).get(scope)
        node = beautify.find_guid(flow, 'Nodes', guid) if flow is not None else None
        require(node is not None and node.find(carrier.INNER) is not None and len(node.findall('OutputPorts/Item')) > 4, 'GOAL_WIDE_SOURCE_REQUIRED')

    require('mode' not in goal or goal['mode'] == 'exact_consumer_fallback', 'GOAL_MODE_REQUIRED')
    if goal.get('mode') == 'exact_consumer_fallback':
        fresh = carrier.plan_exact_consumer(source, goal['sources'])
        require(goal.get('demand_map') == fresh['consumer_interface_goal']['demand_map'], 'GOAL_DEMAND_MAP_CHANGED')
    else:
        require('demand_map' not in goal, 'GOAL_MODE_REQUIRED')


def actual_nodes(roots):
    result = {}
    for module, root in roots.items():
        for scope, flow in beautify.workflows(root).items():
            for node in flow.findall('Nodes/Item'):
                key = module, beautify.scoped(scope, node.get('Guid'))
                require(key not in result, 'ACTUAL_SOURCE_AMBIGUOUS')
                result[key] = node
    return result


def api_payload(node, inputs=False):
    paths = ('InputPorts', 'Component/InputSockets') if inputs else (
        'OutputPorts', 'Component/OutputSockets', 'ServiceInputPorts', 'ServiceOutputPorts',
        'Component/ServiceInputSockets', 'Component/ServiceOutputSockets')
    return [beautify.normalized(node.find(path)) for path in paths]


def declarations(node):
    return {key: value for key, value in node.attrib.items() if key not in ('DisplayName', 'GenerateNodeTitle')}


def source_manifest(source, goal):
    """Capture actual initial API obligations; uncertain privacy stays protected.

    The existing private-consumer proof sees all package XML and distinguishes
    outer reuse/observations from intact child catalogs. mvInternal alone does
    not establish external publication; it conservatively retains the API here.
    """
    import dependencies
    import input_internalization as internal
    _, data, roots = beautify.load(source)
    extra = {name: beautify.parse_xml(payload) for name, payload in data.items()
             if name.lower().endswith('.xml') and not name.endswith('/Unit.xml')}
    index = dependencies.build(roots, extra); manifest = {}
    import boundary_split
    documents = [*roots.values(), *extra.values()]
    with boundary_split._IdentityUseIndex(documents) as identity_index:
        for key, node in actual_nodes(roots).items():
            if not any(key[0] == row['module'] and (key[1] == row['id'] or key[1].startswith(row['id'] + '/')) for row in goal['sources']): continue
            try:
                internal.private_consumer(node, *key, index, documents=documents, _identity_index=identity_index)
                protected, reason = False, 'fresh private materialized boundary; no outer reuse or unknown observation'
            except ValueError as error:
                protected, reason = True, 'conservative original API preservation: ' + str(error)
            obligations = [{'dependency_type': row['dependency_type'], 'status': row['status'], 'xml_path': row['xml_path']}
                           for row in index['observations'] if any(target.get('module') == key[0] and target.get('id') == key[1]
                               and target.get('kind') == 'workflow' for target in row['targets'])
                           or row['status'] != 'resolved' and row['consumer'].get('module') == key[0] and row['consumer'].get('id') == key[1]]
            manifest[key] = {'node': node, 'protected': protected, 'basis': reason, 'inputs': api_payload(node, True), 'obligations': obligations}
    return manifest


def check_manifest(manifest, locations, roots, input_changes):
    nodes = actual_nodes(roots)
    for key, entry in manifest.items():
        node = nodes.get(locations[key]); original = entry['node']
        require(node is not None and declarations(node) == declarations(original), 'SOURCE_API_IDENTITY_OR_DECLARATION_CHANGED')
        require(api_payload(node) == api_payload(original), 'SOURCE_OUTPUT_OR_SERVICE_API_CHANGED')
        inputs = api_payload(node, True)
        if entry['protected'] or key not in input_changes:
            require(inputs == entry['inputs'], 'SOURCE_INPUT_API_CHANGED_WITHOUT_PRIVATE_PROOF')
        else:
            require(not entry['protected'], 'SOURCE_PUBLIC_INPUT_API_CHANGED')
        entry['inputs'] = inputs


def manifest_report(manifest, locations, source_key):
    return [{'module': module, 'id': identity, 'current_location': list(locations[module, identity]),
             'protected_input_api': entry['protected'], 'basis': entry['basis'],
             'context_obligations': entry['obligations'],
             'original_declarations': {key: value for key, value in declarations(entry['node']).items()
                                       if key in ('Guid', 'GlobalNodeID', 'Visibility', 'AccessModifier', 'Name', 'PublishedName', 'IsDerivedVendor')},
             'original_input_ports': len(entry['node'].findall('InputPorts/Item')),
             'original_output_ports': len(entry['node'].findall('OutputPorts/Item')),
             'original_service_input_ports': len(entry['node'].findall('ServiceInputPorts/Item')),
             'original_service_output_ports': len(entry['node'].findall('ServiceOutputPorts/Item'))}
            for (module, identity), entry in manifest.items()
            if module == source_key[0] and (identity == source_key[1] or identity.startswith(source_key[1] + '/'))]


def compute_payload(node):
    clone = copy.deepcopy(node.find('Component'))
    # Editorial can renew prose, labels and positions; executable configuration,
    # full APIs, catalogs, events and service bindings are still compared exactly.
    for element in list(clone.iter()):
        if element.tag == 'Position' or element.tag == 'Annotations' and element.getparent().tag == 'WorkFlow':
            element.getparent().remove(element)
        elif element.tag == 'Item' and element.getparent().tag in ('Nodes', 'ServiceNodes'):
            for key in ('DisplayName', 'GenerateNodeTitle'): element.attrib.pop(key, None)
    return beautify.normalized(clone)


def original_route_key(module, route):
    """Link Guids identify deliveries only inside their original workflow."""
    return (module, route['scope'], route['link'].get('Guid'), route['edge'][2], route['edge'][3])


def original_delivery(module, route):
    service = route['edge'][2] == boundary.GUID_OUTPUT_NODE
    return {'target': (module, route['scope'] if service else beautify.scoped(route['scope'], route['edge'][2])),
            'link': route['link'].get('Guid'), 'port': route['edge'][3],
            **({'service': boundary.GUID_OUTPUT_NODE} if service else {})}


def resolved_delivery(use, locations, root_locations):
    original_module, identity = use['target']
    if use.get('service') and not identity:
        module, target_id = root_locations.get(original_module, original_module), ''
    else:
        module, target_id = locations.get(tuple(use['target']), tuple(use['target']))
    if use.get('service'):
        scope, guid = target_id, use['service']
    else:
        scope, _, guid = target_id.rpartition('/')
    return module, scope, use['link'], guid, use['port']


def evolve_deliveries(deliveries, locations, root_locations, inputs, splits, closed=()):
    """Rewrite only a fresh proof's exact CURRENT delivery, preserving fanout."""
    additions = {}
    def target_key(location):
        matches = sorted(key for key, current in locations.items() if current == location)
        if matches: return matches[0]
        additions[location] = location
        return location
    for key, uses in deliveries.items():
        changed = []
        for use in uses:
            actual = resolved_delivery(use, locations, root_locations)
            replacement = None
            for proof in inputs:
                for row in proof['inputs']:
                    expected = (proof['module'], proof['scope'], row['link'].get('Guid'), proof['consumer_guid'], row['input'])
                    if actual != expected: continue
                    require(replacement is None, 'INPUT_CURRENT_DELIVERY_AMBIGUOUS')
                    replacement = []
                    for link in row['uses']:
                        edge = beautify.endpoints(link); service = edge[2] == boundary.GUID_OUTPUT_NODE
                        location = (proof['module'], proof['consumer'] if service else beautify.scoped(proof['consumer'], edge[2]))
                        replacement.append({'target': target_key(location), 'link': link.get('Guid'), 'port': edge[3],
                                            **({'service': boundary.GUID_OUTPUT_NODE} if service else {})})
            for proof in splits:
                if use.get('service'): continue
                if (actual[0], beautify.scoped(actual[1], actual[3])) != (proof['module'], proof['id']): continue
                owner = proof['api_owners']['Input'].get(actual[4])
                matches = [(link, part) for link, direction, part in proof['outer_links'] if direction == 'Input'
                           and actual == (proof['module'], proof['scope'], link.get('Guid'), proof['node'].get('Guid'), beautify.endpoints(link)[3])]
                require(owner is not None and len(matches) == 1 and matches[0][1] is owner and replacement is None,
                        'SPLIT_CURRENT_INPUT_OWNER_UNPROVED')
                location = (proof['module'], beautify.scoped(proof['scope'], owner['guid']))
                replacement = [{**use, 'target': target_key(location)}]
            for proof in closed:
                for row in proof['input_routes']:
                    expected = (proof['module'], proof['scope'], row['outer_link'], proof['guid'], row['input'])
                    if actual != expected: continue
                    require(replacement is None, 'CLOSED_CONTEXT_CURRENT_DELIVERY_AMBIGUOUS')
                    replacement = [{'target': target_key((proof['module'], inner['original_target'])),
                                    'link': inner['link'], 'port': inner['bypassed_endpoints'][3]}
                                   for inner in row['inner_uses']]
                    require(replacement, 'CLOSED_CONTEXT_CURRENT_FANOUT_LOST')
            changed.extend([use] if replacement is None else replacement)
        require(changed, 'CURRENT_DELIVERY_FANOUT_LOST')
        deliveries[key] = changed
    return additions


def actual_interfaces(roots, proofs, locations=None, editorial_annotations=None, internalized=None, manifest=None, root_locations=None):
    """Walk actual full-table seams backwards; ordinary computation is a barrier."""
    import modules
    all_nodes = actual_nodes(roots)
    globals_index = carrier.identity_definitions(roots)
    workflows = {module: beautify.workflows(root) for module, root in roots.items()}
    locations = locations or {}
    editorial_annotations = editorial_annotations or {}
    internalized = internalized or {}
    root_locations = root_locations or {}

    def locate(module, identity):
        return locations.get((module, identity), (module, identity))

    def receiver(owner, port, schema):
        socket = beautify.find_guid(owner, 'Component/InputSockets', port)
        require(socket is not None and socket.get('SocketDefVendorGuid') == boundary.SOCKET_DEF['T', 'in'], 'ACTUAL_FULL_T_RECEIVER')
        ds = socket.find('Socket/DataSource')
        require(ds is not None and ds.get('SyncThroughColumns') == 'true', 'ACTUAL_FULL_T_RECEIVER')
        columns = boundary.project_table_columns(ds.findall('ColumnDefs/Item'))
        require([beautify.normalized(c) for c in columns] == [beautify.normalized(c) for c in schema], 'ACTUAL_SCHEMA_CHANGED')

    reports = []
    for proof in proofs:
        source_key = locate(proof['module'], proof['id'])
        actual_source = all_nodes.get(source_key)
        require(actual_source is not None, 'ACTUAL_SOURCE_IDENTITY')
        original_identity = proof['source_identity']['value']
        if manifest is None:
            actual_identity = carrier.resolve_source_identity(roots, source_key[0], source_key[1])
            require(carrier.identity_key(actual_identity['value']) == carrier.identity_key(original_identity), 'ACTUAL_SOURCE_IDENTITY')
            require(compute_payload(actual_source) == compute_payload(proof['source']), 'ACTUAL_SOURCE_COMPUTE_OR_CONTROL_CHANGED')
        else:
            # This is original-object lineage, not native reference resolution.
            # A whole implicit ROOT source may move with its wired carriers;
            # its Guid and absent GlobalNodeID remain exactly as authored.
            require(actual_source.get('Guid') == proof['source'].get('Guid')
                    and actual_source.get('GlobalNodeID') == proof['source'].get('GlobalNodeID'), 'ACTUAL_SOURCE_IDENTITY')
        for direction in (('Input', 'Output') if manifest is None else ('Output',)):
            require(beautify.normalized(actual_source.find(direction + 'Ports')) == beautify.normalized(proof['source'].find(direction + 'Ports')), 'ACTUAL_SOURCE_API_CHANGED')
        source_global = original_identity
        source_aliases = {carrier.identity_key(source_global)} if source_global is not None else set()
        if not proof['scope']: source_aliases.add(carrier.identity_key(proof['id']))
        require(not any(node.find('Component/Engine') is not None
                        and node.find('Component/Engine').get(beautify.XSI_TYPE) == 'TBGReferenceNodeComponentEngine'
                        and carrier.identity_key(node.find('Component/Engine').get('GlobalNodeID')) in source_aliases for node in all_nodes.values()), 'FULL_SOURCE_REFERENCE_REMAINS')
        carrier_keys = {group['guid']: locate(proof['module'], beautify.scoped(proof['scope'], group['guid'])) for group in proof['groups']}
        for group in proof['groups']:
            if manifest is not None:
                key = carrier_keys[group['guid']]
                require(key[0] == source_key[0] and key[1].rpartition('/')[0] == source_key[1].rpartition('/')[0],
                        'ACTUAL_SOURCE_AND_CARRIERS_MUST_SHARE_SCOPE')
            actual = all_nodes.get(carrier_keys[group['guid']])
            require(actual is not None and actual.get('GlobalNodeID') == group['global'], 'ACTUAL_CARRIER_CONTRACT')
            # A carrier's visible name may be edited; its exact API and native
            # identity routes remain the source-bound generated contract.
            expected = copy.deepcopy(group['node']); expected.set('DisplayName', actual.get('DisplayName'))
            if actual.get('GenerateNodeTitle') is None: expected.attrib.pop('GenerateNodeTitle', None)
            if group['global'] in editorial_annotations:
                original = expected.find(carrier.INNER + '/Annotations')
                original.getparent().replace(original, copy.deepcopy(editorial_annotations[group['global']]))
            require(boundary_split.normalized(actual) == boundary_split.normalized(expected), 'ACTUAL_CARRIER_CONTRACT')

        def upstream(module, scope, guid, port, schema, seen, traversed):
            key = (module, scope, guid, port)
            require(key not in seen and len(seen) < 128, 'ACTUAL_ROUTE_CYCLE_OR_LIMIT')
            seen = seen | {key}
            wf = workflows[module][scope]
            if guid == boundary.GUID_INPUT_NODE:
                require(scope, 'ACTUAL_ROOT_INPUT_BARRIER')
                outer_scope, _, outer_guid = scope.rpartition('/')
                owner = all_nodes[module, scope]
                receiver(owner, port, schema)
                candidates = [link for link in workflows[module][outer_scope].findall('Links/Item')
                              if (edge := beautify.endpoints(link)) and edge[2:] == (outer_guid, port)]
                require(len(candidates) == 1, 'ACTUAL_INPUT_ROUTE_CARDINALITY')
                edge = beautify.endpoints(candidates[0])
                return upstream(module, outer_scope, edge[0], edge[1], schema, seen, traversed)
            node = beautify.find_guid(wf, 'Nodes', guid)
            require(node is not None, 'ACTUAL_ROUTE_NODE_MISSING')
            if (module, beautify.scoped(scope, guid)) == source_key:
                require(port == current_port and current_carrier in traversed, 'ACTUAL_SOURCE_PORT_OR_CARRIER_CHANGED')
                require([beautify.normalized(c) for c in transport.table_schema(node, port)] == [beautify.normalized(c) for c in schema], 'ACTUAL_SOURCE_SCHEMA_CHANGED')
                return
            engine = node.find('Component/Engine')
            require(engine is not None, 'ACTUAL_ROUTE_ENGINE_MISSING')
            if engine.get(beautify.XSI_TYPE) == 'TBGReferenceNodeComponentEngine':
                targets = globals_index.get(carrier.identity_key(engine.get('GlobalNodeID')), [])
                require(len(targets) == 1 and targets[0]['kind'] == 'workflow'
                        and (targets[0]['module'], targets[0]['id']) in all_nodes, 'ACTUAL_REFERENCE_TARGET')
                target_module, target_id = targets[0]['module'], targets[0]['id']; producer = all_nodes[target_module, target_id]
                expected = modules.reference(producer, guid)
                expected.find('Component/Engine').set('GlobalNodeID', engine.get('GlobalNodeID'))
                for field in ('DisplayName', 'GenerateNodeTitle'):
                    if node.get(field) is not None: expected.set(field, node.get(field))
                require(boundary_split.normalized(node) == boundary_split.normalized(expected)
                        and 1 <= len(node.findall('OutputPorts/Item')) <= 4, 'ACTUAL_NARROW_REFERENCE')
                bindings = [link for link in wf.findall('ServiceLinks/Item') if (edge := beautify.endpoints(link)) and edge[2] == guid]
                require(len(bindings) == 1 and beautify.normalized(bindings[0]) == beautify.normalized(
                    carrier.reference_binding(producer, node, bindings[0].get('Guid'))), 'ACTUAL_REFERENCE_BINDING')
                target_scope, _, target_guid = target_id.rpartition('/')
                return upstream(target_module, target_scope, target_guid, port, schema, seen, traversed)
            inner = node.find(carrier.INNER)
            require(inner is not None, 'ACTUAL_COMPUTATION_BARRIER')
            if (module, beautify.scoped(scope, guid)) == carrier_keys[current_carrier]:
                traversed = traversed | {current_carrier}
            output = beautify.find_guid(inner, 'ServiceNodes', boundary.GUID_OUTPUT_NODE)
            require(output is not None, 'ACTUAL_OUTPUT_NODE_MISSING'); receiver(output, port, schema)
            links = [link for link in inner.findall('Links/Item') if (edge := beautify.endpoints(link))
                     and edge[2:] == (boundary.GUID_OUTPUT_NODE, port)]
            require(len(links) == 1, 'ACTUAL_OUTPUT_ROUTE_CARDINALITY')
            edge = beautify.endpoints(links[0])
            return upstream(module, beautify.scoped(scope, guid), edge[0], edge[1], schema, seen, traversed)

        for route in proof['routes']:
            current_port = route['edge'][1]
            current_carrier = route['reference']['group']['guid']
            schema = transport.table_schema(proof['source'], current_port)
            uses = internalized.get(original_route_key(proof['module'], route), [original_delivery(proof['module'], route)])
            require(uses, 'ACTUAL_CURRENT_DELIVERY_REQUIRED')
            for use in uses:
                module, scope, link_id, guid, port = resolved_delivery(use, locations, root_locations)
                flow = workflows.get(module, {}).get(scope)
                require(flow is not None, 'ACTUAL_CURRENT_SCOPE_MISSING')
                target = beautify.find_guid(flow, 'ServiceNodes' if use.get('service') else 'Nodes', guid)
                expanded = uses != [original_delivery(proof['module'], route)]
                require(target is not None, 'ACTUAL_INNER_TARGET_MISSING' if expanded else 'ACTUAL_CONSUMER_MISSING')
                links = [link for link in flow.findall('Links/Item') if link.get('Guid') == link_id]
                require(len(links) == 1 and beautify.endpoints(links[0]) is not None
                        and beautify.endpoints(links[0])[2:] == (guid, port), 'ACTUAL_INNER_USE_COVERAGE' if expanded else 'ACTUAL_CONSUMER_COVERAGE')
                # Original computation mappings remain exact through every fresh
                # inverse. Only new infrastructure seams require full identity T.
                edge = beautify.endpoints(links[0])
                upstream(module, scope, edge[0], edge[1], schema, set(), set())
        covered = []
        def unchanged_subtree(node, location):
            covered.append([source_key[0], location])
            inner = node.find(carrier.INNER)
            if inner is not None:
                for child in inner.findall('Nodes/Item'):
                    unchanged_subtree(child, beautify.scoped(location, child.get('Guid')))
        if manifest is None:
            unchanged_subtree(proof['source'], source_key[1])
        else:
            entry = manifest[proof['module'], proof['id']]
            # Only the registered source API is an alternative. Private wide
            # inputs and every descendant/new group keep ordinary port caps.
            if len(actual_source.findall('InputPorts/Item')) <= 4 or entry['protected']:
                covered.append(list(source_key))
        reports.append({'module': proof['module'], 'source': proof['id'], 'current_source': list(source_key),
                        'carriers': [list(key) for key in carrier_keys.values()],
                        'covered_physical_nodes': covered,
                        'consumer_count': len(proof['routes']),
                        'current_delivery_count': sum(len(internalized.get(original_route_key(proof['module'], route), [original_delivery(proof['module'], route)])) for route in proof['routes']),
                        'consumer_interface_goal_satisfied': True,
                        'physical_split': False, 'retained_physical_output_ports': len(actual_source.findall('OutputPorts/Item')),
                        **({'source_structure_policy': 'verified',
                            'public_api_manifest': manifest_report(manifest, locations, (proof['module'], proof['id'])),
                            'preserved_public_wide_inputs': len(actual_source.findall('InputPorts/Item')) if entry['protected'] and len(actual_source.findall('InputPorts/Item')) > 4 else 0}
                           if manifest is not None else {})})
    return reports


def stage_delivery_context(state, stage, index):
    """Canonical managed lineage, shared by both independent proof paths."""
    original=Path(state['source']); context=original.parent
    require(original.is_absolute() and original.resolve()==original and state.get('source_root')==str(context)
            and isinstance(state.get('run_id'),str) and state['run_id'], 'GOAL_STAGE_DELIVERY_LINEAGE_CHANGED')
    managed=lambda number:context/('.package-beautify-'+state['run_id']+'-'+str(number)+'.lgp')
    require(stage.get('number')==index+1 and stage.get('source')==str(original if index==0 else managed(index))
            and stage.get('output')==str(managed(index+1)) and managed(index+1).parent==context
            and managed(index+1).resolve()==managed(index+1), 'GOAL_STAGE_DELIVERY_LINEAGE_CHANGED')
    return context


class _HistoricalContext:
    """Successful native facts only, owned by one contracted stage invocation.

    The inverse and the independent full design audit have separate entries.
    No parsed trees, route conclusions, failures or current-output facts enter
    this context. Every access revalidates the complete immutable prefix.
    """
    def __init__(self, state, inputs=()):
        self.inputs = tuple(Path(path).resolve() for path in inputs)
        self.facts = {}
        self.pin = self._fingerprint(state)

    def _fingerprint(self, state):
        import run_manager
        authority = {key: state.get(key) for key in (
            'version', 'run_id', 'work', 'source', 'source_root', 'source_identity',
            'implementation', 'dependencies', 'contract', 'contract_sha256', 'status', 'stages', 'evidence')}
        disk = run_manager.load(state['work'])
        require(authority == {key: disk.get(key) for key in authority}, 'STALE_HISTORY: run authority changed')
        work = Path(state['work']); original = Path(state['source'])
        require(work.is_absolute() and work.resolve() == work and original.is_absolute()
                and original.resolve() == original and str(original.parent) == state['source_root']
                and not work.is_relative_to(original.parent), 'STALE_HISTORY: canonical context changed')
        source_identity = run_manager.identity(original)
        require(source_identity == state['source_identity'], 'STALE_HISTORY: original source changed')
        implementation = run_manager.implementation_hash()
        require(implementation == state['implementation'], 'STALE_HISTORY: implementation changed')
        require(run_manager.contract_digest(state['contract']) == state['contract_sha256'], 'STALE_HISTORY: contract changed')
        initial = run_manager.validate_evidence(state, 'contract.json')
        require(json.loads(initial.read_text(encoding='utf8')) == state['contract'], 'STALE_HISTORY: initial contract changed')
        files = []
        for index, stage in enumerate(state['stages']):
            context = stage_delivery_context(state, stage, index)
            run_manager.validate_stage_evidence(state, stage)
            require(stage['status'] == 'verified', 'STALE_HISTORY: unverified prefix')
            run_manager.owned(state, stage)
            source = original if index == 0 else work / state['stages'][index - 1]['snapshot']
            snapshot = work / stage['snapshot']
            require(beautify.file_hash(source) == stage['source_sha256'], 'STALE_HISTORY: chain changed')
            design = run_manager.validate_evidence(state, stage['design_snapshot'], stage['design_sha256'])
            live_plan = Path(stage['plan'])
            require(live_plan.is_absolute() and live_plan.resolve() == live_plan
                    and beautify.file_hash(live_plan) == stage['plan_sha256'], 'STALE_HISTORY: live plan changed')
            for path in (source, snapshot):
                # Reference discovery is metadata-only; ordinary data files use
                # the same bounded availability/hash policy as managed runs.
                files.append((str(path), run_manager.evidence_identity(path),
                              run_manager.dependencies(path, _context=context)))
            files.extend((str(path), run_manager.evidence_identity(path)) for path in (live_plan, design))
        files.extend((str(path), run_manager.evidence_identity(path)) for path in self.inputs)
        return copy.deepcopy((authority, run_manager.directory_identity(work), source_identity,
                              implementation, run_manager.dependencies(original), files))

    def fresh(self, state):
        require(self._fingerprint(state) == self.pin, 'STALE_HISTORY: historical authority changed')

    def report(self, state, index, kind, compute, variant=None):
        self.fresh(state)
        key = index, kind, variant
        if key in self.facts:
            return copy.deepcopy(self.facts[key])
        result = compute()
        self.fresh(state)
        successful = (result.get('structural_verification') == 'passed' or result.get('valid') is True
                      if kind == 'inverse' else result.get('correctness_valid') is True
                      and result.get('topology_comparison', {}).get('valid') is True)
        if successful:
            self.facts[key] = copy.deepcopy(result)
        return result


def _historical_report(context, state, index, kind, compute, variant=None):
    return compute() if context is None else context.report(state, index, kind, compute, variant)


def check(state, roots, *, _forwarding_lineage=False, _history_context=None):
    import run_manager
    require(run_manager.contract_digest(state['contract']) == state['contract_sha256'], 'GOAL_CONTRACT_CHANGED')
    goal = state['contract'].get('consumer_interface_goal')
    if 'contract.json' in state.get('evidence', {}):
        initial = run_manager.validate_evidence(state, 'contract.json')
        require(json.loads(initial.read_text(encoding='utf8')) == state['contract'], 'GOAL_INITIAL_CONTRACT_CHANGED')
    if goal is None: return {'references': [], 'forwardings': [], 'interfaces': []} if _forwarding_lineage else []
    require(isinstance(goal, dict), 'GOAL_OBJECT_REQUIRED')
    require(goal.get('source_structure_policy') != 'verified' or 'contract.json' in state.get('evidence', {}), 'GOAL_INITIAL_CONTRACT_REQUIRED')
    validate(state['source'], goal, state['contract']['quality_goal'])
    requested = {(row['module'], row['id']): row['fallback_basis'] for row in goal['sources']}
    manifest = source_manifest(state['source'], goal) if goal.get('source_structure_policy') == 'verified' else None
    proofs = []; origins = {key: key for key in manifest or {}}; found = set(); internalized = {}
    # Exact original ordinary-node locations, advanced only by verified ledgers.
    original_locations = {key: key for key in actual_nodes(beautify.load(state['source'])[2])}
    created_locations = {}
    reference_births = []; forwarding_births = []
    root_locations = {module: module for module in roots}
    import decisions
    import public_api
    for index, stage in enumerate(state['stages']):
        plan_path = Path(state['work']) / stage['plan_snapshot']
        require(beautify.file_hash(plan_path) == stage['plan_sha256'], 'GOAL_STAGE_PLAN_CHANGED')
        plan = json.loads(plan_path.read_text(encoding='utf8'))
        require(isinstance(plan, dict), 'GOAL_STAGE_PLAN_REQUIRED')
        source = state['source'] if index == 0 else str(Path(state['work']) / state['stages'][index - 1]['snapshot'])
        snapshot = Path(state['work']) / stage['snapshot']
        require(beautify.file_hash(source) == stage['source_sha256'] == plan['source_sha256']
                and beautify.file_hash(snapshot) == stage['identity']['sha256'], 'GOAL_STAGE_CHAIN_CHANGED')
        historical = {}
        if manifest is not None:
            actual_context=stage_delivery_context(state,stage,index)
            if plan['operation'] in ('structure','modules','archive'): historical = {'_delivery_context':actual_context}
        verified = _historical_report(_history_context, state, index, 'inverse',
            lambda: run_manager.implementation(plan['operation']).verify(source, snapshot, public_api.plan(plan), **historical),
            str(historical.get('_delivery_context')))
        require(verified.get('structural_verification') == 'passed' if plan['operation'] == 'structure' else verified.get('valid') is True, 'GOAL_STAGE_INVERSE_FAILED')
        if plan.get('reference_output_forwardings'):
            import reference_forwarding
            require(manifest is not None, 'REFERENCE_FORWARDING_VERIFIED_POLICY_REQUIRED')
            reference_forwarding.require_births(verified['reference_output_forwardings'], reference_births)
            reference_forwarding.evaluate_transit(public_api.plan(plan), beautify.load(source)[2],
                                                   beautify.load(snapshot)[2], state['contract']['quality_goal'])
            require(stage['result'].get('reference_output_forwardings') == verified['reference_output_forwardings'], 'REFERENCE_FORWARDING_RECEIPT_CHANGED')
        if any(isinstance(row, dict) and 'callers' in row for row in plan.get('catalog_relocations', [])):
            require(stage['result'].get('catalog_families') == verified.get('catalog_families'), 'CATALOG_FAMILY_RECEIPT_CHANGED')
        if plan.get('source_restructures'):
            require(manifest is not None and stage['result'].get('source_restructures') == verified.get('source_restructures'),
                    'SOURCE_RESTRUCTURE_RECEIPT_CHANGED')
        design_path = Path(state['work']) / stage['design_snapshot']
        require(beautify.file_hash(design_path) == stage['design_sha256'], 'GOAL_STAGE_DESIGN_CHANGED')
        design = json.loads(design_path.read_text(encoding='utf8'))
        input_changes = set(); input_candidate = None; split_candidate = None; closed_candidate = None
        if manifest is not None:
            step = next((row for row in state['contract']['steps'] if row['id'] == stage.get('step_id')), None)
            receipt = stage.get('design_check')
            require(stage.get('status') == 'verified' and stage.get('number') == index + 1
                    and step is not None and step['operation'] == plan['operation']
                    and isinstance(receipt, dict) and receipt.get('correctness_valid') is True
                    and receipt.get('source_sha256') == stage['source_sha256']
                    and receipt.get('output_sha256') == stage['identity']['sha256'], 'GOAL_STAGE_RECEIPT_CHANGED')
            require(isinstance(design, dict) and design.get('technical_plans') == [plan], 'GOAL_STAGE_DESIGN_PLAN_CHANGED')
            # Evidence copies are not delivery directories. Derive the actual
            # context from the original source and canonical managed lineage,
            # never from an arbitrary mutable context string or API receipt.
            audit = _historical_report(_history_context, state, index, 'design',
                lambda: decisions.check_design(source, snapshot, design,
                    _source_delivery_context=actual_context, _output_delivery_context=actual_context))
            require(audit['correctness_valid'] and audit.get('topology_comparison', {}).get('valid') is True,
                    'GOAL_STAGE_DESIGN_OR_TOPOLOGY_FAILED')
            # Only these operator-owned private proofs may consume original
            # inputs. Archive/detach never gains permission to reorganize them.
            candidates = []
            if plan.get('input_internalizations'):
                import input_internalization as internal
                candidate = internal.validate(source, {'operation': 'input_internalization', 'source_sha256': plan['source_sha256'],
                                                       'input_internalizations': plan['input_internalizations']})
                input_candidate = candidate
                candidates = [(row['module'], row['consumer']) for row in candidate['proofs']]
            elif plan['operation'] == 'modules':
                import modules
                candidate = modules.validate(source, public_api.plan(plan))
                candidates = [(row['module'], row['consumer']) for row in candidate['injections']]
            input_changes = {key for key in manifest if origins[key] in candidates and not manifest[key]['protected']}
            if plan['operation'] not in ('structure', 'modules', 'editorial'):
                before_nodes = actual_nodes(beautify.load(source)[2]); after_nodes = actual_nodes(beautify.load(snapshot)[2])
                for key in requested:
                    target = next((row['expected_location'] for row in design['ledger']
                        if row['case_id'] == decisions.case_id('package', *origins[key], 'workflow')), None)
                    require(target is not None and (target['module'], target['id']) in after_nodes
                            and compute_payload(before_nodes[origins[key]]) == compute_payload(after_nodes[target['module'], target['id']]),
                            'SOURCE_OPERATOR_NOT_SUPPORTED')
        projection_candidate = None; retired_references = set()
        if plan.get('carrier_projections'):
            if goal.get('mode') == 'exact_consumer_fallback':
                require(not proofs and all(json.loads((Path(state['work']) / prior['plan_snapshot']).read_text(encoding='utf8')).get('operation') == 'editorial'
                                           for prior in state['stages'][:index]), 'EXACT_PROJECTION_EDITORIAL_PRELUDE_REQUIRED')
            else:
                require(index == 0 and plan['source_sha256'] == goal['source_sha256'], 'GOAL_PROJECTION_MUST_PRECEDE_OTHER_STAGES')
            require({(row['module'], row['id']): row['fallback_basis'] for row in plan['carrier_projections']} == requested,
                    'GOAL_SOURCE_OR_FALLBACK_SUBSTITUTION')
            projection_candidate = carrier.validate(source, {'operation': 'carrier_projection', 'source_sha256': plan['source_sha256'],
                                                             'carrier_projections': plan['carrier_projections']})
            if goal.get('mode') == 'exact_consumer_fallback':
                carrier.require_exact(projection_candidate['proofs'])
                require(carrier.demand_map(projection_candidate['proofs']) == goal['demand_map'], 'GOAL_DEMAND_MAP_CHANGED')
            require(stage['result'].get('carrier_projections') == [carrier.report(proof) for proof in projection_candidate['proofs']],
                    'SOURCE_PROOF_RECEIPT_CHANGED')
            carrier.verify_inverse(projection_candidate, beautify.load(snapshot)[2])
            retired_references = {(proof['module'], beautify.scoped(ref['scope'], ref['node'].get('Guid')))
                                  for proof in projection_candidate['proofs'] for ref in proof['references']}
        if plan.get('reference_specializations'):
            import reference_specialization as specialization
            candidate = specialization.validate(source, {'operation': 'reference_specialization', 'source_sha256': plan['source_sha256'],
                                                         'reference_specializations': plan['reference_specializations']})
            require(stage['result'].get('reference_specializations') == [specialization.report(proof) for proof in candidate['proofs']],
                    'REFERENCE_SPECIALIZATION_RECEIPT_CHANGED')
            specialization.verify_inverse(candidate, beautify.load(snapshot)[2])
        if plan.get('input_internalizations'):
            import input_internalization as internal
            if input_candidate is None:
                input_candidate = internal.validate(source, {'operation': 'input_internalization', 'source_sha256': plan['source_sha256'],
                                                             'input_internalizations': plan['input_internalizations']})
            require(stage['result'].get('input_internalizations') == [internal.report(proof) for proof in input_candidate['proofs']], 'INPUT_PROOF_RECEIPT_CHANGED')
            internal.verify_inverse(input_candidate, beautify.load(snapshot)[2])
        split_retirements = {}
        if plan.get('boundary_splits'):
            import boundary_split
            import input_internalization as internal
            split_candidate = boundary_split.validate(source, {'operation': 'boundary_split', 'source_sha256': plan['source_sha256'], 'boundary_splits': plan['boundary_splits']})
            require(stage['result'].get('boundary_splits') == [{**boundary_split.report(proof), 'operation': 'boundary_split'} for proof in split_candidate['proofs']],
                    'SPLIT_PROOF_RECEIPT_CHANGED')
            boundary_split.verify_inverse(split_candidate, beautify.load(snapshot)[2])
            _, data, before_roots = beautify.load(source)
            import dependencies
            extra = {name: beautify.parse_xml(payload) for name, payload in data.items() if name.lower().endswith('.xml')
                     and not name.endswith('/Unit.xml')}
            dependency_index = dependencies.build(before_roots, extra)
            for proof in split_candidate['proofs']:
                location = proof['module'], proof['id']
                require(location not in {origins[key] for key in requested}, 'REGISTERED_SOURCE_RETIREMENT_FORBIDDEN')
                internal.private_consumer(proof['node'], *location, dependency_index, documents=[*before_roots.values(), *extra.values()])
                split_retirements[location] = proof
                # Keep every original child origin, also for direct consumers
                # outside the retained source manifest. Only the shell retires.
                for child in actual_nodes(before_roots):
                    if child[0] == location[0] and child[1].startswith(location[1] + '/') and child not in origins.values():
                        origins[child] = child
        closed_retirements = {}
        if plan.get('closed_context_unwraps'):
            import closed_context as closed
            import quality
            closed_candidate = closed.validate(source, quality._closed_prestage_plan(plan))
            require(stage['result'].get('closed_context_unwraps') == [closed.report(proof) for proof in closed_candidate['proofs']],
                    'CLOSED_CONTEXT_PROOF_RECEIPT_CHANGED')
            quality._closed_actual_inverse(closed_candidate, beautify.load(snapshot)[2])
            closed.public_context(closed_candidate)
            before_roots = closed_candidate['roots']
            for proof in closed_candidate['proofs']:
                location = proof['module'], proof['id']
                require(location not in {origins[key] for key in requested}, 'REGISTERED_SOURCE_RETIREMENT_FORBIDDEN')
                retirement = [row for row in design['ledger'] if row['case_id'] == decisions.case_id('package', *location, 'workflow')]
                require(len(retirement) == 1 and retirement[0]['expected_location'] is None
                        and retirement[0]['action'] == 'remove_transport' and retirement[0]['operator'] == 'closed_context_unwrap',
                        'CLOSED_CONTEXT_PRIVATE_RETIREMENT_UNPROVED')
                original = [key for key, current in original_locations.items() if current == location]
                created = [record for record in created_locations.values() if record['location'] == location]
                require(len(original) + len(created) == 1, 'CLOSED_CONTEXT_ORIGINAL_OR_CREATION_LINEAGE_REQUIRED')
                if original:
                    original = original[0]
                    require(original not in requested, 'REGISTERED_SOURCE_RETIREMENT_FORBIDDEN')
                    original_state = closed.original_public_context(state['source'], goal['source_sha256'], [original])
                    original_node = original_state['proofs'][0]['node']
                    require(all(original_node.get(key) == proof['node'].get(key) for key in ('Guid', 'GlobalNodeID')),
                            'CLOSED_CONTEXT_ORIGINAL_IDENTITY_CHANGED')
                    closed_retirements[location] = original
                else:
                    # Positive prior creation is distinct from a missing original.
                    require(created[0]['stage'] < stage['number'] and created[0]['snapshot_sha256']
                            == state['stages'][created[0]['stage'] - 1]['identity']['sha256'], 'CLOSED_CONTEXT_CREATION_STAGE_CHANGED')
                    closed_retirements[location] = None
                for child in actual_nodes(before_roots):
                    if child[0] == location[0] and child[1].startswith(location[1] + '/') and child not in origins.values():
                        origins[child] = child
        additions = evolve_deliveries(internalized, origins, root_locations,
                                      input_candidate['proofs'] if input_candidate else [], split_candidate['proofs'] if split_candidate else [],
                                      closed_candidate['proofs'] if closed_candidate else [])
        ledger = {row['case_id']: row['expected_location'] for row in design['ledger']}
        if plan['operation'] == 'modules':
            import modules
            mapping = modules.validate(source, public_api.plan(plan))['module_map']
            root_locations = {original: mapping.get(current, current) for original, current in root_locations.items()}
        for key, current in list(origins.items()):
            target = ledger.get(decisions.case_id('package', current[0], current[1], 'workflow'))
            if target is None and current in split_retirements:
                row = next((row for row in design['ledger'] if row['case_id'] == decisions.case_id('package', *current, 'workflow')), None)
                require(manifest is not None and key not in requested and (key not in manifest or not manifest[key]['protected'])
                        and row is not None and row['action'] == 'remove_boundary' and row['operator'] == 'boundary_split',
                        'SPLIT_PRIVATE_RETIREMENT_UNPROVED')
                origins.pop(key)
                manifest.pop(key, None)
                continue
            if target is None and current in closed_retirements:
                # Outside-manifest lifted children keep the existing current-
                # location bookkeeping key. Every selection already has its
                # positive original/creation proof; manifest keys stay exact.
                row = next((row for row in design['ledger'] if row['case_id'] == decisions.case_id('package', *current, 'workflow')), None)
                require(manifest is not None and key not in requested and (key not in manifest or closed_retirements[current] == key)
                        and row is not None and row['action'] == 'remove_transport' and row['operator'] == 'closed_context_unwrap',
                        'CLOSED_CONTEXT_PRIVATE_RETIREMENT_UNPROVED')
                origins.pop(key)
                manifest.pop(key, None)
                continue
            if target is None and current in retired_references and key not in requested:
                row = next((row for row in design['ledger']
                            if row['case_id'] == decisions.case_id('package', *current, 'workflow')), None)
                require(row is not None and row['action'] == 'replace_reference' and row['operator'] == 'carrier_projection',
                        'GOAL_REFERENCE_RETIREMENT_UNPROVED')
                # Only the fresh canonical private shell proof above authorizes
                # this original Ref to disappear; source APIs remain mandatory.
                origins.pop(key)
                if manifest is not None: manifest.pop(key, None)
                continue
            require(target is not None, 'GOAL_INFRASTRUCTURE_OR_CONSUMER_REMOVED')
            origins[key] = (target['module'], target['id'])
        if manifest is not None:
            # Fresh implementation inverse, full design coverage and actual
            # topology above authorize this stage's object accounting. Every
            # before-node must have an exact ledger entry; absence never means
            # creation. Descendant and module moves use the same exact targets.
            before_nodes = actual_nodes(beautify.load(source)[2]); after_nodes = actual_nodes(beautify.load(snapshot)[2])
            cases = {key: decisions.case_id('package', *key, 'workflow') for key in before_nodes}
            require(all(case in ledger for case in cases.values()), 'CLOSED_CONTEXT_LINEAGE_LEDGER_COVERAGE_REQUIRED')
            destinations = [(target['module'], target['id']) for case in cases.values()
                            for target in [ledger[case]] if target is not None]
            require(len(destinations) == len(set(destinations)) and set(destinations) <= set(after_nodes),
                    'CLOSED_CONTEXT_LINEAGE_DESTINATION_REQUIRED')
            original_locations = {key: (target['module'], target['id'])
                                  for key, current in original_locations.items()
                                  for target in [ledger[cases[current]]] if target is not None}
            created_locations = {key: {**record, 'location': (target['module'], target['id'])}
                                 for key, record in created_locations.items()
                                 for target in [ledger[cases[record['location']]]] if target is not None}
            for location in set(after_nodes) - set(destinations):
                creation = (stage['number'], stage['identity']['sha256'], location)
                created_locations[creation] = {'stage': stage['number'], 'snapshot_sha256': stage['identity']['sha256'], 'location': location}
            for records in (reference_births, forwarding_births):
                for record in records:
                    target = ledger.get(decisions.case_id('package', *record['location'], 'workflow'))
                    require(target is not None, 'REFERENCE_FORWARDING_LINEAGE_REMOVED')
                    record['location'] = [target['module'], target['id']]
            if plan.get('reference_output_forwardings'):
                import quality
                for module, group in sorted({(row['module'], row['group']) for row in plan['reference_output_forwardings']}):
                    identity = quality.group_guid(public_api.plan(plan), module, '', (group,))
                    require((module, identity) in after_nodes and (module, identity) not in set(destinations), 'REFERENCE_FORWARDING_NEW_GROUP_REQUIRED')
                    forwarding_births.append({'stage': stage['number'], 'snapshot_sha256': stage['identity']['sha256'],
                        'created_identity': [module, identity], 'location': [module, identity]})
            if projection_candidate is not None:
                for proof in projection_candidate['proofs']:
                    for ref in proof['new_refs']:
                        original = proof['module'], beautify.scoped(ref['scope'], ref['node'].get('Guid'))
                        # New references are absent from the original-object ledger.
                        # Their actual birth location follows the fresh inverse,
                        # never a generic created-object set or an ID prefix guess.
                        locations = [key for key, node in after_nodes.items() if node.get('Guid') == ref['node'].get('Guid')]
                        require(len(locations) == 1, 'REFERENCE_FORWARDING_BIRTH_LOCATION_REQUIRED')
                        location = locations[0]
                        reference_births.append({'stage': stage['number'], 'snapshot_sha256': stage['identity']['sha256'],
                            'created_identity': list(original), 'location': list(location)})
        origins.update(additions)
        if plan.get('carrier_projections'):
            candidate = projection_candidate
            for proof in candidate['proofs']:
                found.add((proof['module'], proof['id'])); proofs.append(proof)
                for route in proof['routes']:
                    internalized[original_route_key(proof['module'], route)] = [original_delivery(proof['module'], route)]
                for identity in {proof['id'], *(beautify.scoped(proof['scope'], g['guid']) for g in proof['groups']),
                                 *((r['scope'] if r['edge'][2] == boundary.GUID_OUTPUT_NODE else beautify.scoped(r['scope'], r['edge'][2]))
                                   for r in proof['routes'])} - {''}:
                    origins[proof['module'], identity] = (proof['module'], identity)
        if manifest is not None:
            check_manifest(manifest, origins, beautify.load(snapshot)[2], input_changes)
    require(found == set(requested), 'GOAL_REQUIRED_PROJECTION_MISSING')
    # These exact note containers come from the final registered snapshot after
    # fresh public operator verification, including the explicit Editorial deltas.
    # No executable or route payload is ever substituted from a source copy.
    registered = beautify.load(Path(state['work']) / state['stages'][-1]['snapshot'])[2]
    require(set(registered) == set(roots) and all(beautify.normalized(roots[module]) == beautify.normalized(root)
            for module, root in registered.items()), 'ACTUAL_FINAL_PAYLOAD_DIFFERS_FROM_VERIFIED_CHAIN')
    annotations = {}
    carrier_globals = {group['global'] for proof in proofs for group in proof['groups']}
    for root in registered.values():
        for wf in beautify.workflows(root).values():
            for node in wf.findall('Nodes/Item'):
                if node.get('GlobalNodeID') in carrier_globals:
                    annotations[node.get('GlobalNodeID')] = node.find(carrier.INNER + '/Annotations')
    interfaces = actual_interfaces(roots, proofs, origins, annotations, internalized, manifest, root_locations)
    return {'interfaces': interfaces, 'references': reference_births, 'forwardings': forwarding_births} if _forwarding_lineage else interfaces


def input_infrastructure(state, roots, *, _history_context=None):
    """Fresh generated infrastructure proof, independent of wide-source goals."""
    import run_manager, decisions, public_api, quality, scope_input_projection as projection
    plans=[]
    for stage in state.get('stages',[]):
        path=run_manager.validate_evidence(state,stage['plan_snapshot'],stage['plan_sha256'])
        plans.append(json.loads(path.read_text(encoding='utf8')))
    if not any(plan.get('scope_input_projections') or any(row.get('deliveries') or row.get('delivery_groups')
               for row in plan.get('input_internalizations', [])) for plan in plans):
        return []
    require(run_manager.contract_digest(state['contract'])==state['contract_sha256'], 'SCOPE_INPUT_CONTRACT_CHANGED')
    initial=run_manager.validate_evidence(state,'contract.json')
    require(json.loads(initial.read_text(encoding='utf8'))==state['contract'], 'SCOPE_INPUT_INITIAL_CONTRACT_CHANGED')
    require(beautify.file_hash(state['source'])==state['source_identity']['sha256']==state['contract']['source_sha256'], 'SCOPE_INPUT_ORIGINAL_SOURCE_CHANGED')
    locations={}; tracked=[]; deliveries={}; root_locations={}
    def register(current):
        matches=[key for key,value in locations.items() if value==current]
        require(len(matches)<=1, 'SCOPE_INPUT_AMBIGUOUS_LINEAGE')
        if matches: return matches[0]
        require(current not in locations, 'SCOPE_INPUT_ORIGIN_COLLISION')
        locations[current]=current; return current
    for index,(stage,plan) in enumerate(zip(state['stages'],plans)):
        context=stage_delivery_context(state,stage,index)
        run_manager.validate_stage_evidence(state,stage)
        source=Path(state['source']) if index==0 else Path(state['work'])/state['stages'][index-1]['snapshot']
        snapshot=Path(state['work'])/stage['snapshot']
        require(beautify.file_hash(source)==stage['source_sha256']==plan['source_sha256'], 'SCOPE_INPUT_STAGE_CHAIN_CHANGED')
        design_path=run_manager.validate_evidence(state,stage['design_snapshot'],stage['design_sha256'])
        design=json.loads(design_path.read_text(encoding='utf8'))
        require(stage.get('status')=='verified' and design.get('technical_plans')==[plan], 'SCOPE_INPUT_STAGE_DESIGN_CHANGED')
        kwargs={'_delivery_context':context} if plan['operation'] in ('structure','modules','archive') else {}
        verified=_historical_report(_history_context,state,index,'inverse',
            lambda:run_manager.implementation(plan['operation']).verify(source,snapshot,public_api.plan(plan),**kwargs),
            str(kwargs.get('_delivery_context')))
        require(verified.get('structural_verification')=='passed' if plan['operation']=='structure' else verified.get('valid') is True,
                'SCOPE_INPUT_STAGE_INVERSE_FAILED')
        audit=_historical_report(_history_context,state,index,'design',
            lambda:decisions.check_design(source,snapshot,design,_source_delivery_context=context,_output_delivery_context=context))
        require(audit['correctness_valid'] and audit.get('topology_comparison',{}).get('valid') is True, 'SCOPE_INPUT_STAGE_TOPOLOGY_FAILED')
        inputs=[]; splits=[]; closed=[]
        if plan.get('input_internalizations'):
            import input_internalization
            inputs=input_internalization.validate(source,quality._input_prestage_plan(plan))['proofs']
        if plan.get('boundary_splits'):
            splits=boundary_split.validate(source,{'operation':'boundary_split','source_sha256':plan['source_sha256'],'boundary_splits':plan['boundary_splits']})['proofs']
        if plan.get('closed_context_unwraps'):
            import closed_context
            closed=closed_context.validate(source,quality._closed_prestage_plan(plan))['proofs']
        additions=evolve_deliveries(deliveries,locations,root_locations,inputs,splits,closed)
        locations.update(additions)
        ledger={row['case_id']:row for row in design['ledger']}
        essential={row[key] for row in tracked for key in ('owner','carrier','reference')}
        essential.update(row['source'] for row in tracked if row['kind'] == 'direct')
        for key,current in list(locations.items()):
            entry=ledger.get(decisions.case_id('package',*current,'workflow'))
            require(entry is not None, 'SCOPE_INPUT_LEDGER_COVERAGE')
            target=entry['expected_location']
            if target is None:
                require(key not in essential and entry['action'] in ('remove_transport','remove_boundary','replace_reference'), 'SCOPE_INPUT_INFRASTRUCTURE_OR_OWNER_REMOVED')
                locations.pop(key)
            else: locations[key]=target['module'],target['id']
        if plan['operation']=='modules':
            root_locations={original:verified['module_map'].get(current,current) for original,current in root_locations.items()}
        _,data,current_roots=beautify.load(snapshot)
        if plan.get('scope_input_projections'):
            candidate=projection.validate(source,quality._scope_input_prestage_plan(plan))
            _,members=quality._scope_input_actual_inverse(candidate,current_roots,data)
            expected=[{**projection.report(proof),'public_full_member_proof':members} for proof in candidate['proofs']]
            require(stage['result'].get('scope_input_projections')==expected==verified.get('scope_input_projections'), 'SCOPE_INPUT_PROOF_RECEIPT_CHANGED')
            for proof in candidate['proofs']:
                module,scope=proof['module'],proof['scope']; root_locations.setdefault(module,module)
                owner=register((module,scope)); carrier_key=register((module,beautify.scoped(scope,proof['ids']['carrier'])))
                reference=register((module,beautify.scoped(scope,proof['ids']['reference'])))
                keys=[]
                for link in proof['deliveries']:
                    edge=beautify.endpoints(link); route={'scope':scope,'link':link,'edge':edge}
                    use=original_delivery(module,route); use['target']=register(tuple(use['target']))
                    key=proof['ids']['carrier'],*original_route_key(module,route)
                    require(key not in deliveries,'SCOPE_INPUT_DELIVERY_COLLISION'); deliveries[key]=[use]; keys.append(key)
                tracked.append({'kind':'scope','owner':owner,'carrier':carrier_key,'reference':reference,'input':proof['input'],
                    'columns':proof['basis']['columns'],'api':api_payload(proof['basis']['owner'],True)+api_payload(proof['basis']['owner']),
                    'declarations':declarations(proof['basis']['owner']),'generated':proof['generated'],'keys':keys})
        if inputs:
            import input_internalization as internal
            expected = [internal.report(proof) for proof in inputs]
            require(stage['result'].get('input_internalizations') == expected == verified.get('input_internalizations'), 'DIRECT_INPUT_PROOF_RECEIPT_CHANGED')
            for proof in inputs:
                module, scope = proof['module'], proof['scope']; root_locations.setdefault(module, module)
                consumer = actual_nodes(current_roots)[module, proof['consumer']]
                for old in tracked:
                    if old['kind'] == 'direct' and locations[old['owner']] == (module, proof['consumer']):
                        old['api'] = api_payload(consumer, True) + api_payload(consumer)
                for generated in proof['generated']:
                    owner = register((module, proof['consumer']))
                    carrier_key = register((module, beautify.scoped(scope, generated['ids']['carrier'])))
                    reference = register((module, beautify.scoped(proof['consumer'], generated['ids']['reference'])))
                    source_key = register((module, beautify.scoped(scope, generated['deliveries'][0]['source']['node'])))
                    routes = []
                    for delivery in generated['deliveries']:
                        keys = []
                        for link in delivery['uses']:
                            edge = beautify.endpoints(link); route = {'scope': proof['consumer'], 'link': link, 'edge': edge}
                            use = original_delivery(module, route); use['target'] = register(tuple(use['target']))
                            key = generated['ids']['carrier'], *original_route_key(module, route)
                            require(key not in deliveries, 'DIRECT_INPUT_DELIVERY_COLLISION'); deliveries[key] = [use]; keys.append(key)
                        routes.append({'input':delivery['input'], 'columns':delivery['columns'], 'keys':keys,
                            'source_port':delivery['source']['port'], 'carrier_input':delivery['ids']['input'],
                            'carrier_output':delivery['ids']['output']})
                    tracked.append({'kind':'direct', 'owner':owner, 'source':source_key,
                        'carrier':carrier_key, 'reference':reference, 'routes':routes,
                        'api':api_payload(consumer,True)+api_payload(consumer), 'declarations':declarations(consumer),
                        'generated':generated})
        _check_scope_input_actual(current_roots,tracked,locations,deliveries,root_locations)
    registered=beautify.load(Path(state['work'])/state['stages'][-1]['snapshot'])[2]
    require(set(registered)==set(roots) and all(beautify.normalized(root)==beautify.normalized(roots[module])
            and beautify.document_envelope(root)==beautify.document_envelope(roots[module]) for module,root in registered.items()),
            'SCOPE_INPUT_FINAL_PAYLOAD_DIFFERS_FROM_VERIFIED_CHAIN')
    return _check_scope_input_actual(roots,tracked,locations,deliveries,root_locations)


def _check_scope_input_actual(roots, tracked, locations, deliveries, root_locations):
    import scope_input_projection as projection
    workflows={module:beautify.workflows(root) for module,root in roots.items()}
    # Only generated carriers from authenticated stages have note allowance.
    documented_carriers = {locations[item['carrier']] for item in tracked}
    native = carrier.native_reference_proofs(roots, documented_carriers=documented_carriers)
    native_index = {(row['module'],row['scope'],row['target']):row for row in native}
    reports = []
    def node(location):
        module,identity=location; scope,_,guid=identity.rpartition('/')
        require(scope in workflows.get(module,{}),'SCOPE_INPUT_ACTUAL_SCOPE_MISSING')
        return projection.one(workflows[module][scope],'Nodes',guid)
    for item in tracked:
        owner_key=locations[item['owner']]; carrier_key=locations[item['carrier']]; ref_key=locations[item['reference']]
        owner=node(owner_key); producer=node(carrier_key); reference=node(ref_key)
        require(declarations(owner)==item['declarations'] and api_payload(owner,True)+api_payload(owner)==item['api'], 'SCOPE_INPUT_PARENT_API_CHANGED')
        require(carrier.is_carrier(producer, allow_presentation_notes=True),'SCOPE_INPUT_ACTUAL_CARRIER_CHANGED')
        for kind,current in (('carrier',producer),('reference',reference)):
            original=item['generated'][kind]
            require(declarations(current)==declarations(original) and api_payload(current,True)+api_payload(current)==api_payload(original,True)+api_payload(original),
                    'SCOPE_INPUT_GENERATED_API_OR_IDENTITY_CHANGED')
        records=[row for row in native if (row['module'],beautify.scoped(row['scope'],row['target']))==ref_key
                 and (row['producer_module'],beautify.scoped(row['producer_scope'],row['producer'].get('Guid')))==carrier_key]
        require(len(records)==1,'SCOPE_INPUT_ACTUAL_NATIVE_REFERENCE_REQUIRED')
        scoped = item['kind'] == 'scope'
        terminal_kind = 'input' if scoped else 'output'
        record = records[0]
        feeds = [beautify.endpoints(feed['link']) for feed in record['feeds']]
        if not scoped:
            source_module, source_id = locations[item['source']]
            source_scope, _, source_guid = source_id.rpartition('/')
            by_input = {edge[3]:edge for edge in feeds}
            require(len(by_input) == len(feeds) and set(by_input) == {route['carrier_input'] for route in item['routes']},
                    'DIRECT_INPUT_ACTUAL_FEED_SET_CHANGED')
        current = []
        for route in [item] if scoped else item['routes']:
            terminal = (*owner_key, route['input']) if scoped else (source_module, source_scope, source_guid, route['source_port'])
            route_feeds = feeds if scoped else [by_input[route['carrier_input']]]
            for edge in route_feeds:
                projection.trace_input_origin(roots,record['producer_module'],record['producer_scope'],edge[0],edge[1],
                                              terminal,route['columns'],terminal_kind=terminal_kind,
                                              _native_reference_index=native_index)
            route_count = 0
            for key in route['keys']:
                for use in deliveries[key]:
                    module,scope,link_id,guid,port=resolved_delivery(use,locations,root_locations)
                    flow=workflows.get(module,{}).get(scope); require(flow is not None,'SCOPE_INPUT_CURRENT_DELIVERY_SCOPE')
                    link=projection.one(flow,'Links',link_id); edge=beautify.endpoints(link)
                    require(edge is not None and edge[2:]==(guid,port),'SCOPE_INPUT_CURRENT_DELIVERY_CHANGED')
                    trace=projection.trace_input_origin(roots,module,scope,edge[0],edge[1],terminal,route['columns'],
                                                        terminal_kind=terminal_kind,_native_reference_index=native_index)
                    require(any(hop['kind']=='output_boundary'
                                and (hop['module'],beautify.scoped(hop['scope'],hop['id']))==carrier_key
                                and (scoped or hop['port']==route['carrier_output']) for hop in trace['hops']),
                            'SCOPE_INPUT_CURRENT_DELIVERY_BYPASSES_CARRIER')
                    current.append((module,scope,link_id,guid,port))
                    route_count += 1
            reports.append({'kind':item['kind'],'valid':True,'current_owner':list(owner_key),
                            **({'source_input':route['input']} if scoped else {'consumed_private_input':route['input']}), 'carriers':[list(carrier_key)],
                            'references':[list(ref_key)],'current_delivery_count':route_count,'original_api_retained':scoped,
                            **({'original_producer':list(locations[item['source']]), 'source_output':route['source_port']} if not scoped else {}),
                            'basis':'fresh stage/member/inverse/ledger/native identity route proof; exact original ' + ('input' if scoped else 'ordinary output')})
        require(len(current)==len(set(current)),'SCOPE_INPUT_DUPLICATE_CURRENT_DELIVERY')
        actual=[(row['module'],row['scope'],link.get('Guid'),beautify.endpoints(link)[2],beautify.endpoints(link)[3])
                for row in native if (row['producer_module'],beautify.scoped(row['producer_scope'],row['producer'].get('Guid')))==carrier_key
                for link in row['outgoing']]
        producer_scope,_,producer_guid=carrier_key[1].rpartition('/')
        direct=[link for link in workflows[carrier_key[0]][producer_scope].findall('Links/Item')
                if (edge:=beautify.endpoints(link)) and edge[0]==producer_guid]
        require(not direct and len(actual)==len(set(actual)) and set(actual)==set(current), 'SCOPE_INPUT_ACTUAL_FANOUT_CHANGED')
    return reports


def scope_input_infrastructure(state, roots):
    return [row for row in input_infrastructure(state, roots) if row['kind'] == 'scope']


def exact_projection_input(state, plan, *, _history_context=None):
    """Authenticate a bounded editorial prelude; original goal stays immutable."""
    import run_manager
    import public_api
    current = state['source']
    for index, stage in enumerate(state.get('stages', [])):
        path = Path(state['work']) / stage['plan_snapshot']
        require(beautify.file_hash(path) == stage['plan_sha256'], 'GOAL_STAGE_PLAN_CHANGED')
        prior = json.loads(path.read_text(encoding='utf8'))
        snapshot = Path(state['work']) / stage['snapshot']
        design = Path(state['work']) / stage['design_snapshot']
        require(prior.get('operation') == 'editorial' and stage.get('status') == 'verified'
                and stage.get('number') == index + 1, 'EXACT_PROJECTION_EDITORIAL_PRELUDE_REQUIRED')
        require(beautify.file_hash(current) == stage['source_sha256'] == prior['source_sha256']
                and beautify.file_hash(snapshot) == stage['identity']['sha256']
                and beautify.file_hash(design) == stage['design_sha256'], 'GOAL_STAGE_CHAIN_CHANGED')
        result = _historical_report(_history_context, state, index, 'inverse',
            lambda: run_manager.implementation('editorial').verify(current, snapshot, public_api.plan(prior)))
        require(result.get('valid') is True, 'GOAL_STAGE_INVERSE_FAILED')
        current = str(snapshot)
    require(beautify.file_hash(current) == plan['source_sha256'], 'STALE_SOURCE')
    return current


def guard_source_inputs(state, plan, *, _history_context=None):
    """Reject retained-source API consumption at contracted preflight, not finish."""
    require(isinstance(plan, dict), 'STAGE_PLAN_REQUIRED')
    if plan.get('reference_output_forwardings'):
        import reference_forwarding
        import public_api
        source = state['stages'][-1]['output'] if state.get('stages') else state['source']
        reference_forwarding.authority(state, source, public_api.plan(plan))
    exact_goal = state.get('contract', {}).get('consumer_interface_goal', {})
    if plan.get('carrier_projections') and exact_goal.get('mode') == 'exact_consumer_fallback':
        validate(state['source'], exact_goal, state['contract']['quality_goal'])
        current = exact_projection_input(state, plan, _history_context=_history_context)
        candidate = carrier.validate(current, {'operation': 'carrier_projection', 'source_sha256': plan['source_sha256'], 'carrier_projections': plan['carrier_projections']})
        require(carrier.demand_map(candidate['proofs']) == exact_goal['demand_map'], 'GOAL_DEMAND_MAP_CHANGED')
        carrier.require_exact(candidate['proofs'])
    if state.get('stages'):
        input_infrastructure(state,beautify.load(state['stages'][-1]['output'])[2],_history_context=_history_context)
    if plan.get('scope_input_projections') and state.get('contract',{}).get('consumer_interface_goal'):
        goal=state['contract']['consumer_interface_goal']
        sources=({tuple(row['current_source']) for row in check(state,beautify.load(state['stages'][-1]['output'])[2],_history_context=_history_context)}
                 if state['stages'] else {(row['module'],row['id']) for row in goal['sources']})
        rows=plan['scope_input_projections']
        require(isinstance(rows,list) and all(isinstance(row,dict) and isinstance(row.get('scope'),str) for row in rows), 'SCOPE_INPUT_SELECTION_REQUIRED')
        if any(row.get('module')==module and (row['scope']==identity or row['scope'].startswith(identity+'/')) for row in rows for module,identity in sources):
            require(goal.get('source_structure_policy')=='verified','SCOPE_INPUT_VERIFIED_SOURCE_POLICY_REQUIRED_BEFORE_WRITES')
    if plan.get('closed_context_unwraps') and state.get('contract', {}).get('consumer_interface_goal'):
        require(state['contract']['consumer_interface_goal'].get('source_structure_policy') == 'verified',
                'CLOSED_CONTEXT_VERIFIED_POLICY_REQUIRED_BEFORE_WRITES')
    if (plan.get('boundary_splits') or plan.get('closed_context_unwraps')) and state.get('contract', {}).get('consumer_interface_goal'):
        goal = state['contract']['consumer_interface_goal']
        if state['stages']:
            current = beautify.load(state['stages'][-1]['output'])[2]
            registered = {tuple(row['current_source']) for row in check(state, current,_history_context=_history_context)}
        else:
            registered = {(row['module'], row['id']) for row in goal['sources']}
        rows = plan.get('closed_context_unwraps', plan.get('boundary_splits'))
        require(isinstance(rows, list) and all(isinstance(row, dict) for row in rows), 'RETIREMENT_SELECTION_REQUIRED')
        require(not any((row.get('module'), row.get('id')) in registered for row in rows), 'REGISTERED_SOURCE_RETIREMENT_FORBIDDEN')
    if 'source_restructures' in plan:
        goal = state.get('contract', {}).get('consumer_interface_goal', {})
        require(goal.get('source_structure_policy') == 'verified', 'SOURCE_RESTRUCTURE_VERIFIED_POLICY_REQUIRED_BEFORE_WRITES')
        rows = plan['source_restructures']
        require(isinstance(rows, list) and rows and all(isinstance(row, dict) and set(row) == {'module', 'id'}
                and all(isinstance(value, str) and value for value in row.values()) for row in rows), 'SOURCE_RESTRUCTURE_SELECTION_REQUIRED')
        initial_manifest = source_manifest(state['source'], goal)
        eligible = set()
        if state['stages']:
            current = beautify.load(state['stages'][-1]['output'])[2]
            for report in check(state, current,_history_context=_history_context):
                source_module, source_id = report['current_source']
                for entry in report['public_api_manifest']:
                    original = entry['module'], entry['id']; location = tuple(entry['current_location'])
                    if original in initial_manifest and location[0] == source_module and (
                        location[1] == source_id or location[1].startswith(source_id + '/')):
                        eligible.add(location)
        else:
            eligible = set(initial_manifest)
        require(all((row['module'], row['id']) in eligible for row in rows), 'SOURCE_RESTRUCTURE_REGISTERED_LINEAGE_REQUIRED')
        import run_manager
        require(run_manager.contract_digest(state['contract']) == state['contract_sha256'], 'GOAL_CONTRACT_CHANGED')
        initial = run_manager.validate_evidence(state, 'contract.json')
        require(json.loads(initial.read_text(encoding='utf8')) == state['contract'], 'GOAL_INITIAL_CONTRACT_CHANGED')
    if 'consumer_interface_goal' not in state.get('contract', {}): return
    goal = state['contract']['consumer_interface_goal']
    verified = goal.get('source_structure_policy') == 'verified'
    if not plan.get('input_internalizations') and not (verified and plan.get('operation') == 'modules'): return
    if verified:
        import public_api
        import input_internalization as internal
        import dependencies
        source = state['stages'][-1]['output'] if state['stages'] else state['source']
        _, data, current = beautify.load(source)
        manifest = source_manifest(state['source'], goal)
        # Fresh replay is mandatory before trusting any composed locations.
        reports = check(state, current,_history_context=_history_context) if state['stages'] else []
        locations = {(row['module'], row['id']): tuple(row['current_location'])
                     for report in reports for row in report['public_api_manifest']}
        if plan.get('input_internalizations'):
            candidate = internal.validate(source, {'operation': 'input_internalization', 'source_sha256': plan['source_sha256'],
                                                   'input_internalizations': plan['input_internalizations']})
            consumers = {(row['module'], row['consumer']) for row in candidate['proofs']}
        else:
            import modules
            candidate = modules.validate(source, public_api.plan(plan))
            consumers = {(row['module'], row['consumer']) for row in candidate['injections']}
        extra = {name: beautify.parse_xml(payload) for name, payload in data.items()
                 if name.lower().endswith('.xml') and not name.endswith('/Unit.xml')}
        index = dependencies.build(current, extra); nodes = actual_nodes(current)
        for key, entry in manifest.items():
            location = locations.get(key, key)
            if location not in consumers: continue
            require(not entry['protected'], 'IMMUTABLE_PUBLIC_SOURCE_INPUT_API_REQUIRED_BEFORE_WRITES')
            internal.private_consumer(nodes[location], *location, index, documents=[*current.values(), *extra.values()])
        return
    require(isinstance(plan['input_internalizations'], list) and all(isinstance(row, dict)
            and isinstance(row.get('module'), str) and isinstance(row.get('consumer'), str)
            for row in plan['input_internalizations']), 'INPUT_SELECTION_REQUIRED')
    if state['stages']:
        current = beautify.load(Path(state['work']) / state['stages'][-1]['snapshot'])[2]
        sources = {tuple(row['current_source']) for row in check(state, current,_history_context=_history_context)}
    else:
        sources = {(row['module'], row['id']) for row in goal['sources']}
    require(not any(row['module'] == module and (row['consumer'] == identity or row['consumer'].startswith(identity + '/'))
                    for row in plan['input_internalizations'] for module, identity in sources),
            'IMMUTABLE_SOURCE_INPUT_API_REQUIRED_BEFORE_WRITES')
