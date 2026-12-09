"""Source-bound, read-only facts and semantic decisions above public operators.

No business data or embedded code is evaluated. Graph candidates are advisory;
unknown demand is never proof that a component is obsolete.
"""
from collections import defaultdict
import copy
import hashlib
import importlib
import json
import ntpath
from pathlib import Path
import re

import archive
import beautify
import dependencies
import layered_layout
import public_api
import quality
import package_metrics

DECISIONS = (
    ('D01', 'whole-package-analysis', 'analyze', 'SOURCE_INCOMPLETE'),
    ('D02', 'requested-scope', 'preflight', 'OUT_OF_SCOPE'),
    ('D03', 'result-boundaries', 'propose', 'SEMANTIC_BASIS_REQUIRED'),
    ('D04', 'operator-support', 'preflight', 'UNSUPPORTED_OPERATOR'),
    ('D05', 'source-bound-design', 'preflight', 'STALE_ANALYSIS'),
    ('D06', 'technical-plan', 'preflight', 'TECHNICAL_PLAN_REQUIRED'),
    ('D07', 'preservation', 'check-design', 'CORRECTNESS_FAILED'),
    ('D08', 'actual-quality', 'check-design', 'QUALITY_GOAL_UNMET'),
    ('D09', 'total-demand-ledger', 'preflight', 'MISSING_COVERAGE'),
    ('D10', 'completion', 'check-design', 'PARTIAL_ORIGINAL_GOAL'),
    ('D11', 'delivery', 'check-design', 'DELIVERY_UNVERIFIED'),
)
PRINCIPLES = ('result-first', 'source-preparation', 'result-contract', 'cohesion',
              'result-versus-algorithm-reuse', 'necessary-context', 'whole-package',
              'external-effects', 'useful-levels', 'explanatory-documentation')
OPERATORS = {
    'retain': {'supported': True, 'operation': None, 'checks': ['source-bytes', 'location']},
    'structure': {'supported': True, 'operation': 'structure', 'checks': ['quality.validate', 'quality.verify'],
                  'conditional_capabilities': {'independent_regions': {'goal':'independent-regions', 'native':'complete selected scope partition, unchanged pins/inverse/routing; new groups input/output<=4, elements<=10, depth<=5', 'partial_authority':'sealed managed retained_source_context only; original contexts exact at source addresses; original caps remain pending'}, 'native_report_identity':{'source_proof':'fresh affected VIEW identity/producer/link/port closure','actual_proof':'ACTUAL Reports bytes/viewer/lineage before inverse','unrelated_reports':'unchanged residual observers, no blanket file waiver'},'source_restructures':{'policy':'contracted retained source: initial consumer_interface_goal.source_structure_policy=verified; standalone explicit native plan validation remains source-bound','proof':'fresh causal source/registered lineage/API and stage inverse'},'scope_input_projections':{'discovery':'module feasibility SCOPE_INPUT_FORWARDING_CANDIDATE; pure stage, full context still pending','proof':'fresh native owner identity-T input; original API/feed/control retained'},'catalog_relocations.callers': {'source_proof': 'catalog_families.prove',
                    'actual_proof': 'catalog_families.revalidate', 'pin_basis':'all fresh native contributors; private ordinary GlobalID leaf proof; template endpoints are local identities, no category waiver', 'subset': 'complete same-Unit native local family; intact API/overrides/bindings/views; routing-only socket evidence'}}},
    'modules': {'supported': True, 'operation': 'modules', 'checks': ['modules.validate', 'modules.verify'], 'placement': 'integration','discovery':'inspect SOURCE --operation modules; decisions ANALYSIS --section modules; observational only, explicit modules validate required'},
    'archive': {'supported': True, 'operation': 'archive', 'checks': ['archive.validate', 'archive.verify'], 'placement': 'new-archive-only'},
    'editorial': {'supported': True, 'operation': 'editorial', 'checks': ['editorial.validate', 'editorial.verify']},
    'transport_unwrap': {'supported': True, 'operation': 'structure', 'checks': ['transport.validate', 'transport.verify_inverse', 'quality.verify'], 'support': 'conditional', 'subset': 'unobserved context-free native T boundaries with intact supported ordinary operations; structure.transport_unwraps'},
    'boundary_split': {'supported': True, 'operation': 'structure', 'checks': ['boundary_split.validate', 'boundary_split.verify_inverse', 'quality.verify'], 'support': 'conditional', 'discovery': {'command':'search-boundary SOURCE --module MODULE --id SCOPED_ID --max-candidates 128 --max-parts 6','candidate_only':True,'default_max_candidates':128,'default_max_parts':6,'max_candidates':4096,'max_parts':32,'semantic_names_and_basis_required':True}, 'subset': 'private unobserved native T boundaries; preserve mapped sockets, partition intact branches with proven full-T cuts; structure.boundary_splits'},
    'carrier_projection': {'supported': True, 'operation': 'structure', 'checks': ['carrier_projection.validate', 'carrier_projection.verify_inverse', 'quality.verify'], 'support': 'conditional', 'subset': 'retained wide scoped source with diagnosed split guard; ordinary full-T links into narrow identity carriers; native narrow consumer references'},
    'reference_output_forwardings': {'supported': True, 'operation': 'structure', 'support': 'conditional',
        'checks': ['reference_forwarding.prove', 'reference_forwarding.evaluate_transit', 'quality.verify_scope', 'projection_contracts.check'],
        'transit': 'exact affected ROOT N-selected+groups<=N; unchanged inherited screen/depth debt stays pending; new groups strict; final goal unchanged',
        'subset': 'ROOT-only projection-born narrow Ref groups; exact complete fanout via real OutputNode; public owner/API/carrier/callers anchored',
        'write_boundary': 'managed verified source lineage only; standalone validate/bind conditional, apply refuses without fresh sealed-prefix new_refs birth replay'},
    'closed_context_unwrap': {'supported': True, 'operation': 'structure', 'checks': ['closed_context.validate', 'closed_context.verify_inverse', 'quality.verify'], 'support': 'conditional', 'subset': 'pure scoped outputless private context; intact children/catalogs/views and proved input bypass; structure.closed_context_unwraps'},
    'reference_specialization': {'supported': True, 'operation': 'structure', 'checks': ['reference_specialization.validate', 'reference_specialization.verify_inverse', 'quality.verify'], 'support': 'conditional', 'subset': 'pure scoped native Ref distribution by proved private consumer; original Ref and residual remain; structure.reference_specializations'},
    'scope_input_projection': {'supported': True, 'operation': 'structure', 'checks': ['scope_input_projection.validate', 'scope_input_projection.verify_inverse', 'quality.verify'], 'support': 'conditional', 'subset': 'pure scoped native owner identity-T input forwarding; original API/feed/control retained; fresh full actual members and inverse; structure.scope_input_projections'},
    'input_internalization': {'supported': True, 'operation': 'structure', 'checks': ['input_internalization.validate', 'input_internalization.verify_inverse', 'quality.verify'], 'support': 'conditional', 'subset': 'same-parent-scope private identity-T inputs: move existing native Ref/binding via references, or use one identity carrier and inner Ref for a single direct delivery or an explicit group of 2–4 outputs of the same producer; exact original output lineage and fresh final infrastructure proof; structure.input_internalizations'},
    'module_root': {'supported': True, 'operation': 'modules', 'checks': ['modules.validate', 'modules.verify', 'module_inputs.prove', 'module_inputs.inverse', 'root_carriers.prove', 'root_carriers.inverse'], 'support': 'conditional', 'subset': 'closed whole models, legacy identity T input consumption, or explicit preserved consumer boundary via native reference carrier; destination_placement=root'},
    'archive_append': {'supported': True, 'operation': 'archive', 'checks': ['archive.validate', 'archive.verify'], 'support': 'conditional', 'subset': 'one unobserved root archive with known context and closed appended trees; archive_policy=append-existing'},
}
OPERATORS['structure']['conditional_capabilities']['common_starts'] = {
    'public': 'common_starts:[{module,scope,link_ids,basis}] binds complete current direct fanout; optional retain_data_inputs and allow_native_lgd',
    'registration': 'original editable-region common_start_link_ids and mode agreement; exact owner/scope/step/members; one rewrite per original scope/run',
    'proof': 'own Generic/native InputNode; Excel or explicitly qualified literal LGD with unused Connection; zero incoming data cuts into every used start prefix including nonstart descendants; shared routes; actual full workflow inverse; fresh managed replay',
    'limits': 'independent pins and caps 4/10/5 unchanged; Connection never typed transport; completion outside authority',
    'native_execution': 'not_performed', 'activation_equivalence': 'unverified',
}

OPERATORS['structure']['conditional_capabilities']['retained_table_references'] = {
    'public': 'retained_table_references:[{module,scope,reference,producer}]',
    'proof': 'named nested native Ref with exact local ROOT producer, binding, complete output API and original fanout',
    'placement': 'Ref and producer anchored; their verified table outputs may supply moved group members',
    'verification': 'fresh actual anchor proof and exact Structure delivery inverse; ordinary caps and other guards apply',
}

REASONS = {
    'SOURCE_INCOMPLETE': 'Source or dependency domain could not be fully observed.',
    'OUT_OF_SCOPE': 'Selected modules restrict writes, not global analysis.',
    'SEMANTIC_BASIS_REQUIRED': 'An agent must explain the result and chosen boundary.',
    'UNSUPPORTED_OPERATOR': 'The requested transformation has no verified operator.',
    'UNKNOWN_OPERATOR': 'Operator is absent from the capability registry.',
    'STALE_SOURCE': 'Source bytes differ from the agreed design.',
    'STALE_ANALYSIS': 'Dependency or analysis facts changed.',
    'MISSING_COVERAGE': 'Every observed object requires exactly one decision.',
    'DUPLICATE_DECISION': 'An object occurs more than once in the decision ledger.',
    'UNKNOWN_CASE': 'A decision does not refer to an observed source object.',
    'TECHNICAL_LEDGER_MISMATCH': 'The semantic ledger does not cover exactly the affected technical scope.',
    'TECHNICAL_LOCATION_MISMATCH': 'The agreed location is absent from the operator-generated prediction.',
    'TECHNICAL_PLAN_REQUIRED': 'Changed decisions require a matching validated public plan.',
    'CORRECTNESS_FAILED': 'Actual operator verification did not prove preservation.',
    'QUALITY_GOAL_UNMET': 'Actual screens, interfaces or depth exceed agreed limits.',
    'PARTIAL_ORIGINAL_GOAL': 'The original quality goal remains unmet.',
    'DELIVERY_UNVERIFIED': 'Delivery and native execution are outside this read-only check.',
    'REFERENCED_PROVIDER': 'A reference observes this producer result.',
    'REUSED_ALGORITHM': 'A vendor instance invokes this algorithm; it is not a shared result.',
    'MANUAL_VIEW': 'A model view observes this object.',
    'PUBLIC_CONTEXT': 'Published declarations require their existing context.',
    'RESOURCE_EFFECT': 'A resource is read or written; isolation is not obsolescence.',
    'RESOURCE_WRITE': 'A resource write is an independently observable effect.',
    'SOURCE_PRODUCT_UNRESOLVED': 'A relevant multi-output source boundary lacks complete port or consumer proof.',
    'INDEPENDENT_SOURCE_PRODUCTS': 'A model bundles independent ready source products without a proved common result.',
    'EXPORT_EFFECT': 'An export has an independently observable effect.',
    'REQUIRED_CONSUMER': 'A demanded downstream effect depends on this producer.',
    'CONTROL_CONTEXT': 'Control or variable semantics require explicit context.',
    'UNKNOWN_SEMANTICS': 'Demand cannot be established from known static facts.',
    'DEMAND_BASIS_REQUIRED': 'Archive selection requires a truthful basis for the user-selected scope and cannot override required demand.',
    'TRANSPORT_UNWRAP_UNSUPPORTED': 'Transport unwrapping is not implemented.',
    'DIRECT_MODULE_PLACEMENT_UNSUPPORTED': 'Direct destination-root placement is not implemented.',
    'EXISTING_ARCHIVE_UNSUPPORTED': 'Appending to an existing archive is not implemented.',
    'SOURCE_IDENTITY_PROOF_MISSING': 'The operator did not preserve provenance for an observed source object.',
    'TRANSPORT_REMOVAL_UNPROVED': 'Only transport objects removed by a verified structure prestage may disappear.',
    'BOUNDARY_REMOVAL_UNPROVED': 'Only the private native shell and canonical services retired by a verified boundary split may disappear.',
    'PORT_LIMIT_REQUIRED': 'Every own submodel/reference must satisfy the declared ordinary input and output port limits at every depth.',
    'PORT_LIMIT_UNVERIFIED': 'A raw/inherited model has an unknown effective API; a small XML delta does not prove the strict port limit.',
    'LOCATION_MISMATCH': 'Actual object location differs from the agreed location.',
}


def registry():
    return {'decisions': [{'id': identity, 'purpose': purpose, 'command': command,
                           'stop_reason': reason, 'reference': 'decisions.md#' + identity.lower(),
                           'principles': ['P%02d' % n for n in range(1, 11)] if identity in ('D03', 'D08') else []}
                          for identity, purpose, command, reason in DECISIONS],
            'principles': [{'id': 'P%02d' % n, 'purpose': purpose, 'reference': 'design-principles.md#p%02d' % n}
                           for n, purpose in enumerate(PRINCIPLES, 1)],
            'operators': copy.deepcopy(OPERATORS), 'reason_codes': dict(REASONS)}


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


def case_id(domain, module, identity, kind):
    return 'case-' + digest([domain, module, identity, kind])[:24]


def _owned_node_elements(node):
    walk=beautify.etree.iterwalk(node,events=('start',))
    for _,element in walk:
        if element.tag=='ModelUnit':
            walk.skip_subtree()
        else:
            yield element


def analyze(source, selected_modules=None, *, _api_bundle=None, _delivery_context=None):
    source_sha = beautify.file_hash(source)
    _, data, modules = beautify.load(source)
    if selected_modules is not None and (not isinstance(selected_modules, list) or not all(isinstance(module, str) for module in selected_modules)): raise ValueError('Selected modules must be a string list')
    selected = sorted(modules) if selected_modules is None else list(selected_modules)
    if not selected or len(set(selected)) != len(selected) or any(module not in modules for module in selected):
        raise ValueError('Unknown/duplicate/empty selected modules')
    import interface_api
    api_bundle = interface_api.fresh(source, modules, data=data, delivery_context=_delivery_context, reuse=_api_bundle)
    effective, _, resolution = api_bundle.resolution
    extra = {name: payload for name, payload in data.items() if name.endswith('.xml') and not name.endswith('/Unit.xml')}
    domains = [('package', modules, extra)]
    contexts = {'package':Path(_delivery_context or Path(source).parent).resolve()}
    objects = []; facts = []; screens = []; candidates = []; resources = defaultdict(list); raw_contexts = {}
    import planning_feasibility
    publication_bounds = []
    for domain, roots, extra_xml in domains:
        index = dependencies.build(roots, extra_xml)
        if domain == 'package':
            publication_bounds.extend(planning_feasibility.published_interface_bounds(roots, index['observations']))
        lookup = {}
        for record in index['objects']:
            key = case_id(domain, record['module'], record['id'], record['kind'])
            row = {**record, 'case_id': key, 'domain': domain,
                   'write_scope': 'selected' if domain == 'package' and record['module'] in selected else 'out_of_scope',
                   'direct_geometry_editable':domain=='package' and record['module'] in selected and record['kind']=='workflow' and not record['scope'].startswith('$catalog:'), 'evidence_ids': [], 'reason_codes': [], 'demand': 'unknown',
                   'role': {'value': 'unknown', 'basis': 'inferred', 'business_meaning': None}}
            objects.append(row); lookup[(row['module'], row['kind'], row['id'])] = key
        domain_cases = {row['case_id']:row for row in objects if row['domain'] == domain}
        def reference(record):
            return lookup.get((record.get('module'), record.get('kind'), record.get('id')))
        for observation in index['observations']:
            kind = observation['dependency_type']
            fact_type = 'reference' if kind == 'node_reference' else 'vendor' if kind.startswith('vendor') else 'view' if kind in ('catalog_view', 'external_xml') else 'unknown'
            facts.append({'type': fact_type, 'subtype': kind, 'domain': domain,
                          'consumer': reference(observation['consumer']),
                          'targets': sorted(filter(None, (reference(row) for row in observation['targets']))),
                          'status': observation['status'], 'xml_path': observation['xml_path'], 'basis': 'observed'})
        for module, root in roots.items():
            for unit, scope in dependencies.unit_scopes(root):
                workflow = unit.find('WorkFlow'); node_map = beautify.node_map(workflow)
                for identity, node in node_map.items():
                    key = lookup[(module, 'workflow', beautify.scoped(scope, identity))]
                    row = domain_cases[key]
                    inherited = beautify.raw_inherited_context(node)
                    if inherited:
                        raw_contexts[domain, module, row['id']] = inherited
                        row['direct_geometry_editable'] = False
                        for item in inherited:
                            facts.append({'type':'unknown', 'subtype':'inherited_record_context', 'domain':domain, 'consumer':key,
                                          'targets':[], 'status':'unknown', 'basis':'observed', 'xml_path':item['xml_path']})
                    engine = node.find('Component/Engine'); engine_type = engine.get(beautify.XSI_TYPE, '') if engine is not None else ''
                    row.update(raw_inherited_unknown=bool(inherited), engine_type=engine_type, label=node.get('DisplayName'), ordinary=node.getparent().tag == 'Nodes',
                               ports={'input':len(node.findall('InputPorts/Item')), 'output':len(node.findall('OutputPorts/Item'))})
                    if not inherited and 'Import' in engine_type: row['role']['value'] = 'extraction'
                    if not inherited and 'Export' in engine_type:
                        row['role']['value'] = 'publication'; row['reason_codes'].append('EXPORT_EFFECT')
                    if not inherited and engine_type in archive.SAFE_ENGINES and 'Model' not in engine_type: row['role']['value'] = 'transformation'
                    if any(marker in engine_type.lower() for marker in ('loop', 'control', 'variables')):
                        row['reason_codes'].append('CONTROL_CONTEXT')
                    for element in _owned_node_elements(node):
                        if not isinstance(element.tag, str): continue
                        if element.tag.lower() in ('code', 'script', 'python', 'pythoncode', 'program') and (element.text or '').strip():
                            facts.append({'type':'unknown', 'subtype':'opaque_code', 'domain':domain, 'consumer':key, 'targets':[], 'status':'unknown', 'basis':'observed'})
                        if any(re.search(r'(?<!\w)Var(?!\w)', value) for value in [element.text or '', *element.attrib.values()]):
                            facts.append({'type':'variable', 'subtype':'ambient_variable', 'domain':domain, 'consumer':key, 'targets':[], 'status':'unknown', 'basis':'observed'})
                        for name, value in element.attrib.items():
                            if name.lower() not in ('filename', 'path', 'file', 'directory', 'sourcefile', 'librarypath') or not value: continue
                            access = 'unknown' if inherited else 'write' if 'Export' in engine_type else 'read' if 'Import' in engine_type else 'unknown'
                            static = archive.literal_file(value) and not value.startswith(('\\\\','//')) and not re.fullmatch(r'(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?',ntpath.basename(value),re.I) and not (ntpath.splitdrive(value)[0] and not ntpath.isabs(value))
                            token = ntpath.normcase(ntpath.normpath(ntpath.join(str(contexts[domain]),value))) if static else None

                            if token and not inherited: resources[(domain, token)].append((key, access))
                            row['reason_codes'].append('RESOURCE_EFFECT')
                            if access == 'write': row['reason_codes'].append('RESOURCE_WRITE')
                            facts.append({'type':'resource', 'subtype':access, 'domain':domain, 'consumer':key, 'targets':[],
                                          'resource':value, 'resource_key':digest(token) if token else None, 'status':'resolved' if static and not inherited else 'unknown', 'basis':'observed'})
                for element in workflow:
                    if isinstance(element.tag, str) and element.tag not in {*beautify.NODE_CONTAINERS, *beautify.LINK_CONTAINERS, 'Annotations'}:
                        facts.append({'type':'unknown', 'subtype':'workflow_context', 'domain':domain, 'consumer':None,
                                      'targets':[lookup[(module, 'workflow', beautify.scoped(scope, guid))] for guid in node_map],
                                      'status':'unknown', 'basis':'observed', 'xml_path':workflow.getroottree().getpath(element)})
                for container in beautify.LINK_CONTAINERS:
                    for link in workflow.findall(container + '/Item'):
                        edge = beautify.endpoints(link)
                        endpoints = [lookup.get((module, 'workflow', beautify.scoped(scope, guid))) if guid else None for guid in (edge[0], edge[2])] if edge else [None, None]
                        source_info = beautify.port_info(effective.get((module, scope, edge[0]), node_map[edge[0]]), edge[1], 'Output') if edge and edge[0] in node_map else None
                        target_info = beautify.port_info(effective.get((module, scope, edge[2]), node_map[edge[2]]), edge[3], 'Input') if edge and edge[2] in node_map else None
                        kind = source_info['kind'] if source_info and target_info and source_info['kind'] == target_info['kind'] else 'unknown'
                        facts.append({'type':'control' if container == 'ServiceLinks' else 'variable' if kind == 'V' else 'data' if kind in ('T', 'Tree') else 'unknown',
                                      'subtype':container, 'port_kind':kind, 'domain':domain, 'consumer':endpoints[1], 'targets':[endpoints[0]] if endpoints[0] else [],
                                      'status':'resolved' if all(endpoints) and (kind != 'unknown' or container == 'ServiceLinks') else 'unknown', 'basis':'observed',
                                      'module':module, 'scope':scope, 'link_guid':link.get('Guid'), 'xml_path':link.getroottree().getpath(link),
                                      'source_port_guid':edge[1] if edge else None, 'target_port_guid':edge[3] if edge else None,
                                      'physical_edge_id':'edge-'+digest([domain,module,scope,container,link.get('Guid'),link.getroottree().getpath(link)])[:24]})
                if scope.startswith('$catalog:'): continue
                ordinary = workflow.findall('Nodes/Item')
                screens.append({'domain':domain, 'module':module, 'scope':scope, 'elements':len(ordinary),
                                'raw_inherited_inventory':bool(beautify.raw_inherited_context(workflow) or any(beautify.raw_inherited_context(node) for node in ordinary)),
                                'write_scope':'selected' if domain == 'package' and module in selected else 'out_of_scope',
                                'max_ports':max((max(len(node.findall('InputPorts/Item')), len(node.findall('OutputPorts/Item'))) for node in ordinary), default=0),
                                'depth':len(scope.split('/')) if scope else 0,
                                'raw_nodes':sum(node.find('Component/Engine/ModelUnit/WorkFlow') is None for node in ordinary)})
                graph = layered_layout.graph(workflow)
                for component in graph['weak']:
                    members = sorted(lookup[(module, 'workflow', beautify.scoped(scope, guid))] for guid in component if guid in graph['ordinary'])
                    if members: candidates.append({'id':'candidate-' + digest(members)[:24], 'domain':domain, 'module':module, 'scope':scope,
                                                   'members':members, 'basis':'observed_connected_component', 'business_meaning':None, 'automatic_selection':False})
    for (domain, token), rows in resources.items():
        writers = sorted({key for key, access in rows if access == 'write'}); readers = sorted({key for key, access in rows if access == 'read'})
        if writers and readers:
            for reader in readers: facts.append({'type':'resource', 'subtype':'write_read_stage', 'domain':domain, 'consumer':reader, 'targets':writers, 'status':'resolved', 'basis':'inferred_literal_path_match'})
            for row in objects:
                if row['case_id'] in writers: row['role']['value'] = 'intermediate_resource_write'
                if row['case_id'] in readers: row['role']['value'] = 'intermediate_resource_read'
    facts = sorted({digest(row):row for row in facts}.values(), key=lambda row: json.dumps(row, sort_keys=True))
    for fact in facts: fact['evidence_id'] = 'fact-' + digest(fact)[:24]
    by_case = {row['case_id']:row for row in objects}
    for fact in facts:
        reason = {'node_reference':'REFERENCED_PROVIDER', 'vendor_instance':'REUSED_ALGORITHM', 'vendor_base':'PUBLIC_CONTEXT',
                  'published_declaration':'PUBLIC_CONTEXT', 'catalog_view':'MANUAL_VIEW', 'external_xml':'MANUAL_VIEW'}.get(fact['subtype'])
        for key in [fact['consumer'], *fact['targets']]:
            if key not in by_case: continue
            by_case[key]['evidence_ids'].append(fact['evidence_id'])
            if reason and key in fact['targets']: by_case[key]['reason_codes'].append(reason)
            if fact['type'] in ('control', 'variable'): by_case[key]['reason_codes'].append('CONTROL_CONTEXT')
            if fact['status'] != 'resolved' or fact['subtype'] in ('opaque_code', 'ambient_variable'): by_case[key]['reason_codes'].append('UNKNOWN_SEMANTICS')
    # Protection and positive demand are separate. An unused reference or read
    # protects identity/resource context but cannot prove business necessity.
    import agent_graph
    graph = agent_graph.build(source, domains, objects, facts)
    result_dependencies = agent_graph.result_dependencies(graph['hierarchy'], domains, graph['flow']['boundary_transitions'], graph['flow']['barriers'])
    seeds = {key for key, row in by_case.items() if set(row['reason_codes']) & {'EXPORT_EFFECT', 'RESOURCE_WRITE', 'MANUAL_VIEW', 'REUSED_ALGORITHM'}}
    for fact in facts:
        if fact['subtype'] not in ('vendor_base', 'published_declaration'): continue
        for key in fact['targets']:
            attributes = result_dependencies['nodes'][key].get('attributes', {})
            # mvInternal is reference accessibility, not a business publication.
            if fact['subtype'] == 'published_declaration' and attributes.get('Visibility') == 'mvInternal' and not attributes.get('PublishedName') and not attributes.get('Name'): continue
            seeds.add(key)
    required = set(seeds); pending = list(seeds)
    non_result_dependencies = defaultdict(set)
    for fact in facts:
        if fact['status'] == 'resolved' and fact['type'] in ('control', 'variable', 'vendor', 'resource'):
            non_result_dependencies[fact['consumer']].update(fact['targets'])
    while pending:
        consumer = pending.pop()
        # Only an independently observed object seeds all of its result ports.
        # Traversing a demanded wrapper/reference output does not seed siblings.
        initial = [port['id'] for port in result_dependencies['nodes'][consumer]['ports'] if port['direction'] in ('Input', 'Output')]
        closure = agent_graph.result_closure(result_dependencies, initial, demand=True)
        required.update(closure['closure_cases'])
        for target in {target for case in [consumer, *closure['closure_cases']] for target in non_result_dependencies[case]} - required:
            if target not in by_case: continue
            required.add(target); pending.append(target)
    for key in required - seeds: by_case[key]['reason_codes'].append('REQUIRED_CONSUMER')
    products = []
    for component in candidates:
        members = set(component['members']); predecessors = defaultdict(set); consumers = defaultdict(set)
        for fact in facts:
            if fact['type'] != 'data' or fact['consumer'] not in members: continue
            for target in fact['targets']:
                if target in members: predecessors[fact['consumer']].add(target); consumers[target].add(fact['consumer'])
        endpoints = sorted(key for key in members if not consumers[key] or len(consumers[key]) > 1 or by_case[key]['role']['value'] == 'publication')
        for endpoint in endpoints[:32]:
            upstream = set(); pending = [endpoint]
            while pending and len(upstream) < 256:
                current = pending.pop()
                if current in upstream: continue
                upstream.add(current)
                pending.extend(predecessors[current] - upstream)
            products.append({'id':'product-' + digest([component['id'], endpoint])[:24], 'domain':component['domain'], 'module':component['module'], 'scope':component['scope'],
                             'result':endpoint, 'members':sorted(upstream), 'consumers':sorted(consumers[endpoint]), 'basis':'observed_data_predecessors',
                             'business_meaning':None, 'automatic_selection':False, 'membership_complete':not (set(pending) - upstream),
                             'role_proposal':by_case[endpoint]['role']['value'], 'operator':'structure', 'support':'requires_exact_public_plan_preflight'})
        component['product_candidates_omitted'] = max(0, len(endpoints) - 32)
    eligibility = {}; archive_components = []; archive_cuts = []
    for module in archive.inspect(source,_api_bundle=api_bundle,_delivery_context=_delivery_context)['modules']:
        for candidate in module.get('terminal_cut_candidates', []):
            key = case_id('package', module['module'], candidate['id'], 'workflow')
            archive_cuts.append({**candidate, 'case_id': key, 'demand': 'required' if key in required else 'unknown'})
        for component in module['components']:
            component = copy.deepcopy(component)
            if any(domain == 'package' and owner == module['module'] and any(identity == root or identity.startswith(root + '/') for root in component['roots'])
                   for domain, owner, identity in raw_contexts):
                component['eligible'] = False
                component['exclusions'].append({'node':None, 'reasons':['unresolved inherited record/context']})
            identity = 'archive-component-' + digest([module['module'], component['scope'], component['roots']])[:24]
            archive_components.append({'id':identity, 'module':module['module'], 'scope':component['scope'], 'roots':component['roots'],
                                       'eligible':component['eligible'], 'exclusions':[{'node':row['node'], 'reasons':row['reasons']} for row in component['exclusions']],
                                       'demand_basis_required':True})
            for root in component['roots']:
                eligibility[(module['module'], root)] = {'eligible':component['eligible'], 'component_id':identity}
    for row in objects:
        row['reason_codes'] = sorted(set(row['reason_codes']))
        row['evidence_ids'] = sorted(set(row['evidence_ids']))
        row['demand'] = 'required' if row['case_id'] in required else 'unknown'
        row['archive_eligibility'] = eligibility.get((row['module'], row['id'])) if row['domain'] == 'package' else None
        row['allowed_actions'] = ['retain'] + (['editorial', 'structure'] if row['direct_geometry_editable'] else [])
        if row['archive_eligibility'] and row['archive_eligibility']['eligible'] and row['write_scope'] == 'selected': row['allowed_actions'].append('archive_with_explicit_demand_basis')
    # Graph topology is already proved; refresh explanatory object fields only.
    for projection in ('hierarchy', 'flow'):
        for node in graph[projection].get('nodes', []):
            if node['case_id'] not in by_case:continue
            node.update({field: copy.deepcopy(by_case[node['case_id']][field]) for field in ('demand', 'reason_codes', 'evidence_ids')})
    result = {'schema':'package-beautify-analysis-1', 'source_sha256':source_sha, 'selected_modules':sorted(selected),
              'libraries':copy.deepcopy(resolution['libraries']),
              'archive_components':archive_components, 'archive_cut_candidates':archive_cuts, 'objects':sorted(objects, key=lambda row:row['case_id']), 'facts':facts, 'screens':screens, 'candidates':candidates, 'product_candidates':products,
              'capabilities':registry(), 'native_execution_verified':False}
    result['graph'] = graph
    result['package_metrics'] = package_metrics.inventory(modules,source_graph=graph['hierarchy'],source_roots=modules,source_data=data,actual_data=data,api_evidence=api_bundle)
    canonical_screens = {(row['module'],row['scope']):row for row in result['package_metrics']['screens']}
    for screen in screens:
        current = canonical_screens.get((screen['module'],screen['scope'])) if screen['domain']=='package' else None
        screen.update(max_ports_basis='legacy raw all ordinary-node XML ports',
                      max_interface_ports=current['max_interface_ports'] if current else None,
                      interface_ports_verified=current['interface_ports_verified'] if current else False,
                      interface_port_basis=current['interface_port_basis'] if current else 'unavailable for this non-live-own-package scope')
        if current:screen['control_observations']=copy.deepcopy(current['control_observations'])
    result['source_product_diagnostics'] = agent_graph.source_products(modules, extra, graph['hierarchy'], result_dependencies)
    result['scope_cohesion_diagnostics'] = agent_graph.scope_cohesion(graph['hierarchy'], facts, graph['flow']['barriers'], screens)
    import draft_branches
    result['draft_branch_diagnostics'] = draft_branches.diagnose(source, domains, graph['hierarchy'], facts, source_sha,
        _api_bundle=api_bundle, _delivery_context=_delivery_context)
    import modules as module_operator
    result['planning_evidence']={'whole_project':'semantic proposal required','nearest_stage':'explicit public bind/preflight required; analysis is not validation','later_stages':'pending','final_strict_proof':'requires actual output and fresh effective API; unknown never zero','plan_only_request':'offer one concrete whole-package semantic proposal and named remaining evidence obligations; no package apply'}
    result['module_feasibility_diagnostics']=module_operator.inspect(source,_api_bundle=api_bundle,_delivery_context=_delivery_context)['feasibility']
    if source_sha != beautify.file_hash(source): raise ValueError('STALE_SOURCE: source changed during analysis')
    import editorial
    if publication_bounds:
        result['published_interface_bounds'] = publication_bounds
    result['note_display']=editorial.note_display_facts(data)
    result['note_effects']=editorial.note_effect_facts(modules,result['source_sha256'],selected)
    result['available_note_scopes']=[module+':'+scope for module in sorted(selected) for scope in beautify.workflows(modules[module])]
    result['analysis_sha256'] = digest(result)
    return result


def propose(source, selected_modules=None, quality_goal=None, *, _api_bundle=None):
    context={'api_bundle':_api_bundle} if _api_bundle is not None else {}
    result=_proposal(_call_analysis(source,selected_modules,context),quality_goal)
    import planning_templates
    result['planning_snapshot']=planning_templates.snapshot(source,result['analysis'],result['design']['quality_goal'])
    _fresh_call(source,context)
    return result


def _call_analysis(source, selected_modules, context):
    if selected_modules is not None and (not isinstance(selected_modules,list) or not all(isinstance(module,str) for module in selected_modules)):
        raise ValueError('Selected modules must be a string list')
    if 'analysis' not in context:
        context['source_path']=str(Path(source).resolve())
        context['delivery_path']=str(Path(context.get('delivery_context') or Path(source).parent).resolve())
        context['source_sha256']=beautify.file_hash(source)
        context['dependencies']=quality.dependency_files(source,context.get('delivery_context'))
        context['analysis']=analyze(source,selected_modules,_api_bundle=context.get('api_bundle'),_delivery_context=context.get('delivery_context'))
    _fresh_call(source,context)
    if selected_modules is not None and sorted(selected_modules) != sorted(context['analysis']['selected_modules']):
        raise ValueError('STALE_ANALYSIS: selected modules changed during call')
    return context['analysis']


def _fresh_call(source, context):
    """Cheap source/dependency snapshot check, including absent/present changes.

    No graph rebuilding and no cross-call cache. Resolved paths and hashes are
    checked again before trusting any per-call projection or returning success.
    """
    if str(Path(source).resolve())!=context['source_path']:raise ValueError('STALE_SOURCE')
    if str(Path(context.get('delivery_context') or Path(source).parent).resolve())!=context['delivery_path']:
        raise ValueError('STALE_ANALYSIS: delivery context changed during call')
    if beautify.file_hash(source)!=context['source_sha256']:raise ValueError('STALE_SOURCE')
    if quality.dependency_files(source,context.get('delivery_context')) != context['dependencies']:
        raise ValueError('STALE_ANALYSIS: source reference metadata changed during call')


def _proposal(analysis, quality_goal):
    design = {'schema':'package-beautify-design-1', 'source_sha256':analysis['source_sha256'], 'analysis_sha256':analysis['analysis_sha256'],
              'selection_state':'pending', 'selected_modules':analysis['selected_modules'], 'quality_goal':quality_goal or {'kind':'structure', 'max_elements':10, 'max_ports':4, 'max_depth':5, 'exceptions':[], 'require_submodels':True, 'require_port_limit':True, 'module_count':{'min':2,'max':5}}, 'technical_plans':[],
              'ledger':[{'case_id':row['case_id'], 'rule_id':'D09', 'write_scope':row['write_scope'], 'action':'retain', 'operator':'retain',
                         'basis':'Retain until an explicit semantic decision is made.', 'evidence_ids':row['evidence_ids'],
                         'expected_location':{'module':row['module'], 'id':row['id']}, 'reason_codes':row['reason_codes']}
                        for row in analysis['objects']]}
    import planning_feasibility
    conflicts = planning_feasibility.public_interface_conflicts(analysis, design['quality_goal'])
    return {'analysis':analysis, 'design':design, 'candidates':analysis['candidates'], 'product_candidates':analysis['product_candidates'],
            'semantic_selection_required':True, **({'public_interface_conflicts': conflicts} if conflicts else {})}


def validate_goal(goal, screens=None):
    if not isinstance(goal, dict) or goal.get('kind') not in ('editorial', 'structure'): raise ValueError('Explicit quality goal kind required')
    if goal['kind'] == 'editorial':
        beautify.exact_keys(goal, ['kind'], ['kind']); return
    beautify.exact_keys(goal, ['kind', 'max_elements', 'max_ports', 'max_depth', 'exceptions', 'require_submodels', 'require_port_limit', 'scope_limits', 'module_count'], ['kind', 'max_elements', 'max_ports', 'max_depth', 'exceptions'])
    if any(type(goal[key]) is not int or goal[key] <= 0 for key in ('max_elements', 'max_ports', 'max_depth')): raise ValueError('Positive integer quality limits required')
    if 'require_submodels' in goal and type(goal['require_submodels']) is not bool: raise ValueError('require_submodels must be boolean')
    if 'require_port_limit' in goal and type(goal['require_port_limit']) is not bool: raise ValueError('require_port_limit must be boolean')
    if 'module_count' in goal:
        criterion=goal['module_count']
        if not isinstance(criterion,dict):raise ValueError('Invalid module_count')
        beautify.exact_keys(criterion,['min','max','user_request_basis'],['min','max'])
        if type(criterion['min']) is not int or type(criterion['max']) is not int or criterion['min']!=2 or criterion['max']<2:raise ValueError('module_count requires min=2 and max>=2')
        if 'user_request_basis' in criterion and (not isinstance(criterion['user_request_basis'],str) or not criterion['user_request_basis'].strip()):raise ValueError('Explicit user_request_basis required')
        if criterion['max']>5 and not criterion.get('user_request_basis'):raise ValueError('Expanded module_count requires explicit user_request_basis')

    if 'scope_limits' in goal:
        if not isinstance(goal['scope_limits'], list): raise ValueError('Invalid scope limits')
        seen_limits = set()
        for row in goal['scope_limits']:
            if not isinstance(row, dict) or set(row) != {'module', 'scope', 'max_elements', 'basis'}: raise ValueError('Invalid scope limit keys')
            if not all(isinstance(row[key], str) for key in ('module', 'scope', 'basis')) or not row['basis'].strip() or not row['module']: raise ValueError('Invalid scope limit identity/basis')
            if type(row['max_elements']) is not int or row['max_elements'] <= 0: raise ValueError('Invalid scope limit budget')
            key = (row['module'], row['scope'])
            if key in seen_limits: raise ValueError('Duplicate scope limit')
            if screens is not None and key not in {(view['module'], view['scope']) for view in screens if view['domain'] == 'package'}: raise ValueError('Unknown scope limit module/scope')
            seen_limits.add(key)
    if not isinstance(goal['exceptions'], list): raise ValueError('Explicit quality exceptions required')
    seen = set()
    for row in goal['exceptions']:
        beautify.exact_keys(row, ['module', 'scope', 'metric', 'basis'], ['module', 'scope', 'metric', 'basis'])
        if not all(isinstance(row[key], str) for key in ('module', 'scope', 'metric')): raise ValueError('Invalid quality exception identity')
        key = (row['module'], row['scope'], row['metric'])
        if row['metric'] not in ('elements', 'max_ports', 'depth', 'root_raw_nodes', 'wrapping_chain', 'empty_group', 'sole_root_shell', 'independent_source_products') or key in seen or not isinstance(row['basis'], str) or not row['basis'].strip(): raise ValueError('Invalid/duplicate quality exception')
        seen.add(key)


def _partition_admission_findings(findings,proof):
    import retained_source_context
    from collections import Counter
    retained=[];remaining=[]
    available=Counter(retained_source_context.finding_identity(row,proof['baseline']['finding_edge_aliases']) for row in proof['baseline']['findings'] if row.get('metric')=='source_product_proof') if proof else Counter()
    for row in findings:
        keep=False
        if proof and row['metric']=='source_product_proof':
            identity=retained_source_context.finding_identity(row,proof['finding_edge_aliases'])
            entry=proof['completion_finding_correspondence'].get(identity,{})
            canonical=entry.get('baseline',identity)
            keep=bool(available[canonical]) and (retained_source_context.pending_finding(row,proof) or entry.get('key')==[row['module'],row['scope'],row['metric']])
            if keep:available[canonical]-=1
        (retained if keep else remaining).append(row)
    return retained,remaining


def _source_product_policy_findings(products,goal,affected):
    findings=[]
    for row in products:
        if row['module'] not in affected:continue
        if row['classification']=='unresolved' and row['source_candidate']:
            findings.append({'reason':'SOURCE_PRODUCT_UNRESOLVED','module':row['module'],'scope':row['id'],'metric':'source_product_proof','products':row['products']})
        if row['violation'] and not any(item['module']==row['module'] and item['scope']==row['id'] and item['metric']=='independent_source_products' for item in goal['exceptions']):
            findings.append({'reason':'INDEPENDENT_SOURCE_PRODUCTS','module':row['module'],'scope':row['id'],'metric':'independent_source_products','actual':len(row['products']),'limit':1,'products':row['products']})
    return findings


def _prospective_structural_admission(source,design,analysis,context):
    """Existing source-product policy on the one rebuilt candidate, not consent."""
    import agent_graph,retained_source_context
    from collections import Counter
    binding={'source_sha256':analysis['source_sha256'],'analysis_sha256':analysis['analysis_sha256'],
        'design_sha256':digest(design),'plan_sha256':digest(design['technical_plans'][0]) if len(design['technical_plans'])==1 else None,
        'actual':False,'write_authority':False,'coverage':'source_product_proof_and_independent_source_products_only'}
    goal=context.get('admission_goal',design['quality_goal'])
    if goal['kind']!='structure':return {**binding,'status':'not_applicable','findings':[],'retained_original_findings':[]}
    if len(design['technical_plans'])!=1:return {**binding,'status':'unknown','findings':[],'retained_original_findings':[]}
    raw=design['technical_plans'][0]
    cache=context.setdefault('admission_native',{})
    key=digest(raw)
    if key not in cache:
        _,_,data=prediction(source,raw,analysis,with_data=True,_context=context)
        roots=beautify.module_roots(data)
        graph=agent_graph.package_hierarchy(data,roots,design['selected_modules'])
        extra={name:payload for name,payload in data.items() if name.lower().endswith('.xml') and not name.endswith('/Unit.xml')}
        products=agent_graph.source_products(roots,extra,graph=graph)
        cache[key]=(roots,data,graph,products)
    roots,data,graph,products=cache[key]
    affected=set(design['selected_modules'])|{row['expected_location']['module'] for row in design['ledger'] if row.get('expected_location')}
    findings=_source_product_policy_findings(products,goal,affected)
    proof=None
    managed=context.get('admission_managed')
    if managed:
        proof=retained_source_context._admission_retention_context(managed['state'],source,raw,managed['step_id'],roots,graph,_guard_token=managed['token'])
    if 'admission_original' not in context:
        _,original_data,original_roots=beautify.load(source)
        context['admission_original']=(original_data,original_roots)
    original_data,original_roots=context['admission_original']
    input_aliases=retained_source_context.physical_edge_aliases(original_roots,analysis['graph']['hierarchy'])
    candidate_aliases=retained_source_context.physical_edge_aliases(roots,graph)
    input_findings=_source_product_policy_findings(analysis['source_product_diagnostics'],goal,affected)
    input_ids=Counter(retained_source_context.finding_identity(row,input_aliases) for row in input_findings)
    input_unchanged=[];input_changed=[]
    for row in findings:
        identity=retained_source_context.finding_identity(row,candidate_aliases)
        exact=bool(input_ids[identity])
        if exact:input_ids[identity]-=1
        (input_unchanged if exact else input_changed).append(row)
    retained,remaining=_partition_admission_findings(findings,proof)
    context['admission_candidate']={'roots':roots,'data':data,'graph':graph}
    return {**binding,'status':'requires_repair' if remaining else 'retained_original_pending' if retained else 'no_source_product_blockers',
        'input_debt':{'exact_current_input_findings':input_unchanged,'new_or_changed_findings':input_changed,'grants_retention':False},
        'findings':remaining,'retained_original_findings':retained,'finding_count':len(remaining),'retained_original_count':len(retained)}


def preflight(source, design):
    return _preflight(source,design,{})


def _preflight(source, design, context):
    if 'bound_design_sha256' in context and digest(design)!=context['bound_design_sha256']:
        raise ValueError('STALE_DESIGN')
    if not isinstance(design, dict): raise ValueError('Design object required')
    beautify.exact_keys(design, ['schema', 'source_sha256', 'analysis_sha256', 'selected_modules', 'quality_goal', 'technical_plans', 'ledger', 'selection_state', 'graph_cuts'],
                        ['schema', 'source_sha256', 'analysis_sha256', 'selected_modules', 'quality_goal', 'technical_plans', 'ledger'])
    if design.get('selection_state','pending') not in ('pending','selected'):raise ValueError('Unknown selection_state')
    if design['schema'] != 'package-beautify-design-1': raise ValueError('Unknown design schema')
    if design['source_sha256'] != beautify.file_hash(source): raise ValueError('STALE_SOURCE')
    analysis=_call_analysis(source,design['selected_modules'],context)
    if design['analysis_sha256'] != analysis['analysis_sha256']: raise ValueError('STALE_ANALYSIS')
    validate_goal(design['quality_goal'], analysis['screens'])
    if not isinstance(design['ledger'], list) or not isinstance(design['technical_plans'], list): raise ValueError('Ledger and technical plans must be lists')
    if 'graph_cuts' in design:
        import agent_graph
        if len(design['technical_plans']) != 1:
            raise ValueError('GRAPH_CUT_REQUIRES_DIRECT_STRUCTURE')
        agent_graph.require_direct_group_plan(design['technical_plans'][0])
    cases = {row['case_id']:row for row in analysis['objects']}; seen = set(); changed = set()
    for row in design['ledger']:
        beautify.exact_keys(row, ['case_id', 'rule_id', 'write_scope', 'action', 'operator', 'basis', 'evidence_ids', 'expected_location', 'reason_codes', 'demand_basis'],
                            ['case_id', 'rule_id', 'write_scope', 'action', 'operator', 'basis', 'evidence_ids', 'expected_location', 'reason_codes'])
        key = row['case_id']
        if not isinstance(key, str): raise ValueError('UNKNOWN_CASE')
        if key in seen: raise ValueError('DUPLICATE_DECISION')
        if key not in cases: raise ValueError('UNKNOWN_CASE')
        seen.add(key)
        if not isinstance(row['operator'], str) or row['operator'] not in OPERATORS: raise ValueError('UNKNOWN_OPERATOR')
        if row['action'] not in ('retain', 'change', 'remove_transport', 'remove_boundary', 'replace_reference'): raise ValueError('Unknown decision action')
        if row['write_scope'] != cases[key]['write_scope'] or (row['action'] != 'retain' and cases[key]['write_scope'] != 'selected'): raise ValueError('OUT_OF_SCOPE')
        if not isinstance(row['rule_id'], str) or row['rule_id'] not in {item[0] for item in DECISIONS}: raise ValueError('Unknown decision rule')
        if not OPERATORS[row['operator']]['supported']: raise ValueError('UNSUPPORTED_OPERATOR: ' + OPERATORS[row['operator']]['reason'])
        if not isinstance(row['basis'], str) or not row['basis'].strip(): raise ValueError('SEMANTIC_BASIS_REQUIRED')
        if not isinstance(row['evidence_ids'], list) or not all(isinstance(value, str) for value in row['evidence_ids']) or set(row['evidence_ids']) - set(cases[key]['evidence_ids']): raise ValueError('Unknown evidence')
        if not isinstance(row['reason_codes'], list) or not all(isinstance(value, str) for value in row['reason_codes']) or set(row['reason_codes']) - set(REASONS): raise ValueError('Unknown reason code')
        if row['action'] in ('remove_transport', 'remove_boundary', 'replace_reference'):
            expected_operator = 'carrier_projection' if row['action'] == 'replace_reference' else 'boundary_split' if row['action'] == 'remove_boundary' else 'closed_context_unwrap' if row['operator'] == 'closed_context_unwrap' else 'transport_unwrap'
            if row['operator'] != expected_operator or row['expected_location'] is not None:raise ValueError('TRANSPORT_REMOVAL_UNPROVED')
        else:
            beautify.exact_keys(row['expected_location'], ['module', 'id'], ['module', 'id'])
            if not all(isinstance(value, str) for value in row['expected_location'].values()): raise ValueError('Invalid expected location')
        if row['action'] == 'retain' and row['operator'] != 'retain': raise ValueError('Retain requires retain operator')
        if row['action'] != 'retain':
            if row['operator'] == 'retain': raise ValueError('Change requires transformation operator')
            if row['operator'] in ('archive','archive_append') and (cases[key]['demand'] == 'required' or not isinstance(row.get('demand_basis'), str) or not row['demand_basis'].strip()): raise ValueError('DEMAND_BASIS_REQUIRED')
            changed.add(OPERATORS[row['operator']]['operation'])
    if seen != set(cases): raise ValueError('MISSING_COVERAGE')
    operations = set(); predicted={key:{'module':case['module'],'id':case['id']} for key,case in cases.items()}; affected = set()
    for raw in design['technical_plans']:
        operation=raw.get('operation')
        if operation in operations:raise ValueError('Duplicate technical operation; intermediate sources require separate designs')
        operations.add(operation)
        predicted,affected=prediction(source,raw,analysis,_context=context)
    graph_cuts = {}
    if 'graph_cuts' in design:
        graph_cuts['graph_cuts'] = agent_graph.validate_cut_bindings(analysis, design['technical_plans'][0], design['graph_cuts'])
    if operations:
        claimed = {row['case_id'] for row in design['ledger'] if row['action'] != 'retain'}
        if claimed != affected: raise ValueError('TECHNICAL_LEDGER_MISMATCH: all affected scope objects require the matching change decision')
    for row in design['ledger']:
        if row['expected_location'] != predicted[row['case_id']]:raise ValueError('TECHNICAL_LOCATION_MISMATCH: exact source object placement required')
        if row['action'] in ('remove_transport', 'remove_boundary', 'replace_reference') and predicted[row['case_id']] is not None:raise ValueError('TRANSPORT_REMOVAL_UNPROVED')
        if predicted[row['case_id']] is None and row['action'] not in ('remove_transport', 'remove_boundary', 'replace_reference'):raise ValueError('TRANSPORT_REMOVAL_UNPROVED')
        if row['operator']=='carrier_projection' and not any(raw.get('carrier_projections') for raw in design['technical_plans']):raise ValueError('CARRIER_REFERENCE_REPLACEMENT_UNPROVED')
        if row['operator']=='closed_context_unwrap' and not any(raw.get('closed_context_unwraps') for raw in design['technical_plans']):raise ValueError('CLOSED_CONTEXT_REMOVAL_UNPROVED')
        if row['operator']=='reference_specialization' and not any(raw.get('reference_specializations') for raw in design['technical_plans']):raise ValueError('REFERENCE_SPECIALIZATION_UNPROVED')
        if row['operator']=='scope_input_projection' and not any(raw.get('scope_input_projections') for raw in design['technical_plans']):raise ValueError('SCOPE_INPUT_PROJECTION_UNPROVED')
        if row['operator']=='input_internalization' and not any(raw.get('input_internalizations') for raw in design['technical_plans']):raise ValueError('INTERNAL_INPUT_MOVEMENT_UNPROVED')
        if row['operator']=='transport_unwrap' and not any(raw.get('transport_unwraps') for raw in design['technical_plans']):raise ValueError('TRANSPORT_REMOVAL_UNPROVED')
        if row['operator']=='boundary_split' and not any(raw.get('boundary_splits') for raw in design['technical_plans']):raise ValueError('BOUNDARY_REMOVAL_UNPROVED')
        if row['operator']=='module_root' and not any(raw.get('destination_placement')=='root' for raw in design['technical_plans']):raise ValueError('DIRECT_MODULE_PLACEMENT_UNSUPPORTED')
        if row['operator']=='archive_append' and not any(raw.get('archive_policy')=='append-existing' for raw in design['technical_plans']):raise ValueError('EXISTING_ARCHIVE_UNSUPPORTED')
    if changed-operations or affected and operations-changed: raise ValueError('TECHNICAL_PLAN_REQUIRED')
    if len(operations) > 1: raise ValueError('Separate source-bound designs required for sequential operations')
    _fresh_call(source,context)
    if 'bound_design_sha256' in context and digest(design)!=context['bound_design_sha256']:
        raise ValueError('STALE_DESIGN')
    admission=_prospective_structural_admission(source,design,analysis,context)
    conditional = any(raw.get('reference_output_forwardings') for raw in design['technical_plans'])
    access_effects=[{'plan_sha256':digest(raw),'rows':copy.deepcopy(context.get('access_effects',{}).get(digest(raw),[]))} for raw in design['technical_plans'] if raw.get('operation')=='structure']
    return {'valid':True, 'source_sha256':analysis['source_sha256'], 'analysis_sha256':analysis['analysis_sha256'], 'design_sha256':digest(design), 'access_effects':access_effects, 'decision_count':len(seen), 'operators':sorted(operations),'structural_admission':admission, **graph_cuts,
            **({'write_ready': False, 'generated_provenance_verified': False, 'requires_managed_provenance': True} if conditional else {})}


def _check_retained_design(source, selected_modules, quality_goal, *, api_bundle):
    """Check a retain-only design using one freshly checked analysis."""
    context = {'api_bundle': api_bundle}
    analysis = _call_analysis(source, selected_modules, context)
    design = _proposal(analysis, quality_goal)['design']
    design['selection_state'] = 'selected'
    return _check_design(source, source, design, context, _api_bundle=api_bundle)


def check_design(source, output, design, *, _api_bundle=None, _source_delivery_context=None, _output_delivery_context=None, _scope_inverse_sink=None):
    context={'api_bundle':_api_bundle} if _api_bundle is not None and beautify.file_hash(source)==beautify.file_hash(output) else {}
    if _source_delivery_context is not None: context['delivery_context']=_source_delivery_context
    return _check_design(source, output, design, context, _api_bundle=_api_bundle,
                         _source_delivery_context=_source_delivery_context, _output_delivery_context=_output_delivery_context, _scope_inverse_sink=_scope_inverse_sink)


def _check_design(source, output, design, context, *, _api_bundle=None, _source_delivery_context=None, _output_delivery_context=None, _scope_inverse_sink=None):
    private_inverses=[]
    # Source predictions are per-call facts; ACTUAL output evidence below is always independent.
    _preflight(source, design, context)
    _, output_data, roots = beautify.load(output)
    extra_xml={name:payload for name,payload in output_data.items() if name.lower().endswith('.xml') and not name.endswith('/Unit.xml')}
    analysis = context['analysis']
    affected_output_modules = set(design['selected_modules'])
    for raw in design['technical_plans']:
        if raw['operation'] == 'modules':
            implementation = importlib.import_module('modules')
            affected_output_modules.update(implementation.validate(source, public_api.plan(raw))['module_map'].values())
    actual={(row['module'],row['kind'],row['id']):node for node,row in dependencies.object_locations(roots).items()}
    violations = []; correctness = []; cases = {row['case_id']:row for row in analysis['objects']}
    for row in design['ledger']:
        if cases[row['case_id']]['domain'] != 'package': continue
        target = row['expected_location']
        if row['action'] in ('remove_transport', 'remove_boundary', 'replace_reference'):
            case=cases[row['case_id']]
            if (case['module'],case['kind'],case['id']) in actual:violations.append({'case_id':row['case_id'],'reason':'TRANSPORT_REMOVAL_UNPROVED'})
            continue
        if (target['module'], cases[row['case_id']]['kind'], target['id']) not in actual: violations.append({'case_id':row['case_id'], 'reason':'LOCATION_MISMATCH', 'expected':target})
    if not design['technical_plans']:
        correctness_valid = beautify.file_hash(source) == beautify.file_hash(output)
        correctness.append({'operator':'retain', 'valid':correctness_valid, 'check':'source-bytes'})
    else:
        for raw in design['technical_plans']:
            implementation = importlib.import_module('quality' if raw['operation'] == 'structure' else raw['operation'])
            try:
                historical = {'_delivery_context':_source_delivery_context} if _source_delivery_context is not None and raw['operation'] in ('structure','modules','archive','editorial') else {}
                if historical and Path(_source_delivery_context).resolve() != Path(_output_delivery_context).resolve():
                    raise ValueError('HISTORICAL_DELIVERY_CONTEXT_MISMATCH')
                private={'_scope_inverse_sink':private_inverses} if _scope_inverse_sink is not None and raw['operation']=='structure' else {}
                report = implementation.verify(source, output, public_api.plan(raw), **historical,**private)
                correctness.append({'operator':raw['operation'], 'valid':report.get('structural_verification') == 'passed' if raw['operation'] == 'structure' else report.get('valid') is True, 'report':report})
            except (ValueError, OSError) as error: correctness.append({'operator':raw['operation'], 'valid':False, 'reason':str(error)})
        correctness_valid = all(row['valid'] for row in correctness)
    topology_comparison = None
    if design['technical_plans']:
        import agent_graph
        predicted_report = _prediction_report(source, design, context)
        actual_graph = agent_graph.package_hierarchy(output_data, roots, design['selected_modules'])
        expected_topology = agent_graph.topology(predicted_report['graph']); actual_topology = agent_graph.topology(actual_graph)
        topology_comparison = {'valid': expected_topology == actual_topology, 'prediction_sha256': predicted_report['prediction_sha256'],
                               'expected_topology_sha256': digest(expected_topology), 'actual_topology_sha256': digest(actual_topology),
                               'source_case_count': len(predicted_report['source_cases']), 'new_infrastructure_count': len(predicted_report['new_infrastructure']),
                               'removed_source_cases': predicted_report['removed_source_cases'],
                               'expected_node_count':len(expected_topology['nodes']), 'actual_node_count':len(actual_topology['nodes']),
                               'expected_edge_count':len(expected_topology['edges']), 'actual_edge_count':len(actual_topology['edges']),
                               'missing_predicted_cases':sorted({row['case_id'] for row in expected_topology['nodes']}-{row['case_id'] for row in actual_topology['nodes']}),
                               'unexpected_actual_cases':sorted({row['case_id'] for row in actual_topology['nodes']}-{row['case_id'] for row in expected_topology['nodes']})}
        if not topology_comparison['valid']:
            violations.append({'reason': 'PREDICTED_TOPOLOGY_MISMATCH'}); correctness_valid = False
    import interface_api
    api_bundle = interface_api.fresh(output, roots, data=output_data, delivery_context=_output_delivery_context, reuse=_api_bundle)
    assessment = quality.assess(roots, extra_xml=extra_xml, api_evidence=api_bundle)
    _,original_data,original_roots=beautify.load(source)
    actual_metrics=package_metrics.inventory(roots,source_graph=analysis['graph']['hierarchy'],locations={row['case_id']:row['expected_location'] for row in design['ledger']},source_roots=original_roots,source_data=original_data,actual_data=output_data,quality_goal=design['quality_goal'],api_evidence=api_bundle)
    metrics = [{key:view[key] for key in ('module', 'scope', 'ordinary_elements', 'max_boundary_ports', 'max_boundary_ports_basis', 'max_interface_ports', 'interface_ports_verified', 'interface_port_basis', 'depth', 'raw_nodes')}
               for view in assessment['views']]
    goal = design['quality_goal']; exceptions = []
    port_findings,port_exceptions = port_limit_evaluation(actual_metrics,goal,affected_output_modules)
    violations.extend(port_findings);exceptions.extend(port_exceptions)
    unresolved_sources = [row for row in assessment['source_product_diagnostics'] if row['module'] in affected_output_modules and row['classification'] == 'unresolved' and row['source_candidate']]
    if goal['kind'] == 'structure':
        if 'module_count' in goal and not goal['module_count']['min']<=len(roots)<=goal['module_count']['max']:
            violations.append({'reason':'QUALITY_GOAL_UNMET','metric':'module_count','actual':len(roots),'min':goal['module_count']['min'],'max':goal['module_count']['max']})
        violations.extend({'reason': 'SOURCE_PRODUCT_UNRESOLVED', 'module': row['module'], 'scope': row['id'],
                           'metric': 'source_product_proof', 'products': row['products']} for row in unresolved_sources)
        for row in assessment['source_product_diagnostics']:
            if row['module'] not in affected_output_modules or not row['violation']: continue
            finding = {'reason': 'INDEPENDENT_SOURCE_PRODUCTS', 'module': row['module'], 'scope': row['id'],
                       'metric': 'independent_source_products', 'actual': len(row['products']), 'limit': 1,
                       'products': row['products']}
            exception = next((item for item in goal['exceptions'] if item['module'] == row['module'] and item['scope'] == row['id'] and item['metric'] == finding['metric']), None)
            if exception: exceptions.append({**finding, 'basis': exception['basis']})
            else: violations.append(finding)
        for row in (row for view in assessment['views'] for row in view['wrapper_diagnostics']):
            if row['module'] not in affected_output_modules:continue
            for metric in ('wrapping_chain','sole_root_shell'):
                if not row[metric]:continue
                finding={'reason':'QUALITY_GOAL_UNMET','module':row['module'],'scope':row['id'],'metric':metric,'actual':1,'limit':0,
                         'business_models':row['business_models'],'native_reference_adapters':row['native_reference_adapters']}
                exception=next((item for item in goal['exceptions'] if item['module']==row['module'] and item['scope']==row['id'] and item['metric']==metric),None)
                if exception:exceptions.append({**finding,'basis':exception['basis']})
                else:violations.append(finding)
        for module,root in roots.items():
            if module not in affected_output_modules:continue
            for scope,workflow in beautify.workflows(root).items():
                for node in workflow.findall('Nodes/Item'):
                    inner=node.find('Component/Engine/ModelUnit/WorkFlow')
                    if inner is None or inner.findall('Nodes/Item'):continue
                    location=beautify.scoped(scope,node.get('Guid') or node.get('__baseGuid'))
                    finding={'reason':'QUALITY_GOAL_UNMET','module':module,'scope':location,'metric':'empty_group','actual':1,'limit':0}
                    exception=next((item for item in goal['exceptions'] if item['module']==module and item['scope']==location and item['metric']=='empty_group'),None)
                    if exception:exceptions.append({**finding,'basis':exception['basis']})
                    else:violations.append(finding)
    if goal['kind'] == 'structure':
        for view in metrics:
            if view['module'] not in affected_output_modules: continue
            for metric, value, limit in [('elements', view['ordinary_elements'], next((row['max_elements'] for row in goal.get('scope_limits', []) if row['module'] == view['module'] and row['scope'] == view['scope']), goal['max_elements'])), ('depth', view['depth'], goal['max_depth']), ('root_raw_nodes', view['raw_nodes'] if goal.get('require_submodels') and not view['scope'] else 0, 0)]:
                if value is None or value <= limit: continue
                exception = next((row for row in goal['exceptions'] if row['module'] == view['module'] and row['scope'] == view['scope'] and row['metric'] == metric), None)
                finding = {'reason':'QUALITY_GOAL_UNMET', 'module':view['module'], 'scope':view['scope'], 'metric':metric, 'actual':value, 'limit':limit}
                if exception: exceptions.append({**finding, 'basis':exception['basis']})
                else: violations.append(finding)
    output_analysis = analysis if beautify.file_hash(source) == beautify.file_hash(output) else analyze(output, sorted(affected_output_modules & set(roots)), _api_bundle=api_bundle, _delivery_context=_output_delivery_context) if affected_output_modules & set(roots) else None
    cohesion = copy.deepcopy([row for row in (output_analysis['scope_cohesion_diagnostics'] if output_analysis else []) if row['domain'] == 'package' and row['module'] in affected_output_modules])
    owner_decisions = {(row['expected_location']['module'], row['expected_location']['id']): row for row in design['ledger'] if row['expected_location'] and cases[row['case_id']]['domain'] == 'package' and cases[row['case_id']]['kind'] == 'workflow'}
    for row in cohesion:
        decision = owner_decisions.get((row['module'], row['scope']))
        row['ledger_basis'] = {key: decision[key] for key in ('case_id', 'action', 'basis')} if decision else None
    design_valid = not violations
    _fresh_call(source,context)
    if 'bound_design_sha256' in context and digest(design)!=context['bound_design_sha256']:
        raise ValueError('STALE_DESIGN')
    if _scope_inverse_sink is not None and correctness_valid and topology_comparison is not None and topology_comparison['valid']:
        _scope_inverse_sink.extend(private_inverses)
    return {'source_sha256':beautify.file_hash(source), 'output_sha256':beautify.file_hash(output), 'correctness_valid':correctness_valid,
            'design_valid':design_valid, 'original_goal_achieved':correctness_valid and design_valid and not exceptions,
            'completion_status':'completed_agreed_scope' if correctness_valid and design_valid and not exceptions else 'partial_original_goal' if correctness_valid else 'blocked',
            'source_product_diagnostics': assessment['source_product_diagnostics'], 'unresolved_source_products': unresolved_sources,
            'scope_cohesion_diagnostics': cohesion, 'semantic_review_required': any(row['semantic_review_required'] for row in cohesion),
            'module_plan_table':package_metrics.module_table(actual_metrics), 'package_metrics':actual_metrics, 'topology_comparison':topology_comparison, 'violations':violations, 'accepted_limitations':exceptions, 'metrics':metrics, 'correctness_checks':correctness, 'native_execution_verified':False}


def prediction(source, raw, analysis, *, with_data=False, _context=None):
    if _context is not None:_fresh_call(source,_context)
    cache=_context.setdefault('predictions',{}) if _context is not None else {}
    plan_key=digest(raw)
    if plan_key in cache:
        locations,affected,data=cache[plan_key]
        return (copy.deepcopy(locations),set(affected),dict(data)) if with_data else (copy.deepcopy(locations),set(affected))
    cases={row['case_id']:row for row in analysis['objects']}
    predicted={key:{'module':case['module'],'id':case['id']} for key,case in cases.items()}
    affected=set()
    plan = public_api.plan(raw); operation = raw['operation']
    if any(row['id'] not in analysis['selected_modules'] and not row.get('create') for row in raw.get('modules', [])): raise ValueError('OUT_OF_SCOPE')
    implementation = importlib.import_module('quality' if operation == 'structure' else operation)
    historical = {'_delivery_context':_context['delivery_context']} if _context is not None and _context.get('delivery_context') is not None and operation in ('structure','modules','archive') else {}
    rebuilt_state = implementation.rebuild(source, plan, **historical)
    if _context is not None:_fresh_call(source,_context)
    if operation=='structure' and _context is not None:
        _context.setdefault('access_effects',{})[plan_key]=[{'module':module,'scope':scope,'visibility':'mvInternal','basis':'validated_structure_relocation_ancestor'} for module,scope in rebuilt_state[2]['relocation_proof']['internal_scopes']]
    state = rebuilt_state[0] if operation!='structure' else None
    if operation == 'structure':
        affected_scopes = {(module['id'],scope['id']) for module in raw['modules'] for scope in module['scopes']}
        affected.update(key for key, case in cases.items() if case['domain'] == 'package' and case['kind'] == 'workflow'
                        and any(case['module'] == module and (case['scope'] == scope or (not scope and not case['scope'].startswith('$catalog:')) or (scope and case['scope'].startswith(scope + '/'))) for module, scope in affected_scopes))
    elif operation == 'archive':
        affected.update(key for key, case in cases.items() if case['domain'] == 'package' and case['kind'] == 'workflow'
                        and any(case['module'] == selection['module'] and (case['id'] == identity or case['id'].startswith(identity + '/'))
                                for selection in state['selections'] for identity in selection['roots']))
    elif operation == 'editorial':
        affected_scopes = {(selection['id'], scope) for selection in raw['modules'] for scope in selection['layouts']}
        affected.update(key for key, case in cases.items() if case['domain'] == 'package' and (case['module'], case['scope']) in affected_scopes and case['kind'] == 'workflow')
    else:
        affected.update(key for key, case in cases.items() if case['domain'] == 'package' and case['kind'] == 'workflow'
                        and case['module'] in state['selected'] and not case['scope'].startswith('$catalog:'))
    location_rows=rebuilt_state[2]['source_locations'] if operation=='structure' else rebuilt_state[0]['source_locations']
    lookup={(row['module'],row['kind'],row['id']):row['to'] for row in location_rows}
    for key,case in cases.items():
        if case['domain']!='package':continue
        identity=(case['module'],case['kind'],case['id'])
        if identity not in lookup:raise ValueError('SOURCE_IDENTITY_PROOF_MISSING')
        predicted[key]=lookup[identity]
        if predicted[key]!={'module':case['module'],'id':case['id']}:affected.add(key)
    cache[plan_key]=(copy.deepcopy(predicted),set(affected),dict(rebuilt_state[1]))
    return (predicted, affected, rebuilt_state[1]) if with_data else (predicted, affected)


def summary(value):
    analysis=value['analysis'] if 'analysis' in value else value
    counts=defaultdict(int)
    for row in analysis['objects']:counts[row['demand']]+=1
    cohesion_counts = defaultdict(int)
    for row in analysis.get('scope_cohesion_diagnostics', []): cohesion_counts[row['classification']] += 1
    own_screens=[row for row in analysis['screens'] if row['domain']=='package']
    controls=[(row,row['control_observations']) for row in own_screens if 'control_observations' in row]
    controls_available=len(controls)==len(own_screens)
    return {'source_sha256':analysis['source_sha256'],'analysis_sha256':analysis['analysis_sha256'],
            'selected_modules':analysis['selected_modules'],'object_count':len(analysis['objects']),'fact_count':len(analysis['facts']),
            'demand_counts':dict(counts),'candidate_count':len(analysis['candidates']),'product_count':len(analysis['product_candidates']),
            'control_observations_available':controls_available,'control_observations_reanalysis_required':not controls_available,
            'control_grouping_bounds':[{'module':row['module'],'scope':row['scope'],
                'ordinary_grouping_lower_bound':control['ordinary_grouping_lower_bound'],'element_limit':control['element_limit'],
                'basis':control['lower_bound_basis']} for row,control in controls if control['exceeds_element_limit']],
            'wide_owner_input_readiness':[{'module':row['module'],'scope':row['scope'],'owner_input':control['owner_interface']['input'],
                'port_limit':control['port_limit'],'input_node_sync_link_ids':[link['link_id'] for link in control['input_node_sync_links']],
                'observational_only':True} for row,control in controls if control['owner_interface']['verified']
                and control['owner_interface']['input']>control['port_limit'] and control['input_node_sync_links']],
            'package_metrics':analysis.get('package_metrics'), 'screens':own_screens,
            'libraries':analysis['libraries'],'operators':analysis['capabilities']['operators'],
            'scope_cohesion_counts': dict(cohesion_counts),
            'draft_branch_diagnostics_available': 'draft_branch_diagnostics' in analysis,
            'draft_branch_reanalysis_required': 'draft_branch_diagnostics' not in analysis,
            'draft_branch_count': len(analysis.get('draft_branch_diagnostics', [])),
            'terminal_draft_count': sum(row['classification'] == 'terminal_draft_candidate' for row in analysis.get('draft_branch_diagnostics', [])),
            'planning_evidence':analysis.get('planning_evidence'),
            'module_feasibility_diagnostics_available':'module_feasibility_diagnostics' in analysis,
            'module_feasibility_reanalysis_required':'module_feasibility_diagnostics' not in analysis,
            'module_feasibility_counts':analysis.get('module_feasibility_diagnostics',{}).get('counts'),
            'semantic_selection_required':True,'snapshot_only':True}


def saved_analysis(value):
    analysis=value.get('analysis') if isinstance(value,dict) and 'analysis' in value else value
    if not isinstance(analysis,dict) or analysis.get('schema')!='package-beautify-analysis-1' or analysis.get('analysis_sha256')!=digest({key:item for key,item in analysis.items() if key!='analysis_sha256'}):
        raise ValueError('STALE_OR_TAMPERED_ANALYSIS')
    if analysis is not value and value.get('design',{}).get('analysis_sha256')!=analysis['analysis_sha256']:
        raise ValueError('STALE_OR_TAMPERED_PROPOSAL')
    return analysis


def page(analysis, section, *, module=None, scope=None, domain='package', offset=0, limit=100, projection='hierarchy', query='overview', case=None, hops=8, members=None, prediction=None, pointer=None, node=None, page_bytes=32768, artifact_path=None):
    if section in ('node-facts','planning-index') or isinstance(analysis,dict) and analysis.get('schema')=='package-beautify-source-facts-1':
        import prepared_facts
        return prepared_facts.page(analysis,section,artifact_path=artifact_path,module=module,scope=scope,domain=domain,case=case,node=node,pointer=pointer,offset=offset,limit=limit,page_bytes=page_bytes,projection=projection)
    analysis=saved_analysis(analysis)
    if section=='module-overview':
        if type(offset) is not int or offset<0 or type(limit) is not int or not 1<=limit<=200:raise ValueError('Invalid section/page bounds')
        diagnostics=analysis.get('module_feasibility_diagnostics',{})
        available=isinstance(diagnostics,dict) and isinstance(diagnostics.get('observations'),list)
        groups={};count=0
        for index,row in enumerate(diagnostics.get('observations',[]) if available else []):
            if module is not None and row.get('module')!=module or scope is not None and row.get('scope')!=scope or domain is not None and row.get('domain','package')!=domain:continue
            # Technical index only: no equality or admission claim about witnesses.
            signature={key:value for key,value in row.items() if key in ('module','scope','domain','classification','reason_code','status') or key.endswith(('_status','_validated','_verified','_available','_required')) or type(value) is bool}
            key=digest(signature)
            pointer='/module_feasibility_diagnostics/observations/'+str(index)
            if key not in groups:groups[key]={'group_id':'module-facts-'+key[:24],'group_key':signature,'observation_count':0,'sample_observation_ref':pointer,'observation_refs':[]}
            groups[key]['observation_refs'].append(pointer);groups[key]['observation_count']+=1;count+=1
        rows=[groups[key] for key in sorted(groups)]
        return {'source_sha256':analysis['source_sha256'],'analysis_sha256':analysis['analysis_sha256'],'section':section,
            'diagnostic_available':available,'reanalysis_required':not available,'observation_count':count if available else None,
            'group_count':len(rows) if available else None,'total':len(rows) if available else None,
            'offset':offset,'items':rows[offset:offset+limit],'next_offset':offset+limit if offset+limit<len(rows) else None,
            'filters':{'module':module,'scope':scope,'domain':domain},'snapshot_only':True,'write_authority':False,
            'meaning':'Technical index; inspect referenced original observations/witnesses. Counts do not prove plan readiness or candidate admission.'}
    if section in ('worklist','detail'):
        if type(offset) is not int or offset<0 or type(limit) is not int or not 1<=limit<=200:raise ValueError('Invalid section/page bounds')
        if section=='detail':
            value=analysis
            for part in (pointer or '').split('/')[1:]:
                key=part.replace('~1','/').replace('~0','~')
                value=value[int(key)] if isinstance(value,list) else value[key]
            if isinstance(value,str):rows=list(value);items=[''.join(rows[offset:offset+limit])]
            elif isinstance(value,dict):rows=[{'key':key,'value':item,'detail_pointer':(pointer or '')+'/'+key.replace('~','~0').replace('/','~1')} for key,item in value.items()];items=rows[offset:offset+limit]
            elif isinstance(value,list):rows=[{'value':item,'detail_pointer':(pointer or '')+'/'+str(index)} for index,item in enumerate(value)];items=rows[offset:offset+limit]
            else:rows=[value];items=rows[offset:offset+limit]
        else:
            # Presentation subjects bind only exact physical identities or scopes.
            # Every source facet has one address; no semantic grouping is inferred.
            cards={};objects=analysis.get('objects',[])
            by_case={row['case_id']:row for row in objects}
            by_address={}
            for row in objects:
                by_address.setdefault((row.get('domain','package'),row.get('module'),row.get('id')),[]).append(row)
            sources=[('object','objects'),('quality','screens'),('role','scope_cohesion_diagnostics'),('draft','draft_branch_diagnostics'),('result','product_candidates')]
            facets=[]
            for kind,key in sources:
                values=analysis.get(key,[])
                if isinstance(values,dict):values=[values]
                for index,item in enumerate(values):
                    target='/'+key+'/'+str(index) if isinstance(analysis.get(key),list) else '/'+key
                    facets.append((kind,target,item))
            facets.extend(('module_feasibility','/module_feasibility_diagnostics/observations/'+str(index),item)
                          for index,item in enumerate(analysis.get('module_feasibility_diagnostics',{}).get('observations',[])))
            for kind,target,item in facets:
                if module is not None and item.get('module')!=module or scope is not None and item.get('scope')!=scope:continue
                owner=by_case.get(item.get('case_id'))
                if owner is None and item.get('id') is not None:
                    matches=by_address.get((item.get('domain','package'),item.get('module'),item['id']),[])
                    if len(matches)==1:owner=matches[0]
                if owner is not None:
                    identity=['case',owner['case_id']]
                    subject={'case_id':owner['case_id'],'id':owner.get('id'),'label':owner.get('label',owner.get('id')),'kind':'object',
                        'observation_summary':{field:copy.deepcopy(owner.get(field)) for field in ('engine_type','ports','demand','raw_inherited_unknown','allowed_actions')}}
                elif item.get('module') is not None:
                    identity=['scope' if 'scope' in item else 'module',item.get('domain','package'),item['module'],item.get('scope')]
                    subject={'label':item.get('scope') or item['module'],'kind':identity[0]}
                else:
                    identity=['finding',target];subject={'label':kind,'kind':'finding'}
                key=digest(identity)
                if key not in cards:
                    cards[key]={'item_id':'subject-'+digest([analysis['source_sha256'],identity])[:20],**subject,
                        'module':item.get('module'),'scope':item.get('scope'),'status':'requires_review',
                        'facets':[],'reason_codes':[],'facet_count':0}
                card=cards[key]
                card['facets'].append({'facet_id':'facet-'+digest([analysis['source_sha256'],target])[:20],'kind':kind,'pointer':target})
                card['facet_count']+=1
                reasons=[*item.get('reason_codes',[]),*([item['reason_code']] if item.get('reason_code') else [])]
                card['reason_codes']=sorted(set(card['reason_codes']+reasons))
            rows=list(cards.values())
            items=rows[offset:offset+limit]
        return {'source_sha256':analysis['source_sha256'],'analysis_sha256':analysis['analysis_sha256'],'section':section,'offset':offset,'total':len(rows),'items':items,'next_offset':offset+limit if offset+limit<len(rows) else None,'snapshot_only':True,'write_authority':False}
    sections={'components':'candidates','products':'product_candidates','archive':'archive_components','archive-cuts':'archive_cut_candidates','objects':'objects','facts':'facts','drafts':'draft_branch_diagnostics'}
    if section not in {*sections, 'modules','graph'} or type(offset) is not int or offset<0 or type(limit) is not int or not 1<=limit<=200:raise ValueError('Invalid section/page bounds')
    if section == 'graph':
        import agent_graph
        return agent_graph.query(analysis, projection, query, case=case, hops=hops, members=members, prediction=prediction, module=module, scope=scope, domain=domain, offset=offset, limit=limit)
    if section=='modules':
        available='module_feasibility_diagnostics' in analysis
        rows=[row for row in analysis.get('module_feasibility_diagnostics',{}).get('observations',[]) if (module is None or row['module']==module) and (scope is None or row['scope']==scope)]
        return {'source_sha256':analysis['source_sha256'],'analysis_sha256':analysis['analysis_sha256'],'section':section,'offset':offset,'total':len(rows) if available else None,'items':rows[offset:offset+limit],'next_offset':offset+limit if offset+limit<len(rows) else None,'diagnostic_available':available,'reanalysis_required':not available,'snapshot_only':True,'candidate_moves_validated':False}
    cases={row['case_id']:row for row in analysis['objects']}
    def matches(row):
        if section!='facts':return (module is None or row.get('module')==module) and (scope is None or row.get('scope')==scope)
        endpoints=[cases[key] for key in [row.get('consumer'),*row.get('targets',[])] if key in cases]
        return module is None and scope is None or any((module is None or case['module']==module) and (scope is None or case['scope']==scope) for case in endpoints)
    rows=[row for row in analysis.get(sections[section], []) if (domain is None or row.get('domain','package')==domain) and matches(row)]
    return {'source_sha256':analysis['source_sha256'],'analysis_sha256':analysis['analysis_sha256'],'section':section,'offset':offset,'total':len(rows),
            'items':rows[offset:offset+limit],'next_offset':offset+limit if offset+limit<len(rows) else None,'snapshot_only':True,
            **({'diagnostic_available': 'draft_branch_diagnostics' in analysis, 'reanalysis_required': 'draft_branch_diagnostics' not in analysis} if section == 'drafts' else {})}


def bind(source, raw, choices, selected_modules=None):
    return _bind(source,raw,choices,selected_modules,{})


def _bind_with_prediction(source, raw, choices, selected_modules=None, *, note_preview=None):
    """CLI pair: fresh authority shared only inside this invocation."""
    context={}
    if note_preview is not None:context['note_preview']=copy.deepcopy(note_preview)
    design=copy.deepcopy(_bind(source,raw,choices,selected_modules,context))
    context['bound_design_sha256']=digest(design)
    report=_prediction_report(source,design,context)
    _fresh_call(source,context)
    if digest(design)!=context['bound_design_sha256']:raise ValueError('STALE_DESIGN')
    return design,report


def _bind(source, raw, choices, selected_modules, context):
    if not isinstance(choices,dict):raise ValueError('Semantic choices object required')
    beautify.exact_keys(choices,['basis','quality_goal','case_overrides','archive_basis','source_sha256','graph_cuts'],['basis'])
    if 'graph_cuts' in choices:
        import agent_graph
        agent_graph.require_direct_group_plan(raw)
    if not isinstance(choices['basis'],str) or not choices['basis'].strip():raise ValueError('SEMANTIC_BASIS_REQUIRED')
    if choices.get('source_sha256',beautify.file_hash(source))!=beautify.file_hash(source):raise ValueError('STALE_SOURCE')
    import planning_feasibility
    import run_manager
    _,own_data,own_roots=beautify.load(source)
    early=planning_feasibility.inspect(own_roots,own_data,source_sha256=beautify.file_hash(source),
        implementation_sha256=run_manager.implementation_hash(),plan=raw,quality_goal=choices.get('quality_goal'),proof=choices)
    planning_feasibility.require_possible(early)
    proposal=_proposal(_call_analysis(source,selected_modules,context),choices.get('quality_goal'))
    analysis=proposal['analysis'];design=proposal['design']
    locations,affected=prediction(source,raw,analysis,_context=context)
    design['technical_plans']=[copy.deepcopy(raw)];design['selection_state']='selected'
    if 'graph_cuts' in choices:
        design['graph_cuts'] = copy.deepcopy(choices['graph_cuts'])
    overrides={}
    if not isinstance(choices.get('case_overrides',[]),list):raise ValueError('case_overrides must be a list')
    cases={row['case_id']:row for row in analysis['objects']}
    for row in choices.get('case_overrides',[]):
        beautify.exact_keys(row,['case_id','basis','demand_basis'],['case_id','basis'])
        if not isinstance(row['case_id'],str) or row['case_id'] not in cases or row['case_id'] in overrides:raise ValueError('Unknown/duplicate case override')
        if not isinstance(row['basis'],str) or not row['basis'].strip():raise ValueError('SEMANTIC_BASIS_REQUIRED')
        overrides[row['case_id']]=row
    operator='scope_input_projection' if raw.get('scope_input_projections') else 'closed_context_unwrap' if raw.get('closed_context_unwraps') else 'reference_specialization' if raw.get('reference_specializations') else 'input_internalization' if raw.get('input_internalizations') else 'module_root' if raw.get('destination_placement')=='root' else 'archive_append' if raw.get('archive_policy')=='append-existing' else raw['operation']
    for row in design['ledger']:
        key=row['case_id'];row['expected_location']=locations[key]
        if key not in affected:
            row['basis']=overrides.get(key,{}).get('basis','Not changed by this technical operation; source object retained.')
            continue
        removal_action = 'replace_reference' if raw.get('carrier_projections') else 'remove_boundary' if raw.get('boundary_splits') else 'remove_transport'
        removal_operator = 'carrier_projection' if raw.get('carrier_projections') else 'boundary_split' if raw.get('boundary_splits') else 'closed_context_unwrap' if raw.get('closed_context_unwraps') else 'transport_unwrap'
        row.update(action=removal_action if locations[key] is None else 'change',operator=removal_operator if locations[key] is None else operator,
                   basis=overrides.get(key,{}).get('basis',choices['basis']))
        if raw['operation']=='archive':row['demand_basis']=overrides.get(key,{}).get('demand_basis',choices.get('archive_basis'))
    _preflight(source,design,context)
    _fresh_call(source,context)
    return design

def prediction_report(source, design):
    return _prediction_report(source,design,{})


def port_limit_violations(metrics, limit):
    """Known model/reference widths remain capped; preserved opacity stays unknown."""
    result = []
    for row in package_metrics.interface_rows(metrics):
        if row['effective_ports_verified'] or row.get('local_ports_verified') or row.get('closed_local_ports'):
            for side in ('input','output'):
                if row[side] > limit:
                    result.append({'reason':'PORT_LIMIT_REQUIRED','module':row['module'],'scope':row['id'],'metric':'max_ports',
                                   'interface_id':row['id'],'parent_scope':row['id'].rpartition('/')[0],'side':side,'actual':row[side],'limit':limit})
        if not row['effective_ports_verified'] and not row.get('preserved_external_opaque'):
            result.append({'reason':'PORT_LIMIT_UNVERIFIED','module':row['module'],'scope':row['id'],'metric':'max_ports',
                           'interface_id':row['id'],'parent_scope':row['id'].rpartition('/')[0],'side':'unknown','actual':None,'limit':limit,
                           'declared_input':row['declared_input'],'declared_output':row['declared_output']})
    return result


def port_limit_evaluation(metrics, goal, affected_modules):
    if goal.get('require_port_limit'): return port_limit_violations(metrics,goal['max_ports']),[]
    if goal['kind'] != 'structure': return [],[]
    violations = [row for row in port_limit_violations(metrics,goal['max_ports']) if row['reason']=='PORT_LIMIT_UNVERIFIED' and row['module'] in affected_modules]
    exceptions = []
    for screen in metrics['screens']:
        if screen['module'] not in affected_modules: continue
        rows = [row for row in package_metrics.interface_rows(metrics) if row['module']==screen['module'] and row['id'].rpartition('/')[0]==screen['scope']
                and (row['effective_ports_verified'] or row.get('local_ports_verified') or row.get('closed_local_ports'))]
        maximum = max((max(row['input'],row['output']) for row in rows),default=0)
        if maximum <= goal['max_ports']: continue
        finding={'reason':'QUALITY_GOAL_UNMET','module':screen['module'],'scope':screen['scope'],'metric':'max_ports','actual':maximum,'limit':goal['max_ports']}
        exception=next((row for row in goal['exceptions'] if row['module']==screen['module'] and row['scope']==screen['scope'] and row['metric']=='max_ports'),None)
        if exception: exceptions.append({**finding,'basis':exception['basis']})
        else: violations.append(finding)
    return violations,exceptions


def _prediction_report(source, design, context):
    """One validated next stage, never an invented full future compilation."""
    import agent_graph
    if 'bound_design_sha256' in context and digest(design)!=context['bound_design_sha256']:
        raise ValueError('STALE_DESIGN')
    # Replayable prediction receipts carry generic facts, not managed authority.
    projection_context={key:value for key,value in context.items() if key not in ('admission_managed','admission_goal')}
    preflight_result=_preflight(source, design, projection_context)
    context=projection_context
    analysis = context['analysis']
    if 'admission_original' in context:original_data,original_roots=context['admission_original']
    else:_,original_data,original_roots=beautify.load(source)
    if len(design['technical_plans']) != 1: raise ValueError('One concrete next-stage technical plan required')
    raw = design['technical_plans'][0]
    locations, affected, data = prediction(source, raw, analysis, with_data=True, _context=context)
    roots = beautify.module_roots(data)
    graph = context['admission_candidate']['graph'] if 'admission_candidate' in context else agent_graph.package_hierarchy(data, roots, design['selected_modules'])
    import interface_api
    api_bundle = interface_api.fresh(source, roots, data=data, delivery_context=raw.get('delivery_context') or context.get('delivery_context') or Path(source).parent,
                                     state='predicted', plan_sha256=digest(raw))
    cases = {row['case_id']: row for row in analysis['objects']}
    future_cases = {(row['module'], row['kind'], row['id']): row['case_id'] for row in graph['nodes']}
    source_cases = [{'case_id': key, 'domain': case['domain'], 'module': case['module'], 'scope': case['scope'],
                     'kind': case['kind'], 'future_location': locations[key], 'affected': key in affected,
                     'future_case_id': future_cases.get((locations[key]['module'], case['kind'], locations[key]['id'])) if locations[key] and case['domain'] == 'package' else key if case['domain'] != 'package' else None}
                    for key, case in sorted(cases.items())]
    source_by_future = {row['future_case_id']: row['case_id'] for row in source_cases if row['future_case_id']}
    for node in graph['nodes']: node['source_case_id'] = source_by_future.get(node['case_id'])
    report = {'schema': 'package-beautify-prediction-1', 'state': 'validated_next_stage_prediction',
              'source_sha256': analysis['source_sha256'], 'analysis_sha256': analysis['analysis_sha256'],
              'design_sha256': digest(design), 'plan_sha256': digest(raw), 'graph': graph, 'source_cases': source_cases,
              'new_infrastructure': [node for node in graph['nodes'] if node['source_case_id'] is None],
              'removed_source_cases': [row['case_id'] for row in source_cases if row['future_location'] is None],
              'package_metrics':package_metrics.inventory(roots,source_graph=analysis['graph']['hierarchy'],locations=locations,source_roots=original_roots,source_data=original_data,actual_data=data,quality_goal=design['quality_goal'],api_evidence=api_bundle),
              'later_project_state':'pending',
              'human_target': {'quality_goal': copy.deepcopy(design['quality_goal']), 'fully_compiled': False},
              'actual': False, 'native_execution_verified': False,'structural_admission':preflight_result['structural_admission'], 'access_effects':copy.deepcopy(preflight_result['access_effects'])}
    if 'graph_cuts' in preflight_result:
        report['graph_cuts'] = preflight_result['graph_cuts']
    if raw.get('reference_output_forwardings'):
        report.update(state='conditional_next_stage_prediction', write_ready=False, final_quality_state='pending',
                      generated_provenance_verified=False, requires_managed_provenance=True)
    report['module_plan_table']=package_metrics.module_table(report['package_metrics'])
    if design['quality_goal'].get('require_port_limit'):
        report['port_limit_violations'] = port_limit_violations(report['package_metrics'], design['quality_goal']['max_ports'])
        report['port_limit_satisfied'] = not report['port_limit_violations']
    if 'note_preview' in context:
        report['editorial_preview']=preview_notes(source,raw,data,context['note_preview'])
    report['prediction_sha256'] = digest(report)
    _fresh_call(source,context)
    return report


def preview_note_payload(note):
    """Stable source-note identity/payload; only native relocation Left/Top may differ."""
    import math
    positions=note.findall('Position')
    if len(positions)!=1:return None
    try:
        if not all(math.isfinite(float(positions[0].get(key))) for key in ('Left','Top')):return None
    except (ValueError,TypeError):return None
    stable=copy.deepcopy(note)
    for key in ('Left','Top'):stable.find('Position').attrib.pop(key,None)
    return beautify.normalized(stable)


def preview_notes(source, raw, data, draft):
    """Ephemeral exact-byte forecast; ordinary final authoring/proofs remain required."""
    import tempfile,zipfile,uuid,time
    import adaptive_layout,editorial,planning_authoring,text_geometry
    beautify.exact_keys(draft,['schema','source_sha256','plan_sha256','layout','scopes','deduplicate_source_text'],['schema','source_sha256','plan_sha256','layout','scopes'])
    if draft['schema']!='package-beautify-note-preview-1':raise ValueError('NOTE_PREVIEW_SCHEMA')
    if draft['source_sha256']!=beautify.file_hash(source) or draft['plan_sha256']!=digest(raw):raise ValueError('NOTE_PREVIEW_STALE_INPUT')
    if not isinstance(draft['scopes'],list):raise ValueError('NOTE_PREVIEW_SCOPES')
    deduplicate=draft.get('deduplicate_source_text',False)
    if type(deduplicate) is not bool:raise ValueError('NOTE_PREVIEW_DEDUPLICATE_BOOL')
    roots=beautify.module_roots(data);original=beautify.load(source)[2]
    adaptive_layout.require_profile(draft['layout'])
    compact=draft['layout'].get('presentation')=='compact'
    descriptor=text_geometry.compact_note_descriptor() if compact else editorial.quality.text_model(None).descriptor()
    report={'deduplicate_source_text':deduplicate,'state':'forecast','semantic_correctness':'not_verified','write_authority':False,
            'source_sha256':draft['source_sha256'],'plan_sha256':draft['plan_sha256'],
            'draft_sha256':digest(draft),'graph_sha256':digest({k:beautify.etree.tostring(v).hex() for k,v in roots.items()}),
            'text_model':descriptor,'viewport_sha256':digest(draft['layout']),'invalidation':['source','plan','draft','graph','captions','viewport','text_model'],
            'scopes':[]}
    seen=set();consumed=set()
    with tempfile.TemporaryDirectory(prefix='note-preview-') as directory:
        snapshot=Path(directory)/'predicted.lgp'
        with zipfile.ZipFile(snapshot,'w') as archive:
            for name,value in data.items():archive.writestr(name,value)
        report['predicted_snapshot_sha256']=beautify.file_hash(snapshot)
        for selection in draft['scopes']:
            beautify.exact_keys(selection,['module','scope','overview','attribution','sources','forms'],['module','scope','overview','attribution','sources','forms'])
            if not isinstance(selection['module'],str) or not isinstance(selection['scope'],str) or not isinstance(selection['overview'],str) or not isinstance(selection['attribution'],str) or not isinstance(selection['sources'],list):raise ValueError('NOTE_PREVIEW_SCOPE_SHAPE')
            module=selection['module'];scope=selection['scope'];key=(module,scope)
            if key in seen:raise ValueError('NOTE_PREVIEW_DUPLICATE_SCOPE')
            seen.add(key)
            if not planning_authoring.has_note_body(selection['overview']) or not selection['attribution'].strip():raise ValueError('NOTE_PREVIEW_TEXT_REQUIRED')
            forms=selection['forms']
            if not isinstance(forms,list) or not 1<=len(forms)<=2 or not all(isinstance(form,str) for form in forms) or len(set(forms))!=len(forms) or set(forms)-{'separate','combined'}:raise ValueError('NOTE_PREVIEW_FORMS')
            flow=beautify.workflows(roots[module]).get(scope) if module in roots else None
            output={'module':module,'scope':scope,'variants':[],'state':'pending','reason':'unproved_scope_or_home'}
            report['scopes'].append(output)
            if flow is None:continue
            if any(not (node.get('DisplayName') or '').strip() for node in flow.findall('Nodes/Item')):
                output['reason']='missing_current_captions';continue
            actual={n.get('Guid'):n for n in flow.findall('Annotations/Item')};chosen=[]
            if len(actual)!=len(flow.findall('Annotations/Item')):continue
            for ref in selection['sources']:
                beautify.exact_keys(ref,['module','scope','id'],['module','scope','id'])
                if not all(isinstance(ref[key],str) for key in ('module','scope','id')) or not ref['module'] or not ref['id']:raise ValueError('NOTE_PREVIEW_SOURCE_SHAPE')
                identity=(ref['module'],ref['scope'],ref['id'])
                if identity in consumed:raise ValueError('NOTE_PREVIEW_DUPLICATE_SOURCE')
                consumed.add(identity)
                origin=beautify.workflows(original[ref['module']]).get(ref['scope']) if ref['module'] in original else None
                note=beautify.find_guid(origin,'Annotations',ref['id']) if origin is not None else None
                if note is None or ref['id'] not in actual or preview_note_payload(note) is None or preview_note_payload(note)!=preview_note_payload(actual[ref['id']]):break
                chosen.append(actual[ref['id']])
            else:
                if {n.get('Guid') for n in chosen}!=set(actual):continue
                for form in forms:
                    literals=[n.get('Text','') for n in chosen];source_text=planning_authoring.append_note_fragments(selection['attribution'],literals,deduplicate=deduplicate,quote=compact)
                    content=[selection['overview'],source_text] if form=='separate' and any(literals) else [selection['overview']+'\n'+source_text if any(literals) else selection['overview']]
                    notes=[]
                    for index,text in enumerate(content):
                        ids=chosen if index==len(content)-1 else []
                        notes.append({'action':'replace' if ids else 'add','scope':scope,'id':str(uuid.uuid5(uuid.NAMESPACE_URL,digest(selection)+module+scope+form+str(index))),
                            'text':text,'size':{'width':640,'height':240},'provenance':[editorial.provenance(scope,n) for n in ids],
                            **({'sources':[beautify.scoped(scope,n.get('Guid')) for n in ids],'preserve_text':True} if ids else {})})
                    plan={'version':1,'operation':'editorial','source_sha256':beautify.file_hash(snapshot),'layout':copy.deepcopy(draft['layout']),
                          'modules':[{'id':module,'renames':[],'notes':notes,'coverage':[{'scope':scope,'note':notes[0]['id'],'basis':'Exact authored forecast overview','evidence_nodes':[beautify.scoped(scope,n.get('Guid')) for n in flow.findall('Nodes/Item')]}],'layouts':[scope]}]}
                    started=time.perf_counter()
                    try:
                        scores=[]
                        sized=editorial._forecast_scope_sizes(snapshot,plan,_score_sink=scores)
                        metrics=sized['layout_evaluations'][0]
                        output['variants'].append({'form':form,'state':'estimated','selection_score':scores[0],'metrics':metrics,'note_sizes':sized['note_sizes'],
                            'notes':copy.deepcopy(sized['plan']['modules'][0]['notes']),'text_sha256':digest(content),'width_bundle_count':sized['width_bundle_count'],'width_bundle_limit':sized['width_bundle_limit'],
                            'elapsed_seconds':time.perf_counter()-started})
                    except ValueError as error:output['variants'].append({'form':form,'state':'unavailable','reason':str(error)})
                output['sources']=copy.deepcopy(selection['sources'])
                evaluated=[v for v in output['variants'] if v['state']=='estimated']
                output['state']='estimated' if evaluated else 'unavailable';output.pop('reason',None)
                if evaluated:
                    best=min(evaluated,key=lambda v:v['selection_score'])
                    output['selected_form']=best['form']
    return report
