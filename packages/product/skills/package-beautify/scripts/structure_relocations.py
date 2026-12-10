"""Source-bound co-relocations; whole catalogs/models and closed observers only."""
from collections import defaultdict
import copy
import hashlib
import re

import beautify
import dependencies


def destination(plan, module, scope, path):
    from quality import group_guid
    return '/'.join(part for part in (scope, *(group_guid(plan, module, scope, path[:depth])
                                               for depth in range(1, len(path) + 1))) if part)


def remap(scope, module, proof, inverse=False):
    rows = [row for row in proof['hierarchy'] if row['module'] == module]
    for row in sorted(rows, key=lambda row: len(row['to'] if inverse else row['from']), reverse=True):
        old, new = (row['to'], row['from']) if inverse else (row['from'], row['to'])
        if scope == old or scope.startswith(old + '/'):
            return new + scope[len(old):]
    return scope


def require_workflow(modules, module, scope):
    root = modules.get(module)
    if root is None: raise ValueError('Relocation module missing: ' + module)
    workflow = beautify.workflows(root).get(scope)
    if workflow is None: raise ValueError('Relocation owner WorkFlow missing: ' + module + '/' + scope)
    return workflow


def require_base(workflow, guid):
    base = beautify.node_map(workflow).get(guid)
    if base is None: raise ValueError('Relocation base node missing: ' + guid)
    return base


def require_metadata(workflow, path):
    container = workflow.getparent().find(path)
    if container is None:
        raise ValueError('Relocation metadata container missing: ' + workflow.getroottree().getpath(workflow.getparent()) + '/' + path)
    return container


def service_bindings(modules, catalogs, relocated=False):
    """Native global DependentNodeOutputPort -> Exec.BaseNode relationship."""
    records, allowed = [], set()
    globals_index = defaultdict(list)
    owners = {(module, scope): workflow for module, root in modules.items() for scope, workflow in beautify.workflows(root).items()}
    for module, root in modules.items():
        for unit, scope in dependencies.unit_scopes(root):
            for node in beautify.node_map(unit.find('WorkFlow')).values():
                identity = node.get('GlobalNodeID') or (node.get('Guid') if not scope and node.getparent().tag == 'Nodes' else None)
                if identity: globals_index[identity].append(node)
        for node in root.findall('Connections/Nodes/Item'):
            if node.get('GlobalNodeID') or node.get('Guid'):
                globals_index[node.get('GlobalNodeID') or node.get('Guid')].append(node)
    aliases = defaultdict(list)
    for row in dependencies.vendor_bases(modules):
        if row['alias']: aliases[row['alias']].append(row)
    moved_aliases = {row['alias']: row for row in catalogs}
    catalog_bases = {}
    for row in catalogs:
        owner = row['to'] if relocated else row['scope']
        workflow = owners.get((row['module'], owner))
        if workflow is None: raise ValueError('Global vendor-base owner missing: ' + row['module'] + '/' + owner)
        catalog_bases[row['module'], row['guid']] = require_base(workflow, row['guid'])
    moved_globals = {catalog_bases[row['module'], row['guid']].get('GlobalNodeID')
                     or (row['guid'] if row.get('materialize_root_identity') and not relocated else None) for row in catalogs} - {None}
    for (module, scope), workflow in owners.items():
        nodes = beautify.node_map(workflow)
        for link in workflow.findall('ServiceLinks/Item'):
            edge = beautify.endpoints(link)
            if edge is None: continue
            consumer = nodes.get(edge[2]); component = consumer.find('Component') if consumer is not None else None
            alias = component.get('ReferencedVendorGuid') if component is not None else None
            if edge[0] not in moved_globals and alias not in moved_aliases: continue
            if edge[0] in nodes and edge[0] not in moved_globals: continue
            row = moved_aliases.get(alias)
            if row is None or component.get(beautify.XSI_TYPE) != 'TBGExecNodeComponent':
                raise ValueError('Unproved global vendor-base service consumer/alias')
            owner = row['to'] if relocated else row['scope']
            base = catalog_bases[row['module'], row['guid']]
            definitions = aliases.get(alias, [])
            expected_global = base.get('GlobalNodeID') if base is not None else None
            if row.get('materialize_root_identity') and not relocated: expected_global = row['guid']
            if (base is None or expected_global != edge[0] or len(globals_index[edge[0]]) != 1
                or globals_index[edge[0]][0] is not base or len(definitions) != 1
                or definitions[0]['module'] != row['module'] or definitions[0]['scope'] != owner
                or definitions[0]['item'].get('Guid') != row['declaration'] or definitions[0]['node'] is not base):
                raise ValueError('Global vendor-base owner/declaration resolution is missing or ambiguous')
            source_ports = [port for port in base.findall('ServiceOutputPorts/Item') if port.get('Guid') == edge[1]]
            target_ports = [port for port in consumer.findall('ServiceInputPorts/Item') if port.get('Guid') == edge[3]]
            if (len(source_ports) != 1 or source_ports[0].get('Name') != 'DependentNodeOutputPort'
                or len(target_ports) != 1 or target_ports[0].get('Name') != 'BaseNode'
                or not link.get('Guid') or len([item for item in workflow.findall('ServiceLinks/Item') if item.get('Guid') == link.get('Guid')]) != 1):
                raise ValueError('Global vendor-base service port/link is missing or ambiguous')
            records.append({'module': module, 'scope': scope, 'link': link.get('Guid'), 'global_source': edge[0],
                'source_module': row['module'], 'source_owner': row['scope'], 'base': row['guid'], 'declaration': row['declaration'],
                'alias': alias, 'source_port': edge[1], 'target': edge[2], 'target_port': edge[3],
                'link_sha256': hashlib.sha256(repr(beautify.normalized(link)).encode('utf-8')).hexdigest(),
                'consumer_sha256': hashlib.sha256(repr(beautify.normalized(consumer)).encode('utf-8')).hexdigest()})
            allowed.add(link.find('SourcePort'))
    return records, allowed


def family_private_global_leaf(index, node, family, fields):
    """Only a fresh native family's closed, private ordinary GlobalID cause."""
    import catalog_families
    if (node is None or node.getparent().tag!='Nodes' or node.get('Guid') in beautify.SERVICE_IDS
        or node not in set(family['node'].iter()) or beautify.raw_inherited_context(node)
        or node.get('Visibility') not in (None,'mvPrivate') or node.get('AccessModifier') not in (None,'amPrivate','private')
        or node.get('Name') or node.get('PublishedName') or not node.get('GlobalNodeID')
        or (node,'Guid') not in fields or (node,'GlobalNodeID') not in fields
        or index.globals.get(node.get('GlobalNodeID').casefold())!={node}
        or index.owners.get(node,(None,None))[0]!=family['module']):return False
    component=node.find('Component');engine=node.find('Component/Engine')
    if (component is None or component.attrib or engine is None or node.find('.//ModelUnit') is not None
        or engine.get(beautify.XSI_TYPE) not in catalog_families.DATA_ENGINES-{'TBGModelGenericComponentEngine'}):return False
    try:catalog_families.guard_context(node,fields)
    except ValueError:return False
    return True


def autogenerated_filter(roots,binding):
    """Closed declaration/base alternative; it is not a derived alias family."""
    import catalog_families
    item=binding['item'];vendor=binding['declaration'];node=binding['node']
    if (vendor.get('IsAutoGeneratedVendor')!='true' or node is None or node.find('Component/Engine') is None
            or node.find('Component/Engine').get(beautify.XSI_TYPE)!='TBGFilterDataEngine'):return False
    def require(value):
        if not value:raise ValueError('AUTOGENERATED_FILTER_RELOCATION_UNPROVED')
    index=catalog_families.Index(roots)
    declarations=[r for r in index.declarations if r['item'] is item and r['node'] is node]
    require(len(declarations)==1 and set(item.attrib)=={'Guid'} and len(item)==1 and item[0] is vendor
            and not len(vendor) and item.get('Guid')==node.get('Guid')==vendor.get('BaseNodeGuid'))
    require(set(vendor.attrib)<={'BaseNodeGuid','IsAutoGeneratedVendor','BaseComponentVendorGuid','OriginalComponentVendorGuid','Caption','Description'}
            and vendor.get('BaseComponentVendorGuid')==vendor.get('OriginalComponentVendorGuid')==node.get('VendorGuid')
            and node.get('VendorGuid') and not node.get('GlobalNodeID') and not node.get('Visibility')
            and not beautify.raw_inherited_context(node) and node.find('.//ModelUnit') is None
            and node.find('Component') is not None and not node.find('Component').attrib
            and node.find('Component/Engine') is not None and node.find('Component/Engine').get(beautify.XSI_TYPE)=='TBGFilterDataEngine')
    require(not index.callers(item.get('Guid')))
    require(not any(n is not node and any(n.get(k,'').casefold()==item.get('Guid').casefold() for k in ('VendorGuid','OriginalVendorGuid'))
                    for ns in index.nodes.values() for n in ns.values()))
    catalog_families.formatting(item);catalog_families.formatting(vendor)
    catalog_families.guard_context(node,set())
    return True


def boundary_metadata_copy(node,module,scope,before,after,locations):
    """Project only freshly matched transported metadata from a boundary copy."""
    clone=copy.deepcopy(node);unit=node.find('Component/Engine/ModelUnit')
    if unit is None:return clone
    import catalog_families
    old=catalog_families.Index(before);current=catalog_families.Index(after)
    if clone.get('Visibility')=='mvInternal':
        import modules
        import external_references
        value=node.get('GlobalNodeID')
        if not value or current.globals.get(value.casefold())!={node} or old.globals.get(value.casefold()):
            raise ValueError('BOUNDARY_METADATA_ACCESS_IDENTITY_UNPROVED')
        callers=[]
        for (owner,caller_scope),nodes in current.nodes.items():
            for ref in nodes.values():
                engine=ref.find('Component/Engine')
                if engine is None or engine.get('GlobalNodeID')!=value:continue
                expected=modules.reference(node,ref.get('Guid'))
                if external_references.fingerprint(expected)!=external_references.fingerprint(ref):raise ValueError('BOUNDARY_METADATA_ACCESS_REFERENCE_CHANGED')
                wf=beautify.workflows(after[owner])[caller_scope]
                bindings=[l for l in wf.findall('ServiceLinks/Item') if (edge:=beautify.endpoints(l)) and edge[2]==ref.get('Guid')]
                if len(bindings)!=1 or beautify.endpoints(bindings[0])!=(value,modules.boundary.GUID_SVC_COMPONENT_OUT,ref.get('Guid'),modules.REFERENCE_PORT):
                    raise ValueError('BOUNDARY_METADATA_ACCESS_BINDING_CHANGED')
                callers.append(owner)
        if not any(owner!=module for owner in callers):raise ValueError('BOUNDARY_METADATA_ACCESS_NOT_REQUIRED')
        clone.attrib.pop('Visibility')
    catalogs=unit.find('Vendors')
    if catalogs is not None:
        catalog_families.formatting(catalogs)
        if catalogs.attrib or any(x.tag!='Item' for x in catalogs):raise ValueError('BOUNDARY_METADATA_CATALOG_UNPROVED')
        for item in catalogs:
            source=[r for r in old.declarations if r['module']==module and r['item'].get('Guid')==item.get('Guid')
                    and beautify.normalized(r['item'])==beautify.normalized(item)]
            actual=[r for r in current.declarations if r['module']==module and r['scope']==scope and r['item'] is item]
            if len(source)!=1 or len(actual)!=1:raise ValueError('BOUNDARY_METADATA_CATALOG_UNPROVED')
            a,b=source[0],actual[0]
            if a['node'] is None or b['node'] is None:raise ValueError('BOUNDARY_METADATA_BASE_UNPROVED')
            key=(module,beautify.scoped(a['scope'],a['node'].get('Guid')))
            if locations.get(key)!=(module,beautify.scoped(scope,b['node'].get('Guid'))):raise ValueError('BOUNDARY_METADATA_BASE_LINEAGE_CHANGED')
            bindings=dependencies.vendor_bases(before);old_binding=next((r for r in bindings if r['item'] is a['item']),None)
            new_binding=next((r for r in dependencies.vendor_bases(after) if r['item'] is item),None)
            if old_binding is None or new_binding is None or not autogenerated_filter(before,old_binding) or not autogenerated_filter(after,new_binding):
                raise ValueError('BOUNDARY_METADATA_CATALOG_FORM_UNPROVED')
            if beautify.normalized(a['node'].find('Component'))!=beautify.normalized(b['node'].find('Component')):raise ValueError('BOUNDARY_METADATA_BASE_ENGINE_CHANGED')
        clone.find('Component/Engine/ModelUnit').remove(clone.find('Component/Engine/ModelUnit/Vendors'))
    views=unit.find('ModelViews')
    if views is not None:
        catalog_families.formatting(views)
        if views.attrib or [x.tag for x in views]!=['Nodes','Links'] or views.find('Nodes').attrib or views.find('Links').attrib:
            raise ValueError('BOUNDARY_METADATA_VIEW_ENVELOPE_UNPROVED')
        sources=[];handled=set()
        for container in views:
            catalog_families.formatting(container)
            if any(x.tag!='Item' for x in container):raise ValueError('BOUNDARY_METADATA_UNKNOWN_VIEW_CHILD')
        for viewer in catalog_families.unique(views,'Nodes/Item'):
            catalog_families.guard_context(viewer,set())
            matches=[(m,s,u,v) for m,r in before.items() for u,s in dependencies.unit_scopes(r)
                     for v in u.findall('ModelViews/Nodes/Item') if v.get('Guid')==viewer.get('Guid')
                     and beautify.normalized(v,True)==beautify.normalized(viewer,True)]
            if len(matches)!=1:raise ValueError('BOUNDARY_METADATA_VIEW_SOURCE_UNPROVED')
            m,s,old_unit,_=matches[0];sources.append((m,s))
            expected=old_unit.findall('ModelViews/Links/Item');expected=[l for l in expected if beautify.endpoints(l) and beautify.endpoints(l)[2]==viewer.get('Guid')]
            actual_links=[l for l in views.findall('Links/Item') if beautify.endpoints(l) and beautify.endpoints(l)[2]==viewer.get('Guid')]
            if not expected or len(expected)!=len(actual_links):raise ValueError('BOUNDARY_METADATA_VIEW_INPUT_CHANGED')
            for link in actual_links:
                edge=beautify.endpoints(link);original=[l for l in expected if l.get('Guid')==link.get('Guid')]
                if len(original)!=1 or beautify.normalized(original[0])!=beautify.normalized(link):raise ValueError('BOUNDARY_METADATA_VIEW_LINK_CHANGED')
                source=locations.get((m,beautify.scoped(s,edge[0])))
                if source!=(module,beautify.scoped(scope,edge[0])):raise ValueError('BOUNDARY_METADATA_VIEW_PRODUCER_SPLIT')
                producer=current.nodes[module,scope].get(edge[0])
                if producer is None or beautify.port_info(producer,edge[1],'Output') is None:raise ValueError('BOUNDARY_METADATA_VIEW_PORT_CHANGED')
                handled.add(link.get('Guid'))
        if len(sources)!=len(set(v.get('Guid') for v in views.findall('Nodes/Item'))) or handled!={l.get('Guid') for l in views.findall('Links/Item')}:
            raise ValueError('BOUNDARY_METADATA_EXTRA_VIEW_CONTEXT')
        projected=clone.find('Component/Engine/ModelUnit/ModelViews')
        projected.find('Nodes').clear();projected.find('Links').clear()
    return clone


def family_descendant_contributors(modules, family, pins, family_proof):
    """Classify each actual pin cause inside one intact proved native owner.

    Unknown/service/public/variable causes are never inferred safe from a reason
    label. Outer used-base causes still pin the moving owner independently.
    """
    module, identity = family['module'], family['base']
    fields = family_proof['allowed_identity_fields']; views = family_proof['socket_views']
    catalogs = {row['node'] for row in family['contained_catalogs'] if row['node'] is not None}
    bindings = dependencies.vendor_bases(modules)
    flows = beautify.workflows(modules[module]); result = []
    import catalog_families
    index=catalog_families.Index(modules)
    entries = {key: reasons for key, reasons in pins[module].items() if key.startswith(identity + '/') and reasons}
    for key, reasons in entries.items():
        scope, _, guid = key.rpartition('/')
        node = beautify.node_map(flows[scope]).get(guid)
        for reason in sorted(reasons):
            safe = False
            if node is not None:
                if reason == 'direct owner vendor base retained': safe = node in catalogs
                elif reason == 'used vendor base subtree retained':
                    causes = [row for row in bindings if row['module'] == module and
                              (scope == beautify.scoped(row['scope'], row['base']) or scope.startswith(beautify.scoped(row['scope'], row['base']) + '/'))]
                    safe = bool(causes) and all(row['node'] is family['node'] or row['node'] in catalogs or
                        identity.startswith(beautify.scoped(row['scope'], row['base']) + '/')
                        and 'used vendor base subtree retained' in pins[module][identity] for row in causes)
                elif reason == 'scope service node':
                    safe = node.getparent().tag == 'ServiceNodes' and guid in beautify.SERVICE_IDS
                elif reason == 'existing hierarchy retained': safe = node.find('Component/Engine/ModelUnit/WorkFlow') is not None
                elif reason == 'global identity visibility is scope-sensitive': safe = (node, 'GlobalNodeID') in fields
                elif reason == 'reference, derived component or control boundary':
                    safe = (module, scope, guid) in views and (node.find('Component'), 'ReferencedVendorGuid') in fields
                elif reason == 'scope-sensitive identity/control or existing hierarchy':
                    engine = node.find('Component/Engine'); kind = engine.get(beautify.XSI_TYPE, '') if engine is not None else ''
                    safe = (not node.get('__baseGuid') and node.get('Visibility') in (None, 'mvPrivate')
                            and (not node.get('GlobalNodeID') or (node, 'GlobalNodeID') in fields)
                            and (guid in beautify.SERVICE_IDS or node.find('Component/Engine/ModelUnit/WorkFlow') is not None
                                 or family_private_global_leaf(index,node,family,fields))
                            and not any(token in kind.lower() for token in ('reference', 'loop', 'control')))
                elif reason == 'contains pinned dependency':
                    safe = any(child.startswith(key + '/') and any(r != reason for r in rs) for child, rs in entries.items())
            result.append({'id': key, 'reason': reason, 'proved_intrinsic': safe})
    return result


def report_proof(data, roots, proof):
    import report_identity
    affected=set()
    for identity,viewers in report_identity.view_index(roots).items():
        for module,scope,viewer in viewers:
            if (remap(scope,module,proof)!=scope or any((move['module'],move['scope'],move['id'])==(module,scope,identity)
                for move in proof['views'])):affected.add(identity)
    document,rows=report_identity.native(data,roots,identities=affected)
    selected=[];allowed=defaultdict(list)
    for row in rows:
        module,scope,viewer=row['module'],row['scope'],row['viewer']
        moves=[move for move in proof['views'] if (move['module'],move['scope'],move['id'])==(module,scope,viewer.get('Guid'))]
        if len(moves)>1:raise ValueError('Report viewer relocation ambiguous')
        target=remap(moves[0]['to'] if moves else scope,module,proof)
        if not moves and target==scope:continue
        facts=report_identity.snapshot(roots,row)
        if moves and {item[0] for item in facts['links']}!={item['id'] for item in moves[0]['links']}:
            raise ValueError('Report viewer closure differs from proved view movement')
        selected.append({'module':module,'scope':scope,'id':viewer.get('Guid'),'to':target,'report':row['item'].get('Guid'),
                         'path':row['path'],'snapshot':facts})
        if moves:allowed[viewer].append(row['item'])
    return selected,document,allowed


def verify_reports(before,after,proof,before_data,after_data):
    import report_identity
    if before_data is None or after_data is None:raise ValueError('Actual report member data required before relocation inverse')
    expected,_,_=report_proof(before_data,before,proof)
    if expected!=proof.get('report_views',[]):raise ValueError('Fresh report source proof changed')
    if before_data.get('Reports.xml')!=after_data.get('Reports.xml'):raise ValueError('Actual Reports.xml bytes changed')
    _,rows=report_identity.native(after_data,after,identities={row['id'] for row in expected})
    for original in expected:
        actual=[row for row in rows if row['path']==original['path'] and row['item'].get('Guid')==original['report']
                and row['viewer'].get('Guid')==original['id']]
        if len(actual)!=1:raise ValueError('Actual report target changed')
        row=actual[0]
        if (row['module'],row['scope'])!=(original['module'],original['to']):raise ValueError('Actual report viewer destination changed')
        if report_identity.snapshot(after,row)!=original['snapshot']:raise ValueError('Actual report viewer/link/producer payload changed')


def prove_private_global_leaves(source, modules, edits, pins):
    """Ordinary explicit grouping uses the existing exact unused-identity proof.

    No catalog, hierarchy, observer or reference co-relocation is inferred.
    Independent pins survive; no XML declaration or computation is rewritten.
    """
    import archive
    candidates = []
    allowed = {'Guid','GlobalNodeID','VendorGuid','OriginalVendorGuid','IsSealedVendor','DisplayName',
               'Name','GenerateNodeTitle','Visibility','AccessModifier'}
    for module, scope, flow, paths, groups, _ in edits:
        for guid, node in beautify.node_map(flow).items():
            component = node.find('Component'); engine = node.find('Component/Engine')
            if (not paths[guid] or not node.get('GlobalNodeID') or not archive.UUID_PATTERN.fullmatch(node.get('GlobalNodeID'))
                    or node.getparent().tag != 'Nodes' or guid in beautify.SERVICE_IDS or node.find('.//ModelUnit') is not None
                    or beautify.raw_inherited_context(node) or node.get('IsDerivedVendor') or node.get('__baseGuid')
                    or set(node.attrib) - allowed or {child.tag for child in node if isinstance(child.tag, str)} - {'InputPorts','OutputPorts','ServiceInputPorts','ServiceOutputPorts','Component','Position'}
                    or component is None or set(component.attrib) - {beautify.XSI_TYPE}
                    or engine is None or set(engine.attrib) != {beautify.XSI_TYPE}
                    or not (engine.get(beautify.XSI_TYPE) in archive.SAFE_ENGINES or archive.VENDOR_ENGINES.get(node.get('VendorGuid')) == engine.get(beautify.XSI_TYPE))
                    or any(marker in engine.get(beautify.XSI_TYPE, '').lower() for marker in ('reference','derived','loop','execute','control'))
                    or node.get('Visibility') not in (None,'mvPrivate') or node.get('AccessModifier') not in (None,'amPrivate','private')
                    or node.get('PublishedName')):
                continue
            candidates.append((module, beautify.scoped(scope, guid), node))
    if not candidates:
        return
    _, data, _ = beautify.load(source)
    declarations, observations = archive.identity_observations(modules, data)
    for module, identity, node in candidates:
        if archive.unused_private_identity(node, declarations, observations):
            pins[module][identity].difference_update({'global identity visibility is scope-sensitive',
                                                     'scope-sensitive identity/control or existing hierarchy'})


def retained_catalog_reference(index, declaration, moving_workflow, edited, proof):
    # BaseNodeGuid names a node in the declaration's direct owner workflow.
    import catalog_families

    record = index.alias(declaration.get('DerivedComponentVendorGuid') or '')
    if record['vendor'] is not declaration or record['node'] is None:
        return False
    catalog_families.declaration_context(record)
    node = record['node']
    component = record['component']
    engines = component.findall('Engine')
    if (beautify.raw_inherited_context(node) or node.get('IsDerivedVendor') not in (None, 'false')
            or node.findall('Component') != [component] or component.attrib or len(engines) != 1
            or engines[0].get(beautify.XSI_TYPE) in (None, 'TBGReferenceNodeComponentEngine',
                                                       'TBGExecNodeComponentEngine', 'TBGLoopComponentEngine')):
        return False
    module, scope = record['module'], record['scope']
    owner = index.units[module, scope]
    workflow = owner.find('WorkFlow')
    if (workflow is moving_workflow or not dependencies.native_workflow_owner(workflow)
            or remap(scope, module, proof) != scope):
        return False
    for container, parent, tag in (
        (record['item'].getparent(), owner, 'Vendors'),
        (record['node'].getparent(), workflow, 'Nodes'),
    ):
        if (parent.findall(tag) != [container] or container.attrib
                or any(item.tag != 'Item' for item in container)):
            return False
        catalog_families.formatting(container)
    edit = edited.get((module, scope))
    return edit is None or not edit[1].get(record['node'].get('Guid'))


def modelview_inputs(workflow):
    """Resolve each viewer input to its exact local producer port."""
    views = workflow.getparent().find('ModelViews')
    if views is None:
        return []
    viewers = views.findall('Nodes/Item')
    links = views.findall('Links/Item')
    viewers_by_id = {viewer.get('Guid'): viewer for viewer in viewers}
    if len(viewers_by_id) != len(viewers) or any(not guid for guid in viewers_by_id):
        raise ValueError('Ambiguous ModelViews identities')
    link_ids = [link.get('Guid') for link in links]
    if len(set(link_ids)) != len(link_ids) or any(not guid for guid in link_ids):
        raise ValueError('Ambiguous ModelViews link identities')
    nodes = beautify.node_map(workflow)
    incoming = {guid: [] for guid in viewers_by_id}
    for link in links:
        edge = beautify.endpoints(link)
        if edge is None or edge[2] not in incoming:
            raise ValueError('ModelViews contains unclosed/unsupported links')
        viewer = viewers_by_id[edge[2]]
        if (edge[0] not in nodes or len([port for port in nodes[edge[0]].findall('OutputPorts/Item') if port.get('Guid') == edge[1]]) != 1
                or len([port for port in viewer.findall('InputPorts/Item') if port.get('Guid') == edge[3]]) != 1):
            raise ValueError('ModelViews producer/port is not direct and resolved')
        incoming[edge[2]].append((link, edge))
    return [(viewer, incoming[viewer.get('Guid')]) for viewer in viewers]


def prove(source, plan, modules, edits, pins, *, source_restructures=(), catalog_families=None, _delivery_context=None):
    proof = {'catalogs': [], 'hierarchy': [], 'views': [], 'internal_scopes': [], 'vendor_service_bindings': [], 'identity_promotions': []}
    if not source_restructures and not any(key in plan for key in ('catalog_relocations', 'hierarchy_relocations')):
        prove_private_global_leaves(source, modules, edits, pins)
        return proof
    family_fields = (catalog_families or {}).get('allowed_identity_fields', set())
    family_records = {(row['module'], row['scope'], row['guid']): row for row in (catalog_families or {}).get('families', [])}
    from quality import group_guid
    edited = {(module, scope): (wf, destinations, groups) for module, scope, wf, destinations, groups, _ in edits}
    bindings = dependencies.vendor_bases(modules)
    aliases = defaultdict(list)
    for module, root in modules.items():
        for unit, scope in dependencies.unit_scopes(root):
            for item in unit.findall('Vendors/Item'):
                declaration = item.find('Vendor')
                if declaration is not None and declaration.get('DerivedComponentVendorGuid'):
                    aliases[declaration.get('DerivedComponentVendorGuid')].append((module, scope, item))
    exemptions = defaultdict(lambda: defaultdict(set))
    moved = {}
    allowed_view_endpoints = set()
    for field, kind in (('catalog_relocations', 'catalog'), ('hierarchy_relocations', 'hierarchy')):
        rows = plan.get(field, [])
        if not isinstance(rows, list): raise ValueError(field + ' must be a list')
        seen = set()
        for row in rows:
            keys = ['module', 'scope', 'declaration', 'base', 'group'] if kind == 'catalog' else ['module', 'scope', 'id', 'group']
            beautify.exact_keys(row, keys + (['materialize_root_identity', 'callers'] if kind == 'catalog' else []), keys)
            if any(not isinstance(row[key], str) for key in keys): raise ValueError('Relocation identities must be strings')
            if 'materialize_root_identity' in row and row['materialize_root_identity'] is not True:
                raise ValueError('materialize_root_identity requires explicit true')
            key = row['module'], row['scope']
            if key not in edited: raise ValueError('Relocation requires an explicitly selected source workflow')
            wf, paths, groups = edited[key]
            identity = row['base'] if kind == 'catalog' else row['id']
            guid = identity[len(row['scope']) + 1:] if row['scope'] and identity.startswith(row['scope'] + '/') else identity
            if beautify.scoped(row['scope'], guid) != identity or guid not in beautify.node_map(wf):
                raise ValueError('Relocation member outside direct owner workflow')
            path = paths[guid]
            if not path or path[-1] != row['group'] or path not in groups:
                raise ValueError('Relocation target must equal actual member group')
            if (key, identity) in seen: raise ValueError('Duplicate relocation member')
            seen.add((key, identity))
            node = beautify.node_map(wf)[guid]
            target = destination(plan, *key, path)
            moved[(*key, node)] = wf
            if kind == 'catalog':
                found = [binding for binding in bindings if binding['module'] == row['module'] and binding['scope'] == row['scope']
                         and binding['item'].get('Guid') == row['declaration']]
                if len(found) != 1 or found[0]['node'] is not node: raise ValueError('Catalog declaration/base owner binding is not unique')
                binding = found[0]; item = binding['item']; declaration = binding['declaration']
                auto_filter='callers' not in row and autogenerated_filter(modules,binding)
                family = family_records.get((*key, guid)) if 'callers' in row else None
                if 'callers' in row:
                    if family is None or family['node'] is not node or family['item'] is not item:
                        raise ValueError('Fresh catalog family proof required')
                    if any(module == row['module'] and (scope == identity or scope.startswith(identity + '/')) for module, scope in edited):
                        raise ValueError('Cannot restructure a relocated family interior in the same stage')
                    proof['catalogs'].append({**row, 'guid': guid, 'to': target, 'index': item.getparent().index(item), 'alias': binding['alias']})
                    exemptions[row['module']][identity].add('direct owner vendor base retained')
                    for member in (node, *family['caller_nodes']):
                        moved[row['module'], row['scope'], member] = wf
                        if member.get('GlobalNodeID') and (member, 'GlobalNodeID') in family_fields:
                            exemptions[row['module']][beautify.scoped(row['scope'], member.get('Guid'))].add('global identity visibility is scope-sensitive')
                    if node.find('Component/Engine/ModelUnit/WorkFlow') is not None:
                        proof['hierarchy'].append({'module': row['module'], 'scope': row['scope'], 'id': identity,
                            'group': row['group'], 'from': identity, 'to': beautify.scoped(target, guid), 'catalog_family': True})
                        exemptions[row['module']][identity].add('existing hierarchy retained')
                        contributors = family_descendant_contributors(modules, family, pins, catalog_families)
                        if contributors and all(cause['proved_intrinsic'] for cause in contributors):
                            exemptions[row['module']][identity].add('contains pinned dependency')
                        proof.setdefault('catalog_family_pin_contributors', []).append({'module': row['module'], 'id': identity, 'contributors': contributors})
                elif not auto_filter and (item.get('Visibility') != 'mvInternal' or not binding['alias'] or len(aliases[binding['alias']]) != 1
                    or node.find('Component/Engine') is None or node.find('Component/Engine').get(beautify.XSI_TYPE) != 'TBGCalcData'
                    or node.find('.//ModelUnit') is not None or node.find('Component').get('ReferencedVendorGuid')
                    or any(key in declaration.attrib for key in ('BaseModuleGuid', 'BaseModuleID', 'BaseGlobalNodeID'))):
                    raise ValueError('Catalog relocation requires unique mvInternal leaf TBGCalcData declaration/base')
                if len([binding for binding in bindings if binding['module'] == row['module'] and binding['node'] is node]) != 1:
                    raise ValueError('All declarations of a base must move together; shared/duplicate base unsupported')
                if 'callers' not in row:
                    proof['catalogs'].append({**row, 'guid': guid, 'to': target, 'index': item.getparent().index(item), 'alias': binding['alias']})
                    if auto_filter:proof['catalogs'][-1]['form']='autogenerated_filter'
                if row.get('materialize_root_identity'):
                    if row['scope'] or 'GlobalNodeID' in node.attrib or node.getparent().tag != 'Nodes':
                        raise ValueError('Identity materialization requires an ordinary source ROOT base without GlobalNodeID')
                    candidates = [candidate for root in modules.values() for unit, owner in dependencies.unit_scopes(root)
                                  for candidate in beautify.node_map(unit.find('WorkFlow')).values()
                                  if (candidate.get('GlobalNodeID') or (candidate.get('Guid') if not owner and candidate.getparent().tag == 'Nodes' else None)) == guid]
                    candidates.extend(candidate for root in modules.values() for candidate in root.findall('Connections/Nodes/Item')
                                      if (candidate.get('GlobalNodeID') or candidate.get('Guid')) == guid)
                    if len(candidates) != 1 or candidates[0] is not node:
                        raise ValueError('Source implicit ROOT identity is ambiguous')
                    proof['identity_promotions'].append({'module': row['module'], 'scope': '', 'base': guid,
                        'declaration': row['declaration'], 'owner': target, 'from': None, 'to': guid})
                if 'callers' not in row: exemptions[row['module']][identity].update({'direct owner vendor base retained', 'global identity visibility is scope-sensitive',
                    'scope-sensitive identity/control or existing hierarchy', 'catalog/model-view identity target'})
            else:
                model = node.find('Component/Engine/ModelUnit')
                import quality
                _,_,resolution=quality.resolve(source,modules,delivery_context=_delivery_context)
                derived=[binding for binding in resolution['external_vendor_service_bindings'] if binding['module']==row['module'] and binding['scope']==row['scope'] and binding['target']==guid and binding['kind']=='derived_model']
                reason = ('missing_model' if model is None else 'missing_workflow' if model.find('WorkFlow') is None
                          else 'unsupported_engine' if node.find('Component/Engine').get(beautify.XSI_TYPE) != 'TBGModelGenericComponentEngine' and len(derived)!=1
                          else 'used_vendor_base' if any(binding['node'] is node for binding in bindings) else None)
                if reason:
                    raise ValueError('Hierarchy relocation requires an unused whole generic model; used base model is retained; '
                                     + 'module=' + row['module'] + ' scope=' + (row['scope'] or 'ROOT') + ' id=' + identity + ' reason=' + reason)
                if any(module == row['module'] and (scope == identity or scope.startswith(identity + '/')) for module, scope in edited):
                    raise ValueError('Cannot restructure a relocated model interior in the same stage')
                for unit, scope in dependencies.unit_scopes(modules[row['module']]):
                    if unit is not model and model not in unit.iterancestors(): continue
                    for item in unit.findall('Vendors/Item'):
                        declaration = item.find('Vendor')
                        alias = declaration.get('DerivedComponentVendorGuid') if declaration is not None else None
                        if item.get('Visibility') != 'mvInternal' or not alias or len(aliases[alias]) != 1:
                            raise ValueError('Whole model contains private/undefined/ambiguous catalog alias')
                proof['hierarchy'].append({**row, 'from': identity, 'to': beautify.scoped(target, guid)})
                if derived:proof['hierarchy'][-1]['derived_binding']={key:value for key,value in derived[0].items() if key not in ('index','scope')}
                if derived:exemptions[row['module']][identity].add('reference, derived component or control boundary')
                exemptions[row['module']][identity].update({'existing hierarchy retained', 'scope-sensitive identity/control or existing hierarchy',
                    'contains pinned dependency', 'global identity visibility is scope-sensitive'})
            for depth in range(1, len(path) + 1):
                if kind!='catalog' or not auto_filter:proof['internal_scopes'].append([row['module'], destination(plan, *key, path[:depth])])
    # An explicit global declaration alone does not imply an external consumer.
    # Index declarations by object, including implicit ROOT and Connection
    # identities; reference Engine attributes remain observations for the scan.
    globals_index = defaultdict(set)
    for root in modules.values():
        for node in root.iter():
            parent = node.getparent()
            if parent is not None and parent.tag in ('Nodes', 'ServiceNodes') and node.get('GlobalNodeID'):
                globals_index[node.get('GlobalNodeID').casefold()].add(node)
        for node in root.findall('WorkFlow/Nodes/Item'):
            if not node.get('GlobalNodeID') and node.get('Guid'):
                globals_index[node.get('Guid').casefold()].add(node)
        for node in root.findall('Connections/Nodes/Item'):
            if node.get('Guid'): globals_index[node.get('Guid').casefold()].add(node)
    for (module, scope), (wf, paths, _) in edited.items():
        for guid, node in beautify.node_map(wf).items():
            if not paths[guid] or not node.get('GlobalNodeID') or (module, scope, node) in moved: continue
            engine = node.find('Component/Engine')
            component = node.find('Component')
            engine_type = engine.get(beautify.XSI_TYPE, '') if engine is not None else ''
            # Keep the protection when any property besides GlobalNodeID contributes
            # to it. Independent guards also remain in force.
            if (guid in beautify.SERVICE_IDS or node.getparent().tag != 'Nodes' or node.get('__baseGuid')
                or node.get('Visibility') not in (None, 'mvPrivate')
                or node.get('AccessModifier') not in (None, 'amPrivate', 'private') or node.get('PublishedName')
                or node.find('.//ModelUnit') is not None
                or (component is not None and component.get('ReferencedVendorGuid'))
                or any(marker in engine_type.lower() for marker in ('reference', 'loop', 'execute', 'derived', 'control'))
                or any(binding['node'] is node for binding in bindings)): continue
            if globals_index[node.get('GlobalNodeID').casefold()] != {node}:
                raise ValueError('Explicit global identity is ambiguous: ' + beautify.scoped(scope, guid))
            moved[module, scope, node] = wf
            exemptions[module][beautify.scoped(scope, guid)].update({
                'global identity visibility is scope-sensitive', 'scope-sensitive identity/control or existing hierarchy'})
    # Every observer goes with its direct workflow producers. No proxy/view-ID
    # rewriting or producer splitting is inferred from a viewer's name.
    for (module, scope), (wf, paths, groups) in edited.items():
        inputs = modelview_inputs(wf)
        if not inputs: continue
        nodes = beautify.node_map(wf)
        for viewer, incoming in inputs:
            producers = list(dict.fromkeys(edge[0] for _, edge in incoming))
            for link, _ in incoming:
                allowed_view_endpoints.update((link.find('SourcePort'), link.find('TargetPort')))
            owners = {destination(plan, module, scope, paths[guid]) for guid in producers}
            if len(owners) > 1: raise ValueError('ModelViews producers would have different owners')
            if incoming and owners != {scope}:
                target = next(iter(owners))
                proof['views'].append({'module': module, 'scope': scope, 'id': viewer.get('Guid'), 'to': target,
                    'index': viewer.getparent().index(viewer), 'links': [{'id': link.get('Guid'), 'index': link.getparent().index(link)} for link, _ in incoming]})
                moved[module, scope, viewer] = wf
                for guid in producers:
                    moved[module, scope, nodes[guid]] = wf
                    exemptions[module][beautify.scoped(scope, guid)].add('catalog/model-view identity target')
    proof['vendor_service_bindings'], allowed_service_sources = service_bindings(modules, [row for row in proof['catalogs'] if 'callers' not in row])
    # Only canonical narrow carrier references have an independently proved
    # scope-independent target. The source feeding every carrier input must
    # move into that SAME selected group; no ordinary source reference is legal.
    import carrier_projection as carrier
    import boundary_split
    allowed_native = defaultdict(set)
    native_records = []
    for record in carrier.native_reference_proofs(modules):
        module, scope, producer = record['producer_module'], record['producer_scope'], record['producer']
        if (module, scope, producer) not in moved or (module, scope) not in edited: continue
        flow, paths, _ = edited[module, scope]; path = paths.get(producer.get('Guid'))
        if not path: continue
        incoming = [link for link in flow.findall('Links/Item') if beautify.endpoints(link)
                    and beautify.endpoints(link)[2] == producer.get('Guid')]
        nodes = beautify.node_map(flow)
        scoped_inputs = bool(record['feeds']) and all(feed['basis']['kind']=='scoped_input' for feed in record['feeds'])
        if not incoming or not scoped_inputs and any(beautify.endpoints(link)[0] not in nodes
            or paths.get(beautify.endpoints(link)[0]) != path for link in incoming): continue
        target = destination(plan, module, scope, path)
        reference_id = beautify.scoped(record['scope'], record['target'])
        ref_paths = edited.get((record['module'], record['scope']))
        reference_target = (beautify.scoped(destination(plan, record['module'], record['scope'], ref_paths[1][record['target']]), record['target'])
                            if ref_paths and ref_paths[1].get(record['target']) else remap(reference_id, record['module'], proof))
        native_records.append({'module': record['module'], 'reference': reference_id, 'to': reference_target,
            'producer_module': module, 'producer': beautify.scoped(scope, producer.get('Guid')),
            'producer_to': beautify.scoped(target, producer.get('Guid')),
            'feeds': sorted(beautify.scoped(target, beautify.endpoints(link)[0]) for link in incoming),
            **({'scoped_input_feeds':[{'input':feed['port'],'carrier_input':beautify.endpoints(feed['link'])[3],
                  'columns':[dict(c.attrib) for c in beautify.find_guid(producer,'Component/InputSockets',beautify.endpoints(feed['link'])[3]).findall('Socket/DataSource/ColumnDefs/Item')]} for feed in record['feeds']],
                'input_owner_to':remap(scope,module,proof)} if scoped_inputs else {}),
            'global': record['producer_identity'], 'binding': record['binding'].get('Guid'),
            'reference_sha256': hashlib.sha256(repr(boundary_split.normalized(record['engine'].getparent().getparent())).encode('utf8')).hexdigest(),
            'binding_sha256': hashlib.sha256(repr(beautify.normalized(record['binding'])).encode('utf8')).hexdigest(),
            'deliveries': sorted((link.get('Guid'), hashlib.sha256(repr(beautify.normalized(link)).encode('utf8')).hexdigest()) for link in record['outgoing'])})
        allowed_native[producer].update({(record['engine'], 'GlobalNodeID'), (record['binding'].find('SourcePort'), 'NodeGuid')})
        exemptions[module][beautify.scoped(scope, producer.get('Guid'))].add('public or published identity')
    if native_records: proof['native_carrier_references'] = native_records
    for promotion in proof['identity_promotions']:
        promotion['links'] = [{'module': row['module'], 'scope': row['scope'], 'id': row['link']} for row in proof['vendor_service_bindings']
                              if row['source_module'] == promotion['module'] and row['base'] == promotion['base']]
    # Reject opaque observations outside the explicitly transported units/items,
    # known local routes and globally unique vendor-instance aliases.
    _, data, _ = beautify.load(source)
    report_views,report_document,report_allowed=report_proof(data,modules,proof)
    if report_views:proof['report_views']=report_views
    definitions = {node for root in modules.values() for unit, _ in dependencies.unit_scopes(root)
                   for node in [*beautify.node_map(unit.find('WorkFlow')).values(), *unit.findall('Vendors/Item'),
                                *unit.findall('ModelViews/Nodes/Item')]}
    retained_catalog_index = None
    declared_aliases = defaultdict(list)
    for (module, scope, node), wf in moved.items():
        guid = node.get('Guid')
        identifiers = {guid, node.get('GlobalNodeID')} - {None}
        pattern = re.compile(r'(?<![\w-])(?:' + '|'.join(re.escape(identifier) for identifier in identifiers) + r')(?![\w-])', re.IGNORECASE)
        carried = [node]
        carried.extend(binding['item'] for binding in bindings if binding['module'] == module and binding['scope'] == scope and binding['node'] is node)
        for root in modules.values():
            for element in root.iter():
                if not isinstance(element.tag, str): continue
                if not pattern.search(' '.join([*element.attrib.values(), element.text or '', element.tail or ''])): continue
                if any(element is owner or owner in element.iterancestors() for owner in carried): continue
                for key, value in element.attrib.items():
                    if key == 'Guid' and element in definitions: continue
                    if not pattern.search(value): continue
                    if (element, key) in allowed_native[node] or (element, key) in family_fields: continue
                    if key == 'NodeGuid' and (element in allowed_service_sources or element in allowed_view_endpoints): continue
                    if element.tag in ('SourcePort', 'TargetPort') and key == 'NodeGuid':
                        link = element.getparent()
                        views = link.getparent().getparent() if link.tag == 'Item' and link.getparent().tag == 'Links' else None
                        if views is not None and views.tag == 'ModelViews' and views.getparent().tag in ('Unit', 'ModelUnit'):
                            # ModelViews is a sibling of its own WorkFlow, not a
                            # child of the enclosing model's ancestor WorkFlow.
                            owner = views.getparent(); edge = beautify.endpoints(link)
                            producers = [candidate for candidate in owner.findall('WorkFlow/Nodes/Item') + owner.findall('WorkFlow/ServiceNodes/Item')
                                         if edge and candidate.get('Guid') == edge[0]]
                            viewers = [candidate for candidate in views.findall('Nodes/Item') if edge and candidate.get('Guid') == edge[2]]
                            if (len(producers) != 1 or len(viewers) != 1
                                or len([port for port in producers[0].findall('OutputPorts/Item') if port.get('Guid') == edge[1]]) != 1
                                or len([port for port in viewers[0].findall('InputPorts/Item') if port.get('Guid') == edge[3]]) != 1):
                                raise ValueError('Local ModelViews producer/viewer/port is missing or ambiguous')
                            local_target = producers[0] if element.tag == 'SourcePort' else viewers[0]
                            if local_target is not node: continue
                        local_wf = next((owner for owner in element.iterancestors() if owner.tag == 'WorkFlow'), None)
                        local_target = beautify.node_map(local_wf).get(value) if local_wf is not None else None
                        if local_target is not None and local_target is not node: continue
                    if (element.tag in ('SourcePort', 'TargetPort') and key == 'NodeGuid'
                        and element.getparent().tag == 'Item' and element.getparent().getparent().tag in ('Links', 'ServiceLinks')
                        and element.getparent().getparent().getparent() is wf
                        and beautify.node_map(wf).get(value) is node): continue
                    if (element.tag == 'Vendor' and key == 'BaseNodeGuid'
                            and value == guid and value.casefold() != node.get('GlobalNodeID', '').casefold()):
                        import catalog_families as catalog_api
                        try:
                            if retained_catalog_index is None:
                                index = catalog_api.Index(modules)
                                declared_aliases.clear()
                                for document in catalog_api.documents(data, modules):
                                    for declaration in document.iter():
                                        if alias := declaration.get('DerivedComponentVendorGuid'):
                                            declared_aliases[alias.casefold()].append(declaration)
                                retained_catalog_index = index
                            alias = element.get('DerivedComponentVendorGuid', '').casefold()
                            if (declared_aliases[alias] == [element]
                                    and retained_catalog_reference(retained_catalog_index, element, wf, edited, proof)):
                                continue
                        except ValueError:
                            pass
                    raise ValueError('Opaque/external identity observation prevents relocation: ' + root.getroottree().getpath(element))
                if pattern.search(element.text or '') or pattern.search(element.tail or ''):
                    raise ValueError('Opaque identity text prevents relocation')
        for name, content in data.items():
            observed=content
            if name=='Reports.xml' and report_document is not None:
                import report_identity
                observed=report_identity.shadow(report_document,report_allowed.get(node,[]))
            if name.lower().endswith('.xml') and not name.endswith('/Unit.xml') and pattern.search(observed.decode('utf-8')):
                raise ValueError('External XML identity observation prevents relocation: ' + name)
    for module, entries in exemptions.items():
        for identity, reasons in entries.items():
            pins[module][identity].difference_update(reasons)
    proof['internal_scopes'] = sorted({tuple(row) for row in proof['internal_scopes']})
    return proof


def apply(modules, proof):
    for row in proof['identity_promotions']:
        base = beautify.node_map(beautify.workflows(modules[row['module']])[row['owner']])[row['base']]
        if 'GlobalNodeID' in base.attrib: raise ValueError('Identity promotion source changed')
        base.set('GlobalNodeID', row['to'])
    for module, scope in proof['internal_scopes']:
        wf = beautify.workflows(modules[module])[scope]
        wf.getparent().getparent().getparent().getparent().set('Visibility', 'mvInternal')
    for row in proof['catalogs']:
        scopes = beautify.workflows(modules[row['module']])
        owner = scopes[remap(row['scope'], row['module'], proof)].getparent()
        item = next(item for item in owner.findall('Vendors/Item') if item.get('Guid') == row['declaration'])
        item.getparent().remove(item)
        beautify.ensure(scopes[remap(row['to'], row['module'], proof)].getparent(), 'Vendors').append(item)
    for row in proof['views']:
        scopes = beautify.workflows(modules[row['module']])
        old = scopes[remap(row['scope'], row['module'], proof)].getparent().find('ModelViews')
        target = beautify.ensure(scopes[remap(row['to'], row['module'], proof)].getparent(), 'ModelViews')
        node = next(node for node in old.findall('Nodes/Item') if node.get('Guid') == row['id'])
        node.getparent().remove(node); beautify.ensure(target, 'Nodes').append(node)
        for link in row['links']:
            item = next(item for item in old.findall('Links/Item') if item.get('Guid') == link['id'])
            item.getparent().remove(item); beautify.ensure(target, 'Links').append(item)


def restore_metadata(root, module, proof):
    """Invert only declared metadata transport; reject extras in new containers."""
    clone = copy.deepcopy(root)
    # ElementTree deepcopy can reverse trailing PIs/comments. Copy actual root
    # siblings explicitly, preserving document order and their exact own tails.
    for direction in ('previous', 'next'):
        original = root; cursor = clone
        while (original := getattr(original, 'get' + direction)()) is not None:
            sibling = copy.deepcopy(original)
            getattr(cursor, 'add' + direction)(sibling)
            sibling.tail = original.tail; cursor = sibling
    clone.tail = root.tail
    modules = {module: clone}
    for row in proof['identity_promotions']:
        if row['module'] != module: continue
        base = require_base(require_workflow(modules, module, row['owner']), row['base'])
        if base.get('GlobalNodeID') != row['to']: raise ValueError('Materialized ROOT identity missing/changed')
        base.attrib.pop('GlobalNodeID')
    containers = set()
    for row in sorted(proof['catalogs'], key=lambda row: row['index']):
        if row['module'] != module: continue
        old = require_metadata(require_workflow(modules, module, remap(row['scope'], module, proof)), 'Vendors')
        new = require_metadata(require_workflow(modules, module, remap(row['to'], module, proof)), 'Vendors')
        items = [item for item in new.findall('Item') if item.get('Guid') == row['declaration']]
        if len(items) != 1: raise ValueError('Relocated catalog declaration missing/duplicated')
        new.remove(items[0]); old.insert(row['index'], items[0]); containers.add(new)
    for row in sorted(proof['views'], key=lambda row: row['index']):
        if row['module'] != module: continue
        old_workflow = require_workflow(modules, module, remap(row['scope'], module, proof))
        new_workflow = require_workflow(modules, module, remap(row['to'], module, proof))
        nodes = require_metadata(old_workflow, 'ModelViews/Nodes')
        new = require_metadata(new_workflow, 'ModelViews')
        new_nodes = require_metadata(new_workflow, 'ModelViews/Nodes')
        items = [item for item in new_nodes.findall('Item') if item.get('Guid') == row['id']]
        if len(items) != 1: raise ValueError('Relocated ModelViews observer missing/duplicated')
        new_nodes.remove(items[0]); nodes.insert(row['index'], items[0])
        containers.add(new)
    # Link indices belong to the source container, not to an individual viewer.
    # Restore every owner's interleaved links in order after its observers.
    for row, link in sorted(((row, link) for row in proof['views'] if row['module'] == module for link in row['links']),
                            key=lambda pair: (pair[0]['scope'], pair[1]['index'])):
        old_workflow = require_workflow(modules, module, remap(row['scope'], module, proof))
        new_workflow = require_workflow(modules, module, remap(row['to'], module, proof))
        links = require_metadata(old_workflow, 'ModelViews/Links')
        new_links = require_metadata(new_workflow, 'ModelViews/Links')
        items = [item for item in new_links.findall('Item') if item.get('Guid') == link['id']]
        if len(items) != 1: raise ValueError('Relocated ModelViews link missing/duplicated')
        new_links.remove(items[0]); links.insert(link['index'], items[0])
    for container in containers:
        if (container.attrib or container.text is not None or container.tail is not None
            or any(child.tag not in ('Nodes', 'Links') or child.attrib or child.text is not None or child.tail is not None or len(child)
                   for child in container)):
            raise ValueError('Unexpected payload in generated relocation metadata container')
        if container.tag == 'Vendors': container.getparent().remove(container)
    return clone


def verify(before, after, proof, *, output=None, source=None, plan=None, before_data=None, after_data=None, _delivery_context=None):
    for row in proof['catalogs']:
        if row.get('form')!='autogenerated_filter':continue
        owner=remap(row['to'],row['module'],proof)
        bindings=[b for b in dependencies.vendor_bases(after) if b['module']==row['module'] and b['scope']==owner
                  and b['item'].get('Guid')==row['declaration'] and b['base']==row['guid']]
        if len(bindings)!=1 or not autogenerated_filter(after,bindings[0]):
            raise ValueError('AUTOGENERATED_FILTER_ACTUAL_OWNER_CHANGED')
    fresh_reports=report_proof(before_data,before,proof)[0] if before_data is not None else []
    if fresh_reports or proof.get('report_views'):verify_reports(before,after,proof,before_data,after_data)
    if proof.get('native_carrier_references'):
        import carrier_projection as carrier
        import boundary_split
        # Rerun the native proof against ACTUAL relocated XML, rather than
        # accepting a recorded exemption or trusting the original carrier copy.
        native = carrier.native_reference_proofs(after)
        for expected in proof['native_carrier_references']:
            records = [row for row in native if row['module'] == expected['module']
                       and beautify.scoped(row['scope'], row['target']) == expected['to']
                       and row['producer_module'] == expected['producer_module']
                       and beautify.scoped(row['producer_scope'], row['producer'].get('Guid')) == expected['producer_to']]
            if len(records) != 1: raise ValueError('Relocated native carrier/reference proof missing or ambiguous')
            row = records[0]; flow = require_workflow(after, row['producer_module'], row['producer_scope'])
            feeds = sorted(beautify.scoped(row['producer_scope'], beautify.endpoints(link)[0]) for link in flow.findall('Links/Item')
                           if beautify.endpoints(link) and beautify.endpoints(link)[2] == row['producer'].get('Guid'))
            deliveries = sorted((link.get('Guid'), hashlib.sha256(repr(beautify.normalized(link)).encode('utf8')).hexdigest()) for link in row['outgoing'])
            if expected.get('scoped_input_feeds'):
                import scope_input_projection as projection
                for feed in expected['scoped_input_feeds']:
                    links=[l for l in flow.findall('Links/Item') if (edge:=beautify.endpoints(l)) and edge[2:] == (row['producer'].get('Guid'),feed['carrier_input'])]
                    if len(links)!=1: raise ValueError('Relocated scope input feed cardinality changed')
                    edge=beautify.endpoints(links[0]); columns=[beautify.etree.Element('Item',**c) for c in feed['columns']]
                    projection.trace_input_origin(after,row['producer_module'],row['producer_scope'],edge[0],edge[1],
                        (row['producer_module'],expected['input_owner_to'],feed['input']),columns)
                feeds=expected['feeds']
            if (row['producer_identity'] != expected['global'] or feeds != expected['feeds']
                or row['binding'].get('Guid') != expected['binding']
                or hashlib.sha256(repr(boundary_split.normalized(row['engine'].getparent().getparent())).encode('utf8')).hexdigest() != expected['reference_sha256']
                or hashlib.sha256(repr(beautify.normalized(row['binding'])).encode('utf8')).hexdigest() != expected['binding_sha256']
                or deliveries != expected['deliveries']):
                raise ValueError('Relocated native carrier/reference payload or feed changed')
    for row in proof['identity_promotions']:
        original_base = require_base(require_workflow(before, row['module'], ''), row['base'])
        base = require_base(require_workflow(after, row['module'], row['owner']), row['base'])
        if ('GlobalNodeID' in original_base.attrib or base.get('GlobalNodeID') != row['to']
            or row['to'] != original_base.get('Guid')):
            raise ValueError('Materialized ROOT identity missing/changed')
        matches = [node for root in after.values() for unit, owner in dependencies.unit_scopes(root)
                   for node in beautify.node_map(unit.find('WorkFlow')).values()
                   if (node.get('GlobalNodeID') or (node.get('Guid') if not owner and node.getparent().tag == 'Nodes' else None)) == row['to']]
        matches.extend(node for root in after.values() for node in root.findall('Connections/Nodes/Item')
                       if (node.get('GlobalNodeID') or node.get('Guid')) == row['to'])
        if len(matches) != 1 or matches[0] is not base: raise ValueError('Materialized ROOT identity is ambiguous')
    for module, scope in proof['internal_scopes']:
        wf = require_workflow(after, module, remap(scope, module, proof))
        if wf.getparent().getparent().getparent().getparent().get('Visibility') != 'mvInternal':
            raise ValueError('Relocation ancestor internal access missing')
    actual, _ = service_bindings(after, [row for row in proof['catalogs'] if 'callers' not in row], relocated=True)
    for row in actual:
        row['scope'] = remap(row['scope'], row['module'], proof, inverse=True)
    if sorted(actual, key=lambda row: (row['module'], row['scope'], row['link'])) != sorted(proof['vendor_service_bindings'], key=lambda row: (row['module'], row['scope'], row['link'])):
        raise ValueError('Global vendor-base service binding/link/consumer changed')
    derived=[row for row in proof['hierarchy'] if 'derived_binding' in row]
    if derived:
        import quality
        if output is None:raise ValueError('Whole inherited owner verification requires current dependency source')
        _,_,resolution=quality.resolve(output,after,delivery_context=_delivery_context)
        for row in derived:
            scope,_,guid=row['to'].rpartition('/')
            matches=[binding for binding in resolution['external_vendor_service_bindings'] if binding['module']==row['module'] and binding['scope']==scope and binding['target']==guid and binding['kind']=='derived_model']
            if len(matches)!=1:raise ValueError('Whole inherited owner binding missing after relocation')
            actual={key:value for key,value in matches[0].items() if key not in ('index','scope')}
            if actual!=row['derived_binding']:raise ValueError('Whole inherited owner base/payload binding changed')
    families = [row for row in proof['catalogs'] if 'callers' in row]
    if families:
        if source is None or plan is None: raise ValueError('Fresh source/plan required for catalog family verification')
        import catalog_families
        import closed_context
        import reference_specialization
        actual = {module: closed_context.clone_document(root) for module, root in after.items()}
        locations = {}
        for row in families:
            owner = remap(row['to'], row['module'], proof)
            locations[row['module'], row['scope'], row['guid']] = owner
            old_flow = require_workflow(before, row['module'], row['scope'])
            new_flow = require_workflow(actual, row['module'], owner)
            for identity in (row['base'], *row['callers']):
                guid = identity.rpartition('/')[2]
                reference_specialization.restore_position(require_base(old_flow, guid), require_base(new_flow, guid))
        scope_locations = {(row['module'], row['from']): row['to'] for row in proof['hierarchy']}
        catalog_families.revalidate(source, plan, actual, locations, scope_locations=scope_locations)
    restored = {module: restore_metadata(root, module, proof) for module, root in after.items()}
    for row in proof['hierarchy']:
        old = require_workflow(before, row['module'], row['from']).getparent()
        new = require_workflow(after, row['module'], row['to'])
        if beautify.normalized(old) != beautify.normalized(new.getparent()):
            raise ValueError('Relocated whole model interior changed')
    return restored


def workflows(root, module, proof):
    return {remap(scope, module, proof, inverse=True): wf for scope, wf in beautify.workflows(root).items()}
