"""Run-bound retention of original opaque context, never movement or API authority."""
import copy
import hashlib
from pathlib import Path

import beautify
import interface_api
import package_metrics
import retained_inherited

INNER = retained_inherited.INNER


def require(value, reason):
    if not value:
        raise ValueError('RETAINED_SOURCE_CONTEXT_' + reason)


def inventory(source, quality):
    _, data, roots = beautify.load(source)
    evidence = interface_api.fresh(source, roots, data=data, delivery_context=Path(source).resolve().parent)
    metrics = package_metrics.inventory(roots, api_evidence=evidence)
    return data, roots, metrics, evidence


def inspect(source, quality):
    """Read only own ZIP XML; suggest identities, never permissions or a contract."""
    data, roots, metrics, evidence = inventory(source, quality)
    rows = package_metrics.interface_rows(metrics)
    candidates = [{'module': row['module'], 'id': row['id'],
                   'basis': 'Original unsupported API retained at exact source address.' if not row['effective_ports_verified'] else 'Original wide API retained at exact source address.',
                   'effective_api_verified': row['effective_ports_verified'],
                   'effective_input': row['effective_input'], 'effective_output': row['effective_output']}
                  for row in rows if not row['effective_ports_verified'] or max(row['input'], row['output']) > quality['max_ports']]
    # A parent protects its complete subtree, so do not propose overlapping children.
    contexts = [row for row in candidates if not any(other['module'] == row['module'] and row['id'].startswith(other['id'] + '/') for other in candidates)]
    return {'source_sha256': beautify.file_hash(source), 'contexts': contexts, 'external_packages_inspected': False}


def registration(source, quality, selected_modules=None):
    candidates = inspect(source, quality)
    return {'source_sha256': candidates['source_sha256'], 'contexts': [
        {key: row[key] for key in ('module','id','basis')} for row in candidates['contexts']
        if selected_modules is None or row['module'] in selected_modules]}


def registration_leaf(node, *, documents=(), _common_start_links=(), _export_completion_links=()):
    """Preserve exact UNUSED Connection metadata; no transport/API authority."""
    import endpoint_contracts
    endpoint_contracts.frame(node)
    component=node.find('Component');opaque=[]
    require(not beautify.raw_inherited_context(node) and node.get('IsDerivedVendor')!='true'
            and not retained_inherited.inherited_branch(node) and not component.get('ReferencedVendorGuid'),'REGISTRATION_UNRESOLVED_LEAF')
    for direction in ('Input','Output'):
        ports=node.findall(direction+'Ports/Item');sockets=component.findall(direction+'Sockets/Item')
        ids=[port.get('Guid') for port in ports]
        control=[item for item in sockets if direction=='Input' and item.get('Guid')==interface_api.CONTROL_VARIABLES and item.get('Guid') not in ids]
        service_controls=[port for port in node.findall('Service'+direction+'Ports/Item') if port.get('Guid')==interface_api.CONTROL_VARIABLES or port.get('Name')=='ControlVariables']
        require(not service_controls or direction=='Input' and len(service_controls)==1 and len(control)==1,'REGISTRATION_CONTROL_SERVICE_API')
        require(len(control)<=1 and [item.get('Guid') for item in sockets if item not in control]==ids,'REGISTRATION_SOCKET_CORRESPONDENCE')
        for item in control:interface_api.control_socket(node,item)
        for port in ports:
            item=next(item for item in sockets if item.get('Guid')==port.get('Guid'));socket=item.find('Socket')
            if direction=='Input' and socket.get(beautify.XSI_TYPE)=='TBGConnectionInputSocket':
                require(port.get('Guid')=='78ce58f4-e818-3754-bc2e-6af868677420' and port.get('Name')=='Connection'
                        and set(item.attrib)<={'Guid','Name','DisplayName'} and item.get('Name')=='Connection'
                        and dict(socket.attrib)=={beautify.XSI_TYPE:'TBGConnectionInputSocket','Virgin':'true'}
                        and len(socket)==1 and socket[0].tag=='Constraints' and not socket[0].attrib and not len(socket[0]),'REGISTRATION_CONNECTION_GRAMMAR')
                for element in item.iter():
                    endpoint_contracts.whitespace(element)
                    require(not beautify.raw_inherited_context(element),'REGISTRATION_INHERITED_CONNECTION')
                opaque.append((port,item))
            else:endpoint_contracts.socket_contract(node,port.get('Guid'),direction,allow_marker=False)
    if not opaque:return {'opaque_preserved_inputs':[],'effective_api_verified':False}
    identity=node.get('Guid');flow=node.getparent().getparent();unit=flow.getparent()
    for port,item in opaque:
        port_id=port.get('Guid')
        for root in list(documents) or [node.getroottree().getroot()]:
            for element in root.iter():
                values=list(element.attrib.values())
                if element is node or element is port or element is item:continue
                nearest_node=next((ancestor for ancestor in element.iterancestors() if ancestor.tag=='Item' and ancestor.getparent() is not None and ancestor.getparent().tag in ('Nodes','ServiceNodes')),None)
                binding_scope=next((ancestor for ancestor in element.iterancestors() if ancestor.tag in ('WorkFlow','ModelViews')),None)
                metadata_unit=next((ancestor for ancestor in element.iterancestors() if ancestor.tag in ('Unit','ModelUnit')),None)
                if binding_scope is not None and binding_scope is not flow and binding_scope is not unit.find('ModelViews') and metadata_unit is not unit:continue
                if root is not node.getroottree().getroot() and root.tag in ('Unit','ModelUnit'):continue
                if identity in values:
                    parent=element.getparent();container=parent.getparent() if parent is not None else None
                    owner=container.getparent() if container is not None else None
                    direction='Output' if element.tag=='SourcePort' else 'Input'
                    ordinary={p.get('Guid') for p in node.findall(direction+'Ports/Item') if p.get('Name')!='ControlVariables' and p.get('Guid')!=port_id}
                    known=(element.tag in ('SourcePort','TargetPort') and container is not None and container.tag=='Links'
                           and (owner is flow or owner is unit.find('ModelViews')) and element.get('NodeGuid')==identity
                           and element.get('PortGuid') in ordinary)
                    if not known and parent in _common_start_links:
                        import common_start, boundary
                        edge=common_start.canonical_link(parent)
                        known=(owner is flow and element is parent.find('TargetPort') and edge[2:]==(identity,boundary.GUID_SVC_SYNC_IN)
                               and edge[:2]==(boundary.GUID_INPUT_NODE,boundary.GUID_SVC_SYNC_OUT))
                    if not known and parent in _export_completion_links:
                        import common_start,boundary
                        edge=common_start.canonical_link(parent)
                        known=(owner is flow and element is parent.find('SourcePort') and edge[:2]==(identity,boundary.GUID_SVC_SYNC_OUT)
                               and edge[2:]==(boundary.GUID_OUTPUT_NODE,boundary.GUID_SVC_SYNC_IN))
                    require(known,'REGISTRATION_CONNECTION_OR_UNKNOWN_BINDING_WIRED')
                if port_id in values:
                    if nearest_node is node:require(False,'REGISTRATION_UNKNOWN_CONNECTION_PORT_USE')
    return {'opaque_preserved_inputs':[port.get('Guid') for port,_ in opaque],'effective_api_verified':False}


def validate(source, contract):
    goal = contract['retained_source_context']
    beautify.exact_keys(goal, ['source_sha256', 'contexts','editable_regions'], ['source_sha256', 'contexts'])
    require(goal['source_sha256'] == contract['source_sha256'] == beautify.file_hash(source), 'STALE_SOURCE')
    quality = contract['quality_goal']
    require(quality['kind'] == 'structure' and quality['max_elements'] <= 10 and quality['max_depth'] <= 5 and quality['max_ports'] == 4,
            'STRUCTURAL_GOAL_REQUIRED')
    require(isinstance(goal['contexts'], list) and goal['contexts'], 'CONTEXTS_REQUIRED')
    data, roots, metrics, evidence = inventory(source, quality)
    all_nodes = retained_inherited.nodes(roots)
    interfaces = {(row['module'], row['id']): row for row in package_metrics.interface_rows(metrics)}
    selected = set()
    for row in goal['contexts']:
        beautify.exact_keys(row, ['module', 'id', 'basis'], ['module', 'id', 'basis'])
        require(all(isinstance(value,str) and value.strip() for value in row.values()), 'IDENTITY_OR_BASIS')
        key = row['module'], row['id']; api = interfaces.get(key)
        require(key not in selected and key in all_nodes and row['module'] in contract['selected_modules'], 'CONTEXT_IDENTITY')
        require(api is not None and (not api['effective_ports_verified'] or max(api['input'],api['output']) > quality['max_ports']), 'ORIGINAL_API_LIMITATION_REQUIRED')
        require(not any(key[0] == other[0] and (key[1].startswith(other[1]+'/') or other[1].startswith(key[1]+'/')) for other in selected), 'OVERLAPPING_CONTEXTS')
        selected.add(key)
    protected = set(selected)
    # Freeze own binding/code/catalog observers. Ordinary data neighbours may
    # regroup through the existing native inverse and topology proof.
    while True:
        old = set(protected)
        identities = {value for key in protected for name,value in all_nodes[key].attrib.items() if name in ('Guid','GlobalNodeID','__baseGuid')}
        has_empty_identity = '' in identities
        whitespace_identities = {identity for identity in identities if identity.isspace()}
        for key,node in all_nodes.items():
            if (node.get('Guid') or node.get('__baseGuid')) in identities:
                protected.add(key)
            if any(key[0] == owner[0] and key[1].startswith(owner[1]+'/') for owner in protected):
                protected.add(key)
            header = copy.deepcopy(node)
            inner = header.find(INNER)
            if inner is not None: inner.getparent().remove(inner)
            if (any(value in identities for element in header.iter() for name,value in element.attrib.items() if name not in ('Guid','GlobalNodeID','__baseGuid'))
                    or has_empty_identity or any(element.text and any(identity in element.text for identity in (whitespace_identities if element.text.isspace() else identities)) for element in header.iter())):
                protected.add(key)
        if old == protected: break
    owners = {}
    for key in sorted(protected):
        if any(key[0] == other[0] and key[1].startswith(other[1]+'/') for other in protected): continue
        node=all_nodes[key]
        owners[key]={'payload':retained_inherited.payload(node),'members':{member[1][len(key[1]):]:value.get('Guid') for member,value in all_nodes.items() if member[0]==key[0] and member[1].startswith(key[1]+'/')},
                     'basis':next((row['basis'] for row in goal['contexts'] if (row['module'],row['id'])==key),'Conservative original dependency closure.'),'raw':[]}
    covered = {}
    for key,row in interfaces.items():
        owner=next((owner for owner in owners if key[0]==owner[0] and (key==owner or key[1].startswith(owner[1]+'/'))),None)
        if owner is not None and not row['effective_ports_verified']:
            covered[key]={'owner':owner,'relative_id':key[1][len(owner[1]):],'raw_inherited_unknown':row['raw_inherited_unknown']}
    import run_manager
    # Structural registration must not depend on layout support or author notes.
    import agent_graph
    extra_xml={name:payload for name,payload in data.items() if name.lower().endswith('.xml') and not name.endswith('/Unit.xml')}
    findings=[]
    for key,node in all_nodes.items():
        inner=node.find(INNER)
        if inner is not None and not inner.findall('Nodes/Item'):
            findings.append({'reason':'QUALITY_GOAL_UNMET','module':key[0],'scope':key[1],'metric':'empty_group','actual':1,'limit':0})
    graph=agent_graph.package_hierarchy(data,roots,roots)
    for row in agent_graph.source_products(roots,extra_xml,graph=graph):
        if row['classification']=='unresolved' and row['source_candidate']:
            findings.append({'reason':'SOURCE_PRODUCT_UNRESOLVED','module':row['module'],'scope':row['id'],'metric':'source_product_proof','products':row['products']})
    from collections import Counter
    protected_ids={all_nodes[key].get('Guid') or all_nodes[key].get('__baseGuid') for key in protected}
    multiplicity=Counter((module,node.get('Guid') or node.get('__baseGuid')) for (module,scope),node in all_nodes.items()
                         if (node.get('Guid') or node.get('__baseGuid')) in protected_ids)
    baseline={'screens':[{**{key:row[key] for key in ('module','scope','ordinary_elements','depth')},
                          'raw_nodes':sum(node.find(INNER) is None for node in beautify.workflows(roots[row['module']])[row['scope']].findall('Nodes/Item'))} for row in metrics['screens']],
              'interfaces':package_metrics.interface_rows(metrics),'module_count':len(roots),'findings':findings,
              'finding_edge_aliases':physical_edge_aliases(roots,graph),
              'protected_guid_multiplicity':[{'module':module,'guid':identity,'count':count} for (module,identity),count in sorted(multiplicity.items())]}
    manifest={'source_sha256':goal['source_sha256'],'owners':owners,'covered':covered,'references':retained_inherited.references(data),
              'baseline':baseline,'context_digest':run_manager.contract_digest({'goal':goal,'protected':[list(key) for key in sorted(protected)],'baseline':baseline}),
              'metadata':metadata(roots),'bindings':bindings(roots,protected),
              'original_guids':{node.get('Guid') for node in all_nodes.values() if node.get('Guid')}}
    regions=goal.get('editable_regions',[])
    require(isinstance(regions,list),'EDITABLE_REGIONS_LIST_REQUIRED')
    used=set()
    common_scopes=set()
    export_scopes=set()
    for row in regions:
        beautify.exact_keys(row,['module','owner','scope','members','step_id','basis','common_start_link_ids','export_completion_link_ids','retain_data_inputs','allow_native_lgd'],['module','owner','scope','members','step_id','basis'])
        require(all(isinstance(row[key],str) and row[key].strip() for key in ('module','owner','scope','step_id','basis')),'EDITABLE_REGION_IDENTITY')
        require((row['module'],row['owner']) in selected and (row['scope']==row['owner'] or row['scope'].startswith(row['owner']+'/')),'EDITABLE_REGION_OWNER')
        scope_node=all_nodes.get((row['module'],row['scope']))
        require(scope_node is not None and interface_api.materialized(scope_node) is not None,'EDITABLE_REGION_MATERIALIZED_SCOPE')
        step=next((step for step in contract['steps'] if step['id']==row['step_id']),None)
        require(step is not None and step['operation']=='structure','EDITABLE_REGION_STEP')
        require(isinstance(row['members'],list) and len(row['members'])>=2,'EDITABLE_REGION_MEMBERS')
        export_links=()
        if 'export_completion_link_ids' in row:
            import export_completion
            key=row['module'],row['scope']
            require(key not in export_scopes,'EXPORT_COMPLETION_SCOPE_REUSE')
            export_scopes.add(key)
            proof=export_completion.recognize(scope_node.find(INNER))
            declaration={'module':row['module'],'scope':row['scope'],'link_ids':row['export_completion_link_ids'],'basis':row['basis']}
            export_completion.declarations({'export_completions':[declaration]})
            require(set(row['export_completion_link_ids'])==set(proof['links']),'EXPORT_COMPLETION_COMPLETE_REGISTRY')
            export_links=tuple(proof['links'].values())
        require('retain_data_inputs' not in row or
                ('common_start_link_ids' in row and row['retain_data_inputs'] is True),
                'COMMON_START_DATA_INPUT_REGISTRATION')
        require('allow_native_lgd' not in row or
                ('common_start_link_ids' in row and row['allow_native_lgd'] is True),
                'COMMON_START_NATIVE_LGD_REGISTRATION')
        start_links=()
        if 'common_start_link_ids' in row:
            import common_start
            key=row['module'],row['scope']
            require(key not in common_scopes,'COMMON_START_SCOPE_REUSE')
            common_scopes.add(key)
            flow=scope_node.find(INNER)
            selected_members={identity.rpartition('/')[2]:('registered',) for identity in row['members'] if isinstance(identity,str)}
            declaration={'module':row['module'],'scope':row['scope'],
                         'link_ids':row['common_start_link_ids'],'basis':row['basis']}
            declaration.update({flag: row[flag] for flag in common_start.MODE_FLAGS if flag in row})
            start_plan={'source_sha256':goal['source_sha256'],'common_starts':[declaration]}
            start_proof=common_start.registration_proof(start_plan,row['module'],row['scope'],flow,selected_members)
            start_links=tuple(start_proof['links'].values())
        for identity in row['members']:
            key=row['module'],identity
            require(isinstance(identity,str) and identity.rpartition('/')[0]==row['scope'] and key not in used,'EDITABLE_REGION_DUPLICATE_OR_SCOPE')
            node=all_nodes.get(key)
            require(node is not None and node.find(INNER) is None and not beautify.raw_inherited_context(node)
                    and not retained_inherited.inherited_branch(node) and node.find('Component') is not None
                    and not node.find('Component').get('ReferencedVendorGuid')
                    and package_metrics.category(node) not in ('reference','technical_adapter','archive'),'EDITABLE_REGION_ORDINARY_LEAF')
            documents=[*roots.values(),*[beautify.parse_xml(value) for name,value in data.items() if name.lower().endswith('.xml') and not name.endswith('/Unit.xml')]]
            registration_leaf(node,documents=documents,_common_start_links=start_links,_export_completion_links=export_links)
            used.add(key)
    manifest['editable_regions']=copy.deepcopy(regions)
    manifest['steps']=copy.deepcopy(contract['steps'])
    manifest['common_start_consumed']=[]
    manifest['export_completion_consumed']=[]
    manifest['completion_finding_correspondence']={}
    return manifest


def metadata(roots):
    result={}
    for module,root in roots.items():
        clone=copy.deepcopy(root)
        flow=clone.find('WorkFlow')
        if flow is not None: clone.remove(flow)
        result[module]=beautify.normalized(clone)
    return result


def physical_edge_aliases(roots, graph):
    """Anchor physical evidence in exact own link XML, not sibling indices."""
    import run_manager
    links={}
    for module,root in roots.items():
        for scope,flow in beautify.workflows(root).items():
            for container in beautify.LINK_CONTAINERS:
                for link in flow.findall(container+'/Item'):
                    links.setdefault((module,scope,container,link.get('Guid')),[]).append(link)
    result={}
    for edge in graph['edges']:
        key=edge.get('module'),edge.get('scope'),edge.get('container'),edge.get('link_guid')
        matches=links.get(key,[])
        if key[-1] and len(matches)==1:
            result[edge['id']]='physical-link-'+run_manager.contract_digest([*key,beautify.normalized(matches[0])])
    return result


def finding_identity(row, aliases):
    """Keep complete passports; re-anchor only resolved physical evidence IDs."""
    import run_manager
    result=copy.deepcopy(row)
    for product in result.get('products',[]):
        for field in ('evidence_chain','consumer_edge_ids'):
            if field in product:product[field]=sorted(aliases.get(value,value) for value in product[field])
        for barrier_field in ('barriers','consumer_barriers'):
            if barrier_field not in product:continue
            anchored=[]
            for barrier in product[barrier_field]:
                reason,separator,identity=barrier.partition(':')
                if separator and reason == 'unresolved_or_non_data_result_link':
                    barrier=reason+':'+aliases.get(identity,identity)
                anchored.append(barrier)
            product[barrier_field]=sorted(anchored)
    return run_manager.contract_digest(result)


def source_product_findings(roots,data):
    import agent_graph
    graph=agent_graph.package_hierarchy(data,roots,roots)
    extra={name:payload for name,payload in data.items() if name.lower().endswith('.xml') and not name.endswith('/Unit.xml')}
    rows=[{'reason':'SOURCE_PRODUCT_UNRESOLVED','module':row['module'],'scope':row['id'],
           'metric':'source_product_proof','products':row['products']}
          for row in agent_graph.source_products(roots,extra,graph=graph)
          if row['classification']=='unresolved' and row['source_candidate']]
    return rows,physical_edge_aliases(roots,graph)


def advance_completion_findings(manifest,roots,data,plan,inverse=None,previous=None,output=None):
    """Private fresh replay only: exact passports, never graph-wide inverse assessment."""
    import export_completion,run_manager
    from collections import Counter
    current,aliases=source_product_findings(roots,data)
    prior=manifest.get('completion_finding_correspondence',{})
    current_ids={finding_identity(row,aliases) for row in current}
    result={identity:entry for identity,entry in prior.items() if identity in current_ids}
    declared=export_completion.declarations(plan)
    if declared:
        require(inverse is not None,'COMPLETION_FINDING_ACTUAL_INVERSE_REQUIRED')
        before,before_aliases=source_product_findings(inverse,data)
        baseline=manifest['baseline']
        baseline_ids=Counter(finding_identity(row,baseline['finding_edge_aliases']) for row in baseline['findings'] if row.get('metric')=='source_product_proof')
        def key(row):return row['module'],row['scope'],row['metric']
        for row in current:
            module,scope,metric=key(row)
            protected=any(module==owner[0] and (scope==owner[1] or scope.startswith(owner[1]+'/')) for owner in manifest['owners'])
            affected=any(module==m and (scope==s or s.startswith(scope+'/')) for m,s in declared)
            if not protected or not affected:continue
            matches=[old for old in before if key(old)==key(row)]
            if len(matches)!=1 or sum(key(value)==key(row) for value in current)!=1:continue
            old_id=finding_identity(matches[0],before_aliases)
            canonical=old_id if baseline_ids[old_id] else prior.get(old_id,{}).get('baseline')
            if not canonical or not baseline_ids[canonical]:continue
            identity=finding_identity(row,aliases)
            result[identity]={'baseline':canonical,'key':list(key(row)),
                'source_sha256':beautify.file_hash(previous),'output_sha256':beautify.file_hash(output),
                'plan_sha256':run_manager.contract_digest(plan)}
    manifest['completion_finding_correspondence']=result


def bindings(roots, protected):
    all_nodes=retained_inherited.nodes(roots)
    ids={value for key in protected if key in all_nodes for name,value in all_nodes[key].attrib.items() if name in ('Guid','GlobalNodeID','__baseGuid')}
    return {(module,scope,tag,item.get('Guid')):beautify.normalized(item)
            for module,root in roots.items() for scope,flow in beautify.workflows(root).items()
            for tag in ('ServiceNodes','ServiceLinks') for item in flow.findall(tag+'/Item')
            if any(value in ids for element in item.iter() for value in element.attrib.values())}


def check_trees(manifest, locations, roots, data, *, _metadata_roots=None):
    require(all(key==value for key,value in locations.items()), 'ADDRESS_CHANGED')
    multiplicity={(row['module'],row['guid']):row['count'] for row in manifest['baseline']['protected_guid_multiplicity']}
    actual=retained_inherited.check_trees(manifest,locations,roots,data,_original_multiplicity=multiplicity)
    actual_metadata=metadata(roots if _metadata_roots is None else _metadata_roots)
    require(all(actual_metadata.get(module)==value for module,value in manifest['metadata'].items()), 'CATALOG_OR_MODULE_METADATA_CHANGED')
    protected={key for key in actual if any(key[0]==owner[0] and (key==owner or key[1].startswith(owner[1]+'/')) for owner in manifest['owners'])}
    require(bindings(roots,protected)==manifest['bindings'], 'BINDING_OR_OBSERVER_CHANGED')
    return actual


def editable_intent(contract,plan,step_id,module,scope):
    """Necessary exact ORIGINAL moved-leaf intent; never native proof."""
    if plan.get('operation')!='structure':return False
    if any(key in plan for key in ('dependency_access_adjustments','root_policy','hierarchy_relocations','transport_unwraps',
        'boundary_splits','carrier_projections','input_internalizations','source_restructures','reference_specializations',
        'closed_context_unwraps','scope_input_projections','reference_output_forwardings')):return False
    if plan.get('catalog_relocations',[])!=[]:return False
    step=next((row for row in contract.get('steps',[]) if row['id']==step_id),None)
    if step is None or step['operation']!='structure':return False
    selection=next((row for unit in plan.get('modules',[]) if unit['id']==module for row in unit.get('scopes',[]) if row['id']==scope),None)
    regions=[row for row in contract['retained_source_context'].get('editable_regions',[]) if row['module']==module and row['scope']==scope and row['step_id']==step_id]
    if selection is None or not regions:return False
    import common_start
    starts=common_start.declarations(plan).get((module,scope))
    if starts is not None:
        permits=[row for row in regions if 'common_start_link_ids' in row]
        if (len(permits) != 1 or set(starts['link_ids']) != set(permits[0]['common_start_link_ids'])
                or any(starts.get(flag, False) != permits[0].get(flag, False) for flag in common_start.MODE_FLAGS)):
            return False
    import export_completion
    exports=export_completion.declarations(plan).get((module,scope))
    if exports is not None:
        permits=[row for row in regions if 'export_completion_link_ids' in row]
        if len(permits)!=1 or set(exports['link_ids'])!=set(permits[0]['export_completion_link_ids']):return False
    moved=[]
    def collect(groups):
        for group in groups:
            if group.get('completion'):raise ValueError('EDITABLE_REGION_NEW_CONTROL')
            for result in group.get('results',[]):
                if (set(result)!={'node','port','basis'} or not all(isinstance(value,str) and value.strip() for value in result.values())):
                    raise ValueError('EDITABLE_REGION_RESULT_INTENT')
            moved.extend(group.get('members',[]));collect(group.get('groups',[]))
    try:collect(selection.get('groups',[]))
    except ValueError:return False
    allowed=[member for row in regions for member in row['members']]
    def result_members(groups):
        return all(row['node'] in allowed for group in groups for row in group.get('results',[])) and all(result_members(group.get('groups',[])) for group in groups)
    return len(moved)==len(set(moved)) and len(allowed)==len(set(allowed)) and set(moved)==set(allowed) and result_members(selection.get('groups',[]))


def existing_result_routes(manifest,plan,roots):
    """An ordinary wrapper exposure may preserve an existing source delivery."""
    import result_contracts,boundary
    for unit in plan.get('modules',[]):
        module=unit['id']
        for selection in unit.get('scopes',[]):
            scope=selection['id']
            if not any(module==owner[0] and (scope==owner[1] or scope.startswith(owner[1]+'/')) for owner in manifest['owners']):continue
            flow=beautify.workflows(roots[module])[scope]
            def walk(groups):
                for group in groups:
                    for result in group.get('results',[]):
                        facts=result_contracts.endpoint(roots,{'module':module,'node':result['node'],'port':result['port']})
                        source=result['node'].rpartition('/')[2]
                        deliveries=[beautify.endpoints(link) for link in flow.findall('Links/Item')]
                        deliveries=[edge for edge in deliveries if edge and edge[:2]==(source,result['port']) and edge[2]==boundary.GUID_OUTPUT_NODE]
                        require(deliveries,'EXISTING_RESULT_DELIVERY_REQUIRED')
                        output=beautify.find_guid(flow,'ServiceNodes',boundary.GUID_OUTPUT_NODE)
                        require(output is not None,'EXISTING_RESULT_OUTPUT_REQUIRED')
                        for edge in deliveries:
                            target=result_contracts.native_read(output,edge[3],'Input')
                            require(facts['kind']==target['kind'],'EXISTING_RESULT_KIND_CHANGED')
                    walk(group.get('groups',[]))
            walk(selection.get('groups',[]))


def check_stage_trees(manifest, locations, roots, data, plan, native_report, **kwargs):
    """Commit a private replay frame atomically only after every check passes."""
    candidate=copy.deepcopy(manifest)
    result=_check_stage_trees(candidate,locations,roots,data,plan,native_report,**kwargs)
    manifest.clear();manifest.update(candidate)
    return result


def _check_stage_trees(manifest, locations, roots, data, plan, native_report, *, _previous=None, _output=None, _inverse=None, _step_id=None):
    """Called only with fresh native replay/build proof, never a plan waiver."""
    restored=roots
    if plan['operation']=='structure':
        import structure_relocations
        proof=native_report['library_resolution']['relocation_proof']
        restored={module:structure_relocations.restore_metadata(root,module,proof) for module,root in roots.items()}
    editable=manifest.get('editable_regions') and any(editable_intent({'steps':manifest['steps'],
        'retained_source_context':{'editable_regions':manifest['editable_regions']}},plan,_step_id,unit['id'],row['id'])
        for unit in plan.get('modules',[]) for row in unit.get('scopes',[]))
    if editable:
        import scope_inverse, public_api
        require(_previous is not None and _inverse is not None,'ACTUAL_INVERSE_REQUIRED')
        existing_result_routes(manifest,plan,beautify.load(_previous)[2])
        scopes={(unit['id'],row['id']) for unit in plan['modules'] for row in unit['scopes']}
        inverse=scope_inverse.read(_inverse,_previous,_output,public_api.plan(plan),scopes)
        for module,scope in scopes:
            if any(module==owner[0] and (scope==owner[1] or scope.startswith(owner[1]+'/')) for owner in manifest['owners']):
                require(editable_intent({'steps':manifest['steps'],'retained_source_context':{'editable_regions':manifest['editable_regions']}},plan,_step_id,module,scope),'EDITABLE_INTENT_CHANGED')
        check_trees(manifest,locations,inverse,data,_metadata_roots=inverse)
        import common_start
        consumed=manifest.setdefault('common_start_consumed',[])
        for module,scope in common_start.declarations(plan):
            require([module,scope] not in consumed,'COMMON_START_SCOPE_REUSE')
        import export_completion
        export_consumed=manifest.setdefault('export_completion_consumed',[])
        for module,scope in export_completion.declarations(plan):
            require([module,scope] not in export_consumed,'EXPORT_COMPLETION_SCOPE_REUSE')
        actual=retained_inherited.nodes(roots)
        for key,node in actual.items():
            if node.get('Guid') not in manifest['original_guids']:
                require(node.find(INNER) is not None and key[1].count('/')+1<=5
                        and len(node.findall(INNER+'/Nodes/Item'))<=10
                        and max(len(node.findall('InputPorts/Item')),len(node.findall('OutputPorts/Item')))<=4,'EDITABLE_NEW_GROUP_CAP')
        for key,entry in manifest['owners'].items():
            entry['payload']=retained_inherited.payload(actual[key])
            entry['members']={member[1][len(key[1]):]:value.get('Guid') for member,value in actual.items() if member[0]==key[0] and member[1].startswith(key[1]+'/')}
        protected={key for key in actual if any(key[0]==owner[0] and (key==owner or key[1].startswith(owner[1]+'/')) for owner in manifest['owners'])}
        manifest['bindings']=bindings(roots,protected)
        advance_completion_findings(manifest,roots,data,plan,inverse,_previous,_output)
        # Advance private consumption only after exact inverse and cap checks.
        consumed.extend([module,scope] for module,scope in common_start.declarations(plan))
        export_consumed.extend([module,scope] for module,scope in export_completion.declarations(plan))
    else:
        check_trees(manifest,locations,roots,data,_metadata_roots=restored)
        if manifest.get('completion_finding_correspondence'):advance_completion_findings(manifest,roots,data,plan)
    # Advance this replay's local expected metadata only after exact comparison.
    # Original protected payloads, scoped addresses and source baselines remain fixed.
    manifest['metadata']=metadata(roots)


def meaningful(plan, design, source, roots, manifest):
    if plan['operation'] != 'structure': return False
    old=retained_inherited.nodes(beautify.load(source)[2]); new=retained_inherited.nodes(roots)
    import decisions
    targets={row['case_id']:row.get('expected_location') for row in design['ledger']}
    groups={}
    for key,node in old.items():
        editable_member=any(key[0]==row['module'] and key[1] in row['members'] for row in manifest.get('editable_regions',[]))
        if node.get('Guid') not in manifest['original_guids'] or node.find('Component/Engine') is None or not editable_member and any(key[0]==owner[0] and (key==owner or key[1].startswith(owner[1]+'/')) for owner in manifest['owners']): continue
        if package_metrics.category(node) in ('reference','technical_adapter','archive'): continue
        inner=node.find(INNER)
        if inner is not None and not inner.findall('Nodes/Item'): continue
        target=targets.get(decisions.case_id('package',*key,'workflow'))
        if target is None: continue
        location=target['module'],target['id']
        if location==key or location not in new: continue
        parent=location[0],location[1].rpartition('/')[0]
        if parent in new and parent not in old:
            groups.setdefault(parent,set()).add(key)
    return any(len(members)>=2 for members in groups.values())


def _verified_blocked_steps(state):
    import json,run_manager
    blocked=[]
    for name in state.get('retained_source_limitations',[]):
        record=json.loads(run_manager.validate_evidence(state,name).read_text(encoding='utf8'))
        require(record['stage_count']<=len(state['stages']), 'LIMITATION_STAGE_CHANGED')
        source=Path(state['source']) if not record['stage_count'] else run_manager.validate_evidence(state,state['stages'][record['stage_count']-1]['snapshot'])
        require(beautify.file_hash(source)==record['source_sha256'], 'LIMITATION_SOURCE_CHANGED')
        history={**state,'stages':state['stages'][:record['stage_count']]}
        diagnostic,diagnostic_proof=candidate_failure(history,source,record['plan'],record['choices'],record['step_id'])
        require(record.get('schema')=='package-beautify-source-limitation-2' and diagnostic_proof==record.get('diagnostic_data'), 'LIMITATION_NOT_REPRODUCED')
        blocked.append({'step_id':record['step_id'],'diagnostic':diagnostic,'source_sha256':record['source_sha256'],'evidence':name})
    return blocked


def check(state, output):
    import json
    import run_manager
    frames=[]
    proof=retained_inherited.check(state,output,_context=__import__(__name__),_frame_sink=frames)
    require(len(frames)==1,'COMPLETION_FINDING_REPLAY_FRAME_REQUIRED')
    proof['completion_finding_correspondence']=copy.deepcopy(frames[0].get('completion_finding_correspondence',{}))
    import agent_graph
    _,data,roots=beautify.load(output)
    proof['finding_edge_aliases']=physical_edge_aliases(roots,agent_graph.package_hierarchy(data,roots,roots))
    blocked=_verified_blocked_steps(state)
    proof['blocked_structural_steps']=blocked
    return proof


def pending_finding(row, proof):
    baseline=proof['baseline']; metric=row.get('metric'); key=row.get('module'),row.get('scope')
    if metric=='module_count': return row.get('actual')==baseline['module_count']
    if metric in ('elements','depth','root_raw_nodes'):
        screen=next((item for item in baseline['screens'] if (item['module'],item['scope'])==key),None)
        field={'elements':'ordinary_elements','depth':'depth','root_raw_nodes':'raw_nodes'}[metric]
        return screen is not None and isinstance(row.get('actual'),int) and row['actual']<=screen[field]
    if metric in ('empty_group','source_product_proof'):
        protected=any(row.get('module')==item['module'] and (row.get('scope')==item['id'] or row.get('scope','').startswith(item['id']+'/')) for item in proof['owners'])
        return protected and any(finding_identity(row,proof['finding_edge_aliases'])==finding_identity(original,baseline['finding_edge_aliases']) for original in baseline['findings'])
    if metric=='max_ports':
        api=next((item for item in baseline['interfaces'] if (item['module'],item['id'])==(row.get('module'),row.get('interface_id',row.get('scope')))),None)
        protected=any(row.get('module')==item['module'] and (row.get('scope')==item['id'] or row.get('scope','').startswith(item['id']+'/')) for item in proof['owners'])
        if not protected or api is None: return False
        if row.get('reason')=='PORT_LIMIT_UNVERIFIED': return not api['effective_ports_verified']
        return isinstance(row.get('actual'),int) and row['actual']<=api.get(row.get('side'),-1)
    return False


def assess(proof, contract_check, contract):
    quality=contract_check['quality']
    pending=[]; remaining=[]
    from collections import Counter
    available=Counter(finding_identity(row,proof['baseline']['finding_edge_aliases']) for row in proof['baseline']['findings'] if row.get('metric')=='source_product_proof')
    for row in quality['violations']+quality['accepted_limitations']:
        retained=pending_finding(row,proof)
        if row.get('metric')=='source_product_proof':
            identity=finding_identity(row,proof['finding_edge_aliases'])
            entry=proof.get('completion_finding_correspondence',{}).get(identity,{})
            canonical=entry.get('baseline',identity)
            retained=bool(available[canonical]) and (retained or entry.get('key')==[row['module'],row['scope'],row['metric']])
            if retained:available[canonical]-=1
        (pending if retained else remaining).append(row)
    before={(row['module'],row['id']):row for row in proof['baseline']['interfaces']}
    protected={(row['module'],row['id']) for row in proof['covered_unknown_interfaces']}
    for row in package_metrics.interface_rows(quality['package_metrics']):
        key=row['module'],row['id']; original=before.get(key)
        if not row['effective_ports_verified']:
            if key not in protected and not row.get('preserved_external_opaque'):
                remaining.append({'reason':'NEW_OR_UNREGISTERED_UNKNOWN_API','module':key[0],'id':key[1]})
            elif original is None or any(row[field]!=original[field] for field in ('effective_ports_verified','effective_input','effective_output','schema_verified','raw_inherited_unknown')):
                remaining.append({'reason':'ORIGINAL_UNKNOWN_API_CHANGED','module':key[0],'id':key[1]})
        if original is None and (not row['effective_ports_verified'] or max(row['input'],row['output'])>4):
            remaining.append({'reason':'NEW_INTERFACE_CAP_UNMET','module':key[0],'id':key[1]})
    blocked={row['step_id'] for row in proof.get('blocked_structural_steps',[])}
    missing=[row['id'] for row in contract['steps'] if row['operation'] in ('structure','modules') and row['id'] in contract_check['missing_steps'] and row['id'] not in blocked]
    valid=quality['correctness_valid'] and proof['actual_meaningful_decomposition'] and not remaining and not missing and all(row['valid'] for row in contract_check['required_results']+contract_check['required_layouts'])
    proof['structural_assessment']={'valid':bool(valid),'remaining_findings':remaining,'retained_baseline_findings':pending,'missing_structural_steps':missing}
    proof['runtime_verified']=False
    return proof


_GUARD_SEAL=object()


class _Guard:
    def __init__(self,frame,source,raw,step_id):
        import run_manager
        self.seal=_GUARD_SEAL;self.frame=copy.deepcopy(frame)
        self.source_sha256=beautify.file_hash(source);self.plan_sha256=run_manager.contract_digest(raw);self.step_id=step_id
        self.frame_digest=hashlib.sha256(repr(self.frame).encode()).hexdigest();self.used=False


def _admission_retention_context(state,source,raw,step_id,candidate_roots,candidate_graph,*,_guard_token=None):
    """Read-only original retention authority for an in-process prediction only."""
    if 'retained_source_context' not in state.get('contract',{}):return None
    import run_manager
    require(run_manager.contract_digest(state['contract'])==state['contract_sha256'],'ADMISSION_CONTRACT_CHANGED')
    token=_guard_token
    if token is not None:
        require(type(token) is _Guard and token.seal is _GUARD_SEAL and not token.used
                and token.frame_digest==hashlib.sha256(repr(token.frame).encode()).hexdigest()
                and token.source_sha256==beautify.file_hash(source)
                and token.plan_sha256==run_manager.contract_digest(raw) and token.step_id==step_id,'ADMISSION_RETENTION_BINDING_CHANGED')
        frame=token.frame
        require(frame['source_sha256']==state['contract']['source_sha256']==beautify.file_hash(state['source']),'ADMISSION_ORIGINAL_SOURCE_CHANGED')
    else:
        frame=validate(state['source'],state['contract'])
        require(not frame.get('editable_regions'),'ADMISSION_VERIFIED_REPLAY_FRAME_REQUIRED')
    return {'baseline':copy.deepcopy(frame['baseline']),
        'owners':[{'module':module,'id':identity} for module,identity in sorted(frame['owners'])],
        'finding_edge_aliases':physical_edge_aliases(candidate_roots,candidate_graph),
        'completion_finding_correspondence':copy.deepcopy(frame.get('completion_finding_correspondence',{}))}


def verify_transition(token,source,output,raw,step_id,report,inverse):
    import run_manager
    require(type(token) is _Guard and token.seal is _GUARD_SEAL and not token.used
            and token.frame_digest==hashlib.sha256(repr(token.frame).encode()).hexdigest() and token.source_sha256==beautify.file_hash(source)
            and token.plan_sha256==run_manager.contract_digest(raw) and token.step_id==step_id,'GUARD_BINDING_CHANGED')
    _,data,roots=beautify.load(output)
    check_stage_trees(token.frame,{key:key for key in token.frame['owners']},roots,data,raw,report,
        _previous=source,_output=output,_inverse=inverse,_step_id=step_id)
    token.used=True


def guard(state, design, source, *, step_id=None):
    """Managed pre-apply address authority; current exact payload is rechecked."""
    manifest=validate(state['source'],state['contract'])
    _,data,roots=beautify.load(source)
    if state.get('stages'):
        import run_manager
        last=state['stages'][-1]
        snapshot=run_manager.validate_evidence(state,last['snapshot'],last['identity']['sha256'])
        require(beautify.file_hash(source)==last['identity']['sha256'], 'CURRENT_STAGE_SOURCE_CHANGED')
        # This is the pinned current input, not authority to waive final replay.
        # Finish independently replays every native metadata inverse from source.
        if manifest.get('editable_regions'):
            frames=[]
            retained_inherited.check(state,source,_context=__import__(__name__),_frame_sink=frames)
            require(len(frames)==1,'REPLAY_FRAME_REQUIRED');manifest=frames[0]
        else:manifest['metadata']=metadata(beautify.load(snapshot)[2])
    check_trees(manifest,{key:key for key in manifest['owners']},roots,data)
    raw = design['technical_plans'][0]
    if raw['operation']=='structure':
        import common_start
        for module,scope in common_start.declarations(raw):
            require([module,scope] not in manifest.get('common_start_consumed',[]),'COMMON_START_SCOPE_REUSE')
            require(editable_intent(state['contract'],raw,step_id,module,scope),'COMMON_START_REGISTRATION_REQUIRED')
    if raw['operation']=='structure':
        import export_completion
        for module,scope in export_completion.declarations(raw):
            require([module,scope] not in manifest.get('export_completion_consumed',[]),'EXPORT_COMPLETION_SCOPE_REUSE')
            require(editable_intent(state['contract'],raw,step_id,module,scope),'EXPORT_COMPLETION_REGISTRATION_REQUIRED')
    if manifest.get('editable_regions') and raw['operation']=='structure':existing_result_routes(manifest,raw,roots)
    if raw['operation'] in ('structure','editorial'):
        for selection in raw.get('modules',[]):
            module = selection['id']
            scopes = [row['id'] for row in selection.get('scopes',[])] if raw['operation']=='structure' else list(selection.get('layouts',[])) + [row['scope'] for row in selection.get('notes',[])]
            identities = [row['id'] for row in selection.get('renames',[])]
            for identity in scopes+identities:
                if any(module==owner[0] and (identity==owner[1] or identity.startswith(owner[1]+'/')) for owner in manifest['owners']):
                    require(editable_intent(state['contract'],raw,step_id,module,identity),'PROTECTED_EDIT_FORBIDDEN')
    locations=retained_inherited.advance({key:key for key in manifest['owners']},design)
    moved=[key for key,value in sorted(locations.items()) if key!=value]
    if moved:
        import operator_diagnostics as diagnostics
        raise diagnostics.Refusal('RETAINED_SOURCE_CONTEXT_PROPOSED_CONTEXT_MOVEMENT_UNSUPPORTED',diagnostics.evidence(
            'PROPOSED_CONTEXT_MOVEMENT_UNSUPPORTED',beautify.file_hash(source),raw,
            [diagnostics.witness(module,identity,retained_inherited.nodes(roots)[(module,identity)]) for module,identity in moved]))
    if raw['operation']=='structure' and not manifest.get('editable_regions'):
        import public_api
        import quality
        context=state.get('source_root',str(Path(source).resolve().parent))
        _,predicted_data,evidence=quality.rebuild(source,public_api.plan(raw),_delivery_context=context)
        predicted={module:beautify.parse_xml(predicted_data[module+'/Unit.xml']) for module in roots}
        check_stage_trees(manifest,locations,predicted,predicted_data,raw,{'library_resolution':evidence})
    return _Guard(manifest,source,raw,step_id) if manifest.get('editable_regions') else None


def candidate_failure(state, source, raw, choices, step_id):
    """Only a freshly reproduced native unsupported candidate can be pending."""
    import decisions
    import public_api
    import re
    import run_manager
    retained_inherited.initial_contract(state)
    require(run_manager.implementation_hash()==state['implementation'],'LIMITATION_IMPLEMENTATION_CHANGED')
    step=next((row for row in state['contract']['steps'] if row['id']==step_id),None)
    require(step is not None and step['operation']=='modules' and raw.get('operation')=='modules' and raw.get('moves'), 'LIMITATION_MODULE_MOVE_REQUIRED')
    public_api.plan(raw,'modules')
    require(raw.get('source_sha256')==beautify.file_hash(source), 'LIMITATION_STALE_SOURCE')
    require(isinstance(choices,dict) and isinstance(choices.get('basis'),str) and choices['basis'].strip(), 'LIMITATION_CHOICES_REQUIRED')
    # First validate identities and shape independently. Candidate native guards
    # run later; malformed/empty plans never become evidence of a blocked goal.
    beautify.exact_keys(raw,['operation','source_sha256','modules','moves','destination_placement','root_input_strategy'],['operation','source_sha256','modules','moves'])
    roots=beautify.load(source)[2]; selected={}; moved=set()
    require(isinstance(raw['modules'],list) and raw['modules'] and isinstance(raw['moves'],list), 'LIMITATION_PLAN_SHAPE')
    for row in raw['modules']:
        beautify.exact_keys(row,['id','create','moduleDisplayName','integrationDisplayName','results'],['id','moduleDisplayName'])
        require(isinstance(row['id'],str) and bool(re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]{0,63}',row['id'])) and row['id'] not in selected, 'LIMITATION_MODULE_ID')
        require(isinstance(row['moduleDisplayName'],str) and row['moduleDisplayName'].strip(), 'LIMITATION_MODULE_NAME')
        require(row['id'] not in roots if row.get('create') is True else row['id'] in roots, 'LIMITATION_MODULE_ID')
        selected[row['id']]=row
    for row in raw['moves']:
        beautify.exact_keys(row,['source_module','id','target_module'],['source_module','id','target_module'])
        require(all(isinstance(value,str) and value for value in row.values()), 'LIMITATION_MOVE_SHAPE')
        key=row['source_module'],row['id']
        require(key not in moved and key[0] in roots and key[0] in selected and row['target_module'] in selected and key[0]!=row['target_module']
                and '/' not in key[1] and any(node.get('Guid')==key[1] for node in roots[key[0]].findall('WorkFlow/Nodes/Item')), 'LIMITATION_MOVE_ID')
        moved.add(key)
    require(all(not row.get('create') or any(move['target_module']==row['id'] for move in raw['moves']) for row in raw['modules']), 'LIMITATION_EMPTY_DESTINATION')
    import modules
    import result_contracts
    require(raw.get('destination_placement','integration') in ('integration','root'), 'LIMITATION_DESTINATION_PLACEMENT')
    require('root_input_strategy' not in raw or raw.get('destination_placement')=='root' and raw['root_input_strategy']=='preserve', 'LIMITATION_ROOT_INPUT_STRATEGY')
    for row in raw['modules']:
        require('create' not in row or row['create'] is True, 'LIMITATION_CREATE_FLAG')
        modules.label(row['moduleDisplayName'])
        if 'integrationDisplayName' in row: modules.label(row['integrationDisplayName'])
        require(row['id']!='__Archive' and (not row.get('create') or not re.fullmatch(r'Unit_\d+',row['id'])), 'LIMITATION_RESERVED_ID')
        require(not row.get('create') or raw.get('destination_placement')=='root' or 'integrationDisplayName' in row, 'LIMITATION_INTEGRATION_NAME')
    moved_targets={(row['source_module'],row['id']):row['target_module'] for row in raw['moves']}
    require(all(roots[module].find('WorkFlow/Nodes/Item[@Guid="'+identity+'"]/'+INNER) is not None
                for module,identity in moved_targets), 'LIMITATION_MATERIALIZED_MOVE_REQUIRED')
    require(all(any((module,node.get('Guid')) not in moved_targets for node in root.findall('WorkFlow/Nodes/Item'))
                for module,root in roots.items() if any(origin==module for origin,_ in moved_targets)), 'LIMITATION_EMPTY_REMAINING_SOURCE')
    integrations={target for (module,identity),target in moved_targets.items() if roots[module].find('WorkFlow/Nodes/Item[@Guid="'+identity+'"]').get('DisplayName')!='__Archive'} if raw.get('destination_placement','integration')=='integration' else set()
    require(all('integrationDisplayName' in selected[target] for target in integrations), 'LIMITATION_INTEGRATION_NAME')
    result_contracts.prove_integrations(raw,roots,{key:key for key in selected},moved_targets,integrations)
    beautify.exact_keys(choices,['basis','quality_goal','case_overrides','archive_basis','source_sha256'],['basis'])
    if 'quality_goal' in choices: decisions.validate_goal(choices['quality_goal'])
    require(choices.get('source_sha256',beautify.file_hash(source))==beautify.file_hash(source), 'LIMITATION_CHOICES_STALE_SOURCE')
    require(isinstance(choices.get('case_overrides',[]),list), 'LIMITATION_CASE_OVERRIDES')
    if choices.get('case_overrides'):
        import agent_graph
        _,source_data,_=beautify.load(source)
        cases={row['case_id'] for row in agent_graph.package_hierarchy(source_data,roots,state['contract']['selected_modules'])['nodes']}; seen=set()
        for row in choices['case_overrides']:
            beautify.exact_keys(row,['case_id','basis','demand_basis'],['case_id','basis'])
            require(isinstance(row['case_id'],str) and row['case_id'] in cases and row['case_id'] not in seen and isinstance(row['basis'],str) and row['basis'].strip(), 'LIMITATION_CASE_OVERRIDE_ID_OR_BASIS')
            seen.add(row['case_id'])
    context={'delivery_context':state['source_root']}
    try:
        design=decisions._bind(source,raw,choices,state['contract']['selected_modules'],context)
        guard(state,design,source)
    except ValueError as error:
        import operator_diagnostics as diagnostics
        require(isinstance(error,diagnostics.Refusal),'UNSUPPORTED_LIMITATION_DIAGNOSTIC')
        proof=error.diagnostic
        manifest=validate(state['source'],state['contract'])
        code=proof.get('code')
        require(code in ('STRUCTURE_MATERIALIZATION_REQUIRED','ROOT_PUBLISHED_API_ANCHORED','PROPOSED_CONTEXT_MOVEMENT_UNSUPPORTED'),'UNSUPPORTED_LIMITATION_DIAGNOSTIC')
        witnesses=[]
        if code=='STRUCTURE_MATERIALIZATION_REQUIRED':
            affected={row['source_module'] for row in raw['moves']}|{row['target_module'] for row in raw['moves']}
            for module in sorted(affected & roots.keys()):
                nodes=[node for node in roots[module].findall('WorkFlow/Nodes/Item') if node.find(INNER) is None]
                if nodes:
                    witnesses=[diagnostics.witness(module,node.get('Guid'),node) for node in nodes];break
        elif code=='ROOT_PUBLISHED_API_ANCHORED':
            for move in raw['moves']:
                node=roots[move['source_module']].find('WorkFlow/Nodes/Item[@Guid="'+move['id']+'"]')
                if node.get('PublishedName') or node.get('Visibility') in ('mvPublic','mvProtected'):
                    witnesses=[diagnostics.witness(move['source_module'],move['id'],node)];break
        else:
            moved_keys={(move['source_module'],move['id']) for move in raw['moves']}
            nodes=retained_inherited.nodes(roots)
            witnesses=[diagnostics.witness(module,identity,nodes[(module,identity)])
                       for module,identity in sorted(manifest['owners'])
                       if any(module==origin and (identity==parent or identity.startswith(parent+'/')) for origin,parent in moved_keys)]
        require(witnesses and any((row['module'],row['id']) in manifest['owners'] for row in witnesses),'LIMITATION_PROTECTED_WITNESS_REQUIRED')
        require(proof==diagnostics.evidence(code,beautify.file_hash(source),raw,witnesses),'LIMITATION_DIAGNOSTIC_BINDING_CHANGED')
        return str(error),proof
    raise ValueError('RETAINED_SOURCE_CONTEXT_CANDIDATE_SUPPORTED: execute the validated step')


def record_blocked_step(work, raw, choices, step_id):
    """Record one concrete Modules candidate refusal, never apply or retries."""
    import json
    import run_manager
    run_manager.check(work);state=run_manager.load(work)
    retained_inherited.initial_contract(state)
    require(state['status']=='active' and 'retained_source_context' in state['contract'] and state['stages'], 'ACTIVE_CONTEXT_RUN_WITH_DECOMPOSITION_REQUIRED')
    require(not any(row.get('status') in ('applying','preflighting') for row in state.get('attempts',[])), 'UNKNOWN_APPLY_OR_PENDING_ATTEMPT')
    source=run_manager.validate_evidence(state,state['stages'][-1]['snapshot'])
    diagnostic,proof=candidate_failure(state,source,raw,choices,step_id)
    name='source-context-limitation-'+str(len(state.get('retained_source_limitations',[]))+1)+'.json'
    record={'schema':'package-beautify-source-limitation-2','diagnostic_data':proof,'step_id':step_id,'stage_count':len(state['stages']),'source_sha256':beautify.file_hash(source),'plan':raw,'choices':choices,'diagnostic':diagnostic}
    run_manager.reserve_evidence(state,[name]);run_manager.write_evidence(state,name,json.dumps(record,ensure_ascii=False,sort_keys=True).encode('utf8'))
    state.setdefault('retained_source_limitations',[]).append(name);run_manager.save(work,state)
    return {'valid':False,'pre_apply':True,'step_id':step_id,'diagnostic':diagnostic,'diagnostic_data':proof,'evidence':name,'source_sha256':record['source_sha256']}
