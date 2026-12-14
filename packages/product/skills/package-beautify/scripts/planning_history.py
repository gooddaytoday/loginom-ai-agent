"""Read-only resolution against an existing verified managed chain."""
import hashlib
import json
from pathlib import Path

import beautify
import decisions
import quality
import run_manager


class Context:
    def __init__(self,work,source,operation,step):
        self.work=Path(work).resolve();self.source=Path(source).resolve();self.receipts=[];self.json_cache={};self.original_projection=None;self.group_cache={}
        self.state_snapshot=self._state_snapshot()
        report=run_manager.check(self.work)
        self._require_same_state()
        self.state=run_manager.load(self.work)
        self._require_same_state()
        if self.state!=json.loads(self.state_snapshot[1].decode('utf8'),object_pairs_hook=beautify.unique_keys):raise ValueError('AUTHORING_SNAPSHOT_MISMATCH: loaded state differs')
        state=self.state
        self._require_quiescent(report,state)
        rows=[r for r in state['contract']['steps'] if r['id']==step and r['operation']==operation]
        if len(rows)!=1:raise ValueError('AUTHORING_UNVERIFIED_STEP_REF: exact declared step/operation required')
        self.step=step;self.head=Path(state['stages'][-1]['output'] if state['stages'] else state['source']).resolve()
        if self.source!=self.head or run_manager.identity(source)!=run_manager.identity(self.head):raise ValueError('AUTHORING_SNAPSHOT_MISMATCH: actual managed head path required')
        for stage in state['stages']:
            if stage.get('status')!='verified' or stage.get('design_check',{}).get('correctness_valid') is not True:raise ValueError('AUTHORING_UNVERIFIED_STEP_REF')
        self.original_source=Path(state['source'])
        self.paths=[self.work/'run.json',self.source,self.original_source]+[run_manager.validate_evidence(state,name) for name in state.get('evidence',{})]+[Path(row['plan']) for row in state['stages']]
        self.captured={p:run_manager.identity(p) for p in self.paths}
        if self.captured[self.original_source]!=state['source_identity']:raise ValueError('AUTHORING_SNAPSHOT_MISMATCH: registered original source changed')
        self.dependencies=run_manager.dependencies(self.source)
        run_manager._verified_location_projection(state,self.head,{})
        self._check_maps()
        self.fresh()

    def _state_snapshot(self):
        path=self.work/'run.json';identity=run_manager.identity(path);payload=path.read_bytes()
        if run_manager.identity(path)!=identity or hashlib.sha256(payload).hexdigest()!=identity['sha256']:raise ValueError('AUTHORING_SNAPSHOT_MISMATCH: state changed while reading')
        return identity,payload

    def _require_same_state(self):
        if self._state_snapshot()!=self.state_snapshot:raise ValueError('AUTHORING_SNAPSHOT_MISMATCH: managed state changed')

    @staticmethod
    def _require_quiescent(report,state):
        if report.get('valid') is not True or report.get('status')!='active' or report.get('has_pending_attempts') or report.get('pending_attempts') or report.get('pending_attempt_count',0) or state.get('status')!='active' or not isinstance(state.get('contract'),dict) or run_manager.pending_attempts(state):
            raise ValueError('AUTHORING_UNVERIFIED_STEP_REF: active contracted quiescent run required')

    def _stage_json(self,row,kind):
        key=(row[kind+'_snapshot'],row[kind+'_sha256'])
        if key not in self.json_cache:self.json_cache[key]=json.loads(run_manager.validate_evidence(self.state,*key).read_text(encoding='utf8'))
        return self.json_cache[key]

    def _check_maps(self):
        for stage in self.state['stages']:
            plan=self._stage_json(stage,'plan')
            if plan['operation']!='modules':continue
            mapping=stage['result'].get('module_map',{});declared={r['id']:r for r in plan['modules']}
            if set(mapping)!=set(declared):raise ValueError('AUTHORING_UNVERIFIED_STEP_REF: module map keys')
            if len(set(mapping.values()))!=len(mapping):raise ValueError('AUTHORING_UNVERIFIED_STEP_REF: duplicate module map destination')
            output=beautify.load(run_manager.validate_evidence(self.state,stage['snapshot'],stage['identity']['sha256']))[2]
            design=self._stage_json(stage,'design');ledger={r['case_id']:r for r in design['ledger']}
            for key,value in mapping.items():
                if value not in output or not declared[key].get('create') and key!=value:raise ValueError('AUTHORING_UNVERIFIED_STEP_REF: module map output')
            for move in plan['moves']:
                case=decisions.case_id('package',move['source_module'],move['id'],'workflow');location=ledger.get(case,{}).get('expected_location')
                if location is None or location['module']!=mapping[move['target_module']]:raise ValueError('AUTHORING_UNVERIFIED_STEP_REF: module map ledger')

    def bind(self,bundle):
        contract=self.state['contract'];snapshot=bundle['planning_snapshot']
        allowed=set(contract['selected_modules'])|{m for row in self.state['stages'] for m in row['result'].get('module_map',{}).values()}
        if snapshot['quality_goal']!=contract['quality_goal'] or not set(snapshot['selected_modules'])<=allowed:raise ValueError('AUTHORING_SNAPSHOT_MISMATCH: sealed scope/goal')
        self.bundle=bundle

    def capture_prior(self,bundle):
        """Copy exact registered evidence; this grants no semantic authority."""
        self.bind(bundle)
        stages=[]
        for stage in self.state['stages']:
            plan=self._stage_json(stage,'plan');design=self._stage_json(stage,'design');groups=[]
            def visit(items,module,scope,path,pointer):
                for i,group in enumerate(items):
                    current=path+[group['id']];ref=pointer+'/'+str(i)
                    groups.append({'module':module,'scope':scope,'group_keypath':current,
                        **{k:group[k] for k in ('id','name','members','results','completion','terminal_role') if k in group},'plan_pointer':ref})
                    visit(group.get('groups',[]),module,scope,current,ref+'/groups')
            if plan['operation']=='structure':
                for mi,module in enumerate(plan['modules']):
                    for si,scope in enumerate(module['scopes']):visit(scope['groups'],module['id'],scope['id'],[],f'/modules/{mi}/scopes/{si}/groups')
            ledger=[{**{k:row[k] for k in ('case_id','action','basis','expected_location','demand_basis') if k in row},'design_pointer':f'/ledger/{i}'} for i,row in enumerate(design['ledger'])]
            stages.append({'number':stage['number'],'step_id':stage['step_id'],'source_sha256':plan['source_sha256'],
                'output_sha256':stage['identity']['sha256'],'registered_plan_sha256':stage['plan_sha256'],
                'registered_design_sha256':stage['design_sha256'],'groups':groups,'ledger':ledger})
        path=run_manager.validate_evidence(self.state,'contract.json')
        contract=json.loads(path.read_text(encoding='utf8'))
        return {'schema':'package-beautify-bound-prior-1','capture':{'planning_snapshot_sha256':bundle['planning_snapshot']['sha256'],
            'head_sha256':bundle['source_sha256'],'original_source_sha256':self.state['source_identity']['sha256'],
            'implementation_sha256':bundle['planning_snapshot']['implementation_sha256']},
            'contract':{'registered_evidence_sha256':self.captured[path]['sha256'],'fields':{k:contract[k] for k in ('original_goal','quality_goal','steps','required_results') if k in contract}},
            'stages':stages,'snapshot_only':True,'semantic_correctness':'not_verified','write_authority':False}

    def fresh(self):
        def unchanged():
            self._require_same_state()
            if any(run_manager.identity(p)!=identity for p,identity in self.captured.items()) or run_manager.dependencies(self.source)!=self.dependencies or run_manager.dependencies(self.original_source)!=self.state['dependencies'] or run_manager.implementation_hash()!=self.state['implementation']:raise ValueError('AUTHORING_SNAPSHOT_MISMATCH: managed evidence changed')
        unchanged()
        report=run_manager.check(self.work)
        self._require_same_state()
        state=run_manager.load(self.work)
        self._require_same_state()
        self._require_quiescent(report,state)
        if state!=self.state:raise ValueError('AUTHORING_SNAPSHOT_MISMATCH: loaded state differs')
        head=Path(state['stages'][-1]['output'] if state['stages'] else state['source']).resolve()
        if head!=self.head or self.source!=head:raise ValueError('AUTHORING_SNAPSHOT_MISMATCH: managed head changed')
        unchanged()

    def resolve(self,reference,bundle=None):
        try:return self._resolve(reference,bundle)
        except (KeyError,TypeError,AttributeError) as error:
            raise ValueError('AUTHORING_UNKNOWN_OR_AMBIGUOUS_REF') from error

    def _resolve(self,reference,bundle=None):
        bundle=bundle or self.bundle
        if set(reference)=={'original_case'}:
            if self.original_projection is None:
                source_roots=beautify.load(self.state['source'])[2];cases={}
                for module in self.state['contract']['selected_modules']:
                    for scope,wf in beautify.workflows(source_roots[module]).items():
                        for container in beautify.NODE_CONTAINERS:
                            for node in wf.findall(container+'/Item'):
                                identity=beautify.scoped(scope,node.get('Guid') or node.get('__baseGuid'))
                                key=decisions.case_id('package',module,identity,'workflow');cases[key]={'module':module,'id':identity,'kind':'workflow'}
                self.original_projection=run_manager._verified_location_projection(self.state,self.head,cases)
            key=reference['original_case']
            locations,provenance=self.original_projection
            if key not in locations:raise ValueError('AUTHORING_UNKNOWN_OR_AMBIGUOUS_REF')
            location=locations[key]
            receipt={'original_case':key,'provenance':provenance}
        elif set(reference)=={'group'}:
            handle=reference['group']
            if not isinstance(handle,dict) or set(handle)!={'step','module','scope','id'}:raise ValueError('AUTHORING_UNKNOWN_OR_AMBIGUOUS_REF')
            stages=[(i,r) for i,r in enumerate(self.state['stages']) if r.get('step_id')==handle['step']]
            if len(stages)!=1:raise ValueError('AUTHORING_UNVERIFIED_STEP_REF')
            birth,row=stages[0];plan=self._stage_json(row,'plan');design=self._stage_json(row,'design')
            if plan['operation']!='structure':raise ValueError('AUTHORING_UNVERIFIED_STEP_REF')
            matches=[]
            def visit(groups,path):
                for group in groups:
                    current=path+[group['id']]
                    if group['id']==handle['id']:matches.append(current)
                    visit(group.get('groups',[]),current)
            for module in plan['modules']:
                if module['id']==handle['module']:
                    for scope in module['scopes']:
                        if scope['id']==handle['scope']:visit(scope['groups'],[])
            if len(matches)!=1:raise ValueError('AUTHORING_UNKNOWN_OR_AMBIGUOUS_REF')
            parent={'module':handle['module'],'id':handle['scope']}
            if handle['scope']:
                owner=decisions.case_id('package',handle['module'],handle['scope'],'workflow')
                owners=[r['expected_location'] for r in design['ledger'] if r['case_id']==owner]
                if len(owners)!=1 or owners[0] is None:raise ValueError('AUTHORING_GROUP_BIRTH_LOCATION_UNPROVED: use current case/raw route')
                parent=owners[0]
            path=matches[0];ids=[quality.group_guid(plan,handle['module'],handle['scope'],path[:i]) for i in range(1,len(path)+1)]
            identity='/'.join(([parent['id']] if parent['id'] else [])+ids)
            location={'module':parent['module'],'id':identity}
            snapshot=run_manager.validate_evidence(self.state,row['snapshot'],row['identity']['sha256'])
            if birth not in self.group_cache:
                roots=beautify.load(snapshot)[2];flows={m:beautify.workflows(r) for m,r in roots.items()};seeds={}
                for m,mapping in flows.items():
                    for s,wf in mapping.items():
                        for container in beautify.NODE_CONTAINERS:
                            for node in wf.findall(container+'/Item'):
                                node_id=beautify.scoped(s,node.get('Guid') or node.get('__baseGuid'))
                                seeds[decisions.case_id('package',m,node_id,'workflow')]={'module':m,'id':node_id,'kind':'workflow'}
                projection=run_manager._verified_location_projection(self.state,self.head,seeds,start_stage=birth+1)
                self.group_cache[birth]=(flows,projection)
            flows,(locations,provenance)=self.group_cache[birth];scope,_,guid=identity.rpartition('/')
            wf=flows[location['module']].get(scope)
            nodes=[] if wf is None else [n for n in wf.findall('Nodes/Item') if n.get('Guid')==guid]
            if len(nodes)!=1 or nodes[0].get('GlobalNodeID')!=quality.group_global(plan,handle['module'],handle['scope'],path) or nodes[0].find('Component/Engine/ModelUnit/WorkFlow') is None or nodes[0].find('Component/Engine').get(beautify.XSI_TYPE)!='TBGModelGenericComponentEngine':raise ValueError('AUTHORING_GROUP_BIRTH_LOCATION_UNPROVED: use current case/raw route')
            birth_location=dict(location)
            location=locations[decisions.case_id('package',location['module'],location['id'],'workflow')]
            receipt={'group_handle':dict(handle),'birth_stage':birth+1,'birth_location':birth_location,'birth_plan_sha256':row['plan_sha256'],'birth_output_sha256':row['identity']['sha256'],'provenance':provenance,'prior_group_basis_available':False}
        else:raise ValueError('AUTHORING_UNKNOWN_OR_AMBIGUOUS_REF')
        if location is None:raise ValueError('AUTHORING_REMOVED_REF')
        rows=[r for r in bundle['node_index'] if r['module']==location['module'] and r['node']==location['id']]
        if len(rows)!=1:raise ValueError('AUTHORING_UNKNOWN_OR_AMBIGUOUS_REF')
        current=rows[0];self.receipts.append({**receipt,'location':location,'current_case_id':current['case_id'],'kind':'workflow','snapshot_only':True,'write_authority':False})
        return current
