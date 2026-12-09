"""Bounded root-Connection reference moves supported by user-native evidence.

No connection relocation, Engine ID rewriting or general cross-scope service rule.
"""
from collections import defaultdict
import copy

import beautify
from boundary import XSI_TYPE

OWNER_REASONS = {'reference, derived component or control boundary',
                 'embedded identity dependency','embedded scoped identity dependency'}
LINK_REASONS = {'service, connection or unknown dependency','service or uncertain baseline link'}


def classify(modules, effective, *, _api_callback=None):
    records = []
    unsupported = []
    for module,root in modules.items():
        connections = root.findall('Connections/Nodes/Item')
        for scope,wf in beautify.workflows(root).items():
            nodes = beautify.node_map(wf)
            for guid,node in nodes.items():
                component = node.find('Component')
                engine = node.find('Component/Engine')
                if component is None or component.get(XSI_TYPE) != 'TBGReferenceNodeComponent':
                    continue
                identity = beautify.scoped(scope,guid)
                failure = None
                if (engine is None or engine.get(XSI_TYPE) != 'TBGReferenceNodeComponentEngine' or
                    set(engine.attrib) != {XSI_TYPE,'GlobalNodeID'} or len(engine) or
                    (engine.text or '').strip() or set(component.attrib) != {XSI_TYPE} or
                    any(child.tag not in ('InputSockets','OutputSockets','Engine','SocketTypes') for child in component)):
                    failure = 'unsupported/opaque reference declaration'
                identifier = engine.get('GlobalNodeID') if engine is not None else None
                targets = [connection for connection in connections
                           if (connection.get('GlobalNodeID') or connection.get('Guid')) == identifier]
                if len(targets) != 1 or not targets[0].get('Guid'):
                    failure = 'reference does not resolve to one unchanged same-Unit ROOT Connection'
                if failure:
                    unsupported.append({'module':module,'owner':identity,'reason':failure});continue
                connection = targets[0]
                conn_guid = connection.get('Guid')
                if len([item for item in connections if item.get('Guid') == conn_guid]) != 1:
                    unsupported.append({'module':module,'owner':identity,'reason':'duplicate ROOT Connection identity'});continue
                conn_component = connection.find('Component')
                conn_engine = connection.find('Component/Engine')
                output_ports = [port for port in connection.findall('OutputPorts/Item') if port.get('Name') == 'Connection']
                expected_ports = {port.get('Guid') for port in output_ports}
                if (conn_component is None or conn_component.get(XSI_TYPE) != 'TBGModelConnectionComponent' or
                    conn_engine is None or conn_engine.get(XSI_TYPE) != 'TBGModelConnectionComponentEngine' or
                    conn_engine.find('Connection') is None or not expected_ports or
                    {port.get('Guid') for port in node.findall('OutputPorts/Item')} != expected_ports or
                    any(port.get('Name') != 'Connection' for port in node.findall('OutputPorts/Item'))):
                    unsupported.append({'module':module,'owner':identity,'reason':'unproved Connection output declaration'});continue
                # The Engine.GlobalNodeID is the ONLY embedded identity exception.
                extra_identity = any(key.rsplit('}',1)[-1].lower() in ('nodeguid','basenodeguid','globalnodeid','viewglobalnodeid') and
                                     not (element is engine and key == 'GlobalNodeID') and
                                     not (element is node and key == 'GlobalNodeID')
                                     for element in node.iter() for key in element.attrib)
                if extra_identity:
                    unsupported.append({'module':module,'owner':identity,'reason':'additional embedded identity dependency'});continue
                source_ports = [port.get('Guid') for port in connection.findall('ServiceOutputPorts/Item') if port.get('Name') == 'ComponentOutputPort']
                target_ports = [port.get('Guid') for port in node.findall('ServiceInputPorts/Item') if port.get('Name') == 'NodeReference']
                if len(source_ports) != 1 or len(target_ports) != 1:
                    unsupported.append({'module':module,'owner':identity,'reason':'ambiguous component/reference service ports'});continue
                component_edge = (conn_guid,source_ports[0],guid,target_ports[0])
                matches = [link for link in wf.findall('ServiceLinks/Item') if beautify.endpoints(link) == component_edge]
                if len(matches) != 1 or not matches[0].get('Guid'):
                    unsupported.append({'module':module,'owner':identity,'reason':'missing/ambiguous exact component dependency link'});continue
                if _api_callback is not None:
                    _api_callback({'module':module,'scope':scope,'owner':identity,'reference':guid,
                                   'connection':conn_guid,'engine_global_id':identifier,'component_link':matches[0].get('Guid')})
                links = []
                consumers = set()
                invalid = False
                for link in wf.findall('Links/Item'):
                    edge = beautify.endpoints(link)
                    if edge is None or edge[0] != guid or edge[1] not in expected_ports:
                        continue
                    target = effective.get((module,scope,edge[2]))
                    info = beautify.port_info(target,edge[3],'Input') if target is not None else None
                    if info is None or info['kind'] != 'connection':
                        invalid = True;break
                    consumers.add(edge[2]);links.append(link.get('Guid'))
                if invalid or not links:
                    unsupported.append({'module':module,'owner':identity,'reason':'unknown/missing Connection consumer'});continue
                records.append({'module':module,'scope':scope,'owner':identity,'reference':guid,
                                'connection':conn_guid,'engine_global_id':identifier,
                                'visibility':connection.get('Visibility'),'component_link':matches[0].get('Guid'),
                                'component_edge':component_edge,'connection_links':links,
                                'consumer_guids':sorted(consumers),'consumers':[beautify.scoped(scope,item) for item in sorted(consumers)]})
    return records,unsupported


def exceptions(record, modules, effective, records):
    """Remove a collapsed pin reason only if ALL its possible causes are proved."""
    module,scope = record['module'],record['scope']
    wf = beautify.workflows(modules[module])[scope]
    nodes = beautify.node_map(wf)
    allowed_components = {row['component_link'] for row in records if row['module'] == module and row['scope'] == scope}
    allowed_connections = {guid for row in records if row['module'] == module and row['scope'] == scope for guid in row['connection_links']}
    result = defaultdict(set)
    owner = nodes[record['reference']]
    result[record['owner']].update(OWNER_REASONS)
    if (not owner.get('GlobalNodeID') and not owner.get('__baseGuid') and owner.get('Visibility') in (None,'mvPrivate') and
        owner.find('Component/Engine/ModelUnit/WorkFlow') is None and owner.getparent().tag == 'Nodes'):
        result[record['owner']].add('scope-sensitive identity/control or existing hierarchy')
    for guid in [record['reference'],*record['consumer_guids']]:
        good = True
        for tag in beautify.LINK_CONTAINERS:
            for link in wf.findall(tag+'/Item'):
                edge = beautify.endpoints(link)
                if edge is None:
                    good = False;continue
                if guid not in (edge[0],edge[2]):continue
                if tag == 'ServiceLinks':
                    if link.get('Guid') not in allowed_components:good = False
                    continue
                if link.get('Guid') in allowed_connections:continue
                source = effective.get((module,scope,edge[0]));target = effective.get((module,scope,edge[2]))
                source_info = beautify.port_info(source,edge[1],'Output') if source is not None else None
                target_info = beautify.port_info(target,edge[3],'Input') if target is not None else None
                if source_info is None or target_info is None or source_info['kind'] not in ('T','V','Tree') or target_info['kind'] not in ('T','V','Tree'):
                    good = False
        if good:result[beautify.scoped(scope,guid)].update(LINK_REASONS)
    return result


def prove(plan, modules, edits, effective, pins, *, source_restructures=()):
    source_bindings = []
    if source_restructures:
        import dependencies
        source_bindings = dependencies.vendor_bases(modules)
    records,unsupported = classify(modules,effective)
    rows = plan.get('dependency_access_adjustments',[])
    if not isinstance(rows,list):raise ValueError('dependency_access_adjustments must be a list')
    adjustments = {}
    for row in rows:
        beautify.exact_keys(row,['module','connection','from','to','reference_owners'],['module','connection','from','to','reference_owners'])
        if not isinstance(row['module'],str) or row['module'] not in modules or not isinstance(row['connection'],str):
            raise ValueError('Unknown adjustment module/Connection')
        identity = (row['module'],row['connection'])
        if identity in adjustments:raise ValueError('Duplicate Connection adjustment')
        owners = row['reference_owners']
        if not isinstance(owners,list) or not owners or any(not isinstance(owner,str) for owner in owners) or len(owners) != len(set(owners)):
            raise ValueError('Invalid/duplicate reference_owners')
        connections = [connection for connection in modules[row['module']].findall('Connections/Nodes/Item') if connection.get('Guid') == row['connection']]
        if len(connections) != 1 or row['from'] not in (None,'mvPrivate') or row['to'] != 'mvProtected' or connections[0].get('Visibility') != row['from']:
            raise ValueError('Unsupported/stale/redundant dependency access transition')
        adjustments[identity] = row
    paths = {(module,scope,guid):path for module,scope,wf,dest,groups,homes in edits for guid,path in dest.items()}
    exemptions = defaultdict(lambda:defaultdict(set))
    moved = []
    required = defaultdict(set)
    for record in records:
        module,scope,guid = record['module'],record['scope'],record['reference']
        destination = paths.get((module,scope,guid),())
        if not destination:continue
        if any(paths.get((module,scope,consumer),()) != destination for consumer in record['consumer_guids']):
            raise ValueError('Every Connection consumer must share the reference final group')
        visibility = record['visibility']
        if visibility in (None,'mvPrivate'):
            required[(module,record['connection'])].add(record['owner'])
        elif visibility not in ('mvProtected','mvPublic'):
            raise ValueError('Unsupported ROOT Connection visibility')
        allowed = exceptions(record,modules,effective,records)
        for identity,reasons in allowed.items():exemptions[module][identity].update(reasons)
        moved.append({**record,'destination':destination})
    if set(adjustments) != set(required):raise ValueError('Missing or unused dependency access adjustment')
    for identity,owners in required.items():
        if set(adjustments[identity]['reference_owners']) != owners:
            raise ValueError('Adjustment must enumerate exactly the moved reference owners')
    # A Connection link must NEVER be split, including a shared consumer of an
    # owner that remains in its original workflow.
    for record in records:
        owner_path = paths.get((record['module'],record['scope'],record['reference']),())
        for consumer in record['consumer_guids']:
            if paths.get((record['module'],record['scope'],consumer),()) != owner_path:
                raise ValueError('Connection dependency cannot cross a new boundary')
    for module,scope,wf,dest,groups,homes in edits:
        for guid,path in dest.items():
            identity = beautify.scoped(scope,guid)
            remaining = pins[module].get(identity,set()) - exemptions[module].get(identity,set())
            if path and source_restructures:
                import source_restructures as restructure
                if restructure.descendant_allowance(source_bindings, module, scope, source_restructures):
                    remaining = remaining - {'used vendor base subtree retained'}
            if path and remaining:raise ValueError('Pinned dependency cannot move: '+identity+' ('+', '.join(sorted(remaining))+')')
    return {'moved_references':moved,'access_adjustments':list(adjustments.values()),'unsupported_references':unsupported}


def apply_adjustments(modules, proof):
    for row in proof['access_adjustments']:
        connection = next(item for item in modules[row['module']].findall('Connections/Nodes/Item') if item.get('Guid') == row['connection'])
        connection.set('Visibility',row['to'])


def normalized_root(root, module, proof):
    clone = copy.deepcopy(root)
    for row in proof['access_adjustments']:
        if row['module'] != module:continue
        matches = [item for item in clone.findall('Connections/Nodes/Item') if item.get('Guid') == row['connection']]
        if len(matches) != 1:raise ValueError('Connection identity changed')
        current = matches[0].get('Visibility')
        if current not in (row['from'],row['to']):raise ValueError('Unexpected Connection visibility')
        if row['from'] is None:matches[0].attrib.pop('Visibility',None)
        else:matches[0].set('Visibility',row['from'])
    return clone


def verify_target_access(modules, proof):
    adjustments = {(row['module'],row['connection']):row for row in proof['access_adjustments']}
    for record in proof['moved_references']:
        connections = [item for item in modules[record['module']].findall('Connections/Nodes/Item') if item.get('Guid') == record['connection']]
        if len(connections) != 1:raise ValueError('ROOT Connection identity changed')
        row = adjustments.get((record['module'],record['connection']))
        expected = row['to'] if row else record['visibility']
        if connections[0].get('Visibility') != expected or expected not in ('mvProtected','mvPublic'):
            raise ValueError('Moved reference target access changed/missing')


def service_allowed(path, tag, item, module, scope, expected_paths, modules, proof):
    if tag != 'ServiceLinks':return False
    matches = [record for record in proof['moved_references'] if record['module'] == module and record['scope'] == scope and record['component_link'] == item.get('Guid')]
    if len(matches) != 1:return False
    record = matches[0]
    if path != expected_paths[record['reference']] or beautify.endpoints(item) != tuple(record['component_edge']):
        raise ValueError('Classified component dependency placement/endpoints changed')
    connections = [connection for connection in modules[module].findall('Connections/Nodes/Item') if connection.get('Guid') == record['connection']]
    if len(connections) != 1 or connections[0].get('Visibility') not in ('mvProtected','mvPublic'):
        raise ValueError('Ancestor ROOT Connection not accessible to moved owner')
    return True
