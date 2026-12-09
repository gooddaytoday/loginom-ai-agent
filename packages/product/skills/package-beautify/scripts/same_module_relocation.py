"""Opt-in source proof for closed native synchronization and file-binding routes."""
import beautify
import completion


def declarations(plan):
    rows=plan.get('same_module_relocations',[])
    if not isinstance(rows,list):raise ValueError('SAME_MODULE_SYNC_INVALID_SELECTION')
    seen=set()
    for row in rows:
        beautify.exact_keys(row,['module','scope','group'],['module','scope','group'])
        if not all(isinstance(row[k],str) for k in row) or not row['module'] or row['scope'] or not row['group']:
            raise ValueError('SAME_MODULE_SYNC_ROOT_GROUP_REQUIRED')
        key=(row['module'],row['scope'],row['group'])
        if key in seen:raise ValueError('SAME_MODULE_SYNC_DUPLICATE_SELECTION')
        seen.add(key)
    return seen


def prove(plan,module,scope,workflow,destinations,groups):
    selected={g for m,s,g in declarations(plan) if (m,s)==(module,scope)}
    if not selected:return {}
    if any((g,) not in groups for g in selected):raise ValueError('SAME_MODULE_SYNC_UNKNOWN_GROUP')
    nodes=beautify.node_map(workflow);result={};graph={}
    for item in workflow.findall('Links/Item'):
        endpoints=list(item.findall('SourcePort'))+list(item.findall('TargetPort'))
        if not any(e.get('PortGuid') in (completion.GUID_SVC_SYNC_OUT,completion.GUID_SVC_SYNC_IN) for e in endpoints):continue
        if not any((path:=destinations.get(e.get('NodeGuid'),())) and path[0] in selected for e in endpoints):continue
        edge=beautify.endpoints(item)
        if len(item.findall('SourcePort'))!=1 or len(item.findall('TargetPort'))!=1 or edge is None:
            raise ValueError('SAME_MODULE_SYNC_MALFORMED_ENDPOINTS')
        a,ap,b,bp=edge;left=destinations.get(a,());right=destinations.get(b,())
        if (set(item.attrib)!={'Guid'} or not item.get('Guid')
            or [c.tag for c in item]!=['SourcePort','TargetPort']
            or (item.text or '').strip() or (item.tail or '').strip()
            or any(set(e.attrib)!={'NodeGuid','PortGuid'} or len(e) or (e.text or '').strip() or (e.tail or '').strip() for e in endpoints)):
            raise ValueError('SAME_MODULE_SYNC_UNSUPPORTED_SHAPE: link='+str(item.get('Guid'))+' attributes='+str(sorted(item.attrib))+' endpoint_attributes='+str([sorted(e.attrib) for e in endpoints]))
        if not left or left!=right:raise ValueError('SAME_MODULE_SYNC_CROSSING: '+str(item.get('Guid')))
        if (ap!=completion.GUID_SVC_SYNC_OUT or bp!=completion.GUID_SVC_SYNC_IN or a not in nodes or b not in nodes
            or nodes[a].getparent().tag!='Nodes' or nodes[b].getparent().tag!='Nodes'
            or not completion.standard_port(nodes[a],'Output') or not completion.standard_port(nodes[b],'Input')
            or len(nodes[a].findall('ServiceOutputPorts'))!=1 or len(nodes[b].findall('ServiceInputPorts'))!=1):
            raise ValueError('SAME_MODULE_SYNC_NATIVE_ROLES_REQUIRED')
        result[item.get('Guid')]=(left,item);graph.setdefault(a,set()).add(b)
    visiting=set();done=set()
    def visit(node):
        if node in visiting:raise ValueError('SAME_MODULE_SYNC_CYCLE')
        if node in done:return
        visiting.add(node)
        for target in graph.get(node,()):visit(target)
        visiting.remove(node);done.add(node)
    for node in graph:visit(node)
    return result


def file_bindings(plan,module,scope,workflow,destinations,groups):
    """Prove literal native file bindings retain their original internal V stream.

    Cached variables are metadata, never evidence of a runtime variable value.
    """
    import re
    import boundary
    import interface_api
    from closed_context import shell_equal, xml_whitespace
    selected={g for m,s,g in declarations(plan) if (m,s)==(module,scope)}
    if not selected:return {},set()
    nodes=beautify.node_map(workflow);routes={};admitted=set()
    def require(value):
        if not value:raise ValueError('SAME_MODULE_FILE_BINDING_UNPROVED')
    for guid,node in nodes.items():
        path=destinations.get(guid,())
        binders=node.findall('Component/PropBinder')
        if not path or path[0] not in selected or not binders:continue
        component=node.find('Component');engine=component.find('Engine')
        require(not beautify.raw_inherited_context(node)
                and node.getparent().tag=='Nodes' and len(node.findall('Component'))==1 and len(component.findall('Engine'))==1
                and not node.get('__baseGuid') and not component.get('ReferencedVendorGuid')
                and engine.get(beautify.XSI_TYPE) in ('TBGImportTextFile','TBGImportExcelFileEngine','TBGExportExcelFile'))
        require(len(binders)==1)
        binder=binders[0];savers=binder.find('PropertyBindSavers')
        require(not binder.attrib and len(binder)==1 and savers is not None and not savers.attrib and len(savers)==1)
        binding=savers[0]
        require(binding.tag=='Item' and set(binding.attrib)=={'Name','PropertyPath','VariableName'} and not len(binding)
                and binding.get('Name')==binding.get('PropertyPath')=='FileName.Engine.Root.'
                and re.fullmatch(r'[A-Za-z_][A-Za-z_0-9]*',binding.get('VariableName','')) is not None
                and all(xml_whitespace(x.text) and xml_whitespace(x.tail) for x in (binder,savers,binding)))
        # No other VariableName/VariableGuid contribution may be discharged.
        require(all(x is binding for x in node.iter() if any(k.lower() in ('variablename','variableguid') for k in x.attrib)))
        control=interface_api.CONTROL_VARIABLES
        ports=[p for p in node.findall('InputPorts/Item')+node.findall('ServiceInputPorts/Item') if p.get('Guid')==control or p.get('Name')=='ControlVariables']
        sockets=[p for p in component.findall('InputSockets/Item') if p.get('Guid')==control or p.get('Name')=='ControlVariables']
        require(len(node.findall('InputPorts'))==len(component.findall('InputSockets'))==1
                and len(ports)==len(sockets)==1 and ports[0].getparent().tag=='InputPorts')
        port=ports[0];socket_item=sockets[0]
        require(port.get('Guid')==control and port.get('Name')=='ControlVariables'
                and set(port.attrib)<={'Guid','Name','DisplayName'} and not len(port)
                and xml_whitespace(port.text) and xml_whitespace(port.tail))
        require(socket_item.get('Guid')==control and socket_item.get('Name')=='ControlVariables'
                and set(socket_item.attrib)<={'Guid','Name','DisplayName','SocketDefVendorGuid'}
                and socket_item.get('SocketDefVendorGuid') in (None,beautify.SOCKET_DEF['V','in'])
                and len(socket_item)==1 and xml_whitespace(socket_item.text) and xml_whitespace(socket_item.tail))
        socket=socket_item.find('Socket')
        require(socket is not None)
        expected=boundary.build_full_socket_item(control,'ControlVariables','V',list(socket.findall('Variables/Elements/Item')),dynamic_variables=True).find('Socket')
        require(shell_equal(expected,socket) and xml_whitespace(socket.tail))
        incoming=[(tag,item) for tag in beautify.LINK_CONTAINERS for item in workflow.findall(tag+'/Item')
                  if any(e.get('NodeGuid')==guid and e.get('PortGuid')==control for e in item.findall('TargetPort'))]
        require(len(incoming)==1)
        tag,item=incoming[0];edge=beautify.endpoints(item)
        require(tag=='Links' and edge is not None and len(item.findall('SourcePort'))==len(item.findall('TargetPort'))==1
                and edge[2:]==(guid,control) and edge[0] in nodes and destinations.get(edge[0],())==path)
        info=beautify.port_info(nodes[edge[0]],edge[1],'Output')
        require(info is not None and info['kind']=='V' and beautify.valid_endpoints(nodes,edge,tag))
        require(item.get('Guid') and sum(x.get('Guid')==item.get('Guid') for x in workflow.findall('Links/Item'))==1)
        routes[item.get('Guid')]=(path,item);admitted.add(guid)
    return routes,admitted


def discharge(plan,edits,effective,pins):
    declared=declarations(plan);used=set()
    for module,scope,wf,paths,groups,_ in edits:
        used.update((module,scope,g) for m,s,g in declared if (m,s)==(module,scope))
        proof=prove(plan,module,scope,wf,paths,groups)
        _,bound=file_bindings(plan,module,scope,wf,paths,groups)
        for guid in bound:pins[module][beautify.scoped(scope,guid)].discard('local variable binding is scope-sensitive')
        nodes=beautify.node_map(wf)
        touched={e for _,item in proof.values() for e in (beautify.endpoints(item)[0],beautify.endpoints(item)[2])}
        for guid in touched:
            safe=True
            for tag in beautify.LINK_CONTAINERS:
                for item in wf.findall(tag+'/Item'):
                    edge=beautify.endpoints(item)
                    if edge is not None and guid not in (edge[0],edge[2]):continue
                    if tag=='Links' and item.get('Guid') in proof:continue
                    source=beautify.port_info(effective[module,scope,edge[0]],edge[1],'Output') if edge and edge[0] in nodes else None
                    target=beautify.port_info(effective[module,scope,edge[2]],edge[3],'Input') if edge and edge[2] in nodes else None
                    if tag!='Links' or source is None or target is None or source['kind'] not in ('T','V') or target['kind'] not in ('T','V'):safe=False
            if safe:pins[module][beautify.scoped(scope,guid)].difference_update({'service, connection or unknown dependency','service or uncertain baseline link'})
    if declared-used:raise ValueError('SAME_MODULE_SYNC_UNUSED_SCOPE')


def physical_path(plan,module,scope,path):
    import quality
    return tuple(quality.group_guid(plan,module,scope,path[:i]) for i in range(1,len(path)+1))


def closed_calls(plan,edits,effective,opaque,globals,pins):
    """Prove original invocation slots and deliveries without resolving a base."""
    import external_references
    import boundary
    import quality
    from closed_context import canonical_link
    records=[]
    for module,scope,wf,paths,groups,_ in edits:
        selected={g for m,s,g in declarations(plan) if (m,s)==(module,scope)}
        if not selected:continue
        nodes=beautify.node_map(wf)
        calls={r['target'] for r in opaque if r['module']==module and r['scope']==scope and r['kind']=='exec'
               and paths.get(r['target'],()) and paths[r['target']][0] in selected}
        for guid in calls:
            external_references.local_frame(nodes[guid],'exec',closed_delta=True)
            external_references.movement_frame(nodes[guid],closed_delta=True)
        accepted=set(prove(plan,module,scope,wf,paths,groups))
        bindings={b['link'] for r in globals if (r['module'],r['scope'])==(module,scope) for b in r['bindings']}
        deliveries=[]
        for tag in beautify.LINK_CONTAINERS:
            for link in wf.findall(tag+'/Item'):
                edge=beautify.endpoints(link)
                if edge is None:continue
                if not calls.intersection((edge[0],edge[2])):continue
                if tag=='ServiceLinks' and link.get('Guid') in bindings:continue
                if tag!='Links':raise ValueError('SAME_MODULE_CALL_UNPROVED_SERVICE')
                if link.get('Guid') in accepted:continue
                if canonical_link(link)!=edge or edge[0] not in nodes or edge[2] not in nodes:
                    raise ValueError('SAME_MODULE_CALL_UNPROVED_DELIVERY')
                for guid,direction,port in ((edge[0],'Output',edge[1]),(edge[2],'Input',edge[3])):
                    if len([p for p in nodes[guid].findall(direction+'Ports/Item') if p.get('Guid')==port])!=1:
                        raise ValueError('SAME_MODULE_CALL_UNPROVED_SLOT')
                if paths.get(edge[0],())!=paths.get(edge[2],()):
                    if edge[0] in calls or edge[2] not in calls:raise ValueError('SAME_MODULE_CALL_OPAQUE_SOURCE_CROSSING')
                    source=nodes[edge[0]]
                    package=(not scope and edge[0]==boundary.GUID_VARS_NODE and edge[1]==boundary.GUID_VARS_PACKAGE_PORT)
                    if package:
                        marker=beautify.port_info(source,edge[1],'Output')
                        if (source.get('VendorGuid')!=boundary.VENDOR_VARIABLES_NODE or marker is None
                            or marker['socket'].get(beautify.XSI_TYPE)!='TBGModelVariablesOutputSocket' or len(marker['socket'])):
                            raise ValueError('SAME_MODULE_CALL_PACKAGE_STREAM_UNPROVED')
                    elif source.find('Component/Engine/ModelUnit/WorkFlow') is not None:
                        import result_contracts
                        # Native model markers require the actual paired output
                        # authority and its predecessor, never cached fields.
                        result_contracts.node_endpoint(source,edge[1])
                    else:external_references.require_endpoint(source,edge[1],'Output')
                    info=quality._boundary_source_info(wf,effective,module,scope,edge[0],edge[1])
                    if info is None or info['kind'] not in ('T','V'):raise ValueError('SAME_MODULE_CALL_SOURCE_UNPROVED')
                accepted.add(link.get('Guid'));deliveries.append(link.get('Guid'))
        for guid in calls:
            pins[module][beautify.scoped(scope,guid)].difference_update({
                'unproved local invocation context; external packages are opaque','unproved external data-boundary endpoint',
                'reference, derived component or control boundary'})
        for guid in nodes:
            safe=True
            for tag in beautify.LINK_CONTAINERS:
                for link in wf.findall(tag+'/Item'):
                    edge=beautify.endpoints(link)
                    if edge is None:safe=False;continue
                    if guid not in (edge[0],edge[2]):continue
                    if (tag=='Links' and link.get('Guid') in accepted) or (tag=='ServiceLinks' and link.get('Guid') in bindings):continue
                    a=beautify.port_info(nodes[edge[0]],edge[1],'Output') if edge[0] in nodes else None
                    b=beautify.port_info(nodes[edge[2]],edge[3],'Input') if edge[2] in nodes else None
                    if tag!='Links' or a is None or b is None or a['kind'] not in ('T','V') or b['kind'] not in ('T','V'):safe=False
            if safe:pins[module][beautify.scoped(scope,guid)].difference_update({'service, connection or unknown dependency','service or uncertain baseline link'})
        records.append({'module':module,'scope':scope,'nodes':sorted(calls),'links':deliveries})
    return records


def verify_actual(plan,module,scope,source,destinations,groups,actual):
    proof=prove(plan,module,scope,source,destinations,groups)
    proof.update(file_bindings(plan,module,scope,source,destinations,groups)[0])
    for guid,(path,item) in proof.items():
        matches=actual.get(('Links',guid),[])
        if len(matches)!=1 or matches[0][0]!=physical_path(plan,module,scope,path):raise ValueError('SAME_MODULE_SYNC_ACTUAL_PLACEMENT_CHANGED')
        candidate=matches[0][1]
        if beautify.normalized(candidate)!=beautify.normalized(item) or candidate.tail!=item.tail:
            raise ValueError('SAME_MODULE_SYNC_ACTUAL_PAYLOAD_CHANGED')
    for path in {path for path,_ in proof.values()}:
        expected=[item.get('Guid') for item in source.findall('Links/Item') if (edge:=beautify.endpoints(item)) and destinations.get(edge[0],())==path==destinations.get(edge[2],())]
        located=[guid for (tag,guid),items in actual.items() if tag=='Links' and guid in expected and items[0][0]==physical_path(plan,module,scope,path)]
        if located!=expected:raise ValueError('SAME_MODULE_SYNC_ACTUAL_ORDER_CHANGED')
    return proof


def global_identities(plan,data,roots,edits):
    """Typed identity preservation, without resolving external implementation/API."""
    import catalog_families
    import boundary
    from closed_context import canonical_link
    if not declarations(plan):return []
    index=catalog_families.Index(roots);allowed=set();protected=set();records=[]
    def require(value):
        if not value:raise ValueError('SAME_MODULE_GLOBAL_IDENTITY_UNPROVED')
    for module,scope,wf,paths,groups,_ in edits:
        selected={g for m,s,g in declarations(plan) if (m,s)==(module,scope)}
        for guid,node in beautify.node_map(wf).items():
            path=paths.get(guid,());value=node.get('GlobalNodeID')
            if not value or not path or path[0] not in selected:continue
            require(not scope and node.getparent().tag=='Nodes' and not beautify.raw_inherited_context(node)
                    and node.get('Visibility') in (None,'mvPrivate') and node.get('AccessModifier') in (None,'amPrivate','private') and not node.get('PublishedName'))
            require(index.globals[value.casefold()]=={node})
            require(not any(n is not node and n.get('Guid','').casefold()==value.casefold() for nodes in index.nodes.values() for n in nodes.values()))
            protected.add(value);allowed.add((node,'GlobalNodeID'));bindings=[]
            for link in wf.findall('ServiceLinks/Item'):
                edge=beautify.endpoints(link)
                if edge is None or edge[2]!=value:continue
                canonical_link(link,service=True)
                component=node.find('Component')
                require(edge[1]==boundary.GUID_SVC_DEPENDENT_OUT and edge[3]==catalog_families.BASE_PORT
                        and link.get('Activatable')=='false' and component is not None
                        and component.get(beautify.XSI_TYPE)=='TBGExecNodeComponent' and component.get('ReferencedVendorGuid')
                        and not index.globals.get(edge[0].casefold()))
                allowed.add((link.find('TargetPort'),'NodeGuid'))
                bindings.append({'link':link.get('Guid'),'payload':beautify.normalized(link),'tail':link.tail,
                                 'serialized_target':value,'physical_target':guid,'external_source':edge[0],
                                 'external_resolution':'unresolved','api_verified':False})
            require(len(bindings)<=1)
            records.append({'module':module,'scope':scope,'node':guid,'global':value,'destination':path,
                            'bindings':bindings,'component':beautify.normalized(node.find('Component'))})
    scan_global_observers(data,roots,protected,allowed)
    return records


def discharge_globals(records,pins,roots):
    for row in records:
        node=beautify.node_map(beautify.workflows(roots[row['module']])[row['scope']])[row['node']]
        reasons=pins[row['module']][beautify.scoped(row['scope'],row['node'])]
        reasons.discard('global identity visibility is scope-sensitive')
        engine=node.find('Component/Engine');kind=engine.get(beautify.XSI_TYPE,'') if engine is not None else ''
        if (row['node'] not in beautify.SERVICE_IDS and node.find('Component/Engine/ModelUnit/WorkFlow') is None and not node.get('__baseGuid')
                and not any(marker in kind.lower() for marker in ('reference','loop','control'))):
            reasons.discard('scope-sensitive identity/control or existing hierarchy')


def global_service_allowed(records,path,tag,item,module,scope):
    if tag!='ServiceLinks':return False
    for row in records:
        if (row['module'],row['scope'])!=(module,scope):continue
        for binding in row['bindings']:
            if item.get('Guid')==binding['link']:
                if (path!=row['physical_path'] or beautify.normalized(item)!=binding['payload'] or item.tail!=binding['tail']):
                    raise ValueError('SAME_MODULE_GLOBAL_BINDING_ACTUAL_CHANGED')
                return True
    return False


def verify_globals(plan,records,data,roots):
    import catalog_families
    if not records:return
    index=catalog_families.Index(roots);allowed=set();protected=set()
    for row in records:
        value=row['global'];matches=index.globals[value.casefold()]
        if len(matches)!=1:raise ValueError('SAME_MODULE_GLOBAL_ACTUAL_AMBIGUOUS')
        node=next(iter(matches));owner=index.owners.get(node)
        expected_scope='/'.join(physical_path(plan,row['module'],row['scope'],row['destination']))
        if (owner!=(row['module'],expected_scope) or node.get('Guid')!=row['node'] or node.get('GlobalNodeID')!=value
                or beautify.normalized(node.find('Component'))!=row['component']):
            raise ValueError('SAME_MODULE_GLOBAL_ACTUAL_ORIGIN_CHANGED')
        allowed.add((node,'GlobalNodeID'));protected.add(value)
        wf=node.getparent().getparent()
        for binding in row['bindings']:
            links=[x for x in wf.findall('ServiceLinks/Item') if x.get('Guid')==binding['link']]
            if len(links)!=1 or beautify.normalized(links[0])!=binding['payload'] or links[0].tail!=binding['tail']:
                raise ValueError('SAME_MODULE_GLOBAL_BINDING_ACTUAL_CHANGED')
            allowed.add((links[0].find('TargetPort'),'NodeGuid'))
    scan_global_observers(data,roots,protected,allowed)


def scan_global_observers(data,roots,protected,allowed):
    import catalog_families
    catalog_families.scan_observers(data,roots,protected,allowed)
    if not protected:return
    values=[value.casefold() for value in protected]
    def contains(text):return any(value in (text or '').casefold() for value in values)
    for root in catalog_families.documents(data,roots):
        trees=[root];cursor=root.getprevious()
        while cursor is not None:trees.append(cursor);cursor=cursor.getprevious()
        cursor=root.getnext()
        while cursor is not None:trees.append(cursor);cursor=cursor.getnext()
        for tree in trees:
            for element in tree.iter():
                if contains(element.text) or contains(element.tail) or any(contains(value) and (element,key) not in allowed for key,value in element.attrib.items()):
                    raise ValueError('SAME_MODULE_GLOBAL_UNKNOWN_OBSERVER')


def _native_call_binding(node, flow, index):
    """Prove the finite native binding envelope even when its XML is unchanged."""
    from endpoint_contracts import whitespace
    import catalog_families
    import boundary
    def require(value):
        if not value:raise ValueError('CALL_NATIVE_BINDING_UNPROVED')
    guid=node.get('Guid');global_id=node.get('GlobalNodeID')
    targets=node.findall('ServiceInputPorts/Item[@Name="BaseNode"]')
    require(len(targets)==1 and targets[0].get('Guid')==catalog_families.BASE_PORT)
    identities={guid,global_id}-{None};count=0
    local=beautify.node_map(flow)
    for link in flow.findall('ServiceLinks/Item'):
        mentioned={child.get('NodeGuid') for child in link}
        if not mentioned.intersection(identities):continue
        edge=beautify.endpoints(link)
        require(edge is not None and edge[2] in identities and edge[3]==catalog_families.BASE_PORT
                and edge[1]==boundary.GUID_SVC_DEPENDENT_OUT and edge[0] not in local
                and not index.globals.get(edge[0].casefold()))
        require(link.get('Guid') and len(flow.findall('ServiceLinks/Item[@Guid="'+link.get('Guid')+'"]'))==1
                and set(link.attrib)<={'Guid','Activatable','CreateOnInitNode'}
                and link.get('Activatable') in (None,'true','false')
                and link.get('CreateOnInitNode') in (None,'true','false')
                and [child.tag for child in link]==['SourcePort','TargetPort'])
        whitespace(link)
        for child in link:
            require(set(child.attrib)=={'NodeGuid','PortGuid'} and not len(child))
            whitespace(child)
        if edge[2]!=guid:
            require(global_id and index.globals[global_id.casefold()]=={node} and link.get('Activatable')=='false')
        count+=1
    require(count<=1)


def preserved_calls(source_roots,roots,source_data,data,origins):
    """Fresh immutable-source preservation, independently contracting actual relays."""
    import external_references
    import boundary
    import quality
    import catalog_families
    from collections import defaultdict
    if source_data.get('References.xml')!=data.get('References.xml') or source_data.get('Variables.xml')!=data.get('Variables.xml'):return {}
    external={(r['module'],r['node']) for r in external_references.assess(source_roots,external_references.discover('.',data=source_data)) if r['kind']=='exec'}
    actual_external={(r['module'],r['node']) for r in external_references.assess(roots,external_references.discover('.',data=data)) if r['kind']=='exec'}
    if not external or not actual_external:return {}
    original={(m,beautify.scoped(s,g)):n for m,r in source_roots.items() for s,w in beautify.workflows(r).items() for g,n in beautify.node_map(w).items()}
    actual={(m,beautify.scoped(s,g)):n for m,r in roots.items() for s,w in beautify.workflows(r).items() for g,n in beautify.node_map(w).items()}
    mapped={(row['module'],row['id']):key for key,row in origins.items()}
    try:
        index=catalog_families.Index(roots)
        source_index=catalog_families.Index(source_roots)
    except ValueError:return {}
    preserved={}
    for key,origin in origins.items():
        if (origin['module'],origin['id']) not in external:continue
        if key not in actual_external:continue
        before=original.get((origin['module'],origin['id']));after=actual.get(key)
        if before is None or after is None or before.find('Component') is None:continue
        if before.find('Component').get(beautify.XSI_TYPE)!='TBGExecNodeComponent':continue
        try:
            if external_references.fingerprint(before)!=external_references.fingerprint(after):continue
            if any(before.get(a)!=after.get(a) for a in ('DisplayName','GenerateNodeTitle')):continue
            external_references.local_frame(before,'exec',closed_delta=True)
            external_references.movement_frame(before,closed_delta=True)
            local=external_references.local_frame(after,'exec',closed_delta=True)
            external_references.movement_frame(after,closed_delta=True)
            module=key[0]
            if module!=origin['module']:continue
            nodes={};aliases={};infrastructure=set();incoming=defaultdict(list);links=defaultdict(list)
            protected=set();allowed=set()
            for scope,wf in beautify.workflows(roots[module]).items():
                path=tuple(scope.split('/')) if scope else ()
                for guid,node in beautify.node_map(wf).items():
                    nodes[path,guid]=node
                    identity=(module,beautify.scoped(scope,guid))
                    if identity not in origins and node.find('Component/Engine/ModelUnit/WorkFlow') is not None:
                        identities={}
                        inner=node.find('Component/Engine/ModelUnit/WorkFlow')
                        for service in inner.findall('ServiceNodes/Item'):
                            value=service.get('GlobalNodeID')
                            if not value or index.globals[value.casefold()]!={service}:raise ValueError('CALL_RELAY_SERVICE_IDENTITY_UNPROVED')
                            if any(n.get('GlobalNodeID','').casefold()==value.casefold() for n in original.values()):raise ValueError('CALL_RELAY_CAPTURED_SOURCE_IDENTITY')
                            identities[service.get('Guid')]=value;protected.add(value);allowed.add((service,'GlobalNodeID'))
                        import structure_relocations
                        neutral=structure_relocations.boundary_metadata_copy(node,module,beautify.scoped(scope,guid),source_roots,roots,mapped)
                        beautify.validate_boundary(neutral,node.get('DisplayName'),node.get('GlobalNodeID'),None,
                                                  preserve_dynamic_variables=True,_service_identities=identities)
                        infrastructure.add((path,guid))
                        for port in node.findall('InputPorts/Item'):aliases[path+(guid,),boundary.GUID_INPUT_NODE,port.get('Guid')]=(path,guid,port.get('Guid'))
                        for port in node.findall('OutputPorts/Item'):aliases[path,guid,port.get('Guid')]=(path+(guid,),boundary.GUID_OUTPUT_NODE,port.get('Guid'))
                    if path and guid in beautify.SERVICE_IDS and (module,scope) not in mapped:infrastructure.add((path,guid))
                for tag in beautify.LINK_CONTAINERS:
                    for item in wf.findall(tag+'/Item'):
                        links[tag,item.get('Guid')].append((path,item))
                        edge=beautify.endpoints(item)
                        if edge:incoming[path,edge[2],edge[3]].append((path,edge[0],edge[1],tag,item.get('Guid')))
            scan_global_observers(data,roots,protected,allowed)
            original_scope=origin['id'].rpartition('/')[0]
            old_flow=beautify.workflows(source_roots[module])[original_scope]
            _native_call_binding(before,old_flow,source_index)
            _native_call_binding(after,beautify.workflows(roots[module])[key[1].rpartition('/')[0]],index)
            old_links={(tag,item.get('Guid')):item for tag in beautify.LINK_CONTAINERS for item in old_flow.findall(tag+'/Item')}
            expected_incident={(tag,guid) for (tag,guid),item in old_links.items() if (edge:=beautify.endpoints(item))
                               and (before.get('Guid') in (edge[0],edge[2]) or edge[2]==before.get('GlobalNodeID'))}
            after_scope=key[1].rpartition('/')[0];after_path=tuple(after_scope.split('/')) if after_scope else ()
            actual_incident={(tag,guid) for (tag,guid),rows in links.items() for path,item in rows
                             if path==after_path and (edge:=beautify.endpoints(item))
                             and (after.get('Guid') in (edge[0],edge[2]) or edge[2]==after.get('GlobalNodeID'))}
            if expected_incident!=actual_incident:raise ValueError('CALL_INCIDENT_DELIVERY_SET_CHANGED')
            old_nodes=beautify.node_map(old_flow)
            call_global=after.get('GlobalNodeID')
            if call_global:
                if index.globals[call_global.casefold()]!={after}:raise ValueError('CALL_GLOBAL_AMBIGUOUS')
                call_allowed={(after,'GlobalNodeID')}
                for (tag,guid),item in old_links.items():
                    edge=beautify.endpoints(item)
                    if tag=='ServiceLinks' and edge and edge[2]==call_global:
                        if len(links[tag,guid])!=1:raise ValueError('CALL_BINDING_MISSING')
                        current=links[tag,guid][0][1]
                        if beautify.normalized(item)!=beautify.normalized(current):raise ValueError('CALL_BINDING_CHANGED')
                        call_allowed.add((current.find('TargetPort'),'NodeGuid'))
                scan_global_observers(data,roots,{call_global},call_allowed)
            effective={(module,original_scope,g):n for g,n in old_nodes.items()}
            boundaries={};used=set()
            for (tag,guid),item in old_links.items():
                edge=beautify.endpoints(item)
                if edge is None:raise ValueError('CALL_ORIGINAL_DELIVERY_UNREADABLE')
                global_target=before.get('GlobalNodeID')
                if before.get('Guid') not in (edge[0],edge[2]) and edge[2]!=global_target:continue
                if len(links[tag,guid])!=1:raise ValueError('CALL_DELIVERY_MISSING')
                path,current=links[tag,guid][0];current_edge=beautify.endpoints(current)
                target=(module,origin['id']) if edge[2]==global_target else (module,beautify.scoped(original_scope,edge[2]))
                target_location=mapped.get(target)
                if target_location is None:raise ValueError('CALL_TARGET_LINEAGE_MISSING')
                target_scope,target_guid=target_location[1].rpartition('/')[0],target_location[1].rpartition('/')[2]
                if path!=(tuple(target_scope.split('/')) if target_scope else ()) or current_edge is None or current_edge[2:]!=edge[2:]:raise ValueError('CALL_TARGET_CHANGED')
                if tag=='ServiceLinks':
                    if beautify.normalized(item)!=beautify.normalized(current):raise ValueError('CALL_BINDING_CHANGED')
                    continue
                left=beautify.etree.fromstring(beautify.etree.tostring(item));right=beautify.etree.fromstring(beautify.etree.tostring(current))
                for link in (left,right):
                    link.find('SourcePort').set('NodeGuid','');link.find('SourcePort').set('PortGuid','')
                if beautify.normalized(left)!=beautify.normalized(right):raise ValueError('CALL_DELIVERY_PAYLOAD_CHANGED')
                source=mapped.get((module,beautify.scoped(original_scope,edge[0])))
                if source is None:raise ValueError('CALL_SOURCE_LINEAGE_MISSING')
                if edge[:2]==(boundary.GUID_VARS_NODE,boundary.GUID_VARS_PACKAGE_PORT):
                    if original_scope or source!=(module,boundary.GUID_VARS_NODE) or external_references.fingerprint(old_nodes[edge[0]])!=external_references.fingerprint(actual[source]):
                        raise ValueError('CALL_PACKAGE_VARIABLE_OWNER_CHANGED')
                source_scope,source_guid=source[1].rpartition('/')[0],source[1].rpartition('/')[2]
                source_path=tuple(source_scope.split('/')) if source_scope else ()
                info=quality._boundary_source_info(old_flow,effective,module,original_scope,edge[0],edge[1]) if (path,current_edge[0]) in infrastructure else None
                quality.walk_identity_source((path,current_edge[0],current_edge[1]),(source_path,source_guid,edge[1]),
                    infrastructure=infrastructure,aliases=aliases,nodes=nodes,incoming=incoming,old_links=old_links,
                    source_info=info,expected_boundaries=boundaries,used=used)
            preserved[key]={'input':local['local_input'],'output':local['local_output']}
        except (ValueError,KeyError,TypeError,AttributeError):continue
    return preserved
