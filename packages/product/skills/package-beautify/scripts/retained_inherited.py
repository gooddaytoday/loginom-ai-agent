"""Exact retained inherited context; no API, schema or movement authority."""
import copy
import json
from pathlib import Path

import beautify
import boundary

INNER = 'Component/Engine/ModelUnit/WorkFlow'


def require(value, reason):
    if not value:
        raise ValueError('RETAINED_INHERITED_' + reason)


def initial_contract(state):
    """Check even when the optional field was removed from mutable run state."""
    import run_manager
    require(run_manager.contract_digest(state['contract']) == state['contract_sha256'], 'CONTRACT_CHANGED')
    path = run_manager.validate_evidence(state, 'contract.json')
    require(json.loads(path.read_text(encoding='utf8')) == state['contract'], 'INITIAL_CONTRACT_CHANGED')


def nodes(roots):
    result = {}
    for module, root in roots.items():
        for scope, flow in beautify.workflows(root).items():
            for node in flow.findall('Nodes/Item'):
                key = module, beautify.scoped(scope, node.get('Guid') or node.get('__baseGuid'))
                require(key not in result, 'AMBIGUOUS_MEMBERSHIP')
                result[key] = node
    return result


def references(data):
    return {name: payload for name, payload in data.items() if name.rsplit('/', 1)[-1].casefold() == 'references.xml'}


def payload(node):
    """Only the owner's direct outer Left/Top may change."""
    require(len(node.findall('Position')) <= 1, 'AMBIGUOUS_OUTER_POSITION')
    clone = copy.deepcopy(node)
    for position in clone.findall('Position'):
        position.attrib.pop('Left', None); position.attrib.pop('Top', None)
        if not position.attrib and not len(position) and position.text is None and position.tail is None:
            clone.remove(position)
    return beautify.normalized(clone), clone.tail


def inherited_branch(node):
    """Anchor coverage in original inherited workflow structure, never sockets."""
    def marker(element):
        return element is not None and (element.get('__derived') == 'true' or bool(element.get('__baseGuid'))
                                       or element.get('__deleted') == 'true')
    def workflow_branch(unit):
        workflow = unit.find('WorkFlow')
        if workflow is None or not (marker(unit) or marker(workflow)):
            return False
        containers = [workflow.find(tag) for tag in ('Nodes', 'ServiceNodes')]
        return any(container is not None and (marker(container) or any(marker(item) for item in container.findall('Item')))
                   for container in containers)
    unit = node.find('Component/Engine/ModelUnit')
    if unit is not None and workflow_branch(unit):
        return True
    return any(ancestor.tag == 'ModelUnit' and workflow_branch(ancestor) for ancestor in node.iterancestors())



def validate(source, contract):
    import interface_api
    import package_metrics
    goal = contract['retained_inherited_preservation']
    beautify.exact_keys(goal, ['source_sha256', 'owners'], ['source_sha256', 'owners'])
    require(goal['source_sha256'] == contract['source_sha256'] == beautify.file_hash(source), 'STALE_SOURCE')
    quality = contract['quality_goal']
    require(quality['kind'] == 'structure' and quality['max_elements'] <= 10 and quality['max_depth'] <= 5
            and quality['max_ports'] == 4, 'STRUCTURAL_GOAL_REQUIRED')
    require(isinstance(goal['owners'], list) and goal['owners'], 'OWNERS_REQUIRED')
    _, data, roots = beautify.load(source); all_nodes = nodes(roots)
    bundle = interface_api.fresh(source, roots, data=data, delivery_context=Path(source).resolve().parent)
    metrics = package_metrics.inventory(roots, api_evidence=bundle)
    interfaces = {(row['module'], row['id']): row for row in package_metrics.interface_rows(metrics)}
    owners = {}; covered = {}
    for row in goal['owners']:
        beautify.exact_keys(row, ['module', 'id', 'basis'], ['module', 'id', 'basis'])
        require(all(isinstance(v, str) and v.strip() for v in row.values()), 'OWNER_IDENTITY_OR_BASIS')
        key = row['module'], row['id']; node = all_nodes.get(key)
        require(row['module'] in contract['selected_modules'] and node is not None and node.find(INNER) is not None
                and not beautify.raw_inherited_context(node)
                and node.get('VendorGuid') == boundary.VENDOR_SUBMODEL and node.get('IsDerivedVendor') != 'true'
                and not node.find('Component').get('ReferencedVendorGuid')
                and node.find('Component/Engine').get(beautify.XSI_TYPE) == 'TBGModelGenericComponentEngine'
                and not any(key in element.attrib for element in (node.find('Component'), node.find('Component/Engine'), node.find('Component/Engine/ModelUnit'))
                            for key in ('__baseGuid', '__derived', '__deleted'))
                and not (node.find('Component').get(beautify.XSI_TYPE) or '').endswith('.DerivedSchemeType'), 'OWN_MATERIALIZED_OWNER_REQUIRED')
        require(not any(key[0] == other[0] and (key[1] == other[1] or key[1].startswith(other[1] + '/')
                    or other[1].startswith(key[1] + '/')) for other in owners), 'OVERLAPPING_OWNERS')
        members = {member: value for member, value in all_nodes.items()
                   if member[0] == key[0] and member[1].startswith(key[1] + '/')}
        raw = {member for member, value in members.items() if inherited_branch(value)}
        unknown = {member for member in raw if member in interfaces and not interfaces[member]['effective_ports_verified']}
        require(raw and unknown, 'ORIGINAL_RAW_UNKNOWN_DESCENDANTS_REQUIRED')
        owners[key] = {'payload': payload(node), 'members': {member[1][len(key[1]):]: value.get('Guid') for member, value in members.items()},
                       'basis': row['basis'], 'raw': sorted(raw)}
        for member in unknown:
            covered[member] = {'owner': key, 'relative_id': member[1][len(key[1]):],
                               'raw_inherited_unknown': interfaces[member]['raw_inherited_unknown']}
    return {'source_sha256': goal['source_sha256'], 'owners': owners, 'covered': covered, 'references': references(data)}


def check_trees(manifest, locations, roots, data, *, _original_multiplicity=None):
    actual = nodes(roots)
    require(references(data) == manifest['references'], 'REFERENCE_METADATA_CHANGED')
    for origin, entry in manifest['owners'].items():
        location = locations.get(origin); node = actual.get(location)
        require(node is not None and payload(node) == entry['payload'], 'OWNER_SUBTREE_CHANGED')
        current = {key[1][len(location[1]):]: value.get('Guid') for key, value in actual.items()
                   if key[0] == location[0] and key[1].startswith(location[1] + '/')}
        require(current == entry['members'], 'OWNER_MEMBERSHIP_CHANGED')
        # Legacy owners remain globally unique. The source-context route may
        # preserve exact original scoped copies, never create another copy.
        if _original_multiplicity is None:
            require(sum(value.get('Guid') == node.get('Guid') for value in actual.values()) == 1, 'OWNER_DUPLICATED')
    if _original_multiplicity is not None:
        from collections import Counter
        identities={identity for module,identity in _original_multiplicity}
        actual_counts=Counter((module,value.get('Guid') or value.get('__baseGuid')) for (module,scope),value in actual.items()
                              if (value.get('Guid') or value.get('__baseGuid')) in identities)
        require(actual_counts == _original_multiplicity, 'ORIGINAL_GUID_MULTIPLICITY_CHANGED')
    return actual


def advance(locations, design):
    import decisions
    ledger = {row['case_id']: row for row in design['ledger']}
    require(len(ledger) == len(design['ledger']), 'DUPLICATE_LEDGER')
    result = {}
    for original, current in locations.items():
        row = ledger.get(decisions.case_id('package', *current, 'workflow'))
        require(row is not None and isinstance(row.get('expected_location'), dict), 'OWNER_LEDGER_MEMBERSHIP')
        target = row['expected_location']; result[original] = target['module'], target['id']
    require(len(set(result.values())) == len(result), 'OWNER_LINEAGE_COLLISION')
    return result


def check(state, output, *, _context=None, _frame_sink=None):
    """Finish-only fresh native inverse/topology chain, then exact final trees."""
    import decisions
    import projection_contracts
    import run_manager
    initial_contract(state)
    if _context is None and 'retained_inherited_preservation' not in state['contract']:
        return None
    require(run_manager.identity(state['source']) == state['source_identity'], 'ORIGINAL_SOURCE_CHANGED')
    require(run_manager.implementation_hash() == state['implementation'], 'IMPLEMENTATION_CHANGED')
    attempts = [row for row in state.get('attempts', []) if row.get('status') == 'verified']
    require(len(attempts) == len(state['stages']) and {row.get('stage_number') for row in attempts} == set(range(1, len(state['stages']) + 1)), 'STAGE_COUNTERS_CHANGED')
    expected = {row[key] for row in state['stages'] for key in ('snapshot', 'plan_snapshot', 'design_snapshot')}
    registered = {name for name in state.get('evidence', {}) if name.startswith('stage-') and (name.endswith('.lgp') or name.endswith('-plan.json') or name.endswith('-design.json'))}
    require(expected == registered, 'STAGE_MEMBERSHIP_CHANGED')
    finalized = state.get('status') == 'finished'
    if any(row.get('status') == 'cleaned' for row in state['stages']):
        require(finalized and Path(output).resolve() == Path(state.get('package', '')).resolve()
                and run_manager.identity(output) == state.get('package_identity'), 'CLEANED_STAGE_REQUIRES_OWN_PUBLISHED_PACKAGE')
    handler = _context if _context is not None else __import__(__name__)
    manifest = handler.validate(state['source'], state['contract'])
    frame=copy.deepcopy(manifest) if _context is not None else manifest
    locations = {key: key for key in manifest['owners']}; stages = []; meaningful = False
    source = Path(state['source']); expected_sha = manifest['source_sha256']
    for index, stage in enumerate(state['stages']):
        context = projection_contracts.stage_delivery_context(state, stage, index)
        run_manager.validate_stage_evidence(state, stage)
        plan_path = run_manager.validate_evidence(state, stage['plan_snapshot'], stage['plan_sha256'])
        design_path = run_manager.validate_evidence(state, stage['design_snapshot'], stage['design_sha256'])
        snapshot = run_manager.validate_evidence(state, stage['snapshot'], stage['identity']['sha256'])
        plan = json.loads(plan_path.read_text(encoding='utf8')); design = json.loads(design_path.read_text(encoding='utf8'))
        step = next((row for row in state['contract']['steps'] if row['id'] == stage.get('step_id')), None)
        receipt = stage.get('design_check', {})
        require((stage.get('status') == 'verified' or finalized and stage.get('status') == 'cleaned') and step is not None and step['operation'] == plan['operation']
                and design.get('technical_plans') == [plan] and beautify.file_hash(source) == expected_sha
                == stage['source_sha256'] == plan['source_sha256'] == design['source_sha256']
                and receipt.get('source_sha256') == expected_sha and receipt.get('output_sha256') == stage['identity']['sha256']
                and receipt.get('correctness_valid') is True, 'STAGE_RECEIPT_OR_CHAIN_CHANGED')
        attempt = next(row for row in attempts if row['stage_number'] == stage['number'])
        require(attempt['step_id'] == stage['step_id'] and
                attempt['fingerprint'] == run_manager.contract_digest({'plan':{key:value for key,value in plan.items() if key != 'source_sha256'}, 'flags':stage['flags']}) and
                attempt['validation_fingerprint'] == run_manager.contract_digest({'plan':plan, 'design':design, 'flags':stage['flags']}) and
                beautify.file_hash(stage['plan']) == stage['plan_sha256'], 'STAGE_ATTEMPT_OR_PLAN_CHANGED')
        # check_design invokes the native operator's verify/inverse itself. Do
        # not replay it a second time, and never trust the stored verified flag.
        inverse=[]
        audit = decisions.check_design(source, snapshot, design, _source_delivery_context=context, _output_delivery_context=context,
            _scope_inverse_sink=inverse if _context is not None and manifest.get('editable_regions') else None)
        require(audit['correctness_valid'] and audit.get('topology_comparison', {}).get('valid') is True, 'FRESH_STAGE_INVERSE_OR_TOPOLOGY_FAILED')
        require(run_manager.contract_digest(audit) == run_manager.contract_digest(receipt), 'STAGE_AUDIT_RECEIPT_CHANGED')
        reports = [row['report'] for row in audit['correctness_checks'] if row.get('operator') == plan['operation'] and row.get('valid')]
        require(len(reports) == 1, 'NATIVE_REPORT_REQUIRED')
        report = reports[0]
        require(all(key in stage['result'] and run_manager.contract_digest(stage['result'][key]) == run_manager.contract_digest(value)
                    for key, value in report.items()), 'NATIVE_RECEIPT_CHANGED')
        locations = advance(locations, design)
        if _context is not None:
            require(all(key == value for key, value in locations.items()), 'SOURCE_CONTEXT_ADDRESS_CHANGED')
        _, data, roots = beautify.load(snapshot)
        if _context is not None:
            kwargs={'_previous':source,'_output':snapshot,'_inverse':inverse[0] if len(inverse)==1 else None,'_step_id':stage.get('step_id')} if manifest.get('editable_regions') else {}
            handler.check_stage_trees(frame, locations, roots, data, plan, report,**kwargs)
        else:
            handler.check_trees(manifest, locations, roots, data)
        # An actual change of original workflow membership by a native D
        # operator is required. Labels, notes and an empty structural plan fail.
        if _context is not None:
            meaningful = meaningful or handler.meaningful(plan, design, source, roots, manifest)
        elif plan['operation'] in ('structure', 'modules'):
            changes = [row for row in design['ledger'] if row.get('expected_location') and row.get('action') != 'retain']
            old = nodes(beautify.load(source)[2]); new = nodes(roots)
            meaningful = meaningful or any(
                (target := row['expected_location']) and any(
                    row['case_id'] == decisions.case_id('package', *key, 'workflow') and
                    (target['module'], target['id']) != key and (target['module'], target['id']) in new for key in old)
                for row in changes)
        stages.append({'number': stage['number'], 'source_sha256': expected_sha, 'output_sha256': stage['identity']['sha256'],
                       'plan_sha256': stage['plan_sha256'], 'design_sha256': stage['design_sha256'], 'native_inverse_verified': True, 'topology_verified': True})
        source = snapshot; expected_sha = stage['identity']['sha256']
    require(stages and beautify.file_hash(output) == expected_sha, 'FINAL_CHAIN_CHANGED')
    _, data, roots = beautify.load(output); handler.check_trees(frame, locations, roots, data)
    if _frame_sink is not None:_frame_sink.append(copy.deepcopy(frame))
    covered = []
    for original, entry in manifest['covered'].items():
        owner = locations[entry['owner']]
        covered.append({'original_module': original[0], 'original_id': original[1], 'module': owner[0],
                        'id': owner[1] + entry['relative_id'], 'owner': list(entry['owner']),
                        'raw_inherited_unknown': entry['raw_inherited_unknown']})
    return {**({'baseline': manifest['baseline'], 'context_digest': manifest['context_digest']} if _context is not None else {}), 'source_sha256': manifest['source_sha256'], 'covered_unknown_interfaces': covered, 'stages': stages,
            'owners': [{'module': key[0], 'id': key[1], 'location': list(locations[key]), 'basis': entry['basis'],
                        'raw_descendants': [list(value) for value in entry['raw']]} for key, entry in manifest['owners'].items()],
            'actual_meaningful_decomposition': meaningful, 'effective_api_verified': False, 'schema_verified': False,
            'movement_permission': False, 'physical_port_goal_verified': False, 'original_goal_achieved': False}


def assess(proof, contract_check, contract):
    """Independent structural assessment; original quality findings stay intact."""
    import package_metrics
    quality = contract_check['quality']; covered = {(row['module'], row['id']) for row in proof['covered_unknown_interfaces']}
    def covered_finding(row):
        return row.get('reason') == 'PORT_LIMIT_UNVERIFIED' and (row.get('module'), row.get('interface_id')) in covered
    remaining = [row for row in quality['violations'] if not covered_finding(row)]
    limitations = [row for row in quality['accepted_limitations'] if not covered_finding(row)]
    interfaces = package_metrics.interface_rows(quality['package_metrics'])
    by_key = {(row['module'], row['id']): row for row in interfaces}
    original_flags = {(row['module'], row['id']): row['raw_inherited_unknown'] for row in proof['covered_unknown_interfaces']}
    for key in covered:
        row = by_key.get(key)
        if (row is None or row['effective_ports_verified'] or row['raw_inherited_unknown'] != original_flags[key]
                or row['schema_verified'] or row['effective_input'] is not None or row['effective_output'] is not None):
            remaining.append({'reason':'REGISTERED_UNKNOWN_API_CHANGED', 'module':key[0], 'id':key[1]})
    # Also inspect unselected own interfaces; preservation cannot hide unknown
    # APIs or known wide APIs outside its exact original membership.
    alternatives = {(row.get('module'), row.get('interface_id')) for row in quality.get('consumer_port_alternatives', [])}
    for row in interfaces:
        key = row['module'], row['id']
        if not row['effective_ports_verified']:
            if (key not in covered and not row.get('preserved_external_opaque')) or row['effective_input'] is not None or row['effective_output'] is not None:
                remaining.append({'reason':'UNREGISTERED_OR_CHANGED_UNKNOWN_API', 'module':key[0], 'id':key[1]})
        if row.get('local_ports_verified') and max(row['input'], row['output']) > 4 and key not in alternatives:
            remaining.append({'reason':'KNOWN_WIDE_LOCAL_API', 'module':key[0], 'id':key[1]})
        if row['effective_ports_verified'] and max(row['effective_input'], row['effective_output']) > 4 and key not in alternatives:
            remaining.append({'reason':'KNOWN_WIDE_API', 'module':key[0], 'id':key[1]})
    missing = [row['id'] for row in contract['steps'] if row['operation'] in ('structure', 'modules') and row['id'] in contract_check['missing_steps']]
    valid = (quality['correctness_valid'] and proof['actual_meaningful_decomposition'] and not remaining and not limitations and not missing
             and all(row['valid'] for row in contract_check['required_results'] + contract_check['required_layouts']))
    proof['structural_assessment'] = {'valid': bool(valid), 'remaining_findings': remaining, 'remaining_limitations': limitations,
                                    'missing_structural_steps': missing, 'excluded_only_exact_registered_unknowns': True}
    return proof
