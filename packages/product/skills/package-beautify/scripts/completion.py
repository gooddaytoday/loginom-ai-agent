"""Explicit completion routing; geometry recognition grants no move permission."""
from collections import defaultdict

import beautify
from boundary import GUID_OUTPUT_NODE, GUID_SVC_SYNC_IN, GUID_SVC_SYNC_OUT, VENDOR_OUTPUT_NODE


def standard_port(node, direction):
    guid=GUID_SVC_SYNC_OUT if direction=='Output' else GUID_SVC_SYNC_IN
    name='Synchronization'+direction+'Port'
    ports=node.findall('Service'+direction+'Ports/Item')
    matches=[port for port in ports if port.get('Guid')==guid or port.get('Name')==name]
    return len(matches)==1 and matches[0].get('Guid')==guid and matches[0].get('Name')==name


def geometry_sync(nodes, edge, tag):
    if tag!='Links' or edge is None or edge[1]!=GUID_SVC_SYNC_OUT or edge[3]!=GUID_SVC_SYNC_IN:return False
    source=nodes.get(edge[0]);target=nodes.get(edge[2])
    if source is None or target is None or target.get('Guid')!=GUID_OUTPUT_NODE or target.get('VendorGuid')!=VENDOR_OUTPUT_NODE:return False
    component=target.find('Component')
    return (component is not None and component.get(beautify.XSI_TYPE)=='TBGModelOutputComponent'
            and standard_port(source,'Output') and standard_port(target,'Input'))


def validate(module, scope, nodes, effective, destinations, groups):
    contributors=defaultdict(set)
    for selected,group in groups.items():
        rows=group.get('completion',[])
        if not isinstance(rows,list):raise ValueError('completion must be a list')
        seen=set()
        for row in rows:
            beautify.exact_keys(row,['node','port','basis'],['node','port','basis'])
            if any(not isinstance(row[key],str) or not row[key].strip() for key in ('node','port','basis')):raise ValueError('Completion node/port/basis must be nonempty strings')
            guid=row['node'][len(scope)+1:] if scope and row['node'].startswith(scope+'/') else row['node']
            if beautify.scoped(scope,guid)!=row['node'] or guid not in nodes or nodes[guid].getparent().tag!='Nodes' or destinations[guid][:len(selected)]!=selected:
                raise ValueError('Completion source must belong to the selected generated group')
            node=effective[module,scope,guid]
            if nodes[guid].findall('OutputPorts/Item') or node.findall('OutputPorts/Item'):raise ValueError('Completion requires an outputless original terminal node')
            if row['port']!=GUID_SVC_SYNC_OUT or not standard_port(nodes[guid],'Output'):raise ValueError('Completion requires the unique standard SynchronizationOutputPort')
            if guid in seen:raise ValueError('Duplicate completion endpoint in group')
            seen.add(guid)
            for depth in range(len(destinations[guid]),len(selected)-1,-1):contributors[destinations[guid][:depth]].add(guid)
    for child,values in contributors.items():
        parent=child[:-1]
        parent_values=contributors.get(parent,set())
        if parent and any(guid in parent_values for guid in values):
            transported={guid for guid in parent_values if destinations[guid][:len(child)]==child}
            if transported!=values:raise ValueError('Partial completion projection of aggregate child '+ '/'.join(child))
    return contributors


def routes(plan,module,scope,destinations,groups):
    from quality import group_guid
    rows={}
    for selected,group in groups.items():
        for result in group.get('completion',[]):
            guid=result['node'].rpartition('/')[2]
            for depth in range(len(destinations[guid]),len(selected)-1,-1):
                path=destinations[guid][:depth]
                source=guid if depth==len(destinations[guid]) else group_guid(plan,module,scope,destinations[guid][:depth+1])
                identity=path,source
                link_guid=beautify.new_guid(plan['source_sha256'],module,scope,'v2-completion',*path,source)
                rows[identity]={'path':path,'guid':link_guid,'source':source}
    return [rows[key] for key in sorted(rows)]


def link(row):
    return beautify.link(row['guid'],row['source'],GUID_SVC_SYNC_OUT,GUID_OUTPUT_NODE,GUID_SVC_SYNC_IN)


def aggregate(node):
    """Prove a nonempty, complete completion tree using existing native seams."""
    wf=node.find('Component/Engine/ModelUnit/WorkFlow')
    if wf is None:raise ValueError('COMPLETION_MATERIALIZED_MODEL_REQUIRED')
    if not standard_port(node,'Output'):raise ValueError('COMPLETION_STANDARD_OUTPUT_REQUIRED')
    nodes=beautify.node_map(wf)
    contributors=[]
    output=nodes.get(GUID_OUTPUT_NODE)
    if output is None or not standard_port(output,'Input'):raise ValueError('COMPLETION_OUTPUT_NODE_REQUIRED')
    incoming=[]
    for tag in ('Links','ServiceLinks'):
        for item in wf.findall(tag+'/Item'):
            edge=beautify.endpoints(item)
            if edge and edge[2:]==(GUID_OUTPUT_NODE,GUID_SVC_SYNC_IN):
                if not geometry_sync(nodes,edge,tag):raise ValueError('COMPLETION_UNKNOWN_AGGREGATE_ROUTE')
                incoming.append(edge[0])
    if len(incoming)!=len(set(incoming)):raise ValueError('COMPLETION_DUPLICATE_CONTRIBUTOR')
    required=[]
    for child in wf.findall('Nodes/Item'):
        nested=child.find('Component/Engine/ModelUnit/WorkFlow')
        if nested is not None:
            leaves=[n for f in beautify.workflows(child.find('Component/Engine/ModelUnit')).values() for n in f.findall('Nodes/Item') if n.find('Component/Engine/ModelUnit/WorkFlow') is None and not n.findall('OutputPorts/Item')]
            if not leaves:continue
            required.append(child.get('Guid'))
            contributors.extend(child.get('Guid')+'/'+v for v in aggregate(child))
        elif not child.findall('OutputPorts/Item'):
            if not standard_port(child,'Output'):raise ValueError('COMPLETION_UNKNOWN_CONTRIBUTOR')
            required.append(child.get('Guid'));contributors.append(child.get('Guid'))
    if not required or set(incoming)!=set(required):raise ValueError('COMPLETION_INCOMPLETE_AGGREGATE')
    return sorted(contributors)


def prove_modules(plan,roots,mapping,moves,integrations):
    import boundary
    proofs=[];seen=set()
    for target in plan['modules']:
        rows=target.get('completion',[])
        if not isinstance(rows,list):raise ValueError('COMPLETION_LIST_REQUIRED')
        for row in rows:
            beautify.exact_keys(row,['source_module','node','port','basis'],['source_module','node','port','basis'])
            if any(not isinstance(row[k],str) or not row[k].strip() for k in row):raise ValueError('COMPLETION_BASIS_REQUIRED')
            unit=mapping[target['id']];key=(row['source_module'],row['node'])
            if unit not in integrations or moves.get(key)!=unit or '/' in row['node'] or row['port']!=GUID_SVC_SYNC_OUT:raise ValueError('COMPLETION_MOVED_ROOT_REQUIRED')
            if key in seen:raise ValueError('COMPLETION_DUPLICATE_CONTRIBUTOR')
            seen.add(key)
            child=beautify.find_guid(roots[key[0]].find('WorkFlow'),'Nodes',key[1])
            contributors=aggregate(child)
            proofs.append({**row,'target_module':unit,'contributors':contributors,'link':boundary.new_guid(plan['source_sha256'],'integration-completion',unit,*key)})
    return proofs


def build_modules(proofs,integrations):
    for row in proofs:
        wf=integrations[row['target_module']].find('Component/Engine/ModelUnit/WorkFlow')
        wf.find('Links').append(beautify.link(row['link'],row['node'],GUID_SVC_SYNC_OUT,GUID_OUTPUT_NODE,GUID_SVC_SYNC_IN))


def verify_modules(state,actual):
    import boundary
    for row in state['completion_proofs']:
        scope=boundary.new_guid(state['source_sha256'],'module-integration',row['target_module'])
        wf=beautify.workflows(actual[row['target_module']])[scope]
        child=beautify.find_guid(wf,'Nodes',row['node'])
        if aggregate(child)!=row['contributors']:raise ValueError('COMPLETION_CONTRIBUTORS_CHANGED')
        expected=beautify.link(row['link'],row['node'],GUID_SVC_SYNC_OUT,GUID_OUTPUT_NODE,GUID_SVC_SYNC_IN)
        if beautify.normalized(beautify.find_guid(wf,'Links',row['link']))!=beautify.normalized(expected):raise ValueError('COMPLETION_MODULE_ROUTE_CHANGED')
    return state['completion_proofs']
