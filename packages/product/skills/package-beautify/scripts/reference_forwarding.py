"""Exact native forwarding shape; creation authority comes only from managed replay."""
import beautify
import carrier_projection as carrier


def require(value, reason):
    if not value: raise ValueError('REFERENCE_FORWARDING_' + reason)


def prove(plan, roots, edits):
    if 'reference_output_forwardings' not in plan: return []
    rows = plan['reference_output_forwardings']
    require(isinstance(rows, list) and rows, 'SELECTION_REQUIRED')
    for row in rows:
        require(isinstance(row, dict), 'SELECTION_REQUIRED')
        beautify.exact_keys(row, ['module', 'scope', 'reference', 'group', 'deliveries'], ['module', 'scope', 'reference', 'group', 'deliveries'])
        require(all(isinstance(row[key], str) and row[key] for key in ('module', 'reference', 'group')) and row['scope'] == '', 'ROOT_SELECTION_REQUIRED')
    require(not any(plan.get(key) for key in ('carrier_projections', 'input_internalizations', 'scope_input_projections',
        'boundary_splits', 'transport_unwraps', 'closed_context_unwraps', 'reference_specializations',
        'catalog_relocations', 'hierarchy_relocations', 'source_restructures', 'dependency_access_adjustments')), 'PURE_GROUPING_REQUIRED')
    natives = {(row['module'], row['scope'], row['target']): row for row in carrier.native_reference_proofs(roots)}
    selected = {}; reports = []; groups = {}
    for row in rows:
        key = row['module'], '', row['reference']
        require(key not in selected and key in natives, 'NATIVE_REFERENCE_REQUIRED')
        native = natives[key]
        require(native['producer_scope'] == '' and all(feed['basis']['kind'] == 'ordinary_source' for feed in native['feeds']), 'SCOPED_INPUT_FORBIDDEN')
        edit = next((item for item in edits if item[:2] == key[:2]), None)
        require(edit is not None, 'COMPLETE_SCOPE_REQUIRED')
        destinations, specs = edit[3], edit[4]
        path = (row['group'],)
        require(path in specs and destinations[row['reference']] == path, 'EXACT_GROUP_REQUIRED')
        require(not specs[path].get('groups') and not specs[path].get('results') and not specs[path].get('completion'), 'IDENTITY_GROUP_REQUIRED')
        deliveries = row['deliveries']
        actual = sorted(link.get('Guid') for link in native['outgoing'])
        require(isinstance(deliveries, list) and all(isinstance(value, str) and value for value in deliveries)
                and len(set(deliveries)) == len(deliveries) and sorted(deliveries) == actual, 'COMPLETE_FANOUT_REQUIRED')
        require(all(destinations[beautify.endpoints(link)[2]] == () for link in native['outgoing']), 'CONSUMER_MUST_REMAIN_ANCHORED')
        producer_edit = next((item for item in edits if item[:2] == (native['producer_module'], native['producer_scope'])), None)
        require(producer_edit is None or producer_edit[3][native['producer'].get('Guid')] == (), 'CARRIER_MUST_REMAIN_ANCHORED')
        # This route does not authorize moving any other original owner/caller.
        require(all(not dest or (module, scope, guid) in {(r['module'], r['scope'], r['reference']) for r in rows}
                    for module, scope, _, dests, _, _ in edits for guid, dest in dests.items()), 'ONLY_SELECTED_REFERENCES_MAY_MOVE')
        selected[key] = row
        groups.setdefault((row['module'], row['group']), []).append(native)
        reports.append({**row, 'deliveries': actual, 'producer_module': native['producer_module'],
            'producer': native['producer'].get('Guid'), 'binding': native['binding'].get('Guid'),
            'xml_path': native['engine'].getparent().getparent().getroottree().getpath(native['engine'].getparent().getparent()),
            'generated_provenance_verified': False, 'requires_managed_provenance': True,
            'schema_verified': False, 'boundary_kind': 'full-identity-T'})
    for (module, group), natives_in_group in groups.items():
        edit = next(item for item in edits if item[:2] == (module, ''))
        members = {native['target'] for native in natives_in_group}
        require(set(edit[4][(group,)]['members']) == members, 'GROUP_MEMBERS_REQUIRED')
        endpoints = {(native['target'], beautify.endpoints(link)[1]) for native in natives_in_group for link in native['outgoing']}
        require(1 <= len(endpoints) <= 4, 'PORT_LIMIT')
    # The transit is a complete pure ROOT partition, including annotation homes.
    affected = {(row['module'], '') for row in reports}
    expected = {(row['module'], row['group']) for row in reports}
    require(all((module, scope) in affected and all(not home for home in homes.values())
                and {(module, path[0]) for path in specs} == {key for key in expected if key[0] == module}
                for module, scope, _, _, specs, homes in edits), 'PURE_ROOT_PARTITION_REQUIRED')
    return reports


def require_births(reports, births):
    by_location = {tuple(row['location']): row for row in births}
    result = []
    for report in reports:
        key = report['module'], beautify.scoped(report['scope'], report['reference'])
        require(key in by_location, 'GENERATED_BIRTH_REQUIRED')
        result.append({**by_location[key], 'location': list(key)})
    return result


def authority(state, source, plan):
    """Fresh sealed-prefix replay, never an asserted receipt or plan flag."""
    import projection_contracts
    require(isinstance(state, dict) and state.get('stages'), 'LINEAGE_REQUIRED')
    require(state.get('contract', {}).get('consumer_interface_goal', {}).get('source_structure_policy') == 'verified', 'VERIFIED_POLICY_REQUIRED')
    current = state['stages'][-1]['output']
    require(beautify.file_hash(source) == beautify.file_hash(current) == plan['source_sha256'], 'CURRENT_SOURCE_REQUIRED')
    lineage = projection_contracts.check(state, beautify.load(source)[2], _forwarding_lineage=True)
    import quality
    _, _, evidence = quality.validate(source, plan)
    reports = evidence['reference_output_forwardings']
    births = require_births(reports, lineage['references'])
    _, data, _ = quality.rebuild(source, plan)
    before = beautify.load(source)[2]
    after = {module: beautify.parse_xml(data[module + '/Unit.xml']) for module in before}
    evaluate_transit(plan, before, after, state['contract']['quality_goal'])
    return births


def discharge(edits, reports, deferred):
    """Discharge only checks attached to the exact, fully proved ROOT edit."""
    affected = {(row['module'], '') for row in reports}
    require(all(key in affected for key in deferred), 'UNRELATED_DEFERRED_CHECK')
    for module, scope, workflow, destinations, groups, _ in edits:
        if (module, scope) not in affected: continue
        selected = {row['reference'] for row in reports if row['module'] == module}
        original = {node.get('Guid') for node in workflow.findall('Nodes/Item')}
        retained = {guid for guid in original if not destinations[guid]}
        require(retained == original - selected, 'ROOT_IDENTITIES_CHANGED')
        require(len(retained) + len(groups) == len(original) - len(selected) + len(groups)
                and len(retained) + len(groups) <= len(original), 'ROOT_COUNT_INCREASED')
    return {'state': 'conditional_pending_final_quality', 'write_ready': False,
            'roots': [{'module': module,
                       'source_elements': len(workflow.findall('Nodes/Item')),
                       'actual_elements': sum(not destination for guid, destination in destinations.items()
                                              if guid in {node.get('Guid') for node in workflow.findall('Nodes/Item')}) + len(groups),
                       'retained_raw_ids': sorted(node.get('Guid') for node in workflow.findall('Nodes/Item')
                                                 if not destinations[node.get('Guid')] and node.find(carrier.INNER) is None)}
                      for module, scope, workflow, destinations, groups, _ in edits if (module, scope) in affected]}


def actual_shape(plan, before, after, reports):
    """Check deterministic identities/counts independently on actual XML."""
    import quality
    affected = {(row['module'], '') for row in reports}
    groups = {}
    for row in reports:
        groups.setdefault(row['module'], {}).setdefault(row['group'], set()).add(row['reference'])
    require(set(before) == set(after), 'MODULE_IDENTITIES_CHANGED')
    for module in before:
        old_scopes = beautify.workflows(before[module]); new_scopes = beautify.workflows(after[module])
        new_groups = {quality.group_guid(plan, module, '', (group,)): members
                      for group, members in groups.get(module, {}).items()}
        require(not set(new_groups) & set(old_scopes), 'GROUP_IDENTITY_COLLISION')
        require(set(new_scopes) == set(old_scopes) | set(new_groups), 'SCREEN_IDENTITIES_CHANGED')
        for scope, old in old_scopes.items():
            original = {node.get('Guid') for node in old.findall('Nodes/Item')}
            actual_nodes = new_scopes[scope].findall('Nodes/Item')
            actual = {node.get('Guid') for node in actual_nodes}
            expected = original
            if (module, scope) in affected:
                selected = set().union(*new_groups.values())
                expected = original - selected | set(new_groups)
                require(len(expected) == len(original) - len(selected) + len(new_groups)
                        and len(expected) <= len(original), 'ROOT_COUNT_INCREASED')
            require(actual == expected and len(actual_nodes) == len(expected), 'ROOT_IDENTITIES_CHANGED')
        for identity, members in new_groups.items():
            actual_nodes = new_scopes[identity].findall('Nodes/Item')
            require({node.get('Guid') for node in actual_nodes} == members and len(actual_nodes) == len(members), 'GROUP_MEMBERS_REQUIRED')
    return affected, {(module, quality.group_guid(plan, module, '', (group,)))
                      for module, group_rows in groups.items() for group in group_rows}


def evaluate_transit(plan, before, after, goal):
    """Fresh source/actual comparison under the immutable managed quality goal.

    Existing payload, binding, fanout and annotation equality are proved by the
    normal quality.verify inverse; this evaluator adds no XML masking authority.
    """
    import package_metrics
    reports = plan['reference_output_forwardings']
    affected, new_groups = actual_shape(plan, before, after, reports)
    old = package_metrics.inventory(before, quality_goal=goal)
    actual = package_metrics.inventory(after, quality_goal=goal)
    old_screens = {(row['module'], row['scope']): row for row in old['screens']}
    for row in actual['screens']:
        key = row['module'], row['scope']
        if key in new_groups:
            require(not row['overloaded'], 'ELEMENT_LIMIT')
            require(not row['depth_exceeded'], 'DEPTH_LIMIT')
        else:
            original = old_screens[key]
            fields = ('depth', 'element_limit', 'depth_limit')
            require(all(row[field] == original[field] for field in fields), 'EXISTING_SCREEN_CHANGED')
            require(row['ordinary_elements'] <= original['ordinary_elements'] if key in affected
                    else row['ordinary_elements'] == original['ordinary_elements'], 'EXISTING_SCREEN_CHANGED')
            require(not row['overloaded'] or original['overloaded'], 'ELEMENT_LIMIT')
            require(not row['depth_exceeded'] or original['depth_exceeded'], 'DEPTH_LIMIT')
    for row in actual['models']:
        if (row['module'], row['id']) in new_groups:
            require(row['effective_ports_verified'] and row['input'] <= min(4, goal.get('max_ports', 4))
                    and row['output'] <= min(4, goal.get('max_ports', 4)), 'PORT_LIMIT')
    return {'state': 'pending_final_quality', 'final_goal_evaluated': False,
            'inherited_pending_screens': actual['overloaded_scopes'],
            'actual_screens': actual['screens']}
