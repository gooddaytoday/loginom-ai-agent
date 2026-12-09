"""Source-bound reviewed terminal roles for the authored managed route."""
import beautify

POLICY='reviewed-working-interfaces-v1'


def require(value,reason):
    if not value:raise ValueError('TERMINAL_INTERFACE_'+reason)


class CompletionRouteError(ValueError):
    def __init__(self, reason, diagnostic):
        super().__init__('TERMINAL_INTERFACE_' + reason)
        self.diagnostic = diagnostic


def validate(plan,roots):
    if 'terminal_interface_policy' not in plan:return []
    require(plan['terminal_interface_policy']==POLICY,'POLICY_CHANGED')
    reports=[]
    import quality,result_contracts
    for module in plan['modules']:
        flows=beautify.workflows(roots[module['id']])
        for scope in module['scopes']:
            wf=flows[scope['id']]
            nodes={beautify.scoped(scope['id'],n.get('Guid')):n for n in wf.findall('Nodes/Item')}
            member_paths={}
            def index(group,path):
                for identity in group.get('members',[]):member_paths[identity]=path
                for child in group.get('groups',[]):index(child,path+(child['id'],))
            for group in scope['groups']:index(group,(group['id'],))
            def relative(identity,path):
                owner=member_paths.get(identity)
                require(owner is not None and owner[:len(path)]==path,'FOREIGN_PRINCIPAL')
                return [quality.group_guid(plan,module['id'],scope['id'],owner[:depth]) for depth in range(len(path)+1,len(owner)+1)]+[identity.rpartition('/')[2]]
            def visit(group,path):
                role=group.get('terminal_role')
                require(isinstance(role,dict),'ROLE_REQUIRED')
                beautify.exact_keys(role,['kind','basis','principal_result'],['kind','basis'])
                require(isinstance(role['basis'],str) and role['basis'].strip(),'BASIS_REQUIRED')
                require(role['kind']=='working','RETAINED_GROUP_PROOF_UNSUPPORTED: preserve registered retained contexts without creating an unproved new boundary')
                selected=role.get('principal_result');results=group.get('results',[])
                require(type(selected) is int and 0<=selected<len(results),'PRINCIPAL_RESULT_REQUIRED')
                members=list(group.get('members',[]))
                for child in group.get('groups',[]):members.extend(visit(child,path+(child['id'],)))
                leaves=[identity for identity in members if nodes[identity].find('Component/Engine/ModelUnit/WorkFlow') is None and not nodes[identity].findall('OutputPorts/Item')]
                selected_completion=[row['node'] for row in group.get('completion',[])]
                require(set(leaves)<=set(selected_completion),'COMPLETION_COVERAGE_REQUIRED')
                reports.append({'module':module['id'],'scope':'/'.join(([scope['id']] if scope['id'] else [])+[quality.group_guid(plan,module['id'],scope['id'],path[:depth]) for depth in range(1,len(path)+1)]),
                                'principal_contract':result_contracts.evidence(result_contracts.endpoint(roots,{'module':module['id'],'node':results[selected]['node'],'port':results[selected]['port']})),'principal':results[selected],'principal_path':relative(results[selected]['node'],path),'completion_paths':[relative(v['node'],path) for v in group.get('completion',[])],'completion':group.get('completion',[]),'members':members})
                return members
            for group in scope['groups']:visit(group,(group['id'],))
    return reports


def traced_results(wf,prefix=(),completion=False,output_port=None):
    """Follow exact native model output identities without traversing calculations."""
    import boundary
    import completion as completion_routes

    results = []
    nodes = beautify.node_map(wf)
    for link in wf.findall('Links/Item'):
        edge = beautify.endpoints(link)
        if not edge or edge[2] != boundary.GUID_OUTPUT_NODE or (edge[3] == boundary.GUID_SVC_SYNC_IN) != completion:
            continue
        if output_port is not None and edge[3] != output_port:
            continue
        if completion and not completion_routes.geometry_sync(nodes, edge, 'Links'):
            continue
        node = nodes.get(edge[0])
        require(node is not None, 'ROUTE_SOURCE_MISSING')
        path = prefix + (edge[0],)
        results.append((path, edge[1]))
        nested = node.find('Component/Engine/ModelUnit/WorkFlow')
        if nested is not None:
            # Data ports mirror their GUID across the boundary. Completion goes
            # from the owner's synchronization output to the inner output node's input.
            nested_port = boundary.GUID_SVC_SYNC_IN if completion else edge[1]
            results.extend(traced_results(nested, path, completion, nested_port))
    return results


def require_completion(wf, row, reason):
    import boundary

    expected = row['completion_paths']
    if not expected:
        return
    observed = traced_results(wf, completion=True)
    observed_nodes = {path for path, _ in observed}
    missing = [path for path in expected if tuple(path) not in observed_nodes]
    if missing:
        raise CompletionRouteError(reason, {
            'module': row['module'],
            'scope': row['scope'],
            'workflow_xml_path': wf.getroottree().getpath(wf),
            'expected_paths': expected,
            'missing_paths': missing,
            'observed_paths': [{'nodes': list(path), 'source_port': port} for path, port in observed],
            'expected_source_port': boundary.GUID_SVC_SYNC_OUT,
            'target_node': boundary.GUID_OUTPUT_NODE,
            'target_port': boundary.GUID_SVC_SYNC_IN,
        })


def principal_ports(wf,principal,path_required):
    import boundary
    output=beautify.find_guid(wf,'ServiceNodes',boundary.GUID_OUTPUT_NODE)
    if output is None:return []
    return [port.get('Guid') for port in output.findall('InputPorts/Item')
            if (tuple(path_required),principal['port']) in traced_results(wf,output_port=port.get('Guid'))]


def principal_present(wf,principal,path_required):
    return bool(principal_ports(wf,principal,path_required))


def actual(plan,source_roots,actual_roots):
    """Check generated working owners and their concrete native output seams."""
    import boundary,completion
    reports=validate(plan,source_roots)
    for row in reports:
        wf=beautify.workflows(actual_roots[row['module']]).get(row['scope'])
        require(wf is not None,'WORKING_SCOPE_MISSING')
        require(principal_present(wf,row['principal'],row['principal_path']),'PRINCIPAL_SOURCE_ROUTE_MISSING')
        output=beautify.find_guid(wf,'ServiceNodes',boundary.GUID_OUTPUT_NODE)
        require(output is not None,'OUTPUT_NODE_MISSING')
        require(bool(output.findall('InputPorts/Item')),'PRINCIPAL_ROUTE_MISSING')
        # Native forward/inverse verification proves selected endpoint identity;
        # this independent gate additionally reads the actual boundary routes.
        for port in output.findall('InputPorts/Item'):
            incoming=[link for link in wf.findall('Links/Item') if (edge:=beautify.endpoints(link)) and edge[2:]==(boundary.GUID_OUTPUT_NODE,port.get('Guid'))]
            require(len(incoming)==1,'ACTUAL_ROUTE_AMBIGUOUS')
        if row['completion']:
            require_completion(wf, row, 'ACTUAL_CONTRIBUTOR_MISSING')
            nodes=beautify.node_map(wf)
            routes=[beautify.endpoints(link) for link in wf.findall('Links/Item')]
            require(any(completion.geometry_sync(nodes,edge,'Links') for edge in routes),'ACTUAL_COMPLETION_MISSING')
    return reports


def final(state,roots):
    """Carry reviewed owners and exact contributor identities through sealed ledgers."""
    import json,decisions,boundary
    from pathlib import Path
    reviewed=[]
    def locate(ledger,module,identity):
        target=ledger.get(decisions.case_id('package',module,identity,'workflow'))
        require(target is not None,'FINAL_SOURCE_IDENTITY_UNPROVED')
        return target
    for number,stage in enumerate(state['stages']):
        plan_path=Path(state['work'])/stage['plan_snapshot'];design_path=Path(state['work'])/stage['design_snapshot']
        require(beautify.file_hash(plan_path)==stage['plan_sha256'] and beautify.file_hash(design_path)==stage['design_sha256'],'STALE_STAGE_EVIDENCE')
        plan=json.loads(plan_path.read_text(encoding='utf8'));design=json.loads(design_path.read_text(encoding='utf8'))
        require(plan['source_sha256']==design['source_sha256']==stage['source_sha256'],'STALE_STAGE_SOURCE')
        ledger={row['case_id']:row['expected_location'] for row in design['ledger']}
        wrappers={}
        archived=[(module['id'],root['id']) for module in plan['modules'] for root in module.get('roots',[])] if plan['operation']=='archive' else []
        next_rows=[]
        for row in reviewed:
            if any(row['module']==module and (row['scope']==identity or row['scope'].startswith(identity+'/')) for module,identity in archived):continue
            old_module=row['module'];old_scope=row['scope']
            target=locate(ledger,old_module,old_scope)
            principal=locate(ledger,old_module,old_scope+'/'+ '/'.join(row['principal_path']))
            signals=[locate(ledger,old_module,old_scope+'/'+ '/'.join(path)) for path in row['completion_paths']]
            row={**row,'module':target['module'],'scope':target['id']}
            def relative(location):
                require(location['module']==row['module'] and location['id'].startswith(row['scope']+'/'),'FINAL_CONTRIBUTOR_LEFT_OWNER')
                return location['id'][len(row['scope'])+1:].split('/')
            row['principal_path']=relative(principal);row['completion_paths']=[relative(v) for v in signals]
            next_rows.append(row)
            if plan['operation']=='modules' and plan.get('destination_placement','integration')=='integration':
                for move in plan['moves']:
                    if old_module!=move['source_module'] or not (old_scope==move['id'] or old_scope.startswith(move['id']+'/')):continue
                    target_spec=next(v for v in plan['modules'] if v['id']==move['target_module'])
                    require(bool(target_spec.get('results')),'MODULE_PRINCIPAL_REQUIRED')
                    if row['completion']:require(any(v['source_module']==old_module and v['node']==move['id'] for v in target_spec.get('completion',[])),'MODULE_COMPLETION_REQUIRED')
                    unit=stage['result']['module_map'][target_spec['id']];scope=boundary.new_guid(plan['source_sha256'],'module-integration',unit)
                    selected=target_spec['results'][0]
                    wrappers[unit,scope]={'module':unit,'scope':scope,'principal':{'node':selected['node'],'port':selected['port']},'principal_path':[selected['node']],
                        'completion':target_spec.get('completion',[]),'completion_paths':[[v['node']] for v in target_spec.get('completion',[])]}
        reviewed=next_rows+list(wrappers.values())
        if plan['operation']=='structure':
            if not plan.get('terminal_interface_policy') and not reviewed:continue
            require(plan.get('terminal_interface_policy')==POLICY,'POLICY_REQUIRED')
            source_path=state['source'] if number==0 else str(Path(state['work'])/state['stages'][number-1]['snapshot'])
            require(beautify.file_hash(source_path)==plan['source_sha256'],'STALE_REVIEW_SOURCE')
            reviewed.extend(validate(plan,beautify.load(source_path)[2]))
    for row in reviewed:
        wf=beautify.workflows(roots[row['module']]).get(row['scope'])
        require(wf is not None,'FINAL_WORKING_SCOPE_MISSING')
        require(principal_present(wf,row['principal'],row['principal_path']),'FINAL_PRINCIPAL_SOURCE_MISSING')
        if 'principal_contract' in row:
            import result_contracts
            current=result_contracts.endpoint(roots,{'module':row['module'],'node':row['scope']+'/'+ '/'.join(row['principal_path']),'port':row['principal']['port']})
            require(result_contracts.evidence(current)==row['principal_contract'],'FINAL_PRINCIPAL_SOCKET_CHANGED')
            for alias in principal_ports(wf,row['principal'],row['principal_path']):
                boundary_info=result_contracts.endpoint(roots,{'module':row['module'],'node':row['scope'],'port':alias})
                expected=result_contracts.receiving(current,alias,boundary_info['label'])
                require(boundary_info['kind']==current['kind'] and boundary_info['schema_sha256']==current['schema_sha256']
                        and beautify.normalized(boundary_info['socket_item'])==beautify.normalized(expected),
                        'FINAL_BOUNDARY_SOCKET_CHANGED')
        output=beautify.find_guid(wf,'ServiceNodes',boundary.GUID_OUTPUT_NODE)
        require(output is not None and output.findall('InputPorts/Item'),'FINAL_PRINCIPAL_MISSING')
        for port in output.findall('InputPorts/Item'):
            require(len([link for link in wf.findall('Links/Item') if (edge:=beautify.endpoints(link)) and edge[2:]==(boundary.GUID_OUTPUT_NODE,port.get('Guid'))])==1,'FINAL_RESULT_ROUTE_MISSING')
        require_completion(wf, row, 'FINAL_CONTRIBUTOR_MISSING')
    return reviewed


def inventory(roots,selected):
    import completion
    return [{'module':module,'node':beautify.scoped(scope,node.get('Guid')),
             'data_ports':[p.get('Guid') for p in node.findall('OutputPorts/Item')],
             'outputless_original_leaf':not node.findall('OutputPorts/Item') and node.find('Component/Engine/ModelUnit/WorkFlow') is None,
             'standard_completion_available':completion.standard_port(node,'Output'),'role_selected':False}
            for module in selected for scope,wf in beautify.workflows(roots[module]).items() for node in wf.findall('Nodes/Item')]


def requested(state):
    import json
    from pathlib import Path
    if state.get('contract',{}).get('terminal_interface_policy'):return True
    for stage in state.get('stages',[]):
        path=Path(state['work'])/stage['plan_snapshot']
        require(beautify.file_hash(path)==stage['plan_sha256'],'STALE_STAGE_EVIDENCE')
        if json.loads(path.read_text(encoding='utf8')).get('terminal_interface_policy'):return True
    return False
